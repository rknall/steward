'use strict';

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var hostStubs = require('../stubs/host');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function setup(o, loca) {
    var H = harness.boot();
    if (loca) H.host.loca.GetText = loca;
    A.install(H, o);
    return { H: H, S: H.Steward, buffs: H.Steward.core.buffs };
}

function names(list) {
    return plain(list.map(function (b) { return b.name; }));
}

var INV = [
    { type: 'GeneralSpeedBuff_A', amount: 3 },
    { type: 'GeneralSpeedBuff_A', amount: 2, uid: 'second' },
    { type: 'OtherBuff', amount: 9 }
];

t.test('speedBuffs: with no definitions the list comes from the inventory only', function () {
    var s = setup({ buffs: INV, buffDefs: null });
    var list = s.buffs.speedBuffs();
    assert.deepStrictEqual(names(list), ['GeneralSpeedBuff_A']);
});

t.test('speedBuffs: defined names are united with the inventory and sorted', function () {
    var s = setup({
        buffs: INV,
        buffDefs: { GeneralSpeedBuff_C: {}, GeneralSpeedBuff_A: {}, GeneralSpeedBuff_B: {}, Unrelated: {} }
    });
    assert.deepStrictEqual(names(s.buffs.speedBuffs()),
        ['GeneralSpeedBuff_A', 'GeneralSpeedBuff_B', 'GeneralSpeedBuff_C']);
});

t.test('speedBuffs: stacks of the same buff sum up', function () {
    var s = setup({ buffs: INV, buffDefs: {} });
    assert.strictEqual(s.buffs.speedBuffs()[0].amount, 5);
    assert.strictEqual(s.buffs.amount('GeneralSpeedBuff_A'), 5);
});

t.test('amount: entries bound to a resource are a different stock and are ignored', function () {
    var s = setup({
        buffs: [
            { type: 'GeneralSpeedBuff_A', amount: 4 },
            { type: 'GeneralSpeedBuff_A', amount: 7, resource: 'Coal' }
        ]
    });
    assert.strictEqual(s.buffs.amount('GeneralSpeedBuff_A'), 4);
});

t.test('speedBuffs: a defined buff with no stock is listed with amount 0', function () {
    var s = setup({ buffs: [], buffDefs: { GeneralSpeedBuff_A: {} } });
    var list = s.buffs.speedBuffs();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].amount, 0);
});

t.test('speedBuffs: non-speed buffs in the inventory are not listed', function () {
    var s = setup({ buffs: INV, buffDefs: {} });
    assert.deepStrictEqual(names(s.buffs.speedBuffs()), ['GeneralSpeedBuff_A']);
});

t.test('effectText: the description is cut at Target and trimmed', function () {
    var s = setup({ buffs: INV, buffDefs: {} }, function (cat, key) {
        return cat === 'DES' ? 'Faster march.  Target: all generals' : key;
    });
    assert.strictEqual(s.buffs.effectText('GeneralSpeedBuff_A'), 'Faster march.');
    assert.strictEqual(s.buffs.speedBuffs()[0].effect, 'Faster march.');
});

t.test('speedBuffs: a definition map that cannot be enumerated falls back to the inventory', function () {
    var hostile = new Proxy({}, {
        ownKeys: function () { throw new Error('not enumerable'); }
    });
    var s = setup({ buffs: INV, buffDefs: hostile });
    assert.deepStrictEqual(names(s.buffs.speedBuffs()), ['GeneralSpeedBuff_A']);
});

t.test('mapCounts sums Adventure entries per resource', function () {
    var s = setup({
        buffs: [
            { type: 'Adventure', resource: 'AdvA', amount: 2 },
            { type: 'Adventure', resource: 'AdvA', amount: 1, uid: 'second' },
            { type: 'Adventure', resource: 'AdvB', amount: 4 },
            { type: 'Adventure', resource: '', amount: 9, uid: 'empty' },
            { type: 'GeneralSpeedBuff_A', amount: 5 }
        ]
    });
    assert.deepStrictEqual(plain(s.buffs.mapCounts()), { AdvA: 3, AdvB: 4 });
});

t.test('mapCounts without a player is empty and logs nothing', function () {
    var s = setup({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 2 }] });
    delete s.H.host.game.gi.mCurrentPlayer;
    s.H.clearLogs();
    assert.deepStrictEqual(plain(s.buffs.mapCounts()), {});
    assert.strictEqual(s.H.logs().length, 0);
});

t.test('amount still ignores resource-bound entries of the map type', function () {
    var s = setup({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 2 }] });
    assert.strictEqual(s.buffs.amount('Adventure'), 0);
});

t.test('amount is null when the star menu cannot be read', function () {
    var s = setup({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 4 }] });
    assert.strictEqual(s.buffs.amount('GeneralSpeedBuff_A'), 4);
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () { throw new Error('boom'); };
    assert.strictEqual(s.buffs.amount('GeneralSpeedBuff_A'), null);
});

// ---- reading the stock for actions ---------------------------------------------

var AC = require('../stubs/actions');

t.test('entry returns the uid object of a resource-bound entry', function () {
    var s = setup({ buffs: [
        { type: 'Adventure', resource: 'AdvA', amount: 0, uid: 'empty' },
        { type: 'Adventure', resource: 'AdvA', amount: 2, uid: 'full' },
        { type: 'Adventure', resource: 'AdvB', amount: 5, uid: 'other' }
    ] });
    var e = s.buffs.entry('Adventure', 'AdvA');
    assert.strictEqual(typeof e.uid, 'object');
    assert.strictEqual(e.uid.toKeyString(), 'full');
    assert.strictEqual(s.buffs.entry('Adventure', ''), null);
    assert.strictEqual(s.buffs.entry('Adventure', 'AdvZ'), null);
});

t.test('stock sums exactly the type and resource asked for', function () {
    var s = setup({ buffs: [
        { type: 'GeneralSpeedBuff_A', amount: 3 },
        { type: 'GeneralSpeedBuff_A', amount: 4, resource: 'Coal', uid: 'bound' },
        { type: 'Adventure', resource: 'AdvA', amount: 2 },
        { type: 'Adventure', resource: 'AdvA', amount: 1, uid: 'second' }
    ] });
    assert.strictEqual(s.buffs.stock('GeneralSpeedBuff_A', ''), 3);
    assert.strictEqual(s.buffs.stock('Adventure', 'AdvA'), 3);
    assert.strictEqual(s.buffs.stock('Adventure', 'AdvB'), 0);
});

t.test('stock and isRunning return null on an unreadable host', function () {
    var s = setup({ buffs: INV });
    var gi = s.H.host.game.gi;
    assert.strictEqual(s.buffs.isRunning('GeneralSpeedBuff_A'), null);
    gi.mZoneBuffManager = { isBuffRunning: function () { throw new Error('boom'); } };
    assert.strictEqual(s.buffs.isRunning('GeneralSpeedBuff_A'), null);
    gi.mZoneBuffManager = { isBuffRunning: function () { return true; } };
    assert.strictEqual(s.buffs.isRunning('GeneralSpeedBuff_A'), true);
    gi.mCurrentPlayer.getAvailableBuffs_vector = function () { throw new Error('boom'); };
    assert.strictEqual(s.buffs.stock('GeneralSpeedBuff_A', ''), null);
    assert.strictEqual(s.buffs.entry('GeneralSpeedBuff_A', ''), null);
    assert.strictEqual(s.buffs.inventory(), null);
    delete gi.mCurrentPlayer;
    assert.strictEqual(s.buffs.stock('GeneralSpeedBuff_A', ''), null);
});

// ---- action defs -----------------------------------------------------------------

// A booted setup with the packet recorder and simple stand-ins for the readers
// the defs use. env.onSend runs when a buff packet goes out.
function acting(o) {
    var s = setup(o);
    var sent = AC.wire(s.H);
    var env = { onSend: null, home: true, adventure: true, free: 10, own: [], buildings: {}, running: null };
    var gi = s.H.host.game.gi;
    var send = gi.SendServerAction;
    gi.SendServerAction = function () {
        send.apply(this, arguments);
        if (env.onSend) env.onSend(sent.actions[sent.actions.length - 1]);
    };
    gi.mZoneBuffManager = { isBuffRunning: function () { return env.running; } };
    s.S.core.zone.isHome = function () { return env.home; };
    s.S.core.zone.isAdventure = function () { return env.adventure; };
    // env.view replaces the whole zone view (a not-ok Result); otherwise the
    // view is ok and follows env.home.
    s.S.core.zone.view = function () {
        if (env.view) return env.view;
        return s.S.kernel.read.ok({ id: 1, home: env.home, adventure: env.adventure }, 1);
    };
    // Home-only prechecks ask the zone's homeRefusal(), which reads the host
    // through the kernel home check, so the host follows env as well: env.home
    // is isOnHomzone(), and a set env.view makes the viewed zone id unreadable.
    gi.isOnHomzone = function () { return env.home; };
    var zid = typeof gi.mCurrentViewedZoneID === 'number' ? gi.mCurrentViewedZoneID : 1;
    Object.defineProperty(gi, 'mCurrentViewedZoneID', {
        enumerable: true, configurable: true,
        get: function () { return env.view ? null : zid; },
        set: function (v) { zid = v; }
    });
    s.S.core.resources.freePopulation = function () { return env.free; };
    s.S.core.adventures.own = function () { return env.own; };
    s.S.core.buildings.byGrid = function (g) { return env.buildings[g] || null; };
    s.sent = sent;
    s.env = env;
    return s;
}

function run(s, def) {
    var res = null;
    s.S.core.actions.attempt(def, function (r) { res = r; });
    AC.drive(s.H);
    return res;
}

function breakStock(s) {
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () { throw new Error('boom'); };
}

t.test('speed buff uses grid 0 and verifies by isBuffRunning', function () {
    var buff = { type: 'GeneralSpeedBuff_A', amount: 2 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function () { s.env.running = true; };
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].p2, 0);
    assert.strictEqual(s.sent.actions[0].p3, 0);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'GeneralSpeedBuff_A');
});

t.test('speed and camp verify by a stock drop against the baseline', function () {
    var buff = { type: 'GeneralSpeedBuff_A', amount: 2 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function () { buff.amount -= 1; };
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);

    var c = { type: 'CampBuff', amount: 1 };
    var s2 = acting({ buffs: [c] });
    s2.env.buildings[500] = { getPlayerID: function () { return -1; } };
    s2.env.onSend = function () { c.amount -= 1; };
    var res2 = run(s2, s2.buffs.camp('CampBuff', 500));
    assert.strictEqual(res2.status, s2.S.ActionResult.Verified);
});

t.test('speed refuses a missing stock, a running buff and a non-speed name', function () {
    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 0 }] });
    assert.strictEqual(run(s, s.buffs.speed('GeneralSpeedBuff_A')).reason, 'no buff in stock');
    var s2 = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 1 }] });
    s2.env.running = true;
    assert.strictEqual(run(s2, s2.buffs.speed('GeneralSpeedBuff_A')).reason, 'buff already running');
    assert.strictEqual(run(s2, s2.buffs.speed('Other')).reason, 'not a speed buff');
    assert.strictEqual(s2.sent.actions.length, 0);
});

t.test('speed is refused while the stock cannot be read', function () {
    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 1 }] });
    breakStock(s);
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'buff stock unreadable');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('speed does not verify when the stock becomes unreadable after the send', function () {
    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 1 }] });
    s.env.onSend = function () { breakStock(s); };
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
});

t.test('camp buff is sent to the line target grid, never 8825', function () {
    var buff = { type: 'CampBuff', amount: 3 };
    var s = acting({ buffs: [buff] });
    s.env.buildings[500] = { getPlayerID: function () { return -1; } };
    s.env.onSend = function () { buff.amount -= 1; };
    run(s, s.buffs.camp('CampBuff', 500));
    assert.strictEqual(s.sent.actions[0].p2, 500);
    assert.notStrictEqual(s.sent.actions[0].p2, 8825);
});

t.test('camp refuses without a grid or an enemy building', function () {
    var s = acting({ buffs: [{ type: 'CampBuff', amount: 3 }] });
    assert.strictEqual(run(s, s.buffs.camp('CampBuff', 0)).reason, 'no target grid');
    assert.strictEqual(run(s, s.buffs.camp('CampBuff', 500)).reason, 'no enemy building at grid');
    s.env.buildings[500] = { getPlayerID: function () { return 0; } };
    assert.strictEqual(run(s, s.buffs.camp('CampBuff', 500)).reason, 'no enemy building at grid');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('camp does not verify while the stock cannot be read', function () {
    var buff = { type: 'CampBuff', amount: 3 };
    var s = acting({ buffs: [buff] });
    s.env.buildings[500] = { getPlayerID: function () { return -1; } };
    s.env.onSend = function () { buff.amount -= 1; breakStock(s); };
    var res = run(s, s.buffs.camp('CampBuff', 500));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
});

t.test('population sends exactly the requested amount', function () {
    var buff = { type: 'AddResource', resource: 'Population', amount: 500 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    run(s, s.buffs.population(120));
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].p2, 8825);
    assert.strictEqual(s.sent.actions[0].p3, 120);
});

t.test('population verified by free population', function () {
    var buff = { type: 'AddResource', resource: 'Population', amount: 500 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function (a) { s.env.free += a.p3; };
    var res = run(s, s.buffs.population(120));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
});

t.test('population uses the resource name from core.resources', function () {
    var buff = { type: 'AddResource', resource: 'Coins', amount: 50 };
    var s = acting({ buffs: [buff] });
    var prev = s.S.core.resources.POPULATION;
    s.S.core.resources.POPULATION = 'Coins';
    try {
        s.env.onSend = function (a) { s.env.free += a.p3; };
        var res = run(s, s.buffs.population(10));
        assert.strictEqual(res.status, s.S.ActionResult.Verified);
        assert.strictEqual(s.sent.actions.length, 1);
        assert.strictEqual(s.sent.actions[0].p3, 10);
    } finally {
        s.S.core.resources.POPULATION = prev;
    }
});

t.test('population refuses a bad amount, a short stock and unreadable readers', function () {
    var s = acting({ buffs: [{ type: 'AddResource', resource: 'Population', amount: 50 }] });
    assert.strictEqual(run(s, s.buffs.population(0)).reason, 'invalid amount');
    assert.strictEqual(run(s, s.buffs.population(1.5)).reason, 'invalid amount');
    assert.strictEqual(run(s, s.buffs.population(51)).reason, 'not enough in stock');
    s.env.free = null;
    assert.strictEqual(run(s, s.buffs.population(10)).reason, 'free population unreadable');
    breakStock(s);
    s.env.free = 10;
    assert.strictEqual(run(s, s.buffs.population(10)).reason, 'buff stock unreadable');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('population does not verify while both readers fail after the send', function () {
    var s = acting({ buffs: [{ type: 'AddResource', resource: 'Population', amount: 50 }] });
    s.env.onSend = function () { s.env.free = null; breakStock(s); };
    var res = run(s, s.buffs.population(10));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
});

t.test('map start refuses off home and verifies by own open adventures', function () {
    var buff = { type: 'Adventure', resource: 'AdvA', amount: 2 };
    var s = acting({ buffs: [buff] });
    s.env.home = false;
    assert.strictEqual(run(s, s.buffs.map('AdvA')).reason, 'not on the home island');
    assert.strictEqual(s.sent.actions.length, 0);

    s.env.home = true;
    s.env.onSend = function () { s.env.own = [{ name: 'AdvA', zoneId: 1 }]; };
    var res = run(s, s.buffs.map('AdvA'));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions[0].p2, 8825);
    assert.strictEqual(s.sent.actions[0].p3, 0);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'Adventure');
});

t.test('map start refuses an empty stock and unreadable stock or adventures', function () {
    var s = acting({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 0 }] });
    assert.strictEqual(run(s, s.buffs.map('AdvA')).reason, 'no map in stock');
    breakStock(s);
    assert.strictEqual(run(s, s.buffs.map('AdvA')).reason, 'map stock unreadable');
    var s2 = acting({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 1 }] });
    s2.env.own = null;
    assert.strictEqual(run(s2, s2.buffs.map('AdvA')).reason, 'adventures unreadable');
    assert.strictEqual(s2.sent.actions.length, 0);
});

t.test('map start does not verify while own adventures cannot be read and stock is unchanged', function () {
    var s = acting({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 2 }] });
    s.env.onSend = function () { s.env.own = null; };
    var res = run(s, s.buffs.map('AdvA'));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
});

// The final log line of a map start names the stock and open count before and
// after, so an unseen start shows what the game did.
function mapLine(s, level) {
    var lines = s.H.logs().filter(function (l) {
        return l.level === level && l.category === 'buffs' && /start map AdvA/.test(l.args.join(' '));
    });
    assert.ok(lines.length >= 1, 'no start map line');
    return lines[lines.length - 1].args.join(' ');
}

t.test('map start: an unseen start logs stock and open before and after, unchanged', function () {
    var s = acting({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 2 }] });
    var res = run(s, s.buffs.map('AdvA'));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.ok(/; stock 2 -> 2, open 0 -> 0$/.test(mapLine(s, 'warn')), mapLine(s, 'warn'));
});

t.test('map start: a verified start logs the stock drop and the new open map', function () {
    var buff = { type: 'Adventure', resource: 'AdvA', amount: 2 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function () {
        buff.amount = 1;
        s.env.own = [{ name: 'AdvA', zoneId: 1 }];
    };
    var res = run(s, s.buffs.map('AdvA'));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.ok(/; stock 2 -> 1, open 0 -> 1$/.test(mapLine(s, 'log')), mapLine(s, 'log'));
});

t.test('map start: a refused start logs without a baseline, with question marks', function () {
    var s = acting({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 0 }] });
    var res = run(s, s.buffs.map('AdvA'));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.ok(/; stock [?] -> 0, open [?] -> 0$/.test(mapLine(s, 'warn')), mapLine(s, 'warn'));
});

t.test('population refuses when no single stack holds the amount', function () {
    var s = acting({ buffs: [
        { type: 'AddResource', resource: 'Population', amount: 20, uid: 'a' },
        { type: 'AddResource', resource: 'Population', amount: 20, uid: 'b' }
    ] });
    assert.strictEqual(run(s, s.buffs.population(30)).reason, 'no single stack of 30');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('entry skips empty and resource-bound entries; population needs one stack of the amount', function () {
    var e = setup({ buffs: [
        { type: 'GeneralSpeedBuff_A', amount: 0, uid: 'empty' },
        { type: 'GeneralSpeedBuff_A', resource: 'X', amount: 5, uid: 'bound' },
        { type: 'GeneralSpeedBuff_A', amount: 3, uid: 'plain' }
    ] });
    assert.strictEqual(e.buffs.entry('GeneralSpeedBuff_A').uid.toKeyString(), 'plain');
    assert.strictEqual(e.buffs.entry('GeneralSpeedBuff_A', 'X').uid.toKeyString(), 'bound');

    var s = acting({ buffs: [
        { type: 'AddResource', resource: 'Population', amount: 3, uid: 'a' },
        { type: 'AddResource', resource: 'Population', amount: 3, uid: 'b' }
    ] });
    assert.strictEqual(run(s, s.buffs.population(4)).reason, 'no single stack of 4');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('population sends from the stack that holds at least the amount', function () {
    var s = acting({ buffs: [
        { type: 'AddResource', resource: 'Population', amount: 5, uid: 'small' },
        { type: 'AddResource', resource: 'Population', amount: 25, uid: 'big' }
    ] });
    run(s, s.buffs.population(20));
    assert.ok(s.sent.actions.length >= 1);
    assert.strictEqual(s.sent.actions[0].p3, 20);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'big');
});

t.test('populationStock returns the total and largest stack, null when unreadable', function () {
    var s = acting({ buffs: [
        { type: 'AddResource', resource: 'Population', amount: 20, uid: 'a' },
        { type: 'AddResource', resource: 'Population', amount: 35, uid: 'b' },
        { type: 'AddResource', resource: 'Coins', amount: 99, uid: 'c' }
    ] });
    assert.deepStrictEqual(plain(s.buffs.populationStock()), { total: 55, largest: 35 });
    breakStock(s);
    assert.strictEqual(s.buffs.populationStock(), null);
});

// ---- adventure items and buff targets --------------------------------------------

t.test('adventureItem refuses each bad input before sending', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 5 }] });
    assert.strictEqual(run(s, s.buffs.adventureItem('ItemA', 0, 1)).reason, 'no target grid');
    assert.strictEqual(run(s, s.buffs.adventureItem('ItemA', 7, 0)).reason, 'invalid amount');
    assert.strictEqual(run(s, s.buffs.adventureItem('ItemA', 7, 1.5)).reason, 'invalid amount');
    assert.strictEqual(run(s, s.buffs.adventureItem('ItemA', 7, 6)).reason, 'not enough in stock');
    s.env.adventure = false;
    assert.strictEqual(run(s, s.buffs.adventureItem('ItemA', 7, 1)).reason, 'not on an adventure');
    s.env.adventure = true;
    breakStock(s);
    assert.strictEqual(run(s, s.buffs.adventureItem('ItemA', 7, 1)).reason, 'buff stock unreadable');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('adventureItem sends action 61 with grid, amount and uid, verified on a stock drop', function () {
    var buff = { type: 'ItemA', amount: 20 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    var def = s.buffs.adventureItem('ItemA', 7, 10);
    assert.strictEqual(def.label, 'item ItemA x10 -> 7');
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].p2, 7);
    assert.strictEqual(s.sent.actions[0].p3, 10);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'ItemA');
    assert.strictEqual(def.describe({ stock: 20 }), 'stock 20 -> 10');
});

t.test('adventureItem is not verified without a stock drop', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20 }] });
    var def = s.buffs.adventureItem('ItemA', 7, 10);
    var res = run(s, def);
    assert.notStrictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(def.dropped(), null);
});

t.test('dropped is null before a verified check and the observed drop after it', function () {
    var buff = { type: 'ItemA', amount: 20 };
    var s = acting({ buffs: [buff] });
    var def = s.buffs.adventureItem('ItemA', 7, 10);
    assert.strictEqual(def.dropped(), null);
    // The game takes only what the grid still needs: 4 of the 10 offered.
    s.env.onSend = function () { buff.amount -= 4; };
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(def.dropped(), 4);
});

t.test('adventureItem sends the entry its precheck read, never a third star-menu read', function () {
    var buff = { type: 'ItemA', amount: 20 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    var reads = 0;
    // Reads 1 and 2 are the precheck and the baseline; the bridge misses the
    // member on the third, where the old send looked the entry up again.
    player.getAvailableBuffs_vector = function () {
        reads++;
        return reads === 3 ? undefined : menu.apply(this, arguments);
    };
    var def = s.buffs.adventureItem('ItemA', 7, 10);
    // No retry to rescue a missed read: the loader runs the grid send this way.
    def.retries = 0;
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'ItemA');
});

t.test('adventureItem with an entry that has no unique id sends nothing and says so', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20 }] });
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        for (var i = 0; i < vec.length; i++) vec[i].GetUniqueId = function () { return null; };
        return vec;
    };
    s.H.clearLogs();
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
    var warns = s.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'buffs' && JSON.stringify(l).indexOf('no unique id') !== -1;
    });
    assert.strictEqual(warns.length, 1);
});

t.test('adventureItem: a packet that cannot be sent is a real failure', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20 }] });
    s.H.host.game.gi.SendServerAction = function () { throw new Error('boom'); };
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.reason, 'send failed');
});

t.test('targetsOf splits and trims the target description', function () {
    var s = setup({ buffs: [], buffDefs: {
        ItemA: { GetTargetDescription_string: function () { return ' Foo , Bar,, Baz '; } }
    } });
    assert.deepStrictEqual(plain(s.buffs.targetsOf('ItemA')), ['Foo', 'Bar', 'Baz']);
});

t.test('targetsOf is empty when the def or the method is missing', function () {
    var s = setup({ buffs: [], buffDefs: { ItemA: {} } });
    assert.deepStrictEqual(plain(s.buffs.targetsOf('ItemA')), []);
    assert.deepStrictEqual(plain(s.buffs.targetsOf('Missing')), []);
    var s2 = setup({ buffs: [], buffDefs: null });
    assert.deepStrictEqual(plain(s2.buffs.targetsOf('ItemA')), []);
});

// A building stand-in the precheck can name.
function standing(nm) {
    return { GetBuildingName_string: function () { return nm; } };
}

function notSentWarns(s, text) {
    return s.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'buffs' && JSON.stringify(l).indexOf(text) !== -1;
    });
}

t.test('adventureItem refuses a stock split so that no single stack holds the amount', function () {
    var s = acting({ buffs: [
        { type: 'ItemA', amount: 6, uid: 'a' },
        { type: 'ItemA', amount: 4, uid: 'b' }
    ] });
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'no single stack of 10');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('adventureItem sends from the stack that holds the amount', function () {
    var big = { type: 'ItemA', amount: 10, uid: 'b' };
    var s = acting({ buffs: [{ type: 'ItemA', amount: 4, uid: 'a' }, big] });
    s.env.onSend = function (a) { big.amount -= a.p3; };
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].p3, 10);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'b');
});

t.test('adventureItem: another building at the grid than the one chosen on sends nothing', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20 }] });
    s.env.buildings[7] = standing('B');
    s.H.clearLogs();
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10, { building: 'A' }));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
    assert.strictEqual(notSentWarns(s, 'was A, now B').length, 1);
});

t.test('adventureItem: a building chosen but gone from the grid sends nothing', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20 }] });
    s.H.clearLogs();
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10, { building: 'A' }));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
    assert.strictEqual(notSentWarns(s, 'was A, now none').length, 1);
});

t.test('adventureItem: an empty grid chosen and still empty sends', function () {
    var buff = { type: 'ItemA', amount: 20 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10, { building: '' }));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('adventureItem: the building chosen still standing sends', function () {
    var buff = { type: 'ItemA', amount: 20 };
    var s = acting({ buffs: [buff] });
    s.env.buildings[7] = standing('A');
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10, { building: 'A' }));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('adventureItem: a grid read that throws counts as no building and sends nothing', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20 }] });
    s.S.core.buildings.byGrid = function () { throw new Error('boom'); };
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10, { building: 'A' }));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('adventureItem without opts reads no building', function () {
    var buff = { type: 'ItemA', amount: 20 };
    var s = acting({ buffs: [buff] });
    var reads = 0;
    s.S.core.buildings.byGrid = function () { reads++; return standing('Z'); };
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    var res = run(s, s.buffs.adventureItem('ItemA', 7, 10));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(reads, 0);
});

t.test('stack returns the total and largest stack of exactly the type and resource', function () {
    var s = acting({ buffs: [
        { type: 'ItemA', amount: 6, uid: 'a' },
        { type: 'ItemA', amount: 4, uid: 'b' },
        { type: 'ItemA', amount: 9, resource: 'Coal', uid: 'c' },
        { type: 'ItemB', amount: 50, uid: 'd' }
    ] });
    assert.deepStrictEqual(plain(s.buffs.stack('ItemA', '')), { total: 10, largest: 6 });
    assert.deepStrictEqual(plain(s.buffs.stack('ItemA', 'Coal')), { total: 9, largest: 9 });
    assert.deepStrictEqual(plain(s.buffs.stack('ItemZ', '')), { total: 0, largest: 0 });
    breakStock(s);
    assert.strictEqual(s.buffs.stack('ItemA', ''), null);
});

t.test('adventureTarget: name match, no match, and an empty definition', function () {
    var s = setup({ buffs: [], buffDefs: {
        Named: bdef(0, 'Bakery, IronMine'),
        Other: bdef(0, 'Bakery'),
        Empty: bdef(0, '')
    } });
    var named = plain(s.buffs.adventureTarget('Named', 'IronMine'));
    assert.deepStrictEqual(named.targets, ['Bakery', 'IronMine']);
    assert.strictEqual(named.group, '');
    assert.strictEqual(named.via, 'name');
    assert.strictEqual(s.buffs.adventureTarget('Other', 'IronMine').via, null);
    var empty = plain(s.buffs.adventureTarget('Empty', 'IronMine'));
    assert.deepStrictEqual(empty.targets, []);
    assert.strictEqual(empty.group, '');
    assert.strictEqual(empty.via, null);
    // No building standing: nothing to relate the definition to.
    assert.strictEqual(s.buffs.adventureTarget('Named', '').via, null);
});

t.test('adventureTarget reaches a building through the target group', function () {
    var s = setup({ buffs: [], buffDefs: { Grouped: bdef(0, '', 'Mines') } });
    withGroups(s);
    assert.strictEqual(s.buffs.adventureTarget('Grouped', 'IronMine').group, 'Mines');
    assert.strictEqual(s.buffs.adventureTarget('Grouped', 'IronMine').via, 'group');
    assert.strictEqual(s.buffs.adventureTarget('Grouped', 'Bakery').via, null);
});

// ---- building production buffs ------------------------------------------------

var Z = require('../stubs/zone');

// A buff definition: type is GetBuffType (omitted when undefined), targets the
// target description, group the target group.
function bdef(type, targets, group) {
    var d = {
        GetTargetDescription_string: function () { return targets || ''; },
        GetTargetGroup_string:       function () { return group || ''; }
    };
    if (typeof type === 'number') d.GetBuffType = function () { return type; };
    return d;
}

// The shared stub answers null for the target-group definition, so the group
// lookup is wrapped here: group 'Mines' contains IronMine only.
function withGroups(s) {
    var game = s.H.host.game;
    var prev = game.def;
    game.def = function (name) {
        if (name === 'BuffSystem.cBuffDefinition') {
            return { targetGroups: { groupContains: function (g, n) { return g === 'Mines' && n === 'IronMine'; } } };
        }
        return prev.apply(this, arguments);
    };
}

var BDEFS = {
    ByName:     bdef(0, 'Bakery, IronMine'),
    ByWorkyard: bdef(0, 'Workyard'),
    ByGroup:    bdef(0, '', 'Mines'),
    Elsewhere:  bdef(0, 'Bakery'),
    Military:   bdef(1, 'IronMine'),
    ZoneBuff:   bdef(8, 'IronMine'),
    SkinBuff:   bdef(4, 'Workyard'),
    NoType:     bdef(undefined, 'IronMine')
};

t.test('buildingBuffs: name, Workyard and group matches, type 0 only', function () {
    var s = setup({ buffs: [{ type: 'ByName', amount: 2 }], buffDefs: BDEFS }, function (cat, key) {
        var labels = { ByName: 'A', ByGroup: 'B', ByWorkyard: 'C' };
        return cat === 'RES' && labels[key] ? labels[key] : key;
    });
    withGroups(s);
    var list = s.buffs.buildingBuffs('IronMine', true);
    assert.deepStrictEqual(names(list), ['ByName', 'ByGroup', 'ByWorkyard']);
    assert.deepStrictEqual(plain(list.map(function (e) { return e.via; })), ['name', 'group', 'workyard']);
    assert.strictEqual(list[0].label, 'A');
    assert.strictEqual(list[0].amount, 2);
    assert.strictEqual(list[1].group, 'Mines');
    assert.deepStrictEqual(plain(list[0].targets), ['Bakery', 'IronMine']);
    assert.strictEqual(s.buffs.buildingBuffMatch('ByGroup', 'IronMine', true), true);
    assert.strictEqual(s.buffs.buildingBuffMatch('Elsewhere', 'IronMine', true), false);
    assert.strictEqual(s.buffs.buildingBuffMatch('Military', 'IronMine', true), false);
    // A mine outside the group only gets the Workyard buff.
    assert.deepStrictEqual(names(s.buffs.buildingBuffs('CoalMine', true)), ['ByWorkyard']);
});

t.test('buildingBuffs: zone (8) and skin (4) are candidates but not offered', function () {
    var s = setup({ buffs: [], buffDefs: BDEFS });
    var cand = s.buffs.buildingBuffCandidates('IronMine', true);
    var byName = {};
    cand.forEach(function (e) { byName[e.name] = e; });
    assert.strictEqual(byName.ZoneBuff.offered, false);
    assert.strictEqual(byName.ZoneBuff.buffType, 8);
    assert.strictEqual(byName.ZoneBuff.reason, 'buff type 8');
    assert.strictEqual(byName.SkinBuff.offered, false);
    assert.strictEqual(byName.SkinBuff.reason, 'buff type 4');
    assert.strictEqual(byName.Military.reason, 'buff type 1');
    assert.strictEqual(byName.NoType.offered, false);
    assert.strictEqual(byName.NoType.buffType, null);
    assert.strictEqual(byName.NoType.reason, 'buff type unreadable');
    assert.strictEqual(byName.ByName.reason, '');
    assert.strictEqual(byName.Elsewhere, undefined);
    // The group lookup fails on the shared stub, so it never matches.
    assert.strictEqual(byName.ByGroup, undefined);
    assert.strictEqual(s.buffs.buffTypeOf('ZoneBuff'), 8);
    assert.strictEqual(s.buffs.buffTypeOf('Missing'), null);
    assert.deepStrictEqual(names(s.buffs.buildingBuffs('IronMine', true)), ['ByName', 'ByWorkyard']);
});

t.test('buildingBuffs: Workyard only when workyard is true', function () {
    var s = setup({ buffs: [], buffDefs: BDEFS });
    assert.deepStrictEqual(names(s.buffs.buildingBuffs('IronMine', false)), ['ByName']);
    assert.deepStrictEqual(names(s.buffs.buildingBuffs('CoalMine', false)), []);
    assert.deepStrictEqual(names(s.buffs.buildingBuffs('CoalMine', true)), ['ByWorkyard']);
});

t.test('buildingBuffs: undefined-definition inventory entries are skipped; out-of-stock listed with 0', function () {
    var s = setup({
        buffs: [{ type: 'NoDef', amount: 3 }, { type: 'Stocked', amount: 4 }],
        buffDefs: { Stocked: bdef(0, 'Workyard'), Empty: bdef(0, 'Workyard') }
    });
    var list = s.buffs.buildingBuffs('IronMine', true);
    assert.deepStrictEqual(names(list), ['Empty', 'Stocked']);
    assert.strictEqual(list[0].amount, 0);
    assert.strictEqual(list[1].amount, 4);
    var s2 = setup({ buffs: [{ type: 'NoDef', amount: 3 }], buffDefs: null });
    assert.deepStrictEqual(names(s2.buffs.buildingBuffCandidates('IronMine', true)), []);
});

// A home-island setup with one IronMine at grid 12 that may take a buff.
function mineActing(stockAmount) {
    var buff = { type: 'MineBuff', amount: stockAmount, uid: 'u1' };
    var s = acting({ buffs: [buff], buffDefs: { MineBuff: bdef(0, 'Workyard'), OtherBuff: bdef(0, 'Bakery') } });
    s.mine = Z.building({ name: 'IronMine', grid: 12, productionState: 0 });
    s.env.buildings[12] = s.mine;
    s.stockEntry = buff;
    return s;
}

t.test('building def sends 61 to the building grid with the entry uid and verifies on productionBuff', function () {
    var s = mineActing(2);
    s.env.onSend = function () { s.mine.productionBuff = {}; };
    var def = s.buffs.building('MineBuff', 12, 'IronMine', true);
    assert.strictEqual(def.label, 'building buff MineBuff -> IronMine 12');
    assert.strictEqual(def.retries, 0);
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].p2, 12);
    assert.strictEqual(s.sent.actions[0].p3, 0);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'u1');
    assert.strictEqual(def.describe(def.baseline()), 'stock 2 -> 2');
});

t.test('building def is not verified by a stock drop alone and never sends twice', function () {
    var s = mineActing(2);
    s.env.onSend = function () { s.stockEntry.amount -= 1; };
    var res = run(s, s.buffs.building('MineBuff', 12, 'IronMine', true));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.unseen, true);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('building def refuses off home, unmatched buff, empty stock, changed building and a blocked building', function () {
    var s = mineActing(2);
    function reason(name, grid) {
        return run(s, s.buffs.building(name || 'MineBuff', typeof grid === 'number' ? grid : 12, 'IronMine', true)).reason;
    }
    s.env.home = false;
    assert.strictEqual(reason(), 'not on the home island');
    s.env.home = true;
    assert.strictEqual(reason('MineBuff', 0), 'no target grid');
    assert.strictEqual(reason('OtherBuff'), 'buff does not target IronMine');
    assert.strictEqual(run(s, s.buffs.building('MineBuff', 12, 'IronMine', false)).reason,
        'buff does not target IronMine');
    s.env.buildings[12] = Z.building({ name: 'CoalMine', grid: 12, productionState: 0 });
    assert.strictEqual(reason(), 'building changed');
    s.env.buildings[12] = null;
    assert.strictEqual(reason(), 'building changed');
    s.env.buildings[12] = Z.building({ name: 'IronMine', grid: 12, productionState: 0, productionBuff: {} });
    assert.strictEqual(reason(), 'already buffed');
    s.env.buildings[12] = Z.building({ name: 'IronMine', grid: 12, productionState: 0, upgrading: true });
    assert.strictEqual(reason(), 'upgrading');
    s.env.buildings[12] = Z.building({ name: 'IronMine', grid: 12, productionState: 2 });
    assert.strictEqual(reason(), 'not producing (state 2)');
    s.stockEntry.amount = 0;
    assert.strictEqual(reason(), 'no buff in stock');
    breakStock(s);
    assert.strictEqual(reason(), 'buff stock unreadable');
    assert.strictEqual(s.sent.actions.length, 0);
});

// Replaces the star menu with hand-made entries so single reads can fail.
function rawMenu(s, items) {
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () { return items; };
}

function rawEntry(type, amount) {
    return {
        amount: amount,
        GetType: function () { return type; },
        GetResourceName_string: function () { return ''; },
        GetUniqueId: function () { return hostStubs.uid('u'); }
    };
}

t.test('stock is unreadable while a matching entry amount is not a number', function () {
    var s = setup({ buffs: [] });
    rawMenu(s, [rawEntry('A', 3), rawEntry('A', undefined)]);
    assert.strictEqual(s.buffs.stock('A', ''), null);
    assert.strictEqual(s.buffs.amount('A'), null);
    assert.strictEqual(s.buffs.entry('A', '').amount, 3);
});

t.test('stock is unreadable while an entry type cannot be read', function () {
    var s = setup({ buffs: [] });
    var broken = rawEntry('A', 3);
    broken.GetType = function () { throw new Error('boom'); };
    rawMenu(s, [rawEntry('A', 3), broken]);
    assert.strictEqual(s.buffs.stock('A', ''), null);
});

t.test('a star menu that is no list is unreadable, an empty one reads 0', function () {
    var s = setup({ buffs: [] });
    rawMenu(s, { odd: true });
    assert.strictEqual(s.buffs.stock('A', ''), null);
    assert.strictEqual(s.buffs.inventory(), null);
    rawMenu(s, []);
    assert.strictEqual(s.buffs.stock('A', ''), 0);
});

t.test('a bad entry of another type does not hide this stock', function () {
    var s = setup({ buffs: [] });
    rawMenu(s, [rawEntry('A', 3), rawEntry('B', 'x')]);
    assert.strictEqual(s.buffs.stock('A', ''), 3);
});

t.test('building def reports the stock pair when it ran alone', function () {
    var s = mineActing(5);
    var def = s.buffs.building('MineBuff', 12, 'IronMine', true);
    var base = def.baseline();
    s.stockEntry.amount = 4;
    assert.strictEqual(def.describe(base), 'stock 5 -> 4');
});

t.test('two overlapping building applies report the current stock, not a pair', function () {
    var s = mineActing(5);
    var d1 = s.buffs.building('MineBuff', 12, 'IronMine', true);
    var d2 = s.buffs.building('MineBuff', 12, 'IronMine', true);
    var b1 = d1.baseline();
    s.stockEntry.amount = 4;
    var b2 = d2.baseline();
    s.stockEntry.amount = 3;
    var t1 = d1.describe(b1);
    var t2 = d2.describe(b2);
    assert.ok(t1.indexOf('stock 3 now (other applies of this buff overlapped)') >= 0);
    assert.ok(t2.indexOf('now (other applies of this buff overlapped)') >= 0);
    assert.ok(t1.indexOf('->') < 0 && t2.indexOf('->') < 0);
});

t.test('a refused building apply adds no stock text', function () {
    var s = mineActing(0);
    var def = s.buffs.building('MineBuff', 12, 'IronMine', true);
    assert.strictEqual(def.describe(undefined), '');
    assert.strictEqual(run(s, def).reason, 'no buff in stock');
});

// ---- read passes ----------------------------------------------------------------

// BDEFS with counters on the target description, the star menu and the group
// lookup, so a test can count host reads.
function countedWorld() {
    var counts = { targetDesc: 0, menu: 0, group: {} };
    var defs = {};
    Object.keys(BDEFS).forEach(function (k) {
        var d = BDEFS[k];
        var c = {};
        Object.keys(d).forEach(function (m) { c[m] = d[m]; });
        c.GetTargetDescription_string = function () { counts.targetDesc++; return d.GetTargetDescription_string(); };
        defs[k] = c;
    });
    var s = setup({ buffs: [{ type: 'ByName', amount: 2 }, { type: 'NoDef', amount: 1 }], buffDefs: defs });
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () { counts.menu++; return menu.apply(this, arguments); };
    var game = s.H.host.game;
    var prev = game.def;
    game.def = function (name) {
        if (name === 'BuffSystem.cBuffDefinition') {
            return { targetGroups: { groupContains: function (g, n) {
                var key = g + '|' + n;
                counts.group[key] = (counts.group[key] || 0) + 1;
                return g === 'Mines' && n === 'IronMine';
            } } };
        }
        return prev.apply(this, arguments);
    };
    s.counts = counts;
    s.defCount = Object.keys(defs).length;
    return s;
}

var PASS_BUILDINGS = [['IronMine', true], ['CoalMine', true], ['Bakery', false]];

t.test('buildingBuffCandidates inside a pass equals the result outside one', function () {
    var s = countedWorld();
    var outside = PASS_BUILDINGS.map(function (b) { return plain(s.buffs.buildingBuffCandidates(b[0], b[1])); });
    var inside = s.S.kernel.hostRead.pass(function () {
        return PASS_BUILDINGS.map(function (b) { return plain(s.buffs.buildingBuffCandidates(b[0], b[1])); });
    });
    assert.deepStrictEqual(inside, outside);
    assert.ok(outside[0].length > 0);
});

t.test('in one pass, candidates for three buildings read each definition and the star menu once', function () {
    var s = countedWorld();
    s.S.kernel.hostRead.pass(function () {
        PASS_BUILDINGS.forEach(function (b) { s.buffs.buildingBuffCandidates(b[0], b[1]); });
        s.buffs.buildingBuffCandidates('IronMine', true);
    });
    assert.ok(s.counts.targetDesc <= s.defCount, 'targetDesc ' + s.counts.targetDesc);
    assert.strictEqual(s.counts.menu, 1);
    Object.keys(s.counts.group).forEach(function (k) {
        assert.strictEqual(s.counts.group[k], 1, k);
    });
    assert.ok(Object.keys(s.counts.group).length > 0);
});

t.test('outside a pass every candidate call reads the definitions again', function () {
    var s = countedWorld();
    s.buffs.buildingBuffCandidates('IronMine', true);
    var first = s.counts.targetDesc;
    s.buffs.buildingBuffCandidates('IronMine', true);
    assert.strictEqual(first, s.defCount);
    assert.strictEqual(s.counts.targetDesc, 2 * first);
    assert.ok(s.counts.menu >= 2);
    assert.ok(s.counts.group['Mines|IronMine'] >= 2);
});

t.test('a candidate cannot change the shared target table of a pass', function () {
    var s = countedWorld();
    s.S.kernel.hostRead.pass(function () {
        function byName(list) {
            return list.filter(function (e) { return e.name === 'ByName'; })[0];
        }
        byName(s.buffs.buildingBuffCandidates('IronMine', true)).targets.push('Other');
        var again = byName(s.buffs.buildingBuffCandidates('IronMine', true));
        assert.deepStrictEqual(plain(again.targets), ['Bakery', 'IronMine']);
    });
});

// ---- the star-menu member is read once per read ----------------------------------

t.test('stock reads the available-buffs member once, and a missing member is unreadable', function () {
    var s = setup({ buffs: INV });
    var player = s.H.host.game.gi.mCurrentPlayer;
    var reads = 0;
    var menu = player.getAvailableBuffs_vector;
    Object.defineProperty(player, 'getAvailableBuffs_vector', {
        configurable: true,
        get: function () { reads++; return menu; }
    });
    assert.strictEqual(s.buffs.stock('GeneralSpeedBuff_A', ''), 5);
    assert.strictEqual(reads, 1);
    delete player.getAvailableBuffs_vector;
    assert.strictEqual(s.buffs.stock('GeneralSpeedBuff_A', ''), null);
});

// ---- one consistent read per call and unknown counts -----------------------------

// A hand-made entry bound to a resource, for map and population entries.
function rawBound(type, resource, amount) {
    var e = rawEntry(type, amount);
    e.GetResourceName_string = function () { return resource; };
    return e;
}

// Wraps the star menu so every read is counted.
function countMenu(s) {
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    var c = { n: 0 };
    player.getAvailableBuffs_vector = function () { c.n++; return menu.apply(this, arguments); };
    return c;
}

t.test('a flip during buildingBuffCandidates gives one consistent read', function () {
    var s = setup({ buffs: [], buffDefs: { A: bdef(0, 'Workyard'), B: bdef(0, 'Workyard') } });
    var reads = 0;
    var flipped = false;
    var a = rawEntry('A', 3);
    a.GetType = function () { return flipped ? undefined : 'A'; };
    var items = [a, rawEntry('B', 2)];
    // Entry 0's type is unreadable on every second read of the menu.
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () {
        reads++;
        flipped = reads % 2 === 0;
        return items;
    };
    var sawNull = false;
    var sawNumber = false;
    for (var k = 0; k < 6; k++) {
        var list = s.buffs.buildingBuffCandidates('IronMine', true);
        assert.strictEqual(list.length, 2);
        var nulls = list.filter(function (e) { return e.amount === null; }).length;
        var nums = list.filter(function (e) { return typeof e.amount === 'number'; }).length;
        assert.ok(nulls === list.length || nums === list.length, 'call ' + k + ' mixed');
        if (nulls) sawNull = true;
        if (nums) sawNumber = true;
    }
    assert.ok(sawNull && sawNumber);
});

t.test('buildingBuffCandidates reads the star menu once per call outside a pass', function () {
    var s = countedWorld();
    s.buffs.buildingBuffCandidates('IronMine', true);
    assert.strictEqual(s.counts.menu, 1);
    s.buffs.buildingBuffCandidates('CoalMine', true);
    assert.strictEqual(s.counts.menu, 2);
    assert.strictEqual(s.S.kernel.hostRead.inPass(), false);
});

t.test('speedBuffs reads the star menu once per call outside a pass', function () {
    var s = setup({ buffs: INV, buffDefs: { GeneralSpeedBuff_A: {}, GeneralSpeedBuff_B: {} } });
    var c = countMenu(s);
    var list = s.buffs.speedBuffs();
    assert.strictEqual(list.length, 2);
    assert.strictEqual(c.n, 1);
    s.buffs.speedBuffs();
    assert.strictEqual(c.n, 2);
    assert.strictEqual(s.S.kernel.hostRead.inPass(), false);
});

t.test('speedBuffs amounts are null while the stock is unreadable', function () {
    var s = setup({ buffs: [], buffDefs: { GeneralSpeedBuff_A: {} } });
    rawMenu(s, [rawEntry('GeneralSpeedBuff_A', undefined)]);
    assert.strictEqual(s.buffs.speedBuffs()[0].amount, null);
});

t.test('mapCounts is null on an unreadable menu, a bad map entry or an unreadable type', function () {
    var s = setup({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 2 }] });
    breakStock(s);
    assert.strictEqual(s.buffs.mapCounts(), null);
    rawMenu(s, [rawBound('Adventure', 'AdvA', 2), rawBound('Adventure', 'AdvB', undefined)]);
    assert.strictEqual(s.buffs.mapCounts(), null);
    var broken = rawEntry('X', 1);
    broken.GetType = function () { throw new Error('boom'); };
    rawMenu(s, [rawBound('Adventure', 'AdvA', 2), broken]);
    assert.strictEqual(s.buffs.mapCounts(), null);
});

t.test('mapCounts keeps the counts beside a bad entry of another type', function () {
    var s = setup({ buffs: [] });
    rawMenu(s, [rawBound('Adventure', 'AdvA', 2), rawEntry('B', 'x')]);
    assert.deepStrictEqual(plain(s.buffs.mapCounts()), { AdvA: 2 });
});

t.test('inventory items carry the bad flag', function () {
    var s = setup({ buffs: [] });
    rawMenu(s, [rawEntry('A', 3), rawEntry('B', 'x')]);
    var inv = s.buffs.inventory();
    assert.strictEqual(inv[0].bad, false);
    assert.strictEqual(inv[1].bad, true);
});

t.test('populationStock is null while a population entry is bad', function () {
    var s = setup({ buffs: [] });
    var res = s.S.core.resources.POPULATION;
    rawMenu(s, [rawBound('AddResource', res, 20), rawBound('AddResource', res, undefined)]);
    assert.strictEqual(s.buffs.populationStock(), null);
    rawMenu(s, [rawBound('AddResource', res, 20), rawEntry('B', 'x')]);
    assert.deepStrictEqual(plain(s.buffs.populationStock()), { total: 20, largest: 20 });
});

t.test('buildingBuffMatch equals the candidate scan for every name', function () {
    var s = setup({ buffs: [{ type: 'ByName', amount: 2 }], buffDefs: BDEFS });
    withGroups(s);
    var cases = [['IronMine', true], ['CoalMine', true], ['CoalMine', false], ['Bakery', false]];
    var all = Object.keys(BDEFS).concat(['Missing']);
    cases.forEach(function (c) {
        var offered = names(s.buffs.buildingBuffs(c[0], c[1]));
        all.forEach(function (nm) {
            assert.strictEqual(s.buffs.buildingBuffMatch(nm, c[0], c[1]), offered.indexOf(nm) !== -1,
                nm + ' / ' + c[0] + ' / ' + c[1]);
        });
    });
});

t.test('buildingBuffMatch reads only the asked definition', function () {
    var s = countedWorld();
    assert.strictEqual(s.buffs.buildingBuffMatch('ByGroup', 'IronMine', true), true);
    assert.ok(s.counts.targetDesc <= 1, 'targetDesc ' + s.counts.targetDesc);
    assert.strictEqual(s.counts.menu, 0);
});

t.test('building precheck and check read live after a pass', function () {
    var s = mineActing(2);
    var c = countMenu(s);
    s.S.kernel.hostRead.pass(function () {
        assert.strictEqual(s.buffs.buildingBuffs('IronMine', true).length, 1);
        assert.strictEqual(s.buffs.stock('MineBuff', ''), 2);
    });
    s.stockEntry.amount = 0;
    var def = s.buffs.building('MineBuff', 12, 'IronMine', true);
    var before = c.n;
    assert.strictEqual(def.precheck(), 'no buff in stock');
    assert.ok(c.n > before, 'precheck read the menu');
    s.stockEntry.amount = 2;
    assert.strictEqual(def.check(), false);
    s.mine.productionBuff = {};
    assert.strictEqual(def.check(), true);
});

// ---- #63: a camp buff never goes out twice --------------------------------------

function campActing(buff) {
    var s = acting({ buffs: [buff] });
    s.env.buildings[500] = { getPlayerID: function () { return -1; } };
    return s;
}

t.test('camp buff not observed fails after one send, never a second, and says unseen', function () {
    var s = campActing({ type: 'CampBuff', amount: 3 });
    var def = s.buffs.camp('CampBuff', 500);
    assert.strictEqual(def.retries, 0);
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.sends, 1);
    assert.strictEqual(res.unseen, true);
    assert.strictEqual(s.sent.actions.length, 1, 'one buff packet only');
});

t.test('camp buff watches the stock for twice the buff window, so a late drop still verifies', function () {
    var buff = { type: 'CampBuff', amount: 3 };
    var s = campActing(buff);
    var def = s.buffs.camp('CampBuff', 500);
    assert.strictEqual(def.timeoutMs, 30000);
    // The drop shows only after the first 15 s, where a retry used to go out.
    var polls = 0;
    var check = def.check;
    def.check = function (base) {
        polls++;
        if (polls * s.S.kernel.TIMEOUTS.QUEUE_ACTION_GAP_MS > 20000) buff.amount = 2;
        return check(base);
    };
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('camp buff with no usable star-menu entry sends nothing (NOT_SENT)', function () {
    var buff = { type: 'CampBuff', amount: 3 };
    var s = campActing(buff);
    // The stock reads, but the entry the precheck finds has no unique id.
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () {
        return [{ amount: 3, GetType: function () { return 'CampBuff'; },
            GetResourceName_string: function () { return ''; }, GetUniqueId: function () { return null; } }];
    };
    var res = run(s, s.buffs.camp('CampBuff', 500));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, s.S.core.actions.NOT_SENT);
    assert.strictEqual(s.sent.actions.length, 0);
});

// ---- #62: map start reads --------------------------------------------------------

t.test('map start sends the entry its precheck read, even when a re-read misses the menu', function () {
    var buff = { type: 'Adventure', resource: 'AdvA', amount: 1 };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function () { s.env.own = [{ name: 'AdvA', zoneId: 1 }]; };
    var def = s.buffs.map('AdvA');
    var pre = def.precheck;
    var gi = s.H.host.game.gi;
    var vec = gi.mCurrentPlayer.getAvailableBuffs_vector;
    def.precheck = function () {
        var out = pre();
        gi.mCurrentPlayer.getAvailableBuffs_vector = function () { return null; };
        return out;
    };
    def.baseline = function () {
        gi.mCurrentPlayer.getAvailableBuffs_vector = vec;
        return { open: 0, stock: 1 };
    };
    var send = def.send;
    def.send = function (b) {
        gi.mCurrentPlayer.getAvailableBuffs_vector = function () { return null; };
        var out = send(b);
        gi.mCurrentPlayer.getAvailableBuffs_vector = vec;
        return out;
    };
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('mapReadRefusal names the read of a read refusal and nothing else', function () {
    var s = acting({ buffs: [] });
    assert.strictEqual(s.buffs.mapReadRefusal('map stock unreadable'), 'map stock');
    assert.strictEqual(s.buffs.mapReadRefusal('adventures unreadable'), 'adventure list');
    assert.strictEqual(s.buffs.mapReadRefusal('no map in stock'), null);
    assert.strictEqual(s.buffs.mapStock('AdvA'), 0);
    breakStock(s);
    assert.strictEqual(s.buffs.mapStock('AdvA'), null);
});

// ---- adventure item burst -------------------------------------------------------

function bursts(s) {
    return s.H.logs().filter(function (l) {
        return l.level === 'log' && l.category === 'buffs' && JSON.stringify(l).indexOf(' burst x') !== -1;
    });
}

// Runs the def like run(), counting the queue steps, so a test can tell which
// step ended the attempt.
function runSteps(s, def) {
    var steps = 0;
    var doneAt = null;
    var res = null;
    s.S.core.actions.attempt(def, function (r) { res = r; doneAt = steps + 1; });
    AC.drive(s.H, { onStep: function (n) { steps = n; s.stepNow = n; } });
    return { res: res, steps: steps, doneAt: doneAt };
}

// takes: what the game takes per packet (the grids need less than the offer); default the offer.
function burstWorld(amount, takes) {
    var buff = { type: 'ItemA', amount: amount, uid: 'a' };
    var s = acting({ buffs: [buff] });
    s.stepNow = 0;
    s.sendSteps = [];
    s.env.onSend = function (a) {
        buff.amount -= takes ? takes[s.sendSteps.length] : a.p3;
        s.sendSteps.push(s.stepNow);
    };
    s.buff = buff;
    return s;
}

t.test('adventureBurst sends one action-61 packet per grid in grid order, all in the first step', function () {
    var s = burstWorld(10, [4, 3, 2, 1]);
    var def = s.buffs.adventureBurst('ItemA', [7, 8, 9, 10], 10, { need: 10 });
    assert.strictEqual(def.label, 'item ItemA x10 -> 7,8,9,10');
    def.retries = 0;
    var r = runSteps(s, def);
    assert.strictEqual(r.res.status, s.S.ActionResult.Verified);
    assert.strictEqual(r.res.sends, 1);
    assert.strictEqual(s.sent.actions.length, 4);
    for (var i = 0; i < 4; i++) {
        assert.strictEqual(s.sent.actions[i].id, 61);
        assert.strictEqual(s.sent.actions[i].p2, [7, 8, 9, 10][i]);
        assert.strictEqual(s.sent.actions[i].p3, 10);
        assert.strictEqual(s.sent.actions[i].data.toKeyString(), 'a');
    }
    // Only the first queue step ran before any packet: every packet saw the same step number.
    assert.deepStrictEqual(plain(s.sendSteps), [0, 0, 0, 0]);
    assert.strictEqual(def.dropped(), 10);
});

t.test('adventureBurst logs one burst line with the grids, the stack and the need', function () {
    var s = burstWorld(10, [4, 3, 2, 1]);
    s.H.clearLogs();
    var def = s.buffs.adventureBurst('ItemA', [7, 8, 9, 10], 10, { need: 10 });
    def.retries = 0;
    run(s, def);
    var lines = bursts(s);
    assert.strictEqual(lines.length, 1);
    var text = JSON.stringify(lines[0]);
    assert.ok(/item ItemA burst x10 -> 4 grid\(s\): 7@\+\d+, 8@\+\d+, 9@\+\d+, 10@\+\d+/.test(text), text);
    assert.ok(text.indexOf('stack 10[a]') !== -1, text);
    assert.ok(text.indexOf('stock 10') !== -1, text);
    assert.ok(text.indexOf('need 10') !== -1, text);
    assert.ok(/first at \d\d:\d\d:\d\d\.\d{3}/.test(text), text);
});

t.test('adventureBurst with quietMs is not verified before the quiet time, then reports the total drop', function () {
    var s = burstWorld(10);
    var gapMs = s.S.kernel.TIMEOUTS.QUEUE_ACTION_GAP_MS;
    var def = s.buffs.adventureBurst('ItemA', [7, 8], 10, { need: 10, quietMs: 15000 });
    assert.strictEqual(def.checkAfterMs, 15000);
    assert.strictEqual(def.timeoutMs, 30000);
    def.retries = 0;
    // The game takes 4 and 3 of the 10 offered to each grid.
    var takes = [4, 3];
    var n = 0;
    s.env.onSend = function () { s.buff.amount -= takes[n++]; };
    var r = runSteps(s, def);
    assert.strictEqual(r.res.status, s.S.ActionResult.Verified);
    // One send step, then the polls of the quiet time, the last of which reads.
    assert.strictEqual(r.doneAt, 1 + Math.ceil(15000 / gapMs));
    assert.strictEqual(def.dropped(), 7);
});

t.test('adventureBurst without quietMs sets no checkAfterMs and verifies on the first poll', function () {
    var s = burstWorld(10, [5, 5]);
    var def = s.buffs.adventureBurst('ItemA', [7, 8], 10, { need: 10 });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(def, 'checkAfterMs'), false);
    def.retries = 0;
    var r = runSteps(s, def);
    assert.strictEqual(r.res.status, s.S.ActionResult.Verified);
    assert.strictEqual(r.doneAt, 2);
});

t.test('adventureBurst refuses each bad input before any packet', function () {
    var s = acting({ buffs: [
        { type: 'ItemA', amount: 6, uid: 'a' },
        { type: 'ItemA', amount: 4, uid: 'b' }
    ] });
    assert.strictEqual(run(s, s.buffs.adventureBurst('ItemA', [7, 0], 1)).reason, 'no target grid');
    assert.strictEqual(run(s, s.buffs.adventureBurst('ItemA', [], 1)).reason, 'no target grid');
    assert.strictEqual(run(s, s.buffs.adventureBurst('ItemA', [7, 8], 0)).reason, 'invalid amount');
    assert.strictEqual(run(s, s.buffs.adventureBurst('ItemA', [7, 8], 5, { need: 4 })).reason, 'invalid amount');
    assert.strictEqual(run(s, s.buffs.adventureBurst('ItemA', [7, 8], 10, { need: 11 })).reason, 'not enough in stock');
    assert.strictEqual(run(s, s.buffs.adventureBurst('ItemA', [7, 8], 10, { need: 10 })).reason, 'no single stack of 10');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('adventureBurst: any grid with another building sends nothing and names that grid', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20, uid: 'a' }] });
    s.env.buildings[7] = standing('A');
    s.env.buildings[8] = standing('B');
    s.env.buildings[9] = standing('C');
    s.H.clearLogs();
    var def = s.buffs.adventureBurst('ItemA', [7, 8, 9], 10, { buildings: ['A', 'A', 'C'] });
    def.retries = 0;
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
    assert.strictEqual(notSentWarns(s, '8 (was A, now B)').length, 1);
    assert.strictEqual(notSentWarns(s, '7 (was').length, 0);
    assert.strictEqual(bursts(s).length, 0);
});

t.test('adventureBurst: every building as chosen sends the whole burst', function () {
    var s = burstWorld(20);
    s.env.buildings[7] = standing('A');
    var def = s.buffs.adventureBurst('ItemA', [7, 8], 10, { buildings: ['A', ''], need: 10 });
    def.retries = 0;
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 2);
});

t.test('adventureBurst: a failing second packet stops the burst and is a send failure', function () {
    var s = acting({ buffs: [{ type: 'ItemA', amount: 20, uid: 'a' }] });
    var gi = s.H.host.game.gi;
    var real = gi.SendServerAction;
    var calls = 0;
    gi.SendServerAction = function () {
        calls++;
        if (calls === 2) throw new Error('boom');
        return real.apply(this, arguments);
    };
    s.H.clearLogs();
    var def = s.buffs.adventureBurst('ItemA', [7, 8, 9], 5, { need: 5 });
    def.retries = 0;
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.reason, 'send failed');
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(calls, 2);
    var lines = bursts(s);
    assert.strictEqual(lines.length, 1);
    var text = JSON.stringify(lines[0]);
    assert.ok(/7@\+\d+; 8 failed; not sent 9/.test(text), text);
});

t.test('adventureBurst: the baseline comes from the precheck, so a missed re-read cannot hide the drop', function () {
    var buff = { type: 'ItemA', amount: 20, uid: 'a' };
    var s = acting({ buffs: [buff] });
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    var reads = 0;
    // Read 1 is the precheck. Read 2, where the baseline used to be read, is missed.
    player.getAvailableBuffs_vector = function () {
        reads++;
        return reads === 2 ? undefined : menu.apply(this, arguments);
    };
    var def = s.buffs.adventureBurst('ItemA', [7, 8], 10, { need: 10 });
    def.retries = 0;
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(def.dropped(), 20);
    assert.strictEqual(s.sent.actions.length, 2);
});

t.test('adventureBurst describe lists the buffs per grid, ? where unreadable', function () {
    var buff = { type: 'ItemA', amount: 20, uid: 'a' };
    var s = acting({ buffs: [buff] });
    s.env.buildings[7] = { GetBuildingName_string: function () { return 'A'; }, mBuffs_vector: [1, 2] };
    s.env.onSend = function (a) { buff.amount -= a.p3; };
    var def = s.buffs.adventureBurst('ItemA', [7, 8], 10, { buildings: ['A', ''], need: 10 });
    def.retries = 0;
    run(s, def);
    assert.strictEqual(def.describe({ stock: 20 }), 'stock 20 -> 0; buffs 7:2,8:?');
    s.S.core.buildings.byGrid = function () { throw new Error('boom'); };
    assert.strictEqual(def.describe({ stock: 20 }), 'stock 20 -> 0; buffs 7:?,8:?');
});

// ---- unreadable star menu and zone ------------------------------------------------

t.test('inventory is null when the star menu is unreadable', function () {
    var s = setup({ buffs: INV });
    assert.strictEqual(s.buffs.inventory().length, 3);
    breakStock(s);
    assert.strictEqual(s.buffs.inventory(), null);
});

t.test('speedBuffs and targetTable do not throw while the star menu is unreadable', function () {
    var s = setup({ buffs: INV, buffDefs: { GeneralSpeedBuff_B: bdef(0, 'Bakery') } });
    breakStock(s);
    var list = s.buffs.speedBuffs();
    assert.deepStrictEqual(names(list), ['GeneralSpeedBuff_B']);
    assert.strictEqual(list[0].amount, null);
    // The target table is read through the candidate scan, its only reader:
    // the defined name is still listed, with an unknown amount.
    var cands = s.buffs.buildingBuffCandidates('Bakery', false);
    assert.deepStrictEqual(names(cands), ['GeneralSpeedBuff_B']);
    assert.strictEqual(cands[0].amount, null);
});

t.test('map precheck refuses with zone unreadable when the zone view is not ok', function () {
    var s = acting({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 2 }] });
    var R = s.S.kernel.read;
    s.env.view = R.unreadable('boom');
    assert.strictEqual(run(s, s.buffs.map('AdvA')).reason, s.S.core.zone.UNREADABLE);
    s.env.view = R.notReady('zone loading');
    assert.strictEqual(run(s, s.buffs.map('AdvA')).reason, s.S.core.zone.UNREADABLE);
    assert.strictEqual(R.isReadRefusal(s.S.core.zone.UNREADABLE), true);
    s.env.view = null;
    s.env.home = false;
    assert.strictEqual(run(s, s.buffs.map('AdvA')).reason, 'not on the home island');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('mapReadRefusal names zone for zone unreadable', function () {
    var s = acting({ buffs: [] });
    assert.strictEqual(s.buffs.mapReadRefusal(s.S.core.zone.UNREADABLE), 'zone');
    assert.strictEqual(s.buffs.mapReadRefusal('not on the home island'), null);
});

t.test('building precheck refuses with zone unreadable', function () {
    var s = mineActing(2);
    s.env.view = s.S.kernel.read.unreadable('boom');
    var res = run(s, s.buffs.building('MineBuff', 12, 'IronMine', true));
    assert.strictEqual(res.reason, s.S.core.zone.UNREADABLE);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('buff stock unreadable is a registered read refusal', function () {
    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 1 }] });
    assert.strictEqual(s.buffs.STOCK_UNREADABLE, 'buff stock unreadable');
    assert.strictEqual(s.S.kernel.read.isReadRefusal(s.buffs.STOCK_UNREADABLE), true);
    // A precheck that cannot read the stock returns the registered reason,
    // so a caller that retries on a read refusal sees it as one.
    breakStock(s);
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.reason, s.buffs.STOCK_UNREADABLE);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(res.reason), true);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('startBuffs: label is the host text when translated and the built-in label when the text equals the name', function () {
    var NAME = 'PropagationBuff_AdventureZoneTravelBoost_BlackTree';
    var s = setup({}, function (cat, key) { return key === NAME ? 'Translated Vortex' : key; });
    assert.strictEqual(s.buffs.startBuffs()[0].label, 'Translated Vortex');
    s.H.host.loca.GetText = function (cat, key) { return key; };
    assert.strictEqual(s.buffs.startBuffs()[0].label, 'Black Vortex');
});

// ---- star-menu unique id must be the host object ---------------------------------

// Makes every star-menu entry's GetUniqueId return ctl.value while ctl.on is
// true; with ctl.on false the stub's own uid object comes back.
function uidAs(s, value) {
    var ctl = { value: value, on: true };
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        for (var i = 0; i < vec.length; i++) {
            (function (el) {
                var own = el.GetUniqueId;
                el.GetUniqueId = function () { return ctl.on ? ctl.value : own(); };
            }(vec[i]));
        }
        return vec;
    };
    return ctl;
}

function uidWarns(s) {
    return s.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'buffs' && JSON.stringify(l).indexOf('no unique id') !== -1;
    });
}

var LONG_UID = '0123456789abcdefghijklmnopqrstuvwxyz';

// Each buff def with the setup it needs: name is what its warning must name.
var UID_DEFS = [
    { kind: 'building', name: 'MineBuff', make: function () {
        var s = mineActing(2);
        return { s: s, def: function () { return s.buffs.building('MineBuff', 12, 'IronMine', true); } };
    } },
    { kind: 'speed', name: 'GeneralSpeedBuff_A', make: function () {
        var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 2 }] });
        return { s: s, def: function () { return s.buffs.speed('GeneralSpeedBuff_A'); } };
    } },
    { kind: 'start buff', name: 'PropagationBuff_AdventureZoneTravelBoost_BlackTree', make: function () {
        var n = 'PropagationBuff_AdventureZoneTravelBoost_BlackTree';
        var s = acting({ buffs: [{ type: n, amount: 1 }] });
        return { s: s, def: function () { return s.buffs.startBuff(n); } };
    } },
    { kind: 'camp', name: 'CampBuff', make: function () {
        var s = campActing({ type: 'CampBuff', amount: 3 });
        return { s: s, def: function () { return s.buffs.camp('CampBuff', 500); } };
    } },
    { kind: 'item', name: 'ItemA', make: function () {
        var s = acting({ buffs: [{ type: 'ItemA', amount: 20 }] });
        return { s: s, def: function () { return s.buffs.adventureItem('ItemA', 7, 10); } };
    } },
    { kind: 'population', name: 'Population', make: function () {
        var s = acting({ buffs: [{ type: 'AddResource', resource: 'Population', amount: 500 }] });
        return { s: s, def: function () { return s.buffs.population(120); } };
    } },
    { kind: 'map', name: 'AdvA', make: function () {
        var s = acting({ buffs: [{ type: 'Adventure', resource: 'AdvA', amount: 1 }] });
        return { s: s, def: function () { return s.buffs.map('AdvA'); } };
    } }
];

t.test('a string, number or toKeyString-less uid is never sent by building, speed, start buff, camp, item, population or map', function () {
    var bad = [LONG_UID, 42, {}];
    UID_DEFS.forEach(function (d) {
        bad.forEach(function (v) {
            var m = d.make();
            uidAs(m.s, v);
            m.s.H.clearLogs();
            var res = run(m.s, m.def());
            var what = d.kind + ' with ' + JSON.stringify(v);
            assert.strictEqual(res.status, m.s.S.ActionResult.Refused, what);
            assert.strictEqual(res.reason, 'nothing sent', what);
            assert.strictEqual(m.s.sent.actions.length, 0, what);
            var w = uidWarns(m.s);
            assert.strictEqual(w.length, 1, what);
            var text = JSON.stringify(w[0]);
            assert.ok(text.indexOf(d.name) !== -1, what + ': ' + text);
            if (typeof v === 'string') {
                assert.ok(text.indexOf('string \\"0123456789abcdefghijklmn...\\"') !== -1, what + ': ' + text);
            }
        });
    });
});

t.test('building buff with a bad uid is Refused, so buffing does not hold the grid', function () {
    var s = mineActing(2);
    uidAs(s, 'u1');
    var res = run(s, s.buffs.building('MineBuff', 12, 'IronMine', true));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.notStrictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.reason, s.S.core.actions.NOT_SENT);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('a uid-bad entry still counts in stock and amount', function () {
    var s = setup({ buffs: [
        { type: 'GeneralSpeedBuff_A', amount: 3 },
        { type: 'Adventure', resource: 'AdvA', amount: 2 }
    ] });
    uidAs(s, 'text');
    assert.strictEqual(s.buffs.stock('GeneralSpeedBuff_A', ''), 3);
    assert.strictEqual(s.buffs.amount('GeneralSpeedBuff_A'), 3);
    assert.deepStrictEqual(plain(s.buffs.mapCounts()), { AdvA: 2 });
    assert.deepStrictEqual(plain(s.buffs.stack('GeneralSpeedBuff_A', '')), { total: 3, largest: 3 });
    assert.strictEqual(s.buffs.entry('GeneralSpeedBuff_A', ''), null);
    assert.strictEqual(s.buffs.entry('Adventure', 'AdvA'), null);
    assert.strictEqual(s.buffs.inventory()[0].uid, '');
});

t.test('a later read with an object uid sends normally', function () {
    UID_DEFS.forEach(function (d) {
        var m = d.make();
        var ctl = uidAs(m.s, 'text');
        assert.strictEqual(run(m.s, m.def()).reason, 'nothing sent', d.kind);
        assert.strictEqual(m.s.sent.actions.length, 0, d.kind);
        ctl.on = false;
        run(m.s, m.def());
        // A def with retries may send again while its effect is not seen.
        assert.ok(m.s.sent.actions.length >= 1, d.kind);
        assert.strictEqual(m.s.sent.actions[0].id, 61, d.kind);
        assert.strictEqual(typeof m.s.sent.actions[0].data.toKeyString, 'function', d.kind);
    });
});

// ---- fresh unique id for every buff send ------------------------------------------

// Every star-menu entry's GetUniqueId returns the string 'object' on its first
// call and then its own uid; ctl.calls counts the calls, ctl.read keeps the
// last uid object it handed out.
function junkFirst(s, always) {
    var ctl = { calls: 0, read: null };
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        for (var i = 0; i < vec.length; i++) {
            (function (el) {
                var own = el.GetUniqueId;
                var n = 0;
                el.GetUniqueId = function () {
                    ctl.calls++;
                    n++;
                    if (always || n === 1) return 'object';
                    ctl.read = own();
                    return ctl.read;
                };
            }(vec[i]));
        }
        return vec;
    };
    return ctl;
}

// Replaces the dUniqueID class; create(a, b) gives the value Create returns.
function uidClassAs(s, create) {
    var calls = [];
    var def = s.H.host.game.def;
    s.H.host.game.def = function (name) {
        if (name === 'Communication.VO::dUniqueID') {
            return { Create: function (a, b) { calls.push([a, b]); return create(a, b); } };
        }
        return def.apply(this, arguments);
    };
    return calls;
}

t.test('a junk first GetUniqueId value is called once more and the buff goes out with a fresh id', function () {
    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 2 }] });
    var ctl = junkFirst(s, false);
    s.env.onSend = function () { s.env.running = true; };
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(uidWarns(s).length, 0);
    var data = s.sent.actions[0].data;
    assert.notStrictEqual(data, ctl.read);
    assert.strictEqual(data.uniqueID1, ctl.read.uniqueID1);
    assert.strictEqual(data.uniqueID2, ctl.read.uniqueID2);
    assert.strictEqual(data.toKeyString(), 'GeneralSpeedBuff_A');
    // Each read of an entry made exactly two calls.
    assert.strictEqual(ctl.calls % 2, 0);
    assert.ok(ctl.calls >= 2);
    var e = s.buffs.entry('GeneralSpeedBuff_A', '');
    assert.ok(e && !e.uidBad);
});

t.test('the re-call is counted and a junk second value still leaves the entry uidBad and nothing sent', function () {
    var p = probeSetup([badEntry('B', function () { return 'object'; })]);
    var calls = 0;
    p.items[0].GetUniqueId = function () { calls++; return 'object'; };
    p.buffs.inventory();
    // Two calls in the read (the re-call) plus the probe's own diagnostic call
    // and its reread (which re-calls too).
    assert.strictEqual(calls, 5);
    assert.strictEqual(p.writes.length, 1);
    var ctx = JSON.parse(p.writes[0].text).context;
    assert.deepStrictEqual(ctx.session, { reads: 1, badReads: 1, recalls: 1 });

    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 2 }] });
    junkFirst(s, true);
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
});

// Replaces entry.GetUniqueId with a getter that counts its reads: the first read
// hands back a function that throws at the call, as the bridge does; later reads hand
// back second (a function, or undefined when the member is gone).
function brokenFirst(entry, second) {
    var ctl = { reads: 0 };
    var broken = function () {
        throw new TypeError("Result of expression 'f.call' [undefined] is not a function");
    };
    Object.defineProperty(entry, 'GetUniqueId', {
        configurable: true,
        enumerable: true,
        get: function () {
            ctl.reads++;
            return ctl.reads === 1 ? broken : second;
        }
    });
    return ctl;
}

t.test('a GetUniqueId that fails at the call is read afresh before the recall', function () {
    var e = badEntry('B', null);
    var ctl = brokenFirst(e, function () { return hostStubs.uid('u'); });
    var p = probeSetup([e]);
    p.buffs.inventory();
    assert.strictEqual(ctl.reads, 2);
    var got = p.buffs.entry('B', 'ResB');
    assert.ok(got && !got.uidBad);
    assert.strictEqual(p.writes.length, 0);
    assert.strictEqual(probeWarns(p).length, 0);
});

t.test('a speed buff whose GetUniqueId fails at the first call goes out with a fresh id', function () {
    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 2 }] });
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        for (var i = 0; i < vec.length; i++) {
            (function (el) {
                var own = el.GetUniqueId;
                brokenFirst(el, function () { return own.call(el); });
            }(vec[i]));
        }
        return vec;
    };
    s.env.onSend = function () { s.env.running = true; };
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(uidWarns(s).length, 0);
    assert.strictEqual(s.sent.actions.length, 1);
    var data = s.sent.actions[0].data;
    assert.strictEqual(typeof data.uniqueID1, 'number');
    assert.strictEqual(typeof data.uniqueID2, 'number');
});

t.test('a GetUniqueId gone on the re-read leaves the entry uidBad without a throw', function () {
    var e = badEntry('B', null);
    brokenFirst(e, undefined);
    var p = probeSetup([e]);
    var inv = p.buffs.inventory();
    assert.strictEqual(inv.length, 1);
    assert.strictEqual(inv[0].uid, '');
    assert.strictEqual(p.buffs.entry('B', 'ResB'), null);
    assert.strictEqual(p.writes.length, 1);
    var ctx = JSON.parse(p.writes[0].text).context;
    assert.strictEqual(ctx.session.recalls, 1);
    assert.ok(ctx.uidError.indexOf('GetUniqueId is not a function') !== -1, ctx.uidError);

    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 2 }] });
    var player = s.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        for (var i = 0; i < vec.length; i++) brokenFirst(vec[i], undefined);
        return vec;
    };
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('a good first GetUniqueId value reads the member exactly once', function () {
    var e = badEntry('B', null);
    var reads = 0;
    var good = function () { return hostStubs.uid('u'); };
    Object.defineProperty(e, 'GetUniqueId', {
        configurable: true,
        enumerable: true,
        get: function () { reads++; return good; }
    });
    var p = probeSetup([e]);
    p.buffs.inventory();
    assert.strictEqual(reads, 1);
});

t.test('a send whose fresh id cannot be built is not sent', function () {
    var s = acting({ buffs: [{ type: 'GeneralSpeedBuff_A', amount: 2 }] });
    var created = uidClassAs(s, function () { return 'object'; });
    s.H.clearLogs();
    var res = run(s, s.buffs.speed('GeneralSpeedBuff_A'));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
    assert.ok(created.length >= 1);
    var w = s.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'buffs' &&
            JSON.stringify(l).indexOf('could not build a fresh unique id') !== -1;
    });
    assert.ok(w.length >= 1);
});

t.test('a burst over three grids builds three fresh ids from one parts read', function () {
    var s = burstWorld(9, [3, 3, 3]);
    var oks = 0;
    var uidOk = s.S.core.packets.uidOk;
    var def = s.buffs.adventureBurst('ItemA', [7, 8, 9], 9, { need: 9 });
    def.retries = 0;
    var created = uidClassAs(s, function (a, b) { return hostStubs.uid('a', a, b); });
    s.S.core.actions.attempt(def, function () {});
    s.S.core.packets.uidOk = function () { oks++; return uidOk.apply(this, arguments); };
    AC.drive(s.H);
    assert.strictEqual(s.sent.actions.length, 3);
    assert.strictEqual(oks, 1);
    assert.strictEqual(created.length, 3);
    assert.deepStrictEqual(plain(created), [created[0], created[0], created[0]].map(plain));
    assert.notStrictEqual(s.sent.actions[0].data, s.sent.actions[1].data);
    assert.notStrictEqual(s.sent.actions[1].data, s.sent.actions[2].data);
});

t.test('a burst stops with nothing sent when the first fresh id cannot be built', function () {
    var s = burstWorld(9, [3, 3, 3]);
    var created = uidClassAs(s, function () { return null; });
    var def = s.buffs.adventureBurst('ItemA', [7, 8, 9], 9, { need: 9 });
    def.retries = 0;
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'nothing sent');
    assert.strictEqual(s.sent.actions.length, 0);
    // One Create try per attempt: the burst breaks on the first grid.
    assert.strictEqual(created.length, 1);
});

// ---- star-menu uid probe -----------------------------------------------------------

var PROBE_T0 = new Date(2030, 0, 15, 12, 0, 0).getTime();

// Army stub on a settable clock, writeDump replaced by a recorder (Node has no
// dumps folder) and the star menu replaced by hand-made entries whose vector
// reads are counted.
function probeSetup(items) {
    var clock = { nowMs: PROBE_T0 };
    var H = harness.boot({ now: function () { return clock.nowMs; } });
    A.install(H, { buffs: [] });
    var S = H.Steward;
    var p = { H: H, S: S, buffs: S.core.buffs, clock: clock, writes: [], vectorReads: 0, items: items };
    S.kernel.files.writeDump = function (file, text) {
        p.writes.push({ file: file, text: text });
        return { path: 'C:/client/steward/dumps/' + file, ok: true, message: null };
    };
    H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () {
        p.vectorReads++;
        return p.items;
    };
    H.clearLogs();
    return p;
}

function probeWarns(p) {
    return p.H.logs().filter(function (l) {
        return l.level === 'warn' && JSON.stringify(l).indexOf('star-menu uid probe') !== -1;
    });
}

function badEntry(type, uidFn) {
    var e = rawEntry(type, 4);
    e.GetResourceName_string = function () { return 'Res' + type; };
    e.GetUniqueId = uidFn;
    return e;
}

var BAD_UIDS = [
    { kind: 'object without toKeyString', uid: function () { return { id: 1 }; }, type: 'object' },
    { kind: 'string', uid: function () { return 'abc'; }, type: 'string' },
    { kind: 'null', uid: function () { return null; }, type: 'object' },
    { kind: 'throwing GetUniqueId', uid: function () { throw new Error('uid gone'); }, type: 'object', threw: true }
];

BAD_UIDS.forEach(function (c) {
    t.test('star-uid probe: a ' + c.kind + ' uid gives one WARN and one dump with the entry context', function () {
        var p = probeSetup([rawEntry('Good', 2), badEntry('B', c.uid)]);
        p.H.host.game.gi.mCurrentViewedZoneID = 4242;
        var inv = p.buffs.inventory();
        assert.strictEqual(inv.length, 2);
        var w = probeWarns(p);
        assert.strictEqual(w.length, 1, c.kind);
        assert.strictEqual(w[0].category, 'buffs');
        assert.ok(JSON.stringify(w[0]).indexOf('no unique id') === -1);
        assert.strictEqual(p.writes.length, 1);
        assert.ok(/^uidprobe-4242-\d+\.json$/.test(p.writes[0].file), p.writes[0].file);
        var doc = JSON.parse(p.writes[0].text);
        assert.strictEqual(doc.value.type, c.type);
        var ctx = doc.context;
        assert.ok(ctx && !ctx.error, JSON.stringify(ctx));
        assert.ok('entryClass' in ctx);
        assert.strictEqual(ctx.getUniqueIdType, 'function');
        assert.strictEqual(ctx.type, 'B');
        assert.strictEqual(ctx.resource, 'ResB');
        assert.strictEqual(ctx.amount, 4);
        if (c.threw) {
            assert.ok(ctx.uidError.indexOf('uid gone') !== -1, ctx.uidError);
            assert.ok(ctx.secondRead.error.indexOf('uid gone') !== -1);
        } else {
            assert.strictEqual(ctx.uidError, null);
            assert.strictEqual(ctx.secondRead.type, c.type);
        }
        assert.strictEqual(ctx.reread.found, true);
        assert.strictEqual(ctx.reread.index, 1);
        assert.strictEqual(ctx.reread.uidOk, false);
        assert.strictEqual(ctx.index, 1);
        assert.strictEqual(ctx.badInRead, 1);
        assert.strictEqual(ctx.entriesInRead, 2);
        // The bad first value got its one second call.
        assert.deepStrictEqual(ctx.session, { reads: 1, badReads: 1, recalls: 1 });
        assert.strictEqual(ctx.reread.recalled, true);
        // The menu read plus the one reread of a due dump.
        assert.strictEqual(p.vectorReads, 2);
    });
});

t.test('star-uid probe: the dump file name says unknown when no zone is viewed', function () {
    var p = probeSetup([badEntry('B', function () { return 'abc'; })]);
    p.H.host.game.gi.mCurrentViewedZoneID = null;
    p.buffs.inventory();
    assert.strictEqual(p.writes.length, 1);
    assert.ok(/^uidprobe-unknown-\d+\.json$/.test(p.writes[0].file), p.writes[0].file);
});

t.test('star-uid probe: a second bad read within the interval writes nothing, the next dump reports it', function () {
    var p = probeSetup([badEntry('B', function () { return 'abc'; })]);
    p.buffs.inventory();
    p.clock.nowMs += 60000;
    p.buffs.inventory();
    assert.strictEqual(p.writes.length, 1);
    assert.strictEqual(probeWarns(p).length, 1);
    // Not due: no reread either.
    assert.strictEqual(p.vectorReads, 3);
    p.clock.nowMs += p.S.kernel.TIMEOUTS.PROBE_DUMP_MS;
    p.buffs.inventory();
    assert.strictEqual(p.writes.length, 2);
    var doc = JSON.parse(p.writes[1].text);
    assert.strictEqual(doc.heldSinceLast, 1);
    assert.deepStrictEqual(doc.context.session, { reads: 3, badReads: 3, recalls: 3 });
    var w = probeWarns(p);
    assert.strictEqual(w.length, 2);
    assert.ok(JSON.stringify(w[1]).indexOf('(1 more since the last dump)') !== -1);
});

t.test('star-uid probe: a good-only read writes nothing, reflects nothing and reads the menu once', function () {
    var p = probeSetup([rawEntry('A', 2), rawEntry('C', 1)]);
    var R = p.S.kernel.reflect;
    var reflects = 0;
    ['className', 'describe', 'summary'].forEach(function (k) {
        var f = R[k];
        R[k] = function () { reflects++; return f.apply(this, arguments); };
    });
    var inv = p.buffs.inventory();
    assert.strictEqual(inv.length, 2);
    assert.strictEqual(p.writes.length, 0);
    assert.strictEqual(reflects, 0);
    assert.strictEqual(p.vectorReads, 1);
    assert.strictEqual(probeWarns(p).length, 0);
});

t.test('star-uid probe: inside a host-read pass the shared list is untouched and the menu read at most twice', function () {
    var p = probeSetup([rawEntry('A', 2), badEntry('B', function () { return null; })]);
    var HR = p.S.kernel.hostRead;
    function noCompute() { throw new Error('the list was not memoized'); }
    // Reference: the same menu read after the dump, when the probe is not due.
    var expected;
    var first, again, firstJson, inv1, inv2;
    HR.pass(function () {
        inv1 = p.buffs.inventory();
        first = HR.cached('buffs.readEntries', noCompute);
        firstJson = JSON.stringify(first);
        inv2 = p.buffs.inventory();
        again = HR.cached('buffs.readEntries', noCompute);
    });
    assert.strictEqual(p.writes.length, 1);
    assert.ok(p.vectorReads <= 2, String(p.vectorReads));
    assert.strictEqual(again, first);
    assert.strictEqual(JSON.stringify(again), firstJson);
    assert.deepStrictEqual(plain(inv2), plain(inv1));
    HR.pass(function () {
        p.buffs.inventory();
        expected = JSON.stringify(HR.cached('buffs.readEntries', noCompute));
    });
    assert.strictEqual(firstJson, expected);
    assert.strictEqual(first.length, 2);
    assert.strictEqual(first[1].uidBad, true);
    assert.strictEqual(first[0].amount, 2);
});

t.test('star-uid probe: a throwing probe.record or writeDump leaves the read intact', function () {
    var p = probeSetup([rawEntry('A', 2), badEntry('B', function () { return 'abc'; })]);
    p.S.kernel.probe.record = function () { throw new Error('probe broke'); };
    var inv = p.buffs.inventory();
    assert.strictEqual(inv.length, 2);
    assert.strictEqual(inv[0].amount, 2);
    assert.strictEqual(inv[1].amount, 4);

    var q = probeSetup([rawEntry('A', 2), badEntry('B', function () { return 'abc'; })]);
    q.S.kernel.files.writeDump = function () { throw new Error('disk gone'); };
    var inv2 = q.buffs.inventory();
    assert.strictEqual(inv2.length, 2);
    assert.strictEqual(inv2[1].amount, 4);
    var w = probeWarns(q);
    assert.strictEqual(w.length, 1);
    assert.ok(JSON.stringify(w[0]).indexOf('probe dump not written') !== -1);
});

t.test('buffs: building buff refuses UNREADABLE on an unreadable home check', function () {
    var s = mineActing(2);
    s.H.host.game.gi.mCurrentPlayer.GetPlayerId = function () { throw new Error('bridge'); };
    var res = run(s, s.buffs.building('MineBuff', 12, 'IronMine', true));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, s.S.core.zone.UNREADABLE);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(res.reason), true);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('buffs: building buff refuses not on the home island on player mismatch', function () {
    var s = mineActing(2);
    s.H.host.game.gi.mHomePlayer = { GetPlayerId: function () { return 999; } };
    var res = run(s, s.buffs.building('MineBuff', 12, 'IronMine', true));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'not on the home island');
    assert.strictEqual(res.reason, s.S.core.zone.NOT_HOME);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('labels and the burst log print the host name with the key', function () {
    var s = burstWorld(10, [4, 3, 2, 1]);
    s.H.host.loca.GetText = function (c, k) { return 'T:' + k; };
    s.H.clearLogs();
    var def = s.buffs.adventureBurst('ItemA', [7], 10, { need: 10 });
    assert.strictEqual(def.label, 'item T:ItemA (ItemA) x10 -> 7');
    assert.strictEqual(s.buffs.adventureItem('ItemA', 7, 10).label, 'item T:ItemA (ItemA) x10 -> 7');
    assert.strictEqual(s.buffs.building('MineBuff', 12, 'IronMine', true).label,
        'building buff T:MineBuff (MineBuff) -> T:IronMine (IronMine) 12');
    assert.strictEqual(s.buffs.map('AdvA').label, 'start map T:AdvA (AdvA)');
    def.retries = 0;
    run(s, def);
    var text = JSON.stringify(bursts(s)[0]);
    assert.ok(text.indexOf('item T:ItemA (ItemA) burst x') !== -1, text);
});

// ---- reaches --------------------------------------------------------------------

function throwing() { throw new Error('boom'); }

t.test('reaches: a name or a group match is true, a fully read miss is false', function () {
    var s = setup({ buffs: [], buffDefs: BDEFS });
    withGroups(s);
    assert.strictEqual(s.buffs.reaches('ByName', 'IronMine'), true);
    assert.strictEqual(s.buffs.reaches('ByGroup', 'IronMine'), true);
    assert.strictEqual(s.buffs.reaches('ByGroup', 'Bakery'), false);
    // No group is a readable none, and the Workyard token is no building.
    assert.strictEqual(s.buffs.reaches('Elsewhere', 'IronMine'), false);
    assert.strictEqual(s.buffs.reaches('ByWorkyard', 'IronMine'), false);
    assert.strictEqual(s.buffs.reaches('ByName', ''), null);
    assert.strictEqual(s.buffs.INSTANT_BUFF_TYPE, 2);
});

t.test('reaches: an unreadable part without a match is null, beside a match it is true', function () {
    var noText = bdef(2, '', '');
    noText.GetTargetDescription_string = throwing;
    var oddText = bdef(2, '', '');
    oddText.GetTargetDescription_string = function () { return undefined; };
    var noGroup = bdef(2, 'Bakery', '');
    noGroup.GetTargetGroup_string = throwing;
    var s = setup({ buffs: [], buffDefs: { NoText: noText, OddText: oddText, NoGroup: noGroup, NoMethods: {} } });
    assert.strictEqual(s.buffs.reaches('Missing', 'Bakery'), null);
    assert.strictEqual(s.buffs.reaches('NoMethods', 'Bakery'), null);
    assert.strictEqual(s.buffs.reaches('NoText', 'Bakery'), null);
    assert.strictEqual(s.buffs.reaches('OddText', 'Bakery'), null);
    assert.strictEqual(s.buffs.reaches('NoGroup', 'Bakery'), true);
    assert.strictEqual(s.buffs.reaches('NoGroup', 'IronMine'), null);
    var s2 = setup({ buffs: [], buffDefs: null });
    assert.strictEqual(s2.buffs.reaches('ByName', 'Bakery'), null);
});

t.test('reaches: a missing or throwing group container is null, and one failed read decides one call', function () {
    var s = setup({ buffs: [], buffDefs: { Both: bdef(2, 'Bakery', 'Mines') } });
    assert.strictEqual(s.buffs.reaches('Both', 'IronMine'), null);
    assert.strictEqual(s.buffs.reaches('Both', 'Bakery'), true);
    var game = s.H.host.game;
    var prev = game.def;
    var calls = 0;
    game.def = function (name) {
        if (name === 'BuffSystem.cBuffDefinition') {
            return { targetGroups: { groupContains: function () {
                calls++;
                if (calls === 1) throw new Error('boom');
                return false;
            } } };
        }
        return prev.apply(this, arguments);
    };
    assert.strictEqual(s.buffs.reaches('Both', 'IronMine'), null);
    assert.strictEqual(calls, 1);
    assert.strictEqual(s.buffs.reaches('Both', 'IronMine'), false);
    // The candidate match still takes an unreadable group as no match.
    calls = 0;
    assert.strictEqual(s.buffs.buildingBuffMatch('Both', 'IronMine', false), false);
});

t.test('reaches: the Workyard token matches only when the caller says workyard', function () {
    var s = setup({ buffs: [], buffDefs: BDEFS });
    withGroups(s);
    assert.strictEqual(s.buffs.reaches('ByWorkyard', 'IronMine', true), true);
    assert.strictEqual(s.buffs.reaches('ByWorkyard', 'IronMine', false), false);
    assert.strictEqual(s.buffs.reaches('ByWorkyard', 'IronMine'), false);
    assert.strictEqual(s.buffs.reaches('Elsewhere', 'IronMine', true), false);
});

t.test('stackRead and sendStack: the stack of one resource that holds the amount', function () {
    var stock = [
        { type: 'Fill', resource: 'Fish', amount: 900, uid: '1' },
        { type: 'Fill', resource: 'Meat', amount: 60, uid: '2' },
        { type: 'Fill', resource: 'Meat', amount: 200, uid: '3' }
    ];
    var s = setup({ buffs: stock });
    AC.wire(s.H);
    var sent = [];
    s.S.core.packets.sendAction = function (id, p1, grid, amount, uid) {
        sent.push([id, p1, grid, amount, s.S.core.packets.uidKey(uid)]);
        return true;
    };
    var r = s.buffs.stackRead('Fill', 'Meat', 100);
    assert.strictEqual(r.refusal, null);
    assert.strictEqual(r.stock, 260);
    assert.strictEqual(r.entry.amount, 200);
    assert.strictEqual(s.buffs.sendStack(r, 77, 100), true);
    assert.deepStrictEqual(sent, [[61, 0, 77, 100, s.S.core.packets.uidKey(hostStubs.uid('3'))]]);
    // No single stack holds it: the sum is still told, and nothing goes out.
    r = s.buffs.stackRead('Fill', 'Meat', 250);
    assert.strictEqual(r.stock, 260);
    assert.strictEqual(r.entry, null);
    assert.strictEqual(s.buffs.sendStack(r, 77, 250), s.S.core.actions.NOT_SENT);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(s.buffs.itemRead('Fill').stock, 0, 'an entry bound to a resource is no plain item');
});

t.test('definedResource: the text, also an empty one, null when it cannot be read', function () {
    var s = setup({ buffDefs: {
        Meat: { GetResourceName_string: function () { return 'Meat'; } },
        Any: { GetResourceName_string: function () { return ''; } },
        Odd: { GetResourceName_string: function () { return undefined; } },
        Throws: { GetResourceName_string: function () { throw new Error('boom'); } },
        Bare: {}
    } });
    assert.strictEqual(s.buffs.definedResource('Meat'), 'Meat');
    assert.strictEqual(s.buffs.definedResource('Any'), '');
    ['Odd', 'Throws', 'Bare', 'Missing'].forEach(function (n) {
        assert.strictEqual(s.buffs.definedResource(n), null, n);
    });
});

// ---- the zone buff of a production row -----------------------------------------

var MANUAL = 'ProvisionerBuffArtificerStudy1';

// A definition of a zone buff with its exclusivity group.
function zdef(targets, group) {
    var d = bdef(8, targets);
    d.GetExclusivityGroup = function () { return group || ''; };
    return d;
}

// A producing Siege Workshop on grid 40 with the manual in stock.
// env.running is the manual, env.group the running buffs of its group.
function siegeActing(group) {
    var defs = {
        ByName:    bdef(0, 'SiegeWorkshop'),
        OtherZone: zdef('SiegeWorkshop')
    };
    defs[MANUAL] = zdef('SiegeWorkshop', group);
    var entry = { type: MANUAL, amount: 3, uid: 'manual' };
    var s = acting({ buffs: [entry], buffDefs: defs });
    s.stockEntry = entry;
    s.env.running = false;
    s.env.group = [];
    s.H.host.game.gi.mZoneBuffManager.getBuffInExclusivityGroup_vector = function () { return s.env.group; };
    s.house = Z.building({ name: 'SiegeWorkshop', grid: 40, productionState: 0 });
    s.env.buildings[40] = s.house;
    s.def = function () { return s.buffs.queueBuff(MANUAL, 40, 'SiegeWorkshop'); };
    return s;
}

t.test('queue buffs: only the manual is offered as a zone buff, and only for its own building', function () {
    var s = siegeActing();
    function offered(list) {
        return names(list.filter(function (e) { return e.offered; }));
    }
    assert.deepStrictEqual(offered(s.buffs.queueBuffCandidates('SiegeWorkshop')), ['ByName', MANUAL]);
    assert.deepStrictEqual(offered(s.buffs.queueBuffCandidates('Barracks')), []);
    assert.strictEqual(s.buffs.queueBuffMatch(MANUAL, 'SiegeWorkshop'), true);
    assert.strictEqual(s.buffs.queueBuffMatch(MANUAL, 'Barracks'), false);
    assert.strictEqual(s.buffs.queueBuffMatch('OtherZone', 'SiegeWorkshop'), false);
    assert.strictEqual(s.buffs.queueBuffMatch('ByName', 'SiegeWorkshop'), true);
    // The readers of the other owners still refuse it.
    assert.deepStrictEqual(names(s.buffs.buildingBuffs('SiegeWorkshop', false)), ['ByName']);
    assert.strictEqual(s.buffs.buildingBuffMatch(MANUAL, 'SiegeWorkshop', false), false);
});

t.test('queue buffs: the manual shows only the first sentence of its text, other buffs all of it', function () {
    var s = siegeActing();
    var text = '';
    s.H.host.loca.GetText = function (cat, key) { return cat === 'DES' ? text : key; };
    function effects() {
        var out = {};
        s.buffs.queueBuffCandidates('SiegeWorkshop').forEach(function (e) { out[e.name] = e.effect; });
        return out;
    }
    var first = 'Improves the production speed of Siege Workshops by 100%.';
    ['\n', '\r\n', ' ', '<br>'].forEach(function (gap) {
        text = first + gap + 'Zone buff. Affects only Siege Workshops.' + gap + 'Duration: 24 hours.';
        assert.strictEqual(effects()[MANUAL], first, JSON.stringify(gap));
        assert.strictEqual(effects().ByName, text);
    });
    text = 'Speed x1.5 for workshops. Zone buff.';
    assert.strictEqual(effects()[MANUAL], 'Speed x1.5 for workshops.');
    text = 'No sentence end';
    assert.strictEqual(effects()[MANUAL], text);
});

t.test('queueBuff sends the manual to the zone once and verifies on the running buff', function () {
    var s = siegeActing('manuals');
    s.env.onSend = function () { s.env.running = true; };
    var def = s.def();
    assert.strictEqual(def.label, 'zone buff ' + MANUAL + ' -> SiegeWorkshop 40');
    assert.strictEqual(def.retries, 0);
    assert.strictEqual(run(s, def).status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.sent.actions[0].id, 61);
    assert.strictEqual(s.sent.actions[0].p2, 0);
    assert.strictEqual(s.sent.actions[0].data.toKeyString(), 'manual');
});

t.test('queueBuff: a stock drop alone does not verify the manual and nothing is sent again', function () {
    var s = siegeActing();
    s.env.onSend = function () { s.stockEntry.amount -= 1; };
    var res = run(s, s.def());
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.unseen, true);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('queueBuff refuses the manual while it runs, is unreadable or would end another zone buff', function () {
    var s = siegeActing('manuals');
    function reason() { return run(s, s.def()).reason; }
    s.env.running = true;
    assert.strictEqual(reason(), 'zone buff already running');
    s.env.running = false;
    s.env.group = [{}];
    assert.strictEqual(reason(), 'another zone buff of its group is running');
    s.env.group = null;
    assert.strictEqual(reason(), 'zone buff state unreadable');
    delete s.H.host.game.gi.mZoneBuffManager;
    assert.strictEqual(reason(), 'zone buff state unreadable');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('queueBuff refuses the manual off home, without stock and on a building that does not work', function () {
    var s = siegeActing();
    function reason() { return run(s, s.def()).reason; }
    s.env.home = false;
    assert.strictEqual(reason(), 'not on the home island');
    s.env.home = true;
    s.env.buildings[40] = Z.building({ name: 'SiegeWorkshop', grid: 40, productionState: 2 });
    assert.strictEqual(reason(), 'not producing (state 2)');
    s.env.buildings[40] = Z.building({ name: 'SiegeWorkshop', grid: 40, productionState: 0, upgrading: true });
    assert.strictEqual(reason(), 'upgrading');
    s.env.buildings[40] = Z.building({ name: 'Barracks', grid: 40, productionState: 0 });
    assert.strictEqual(reason(), 'building changed');
    s.stockEntry.amount = 0;
    assert.strictEqual(reason(), 'no buff in stock');
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('queueBuffBlock: the building own buff stops an ordinary buff, not the manual', function () {
    var s = siegeActing();
    s.house.productionBuff = {};
    assert.strictEqual(s.buffs.queueBuffBlock('ByName', s.house), 'already buffed');
    assert.strictEqual(s.buffs.queueBuffBlock(MANUAL, s.house), null);
    assert.strictEqual(s.buffs.queueBuffBlock(MANUAL, null), 'no building');
});

t.test('queueBuff gives an ordinary buff the building def', function () {
    var s = siegeActing();
    assert.strictEqual(s.buffs.queueBuff('ByName', 40, 'SiegeWorkshop').label,
        s.buffs.building('ByName', 40, 'SiegeWorkshop', false).label);
});

// ---- storehouse flag ---------------------------------------------------------------

function flagged(value) {
    return { isAllowInstantApplyOnProduce: function () { return value; } };
}

t.test('instantOnProduce reads the flag of the definition', function () {
    var s = setup({ buffDefs: { Yes: flagged(true), No: flagged(false), Odd: flagged(1), Mute: {},
        Bad: { isAllowInstantApplyOnProduce: function () { throw new Error('member'); } } } });
    assert.strictEqual(s.buffs.instantOnProduce('Yes'), true);
    assert.strictEqual(s.buffs.instantOnProduce('No'), false);
    assert.strictEqual(s.buffs.instantOnProduce('Odd'), null);
    assert.strictEqual(s.buffs.instantOnProduce('Mute'), null);
    assert.strictEqual(s.buffs.instantOnProduce('Bad'), null);
    assert.strictEqual(s.buffs.instantOnProduce('Absent'), false);
});

t.test('instantOnProduce calls a name absent only when the map lists names without it', function () {
    var hostile = new Proxy({}, {
        ownKeys: function () { throw new Error('not enumerable'); }
    });
    [null, {}, hostile].forEach(function (defs) {
        assert.strictEqual(setup({ buffDefs: defs }).buffs.instantOnProduce('Absent'), null);
    });
    // Listed, but the read of the member gave nothing.
    var dropped = {};
    Object.defineProperty(dropped, 'Gone', { enumerable: true, get: function () { return undefined; } });
    assert.strictEqual(setup({ buffDefs: dropped }).buffs.instantOnProduce('Gone'), null);
});
