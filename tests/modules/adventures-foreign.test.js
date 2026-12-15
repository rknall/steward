'use strict';

// While autoTSO runs in the same client, the kernel gate (S.kernel.foreign)
// holds map starts. The adventures run takes that as a wait: StartMap queues
// no attempt, the run neither pauses nor counts a read failure, and a round
// the gate refused between step and send is dropped, not settled as a failed
// start. The module's scheduler hold is released at StartMap while held, so
// it cannot run out at home and stop the series, and is taken again once the
// gate clears. After the start (Depart) the hold stays.
//
// Most tests stub held() on w.held; the last one drives the real detector
// through an aQueue global on the harness context.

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

function gen(uid, name, grid) {
    return AC.general({ uid: uid, name: name, grid: grid, army: {} });
}

// The home world with two generals and a wave file, the kernel clock on the
// world clock, and the gate held while w.held is true. The map def's own
// precheck refuses with the gate's reason too, so a round refused between
// step and send can be made whether or not the actions gate checks the def.
function homeWorld(o) {
    o = o || {};
    var w = W.world({ home: true, generals: [gen('1.1', 'Anna', 10), gen('1.2', 'Bert', 20)],
        free: { Rifle: 20, Bow: 0 }, settings: { retrain: true } });
    w.S.kernel.now = function () { return w.t; };
    writeJson(w.fs, LOADOUT, {
        '1.1': { grid: 10, army: { Rifle: 5 } },
        '1.2': { grid: 20, army: { Rifle: 3 } }
    });
    writeJson(w.fs, WAVE, {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
    w.gi = w.H.host.game.gi;
    w.held = false;
    var F = w.S.kernel.foreign;
    if (o.stub !== false) {
        F.held = function () { return w.held ? F.HELD : null; };
    }
    var buffs = w.S.core.buffs;
    var map = buffs.map;
    buffs.map = function () {
        var def = map.apply(buffs, arguments);
        var pre = def.precheck;
        def.precheck = function () {
            if (F.held(w.S.ForeignHold.MapStart)) return F.HELD;
            return typeof pre === 'function' ? pre.apply(this, arguments) : null;
        };
        return def;
    };
    return w;
}

// A run of the series at o.step (default StartMap).
function series(w, o) {
    o = o || {};
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', zoneId: null,
        paths: [WAVE], loadoutPath: LOADOUT, loadoutKeys: KEYS, waveIndex: 0, speedBuff: '',
        step: o.step || w.S.RunStep.StartMap
    });
    w.st.begin({
        templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    return w.st.run();
}

function sch(w) { return w.S.kernel.scheduler; }

// Passes of tick and play until the run stops Running, until(w, stepName)
// holds or max passes; dt is the clock step per pass (default 1 s).
function drive(w, o) {
    o = o || {};
    var max = o.max || 400;
    for (var i = 0; i < max; i++) {
        var r = w.st.run();
        if (!r || r.status !== w.S.RunStatus.Running) return i;
        if (o.until && o.until(w, stepName(w))) return i;
        tick(w);
        play(w);
        w.t += typeof o.dt === 'number' ? o.dt : 1000;
    }
    return i;
}

function atDepart(w, name) { return name === 'Depart'; }

function mapStarts(w) {
    return w.buffActions.filter(function (b) { return b.type === 'Adventure'; });
}

function mapAttempts(w) {
    return w.pending.filter(function (e) { return e.name === 'core.attempt'; }).length;
}

function logCount(w, re) {
    return w.H.logs().filter(function (l) { return re.test(l.args.join(' ')); }).length;
}

function released(w, why) {
    return logCount(w, new RegExp('hold for adventures released after .* s: ' + why));
}

function assertStep(w, name) {
    var r = w.st.run();
    assert.strictEqual(stepName(w), name, 'step ' + stepName(w) + (r.pause ? ' (' + r.pause.message + ')' : ''));
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status + (r.pause ? ': ' + r.pause.message : ''));
}

function assertNoReadWait(w) {
    var r = w.st.run();
    assert.ok(typeof r.waitUntil !== 'number', 'no read-wait hold (waitUntil ' + r.waitUntil + ')');
    assert.strictEqual(logCount(w, /still not readable/), 0, 'no read wait logged');
}

function assertHeld(w) {
    var h = sch(w).heldBy();
    assert.ok(h, 'held at ' + stepName(w));
    assert.strictEqual(h.owner, 'adventures');
}

// ---- 1. held at the step ------------------------------------------------------

t.test('foreign: StartMap while autoTSO runs queues no start, never pauses, logs a wait naming autoTSO', function () {
    var w = homeWorld();
    w.held = true;
    series(w);
    tick(w);
    assert.strictEqual(mapAttempts(w), 0, 'no map-start attempt queued');
    play(w);
    // Half an hour of minute passes: past the read limit and the 15 min hold.
    drive(w, { max: 30, dt: 60000 });
    assertStep(w, 'StartMap');
    assert.strictEqual(mapStarts(w).length, 0, 'nothing sent');
    assertNoReadWait(w);
    assert.ok(logCount(w, /map start waits: autoTSO is running in this client/) >= 1, 'the wait names autoTSO');
    assert.strictEqual(sch(w).heldBy(), null, 'other modules not held');
    w.held = false;
    drive(w, { until: atDepart });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1, 'one start once the gate clears');
});

// ---- 2. refused between step and send ---------------------------------------------

t.test('foreign: a round refused with the gate reason is dropped and waits, no MapFailed, no read wait', function () {
    var w = homeWorld();
    series(w);
    tick(w);
    assert.ok(mapAttempts(w) > 0, 'the attempt is queued');
    w.held = true;
    play(w);
    assert.strictEqual(mapStarts(w).length, 0, 'nothing sent');
    tick(w);
    assert.ok(!w.st.current().round, 'the round is dropped');
    assertStep(w, 'StartMap');
    drive(w, { max: 30, dt: 60000 });
    assertStep(w, 'StartMap');
    assertNoReadWait(w);
    assert.strictEqual(logCount(w, /start map failed/), 0, 'not settled as a failure');
    assert.ok(logCount(w, /map start waits: autoTSO is running/) >= 1);
    w.held = false;
    drive(w, { until: atDepart });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1, 'one start, no stale-start handling');
    assert.strictEqual(logCount(w, /stale/), 0);
});

// ---- 3. the scheduler hold at StartMap ----------------------------------------------

t.test('foreign: the StartMap hold is released while held and taken again once clear', function () {
    var w = homeWorld();
    series(w);
    // Hold the step before the send so the hold is seen at StartMap.
    var busy = w.S.kernel.scheduler.busyModules;
    w.S.kernel.scheduler.busyModules = function () { return ['mining']; };
    tick(w);
    assertHeld(w);
    w.held = true;
    tick(w);
    assert.strictEqual(sch(w).heldBy(), null, 'released while autoTSO runs');
    assert.strictEqual(released(w, 'map start held: autoTSO running'), 1);
    tick(w);
    assert.strictEqual(released(w, 'map start held: autoTSO running'), 1, 'one release line');
    w.held = false;
    tick(w);
    assertHeld(w);
    assert.strictEqual(logCount(w, /holding other modules for adventures: map start pending/), 2, 'a fresh hold');
    w.S.kernel.scheduler.busyModules = busy;
    drive(w, { until: atDepart });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1);
});

// ---- 4. after the start ----------------------------------------------------------

t.test('foreign: at Depart the hold stays while autoTSO runs', function () {
    var w = homeWorld();
    series(w);
    drive(w, { until: atDepart });
    assertStep(w, 'Depart');
    assertHeld(w);
    w.held = true;
    tick(w);
    assertHeld(w);
    assert.strictEqual(released(w, 'map start held'), 0);
});

// ---- 5. the real detector -----------------------------------------------------------

t.test('foreign: a running autoTSO queue (real detector) holds the start; the override lets it go out', function () {
    var w = homeWorld({ stub: false });
    w.H.ctx.aQueue = { queue: [], last: w.t };
    series(w);
    drive(w, { max: 10 });
    assertStep(w, 'StartMap');
    assert.strictEqual(mapStarts(w).length, 0);
    assert.ok(logCount(w, /map start waits: autoTSO is running/) >= 1);
    var F = w.S.kernel.foreign;
    w.S.kernel.settings.write(F.NS, { allowAutoTSO: true });
    drive(w, { until: atDepart });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1);
});

// drunkenMiner holds mine building and production only, so a busy drunkenMiner
// must not wait a map start: the start goes out and no autoTSO wait is logged.
t.test('foreign: a busy drunkenMiner (real detector) does not hold the map start', function () {
    var w = homeWorld({ stub: false });
    w.H.ctx.window = { TSO_DrunkenMiner: {
        apiVersion: 2,
        runs: { build: { active: true, grids: [] }, upgrade: { active: false, grids: [] } },
        sender: { items: [] },
        stopWatch: {},
        receipts: { build: {}, upgrade: {} }
    } };
    series(w);
    drive(w, { until: atDepart });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1, 'the start is sent while drunkenMiner is busy');
    assert.strictEqual(logCount(w, /map start waits/), 0, 'no wait line');
});
