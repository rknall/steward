'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

var T0 = new Date(2026, 11, 9, 12, 0, 0).getTime();

function setup() {
    var env = { T: T0, alerts: [] };
    env.H = harness.boot({
        sections: ['kernel'],
        now: function () { return env.T; },
        host: { showGameAlert: function (msg) { env.alerts.push(msg); } }
    });
    env.S = env.H.Steward;
    env.F = env.S.kernel.foreign;
    env.lines = function (category) {
        return env.H.logs().filter(function (l) { return l.category === (category || 'foreign'); });
    };
    return env;
}

function statusMenu(label) {
    var item = { label: label };
    return {
        item: item,
        window: {
            nativeWindow: {
                menu: {
                    getItemByName: function (name) { return name === 'aStatus' ? item : null; }
                }
            }
        }
    };
}

function clock(ms) {
    var d = new Date(ms);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return '[' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + ']';
}

t.test('foreign: no globals is Absent and not held', function () {
    var e = setup();
    var s = e.F.check();
    assert.strictEqual(s.state, e.S.ForeignState.Absent);
    assert.strictEqual(s.lastActiveAt, null);
    assert.strictEqual(e.F.held(), null);
    assert.strictEqual(e.F.statusText(), '');
    assert.strictEqual(e.F.describe(), 'not detected');
    assert.strictEqual(e.lines().length, 0);
});

t.test('foreign: aQueue with last null is Loaded and logs once', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: null };
    e.H.ctx.auto = { version: '2.0.3' };
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Loaded);
    assert.strictEqual(e.F.check().version, '2.0.3');
    var l = e.lines();
    assert.strictEqual(l.length, 1);
    assert.strictEqual(l[0].level, 'log');
    assert.strictEqual(l[0].args[0], 'autoTSO v2.0.3 loaded, not running yet');
    assert.strictEqual(e.F.held(), null);
    assert.strictEqual(e.F.describe(), 'autoTSO v2.0.3 loaded, not running');
});

t.test('foreign: game.auto alone is Loaded', function () {
    var e = setup();
    e.H.host.game.auto = {};
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Loaded);
});

t.test('foreign: aStatus menu item alone is Loaded', function () {
    var e = setup();
    e.H.ctx.window = statusMenu('no time here').window;
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Loaded);
});

t.test('foreign: fresh aQueue.last is Running and held', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 - 5000 };
    e.H.ctx.aSession = { isOn: { Adventure: true, Mail: false, Buildings: true } };
    var s = e.F.check();
    assert.strictEqual(s.state, e.S.ForeignState.Running);
    assert.strictEqual(s.features.join(','), 'Adventure,Buildings');
    assert.strictEqual(e.F.held(), e.F.HELD);
    assert.strictEqual(e.F.HELD, 'held while autoTSO runs');
    assert.strictEqual(e.F.statusText(), 'autoTSO running: map starts and building held');
    assert.strictEqual(e.F.describe(), 'autoTSO v? running, last action 5 s ago');
});

t.test('foreign: aQueue.last far in the future is ignored', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 + 120000 };
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Loaded);
});

t.test('foreign: fresh aStatus label time is Running', function () {
    var e = setup();
    e.H.ctx.window = statusMenu(clock(T0 - 3000) + '[Auto] idle...').window;
    var s = e.F.check();
    assert.strictEqual(s.state, e.S.ForeignState.Running);
    assert.strictEqual(s.lastActiveAt, T0 - 3000);
});

t.test('foreign: aStatus label just before midnight read after it wraps to yesterday', function () {
    var e = setup();
    var mid = new Date(2026, 11, 10, 0, 0, 0).getTime();
    e.T = mid + 20000;                         // 00:00:20
    e.H.ctx.window = statusMenu(clock(mid - 10000) + '[Auto] idle...').window; // 23:59:50
    var s = e.F.check();
    assert.strictEqual(s.lastActiveAt, mid - 10000);
    assert.strictEqual(s.state, e.S.ForeignState.Running);
});

t.test('foreign: stale aQueue.last is Loaded', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 - 121000 };
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Loaded);
    assert.strictEqual(e.F.held(), null);
});

t.test('foreign: a throwing aQueue.last keeps Running until it ages out', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 };
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Running);
    var q = { queue: [] };
    Object.defineProperty(q, 'last', { get: function () { throw new Error('bridge'); } });
    e.H.ctx.aQueue = q;
    e.T = T0 + 60000;
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Running);
    e.T = T0 + 120000;
    assert.strictEqual(e.F.check().state, e.S.ForeignState.Loaded);
});

t.test('foreign: held() follows the override and the state', function () {
    var e = setup();
    assert.strictEqual(e.F.held(), null);
    e.H.ctx.aQueue = { queue: [], last: T0 };
    e.T = T0 + 20000;
    assert.strictEqual(e.F.held(), e.F.HELD);
    e.H.settings.write(e.F.NS, { allowAutoTSO: true });
    assert.strictEqual(e.F.allowed(), true);
    assert.strictEqual(e.F.held(), null);
    assert.strictEqual(e.F.statusText(), 'autoTSO running (allowed in Settings)');
    e.H.settings.write(e.F.NS, { allowAutoTSO: false });
    assert.strictEqual(e.F.held(), e.F.HELD);
});

t.test('foreign: allowed() is false when settings throw', function () {
    var e = setup();
    e.S.kernel.settings.merged = function () { throw new Error('x'); };
    assert.strictEqual(e.F.allowed(), false);
});

t.test('foreign: WARN and one alert on Running, no repeat, one line on clear', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 };
    e.H.ctx.auto = { version: '2.0.3' };
    e.H.ctx.aSession = { isOn: { Deposits: true } };
    e.F.check();
    var w = e.lines().filter(function (l) { return l.level === 'warn'; });
    assert.strictEqual(w.length, 1);
    assert.strictEqual(w[0].args[0], 'autoTSO detected: running v2.0.3, features Deposits; ' +
        'map starts, building and deposit removal held');
    assert.strictEqual(e.alerts.length, 1);
    assert.ok(/^Steward: autoTSO is running in this client: map starts/.test(e.alerts[0]));

    e.T = T0 + 30000;
    e.F.check();
    assert.strictEqual(e.lines().length, 1);
    assert.strictEqual(e.alerts.length, 1);

    e.T = T0 + 130000;
    e.F.check();
    var l = e.lines();
    assert.strictEqual(l.length, 2);
    assert.strictEqual(l[1].level, 'log');
    assert.strictEqual(l[1].args[0], 'autoTSO no longer running (last action 130 s ago); holds lifted');
    assert.strictEqual(e.alerts.length, 1);
});

t.test('foreign: the Running alert names the override when it is on', function () {
    var e = setup();
    e.H.settings.write('foreign', { allowAutoTSO: true });
    e.H.ctx.aQueue = { queue: [], last: T0 };
    e.F.check();
    var w = e.lines().filter(function (l) { return l.level === 'warn'; });
    assert.ok(/allowed by Settings > General$/.test(w[0].args[0]));
    assert.strictEqual(e.alerts[0],
        'Steward: autoTSO is running in this client; both are allowed in Settings > General.');
});

t.test('foreign: current() reuses a check younger than FOREIGN_RECHECK_MS', function () {
    var e = setup();
    var reads = 0;
    var q = { queue: [] };
    Object.defineProperty(q, 'last', { get: function () { reads++; return null; } });
    e.H.ctx.aQueue = q;
    e.F.current();
    assert.strictEqual(reads, 1);
    e.T = T0 + e.S.kernel.TIMEOUTS.FOREIGN_RECHECK_MS - 1;
    e.F.current();
    e.F.held();
    e.F.statusText();
    assert.strictEqual(reads, 1);
    e.T = T0 + e.S.kernel.TIMEOUTS.FOREIGN_RECHECK_MS;
    e.F.current();
    assert.strictEqual(reads, 2);
});

t.test('foreign: lifecycle boot checks once', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 };
    e.S.kernel.lifecycle.boot();
    assert.strictEqual(e.F.current().checkedAt, T0);
    assert.strictEqual(e.lines().filter(function (l) { return l.level === 'warn'; }).length, 1);
});
