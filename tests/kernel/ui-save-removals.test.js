'use strict';

// Dashboard Save over the real settings store and a host whose store merges
// like the client's: an emptied list, a shortened list and a deleted key must
// reach the store, and a write made while the window was open must survive.

var t = require('../runner');
var harness = require('../harness');
var hostStubs = require('../stubs/host');
var jq = require('../stubs/jq');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function setup(stored) {
    var hs = hostStubs.makeSettingsHost({ merge: true });
    var H = harness.boot({ sections: ['kernel'], realSettings: true, host: { settings: hs } });
    jq.install(H);
    hostStubs.installModal(H);
    for (var ns in stored) hs.settings['steward.' + ns] = plain(stored[ns]);
    return { H: H, hs: hs, S: H.Steward, ui: H.Steward.kernel.ui, h: H.Steward.kernel.ui.helpers };
}

function saved(s, ns) { return plain(s.hs.settings['steward.' + ns]); }

function savedLines(s) {
    return s.H.logs().filter(function (l) {
        return l.level === 'log' && l.category === 'ui' && l.args[0] === 'saved settings for';
    }).map(function (l) { return l.args[1]; });
}

t.test('clearing a stored array persists the empty array', function () {
    var s = setup({ ex: { kinds: { 55: { tasks: ['A', 'B'], events: true } } } });
    s.ui.openDashboard();
    s.ui.bufferedSettings('ex').kinds['55'].tasks = [];
    assert.strictEqual(s.ui.canSave(), true);
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { kinds: { 55: { tasks: [], events: true } } });
});

t.test('shortening a stored array persists the shorter array', function () {
    var s = setup({ ex: { list: ['A', 'B'] } });
    s.ui.openDashboard();
    s.ui.bufferedSettings('ex').list = ['A'];
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { list: ['A'] });
});

t.test('deleting a stored map key persists the deletion and counts as a change', function () {
    var s = setup({ ex: { kinds: { 55: { tasks: ['A'] }, 56: { tasks: ['B'] } } } });
    s.ui.openDashboard();
    assert.strictEqual(s.ui.screen.changes().count, 0);
    var buf = s.ui.bufferedSettings('ex');
    delete buf.kinds['55'];
    var ch = s.ui.screen.changes();
    assert.ok(ch.count > 0);
    assert.ok(ch.byNs.ex > 0);
    assert.strictEqual(s.ui.canSave(), true);
    assert.strictEqual(s.ui.screen.isChanged('ex', 'kinds.55'), true);
    assert.strictEqual(s.ui.screen.isChanged('ex', 'kinds'), true);
    assert.strictEqual(s.ui.screen.isChanged('ex', 'kinds.56'), false);
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { kinds: { 56: { tasks: ['B'] } } });
});

t.test('a namespace whose only edit is a removal is saved', function () {
    var s = setup({ ex: { a: 1, b: 2 } });
    s.ui.openDashboard();
    delete s.ui.bufferedSettings('ex').b;
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { a: 1 });
    assert.deepStrictEqual(savedLines(s), ['ex']);
});

t.test('a shown default the store never held is neither a removal nor written', function () {
    var s = setup({ ex: { a: 1 } });
    s.ui.openDashboard();
    s.ui.bufferedSettings('ex');
    s.ui.screen.baseline('ex', { extra: 1 });
    assert.strictEqual(s.ui.screen.changes().count, 0);
    assert.strictEqual(s.ui.canSave(), false);
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { a: 1 });
    assert.deepStrictEqual(savedLines(s), []);
});

t.test('a key added to the buffer and deleted again is no change', function () {
    var s = setup({ ex: { a: 1 } });
    s.ui.openDashboard();
    var buf = s.ui.bufferedSettings('ex');
    buf.fresh = { x: 1 };
    assert.ok(s.ui.screen.changes().count > 0);
    delete buf.fresh;
    assert.strictEqual(s.ui.screen.changes().count, 0);
    assert.strictEqual(s.ui.canSave(), false);
});

t.test('untouched stored keys survive Save', function () {
    var s = setup({ ex: { a: 1, deep: { x: 1, y: [1, 2] }, list: ['A', 'B'] } });
    s.ui.openDashboard();
    s.ui.bufferedSettings('ex').list = [];
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { a: 1, deep: { x: 1, y: [1, 2] }, list: [] });
});

t.test('a write to the namespace while the window is open survives Save', function () {
    var s = setup({ ex: { enabled: false, list: ['A'], other: 1 } });
    s.ui.openDashboard();
    var buf = s.ui.bufferedSettings('ex');
    buf.list = [];
    s.H.settings.write('ex', { enabled: true });
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { enabled: true, list: [], other: 1 });
});

t.test('a map replaced by a new object stores only the new entries', function () {
    var s = setup({ ex: { template: { entries: { a: 1 } } } });
    s.ui.openDashboard();
    s.h.set('ex', 'template', { entries: { b: 1 } });
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(saved(s, 'ex'), { template: { entries: { b: 1 } } });
});

t.test('Close without Save writes nothing', function () {
    var s = setup({ ex: { list: ['A'] } });
    s.ui.openDashboard();
    s.ui.bufferedSettings('ex').list = [];
    s.ui.closeDashboard(false);
    assert.deepStrictEqual(saved(s, 'ex'), { list: ['A'] });
    assert.strictEqual(s.hs.saves, 0);
});

t.test('the apply hook runs once per saved namespace', function () {
    var s = setup({ ex: { list: ['A'] }, other: { v: 1 } });
    var calls = [];
    s.S.kernel.lifecycle.applySettings.ex = function () { calls.push('ex'); };
    s.S.kernel.lifecycle.applySettings.other = function () { calls.push('other'); };
    s.ui.openDashboard();
    s.ui.bufferedSettings('ex').list = [];
    s.ui.bufferedSettings('other');
    s.ui.closeDashboard(true);
    assert.deepStrictEqual(calls, ['ex']);
});
