'use strict';

// The run's generals: one list in run.json (key, name, home grid) instead of
// three maps. Covers loading the old file shape, the load-time repair of the
// list, the migration of a run kept in memory across a script reload, and the
// accessors.

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var RUN_FILE = W.RUN_FILE;
var plain = W.plain;
var world = W.world;
var startRun = W.startRun;

function attackWorld() {
    var g1 = AC.general({ uid: '1.1', name: 'Anna', grid: 10, army: { Rifle: 5 } });
    var g2 = AC.general({ uid: '1.2', name: 'Bert', grid: 20, army: { Rifle: 3 } });
    var w = world({ generals: [g1, g2] });
    W.writeJson(w.fs, 'C:/b/w1.txt', {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' }
    });
    return w;
}

// A saved run, its file edited by fn, loaded into a fresh world.
function loadEdited(fn) {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt']);
    w.st.save();
    var data = JSON.parse(w.fs.disk[RUN_FILE]);
    fn(data.run);
    w.fs.disk[RUN_FILE] = JSON.stringify(data);
    var w2 = world({ fs: w.fs });
    w2.st.load();
    return w2;
}

function hasLegacy(r) {
    return Object.prototype.hasOwnProperty.call(r, 'loadoutKeys') ||
        Object.prototype.hasOwnProperty.call(r, 'loadoutNames') ||
        Object.prototype.hasOwnProperty.call(r, 'homeGrids');
}

t.test('an old-shape file is converted to the generals list and saved without the maps', function () {
    var w2 = loadEdited(function (run) {
        delete run.generals;
        run.loadoutKeys = { '1.1': true, '1.2': true, '1.3': 'x' };
        run.loadoutNames = { '1.1': 'Anna', '1.2': 5, '1.9': 'Zed' };
        run.homeGrids = { '1.1': 10, '1.2': 0, '1.9': 30 };
    });
    var r = w2.st.run();
    assert.strictEqual(r.status, w2.S.RunStatus.Running);
    assert.deepStrictEqual(plain(r.generals), [
        { key: '1.1', name: 'Anna', homeGrid: 10 },
        { key: '1.2', name: '', homeGrid: null }
    ]);
    assert.ok(!hasLegacy(r), 'no legacy keys on the loaded run');
    w2.st.save();
    var saved = JSON.parse(w2.fs.disk[RUN_FILE]).run;
    assert.ok(Array.isArray(saved.generals));
    assert.ok(!hasLegacy(saved), 'no legacy keys in the file');
});

t.test('a generals list from the file drops junk entries and loads sorted', function () {
    var w2 = loadEdited(function (run) {
        run.generals = [
            { key: '1.3', name: 'Cora', homeGrid: 30 },
            'junk',
            null,
            { name: 'NoKey', homeGrid: 5 },
            { key: '', name: 'Empty', homeGrid: 5 },
            { key: 7, name: 'NumKey', homeGrid: 5 },
            { key: '1.1', name: 'Anna', homeGrid: 10 },
            { key: '1.1', name: 'Dup', homeGrid: 99 },
            { key: '1.2', name: 5, homeGrid: 0 },
            { key: '1.4', name: 'Dan', homeGrid: -4 },
            { key: '1.5', name: 'Eve', homeGrid: 'x' },
            { key: '1.6', name: 'Fay', homeGrid: null }
        ];
    });
    assert.deepStrictEqual(plain(w2.st.run().generals), [
        { key: '1.1', name: 'Anna', homeGrid: 10 },
        { key: '1.2', name: '', homeGrid: null },
        { key: '1.3', name: 'Cora', homeGrid: 30 },
        { key: '1.4', name: 'Dan', homeGrid: null },
        { key: '1.5', name: 'Eve', homeGrid: null },
        { key: '1.6', name: 'Fay', homeGrid: null }
    ]);
});

t.test('a file with neither shape loads Paused WaveFile', function () {
    var w2 = loadEdited(function (run) { delete run.generals; });
    var r = w2.st.run();
    assert.strictEqual(r.status, w2.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w2.S.RunPause.WaveFile);
    assert.ok(/no loadout keys/.test(r.pause.message), r.pause.message);
});

t.test('an empty generals list (scenario run) loads Running', function () {
    var w2 = loadEdited(function (run) { run.generals = []; });
    var r = w2.st.run();
    assert.strictEqual(r.status, w2.S.RunStatus.Running);
    assert.deepStrictEqual(plain(r.generals), []);
});

t.test('a run kept in memory with the three maps is converted at the next bundle load', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    delete r.generals;
    r.loadoutKeys = { '1.1': true, '1.2': true };
    r.loadoutNames = { '1.1': 'Anna' };
    r.homeGrids = { '1.2': 20 };
    w.S.modules.adventures.runState.run = r;
    var H2 = harness.reload(w.H);
    var run = H2.Steward.modules.adventures.runState.run;
    assert.deepStrictEqual(plain(run.generals), [
        { key: '1.1', name: 'Anna', homeGrid: null },
        { key: '1.2', name: '', homeGrid: 20 }
    ]);
    assert.ok(!hasLegacy(run), 'no legacy keys after the reload');
});

t.test('accessors: keys, set, names and home grids', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    r.generals = [
        { key: '1.1', name: 'Anna', homeGrid: 10 },
        { key: '1.2', name: '', homeGrid: null }
    ];
    var st = w.st;
    assert.deepStrictEqual(plain(st.generalKeys(r)), ['1.1', '1.2']);
    assert.deepStrictEqual(plain(st.keySet(r)), { '1.1': true, '1.2': true });
    assert.deepStrictEqual(plain(st.nameMap(r)), { '1.1': 'Anna' });
    assert.strictEqual(st.generalOf(r, '1.1').name, 'Anna');
    assert.strictEqual(st.generalOf(r, '9.9'), null);
    assert.strictEqual(st.homeGrid(r, '1.1'), 10);
    assert.strictEqual(st.homeGrid(r, '1.2'), null);
    assert.strictEqual(st.homeGrid(r, '9.9'), null);
    assert.strictEqual(st.setHomeGrid(r, '1.2', 25), true);
    assert.strictEqual(st.homeGrid(r, '1.2'), 25);
    assert.strictEqual(st.setHomeGrid(r, '9.9', 25), false, 'unknown key');
    assert.strictEqual(st.setHomeGrid(r, '1.1', 0), false, 'grid 0');
    assert.strictEqual(st.setHomeGrid(r, '1.1', -3), false, 'negative grid');
    assert.strictEqual(st.setHomeGrid(r, '1.1', '4'), false, 'non-number grid');
    assert.strictEqual(st.homeGrid(r, '1.1'), 10, 'refused writes leave the grid');
});
