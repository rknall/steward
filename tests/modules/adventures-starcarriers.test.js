'use strict';

// StarAll in its carriers mode (run field starCarriers): only the carriers go
// to the star, every other general hands his troops back where he stands and
// stays on the map, so the first wave moves him straight to his grid. The
// world is the home world of tests/stubs/adventures.js ({ home: true }) with
// the run already on the island; each test starts the run at the step it is
// about, with the run fields that step reads.

var t = require('../runner');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var ZONE = W.ZONE;
var LOADOUT = W.LOADOUT;
var WAVE = 'C:/b/w1.txt';
var KEYS = { '1.1': true, '1.2': true, '1.5': true };

// A wait with no limit is held far past every limit it used to have.
var LONG_MS = 3600000;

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

// Anna (1.1, 5 Rifle on grid 10), Bert (1.2, 3 Rifle on grid 20) and the
// carrier Cara (1.5, 2 Rifle on grid 30), all on the island with an empty
// free pool. The wave sends Anna and Bert to their grids 10 and 20.
function islandWorld() {
    var g1 = gen('1.1', 'Anna', 10, { Rifle: 5 });
    var g2 = gen('1.2', 'Bert', 20, { Rifle: 3 });
    var c = gen('1.5', 'Cara', 30, { Rifle: 2 }, { carrier: true, maxUnits: 10 });
    var w = W.world({ home: true, generals: [g1, g2], free: { Rifle: 20, Bow: 0 }, settings: { retrain: true } });
    w.g1 = g1;
    w.g2 = g2;
    w.c = c;
    writeJson(w.fs, LOADOUT, {
        '1.1': { grid: 10, army: { Rifle: 5 } },
        '1.2': { grid: 20, army: { Rifle: 3 } },
        '1.5': { grid: 30, army: {} }
    });
    writeJson(w.fs, WAVE, {
        '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' },
        '1.2': { grid: 20, target: 200, army: { Rifle: 3 }, order: 2, name: 'Bert' }
    });
    w.gi = w.H.host.game.gi;
    w.adventures = [{ adventureName: 'BlackKnights', zoneID: ZONE }];
    w.lists[W.HOME].length = 0;
    [g1, g2, c].forEach(function (g) { w.place(g, ZONE); });
    w.frees[ZONE] = {};
    w.gi.visitZone(ZONE);
    return w;
}

// A run at o.step (default StarAll) on the island, carriers mode unless
// o.starCarriers is false; o.starAll as given.
function series(w, o) {
    o = o || {};
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights',
        zoneId: ZONE, paths: [WAVE], loadoutPath: LOADOUT, loadoutKeys: KEYS,
        waveIndex: 0, speedBuff: '',
        starAll: o.starAll, starCarriers: o.starCarriers !== false,
        step: o.step || w.S.RunStep.StarAll
    });
    w.st.begin({
        templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    return w.st.run();
}

// Ticks and plays pass by pass until the run is no longer Running or
// o.until(w, name) holds; o.on(w, name) runs before each pass.
function drive(w, o) {
    o = o || {};
    var max = o.max || 400;
    for (var i = 0; i < max; i++) {
        var r = w.st.run();
        if (!r || r.status !== w.S.RunStatus.Running) return i;
        var name = stepName(w);
        if (o.until && o.until(w, name)) return i;
        if (o.on) o.on(w, name);
        tick(w);
        play(w);
        w.t += 1000;
    }
    return i;
}

function at(name) {
    return function (w, n) { return n === name; };
}

// The wait the run menu names.
function waiting(w, re) {
    var b = w.st.current().busy;
    assert.ok(b && re.test(b.text), b ? b.text : 'no wait');
}

function assertStep(w, name) {
    var r = w.st.run();
    assert.strictEqual(stepName(w), name, 'step ' + stepName(w) + (r.pause ? ' (' + r.pause.message + ')' : ''));
    assert.strictEqual(r.status, w.S.RunStatus.Running, 'status ' + r.status + (r.pause ? ': ' + r.pause.message : ''));
}

function assertPaused(w, reason, re) {
    var r = w.st.run();
    assert.strictEqual(r.status, w.S.RunStatus.Paused, 'status ' + r.status + ' at ' + stepName(w));
    assert.strictEqual(r.pause.reason, reason, 'reason ' + r.pause.reason + ': ' + r.pause.message);
    if (re) assert.ok(re.test(r.pause.message), r.pause.message);
}

function starKeys(w) {
    return w.orders.filter(function (o) { return o.code === w.code.star; })
        .map(function (o) { return o.key; }).sort();
}

function movesOf(w) {
    return w.orders.filter(function (o) { return o.code === w.code.move; })
        .map(function (o) { return o.key + '->' + o.grid; });
}

// Makes the unload host call fail for every general.
function refuseUnload(w) {
    w.sent.registerDef('MilitarySystem::cMilitaryUtil', {
        SendRaiseArmyToServer: function () { throw new Error('refused'); }
    });
}

// The inventory reads g's class as lost (null), the way a carrier flag that
// throws between the list read and the inventory's own class read leaves it.
function hideClass(w, g) {
    var sp = w.S.core.specialists;
    var classify = sp.classify;
    sp.classify = function (spec) {
        return spec === g ? null : classify.apply(this, arguments);
    };
    return function () { sp.classify = classify; };
}

// ---- StarAll, carriers mode -------------------------------------------------

t.test('carriers: only the carrier is starred, the generals unload on their grids', function () {
    var w = islandWorld();
    series(w);
    drive(w, { until: at('Horseshoe') });
    assertStep(w, 'Horseshoe');
    assert.deepStrictEqual(starKeys(w), ['1.5']);
    assert.deepStrictEqual(w.unloads.slice().sort(), ['1.1', '1.2']);
    assert.ok(w.c.state.grid <= 0, 'carrier at the star: ' + w.c.state.grid);
    assert.deepStrictEqual(plain(w.c.state.army), {});
    assert.strictEqual(w.g1.state.grid, 10);
    assert.strictEqual(w.g2.state.grid, 20);
    assert.deepStrictEqual(plain(w.g1.state.army), {});
    assert.deepStrictEqual(plain(w.g2.state.army), {});
    assert.strictEqual(w.frees[ZONE].Rifle, 10);
});

t.test('carriers: an already-empty general on his grid gets no order', function () {
    var w = islandWorld();
    w.g2.state.army = {};
    series(w);
    drive(w, { until: at('Horseshoe') });
    assertStep(w, 'Horseshoe');
    assert.deepStrictEqual(w.unloads, ['1.1']);
    assert.deepStrictEqual(starKeys(w), ['1.5']);
    assert.strictEqual(w.g2.state.grid, 20);
});

t.test('carriers: a busy general is not unloaded while busy and does not pause; once idle he is', function () {
    var w = islandWorld();
    w.g1.state.task = { type: w.code.move, newGrid: 10 };
    series(w);
    for (var i = 0; i < 20; i++) {
        tick(w);
        play(w);
        w.t += 1000;
    }
    assertStep(w, 'StarAll');
    assert.strictEqual(w.unloads.indexOf('1.1'), -1, 'no unload while busy');
    assert.ok(w.unloads.indexOf('1.2') >= 0, 'the idle general is unloaded meanwhile');
    assert.deepStrictEqual(starKeys(w), ['1.5'], 'the carrier is starred meanwhile');
    w.g1.state.task = null;
    drive(w, { until: at('Horseshoe') });
    assertStep(w, 'Horseshoe');
    assert.ok(w.unloads.indexOf('1.1') >= 0, 'unloaded once idle');
    assert.deepStrictEqual(plain(w.g1.state.army), {});
});

t.test('carriers: an unread class holds the pass on a read wait with no order; read, it goes on', function () {
    var w = islandWorld();
    var restore = hideClass(w, w.g1);
    series(w);
    tick(w);
    play(w);
    W.ticksFor(w, LONG_MS);
    play(w);
    assertStep(w, 'StarAll');
    waiting(w, /class of Anna/);
    assert.deepStrictEqual(starKeys(w), [], 'no star order');
    assert.deepStrictEqual(w.unloads, [], 'no unload order');
    restore();
    drive(w, { until: at('Horseshoe') });
    assertStep(w, 'Horseshoe');
    assert.deepStrictEqual(starKeys(w), ['1.5']);
    assert.deepStrictEqual(w.unloads.slice().sort(), ['1.1', '1.2']);
});

t.test('carriers: a refused unload pauses UnloadFailed naming the general', function () {
    var w = islandWorld();
    w.g2.state.army = {};
    refuseUnload(w);
    series(w);
    drive(w, { max: 300 });
    assertPaused(w, w.S.RunPause.UnloadFailed, /^unload Anna \(1\.1\) failed: /);
    assert.strictEqual(stepName(w), 'StarAll');
});

t.test('carriers: a refused star pauses StarFailed naming the carrier', function () {
    var w = islandWorld();
    w.g1.state.army = {};
    w.g2.state.army = {};
    var send = w.gi.SendServerAction;
    w.gi.SendServerAction = function (id, p1) {
        if (p1 === w.code.star) throw new Error('refused');
        return send.apply(this, arguments);
    };
    series(w);
    drive(w, { max: 300 });
    assertPaused(w, w.S.RunPause.StarFailed, /^star Cara \(1\.5\) failed: /);
    assert.strictEqual(stepName(w), 'StarAll');
});

t.test('carriers: with starAll off the step is skipped and nobody gets an order', function () {
    var w = islandWorld();
    series(w, { starAll: false });
    tick(w);
    play(w);
    assertStep(w, 'Horseshoe');
    assert.deepStrictEqual(starKeys(w), []);
    assert.deepStrictEqual(w.unloads, []);
});

// ---- the first wave after the carriers mode ------------------------------------

t.test('carriers: wave 1 moves the unloaded generals straight to their grids, no star order', function () {
    var w = islandWorld();
    w.g1.state.army = {};
    w.g2.state.army = {};
    w.g1.state.grid = 500;
    w.g2.state.grid = 501;
    w.c.state.army = {};
    w.c.state.grid = 0;
    w.frees[ZONE] = { Rifle: 10 };
    w.landing([500, 501, 502]);
    series(w, { step: w.S.WaveStep.Gate });
    drive(w, { until: at('Supply') });
    assertStep(w, 'Supply');
    assert.deepStrictEqual(movesOf(w).sort(), ['1.1->10', '1.2->20']);
    assert.deepStrictEqual(starKeys(w), []);
});

// ---- run file ----------------------------------------------------------------

t.test('carriers: a run read back from its file keeps starCarriers', function () {
    var w = islandWorld();
    series(w);
    w.st.save();
    var w2 = W.world({ fs: w.fs, home: true });
    w2.mod.boot();
    assert.ok(w2.st.run(), 'the run came back from the file');
    assert.strictEqual(w2.st.run().starCarriers, true);
    assert.notStrictEqual(w2.st.run().starAll, false);
});
