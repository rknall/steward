'use strict';

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');

var assert = t.assert;

var CAKE = 'QuestBuff_WeddingCake';

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function boom() { throw new Error('boom'); }

// A building stand-in with a name and a grid.
function bui(name, grid) {
    return {
        GetBuildingName_string: function () { return name; },
        GetGrid: function () { return grid; }
    };
}

function def(type, targets, group) {
    return {
        GetBuffType: function () { return type; },
        GetTargetDescription_string: function () { return targets; },
        GetTargetGroup_string: function () { return group || ''; }
    };
}

// A booted home island with a Mayorhouse at 300, the packet recorder and the
// given stock. env.list is the building list (null: unreadable), env.onSend
// runs when a packet goes out.
function setup(amount) {
    var H = harness.boot();
    var S = H.Steward;
    var buff = { type: CAKE, amount: amount };
    var defs = { };
    defs[CAKE] = def(2, 'Mayorhouse');
    A.install(H, { buffs: [buff], buffDefs: defs });
    var sent = AC.wire(H);
    var env = { home: true, onSend: null, list: [bui('Bakery', 100), bui('Mayorhouse', 300)] };
    var gi = H.host.game.gi;
    var send = gi.SendServerAction;
    gi.SendServerAction = function () {
        send.apply(this, arguments);
        if (env.onSend) env.onSend();
    };
    gi.isOnHomzone = function () { return env.home; };
    S.core.buildings.nonEmptyListRead = function () {
        if (!env.list || !env.list.length) return S.kernel.read.unreadable('building list unreadable');
        return S.kernel.read.ok(env.list);
    };
    S.core.buildings.byGrid = function (g) {
        for (var i = 0; i < env.list.length; i++) if (env.list[i].GetGrid() === g) return env.list[i];
        return null;
    };
    return { H: H, S: S, E: S.core.effectbuffs, sent: sent, env: env, buff: buff, defs: defs };
}

function run(s, d) {
    var res = null;
    s.S.core.actions.attempt(d, function (r) { res = r; });
    AC.drive(s.H);
    return res;
}

function apply(s, name) { return run(s, s.E.apply(CAKE, 300, name || 'Mayorhouse')); }

function refused(s, reason) {
    var res = apply(s);
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, reason);
    assert.strictEqual(s.sent.actions.length, 0);
}

function breakStock(s) {
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = boom;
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

t.test('targets: the matching buildings, lowest grid first, on one read of the definition', function () {
    var s = setup(1);
    var reads = 0;
    s.defs[CAKE].GetTargetDescription_string = function () { reads++; return 'Mayorhouse, Tavern'; };
    s.env.list = [bui('Tavern', 900), bui('Bakery', 100), bui('Mayorhouse', 1000), bui('Tavern', 50)];
    assert.deepStrictEqual(plain(s.E.targets(CAKE)), [
        { name: 'Tavern', grid: 50 }, { name: 'Tavern', grid: 900 }, { name: 'Mayorhouse', grid: 1000 }
    ]);
    assert.strictEqual(reads, 1);
});

t.test('targets: each building name is judged once', function () {
    var s = setup(1);
    var asked = [];
    var reaches = s.S.core.buffs.reaches;
    s.S.core.buffs.reaches = function (item, name) { asked.push(name); return reaches(item, name); };
    s.env.list = [bui('Bakery', 1), bui('Bakery', 2), bui('Mayorhouse', 3), bui('Bakery', 4)];
    s.E.targets(CAKE);
    assert.deepStrictEqual(asked, ['Bakery', 'Mayorhouse']);
});

t.test('targets: [] only when every building answered no', function () {
    var s = setup(1);
    s.env.list = [bui('Bakery', 100)];
    assert.deepStrictEqual(plain(s.E.targets(CAKE)), []);
    s.env.list = [bui('Bakery', 100), bui('', 200)];
    assert.strictEqual(s.E.targets(CAKE), null, 'a building without a readable name');
    s.env.list = [bui('Mayorhouse', null)];
    assert.strictEqual(s.E.targets(CAKE), null, 'a target without a readable grid');
    s.env.list = [];
    assert.strictEqual(s.E.targets(CAKE), null, 'an empty list proves nothing');
    s.env.list = null;
    assert.strictEqual(s.E.targets(CAKE), null, 'an unreadable list');
});

t.test('targets: an unreadable definition is null, an unreadable group beside a match is not', function () {
    var s = setup(1);
    s.defs[CAKE].GetTargetGroup_string = boom;
    assert.deepStrictEqual(plain(s.E.targets(CAKE)), [{ name: 'Mayorhouse', grid: 300 }]);
    s.defs[CAKE].GetTargetDescription_string = boom;
    assert.strictEqual(s.E.targets(CAKE), null);
    assert.strictEqual(s.E.targets('Missing'), null);
});

t.test('apply: one packet 61 with amount 0 to the building, verified by the stock drop', function () {
    var s = setup(2);
    s.env.onSend = function () { s.buff.amount = 1; };
    var d = s.E.apply(CAKE, 300, 'Mayorhouse');
    var res = run(s, d);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].p2, 300);
    assert.strictEqual(s.sent.actions[0].p3, 0);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), CAKE);
    assert.strictEqual(d.describe({ stock: 2 }), 'stock 2 -> 1');
    assert.strictEqual(d.describe({ stock: null }), 'stock ? -> 1');
});

t.test('apply: never sends twice when the effect is not seen', function () {
    var s = setup(2);
    var res = apply(s);
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('apply: an unreadable stock never verifies', function () {
    var s = setup(2);
    s.env.onSend = function () { breakStock(s); };
    assert.strictEqual(apply(s).status, s.S.ActionResult.Failed);
    assert.strictEqual(s.sent.actions.length, 1);
    var d = s.E.apply(CAKE, 300, 'Mayorhouse');
    var fresh = setup(0).E.apply(CAKE, 300, 'Mayorhouse');
    assert.strictEqual(d.check({ stock: 2 }), false);
    assert.strictEqual(fresh.check({ stock: null }), false);
    assert.strictEqual(fresh.check({ stock: 1 }), true);
});

t.test('apply: refuses off home, a bad grid, another type, no stock and unreadable stock', function () {
    var s = setup(1);
    s.env.home = false;
    refused(s, 'not on the home island');
    s.env.home = true;
    assert.strictEqual(run(s, s.E.apply(CAKE, 0, 'Mayorhouse')).reason, 'no target grid');
    s.defs[CAKE].GetBuffType = function () { return 0; };
    refused(s, 'item does not act at once');
    s.defs[CAKE].GetBuffType = function () { return 2; };
    s.buff.amount = 0;
    refused(s, 'no item in stock');
    breakStock(s);
    refused(s, s.S.core.buffs.STOCK_UNREADABLE);
});

t.test('apply: refuses a changed building and an item that does not target it', function () {
    var s = setup(1);
    s.env.list = [bui('Bakery', 300)];
    refused(s, 'building changed');
    s.env.list = [];
    refused(s, 'building changed');
    s.env.list = [bui('Bakery', 300)];
    var res = apply(s, 'Bakery');
    assert.strictEqual(res.reason, 'item does not target Bakery');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('apply: an unreadable type or target is a read refusal and sends nothing', function () {
    var s = setup(1);
    s.defs[CAKE].GetTargetDescription_string = boom;
    refused(s, s.E.TARGET_UNREADABLE);
    s.defs[CAKE].GetBuffType = boom;
    refused(s, s.E.TYPE_UNREADABLE);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(s.E.TARGET_UNREADABLE), true);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(s.E.TYPE_UNREADABLE), true);
});

t.test('apply: a bad uid on the first read is read again and the item goes out in the same attempt', function () {
    var s = setup(2);
    junkUid(s, 1);
    s.env.onSend = function () { s.buff.amount = 1; };
    var res = apply(s);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), CAKE);
});

t.test('apply: a uid that stays bad is a read refusal and sends nothing', function () {
    var s = setup(1);
    junkUid(s, null);
    refused(s, s.S.core.buffs.UID_UNREADABLE);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(s.S.core.buffs.UID_UNREADABLE), true);
});

t.test('apply: a menu gone bad right after the precheck does not stop the send', function () {
    var s = setup(1);
    var d = s.E.apply(CAKE, 300, 'Mayorhouse');
    assert.strictEqual(d.precheck(), null);
    junkUid(s, null);
    assert.strictEqual(d.send(), true);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(d.send(), s.S.core.actions.NOT_SENT, 'one entry, one send');
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('apply: an id object that turns to junk after the precheck still sends once', function () {
    var s = setup(2);
    var uids = keepUids(s);
    s.env.onSend = function () { s.buff.amount = 1; };
    var res = run(s, afterPrecheck(s.E.apply(CAKE, 300, 'Mayorhouse'), uids.spoil));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), CAKE);
});

t.test('apply: a stock unreadable right after the precheck still verifies', function () {
    var s = setup(2);
    s.env.onSend = function () { s.buff.amount = 1; };
    var res = run(s, afterPrecheck(s.E.apply(CAKE, 300, 'Mayorhouse'), function () { breakNextRead(s); }));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('apply: nothing read for one attempt serves another', function () {
    var s = setup(2);
    var def = s.E.apply(CAKE, 300, 'Mayorhouse');
    assert.strictEqual(def.precheck(), null);
    assert.strictEqual(def.baseline().stock, 2);
    s.buff.amount = 0;
    assert.strictEqual(def.precheck(), 'no item in stock');
    assert.strictEqual(def.baseline().stock, null, 'no stock left from the precheck before');
    assert.strictEqual(def.send(), s.S.core.actions.NOT_SENT);
    s.buff.amount = 5;
    assert.strictEqual(def.precheck(), null);
    assert.strictEqual(def.baseline().stock, 5);
    assert.strictEqual(def.send(), true);
    assert.strictEqual(def.send(), s.S.core.actions.NOT_SENT, 'one read, one send');
    assert.strictEqual(def.baseline().stock, null);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('apply: waits while autoTSO runs in this client', function () {
    var s = setup(1);
    s.H.ctx.aQueue = { queue: [], last: s.S.kernel.now() };
    refused(s, s.S.kernel.foreign.HELD);
});

// ---- workyard targets -----------------------------------------------------------

var FISH = 'ProductivityBuffLvl1';

// A building of the given kind; undefined leaves the kind unreadable.
function yard(name, grid, ui) {
    var b = bui(name, grid);
    b.GetGOContainer = function () { return { ui: ui }; };
    return b;
}

t.test('targets: with workyards, only workyards the buff reaches', function () {
    var s = setup(1);
    s.defs[FISH] = def(0, 'Workyard, Residence');
    s.env.list = [yard('Farm', 30, 'workyard'), yard('Residence', 10, 'residence'), yard('IronMine', 20, 'workyard')];
    assert.deepStrictEqual(plain(s.E.targets(FISH, { workyards: true })),
        [{ name: 'IronMine', grid: 20 }, { name: 'Farm', grid: 30 }]);
    assert.deepStrictEqual(plain(s.E.targets(FISH)), [{ name: 'Residence', grid: 10 }], 'unchanged without it');
    s.env.list = [yard('Residence', 10, 'residence')];
    assert.deepStrictEqual(plain(s.E.targets(FISH, { workyards: true })), []);
});

t.test('targets: a match whose kind is unreadable is never a target', function () {
    var s = setup(1);
    s.defs[FISH] = def(0, 'Workyard');
    s.env.list = [yard('Farm', 30, undefined)];
    assert.strictEqual(s.E.targets(FISH, { workyards: true }), null);
    s.env.list = [yard('Farm', 30, undefined), yard('Farm', 40, 'workyard'), yard('IronMine', 50, undefined)];
    assert.deepStrictEqual(plain(s.E.targets(FISH, { workyards: true })), [{ name: 'Farm', grid: 40 }]);
});

t.test('targets: the kind is asked only of buildings the item reaches', function () {
    var s = setup(1);
    var asked = [];
    s.defs[FISH] = def(0, 'Farm');
    s.S.core.buildings.isWorkyard = function (b) { asked.push(b.GetGrid()); return true; };
    s.env.list = [bui('Bakery', 1), bui('Farm', 2), bui('Farm', 3)];
    s.E.targets(FISH, { workyards: true });
    assert.deepStrictEqual(asked, [2], 'and once per name');
    asked = [];
    s.E.targets(FISH);
    assert.deepStrictEqual(asked, []);
});

// A workyard whose buff flags are these methods; an undefined one is absent.
function flagged(name, grid, buffable, levelTooLow) {
    var b = yard(name, grid, 'workyard');
    if (buffable) b.IsBuffable = buffable;
    if (levelTooLow) b.IsProductionLevelTooLow = levelTooLow;
    return b;
}

function yes() { return true; }
function no() { return false; }

t.test('targets: a workyard that takes no general buff is left out, building by building', function () {
    var s = setup(1);
    s.defs[FISH] = def(0, 'Workyard');
    s.env.list = [flagged('Farm', 30, yes, no), flagged('WoodcutterHut', 40, no, no),
        flagged('IronMine', 50, yes, yes), flagged('IronMine', 60, yes, no)];
    assert.deepStrictEqual(plain(s.E.targets(FISH, { workyards: true })),
        [{ name: 'Farm', grid: 30 }, { name: 'IronMine', grid: 60 }]);
    s.env.list = [flagged('WoodcutterHut', 40, no, no), flagged('StarfallStarExtractor1', 41)];
    assert.deepStrictEqual(plain(s.E.targets(FISH, { workyards: true })), []);
});

t.test('targets: a buff that names the building does not ask whether it takes general buffs', function () {
    var s = setup(1);
    s.defs[FISH] = def(0, 'Workyard, WoodcutterHut, StarfallStarExtractor4');
    s.env.list = [flagged('WoodcutterHut', 40, no, yes), flagged('StarfallStarExtractor4', 50, no, no),
        flagged('StarfallStarExtractor1', 60, yes, no)];
    assert.deepStrictEqual(plain(s.E.targets(FISH, { workyards: true })),
        [{ name: 'WoodcutterHut', grid: 40 }, { name: 'StarfallStarExtractor4', grid: 50 }]);
});

t.test('targets: a throwing flag leaves the building out, and alone gives null', function () {
    var s = setup(1);
    s.defs[FISH] = def(0, 'Workyard');
    s.env.list = [flagged('Farm', 30, boom), flagged('Farm', 40, yes, no)];
    assert.deepStrictEqual(plain(s.E.targets(FISH, { workyards: true })), [{ name: 'Farm', grid: 40 }]);
    s.env.list = [flagged('Farm', 30, yes, boom)];
    assert.strictEqual(s.E.targets(FISH, { workyards: true }), null);
});

t.test('targets: without workyards the flags are never asked', function () {
    var s = setup(1);
    var asked = 0;
    function count() { asked++; return true; }
    s.defs[FISH] = def(0, 'Workyard, Farm');
    s.env.list = [flagged('Farm', 30, count, count)];
    assert.deepStrictEqual(plain(s.E.targets(FISH)), [{ name: 'Farm', grid: 30 }]);
    assert.strictEqual(asked, 0);
});
