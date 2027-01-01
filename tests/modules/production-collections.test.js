'use strict';

// The Mayor's House row end to end: the module's plan pass and its queued
// actions run on the real core readers, over the shared production stub.

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var PS = require('../stubs/production');

var assert = t.assert;

var ITEM = 'MasterToolkit';

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function cost(name, amount) { return { name_string: name, amount: amount }; }

function entry(produced) {
    return { type: ITEM, amount: 1, produced: produced, timeMs: 1000, collectedMs: 0, bonus: 1, producedItems: produced };
}

// A Mayor's House with an empty queue, everything in stock for one collection
// and the row on. o changes the world, r the row.
function house(o, r) {
    var opts = {
        enumNames: { 4: 'Collections' },
        queues: { 4: [] },
        buildings: [{ name: 'Mayorhouse', grid: 1004, type: 4 }],
        collections: [{ name: ITEM, level: 20, output: 'ToolkitBuff', costs: [cost('Nail', 5), cost('Saw', 3)] }],
        collectibles: ['Nail', 'Saw'],
        colLabels: { MasterToolkit: 'Master Toolkit' },
        buffMap: { ToolkitBuff: { resource: '' } },
        stock: { Nail: 5, Saw: 3, HardCurrency: 1000 }
    };
    var k;
    for (k in (o || {})) opts[k] = o[k];
    var w = PS.world(opts);
    var H = harness.boot({ host: { swmmo: w.swmmo } });
    var env = { H: H, S: H.Steward, w: w, sent: PS.install(H, w), handlers: {} };
    var cfg = { item: ITEM, items: 1, limit: 0, buff: '', enabled: true };
    for (k in (r || {})) cfg[k] = r[k];
    H.settings.write('production', {
        enabled: true, actionDelay: 100, ordersPerPass: 2, buffsPerPass: 2,
        standing: true, buffs: true, buffsWithoutItem: true, bookComplete: true, settingsVersion: 2,
        buildings: { Mayorhouse: cfg }
    });
    var q = H.Steward.kernel.queue;
    var orig = q.action;
    q.action = function (name, fn) {
        env.handlers[name] = fn;
        return orig.apply(q, arguments);
    };
    var reg = H.module('production');
    reg.boot();
    q.action = orig;
    env.mod = H.Steward.modules.production;
    env.plan = function () {
        H.clearQueued();
        reg.plan({ zone: { isHome: true } });
        return H.queued().slice();
    };
    return env;
}

// Runs the queued module actions of a pass and drives their attempts.
function play(env, queue, onStep) {
    env.H.clearQueued();
    queue.forEach(function (e) { env.handlers[e.name](e.params); });
    AC.drive(env.H, { onStep: onStep });
}

function names(queue) { return queue.map(function (e) { return e.name; }); }

// The ids of all messages sent so far. 10000 (CREATE_COLLECTION) and 66
// (BUY_ONE_CLICK_SHOP_ITEM) spend gems on a collection, so every case ends
// here: only the order (91) and the pick-up (141) may ever leave.
function sentIds(env) {
    var ids = env.sent.messages.map(function (m) { return m.id; });
    ids.forEach(function (id) { assert.ok(id === 91 || id === 141, 'message ' + id); });
    assert.strictEqual(env.sent.actions.length, 0);
    return ids;
}

function logged(env, text) {
    return env.H.logs().filter(function (l) { return l.args.join(' ').indexOf(text) >= 0; }).length;
}

function rowStatus(env) { return plain(env.mod.lastPass().rows.map(function (r) { return r.owner + ':' + r.status; })); }

t.test('a row with item (none) starts nothing and still picks up', function () {
    var env = house({}, { item: '' });
    assert.deepStrictEqual(names(env.plan()), []);
    env.w.queues[4] = [entry(1)];
    var q = env.plan();
    assert.deepStrictEqual(names(q), ['production.complete']);
    play(env, q, function (n) { if (n === 1) env.w.queues[4] = []; });
    assert.deepStrictEqual(names(env.plan()), []);
    assert.deepStrictEqual(sentIds(env), [141]);
});

t.test('a finished head is picked up first; the next pass starts one collection', function () {
    var env = house({ queues: { 4: [entry(1)] } });
    var q = env.plan();
    assert.deepStrictEqual(names(q), ['production.complete']);
    play(env, q, function (n) { if (n === 1) env.w.queues[4] = []; });
    q = env.plan();
    assert.deepStrictEqual(names(q), ['production.order']);
    assert.deepStrictEqual(plain(q[0].params), [4, ITEM, 1, 1, 'Mayorhouse', '']);
    play(env, q, function (n) { if (n === 1) env.w.queues[4] = [entry(0)]; });
    assert.deepStrictEqual(sentIds(env), [141, 91]);
    assert.strictEqual(logged(env, 'order 1 Master Toolkit (MasterToolkit) (queue 4): ActionVerified after 1 send(s); queued 0 -> 1'), 1);
    assert.deepStrictEqual(names(env.plan()), []);
});

t.test('a row that is off starts nothing and picks up nothing', function () {
    var env = house({}, { enabled: false });
    assert.deepStrictEqual(names(env.plan()), []);
    env.w.queues[4] = [entry(1)];
    assert.deepStrictEqual(names(env.plan()), []);
    assert.deepStrictEqual(sentIds(env), []);
});

t.test('a collection never shown in the queue is sent once and holds the building', function () {
    var env = house();
    play(env, env.plan());
    assert.deepStrictEqual(sentIds(env), [91]);
    assert.deepStrictEqual(names(env.plan()), []);
    assert.deepStrictEqual(rowStatus(env), ['production:' + env.S.DemandStatus.Held]);
});

t.test('a need of higher priority that costs the same collectible makes the row Short', function () {
    var env = house({
        enumNames: { 4: 'Collections', 30: 'workshop' },
        queues: { 4: [], 30: [] },
        timed: { 30: [{ name: 'Crate', yield: 1, costs: [cost('Saw', 1)] }] }
    });
    env.S.core.production.demand.put('adventures', 'run', {
        label: 'Run', type: 30, item: 'Crate', items: 1,
        basis: env.S.DemandBasis.Queue, priority: env.S.ProductionPriority.RunNow
    });
    assert.deepStrictEqual(names(env.plan()), []);
    var D = env.S.DemandStatus;
    assert.deepStrictEqual(rowStatus(env), ['adventures:' + D.Waiting, 'production:' + D.Short]);
    env.w.stock.Saw = 4;
    assert.deepStrictEqual(names(env.plan()), ['production.order']);
    assert.deepStrictEqual(sentIds(env), []);
});

t.test('what stops being certain between plan and send sends nothing and leaves no hold', function () {
    [
        ['collectible short', function (w) { w.stock.Saw = 2; }, 'cannot afford: Saw'],
        ['stock unreadable', function (w) { delete w.stock.Saw; }, 'cannot afford: Saw'],
        ['level unreadable', function (w) { w.playerLevel = 'throw'; }, 'not confirmed as available'],
        ['event over', function (w) { w.collections[0].active = false; }, 'not confirmed as available'],
        ['costs unreadable', function (w) { w.collections[0].costs = []; }, 'unit costs unreadable'],
        ['queue filled by hand', function (w) { w.queues[4] = [entry(0)]; }, 'queue full']
    ].forEach(function (c) {
        var env = house();
        var q = env.plan();
        assert.deepStrictEqual(names(q), ['production.order'], c[0]);
        c[1](env.w);
        play(env, q);
        assert.deepStrictEqual(sentIds(env), [], c[0]);
        assert.ok(logged(env, c[2]) > 0, c[0]);
        assert.deepStrictEqual(Object.keys(env.mod.orderHolds()), [], c[0]);
    });
});

t.test('a collection short or unreadable at the plan queues no order', function () {
    [
        ['short', { stock: { Nail: 5, Saw: 2 } }],
        ['stock unreadable', { stock: { Nail: 5 } }],
        ['no costs', { collections: [{ name: ITEM, costs: [] }] }],
        ['gem cost', { collections: [{ name: ITEM, costs: [cost('Nail', 1), cost('HardCurrency', 1)] }] }],
        ['level unreadable', { playerLevel: 'throw' }],
        ['level low', { playerLevel: 19 }],
        ['no manager', { collections: undefined }]
    ].forEach(function (c) {
        var env = house(c[1]);
        assert.deepStrictEqual(names(env.plan()), [], c[0]);
        assert.deepStrictEqual(sentIds(env), [], c[0]);
    });
});

t.test('the limit counts the output buff, not the name of the collection', function () {
    var env = house({ star: [{ type: 'ToolkitBuff', amount: 3 }, { type: ITEM, amount: 40 }] }, { limit: 3 });
    assert.deepStrictEqual(names(env.plan()), []);
    assert.strictEqual(env.mod.lastPass().limited[0].amount, 3);
    env.w.star[0].amount = 2;
    var q = env.plan();
    assert.deepStrictEqual(names(q), ['production.order']);
    // Reached between plan and send.
    env.w.star[0].amount = 3;
    play(env, q);
    assert.deepStrictEqual(sentIds(env), []);
});

t.test('an output that cannot be read holds a row with a limit until it can', function () {
    var env = house({}, { limit: 3 });
    env.w.collections[0].output = 'throw';
    assert.deepStrictEqual(names(env.plan()), []);
    assert.strictEqual(env.mod.lastPass().limited[0].amount, null);
    assert.deepStrictEqual(sentIds(env), []);
    env.w.collections[0].output = 'ToolkitBuff';
    assert.deepStrictEqual(names(env.plan()), ['production.order']);
});
