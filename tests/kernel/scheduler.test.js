'use strict';

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var AC = require('../stubs/actions');

t.test('tick visits ready modules in registration order on first walk', function () {
    var H = harness.boot({ sections: ['kernel'] });
    var seen = [];
    H.Steward.kernel.register({
        id: 'a', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () { seen.push('a'); }
    });
    H.Steward.kernel.register({
        id: 'b', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () { seen.push('b'); }
    });
    H.Steward.kernel.scheduler.state.running = true;
    H.Steward.kernel.scheduler.tick();
    t.assert.deepStrictEqual(seen, ['a', 'b']);
});

t.test('isReady=false skips plan', function () {
    var H = harness.boot({ sections: ['kernel'] });
    var planned = false;
    H.Steward.kernel.register({
        id: 'gated', priority: H.Steward.Priority.Normal,
        isReady: function () { return false; },
        plan: function () { planned = true; }
    });
    H.Steward.kernel.scheduler.state.running = true;
    H.Steward.kernel.scheduler.tick();
    t.assert.strictEqual(planned, false);
});

t.test('plan throw is caught and logged, not propagated', function () {
    var H = harness.boot({ sections: ['kernel'] });
    H.Steward.kernel.register({
        id: 'bomb', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () { throw new Error('boom'); }
    });
    H.Steward.kernel.scheduler.state.running = true;
    H.Steward.kernel.scheduler.tick();   // should not throw
    var errors = H.logs().filter(function (l) {
        return l.level === 'error' && l.category === 'scheduler';
    });
    t.assert.strictEqual(errors.length, 1);
});

// Recording timers: every live timeout keeps its callback and delay, so a test
// can fire one by hand and read which delay was armed.
function makeTimers() {
    var nextId = 1;
    var live = {};
    return {
        setTimeout:    function (fn, ms) { var id = nextId++; live[id] = { fn: fn, ms: ms }; return id; },
        clearTimeout:  function (id) { delete live[id]; },
        setInterval:   function () { return 0; },
        clearInterval: function () {},
        ids:           function () { return Object.keys(live); },
        get:           function (id) { return live[id]; },
        fire:          function (id) { var e = live[id]; delete live[id]; e.fn(); }
    };
}

// Boots the kernel with two modules that count their plans, and a started
// scheduler. The first tick has run, so only the next tick timer and wakes are live.
function wakeSetup() {
    var timers = makeTimers();
    var H = harness.boot({ sections: ['kernel'], timers: timers });
    var K = H.Steward.kernel;
    var o = { H: H, K: K, timers: timers, plansA: 0, plansB: 0, readyA: true, readyCalls: 0 };
    K.register({
        id: 'a', priority: H.Steward.Priority.Normal,
        isReady: function () { o.readyCalls++; return o.readyA; },
        plan: function () { o.plansA++; if (o.onPlanA) o.onPlanA(); }
    });
    K.register({
        id: 'b', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () { o.plansB++; }
    });
    K.scheduler.start();
    timers.fire(K.scheduler.state.timer);   // the first tick; it arms the next tick
    // Timers other than the tick, from boot or the kernel, are not wakes.
    var others = timers.ids().filter(function (id) { return String(id) !== String(K.scheduler.state.timer); });
    o.wakeIds = function () {
        return timers.ids().filter(function (id) {
            return String(id) !== String(K.scheduler.state.timer) && others.indexOf(id) < 0;
        });
    };
    return o;
}

t.test('wake runs exactly one plan of that module', function () {
    var o = wakeSetup();
    var tickPlansB = o.plansB;
    var tickPlansA = o.plansA;
    t.assert.strictEqual(o.K.scheduler.wake('a', 1000), true);
    var ids = o.wakeIds();
    t.assert.strictEqual(ids.length, 1);
    o.timers.fire(ids[0]);
    t.assert.strictEqual(o.plansA, tickPlansA + 1);
    t.assert.strictEqual(o.plansB, tickPlansB);
    t.assert.strictEqual(o.wakeIds().length, 0);
});

t.test('wake leaves tickCount, cursors and the tick timer unchanged', function () {
    var o = wakeSetup();
    var st = o.K.scheduler.state;
    var count = st.tickCount;
    var cursors = JSON.stringify(st.cursors);
    var timer = st.timer;
    o.K.scheduler.wake('a', 1000);
    o.timers.fire(o.wakeIds()[0]);
    t.assert.strictEqual(st.tickCount, count);
    t.assert.strictEqual(JSON.stringify(st.cursors), cursors);
    t.assert.strictEqual(st.timer, timer);
    t.assert.ok(o.timers.get(timer));
});

t.test('wake of a busy module skips isReady and plan and re-arms the recheck', function () {
    var o = wakeSetup();
    o.K.queue.isModuleBusy = function (id) { return id === 'a'; };
    o.K.scheduler.wake('a', 1000);
    var readyBefore = o.readyCalls;
    var plansBefore = o.plansA;
    o.timers.fire(o.wakeIds()[0]);
    t.assert.strictEqual(o.readyCalls, readyBefore);
    t.assert.strictEqual(o.plansA, plansBefore);
    var ids = o.wakeIds();
    t.assert.strictEqual(ids.length, 1);
    t.assert.strictEqual(o.timers.get(ids[0]).ms, o.K.TIMEOUTS.WAKE_BUSY_RECHECK_MS);
});

t.test('wake with isReady false plans nothing and re-arms nothing', function () {
    var o = wakeSetup();
    o.readyA = false;
    o.K.scheduler.wake('a', 1000);
    var plansBefore = o.plansA;
    o.timers.fire(o.wakeIds()[0]);
    t.assert.strictEqual(o.plansA, plansBefore);
    t.assert.strictEqual(o.wakeIds().length, 0);
});

t.test('a throwing plan inside a wake is caught and logged', function () {
    var o = wakeSetup();
    o.onPlanA = function () { throw new Error('boom'); };
    o.H.clearLogs();
    o.K.scheduler.wake('a', 1000);
    o.timers.fire(o.wakeIds()[0]);
    var errors = o.H.logs().filter(function (l) {
        return l.level === 'error' && l.category === 'scheduler';
    });
    t.assert.strictEqual(errors.length, 1);
});

t.test('wake(id, 0) arms the floor, tags the plan queue entries and drains', function () {
    var o = wakeSetup();
    o.onPlanA = function () { o.K.queue.add('noop', [], 10); };
    var drained = 0;
    o.K.queue.drain = function () { drained++; };
    o.H.clearQueued();
    o.K.scheduler.wake('a', 0);
    var ids = o.wakeIds();
    t.assert.strictEqual(o.timers.get(ids[0]).ms, o.K.TIMEOUTS.WAKE_MIN_MS);
    o.timers.fire(ids[0]);
    var q = o.H.queued();
    t.assert.strictEqual(q.length, 1);
    t.assert.strictEqual(q[0].moduleId, 'a');
    t.assert.strictEqual(drained, 1);
    t.assert.ok(!o.K._currentModule);
});

t.test('earliest wake wins: a sooner call replaces, a later call returns false', function () {
    var o = wakeSetup();
    t.assert.strictEqual(o.K.scheduler.wake('a', 5000), true);
    var first = o.wakeIds()[0];
    t.assert.strictEqual(o.K.scheduler.wake('a', 300), true);
    var ids = o.wakeIds();
    t.assert.strictEqual(ids.length, 1);
    t.assert.notStrictEqual(ids[0], first);
    t.assert.strictEqual(o.timers.get(ids[0]).ms, 300);
    t.assert.strictEqual(o.K.scheduler.wake('a', 5000), false);
    t.assert.strictEqual(o.wakeIds().length, 1);
    t.assert.strictEqual(o.wakeIds()[0], ids[0]);
});

t.test('plan may re-arm its own wake', function () {
    var o = wakeSetup();
    var rearm = null;
    o.onPlanA = function () { rearm = o.K.scheduler.wake('a', 1000); };
    o.K.scheduler.wake('a', 1000);
    o.timers.fire(o.wakeIds()[0]);
    t.assert.strictEqual(rearm, true);
    t.assert.strictEqual(o.wakeIds().length, 1);
});

t.test('wake while not running or for an unknown id is false and arms nothing', function () {
    var o = wakeSetup();
    t.assert.strictEqual(o.K.scheduler.wake('nope', 1000), false);
    t.assert.strictEqual(o.wakeIds().length, 0);
    o.K.scheduler.stop();
    t.assert.strictEqual(o.K.scheduler.wake('a', 1000), false);
    t.assert.strictEqual(o.wakeIds().length, 0);
});

t.test('stop clears pending wakes and a stale fired callback does nothing', function () {
    var o = wakeSetup();
    o.K.scheduler.wake('a', 1000);
    var id = o.wakeIds()[0];
    var stale = o.timers.get(id).fn;
    o.K.scheduler.stop();
    t.assert.strictEqual(o.wakeIds().length, 0);
    t.assert.deepStrictEqual(Object.keys(o.K.scheduler.state.wakes), []);
    var plansBefore = o.plansA;
    stale();
    t.assert.strictEqual(o.plansA, plansBefore);
    t.assert.strictEqual(o.wakeIds().length, 0);
});

// ---------------------------------------------------------------------------
// Tick safety, heartbeat and gap: recording timers and a fake clock, so a test
// fires each tick by hand at a chosen time.
// ---------------------------------------------------------------------------

function clockSetup() {
    var timers = makeTimers();
    var H = harness.boot({ sections: ['kernel'], timers: timers });
    var clock = { T: 0 };
    function D(v) { return arguments.length ? new Date(v) : new Date(clock.T); }
    D.now = function () { return clock.T; };
    H.ctx.Date = D;
    var K = H.Steward.kernel;
    var o = { H: H, K: K, timers: timers, clock: clock, plans: 0 };
    K.register({
        id: 'a', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () { o.plans++; }
    });
    // Fires the pending tick timer at time T.
    o.tickAt = function (T) {
        clock.T = T;
        o.timers.fire(K.scheduler.state.timer);
    };
    o.lines = function (level) {
        return H.logs().filter(function (l) {
            return l.level === level && l.category === 'scheduler';
        }).map(function (l) { return l.args.join(' '); });
    };
    o.armed = function () {
        var id = K.scheduler.state.timer;
        return id !== null && !!timers.get(id) && timers.get(id).ms === K.scheduler.state.tickIntervalMs;
    };
    return o;
}

t.test('a throwing tier is logged rate-limited and the other tiers and the next tick still run', function () {
    var o = clockSetup();
    var K = o.K;
    var Critical = o.H.Steward.Priority.Critical;
    var byTier = K.registry.byTier;
    K.registry.byTier = function (p) {
        if (p === Critical) throw new Error('tier boom');
        return byTier(p);
    };
    K.scheduler.start();
    o.H.clearLogs();
    o.tickAt(0);
    var errors = o.lines('error');
    t.assert.strictEqual(errors.length, 1);
    t.assert.strictEqual(errors[0], 'tick threw: Error: tier boom');
    t.assert.strictEqual(o.plans, 1);
    t.assert.ok(o.armed());
    for (var i = 1; i <= 10; i++) o.tickAt(i * 1000);
    t.assert.strictEqual(o.lines('error').length, 1);
    t.assert.strictEqual(o.plans, 11);
    o.tickAt(K.TIMEOUTS.LOG_REPEAT_MS + 1000);
    errors = o.lines('error');
    t.assert.strictEqual(errors.length, 2);
    t.assert.strictEqual(errors[1], 'tick threw (10 more since the last line): Error: tier boom');
    t.assert.ok(o.armed());
});

t.test('a throw in the tier loop itself still arms the next tick and logs', function () {
    var o = clockSetup();
    var K = o.K;
    var saved = K.PRIORITY_ORDER;
    var broken = {};
    Object.defineProperty(broken, 'length', { get: function () { throw new Error('loop boom'); } });
    K.scheduler.start();
    o.H.clearLogs();
    K.PRIORITY_ORDER = broken;
    try {
        o.tickAt(0);
    } finally {
        K.PRIORITY_ORDER = saved;
    }
    var errors = o.lines('error');
    t.assert.strictEqual(errors.length, 1);
    t.assert.strictEqual(errors[0], 'tick threw: Error: loop boom');
    t.assert.ok(o.armed());
    o.tickAt(10000);
    t.assert.strictEqual(o.plans, 1);
});

t.test('heartbeat goes out once per HEARTBEAT_MS with tick, queue, deferral and busy', function () {
    var o = clockSetup();
    var K = o.K;
    var HB = K.TIMEOUTS.HEARTBEAT_MS;
    K.scheduler.start();
    o.H.clearLogs();
    function beats() {
        return o.lines('log').filter(function (s) { return s.indexOf('heartbeat:') === 0; });
    }
    var T;
    for (T = 0; T < HB; T += 10000) o.tickAt(T);
    t.assert.strictEqual(beats().length, 0);
    o.tickAt(HB);
    var b = beats();
    t.assert.strictEqual(b.length, 1);
    t.assert.strictEqual(b[0], 'heartbeat: tick ' + (HB / 10000 + 1) +
        ', queue 0 (idle), deferring no, busy none');
    for (T = HB + 10000; T < 2 * HB; T += 10000) o.tickAt(T);
    t.assert.strictEqual(beats().length, 1);
    o.tickAt(2 * HB);
    t.assert.strictEqual(beats().length, 2);
});

t.test('heartbeat reports a deferral and busy modules', function () {
    var o = clockSetup();
    var K = o.K;
    K.queue.deferral = function () {
        return { ms: 61000, ids: ['StewardProduction'], depth: 3, since: 0 };
    };
    K.queue.isModuleBusy = function (id) { return id === 'a'; };
    K.scheduler.start();
    o.H.clearLogs();
    o.tickAt(0);
    o.tickAt(K.TIMEOUTS.HEARTBEAT_MS);
    var b = o.lines('log').filter(function (s) { return s.indexOf('heartbeat:') === 0; });
    t.assert.strictEqual(b.length, 1);
    t.assert.ok(b[0].indexOf('deferring 61 s by #StewardProduction') >= 0, b[0]);
    t.assert.ok(b[0].indexOf('busy a') >= 0, b[0]);
});

t.test('busyModules lists busy ids in registry order, leaves the caller out, [] when none', function () {
    var o = clockSetup();
    var K = o.K;
    K.register({
        id: 'b', priority: o.H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () {}
    });
    K.queue.isModuleBusy = function (id) { return id === 'a' || id === 'b'; };
    t.assert.strictEqual(JSON.stringify(K.scheduler.busyModules()), '["a","b"]');
    t.assert.strictEqual(JSON.stringify(K.scheduler.busyModules('a')), '["b"]');
    K.queue.isModuleBusy = function () { return false; };
    t.assert.strictEqual(JSON.stringify(K.scheduler.busyModules()), '[]');
});

t.test('busyModules is null and the heartbeat prints busy ? when the queue cannot tell', function () {
    var o = clockSetup();
    var K = o.K;
    K.queue.isModuleBusy = undefined;
    t.assert.strictEqual(K.scheduler.busyModules(), null);
    K.scheduler.start();
    o.H.clearLogs();
    o.tickAt(0);
    o.tickAt(K.TIMEOUTS.HEARTBEAT_MS);
    var b = o.lines('log').filter(function (s) { return s.indexOf('heartbeat:') === 0; });
    t.assert.strictEqual(b.length, 1);
    t.assert.ok(b[0].indexOf('busy ?') >= 0, b[0]);
});

t.test('a held timer warns one tick gap, and a restart reports none', function () {
    var o = clockSetup();
    var K = o.K;
    K.scheduler.configure({ tickInterval: 10000 });
    K.scheduler.start();
    o.H.clearLogs();
    o.tickAt(0);
    o.tickAt(60000);
    var warns = o.lines('warn');
    t.assert.strictEqual(warns.length, 1);
    t.assert.strictEqual(warns[0], 'tick gap 60 s (interval 10 s): the timer was held, ' +
        'e.g. by a locked or disconnected session');
    o.tickAt(70000);
    t.assert.strictEqual(o.lines('warn').length, 1);
    K.scheduler.stop();
    o.clock.T = 70000 + 3600000;
    K.scheduler.start();
    o.tickAt(70000 + 3600000);
    t.assert.strictEqual(o.lines('warn').length, 1);
});

t.test('a wake does not set the tick stamp', function () {
    var o = clockSetup();
    var K = o.K;
    K.scheduler.start();
    o.tickAt(0);
    var stamp = K.scheduler.state.lastTickAt;
    K.scheduler.wake('a', 1000);
    var wakeId = K.scheduler.state.wakes.a.timer;
    o.clock.T = 1000;
    o.timers.fire(wakeId);
    t.assert.strictEqual(K.scheduler.state.lastTickAt, stamp);
});

// ---- read pass and zone state ---------------------------------------------------

t.test('plan runs inside a read pass', function () {
    var H = harness.boot({ sections: ['kernel'] });
    var K = H.Steward.kernel;
    var seen = null;
    K.register({
        id: 'p', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () { seen = K.hostRead.inPass(); }
    });
    K.scheduler.state.running = true;
    K.scheduler.tick();
    t.assert.strictEqual(seen, true);
    t.assert.strictEqual(K.hostRead.inPass(), false);
});

t.test('a wake\'s plan runs inside a read pass', function () {
    var o = wakeSetup();
    var seen = null;
    o.onPlanA = function () { seen = o.K.hostRead.inPass(); };
    t.assert.strictEqual(o.K.scheduler.wake('a', 1000), true);
    o.timers.fire(o.wakeIds()[0]);
    t.assert.strictEqual(seen, true);
    t.assert.strictEqual(o.K.hostRead.inPass(), false);
});

t.test('isReady still runs outside the pass', function () {
    var H = harness.boot({ sections: ['kernel'] });
    var K = H.Steward.kernel;
    var seen = null;
    K.register({
        id: 'r', priority: H.Steward.Priority.Normal,
        isReady: function () { seen = K.hostRead.inPass(); return true; },
        plan: function () {}
    });
    K.scheduler.state.running = true;
    K.scheduler.tick();
    t.assert.strictEqual(seen, false);
});

t.test('ctx.zone.state is notReady and isHome false while the zone loads', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var K = H.Steward.kernel;
    var gi = H.host.game.gi;
    gi.mCurrentPlayerZone = null;            // the client is loading a zone
    gi.mCurrentViewedZoneID = 5;
    gi.mCurrentPlayer = {};
    gi.isOnHomzone = function () { return true; };
    var zones = [];
    K.register({
        id: 'z', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function (ctx) {
            zones.push({ state: ctx.zone.state, id: ctx.zone.id, isHome: ctx.zone.isHome });
        }
    });
    K.scheduler.state.running = true;
    K.scheduler.tick();
    t.assert.deepStrictEqual(zones[0], { state: 'notReady', id: null, isHome: false });
    gi.mCurrentPlayerZone = {};              // loaded
    K.scheduler.tick();
    t.assert.deepStrictEqual(zones[1], { state: 'ok', id: 5, isHome: true });
});

// ---- home-only gate -------------------------------------------------------------

var HOME_SETTLE = 20000;

// Boots kernel and core with a movable clock and a loaded home zone 5, plus a
// homeOnly module and a plain one that count isReady and plan calls. host is
// the optional host override passed to the harness.
function homeGateSetup(host) {
    var timers = makeTimers();
    var clock = { T: 1000 };
    var H = harness.boot({ sections: ['kernel', 'core'], timers: timers, host: host, now: function () { return clock.T; } });
    var S = H.Steward;
    var K = S.kernel;
    var gi = H.host.game.gi;
    H.host.game.player = { GetHomeZoneId: function () { return 5; } };
    gi.mCurrentPlayerZone = {};
    gi.mCurrentViewedZoneID = 5;
    gi.mCurrentPlayer = {};
    gi.isOnHomzone = function () { return gi.mCurrentViewedZoneID === 5; };
    S.core.specialists.listReadable = function () { return true; };
    S.core.buildings.readable = function () { return true; };
    var o = { H: H, S: S, K: K, gi: gi, clock: clock, timers: timers,
              homeReady: 0, homePlan: 0, plainPlan: 0, homeCtx: [] };
    K.register({
        id: 'homey', priority: S.Priority.Normal, homeOnly: true,
        isReady: function () { o.homeReady++; return true; },
        plan: function (ctx) { o.homePlan++; o.homeCtx.push(ctx.zone.homeReady); }
    });
    K.register({
        id: 'plain', priority: S.Priority.Normal,
        isReady: function () { return true; },
        plan: function () { o.plainPlan++; }
    });
    K.scheduler.state.running = true;
    o.tick = function () { K.scheduler.tick(); };
    o.wakeHomey = function () {
        K.scheduler.wake('homey', 1000);
        var w = K.scheduler.state.wakes.homey;
        if (w) o.timers.fire(w.timer);
    };
    o.homeLines = function () {
        return H.logs().filter(function (l) {
            return l.category === 'scheduler' && /^home/.test(l.args.join(' '));
        }).map(function (l) { return l.args.join(' '); });
    };
    return o;
}

t.test('a homeOnly module is held while the zone loads, off home and while home settles', function () {
    var o = homeGateSetup();
    o.gi.mCurrentPlayerZone = null;
    o.tick();
    t.assert.strictEqual(o.homeReady, 0);
    t.assert.strictEqual(o.homePlan, 0);
    o.gi.mCurrentPlayerZone = {};
    o.gi.mCurrentViewedZoneID = 9;        // an adventure zone
    o.tick();
    t.assert.strictEqual(o.homeReady, 0);
    t.assert.strictEqual(o.homePlan, 0);
    o.gi.mCurrentViewedZoneID = 5;
    o.gi.mCurrentPlayerZone = {};
    o.clock.T += 5000;
    o.tick();                              // loaded, inside the settle window
    t.assert.strictEqual(o.homeReady, 0);
    t.assert.strictEqual(o.homePlan, 0);
});

t.test('a homeOnly module plans once home is loaded and settled', function () {
    var o = homeGateSetup();
    o.tick();
    t.assert.strictEqual(o.homePlan, 0);
    o.clock.T += HOME_SETTLE;
    o.tick();
    t.assert.strictEqual(o.homeReady, 1);
    t.assert.strictEqual(o.homePlan, 1);
    t.assert.deepStrictEqual(o.homeCtx, [true]);
});

t.test('home to adventure to home holds the module again until settled', function () {
    var o = homeGateSetup();
    o.tick();
    o.clock.T += HOME_SETTLE;
    o.tick();
    t.assert.strictEqual(o.homePlan, 1);
    o.gi.mCurrentViewedZoneID = 9;
    o.gi.mCurrentPlayerZone = {};
    o.tick();
    t.assert.strictEqual(o.homePlan, 1);
    o.gi.mCurrentViewedZoneID = 5;
    o.gi.mCurrentPlayerZone = {};
    o.clock.T += 10000;
    o.tick();
    t.assert.strictEqual(o.homePlan, 1);
    o.clock.T += HOME_SETTLE;
    o.tick();
    t.assert.strictEqual(o.homePlan, 2);
});

t.test('a plain module plans on an adventure zone throughout', function () {
    var o = homeGateSetup();
    o.gi.mCurrentViewedZoneID = 9;
    o.tick();
    o.tick();
    t.assert.strictEqual(o.plainPlan, 2);
    o.gi.mCurrentPlayerZone = null;
    o.tick();
    t.assert.strictEqual(o.plainPlan, 3);
    t.assert.strictEqual(o.homePlan, 0);
});

t.test('wake of a held homeOnly module skips isReady and plan and does not re-arm', function () {
    var o = homeGateSetup();
    o.tick();                              // home loaded, settling
    var readyBefore = o.homeReady;
    o.wakeHomey();
    t.assert.strictEqual(o.homeReady, readyBefore);
    t.assert.strictEqual(o.homePlan, 0);
    t.assert.strictEqual(o.K.scheduler.state.wakes.homey, undefined);
    o.clock.T += HOME_SETTLE;
    o.wakeHomey();
    t.assert.strictEqual(o.homePlan, 1);
});

t.test('the home gate logs once per transition', function () {
    var o = homeGateSetup();
    o.tick();
    o.tick();
    t.assert.deepStrictEqual(o.homeLines(), ['home-only modules held: home settling']);
    o.clock.T += HOME_SETTLE;
    o.tick();
    o.tick();
    t.assert.deepStrictEqual(o.homeLines(), [
        'home-only modules held: home settling',
        'home ready: home-only modules run'
    ]);
    o.gi.mCurrentPlayerZone = null;
    o.tick();
    t.assert.strictEqual(o.homeLines().length, 3);
    t.assert.strictEqual(o.homeLines()[2], 'home-only modules held: zone loading');
});

t.test('no home gate lines without a homeOnly module', function () {
    var timers = makeTimers();
    var H = harness.boot({ sections: ['kernel', 'core'], timers: timers });
    H.Steward.kernel.register({
        id: 'plain', priority: H.Steward.Priority.Normal,
        isReady: function () { return true; },
        plan: function () {}
    });
    H.Steward.kernel.scheduler.state.running = true;
    H.Steward.kernel.scheduler.tick();
    var lines = H.logs().filter(function (l) {
        return l.category === 'scheduler' && /^home/.test(l.args.join(' '));
    });
    t.assert.strictEqual(lines.length, 0);
});

t.test('homeHeld is null for a plain or unknown module and the reason for a homeOnly one', function () {
    var o = homeGateSetup();
    t.assert.strictEqual(o.K.scheduler.homeHeld('plain'), null);
    t.assert.strictEqual(o.K.scheduler.homeHeld('nobody'), null);
    t.assert.strictEqual(o.K.scheduler.homeHeld('homey'), 'home settling');
    o.clock.T += HOME_SETTLE;
    t.assert.strictEqual(o.K.scheduler.homeHeld('homey'), null);
});

// ---- connection hold ------------------------------------------------------------

function connLines(o) {
    return o.H.logs().filter(function (l) {
        return l.category === 'scheduler' && /^connection/.test(l.args.join(' '));
    }).map(function (l) { return l.level + ': ' + l.args.join(' '); });
}

// Settles home so both modules are runnable, then plans once to start clean.
function settledSetup() {
    var o = homeGateSetup();
    o.tick();
    o.clock.T += HOME_SETTLE;
    o.tick();
    t.assert.strictEqual(o.homePlan, 1);
    t.assert.strictEqual(o.plainPlan, 2);
    return o;
}

t.test('a lost connection holds every module on a tick but still drains the queue', function () {
    var o = settledSetup();
    var drained = 0;
    o.K.queue.drain = function () { drained++; };
    var plain = o.plainPlan, readyCalls = o.homeReady, home = o.homePlan;
    o.gi.mConnectionLost = true;
    o.tick();
    o.tick();
    t.assert.strictEqual(o.plainPlan, plain);
    t.assert.strictEqual(o.homePlan, home);
    t.assert.strictEqual(o.homeReady, readyCalls);
    t.assert.strictEqual(drained, 2);
});

t.test('a wake during a connection hold neither plans nor leaves a pending wake', function () {
    var o = settledSetup();
    var drained = 0;
    o.K.queue.drain = function () { drained++; };
    o.gi.mConnectionLost = true;
    var plans = o.homePlan;
    o.wakeHomey();
    t.assert.strictEqual(o.homePlan, plans);
    t.assert.strictEqual(o.K.scheduler.state.wakes.homey, undefined);
    t.assert.strictEqual(drained, 0);
});

t.test('the connection hold logs one line per change and resumes plain modules at once', function () {
    var o = settledSetup();
    o.H.clearLogs();
    o.gi.mConnectionLost = true;
    o.tick();
    o.tick();
    o.tick();
    t.assert.deepStrictEqual(connLines(o), ['warn: connection lost: holding all modules and the queue']);
    o.clock.T += 5000;
    o.gi.mConnectionLost = false;
    var plain = o.plainPlan;
    o.tick();
    o.tick();
    t.assert.deepStrictEqual(connLines(o), [
        'warn: connection lost: holding all modules and the queue',
        'log: connection restored after 5 s: modules and queue resume'
    ]);
    t.assert.strictEqual(o.plainPlan, plain + 2);
});

t.test('a homeOnly module waits the full settle after the connection is back', function () {
    var o = settledSetup();
    o.gi.mConnectionLost = true;
    o.tick();
    o.gi.mConnectionLost = false;
    var home = o.homePlan;
    o.tick();
    t.assert.strictEqual(o.homePlan, home);
    o.clock.T += HOME_SETTLE - 1000;
    o.tick();
    t.assert.strictEqual(o.homePlan, home);
    o.clock.T += 1000;
    o.tick();
    t.assert.strictEqual(o.homePlan, home + 1);
});

t.test('ctx.session.connectionLost follows the flag', function () {
    var o = homeGateSetup();
    var seen = [];
    o.K.register({
        id: 'spy', priority: o.S.Priority.Normal,
        isReady: function (ctx) { seen.push(ctx.session.connectionLost); return true; },
        plan: function () {}
    });
    o.tick();
    o.gi.mConnectionLost = true;
    o.tick();                    // held: not consulted
    o.gi.mConnectionLost = false;
    o.tick();
    t.assert.deepStrictEqual(seen, [false, false]);
    t.assert.strictEqual(o.K.scheduler.connectionLost(), false);
    o.gi.mConnectionLost = true;
    t.assert.strictEqual(o.K.scheduler.connectionLost(), true);
});

t.test('the heartbeat carries the hold duration only while connection is lost', function () {
    var o = clockSetup();
    var K = o.K;
    var HB = K.TIMEOUTS.HEARTBEAT_MS;
    var lost = { v: false };
    o.H.Steward.core = { zone: { connectionLost: function () { return lost.v; } } };
    K.scheduler.start();
    o.H.clearLogs();
    function beats() {
        return o.lines('log').filter(function (s) { return s.indexOf('heartbeat:') === 0; });
    }
    o.tickAt(0);
    o.tickAt(HB);
    t.assert.ok(!/connection lost/.test(beats()[0]));
    lost.v = true;
    o.tickAt(2 * HB - 4000);
    o.tickAt(2 * HB);
    var b = beats();
    t.assert.strictEqual(b.length, 2);
    t.assert.ok(/, connection lost 4 s$/.test(b[1]), b[1]);
    t.assert.ok(/, connection lost \d+(\.\d+)? s$/.test(b[1]), b[1]);
});

t.test('a missing or throwing connection reader fails open', function () {
    var o = homeGateSetup();
    o.clock.T += HOME_SETTLE;
    o.gi.mConnectionLost = true;
    delete o.S.core.zone.connectionLost;
    var plain = o.plainPlan;
    o.tick();
    t.assert.strictEqual(o.plainPlan, plain + 1);
    o.S.core.zone.connectionLost = function () { throw new Error('boom'); };
    o.tick();
    t.assert.strictEqual(o.plainPlan, plain + 2);
    t.assert.strictEqual(o.K.scheduler.connectionLost(), false);
});

// ---------------------------------------------------------------------------
// Hold: one module holds every other module's isReady and plan. Recording
// timers and a settable clock; module 'a' is the owner, 'b' and 'c' are held.
// ---------------------------------------------------------------------------

var HOLD_MAX = 600000;

function holdSetup() {
    var timers = makeTimers();
    var clock = { T: 1000000 };
    var H = harness.boot({ sections: ['kernel'], timers: timers, now: function () { return clock.T; } });
    var K = H.Steward.kernel;
    var o = { H: H, K: K, timers: timers, clock: clock, ready: { a: 0, b: 0, c: 0 }, plans: { a: 0, b: 0, c: 0 },
              renew: false, holdResult: null };
    ['a', 'b', 'c'].forEach(function (id) {
        K.register({
            id: id, priority: H.Steward.Priority.Normal,
            isReady: function () {
                o.ready[id]++;
                if (id === 'a' && o.renew) o.holdResult = K.scheduler.hold('a', 'step', HOLD_MAX);
                return true;
            },
            plan: function () { o.plans[id]++; }
        });
    });
    K.scheduler.start();
    timers.fire(K.scheduler.state.timer);   // the first tick
    var others = timers.ids().filter(function (id) { return String(id) !== String(K.scheduler.state.timer); });
    o.tick = function (advance) {
        o.clock.T += advance || 10000;
        timers.fire(K.scheduler.state.timer);
    };
    o.wakeIds = function () {
        return timers.ids().filter(function (id) {
            return String(id) !== String(K.scheduler.state.timer) && others.indexOf(id) < 0;
        });
    };
    o.lines = function (level) {
        return H.logs().filter(function (l) {
            return l.level === level && l.category === 'scheduler';
        }).map(function (l) { return l.args.join(' '); });
    };
    o.grep = function (level, text) {
        return o.lines(level).filter(function (s) { return s.indexOf(text) >= 0; });
    };
    return o;
}

t.test('hold: another module gets no isReady, plan or wake plan; the owner is planned', function () {
    var o = holdSetup();
    o.renew = true;
    t.assert.strictEqual(o.K.scheduler.hold('a', 'step', HOLD_MAX), true);
    var rb = o.ready.b, rc = o.ready.c, pb = o.plans.b, pa = o.plans.a;
    o.tick();
    t.assert.strictEqual(o.ready.b, rb);
    t.assert.strictEqual(o.ready.c, rc);
    t.assert.strictEqual(o.plans.b, pb);
    t.assert.strictEqual(o.plans.a, pa + 1);
    o.K.scheduler.wake('b', 1000);
    o.timers.fire(o.wakeIds()[0]);
    t.assert.strictEqual(o.plans.b, pb);
    t.assert.strictEqual(o.ready.b, rb);
});

t.test('hold: the queue is untouched, so queued work still drains during the hold', function () {
    var o = holdSetup();
    o.renew = true;
    var drained = 0;
    o.K.queue.drain = function () { drained++; };
    o.K.scheduler.hold('a', 'step', HOLD_MAX);
    o.tick();
    o.tick();
    t.assert.ok(drained >= 2, 'drain ran on every held tick, got ' + drained);
    t.assert.ok(o.K.scheduler.heldBy() !== null);
});

t.test('hold: an owner whose isReady skips hold() loses it on its next visit', function () {
    var o = holdSetup();
    o.K.scheduler.hold('a', 'step', HOLD_MAX);
    o.H.clearLogs();
    o.tick();
    t.assert.strictEqual(o.K.scheduler.heldBy(), null);
    t.assert.strictEqual(o.grep('log', 'not renewed by its owner').length, 1);
    o.tick();
    t.assert.ok(o.ready.b >= 1);
});

t.test('hold: a busy owner keeps the hold across ticks without renewing', function () {
    var o = holdSetup();
    o.K.scheduler.hold('a', 'step', HOLD_MAX);
    o.K.queue.isModuleBusy = function (id) { return id === 'a'; };
    o.H.clearLogs();
    o.tick();
    o.tick();
    o.tick();
    t.assert.strictEqual(o.K.scheduler.heldBy().owner, 'a');
    t.assert.strictEqual(o.grep('log', 'released').length, 0);
});

t.test('hold: refusals', function () {
    var o = holdSetup();
    var S = o.K.scheduler;
    t.assert.strictEqual(S.hold('nope', 'x', HOLD_MAX), false);
    t.assert.strictEqual(S.hold('a', 'x'), false);
    t.assert.strictEqual(S.hold('a', 'x', 0), false);
    t.assert.strictEqual(S.hold('a', 'x', -5), false);
    t.assert.strictEqual(S.hold('a', 'x', Infinity), false);
    t.assert.strictEqual(S.hold('a', 'x', NaN), false);
    t.assert.strictEqual(S.heldBy(), null);
    t.assert.strictEqual(S.hold('a', 'x', HOLD_MAX), true);
    t.assert.strictEqual(S.hold('b', 'y', HOLD_MAX), false);
    t.assert.strictEqual(S.release('b', 'nope'), false);
    t.assert.strictEqual(S.heldBy().owner, 'a');
});

t.test('hold: past the deadline the tick releases with a WARN and the owner must acknowledge', function () {
    var o = holdSetup();
    o.renew = true;
    var S = o.K.scheduler;
    S.hold('a', 'step', HOLD_MAX);
    o.H.clearLogs();
    o.tick(HOLD_MAX + 1000);
    t.assert.strictEqual(o.grep('warn', 'expired after').length, 1);
    t.assert.strictEqual(S.heldBy(), null);
    t.assert.strictEqual(S.holdExpired('a'), true);
    t.assert.ok(o.plans.b >= 1, 'b plans again');
    t.assert.strictEqual(o.holdResult, false);
    t.assert.strictEqual(S.hold('a', 'step', HOLD_MAX), false);
    t.assert.strictEqual(S.release('a', 'ack'), true);
    t.assert.strictEqual(S.holdExpired('a'), false);
    t.assert.strictEqual(S.hold('a', 'step', HOLD_MAX), true);
});

t.test('hold: renewal does not move the deadline', function () {
    var o = holdSetup();
    o.renew = true;
    var S = o.K.scheduler;
    S.hold('a', 'step', HOLD_MAX);
    var deadline = S.heldBy().deadline;
    o.tick(100000);
    o.tick(100000);
    t.assert.strictEqual(S.heldBy().deadline, deadline);
    t.assert.strictEqual(S.hold('a', 'later', HOLD_MAX), true);
    t.assert.strictEqual(S.heldBy().deadline, deadline);
    t.assert.strictEqual(S.heldBy().reason, 'later');
});

t.test('hold: an owner that is unregistered or disabled voids the hold', function () {
    var o = holdSetup();
    o.renew = true;
    var S = o.K.scheduler;
    S.hold('a', 'step', HOLD_MAX);
    var get = o.K.registry.get;
    o.K.registry.get = function (id) { return id === 'a' ? null : get(id); };
    o.H.clearLogs();
    o.tick();
    t.assert.strictEqual(S.heldBy(), null);
    t.assert.strictEqual(o.grep('log', 'owner not registered').length, 1);
    o.K.registry.get = get;

    // The scheduler still visits a disabled module, and the owner renews on
    // that visit: the refused hold() must not retake the hold.
    var o2 = holdSetup();
    o2.renew = true;
    o2.K.scheduler.hold('a', 'step', HOLD_MAX);
    o2.H.settings.write('a', { enabled: false });
    o2.H.clearLogs();
    o2.tick();
    t.assert.ok(o2.ready.a >= 1, 'the disabled owner was visited');
    t.assert.strictEqual(o2.holdResult, false);
    t.assert.strictEqual(o2.K.scheduler.heldBy(), null);
    o2.tick();
    t.assert.strictEqual(o2.K.scheduler.heldBy(), null);
    t.assert.strictEqual(o2.grep('log', 'owner disabled').length, 1);
});

t.test('hold: stop releases with one line and clears the expired mark', function () {
    var o = holdSetup();
    var S = o.K.scheduler;
    S.hold('a', 'step', HOLD_MAX);
    o.H.clearLogs();
    S.stop();
    t.assert.strictEqual(S.heldBy(), null);
    t.assert.strictEqual(o.grep('log', 'released').length, 1);

    var o2 = holdSetup();
    o2.K.scheduler.hold('a', 'step', HOLD_MAX);
    o2.tick(HOLD_MAX + 1000);
    t.assert.strictEqual(o2.K.scheduler.holdExpired('a'), true);
    o2.K.scheduler.stop();
    t.assert.strictEqual(o2.K.scheduler.holdExpired('a'), false);
});

t.test('hold: one start line and one release line per hold, however often renewed', function () {
    var o = holdSetup();
    o.renew = true;
    o.H.clearLogs();
    o.K.scheduler.hold('a', 'step', HOLD_MAX);
    o.tick();
    o.tick();
    o.tick();
    o.K.scheduler.hold('a', 'step', HOLD_MAX);
    o.K.scheduler.release('a', 'done');
    t.assert.strictEqual(o.grep('log', 'holding other modules for a').length, 1);
    t.assert.strictEqual(o.grep('log', 'hold for a released').length, 1);
});

t.test('hold: the heartbeat carries held for the owner', function () {
    var o = holdSetup();
    o.renew = true;
    o.K.scheduler.hold('a', 'step', 100 * o.K.TIMEOUTS.HEARTBEAT_MS);
    o.H.clearLogs();
    o.tick(o.K.TIMEOUTS.HEARTBEAT_MS);
    var beats = o.lines('log').filter(function (s) { return s.indexOf('heartbeat:') === 0; });
    t.assert.strictEqual(beats.length, 1);
    t.assert.ok(beats[0].indexOf(', held for a ') >= 0, beats[0]);
});

t.test('hold: one settings read per tick however many modules are registered', function () {
    var o = holdSetup();
    o.renew = true;
    o.K.scheduler.hold('a', 'step', HOLD_MAX);
    var reads = 0;
    var read = o.K.settings.read;
    o.K.settings.read = function (id) { if (id === 'a') reads++; return read(id); };
    o.tick();
    t.assert.strictEqual(reads, 1);
});

t.test('hold: expiry before the owner visit does not throw or log not renewed', function () {
    var o = holdSetup();
    o.renew = true;
    var S = o.K.scheduler;
    S.hold('a', 'step', HOLD_MAX);
    o.H.clearLogs();
    o.tick(HOLD_MAX + 1000);
    t.assert.strictEqual(o.grep('warn', 'expired after').length, 1);
    t.assert.strictEqual(o.lines('error').length, 0);
    t.assert.strictEqual(o.holdResult, false);
    t.assert.strictEqual(o.grep('log', 'not renewed').length, 0);
});

// ---- connection loss reports the send journal -------------------------------------

function journalLines(o) {
    return o.H.logs().filter(function (l) { return l.category === 'packets'; });
}

function journalHeaders(o) {
    return journalLines(o).filter(function (l) {
        return /^send journal \(connection lost\)/.test(l.args.join(' '));
    });
}

function journalFiles(fs) {
    return Object.keys(fs.disk).filter(function (k) {
        return /\/steward\/dumps\/sendjournal-[A-Za-z0-9_-]+-\d+\.json$/.test(k);
    });
}

t.test('a lost connection reports the send journal once per loss episode', function () {
    var fs = airfs.make();
    var o = homeGateSetup({ air: fs.air });
    AC.wire(o.H);
    o.tick();
    o.clock.T += HOME_SETTLE;
    o.tick();
    o.S.core.packets.sendAction(7, 1, 2, 3, null);
    o.clock.T += 1000;
    o.H.clearLogs();
    o.gi.mConnectionLost = true;
    o.tick();
    o.tick();
    var heads = journalHeaders(o);
    t.assert.strictEqual(heads.length, 1);
    t.assert.strictEqual(heads[0].level, 'warn');
    t.assert.ok(/: 1 send\(s\) in the 300 s before /.test(heads[0].args.join(' ')), heads[0].args.join(' '));
    t.assert.strictEqual(journalFiles(fs).length, 1);
    var doc = JSON.parse(fs.disk[journalFiles(fs)[0]]);
    t.assert.strictEqual(doc.reason, 'connection lost');
    t.assert.strictEqual(doc.entries.length, 1);
    t.assert.strictEqual(doc.entries[0].id, 7);

    o.gi.mConnectionLost = false;
    o.tick();
    o.tick();
    t.assert.strictEqual(journalHeaders(o).length, 1);
    o.clock.T += 2000;
    o.gi.mConnectionLost = true;
    o.tick();
    t.assert.strictEqual(journalHeaders(o).length, 2);
    t.assert.strictEqual(journalFiles(fs).length, 2);
});

t.test('a connection loss with no sends logs one journal line and writes no file', function () {
    var fs = airfs.make();
    var o = homeGateSetup({ air: fs.air });
    AC.wire(o.H);
    o.tick();
    o.H.clearLogs();
    o.gi.mConnectionLost = true;
    o.tick();
    o.tick();
    t.assert.strictEqual(journalHeaders(o).length, 1);
    t.assert.ok(/no sends in the 300 s before /.test(journalHeaders(o)[0].args.join(' ')));
    t.assert.strictEqual(journalFiles(fs).length, 0);
});

t.test('a throwing journal report never stops the connection hold', function () {
    var o = homeGateSetup();
    o.tick();
    o.S.core.packets.reportJournal = function () { throw new Error('boom'); };
    o.H.clearLogs();
    o.gi.mConnectionLost = true;
    o.tick();
    t.assert.deepStrictEqual(connLines(o), ['warn: connection lost: holding all modules and the queue']);
});
