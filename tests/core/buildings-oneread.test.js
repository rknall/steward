'use strict';

// The buildings, construction and deposits host members are each read once
// per use: a member that reads as a function and then as undefined (the AIR
// bridge does this) gives the good value when the first read was good, and the
// old fallback when it is gone from the start, never a throw.

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var ZG = require('../stubs/zonegen');
var specStubs = require('../stubs/specialists');

var assert = t.assert;
var flipAfter = specStubs.flipAfter;

function warns(H) {
    return H.logs().filter(function (e) { return e.level === 'warn'; }).length;
}

// ---- GetBuildingFromGridPosition (occupantRead) --------------------------------

function gridSetup() {
    var H = harness.boot();
    var zb = H.zone.zone();
    zb.building(H.zone.building({ name: 'Quarry', grid: 3 }));
    var z = zb.mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    H.host.game.gi.mCurrentViewedZoneID = 1;
    var restore = ZG.degraded(H.Steward);
    return { H: H, restore: restore };
}

t.test('occupantRead: the grid lookup member is read once', function () {
    var s = gridSetup();
    var probe = flipAfter(s.H.host.game.zone, 'GetBuildingFromGridPosition', 99);
    var r = s.H.Steward.core.buildings.occupantRead(3);
    assert.strictEqual(s.H.Steward.kernel.read.isOk(r), true);
    assert.strictEqual(probe.reads(), 1);
    s.restore();
});

t.test('occupantRead: a lookup that is gone from the start is "no lookup"', function () {
    var s = gridSetup();
    flipAfter(s.H.host.game.zone, 'GetBuildingFromGridPosition', 0);
    var before = warns(s.H);
    var r = s.H.Steward.core.buildings.occupantRead(3);
    assert.strictEqual(s.H.Steward.kernel.read.isOk(r), true);
    assert.strictEqual(warns(s.H), before);
    s.restore();
});

t.test('occupantRead: a lookup good on the first read still answers', function () {
    var s = gridSetup();
    flipAfter(s.H.host.game.zone, 'GetBuildingFromGridPosition', 1);
    var r = s.H.Steward.core.buildings.occupantRead(3);
    assert.strictEqual(s.H.Steward.kernel.read.isOk(r), true);
    assert.strictEqual(r.value.GetGrid(), 3);
    s.restore();
});

// ---- construction upgrade send -------------------------------------------------

function upgradeSetup() {
    var H = harness.boot();
    var sent = AC.wire(H);
    var restore = ZG.degraded(H.Steward);
    var gi = H.host.game.gi;
    var z = H.zone.zone();
    z.building(H.zone.building({ name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false }));
    z.mountOnPlayer((gi.mCurrentPlayer = {}));
    gi.mCurrentPlayerZone = z.zone;
    gi.isOnHomzone = function () { return true; };
    gi.mCurrentViewedZoneID = 1;
    var host = { upgrades: [] };
    H.host.game.zone.UpgradeBuildingOnGridPosition = function (g) { host.upgrades.push(g); };
    return { H: H, S: H.Steward, sent: sent, host: host, restore: restore };
}

function sendOf(s) {
    var def = s.S.core.construction.upgrade(12, 'IronMine', 2);
    return def.send();
}

t.test('upgrade send: the host member is read once', function () {
    var s = upgradeSetup();
    var probe = flipAfter(s.H.host.game.zone, 'UpgradeBuildingOnGridPosition', 99);
    sendOf(s);
    assert.strictEqual(probe.reads(), 1);
    assert.strictEqual(s.host.upgrades.length, 1);
    s.restore();
});

t.test('upgrade send: a missing member sends nothing and records nothing', function () {
    var s = upgradeSetup();
    flipAfter(s.H.host.game.zone, 'UpgradeBuildingOnGridPosition', 0);
    var r = sendOf(s);
    assert.strictEqual(r, s.S.core.actions.NOT_SENT);
    assert.strictEqual(s.host.upgrades.length, 0);
    assert.strictEqual(s.S.core.packets.lastSent(null), null);
    s.restore();
});

// ---- multi-member sites after the guard ---------------------------------------

t.test('capacity: a member gone after the guard is unreadable, not a throw', function () {
    var H = harness.boot();
    var gi = H.host.game.gi;
    var q = {
        GetTotalAvailableSlots: function () { return 5; },
        GetQueue_vector: function () { return [1]; }
    };
    gi.mCurrentPlayer = { mBuildQueue: q, GetMaxBuildingCount: function () { return 100; }, mCurrentBuildingsCountAll: 7 };
    gi.mCurrentViewedZoneID = 1;
    var good = H.Steward.core.construction.capacity();
    assert.strictEqual(H.Steward.kernel.read.isOk(good), true);
    assert.strictEqual(good.value.slotsTotal, 5);

    // The shape guard sees the member once; the call then finds it gone.
    var R = H.Steward.kernel.read;
    gi.mCurrentViewedZoneID = 2;
    flipAfter(q, 'GetTotalAvailableSlots', 1);
    var r = H.Steward.core.construction.capacity();
    assert.strictEqual(R.isOk(r), false);
    assert.strictEqual(r.state, 'unreadable');
});

t.test('buffRemainingMs: a member gone after the guard gives null', function () {
    var H = harness.boot({
        host: { swmmo: { application: { mGameInterface: { GetClientTime: function () { return 1000; } } } } }
    });
    var B = H.Steward.core.buildings;
    var ap = H.zone.buff({ pct: 1000, duration: 10000, start: 0 });
    assert.strictEqual(B.buffRemainingMs(H.zone.building({ buffs: [ap] })), 9000);
    var gone = H.zone.buff({ pct: 1000, duration: 10000, start: 0 });
    flipAfter(gone, 'GetStartTime', 1);
    assert.strictEqual(B.buffRemainingMs(H.zone.building({ buffs: [gone] })), null);
});

// ---- deposits ------------------------------------------------------------------

function depSetup() {
    var H = harness.boot();
    var zb = H.zone.zone();
    zb.deposits('IronOre', [H.zone.building({ name: 'IronOre', grid: 5 })]);
    var z = zb.mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    return { H: H, sdm: z.zone.mStreetDataMap };
}

t.test('byType: the lookup member is read once', function () {
    var s = depSetup();
    var probe = flipAfter(s.sdm, 'getDeposits_vectorByType', 99);
    var got = s.H.Steward.core.deposits.byType('IronOre');
    assert.strictEqual(got.length, 1);
    assert.strictEqual(probe.reads(), 1);
});

t.test('byType: a lookup gone from the start throws the unavailable error', function () {
    var s = depSetup();
    flipAfter(s.sdm, 'getDeposits_vectorByType', 0);
    assert.throws(function () { s.H.Steward.core.deposits.byType('IronOre'); }, /unavailable/);
});

t.test('byType: the retry re-reads the lookup member', function () {
    var s = depSetup();
    var real = s.sdm.getDeposits_vectorByType;
    // The first read hands back a member that throws at the call, as the bridge
    // does, so the first try fails and the retry re-reads the lookup member.
    var broken = function () {
        throw new TypeError("Result of expression 'f.call' [undefined] is not a function");
    };
    var reads = 0;
    Object.defineProperty(s.sdm, 'getDeposits_vectorByType', {
        configurable: true,
        enumerable: true,
        get: function () {
            reads++;
            return reads === 1 ? broken : real;
        }
    });
    var got = s.H.Steward.core.deposits.byType('IronOre');
    assert.strictEqual(got.length, 1);
    assert.strictEqual(reads, 2);
    var recovered = s.H.logs().filter(function (e) {
        return e.level === 'log' && e.category === 'deposits';
    });
    assert.strictEqual(recovered.length, 1);
    assert.strictEqual(warns(s.H), 0);
});

t.test('byType: a lookup gone on the retry throws failed twice', function () {
    var s = depSetup();
    s.sdm.getDeposits_vectorByType = function () { throw new Error('transient'); };
    var probe = flipAfter(s.sdm, 'getDeposits_vectorByType', 1);
    assert.throws(function () { s.H.Steward.core.deposits.byType('IronOre'); }, /failed twice for IronOre/);
    assert.strictEqual(probe.reads(), 2);
});
