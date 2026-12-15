'use strict';

// Buff and production host members are read once per use: the AIR bridge can
// show a member as a function and then as undefined on the next read, so a
// check and a call that each read the member can disagree. Each group checks
// (a) the good path reads the member exactly once, (b) a member gone from the
// first read gives the old fallback without a throw or a warning, and (c) a
// member that vanishes right after a good read still gives the good value.

var t = require('../runner');
var harness = require('../harness');
var specStubs = require('../stubs/specialists');

var assert = t.assert;

function boot() {
    return harness.boot({ sections: ['kernel', 'core'] });
}

function warnings(H) {
    return H.logs().filter(function (l) { return l.level === 'warn' || l.level === 'error'; });
}

// ---- isBuffRunning -----------------------------------------------------------

function runningSetup() {
    var H = boot();
    var mgr = { isBuffRunning: function () { return true; } };
    H.host.game.gi.mZoneBuffManager = mgr;
    return { H: H, mgr: mgr, buffs: H.Steward.core.buffs };
}

t.test('isRunning reads isBuffRunning once on the good path', function () {
    var s = runningSetup();
    var f = specStubs.flipAfter(s.mgr, 'isBuffRunning', 5);
    assert.strictEqual(s.buffs.isRunning('B'), true);
    assert.strictEqual(f.reads(), 1);
});

t.test('isRunning is unknown (null, not false) when isBuffRunning is gone', function () {
    var s = runningSetup();
    specStubs.flipAfter(s.mgr, 'isBuffRunning', 0);
    assert.strictEqual(s.buffs.isRunning('B'), null);
    assert.strictEqual(warnings(s.H).length, 0);
});

t.test('isRunning keeps the answer when isBuffRunning vanishes after the read', function () {
    var s = runningSetup();
    specStubs.flipAfter(s.mgr, 'isBuffRunning', 1);
    assert.strictEqual(s.buffs.isRunning('B'), true);
});

// ---- GetBuffType -------------------------------------------------------------

function typeSetup() {
    var H = boot();
    var def = { GetBuffType: function () { return 7; } };
    var game = H.host.game;
    game.def = function (name) {
        return name === 'global' ? { map_BuffName_BuffDefinition: { B: def } } : null;
    };
    return { H: H, def: def, buffs: H.Steward.core.buffs };
}

t.test('buffTypeOf reads GetBuffType once; gone gives null; vanishing after keeps the type', function () {
    var s = typeSetup();
    var f = specStubs.flipAfter(s.def, 'GetBuffType', 5);
    assert.strictEqual(s.buffs.buffTypeOf('B'), 7);
    assert.strictEqual(f.reads(), 1);
    f.restore();

    var g = specStubs.flipAfter(s.def, 'GetBuffType', 0);
    assert.strictEqual(s.buffs.buffTypeOf('B'), null);
    g.restore();

    specStubs.flipAfter(s.def, 'GetBuffType', 1);
    assert.strictEqual(s.buffs.buffTypeOf('B'), 7);
    assert.strictEqual(warnings(s.H).length, 0);
});

// ---- IsProductionActive ------------------------------------------------------

t.test('isActive reads IsProductionActive once; gone gives null; vanishing after keeps the value', function () {
    var P = boot().Steward.core.production;
    var b = { IsProductionActive: function () { return true; } };
    var f = specStubs.flipAfter(b, 'IsProductionActive', 5);
    assert.strictEqual(P.isActive(b), true);
    assert.strictEqual(f.reads(), 1);
    f.restore();

    var g = specStubs.flipAfter(b, 'IsProductionActive', 0);
    assert.strictEqual(P.isActive(b), null);
    g.restore();

    var h = specStubs.flipAfter(b, 'IsProductionActive', 1);
    assert.strictEqual(P.isActive(b), true);
});

// ---- GetCosts_vector ---------------------------------------------------------

t.test('costLines reads GetCosts_vector once; gone gives null; vanishing after keeps the lines', function () {
    var P = boot().Steward.core.production;
    var holder = { GetCosts_vector: function () { return [{ name_string: 'Gold', amount: 5 }]; } };
    var f = specStubs.flipAfter(holder, 'GetCosts_vector', 5);
    assert.strictEqual(JSON.stringify(P.costLines(holder)), JSON.stringify([{ name: 'Gold', amount: 5 }]));
    assert.strictEqual(f.reads(), 1);
    f.restore();

    specStubs.flipAfter(holder, 'GetCosts_vector', 0);
    assert.strictEqual(P.costLines(holder), null);
});

// ---- GetProductionQueue ------------------------------------------------------

function queueSetup() {
    var H = boot();
    var queue = { entries: [] };
    var zone = { GetProductionQueue: function () { return queue; } };
    H.host.game.gi.mCurrentPlayerZone = zone;
    return { H: H, zone: zone, queue: queue, P: H.Steward.core.production };
}

t.test('queueOf reads GetProductionQueue once on the good path', function () {
    var s = queueSetup();
    var f = specStubs.flipAfter(s.zone, 'GetProductionQueue', 5);
    assert.strictEqual(s.P.queueOf(0), s.queue);
    assert.strictEqual(f.reads(), 1);
});

t.test('queueOf gives null without a warning when GetProductionQueue is gone', function () {
    var s = queueSetup();
    specStubs.flipAfter(s.zone, 'GetProductionQueue', 0);
    assert.strictEqual(s.P.queueOf(0), null);
    assert.strictEqual(warnings(s.H).length, 0);
});

t.test('queueOf keeps the queue when GetProductionQueue vanishes after the read', function () {
    var s = queueSetup();
    specStubs.flipAfter(s.zone, 'GetProductionQueue', 1);
    assert.strictEqual(s.P.queueOf(0), s.queue);
});

// ---- GetGrid (through buildings.grid) ----------------------------------------

function gridSetup() {
    var H = boot();
    var building = { GetGrid: function () { return 42; } };
    return { H: H, building: building, P: H.Steward.core.production };
}

t.test('buildingGrid reads GetGrid once through buildings.grid on the good path', function () {
    var s = gridSetup();
    var f = specStubs.flipAfter(s.building, 'GetGrid', 5);
    assert.strictEqual(s.P.buildingGrid({ productionBuilding: s.building }), 42);
    assert.strictEqual(f.reads(), 1);
});

t.test('buildingGrid is null without a warning when GetGrid is gone', function () {
    var s = gridSetup();
    specStubs.flipAfter(s.building, 'GetGrid', 0);
    assert.strictEqual(s.P.buildingGrid({ productionBuilding: s.building }), null);
    assert.strictEqual(warnings(s.H).length, 0);
});

t.test('buildingGrid is null for a building without GetGrid and for a queue without a building', function () {
    var s = gridSetup();
    assert.strictEqual(s.P.buildingGrid({ productionBuilding: {} }), null);
    assert.strictEqual(s.P.buildingGrid({}), null);
});

t.test('buildingGrid keeps the grid when GetGrid vanishes after the read', function () {
    var s = gridSetup();
    specStubs.flipAfter(s.building, 'GetGrid', 1);
    assert.strictEqual(s.P.buildingGrid({ productionBuilding: s.building }), 42);
});
