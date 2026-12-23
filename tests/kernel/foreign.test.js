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
    Scope = env.S.ForeignHold;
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
    var s = e.F.check().autoTSO;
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
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Loaded);
    assert.strictEqual(e.F.check().autoTSO.version, '2.0.3');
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
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Loaded);
});

t.test('foreign: aStatus menu item alone is Loaded', function () {
    var e = setup();
    e.H.ctx.window = statusMenu('no time here').window;
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Loaded);
});

t.test('foreign: fresh aQueue.last is Running and held', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 - 5000 };
    e.H.ctx.aSession = { isOn: { Adventure: true, Mail: false, Buildings: true } };
    var s = e.F.check().autoTSO;
    assert.strictEqual(s.state, e.S.ForeignState.Running);
    assert.strictEqual(s.features.join(','), 'Adventure,Buildings');
    assert.strictEqual(e.F.held(), e.F.HELD);
    assert.strictEqual(e.F.HELD, 'held while another script runs');
    assert.strictEqual(e.F.statusText(), 'autoTSO running: map starts and building held');
    assert.strictEqual(e.F.describe(), 'autoTSO v? running, last action 5 s ago');
});

t.test('foreign: aQueue.last far in the future is ignored', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 + 120000 };
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Loaded);
});

t.test('foreign: fresh aStatus label time is Running', function () {
    var e = setup();
    e.H.ctx.window = statusMenu(clock(T0 - 3000) + '[Auto] idle...').window;
    var s = e.F.check().autoTSO;
    assert.strictEqual(s.state, e.S.ForeignState.Running);
    assert.strictEqual(s.lastActiveAt, T0 - 3000);
});

t.test('foreign: aStatus label just before midnight read after it wraps to yesterday', function () {
    var e = setup();
    var mid = new Date(2026, 11, 10, 0, 0, 0).getTime();
    e.T = mid + 20000;                         // 00:00:20
    e.H.ctx.window = statusMenu(clock(mid - 10000) + '[Auto] idle...').window; // 23:59:50
    var s = e.F.check().autoTSO;
    assert.strictEqual(s.lastActiveAt, mid - 10000);
    assert.strictEqual(s.state, e.S.ForeignState.Running);
});

t.test('foreign: stale aQueue.last is Loaded', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 - 121000 };
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Loaded);
    assert.strictEqual(e.F.held(), null);
});

t.test('foreign: a throwing aQueue.last keeps Running until it ages out', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 };
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Running);
    var q = { queue: [] };
    Object.defineProperty(q, 'last', { get: function () { throw new Error('bridge'); } });
    e.H.ctx.aQueue = q;
    e.T = T0 + 60000;
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Running);
    e.T = T0 + 120000;
    assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Loaded);
});

t.test('foreign: held() follows the override and the state', function () {
    var e = setup();
    assert.strictEqual(e.F.held(), null);
    e.H.ctx.aQueue = { queue: [], last: T0 };
    e.T = T0 + 20000;
    assert.strictEqual(e.F.held(), e.F.HELD);
    e.H.settings.write(e.F.NS, { allowAutoTSO: true });
    assert.strictEqual(e.F.allowed('autoTSO'), true);
    assert.strictEqual(e.F.held(), null);
    assert.strictEqual(e.F.statusText(), 'autoTSO running (allowed in Settings)');
    e.H.settings.write(e.F.NS, { allowAutoTSO: false });
    assert.strictEqual(e.F.held(), e.F.HELD);
});

t.test('foreign: a running autoTSO holds quests until Settings allows it', function () {
    var e = setup();
    e.H.ctx.aQueue = { queue: [], last: T0 };
    assert.strictEqual(e.F.held(Scope.Quests), e.F.HELD);
    assert.strictEqual(e.F.heldBy(Scope.Quests), 'autoTSO');
    e.H.settings.write(e.F.NS, { allowAutoTSO: true });
    assert.strictEqual(e.F.held(Scope.Quests), null);
});

t.test('foreign: allowed() is false when settings throw', function () {
    var e = setup();
    e.S.kernel.settings.merged = function () { throw new Error('x'); };
    assert.strictEqual(e.F.allowed('autoTSO'), false);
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
        'map starts, building, deposit removal and quests held');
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
    assert.strictEqual(e.F.current().autoTSO.checkedAt, T0);
    assert.strictEqual(e.lines().filter(function (l) { return l.level === 'warn'; }).length, 1);
});

// ---- drunkenMiner -----------------------------------------------------------

var Scope = null;

// The runtime shape drunkenMiner publishes at apiVersion 2, with nothing busy.
function dmIdle() {
    return {
        apiVersion: 2,
        runs: { build: { active: false, grids: [] }, upgrade: { active: false, grids: [] } },
        sender: { items: [] },
        stopWatch: {},
        receipts: { build: {}, upgrade: {} }
    };
}

function withDM(e, rt) {
    e.H.ctx.window = { TSO_DrunkenMiner: rt };
    return rt;
}

function dmLines(e) {
    return e.lines().filter(function (l) { return /drunkenMiner/.test(String(l.args[0])); });
}

t.test('foreign DM: no window and a window without the property are Absent', function () {
    var e = setup();
    var DM = function () { return e.F.check().drunkenMiner; };
    assert.strictEqual(DM().state, e.S.ForeignState.Absent);
    e.H.ctx.window = {};
    assert.strictEqual(DM().state, e.S.ForeignState.Absent);
    assert.strictEqual(e.F.describe('drunkenMiner'), 'not detected');
    assert.strictEqual(e.F.describe(), 'not detected');
    assert.strictEqual(e.F.held(Scope.Building), null);
    assert.strictEqual(e.F.held(), null);
    assert.strictEqual(dmLines(e).length, 0);
});

t.test('foreign DM: present and idle is Loaded, logs once and holds nothing', function () {
    var e = setup();
    withDM(e, dmIdle());
    assert.strictEqual(e.F.check().drunkenMiner.state, e.S.ForeignState.Loaded);
    e.F.check();
    var l = dmLines(e);
    assert.strictEqual(l.length, 1);
    assert.strictEqual(l[0].level, 'log');
    assert.strictEqual(l[0].args[0], 'drunkenMiner loaded, idle');
    var scopes = [Scope.MapStart, Scope.Building, Scope.DepositRemoval, Scope.Production, true, undefined];
    for (var i = 0; i < scopes.length; i++) assert.strictEqual(e.F.held(scopes[i]), null);
    assert.deepStrictEqual(plain(e.F.busyGrids()), []);
    assert.strictEqual(e.F.statusText(), '');
});

function plain(v) { return JSON.parse(JSON.stringify(v)); }

var BUSY = [
    ['runs.build.active', function (r) { r.runs.build = { active: true, grids: [11] }; }, 11],
    ['runs.upgrade.active', function (r) { r.runs.upgrade = { active: true, grids: [12] }; }, 12],
    ['sender.items', function (r) { r.sender.items = [{ grid: 13 }]; }, 13],
    ['stopWatch keys', function (r) { r.stopWatch = { k1: { grid: 14 } }; }, 14],
    ['receipts.build keys', function (r) { r.receipts.build = { 15: true }; }, 15],
    ['receipts.upgrade keys', function (r) { r.receipts.upgrade = { 16: true }; }, 16]
];

BUSY.forEach(function (row) {
    t.test('foreign DM: busy by ' + row[0] + ' alone is Running and holds building and production', function () {
        var e = setup();
        var rt = withDM(e, dmIdle());
        row[1](rt);
        assert.strictEqual(e.F.check().drunkenMiner.state, e.S.ForeignState.Running);
        assert.strictEqual(e.F.check().autoTSO.state, e.S.ForeignState.Absent);
        assert.strictEqual(e.F.held(Scope.Building), e.F.HELD);
        assert.strictEqual(e.F.held(Scope.Production), e.F.HELD);
        assert.strictEqual(e.F.heldBy(Scope.Building), 'drunkenMiner');
        assert.strictEqual(e.F.heldBy(Scope.Production), 'drunkenMiner');
        assert.strictEqual(e.F.held(Scope.MapStart), null);
        assert.strictEqual(e.F.held(Scope.DepositRemoval), null);
        assert.deepStrictEqual(plain(e.F.busyGrids()), [row[2]]);
    });
});

t.test('foreign DM: grids are deduplicated across signs and bad grids are dropped', function () {
    var e = setup();
    var rt = withDM(e, dmIdle());
    rt.runs.build = { active: true, grids: [7, '8'] };
    rt.sender.items = [{ grid: 7 }, { grid: null }, { grid: '' }, { grid: true }, { grid: 9 }];
    e.F.check();
    assert.deepStrictEqual(plain(e.F.busyGrids()), [7, 8, 9]);
});

function dmMalformed(name, mutate, absent) {
    t.test('foreign DM: malformed ' + name + ' never throws and is not busy', function () {
        var e = setup();
        var rt = dmIdle();
        var root = mutate(rt);
        if (root === undefined) root = rt;
        withDM(e, root);
        var s = null;
        assert.doesNotThrow(function () { s = e.F.check().drunkenMiner; });
        assert.notStrictEqual(s.state, e.S.ForeignState.Running);
        assert.strictEqual(s.state, absent ? e.S.ForeignState.Absent : e.S.ForeignState.Loaded);
        assert.strictEqual(e.F.held(Scope.Building), null);
        assert.deepStrictEqual(plain(e.F.busyGrids()), []);
    });
}

dmMalformed('apiVersion 1', function (r) { r.apiVersion = 1; }, true);
dmMalformed('apiVersion 3', function (r) { r.apiVersion = 3; }, true);
dmMalformed('apiVersion string', function (r) { r.apiVersion = '2'; }, true);
dmMalformed('runtime null', function () { return null; }, true);
dmMalformed('runtime number', function () { return 5; }, true);
dmMalformed('runtime string', function () { return 'x'; }, true);
dmMalformed('runtime array', function () { return []; }, true);
dmMalformed('runs number', function (r) { r.runs = 5; }, false);
dmMalformed('runs.build null', function (r) { r.runs.build = null; }, false);
dmMalformed('sender.items object', function (r) { r.sender.items = { length: 3 }; }, false);
dmMalformed('receipts.build number', function (r) { r.receipts.build = 4; }, false);
dmMalformed('stopWatch array', function (r) { r.stopWatch = [1, 2]; }, false);
dmMalformed('throwing getter', function (r) {
    Object.defineProperty(r, 'runs', { get: function () { throw new Error('bridge'); } });
}, false);

t.test('foreign DM: a busy drunkenMiner does not hold quests', function () {
    var e = setup();
    withDM(e, dmIdle()).sender.items = [{ grid: 1 }];
    assert.strictEqual(e.F.check().drunkenMiner.state, e.S.ForeignState.Running);
    assert.strictEqual(e.F.held(Scope.Quests), null);
});

t.test('foreign DM: a throwing window getter is Absent without throwing', function () {
    var e = setup();
    var w = {};
    Object.defineProperty(w, 'TSO_DrunkenMiner', { get: function () { throw new Error('x'); } });
    e.H.ctx.window = w;
    assert.strictEqual(e.F.check().drunkenMiner.state, e.S.ForeignState.Absent);
});

t.test('foreign DM: Settings override opens its holds and keeps autoTSO\'s', function () {
    var e = setup();
    var rt = withDM(e, dmIdle());
    rt.sender.items = [{ grid: 5 }];
    e.H.ctx.aQueue = { queue: [], last: T0 };
    e.F.check();
    assert.strictEqual(e.F.held(Scope.Building), e.F.HELD);
    assert.strictEqual(e.F.heldBy(Scope.Production), 'drunkenMiner');
    assert.deepStrictEqual(plain(e.F.busyGrids()), [5]);

    e.H.settings.write(e.F.NS, { allowDrunkenMiner: true });
    assert.strictEqual(e.F.allowed('drunkenMiner'), true);
    assert.strictEqual(e.F.allowed('autoTSO'), false);
    assert.strictEqual(e.F.held(Scope.Production), null);
    assert.deepStrictEqual(plain(e.F.busyGrids()), []);
    assert.strictEqual(e.F.held(Scope.Building), e.F.HELD);
    assert.strictEqual(e.F.heldBy(Scope.Building), 'autoTSO');
    assert.strictEqual(e.F.heldBy(Scope.MapStart), 'autoTSO');

    e.H.settings.write(e.F.NS, { allowDrunkenMiner: false, allowAutoTSO: true });
    assert.strictEqual(e.F.held(Scope.Production), e.F.HELD);
    assert.strictEqual(e.F.heldBy(Scope.Production), 'drunkenMiner');
    assert.strictEqual(e.F.held(Scope.Building), e.F.HELD);
    assert.strictEqual(e.F.held(Scope.MapStart), null);
});

t.test('foreign DM: scope true or undefined is held by either script, both listed', function () {
    var e = setup();
    withDM(e, dmIdle()).sender.items = [{ grid: 1 }];
    assert.strictEqual(e.F.held(true), e.F.HELD);
    assert.strictEqual(e.F.held(undefined), e.F.HELD);
    assert.strictEqual(e.F.heldBy(), 'drunkenMiner');
    e.H.ctx.aQueue = { queue: [], last: T0 };
    e.F.check();
    assert.strictEqual(e.F.heldBy(), 'autoTSO');
    var text = e.F.statusText();
    assert.ok(/autoTSO running/.test(text) && /drunkenMiner busy/.test(text), text);
    var d = e.F.describe();
    assert.ok(/autoTSO/.test(d) && /drunkenMiner busy \(1 queued send\)/.test(d), d);
});

t.test('foreign DM: announce one WARN on busy, no alert, one line on idle and on removal', function () {
    var e = setup();
    var rt = withDM(e, dmIdle());
    e.F.check();
    assert.strictEqual(dmLines(e).length, 1);

    rt.sender.items = [{ grid: 3 }];
    e.F.check();
    var w = dmLines(e).filter(function (l) { return l.level === 'warn'; });
    assert.strictEqual(w.length, 1);
    assert.ok(/^drunkenMiner detected: busy \(1 queued send\); /.test(w[0].args[0]), w[0].args[0]);
    assert.strictEqual(e.alerts.length, 0);

    rt.stopWatch = { a: { grid: 4 } };
    e.F.check();
    assert.strictEqual(dmLines(e).length, 2);

    rt.sender.items = [];
    rt.stopWatch = {};
    e.F.check();
    var l = dmLines(e);
    assert.strictEqual(l.length, 3);
    assert.strictEqual(l[2].args[0], 'drunkenMiner no longer busy; holds lifted');
    e.F.check();
    assert.strictEqual(dmLines(e).length, 3);

    delete e.H.ctx.window;
    e.F.check();
    l = dmLines(e);
    assert.strictEqual(l.length, 4);
    assert.strictEqual(l[3].args[0], 'drunkenMiner no longer detected');
    assert.strictEqual(e.alerts.length, 0);
});

t.test('foreign DM: a check writes nothing into the runtime', function () {
    var e = setup();
    var rt = withDM(e, dmIdle());
    rt.runs.build = { active: true, grids: [2] };
    rt.sender.items = [{ grid: 3 }];
    rt.receipts.upgrade = { 4: true };
    var before = JSON.stringify(rt);
    e.F.check();
    e.F.held(Scope.Building);
    e.F.busyGrids();
    assert.strictEqual(JSON.stringify(rt), before);
});
