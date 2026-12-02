'use strict';

// From the map start until the adventure map is loaded, the adventures module
// holds every other module through the kernel scheduler, and releases them on
// every other run state. A hold that outlives its deadline while the client is
// still home stops the series; away from home it is only left refused. Before
// the start goes out the step also waits for the server to settle after other
// modules' last packet and the last construction order. A verify result that
// arrives while another zone is viewed is dropped with one WARN.
//
// The stub tick of tests/stubs/adventures.js calls isReady/plan directly, so
// the hold state is read from the real scheduler through heldBy(). The kernel
// clock is set to the world clock, so the packet and build stamps, the hold
// deadline and the module's own clock agree.

var t = require('../runner');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var LOADOUT = W.LOADOUT;
var WAVE = 'C:/b/w1.txt';
var KEYS = { '1.1': true, '1.2': true };
var ZONE = W.ZONE;
var OTHER_ZONE = 99;

// The module's hold deadline (15 min), which it does not export.
var HOLD_MAX_MS = 900000;

var writeJson = W.writeJson;
var tick = W.tick;
var play = W.play;
var drain = W.drain;
var stepName = W.stepName;

// ---- world ------------------------------------------------------------------

function gen(uid, name, grid, army) {
    return AC.general({ uid: uid, name: name, grid: grid, army: army || {} });
}

// The home world with two generals and a wave file, one other module that is
// busy while w.other is true, and the kernel clock on the world clock.
function homeWorld(o) {
    o = o || {};
    var g1 = gen('1.1', 'Anna', 10, {});
    var g2 = gen('1.2', 'Bert', 20, {});
    var w = W.world({ home: true, mapOpen: o.mapOpen === true, generals: [g1, g2],
        free: { Rifle: 20, Bow: 0 }, settings: { retrain: true } });
    w.S.kernel.now = function () { return w.t; };
    w.g1 = g1;
    w.g2 = g2;
    writeJson(w.fs, LOADOUT, {
        '1.1': { grid: 10, army: { Rifle: 5 } },
        '1.2': { grid: 20, army: { Rifle: 3 } }
    });
    writeJson(w.fs, WAVE, {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
    w.gi = w.H.host.game.gi;
    w.other = false;
    w.S.kernel.queue.isModuleBusy = function (id) {
        return id === 'mining' && w.other;
    };
    return w;
}

// A run of the series at o.step (default StartMap).
function series(w, o) {
    o = o || {};
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights',
        zoneId: o.zoneId === undefined ? null : o.zoneId,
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

// One stub pass: o.check(w) runs right after the tick, before the queue plays,
// so it sees what that one isReady/plan left behind.
function pass(w, check) {
    if (stepName(w) === 'Arrive') w.arrive();
    tick(w);
    if (check) check(w);
    play(w);
    w.t += 1000;
}

// Passes until the run stops Running, until(w, stepName) holds or max passes.
function drive(w, o) {
    o = o || {};
    var max = o.max || 400;
    for (var i = 0; i < max; i++) {
        var r = w.st.run();
        if (!r || r.status !== w.S.RunStatus.Running) return i;
        if (o.until && o.until(w, stepName(w))) return i;
        pass(w, o.check);
    }
    return i;
}

function at(name) {
    return function (w, step) { return step === name; };
}

function mapStarts(w) {
    return w.buffActions.filter(function (b) { return b.type === 'Adventure'; });
}

function lines(w, re) {
    return w.H.logs().filter(function (l) { return re.test(l.args.join(' ')); });
}

function logCount(w, re) {
    return lines(w, re).length;
}

function released(w, why) {
    return logCount(w, new RegExp('hold for adventures released after .* s: ' + why));
}

function assertStep(w, name) {
    var r = w.st.run();
    assert.strictEqual(stepName(w), name, 'step ' + stepName(w) + (r.pause ? ' (' + r.pause.message + ')' : ''));
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status + (r.pause ? ': ' + r.pause.message : ''));
}

function assertHeld(w) {
    var h = sch(w).heldBy();
    assert.ok(h, 'held at ' + stepName(w));
    assert.strictEqual(h.owner, 'adventures');
}

function home(w) { return w.S.modules.adventures.home; }

// The real scheduler tick, past the deadline of the active hold: its
// checkHold() expires the hold, and its walk visits adventures too, so the
// queue it fills is moved to the stub queue.
function expireThroughScheduler(w) {
    var h = sch(w).heldBy();
    assert.ok(h, 'a hold to expire');
    w.t = h.deadline + 1;
    sch(w).start();
    sch(w).tick();
    drain(w);
}

// ---- 1. the hold is taken at StartMap -----------------------------------------

t.test('prestart: the first StartMap pass holds the other modules until since + 15 min', function () {
    var w = homeWorld();
    series(w);
    var t0 = w.t;
    tick(w);
    var h = sch(w).heldBy();
    assert.ok(h, 'held');
    assert.strictEqual(h.owner, 'adventures');
    assert.strictEqual(h.since, t0);
    assert.strictEqual(h.deadline, t0 + HOLD_MAX_MS);
    assert.strictEqual(logCount(w, /holding other modules for adventures: map start pending/), 1);
});

// ---- 2. the window: StartMap, Depart, Jump; Arrive releases ---------------------

t.test('prestart: held through Depart and Jump, released with map loaded in the pass that reaches Arrive', function () {
    var w = homeWorld();
    series(w);
    drive(w, { until: at('Depart') });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1);
    assertHeld(w);
    drive(w, { until: at('Jump') });
    assertStep(w, 'Jump');
    assertHeld(w);
    var checked = 0;
    drive(w, {
        until: at('Arrive'),
        check: function () {
            if (stepName(w) !== 'Arrive') {
                assertHeld(w);
                return;
            }
            checked++;
            assert.strictEqual(sch(w).heldBy(), null, 'released in the pass that reached Arrive');
        }
    });
    assertStep(w, 'Arrive');
    assert.strictEqual(checked, 1, 'Arrive was reached inside a plan pass');
    assert.strictEqual(released(w, 'map loaded'), 1);
    assert.strictEqual(logCount(w, /holding other modules for adventures/), 1, 'one hold over the window');
});

// ---- 3. user Stop and Pause ------------------------------------------------------

t.test('prestart: a user Stop releases the hold at once', function () {
    var w = homeWorld();
    series(w);
    tick(w);
    assertHeld(w);
    assert.strictEqual(w.S.modules.adventures.run.stop(), true);
    assert.strictEqual(sch(w).heldBy(), null);
    assert.strictEqual(released(w, 'run stopped by you'), 1);
});

t.test('prestart: a user Pause releases the hold at once', function () {
    var w = homeWorld();
    series(w);
    tick(w);
    assertHeld(w);
    assert.strictEqual(w.S.modules.adventures.run.pause(), true);
    assert.strictEqual(sch(w).heldBy(), null);
    assert.strictEqual(released(w, 'run paused by you'), 1);
});

// ---- 4. a run pause or stop inside a step -----------------------------------------

// The map start packet never leaves the client, so the stock stays as it was.
function dropMapPacket(w) {
    var send = w.gi.SendServerAction;
    w.gi.SendServerAction = function (id) {
        if (id === 61) return;
        return send.apply(this, arguments);
    };
}

// The start is sent and its verify is still queued, then the kernel loses
// the queue, the way a pause does.
function sendThenLose(w) {
    tick(w);
    play(w, function () { return logCount(w, /: map sent$/) === 1; });
    w.kernelPause();
}

// Drives to the pause and checks the hold is gone in the pass that paused.
function pausedReleases(w, reason) {
    var seen = 0;
    drive(w, {
        max: 200,
        check: function () {
            if (w.st.run().status === w.S.RunStatus.Running) return;
            seen++;
            assert.strictEqual(sch(w).heldBy(), null, 'released in the pass that paused');
        }
    });
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status);
    assert.strictEqual(r.pause.reason, reason, r.pause.reason + ': ' + r.pause.message);
    assert.strictEqual(seen, 1, 'the pause came from a plan pass');
    assert.strictEqual(released(w, 'run paused'), 1);
    assert.strictEqual(logCount(w, /: map sent$/), 1, 'one start only');
}

t.test('prestart: an unseen start pausing NotObserved releases the hold in the same pass', function () {
    var w = homeWorld();
    dropMapPacket(w);
    series(w);
    sendThenLose(w);
    assertHeld(w);
    pausedReleases(w, w.S.RunPause.NotObserved);
});

t.test('prestart: a failed round pausing MapFailed releases the hold in the same pass', function () {
    var w = homeWorld();
    w.auto.map = false;
    series(w);
    sendThenLose(w);
    assertHeld(w);
    pausedReleases(w, w.S.RunPause.MapFailed);
});

t.test('prestart: a series stop (Done) releases the hold on the next visit', function () {
    var w = homeWorld();
    series(w);
    tick(w);
    assertHeld(w);
    w.st.stop('stopped by the test');
    tick(w);
    assert.strictEqual(sch(w).heldBy(), null);
    assert.strictEqual(released(w, 'run done'), 1);
});

// ---- 5. failsafe at home ---------------------------------------------------------

t.test('prestart failsafe: an expired hold at home stops the series once and acknowledges the expiry', function () {
    var w = homeWorld();
    series(w);
    w.other = true;   // the start never goes out; the view stays home
    tick(w);
    assertHeld(w);
    expireThroughScheduler(w);
    assert.strictEqual(logCount(w, /hold for adventures expired after .* s: map start pending; other modules resume/), 1);
    tick(w);
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Done, 'status ' + r.status);
    assert.ok(/map did not load/.test(r.stopReason), r.stopReason);
    assert.strictEqual(logCount(w, /series stopped at .*map did not load/), 1, 'one stop line');
    assert.strictEqual(sch(w).holdExpired('adventures'), false, 'the expiry is acknowledged');
    assert.strictEqual(sch(w).heldBy(), null);
    assert.strictEqual(mapStarts(w).length, 0);
    assert.strictEqual(released(w, 'run stopped: map did not load'), 0, 'the acknowledgement logs nothing');
});

// ---- 6. failsafe away from home ----------------------------------------------------

t.test('prestart failsafe: an expired hold away from home keeps the run, no new hold, and leaving the window clears the mark', function () {
    var w = homeWorld({ mapOpen: true });
    w.auto.visit = false;
    series(w, { step: w.S.RunStep.Jump, zoneId: ZONE });
    tick(w);
    assertHeld(w);
    // Another zone is viewed and Jump cannot visit the map: still in the window.
    w.gi.mCurrentViewedZoneID = OTHER_ZONE;
    w.gi.mCurrentPlayer.mIsAdventureZone = false;
    expireThroughScheduler(w);
    tick(w);
    assertStep(w, 'Jump');
    assert.strictEqual(sch(w).heldBy(), null, 'no new hold');
    assert.strictEqual(sch(w).holdExpired('adventures'), true, 'the expiry is not acknowledged yet');
    assert.strictEqual(logCount(w, /holding other modules for adventures/), 1);
    assert.strictEqual(logCount(w, /series stopped/), 0);
    w.auto.visit = true;
    w.gi.visitZone(ZONE);
    drive(w, { until: at('Arrive'), max: 20 });
    assertStep(w, 'Arrive');
    assert.strictEqual(sch(w).holdExpired('adventures'), false, 'leaving the window clears the mark');
    assert.strictEqual(sch(w).heldBy(), null);
    tick(w);
    assert.strictEqual(sch(w).heldBy(), null, 'Arrive takes no hold');
});

// ---- 7-9a. the quiet wait before the start ---------------------------------------

// A packet sent under moduleId at the current time.
function sendAs(w, moduleId) {
    w.S.kernel._currentModule = moduleId;
    try { w.S.core.packets.sendAction(1, 0, 0, 0, null); }
    finally { w.S.kernel._currentModule = null; }
}

t.test('prestart quiet: a mining packet delays the start by SEND_QUIET_MS, then one start goes out', function () {
    var w = homeWorld();
    series(w);
    var t0 = w.t;
    sendAs(w, 'mining');
    drive(w, { until: at('Depart') });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1);
    assert.ok(mapStarts(w)[0].t >= t0 + home(w).SEND_QUIET_MS, 'start at ' + mapStarts(w)[0].t + ', packet at ' + t0);
    assert.ok(logCount(w, /map start waits for the game to settle after other modules' last packet/) >= 1);
});

t.test('prestart quiet: a construction order delays the start by BUILD_SETTLE_MS', function () {
    var w = homeWorld();
    series(w);
    var t0 = w.t;
    // Placed under the adventures tag, so only the build stamp counts.
    w.S.kernel._currentModule = 'adventures';
    try { w.S.core.construction.place(50, 12, 'IronMine').send(); }
    finally { w.S.kernel._currentModule = null; }
    assert.strictEqual(w.S.core.construction.lastOrderAt(), t0);
    drive(w, { until: at('Depart') });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1);
    assert.ok(mapStarts(w)[0].t >= t0 + home(w).BUILD_SETTLE_MS, 'start at ' + mapStarts(w)[0].t + ', order at ' + t0);
    assert.ok(logCount(w, /map start waits for the game to settle after the last build order/) >= 1);
});

t.test('prestart quiet: adventures\' own packets do not delay the start, which goes out on the first pass', function () {
    var w = homeWorld();
    series(w);
    sendAs(w, 'adventures');
    pass(w);
    assert.strictEqual(mapStarts(w).length, 1, 'started on the first pass');
    assert.strictEqual(logCount(w, /settle after/), 0);
});

t.test('prestart quiet: a demolish stamped through noteSend by geologists delays the start by SEND_QUIET_MS', function () {
    var w = homeWorld();
    series(w);
    var t0 = w.t;
    w.S.kernel._currentModule = 'geologists';
    try { w.S.core.packets.noteSend(); }
    finally { w.S.kernel._currentModule = null; }
    drive(w, { until: at('Depart') });
    assertStep(w, 'Depart');
    assert.strictEqual(mapStarts(w).length, 1);
    assert.ok(mapStarts(w)[0].t >= t0 + home(w).SEND_QUIET_MS, 'start at ' + mapStarts(w)[0].t + ', stamp at ' + t0);
});

// ---- 10. a verify result dropped off-zone ---------------------------------------

t.test('prestart: a verify result that arrives while another zone is viewed is dropped with one WARN, no second start', function () {
    var w = homeWorld();
    series(w);
    tick(w);
    play(w, function () { return logCount(w, /: map sent$/) === 1; });
    var realId = w.S.core.zone.id;
    w.S.core.zone.id = function () { return OTHER_ZONE; };
    play(w);
    var drops = lines(w, /dropped: viewed zone/);
    assert.strictEqual(drops.length, 1, w.H.logs().map(function (l) { return l.args.join(' '); }).join('\n'));
    assert.strictEqual(drops[0].level, 'warn');
    assert.ok(/viewed zone 99, round zone 1/.test(drops[0].args.join(' ')), drops[0].args.join(' '));
    w.S.core.zone.id = realId;
    drive(w, { max: 30 });
    assert.strictEqual(logCount(w, /: map sent$/), 1, 'one start only');
    assert.strictEqual(mapStarts(w).length, 1);
});
