'use strict';

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');

var assert = t.assert;

var DIR = 'C:/client/steward/adventures/scenarios';

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function setup() {
    var fs = airfs.make();
    var H = harness.boot({ host: { air: fs.air } });
    var S = H.Steward;
    return { fs: fs, S: S, sc: S.modules.adventures.scenarios };
}

function twins() {
    return {
        version: 1,
        label: 'Twins',
        adventure: 'BuffAdventures_Twins',
        trips: [
            {},
            { items: [{ buff: 'BattleBuffHurt_Bridge', grids: [3] }, { buff: 'ChangeSkin_Broadsheet', grids: [4, 5, 6] }] },
            { items: [{ buff: 'EmptyEffectBuff_Dynamite', grids: [7, 8, 9, 10], amount: 10 }] }
        ]
    };
}

function text(o) { return JSON.stringify(o); }

t.test('normTrips accepts the approved shape and visit-only trips', function () {
    var s = setup();
    var out = s.sc.normTrips(twins().trips);
    assert.strictEqual(out.length, 3);
    assert.deepStrictEqual(plain(out[0]), { items: [] });
    assert.deepStrictEqual(plain(out[1].items[0]), { buff: 'BattleBuffHurt_Bridge', grids: [3], amount: null, quest: null });
    assert.strictEqual(out[2].items[0].amount, 10);
});

t.test('normTrips rejects bad shapes', function () {
    var s = setup();
    var bad = [
        [],
        'x',
        [5],
        [{ items: 'x' }],
        [{ items: [{ grids: [1] }] }],
        [{ items: [{ buff: '', grids: [1] }] }],
        [{ items: [{ buff: 'A', grids: [] }] }],
        [{ items: [{ buff: 'A', grids: [0] }] }],
        [{ items: [{ buff: 'A', grids: [1.5] }] }],
        [{ items: [{ buff: 'A', grids: ['1'] }] }],
        [{ items: [{ buff: 'A', grids: [1], amount: 0 }] }],
        [{ items: [{ buff: 'A', grids: [1], amount: -2 }] }],
        [{ items: [{ buff: 'A', grids: [1], amount: 1.5 }] }]
    ];
    for (var i = 0; i < bad.length; i++) {
        assert.strictEqual(s.sc.normTrips(bad[i]), null, 'case ' + i);
    }
});

t.test('normTrips keeps a trimmed quest binding and rejects a bad one', function () {
    var s = setup();
    var o = twins();
    o.trips[1].items[0].quest = '  Buff_Adv_StormRecovery_SubQuest05 ';
    var out = s.sc.normTrips(o.trips);
    assert.strictEqual(out[1].items[0].quest, 'Buff_Adv_StormRecovery_SubQuest05');
    assert.strictEqual(out[1].items[1].quest, null);

    var bad = ['', '  ', 5, {}, []];
    for (var i = 0; i < bad.length; i++) {
        var b = twins();
        b.trips[1].items[0].quest = bad[i];
        assert.strictEqual(s.sc.normTrips(b.trips), null, 'case ' + i);
        var r = s.sc.fromText('a', 'p', text(b), 'file');
        assert.ok(/has a bad quest/.test(r.error), 'case ' + i + ' reason');
    }
});

t.test('fromText parses a scenario and reports why a broken one is broken', function () {
    var s = setup();
    var rec = s.sc.fromText('twins', 'built-in', text(twins()), 'builtin');
    assert.strictEqual(rec.id, 'twins');
    assert.strictEqual(rec.label, 'Twins');
    assert.strictEqual(rec.source, 'builtin');
    assert.strictEqual(rec.trips.length, 3);

    var o = twins();
    o.label = '  Padded  ';
    assert.strictEqual(s.sc.fromText('a', 'p', text(o), 'file').label, 'Padded');
    assert.strictEqual(s.sc.fromText('a', 'p', text(o), 'file').source, 'file');

    function reason(txt) {
        var r = s.sc.fromText('a', 'p', txt, 'file');
        assert.strictEqual(r.id, 'a');
        assert.strictEqual(r.path, 'p');
        return r.error;
    }
    assert.ok(/not valid JSON/.test(reason('{nope')));
    assert.ok(/not an object/.test(reason('[]')));
    var v = twins(); v.version = 2;
    assert.ok(/version/.test(reason(text(v))));
    var l = twins(); l.label = ' ';
    assert.ok(/label/.test(reason(text(l))));
    var a = twins(); a.adventure = '';
    assert.ok(/adventure/.test(reason(text(a))));
    var tr = twins(); tr.trips = [];
    assert.ok(/no trips/.test(reason(text(tr))));
    var bg = twins(); bg.trips[1].items[0].grids = [0];
    assert.ok(/trip 2 item 1 has a bad grid/.test(reason(text(bg))));
});

t.test('list merges built-ins and files, a file overrides, broken entries come last', function () {
    var s = setup();
    var other = twins(); other.label = 'Alpha';
    var over = twins(); over.label = 'Twins edited';
    s.S.modules.adventures.builtinScenarios = {
        twins: text(twins()),
        alpha: text(other),
        'bad id': text(twins())
    };
    s.fs.disk[DIR + '/twins.json'] = text(over);
    s.fs.disk[DIR + '/zeta.json'] = '{nope';
    s.fs.disk[DIR + '/notes.txt'] = 'x';
    var all = s.sc.list();
    assert.deepStrictEqual(plain(all.map(function (r) { return r.id; })), ['alpha', 'twins', 'zeta']);
    assert.strictEqual(all[0].source, 'builtin');
    assert.strictEqual(all[1].label, 'Twins edited');
    assert.strictEqual(all[1].source, 'file');
    assert.ok(all[2].error);
});

t.test('a broken user file replaces the built-in of its id', function () {
    var s = setup();
    s.S.modules.adventures.builtinScenarios = { twins: text(twins()) };
    s.fs.disk[DIR + '/twins.json'] = '{nope';
    var all = s.sc.list();
    assert.strictEqual(all.length, 1);
    assert.ok(all[0].error);
    assert.strictEqual(s.sc.get('twins'), null);
});

t.test('list works without a built-in table and get finds records', function () {
    var s = setup();
    assert.deepStrictEqual(plain(s.sc.list()), []);
    s.S.modules.adventures.builtinScenarios = { twins: text(twins()) };
    assert.strictEqual(s.sc.get('twins').label, 'Twins');
    assert.strictEqual(s.sc.get('missing'), null);
});

t.test('buffsOf lists unique names in trip order', function () {
    var s = setup();
    var o = twins();
    o.trips.push({ items: [{ buff: 'BattleBuffHurt_Bridge', grids: [1] }] });
    var rec = s.sc.fromText('a', 'p', text(o), 'file');
    assert.deepStrictEqual(plain(s.sc.buffsOf(rec)),
        ['BattleBuffHurt_Bridge', 'ChangeSkin_Broadsheet', 'EmptyEffectBuff_Dynamite']);
});

t.test('sendAmount defaults to 1 and needOf follows the amount rule', function () {
    var s = setup();
    var plainItem = { buff: 'B', grids: [4, 5, 6], amount: null };
    var capped = { buff: 'D', grids: [7, 8, 9, 10], amount: 10 };
    assert.strictEqual(s.sc.sendAmount(plainItem), 1);
    assert.strictEqual(s.sc.sendAmount(capped), 10);
    assert.strictEqual(s.sc.needOf(plainItem, 3), 3);
    assert.strictEqual(s.sc.needOf(capped, 4), 10);
    assert.strictEqual(s.sc.needOf(capped, 1), 10);
    assert.strictEqual(s.sc.needOf(capped, 0), 0);
});

t.test('tripNeeds sums per buff over open grids', function () {
    var s = setup();
    var trips = s.sc.normTrips(twins().trips);
    var all = function () { return true; };
    assert.deepStrictEqual(plain(s.sc.tripNeeds(trips[0], all)), {});
    assert.deepStrictEqual(plain(s.sc.tripNeeds(trips[1], all)),
        { BattleBuffHurt_Bridge: 1, ChangeSkin_Broadsheet: 3 });
    assert.deepStrictEqual(plain(s.sc.tripNeeds(trips[2], all)), { EmptyEffectBuff_Dynamite: 10 });
    var oneOpen = function (item, grid) { return grid === 7; };
    assert.deepStrictEqual(plain(s.sc.tripNeeds(trips[2], oneOpen)), { EmptyEffectBuff_Dynamite: 10 });
    var none = function () { return false; };
    assert.deepStrictEqual(plain(s.sc.tripNeeds(trips[2], none)), {});

    var twice = { items: [{ buff: 'X', grids: [1, 2], amount: null }, { buff: 'X', grids: [3], amount: null }] };
    assert.deepStrictEqual(plain(s.sc.tripNeeds(twice, all)), { X: 3 });
});

t.test('a trip may list the same buff twice; tripNeeds sums them', function () {
    var s = setup();
    var o = twins();
    o.trips[2] = { items: [{ buff: 'X', grids: [7], amount: 1 }, { buff: 'Y', grids: [7] },
        { buff: 'X', grids: [7], amount: 9 }] };
    var rec = s.sc.fromText('twice', 'built-in', text(o), 'builtin');
    assert.ok(!rec.error, rec.error);
    var items = rec.trips[2].items;
    assert.deepStrictEqual(plain(items.map(function (it) { return it.buff; })), ['X', 'Y', 'X']);
    assert.deepStrictEqual(plain(items.map(function (it) { return it.amount === undefined ? null : it.amount; })), [1, null, 9]);
    assert.deepStrictEqual(plain(s.sc.tripNeeds(rec.trips[2], function () { return true; })), { X: 10, Y: 1 });
    var firstDone = function (item) { return item !== items[0]; };
    assert.deepStrictEqual(plain(s.sc.tripNeeds(rec.trips[2], firstDone)), { X: 9, Y: 1 });
});

// ---- Venture files ---------------------------------------------------------

function venture() {
    return {
        version: 1,
        kind: 'venture',
        label: 'Queen',
        adventure: 'BuffAdventures_Queen',
        blocks: [
            { id: 'one', label: 'Block one', trips: [{ items: [{ buff: 'BattleBuffHurt_A', grids: [1, 2] }] }] },
            { id: 'two', label: 'Block two', trips: [{}, { items: [{ buff: 'EmptyEffectBuff_B', grids: [3], amount: 5 }] }] }
        ]
    };
}

function reasonOf(s, o) {
    var r = s.sc.fromText('v', 'p', text(o), 'file');
    assert.ok(r.error, 'expected a broken entry');
    return r;
}

t.test('kind defaults to scenario and an unknown kind is broken', function () {
    var s = setup();
    assert.strictEqual(s.sc.fromText('a', 'p', text(twins()), 'file').kind, 'scenario');
    var o = twins(); o.kind = 'scenario';
    assert.strictEqual(s.sc.fromText('a', 'p', text(o), 'file').kind, 'scenario');
    var u = twins(); u.kind = 'saga';
    var r = reasonOf(s, u);
    assert.ok(/unknown kind saga/.test(r.error));
    assert.strictEqual(r.kind, undefined);
});

t.test('a venture file parses into blocks and has no trips key', function () {
    var s = setup();
    var rec = s.sc.fromText('queen', 'built-in', text(venture()), 'builtin');
    assert.ok(!rec.error, rec.error);
    assert.strictEqual(rec.kind, 'venture');
    assert.strictEqual(rec.adventure, 'BuffAdventures_Queen');
    assert.strictEqual(rec.source, 'builtin');
    assert.strictEqual('trips' in rec, false);
    assert.deepStrictEqual(plain(rec.blocks.map(function (b) { return b.id + ':' + b.label + ':' + b.trips.length; })),
        ['one:Block one:1', 'two:Block two:2']);
    assert.strictEqual(rec.blocks[0].trips[0].items[0].amount, null);
});

t.test('a venture or scenario with the wrong list key is broken', function () {
    var s = setup();
    var v = venture(); v.trips = [{}];
    assert.ok(/has blocks, not trips/.test(reasonOf(s, v).error));
    var sc = twins(); sc.blocks = venture().blocks;
    assert.ok(/blocks need "kind": "venture"/.test(reasonOf(s, sc).error));
    var e1 = venture(); e1.blocks = [];
    assert.ok(/no blocks/.test(reasonOf(s, e1).error));
    var e2 = venture(); delete e2.blocks;
    assert.ok(/no blocks/.test(reasonOf(s, e2).error));
});

t.test('a bad block names the block', function () {
    var s = setup();
    var a = venture(); a.blocks[1].id = 'bad id';
    assert.ok(/block 2 has a bad id/.test(reasonOf(s, a).error));
    var a2 = venture(); delete a2.blocks[0].id;
    assert.ok(/block 1 has a bad id/.test(reasonOf(s, a2).error));
    var d = venture(); d.blocks[1].id = 'one';
    assert.ok(/block id one is used twice/.test(reasonOf(s, d).error));
    var l = venture(); l.blocks[1].label = '  ';
    assert.ok(/block two has no label/.test(reasonOf(s, l).error));
    var n = venture(); n.blocks[0] = 5;
    assert.ok(/block 1 is not an object/.test(reasonOf(s, n).error));
    var tr = venture(); tr.blocks[1].trips = [];
    assert.ok(/block two: no trips/.test(reasonOf(s, tr).error));
    var gr = venture(); gr.blocks[0].trips[0].items[0].grids = [0];
    assert.ok(/block one: trip 1 item 1 has a bad grid/.test(reasonOf(s, gr).error));
});

t.test('clicks on a block or a trip break a file of either kind', function () {
    var s = setup();
    var b = venture(); b.blocks[0].clicks = [];
    assert.ok(/block one: map clicks need a newer steward/.test(reasonOf(s, b).error));
    var bt = venture(); bt.blocks[1].trips[0].clicks = [];
    assert.ok(/block two: trip 1: map clicks need a newer steward/.test(reasonOf(s, bt).error));
    var st = twins(); st.trips[1].clicks = [{}];
    assert.ok(/trip 2: map clicks need a newer steward/.test(reasonOf(s, st).error));
    assert.strictEqual(s.sc.normTrips(st.trips), null);
});

t.test('a broken entry carries the kind and map read before the error', function () {
    var s = setup();
    var v = venture(); v.blocks = [];
    var r = reasonOf(s, v);
    assert.strictEqual(r.kind, 'venture');
    assert.strictEqual(r.adventure, 'BuffAdventures_Queen');
    var noMap = venture(); noMap.adventure = '';
    var r2 = reasonOf(s, noMap);
    assert.strictEqual(r2.kind, 'venture');
    assert.strictEqual(r2.adventure, undefined);
    var plainBad = twins(); plainBad.trips = [];
    var r3 = reasonOf(s, plainBad);
    assert.strictEqual(r3.kind, 'scenario');
    assert.strictEqual(r3.adventure, 'BuffAdventures_Twins');
});

function ventureStore(s, extra) {
    var other = venture(); other.label = 'Queen two'; other.blocks = [{ id: 'one', label: 'Other one', trips: [{}] }];
    var table = {
        queen: text(venture()),
        twins: text(twins()),
        queen_b: text(other)
    };
    if (extra) for (var k in extra) table[k] = extra[k];
    s.S.modules.adventures.builtinScenarios = table;
}

t.test('a user file of the same id replaces the whole built-in venture file', function () {
    var s = setup();
    ventureStore(s);
    var over = venture(); over.blocks = [over.blocks[1]];
    s.fs.disk[DIR + '/queen.json'] = text(over);
    var rec = s.sc.getVenture('queen');
    assert.strictEqual(rec.source, 'file');
    assert.deepStrictEqual(plain(rec.blocks.map(function (b) { return b.id; })), ['two']);
    assert.strictEqual(s.sc.getBlock('queen/one'), null);
});

t.test('listScenarios drops venture entries and keeps broken unknown-kind ones', function () {
    var s = setup();
    var unk = twins(); unk.kind = 'saga';
    var badV = venture(); badV.blocks = [];
    ventureStore(s, { saga: text(unk), badv: text(badV) });
    var ids = plain(s.sc.listScenarios().map(function (r) { return r.id; }));
    assert.deepStrictEqual(ids, ['twins', 'saga']);
    assert.deepStrictEqual(plain(s.sc.list().map(function (r) { return r.id; })), ['queen', 'queen_b', 'twins', 'badv', 'saga']);
});

t.test('getScenario and getVenture filter by kind', function () {
    var s = setup();
    ventureStore(s);
    assert.strictEqual(s.sc.getScenario('twins').id, 'twins');
    assert.strictEqual(s.sc.getScenario('queen'), null);
    assert.strictEqual(s.sc.getVenture('queen').id, 'queen');
    assert.strictEqual(s.sc.getVenture('twins'), null);
    assert.strictEqual(s.sc.getVenture('missing'), null);
    assert.strictEqual(s.sc.isVenture(null), false);
    assert.strictEqual(s.sc.isVenture({ kind: 'venture', error: 'x' }), true);
});

t.test('blockRef and parseRef round-trip and refuse malformed refs', function () {
    var s = setup();
    assert.strictEqual(s.sc.blockRef('queen', 'one'), 'queen/one');
    assert.deepStrictEqual(plain(s.sc.parseRef('queen/one')), { venture: 'queen', block: 'one' });
    var bad = ['a', 'a/', '/b', 'a/b/c', 'a b/c', '', null, 5, undefined];
    for (var i = 0; i < bad.length; i++) assert.strictEqual(s.sc.parseRef(bad[i]), null, 'case ' + i);
});

t.test('getBlock returns the view and null for each failure', function () {
    var s = setup();
    var badV = venture(); badV.blocks = [];
    ventureStore(s, { badv: text(badV) });
    var v = s.sc.getBlock('queen/two');
    assert.strictEqual(v.ref, 'queen/two');
    assert.strictEqual(v.id, 'two');
    assert.strictEqual(v.label, 'Block two');
    assert.strictEqual(v.venture, 'queen');
    assert.strictEqual(v.ventureLabel, 'Queen');
    assert.strictEqual(v.adventure, 'BuffAdventures_Queen');
    assert.strictEqual(v.trips.length, 2);
    assert.strictEqual(s.sc.getBlock('queen/nope'), null);
    assert.strictEqual(s.sc.getBlock('gone/one'), null);
    assert.strictEqual(s.sc.getBlock('badv/one'), null);
    assert.strictEqual(s.sc.getBlock('twins/one'), null);
    assert.strictEqual(s.sc.getBlock('queen'), null);
});

t.test('blocksFor lists only that map, venture order then file order', function () {
    var s = setup();
    var elsewhere = venture(); elsewhere.adventure = 'BuffAdventures_Other';
    ventureStore(s, { other: text(elsewhere) });
    var refs = plain(s.sc.blocksFor('BuffAdventures_Queen').map(function (b) { return b.ref; }));
    assert.deepStrictEqual(refs, ['queen/one', 'queen/two', 'queen_b/one']);
    assert.deepStrictEqual(plain(s.sc.blocksFor('BuffAdventures_Other').map(function (b) { return b.ref; })),
        ['other/one', 'other/two']);
    assert.deepStrictEqual(plain(s.sc.blocksFor('BuffAdventures_Twins')), []);
});

t.test('ventureMaps lists a map only for a readable venture file', function () {
    var s = setup();
    var broken = venture(); broken.adventure = 'BuffAdventures_Gone'; broken.blocks = [];
    ventureStore(s, { gone: text(broken) });
    assert.deepStrictEqual(plain(s.sc.ventureMaps()), ['BuffAdventures_Queen']);
});

t.test('brokenVentures names broken files of the map and those with no readable map', function () {
    var s = setup();
    var mine = venture(); mine.blocks = [];
    var other = venture(); other.adventure = 'BuffAdventures_Other'; other.blocks = [];
    var noMap = venture(); noMap.adventure = '';
    ventureStore(s, { mine: text(mine), other: text(other), nomap: text(noMap), junk: '{nope' });
    var ids = plain(s.sc.brokenVentures('BuffAdventures_Queen').map(function (r) { return r.id; }));
    assert.deepStrictEqual(ids, ['mine', 'nomap']);
});

t.test('blockProblems reports each failure and passes a good block', function () {
    var s = setup();
    var badV = venture(); badV.blocks = [];
    ventureStore(s, { badv: text(badV) });
    var map = 'BuffAdventures_Queen';
    s.S.core.production.isProduceable = function () { return true; };
    assert.deepStrictEqual(plain(s.sc.blockProblems('queen/one', map)), []);
    assert.deepStrictEqual(plain(s.sc.blockProblems('queen/one', '')), []);
    assert.ok(/bad venture block x/.test(s.sc.blockProblems('x', map)[0]));
    assert.deepStrictEqual(plain(s.sc.blockProblems('gone/one', map)), ['venture gone is missing']);
    assert.ok(/venture badv is broken: no blocks/.test(s.sc.blockProblems('badv/one', map)[0]));
    assert.deepStrictEqual(plain(s.sc.blockProblems('twins/one', map)), ['twins is a scenario, not a venture']);
    assert.deepStrictEqual(plain(s.sc.blockProblems('queen/nope', map)), ['venture queen has no block nope']);
    var wrong = s.sc.blockProblems('queen/one', 'BuffAdventures_Twins');
    assert.ok(/venture block "Block one" is for .*, not this map/.test(wrong[0]));
});

t.test('blockProblems reports unknown items and unreadable definitions', function () {
    var s = setup();
    ventureStore(s);
    var production = s.S.core.production;
    var saved = production.isProduceable;
    try {
        production.isProduceable = function (n) { return n !== 'BattleBuffHurt_A'; };
        assert.deepStrictEqual(plain(s.sc.blockProblems('queen/one', '')), ['unknown item BattleBuffHurt_A']);
        production.isProduceable = function () { return null; };
        assert.ok(/cannot be read right now/.test(s.sc.blockProblems('queen/one', '')[0]));
    } finally {
        production.isProduceable = saved;
    }
});

t.test('blockSummary counts items, grids and trips', function () {
    var s = setup();
    ventureStore(s);
    // One item on two grids: 2 produced, 2 grids, one trip.
    assert.strictEqual(s.sc.blockSummary(s.sc.getBlock('queen/one')), 'produce 2 items · apply to 2 grids');
    // Amount 5 on one grid: 5 produced, 1 grid, two trips.
    assert.strictEqual(s.sc.blockSummary(s.sc.getBlock('queen/two')), 'produce 5 items · apply to 1 grid · 2 trips');
    var one = { trips: [{ items: [{ buff: 'X', grids: [1], amount: null }] }] };
    assert.strictEqual(s.sc.blockSummary(one), 'produce 1 item · apply to 1 grid');
    assert.strictEqual(s.sc.blockSummary(null), 'produce 0 items · apply to 0 grids');
});

t.test('legPlan ranges each venture row, repeats a ref, skips a missing block', function () {
    var s = setup();
    ventureStore(s);
    var V = s.S.TemplateStep.Venture;
    function row(ref) { return { step: V, block: ref }; }
    var plan = s.sc.legPlan([row('queen/one'), row('queen/two')]);
    assert.strictEqual(plan.trips.length, 3);
    assert.deepStrictEqual(plain(plan.blocks), [
        { at: 0, ref: 'queen/one', label: 'Block one', from: 0, to: 1 },
        { at: 1, ref: 'queen/two', label: 'Block two', from: 1, to: 3 }
    ]);

    var twice = s.sc.legPlan([row('queen/one'), row('queen/one')]);
    assert.deepStrictEqual(plain(twice.blocks.map(function (b) { return [b.from, b.to]; })), [[0, 1], [1, 2]]);
    assert.strictEqual(twice.blocks[1].ref, 'queen/one');

    var skipped = s.sc.legPlan([row('queen/one'), row('queen/nope'), row('queen/two')]);
    assert.deepStrictEqual(plain(skipped.blocks.map(function (b) { return b.at + ':' + b.ref; })), ['0:queen/one', '2:queen/two']);

    assert.deepStrictEqual(plain(s.sc.legPlan([])), { trips: [], blocks: [] });
    assert.deepStrictEqual(plain(s.sc.legPlan(null)), { trips: [], blocks: [] });
});
