'use strict';

// Venture block rows of a template run: the leg the row starts (home for the
// block's items and back to apply them, the generals left on the island),
// its guards in state, home and module, the run file, and the wave-finish
// gate that holds the row until every earlier wave is over, and the jump home
// after a block, which the block's finished jump must not hold back. Runs on
// the home world of tests/stubs/adventures.js with the island open and viewed,
// one venture file with blocks A and B in the built-in table.
//
// drive() ticks and plays one pass at a time and helps the world the way the
// game would between passes: production finishes at Produce.

var fsys = require('fs');
var path = require('path');
var t = require('../runner');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var HOME = W.HOME;
var ZONE = W.ZONE;
var LOADOUT = W.LOADOUT;
var W1 = 'C:/b/w1.txt';
var W2 = 'C:/b/w2.txt';

var tick = W.tick;
var play = W.play;
var stepName = W.stepName;
var plain = W.plain;
var writeJson = W.writeJson;

var FISH = 'BattleBuffHurt_BuffAd_FishCurseLifter';
var STONE = 'BattleBuffHurt_BuffAd_WhiteStoneDetector';
var QA = 'BuffAdv_Test_SubA';
var QB = 'BuffAdv_Test_SubB';
var VID = 'vtest';
var REF_A = VID + '/a';
var REF_B = VID + '/b';
var COST = [{ name_string: 'Wood', amount: 2 }];

// The venture file of the world's map: by default block A applies one FISH
// to 1030 and block B one STONE to 2847; aGrids changes block A's grids, and
// wait gives block A an empty first trip that only visits the island.
function ventureText(aGrids, wait) {
    var aTrips = [{ items: [{ buff: FISH, grids: aGrids || [1030], quest: QA }] }];
    if (wait) aTrips.unshift({});
    return JSON.stringify({
        version: 1, kind: 'venture', label: 'Test venture', adventure: 'BlackKnights',
        blocks: [
            { id: 'a', label: 'Block A', trips: aTrips },
            { id: 'b', label: 'Block B', trips: [{ items: [{ buff: STONE, grids: [2847], quest: QB }] }] }
        ]
    });
}

function gen(uid, name, grid, army) {
    return AC.general({ uid: uid, name: name, grid: grid, army: army || {} });
}

// The home world with the run's map open and viewed: Anna (1.1) and Bert
// (1.2) idle on the island, the venture file in the built-in table, its items
// produceable and the quests that want them running. o.text replaces the
// venture file, o.extraItems adds produceable buffs and o.gridBuildings names
// the buildings standing on the island.
function ventureWorld(o) {
    o = o || {};
    var g1 = gen('1.1', 'Anna', 10, { Rifle: 5 });
    var g2 = gen('1.2', 'Bert', 20, { Rifle: 3 });
    var items = {};
    items[FISH] = { group: '0', yield: 1, costs: COST };
    items[STONE] = { group: '0', yield: 1, costs: COST };
    (o.extraItems || []).forEach(function (buff) { items[buff] = { group: '0', yield: 1, costs: COST }; });
    var w = W.world({
        home: true, generals: [g1, g2], free: { Rifle: 20, Bow: 0 }, items: items, resources: { Wood: 1000 },
        quests: o.quests || [
            { key: 'qa', name: QA, item: FISH, grids: o.aGrids || [1030] },
            { key: 'qb', name: QB, item: STONE, grids: [2847] },
            { key: 'q9', name: 'Final', finished: false, last: true }
        ],
        gridNeed: o.gridNeed || { 1030: 1, 1031: 1, 2847: 1 }, gridBuildings: o.gridBuildings,
        settings: { retrain: true }
    });
    w.g1 = g1;
    w.g2 = g2;
    w.gi = w.H.host.game.gi;
    w.S.modules.adventures.builtinScenarios = {};
    w.S.modules.adventures.builtinScenarios[VID] = o.text || ventureText(o.aGrids, o.wait);
    writeJson(w.fs, LOADOUT, {
        '1.1': { grid: 10, army: { Rifle: 5 } },
        '1.2': { grid: 20, army: { Rifle: 3 } }
    });
    writeJson(w.fs, W1, {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
    writeJson(w.fs, W2, { '1.1': { grid: 10, target: 300, army: { Rifle: 5 }, order: 1, name: 'Anna' } });
    w.adventures = [{ adventureName: 'BlackKnights', zoneID: ZONE }];
    w.lists[HOME].length = 0;
    w.place(g1, ZONE);
    w.place(g2, ZONE);
    w.frees[ZONE] = {};
    w.gi.visitZone(ZONE);
    return w;
}

function vrow(ref) { return { step: 'venture', block: ref }; }

// A template run over paths with its venture blocks copied the way a start
// does (scenarios.legPlan), at o.step (Gate) of wave o.waveIndex.
function startVenture(w, paths, o) {
    o = o || {};
    var lp = w.S.modules.adventures.scenarios.legPlan(paths);
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights',
        zoneId: ZONE, paths: paths, loadoutPath: LOADOUT, loadoutKeys: { '1.1': true, '1.2': true },
        waveIndex: o.waveIndex || 0, speedBuff: '', step: o.step || w.S.WaveStep.Gate,
        trips: lp.trips, blocks: lp.blocks, trip: o.trip || 0
    });
    var k;
    for (k in (o.run || {})) if (Object.prototype.hasOwnProperty.call(o.run, k)) r[k] = o.run[k];
    w.st.begin({
        templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: o.count || 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    return w.st.run();
}

// Ticks and plays pass by pass until the run is no longer Running or
// o.until(w, name) holds. Production finishes while the run waits at Produce.
function drive(w, o) {
    o = o || {};
    var max = o.max || 400;
    for (var i = 0; i < max; i++) {
        var r = w.st.run();
        if (!r || r.status !== w.S.RunStatus.Running) return i;
        var name = stepName(w);
        if (o.until && o.until(w, name)) return i;
        if (name === 'Produce' && !o.noProduce) w.produce();
        if (o.on) o.on(w, name);
        tick(w);
        play(w);
        w.t += typeof o.dt === 'number' ? o.dt : 5000;
    }
    return i;
}

function at(name) {
    return function (w, n) { return n === name; };
}

function logLines(w) {
    return w.H.logs().filter(function (l) { return l.category === 'adventures'; })
        .map(function (l) { return l.args.join(' '); });
}

function logged(w, re) {
    return logLines(w).some(function (l) { return re.test(l); });
}

// Run transitions logged by state.go(): [{ from, to, text }] in order.
function transitions(w) {
    var out = [];
    logLines(w).forEach(function (line) {
        var m = /^([^:]+): (\w+) -> (\w+)(?: \(|$)/.exec(line);
        if (m) out.push({ from: m[2], to: m[3], text: line });
    });
    return out;
}

function assertStep(w, name) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status + (r.pause ? ': ' + r.pause.message : ''));
    assert.strictEqual(stepName(w), name, 'step ' + stepName(w));
}

function assertPaused(w, reason, re) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status + ' at ' + stepName(w));
    assert.strictEqual(r.pause.reason, reason, 'reason ' + r.pause.reason + ': ' + r.pause.message);
    if (re) assert.ok(re.test(r.pause.message), r.pause.message);
}

function sendsTo(w, buff) {
    return w.itemSends.filter(function (s) { return s.buff === buff; });
}

var PATHS = [W1, vrow(REF_A), W2];

var COLLECT_ON = { enabled: true, namePatterns: [], adventureZones: true };

function readLag(w) {
    return w.S.modules.adventures.loader.READ_LAG_MS;
}

// One scheduler pass ms after the last one.
function pass(w, ms) {
    w.t += ms;
    tick(w);
    play(w);
}

function busyText(w) {
    var b = w.st.busyOf(w.st.run());
    return b ? b.text : '';
}

function leftGate(w) {
    return transitions(w).some(function (x) { return x.from === 'Gate' && x.to !== 'Gate'; });
}

// The run at the venture row's Gate, wave 1 confirmed before it.
function gateWorld(o) {
    var w = ventureWorld(o);
    startVenture(w, (o && o.paths) || PATHS, { waveIndex: (o && o.waveIndex) || 1, run: o && o.run });
    return w;
}

// Passes every 5 s for ms; the row must hold its Gate the whole time.
function holdsGate(w, ms, re) {
    var end = w.t + ms;
    while (w.t < end) {
        pass(w, 5000);
        assertStep(w, 'Gate');
        assert.ok(!leftGate(w), 'the leg did not start: ' + logLines(w).join('\n'));
        if (re) assert.ok(re.test(busyText(w)), 'busy text: ' + busyText(w));
    }
}

// Passes every 5 s until the leg left the Gate; returns whether it did.
function leavesGate(w, ms) {
    var end = w.t + ms;
    while (w.t < end && !leftGate(w)) pass(w, 5000);
    return leftGate(w);
}

// ---- the walk -------------------------------------------------------------------

t.test('walk: leg goes home, produces, returns, applies, waits, back to Gate', function () {
    var w = ventureWorld();
    startVenture(w, PATHS, { waveIndex: 1 });
    drive(w, { until: function (w2) { return w2.st.run().waveIndex === 2; } });
    var r = w.st.run();
    assert.strictEqual(r.waveIndex, 2, 'step ' + stepName(w) + (r.pause ? ': ' + r.pause.message : ''));
    assert.ok(w.st.isWaveStep(r.step), 'wave 2 runs: ' + stepName(w));
    var names = transitions(w).map(function (x) { return x.from + '->' + x.to; });
    assert.deepStrictEqual(names, [
        'Gate->JumpHome', 'JumpHome->ArriveHome', 'ArriveHome->Produce', 'Produce->StartMap', 'StartMap->Jump',
        'Jump->Apply', 'Apply->Trip', 'Trip->Gate', 'Gate->Gate'
    ], names.join(' '));
    assert.ok(logged(w, /StartMap -> Jump \(map open; skipped Depart\)/), logLines(w).join('\n'));
    assert.ok(logged(w, /Trip -> Gate \(block Block A done\)/));
    assert.ok(logged(w, /Gate -> Gate \(venture block done\)/));
    assert.ok(logged(w, /apply BattleBuffHurt_BuffAd_FishCurseLifter.* -> 1030/), logLines(w).join('\n'));
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030]);
    assert.deepStrictEqual(plain(w.productionOrders.map(function (o) { return [o.unit, o.amount]; })), [[FISH, 1]]);
    assert.strictEqual(w.buffActions.filter(function (b) { return b.type === 'Adventure'; }).length, 0, 'no map start');
    assert.strictEqual(w.zoneSends.length, 0, 'no general sent home');
    assert.ok(w.lists[ZONE].indexOf(w.g1) >= 0 && w.lists[ZONE].indexOf(w.g2) >= 0, 'both generals on the island');
    assert.strictEqual(r.leg, null);
    assert.strictEqual(r.trip, 1, 'the block\'s trips count as done');
});

t.test('walk: shortcut applies without the home trip when the star menu holds the items', function () {
    var w = ventureWorld();
    w.setStock(FISH, 1);
    startVenture(w, PATHS, { waveIndex: 1 });
    drive(w, { until: function (w2) { return w2.st.run().waveIndex === 2; } });
    assert.strictEqual(w.st.run().waveIndex, 2, 'step ' + stepName(w));
    var names = transitions(w).map(function (x) { return x.from + '->' + x.to; });
    assert.deepStrictEqual(names, ['Gate->Apply', 'Apply->Trip', 'Trip->Gate', 'Gate->Gate'], names.join(' '));
    assert.ok(logged(w, /block Block A, trip 1\/1: items in the star menu; home trip skipped/), logLines(w).join('\n'));
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030]);
    assert.strictEqual(w.productionOrders.length, 0, 'nothing produced');
    assert.strictEqual(w.gi.mCurrentViewedZoneID, ZONE, 'never left the island');
});

t.test('walk: two blocks use distinct trip indexes and marks', function () {
    var w = ventureWorld();
    var r = startVenture(w, [vrow(REF_A), W1, vrow(REF_B)], { waveIndex: 0 });
    assert.deepStrictEqual(plain(r.blocks), [
        { at: 0, ref: REF_A, label: 'Block A', from: 0, to: 1 },
        { at: 2, ref: REF_B, label: 'Block B', from: 1, to: 2 }
    ]);
    var applied = [];
    function note(w2, name) {
        if (name === 'Apply') applied.push(w2.st.run().trip);
    }
    drive(w, { on: note, until: function (w2) { return w2.st.run().waveIndex === 1; } });
    assert.strictEqual(w.st.run().trip, 1, 'block A ends at its to');
    // Wave 1 is over: the run stands at the second venture row.
    w.st.run().waveIndex = 2;
    w.st.go(w.S.WaveStep.Gate, 'wave 1 done');
    drive(w, { on: note, until: function (w2) { return w2.st.run().waveIndex === 3; } });
    r = w.st.run();
    assert.strictEqual(r.trip, 2, 'block B ends at its to');
    assert.ok(applied.indexOf(0) >= 0 && applied.indexOf(1) >= 0, 'Apply ran trip 0 and trip 1: ' + applied.join(','));
    assert.ok(applied.indexOf(0) < applied.indexOf(1));
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030]);
    assert.deepStrictEqual(sendsTo(w, STONE).map(function (s) { return s.grid; }), [2847]);
    var marks = Object.keys(r.marks || {});
    assert.ok(marks.indexOf('apply:0:' + FISH + ':1030') >= 0, marks.join(','));
    assert.ok(marks.indexOf('apply:1:' + STONE + ':2847') >= 0, marks.join(','));
    assert.ok(logged(w, /Trip -> Gate \(block Block B done\)/), logLines(w).join('\n'));
});

t.test('walk: the last block trip waits for the quest objects, then returns to Gate, no Clear', function () {
    var w = ventureWorld({ quests: [{ key: 'qa', name: QA, item: FISH, grids: [1030], met: true, stayOpen: true },
        { key: 'q9', name: 'Final', last: true }] });
    w.setStock(FISH, 1);
    w.H.settings.write('collect', COLLECT_ON);
    startVenture(w, PATHS, { waveIndex: 1 });
    drive(w, { until: at('Trip') });
    assertStep(w, 'Trip');
    w.pickups = [{ grid: 31, name: 'BuildingBucket', kind: 'collectible', named: true, zoneId: ZONE }];
    for (var i = 0; i < 12; i++) pass(w, 5000);
    assertStep(w, 'Trip');
    w.pickups = [];
    drive(w, { until: function (w2) { return w2.st.run().waveIndex === 2; } });
    assert.strictEqual(w.st.run().waveIndex, 2, 'step ' + stepName(w));
    assert.ok(logged(w, /Trip -> Gate \(block Block A done\)/), logLines(w).join('\n'));
    assert.ok(!transitions(w).some(function (x) { return x.to === 'Clear'; }), 'no Clear in a leg');
});

t.test('walk: stock-out inside a leg goes home and back to the same trip', function () {
    var w = ventureWorld({ aGrids: [1030, 1031] });
    startVenture(w, PATHS, { waveIndex: 1 });
    var cut = false;
    var seen = [];
    drive(w, { until: function (w2) { return w2.st.run().waveIndex === 2; }, on: function (w2, name) {
        var s = name + ':' + w2.st.run().trip;
        if (seen[seen.length - 1] !== s) seen.push(s);
        // Something else used one of the two items made for the trip.
        if (name === 'Apply' && !cut) {
            cut = true;
            w2.setStock(FISH, 1);
        }
    } });
    assert.strictEqual(w.st.run().waveIndex, 2, 'step ' + stepName(w) + ' ' + seen.join(' '));
    assert.ok(logged(w, /out of BattleBuffHurt_BuffAd_FishCurseLifter with 1 grid\(s\) left; going home for more/),
        logLines(w).join('\n'));
    var first = seen.indexOf('Apply:0');
    var home = seen.indexOf('JumpHome:0', first);
    assert.ok(first >= 0 && home > first, 'home after the first Apply: ' + seen.join(' '));
    assert.ok(seen.indexOf('Produce:0', home) > home, 'Produce for the same trip: ' + seen.join(' '));
    assert.ok(seen.lastIndexOf('Apply:0') > home, 'back to Apply of the same trip: ' + seen.join(' '));
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030, 1031]);
    assert.strictEqual(w.zoneSends.length, 0);
});

t.test('walk: a venture file changed after the start does not change the running block', function () {
    var w = ventureWorld();
    startVenture(w, PATHS, { waveIndex: 1 });
    w.S.modules.adventures.builtinScenarios[VID] = ventureText([1031]);
    drive(w, { until: function (w2) { return w2.st.run().waveIndex === 2; } });
    assert.strictEqual(w.st.run().waveIndex, 2, 'step ' + stepName(w));
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030]);
    assert.strictEqual(w.st.run().blocks[0].to, 1);
});

t.test('walk: a venture row without its block in the run pauses WaveFile', function () {
    var w = ventureWorld();
    var r = startVenture(w, PATHS, { waveIndex: 1, run: { blocks: [], trips: [] } });
    assert.strictEqual(w.st.enterLeg(r, w.S.RunStep.JumpHome, 'test'), false);
    assertPaused(w, w.S.RunPause.WaveFile, /its venture block is not in this run; Stop and start the run again$/);
    assert.strictEqual(r.leg, null);
    var w2 = ventureWorld();
    startVenture(w2, PATHS, { waveIndex: 1, run: { blocks: [], trips: [] } });
    drive(w2, {});
    assertPaused(w2, w2.S.RunPause.WaveFile, /its venture block is not in this run/);
    assert.strictEqual(w2.gi.mCurrentViewedZoneID, ZONE, 'no home trip');
});

// ---- guards in a leg ------------------------------------------------------------

// The option of every row of the step table, once each.
function options(w) {
    var out = [];
    w.st.stepRows().forEach(function (row) {
        if (out.indexOf(row.option) < 0) out.push(row.option);
    });
    return out;
}

t.test('kindOff: in a leg equals the scenario answer, outside it the template one', function () {
    var w = ventureWorld();
    var r = startVenture(w, PATHS, { waveIndex: 1 });
    var plainRun = w.st.newRun({ id: 1, templateId: 't1', label: 'x', adventure: 'BlackKnights', paths: [W1] });
    var scen = w.st.newRun({ id: 2, templateId: '', scenarioId: 's', label: 'x', adventure: 'BlackKnights',
        trips: [{ items: [] }] });
    var opts = options(w);
    assert.ok(opts.length > 2, 'the table has options: ' + opts.join(','));
    opts.forEach(function (o) {
        assert.strictEqual(w.st.kindOff(r, o), w.st.kindOff(plainRun, o), 'outside a leg, option ' + o);
    });
    assert.strictEqual(w.st.enterLeg(r, w.S.RunStep.JumpHome, 'test'), true);
    assert.strictEqual(w.st.inLeg(r), true);
    opts.forEach(function (o) {
        assert.strictEqual(w.st.kindOff(r, o), w.st.kindOff(scen, o), 'in a leg, option ' + o);
    });
    assert.ok(/block Block A, trip 1\/1/.test(w.st.status()), w.st.status());
});

t.test('scenarioOnly: true for the scenario option only, and it is the plain run kindOff answer', function () {
    var w = ventureWorld();
    var plainRun = w.st.newRun({ id: 1, templateId: 't1', label: 'x', adventure: 'BlackKnights', paths: [W1] });
    var opts = options(w);
    assert.strictEqual(w.st.scenarioOnly('scenario'), true);
    opts.forEach(function (o) {
        if (o !== 'scenario') assert.strictEqual(w.st.scenarioOnly(o), false, 'option ' + o);
        assert.strictEqual(w.st.kindOff(plainRun, o), w.st.scenarioOnly(o), 'plain run, option ' + o);
    });
});

t.test('blockTrip: 1-based trip held on the last trip, and legTrip delegates to it', function () {
    var w = ventureWorld();
    var b = { from: 1, to: 3 };
    assert.deepStrictEqual(plain(w.st.blockTrip(b, 1)), { k: 1, n: 2 });
    assert.deepStrictEqual(plain(w.st.blockTrip(b, 2)), { k: 2, n: 2 });
    assert.deepStrictEqual(plain(w.st.blockTrip(b, 5)), { k: 2, n: 2 });
    var r = startVenture(w, PATHS, { waveIndex: 1 });
    assert.strictEqual(w.st.enterLeg(r, w.S.RunStep.JumpHome, 'test'), true);
    assert.deepStrictEqual(plain(w.st.legTrip(r)), plain(w.st.blockTrip(w.st.legOf(r), r.trip)));
});

t.test('settled: false at ArriveHome in a leg of the last run', function () {
    var w = ventureWorld();
    var r = startVenture(w, PATHS, { waveIndex: 1, step: w.S.RunStep.ArriveHome, run: { leg: 1 } });
    assert.strictEqual(w.st.settled(w.st.current()), false, 'a leg goes back to the waves');
    r.leg = null;
    assert.strictEqual(w.st.settled(w.st.current()), true, 'the same run outside a leg is over');
});

// Records every scheduler hold the module asks for.
function countHolds(w) {
    var sch = w.S.kernel.scheduler;
    var hold = sch.hold;
    var c = { n: 0 };
    sch.hold = function () {
        c.n++;
        return hold.apply(sch, arguments);
    };
    return c;
}

// The run in the leg at StartMap on the home map, block trip 1.
function legAtStartMap(w) {
    w.gi.visitZone(HOME);
    return startVenture(w, PATHS, { waveIndex: 1, step: w.S.RunStep.StartMap, run: { leg: 1 } });
}

t.test('module: no map-start hold during a leg', function () {
    var w = ventureWorld();
    w.adventures = [];
    legAtStartMap(w);
    var c = countHolds(w);
    for (var i = 0; i < 4; i++) pass(w, 5000);
    assertStep(w, 'StartMap');
    assert.strictEqual(c.n, 0, 'no hold in a leg');
    // The same step outside a leg takes the hold.
    var w2 = ventureWorld();
    w2.adventures = [];
    w2.gi.visitZone(HOME);
    startVenture(w2, PATHS, { waveIndex: 1, step: w2.S.RunStep.StartMap });
    var c2 = countHolds(w2);
    tick(w2);
    assert.ok(c2.n > 0, 'a run outside a leg holds the map start');
});

t.test('StartMap in a leg never sends a start: waits for the map, pauses after the grace', function () {
    var w = ventureWorld();
    w.adventures = [];
    legAtStartMap(w);
    var grace = w.S.kernel.TIMEOUTS.READ_MAX_MS;
    pass(w, 5000);
    assertStep(w, 'StartMap');
    assert.ok(/map not listed/.test(busyText(w)), busyText(w));
    W.ticksFor(w, grace + 60000);
    play(w);
    assertPaused(w, w.S.RunPause.JumpFailed, /adventure no longer open/);
    assert.strictEqual(w.buffActions.filter(function (b) { return b.type === 'Adventure'; }).length, 0, 'no map start');
});

t.test('StartMap in a leg with the map listed goes on to Jump, skipping Depart', function () {
    var w = ventureWorld();
    legAtStartMap(w);
    pass(w, 5000);
    assert.ok(logged(w, /StartMap -> Jump \(map open; skipped Depart\)/), logLines(w).join('\n'));
    assert.strictEqual(w.buffActions.filter(function (b) { return b.type === 'Adventure'; }).length, 0);
});

// ---- run file and series --------------------------------------------------------

// A client restart on the same disk: the run read back from its file.
function restart(w) {
    var w2 = W.world({
        home: true, fs: w.fs, generals: [], free: {}, items: w.items,
        settings: w.S.kernel.settings.read('adventures') || {}
    });
    w2.gi = w2.H.host.game.gi;
    w2.mod.boot();
    assert.ok(w2.st.run(), 'the run came back from the file');
    return w2;
}

t.test('normRun: blocks and leg round-trip through the run file', function () {
    var w = ventureWorld();
    w.gi.visitZone(HOME);
    var r = startVenture(w, PATHS, { waveIndex: 1, step: w.S.RunStep.Produce, run: { leg: 1 } });
    var blocks = plain(r.blocks);
    w.st.save();
    var r2 = restart(w).st.run();
    assert.strictEqual(r2.status, w.S.RunStatus.Running, r2.pause ? r2.pause.message : '');
    assert.deepStrictEqual(plain(r2.blocks), blocks);
    assert.strictEqual(r2.leg, 1);
    assert.strictEqual(r2.trip, 0);
    assert.deepStrictEqual(plain(r2.trips), plain(r.trips));
});

t.test('normRun: bad venture blocks or a leg naming no block pause on load', function () {
    var cases = [
        function (run) { run.blocks[0].to = 5; },
        function (run) { run.blocks[0].at = 9; },
        function (run) { run.leg = 2; },
        function (run) { run.trips = [{ items: [{ buff: FISH, grids: [] }] }]; }
    ];
    cases.forEach(function (edit, i) {
        var w = ventureWorld();
        w.gi.visitZone(HOME);
        startVenture(w, PATHS, { waveIndex: 1, step: w.S.RunStep.Produce, run: { leg: 1 } });
        w.st.save();
        var file = JSON.parse(w.fs.disk[W.RUN_FILE]);
        edit(file.run);
        w.fs.disk[W.RUN_FILE] = JSON.stringify(file);
        var w2 = restart(w);
        var r = w2.st.run();
        assert.strictEqual(r.status, w2.S.RunStatus.Paused, 'case ' + i);
        assert.strictEqual(r.pause.reason, w2.S.RunPause.WaveFile, 'case ' + i);
        assert.ok(/bad venture blocks/.test(r.pause.message), 'case ' + i + ': ' + r.pause.message);
        assert.deepStrictEqual(plain(r.blocks), [], 'case ' + i);
        assert.strictEqual(r.leg, null, 'case ' + i);
    });
});

t.test('nextRun: the next run of a series keeps the blocks, outside any leg at trip 0', function () {
    var w = ventureWorld();
    w.adventures = [];
    w.lists[ZONE].length = 0;
    w.lists[HOME].push(w.g1, w.g2);
    w.gi.visitZone(HOME);
    var r = startVenture(w, PATHS, { waveIndex: 3, step: w.S.RunStep.Next, count: 2, run: { trip: 1, zoneId: null } });
    var blocks = plain(r.blocks);
    tick(w);
    r = w.st.run();
    assert.strictEqual(r.step, w.S.RunStep.Muster, 'the next run begins: ' + stepName(w));
    assert.deepStrictEqual(plain(r.blocks), blocks);
    assert.strictEqual(r.leg, null);
    assert.strictEqual(r.trip, 0);
    assert.strictEqual(r.trips.length, 1);
});

// ---- the wave-finish gate -------------------------------------------------------

t.test('gate: every general idle starts the leg after READ_LAG_MS of quiet, not on the first pass', function () {
    var w = gateWorld();
    var t0 = w.t + 5000;
    pass(w, 5000);
    assertStep(w, 'Gate');
    assert.ok(!leftGate(w), 'not on the first pass');
    assert.ok(/earlier waves finishing/.test(busyText(w)), busyText(w));
    assert.ok(w.st.current().wavesClock, 'the gate keeps its quiet window');
    assert.ok(leavesGate(w, 60000), 'the leg started');
    assert.ok(w.t - t0 >= readLag(w), 'after ' + (w.t - t0) + ' ms');
    assertStep(w, 'JumpHome');
});

t.test('gate: the block waits while an earlier-wave general still fights', function () {
    var w = gateWorld();
    w.g1.state.task = { type: w.code.attack };
    holdsGate(w, 120000, /Anna.*still busy from an earlier wave/);
    w.g1.state.task = null;
    assert.ok(leavesGate(w, 60000), 'the leg starts once the fight is over');
});

t.test('gate: the block waits while a general travels', function () {
    var w = gateWorld();
    w.g2.state.task = { type: w.code.travel, remaining: 60000 };
    w.g2.state.travelling = true;
    holdsGate(w, 60000, /Bert.*still busy from an earlier wave/);
});

t.test('gate: the block waits while any own battle runs, every loadout general idle', function () {
    var w = gateWorld();
    var g3 = w.place(gen('1.3', 'Cleo', 30, { Rifle: 1 }), ZONE);
    g3.state.task = { type: w.code.attack };
    holdsGate(w, 60000, /a battle still runs/);
    g3.state.task = null;
    assert.ok(leavesGate(w, 60000));
});

t.test('gate: an incomplete fighter read waits', function () {
    var w = gateWorld();
    for (var i = 0; i < 8; i++) {
        // The inventory read stays whole; the read after it loses Bert.
        w.afterRead(function () { w.hideReads(w.g2, 1, 'falsy'); });
        pass(w, 5000);
        assertStep(w, 'Gate');
        assert.ok(!leftGate(w), 'the leg did not start');
        assert.ok(/a battle still runs/.test(busyText(w)), busyText(w));
    }
});

t.test('gate: unreadable armies wait for the read', function () {
    var w = gateWorld();
    w.H.host.game.zone.GetArmy = function () { return null; };
    holdsGate(w, 60000, /armies not readable/);
});

t.test('gate: a busy read inside the quiet window restarts it', function () {
    var w = gateWorld();
    pass(w, 3000);
    pass(w, 3000);
    pass(w, 3000);
    assertStep(w, 'Gate');
    w.g1.state.task = { type: w.code.attack };
    pass(w, 3000);
    w.g1.state.task = null;
    var quiet = w.t + 3000;
    pass(w, 3000);
    while (w.t - quiet < readLag(w) - 3000) {
        pass(w, 3000);
        assert.ok(!leftGate(w), 'the window restarted at the busy read');
    }
    assert.ok(leavesGate(w, 60000));
});

t.test('gate: a gap in the passes restarts the window', function () {
    var w = gateWorld();
    pass(w, 5000);
    pass(w, 5000);
    assert.ok(!leftGate(w));
    pass(w, 5 * 60000);
    assert.ok(!leftGate(w), 'a gap does not count as quiet');
    pass(w, 5000);
    assert.ok(!leftGate(w), 'the window restarted at the gap');
    assert.ok(leavesGate(w, 60000));
});

t.test('gate: recovering and absent generals count as finished', function () {
    var w = gateWorld();
    w.g1.state.task = { type: w.code.recover };
    w.lists[ZONE].splice(w.lists[ZONE].indexOf(w.g2), 1);
    assert.ok(leavesGate(w, 60000), 'busy: ' + busyText(w));
    assertStep(w, 'JumpHome');
});

t.test('gate: a general sent home by a seen Send home row is not waited on', function () {
    var paths = [W1, { step: 'home', generals: ['1.2'] }, vrow(REF_A), W2];
    var seen = { 'home:1.2': { sentAt: 5, seen: true, sentOnce: true } };
    [true, false].forEach(function (marked) {
        var w = gateWorld({ paths: paths, waveIndex: 2, run: marked ? { marks: plain(seen) } : {} });
        w.g2.state.task = { type: w.code.travel, remaining: 60000 };
        w.g2.state.travelling = true;
        if (marked) assert.ok(leavesGate(w, 60000), 'Bert is out of the field: ' + busyText(w));
        else holdsGate(w, 60000, /Bert.*still busy from an earlier wave/);
    });
});

t.test('gate: a short specialist list holds before the gate reads it', function () {
    var w = gateWorld();
    w.hideReads(w.g2, 1000, 'falsy');
    holdsGate(w, 60000, /specialist list not readable/);
    assert.strictEqual(w.st.current().wavesClock, undefined, 'the gate was not asked');
});

// ---- an empty first trip: collect before the home trip ---------------------------

var HERB = 'BuildingGlowingHerbs';

function herbPickup() {
    return { grid: 31, name: HERB, kind: 'collectible', named: true, zoneId: ZONE };
}

// The run at the venture row of the two-trip block A with pick-ups collected.
// o.stock puts items in the star menu before the start.
function herbWorld(o) {
    var w = ventureWorld({ wait: true });
    w.H.settings.write('collect', COLLECT_ON);
    if (o && o.stock) w.setStock(FISH, o.stock);
    startVenture(w, PATHS, { waveIndex: 1 });
    return w;
}

function names(w) {
    return transitions(w).map(function (x) { return x.from + '->' + x.to; });
}

function count(list, value) {
    return list.filter(function (x) { return x === value; }).length;
}

function waveTwo(w) {
    return w.st.run().waveIndex === 2;
}

// Passes every 5 s while the run stays in Trip on block trip index trip.
function holdsTrip(w, ms, trip) {
    var end = w.t + ms;
    while (w.t < end) {
        pass(w, 5000);
        assertStep(w, 'Trip');
        assert.strictEqual(w.st.run().trip, trip);
    }
}

t.test('empty trip: collects before production', function () {
    var w = herbWorld();
    w.resources.Wood = 0;
    w.pickups = [herbPickup()];
    drive(w, { until: at('Trip') });
    assertStep(w, 'Trip');
    holdsTrip(w, 60000, 0);
    assert.strictEqual(count(names(w), 'Trip->JumpHome'), 0, 'no home trip yet');
    assert.strictEqual(w.productionOrders.length, 0, 'nothing ordered yet');
    w.pickups = [];
    w.resources.Wood = 1000;
    drive(w, { until: waveTwo });
    var r = w.st.run();
    assert.strictEqual(r.waveIndex, 2, 'step ' + stepName(w) + (r.pause ? ': ' + r.pause.message : ''));
    assert.deepStrictEqual(names(w), [
        'Gate->Apply', 'Apply->Trip', 'Trip->JumpHome', 'JumpHome->ArriveHome', 'ArriveHome->Produce',
        'Produce->StartMap', 'StartMap->Jump', 'Jump->Apply', 'Apply->Trip', 'Trip->Gate', 'Gate->Gate'
    ], names(w).join(' '));
    assert.deepStrictEqual(plain(w.productionOrders.map(function (o) { return [o.unit, o.amount]; })), [[FISH, 1]]);
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030]);
    assert.strictEqual(r.pause, null);
    assert.ok(logged(w, /Apply -> Trip \(visit only\)/), logLines(w).join('\n'));
    assert.ok(!logged(w, /home trip skipped/), logLines(w).join('\n'));
});

t.test('empty trip: a herb left and resources short re-visits twice, then pauses on the island', function () {
    var w = herbWorld();
    w.resources.Wood = 0;
    w.pickups = [herbPickup()];
    var seen = [];
    drive(w, { max: 1000, on: function (w2, name) {
        var s = name + ':' + w2.st.run().trip;
        if (seen[seen.length - 1] !== s) seen.push(s);
    } });
    assertPaused(w, w.S.RunPause.NotObserved, /still left after 2 re-visits; the next trip is short of .*Wood.* 2\/0/);
    assert.strictEqual(stepName(w), 'Trip');
    assert.strictEqual(w.st.run().trip, 0);
    assert.strictEqual(w.gi.mCurrentViewedZoneID, ZONE, 'paused on the island');
    assert.ok(logged(w, /next trip short of .*FishCurseLifter.* 1\/0; going home and back to reload the island \(1\/2\)/),
        logLines(w).join('\n'));
    assert.ok(logged(w, /next trip short of .*Wood.* 2\/0; going home and back to reload the island \(2\/2\)/),
        logLines(w).join('\n'));
    assert.ok(!logged(w, /leaving with/), logLines(w).join('\n'));
    assert.ok(w.st.run().marks['short:0'], Object.keys(w.st.run().marks).join(','));
    var produced = seen.indexOf('Produce:0');
    assert.ok(produced >= 0 && seen.indexOf('Trip:0', produced) > produced, 'back in Trip: ' + seen.join(' '));
    assert.strictEqual(count(names(w), 'Trip->JumpHome'), 2);
    assert.strictEqual(w.productionOrders.length, 0, 'nothing ordered');
});

t.test('empty trip: an awaited herb gets the shorter wait before the first re-visit', function () {
    var w = herbWorld();
    var trips = w.S.modules.adventures.trips;
    w.resources.Wood = 0;
    w.awaited = [{ name: HERB, zoneId: ZONE }];
    drive(w, { until: at('Trip') });
    var from = w.t;
    drive(w, { until: at('JumpHome') });
    assertStep(w, 'JumpHome');
    var waited = w.t - from;
    assert.ok(waited >= trips.TRIP_REVISIT_MS - 5000 && waited < trips.TRIP_MAX_MS, 'waited ' + waited + ' ms');
    assert.ok(logged(w, /FishCurseLifter.*\(1\/2\)/), logLines(w).join('\n'));
});

t.test('empty trip: a herb left with resources there re-visits once, produces and goes on', function () {
    var w = herbWorld();
    w.pickups = [herbPickup()];
    var orderedAt = [];
    var seen = [];
    drive(w, { max: 1000, until: waveTwo, on: function (w2, name) {
        var s = name + ':' + w2.st.run().trip;
        if (seen[seen.length - 1] !== s) seen.push(s);
        if (w2.productionOrders.length && !orderedAt.length) orderedAt.push(s);
    } });
    var r = w.st.run();
    assert.strictEqual(r.waveIndex, 2, 'step ' + stepName(w) + (r.pause ? ': ' + r.pause.message : ''));
    assert.strictEqual(r.pause, null);
    assert.strictEqual(count(names(w), 'Trip->JumpHome'), 1, names(w).join(' '));
    assert.strictEqual(count(names(w), 'JumpHome->ArriveHome'), 1, 'one home trip in all');
    assert.ok(/:0$/.test(orderedAt[0]), 'ordered with trip 0: ' + orderedAt[0]);
    var home = seen.indexOf('JumpHome:0');
    var back = seen.indexOf('Trip:0', home);
    assert.ok(home >= 0 && back > home && seen.indexOf('Apply:1') > back, seen.join(' '));
    assert.ok(logged(w, /leaving with/), logLines(w).join('\n'));
    assert.deepStrictEqual(plain(w.productionOrders.map(function (o) { return [o.unit, o.amount]; })), [[FISH, 1]]);
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030]);
});

t.test('empty trip: skipped when the star menu holds the items; the last Trip still waits', function () {
    var w = herbWorld({ stock: 1 });
    w.pickups = [herbPickup()];
    var atZero = [];
    function note(w2, name) {
        if (name === 'Trip' && w2.st.run().trip === 0) atZero.push(name);
    }
    drive(w, { on: note, until: at('Trip') });
    assert.strictEqual(names(w)[0], 'Gate->Apply', names(w).join(' '));
    assert.ok(logged(w, /block Block A, trip 2\/2: items in the star menu; home trip skipped/), logLines(w).join('\n'));
    holdsTrip(w, 60000, 1);
    w.pickups = [];
    drive(w, { on: note, until: waveTwo });
    assert.strictEqual(w.st.run().waveIndex, 2, 'step ' + stepName(w));
    assert.deepStrictEqual(atZero, [], 'never in Trip at trip 0');
    assert.deepStrictEqual(names(w), ['Gate->Apply', 'Apply->Trip', 'Trip->Gate', 'Gate->Gate'], names(w).join(' '));
    assert.strictEqual(w.productionOrders.length, 0);
});

t.test('last trip: a pick-up left after the limit ends the leg without a re-visit', function () {
    var w = ventureWorld();
    w.setStock(FISH, 1);
    w.H.settings.write('collect', COLLECT_ON);
    w.pickups = [herbPickup()];
    startVenture(w, PATHS, { waveIndex: 1 });
    drive(w, { max: 1000, until: waveTwo });
    assert.strictEqual(w.st.run().waveIndex, 2, 'step ' + stepName(w));
    assert.ok(logged(w, /leaving with: /), logLines(w).join('\n'));
    assert.ok(!logged(w, /going home and back/), logLines(w).join('\n'));
    assert.strictEqual(count(names(w), 'Trip->JumpHome'), 0);
});

t.test('empty trip: in a second block the leg starts at it and stays inside the block', function () {
    var w = ventureWorld({ wait: true });
    var r = startVenture(w, [vrow(REF_B), vrow(REF_A)], { waveIndex: 1, trip: 1 });
    assert.deepStrictEqual(plain(r.blocks[1]), { at: 1, ref: REF_A, label: 'Block A', from: 1, to: 3 });
    var seen = [];
    drive(w, { until: waveTwo, on: function (w2) {
        var run = w2.st.run();
        if (w2.st.inLeg(run) && seen.indexOf(run.trip) < 0) seen.push(run.trip);
    } });
    assert.strictEqual(w.st.run().waveIndex, 2, 'step ' + stepName(w));
    assert.deepStrictEqual(seen, [1, 2]);
    assert.strictEqual(names(w)[0], 'Gate->Apply', names(w).join(' '));
    assert.strictEqual(w.st.run().trip, 3);
    assert.deepStrictEqual(sendsTo(w, FISH).map(function (s) { return s.grid; }), [1030]);
    assert.deepStrictEqual(sendsTo(w, STONE), []);
});

// ---- the jump home after a block ------------------------------------------------

// Every visitZone call from here on, with its time.
function countVisits(w) {
    var visit = w.gi.visitZone;
    w.visits = [];
    w.gi.visitZone = function (id) {
        w.visits.push({ id: id, t: w.t });
        return visit.apply(this, arguments);
    };
}

// The run at Close after block A went home and back, the island closed and no
// zone loading any more. The jump home of the block left its mark seen, ageMs old.
function closeAfterBlock(ageMs) {
    var w = ventureWorld();
    startVenture(w, PATHS, { waveIndex: 1 });
    drive(w, { until: waveTwo });
    var m = w.st.run().marks.visitHome;
    assert.ok(m && m.seen === true && typeof m.sentAt === 'number', 'the block left a seen jump mark');
    m.sentAt = w.t - ageMs;
    countVisits(w);
    w.auto.visit = false;
    w.adventures = [];
    w.logFrom = logLines(w).length;
    w.st.go(w.S.RunStep.Close, 'test');
    for (var i = 0; i < 10 && stepName(w) !== 'JumpHome'; i++) pass(w, 1000);
    assertStep(w, 'JumpHome');
    return w;
}

function jumpLines(w, re) {
    return logLines(w).slice(w.logFrom).filter(function (l) { return re.test(l); }).length;
}

[10 * 60000, 1000].forEach(function (ageMs) {
    t.test('jump home after a block: a finished jump ' + ageMs / 1000 + ' s ago does not count', function () {
        var w = closeAfterBlock(ageMs);
        var away = w.S.modules.adventures.away;
        if (!w.visits.length) pass(w, 1000);
        assert.deepStrictEqual(w.visits.map(function (v) { return v.id; }), [HOME]);
        assert.strictEqual(jumpLines(w, /visiting zone /), 1, logLines(w).join('\n'));
        assert.strictEqual(jumpLines(w, /visiting again/), 0, logLines(w).join('\n'));
        pass(w, away.JUMP_MS);
        assert.strictEqual(w.visits.length, 1);
        pass(w, 1);
        assert.strictEqual(w.visits.length, 2, 'the first retry comes after JUMP_MS');
        assert.strictEqual(jumpLines(w, /visiting again/), 1);
        pass(w, away.JUMP_RETRY_MS);
        assert.strictEqual(w.visits.length, 2);
        pass(w, 1);
        assert.strictEqual(w.visits.length, 3);
    });
});

t.test('jump home after a block: Resume in mid-jump visits at once, then keeps the long interval', function () {
    var w = closeAfterBlock(10 * 60000);
    var away = w.S.modules.adventures.away;
    if (!w.visits.length) pass(w, 1000);
    pass(w, away.JUMP_MS + 1);
    assert.strictEqual(w.visits.length, 2);
    w.st.pause(w.S.RunPause.User, 'paused by you');
    assert.strictEqual(w.S.modules.adventures.run.resume(), true);
    pass(w, 1000);
    assert.strictEqual(w.visits.length, 3, 'visits at once');
    pass(w, away.JUMP_MS + 1);
    assert.strictEqual(w.visits.length, 3, 'the retry of before the pause still counts');
    pass(w, away.JUMP_RETRY_MS);
    assert.strictEqual(w.visits.length, 4);
});

// ---- the shipped Pied Piper block -----------------------------------------------

var PLAT = 'BattleBuffHurt_BuffAd_NormalRatCaves';
var MAHO = 'BattleBuffHurt_BuffAd_OversizedRatCaves';
var SUB1 = 'BuffAdv_Evil_Queen_Piper_of_Hamelin_Sub1';
var LEADER = 'cave_wildlife_leader';
var LEADER_GRID = 900;
// In file order, the order of the sends.
var CAVES = [3200, 4850, 5327, 601, 1560, 1604, 1844, 426, 856, 1563, 2962, 1517];
// The real split of the group of four (601, 1560, 1604, 1844) is not known;
// these are made up, and the block must work for any split that sums to 6.
var SPLITS = [[2, 2, 1, 1], [1, 1, 2, 2], [3, 1, 1, 1]];

function piperText() {
    var file = path.join(__dirname, '..', '..', 'scenarios', 'evil_queen_pied_piper.json');
    var data = JSON.parse(fsys.readFileSync(file, 'utf8'));
    data.adventure = 'BlackKnights';
    return JSON.stringify(data);
}

// The venture world of the Pied Piper map: every cave stands, and one leader
// camp that the block does not clear keeps Sub1 open.
function piperWorld(split) {
    var need = [2, 1, 1].concat(split, [1, 1, 1, 1, 2]);
    var gridNeed = {};
    var buildings = {};
    CAVES.forEach(function (grid, i) {
        gridNeed[grid] = need[i];
        buildings[grid] = 'Rat_Cave';
    });
    buildings[LEADER_GRID] = LEADER;
    return ventureWorld({
        text: piperText(), extraItems: [PLAT, MAHO], gridNeed: gridNeed, gridBuildings: buildings,
        quests: [{ key: 's1', name: SUB1, onmap: [LEADER], building: 'Rat_Cave' },
            { key: 'q9', name: 'Final', finished: false, last: true }]
    });
}

// Runs the row to wave 2; a cave that has taken all it needs leaves the map.
function runPiper(w) {
    startVenture(w, [W1, vrow(VID + '/rat_cave_flutes'), W2], { waveIndex: 1 });
    drive(w, { until: function (w2) { return w2.st.run().waveIndex === 2; }, on: function (w2) {
        CAVES.forEach(function (grid) {
            if (w2.gridNeed[grid] <= 0) delete w2.gridBuildings[grid];
        });
    } });
}

function assertPiperDone(w) {
    var r = w.st.run();
    assert.strictEqual(r.waveIndex, 2, 'step ' + stepName(w) + (r.pause ? ': ' + r.pause.message : ''));
    assert.strictEqual(r.pause, null);
    CAVES.forEach(function (grid) { assert.strictEqual(w.gridNeed[grid], 0, 'need of ' + grid); });
    assert.deepStrictEqual(w.itemSends.map(function (s) { return [s.buff, s.grid, s.amount]; }), [
        [PLAT, 3200, 2], [PLAT, 4850, 1], [PLAT, 5327, 1],
        [PLAT, 601, 6], [PLAT, 1560, 6], [PLAT, 1604, 6], [PLAT, 1844, 6],
        [MAHO, 426, 1], [MAHO, 856, 1], [MAHO, 1563, 1], [MAHO, 2962, 1], [MAHO, 1517, 2]
    ]);
    var sub1 = w.H.host.game.quests.GetQuestPool().GetQuest_vector()[0];
    assert.strictEqual(sub1.isFinished(), false, 'Sub1 still asks for the leader camps');
}

t.test('pied piper: one home trip makes both flutes and clears every cave, for any split', function () {
    SPLITS.forEach(function (split) {
        var w = piperWorld(split);
        runPiper(w);
        assertPiperDone(w);
        assert.deepStrictEqual(plain(w.productionOrders.map(function (o) { return [o.unit, o.amount]; })),
            [[PLAT, 10], [MAHO, 6]], 'split ' + split.join(','));
        var home = transitions(w).map(function (x) { return x.from + '->' + x.to; })
            .filter(function (n) { return /->JumpHome$/.test(n); });
        assert.deepStrictEqual(home, ['Gate->JumpHome'], 'split ' + split.join(','));
    });
});

t.test('pied piper: with the flutes in the star menu nothing is made and nobody goes home', function () {
    SPLITS.forEach(function (split) {
        var w = piperWorld(split);
        w.setStock(PLAT, 10);
        w.setStock(MAHO, 6);
        runPiper(w);
        assertPiperDone(w);
        assert.strictEqual(w.productionOrders.length, 0, 'split ' + split.join(','));
        var names = transitions(w).map(function (x) { return x.from + '->' + x.to; });
        assert.deepStrictEqual(names, ['Gate->Apply', 'Apply->Trip', 'Trip->Gate', 'Gate->Gate'], names.join(' '));
    });
});
