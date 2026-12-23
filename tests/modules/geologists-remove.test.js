'use strict';

var t = require('../runner');
var harness = require('../harness');
var zonegen = require('../stubs/zonegen');

// clock: optional { T }; the bundle then reads its time from clock.T.
function setup(buildings, home, clock) {
    var H = clock ? harness.boot({ now: function () { return clock.T; } }) : harness.boot();
    var zb = H.zone.zone();
    for (var i = 0; i < buildings.length; i++) zb.building(buildings[i]);
    var z = zb.mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    H.host.game.gi.mCurrentViewedZoneID = 1;
    H.host.game.gi.isOnHomzone = function () { return home !== false; };
    z.zone.sent = [];
    z.zone.SendDestructBuildingCommand = function (b, src) { z.zone.sent.push([b.GetGrid(), src]); };
    // No epoch provider by default: every stamp is null and always in epoch.
    var restore = zonegen.degraded(H.Steward);
    return { H: H, zone: z.zone, restore: restore };
}

function settings(on) {
    return { enabled: true, dispatchDelay: 0, removeDepleted: on };
}

t.test('removeDepleted setting defaults to off', function () {
    var H = harness.boot();
    t.assert.strictEqual(H.Steward.modules.geologists.defaultSettings.removeDepleted, false);
});

t.test('plan queues one removal for a managed depleted deposit when enabled', function () {
    var s = setup([
        harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 }),
        harness.boot().zone.building({ name: 'IronMine', grid: 8 })
    ]);
    s.H.settings.write('geologists', settings(true));
    s.H.module('geologists').plan({ zone: { isHome: true } });
    var q = s.H.queued().filter(function (e) { return e.name === 'geologists.removeDepleted'; });
    t.assert.strictEqual(q.length, 1);
    t.assert.strictEqual(q[0].params[0], 7);
});

t.test('plan queues no removal when the setting is off', function () {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 })]);
    s.H.settings.write('geologists', settings(false));
    s.H.module('geologists').plan({ zone: { isHome: true } });
    t.assert.strictEqual(s.H.queued().length, 0);
});

t.test('core removeDepleted sends the destruct command for a managed depleted deposit only', function () {
    var B = harness.boot().zone;
    var s = setup([
        B.building({ name: 'MineDepletedDepositIronOre', grid: 7 }),
        B.building({ name: 'MineDepletedDepositWater', grid: 8 }),
        B.building({ name: 'IronMine', grid: 9 })
    ]);
    var d = s.H.Steward.core.deposits;
    t.assert.strictEqual(d.removeDepleted(s.zone.GetBuildingFromGridPosition(7)), s.H.Steward.RemoveResult.Sent);
    t.assert.strictEqual(d.removeDepleted(s.zone.GetBuildingFromGridPosition(8)), s.H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(d.removeDepleted(s.zone.GetBuildingFromGridPosition(9)), s.H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(s.zone.sent.length, 1);
    t.assert.strictEqual(s.zone.sent[0][1], 'minimalInfoPanel');
});

t.test('core removeDepleted refuses off the home island', function () {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 })], false);
    t.assert.strictEqual(s.H.Steward.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7)), s.H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(s.zone.sent.length, 0);
});

t.test('plan never queues a removal for a building that is not a managed shell', function () {
    var B = harness.boot().zone;
    var s = setup([
        B.building({ name: 'MineDepletedDepositWater', grid: 7 }),
        B.building({ name: 'FlowerFarmDepleted', grid: 8 }),
        B.building({ name: 'IronMine', grid: 9 })
    ]);
    s.H.settings.write('geologists', settings(true));
    s.H.module('geologists').plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 0);
});

// The registered removal queue action, captured while the module boots.
function removeAction(H) {
    var q = H.Steward.kernel.queue;
    var orig = q.action;
    var fn = null;
    q.action = function (name, f) {
        if (name === 'geologists.removeDepleted') fn = f;
        return orig.apply(q, arguments);
    };
    H.module('geologists').boot();
    q.action = orig;
    return fn;
}

function removals(H) {
    return H.queued().filter(function (e) { return e.name === 'geologists.removeDepleted'; }).length;
}

t.test('plan, queue action and send remove a shell of a type without a mine', function () {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositMarble', grid: 7 })]);
    s.H.settings.write('geologists', settings(true));
    var fire = removeAction(s.H);
    s.H.module('geologists').plan({ zone: { isHome: true } });
    var q = s.H.queued().filter(function (e) { return e.name === 'geologists.removeDepleted'; });
    t.assert.strictEqual(q.length, 1);
    t.assert.strictEqual(q[0].params[0], 7);
    fire([7]);
    t.assert.strictEqual(s.zone.sent.length, 1);
    t.assert.strictEqual(s.zone.sent[0][0], 7);
    t.assert.strictEqual(s.zone.sent[0][1], 'minimalInfoPanel');
});

t.test('removal does not verify when the building list is unreadable', function () {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 })]);
    s.H.settings.write('geologists', settings(true));
    var fire = removeAction(s.H);
    var mod = s.H.module('geologists');
    mod.plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 1);
    fire([7]);
    t.assert.strictEqual(s.zone.sent.length, 1, 'the removal went out and is pending');

    var sdm = s.zone.mStreetDataMap;
    var vec = sdm.GetBuildings_vector;
    sdm.GetBuildings_vector = function () { throw new Error('bridge'); };
    mod.plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 1, 'an unreadable list queues nothing');

    // The deposit is still there: had the unreadable read verified the
    // pending removal, this plan would queue the next one at once.
    sdm.GetBuildings_vector = vec;
    mod.plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 1, 'the removal is still pending');
});

t.test('a non-number dispatchDelay queues the removal with the default delay', function () {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 })]);
    s.H.settings.write('geologists', { enabled: true, dispatchDelay: 'x', removeDepleted: true });
    s.H.module('geologists').plan({ zone: { isHome: true } });
    var q = s.H.queued().filter(function (e) { return e.name === 'geologists.removeDepleted'; });
    t.assert.strictEqual(q.length, 1);
    t.assert.strictEqual(q[0].delay, s.H.Steward.modules.geologists.defaultSettings.dispatchDelay);
});

// Map-change cases. A stub provider stands in for the zone helpers and its
// bump() is a map jump; the clock is the test's own.
var SETTLE_MS = 20000;

function epochSetup(buildingName, grid) {
    var clock = { T: 1000000 };
    var s = setup([harness.boot().zone.building({ name: buildingName, grid: grid })], true, clock);
    s.clock = clock;
    s.restore();
    s.zg = zonegen.provider(s.H.Steward, s.H.host.game, { settleMs: SETTLE_MS });
    s.restore = s.zg.restore;
    s.H.settings.write('geologists', settings(true));
    s.fire = removeAction(s.H);
    s.mod = s.H.module('geologists');
    s.sdm = s.zone.mStreetDataMap;
    s.vec = s.sdm.GetBuildings_vector;
    // Lets the home map count as settled.
    s.settle = function () { s.clock.T += SETTLE_MS + 1; };
    s.plan = function () { s.mod.plan({ zone: { isHome: true } }); };
    s.carried = function () {
        return s.H.logs().filter(function (l) {
            return l.level === 'debug' && l.category === 'geologists' &&
                /carried over a map change/.test(String(l.args && l.args[0]));
        }).length;
    };
    s.settle();
    s.plan();
    t.assert.strictEqual(removals(s.H), 1, 'the first removal is queued');
    s.fire([grid]);
    t.assert.strictEqual(s.zone.sent.length, 1, 'the removal went out and is pending');
    return s;
}

t.test('a removal sent before a map change is not verified on the first list after it', function () {
    var s = epochSetup('MineDepletedDepositIronOre', 7);
    s.zg.bump();
    s.settle();
    // The list read right after the jump may still be filling.
    s.sdm.GetBuildings_vector = function () { return []; };
    s.H.clearLogs();
    s.plan();
    t.assert.strictEqual(s.carried(), 1, 'the carry-over is logged once');
    t.assert.strictEqual(removals(s.H), 1, 'nothing new is queued');

    // Still absent in the same generation: now it counts as gone.
    s.plan();
    t.assert.strictEqual(s.carried(), 1, 'no second carry-over line');
    // The pending entry is cleared only if the verdict ran: the deposit
    // returning would otherwise stay blocked behind it.
    s.sdm.GetBuildings_vector = s.vec;
    s.plan();
    t.assert.strictEqual(removals(s.H), 2, 'verified, so the next removal may go out');
    s.restore();
});

t.test('a carried-over removal blocks a second one while the list fills', function () {
    var s = epochSetup('MineDepletedDepositIronOre', 7);
    s.zg.bump();
    s.settle();
    s.H.clearLogs();
    s.plan();
    t.assert.strictEqual(s.carried(), 1);
    t.assert.strictEqual(removals(s.H), 1, 'no second removeDepleted on the carry-over plan');
    s.plan();
    t.assert.strictEqual(removals(s.H), 1, 'none while the building is still present and pending');
    s.restore();
});

t.test('a pending removal is neither verified nor missed while the home map settles', function () {
    var s = epochSetup('MineDepletedDepositIronOre', 7);
    s.zg.bump();
    s.sdm.GetBuildings_vector = function () { return []; };
    t.assert.strictEqual(s.H.Steward.core.zone.homeHold(), 'home settling');
    s.H.clearLogs();
    s.plan();
    s.plan();
    t.assert.strictEqual(removals(s.H), 1, 'nothing is queued');
    t.assert.strictEqual(s.carried(), 0, 'the entry was not even looked at');

    // After the settle the entry is still there to be judged: the first plan
    // restamps it, the next one gives the verdict.
    s.settle();
    s.plan();
    t.assert.strictEqual(s.carried(), 1, 'the entry was still pending');
    s.plan();
    s.sdm.GetBuildings_vector = s.vec;
    s.plan();
    t.assert.strictEqual(removals(s.H), 2, 'the normal verdict cleared it');
    s.restore();
});

t.test('without an epoch provider a removal is verified as before', function () {
    var clock = { T: 1000000 };
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 })], true, clock);
    s.H.settings.write('geologists', settings(true));
    var fire = removeAction(s.H);
    var mod = s.H.module('geologists');
    mod.plan({ zone: { isHome: true } });
    fire([7]);
    var sdm = s.zone.mStreetDataMap;
    var vec = sdm.GetBuildings_vector;
    sdm.GetBuildings_vector = function () { return []; };
    mod.plan({ zone: { isHome: true } });
    sdm.GetBuildings_vector = vec;
    mod.plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 2, 'verified on the first absent list');
});

// A deposit that already reads as being destroyed, as after a script reload
// that forgot the earlier send.
function destroyingSetup(clock) {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7, destroying: true })], true, clock);
    s.H.settings.write('geologists', settings(true));
    s.fire = removeAction(s.H);
    s.mod = s.H.module('geologists');
    s.plan = function () { s.mod.plan({ zone: { isHome: true } }); };
    s.plan();
    t.assert.strictEqual(removals(s.H), 1);
    s.fire([7]);
    return s;
}

t.test('the removal action records a deposit already being destroyed as pending', function () {
    var s = destroyingSetup();
    t.assert.strictEqual(s.zone.sent.length, 0);
    var refused = s.H.logs().filter(function (l) {
        return l.level === 'warn' && /removal refused/.test(String(l.args && l.args.join(' ')));
    });
    t.assert.strictEqual(refused.length, 0);
    s.plan();
    t.assert.strictEqual(removals(s.H), 1, 'nothing more is queued while pending');
});

t.test('a pending destroying deposit is verified once it is gone', function () {
    var s = destroyingSetup();
    var sdm = s.zone.mStreetDataMap;
    var vec = sdm.GetBuildings_vector;
    sdm.GetBuildings_vector = function () { return []; };
    s.plan();
    sdm.GetBuildings_vector = vec;
    s.plan();
    t.assert.strictEqual(removals(s.H), 2, 'verified, so the next removal may go out');
});

t.test('a destroying deposit still present after the verify window is missed and re-queued', function () {
    var clock = { T: 1000000 };
    var s = destroyingSetup(clock);
    clock.T += 30001;
    s.plan();
    t.assert.strictEqual(removals(s.H), 2);
});

t.test('the removal action refuses an unreadable destruction state', function () {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 })]);
    s.H.settings.write('geologists', settings(true));
    var fire = removeAction(s.H);
    var mod = s.H.module('geologists');
    s.zone.GetBuildingFromGridPosition(7).IsInDestruction = function () { throw new Error('bridge'); };
    mod.plan({ zone: { isHome: true } });
    fire([7]);
    t.assert.strictEqual(s.zone.sent.length, 0);
    var warned = s.H.logs().filter(function (l) {
        return l.level === 'warn' && /destruction state unreadable/.test(String(l.args && l.args.join(' ')));
    });
    t.assert.strictEqual(warned.length, 1);
    mod.plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 2, 'not pending, so it is queued again');
});

t.test('a held removal is not marked pending and is queued again by the next plan', function () {
    var s = setup([harness.boot().zone.building({ name: 'MineDepletedDepositIronOre', grid: 7 })]);
    s.H.settings.write('geologists', settings(true));
    var fire = removeAction(s.H);
    var mod = s.H.module('geologists');
    s.H.Steward.core.deposits.removeDepleted = function () { return s.H.Steward.RemoveResult.Held; };
    mod.plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 1);
    fire([7]);
    fire([7]);
    t.assert.strictEqual(s.zone.sent.length, 0);
    var lines = s.H.logs().filter(function (l) {
        return l.category === 'geologists' && /autoTSO is running/.test(String(l.args && l.args.join(' ')));
    });
    t.assert.strictEqual(lines.length, 1, 'one rate-limited line');
    mod.plan({ zone: { isHome: true } });
    t.assert.strictEqual(removals(s.H), 2, 'not pending, so it is queued again');
});
