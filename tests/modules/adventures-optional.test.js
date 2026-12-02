'use strict';

// A wave flagged optional in the template skips an attack or buff line whose
// camp is proven gone (the building list and the grid lookup agree that the
// grid is empty) and that no earlier line of the run named: someone else beat
// that camp. The wave itself still runs. The skip is opt-in per wave, never
// reads an unreadable list as a win, never drops a camp that still stands, and
// is logged at normal level. A later unflagged wave sees the camp as beaten.

var t = require('../runner');
var W = require('../stubs/adventures');
var AC = require('../stubs/actions');

var assert = t.assert;

var world = W.world;
var tick = W.tick;
var runOut = W.runOut;
var startRun = W.startRun;
var stepName = W.stepName;
var writeJson = W.writeJson;

var OPT = { file: 'C:/b/w2.txt', optional: true };
var SKIPPED = /optional wave; line skipped/;

function quietMs(w) { return w.ex.SETTLE_QUIET_MS; }

function attacksOf(w, key) {
    return w.orders.filter(function (o) { return o.code === w.code.attack && (!key || o.key === key); });
}

function movesOf(w, key) {
    return w.orders.filter(function (o) { return o.code === w.code.move && (!key || o.key === key); });
}

function assertHandedOver(w) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status + (r.pause ? ' (' + r.pause.message + ')' : ''));
    assert.strictEqual(r.step, w.S.RunStep.PackStar, 'step ' + stepName(w));
}

function assertPausedAs(w, reason, re) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status);
    assert.strictEqual(r.pause.reason, reason);
    if (re) assert.ok(re.test(r.pause.message), r.pause.message);
}

// Collects what the module logs at normal and warn level.
function capture(w) {
    var logs = { log: [], warn: [] };
    var K = w.S.kernel;
    var log = K.log;
    var warn = K.warn;
    K.log = function (c, m) { logs.log.push(String(m)); return log.apply(K, arguments); };
    K.warn = function (c, m) { logs.warn.push(String(m)); return warn.apply(K, arguments); };
    return logs;
}

function some(list, re) { return list.some(function (m) { return re.test(m); }); }

// Wave 1 names camp 300 only. Wave 2 (the optional one): Anna (grid 10) on
// camp 100, Bert (grid 20) on camp 200, the camps o.camps (default 200 only,
// so 100 is gone). The run is at wave 2.
function optWorld(o) {
    o = o || {};
    var g1 = AC.general({ uid: '1.1', name: 'Anna', grid: o.g1Grid || 10, army: { Rifle: 5 } });
    var g2 = AC.general({ uid: '1.2', name: 'Bert', grid: 20, army: { Rifle: 3 } });
    var w = world({ fs: o.fs, generals: [g1, g2], camps: o.camps || { 200: true } });
    writeJson(w.fs, 'C:/b/w1.txt', {
        '1.1': { grid: 10, target: 300, army: { Rifle: 5 }, order: 1, name: 'Anna' }
    });
    writeJson(w.fs, 'C:/b/w2.txt', o.wave2 || {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, time: 60000, name: 'Bert' }
    });
    w.g1 = g1;
    w.g2 = g2;
    return w;
}

function pathsOf(flag) { return ['C:/b/w1.txt', flag === false ? 'C:/b/w2.txt' : OPT]; }

// ---- dropped at Gate -------------------------------------------------------

t.test('Gate: an attack line on a gone camp of an optional wave is skipped, the other goes on', function () {
    var w = optWorld({ g1Grid: 15 });
    var logs = capture(w);
    startRun(w, pathsOf(), { waveIndex: 1 });
    tick(w);
    var rec = w.st.run().lines['1.1'];
    assert.ok(rec && rec.seen === true, 'dropped');
    assert.strictEqual(rec.sentAt, null);
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(w.st.run().waveIndex, 2, 'the wave counted');
    assert.strictEqual(attacksOf(w, '1.1').length, 0);
    assert.strictEqual(movesOf(w, '1.1').length, 0, 'her general is not moved');
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
    assert.strictEqual(attacksOf(w, '1.2')[0].grid, 200);
    assert.ok(some(logs.log, SKIPPED), 'logged at normal level: ' + logs.log.join(' | '));
    assert.ok(!some(logs.warn, SKIPPED), 'not a warning');
});

t.test('Gate: a buff line on a gone camp of an optional wave is skipped, the attack line still goes out', function () {
    var w = optWorld({
        wave2: {
            buff_fire: { type: 'buff', name: 'Fire', target: 100, order: 1 },
            '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
        }
    });
    var logs = capture(w);
    startRun(w, pathsOf(), { waveIndex: 1 });
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(w.buffs.length, 0, 'no buff sent');
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
    assert.strictEqual(w.st.run().waveIndex, 2);
    assert.ok(some(logs.log, SKIPPED), logs.log.join(' | '));
});

t.test('Gate: the same world without the flag goes to Settle and pauses target missing', function () {
    var w = optWorld();
    startRun(w, pathsOf(false), { waveIndex: 1 });
    for (var i = 0; i < 8 && stepName(w) !== 'Settle'; i++) tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.ok(!w.st.run().lines['1.1'] || !w.st.run().lines['1.1'].seen, 'not dropped');
    W.ticksFor(w, quietMs(w) + 40000);
    assertPausedAs(w, w.S.RunPause.Unreachable, /target missing/);
    assert.strictEqual(attacksOf(w).length, 0);
});

// ---- no proof, no drop --------------------------------------------------------

t.test('Settle: an unreadable building list holds an optional wave; once readable the line is skipped', function () {
    var w = optWorld();
    w.campsUnreadable = true;
    startRun(w, pathsOf(), { waveIndex: 1 });
    for (var i = 0; i < 8 && stepName(w) !== 'Settle'; i++) tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    W.ticksFor(w, 60000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(!w.st.run().lines['1.1'] || !w.st.run().lines['1.1'].seen, 'not dropped');
    assert.strictEqual(attacksOf(w).length, 0);
    w.campsUnreadable = false;
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 0);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

t.test('Settle: a grid lookup that does not agree holds an optional wave; once it agrees the line is skipped', function () {
    var w = optWorld();
    w.gridDisagree = { 100: true };
    startRun(w, pathsOf(), { waveIndex: 1 });
    for (var i = 0; i < 8 && stepName(w) !== 'Settle'; i++) tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    W.ticksFor(w, 60000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(!w.st.run().lines['1.1'] || !w.st.run().lines['1.1'].seen, 'not dropped');
    assert.strictEqual(attacksOf(w).length, 0);
    w.gridDisagree = {};
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 0);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

// ---- a camp that falls later ---------------------------------------------------

t.test('Reach: a camp present at Gate and gone before Reach is skipped at Reach', function () {
    var w = optWorld({ camps: { 100: true, 200: true } });
    startRun(w, pathsOf(), { waveIndex: 1 });
    for (var i = 0; i < 12 && stepName(w) !== 'Reach'; i++) tick(w);
    assert.strictEqual(stepName(w), 'Reach');
    assert.ok(!w.st.run().lines['1.1'] || !w.st.run().lines['1.1'].seen, 'standing at Gate: kept');
    delete w.camps[100];
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(w.st.run().waveIndex, 2);
    assert.strictEqual(attacksOf(w, '1.1').length, 0);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

// ---- a refusal before the send ----------------------------------------------------

// A run of the optional (or plain) wave at Attack with both camps standing; the
// pacer has made its round. Camp 100 then falls and Anna's line is refused.
function refusedWorld(flag) {
    var w = optWorld({ camps: { 100: true, 200: true } });
    startRun(w, pathsOf(flag), { waveIndex: 1, step: w.S.WaveStep.Attack });
    delete w.camps[100];
    var round = w.S.modules.adventures.loader.startRound(w.st.run(), w.S.WaveStep.Attack, ['1.1', '1.2']);
    round.results['1.1'] = { status: w.S.ActionResult.Failed, reason: 'refused' };
    return w;
}

t.test('Attack: a line refused after its camp fell is skipped on an optional wave, the wave reaches Confirm', function () {
    var w = refusedWorld();
    var logs = capture(w);
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'no pause: ' + (r.pause && r.pause.message));
    assert.ok(r.lines['1.1'].seen, 'skipped');
    assert.ok(some(logs.log, SKIPPED), logs.log.join(' | '));
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 0);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

t.test('Attack: the same refusal on an unflagged wave pauses AttackRefused', function () {
    var w = refusedWorld(false);
    tick(w);
    assertPausedAs(w, w.S.RunPause.AttackRefused, /refused: refused/);
});

t.test('Attack: a buff failed after its camp fell is skipped on an optional wave', function () {
    var w = optWorld({
        camps: { 100: true, 200: true },
        wave2: {
            buff_fire: { type: 'buff', name: 'Fire', target: 100, order: 1 },
            '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
        }
    });
    startRun(w, pathsOf(), { waveIndex: 1, step: w.S.WaveStep.Attack });
    delete w.camps[100];
    var round = w.S.modules.adventures.loader.startRound(w.st.run(), w.S.WaveStep.Attack, ['buff_fire', '1.2']);
    round.results.buff_fire = { status: w.S.ActionResult.Failed, reason: 'refused' };
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'no pause: ' + (r.pause && r.pause.message));
    assert.ok(r.lines.buff_fire.seen, 'skipped');
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(w.buffs.length, 0);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

// ---- a standing camp still holds ------------------------------------------------------

t.test('a standing camp that is not an enemy holds an optional wave', function () {
    var w = optWorld({ camps: { 200: true } });
    w.gridBuildings = { 100: 'Tower' };
    startRun(w, pathsOf(), { waveIndex: 1 });
    runOut(w);
    W.ticksFor(w, quietMs(w) + 40000);
    assert.ok(!w.st.run().lines['1.1'] || !w.st.run().lines['1.1'].seen, 'not dropped');
    assertPausedAs(w, w.S.RunPause.Unreachable, /target not enemy/);
    assert.strictEqual(attacksOf(w, '1.1').length, 0);
});

t.test('a standing camp with no path holds an optional wave', function () {
    var w = optWorld({ camps: { 100: true, 200: true } });
    w.S.core.specialists.orders.hasPath = function () { return false; };
    startRun(w, pathsOf(), { waveIndex: 1 });
    runOut(w);
    W.ticksFor(w, quietMs(w) + 40000);
    assert.ok(!w.st.run().lines['1.1'] || !w.st.run().lines['1.1'].seen, 'not dropped');
    assertPausedAs(w, w.S.RunPause.Unreachable, /no path/);
    assert.strictEqual(attacksOf(w, '1.1').length, 0);
});

// ---- a later wave and a reload ----------------------------------------------------------

t.test('a later unflagged wave drops its line on the camp the optional wave skipped, as beaten', function () {
    var w = optWorld();
    writeJson(w.fs, 'C:/b/w3.txt', {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
    var logs = capture(w);
    startRun(w, ['C:/b/w1.txt', OPT, 'C:/b/w3.txt'], { waveIndex: 1 });
    // Bert's attack of wave 2 ends before the next wave starts.
    for (var q = 0; q < 40 && w.st.run().waveIndex < 2; q++) { tick(w); W.play(w); }
    w.g2.state.task = null;
    runOut(w, 80);
    assertHandedOver(w);
    assert.strictEqual(w.st.run().waveIndex, 3);
    assert.strictEqual(attacksOf(w, '1.1').length, 0, 'never attacked in either wave');
    assert.strictEqual(attacksOf(w, '1.2').length, 2, 'Bert in both waves');
    assert.ok(some(logs.log, SKIPPED), 'skipped in the optional wave');
    assert.ok(some(logs.warn, /beaten earlier in the run; line dropped/), 'beaten in the later one: ' + logs.warn.join(' | '));
});

t.test('a persisted run with a flagged entry reloads with it, no bad pause, and the skipped line stays seen', function () {
    var w1 = optWorld();
    startRun(w1, pathsOf(), { waveIndex: 1 });
    tick(w1);
    assert.strictEqual(w1.st.run().lines['1.1'].seen, true, 'skipped at Gate');
    w1.st.pause(w1.S.RunPause.User, 'paused by you');
    var w2 = world({ fs: w1.fs, generals: [w1.g1, w1.g2], camps: { 200: true } });
    w2.mod.boot();
    var r = w2.st.run();
    assert.strictEqual(JSON.stringify(r.paths[1]), JSON.stringify(OPT));
    assert.strictEqual(r.status, w2.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w2.S.RunPause.User, 'not a bad-list pause: ' + r.pause.message);
    assert.strictEqual(r.lines['1.1'].seen, true);
    assert.strictEqual(r.lines['1.1'].sentAt, null);
    assert.strictEqual(w2.S.modules.adventures.run.resume(), true);
    runOut(w2);
    assertHandedOver(w2);
    assert.strictEqual(attacksOf(w2, '1.1').length, 0);
    assert.strictEqual(attacksOf(w2, '1.2').length, 1);
});
