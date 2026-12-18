'use strict';

// The zone trip and the zone guard of the adventures run. A step on the island
// that has watched a wait for the stuckMinutes setting goes home, stays
// RESOLVE_HOME_MS, goes back and enters its step again; after RESOLVE_MAX
// trips at the same wave the run pauses Stuck. Every step acts only while its
// own zone is viewed, and a queued order does not go out once the view has
// changed. The home world of tests/stubs/adventures.js ({ home: true }) has a
// home island and the adventure island with their own lists and travel.

var t = require('../runner');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var HOME = W.HOME;
var ZONE = W.ZONE;
var LOADOUT = W.LOADOUT;
var WAVE = 'C:/b/w1.txt';
var KEYS = { '1.1': true, '1.2': true };
var MIN = 60000;
var PASS_MS = 10000;

var plain = W.plain;
var writeJson = W.writeJson;
var tick = W.tick;
var play = W.play;
var stepName = W.stepName;

// ---- world ------------------------------------------------------------------

function gen(uid, name, grid, army, more) {
    var o = { uid: uid, name: name, grid: grid, army: army || {} };
    var k;
    for (k in (more || {})) if (Object.prototype.hasOwnProperty.call(more, k)) o[k] = more[k];
    return AC.general(o);
}

function countVisits(w) {
    var visit = w.gi.visitZone;
    w.visits = w.visits || [];
    w.gi.visitZone = function (id) {
        w.visits.push({ id: id, t: w.t });
        return visit.apply(this, arguments);
    };
}

// Runs fn(id) after every zone visit, the way the client changes the island
// once it is viewed again.
function onVisit(w, fn) {
    var visit = w.gi.visitZone;
    w.gi.visitZone = function (id) {
        var out = visit.apply(this, arguments);
        fn(id);
        return out;
    };
}

// Anna (1.1) and Bert (1.2) at home; the wave attacks camps 100 and 200.
function homeWorld(o) {
    o = o || {};
    var g1 = gen('1.1', 'Anna', 10);
    var g2 = gen('1.2', 'Bert', 20);
    var opts = { home: true, generals: [g1, g2], free: { Rifle: 20, Bow: 0 } };
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) opts[k] = o[k];
    var w = W.world(opts);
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
    countVisits(w);
    w.refreshes = [];
    var send = w.gi.mClientMessages.SendMessagetoServer;
    w.gi.mClientMessages.SendMessagetoServer = function (id) {
        if (id === 1037) {
            w.refreshes.push({ zone: arguments[1], t: w.t });
            if (o.noRefresh !== false) throw new Error('refresh off in this test');
        }
        return send.apply(this, arguments);
    };
    return w;
}

function series(w, o) {
    o = o || {};
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights',
        zoneId: o.zoneId === undefined ? null : o.zoneId,
        paths: [WAVE], loadoutPath: LOADOUT, loadoutKeys: KEYS,
        waveIndex: 0, speedBuff: '', step: o.step || w.S.RunStep.Muster
    });
    var k;
    for (k in (o.run || {})) if (Object.prototype.hasOwnProperty.call(o.run, k)) r[k] = o.run[k];
    w.st.begin({
        templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    return w.st.run();
}

// The run on the island: viewing it, the map open, the generals there.
function onIsland(w, generals) {
    w.adventures = [{ adventureName: 'BlackKnights', zoneID: ZONE }];
    w.lists[HOME].length = 0;
    (generals || [w.g1, w.g2]).forEach(function (g) { w.place(g, ZONE); });
    w.frees[ZONE] = {};
    w.gi.visitZone(ZONE);
    w.visits.length = 0;
}

// The hang: wave 1 at Gate on the island, Anna's attack task never ends.
// Settings default the busy gate refresh off: the stub's 1037 throws unless
// noRefresh is false, and the hang tests count sends up to the 45 min trip.
// pauseHome defaults off here: the hang tests end in a pause and count visits.
function hangWorld(o) {
    o = o || {};
    var opts = {};
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) opts[k] = o[k];
    var st = {};
    for (k in (o.settings || {})) if (Object.prototype.hasOwnProperty.call(o.settings, k)) st[k] = o.settings[k];
    if (st.pauseHome === undefined) st.pauseHome = false;
    if (st.busyRefreshMinutes === undefined) st.busyRefreshMinutes = typeof o.busyRefresh === 'number' ? o.busyRefresh : 0;
    opts.settings = st;
    var w = homeWorld(opts);
    onIsland(w);
    w.g1.state.task = { type: w.code.attack };
    series(w, { step: w.S.WaveStep.Gate, zoneId: ZONE });
    return w;
}

function visitsTo(w, id) {
    return w.visits.filter(function (v) { return v.id === id; }).length;
}

function logs(w) {
    return w.H.logs().filter(function (l) { return l.category === 'adventures'; })
        .map(function (l) { return l.args.join(' '); });
}

function logCount(w, re) {
    return logs(w).filter(function (s) { return re.test(s); }).length;
}

// Ticks every PASS_MS until pred() holds or maxMs passed; true when it held.
function tickUntil(w, pred, maxMs) {
    var end = w.t + maxMs;
    while (w.t < end) {
        w.t += PASS_MS;
        tick(w);
        if (pred()) return true;
    }
    return false;
}

function sends(w) {
    return { orders: w.orders.length, raises: w.raises.length, unloads: w.unloads.length, zoneSends: w.zoneSends.length };
}

function noTrip(w) {
    w.S.kernel.settings.write('adventures', { lastDir: '', stuckMinutes: 0, busyRefreshMinutes: 0 });
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ---- the hang ---------------------------------------------------------------

t.test('hang: a zone refresh goes out once before the trip; a wait that ends after it takes no trip', function () {
    var w = hangWorld({ noRefresh: false });
    W.ticksFor(w, 44 * MIN);
    assert.strictEqual(w.refreshes.length, 0, 'no refresh before the limit');
    W.ticksFor(w, 2 * MIN);
    assert.strictEqual(w.refreshes.length, 1, 'one refresh at the limit');
    assert.strictEqual(w.refreshes[0].zone, ZONE, 'for the viewed zone');
    assert.strictEqual(w.st.run().resolve, null, 'no trip yet');
    assert.strictEqual(w.st.run().stuck.refreshed, true);
    w.g1.state.task = null;
    W.ticksFor(w, 10 * MIN);
    assert.strictEqual(w.visits.length, 0, 'the refresh fixed the wait: no trip');
    assert.strictEqual(w.refreshes.length, 1);
});

t.test('hang: a wait that goes on after the refresh takes the trip, with no second refresh', function () {
    var w = hangWorld({ noRefresh: false });
    W.ticksFor(w, 46 * MIN);
    assert.strictEqual(w.refreshes.length, 1);
    assert.strictEqual(visitsTo(w, HOME), 0);
    W.ticksFor(w, 6 * MIN);
    assert.strictEqual(visitsTo(w, HOME), 1, 'trip after the wait went on');
    assert.strictEqual(w.refreshes.length, 1, 'refresh sent once');
});

t.test('hang: a Gate wait watched past 45 min goes home, waits 5 min, comes back and goes on', function () {
    var w = hangWorld();
    var before = sends(w);
    W.ticksFor(w, 44 * MIN);
    assert.strictEqual(w.visits.length, 0, 'no visit before the limit');
    assert.strictEqual(w.st.run().resolve, null);
    assert.strictEqual(stepName(w), 'Gate');
    W.ticksFor(w, 2 * MIN);
    assert.strictEqual(visitsTo(w, HOME), 1, 'one trip home');
    assert.strictEqual(w.st.run().resolve.phase, 'wait');
    assert.strictEqual(w.st.run().stuck.trips, 1);
    assert.strictEqual(logCount(w, /Gate waited 45 min \(Anna \(1\.1\) busy\); zone trip 1\/2: going home/), 1);
    W.ticksFor(w, 4 * MIN);
    assert.strictEqual(visitsTo(w, ZONE), 0, 'still at home inside the 5 min');
    // Viewing the island again gives a fresh read: the battle is over.
    onVisit(w, function (id) { if (id === ZONE) w.g1.state.task = null; });
    var ok = tickUntil(w, function () { return logCount(w, /Gate -> Position \(generals ready\)/) > 0; }, 5 * MIN);
    assert.ok(ok, 'the wave goes on: ' + logs(w).slice(-6).join(' | '));
    var r = w.st.run();
    assert.strictEqual(visitsTo(w, ZONE), 1, 'one trip back');
    assert.strictEqual(visitsTo(w, HOME), 1);
    assert.strictEqual(r.resolve, null);
    assert.strictEqual(r.stuck.trips, 1, 'the count stays for the same wave');
    assert.ok(logCount(w, /zone trip done/) === 1);
    assert.deepStrictEqual(sends(w), before, 'the trip sent no order');
    assert.strictEqual(r.marks.resolveHome, undefined);
    assert.strictEqual(r.marks.resolveBack, undefined);
    assert.strictEqual(r.status, w.S.RunStatus.Running);
});

t.test('hang: the busy log names the task, and "none" for a general held only by the in-use flag', function () {
    var w = hangWorld();
    W.ticksFor(w, 2 * MIN);
    var re = new RegExp('busy, waited \\d+ min.*, task ' + escapeRe(w.S.GeneralTask.Attack));
    assert.ok(logCount(w, re) > 0, logs(w).join(' | '));
    w.g1.state.task = null;
    w.g1.state.inUse = true;
    W.ticksFor(w, 2 * MIN);
    assert.ok(logCount(w, /busy, waited \d+ min.*, task none/) > 0, logs(w).slice(-4).join(' | '));
});

t.test('hang: time on another zone is not counted, and one log line marks each end of the zone wait', function () {
    var w = hangWorld();
    W.ticksFor(w, 30 * MIN);
    w.gi.visitZone(HOME);
    W.ticksFor(w, 60 * MIN);
    assert.strictEqual(w.st.run().resolve, null, 'no trip while the user is away');
    assert.strictEqual(logCount(w, /waiting for the right zone/), 1);
    w.gi.visitZone(ZONE);
    w.t += PASS_MS;
    tick(w);
    assert.strictEqual(logCount(w, /zone viewed again, run continues/), 1);
    assert.strictEqual(w.st.run().resolve, null, 'no trip on the first pass back');
    W.ticksFor(w, 14 * MIN);
    assert.strictEqual(w.st.run().resolve, null, 'the 30 min watched before count, the hour away does not');
    W.ticksFor(w, 2 * MIN);
    assert.notStrictEqual(w.st.run().resolve, null, 'the trip fires at 45 watched min');
});

t.test('hang: after 2 trips that change nothing the run pauses Stuck', function () {
    var w = hangWorld();
    tickUntil(w, function () { return w.st.run().status !== w.S.RunStatus.Running; }, 170 * MIN);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.Stuck);
    assert.ok(/after 2 zone trips: .*busy/.test(r.pause.message), r.pause.message);
    assert.strictEqual(visitsTo(w, HOME), 2, 'no third trip');
    assert.strictEqual(visitsTo(w, ZONE), 2);
    W.ticksFor(w, 60 * MIN);
    assert.strictEqual(visitsTo(w, HOME), 2, 'nothing travels while paused');
});

t.test('hang: a tick raised to 60 s still lets the clock grow', function () {
    var w = hangWorld();
    var sch = w.S.kernel.scheduler.state;
    var was = sch.tickIntervalMs;
    sch.tickIntervalMs = 60000;
    try {
        var t0 = w.t;
        var firedAt = null;
        for (var i = 0; i < 60 && firedAt === null; i++) {
            w.t += 60000;
            tick(w);
            if (w.st.run().resolve) firedAt = w.t;
        }
        assert.ok(firedAt !== null, 'the trip fired');
        var mins = (firedAt - t0) / MIN;
        assert.ok(mins >= 45 && mins <= 47, 'fired after ' + mins + ' min');
    } finally {
        sch.tickIntervalMs = was;
    }
});

// ---- where the trip does not fire ------------------------------------------

t.test('excluded: a home step and the long Arrive step never take the trip', function () {
    var w = homeWorld();
    w.g1.state.task = { type: w.code.attack };
    series(w, { step: w.S.RunStep.Muster });
    W.ticksFor(w, 60 * MIN);
    assert.strictEqual(w.visits.length, 0, 'Muster: no visit');
    assert.strictEqual(w.st.run().resolve, null, 'Muster: no trip');

    var w2 = homeWorld();
    onIsland(w2);
    w2.g2.state.travelling = true;
    w2.g2.state.task = { type: w2.code.travel, remaining: 1000 };
    series(w2, { step: w2.S.RunStep.Arrive, zoneId: ZONE });
    W.ticksFor(w2, 60 * MIN);
    assert.strictEqual(stepName(w2), 'Arrive');
    assert.strictEqual(w2.st.run().resolve, null, 'Arrive: no trip');
    assert.strictEqual(w2.visits.length, 0);
});

t.test('setting 0 turns the trip off', function () {
    var w = hangWorld();
    noTrip(w);
    W.ticksFor(w, 60 * MIN);
    assert.strictEqual(w.st.run().resolve, null);
    assert.strictEqual(w.visits.length, 0);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

t.test('setting: default 45 over an old stored file, a misc section and its summary', function () {
    var w = homeWorld();
    var a = w.S.modules.adventures;
    w.S.kernel.settings.write('adventures', { lastDir: '' });
    assert.strictEqual(a.templates.settings().stuckMinutes, 45);
    assert.strictEqual(a.resolve.limitMs(), 2700000);
    var misc = w.S.kernel.registry.byTab('misc').filter(function (m) { return m.id === 'adventures'; });
    assert.strictEqual(misc.length, 1, 'adventures has a misc section');
    assert.strictEqual(a.settingsSummary(), 'stuck limit 45 min, gate refresh 5 min, retrain off, home on pause');
    noTrip(w);
    assert.strictEqual(a.settingsSummary(), 'stuck limit off, gate refresh off, retrain off, home on pause');
    assert.strictEqual(a.resolve.limitMs(), 0);
    w.S.kernel.settings.write('adventures', { stuckMinutes: 45, retrain: true });
    assert.strictEqual(a.settingsSummary(), 'stuck limit 45 min, gate refresh 5 min, retrain on, home on pause');
    w.S.kernel.settings.write('adventures', { stuckMinutes: 45, retrain: true, retrainSettlersOnly: true });
    assert.strictEqual(a.settingsSummary(), 'stuck limit 45 min, gate refresh 5 min, retrain on, settlers only, home on pause');
    w.S.kernel.settings.write('adventures', { stuckMinutes: 45, retrain: true, retrainResourcesOnly: true });
    assert.strictEqual(a.settingsSummary(), 'stuck limit 45 min, gate refresh 5 min, retrain on, resources only, home on pause');
    w.S.kernel.settings.write('adventures', { stuckMinutes: 45, retrain: true, retrainSettlersOnly: true, retrainResourcesOnly: true });
    assert.strictEqual(a.settingsSummary(), 'stuck limit 45 min, gate refresh 5 min, retrain on, settlers only, resources only, home on pause');
});

// ---- the busy gate refresh --------------------------------------------------

// The stall of the log: Anna's attack task shows a negative GetRemainingTime
// and GetGeneralState 3, and the Gate waits on her.
function gateWorld(o) {
    o = o || {};
    var w = hangWorld({ noRefresh: false, busyRefresh: o.busyRefresh === undefined ? 5 : o.busyRefresh,
        settings: o.settings });
    var task = { type: w.code.attack };
    if (o.remaining !== false) task.remaining = typeof o.remaining === 'number' ? o.remaining : -723999;
    w.g1.state.task = task;
    if (o.state !== false) {
        w.g1.GetGeneralState = typeof o.state === 'function' ? o.state : function () { return 3; };
    }
    return w;
}

function refreshLines(w) {
    return logs(w).filter(function (s) { return /zone refresh \(busy gate\) sent/.test(s); });
}

t.test('busy gate refresh: none before 5 min, one at 5 min, for the viewed zone', function () {
    var w = gateWorld();
    W.ticksFor(w, 4 * MIN);
    assert.strictEqual(w.refreshes.length, 0, 'none before 5 min');
    W.ticksFor(w, 2 * MIN);
    assert.strictEqual(w.refreshes.length, 1, 'one at 5 min');
    assert.strictEqual(w.refreshes[0].zone, ZONE, 'for the viewed zone');
    var mins = (w.refreshes[0].t - w.st.run().since) / MIN;
    assert.ok(mins >= 4.9 && mins <= 6.1, 'sent after ' + mins + ' min');
    assert.strictEqual(stepName(w), 'Gate');
    assert.strictEqual(w.st.run().resolve, null);
});

t.test('busy gate refresh: repeats every interval while the Gate waits', function () {
    var w = gateWorld();
    W.ticksFor(w, 16 * MIN);
    assert.strictEqual(w.refreshes.length, 3, 'three by 16 min');
    assert.strictEqual(w.st.run().resolve, null, 'no trip');
    assert.ok(!w.st.run().stuck || w.st.run().stuck.refreshed !== true, 'the stuck refresh was not used');
    assert.strictEqual(w.refreshes.every(function (x) { return x.zone === ZONE; }), true);
});

t.test('busy gate refresh: stops once the Gate passes', function () {
    var w = gateWorld();
    W.ticksFor(w, 6 * MIN);
    assert.strictEqual(w.refreshes.length, 1);
    w.g1.state.task = null;
    var ok = tickUntil(w, function () { return logCount(w, /Gate -> Position \(generals ready\)/) > 0; }, 3 * MIN);
    assert.ok(ok, 'the wave goes on: ' + logs(w).slice(-6).join(' | '));
    W.ticksFor(w, 15 * MIN);
    assert.strictEqual(w.refreshes.length, 1, 'no further refresh');
});

t.test('busy gate refresh: the log names general, task, GetRemainingTime and GetGeneralState', function () {
    var w = gateWorld();
    W.ticksFor(w, 6 * MIN);
    var lines = refreshLines(w);
    assert.strictEqual(lines.length, 1, logs(w).join(' | '));
    assert.ok(/Gate waited \d+ min \(Anna \(1\.1\) busy\); zone refresh \(busy gate\) sent: task GeneralTaskAttack, GetRemainingTime -723999, GetGeneralState 3$/.test(lines[0]), lines[0]);
    assert.ok(!/remaining|overdue/i.test(lines[0].replace(/GetRemainingTime/g, '')), lines[0]);
    var at = logs(w).indexOf(lines[0]);
    var next = logs(w).slice(at + 1).filter(function (s) { return /busy, waited/.test(s); });
    assert.ok(next.length > 0, 'the next busy line is logged at once');
    assert.ok(/Anna \(1\.1\) busy, waited \d+ min, task GeneralTaskAttack, GetRemainingTime -723999, GetGeneralState 3/.test(next[0]), next[0]);
});

t.test('busy gate refresh: does not depend on GetRemainingTime or GetGeneralState', function () {
    var cases = [
        { name: 'positive remaining', o: { remaining: 5000 }, tail: /task GeneralTaskAttack, GetRemainingTime 5000, GetGeneralState 3$/ },
        { name: 'other code', o: { state: function () { return 1; } }, tail: /GetGeneralState 1$/ },
        { name: 'state throws', o: { state: function () { throw new Error('no'); } },
            tail: /task GeneralTaskAttack, GetRemainingTime -723999$/ },
        { name: 'neither', o: { remaining: false, state: false }, tail: /sent: task GeneralTaskAttack$/ }
    ];
    cases.forEach(function (c) {
        var w = gateWorld(c.o);
        W.ticksFor(w, 6 * MIN);
        assert.strictEqual(w.refreshes.length, 1, c.name + ': ' + logs(w).slice(-4).join(' | '));
        var lines = refreshLines(w);
        assert.ok(lines.length === 1 && c.tail.test(lines[0]), c.name + ': ' + lines.join(' | '));
    });
});

t.test('busy gate refresh: not on Arrive, Position walk or home step; stuckMinutes 0 still refreshes at Gate', function () {
    var home = homeWorld({ noRefresh: false, settings: { busyRefreshMinutes: 5 } });
    home.g1.state.task = { type: home.code.attack };
    series(home, { step: home.S.RunStep.Muster });
    W.ticksFor(home, 20 * MIN);
    assert.strictEqual(home.refreshes.length, 0, 'Muster: none');

    var arrive = homeWorld({ noRefresh: false, settings: { busyRefreshMinutes: 5 } });
    onIsland(arrive);
    arrive.g1.state.task = { type: arrive.code.attack };
    series(arrive, { step: arrive.S.RunStep.Arrive, zoneId: ZONE });
    W.ticksFor(arrive, 20 * MIN);
    assert.strictEqual(arrive.refreshes.length, 0, 'Arrive: none');

    var pos = homeWorld({ noRefresh: false, settings: { busyRefreshMinutes: 5 } });
    onIsland(pos);
    pos.g1.state.task = { type: pos.code.move };
    series(pos, { step: pos.S.WaveStep.Position, zoneId: ZONE });
    W.ticksFor(pos, 20 * MIN);
    assert.strictEqual(pos.refreshes.length, 0, 'Position walk: none');

    var w = gateWorld({ settings: { stuckMinutes: 0 } });
    W.ticksFor(w, 6 * MIN);
    assert.strictEqual(w.refreshes.length, 1, 'refresh with the stuck limit off');
});

t.test('busy gate refresh: setting 0 is off; bad stored values read as 5; summary', function () {
    var w = homeWorld();
    var a = w.S.modules.adventures;
    [-1, 61, 2.5, 'x'].forEach(function (v) {
        w.S.kernel.settings.write('adventures', { lastDir: '', busyRefreshMinutes: v });
        assert.strictEqual(a.busyRefreshMinutes(), 5, 'stored ' + v);
        assert.strictEqual(a.resolve.gateRefreshMs(), 300000, 'stored ' + v);
        assert.ok(/gate refresh 5 min/.test(a.settingsSummary()), 'stored ' + v);
    });
    w.S.kernel.settings.write('adventures', { lastDir: '', busyRefreshMinutes: 0 });
    assert.strictEqual(a.resolve.gateRefreshMs(), 0);
    assert.ok(/gate refresh off/.test(a.settingsSummary()), a.settingsSummary());
    w.S.kernel.settings.write('adventures', { lastDir: '', busyRefreshMinutes: 60 });
    assert.strictEqual(a.resolve.gateRefreshMs(), 3600000);
    var off = gateWorld({ busyRefresh: 0 });
    W.ticksFor(off, 30 * MIN);
    assert.strictEqual(off.refreshes.length, 0, 'off: nothing sent');
});

t.test('busy gate refresh: stuck trip timing unchanged with refresh on', function () {
    var w = gateWorld();
    var ok = tickUntil(w, function () { return w.st.run().stuck && w.st.run().stuck.refreshed === true; }, 60 * MIN);
    assert.ok(ok, 'the stuck refresh still comes');
    var at = (w.t - w.st.run().since) / MIN;
    assert.ok(at >= 45 && at <= 47, 'stuck refresh after ' + at + ' min');
    var periodic = Math.floor(at / 5);
    assert.ok(w.refreshes.length >= periodic && w.refreshes.length <= periodic + 1,
        'periodic ones plus the stuck one: ' + w.refreshes.length + ' for ' + at + ' min');
    ok = tickUntil(w, function () { return visitsTo(w, HOME) > 0; }, 10 * MIN);
    assert.ok(ok, 'the trip follows the stuck refresh');
    var trip = (w.visits[0].t - w.st.run().since) / MIN;
    assert.ok(trip >= 50 && trip <= 52, 'trip after ' + trip + ' min');
});

// ---- persistence, pause and resume ----------------------------------------

t.test('reload mid-trip: the run carries on in the wait phase and goes back once', function () {
    var w = hangWorld();
    W.ticksFor(w, 46 * MIN);
    assert.strictEqual(w.st.run().resolve.phase, 'wait');
    var at = w.st.run().resolve.at;

    var w2 = W.world({ home: true, fs: w.fs, generals: [] });
    w2.gi = w2.H.host.game.gi;
    countVisits(w2);
    w2.t = w.t;
    w2.adventures = [{ adventureName: 'BlackKnights', zoneID: ZONE }];
    w2.place(gen('1.1', 'Anna', 10), ZONE);
    w2.place(gen('1.2', 'Bert', 20), ZONE);
    w2.mod.boot();
    var r = w2.st.run();
    assert.strictEqual(r.resolve.phase, 'wait');
    assert.strictEqual(r.resolve.at, at);
    assert.strictEqual(r.stuck.trips, 1);
    tickUntil(w2, function () { return w2.st.run().resolve === null; }, 6 * MIN);
    assert.strictEqual(visitsTo(w2, ZONE), 1, 'one trip back');
    assert.strictEqual(visitsTo(w2, HOME), 0, 'no trip home after the reboot');
    assert.strictEqual(w2.st.run().resolve, null);
    assert.ok(w2.t - at >= w2.S.modules.adventures.resolve.RESOLVE_HOME_MS, 'the home stay was kept');
});

t.test('pause during a trip keeps it; resume ends it and clears the count', function () {
    var w = hangWorld();
    W.ticksFor(w, 46 * MIN);
    w.st.pause(w.S.RunPause.User, 'paused by you');
    assert.strictEqual(w.st.run().resolve.phase, 'wait', 'pause keeps the trip');
    W.ticksFor(w, 10 * MIN);
    assert.strictEqual(visitsTo(w, ZONE), 0, 'nothing travels while paused');
    w.st.resume();
    var r = w.st.run();
    assert.strictEqual(r.resolve, null);
    assert.strictEqual(r.stuck, null);
    assert.strictEqual(stepName(w), 'Gate');
});

t.test('normRun: resolve and stuck round-trip; bad shapes load as null', function () {
    var w = hangWorld();
    var r = w.st.run();
    r.resolve = { phase: 'wait', at: 123 };
    r.stuck = { step: w.S.WaveStep.Gate, wave: 0, trips: 1 };
    w.st.save();
    var w2 = W.world({ home: true, fs: w.fs });
    w2.st.load();
    assert.deepStrictEqual(plain(w2.st.run().resolve), { phase: 'wait', at: 123 });
    assert.deepStrictEqual(plain(w2.st.run().stuck), { step: w.S.WaveStep.Gate, wave: 0, trips: 1, refreshed: false });

    var data = JSON.parse(w.fs.disk[W.RUN_FILE]);
    data.run.resolve = { phase: 'x' };
    data.run.stuck = { step: 'nope' };
    w.fs.disk[W.RUN_FILE] = JSON.stringify(data);
    var w3 = W.world({ home: true, fs: w.fs });
    w3.st.load();
    assert.strictEqual(w3.st.run().resolve, null);
    assert.strictEqual(w3.st.run().stuck, null);
});

t.test('trip out of Settle: the blocker, settleFrom and cycles go, Gate waits like a fresh one', function () {
    // Camp 100 is gone, so line 1.1 blocks Reach; Cora's battle keeps Settle
    // from ever pausing, and the wait lasts.
    var w = homeWorld({ camps: { 200: true } });
    var g3 = gen('1.3', 'Cora', 30);
    onIsland(w, [w.g1, w.g2, g3]);
    g3.state.task = { type: w.code.attack };
    series(w, { step: w.S.WaveStep.Settle, zoneId: ZONE, run: { settleFrom: w.S.WaveStep.Reach, cycles: 1 } });
    w.t += PASS_MS;
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.notStrictEqual(w.st.run().blocker, null, 'Settle holds a blocker');
    var ok = tickUntil(w, function () { return logCount(w, /zone trip done/) > 0; }, 60 * MIN);
    assert.ok(ok, logs(w).slice(-6).join(' | '));
    var r = w.st.run();
    assert.strictEqual(stepName(w), 'Gate');
    assert.strictEqual(r.blocker, null);
    assert.strictEqual(r.settleFrom, null);
    assert.strictEqual(r.cycles, 0);

    var c = homeWorld();
    onIsland(c);
    var rc = series(c, { step: c.S.WaveStep.Gate, zoneId: ZONE });
    assert.strictEqual(w.st.waitsLong(r), c.st.waitsLong(rc), 'no stale blocker keeps the slow poll');
});

t.test('resume still re-enters at Gate and resets the attempt and the trip', function () {
    var w = hangWorld();
    var r = w.st.run();
    r.step = w.S.WaveStep.Supply;
    r.blocker = { key: '1.1', general: 'Anna', target: 100, reason: 'x' };
    r.settleFrom = w.S.WaveStep.Reach;
    r.cycles = 2;
    r.resolve = { phase: 'wait', at: w.t };
    r.stuck = { step: w.S.WaveStep.Supply, wave: 0, trips: 1 };
    w.st.pause(w.S.RunPause.User, 'paused by you');
    w.st.resume();
    r = w.st.run();
    assert.ok(logCount(w, /-> Gate \(resumed\)/) === 1, logs(w).slice(-3).join(' | '));
    assert.strictEqual(r.blocker, null);
    assert.strictEqual(r.settleFrom, null);
    assert.strictEqual(r.cycles, 0);
    assert.strictEqual(r.resolve, null);
    assert.strictEqual(r.stuck, null);
    assert.strictEqual(r.status, w.S.RunStatus.Running);
});

// ---- zone guard -------------------------------------------------------------

// The island world: Anna off her grid, so Position orders a move.
function islandWorld() {
    var g1 = AC.general({ uid: '1.1', name: 'Anna', grid: 15, army: { Rifle: 5 } });
    var g2 = AC.general({ uid: '1.2', name: 'Bert', grid: 20, army: { Rifle: 3 } });
    var w = W.world({ generals: [g1, g2] });
    writeJson(w.fs, WAVE, {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
    w.g1 = g1;
    w.gi = w.H.host.game.gi;
    return w;
}

function movesOf(w, key) {
    return w.orders.filter(function (o) { return o.code === w.code.move && o.key === key; });
}

t.test('zone guard: the island id alone is not enough, the view must be an adventure', function () {
    var w = islandWorld();
    var r = W.startRun(w, [WAVE], { step: w.S.WaveStep.Position });
    w.gi.mCurrentPlayer.mIsAdventureZone = false;
    assert.strictEqual(w.S.core.zone.id(), r.zoneId);
    assert.strictEqual(w.st.readyOn(r, null), false);
    assert.strictEqual(tick(w), false, 'isReady is false');
    W.ticksFor(w, MIN);
    play(w);
    assert.strictEqual(w.orders.length + w.raises.length + w.unloads.length, 0, 'nothing sent');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'no pause');
    w.gi.mCurrentPlayer.mIsAdventureZone = true;
    assert.strictEqual(w.st.readyOn(r, null), true, 'the same run is ready on the adventure');
});

t.test('zone guard: a queued order does not go out after the view changed, and goes once back', function () {
    var w = islandWorld();
    W.startRun(w, [WAVE], { step: w.S.WaveStep.Position });
    tick(w);
    assert.ok(w.pending.some(function (e) { return e.name === 'core.attempt'; }), 'a move is queued');
    w.gi.mCurrentViewedZoneID = HOME;
    play(w);
    assert.strictEqual(w.orders.length + w.raises.length, 0, 'nothing reached the host');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'no pause');
    assert.strictEqual(stepName(w), 'Position');
    w.gi.mCurrentViewedZoneID = ZONE;
    for (var i = 0; i < 10 && movesOf(w, '1.1').length === 0; i++) {
        w.t += PASS_MS;
        tick(w);
        play(w);
    }
    assert.strictEqual(movesOf(w, '1.1').length, 1, 'sent once back on the island');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

// ---- single reader and busy ownership ----------------------------------------

t.test('a bad stored limit falls back to the default for both the trip and the summary', function () {
    var w = homeWorld();
    var a = w.S.modules.adventures;
    [-5, 'abc', null].forEach(function (v) {
        w.S.kernel.settings.write('adventures', { lastDir: '', stuckMinutes: v });
        assert.strictEqual(a.stuckMinutes(), 45, 'stored ' + v);
        assert.strictEqual(a.resolve.limitMs(), 2700000, 'stored ' + v);
        assert.strictEqual(a.settingsSummary(), 'stuck limit 45 min, gate refresh 5 min, retrain off, home on pause', 'stored ' + v);
    });
    w.S.kernel.settings.write('adventures', { lastDir: '', stuckMinutes: 30 });
    assert.strictEqual(a.stuckMinutes(), 30);
    assert.strictEqual(a.resolve.limitMs(), 1800000);
    assert.strictEqual(a.settingsSummary(), 'stuck limit 30 min, gate refresh 5 min, retrain off, home on pause');
});

t.test('busyOf returns only the record of the run\'s step', function () {
    var w = hangWorld();
    var r = w.st.run();
    assert.strictEqual(w.st.busyOf(r), null, 'no busy record before the first wait');
    W.ticksFor(w, 2 * MIN);
    var b = w.st.busyOf(r);
    assert.ok(b && /busy/.test(b.text), 'the watched wait has its record: ' + (b && b.text));
    w.st.go(w.S.WaveStep.Position, 'test: another step');
    assert.strictEqual(w.st.busyOf(w.st.run()), null, 'another step reads no busy record');
});
