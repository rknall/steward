'use strict';

// The Regroup step of the adventures run: once every loadout general is home
// and idle, each one off the home grid recorded before departure (run.homeGrids,
// not the loadout file) gets one plain move back to it. A held grid, a general
// in the star menu or one with no recorded grid is skipped, the move counts only
// when he arrives, nothing is retried or paused on, and a persisted mark keeps a
// reload from sending again. The home world is the one of
// adventures-deploy.test.js.

var t = require('../runner');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var LOADOUT = W.LOADOUT;
var WAVE = 'C:/b/w1.txt';
var KEYS = { '1.1': true, '1.2': true };

var writeJson = W.writeJson;
var tick = W.tick;
var play = W.play;
var stepName = W.stepName;

// ---- world ------------------------------------------------------------------

function gen(uid, name, grid, army) {
    return AC.general({ uid: uid, name: name, grid: grid, army: army || {} });
}

// Anna (1.1) loads on grid 10 and Bert (1.2) on grid 20; o.grid1 and o.grid2
// put them elsewhere at home. o.loadout replaces the loadout file, o.extra
// adds a listed general outside the loadout.
function homeWorld(o) {
    o = o || {};
    var g1 = gen('1.1', 'Anna', typeof o.grid1 === 'number' ? o.grid1 : 10);
    var g2 = gen('1.2', 'Bert', typeof o.grid2 === 'number' ? o.grid2 : 20);
    var list = [g1, g2];
    if (o.extra) list.push(o.extra);
    var w = W.world({ home: true, generals: list, free: { Rifle: 20, Bow: 0 } });
    w.g1 = g1;
    w.g2 = g2;
    writeJson(w.fs, LOADOUT, o.loadout || {
        '1.1': { grid: 10, army: { Rifle: 5 } },
        '1.2': { grid: 20, army: { Rifle: 3 } }
    });
    writeJson(w.fs, WAVE, {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
    return w;
}

// A run of the series at ArriveHome, or o.step.
function series(w, o) {
    o = o || {};
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', zoneId: null,
        paths: [WAVE], loadoutPath: LOADOUT, loadoutKeys: KEYS, waveIndex: 0, speedBuff: '',
        step: o.step || w.S.RunStep.ArriveHome
    });
    r.homeGrids = { '1.1': 10, '1.2': 20 };
    var k;
    for (k in (o.run || {})) if (Object.prototype.hasOwnProperty.call(o.run, k)) r[k] = o.run[k];
    w.st.begin({
        templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: o.count || 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    return w.st.run();
}

function pass(w) {
    tick(w);
    play(w);
    w.t += 1000;
}

function until(w, name, max) {
    for (var i = 0; i < (max || 60) && stepName(w) !== name; i++) pass(w);
}

function linesOf(w, re) {
    return w.H.logs().filter(function (l) {
        return l.category === 'adventures' && re.test(l.args.join(' '));
    });
}

function logged(w, re) {
    return linesOf(w, re).length > 0;
}

function movesOf(w) {
    return w.orders.filter(function (o) { return o.code === w.code.move; });
}

// ---- tests --------------------------------------------------------------------

t.test('Regroup: generals off their grids get one move each before Account', function () {
    var w = homeWorld({ grid1: 15, grid2: 25 });
    series(w);
    tick(w);
    assert.strictEqual(stepName(w), 'Regroup');
    assert.ok(logged(w, /ArriveHome -> Regroup \(generals home\)/));
    assert.strictEqual(movesOf(w).length, 0, 'the gather sends nothing');
    tick(w);
    assert.strictEqual(stepName(w), 'Regroup', 'the round is out, Account not entered');
    play(w);
    assert.strictEqual(movesOf(w).length, 2);
    assert.ok(logged(w, /back to home grids: 1\.1 -> 10, 1\.2 -> 20$/), 'the log names both moves');
    until(w, 'Account');
    assert.strictEqual(stepName(w), 'Account');
    assert.strictEqual(movesOf(w).length, 2);
    assert.ok(logged(w, /Regroup -> Account/));
    assert.ok(!logged(w, /run paused/));
    assert.strictEqual(w.st.run().rounds, 0, 'r.rounds untouched');
    assert.strictEqual(w.g1.state.grid, 10);
    assert.strictEqual(w.g2.state.grid, 20);
});

t.test('Regroup: a general already on his grid gets no move', function () {
    var w = homeWorld({ grid1: 15 });
    series(w, { step: w.S.RunStep.Regroup });
    until(w, 'Account');
    assert.strictEqual(movesOf(w).length, 1);
    assert.ok(logged(w, /back to home grids: 1\.1 -> 10; in place: 1$/), 'the log counts him in place');
});

t.test('Regroup: all in place sends nothing and goes on', function () {
    var w = homeWorld();
    series(w, { step: w.S.RunStep.Regroup });
    pass(w);
    assert.strictEqual(stepName(w), 'Account');
    assert.strictEqual(movesOf(w).length, 0);
    assert.ok(logged(w, /back to home grids: all in place$/));
    assert.strictEqual(w.st.run().marks.regroup, undefined, 'no mark without a send');
});

t.test('Regroup: a grid held by another own fighter is skipped, the other general still moves', function () {
    var w = homeWorld({ grid1: 15, grid2: 25, extra: gen('9.9', 'Cora', 10) });
    series(w, { step: w.S.RunStep.Regroup });
    until(w, 'Account');
    assert.strictEqual(movesOf(w).length, 1, 'only Bert moves');
    assert.ok(logged(w, /back to home grids: 1\.2 -> 20; skipped: Anna \(1\.1\) \(grid 10 held by Cora/), 'held by is logged');
    assert.ok(!logged(w, /run paused/));
});

t.test('Regroup: a grid the placeable check refuses is still moved, no pause', function () {
    var w = homeWorld({ grid1: 15, grid2: 20 });
    w.blocked[10] = true;
    series(w, { step: w.S.RunStep.Regroup });
    until(w, 'Account');
    assert.strictEqual(movesOf(w).length, 1);
    assert.strictEqual(w.g1.state.grid, 10);
    assert.ok(!logged(w, /not placeable/));
    assert.ok(!logged(w, /run paused/));
});

t.test('Regroup: targets are the recorded grids, not the loadout', function () {
    var w = homeWorld({ grid1: 15, grid2: 25 });
    series(w, { step: w.S.RunStep.Regroup, run: { homeGrids: { '1.1': 30, '1.2': 40 } } });
    until(w, 'Account');
    assert.strictEqual(movesOf(w).length, 2);
    assert.ok(logged(w, /back to home grids: 1\.1 -> 30, 1\.2 -> 40$/));
    assert.strictEqual(w.g1.state.grid, 30);
    assert.strictEqual(w.g2.state.grid, 40);
});

t.test('Regroup: a general in the star menu is skipped, no order sent', function () {
    var w = homeWorld({ grid1: 0, grid2: 25 });
    series(w, { step: w.S.RunStep.Regroup });
    until(w, 'Account');
    assert.strictEqual(movesOf(w).length, 1, 'only Bert moves');
    assert.ok(logged(w, /skipped: Anna \(1\.1\) \(in the star menu\)/));
    assert.strictEqual(w.g1.state.grid, 0);
});

t.test('Regroup: a walk that never arrives is logged, one order, Account follows, no pause', function () {
    var w = homeWorld({ grid1: 15 });
    w.auto.walk = true;
    series(w, { step: w.S.RunStep.Regroup });
    until(w, 'Account', 600);
    assert.strictEqual(stepName(w), 'Account');
    assert.strictEqual(movesOf(w).length, 1, 'one order only');
    assert.ok(logged(w, /back to home grids: not moved: Anna \(1\.1\) \(.*not observed/));
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(!logged(w, /run paused/));
});

t.test('Regroup: a walk that arrives is not reported as not moved, Account follows the arrival', function () {
    var w = homeWorld({ grid1: 15 });
    w.auto.walk = true;
    series(w, { step: w.S.RunStep.Regroup });
    tick(w);
    // Played for 30 s of the clock only: the walk is still on.
    var from = w.t;
    play(w, function () { return w.t - from > 30000; });
    assert.strictEqual(movesOf(w).length, 1);
    assert.strictEqual(stepName(w), 'Regroup', 'Account waits for the arrival');
    w.endWalks();
    until(w, 'Account', 30);
    assert.strictEqual(stepName(w), 'Account');
    assert.ok(!logged(w, /not moved/));
    assert.strictEqual(w.g1.state.grid, 10);
});

t.test('Regroup: a general with no recorded grid gets no move and is logged', function () {
    var w = homeWorld({ grid1: 15, grid2: 25 });
    series(w, { step: w.S.RunStep.Regroup, run: { homeGrids: { '1.1': 10 } } });
    until(w, 'Account');
    assert.strictEqual(movesOf(w).length, 1, 'only Anna moves');
    assert.ok(logged(w, /Bert \(1\.2\) \(no home grid recorded\)/));
    assert.strictEqual(w.g2.state.grid, 25);
});

t.test('Regroup: the grids recorded at Muster survive the return and are moved back to', function () {
    var w = homeWorld();
    series(w, { step: w.S.RunStep.Muster, run: { homeGrids: {} } });
    pass(w);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.st.run().homeGrids)), { '1.1': 10, '1.2': 20 });
    w.g1.state.grid = 15;
    w.g2.state.grid = 25;
    w.st.go(w.S.RunStep.ArriveHome, 'test');
    until(w, 'Account');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.st.run().homeGrids)), { '1.1': 10, '1.2': 20 });
    assert.strictEqual(movesOf(w).length, 2);
    assert.strictEqual(w.g1.state.grid, 10);
    assert.strictEqual(w.g2.state.grid, 20);
});

t.test('Regroup: a move that fails is logged, not tried again, and never pauses', function () {
    var w = homeWorld({ grid1: 15 });
    w.auto.walk = true;
    series(w, { step: w.S.RunStep.Regroup });
    until(w, 'Account', 600);
    assert.strictEqual(stepName(w), 'Account');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(logged(w, /back to home grids: not moved: Anna \(1\.1\) \(.*\); not tried again/), 'the failure is logged');
    for (var i = 0; i < 20; i++) pass(w);
    assert.strictEqual(movesOf(w).length, 1, 'no second move');
    assert.ok(!logged(w, /run paused/));
});

t.test('Regroup: a round lost after the send is not sent again', function () {
    var w = homeWorld({ grid1: 15 });
    series(w, { step: w.S.RunStep.Regroup });
    tick(w);
    assert.strictEqual(w.st.run().marks.regroup.sentOnce, true, 'the mark is written before the attempt');
    w.st.dropRound('test');
    w.H.clearQueued();
    w.pending = [];
    tick(w);
    play(w);
    assert.strictEqual(movesOf(w).length, 0, 'no move at all: the round went with the reload');
    assert.strictEqual(stepName(w), 'Account');
    assert.ok(logged(w, /already sent this run; not sent again/));
});

t.test('Regroup: the mark survives a save and load of the run file', function () {
    // Not the last run of the series: the file of a last run is cleared once
    // the run is home, so only an earlier run is read back.
    var w = homeWorld({ grid1: 15 });
    series(w, { step: w.S.RunStep.Regroup, count: 2 });
    tick(w);
    play(w);
    assert.strictEqual(movesOf(w).length, 1);
    w.st.save();
    var disk = JSON.parse(w.fs.disk[W.RUN_FILE]);
    assert.ok(disk.run && disk.run.marks && disk.run.marks.regroup, 'marks.regroup is persisted');
    w.g1.state.grid = 15;
    var w2 = W.world({ home: true, fs: w.fs, generals: [w.g1, w.g2], free: { Rifle: 20 } });
    w2.mod.boot();
    assert.strictEqual(w2.st.run().step, w2.S.RunStep.Regroup);
    tick(w2);
    play(w2);
    assert.strictEqual(movesOf(w2).length, 0, 'no second move after the reload');
    assert.strictEqual(stepName(w2), 'Account');
});

t.test('Regroup: runs with retrain off, then Account goes to Next', function () {
    var w = homeWorld({ grid1: 15, grid2: 25 });
    w.S.kernel.settings.write('adventures', { retrain: false });
    series(w);
    until(w, 'Next');
    assert.strictEqual(movesOf(w).length, 2);
    assert.ok(logged(w, /Regroup -> Account/));
    assert.ok(logged(w, /Account -> Next \(retrain off\)/));
});

t.test('Regroup: a scenario run never enters the step and sends no move', function () {
    var w = homeWorld({ grid1: 15, grid2: 25 });
    series(w, { run: { scenarioId: 'twins', loadoutKeys: {} } });
    for (var i = 0; i < 5; i++) pass(w);
    assert.ok(!logged(w, /Regroup/), 'no Regroup edge');
    assert.strictEqual(movesOf(w).length, 0);
});

t.test('Regroup: a swap skips both generals, nothing moves, no pause', function () {
    var w = homeWorld({ grid1: 20, grid2: 10 });
    series(w, { step: w.S.RunStep.Regroup });
    pass(w);
    assert.strictEqual(stepName(w), 'Account');
    assert.strictEqual(movesOf(w).length, 0);
    assert.ok(logged(w, /skipped: Anna \(1\.1\) \(grid 10 held by Bert.*Bert \(1\.2\) \(grid 20 held by Anna/));
    assert.ok(!logged(w, /run paused/));
});

t.test('stepRows: Regroup falls in the row of JumpHome and ArriveHome', function () {
    var w = homeWorld();
    var rows = w.st.stepRows();
    var RS = w.S.RunStep;
    var row = null;
    rows.forEach(function (x) {
        if (!x.waves && x.first <= w.st.position(RS.ArriveHome) && w.st.position(RS.ArriveHome) <= x.last) row = x;
    });
    assert.ok(row, 'a row holds ArriveHome');
    assert.ok(row.first <= w.st.position(RS.JumpHome) && w.st.position(RS.JumpHome) <= row.last, 'JumpHome in it');
    assert.ok(row.first <= w.st.position(RS.Regroup) && w.st.position(RS.Regroup) <= row.last, 'Regroup in it');
    assert.strictEqual(row.label, 'Return home');
});
