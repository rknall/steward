'use strict';

// The background check of the updater: when it is due, how failures stretch
// the wait, that one tick starts one request, when the bar entry shows and
// that automatic checks stay quiet.

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var netStub = require('../stubs/net');

var assert = t.assert;

var HEX = 'cd12ab34cd12ab34cd12ab34cd12ab34cd12ab34cd12ab34cd12ab34cd12ab34';
var PREFIX = 'https://github.com/rknall/steward/releases/download/';
var T0 = Date.UTC(2026, 5, 1, 10, 0, 0);
var HOUR = 3600000;

// opts: { config: { ... }, state: { ... } } written before the first refresh.
function setup(running, opts) {
    opts = opts || {};
    var fs = airfs.make();
    var net = netStub.make(fs);
    var H = harness.boot({ host: { air: fs.air } });
    H.host.$.ajax = net.ajax;
    var S = H.Steward;
    var U = S.modules.updater;
    S.kernel.VERSION = running;
    var clock = { ms: T0 };
    U.now = function () { return clock.ms; };
    var ctl = { edits: false, depth: 0, runner: null };
    var notes = [];
    var bar = [];
    S.kernel.ui.hasOpenEdits = function () { return ctl.edits; };
    S.kernel.ui.notify = function (text) { notes.push(text); };
    S.kernel.ui.showBarMenu = function (id, on) { bar.push({ id: id, on: on }); };
    S.kernel.queue.depth = function () { return ctl.depth; };
    S.kernel.queue.runningModule = function () { return ctl.runner; };
    if (opts.config) S.kernel.settings.write('updater', opts.config);
    if (opts.state) S.kernel.settings.write('updaterState', opts.state);
    return { H: H, S: S, U: U, net: net, clock: clock, ctl: ctl, notes: notes, bar: bar,
             sched: U.check.schedule, state: function () { return U.state(); } };
}

function gh(tag, over) {
    var r = {
        tag_name: tag, name: 'Steward ' + tag, draft: false, prerelease: false,
        published_at: '2026-05-01T00:00:00Z', body: '',
        assets: [{
            name: 'user_steward.js', size: 1000, digest: 'sha256:' + HEX,
            browser_download_url: PREFIX + tag + '/user_steward.js'
        }]
    };
    for (var k in over) if (over.hasOwnProperty(k)) r[k] = over[k];
    return r;
}

// Runs one background check that fails with `status` and moves the clock to
// the due time first; returns the wait the next check got.
function failOnce(s, status) {
    s.sched.refresh();
    s.clock.ms = s.sched.nextDue();
    assert.ok(s.sched.isReady());
    s.sched.plan();
    s.net.failJson(s.net.requests.length - 1, status, 'error');
    return s.sched.nextDue() - s.clock.ms;
}

// ---- due time --------------------------------------------------------------

t.test('nothing is ready before the first refresh', function () {
    var s = setup('0.11.0');
    assert.strictEqual(s.sched.isReady(), false);
    assert.strictEqual(s.sched.nextDue(), null);
});

t.test('the next check is due six hours after the last one', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 } });
    s.sched.refresh();
    assert.strictEqual(s.sched.nextDue(), T0 + 6 * HOUR);
    s.clock.ms = T0 + 6 * HOUR - 1;
    assert.strictEqual(s.sched.isReady(), false);
    s.clock.ms = T0 + 6 * HOUR;
    assert.strictEqual(s.sched.isReady(), true);
});

t.test('checkEveryHours sets the wait and is clamped to 1 .. 24 hours', function () {
    var cases = [[1, 1], [24, 24], [0, 1], [99, 24], ['x', 6], [2.5, 6]];
    cases.forEach(function (c) {
        var s = setup('0.11.0', { config: { checkEveryHours: c[0] }, state: { lastCheck: T0 } });
        s.sched.refresh();
        assert.strictEqual(s.sched.nextDue(), T0 + c[1] * HOUR, 'hours ' + c[0]);
    });
});

t.test('checkRegularly off is never ready and has no due time', function () {
    var s = setup('0.11.0', { config: { checkRegularly: false }, state: { lastCheck: T0 - 100 * HOUR } });
    s.sched.refresh();
    assert.strictEqual(s.sched.nextDue(), null);
    assert.strictEqual(s.sched.isReady(), false);
});

t.test('a refresh after a Save picks up a changed setting', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 } });
    s.sched.refresh();
    s.S.kernel.settings.write('updater', { checkEveryHours: 2 });
    s.sched.refresh();
    assert.strictEqual(s.sched.nextDue(), T0 + 2 * HOUR);
});

t.test('a clock stepped back does not push the check far ahead', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 + 10 * HOUR } });
    s.sched.refresh();
    assert.strictEqual(s.sched.nextDue(), T0 + 6 * HOUR);
});

// ---- plan ------------------------------------------------------------------

t.test('plan starts exactly one request and is not ready again at once', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 - 7 * HOUR } });
    s.sched.refresh();
    assert.strictEqual(s.sched.isReady(), true);
    s.sched.plan();
    assert.strictEqual(s.net.requests.length, 1);
    assert.strictEqual(s.sched.isReady(), false);
    s.sched.plan();
    assert.strictEqual(s.net.requests.length, 1);
    s.net.respondJson(0, [gh('v0.11.0')]);
    assert.strictEqual(s.state().lastCheck, T0);
    assert.strictEqual(s.sched.nextDue(), T0 + 6 * HOUR);
});

t.test('not ready while a check runs or an install is busy', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 - 7 * HOUR } });
    s.sched.refresh();
    s.U.install.busy = function () { return true; };
    assert.strictEqual(s.sched.isReady(), false);
    s.U.install.busy = function () { return false; };
    assert.strictEqual(s.sched.isReady(), true);
    s.U.check.run({ manual: true });
    assert.strictEqual(s.sched.isReady(), false);
});

t.test('a failed plan check never leaves the due time in the past', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 - 7 * HOUR } });
    s.sched.refresh();
    s.sched.plan();
    assert.ok(s.sched.nextDue() > T0);
});

// ---- backoff ---------------------------------------------------------------

t.test('failures double the wait up to 24 hours', function () {
    var s = setup('0.11.0');
    assert.strictEqual(failOnce(s, 0), 6 * HOUR);
    assert.strictEqual(failOnce(s, 0), 12 * HOUR);
    assert.strictEqual(failOnce(s, 0), 24 * HOUR);
    assert.strictEqual(failOnce(s, 0), 24 * HOUR);
    assert.strictEqual(s.state().failures, 4);
});

t.test('a rate limit waits one step longer', function () {
    var s = setup('0.11.0');
    assert.strictEqual(failOnce(s, 403), 12 * HOUR);
    assert.strictEqual(s.state().lastFailure, s.S.UpdateFailure.RateLimited);
});

t.test('a success resets the failures', function () {
    var s = setup('0.11.0');
    failOnce(s, 0);
    failOnce(s, 0);
    s.sched.refresh();
    s.clock.ms = s.sched.nextDue();
    s.sched.plan();
    s.net.respondJson(s.net.requests.length - 1, [gh('v0.11.0')]);
    assert.strictEqual(s.state().failures, 0);
    assert.strictEqual(s.state().lastFailure, null);
    assert.strictEqual(s.sched.nextDue() - s.clock.ms, 6 * HOUR);
});

t.test('hand-edited failure state counts as none', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0, failures: 'x', lastFailure: 'nope' } });
    s.sched.refresh();
    assert.strictEqual(s.sched.nextDue(), T0 + 6 * HOUR);
});

// ---- quiet automatic checks -----------------------------------------------

t.test('an automatic check that finds a newer version posts no notice', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 - 7 * HOUR } });
    s.sched.refresh();
    s.sched.plan();
    s.net.respondJson(0, [gh('v0.12.0')]);
    assert.strictEqual(s.notes.length, 0);
    assert.strictEqual(s.U.check.status().state, s.S.UpdateState.Available);
});

t.test('an automatic failure writes only debug lines', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 - 7 * HOUR } });
    s.sched.refresh();
    s.H.clearLogs();
    s.sched.plan();
    s.net.failJson(0, 0, 'timeout');
    var lines = s.H.logs().filter(function (l) { return l.category === 'updater'; });
    assert.strictEqual(lines.filter(function (l) { return l.level === 'warn'; }).length, 0);
    ['log', 'warn', 'error'].forEach(function (level) {
        assert.strictEqual(lines.filter(function (l) { return l.level === level; }).length, 0, level);
    });
    assert.ok(lines.filter(function (l) { return l.level === 'debug'; }).length >= 1);
});

t.test('a manual failure keeps its warning', function () {
    var s = setup('0.11.0');
    s.H.clearLogs();
    s.U.check.run({ manual: true });
    s.net.failJson(0, 0, 'timeout');
    var warns = s.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'updater'; });
    assert.ok(warns.length >= 1);
});

t.test('net.getJson warns on failure unless quiet', function () {
    var s = setup('0.11.0');
    var url = s.U.REPO.apiPrefix + 'x';
    function warns() {
        return s.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'updater'; }).length;
    }
    s.H.clearLogs();
    s.U.net.getJson(url, function () {}, { quiet: true });
    s.net.failJson(0, 0, 'timeout');
    assert.strictEqual(warns(), 0);
    s.U.net.getJson(url, function () {});
    s.net.failJson(1, 0, 'timeout');
    assert.strictEqual(warns(), 1);
});

t.test('a quiet getJson failure adds one debug line and no log line', function () {
    var s = setup('0.11.0');
    s.H.clearLogs();
    s.U.net.getJson(s.U.REPO.apiPrefix + 'x', function () {}, { quiet: true });
    s.net.failJson(0, 0, 'timeout');
    var lines = s.H.logs().filter(function (l) { return l.category === 'updater'; });
    assert.strictEqual(lines.filter(function (l) { return l.level === 'debug'; }).length, 1);
    assert.strictEqual(lines.filter(function (l) { return l.level === 'log'; }).length, 0);
});

t.test('a stored lastCheck of NaN or Infinity is due at once and reads as never checked', function () {
    [NaN, Infinity].forEach(function (bad) {
        var s = setup('0.11.0', { state: { lastCheck: bad } });
        s.sched.refresh();
        assert.ok(s.sched.nextDue() <= s.clock.ms);
        assert.strictEqual(s.U.check.status().checkedAt, null);
    });
});

t.test('a quiet check whose reply is not a list fails without a warning', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 - 7 * HOUR } });
    s.sched.refresh();
    s.H.clearLogs();
    s.sched.plan();
    s.net.respondJson(0, {});
    var warns = s.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'updater'; });
    assert.strictEqual(warns.length, 0);
    var st = s.U.check.status();
    assert.strictEqual(st.state, s.S.UpdateState.Failed);
    assert.strictEqual(st.failure, s.S.UpdateFailure.BadResponse);
});

// ---- bar entry -------------------------------------------------------------

function visible(running, latest, config) {
    var s = setup(running, { config: config, state: latest === null ? {} : { latest: latest } });
    return s.sched.visible();
}

t.test('visible is true only for a stored latest newer than the running bundle', function () {
    assert.strictEqual(visible('0.11.0', '0.12.0'), true);
    assert.strictEqual(visible('0.11.0', '0.11.0'), false);
    assert.strictEqual(visible('0.12.0', '0.11.0'), false);
    assert.strictEqual(visible('0.11.0', null), false);
    assert.strictEqual(visible('0.11.0', 'garbage'), false);
});

t.test('visible is false for a 0.0.0 build and a dev build on the tag', function () {
    assert.strictEqual(visible('0.0.0', '0.12.0'), false);
    assert.strictEqual(visible('0.12.0-3-gabc1234', '0.12.0'), false);
});

t.test('a prerelease entry needs test releases on', function () {
    assert.strictEqual(visible('0.11.0', '0.12.0-rc.1'), false);
    assert.strictEqual(visible('0.11.0', '0.12.0-rc.1', { showPrereleases: true }), true);
});

t.test('the entry goes once the stored latest is the running version', function () {
    var s = setup('0.11.0', { state: { latest: '0.12.0' } });
    assert.strictEqual(s.sched.visible(), true);
    s.S.kernel.VERSION = '0.12.0';
    assert.strictEqual(s.sched.visible(), false);
});

t.test('refresh shows or hides the bar entry', function () {
    var s = setup('0.11.0', { state: { latest: '0.12.0' } });
    s.sched.refresh();
    assert.deepStrictEqual(s.bar[s.bar.length - 1], { id: 'updater', on: true });
    s.S.kernel.VERSION = '0.12.0';
    s.sched.refresh();
    assert.deepStrictEqual(s.bar[s.bar.length - 1], { id: 'updater', on: false });
});

t.test('a check that finds a newer version shows the entry', function () {
    var s = setup('0.11.0', { state: { lastCheck: T0 - 7 * HOUR } });
    s.sched.refresh();
    s.sched.plan();
    s.net.respondJson(0, [gh('v0.12.0')]);
    assert.deepStrictEqual(s.bar[s.bar.length - 1], { id: 'updater', on: true });
});
