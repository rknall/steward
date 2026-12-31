'use strict';

var t = require('../runner');
var harness = require('../harness');

t.test('byName finds buildings via host getBuildingsByName_vector fast-path', function () {
    // Scenario: the host returns masons via getBuildingsByName_vector but
    // does NOT include them in mStreetDataMap.GetBuildings_vector(). This
    // mirrors the live AIR client where some building categories (masons)
    // are queryable by name yet absent from the all-buildings vector.
    var H = harness.boot();
    var mason = H.zone.building({ name: 'Mason', grid: 99 });

    var customZone = {
        mStreetDataMap: {
            mDepositContainer:  [],
            mBuildingContainer: [],                              // empty — snapshot would return 0
            GetBuildings_vector: function () { return []; },     // empty
            getDeposits_vectorByType: function () { return []; },
            getBuildingsByName_vector: function (n) {
                return n === 'Mason' ? [mason] : [];             // host knows Mason
            }
        },
        GetBuildingFromGridPosition: function () { return null; },
        GetResources: function () { return { CanPlayerAffordBuilding: function () { return true; } }; }
    };
    H.host.game.gi.mCurrentPlayer = { mBuildQueue: { GetTotalAvailableSlots: function () { return 0; }, GetQueue_vector: function () { return { length: 0 }; } } };
    H.host.game.gi.mCurrentPlayerZone = customZone;

    var found = H.Steward.core.buildings.byName('Mason');
    t.assert.strictEqual(found.length, 1);
    t.assert.strictEqual(found[0].GetBuildingName_string(), 'Mason');
});

t.test('byName falls back to snapshot when host API absent', function () {
    var H = harness.boot();
    var mine = H.zone.building({ name: 'IronMine', grid: 12 });
    var z = H.zone.zone()
        .building(mine)
        .mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;

    var found = H.Steward.core.buildings.byName('IronMine');
    t.assert.strictEqual(found.length, 1);
});

// The host name index can omit a whole type or return only part of it while
// GetBuildings_vector holds every building; byName must return the union.
function gridsOf(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) out.push(list[i].GetGrid());
    return out.sort(function (a, b) { return a - b; });
}

t.test('byName adds buildings the name index omits for a whole type', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    for (var g = 1; g <= 3; g++) z.building(H.zone.building({ name: 'FieldC', grid: g }));
    H.installZone(z);
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return []; };

    var found = H.Steward.core.buildings.byName('FieldC');
    t.assert.strictEqual(found.length, 3);
    t.assert.deepEqual(gridsOf(found), [1, 2, 3]);
});

t.test('byName fills a short name-index result without duplicates', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    var placed = [];
    for (var g = 4; g <= 6; g++) {
        var b = H.zone.building({ name: 'FieldB', grid: g });
        placed.push(b);
        z.building(b);
    }
    H.installZone(z);
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return [placed[1]]; };

    var found = H.Steward.core.buildings.byName('FieldB');
    t.assert.strictEqual(found.length, 3);
    t.assert.deepEqual(gridsOf(found), [4, 5, 6]);
    var count = 0;
    for (var i = 0; i < found.length; i++) if (found[i] === placed[1]) count++;
    t.assert.strictEqual(count, 1);
});

t.test('byName counts a building present in both sources once', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    z.building(H.zone.building({ name: 'IronMine', grid: 10 }));
    z.building(H.zone.building({ name: 'IronMine', grid: 11 }));
    H.installZone(z);

    t.assert.strictEqual(H.Steward.core.buildings.byName('IronMine').length, 2);
});

t.test('byName reads the building list fresh, not a stale snapshot', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    z.building(H.zone.building({ name: 'FieldA', grid: 1 }));
    H.installZone(z);
    H.Steward.core.buildings.list();   // primes the cached snapshot with one field

    z.building(H.zone.building({ name: 'FieldA', grid: 2 }));
    z.building(H.zone.building({ name: 'FieldA', grid: 3 }));
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return []; };

    t.assert.strictEqual(H.Steward.core.buildings.byName('FieldA').length, 3);
});

// Production buff reads. The host clock is a mutable value so a test can move
// time without rebooting.
function bootClock(startAt) {
    var clock = { now: startAt };
    var H = harness.boot({
        host: {
            swmmo: { application: { mGameInterface: { GetClientTime: function () { return clock.now; } } } }
        }
    });
    H.clock = clock;
    return H;
}

var HOUR = 3600000;

t.test('outputFactor and baseOutputFactor return host values', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var b = H.zone.building({ name: 'pumpkinfield_01', outputFactor: 10, exactOutputFactor: 1.9 });
    t.assert.strictEqual(B.outputFactor(b), 10);
    t.assert.strictEqual(B.baseOutputFactor(b), 1);   // truncated like the host
});

t.test('outputFactor and baseOutputFactor are null when missing or throwing', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var plain = H.zone.building({ name: 'pumpkinfield_01' });
    t.assert.strictEqual(B.outputFactor(plain), null);
    t.assert.strictEqual(B.baseOutputFactor(plain), null);
    t.assert.strictEqual(B.outputFactor(null), null);
    t.assert.strictEqual(B.baseOutputFactor(null), null);

    var bad = {
        GetResourceOutputFactor: function () { throw new Error('boom'); },
        GetExactOutputFactor:    function () { throw new Error('boom'); }
    };
    t.assert.strictEqual(B.outputFactor(bad), null);
    t.assert.strictEqual(B.baseOutputFactor(bad), null);

    var zero = H.zone.building({ outputFactor: 0, exactOutputFactor: 0 });
    t.assert.strictEqual(B.outputFactor(zero), null);
    t.assert.strictEqual(B.baseOutputFactor(zero), null);
});

t.test('buffRemainingMs is duration minus elapsed time', function () {
    var H = bootClock(100 * HOUR);
    var b = H.zone.building({
        buffs: [H.zone.buff({ pct: 1000, duration: 32400000, start: 100 * HOUR - HOUR })]
    });
    t.assert.strictEqual(H.Steward.core.buildings.buffRemainingMs(b), 28800000);
});

t.test('buffRemainingMs takes the shortest output buff and ignores pct 100', function () {
    var H = bootClock(100 * HOUR);
    var b = H.zone.building({
        buffs: [
            H.zone.buff({ pct: 1000, duration: 10 * HOUR, start: 100 * HOUR }),
            H.zone.buff({ pct: 500,  duration: 4 * HOUR,  start: 100 * HOUR }),
            H.zone.buff({ pct: 100,  duration: 1 * HOUR,  start: 100 * HOUR })
        ]
    });
    t.assert.strictEqual(H.Steward.core.buildings.buffRemainingMs(b), 4 * HOUR);
});

t.test('buffRemainingMs is null for an expired buff', function () {
    var H = bootClock(100 * HOUR);
    var b = H.zone.building({
        buffs: [H.zone.buff({ pct: 1000, duration: HOUR, start: 98 * HOUR })]
    });
    t.assert.strictEqual(H.Steward.core.buildings.buffRemainingMs(b), null);
});

t.test('buffRemainingMs falls back to productionBuff', function () {
    var H = bootClock(100 * HOUR);
    var b = H.zone.building({
        buffs: [],
        productionBuff: H.zone.buff({ pct: 1000, duration: 5 * HOUR, start: 99 * HOUR })
    });
    t.assert.strictEqual(H.Steward.core.buildings.buffRemainingMs(b), 4 * HOUR);
});

t.test('buffRemainingMs is null without a host clock or a buff', function () {
    var H = harness.boot();   // no swmmo
    var b = H.zone.building({
        buffs: [H.zone.buff({ pct: 1000, duration: HOUR, start: 0 })]
    });
    t.assert.strictEqual(H.Steward.core.buildings.buffRemainingMs(b), null);

    var C = bootClock(100 * HOUR);
    t.assert.strictEqual(C.Steward.core.buildings.buffRemainingMs(C.zone.building({})), null);
    t.assert.strictEqual(C.Steward.core.buildings.buffRemainingMs(null), null);
});

t.test('buffRemainingMs is null when the definition or appliance lacks a member', function () {
    var H = bootClock(100 * HOUR);
    var noDuration = H.zone.buff({ pct: 1000, duration: 5 * HOUR, start: 99 * HOUR });
    delete noDuration.GetBuffDefinition().getDuration;
    t.assert.strictEqual(H.Steward.core.buildings.buffRemainingMs(H.zone.building({ buffs: [noDuration] })), null);

    var noStart = H.zone.buff({ pct: 1000, duration: 5 * HOUR, start: 99 * HOUR });
    delete noStart.GetStartTime;
    t.assert.strictEqual(H.Steward.core.buildings.buffRemainingMs(H.zone.building({ buffs: [noStart] })), null);
});

t.test('buffBlock: eligible mine with state 0 and no buff', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var b = H.zone.building({ name: 'IronMine', productionState: 0, upgrading: false,
        constructing: false, destroying: false });
    t.assert.strictEqual(B.buffBlock(b), null);
    t.assert.strictEqual(B.hasProductionBuff(b), false);
    t.assert.strictEqual(B.buffBlock(null), 'no building');
});

t.test('buffBlock: already buffed / not producing / unreadable state', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var buffed = H.zone.building({ productionState: 0, productionBuff: H.zone.buff({}) });
    t.assert.strictEqual(B.buffBlock(buffed), 'already buffed');
    t.assert.strictEqual(B.hasProductionBuff(buffed), true);
    t.assert.strictEqual(B.buffBlock(H.zone.building({ productionState: 2 })), 'not producing (state 2)');
    t.assert.strictEqual(B.buffBlock(H.zone.building({})), 'production state unreadable');
    var throwing = { GetResourceCreation: function () { throw new Error('boom'); } };
    t.assert.strictEqual(B.buffBlock(throwing), 'production state unreadable');
    var badBuff = {};
    Object.defineProperty(badBuff, 'productionBuff', { get: function () { throw new Error('boom'); } });
    t.assert.strictEqual(B.buffBlock(badBuff), 'buff state unreadable');
    t.assert.strictEqual(B.hasProductionBuff(badBuff), null);
});

t.test('buffBlock: each present blocker blocks, an absent one is skipped', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.buffBlock(H.zone.building({ productionState: 0, upgrading: true })), 'upgrading');
    t.assert.strictEqual(B.buffBlock(H.zone.building({ productionState: 0, constructing: true })),
        'under construction');
    t.assert.strictEqual(B.buffBlock(H.zone.building({ productionState: 0, destroying: true })),
        'being destroyed');
    // No blocker methods at all: eligible on state 0 alone.
    t.assert.strictEqual(B.buffBlock(H.zone.building({ productionState: 0 })), null);
});

t.test('buffBlock: a throwing blocker blocks', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var b = H.zone.building({ productionState: 0 });
    b.IsInDestruction = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.buffBlock(b), 'IsInDestruction unreadable');
});

t.test('inDestruction: true, false, absent method, throwing method, no building', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.inDestruction(H.zone.building({ productionState: 0, destroying: true })), true);
    t.assert.strictEqual(B.inDestruction(H.zone.building({ productionState: 0, destroying: false })), false);
    // A build without the method cannot say the building is coming down.
    t.assert.strictEqual(B.inDestruction(H.zone.building({ productionState: 0 })), false);
    var b = H.zone.building({ productionState: 0 });
    b.IsInDestruction = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.inDestruction(b), null);
    t.assert.strictEqual(B.inDestruction(null), null);
});

t.test('upgrading: true, false, absent method, throwing method, no building', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.upgrading(H.zone.building({ productionState: 0, upgrading: true })), true);
    t.assert.strictEqual(B.upgrading(H.zone.building({ productionState: 0, upgrading: false })), false);
    // A missing method cannot prove the building is idle.
    t.assert.strictEqual(B.upgrading(H.zone.building({ productionState: 0 })), null);
    var b = H.zone.building({ productionState: 0 });
    b.IsUpgradeInProgress = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.upgrading(b), null);
    t.assert.strictEqual(B.upgrading(null), null);
});

t.test('upgradeBusy: false when idle, with or without the optional flags', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.upgradeBusy(H.zone.building({ productionState: 0, upgrading: false })), false);
    t.assert.strictEqual(B.upgradeBusy(H.zone.building({ productionState: 0, upgrading: false,
        upgradeInitiated: false, waitForCommand: false })), false);
});

t.test('upgradeBusy: names the flag that reads true', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.upgradeBusy(H.zone.building({ productionState: 0, upgrading: false,
        upgradeInitiated: true })), 'upgrade initiated');
    t.assert.strictEqual(B.upgradeBusy(H.zone.building({ productionState: 0, upgrading: false,
        waitForCommand: true })), 'waiting for command');
});

t.test('upgradeBusy: a running upgrade wins, even over a throwing flag', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.upgradeBusy(H.zone.building({ productionState: 0, upgrading: true })),
        B.UPGRADING_REASON);
    var b = H.zone.building({ productionState: 0, upgrading: true });
    b.IsWaitForCommand = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.upgradeBusy(b), B.UPGRADING_REASON);
});

t.test('upgradeBusy: null when a present flag throws, or InProgress is unreadable', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var b = H.zone.building({ productionState: 0, upgrading: false });
    b.IsWaitForCommand = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.upgradeBusy(b), null);
    // A missing InProgress never counts as idle, whatever the flags read.
    t.assert.strictEqual(B.upgradeBusy(H.zone.building({ productionState: 0,
        upgradeInitiated: false, waitForCommand: false })), null);
    t.assert.strictEqual(B.upgradeBusy(null), null);
});

t.test('upgrading and buffBlock ignore the upgrade-busy flags', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var b = H.zone.building({ productionState: 0, upgrading: false,
        upgradeInitiated: true, waitForCommand: true });
    t.assert.strictEqual(B.upgrading(b), false);
    t.assert.strictEqual(B.buffBlock(b), null);
    t.assert.strictEqual(B.buffState(b).blockers.length, B.BUFF_BLOCKERS.length);
});

t.test('isUpgradable: true, false, absent method, throwing method, no building', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.isUpgradable(H.zone.building({ upgradable: true })), true);
    t.assert.strictEqual(B.isUpgradable(H.zone.building({ upgradable: false })), false);
    var gone = H.zone.building({ upgradable: true });
    delete gone.IsUpgradeAllowed;
    t.assert.strictEqual(B.isUpgradable(gone), null);
    var b = H.zone.building({ upgradable: true });
    b.IsUpgradeAllowed = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.isUpgradable(b), null);
    t.assert.strictEqual(B.isUpgradable(null), null);
});

t.test('upgradeBlock: allowed, not enough resources, not allowed, unreadable', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.upgradeBlock(H.zone.building({ upgradable: true })), false);
    var short = H.zone.building({ upgradable: false, upgradableIgnoringCost: true });
    t.assert.strictEqual(B.upgradeBlock(short), B.UPGRADE_COST_REASON);
    t.assert.strictEqual(B.isUpgradable(short), false);
    t.assert.strictEqual(B.upgradeBlock(H.zone.building({ upgradable: false })), B.UPGRADE_REFUSED_REASON);
    var gone = H.zone.building({ upgradable: true });
    delete gone.IsUpgradeAllowed;
    t.assert.strictEqual(B.upgradeBlock(gone), null);
    var boom = H.zone.building({ upgradable: true });
    boom.IsUpgradeAllowed = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.upgradeBlock(boom), null);
    var half = H.zone.building({ upgradable: true });
    half.IsUpgradeAllowed = function (c) {
        if (c === false) throw new Error('boom');
        return false;
    };
    t.assert.strictEqual(B.upgradeBlock(half), B.UPGRADE_REFUSED_REASON);
    t.assert.strictEqual(B.upgradeBlock(null), null);
});

t.test('upgradeBlock reads the host member once', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var b = H.zone.building({ upgradable: false, upgradableIgnoringCost: true });
    var fn = b.IsUpgradeAllowed;
    var reads = 0;
    Object.defineProperty(b, 'IsUpgradeAllowed', {
        get: function () { reads++; return fn; },
        configurable: true
    });
    t.assert.strictEqual(B.upgradeBlock(b), B.UPGRADE_COST_REASON);
    t.assert.strictEqual(reads, 1);
});

t.test('buffState reports presence and mBuffs_vector length', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var b = H.zone.building({ productionState: 0, upgrading: false, buffs: [H.zone.buff({}), H.zone.buff({})] });
    var st = B.buffState(b);
    t.assert.strictEqual(st.buffsVector, 2);
    t.assert.strictEqual(st.productionState, 0);
    t.assert.strictEqual(st.productionBuff, false);
    t.assert.strictEqual(st.blockers.length, B.BUFF_BLOCKERS.length);
    t.assert.strictEqual(st.blockers[0].present, true);
    t.assert.strictEqual(st.blockers[0].value, false);
    t.assert.strictEqual(st.blockers[1].present, false);
    t.assert.strictEqual(st.blockers[1].value, null);
    t.assert.strictEqual(B.buffState(H.zone.building({})).buffsVector, null);
    t.assert.strictEqual(B.buffState(null), null);
});

t.test('productionBuffInfo: name and remaining time, null without buff', function () {
    var H = bootClock(100 * HOUR);
    var B = H.Steward.core.buildings;
    var b = H.zone.building({
        productionBuff: H.zone.buff({ name: 'BuffMine', pct: 1000, duration: 5 * HOUR, start: 99 * HOUR })
    });
    var info = B.productionBuffInfo(b);
    t.assert.strictEqual(info.name, 'BuffMine');
    t.assert.strictEqual(info.remainingMs, 4 * HOUR);
    t.assert.strictEqual(B.productionBuffInfo(H.zone.building({})), null);
    t.assert.strictEqual(B.productionBuffInfo(null), null);
});

t.test('amountPerCycle reads amountRemoved from the economy definition', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    H.host.game.def = function () {
        return {
            GetResourcesCreationDefinitionForBuilding: function (n) {
                if (n === 'a') return { amountRemoved: 2 };
                if (n === 'b') return { workTime: 100 };
                return null;
            }
        };
    };
    t.assert.strictEqual(B.amountPerCycle('a'), 2);
    t.assert.strictEqual(B.amountPerCycle('b'), null);
    t.assert.strictEqual(B.amountPerCycle('c'), null);
});

// ---- readable ----------------------------------------------------------------

t.test('readable is false with no street map and on an empty vector', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    H.host.game.gi.mCurrentPlayerZone = {};
    B.invalidate();
    t.assert.strictEqual(B.readable(), false);
    H.host.game.gi.mCurrentPlayerZone = H.zone.zone().zone;
    B.invalidate();
    t.assert.strictEqual(B.readable(), false);
});

t.test('readable is true once the zone lists a building', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    H.host.game.gi.mCurrentPlayerZone = H.zone.zone()
        .building(H.zone.building({ name: 'IronMine', grid: 12 })).zone;
    B.invalidate();
    t.assert.strictEqual(B.readable(), true);
});

// ---- isSelectable --------------------------------------------------------------

t.test('isSelectable reads mIsSelectable strictly', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.isSelectable(H.zone.building({ selectable: true })), true);
    t.assert.strictEqual(B.isSelectable(H.zone.building({ selectable: false })), false);
    t.assert.strictEqual(B.isSelectable(H.zone.building({})), false);
    t.assert.strictEqual(B.isSelectable({ mIsSelectable: 1 }), false);
    t.assert.strictEqual(B.isSelectable(null), false);
});

t.test('isSelectable is false when the read throws', function () {
    var H = harness.boot();
    var bad = {};
    Object.defineProperty(bad, 'mIsSelectable', { get: function () { throw new Error('boom'); } });
    t.assert.strictEqual(H.Steward.core.buildings.isSelectable(bad), false);
});

// ---- productionState -----------------------------------------------------------

t.test('productionState reads the GetResourceCreation state number', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.productionState(H.zone.building({ productionState: 1 })), 1);
    t.assert.strictEqual(B.productionState(H.zone.building({ productionState: 0 })), 0);
});

t.test('productionState is null when the read is missing, throws or is not a number', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.productionState(H.zone.building({})), null);
    t.assert.strictEqual(B.productionState(null), null);
    var throwing = { GetResourceCreation: function () { throw new Error('boom'); } };
    t.assert.strictEqual(B.productionState(throwing), null);
    var noMethod = { GetResourceCreation: function () { return {}; } };
    t.assert.strictEqual(B.productionState(noMethod), null);
    var stringState = { GetResourceCreation: function () {
        return { GetProductionState: function () { return '1'; } };
    } };
    t.assert.strictEqual(B.productionState(stringState), null);
});

t.test('MISSING_INPUT_STATE is 1 and buffState reuses productionState', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.MISSING_INPUT_STATE, 1);
    var b = H.zone.building({ productionState: 1, buffs: [] });
    t.assert.strictEqual(B.buffState(b).productionState, B.productionState(b));
    t.assert.strictEqual(B.buffState(b).productionState, 1);
    var none = H.zone.building({});
    t.assert.strictEqual(B.buffState(none).productionState, B.productionState(none));
    t.assert.strictEqual(B.buffState(none).productionState, null);
});

// Single reads and the pass-scoped name index.
function flaky(fn) {
    // A member that is a function on its first read and undefined afterwards.
    var reads = 0;
    return { get: function () { reads++; return reads === 1 ? fn : undefined; }, count: function () { return reads; } };
}

t.test('name, grid and level read a getter-defined member once', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var counters = {};
    var b = {};
    ['GetBuildingName_string', 'GetGrid', 'GetUpgradeLevel'].forEach(function (m, i) {
        var f = flaky(function () { return [ 'Foo', 7, 3 ][i]; });
        counters[m] = f;
        Object.defineProperty(b, m, { get: f.get });
    });
    t.assert.strictEqual(B.name(b), 'Foo');
    t.assert.strictEqual(B.grid(b), 7);
    t.assert.strictEqual(B.level(b), 3);
    t.assert.strictEqual(counters.GetBuildingName_string.count(), 1);
    t.assert.strictEqual(counters.GetGrid.count(), 1);
    t.assert.strictEqual(counters.GetUpgradeLevel.count(), 1);
});

// ---- name index in a read pass ----

function nameIndexZone(H, counter) {
    var z = H.zone.zone();
    for (var g = 1; g <= 4; g++) z.building(H.zone.building({ name: g % 2 ? 'A' : 'B', grid: g }));
    H.installZone(z);
    var sdm = z.zone.mStreetDataMap;
    var orig = sdm.GetBuildings_vector;
    sdm.GetBuildings_vector = function () { counter.n++; return orig.apply(sdm, arguments); };
    sdm.getBuildingsByName_vector = function () { return []; };
    return z;
}

t.test('byName in a pass scans the zone once for all names', function () {
    var H = harness.boot();
    var counter = { n: 0 };
    nameIndexZone(H, counter);
    var B = H.Steward.core.buildings;
    var outsideA = B.byName('A').length;
    var outsideB = B.byName('B').length;
    t.assert.strictEqual(counter.n, 2);
    counter.n = 0;
    var inA, inB;
    H.Steward.kernel.hostRead.pass(function () {
        inA = B.byName('A');
        inB = B.byName('B');
    });
    t.assert.strictEqual(counter.n, 1);
    t.assert.strictEqual(inA.length, outsideA);
    t.assert.strictEqual(inB.length, outsideB);
});

t.test('byName outside a pass reads the zone on every call', function () {
    var H = harness.boot();
    var counter = { n: 0 };
    nameIndexZone(H, counter);
    var B = H.Steward.core.buildings;
    B.byName('A');
    B.byName('A');
    t.assert.strictEqual(counter.n, 2);
});

t.test('byName in a pass still returns a mason only the host index holds', function () {
    var H = harness.boot();
    var counter = { n: 0 };
    var z = nameIndexZone(H, counter);
    var mason = H.zone.building({ name: 'Mason', grid: 99 });
    z.zone.mStreetDataMap.getBuildingsByName_vector = function (n) {
        return n === 'Mason' ? [mason] : [];
    };
    var found;
    H.Steward.kernel.hostRead.pass(function () {
        found = H.Steward.core.buildings.byName('Mason');
    });
    t.assert.strictEqual(found.length, 1);
    t.assert.strictEqual(found[0].GetGrid(), 99);
});

t.test('productionBuffInfo reads a flaky GetBuffDefinition once and returns the name', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var def = { GetName_string: function () { return 'Buff1'; } };
    var f = flaky(function () { return def; });
    var a = {};
    Object.defineProperty(a, 'GetBuffDefinition', { get: f.get });
    var info = B.productionBuffInfo({ productionBuff: a });
    t.assert.strictEqual(info.name, 'Buff1');
    t.assert.strictEqual(f.count(), 1);
});

// ---- building list source -------------------------------------------------------

// A zone whose GetBuildings_vector counts its reads and returns what vec() gives.
function vectorZone(H, counter, vec) {
    var z = H.zone.zone();
    H.installZone(z);
    z.zone.mStreetDataMap.GetBuildings_vector = function () { counter.n++; return vec(); };
    return z;
}

t.test('falsy vector slots are skipped and the list stays ok', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var a = H.zone.building({ name: 'A', grid: 1 });
    var b = H.zone.building({ name: 'B', grid: 2 });
    vectorZone(H, { n: 0 }, function () { return [a, null, undefined, b]; });
    var r = B.listRead();
    t.assert.strictEqual(r.state, 'ok');
    t.assert.strictEqual(r.lost, 0);
    t.assert.strictEqual(r.value.length, 2);
    t.assert.strictEqual(B.list().length, 2);
    t.assert.strictEqual(B.readable(), true);
});

t.test('a vector without a numeric length is unreadable', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    vectorZone(H, { n: 0 }, function () { return { 0: H.zone.building({ name: 'A' }) }; });
    t.assert.strictEqual(B.listRead().state, 'unreadable');
    t.assert.strictEqual(B.list().length, 0);
    t.assert.strictEqual(B.readable(), false);
});

t.test('listRead is notReady without a zone and unreadable without a street map', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    H.host.game.gi.mCurrentPlayerZone = null;
    t.assert.strictEqual(B.listRead().state, 'notReady');
    H.host.game.gi.mCurrentPlayerZone = {};
    t.assert.strictEqual(B.listRead().state, 'unreadable');
});

t.test('no stale list after a zone switch', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var za = H.zone.zone().building(H.zone.building({ name: 'A', grid: 1 }));
    H.installZone(za);
    t.assert.deepEqual(gridsOf(B.list()), [1]);
    var zb = H.zone.zone().building(H.zone.building({ name: 'B', grid: 2 }));
    H.host.game.gi.mCurrentPlayerZone = zb.zone;
    t.assert.deepEqual(gridsOf(B.list()), [2]);
});

t.test('a failed read is not cached as empty', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var fail = true;
    var a = H.zone.building({ name: 'A', grid: 1 });
    vectorZone(H, { n: 0 }, function () {
        if (fail) throw new Error('bridge');
        return [a];
    });
    t.assert.strictEqual(B.list().length, 0);
    t.assert.strictEqual(B.listRead().state, 'unreadable');
    fail = false;
    t.assert.strictEqual(B.list().length, 1);
    t.assert.strictEqual(B.readable(), true);
});

t.test('inside a pass list reads once per zone', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var counter = { n: 0 };
    var a = H.zone.building({ name: 'IronMine', grid: 1 });
    vectorZone(H, counter, function () { return [a]; });
    H.host.game.gi.mCurrentViewedZoneID = 7;
    H.Steward.kernel.hostRead.pass(function () {
        B.list();
        B.byPredicate(function () { return true; });
        B.listMines();
        B.readable();
        t.assert.strictEqual(counter.n, 1);
        H.host.game.gi.mCurrentViewedZoneID = 8;
        B.list();
        t.assert.strictEqual(counter.n, 2);
    });
    B.list();
    t.assert.strictEqual(counter.n, 3);
});

t.test('the memoized list is not changed by a caller of list', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var a = H.zone.building({ name: 'A', grid: 1 });
    vectorZone(H, { n: 0 }, function () { return [a]; });
    H.Steward.kernel.hostRead.pass(function () {
        B.list().push({});
        t.assert.strictEqual(B.list().length, 1);
    });
});

t.test('invalidate inside a pass drops the memo', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var counter = { n: 0 };
    var a = H.zone.building({ name: 'A', grid: 1 });
    vectorZone(H, counter, function () { return [a]; });
    H.Steward.kernel.hostRead.pass(function () {
        B.list();
        B.list();
        t.assert.strictEqual(counter.n, 1);
        B.invalidate();
        B.list();
        t.assert.strictEqual(counter.n, 2);
    });
    B.invalidate();   // outside a pass: nothing to drop, no throw
});

t.test('invalidate inside a pass drops the name index', function () {
    var H = harness.boot();
    var counter = { n: 0 };
    nameIndexZone(H, counter);
    var B = H.Steward.core.buildings;
    H.Steward.kernel.hostRead.pass(function () {
        B.byName('A');
        B.byName('B');
        t.assert.strictEqual(counter.n, 1);
        B.invalidate();
        B.byName('A');
        t.assert.strictEqual(counter.n, 2);
    });
});

t.test('byGrid returns null for unreadable and empty alike', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.byGrid(5, { zone: {} }), null);
    t.assert.strictEqual(B.byGrid(5, { zone: H.zone.zone().zone }), null);
    var withOne = H.zone.zone().building(H.zone.building({ name: 'A', grid: 5 })).zone;
    t.assert.strictEqual(B.byGrid(5, { zone: withOne }).GetGrid(), 5);
});

t.test('byName logs a throwing name index once per error text', function () {
    var H = harness.boot();
    var z = H.zone.zone().building(H.zone.building({ name: 'A', grid: 1 }));
    H.installZone(z);
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { throw new Error('gone'); };
    var B = H.Steward.core.buildings;
    H.clearLogs();
    t.assert.strictEqual(B.byName('A').length, 1);
    t.assert.strictEqual(B.byName('A').length, 1);
    var hits = 0;
    var logs = H.logs();
    for (var i = 0; i < logs.length; i++) {
        if (JSON.stringify(logs[i]).indexOf('name index threw') !== -1) hits++;
    }
    t.assert.strictEqual(hits, 1);
});

t.test('levelOf is null when GetUpgradeLevel throws, level is 0', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var bad = { GetUpgradeLevel: function () { throw new Error('boom'); } };
    t.assert.strictEqual(B.levelOf(bad), null);
    t.assert.strictEqual(B.level(bad), 0);
    t.assert.strictEqual(B.levelOf({}), null);
    t.assert.strictEqual(B.levelOf(null), null);
    t.assert.strictEqual(B.levelOf(H.zone.building({ level: 4 })), 4);
});

// occupantRead and nonEmptyListRead. Each case runs without a zone-generation
// provider unless it installs a plain epoch stub itself.
var zonegen = require('../stubs/zonegen');

function occSetup(grids) {
    var H = harness.boot();
    var restore = zonegen.degraded(H.Steward);
    var z = H.zone.zone();
    var made = {};
    grids.forEach(function (g) {
        made[g] = H.zone.building({ name: 'IronMine', grid: g });
        z.building(made[g]);
    });
    H.installZone(z);
    return { H: H, B: H.Steward.core.buildings, made: made, restore: restore };
}

// Replaces the host's own grid lookup (game.zone) with a separate stub.
function stubLookup(H, fn) {
    var gz = H.host.game.zone;
    var prev = gz.GetBuildingFromGridPosition;
    gz.GetBuildingFromGridPosition = fn;
    return function () { gz.GetBuildingFromGridPosition = prev; };
}

t.test('occupantRead is ok(null) when list and lookup agree the grid is empty', function () {
    var s = occSetup([1]);
    var r = s.B.occupantRead(5);
    t.assert.strictEqual(r.state, 'ok');
    t.assert.strictEqual(r.value, null);
    s.restore();
});

t.test('occupantRead is ok(building) when list and lookup both hold it', function () {
    var s = occSetup([1, 2]);
    var r = s.B.occupantRead(2);
    t.assert.strictEqual(r.state, 'ok');
    t.assert.strictEqual(r.value, s.made[2]);
    s.restore();
});

t.test('occupantRead is notReady when only the list holds the building', function () {
    var s = occSetup([1, 2]);
    var back = stubLookup(s.H, function () { return null; });
    var r = s.B.occupantRead(2);
    t.assert.strictEqual(r.state, 'notReady');
    back();
    s.restore();
});

t.test('occupantRead is notReady when only the lookup holds the building', function () {
    var s = occSetup([1]);
    var other = s.H.zone.building({ name: 'IronMine', grid: 9 });
    var back = stubLookup(s.H, function (g) { return g === 9 ? other : null; });
    var r = s.B.occupantRead(9);
    t.assert.strictEqual(r.state, 'notReady');
    back();
    s.restore();
});

t.test('occupantRead is unreadable on an empty list', function () {
    var H = harness.boot();
    var restore = zonegen.degraded(H.Steward);
    H.installZone(H.zone.zone());
    var r = H.Steward.core.buildings.occupantRead(5);
    t.assert.strictEqual(r.state, 'unreadable');
    restore();
});

t.test('occupantRead is unreadable on an unreadable list', function () {
    var H = harness.boot();
    var restore = zonegen.degraded(H.Steward);
    H.host.game.gi.mCurrentPlayerZone = {};
    var r = H.Steward.core.buildings.occupantRead(5);
    t.assert.strictEqual(r.state, 'unreadable');
    restore();
});

t.test('occupantRead is unreadable when the grid lookup throws', function () {
    var s = occSetup([1]);
    var back = stubLookup(s.H, function () { throw new Error('lookup boom'); });
    var r = s.B.occupantRead(1);
    t.assert.strictEqual(r.state, 'unreadable');
    t.assert.ok(r.why.indexOf('lookup boom') !== -1);
    back();
    s.restore();
});

t.test('occupantRead is notReady when the player zone is null', function () {
    var s = occSetup([1]);
    s.H.host.game.gi.mCurrentPlayerZone = null;
    t.assert.strictEqual(s.B.occupantRead(1).state, 'notReady');
    s.restore();
});

t.test('occupantRead carries the list zoneId and epoch on every answer', function () {
    var s = occSetup([1, 2]);
    s.H.Steward.core.zone.epoch = function () { return 7; };
    var list = s.B.listRead();
    var answers = [];
    answers.push(s.B.occupantRead(5));      // ok, empty
    answers.push(s.B.occupantRead(2));      // ok, building
    var back = stubLookup(s.H, function () { return null; });
    answers.push(s.B.occupantRead(2));      // notReady, disagree
    back();
    back = stubLookup(s.H, function () { throw new Error('x'); });
    answers.push(s.B.occupantRead(2));      // unreadable, throw
    back();
    answers.forEach(function (r) {
        t.assert.strictEqual(r.zoneId, list.zoneId);
        t.assert.strictEqual(r.epoch, 7);
    });
    s.restore();
});

t.test('nonEmptyListRead is unreadable on an ok empty list and passes others through', function () {
    var H = harness.boot();
    var restore = zonegen.degraded(H.Steward);
    var B = H.Steward.core.buildings;
    H.installZone(H.zone.zone());
    t.assert.strictEqual(B.listRead().state, 'ok');
    t.assert.strictEqual(B.nonEmptyListRead().state, 'unreadable');
    H.installZone(H.zone.zone().building(H.zone.building({ name: 'A', grid: 1 })));
    B.invalidate();
    t.assert.strictEqual(B.nonEmptyListRead().state, 'ok');
    H.host.game.gi.mCurrentPlayerZone = null;
    B.invalidate();
    t.assert.strictEqual(B.nonEmptyListRead().state, 'notReady');
    H.host.game.gi.mCurrentPlayerZone = {};
    B.invalidate();
    t.assert.strictEqual(B.nonEmptyListRead().state, 'unreadable');
    restore();
});

t.test('readable answers true only for a readable non-empty list', function () {
    var H = harness.boot();
    var restore = zonegen.degraded(H.Steward);
    var B = H.Steward.core.buildings;
    H.installZone(H.zone.zone());
    t.assert.strictEqual(B.readable(), false);
    H.installZone(H.zone.zone().building(H.zone.building({ name: 'A', grid: 1 })));
    B.invalidate();
    t.assert.strictEqual(B.readable(), true);
    H.host.game.gi.mCurrentPlayerZone = null;
    B.invalidate();
    t.assert.strictEqual(B.readable(), false);
    restore();
});

t.test('depositGrid reads GetDepositBuildingGridPos', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.depositGrid(H.zone.building({ depositGrid: 8668 })), 8668);
    t.assert.strictEqual(B.depositGrid(H.zone.building({ depositGrid: 8668, productionState: 0 })), 8668);
});

t.test('depositGrid is null for no ResourceCreation, missing method, throw, 0, negative and non-number', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    t.assert.strictEqual(B.depositGrid(null), null);
    t.assert.strictEqual(B.depositGrid(H.zone.building({})), null);
    t.assert.strictEqual(B.depositGrid({ GetResourceCreation: function () { return null; } }), null);
    t.assert.strictEqual(B.depositGrid(H.zone.building({ productionState: 0 })), null);
    t.assert.strictEqual(B.depositGrid({ GetResourceCreation: function () { throw new Error('boom'); } }), null);
    [0, -4, NaN, '12', undefined].forEach(function (v) {
        var b = { GetResourceCreation: function () { return { GetDepositBuildingGridPos: function () { return v; } }; } };
        t.assert.strictEqual(B.depositGrid(b), null, String(v));
    });
});

// ---- name index hits of another name ----------------------------------------------

// A zone whose host name index returns every building for any name, as the
// live client does when its index misbehaves.
function foreignIndexZone(H, specs) {
    var z = H.zone.zone();
    var all = [];
    for (var i = 0; i < specs.length; i++) {
        var b = H.zone.building(specs[i]);
        all.push(b);
        z.building(b);
    }
    H.installZone(z);
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return all; };
    return all;
}

t.test('byName drops name-index hits of another name', function () {
    var H = harness.boot();
    foreignIndexZone(H, [
        { name: 'IronMine', grid: 1 },
        { name: 'Forester', grid: 2 },
        { name: 'StarfallSapling4', grid: 3 }
    ]);
    var B = H.Steward.core.buildings;
    t.assert.deepEqual(gridsOf(B.byName('IronMine')), [1]);
    t.assert.deepEqual(gridsOf(B.byName('Forester')), [2]);
});

t.test('byName drops foreign hits inside a read pass', function () {
    var H = harness.boot();
    foreignIndexZone(H, [
        { name: 'IronMine', grid: 1 },
        { name: 'Forester', grid: 2 },
        { name: 'StarfallSapling4', grid: 3 }
    ]);
    var found;
    H.Steward.kernel.hostRead.pass(function () {
        found = H.Steward.core.buildings.byName('IronMine');
    });
    t.assert.deepEqual(gridsOf(found), [1]);
});

t.test('byName keeps a mason only the index holds and drops foreign index hits', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    H.installZone(z);
    var mason = H.zone.building({ name: 'Mason', grid: 99 });
    var cutter = H.zone.building({ name: 'WoodCutter', grid: 5 });
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return [mason, cutter]; };
    t.assert.deepEqual(gridsOf(H.Steward.core.buildings.byName('Mason')), [99]);
});

t.test('byName drops an index hit whose name cannot be read', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    H.installZone(z);
    var bad = H.zone.building({ name: 'IronMine', grid: 7 });
    bad.GetBuildingName_string = function () { throw new Error('boom'); };
    var good = H.zone.building({ name: 'IronMine', grid: 8 });
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return [bad, good]; };
    t.assert.deepEqual(gridsOf(H.Steward.core.buildings.byName('IronMine')), [8]);
});

t.test('byName logs dropped foreign hits once per change', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    H.installZone(z);
    var mine = H.zone.building({ name: 'IronMine', grid: 1 });
    var f1 = H.zone.building({ name: 'Forester', grid: 2 });
    var f2 = H.zone.building({ name: 'Sawmill', grid: 3 });
    var vec = [mine, f1];
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return vec; };
    var B = H.Steward.core.buildings;
    function count() {
        var n = 0;
        var logs = H.logs();
        for (var i = 0; i < logs.length; i++) {
            var s = JSON.stringify(logs[i]);
            if (s.indexOf('buildings') !== -1 && s.indexOf('of another name') !== -1) n++;
        }
        return n;
    }
    H.clearLogs();
    B.byName('IronMine');
    B.byName('IronMine');
    t.assert.strictEqual(count(), 1);
    vec = [mine, f1, f2];
    B.byName('IronMine');
    t.assert.strictEqual(count(), 2);
});

t.test('byName reports where each building came from', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    var first = H.zone.building({ name: 'FieldB', grid: 1 });
    z.building(first);
    z.building(H.zone.building({ name: 'FieldB', grid: 2 }));
    H.installZone(z);
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return [first]; };

    var reads = [];
    var found = H.Steward.core.buildings.byName('FieldB', { reads: reads });
    t.assert.deepEqual(gridsOf(found), [1, 2]);
    t.assert.strictEqual(reads.length, 2);
    t.assert.strictEqual(reads[0].grid, 1);
    t.assert.strictEqual(reads[0].name, 'FieldB');
    t.assert.strictEqual(reads[0].path, 'index');
    t.assert.strictEqual(reads[1].grid, 2);
    t.assert.strictEqual(reads[1].name, 'FieldB');
    t.assert.strictEqual(reads[1].path, 'list');
    t.assert.ok(reads[0].b === found[0]);
    t.assert.ok(reads[1].b === found[1]);

    // The records change nothing about what is returned.
    t.assert.deepEqual(gridsOf(H.Steward.core.buildings.byName('FieldB')), [1, 2]);
});

t.test('byName reports scan when the host has no name index', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    z.building(H.zone.building({ name: 'IronMine', grid: 12 }));
    H.installZone(z);
    delete z.zone.mStreetDataMap.getBuildingsByName_vector;

    var reads = [];
    var found = H.Steward.core.buildings.byName('IronMine', { reads: reads });
    t.assert.strictEqual(found.length, 1);
    t.assert.strictEqual(reads.length, 1);
    t.assert.strictEqual(reads[0].grid, 12);
    t.assert.strictEqual(reads[0].name, 'IronMine');
    t.assert.strictEqual(reads[0].path, 'scan');
    t.assert.ok(reads[0].b === found[0]);
    t.assert.strictEqual(H.Steward.core.buildings.byName('IronMine').length, 1);
});

t.test('byName records the grid read with the name in the pass index', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    var listed = H.zone.building({ name: 'IronMine', grid: 2 });
    var calls = 0;
    listed.GetGrid = function () { calls++; return calls === 1 ? 2 : 77; };
    z.building(listed);
    H.installZone(z);
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return []; };

    var reads = [];
    var again = [];
    var found;
    H.Steward.kernel.hostRead.pass(function () {
        found = H.Steward.core.buildings.byName('IronMine', { reads: reads });
        // A second lookup in the same pass answers from the index, so the
        // grid stays the one read with the name.
        H.Steward.core.buildings.byName('IronMine', { reads: again });
    });
    t.assert.strictEqual(found.length, 1);
    t.assert.strictEqual(reads.length, 1);
    t.assert.strictEqual(reads[0].grid, 2);
    t.assert.strictEqual(reads[0].path, 'list');
    t.assert.ok(reads[0].b === listed);
    t.assert.strictEqual(again.length, 1);
    t.assert.strictEqual(again[0].grid, 2);
    t.assert.strictEqual(calls, 1);
});

t.test('byName records a null-grid hit so the caller can drop it', function () {
    var H = harness.boot();
    var z = H.zone.zone();
    var blind = H.zone.building({ name: 'IronMine', grid: 3 });
    blind.GetGrid = function () { return null; };
    z.building(blind);
    H.installZone(z);
    z.zone.mStreetDataMap.getBuildingsByName_vector = function () { return []; };

    var reads = [];
    var found = H.Steward.core.buildings.byName('IronMine', { reads: reads });
    t.assert.strictEqual(found.length, 1);
    t.assert.ok(found[0] === blind);
    t.assert.strictEqual(reads.length, 1);
    t.assert.strictEqual(reads[0].grid, null);
    t.assert.strictEqual(reads[0].path, 'list');
    t.assert.ok(reads[0].b === blind);
});

t.test('isWorkyard: true, false, and null when the kind cannot be read', function () {
    var H = harness.boot();
    var is = H.Steward.core.buildings.isWorkyard;
    function withContainer(c) { return { GetGOContainer: function () { return c; } }; }
    t.assert.strictEqual(is(withContainer({ ui: 'workyard' })), true);
    t.assert.strictEqual(is(withContainer({ ui: 'residence' })), false);
    t.assert.strictEqual(is(withContainer({})), null);
    t.assert.strictEqual(is(withContainer(null)), null);
    t.assert.strictEqual(is({}), null);
    t.assert.strictEqual(is(null), null);
    t.assert.strictEqual(is({ GetGOContainer: function () { throw new Error('boom'); } }), null);
    var bad = {};
    Object.defineProperty(bad, 'ui', { get: function () { throw new Error('boom'); } });
    t.assert.strictEqual(is(withContainer(bad)), null);
});

t.test('takesNothing: endless mine true, ordinary false, unreadable null, no ResourceCreation false', function () {
    var H = harness.boot();
    var B = H.Steward.core.buildings;
    var removed = { Endless: 0, Mine: 3, Odd: 'x', Negative: -1 };
    H.host.game.def = function (n) {
        return n !== 'ServerState::gEconomics' ? null : {
            GetResourcesCreationDefinitionForBuilding: function (b) {
                return b in removed ? { amountRemoved: removed[b] } : null;
            }
        };
    };
    function ask(name) { return B.takesNothing(H.zone.building({ name: name, depositGrid: 5 })); }
    t.assert.strictEqual(ask('Endless'), true);
    t.assert.strictEqual(ask('Mine'), false);
    ['Odd', 'Negative', 'Unknown'].forEach(function (n) { t.assert.strictEqual(ask(n), null, n); });
    t.assert.strictEqual(B.takesNothing(H.zone.building({ name: 'Endless' })), false);
    var bad = H.zone.building({ name: 'Unknown' });
    bad.GetResourceCreation = function () { throw new Error('boom'); };
    t.assert.strictEqual(B.takesNothing(bad), null);
});

t.test('takesWorkyardBuff: the host flags, a missing method, a throwing one and the star extractors', function () {
    var B = harness.boot().Steward.core.buildings;
    function boom() { throw new Error('boom'); }
    function yes() { return true; }
    function no() { return false; }
    function ask(name, buffable, levelTooLow) {
        var b = { GetBuildingName_string: function () { return name; } };
        if (buffable) b.IsBuffable = buffable;
        if (levelTooLow) b.IsProductionLevelTooLow = levelTooLow;
        return B.takesWorkyardBuff(b);
    }
    t.assert.strictEqual(ask('Farm'), true);
    t.assert.strictEqual(ask('Farm', yes, no), true);
    t.assert.strictEqual(ask('Farm', no, no), false);
    t.assert.strictEqual(ask('Farm', yes, yes), false);
    t.assert.strictEqual(ask('Farm', boom, no), null);
    t.assert.strictEqual(ask('Farm', yes, boom), null);
    t.assert.strictEqual(ask('Farm', boom), null);
    t.assert.strictEqual(ask('Farm', no, boom), false, 'the other flag refuses');
    t.assert.strictEqual(ask('Farm', boom, yes), false, 'the other flag refuses');
    for (var i = 1; i <= 4; i++) t.assert.strictEqual(ask('StarfallStarExtractor' + i, yes, no), false);
});
