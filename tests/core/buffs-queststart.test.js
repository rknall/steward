'use strict';

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');
var ZG = require('../stubs/zonegen');

var assert = t.assert;

var ITEM = 'QuestStart_WeddingInvitation';

// A booted home-island setup with the packet recorder. env.onSend runs when a
// buff packet goes out.
function acting(buffs) {
    var H = harness.boot();
    A.install(H, { buffs: buffs });
    var sent = AC.wire(H);
    var env = { home: true, onSend: null };
    var S = H.Steward;
    var gi = H.host.game.gi;
    var send = gi.SendServerAction;
    gi.SendServerAction = function () {
        send.apply(this, arguments);
        if (env.onSend) env.onSend();
    };
    gi.isOnHomzone = function () { return env.home; };
    // Home is ready at once; the settle window is the zone's own test.
    ZG.ready(S);
    return { H: H, S: S, buffs: S.core.buffs, sent: sent, env: env };
}

function run(s, def) {
    var res = null;
    s.S.core.actions.attempt(def, function (r) { res = r; });
    AC.drive(s.H);
    return res;
}

function entry(amount) {
    return { type: ITEM, amount: amount };
}

function breakStock(s) {
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () { throw new Error('boom'); };
}

// Makes the item's unique id junk for the first `reads` reads of the star menu
// (every read when null). Returns { reads } counting the menu reads.
function junkUid(s, reads) {
    var ctl = { reads: 0 };
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        ctl.reads++;
        if (reads !== null && ctl.reads > reads) return vec;
        for (var i = 0; i < vec.length; i++) vec[i].GetUniqueId = function () { return 'string'; };
        return vec;
    };
    return ctl;
}

// Runs then() right after a precheck that lets the action go out.
function afterPrecheck(def, then) {
    var precheck = def.precheck;
    def.precheck = function () {
        var why = precheck();
        if (why === null) then();
        return why;
    };
    return def;
}

// The unique ids handed out from now on; spoil() turns every one into junk.
function keepUids(s) {
    var uids = [];
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        vec.forEach(function (b) {
            var get = b.GetUniqueId;
            b.GetUniqueId = function () {
                var uid = get.call(b);
                uids.push(uid);
                return uid;
            };
        });
        return vec;
    };
    return {
        spoil: function () {
            assert.ok(uids.length > 0);
            uids.forEach(function (uid) { uid.uniqueID1 = 'string'; uid.uniqueID2 = undefined; });
        }
    };
}

// Makes only the next read of the star menu throw.
function breakNextRead(s) {
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        player.getAvailableBuffs_vector = menu;
        throw new Error('boom');
    };
}

t.test('quest start sends one packet to grid 8825 with amount 0, verified by the stock drop', function () {
    var buff = entry(2);
    var s = acting([buff]);
    s.env.onSend = function () { buff.amount = 1; };
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].p2, 8825);
    assert.strictEqual(s.sent.actions[0].p3, 0);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), ITEM);
    assert.strictEqual(s.buffs.QUEST_START_PREFIX, 'QuestStart_');
});

t.test('quest start never sends twice when the effect is not seen', function () {
    var s = acting([entry(2)]);
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('quest start refuses off home, another item, no stock and unreadable stock', function () {
    var s = acting([entry(1), { type: 'OtherBuff', amount: 1 }]);
    s.env.home = false;
    assert.strictEqual(run(s, s.buffs.questStart(ITEM)).reason, 'not on the home island');
    s.env.home = true;
    assert.strictEqual(run(s, s.buffs.questStart('OtherBuff')).reason, 'not a quest start item');
    assert.strictEqual(run(s, s.buffs.questStart(null)).reason, 'not a quest start item');
    assert.strictEqual(run(s, s.buffs.questStart('QuestStart_Absent')).reason, 'no start item in stock');
    breakStock(s);
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.reason, s.buffs.STOCK_UNREADABLE);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('quest start: a bad uid on the first read is read again and the item goes out in the same attempt', function () {
    var buff = entry(2);
    var s = acting([buff]);
    junkUid(s, 1);
    s.env.onSend = function () { buff.amount = 1; };
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), ITEM);
});

t.test('quest start: the second read is a real one inside a host-read pass too', function () {
    var s = acting([entry(2)]);
    junkUid(s, 1);
    var def = s.buffs.questStart(ITEM);
    s.S.kernel.hostRead.pass(function () {
        s.buffs.stock(ITEM, '');
        assert.strictEqual(def.precheck(), null);
    });
});

t.test('quest start: a uid that stays bad is a read refusal after one more read and sends nothing', function () {
    var s = acting([entry(1)]);
    junkUid(s, null);
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, s.buffs.UID_UNREADABLE);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(res.reason), true);
    assert.strictEqual(res.sends, 0);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('quest start: the second read decides on the stock as well', function () {
    var buff = entry(1);
    var s = acting([buff]);
    var ctl = junkUid(s, 1);
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        if (ctl.reads === 1) throw new Error('boom');
        return menu.apply(this, arguments);
    };
    assert.strictEqual(s.buffs.questStart(ITEM).precheck(), s.buffs.STOCK_UNREADABLE);
    ctl.reads = 0;
    player.getAvailableBuffs_vector = function () {
        if (ctl.reads === 1) buff.amount = 0;
        return menu.apply(this, arguments);
    };
    assert.strictEqual(s.buffs.questStart(ITEM).precheck(), 'no start item in stock');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('quest start: an id object that turns to junk after the precheck still sends once', function () {
    var buff = entry(2);
    var s = acting([buff]);
    var uids = keepUids(s);
    s.env.onSend = function () { buff.amount = 1; };
    var res = run(s, afterPrecheck(s.buffs.questStart(ITEM), uids.spoil));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), ITEM);
});

t.test('quest start: a stock unreadable right after the precheck still verifies', function () {
    var buff = entry(2);
    var s = acting([buff]);
    s.env.onSend = function () { buff.amount = 1; };
    var res = run(s, afterPrecheck(s.buffs.questStart(ITEM), function () { breakNextRead(s); }));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('quest start: nothing read for one attempt serves another', function () {
    var buff = entry(2);
    var s = acting([buff]);
    var def = s.buffs.questStart(ITEM);
    assert.strictEqual(def.precheck(), null);
    assert.strictEqual(def.baseline().stock, 2);
    buff.amount = 0;
    assert.strictEqual(def.precheck(), 'no start item in stock');
    assert.strictEqual(def.baseline().stock, null, 'no stock left from the precheck before');
    assert.strictEqual(def.send(), s.S.core.actions.NOT_SENT);
    buff.amount = 5;
    assert.strictEqual(def.precheck(), null);
    assert.strictEqual(def.baseline().stock, 5);
    assert.strictEqual(def.send(), true);
    assert.strictEqual(def.send(), s.S.core.actions.NOT_SENT, 'one read, one send');
    assert.strictEqual(def.baseline().stock, null);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('quest start: with no fresh id to send nothing goes out', function () {
    var s = acting([entry(1)]);
    s.S.core.packets.freshUid = function () { return null; };
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, s.S.core.actions.NOT_SENT);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('quest start does not verify while the stock cannot be read', function () {
    var s = acting([entry(2)]);
    s.env.onSend = function () { breakStock(s); };
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('quest start waits while autoTSO runs in this client', function () {
    var s = acting([entry(1)]);
    s.H.ctx.aQueue = { queue: [], last: s.S.kernel.now() };
    var res = run(s, s.buffs.questStart(ITEM));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, s.S.kernel.foreign.HELD);
    assert.strictEqual(s.sent.actions.length, 0);
});
