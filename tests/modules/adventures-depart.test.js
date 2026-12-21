'use strict';

// The Depart step of a run at home. A failed send is sent again, bounded and
// spaced, only once the general stands idle at home; a general who reads
// travelling or has left home after a send that was not confirmed is never
// credited on that evidence alone, and the run never moves on while a
// departure is owed. The send knobs of the home world in
// tests/stubs/adventures.js (zoneSendThrows, zoneSendLocal, noSpecialist,
// handSend) stand for a failed host call, a call that failed after the client
// began the trip, a missing specialist service and a send the user made by
// hand.

var t = require('../runner');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var HOME = W.HOME;
var ZONE = W.ZONE;
var LOADOUT = W.LOADOUT;
var WAVE = 'C:/b/w1.txt';
var PASS_MS = 10000;

var tick = W.tick;
var play = W.play;
var startRun = W.startRun;
var stepName = W.stepName;
var writeJson = W.writeJson;

// ---- world ------------------------------------------------------------------

function files(w) {
    writeJson(w.fs, LOADOUT, {
        '1.1': { grid: 10, army: { Rifle: 5 } },
        '1.2': { grid: 20, army: { Rifle: 3 } }
    });
    writeJson(w.fs, WAVE, {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
}

// Viewing home with the map open, Anna and Bert on their grids, the run at
// the start of Depart.
function departWorld() {
    var g1 = AC.general({ uid: '1.1', name: 'Anna', grid: 10 });
    var g2 = AC.general({ uid: '1.2', name: 'Bert', grid: 20 });
    var w = W.world({ home: true, mapOpen: true, generals: [g1, g2], free: { Rifle: 20, Bow: 0 } });
    files(w);
    w.g1 = g1;
    w.g2 = g2;
    w.gi = w.H.host.game.gi;
    startRun(w, [WAVE], { step: w.S.RunStep.Depart });
    return w;
}

// A client restart: a fresh boot on the same disk. The game keeps what it
// holds; the run comes back from its file, so only what the run file keeps
// survives, and the record arrays are shared so counts span the restart.
var SHARED = ['orders', 'raises', 'unloads', 'buffs', 'claims', 'zoneSends', 'buffActions', 'productionOrders',
    'closes', 'visits'];
var CARRIED = ['t', 'adventures', 'stock', 'queues', 'pop', 'popNoEffect', 'popLimit', 'popKeepsStock', 'quests', 'camps',
    'auto', 'travelMs', 'resources', 'costs', 'blocked', 'pickups', 'zoneSendThrows', 'zoneSendLocal', 'noSpecialist'];

function restart(w) {
    var viewed = w.gi.mCurrentViewedZoneID;
    var w2 = W.world({
        home: true, fs: w.fs, generals: w.lists[HOME], away: w.lists[ZONE], mapsUnknown: true,
        free: w.frees[HOME], awayFree: w.frees[ZONE],
        settings: w.S.kernel.settings.read('adventures') || {}
    });
    w2.g1 = w.g1;
    w2.g2 = w.g2;
    w2.gi = w2.H.host.game.gi;
    CARRIED.forEach(function (k) { w2[k] = w[k]; });
    Object.keys(w.lists).forEach(function (id) {
        if (Number(id) !== HOME && Number(id) !== ZONE) w2.lists[id] = w.lists[id];
    });
    w2.gi.visitZone(viewed);
    SHARED.forEach(function (k) { w2[k] = w[k]; });
    w2.mod.boot();
    assert.ok(w2.st.run(), 'the run came back from the file');
    // The stub's service manager closes over the first world; point its
    // knobs at the new one the way the carried arrays are shared.
    w2.zoneSendThrows = w.zoneSendThrows;
    w2.zoneSendLocal = w.zoneSendLocal;
    w2.noSpecialist = w.noSpecialist;
    return w2;
}

// ---- helpers ----------------------------------------------------------------

function trips(w) { return w.S.modules.adventures.trips; }
function ld(w) { return w.S.modules.adventures.loader; }
function sendsOf(w, key) {
    return w.zoneSends.filter(function (z) { return z.key === key; });
}
function runOf(w) { return w.st.run(); }
function resume(w) {
    assert.strictEqual(w.S.modules.adventures.run.resume(), true);
}

function assertStep(w, name) {
    var r = runOf(w);
    assert.strictEqual(stepName(w), name, 'step ' + stepName(w) + (r.pause ? ' (' + r.pause.message + ')' : ''));
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status + (r.pause ? ': ' + r.pause.message : ''));
}

function assertPaused(w, reason, re) {
    var r = runOf(w);
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status + ' at ' + stepName(w));
    assert.strictEqual(r.pause.reason, reason, 'reason ' + r.pause.reason + ': ' + r.pause.message);
    if (re) assert.ok(re.test(r.pause.message), r.pause.message);
}

function running(w) { return runOf(w).status === w.S.RunStatus.Running; }

// One pass: a tick and the queue played.
function pass(w) {
    tick(w);
    play(w);
}

// Passes over this much clock, each with its queue played.
function passesFor(w, ms) {
    var end = w.t + ms;
    while (w.t < end && running(w)) {
        W.ticksFor(w, Math.min(PASS_MS, end - w.t));
        play(w);
    }
}

// Passes until the run is no longer Running, `max` passes at most.
function passesUntilPaused(w, max) {
    for (var i = 0; i < (max || 200) && running(w); i++) {
        W.ticksFor(w, PASS_MS);
        play(w);
    }
}

// Passes until the step leaves Depart or the run pauses, `max` passes at most.
function passesUntilLeft(w, max) {
    for (var i = 0; i < (max || 200) && running(w) && stepName(w) === 'Depart'; i++) {
        W.ticksFor(w, PASS_MS);
        play(w);
    }
}

// The run's persisted mark of a Depart send.
function markOf(w, key) {
    var r = runOf(w);
    return r.marks ? r.marks['depart:' + key] : undefined;
}

// ---- cases ------------------------------------------------------------------

t.test('Depart: a normal departure goes to Jump with one send per general', function () {
    var w = departWorld();
    passesUntilLeft(w, 20);
    assertStep(w, 'Jump');
    assert.strictEqual(sendsOf(w, '1.1').length, 1);
    assert.strictEqual(sendsOf(w, '1.2').length, 1);
});

t.test('Depart: a missing specialist service on the first pass only is no pause', function () {
    var w = departWorld();
    w.noSpecialist = true;
    pass(w);
    assert.ok(running(w), 'no pause: ' + (runOf(w).pause ? runOf(w).pause.message : ''));
    assert.strictEqual(w.zoneSends.length, 0, 'no host call');
    w.noSpecialist = false;
    passesUntilLeft(w, 20);
    assertStep(w, 'Jump');
    assert.strictEqual(sendsOf(w, '1.1').length, 1);
    assert.strictEqual(sendsOf(w, '1.2').length, 1);
});

t.test('Depart: a service missing on every pass pauses only after NOT_SENT_MAX tries and READ_MAX_MS', function () {
    var w = departWorld();
    w.noSpecialist = true;
    var start = w.t;
    passesUntilPaused(w, 400);
    assertPaused(w, w.S.RunPause.DepartFailed);
    assert.strictEqual(w.zoneSends.length, 0, 'no host call');
    assert.ok(w.t - start >= ld(w).READ_MAX_MS, 'after READ_MAX_MS: ' + (w.t - start));
    assert.ok(/Anna|Bert/.test(runOf(w).pause.message), runOf(w).pause.message);
    var m = markOf(w, runOf(w).pause.general);
    assert.ok(m && m.notSent >= trips(w).NOT_SENT_MAX, 'tries: ' + JSON.stringify(m));
});

t.test('Depart: one thrown send is not a pause and is sent again after READ_LAG_MS', function () {
    var w = departWorld();
    w.zoneSendThrows = 1;
    pass(w);
    assert.ok(running(w), runOf(w).pause ? runOf(w).pause.message : '');
    assert.strictEqual(sendsOf(w, '1.1').length, 1, 'the failed send');
    var failedAt = sendsOf(w, '1.1')[0].t;
    // No second send before READ_LAG_MS after the failure.
    while (w.t - failedAt < ld(w).READ_LAG_MS - PASS_MS && running(w)) {
        W.ticksFor(w, 1000);
        play(w);
        assert.strictEqual(sendsOf(w, '1.1').length, 1, 'held at ' + (w.t - failedAt));
    }
    passesUntilLeft(w, 20);
    assertStep(w, 'Jump');
    var s = sendsOf(w, '1.1');
    assert.strictEqual(s.length, 2, 'one resend');
    assert.ok(s[1].t - s[0].t >= ld(w).READ_LAG_MS, 'spaced: ' + (s[1].t - s[0].t));
    assert.strictEqual(sendsOf(w, '1.2').length, 1);
});

t.test('Depart: sends that keep failing stop at NOT_SENT_MAX tries with growing gaps, then DepartFailed', function () {
    var w = departWorld();
    var max = trips(w).NOT_SENT_MAX;
    w.zoneSendThrows = 1000;
    passesUntilPaused(w, 400);
    assertPaused(w, w.S.RunPause.DepartFailed, new RegExp('send Anna \\(1\\.1\\) failed.*\\(' + max + ' tries\\)'));
    var s = sendsOf(w, '1.1');
    assert.strictEqual(s.length, max, 'sends of Anna');
    assert.ok(s[1].t - s[0].t >= ld(w).READ_LAG_MS, 'first gap ' + (s[1].t - s[0].t));
    if (max > 2) assert.ok(s[2].t - s[1].t >= 2 * ld(w).READ_LAG_MS, 'second gap ' + (s[2].t - s[1].t));
    assert.notStrictEqual(stepName(w), 'Jump');
});

t.test('Depart: a throw that began the trip is not resent while he reads travelling, then pauses NotObserved', function () {
    var w = departWorld();
    w.zoneSendThrows = 1;
    w.zoneSendLocal = true;
    pass(w);
    assert.strictEqual(sendsOf(w, '1.1').length, 1);
    var from = w.t;
    while (w.t - from < ld(w).ORDER_WAIT_MS - 3 * PASS_MS && running(w)) {
        W.ticksFor(w, PASS_MS);
        play(w);
        assert.strictEqual(sendsOf(w, '1.1').length, 1, 'no resend');
        assert.notStrictEqual(stepName(w), 'Jump');
    }
    assertStep(w, 'Depart');
    passesFor(w, ld(w).ORDER_WAIT_MS + 3 * PASS_MS);
    assertPaused(w, w.S.RunPause.NotObserved, /Anna/);
    assert.strictEqual(sendsOf(w, '1.1').length, 1, 'still no resend');
});

t.test('Depart: a local travel task that clears before the bound lets him be sent again', function () {
    var w = departWorld();
    w.zoneSendThrows = 1;
    w.zoneSendLocal = true;
    pass(w);
    passesFor(w, ld(w).READ_LAG_MS * 3);
    assertStep(w, 'Depart');
    assert.strictEqual(sendsOf(w, '1.1').length, 1);
    w.g1.state.task = null;
    w.g1.state.travelling = false;
    passesUntilLeft(w, 30);
    assertStep(w, 'Jump');
    assert.strictEqual(sendsOf(w, '1.1').length, 2);
});

t.test('Depart: a moving travel reading holds the step, and leaving the list is credited after the grace', function () {
    var w = departWorld();
    w.zoneSendThrows = 1;
    w.zoneSendLocal = true;
    pass(w);
    var until = w.t + ld(w).ORDER_WAIT_MS + 6 * PASS_MS;
    while (w.t < until) {
        w.g1.state.task.remaining -= 1000;
        W.ticksFor(w, PASS_MS);
        play(w);
        assert.ok(running(w), runOf(w).pause ? runOf(w).pause.message : '');
        assertStep(w, 'Depart');
    }
    w.handSend(w.g1, ZONE);
    var gone = w.t;
    var span = ld(w).MISSING_GRACE_MS - 1;
    while (w.t - gone < span - PASS_MS) {
        W.ticksFor(w, PASS_MS);
        play(w);
        assertStep(w, 'Depart');
    }
    passesUntilLeft(w, 40);
    assertStep(w, 'Jump');
    assert.strictEqual(sendsOf(w, '1.1').length, 1);
});

// A DepartFailed pause reached by sends that throw on every try.
function failedPause(w) {
    w.zoneSendThrows = 1000;
    passesUntilPaused(w, 400);
    assertPaused(w, w.S.RunPause.DepartFailed);
    w.zoneSendThrows = 0;
}

t.test('Depart: Resume after DepartFailed sends an idle general again before Jump', function () {
    var w = departWorld();
    failedPause(w);
    var before = sendsOf(w, '1.1').length;
    resume(w);
    passesUntilLeft(w, 30);
    assertStep(w, 'Jump');
    assert.strictEqual(sendsOf(w, '1.1').length, before + 1);
});

t.test('Depart: Resume with a general off the home list is credited only after the grace', function () {
    var w = departWorld();
    failedPause(w);
    var g = w.g1;
    w.handSend(g, ZONE);
    w.arrive();
    resume(w);
    var from = w.t;
    pass(w);
    assertStep(w, 'Depart');
    while (w.t - from < ld(w).MISSING_GRACE_MS - 2 * PASS_MS) {
        W.ticksFor(w, PASS_MS);
        play(w);
        assertStep(w, 'Depart');
    }
    passesUntilLeft(w, 40);
    assertStep(w, 'Jump');
});

t.test('Depart: Resume where he reads travelling and stands still ends NotObserved', function () {
    var w = departWorld();
    failedPause(w);
    w.g1.state.task = { type: w.code.travel, remaining: w.travelMs };
    w.g1.state.travelling = true;
    resume(w);
    passesFor(w, ld(w).ORDER_WAIT_MS - 4 * PASS_MS);
    assertStep(w, 'Depart');
    passesFor(w, 8 * PASS_MS);
    assertPaused(w, w.S.RunPause.NotObserved, /Anna/);
});

t.test('Depart: handing him to the island during the pause and Resume never sends him again', function () {
    var w = departWorld();
    failedPause(w);
    var before = sendsOf(w, '1.1').length;
    w.handSend(w.g1, ZONE);
    resume(w);
    var from = w.t;
    while (w.t - from < ld(w).MISSING_GRACE_MS - 2 * PASS_MS) {
        W.ticksFor(w, PASS_MS);
        play(w);
        assertStep(w, 'Depart');
    }
    passesUntilLeft(w, 40);
    assertStep(w, 'Jump');
    w.arrive();
    passesFor(w, 3 * PASS_MS);
    assert.notStrictEqual(stepName(w), 'Arrive');
    assert.strictEqual(sendsOf(w, '1.1').length, before, 'no send after the pause');
});

t.test('Depart: an older run file mark with no failure fields stays in Depart and ends NotObserved', function () {
    var w = departWorld();
    pass(w);
    var r = runOf(w);
    // His send reads travelling with a constant remaining time.
    w.lists[ZONE].splice(w.lists[ZONE].indexOf(w.g1), 1);
    w.lists[HOME].push(w.g1);
    w.g1.state.task = { type: w.code.travel, remaining: w.travelMs };
    w.g1.state.travelling = true;
    w.g2.state.task = { type: w.code.travel, remaining: w.travelMs };
    w.g2.state.travelling = true;
    var mk = r.marks['depart:1.1'];
    mk.sentAt = w.t;
    mk.seen = false;
    mk.sentOnce = true;
    delete mk.failures;
    delete mk.failSince;
    delete mk.failedAt;
    w.st.pause(w.S.RunPause.DepartFailed, 'test pause');
    resume(w);
    pass(w);
    assertStep(w, 'Depart');
    passesFor(w, ld(w).ORDER_WAIT_MS + 6 * PASS_MS);
    assertPaused(w, w.S.RunPause.NotObserved);
});

t.test('Depart: a client restart after one failed send resends him once and the run moves on', function () {
    var w = departWorld();
    w.zoneSendThrows = 1;
    pass(w);
    // The next pass counts the failure and clears his send time, as it does
    // before the spaced resend; the client restarts while he waits for it.
    W.ticksFor(w, PASS_MS / 2);
    play(w);
    assert.ok(running(w));
    assert.strictEqual(sendsOf(w, '1.1').length, 1, 'not yet sent again');
    var w2 = restart(w);
    assert.ok(running(w2));
    var m = markOf(w2, '1.1');
    assert.ok(!m || (m.failures === undefined && m.failSince === undefined && m.failedAt === undefined),
        'failure fields are not reloaded: ' + JSON.stringify(m));
    passesUntilLeft(w2, 30);
    assertStep(w2, 'Jump');
    assert.strictEqual(sendsOf(w2, '1.1').length, 2, 'one resend');
});

// A DepartFailed pause reached with no specialist service at all, so no host
// call was made: the mark records no send.
function notSentPause(w) {
    w.noSpecialist = true;
    passesUntilPaused(w, 400);
    assertPaused(w, w.S.RunPause.DepartFailed);
    var key = runOf(w).pause.general;
    var m = markOf(w, key);
    assert.ok(m && m.sentOnce !== true && m.notSent >= 1, JSON.stringify(m));
    return key;
}

[false, true].forEach(function (withRestart) {
    var tag = withRestart ? ' (after a restart)' : '';

    t.test('Depart: a service-missing pause, he is sent by hand and Resume credits him after the grace' + tag, function () {
        var w = departWorld();
        var key = notSentPause(w);
        var g = key === '1.1' ? w.g1 : w.g2;
        w.handSend(g, ZONE);
        if (withRestart) w = restart(w);
        w.noSpecialist = false;
        resume(w);
        var other = key === '1.1' ? '1.2' : '1.1';
        var from = w.t;
        while (w.t - from < ld(w).MISSING_GRACE_MS - 2 * PASS_MS) {
            W.ticksFor(w, PASS_MS);
            play(w);
            assert.ok(running(w), runOf(w).pause ? runOf(w).pause.reason + ': ' + runOf(w).pause.message : '');
            assertStep(w, 'Depart');
        }
        passesUntilLeft(w, 40);
        assertStep(w, 'Jump');
        assert.strictEqual(sendsOf(w, key).length, 0, 'he is never sent by the run');
        assert.strictEqual(sendsOf(w, other).length, 1);
    });

    t.test('Depart: a service-missing pause, he reads travelling at home and Resume credits him at once' + tag, function () {
        var w = departWorld();
        var key = notSentPause(w);
        var g = key === '1.1' ? w.g1 : w.g2;
        g.state.task = { type: w.code.travel, remaining: w.travelMs };
        g.state.travelling = true;
        if (withRestart) w = restart(w);
        w.noSpecialist = false;
        resume(w);
        passesUntilLeft(w, 10);
        assertStep(w, 'Jump');
        assert.strictEqual(sendsOf(w, key).length, 0, 'he is never sent by the run');
    });
});
