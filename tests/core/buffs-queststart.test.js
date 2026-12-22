'use strict';

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');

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

t.test('quest start with a bad uid sends nothing (NOT_SENT)', function () {
    var s = acting([entry(1)]);
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        for (var i = 0; i < vec.length; i++) vec[i].GetUniqueId = function () { return 'junk'; };
        return vec;
    };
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
