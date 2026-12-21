'use strict';

// Wave executor of the adventures module: run state file, executor steps,
// attack pacer, quest watcher, start command and scheduler wiring. The world
// (tests/stubs/adventures.js) applies the effect of each order the way the
// client would, and play() runs the queued entries with a test clock. After
// the last wave the run hands over to the end of the map (RunStep.PackStar),
// which these tests stop at.

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var ZONE = W.ZONE;
var RUN_FILE = W.RUN_FILE;
var LOADOUT = W.LOADOUT;

var plain = W.plain;
var writeJson = W.writeJson;
var patchCore = W.patchCore;
var world = W.world;
var drain = W.drain;
var tick = W.tick;
var play = W.play;
var runOut = W.runOut;
var startRun = W.startRun;
var stepName = W.stepName;

// The last wave is confirmed: the run goes on to the end of the map.
function assertHandedOver(w) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status);
    assert.strictEqual(r.step, w.S.RunStep.PackStar, 'step ' + stepName(w));
}

function attacksOf(w, key) {
    return w.orders.filter(function (o) { return o.code === w.code.attack && (!key || o.key === key); });
}

// Two attack lines (the second 5 s after the first), a buff 2 s after that.
function attackWorld(o) {
    o = o || {};
    var g1 = AC.general({ uid: '1.1', name: 'Anna', grid: 10, army: { Rifle: 5 } });
    var g2 = AC.general({ uid: '1.2', name: 'Bert', grid: 20, army: { Rifle: 3 } });
    var w = world({ generals: [g1, g2].concat(o.extra || []) });
    var wave = {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, time: 5000, name: 'Bert' },
        buff_fire: { type: 'buff', name: 'Fire', target: 300, order: 3, time: 2000 }
    };
    writeJson(w.fs, 'C:/b/w1.txt', wave);
    writeJson(w.fs, 'C:/b/w2.txt', wave);
    w.g1 = g1;
    w.g2 = g2;
    return w;
}

// ---- state ------------------------------------------------------------------

t.test('state: a run round-trips through a fresh boot on the same disk', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt', 'C:/b/w2.txt'], { waveIndex: 1, step: w.S.WaveStep.Load });
    r.lines['1.1'] = { sentAt: 5, seen: true, sentOnce: true };
    w.st.save();
    var before = plain(r);

    var w2 = world({ fs: w.fs });
    assert.strictEqual(w2.st.run(), null);
    w2.mod.boot();
    assert.deepStrictEqual(plain(w2.st.run()), before);
    assert.strictEqual(w2.st.current().request.label, 'Black Knights');
    assert.strictEqual(w2.st.current().loaded, true);
});

t.test('state: clear() writes run null and request null with no stale keys', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt']);
    w.st.clear();
    var data = JSON.parse(w.fs.disk[RUN_FILE]);
    assert.deepStrictEqual(Object.keys(data).sort(), ['maps', 'request', 'run', 'version']);
    assert.strictEqual(data.run, null);
    assert.strictEqual(data.request, null);
    assert.strictEqual(data.version, w.st.FILE_VERSION);
});

t.test('state: load: a file without maps gives an unknown history (open null)', function () {
    var w = attackWorld();
    writeJson(w.fs, RUN_FILE, { version: w.st.FILE_VERSION, request: null, run: null });
    var w2 = world({ fs: w.fs });
    w2.mod.boot();
    assert.deepStrictEqual(plain(w2.st.maps()), { open: null, closedAt: null, sentAt: null });
});

t.test('state: load: maps is normalised (bad open entries dropped, non-number times null)', function () {
    var w = attackWorld();
    writeJson(w.fs, RUN_FILE, {
        version: w.st.FILE_VERSION, request: null, run: null,
        maps: {
            open: [{ name: 'BlackKnights', zoneId: 7 }, { name: 5, zoneId: 1 }, null, 'x', { name: 'Twins', zoneId: 'z' }],
            closedAt: 'soon', sentAt: 1234
        }
    });
    var w2 = world({ fs: w.fs });
    w2.mod.boot();
    assert.deepStrictEqual(plain(w2.st.maps()), {
        open: [{ name: 'BlackKnights', zoneId: 7 }, { name: 'Twins', zoneId: null }],
        closedAt: null, sentAt: 1234
    });
    writeJson(w.fs, RUN_FILE, { version: w.st.FILE_VERSION, request: null, run: null, maps: { open: 'bad', closedAt: 9 } });
    var w3 = world({ fs: w.fs });
    w3.mod.boot();
    assert.deepStrictEqual(plain(w3.st.maps()), { open: null, closedAt: 9, sentAt: null });
});

t.test('state: clear and begin keep maps and carry an unseen map start\'s sentAt', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    w.st.maps().closedAt = 111;
    r.marks = { map: { sentAt: 5000, seen: false, sentOnce: true, stock: 3 } };
    w.st.clear();
    assert.strictEqual(w.st.maps().closedAt, 111);
    assert.strictEqual(w.st.maps().sentAt, 5000);
    var data = JSON.parse(w.fs.disk[RUN_FILE]);
    assert.strictEqual(data.maps.sentAt, 5000);
    assert.strictEqual(data.maps.closedAt, 111);
    var r2 = startRun(w, ['C:/b/w1.txt']);
    r2.marks = { map: { sentAt: 9000, seen: false, sentOnce: true, stock: 3 } };
    w.st.begin({ templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 1, ended: false,
        requested: w.t, finished: 0 }, null);
    assert.strictEqual(w.st.maps().sentAt, 9000);
    assert.strictEqual(JSON.parse(w.fs.disk[RUN_FILE]).maps.sentAt, 9000);
    var r3 = startRun(w, ['C:/b/w1.txt']);
    r3.marks = { map: { sentAt: 100, seen: true, sentOnce: true } };
    w.st.clear();
    assert.strictEqual(w.st.maps().sentAt, 9000, 'an older mark changes nothing');
});

t.test('state: resume keeps an unseen map mark and clears the others', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    r.marks = {
        map: { sentAt: 5000, seen: false, sentOnce: true, stock: 3 },
        other: { sentAt: 6000, seen: false, sentOnce: true }
    };
    w.st.pause(w.S.RunPause.User, 'look');
    assert.strictEqual(w.st.resume(), true);
    assert.strictEqual(r.marks.map.sentAt, 5000);
    assert.strictEqual(r.marks.map.stock, 3);
    assert.strictEqual(r.marks.other.sentAt, null);
    assert.ok(w.H.logs().some(function (l) { return /map start marker kept/.test(l.args.join(' ')); }));
});

t.test('state: normLines keeps a map mark\'s stock across a load', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    r.marks = { map: { sentAt: 5000, seen: false, sentOnce: true, stock: 4 } };
    w.st.save();
    var w2 = world({ fs: w.fs });
    w2.mod.boot();
    assert.strictEqual(w2.st.run().marks.map.stock, 4);
    assert.strictEqual(w2.st.run().marks.map.sentAt, 5000);
});

t.test('state: an unknown step loads as Gate', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    r.step = 'WaveBogus';
    w.st.save();
    var w2 = world({ fs: w.fs });
    w2.st.load();
    assert.strictEqual(w2.st.run().step, w2.S.WaveStep.Gate);
    assert.strictEqual(w2.st.run().status, w2.S.RunStatus.Running);
});

t.test('state: a run saved at the retired Recall step loads at JumpHome', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    r.step = 'RunRecall';
    w.st.save();
    var w2 = world({ fs: w.fs });
    w2.st.load();
    assert.strictEqual(w2.st.run().step, w2.S.RunStep.JumpHome);
    assert.strictEqual(w2.st.run().status, w2.S.RunStatus.Running);
    assert.ok(w2.H.logs().some(function (l) { return /retired step RunRecall -> JumpHome/.test(l.args.join(' ')); }));
    assert.strictEqual(JSON.parse(w2.fs.disk[RUN_FILE]).run.step, 'RunJumpHome');
});

t.test('state: a run paused at the retired Recall step keeps its pause and resumes at JumpHome', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    w.st.pause(w.S.RunPause.DepartFailed, 'send 1.1 home failed');
    r.step = 'RunRecall';
    r.pause.step = 'RunRecall';
    w.st.save();
    var w2 = world({ fs: w.fs });
    w2.st.load();
    var r2 = w2.st.run();
    assert.strictEqual(r2.status, w2.S.RunStatus.Paused);
    assert.strictEqual(r2.pause.reason, w2.S.RunPause.DepartFailed);
    assert.strictEqual(r2.pause.step, w2.S.RunStep.JumpHome);
    assert.strictEqual(r2.step, w2.S.RunStep.JumpHome);
});

t.test('state: status text for Running, Paused and Done', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt', 'C:/b/w2.txt'], { step: w.S.WaveStep.Supply });
    assert.strictEqual(w.st.status(), 'Running: Black Knights, run 1/1, wave 1/2, Supply');
    w.st.pause(w.S.RunPause.User, 'paused by you');
    assert.strictEqual(w.st.status(), 'Paused: Black Knights, run 1/1, wave 1/2, Supply: paused by you');
    w.st.resume();
    w.st.current().request.count = 3;
    w.st.current().request.finished = 1;
    w.st.go(w.S.RunStep.Clear, 'test');
    assert.strictEqual(w.st.status(), 'Running: Black Knights, run 2/3, Clear');
    w.st.current().request.finished = 3;
    w.st.done();
    assert.strictEqual(w.st.status(), 'Done: Black Knights, 3 run(s)');
    w.st.clear();
    assert.strictEqual(w.st.status(), 'No run requested');
});

t.test('state: a run file without its generals loads Paused WaveFile', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    delete r.generals;
    w.st.save();
    var w2 = world({ fs: w.fs });
    w2.st.load();
    var r2 = w2.st.run();
    assert.strictEqual(r2.status, w2.S.RunStatus.Paused);
    assert.strictEqual(r2.pause.reason, w2.S.RunPause.WaveFile);
    assert.ok(/no loadout keys/.test(r2.pause.message), r2.pause.message);
});

t.test('state: loadoutKeys survive a restart; a wave key outside them then pauses WaveFile', function () {
    var w = attackWorld();
    var keys = { '1.1': true, '1.2': true };
    startRun(w, ['C:/b/w1.txt', 'C:/b/w3.txt'], { loadoutKeys: keys });
    writeJson(w.fs, 'C:/b/w3.txt', { '1.9': { grid: 10, target: 100, army: { Rifle: 1 }, order: 1 } });

    var w2 = world({ fs: w.fs, generals: [w.g1, w.g2] });
    w2.mod.boot();
    assert.deepStrictEqual(plain(w2.st.generalKeys(w2.st.run())), ['1.1', '1.2']);
    w2.st.run().waveIndex = 1;
    tick(w2);
    var r = w2.st.run();
    assert.strictEqual(r.status, w2.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w2.S.RunPause.WaveFile);
    assert.ok(/1\.9/.test(r.pause.message) && /not in the loadout/.test(r.pause.message), r.pause.message);
});

t.test('state: an existing { request: null } runState gains run: null', function () {
    var w = attackWorld();
    w.S.modules.adventures.runState = { request: null };
    var H2 = harness.reload(w.H);
    var rs = H2.Steward.modules.adventures.runState;
    assert.ok(Object.prototype.hasOwnProperty.call(rs, 'run'));
    assert.strictEqual(rs.run, null);
    assert.strictEqual(rs.request, null);
});

t.test('state: every newRun field survives a fresh boot', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt', 'C:/b/w2.txt'], { waveIndex: 1 });
    var w2 = world({ fs: w.fs });
    w2.mod.boot();
    var loaded = w2.st.run();
    assert.deepStrictEqual(Object.keys(loaded).sort(), Object.keys(w2.st.newRun()).sort());
    assert.deepStrictEqual(plain(loaded), plain(r));
    assert.strictEqual(loaded.templateId, 't1');
    assert.strictEqual(loaded.loadoutPath, LOADOUT);
    assert.deepStrictEqual(plain(loaded.paths), ['C:/b/w1.txt', 'C:/b/w2.txt']);
    assert.strictEqual(loaded.waveIndex, 1);
});

t.test('state: the retrain key of a run file is ignored on load (no retrain field)', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt']);
    w.st.save();
    assert.ok(!Object.prototype.hasOwnProperty.call(JSON.parse(w.fs.disk[RUN_FILE]).run, 'retrain'));
    var data = JSON.parse(w.fs.disk[RUN_FILE]);
    data.run.retrain = false;
    writeJson(w.fs, RUN_FILE, data);
    var w2 = world({ fs: w.fs });
    w2.mod.boot();
    assert.ok(w2.st.run());
    assert.ok(!Object.prototype.hasOwnProperty.call(w2.st.run(), 'retrain'));
});

t.test('state: transit and transitBase round-trip through the run file; malformed entries drop', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt']);
    var until = w.st.now() + 1000000;
    r.transit = [{ from: 3, army: { Rifle: 8 }, until: until }];
    r.transitBase = { Rifle: 10 };
    w.st.save();
    var w2 = world({ fs: w.fs });
    w2.mod.boot();
    assert.deepStrictEqual(plain(w2.st.run().transit), [{ from: 3, army: { Rifle: 8 }, until: until }]);
    assert.deepStrictEqual(plain(w2.st.run().transitBase), { Rifle: 10 });
    var data = JSON.parse(w.fs.disk[RUN_FILE]);
    data.run.transit = [
        { from: 3, army: { Rifle: 8 }, until: until },
        { from: 'x', army: { Rifle: 1 }, until: until },
        { from: 4, army: { Rifle: 1 }, until: 'soon' },
        { from: 5, army: null, until: until },
        null, 7
    ];
    data.run.transitBase = 'bad';
    writeJson(w.fs, RUN_FILE, data);
    var w3 = world({ fs: w.fs });
    w3.mod.boot();
    assert.strictEqual(w3.st.run().transit.length, 1);
    assert.strictEqual(w3.st.run().transit[0].from, 3);
    assert.strictEqual(w3.st.run().transitBase, null);
    data.run.transit = 'bad';
    writeJson(w.fs, RUN_FILE, data);
    var w4 = world({ fs: w.fs });
    w4.mod.boot();
    assert.deepStrictEqual(plain(w4.st.run().transit), []);
});

t.test('state: the retrain skip list restores as unit names; a non-list restores null', function () {
    var w = world();
    w.st.begin({ templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 1, ended: false,
        requested: w.t, finished: 0 },
        w.st.newRun({ id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', zoneId: ZONE,
            paths: ['C:/b/w1.txt'], loadoutPath: LOADOUT, loadoutKeys: { '1.1': true }, waveIndex: 0,
            speedBuff: '', step: w.S.WaveStep.Attack }));
    assert.strictEqual(w.st.run().retrainSkip, null);
    var data = JSON.parse(w.fs.disk[RUN_FILE]);
    data.run.retrainSkip = ['Bow', 3, 'Bow'];
    writeJson(w.fs, RUN_FILE, data);
    var w2 = world({ fs: w.fs });
    w2.mod.boot();
    assert.deepStrictEqual(plain(w2.st.run().retrainSkip), ['Bow']);
    data.run.retrainSkip = 'bad';
    writeJson(w.fs, RUN_FILE, data);
    var w3 = world({ fs: w.fs });
    w3.mod.boot();
    assert.strictEqual(w3.st.run().retrainSkip, null);
});

t.test('state: a 0.6.0 run file loads Running at its step with the new fields defaulted', function () {
    var fs = world().fs;
    writeJson(fs, RUN_FILE, {
        version: 1,
        request: { templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 2, ended: false, requested: 5 },
        run: {
            id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', zoneId: ZONE,
            paths: ['C:/b/w1.txt'], loadoutPath: LOADOUT, loadoutKeys: { '1.1': true }, waveIndex: 0,
            step: 'WaveAttack', status: 'RunRunning', since: 7, rounds: 0, cycles: 0, settleFrom: null,
            settled: 1, blocker: null, donors: [], lines: { '1.1': { sentAt: 9, seen: true, sentOnce: true } },
            pause: null
        }
    });
    var w = world({ fs: fs });
    w.mod.boot();
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running);
    assert.strictEqual(r.step, w.S.WaveStep.Attack);
    assert.strictEqual(r.zoneId, ZONE);
    assert.deepStrictEqual(plain(r.lines['1.1']), { sentAt: 9, seen: true, sentOnce: true });
    assert.strictEqual(r.speedBuff, '');
    assert.strictEqual(r.snapshot, null);
    assert.deepStrictEqual(plain(r.marks), {});
    assert.strictEqual(r.waitUntil, null);
    assert.strictEqual(r.popBase, null);
    assert.strictEqual(r.retrainSkip, null);
    var q = w.st.current().request;
    assert.strictEqual(q.count, 2);
    assert.strictEqual(q.finished, 0);
    assert.ok(!('closedAt' in q));
    assert.strictEqual(w.st.status(), 'Running: Black Knights, run 1/2, wave 1/1, Attack');
});

// ---- Gate -------------------------------------------------------------------

t.test('Gate: a missing field general waits, then pauses GeneralMissing', function () {
    var w = attackWorld();
    w.fighters.splice(1, 1);                       // 1.2 not on the island
    startRun(w, ['C:/b/w1.txt'], { loadoutKeys: { '1.1': true, '1.2': true } });
    tick(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.strictEqual(stepName(w), 'Gate');
    W.ticksFor(w, w.ex.GATE_MISSING_MS - 1);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    w.t += 2;
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.GeneralMissing);
    assert.ok(/1\.2/.test(r.pause.general), r.pause.general);
    assert.strictEqual(r.pause.target, 200);
    assert.strictEqual(w.orders.length, 0);
});

t.test('Gate: a Star line whose general is absent does not block Gate', function () {
    var w = attackWorld();
    writeJson(w.fs, 'C:/b/s1.txt', {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1 },
        '1.3': { grid: 0, army: {}, order: 2 }
    });
    startRun(w, ['C:/b/s1.txt'], { loadoutKeys: { '1.1': true, '1.3': true } });
    tick(w);
    assert.strictEqual(stepName(w), 'Position');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

t.test('Gate: a busy field general waits with no limit', function () {
    var w = attackWorld();
    w.g1.state.task = { type: w.code.attack };
    startRun(w, ['C:/b/w1.txt']);
    tick(w);
    w.t += 3600000;
    tick(w);
    assert.strictEqual(stepName(w), 'Gate');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    w.g1.state.task = null;
    tick(w);
    assert.strictEqual(stepName(w), 'Position');
});

// ---- Position ---------------------------------------------------------------

t.test('Position: only off-grid field lines get a move', function () {
    var w = attackWorld();
    w.g2.state.grid = 55;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    var moves = w.orders.filter(function (o) { return o.code === w.code.move; });
    assert.deepStrictEqual(moves.map(function (o) { return [o.key, o.grid]; }), [['1.2', 20]]);
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
});

t.test('Position: a general on its grid that is not idle yet holds the step; idle goes to Supply', function () {
    var w = attackWorld();
    w.g1.state.inUse = true;                       // shows the new grid while still walking
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    tick(w);
    assert.strictEqual(stepName(w), 'Position');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.strictEqual(w.orders.length, 0);
    w.g1.state.inUse = false;
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
});

t.test('Position: not placeable goes to Settle without a send, quiet for SETTLE_QUIET_MS pauses NotPlaceable', function () {
    var w = attackWorld();
    w.g2.state.grid = 55;
    w.sent.placeable = 3;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    var r = w.st.run();
    assert.strictEqual(stepName(w), 'Settle');
    assert.strictEqual(r.settleFrom, w.S.WaveStep.Position);
    assert.strictEqual(r.blocker.key, '1.2');
    assert.strictEqual(w.H.queued().length + w.pending.length, 0);
    tick(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.strictEqual(w.st.run().settledAt, w.t);
    W.ticksFor(w, 20000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'the old 20 s limit is gone');
    W.ticksFor(w, w.ex.SETTLE_QUIET_MS - 30000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    W.ticksFor(w, 20000);
    r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.NotPlaceable);
    assert.strictEqual(r.pause.target, 20);
    assert.strictEqual(w.orders.length, 0);
});

t.test('Position: a star general that leaves the list is done; Resume passes Gate and Position without a send', function () {
    var w = attackWorld();
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 30 });
    w.fighters.push(g3);
    writeJson(w.fs, 'C:/b/s1.txt', {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1 },
        '1.3': { grid: 0, army: {}, order: 2 }
    });
    startRun(w, ['C:/b/s1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    var stars = w.orders.filter(function (o) { return o.code === w.code.star; });
    assert.deepStrictEqual(stars.map(function (o) { return o.key; }), ['1.3']);
    assert.strictEqual(w.byKey('1.3'), null);
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);

    w.S.modules.adventures.run.pause();
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Paused);
    w.S.modules.adventures.run.resume();
    assert.strictEqual(stepName(w), 'Gate');
    var sends = w.orders.length;
    tick(w);
    play(w);
    assert.strictEqual(stepName(w), 'Position');
    tick(w);
    play(w);
    assert.strictEqual(stepName(w), 'Supply');
    assert.strictEqual(w.orders.length, sends);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

t.test('Position: a walking general waits with no limit', function () {
    var w = attackWorld();
    w.g2.state.grid = 55;
    w.auto.walk = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    tick(w);
    w.t += 3600000;
    tick(w);
    assert.strictEqual(stepName(w), 'Position');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(logged(w, /Bert \(1\.2\) walking to its grid/), 'the wait is logged');
    w.endWalks();
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
    assert.deepStrictEqual(moveText(w), ['1.2->20']);
});

// ---- Position from the star -------------------------------------------------

// Anna and Bert at the star. grids: the map's landing fields.
function starWorld(grids) {
    var w = attackWorld();
    w.g1.state.grid = 0;
    w.g2.state.grid = 0;
    if (grids) w.landing(grids);
    return w;
}

function moveText(w) {
    return w.orders.filter(function (o) { return o.code === w.code.move; })
        .map(function (o) { return o.key + '->' + o.grid; });
}

function starsOf(w) {
    return w.orders.filter(function (o) { return o.code === w.code.star; }).map(function (o) { return o.key; });
}

function logged(w, re) {
    return w.H.logs().some(function (l) { return re.test(l.args.join(' ')); });
}

function settled(w) {
    return logged(w, /-> Settle/);
}

// Passes, with the time a read may lag in between, until the run left
// Position. between runs after each pass.
function throughPosition(w, between) {
    var lag = w.S.modules.adventures.loader.READ_LAG_MS;
    for (var i = 0; i < 12 && stepName(w) === 'Position' && w.st.run().status === w.S.RunStatus.Running; i++) {
        tick(w);
        play(w);
        if (between) between();
        w.t += lag;
    }
}

function assertSupply(w) {
    var r = w.st.run();
    assert.strictEqual(stepName(w), 'Supply', 'step ' + stepName(w) + (r.pause ? ' (' + r.pause.message + ')' : ''));
    assert.strictEqual(r.status, w.S.RunStatus.Running);
}

// Pauses once the island has been quiet long enough.
function assertNotPlaceable(w, re) {
    W.ticksFor(w, w.ex.SETTLE_QUIET_MS - 30000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'still waiting just before the quiet time');
    W.ticksFor(w, 60000);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status + ' at ' + stepName(w));
    assert.strictEqual(r.pause.reason, w.S.RunPause.NotPlaceable, r.pause.reason + ': ' + r.pause.message);
    assert.ok(re.test(r.pause.message), r.pause.message);
}

[false, true].forEach(function (walk) {
    t.test('Position: a star general reaches its line grid through a landing field' + (walk ? ', walking' : ''), function () {
        var w = starWorld([500, 501]);
        w.auto.walk = walk;
        startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
        throughPosition(w, function () {
            if (!w.g1.state.task && !w.g2.state.task) return;
            tick(w);
            assert.strictEqual(stepName(w), 'Position');
            w.endWalks();
        });
        assertSupply(w);
        assert.deepStrictEqual(moveText(w), ['1.1->500', '1.1->10', '1.2->500', '1.2->20']);
        assert.ok(!settled(w), 'no Settle');
        assert.ok(logged(w, /1 hop\(s\): Anna \(1\.1\) -> 500 \(landing fields 500, 501; map width unknown\)/),
            'the hop names the fields');
        assert.ok(!logged(w, /2 hop\(s\)/), 'one hop per round');
        assert.ok(logged(w, /Position -> Position \(on the landing field\)/));
    });
});

// Anna's walk to her line grid as the inventory shows it, with a task whose
// type reads as a Move only for its first read: the planner's own read then
// sees a walk and placePlan's reads see none, as when the client hiccups.
function moveTaskReadOnce(w, g, grid) {
    var reads = 0;
    g.state.task = {
        newGrid: grid,
        get type() { return reads++ === 0 ? w.code.move : null; }
    };
}

t.test('Position: a star general the inventory reads busy gets no order when his task read fails', function () {
    var w = starWorld([500, 501]);
    w.g1.state.task = { type: w.code.move, newGrid: 10 };
    w.afterRead(function () { moveTaskReadOnce(w, w.g1, 10); });
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w).filter(function (m) { return m.indexOf('1.1->') === 0; }), [],
        'no second order for the walking general');
    assert.strictEqual(stepName(w), 'Position');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(!logged(w, /PositionFailed|not idle/), 'no failure');
    w.g1.state.task = null;                      // the walk ends
    w.g1.state.grid = 10;
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.deepStrictEqual(moveText(w).filter(function (m) { return m.indexOf('1.1->') === 0; }), [],
        'Anna only ever walked');
});

t.test('Position: a hop refused because the general turned busy re-plans instead of pausing', function () {
    var w = starWorld([500, 501]);
    w.afterRead(function () { w.g1.state.inUse = true; });
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.strictEqual(stepName(w), 'Position');
    assert.deepStrictEqual(moveText(w), [], 'the precheck refused, nothing was sent');
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    tick(w);
    play(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.deepStrictEqual(moveText(w), [], 'the pass waits for the busy general');
    assert.ok(logged(w, /Anna \(1\.1\) walking to its grid/), 'the wait is logged');
    w.g1.state.inUse = false;
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.strictEqual(moveText(w).filter(function (m) { return m === '1.1->500'; }).length, 1);
});

t.test('Position: a mixed round with one busy refusal reads as shown and is not counted', function () {
    var w = starWorld([500, 501]);
    w.g2.state.grid = 55;
    w.afterRead(function () { w.g1.state.inUse = true; });
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w), ['1.2->20'], 'Bert moved, Anna was refused unsent');
    w.g1.state.inUse = false;
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    tick(w);
    assert.ok(logged(w, /Position -> Position \(round shown\)/), 'the round reads as shown');
    assert.ok(!logged(w, /on the landing field/));
    assert.strictEqual(w.st.run().rounds, 0, 'a refused key is not counted');
    play(w);
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.ok(!logged(w, /NotObserved|PositionFailed/));
});

t.test('Position: a busy refusal that never clears pauses on the unread bound', function () {
    var w = starWorld([500, 501]);
    var lag = w.S.modules.adventures.loader.READ_LAG_MS;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    for (var i = 0; i < 400 && w.st.run().status === w.S.RunStatus.Running; i++) {
        w.g1.state.inUse = false;                  // idle to the inventory ...
        w.afterRead(function () { w.g1.state.inUse = true; });   // ... busy to the precheck
        tick(w);
        play(w);
        w.t += lag;
    }
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.PositionFailed);
    assert.ok(/not idle; refused/.test(r.pause.message), r.pause.message);
    assert.deepStrictEqual(moveText(w), [], 'nothing was ever sent');
});

// With the map width unknown no field is safe, so hops stay serial.
t.test('Position: star generals hop one at a time, the next only once the parked one stands on his grid', function () {
    var w = starWorld([500, 501]);
    w.auto.walk = true;
    var annaAt = null;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w), ['1.1->500'], 'the first round sends one hop');
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    throughPosition(w, function () {
        var bert = moveText(w).filter(function (m) { return m.indexOf('1.2->') === 0; });
        if (bert.length && annaAt === null) annaAt = w.g1.state.grid;
        w.endWalks();
    });
    assertSupply(w);
    assert.strictEqual(annaAt, 10, 'Bert got his first order with Anna at ' + annaAt);
    assert.deepStrictEqual(moveText(w), ['1.1->500', '1.1->10', '1.2->500', '1.2->20']);
});

t.test('Position: a general on the map moves in the same round as the hop', function () {
    var w = starWorld([500]);
    w.g2.state.grid = 55;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w).sort(), ['1.1->500', '1.2->20']);
    throughPosition(w);
    assertSupply(w);
});

t.test('Position: a direct move to a landing line grid goes in the same round as the hop', function () {
    var w = starWorld([20, 500]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w), ['1.2->20', '1.1->500']);
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.2->20', '1.1->500', '1.1->10']);
});

t.test('Position: after a reload a general parked on a landing field moves on before the next hop', function () {
    var w = starWorld([500, 501]);
    w.g1.state.grid = 500;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.1->10', '1.2->500', '1.2->20']);
});

t.test('Position: a hop prefers a landing field clear of his own and the waiting line grids', function () {
    var w = starWorld([11, 500]);
    w.mapWidth(100);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    // 11 is next to Anna's own grid 10, but clear of Bert's 20.
    assert.deepStrictEqual(moveText(w), ['1.1->500', '1.1->10', '1.2->11', '1.2->20']);
    assert.ok(logged(w, /1 hop\(s\): Anna \(1\.1\) -> 500 \(landing fields 11, 500; map width 100\)/), 'no tag on a clear field');

    var w2 = starWorld([21, 500]);
    w2.mapWidth(100);
    startRun(w2, ['C:/b/w1.txt'], { step: w2.S.WaveStep.Position });
    throughPosition(w2);
    assertSupply(w2);
    assert.deepStrictEqual(moveText(w2), ['1.1->500', '1.1->10', '1.2->500', '1.2->20']);
    assert.ok(!logged(w2, /\[near/), 'no tag on either hop');
});

t.test('Position: with no clear landing field the hop parks next to his own grid, then Settle pauses on code 2', function () {
    var w = starWorld([11]);
    w.mapWidth(100);
    w.reach = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.deepStrictEqual(moveText(w), ['1.1->11']);
    assert.ok(logged(w, /1 hop\(s\): Anna \(1\.1\) -> 11 \[near own grid\] \(landing fields 11; map width 100\)/), 'tagged');
    assert.strictEqual(stepName(w), 'Settle');
    assertNotPlaceable(w, /not placeable at 10 \(code 2/);
    assert.ok(logged(w, /Anna \(1\.1\) refused at 10;.*; map width 100/), 'the Settle detail names the width');
    assert.deepStrictEqual(moveText(w), ['1.1->11']);
});

t.test('Position: a general on the map blocking his own line grid steps back to the star and returns by a hop', function () {
    var w = attackWorld();
    w.auto.starKeep = true;
    w.mapWidth(100);
    w.reach = true;
    w.g2.state.grid = 21;
    w.landing([500]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(starsOf(w), ['1.2']);
    assert.deepStrictEqual(moveText(w), ['1.2->500', '1.2->20']);
    assert.ok(logged(w, /own footprint: Bert \(1\.2\)/), 'the retreat names the self-block');
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: an unknown map width keeps the landing fields\' own order', function () {
    var w = starWorld([11, 500]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w), ['1.1->11']);
});

// ---- Position: safe hops together, nearest field, walkers -------------------

// Map width of the geometry tests below.
var GEO_WIDTH = 100;

// The street grid of lattice cell (40 + da, 10 + db), a cell well inside the
// map: the inverse of core.zone.latticeOf (row = a + b + 1, even rows half a
// cell left). geoWorld checks every grid it is given against latticeOf.
function cell(da, db) {
    var a = 40 + da;
    var b = 10 + db;
    var row = a + b + 1;
    var e = row % 2 === 0 ? 1 : 0;
    return row * GEO_WIDTH + (a - b + e) / 2;
}

function overlaps(w, g1, g2) { return w.S.core.zone.garrisonsOverlap(g1, g2, GEO_WIDTH); }

function nearness(w, g1, g2) { return w.S.core.zone.latticeDistance(g1, g2, GEO_WIDTH); }

// One wave over lines [{ name, line, at }] (at 0: at the star), keys 1.1,
// 1.2, ... in field order, with the map width set and the given landing
// fields. The generals are w.gens in the same order.
function geoWorld(lines, landing, extra) {
    var gens = lines.map(function (l, i) {
        return AC.general({ uid: '1.' + (i + 1), name: l.name, grid: l.at || 0, army: { Rifle: 1 } });
    });
    // Generals with no line in the wave: { name, at }, keys after the lines'.
    (extra || []).forEach(function (e, i) {
        gens.push(AC.general({ uid: '1.' + (lines.length + i + 1), name: e.name, grid: e.at || 0 }));
    });
    var w = world({ generals: gens });
    var wave = {};
    lines.forEach(function (l, i) {
        wave['1.' + (i + 1)] = { grid: l.line, target: (i + 1) * 100, army: { Rifle: 1 }, order: i + 1, name: l.name };
    });
    writeJson(w.fs, 'C:/b/w1.txt', wave);
    w.mapWidth(GEO_WIDTH);
    if (landing) w.landing(landing);
    var grids = (landing || []).slice();
    lines.forEach(function (l) { grids.push(l.line); if (l.at) grids.push(l.at); });
    (extra || []).forEach(function (e) { if (e.at) grids.push(e.at); });
    grids.forEach(function (g) {
        var c = w.S.core.zone.latticeOf(g, GEO_WIDTH);
        assert.ok(c && Math.round(c.a) === c.a && Math.round(c.b) === c.b, 'grid ' + g + ' reads a cell');
    });
    w.gens = gens;
    return w;
}

// One pass with the time a read may lag after it.
function pass(w) {
    tick(w);
    play(w);
    w.t += ldr(w).READ_LAG_MS;
}

// Passes until done() holds, at most n.
function passUntil(w, done, n, what) {
    for (var i = 0; i < (n || 12) && !done(); i++) pass(w);
    assert.ok(done(), what + ' (step ' + stepName(w) + ', moves ' + moveText(w).join(' ') + ')');
}

function movesOf(w, key) {
    return moveText(w).filter(function (m) { return m.indexOf(key + '->') === 0; });
}

function assertPositionRunning(w, what) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, what + ': status ' + r.status + (r.pause ? ' (' + r.pause.message + ')' : ''));
    assert.strictEqual(stepName(w), 'Position', what);
}

t.test('Position: two star generals whose safe fields do not overlap hop in one round', function () {
    var la = cell(0, 0), lb = cell(12, 0), f1 = cell(-4, 0), f2 = cell(16, 0);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb }], [f1, f2]);
    w.reach = true;
    [la, lb].forEach(function (l) {
        assert.strictEqual(overlaps(w, f1, l), false);
        assert.strictEqual(overlaps(w, f2, l), false);
    });
    assert.strictEqual(overlaps(w, f1, f2), false);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + f1, '1.2->' + f2], 'both hop in the first round');
    assert.ok(logged(w, new RegExp('2 hop\\(s\\): Anna \\(1\\.1\\) -> ' + f1 + ', Bert \\(1\\.2\\) -> ' + f2 +
        ' \\(landing fields ' + f1 + ', ' + f2 + '; map width 100\\)')), 'one positioning line names both hops');
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + f1, '1.2->' + f2, '1.1->' + la, '1.2->' + lb]);
    assert.ok(!logged(w, /\[near/), 'no tag on a safe hop');
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: of two safe landing fields the one nearer his own grid wins, though later in vector order', function () {
    var la = cell(0, 0), lb = cell(12, 0), far = cell(-6, 0), near = cell(0, -3);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb, at: lb }], [far, near]);
    [far, near].forEach(function (f) {
        assert.strictEqual(overlaps(w, f, la), false);
        assert.strictEqual(overlaps(w, f, lb), false);
    });
    assert.ok(nearness(w, near, la) < nearness(w, far, la), 'near is nearer');
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + near, '1.1->' + la]);
});

t.test('Position: two hoppers whose nearest safe fields overlap never get both in one round', function () {
    var la = cell(0, 0), lb = cell(10, 0), x = cell(5, 0), y = cell(6, 0), z = cell(10, 5);
    var lines = [{ name: 'Anna', line: la }, { name: 'Bert', line: lb }];
    var w = geoWorld(lines, [x, y, z]);
    [x, y, z].forEach(function (f) {
        assert.strictEqual(overlaps(w, f, la), false);
        assert.strictEqual(overlaps(w, f, lb), false);
    });
    assert.strictEqual(overlaps(w, x, y), true, 'x and y overlap');
    assert.strictEqual(overlaps(w, x, z), false, 'z is clear of x');
    assert.ok(nearness(w, x, la) < nearness(w, y, la), 'x is nearest for Anna');
    assert.ok(nearness(w, y, lb) < nearness(w, z, lb), 'y is nearest for Bert');
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    // Bert takes the next safe field rather than one next to Anna's.
    assert.deepStrictEqual(moveText(w), ['1.1->' + x, '1.2->' + z]);
    throughPosition(w);
    assertSupply(w);

    // With no other safe field Bert waits for the next round.
    var w2 = geoWorld(lines, [x, y]);
    startRun(w2, ['C:/b/w1.txt'], { step: w2.S.WaveStep.Position });
    pass(w2);
    assert.deepStrictEqual(moveText(w2), ['1.1->' + x]);
    throughPosition(w2);
    assertSupply(w2);
    assert.deepStrictEqual(moveText(w2), ['1.1->' + x, '1.1->' + la, '1.2->' + y, '1.2->' + lb]);
    assert.ok(!logged(w2, /2 hop\(s\)/), 'never both hops in one round');
});

t.test('Position: a hopper with no safe field hops alone, only once nobody walks, with its tag', function () {
    var la = cell(0, 0), lb = cell(12, 0), u = cell(1, 1), ob = cell(12, 8);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb, at: ob }], [u]);
    w.auto.walk = true;
    assert.strictEqual(overlaps(w, u, la), true, 'the only field is next to Anna\'s own grid');
    assert.strictEqual(overlaps(w, u, lb), false);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb], 'no unsafe hop in the round of a direct move');
    for (var i = 0; i < 6; i++) pass(w);
    assertPositionRunning(w, 'while Bert walks');
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb], 'no unsafe hop while Bert walks');
    w.endWalk(w.gens[1]);
    passUntil(w, function () { return movesOf(w, '1.1').length > 0; }, 4, 'Anna hops once Bert stands on his grid');
    assert.deepStrictEqual(movesOf(w, '1.1'), ['1.1->' + u]);
    assert.ok(logged(w, new RegExp('1 hop\\(s\\): Anna \\(1\\.1\\) -> ' + u + ' \\[near own grid\\]')), 'tagged');
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb, '1.1->' + u, '1.1->' + la]);
});

t.test('Position: with the map width unknown hops go one per round in the landing fields\' order', function () {
    var la = cell(0, 0), lb = cell(12, 0), far = cell(-6, 0), near = cell(0, -3);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb }], [far, near]);
    w.mapWidth(undefined);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + far], 'one hop, the first field in vector order');
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + far, '1.1->' + la, '1.2->' + far, '1.2->' + lb]);
    assert.ok(!logged(w, /2 hop\(s\)/), 'one hop per round');
});

t.test('Position: a general walking to his grid gets one order; a hop and other moves go while he walks', function () {
    var la = cell(0, 0), lb = cell(20, 0), lc = cell(0, 10), x = cell(4, 0), y = cell(5, 2), ob = cell(20, 10);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb, at: ob }, { name: 'Cleo', line: lc }], [x, y]);
    var anna = w.gens[0], bert = w.gens[1], cleo = w.gens[2];
    w.auto.walk = true;
    [x, y].forEach(function (f) {
        [la, lb, lc].forEach(function (l) { assert.strictEqual(overlaps(w, f, l), false); });
    });
    assert.strictEqual(overlaps(w, x, y), true, 'Cleo\'s field overlaps Anna\'s');
    assert.ok(nearness(w, x, la) < nearness(w, y, la), 'x is nearest for Anna');
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb, '1.1->' + x], 'Cleo waits: her field overlaps Anna\'s');
    pass(w);
    // Anna still lands on x, so x counts as taken and Cleo's field, which
    // overlaps it, stays out of this round. Her landing itself holds no
    // other line.
    assert.strictEqual(moveText(w).length, 2, 'Cleo waits while Anna lands on a field next to hers');
    w.endWalk(anna);
    passUntil(w, function () { return movesOf(w, '1.3').length > 0; }, 4, 'Cleo hops while Bert walks');
    assert.deepStrictEqual(moveText(w).slice(2), ['1.1->' + la, '1.3->' + y]);
    assert.ok(bert.state.task, 'Bert still walks');
    w.endWalk(cleo);
    passUntil(w, function () { return movesOf(w, '1.3').length > 1; }, 4, 'Cleo moves on while Bert walks');
    assert.deepStrictEqual(movesOf(w, '1.3'), ['1.3->' + y, '1.3->' + lc]);
    w.endWalk(anna);
    w.endWalk(cleo);
    for (var i = 0; i < 4; i++) pass(w);
    assertPositionRunning(w, 'Bert still walks');
    assert.ok(logged(w, /Bert \(1\.2\) walking to its grid/), 'the wait names Bert');
    assert.deepStrictEqual(movesOf(w, '1.2'), ['1.2->' + lb], 'one order to Bert');
    w.endWalk(bert);
    passUntil(w, function () { return stepName(w) !== 'Position'; }, 3, 'Supply after the last walk');
    assertSupply(w);
    assert.deepStrictEqual(movesOf(w, '1.2'), ['1.2->' + lb]);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a line refused only by a walker\'s origin footprint waits, then moves once the walk ended', function () {
    var ob = cell(0, 0), lb = cell(-4, 0), oa = cell(6, 0), la = cell(2, 0);
    var w = geoWorld([{ name: 'Anna', line: la, at: oa }, { name: 'Bert', line: lb, at: ob }]);
    w.reach = true;
    w.auto.walk = true;
    assert.strictEqual(overlaps(w, la, ob), true, 'Anna\'s line grid is in Bert\'s origin footprint');
    assert.strictEqual(overlaps(w, la, oa), false, 'not in her own');
    assert.strictEqual(overlaps(w, la, lb), false, 'nor in Bert\'s line grid');
    assert.strictEqual(overlaps(w, lb, ob), false);
    assert.strictEqual(overlaps(w, lb, oa), false);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb]);
    for (var i = 0; i < 30; i++) pass(w);
    assertPositionRunning(w, 'while Bert walks');
    assert.ok(!settled(w), 'no Settle while Bert walks');
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb]);
    w.endWalk(w.gens[1]);
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb, '1.1->' + la]);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a reload mid-walk sends no second order to the walker and moves the safe-parked general', function () {
    var la = cell(0, 0), lb = cell(12, 0), x = cell(-4, 0), ob = cell(12, 8);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb, at: ob }], [x]);
    w.auto.walk = true;
    assert.strictEqual(overlaps(w, x, la), false);
    assert.strictEqual(overlaps(w, x, lb), false);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb, '1.1->' + x]);
    w.endWalk(w.gens[0]);
    reloadBundle(w);
    assert.strictEqual(stepName(w), 'Position');
    passUntil(w, function () { return movesOf(w, '1.1').length > 1; }, 4, 'Anna moves on after the reload');
    assert.deepStrictEqual(movesOf(w, '1.1'), ['1.1->' + x, '1.1->' + la]);
    assert.deepStrictEqual(movesOf(w, '1.2'), ['1.2->' + lb], 'no second order to Bert');
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.deepStrictEqual(movesOf(w, '1.2'), ['1.2->' + lb]);
});

t.test('Position: passes over several minutes of walking never pause or wait on the round', function () {
    var la = cell(0, 0), lb = cell(12, 0), oa = cell(0, 8), ob = cell(12, 8);
    var w = geoWorld([{ name: 'Anna', line: la, at: oa }, { name: 'Bert', line: lb, at: ob }]);
    w.auto.walk = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + la, '1.2->' + lb]);
    var end = w.t + ldr(w).ORDER_WAIT_MS + 3 * 60000;
    while (w.t < end) {
        pass(w);
        assertPositionRunning(w, 'at ' + w.t);
    }
    assert.ok(!logged(w, /waiting to see it/), 'no round wait');
    assert.ok(/walking to its grid/.test(w.st.current().busy.text), w.st.current().busy.text);
    assert.strictEqual(w.orders.length, 2, 'no further order');
    w.endWalks();
    passUntil(w, function () { return stepName(w) !== 'Position'; }, 3, 'Supply once the walks ended');
    assertSupply(w);
});

// ---- In flight and the reload hold ------------------------------------------

function busyText(w) {
    var b = w.st.current().busy;
    return b ? b.text : '';
}

t.test('Position: a star general landing gets no order; the next hop keeps off his field and a direct line goes', function () {
    var la = cell(0, 0), lb = cell(10, 0), lc = cell(0, 12), oc = cell(0, 18);
    var x = cell(5, 0), y = cell(6, 0), z = cell(10, 5);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb }, { name: 'Cleo', line: lc, at: oc }],
        [x, y, z]);
    var anna = w.gens[0];
    w.auto.land = true;
    w.auto.walk = true;
    assert.strictEqual(overlaps(w, x, y), true, 'y overlaps Anna\'s field');
    assert.strictEqual(overlaps(w, x, z), false, 'z is clear of it');
    assert.ok(nearness(w, y, lb) < nearness(w, z, lb), 'y is nearest for Bert');
    w.land(anna, x);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w).sort(), ['1.2->' + z, '1.3->' + lc].sort(),
        'Bert hops clear of Anna\'s field and Cleo moves in the same pass');
    assert.deepStrictEqual(movesOf(w, '1.1'), [], 'no order to Anna while she lands');
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.deepStrictEqual(movesOf(w, '1.1'), ['1.1->' + la], 'Anna only gets her direct move');
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: only a landing general left waits for him without a round or pause, then moves him once', function () {
    var la = cell(0, 0), x = cell(-4, 0);
    var w = geoWorld([{ name: 'Anna', line: la }], [x]);
    var anna = w.gens[0];
    w.auto.walk = true;
    w.land(anna, x);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    for (var i = 0; i < 4; i++) {
        pass(w);
        assertPositionRunning(w, 'while Anna lands');
        assert.ok(new RegExp('Anna \\(1\\.1\\) moving to ' + x).test(busyText(w)), busyText(w));
    }
    assert.strictEqual(w.orders.length, 0, 'no order while she lands');
    assert.ok(!logged(w, /hop\(s\)/) && !logged(w, /waiting to see it/), 'no round');
    w.endWalk(anna);
    passUntil(w, function () { return movesOf(w, '1.1').length > 0; }, 3, 'Anna moves once landed');
    assert.deepStrictEqual(movesOf(w, '1.1'), ['1.1->' + la]);
    for (i = 0; i < 3; i++) pass(w);
    assertPositionRunning(w, 'while Anna walks');
    w.endWalk(anna);
    passUntil(w, function () { return stepName(w) !== 'Position'; }, 3, 'Supply after her walk');
    assertSupply(w);
    assert.deepStrictEqual(movesOf(w, '1.1'), ['1.1->' + la]);
});

t.test('Position: a general on the map with a Move task elsewhere gets no order while it lasts; other lines go', function () {
    var la = cell(0, 0), lb = cell(12, 0), oa = cell(0, 8), q = cell(0, 4), x = cell(12, -6);
    var w = geoWorld([{ name: 'Anna', line: la, at: oa }, { name: 'Bert', line: lb }], [x]);
    var anna = w.gens[0];
    anna.state.task = { type: w.code.move, newGrid: q };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(moveText(w), ['1.2->' + x], 'Bert hops');
    for (var i = 0; i < 3; i++) pass(w);
    assertPositionRunning(w, 'while Anna walks elsewhere');
    assert.deepStrictEqual(movesOf(w, '1.1'), [], 'no order to Anna while her walk lasts');
    assert.deepStrictEqual(movesOf(w, '1.2'), ['1.2->' + x, '1.2->' + lb], 'Bert goes on meanwhile');
    w.endWalk(anna);
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(movesOf(w, '1.1'), ['1.1->' + la]);
});

// The logged race: the earlier script instance sent a hop and was reloaded in
// the same second; the game shows the hop only once the server answers.
t.test('Position: after a reload nothing is placed until a hop sent before it can show; it is never sent twice', function () {
    var la = cell(0, 0), lb = cell(12, 0), x = cell(-4, 0), z = cell(16, 0);
    var w = geoWorld([{ name: 'Anna', line: la }, { name: 'Bert', line: lb }], [x, z]);
    var anna = w.gens[0], bert = w.gens[1];
    assert.strictEqual(overlaps(w, x, z), false);
    w.auto.move = false;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    play(w, function () { return movesOf(w, '1.1').length === 1; });
    assert.deepStrictEqual(moveText(w), ['1.1->' + x], 'only Anna\'s hop went out');
    reloadBundle(w);
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + x], 'nothing sent in the first pass after the reload');
    assert.ok(/script reloaded/.test(busyText(w)), busyText(w));
    w.land(anna, x);
    w.auto.move = true;
    w.auto.land = true;
    w.auto.walk = true;
    w.t += ldr(w).READ_LAG_MS;
    throughPosition(w, function () { w.endWalks(); });
    assertSupply(w);
    assert.deepStrictEqual(movesOf(w, '1.1'), ['1.1->' + x, '1.1->' + la], 'one hop order to Anna');
    var hop = movesOf(w, '1.2')[0];
    var bx = Number(hop.split('->')[1]);
    assert.ok(bx !== x && !overlaps(w, bx, x), 'Bert\'s hop ' + bx + ' keeps off Anna\'s field');
    assert.ok(bert.state.grid === lb, 'Bert on his grid');
    assert.ok(!logged(w, /PositionFailed/), 'no PositionFailed');
});

t.test('Position: the reload hold lasts READ_LAG_MS from the first pass; a fresh script never holds', function () {
    var la = cell(0, 0), x = cell(-4, 0);
    var w = geoWorld([{ name: 'Anna', line: la }], [x]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    reloadBundle(w);
    tick(w);
    play(w);
    assert.strictEqual(w.orders.length, 0, 'the first pass after the reload sends nothing');
    assert.strictEqual(typeof w.st.takeoverAge(), 'number');
    w.t += ldr(w).READ_LAG_MS - 1;
    tick(w);
    play(w);
    assert.strictEqual(w.orders.length, 0, 'still held just before READ_LAG_MS');
    w.t += 1;
    tick(w);
    play(w);
    assert.deepStrictEqual(moveText(w), ['1.1->' + x], 'sends READ_LAG_MS after the first pass');

    var f = geoWorld([{ name: 'Anna', line: la }], [x]);
    startRun(f, ['C:/b/w1.txt'], { step: f.S.WaveStep.Position });
    tick(f);
    play(f);
    assert.strictEqual(f.st.takeoverAge(), null);
    assert.deepStrictEqual(moveText(f), ['1.1->' + x], 'a fresh script sends on its first pass');
});

t.test('Position: a line grid that is a free landing field moves directly', function () {
    var w = starWorld([10, 20]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.1->10', '1.2->20']);
    assert.ok(!logged(w, /hop\(s\)/), 'no hop');
});

t.test('Position: a hop never takes a landing field another line needs', function () {
    var w = starWorld([20, 500]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.2->20', '1.1->500', '1.1->10']);
});

t.test('Position: fewer landing fields than star generals ends without a rounds pause', function () {
    var w = starWorld([500]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.1->500', '1.1->10', '1.2->500', '1.2->20']);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a line grid on another player\'s landing field hops to an own field, then moves', function () {
    var w = starWorld();
    w.landing([500], [10]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.1->500', '1.1->10', '1.2->500', '1.2->20']);
    assert.ok(!settled(w), 'no Settle');
    assert.ok(!logged(w, /code 4/), 'the client never refused a placement');
});

t.test('Position: a general on the map whose line grid is another player\'s landing field moves there directly, no retreat', function () {
    var w = attackWorld();
    w.g1.state.grid = 300;
    w.landing([500], [10]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.ok(moveText(w).indexOf('1.1->10') !== -1, 'moved straight to the foreign field: ' + moveText(w).join());
    assert.deepStrictEqual(starsOf(w), []);
});

t.test('Position: the hop log lists only own landing fields', function () {
    var w = starWorld();
    w.landing([500], [10]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.ok(logged(w, /landing fields 500;/), 'own fields only');
    assert.ok(!logged(w, /landing fields[^;]*\b10\b/), 'no foreign grid listed');
});

t.test('Position: no free landing field at all goes to Settle and pauses NotPlaceable', function () {
    var w = starWorld();
    var wakes = [];
    w.S.kernel.scheduler.wake = function (id, ms) { wakes.push(ms); return true; };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.strictEqual(w.st.run().blocker.reason, 'no free landing field');
    wakes.length = 0;
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assertNotPlaceable(w, /no free landing field/);
    assert.ok(wakes.indexOf(0) < 0, 'no wake at 0: ' + wakes.join());
    assert.strictEqual(w.H.logs().filter(function (l) { return /-> Settle/.test(l.args.join(' ')); }).length, 1, 'no spin');
    assert.strictEqual(w.orders.length, 0);
});

t.test('Position: a failed hop pauses PositionFailed', function () {
    var w = starWorld([500, 501]);
    w.auto.move = false;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    runOut(w, 20);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status);
    assert.strictEqual(r.pause.reason, w.S.RunPause.PositionFailed, r.pause.reason + ': ' + r.pause.message);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a hop not shown on the map stays bounded: the last round waits ORDER_WAIT_MS, then pauses', function () {
    var w = starWorld([500, 501]);
    w.auto.walk = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    for (var i = 0; i < 2; i++) {
        tick(w);
        play(w);
        // The move verified, but both still read at the star, idle.
        w.g1.state.task = null;
        w.g2.state.task = null;
        w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    }
    tick(w);
    var wait = ldr(w).ORDER_WAIT_MS;
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'the last round waits for its effect, status ' + r.status);
    assert.ok(/positioning sent, waiting to see it/.test(w.st.current().busy.text), w.st.current().busy.text);
    W.ticksFor(w, wait - 30000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'still waiting just before ORDER_WAIT_MS');
    W.ticksFor(w, 60000);
    r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status);
    assert.strictEqual(r.pause.reason, w.S.RunPause.NotObserved, r.pause.reason + ': ' + r.pause.message);
    assert.ok(/positioning verified but not observed after 2 rounds/.test(r.pause.message), r.pause.message);
    assert.deepStrictEqual(moveText(w), ['1.1->500', '1.1->500']);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a general on the map whose line is a free landing field is starred, then placed', function () {
    var w = attackWorld();
    w.auto.starKeep = true;
    w.g2.state.grid = 55;
    w.landing([20]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(starsOf(w), ['1.2']);
    assert.deepStrictEqual(moveText(w), ['1.2->20']);
    assert.strictEqual(w.g2.state.grid, 20);
});

t.test('Position: that retreat onto a field that still refuses pauses NotPlaceable and sends one star only', function () {
    var w = attackWorld();
    w.auto.starKeep = true;
    w.g2.state.grid = 55;
    w.landing([20]);
    w.blocked[20] = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assertNotPlaceable(w, /not placeable at 20 \(code 1 BUILDING_PLACED_BUILDING_IS_ALREADY_THERE\)/);
    assert.deepStrictEqual(starsOf(w), ['1.2']);
    assert.deepStrictEqual(moveText(w), []);
});

t.test('Position: a landing line grid an own fighter stands on is blocked, no star', function () {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 20 });
    var w = attackWorld({ extra: [g3] });
    w.g2.state.grid = 55;
    w.landing([20]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(starsOf(w), []);
    assert.ok(/not placeable at 20/.test(w.st.run().blocker.reason), w.st.run().blocker.reason);
});

t.test('Position: a garrisoned general refused off a landing field keeps the code in the reason', function () {
    var w = attackWorld();
    w.g2.state.grid = 55;
    w.sent.placeable = 3;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.ok(/code 3/.test(w.st.run().blocker.reason), w.st.run().blocker.reason);
});

t.test('Settle: the refusal detail logs once on entry and again only when the blocker changes', function () {
    var w = attackWorld();
    w.g2.state.grid = 55;
    w.sent.placeable = 3;
    var detail = /Bert \(1\.2\) refused at 20; own generals on the map: .*Bert \(1\.2\) at 55 in wave/;
    function details() {
        return w.H.logs().filter(function (l) { return detail.test(l.args.join(' ')); }).length;
    }
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    W.ticksFor(w, 5 * 60000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.strictEqual(details(), 1, 'once per Settle entry');
    assert.ok(/\(code 3\)$/.test(w.st.run().blocker.reason), w.st.run().blocker.reason);
    assert.ok(!logged(w, /refused at 20.*not placeable/), 'the reason stays out of the detail');
    w.sent.placeable = 7;
    tick(w);
    assert.ok(/\(code 7 GARISSON_SECTOR_IS_OWNED_BY_BANDITS\)/.test(w.st.run().blocker.reason),
        w.st.run().blocker.reason);
    assert.strictEqual(details(), 2, 'again for the new blocker');
    W.ticksFor(w, 60000);
    assert.strictEqual(details(), 2, 'not per pass');
    assert.strictEqual(w.orders.length, 0);
});

t.test('Position: a refused line reads the place code once per pass', function () {
    var w = attackWorld();
    w.g2.state.grid = 55;
    w.sent.placeable = 3;
    var cursor = w.H.host.game.gi.mMouseCursor;
    var check = cursor.CheckIfGarrisonIsPlacableInGame;
    var calls = 0;
    cursor.CheckIfGarrisonIsPlacableInGame = function (grid) {
        if (grid === 20) calls++;
        return check.apply(this, arguments);
    };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    calls = 0;
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.strictEqual(calls, 1);
});

// ---- Position on swaps and rings --------------------------------------------

// Anna and Bert stand on each other's line grid. The client refuses a grid
// an own fighter stands on, so a straight move is impossible.
[false, true].forEach(function (walk) {
    t.test('Position: a swap sends one general to the star, then both reach their grids' + (walk ? ', walking' : ''), function () {
        var w = attackWorld();
        w.auto.taken = true;
        w.auto.starKeep = true;
        w.auto.walk = walk;
        w.g1.state.grid = 20;
        w.g2.state.grid = 10;
        w.landing([500]);
        startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
        throughPosition(w, walk ? function () { w.endWalks(); } : null);
        assertSupply(w);
        assert.deepStrictEqual(starsOf(w), ['1.1']);
        assert.deepStrictEqual(moveText(w), ['1.2->20', '1.1->500', '1.1->10']);
        assert.ok(!settled(w), 'no Settle');
        assert.strictEqual(w.g1.state.grid, 10);
        assert.strictEqual(w.g2.state.grid, 20);
    });
});

t.test('Position: a ring of three sends one general to the star and settles all of them', function () {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 20, army: { Rifle: 2 } });
    var w = attackWorld({ extra: [g3] });
    writeJson(w.fs, 'C:/b/w1.txt', {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' },
        '1.3': { grid: 30, target: 300, army: { Rifle: 2 }, order: 3, name: 'Cleo' }
    });
    w.auto.taken = true;
    w.auto.starKeep = true;
    w.landing([500]);
    w.g1.state.grid = 30;
    w.g2.state.grid = 10;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(starsOf(w), ['1.1']);
    assert.ok(!settled(w), 'no Settle');
    assert.strictEqual(w.g1.state.grid, 10);
    assert.strictEqual(w.g2.state.grid, 20);
    assert.strictEqual(g3.state.grid, 30);
});

t.test('Position: a line whose target is held by a general leaving it waits and needs no star', function () {
    var w = attackWorld();
    w.auto.taken = true;
    w.g1.state.grid = 30;
    w.g2.state.grid = 10;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.2->20', '1.1->10']);
    assert.deepStrictEqual(starsOf(w), []);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a holder outside the wave is a real blocker; the free line still moves first', function () {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 10 });
    var w = attackWorld({ extra: [g3] });
    w.auto.taken = true;
    w.g1.state.grid = 55;
    w.g2.state.grid = 65;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position, loadoutKeys: { '1.1': true, '1.2': true } });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(moveText(w), ['1.2->20']);
    assertNotPlaceable(w, /^(?=[\s\S]*not placeable at 10)(?=[\s\S]*held by Cleo \(1\.3\) outside the loadout)/);
});

t.test('Position: a grid the client refuses with no holder pauses NotPlaceable after the free line moved', function () {
    var w = attackWorld();
    w.auto.taken = true;
    w.g1.state.grid = 55;
    w.g2.state.grid = 65;
    w.blocked[10] = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(moveText(w), ['1.2->20']);
    assertNotPlaceable(w, /not placeable at 10/);
});

t.test('Position: a Star line general standing on a line grid is sent to the star first', function () {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 10 });
    var w = attackWorld({ extra: [g3] });
    writeJson(w.fs, 'C:/b/s1.txt', {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.3': { grid: 0, army: {}, order: 2 }
    });
    w.auto.taken = true;
    w.auto.starKeep = true;
    w.g1.state.grid = 55;
    startRun(w, ['C:/b/s1.txt'], { step: w.S.WaveStep.Position, loadoutKeys: { '1.1': true, '1.3': true } });
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(starsOf(w), ['1.3']);
    assert.deepStrictEqual(moveText(w), ['1.1->10']);
    assert.ok(!settled(w), 'no Settle');
});

// ---- Position: a general of the loadout stands where a line must go ---------

// Anna's line is 10 and Bert's 20; both stand away from them, Cleo (1.3, in the
// loadout, no line in this wave) holds `at`.
function blockerWorld(at) {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: at });
    var w = attackWorld({ extra: [g3] });
    w.cleo = g3;
    w.auto.taken = true;
    w.auto.starKeep = true;
    w.g1.state.grid = 55;
    w.g2.state.grid = 65;
    return w;
}

t.test('Position: a loadout general with no line in this wave on a line grid is sent to the star, then the line moves', function () {
    var w = blockerWorld(10);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(starsOf(w), ['1.3'], 'the blocker goes to the star in the first round');
    assert.deepStrictEqual(moveText(w), ['1.2->20'], 'the free line moves with him');
    assert.ok(logged(w, /move aside: Cleo \(1\.3\)/), 'the log names him');
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(starsOf(w), ['1.3'], 'one order only');
    assert.deepStrictEqual(moveText(w), ['1.2->20', '1.1->10']);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: an overlapping (not exact) loadout general is sent to the star', function () {
    var la = cell(0, 0), lb = cell(12, 0), near = cell(2, 0);
    var w = geoWorld([{ name: 'Anna', line: la, at: cell(0, 8) }, { name: 'Bert', line: lb, at: cell(12, 8) }], null,
        [{ name: 'Cleo', at: near }]);
    w.reach = true;
    w.auto.starKeep = true;
    assert.strictEqual(overlaps(w, near, la), true, 'Cleo overlaps Anna\'s line grid');
    assert.notStrictEqual(near, la);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(starsOf(w), ['1.3']);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb], 'the free line moves with him');
    assert.ok(logged(w, /move aside: Cleo \(1\.3\)/));
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(starsOf(w), ['1.3']);
    assert.deepStrictEqual(moveText(w), ['1.2->' + lb, '1.1->' + la]);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a loadout general whose only line is in a later wave, on a line grid, is sent to the star', function () {
    var w = blockerWorld(10);
    writeJson(w.fs, 'C:/b/w2.txt', {
        '1.3': { grid: 30, target: 300, army: { Rifle: 1 }, order: 1, name: 'Cleo' }
    });
    startRun(w, ['C:/b/w1.txt', 'C:/b/w2.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(starsOf(w), ['1.3']);
    throughPosition(w);
    assertSupply(w);
    assert.deepStrictEqual(moveText(w), ['1.2->20', '1.1->10']);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: a holder outside the loadout overlapping a line grid is a blocker, named in the reason', function () {
    var la = cell(0, 0), lb = cell(12, 0), near = cell(2, 0);
    var w = geoWorld([{ name: 'Anna', line: la, at: cell(0, 8) }, { name: 'Bert', line: lb, at: cell(12, 8) }], null,
        [{ name: 'Cleo', at: near }]);
    w.reach = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position, loadoutKeys: { '1.1': true, '1.2': true } });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(starsOf(w), []);
    assertNotPlaceable(w, /held by Cleo \(1\.3\) outside the loadout/);
});

t.test('Position: a busy loadout blocker is not moved and is named', function () {
    var w = blockerWorld(10);
    w.cleo.state.task = { type: w.code.attack };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(starsOf(w), []);
    assert.ok(/held by Cleo \(1\.3\) who cannot move/.test(w.st.run().blocker.reason), w.st.run().blocker.reason);
});

t.test('Position: a loadout blocker already on his way to the star gets no second order', function () {
    var w = blockerWorld(10);
    w.cleo.state.task = { type: w.code.star };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    pass(w);
    pass(w);
    assert.deepStrictEqual(starsOf(w), [], 'no order to 1.3');
    assert.deepStrictEqual(moveText(w), ['1.2->20']);
    assertPositionRunning(w, 'he is only waited for');
    assert.ok(/moving aside/.test(busyText(w)), 'busy: ' + busyText(w));
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: two lines of this wave too close is a template conflict, nobody moves', function () {
    var la = cell(0, 0), lb = cell(2, 0);
    var w = geoWorld([{ name: 'Anna', line: la, at: cell(0, 8) }, { name: 'Bert', line: lb, at: lb }], null);
    w.reach = true;
    assert.strictEqual(overlaps(w, la, lb), true, 'the two line grids overlap');
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(starsOf(w), []);
    assertNotPlaceable(w, /too close to Bert \(1\.2\) on his own grid/);
});

t.test('Position: with the map width unknown only an exact holder is moved', function () {
    var w = blockerWorld(11);
    w.auto.taken = false;
    w.blocked[10] = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(starsOf(w), []);
    assertNotPlaceable(w, /not placeable at 10/);
});

t.test('Position: a code 7 refusal moves nobody', function () {
    var w = blockerWorld(10);
    w.auto.taken = false;
    w.sent.placeable = 7;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(starsOf(w), []);
    assert.ok(/code 7/.test(w.st.run().blocker.reason), w.st.run().blocker.reason);
});

t.test('Position: a loadout general on the only landing field is starred so the hop can land', function () {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 500 });
    var w = attackWorld({ extra: [g3] });
    w.g1.state.grid = 0;
    w.g2.state.grid = 0;
    w.landing([500]);
    w.auto.starKeep = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(starsOf(w), ['1.3'], 'Cleo leaves the field first');
    throughPosition(w);
    assertSupply(w);
    assert.ok(moveText(w).indexOf('1.1->500') >= 0 || moveText(w).indexOf('1.2->500') >= 0, 'a hop lands on 500: ' + moveText(w));
    assert.ok(!logged(w, /no free landing field/), 'no Settle on the landing field');
});

t.test('Position: a holder of the only landing field outside the loadout keeps the no-free-field reason', function () {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 500 });
    var w = attackWorld({ extra: [g3] });
    w.g1.state.grid = 0;
    w.g2.state.grid = 0;
    w.landing([500]);
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position, loadoutKeys: { '1.1': true, '1.2': true } });
    throughPosition(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.deepStrictEqual(starsOf(w), []);
    assertNotPlaceable(w, /no free landing field/);
});

t.test('Position: two lines whose grids overlap each other\'s general close a ring and one steps aside', function () {
    var la = cell(0, 0), lb = cell(6, 0), xa = cell(4, 0), xb = cell(2, 0), f = cell(0, 10);
    var w = geoWorld([{ name: 'Anna', line: la, at: xa }, { name: 'Bert', line: lb, at: xb }], [f]);
    w.reach = true;
    w.auto.starKeep = true;
    assert.strictEqual(overlaps(w, xa, lb), true, 'Anna overlaps Bert\'s line grid');
    assert.strictEqual(overlaps(w, xb, la), true, 'Bert overlaps Anna\'s line grid');
    assert.strictEqual(overlaps(w, xa, la), false, 'Anna is clear of her own grid');
    assert.strictEqual(overlaps(w, xb, lb), false, 'Bert is clear of his own grid');
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.deepStrictEqual(starsOf(w), ['1.1'], 'the lower-index line steps aside');
    assert.ok(logged(w, /step aside/), 'logged as a step aside');
    throughPosition(w);
    assertSupply(w);
    assert.ok(!settled(w), 'no Settle');
});

t.test('Position: the landing walk skips a field a line grid already takes', function () {
    var g3 = AC.general({ uid: '1.3', name: 'Cleo', grid: 10 });
    var g4 = AC.general({ uid: '1.4', name: 'Dora', grid: 500 });
    var w = attackWorld({ extra: [g3, g4] });
    w.g1.state.grid = 0;
    w.g2.state.grid = 0;
    w.landing([10, 500]);
    w.auto.starKeep = true;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Position });
    pass(w);
    assert.ok(starsOf(w).indexOf('1.4') >= 0, 'Dora, who holds the field the hop can take, is starred: ' + starsOf(w));
    throughPosition(w);
    assert.ok(moveText(w).indexOf('1.1->500') >= 0 || moveText(w).indexOf('1.2->500') >= 0, 'a hop lands on 500: ' + moveText(w));
});

t.test('Gate: a recovering field general waits and is logged by name, not as a raw code', function () {
    var w = attackWorld();
    w.g1.state.task = { type: w.code.recover };
    startRun(w, ['C:/b/w1.txt']);
    tick(w);
    w.t += 3600000;
    tick(w);
    assert.strictEqual(stepName(w), 'Gate');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(logged(w, /task GeneralTaskRecovering/), 'named');
    assert.ok(!logged(w, /raw 6/), 'not raw');
});

// ---- Supply / Load ----------------------------------------------------------

t.test('Supply/Load: covered raises once per differing line and none for a matching one', function () {
    var w = attackWorld();
    w.g2.state.army = { Rifle: 1 };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Supply });
    tick(w);
    assert.strictEqual(stepName(w), 'Load');
    tick(w);
    assert.strictEqual(stepName(w), 'Verify');
    play(w);
    assert.deepStrictEqual(w.raises, ['1.2']);
    assert.deepStrictEqual(plain(w.g2.state.army), { Rifle: 3 });
    tick(w);
    assert.strictEqual(stepName(w), 'Reach');
    assert.strictEqual(w.unloads.length, 0);
});

t.test('Supply: short with an idle donor outside the wave unloads only that donor, then Load', function () {
    var donor = AC.general({ uid: '1.4', name: 'Dora', grid: 40, army: { Rifle: 6 } });
    var useless = AC.general({ uid: '1.5', name: 'Emil', grid: 50, army: { Bow: 9 } });
    var w = attackWorld({ extra: [donor, useless] });
    w.free = {};
    w.g2.state.army = {};
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Supply });
    tick(w);
    assert.strictEqual(stepName(w), 'Unload');
    assert.deepStrictEqual(plain(w.st.run().donors), ['1.4']);
    tick(w);
    play(w);
    assert.deepStrictEqual(w.unloads, ['1.4']);
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
    tick(w);
    assert.strictEqual(stepName(w), 'Load');
    assert.deepStrictEqual(w.unloads, ['1.4']);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

t.test('Supply: short on the whole island pauses TroopsShort listing units, with no send', function () {
    var w = attackWorld();
    w.free = { Rifle: 1 };
    w.g2.state.army = {};
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Supply });
    tick(w);
    // A short read inside the hold may be lag: nothing is paused yet.
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.TroopsShort);
    assert.ok(r.pause.message.indexOf(w.S.core.army.text({ Rifle: 2 })) >= 0, r.pause.message);
    assert.strictEqual(w.raises.length + w.unloads.length + w.orders.length, 0);
    assert.strictEqual(w.pending.length, 0);
});

t.test('Verify: a mismatch twice pauses LoadMismatch', function () {
    var w = attackWorld();
    w.auto.raise = false;
    w.g2.state.army = { Rifle: 1 };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Load });
    tick(w);
    play(w);
    // Inside the hold a mismatch neither retries nor counts.
    tick(w);
    assert.strictEqual(stepName(w), 'Verify');
    assert.strictEqual(w.st.run().rounds, 0);
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    tick(w);
    assert.strictEqual(stepName(w), 'Load');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    tick(w);
    play(w);
    w.t += w.S.modules.adventures.loader.READ_LAG_MS;
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.LoadMismatch);
    assert.ok(/: Bert \(1\.2\) /.test(r.pause.message), r.pause.message);
    // Two rounds of one raise, each sent at most twice by the attempt runner.
    assert.ok(w.raises.length >= 2 && w.raises.length <= 4, String(w.raises.length));
});


// ---- Supply: a wave waits for troops that are still in the game --------------

function ldr(w) { return w.S.modules.adventures.loader; }

function busyOn(g, w) { g.state.task = { type: w.code.attack }; }

// A wave short by 3 Rifle on the whole island: the free pool is empty and
// Bert holds nothing. extra lists further generals; opts goes to startRun.
function shortWorld(extra, opts) {
    var w = attackWorld({ extra: extra || [] });
    w.free = {};
    w.g2.state.army = {};
    startRun(w, ['C:/b/w1.txt'], Object.assign({ step: w.S.WaveStep.Supply }, opts || {}));
    return w;
}

// Turns the stuck step limit off, for tests that watch a Supply wait past it:
// they cover the wait itself, not the zone trip it would start.
function noTrip(w) {
    w.S.kernel.settings.write('adventures', { lastDir: '', stuckMinutes: 0 });
}

function otherGeneral(uid, name, army, o) {
    return AC.general(Object.assign({ uid: uid, name: name, grid: 40, army: army }, o || {}));
}

function assertWaiting(w) {
    assertSupply(w);
    assert.ok(w.st.current().busy, 'a busy record');
    assert.strictEqual(w.raises.length + w.unloads.length + w.orders.length, 0);
}

function assertTroopsShort(w) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status + ' at ' + stepName(w));
    assert.strictEqual(r.pause.reason, w.S.RunPause.TroopsShort, r.pause.reason + ': ' + r.pause.message);
}

t.test('Supply: short with a busy donor waits past any window, unloads once idle', function () {
    var donor = otherGeneral('1.4', 'Dora', { Rifle: 6 });
    var w = shortWorld([donor]);
    noTrip(w);
    busyOn(donor, w);
    tick(w);
    assertWaiting(w);
    assert.ok(logged(w, /Dora \(1\.4\) busy, troops short: .*, waited /), 'the wait is logged');
    W.ticksFor(w, 4 * 3600000);
    assertWaiting(w);
    assert.ok(w.t >= 4 * 3600000 + ldr(w).READ_MAX_MS);
    donor.state.task = null;
    tick(w);
    assert.strictEqual(stepName(w), 'Unload');
    assert.ok(!logged(w, /every general idle/), 'a covering donor needs no re-arm');
    tick(w);
    play(w);
    assert.deepStrictEqual(w.unloads, ['1.4']);
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
    tick(w);
    assert.strictEqual(stepName(w), 'Load');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

t.test('Supply: a busy general holding no short type still waits, then TroopsShort after the hold', function () {
    var other = otherGeneral('1.5', 'Emil', { Bow: 9 });
    var w = shortWorld([other]);
    noTrip(w);
    busyOn(other, w);
    tick(w);
    assertWaiting(w);
    W.ticksFor(w, 3 * 3600000);
    assertWaiting(w);
    other.state.task = null;
    tick(w);
    assert.ok(logged(w, /Supply -> Supply \(every general idle\)/), 'the wait ended and re-armed');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    tick(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'the first idle read is inside the hold');
    w.t += ldr(w).READ_LAG_MS;
    tick(w);
    assertTroopsShort(w);
});

t.test('Supply: a busy general outside the loadout counts, a foreign one does not', function () {
    var keys = { loadoutKeys: { '1.1': true, '1.2': true } };
    var cases = [
        ['fighting', {}, function (g, w) { busyOn(g, w); }, true],
        ['travelling', { travelling: true }, function () {}, true],
        ['moving', {}, function (g, w) { g.state.task = { type: w.code.move, newGrid: 5 }; }, true],
        ['foreign', { playerId: 2 }, function (g, w) { busyOn(g, w); }, false]
    ];
    cases.forEach(function (c) {
        var x = otherGeneral('1.6', 'Frieda', {}, c[1]);
        var w = shortWorld([x], keys);
        c[2](x, w);
        tick(w);
        if (c[3]) {
            assertWaiting(w);
            assert.ok(logged(w, /Frieda \(1\.6\) busy/), c[0]);
        } else {
            assert.ok(!w.st.current().busy, c[0] + ': no wait');
            w.t += ldr(w).READ_LAG_MS;
            tick(w);
            assertTroopsShort(w);
        }
    });
});

t.test('Supply: a partial idle donor is not unloaded while a general is busy', function () {
    var part = otherGeneral('1.4', 'Dora', { Rifle: 1 });
    var other = otherGeneral('1.5', 'Emil', {});
    var w = shortWorld([part, other]);
    noTrip(w);
    busyOn(other, w);
    tick(w);
    W.ticksFor(w, 3600000);
    assertWaiting(w);
    assert.strictEqual(w.unloads.length, 0);
    assert.deepStrictEqual(plain(part.state.army), { Rifle: 1 });
    other.state.task = null;
    tick(w);
    tick(w);
    assert.strictEqual(stepName(w), 'Unload', 'with everyone idle the partial donor goes');
});

t.test('Supply: partial donors with all idle unload, then TroopsShort names the rest', function () {
    var part = otherGeneral('1.4', 'Dora', { Rifle: 1 });
    var w = shortWorld([part]);
    tick(w);
    assert.strictEqual(stepName(w), 'Unload');
    tick(w);
    play(w);
    assert.deepStrictEqual(w.unloads, ['1.4']);
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
    tick(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'inside the read lag');
    w.t += ldr(w).READ_LAG_MS;
    tick(w);
    assertTroopsShort(w);
    assert.ok(w.st.run().pause.message.indexOf(w.S.core.army.text({ Rifle: 2 })) >= 0, w.st.run().pause.message);
});

t.test('Supply: an idle donor that covers unloads at once while another is busy', function () {
    var donor = otherGeneral('1.4', 'Dora', { Rifle: 6 });
    var other = otherGeneral('1.5', 'Emil', {});
    var w = shortWorld([donor, other]);
    busyOn(other, w);
    tick(w);
    assert.strictEqual(stepName(w), 'Unload');
    assert.deepStrictEqual(plain(w.st.run().donors), ['1.4']);
    assert.ok(!w.st.current().busy);
});

t.test('Supply: past MAX_UNLOAD_CYCLES a wave keeps unloading while a donor is left', function () {
    var donor = otherGeneral('1.4', 'Dora', { Rifle: 6 });
    var w = shortWorld([donor]);
    w.st.run().cycles = ldr(w).MAX_UNLOAD_CYCLES;
    w.t += ldr(w).READ_LAG_MS;
    tick(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.strictEqual(stepName(w), 'Unload');
    assert.strictEqual(w.st.run().cycles, ldr(w).MAX_UNLOAD_CYCLES + 1);
    tick(w);
    play(w);
    assert.deepStrictEqual(w.unloads, ['1.4']);
});

t.test('Supply: a general back with no troops ends in TroopsShort, and so does one gone from the list', function () {
    var back = otherGeneral('1.4', 'Dora', { Rifle: 6 });
    var w = shortWorld([back]);
    busyOn(back, w);
    tick(w);
    assertWaiting(w);
    back.state.task = null;
    back.state.army = {};
    tick(w);
    tick(w);
    w.t += ldr(w).READ_LAG_MS;
    tick(w);
    assertTroopsShort(w);

    var lost = otherGeneral('1.4', 'Dora', { Rifle: 6 });
    var w2 = shortWorld([lost]);
    busyOn(lost, w2);
    tick(w2);
    assertWaiting(w2);
    w2.fighters.splice(w2.fighters.indexOf(lost), 1);
    tick(w2);
    tick(w2);
    w2.t += ldr(w2).READ_LAG_MS;
    tick(w2);
    assertTroopsShort(w2);
});

t.test('Supply: a general idle then busy again inside the hold causes no pause', function () {
    var other = otherGeneral('1.5', 'Emil', {});
    var w = shortWorld([other]);
    busyOn(other, w);
    tick(w);
    assertWaiting(w);
    other.state.task = null;
    tick(w);
    assert.ok(logged(w, /every general idle/));
    busyOn(other, w);
    tick(w);
    assertWaiting(w);
    W.ticksFor(w, 2 * ldr(w).READ_LAG_MS);
    assertWaiting(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

t.test('Supply: short on an unreadable free pool holds with no limit until the read is back', function () {
    var w = attackWorld();
    w.g2.state.army = {};
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Supply });
    var zone = w.H.host.game.zone;
    var army = zone.GetArmy;
    zone.GetArmy = function () { return null; };
    tick(w);
    assertSupply(w);
    W.ticksFor(w, ldr(w).READ_MAX_MS / 2);
    assertSupply(w);
    zone.GetArmy = army;
    tick(w);
    assert.strictEqual(stepName(w), 'Load', 'a read back in time clears it');

    var w2 = attackWorld();
    w2.g2.state.army = {};
    startRun(w2, ['C:/b/w1.txt'], { step: w2.S.WaveStep.Supply });
    var army2 = w2.H.host.game.zone.GetArmy;
    w2.H.host.game.zone.GetArmy = function () { return null; };
    tick(w2);
    W.ticksFor(w2, 3 * ldr(w2).READ_MAX_MS);
    var r = w2.st.run();
    assert.strictEqual(r.status, w2.S.RunStatus.Running, 'no pause over a bad read: ' + (r.pause && r.pause.reason));
    assert.strictEqual(w2.st.run().step, w2.S.WaveStep.Supply);
    assert.ok(/not readable/.test(w2.st.current().busy.text), w2.st.current().busy.text);
    assert.strictEqual(w2.raises.length + w2.unloads.length + w2.orders.length, 0, 'nothing sent while blind');
    w2.H.host.game.zone.GetArmy = army2;
    tick(w2);
    assert.strictEqual(stepName(w2), 'Load', 'the read back moves it on');
});

t.test('Supply: a wave general\'s surplus is unloaded and the wave loads', function () {
    var w = attackWorld();
    w.free = {};
    w.g1.state.army = { Rifle: 10 };
    w.g2.state.army = {};
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Supply });
    for (var i = 0; i < 12 && stepName(w) !== 'Reach' && w.st.run().status === w.S.RunStatus.Running; i++) {
        tick(w);
        play(w);
        w.t += ldr(w).READ_LAG_MS;
    }
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, JSON.stringify(w.st.run().pause));
    assert.strictEqual(stepName(w), 'Reach');
    assert.deepStrictEqual(w.unloads, ['1.1']);
    assert.strictEqual(w.g1.state.army.Rifle, 5);
});

t.test('Verify: short with a busy general goes back to Supply and waits, no LoadMismatch', function () {
    var other = otherGeneral('1.5', 'Emil', {});
    var w = attackWorld({ extra: [other] });
    w.free = {};
    w.g2.state.army = { Rifle: 1 };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Load });
    busyOn(other, w);
    tick(w);
    play(w);
    tick(w);
    assert.strictEqual(stepName(w), 'Verify');
    w.t += ldr(w).READ_LAG_MS;
    tick(w);
    assert.strictEqual(stepName(w), 'Supply');
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    tick(w);
    assertWaiting(w);
    other.state.task = null;
    tick(w);
    tick(w);
    w.t += ldr(w).READ_LAG_MS;
    tick(w);
    assertTroopsShort(w);
});

t.test('Resume of a TroopsShort with a general still busy waits', function () {
    var other = otherGeneral('1.5', 'Emil', {});
    var w = shortWorld([other]);
    tick(w);
    w.t += ldr(w).READ_LAG_MS;
    tick(w);
    assertTroopsShort(w);
    busyOn(other, w);
    w.st.resume();
    for (var i = 0; i < 6 && !w.st.current().busy; i++) {
        tick(w);
        play(w);
    }
    assertSupply(w);
    var b = w.st.current().busy;
    assert.ok(b, 'a busy record');
    assert.strictEqual(b.step, w.st.run().step);
    assert.strictEqual(b.key, '1.5');
});

// ---- Reach / Settle ---------------------------------------------------------

t.test('Settle: unreachable while a fighter attacks stays in Settle', function () {
    var fighting = AC.general({ uid: '1.6', grid: 60 });
    var w = attackWorld({ extra: [fighting] });
    fighting.state.task = { type: w.code.attack };
    w.sent.pathLen = 0;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    for (var i = 0; i < 5; i++) tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running);
    assert.strictEqual(stepName(w), 'Settle');
    assert.strictEqual(r.settledAt, null);
    assert.strictEqual(r.settleFrom, w.S.WaveStep.Reach);
});

t.test('watcher: a finished non-last quest is claimed, the last never', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.quests = [
        { key: 'q1', name: 'Scout', finished: true, last: false },
        { key: 'q9', name: 'Final', finished: true, last: true },
        { key: 'q2', name: 'Open', finished: false, last: false }
    ];
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    for (var i = 0; i < 4; i++) { tick(w); play(w); }
    assert.deepStrictEqual(w.claims.map(function (c) { return c.key; }), ['q1']);
    assert.ok(!w.claims[0].opts || !w.claims[0].opts.allowLast);
    assert.ok(w.H.logs().some(function (l) { return /quest Scout claimed/.test(l.args.join(' ')); }));
});

t.test('watcher: claims nothing while the viewed zone is not the run island', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.quests = [{ key: 'q1', name: 'Scout', finished: true, last: false }];
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE + 1;
    // The plan runs directly: the scheduler would not even call it here.
    w.S.kernel._currentModule = 'adventures';
    w.mod.plan({});
    w.S.kernel._currentModule = null;
    play(w);
    // A step that runs on any zone is ticked off the island as well.
    w.st.go(w.S.RunStep.LastQuest, 'test');
    for (var i = 0; i < 3; i++) { tick(w); play(w); }
    assert.deepStrictEqual(w.claims.map(function (c) { return c.key; }), []);
    // Back on the island the same quest is claimed.
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE;
    w.st.go(w.S.WaveStep.Reach, 'test');
    tick(w);
    play(w);
    assert.deepStrictEqual(w.claims.map(function (c) { return c.key; }), ['q1']);
});

function readKeys(w) {
    return w.reads.map(function (r) { return r.key; });
}

t.test('watcher: an unread quest is read before any claim', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.quests = [
        { key: 'q1', name: 'Scout', unread: true, finished: false, last: false },
        { key: 'q2', name: 'Open', finished: true, last: false }
    ];
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    play(w);
    assert.deepStrictEqual(readKeys(w), ['q1']);
    assert.strictEqual(w.claims.length, 0, 'one action per plan: the read goes first');
    for (var i = 0; i < 4; i++) { tick(w); play(w); }
    assert.deepStrictEqual(readKeys(w), ['q1']);
    assert.deepStrictEqual(w.claims.map(function (c) { return c.key; }), ['q2']);
    assert.ok(w.H.logs().some(function (l) { return /quest Scout read/.test(l.args.join(' ')); }));
});

t.test('watcher: an unread last quest is read', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.quests = [{ key: 'q9', name: 'Final', unread: true, finished: false, last: true }];
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    for (var i = 0; i < 3; i++) { tick(w); play(w); }
    assert.deepStrictEqual(readKeys(w), ['q9']);
    assert.strictEqual(w.claims.length, 0);
});

t.test('watcher: a failed read retries after QUEST_RETRY_MS and never pauses', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.auto.readFails = true;
    w.quests = [{ key: 'q1', name: 'Scout', unread: true, finished: false, last: false }];
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    play(w);
    assert.strictEqual(w.reads.length, 1);
    // Below the retry time no second read goes out.
    var retry = w.S.modules.adventures.watcher.QUEST_RETRY_MS;
    W.ticksFor(w, retry - 20000);
    play(w);
    assert.strictEqual(w.reads.length, 1, 'still waiting for the retry');
    W.ticksFor(w, retry + 60000);
    play(w);
    assert.ok(w.reads.length >= 2, 'read again after the retry time: ' + w.reads.length);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
});

t.test('watcher: a quest that turns unread later is read on a later plan', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.quests = [{ key: 'q1', name: 'Scout', unread: false, finished: false, last: false }];
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    for (var i = 0; i < 2; i++) { tick(w); play(w); }
    assert.strictEqual(w.reads.length, 0);
    w.quests[0].unread = true;
    tick(w);
    play(w);
    assert.deepStrictEqual(readKeys(w), ['q1']);
});

t.test('watcher: reads nothing while the viewed zone is not the run island', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.quests = [{ key: 'q1', name: 'Scout', unread: true, finished: false, last: false }];
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE + 1;
    w.S.kernel._currentModule = 'adventures';
    w.mod.plan({});
    w.S.kernel._currentModule = null;
    play(w);
    w.st.go(w.S.RunStep.LastQuest, 'test');
    for (var i = 0; i < 3; i++) { tick(w); play(w); }
    assert.deepStrictEqual(readKeys(w), []);
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE;
    w.st.go(w.S.WaveStep.Reach, 'test');
    tick(w);
    play(w);
    assert.deepStrictEqual(readKeys(w), ['q1']);
});

t.test('Settle: an unread quest keeps the island unsettled', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    w.S.modules.adventures.watcher.unread = function () { return [{ key: 'q1' }]; };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    for (var i = 0; i < 4; i++) tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    assert.strictEqual(w.st.run().settledAt, null);

    var w2 = attackWorld();
    w2.sent.pathLen = 0;
    w2.S.modules.adventures.watcher.unread = function () { return []; };
    startRun(w2, ['C:/b/w1.txt'], { step: w2.S.WaveStep.Reach });
    tick(w2);
    tick(w2);
    assert.strictEqual(typeof w2.st.run().settledAt, 'number');
});

t.test('Settle: a path that appears goes back to Reach and on to Attack', function () {
    var fighting = AC.general({ uid: '1.6', grid: 60 });
    var w = attackWorld({ extra: [fighting] });
    fighting.state.task = { type: w.code.attack };
    w.sent.pathLen = 0;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    w.sent.pathLen = 1;
    tick(w);
    assert.strictEqual(stepName(w), 'Reach');
    assert.strictEqual(w.st.run().blocker, null);
    tick(w);
    assert.strictEqual(stepName(w), 'Attack');
});

t.test('Settle: still unreachable after SETTLE_QUIET_MS of quiet pauses Unreachable naming line, general and target', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    tick(w);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    W.ticksFor(w, 20000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'the old 20 s limit is gone');
    W.ticksFor(w, w.ex.SETTLE_QUIET_MS - 30000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    W.ticksFor(w, 20000);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.Unreachable);
    assert.ok(/Anna/.test(r.pause.general) && /1\.1/.test(r.pause.general), r.pause.general);
    assert.strictEqual(r.pause.target, 100);
    assert.ok(/no path/.test(r.pause.message), r.pause.message);
    assert.strictEqual(w.orders.length, 0);
});

t.test('Settle: a battle that runs never pauses, however long it lasts', function () {
    var fighting = AC.general({ uid: '1.6', grid: 60 });
    var w = attackWorld({ extra: [fighting] });
    fighting.state.task = { type: w.code.attack };
    w.sent.pathLen = 0;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    W.ticksFor(w, 2 * w.ex.SETTLE_MAX_MS);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status + ' after 30 min of battle');
    assert.strictEqual(stepName(w), 'Settle');
    assert.strictEqual(r.settledAt, null);
    // The battle ends: the quiet time counts from there, not from the start.
    fighting.state.task = null;
    W.ticksFor(w, w.ex.SETTLE_QUIET_MS - 30000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'quiet time restarted at the end of the battle');
    W.ticksFor(w, 60000);
    assert.strictEqual(w.st.run().pause.reason, w.S.RunPause.Unreachable);
});

t.test('Settle: a quest that stays pending ends SettleTimeout after SETTLE_MAX_MS with no battle', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    // A claim that fails for ever: the watcher keeps one quest pending.
    w.S.modules.adventures.watcher.pending = function () { return [{ key: 'q1' }]; };
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    assert.strictEqual(stepName(w), 'Settle');
    W.ticksFor(w, w.ex.SETTLE_QUIET_MS + 60000);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'a pending quest is not a settled island: ' + (r.pause && r.pause.reason));
    assert.strictEqual(r.settledAt, null);
    W.ticksFor(w, w.ex.SETTLE_MAX_MS - w.ex.SETTLE_QUIET_MS - 120000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running, 'still inside 15 quiet minutes');
    W.ticksFor(w, 120000);
    r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status);
    assert.strictEqual(r.pause.reason, w.S.RunPause.SettleTimeout, r.pause.reason + ': ' + r.pause.message);
    assert.ok(/still after 15 min with no battle/.test(r.pause.message), r.pause.message);
});

t.test('Settle: a view elsewhere restarts settledAt and the time away does not count', function () {
    var w = attackWorld();
    w.sent.pathLen = 0;
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Reach });
    tick(w);
    tick(w);
    var first = w.st.run().settledAt;
    assert.strictEqual(typeof first, 'number');
    // Nobody looked for a whole quiet time: the passes stop in another zone.
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE + 1;
    w.t += w.ex.SETTLE_QUIET_MS + 10000;
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE;
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status);
    assert.strictEqual(r.settledAt, w.t, 'restarted at the first pass back');
    assert.ok(r.settledAt > first);
    W.ticksFor(w, w.ex.SETTLE_QUIET_MS - 30000);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    W.ticksFor(w, 60000);
    assert.strictEqual(w.st.run().pause.reason, w.S.RunPause.Unreachable);
});

// ---- Attack -----------------------------------------------------------------

t.test('Attack: lines go out in parsed order, each gap at least its time, buff to its camp, tagged entries', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    var t0 = w.t;
    tick(w);
    assert.strictEqual(w.pending.length, 1);
    assert.strictEqual(w.pending[0].name, w.ex.PACE_ACTION);
    play(w);
    var sends = attacksOf(w).map(function (o) { return { key: o.key, t: o.t, grid: o.grid }; });
    assert.deepStrictEqual(sends.map(function (s) { return s.key; }), ['1.1', '1.2']);
    assert.deepStrictEqual(sends.map(function (s) { return s.grid; }), [100, 200]);
    assert.strictEqual(w.buffs.length, 1);
    assert.strictEqual(w.buffs[0].grid, 300);
    assert.strictEqual(w.buffs[0].name, 'Fire');
    var r = w.st.run();
    assert.strictEqual(r.lines['1.1'].sentAt, sends[0].t);
    // At once: one pacer gap plus the attempt runner's step before the send.
    assert.ok(sends[0].t - t0 <= w.ex.PACE_MS + w.S.kernel.TIMEOUTS.QUEUE_ACTION_GAP_MS, 'first line at once');
    assert.ok(sends[1].t >= r.lines['1.1'].sentAt + 5000, 'second gap');
    assert.ok(w.buffs[0].t >= r.lines['1.2'].sentAt + 2000, 'buff gap');
    assert.ok(w.buffs[0].t > sends[1].t);
    var paces = w.entries.filter(function (e) { return e.name === w.ex.PACE_ACTION; });
    assert.ok(paces.length > 3, 'pacer re-enqueued itself');
    w.entries.forEach(function (e) { assert.strictEqual(e.moduleId, 'adventures', e.name); });
    tick(w);
    assert.strictEqual(stepName(w), 'Confirm');
    tick(w);
    assertHandedOver(w);
});

t.test('Attack: line 1 seen early still holds line 2 until line1.sentAt + time', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    var seenAt = null;
    play(w, function () {
        if (seenAt === null && w.st.run().lines['1.1'] && w.st.run().lines['1.1'].seen) seenAt = w.t;
        return attacksOf(w, '1.2').length > 0;
    });
    var r = w.st.run();
    assert.ok(seenAt !== null && seenAt < r.lines['1.1'].sentAt + 5000, 'line 1 verified inside the gap');
    assert.ok(attacksOf(w, '1.2')[0].t >= r.lines['1.1'].sentAt + 5000);
});

t.test('Attack: a pacer run while line 2 is in flight starts no second attempt', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    // Stop as soon as line 2's attempt is queued but has not run.
    play(w, function () {
        return w.pending.some(function (e) {
            return e.name === 'core.attempt' && /1\.2/.test(e.params[0].def.label) && e.params[0].sends === 0;
        });
    });
    var attempts = function () {
        return w.pending.filter(function (e) { return e.name === 'core.attempt'; }).length;
    };
    var before = attempts();
    w.S.kernel._currentModule = 'adventures';
    w.ex.pace([r.id, r.waveIndex]);
    w.S.kernel._currentModule = null;
    drain(w);
    assert.strictEqual(attempts(), before);
    play(w);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

// ---- Confirm ----------------------------------------------------------------

t.test('Confirm: every line seen moves to Gate of the next wave; the last wave hands over to PackStar', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt', 'C:/b/w2.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    play(w);
    tick(w);
    assert.strictEqual(stepName(w), 'Confirm');
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.waveIndex, 1);
    assert.strictEqual(stepName(w), 'Gate');
    assert.deepStrictEqual(plain(r.lines), {});
    // The first battles are over: both generals are idle for wave 2.
    w.g1.state.task = null;
    w.g2.state.task = null;
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w).length, 4);
});

t.test('Confirm: an attack not observed pauses AttackNotSeen; Resume re-enters Gate without resending seen lines', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    // Line 2's attack is never observed.
    var orig = w.S.core.specialists.orders.attack;
    w.S.core.specialists.orders.attack = function (key, target, grid) {
        w.auto.attack = key !== '1.2';
        return orig(key, target, grid);
    };
    tick(w);
    play(w);
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.AttackNotSeen);
    assert.ok(/1\.2/.test(r.pause.general), r.pause.general);
    assert.strictEqual(r.pause.target, 200);
    assert.strictEqual(r.lines['1.1'].seen, true);

    w.S.core.specialists.orders.attack = orig;
    w.auto.attack = true;
    w.S.modules.adventures.run.resume();
    assert.strictEqual(stepName(w), 'Gate');
    assert.strictEqual(w.st.run().lines['1.2'].sentAt, null);
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 1);
    assert.ok(attacksOf(w, '1.2').length >= 2);
});

// ---- Reload -----------------------------------------------------------------

// A script reload: the same files run again into the same context. The
// module namespace (run state, memory-only round) survives, the queue does
// not, and the test's handles are re-pointed at the new bundle.
function reloadBundle(w) {
    w.H = harness.reload(w.H);
    w.H.clearQueued();
    w.pending = [];
    w.S = w.H.Steward;
    w.st = w.S.modules.adventures.state;
    w.ex = w.S.modules.adventures.executor;
    w.mod = w.H.module('adventures');
    w.st.now = function () { return w.t; };
    patchCore(w);
}

// Plays the attack until line 1 went out, then reloads the script and leaves
// dropping the round to the bundle load.
function reloadAfterLine1(w) {
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    play(w, function () { return attacksOf(w, '1.1').length === 1; });
    reloadBundle(w);
    assert.strictEqual(w.st.current().round, null);
    assert.ok(w.st.run().lines['1.1'].sentAt !== null);
    assert.strictEqual(w.st.run().lines['1.1'].seen, false);
}

t.test('Reload: a line with sentAt is never resent; attacking now counts as seen', function () {
    var w = attackWorld();
    reloadAfterLine1(w);
    tick(w);
    assert.strictEqual(w.st.run().lines['1.1'].seen, true);
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 1);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

t.test('Reload: idle with the camp still there pauses AttackUnconfirmed', function () {
    var w = attackWorld();
    w.auto.attack = false;
    reloadAfterLine1(w);
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.AttackUnconfirmed);
    assert.strictEqual(r.pause.target, 100);
    assert.strictEqual(attacksOf(w).length, 1);
    assert.strictEqual(w.pending.length, 0);
});

t.test('Reload: idle with the camp gone counts as seen with a warning', function () {
    var w = attackWorld();
    w.auto.attack = false;
    reloadAfterLine1(w);
    delete w.camps[100];
    tick(w);
    assert.strictEqual(w.st.run().lines['1.1'].seen, true);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.ok(w.H.logs().some(function (l) { return l.level === 'warn' && /gone after a send before reload/.test(l.args.join(' ')); }));
    assert.strictEqual(attacksOf(w, '1.1').length, 1);
});

// Plays until line 2's attempt is queued but has not run (no send marker yet).
function playToLine2InFlight(w) {
    play(w, function () {
        return w.pending.some(function (e) {
            return e.name === 'core.attempt' && /1\.2/.test(e.params[0].def.label) && e.params[0].sends === 0;
        });
    });
}

t.test('Reload: with line 2 in flight the pacer does not stall and line 2 goes out once', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    playToLine2InFlight(w);
    assert.ok(w.st.current().round, 'a round exists');
    reloadBundle(w);
    assert.strictEqual(w.st.current().round, null);
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 1);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

// The kernel drops queue entries without any adventures code running: Steward
// Pause empties the whole queue (queue.reset), turning the module off removes
// only its own entries (queue.cancelByModule). The kernel queue is stubbed to
// capture entries, so both are applied to the captured and pending entries.
function kernelReset(w) {
    w.kernelPause();
}

function kernelCancelByModule(w, moduleId) {
    drain(w);
    w.pending = w.pending.filter(function (e) { return e.moduleId !== moduleId; });
}

// Line 2's attempt is dropped by the kernel; no reload and no dropRound run,
// so the executor itself must notice the orphaned round.
function assertOrphanedRoundRecovers(w) {
    var before = w.entries.length;
    runOut(w, 20);
    var paces = w.entries.slice(before).filter(function (e) { return e.name === w.ex.PACE_ACTION; }).length;
    assert.ok(paces < 100, 'pacer entries after the drop: ' + paces);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 1);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
}

t.test('Kernel pause: a queue reset with line 2 in flight does not stall; each line goes out once', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    playToLine2InFlight(w);
    assert.ok(w.st.current().round, 'a round exists');
    kernelReset(w);
    assert.ok(w.st.current().round, 'the kernel leaves the round in place');
    assertOrphanedRoundRecovers(w);
});

t.test('Module disable: cancelling the module queue with line 2 in flight does not stall; each line goes out once', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    playToLine2InFlight(w);
    assert.ok(w.st.current().round, 'a round exists');
    kernelCancelByModule(w, 'adventures');
    assert.strictEqual(w.pending.length, 0, 'every pending entry belongs to the module');
    assert.ok(w.st.current().round, 'the kernel leaves the round in place');
    assertOrphanedRoundRecovers(w);
});

t.test('Replace: an aborted replace drops the round; the old run still sends the in-flight line once', function () {
    var w = startWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    playToLine2InFlight(w);
    assert.ok(w.st.current().round, 'a round exists');
    // The user agrees to replace, then cancels the count prompt.
    w.H.ctx.confirm = function () { return true; };
    w.H.ctx.prompt = function () { return null; };
    assert.strictEqual(w.S.modules.adventures.run.start(w.tplId), false);
    assert.strictEqual(w.st.current().round, null);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    runOut(w);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 1);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

t.test('Resume: a pause after a sent and won attack resumes without an Unreachable pause', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    play(w, function () { return attacksOf(w, '1.1').length === 1; });
    // The camp fell to that attack; the user pauses before it was confirmed.
    delete w.camps[100];
    w.g1.state.task = null;
    w.st.pause(w.S.RunPause.User, 'paused by you');
    assert.strictEqual(w.S.modules.adventures.run.resume(), true);
    assert.strictEqual(w.st.run().lines['1.1'].sentAt, null);
    assert.strictEqual(w.st.run().lines['1.1'].sentOnce, true);
    runOut(w);
    var r = w.st.run();
    assert.notStrictEqual(r.pause && r.pause.reason, w.S.RunPause.Unreachable);
    assertHandedOver(w);
    assert.strictEqual(attacksOf(w, '1.1').length, 1);
    assert.strictEqual(attacksOf(w, '1.2').length, 1);
});

// ---- Zone -------------------------------------------------------------------

t.test('Zone: isReady is false off the run zone', function () {
    var w = attackWorld();
    startRun(w, ['C:/b/w1.txt']);
    assert.strictEqual(w.mod.isReady({ zone: { id: ZONE } }), true);
    assert.strictEqual(w.mod.isReady({ zone: { id: ZONE + 1 } }), false);
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE + 1;
    assert.strictEqual(tick(w), false);
    assert.strictEqual(stepName(w), 'Gate');
});

t.test('Zone: the pacer returns without re-enqueue off the run zone', function () {
    var w = attackWorld();
    var r = startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
    tick(w);
    w.pending = [];
    w.H.host.game.gi.mCurrentViewedZoneID = ZONE + 1;
    w.S.kernel._currentModule = 'adventures';
    w.ex.pace([r.id, r.waveIndex]);
    w.S.kernel._currentModule = null;
    assert.strictEqual(w.H.queued().length, 0);
    assert.strictEqual(w.orders.length + w.buffs.length, 0);
});

// ---- Start ------------------------------------------------------------------

// A saved template of two waves; prompt answers come from w.answers in order.
function startWorld(waveTwo) {
    var w = attackWorld();
    var H = w.H;
    writeJson(w.fs, LOADOUT, {
        '1.1': { grid: 10, army: { Rifle: 5 } },
        '1.2': { grid: 20, army: { Rifle: 3 } }
    });
    if (waveTwo) writeJson(w.fs, 'C:/b/w2.txt', waveTwo);
    H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () {
        return [A.buffEntry({ type: 'Adventure', resource: 'BlackKnights', amount: 3 })];
    };
    w.tplId = w.S.modules.adventures.templates.save({
        label: 'Black Knights', adventure: 'BlackKnights', loadout: LOADOUT,
        waves: ['C:/b/w1.txt', 'C:/b/w2.txt'], speedBuff: 'SpeedBuffDefault'
    }, 1000).id;
    w.answers = [];
    w.prompts = [];
    H.ctx.prompt = function (text, def) {
        w.prompts.push({ text: text, def: def });
        return w.answers.length ? w.answers.shift() : def;
    };
    H.ctx.confirm = function () { return true; };
    return w;
}

t.test('Start: a viewed open map asks the start wave and stores a run at its Gate', function () {
    var w = startWorld();
    w.answers = ['2', '2'];
    assert.strictEqual(w.S.modules.adventures.run.start(w.tplId), true);
    assert.strictEqual(w.prompts.length, 2);
    assert.ok(/Start at which wave of "Black Knights"\? 1\.\.2/.test(w.prompts[1].text), w.prompts[1].text);
    assert.strictEqual(w.prompts[1].def, '1');
    var r = w.st.run();
    assert.strictEqual(r.waveIndex, 1);
    assert.strictEqual(r.step, w.S.WaveStep.Gate);
    assert.strictEqual(r.status, w.S.RunStatus.Running);
    assert.strictEqual(r.zoneId, ZONE);
    assert.deepStrictEqual(plain(r.paths), ['C:/b/w1.txt', 'C:/b/w2.txt']);
    assert.strictEqual(r.loadoutPath, LOADOUT);
    assert.deepStrictEqual(plain(w.st.generalKeys(r)), ['1.1', '1.2']);
    assert.strictEqual(w.st.current().request.count, 2);
    assert.strictEqual(JSON.parse(w.fs.disk[RUN_FILE]).run.waveIndex, 1);
    assert.strictEqual(w.H.queued().length, 0);
});

t.test('Start: an invalid start wave stores nothing', function () {
    var w = startWorld();
    w.answers = ['1', '3'];
    assert.strictEqual(w.S.modules.adventures.run.start(w.tplId), false);
    assert.strictEqual(w.st.run(), null);
    assert.strictEqual(w.st.current().request, null);
    assert.ok(w.alerts.some(function (a) { return /Not a wave number/.test(a); }));
});

t.test('Start: a fatal start check stores nothing', function () {
    var w = startWorld({ '1.7': { grid: 10, target: 100, army: { Rifle: 1 }, order: 1 } });
    w.answers = ['1', '1'];
    assert.strictEqual(w.S.modules.adventures.run.start(w.tplId), false);
    assert.strictEqual(w.st.run(), null);
    assert.strictEqual(w.st.current().request, null);
    assert.ok(w.alerts.some(function (a) { return /cannot start/.test(a) && /1\.7/.test(a); }), w.alerts.join(' | '));
});

// ---- wiring -----------------------------------------------------------------

t.test('wiring: isReady is false with no run and with a paused run', function () {
    var w = attackWorld();
    assert.strictEqual(w.mod.isReady({ zone: { id: ZONE } }), false);
    startRun(w, ['C:/b/w1.txt']);
    assert.strictEqual(w.mod.isReady({ zone: { id: ZONE } }), true);
    w.st.pause(w.S.RunPause.User, 'paused by you');
    assert.strictEqual(w.mod.isReady({ zone: { id: ZONE } }), false);
});
