'use strict';

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var Z = require('../stubs/zone');
var ZG = require('../stubs/zonegen');

var assert = t.assert;

// A home zone holding one unrelated building (so the building list reads) and,
// when o.mine is set, a mine on grid 12. o.empty leaves the zone without any
// building, which the client reports the same way as an unreadable list.
function setup(o) {
    o = o || {};
    var H = harness.boot();
    var sent = AC.wire(H);
    // Plain view rule by default; tests that need the zone helpers install a provider.
    var restoreMode = ZG.degraded(H.Steward);
    var gi = H.host.game.gi;
    var z = Z.zone();
    var mineOpts = o.mine || null;
    var mine = null;
    if (!o.empty) z.building(Z.building({ name: 'Quarry', grid: 3 }));
    if (mineOpts) {
        mine = Z.building(mineOpts);
        z.building(mine);
    }
    z.mountOnPlayer((gi.mCurrentPlayer = {}));
    gi.mCurrentPlayerZone = z.zone;
    gi.isOnHomzone = function () { return o.home !== false; };
    gi.mCurrentViewedZoneID = 1;
    var host = { upgrades: [] };
    H.host.game.zone.UpgradeBuildingOnGridPosition = function (grid) {
        host.upgrades.push(grid);
        if (o.throwUpgrade) throw new Error('host refused');
        return o.upgradeReturns;
    };
    if (o.noUpgradeMethod) delete H.host.game.zone.UpgradeBuildingOnGridPosition;
    return { H: H, S: H.Steward, sent: sent, z: z, host: host, mineOpts: mineOpts, mine: mine, gi: gi, restoreMode: restoreMode };
}

function run(s, def, drive) {
    var result = null;
    assert.strictEqual(s.S.core.actions.attempt(def, function (r) { result = r; }), true);
    AC.drive(s.H, drive || { max: 300 });
    return result;
}

function json(x) { return JSON.parse(JSON.stringify(x)); }

t.test('place: label, category, timeout and no retry', function () {
    var s = setup();
    var def = s.S.core.construction.place(50, 12, 'IronMine');
    assert.strictEqual(def.label, 'build IronMine 12');
    assert.strictEqual(def.category, 'construction');
    assert.strictEqual(def.timeoutMs, 30000);
    assert.strictEqual(def.retries, 0);
});

t.test('place: away from home is refused', function () {
    var s = setup({ home: false });
    assert.strictEqual(s.S.core.construction.place(50, 12, 'IronMine').precheck(), 'not on the home island');
});

t.test('place: an occupied grid is refused', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12 } });
    assert.strictEqual(s.S.core.construction.place(50, 12, 'IronMine').precheck(), 'grid occupied');
});

t.test('place: a zone without any building is unreadable, not empty', function () {
    var s = setup({ empty: true });
    assert.strictEqual(s.S.core.construction.place(50, 12, 'IronMine').precheck(), 'buildings unreadable');
});

t.test('place: a missing or non-positive building id is refused', function () {
    var s = setup();
    var c = s.S.core.construction;
    assert.strictEqual(c.place(undefined, 12, 'IronMine').precheck(), 'unknown building id');
    assert.strictEqual(c.place('50', 12, 'IronMine').precheck(), 'unknown building id');
    assert.strictEqual(c.place(0, 12, 'IronMine').precheck(), 'unknown building id');
});

t.test('place: an empty readable grid passes the precheck', function () {
    var s = setup();
    assert.strictEqual(s.S.core.construction.place(50, 12, 'IronMine').precheck(), null);
});

t.test('place: sends (50, id, grid, 0, null) once and verifies when the mine shows up', function () {
    var s = setup();
    var r = run(s, s.S.core.construction.place(50, 12, 'IronMine'), {
        max: 300,
        onStep: function () {
            if (s.sent.actions.length === 1 && !s.mineOpts) {
                s.mineOpts = { name: 'IronMine', grid: 12 };
                s.z.building(Z.building(s.mineOpts));
            }
        }
    });
    assert.strictEqual(r.status, s.S.ActionResult.Verified);
    assert.strictEqual(r.sends, 1);
    assert.deepStrictEqual(json(s.sent.actions), [{ id: 50, p1: 50, p2: 12, p3: 0, data: null }]);
});

t.test('place: a mine that never appears ends unseen after one send', function () {
    var s = setup();
    var r = run(s, s.S.core.construction.place(50, 12, 'IronMine'));
    assert.strictEqual(r.status, s.S.ActionResult.Failed);
    assert.strictEqual(r.unseen, true);
    assert.strictEqual(r.sends, 1);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('place: a mine already on the grid is verified with no send', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12 } });
    var r = run(s, s.S.core.construction.place(50, 12, 'IronMine'));
    assert.strictEqual(r.status, s.S.ActionResult.Verified);
    assert.strictEqual(r.sends, 0);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('upgrade: label, category, timeout and no retry', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12, level: 1 } });
    var def = s.S.core.construction.upgrade(12, 'IronMine', 2);
    assert.strictEqual(def.label, 'upgrade IronMine 12 to 2');
    assert.strictEqual(def.category, 'construction');
    assert.strictEqual(def.timeoutMs, 30000);
    assert.strictEqual(def.retries, 0);
});

t.test('upgrade: calls the host once and verifies on a running upgrade', function () {
    var o = { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false };
    var s = setup({ mine: o });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2), {
        max: 300,
        onStep: function () { if (s.host.upgrades.length === 1) o.upgrading = true; }
    });
    assert.strictEqual(r.status, s.S.ActionResult.Verified);
    assert.strictEqual(r.sends, 1);
    assert.deepStrictEqual(s.host.upgrades, [12]);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('upgrade: verifies when the level reaches the next one', function () {
    var o = { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false };
    var s = setup({ mine: o });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2), {
        max: 300,
        onStep: function () { if (s.host.upgrades.length === 1) o.level = 2; }
    });
    assert.strictEqual(r.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.host.upgrades.length, 1);
});

t.test('upgrade: an upgrade that never shows ends unseen after one host call', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false } });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Failed);
    assert.strictEqual(r.unseen, true);
    assert.strictEqual(r.sends, 1);
    assert.strictEqual(s.host.upgrades.length, 1);
});

t.test('upgrade: a building that cannot report an upgrade is refused', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12, level: 1, upgradable: true } });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, 'upgrade state unreadable');
    assert.strictEqual(s.S.kernel.read.isReadRefusal(r.reason), true);
    assert.strictEqual(s.host.upgrades.length, 0);
});

t.test('upgrade: a running upgrade is refused as already upgrading', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: true } });
    var def = s.S.core.construction.upgrade(12, 'IronMine', 3);
    assert.strictEqual(def.precheck(), 'already upgrading');
    assert.strictEqual(s.S.kernel.read.isReadRefusal('already upgrading'), false);
});

t.test('upgrade: a building that may not be upgraded is refused', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12, level: 1, upgradable: false, upgrading: false } });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, 'upgrade not allowed');
    assert.strictEqual(s.host.upgrades.length, 0);
});

t.test('upgrade: a building short of resources is refused with that reason', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12, level: 1, upgradable: false,
        upgradableIgnoringCost: true, upgrading: false } });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, s.S.core.buildings.UPGRADE_COST_REASON);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(r.reason), false);
    assert.strictEqual(s.host.upgrades.length, 0);
});

t.test('upgrade: a different building on the grid is refused', function () {
    var s = setup({ mine: { name: 'Quarry', grid: 12, level: 1, upgradable: true, upgrading: false } });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, 'building changed');
    assert.strictEqual(s.host.upgrades.length, 0);
});

t.test('upgrade: away from home is refused', function () {
    var s = setup({ home: false, mine: { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false } });
    assert.strictEqual(s.S.core.construction.upgrade(12, 'IronMine', 2).precheck(), 'not on the home island');
});

t.test('upgrade: a missing host method makes no send and is refused', function () {
    var s = setup({ noUpgradeMethod: true,
        mine: { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false } });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, s.S.core.actions.NOT_SENT);
    assert.strictEqual(r.sends, 0);
});

t.test('upgrade: a throwing host call ends failed after one send and is not retried', function () {
    var s = setup({ throwUpgrade: true,
        mine: { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false } });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Failed);
    assert.strictEqual(r.reason, 'send failed');
    assert.strictEqual(r.sends, 1);
    assert.strictEqual(s.host.upgrades.length, 1);
});

function upMine() {
    return { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false };
}

// A precheck that refuses with a read refusal and a def that never verifies.
function assertReadRefused(s, def, reason) {
    var got = def.precheck();
    assert.strictEqual(got, reason);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(got), true);
    assert.strictEqual(def.satisfied(), false);
    assert.strictEqual(def.check(), false);
}

t.test('place: a loading zone refuses as a read refusal and is never satisfied', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12 } });
    s.gi.mCurrentPlayerZone = null;
    var def = s.S.core.construction.place(50, 12, 'IronMine');
    assertReadRefused(s, def, s.S.core.zone.UNREADABLE);
    assert.strictEqual(def.observable(), false);
    var r = run(s, s.S.core.construction.place(50, 12, 'IronMine'));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(s.sent.actions.length, 0);
});

t.test('place: an unreadable viewed zone id refuses as a read refusal', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12 } });
    s.gi.mCurrentViewedZoneID = null;
    var def = s.S.core.construction.place(50, 12, 'IronMine');
    assertReadRefused(s, def, s.S.core.zone.UNREADABLE);
    assert.strictEqual(def.observable(), false);
});

t.test('place: buildings unreadable is a read refusal', function () {
    var s = setup({ empty: true });
    var reason = s.S.core.construction.place(50, 12, 'IronMine').precheck();
    assert.strictEqual(reason, 'buildings unreadable');
    assert.strictEqual(s.S.kernel.read.isReadRefusal(reason), true);
    assert.strictEqual(s.S.kernel.read.isReadRefusal('not on the home island'), false);
});

t.test('upgrade: a loading or unreadable zone refuses as a read refusal and never verifies', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12, level: 2, upgradable: true, upgrading: true } });
    s.gi.mCurrentPlayerZone = null;
    var def = s.S.core.construction.upgrade(12, 'IronMine', 2);
    assertReadRefused(s, def, s.S.core.zone.UNREADABLE);
    assert.strictEqual(def.observable(), false);

    var s2 = setup({ mine: { name: 'IronMine', grid: 12, level: 2, upgradable: true, upgrading: true } });
    s2.gi.mCurrentViewedZoneID = null;
    var def2 = s2.S.core.construction.upgrade(12, 'IronMine', 2);
    assertReadRefused(s2, def2, s2.S.core.zone.UNREADABLE);
    assert.strictEqual(def2.observable(), false);
});

t.test('upgrade: an unreadable level refuses and never counts as reached', function () {
    var s = setup({ mine: upMine() });
    var b = s.S.core.buildings.byGrid(12);
    b.GetUpgradeLevel = function () { throw new Error('no level'); };
    var def = s.S.core.construction.upgrade(12, 'IronMine', 0);
    assertReadRefused(s, def, 'upgrade level unreadable');
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 0));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, 'upgrade level unreadable');
    assert.strictEqual(s.host.upgrades.length, 0);
});

t.test('upgrade: a missing or throwing IsUpgradeAllowed refuses as a read refusal', function () {
    var s = setup({ mine: upMine() });
    delete s.S.core.buildings.byGrid(12).IsUpgradeAllowed;
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, 'upgrade permission unreadable');
    assert.strictEqual(s.S.kernel.read.isReadRefusal(r.reason), true);
    assert.strictEqual(s.host.upgrades.length, 0);

    var s2 = setup({ mine: upMine() });
    s2.S.core.buildings.byGrid(12).IsUpgradeAllowed = function () { throw new Error('no answer'); };
    var r2 = run(s2, s2.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r2.status, s2.S.ActionResult.Refused);
    assert.strictEqual(r2.reason, 'upgrade permission unreadable');
    assert.strictEqual(s2.host.upgrades.length, 0);
});

t.test('capacity: ok with the four counts, notReady without a player, unreadable for a non-number or throwing member', function () {
    var s = setup();
    var R = s.S.kernel.read;
    s.z.buildQueue(1, 3);
    var c = s.S.core.construction.capacity();
    assert.strictEqual(c.state, R.OK);
    assert.deepStrictEqual(json(c.value), { slotsTotal: 3, slotsUsed: 1, licMax: 100, licUsed: 1 });
    assert.strictEqual(c.zoneId, 1);

    var player = s.gi.mCurrentPlayer;
    player.mCurrentBuildingsCountAll = 'x';
    assert.strictEqual(s.S.core.construction.capacity().state, R.UNREADABLE);
    player.mCurrentBuildingsCountAll = 1;

    var slots = player.mBuildQueue.GetTotalAvailableSlots;
    player.mBuildQueue.GetTotalAvailableSlots = function () { return 'x'; };
    assert.strictEqual(s.S.core.construction.capacity().state, R.UNREADABLE);
    player.mBuildQueue.GetTotalAvailableSlots = function () { throw new Error('queue gone'); };
    assert.strictEqual(s.S.core.construction.capacity().state, R.UNREADABLE);
    player.mBuildQueue.GetTotalAvailableSlots = slots;

    var queue = player.mBuildQueue;
    player.mBuildQueue = null;
    assert.strictEqual(s.S.core.construction.capacity().state, R.UNREADABLE);
    player.mBuildQueue = queue;
    assert.strictEqual(s.S.core.construction.capacity().state, R.OK);

    s.gi.mCurrentPlayer = null;
    assert.strictEqual(s.S.core.construction.capacity().state, R.NOT_READY);
});

t.test('capacity: a queue or player missing a member, or a throwing member read, is build queue unreadable', function () {
    var s = setup();
    var R = s.S.kernel.read;
    s.z.buildQueue(1, 3);
    var player = s.gi.mCurrentPlayer;
    var queue = player.mBuildQueue;

    var vec = queue.GetQueue_vector;
    delete queue.GetQueue_vector;
    var c = s.S.core.construction.capacity();
    assert.strictEqual(c.state, R.UNREADABLE);
    assert.strictEqual(c.why, 'build queue unreadable');
    queue.GetQueue_vector = vec;

    var max = player.GetMaxBuildingCount;
    player.GetMaxBuildingCount = 100;
    c = s.S.core.construction.capacity();
    assert.strictEqual(c.state, R.UNREADABLE);
    assert.strictEqual(c.why, 'build queue unreadable');
    player.GetMaxBuildingCount = max;

    var bridged = {};
    Object.defineProperty(bridged, 'GetTotalAvailableSlots', {
        get: function () { throw new Error('bridge'); }
    });
    bridged.GetQueue_vector = vec;
    player.mBuildQueue = bridged;
    c = s.S.core.construction.capacity();
    assert.strictEqual(c.state, R.UNREADABLE);
    assert.strictEqual(c.why, 'build queue unreadable');
    player.mBuildQueue = queue;
    assert.strictEqual(s.S.core.construction.capacity().state, R.OK);
});

t.test('place: a building list and grid lookup that disagree refuse as buildings unreadable', function () {
    var s = setup();
    var lookup = s.H.host.game.zone.GetBuildingFromGridPosition;
    var hit = Z.building({ name: 'IronMine', grid: 12 });
    // Lookup sees a building the list does not hold.
    s.H.host.game.zone.GetBuildingFromGridPosition = function (g) { return g === 12 ? hit : lookup(g); };
    var reason = s.S.core.construction.place(50, 12, 'IronMine').precheck();
    assert.strictEqual(reason, 'buildings unreadable');
    assert.strictEqual(s.S.kernel.read.isReadRefusal(reason), true);
    s.H.host.game.zone.GetBuildingFromGridPosition = lookup;
    s.restoreMode();

    // List holds a building the lookup misses.
    var s2 = setup({ mine: { name: 'IronMine', grid: 12 } });
    s2.H.host.game.zone.GetBuildingFromGridPosition = function () { return null; };
    assert.strictEqual(s2.S.core.construction.place(50, 12, 'IronMine').precheck(), 'buildings unreadable');
    s2.restoreMode();
});

t.test('place: list and lookup both holding a building refuse as occupied, both empty pass', function () {
    var s = setup({ mine: { name: 'IronMine', grid: 12 } });
    assert.strictEqual(s.S.core.construction.place(50, 12, 'IronMine').precheck(), 'grid occupied');
    assert.strictEqual(s.S.core.construction.place(50, 13, 'IronMine').precheck(), null);
    s.restoreMode();
});

t.test('place: degraded mode applies the plain view rule to homeRead', function () {
    var s = setup();
    var R = s.S.kernel.read;
    var h = s.S.core.construction.homeRead();
    assert.strictEqual(R.isOk(h), true);
    assert.strictEqual(h.value.home, true);
    s.restoreMode();

    var away = setup({ home: false });
    var a = away.S.core.construction.homeRead();
    assert.strictEqual(R.isOk(a), true);
    assert.strictEqual(a.value.home, false);
    assert.strictEqual(away.S.core.construction.place(50, 12, 'IronMine').precheck(), 'not on the home island');
    away.restoreMode();
});

t.test('place: with the zone helpers, a settling home refuses until HOME_SETTLE_MS has passed', function () {
    var s = setup();
    s.restoreMode();
    var T = 1000000;
    s.S.kernel.now = function () { return T; };
    var R = s.S.kernel.read;
    var p = ZG.provider(s.S, s.H.host.game, { settleMs: 20000 });
    var settle = s.S.kernel.TIMEOUTS.HOME_SETTLE_MS;
    var def = s.S.core.construction.place(50, 12, 'IronMine');

    var h = s.S.core.construction.homeRead();
    assert.strictEqual(h.state, R.NOT_READY);
    assert.strictEqual(h.why, 'home settling');
    assert.strictEqual(def.precheck(), s.S.core.zone.UNREADABLE);

    T += settle - 1;
    assert.strictEqual(s.S.core.construction.homeRead().state, R.NOT_READY);
    assert.strictEqual(def.precheck(), s.S.core.zone.UNREADABLE);

    T += 1;
    var ok = s.S.core.construction.homeRead();
    assert.strictEqual(R.isOk(ok), true);
    assert.strictEqual(ok.value.home, true);
    assert.strictEqual(def.precheck(), null);
    p.restore();
});

t.test('lastOrderAt is null before any order', function () {
    var s = setup({ mine: upMine() });
    assert.strictEqual(s.S.core.construction.lastOrderAt(), null);
});

t.test('lastOrderAt is set by a place send', function () {
    var s = setup();
    s.S.kernel.now = function () { return 4321; };
    run(s, s.S.core.construction.place(50, 12, 'IronMine'));
    assert.strictEqual(s.sent.actions.length, 1);
    assert.strictEqual(s.S.core.construction.lastOrderAt(), 4321);
});

t.test('lastOrderAt is set by an upgrade send, which also stamps the packet record', function () {
    var s = setup({ mine: upMine() });
    s.S.kernel.now = function () { return 777; };
    assert.strictEqual(s.S.core.packets.lastSent(null), null);
    run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(s.host.upgrades.length, 1);
    assert.strictEqual(s.S.core.construction.lastOrderAt(), 777);
    assert.strictEqual(s.S.core.packets.lastSent(null).at, 777);
});

t.test('an upgrade refused as not sent stamps neither the order nor the packet record', function () {
    var s = setup({ noUpgradeMethod: true, mine: upMine() });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.reason, s.S.core.actions.NOT_SENT);
    assert.strictEqual(s.S.core.construction.lastOrderAt(), null);
    assert.strictEqual(s.S.core.packets.lastSent(null), null);
});

t.test('an upgrade the host returned false for is refused as not sent and stamps nothing', function () {
    var s = setup({ upgradeReturns: false, mine: upMine() });
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(r.reason, s.S.core.actions.NOT_SENT);
    assert.strictEqual(s.host.upgrades.length, 1);
    assert.strictEqual(s.S.core.construction.lastOrderAt(), null);
    assert.strictEqual(s.S.core.packets.lastSent(null), null);
});

[true, 1].forEach(function (ret) {
    t.test('an upgrade the host returned ' + ret + ' for counts as sent, stamps and verifies', function () {
        var o = upMine();
        var s = setup({ upgradeReturns: ret, mine: o });
        s.S.kernel.now = function () { return 888; };
        var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2), {
            max: 300,
            onStep: function () { if (s.host.upgrades.length === 1) o.upgrading = true; }
        });
        assert.strictEqual(r.status, s.S.ActionResult.Verified);
        assert.strictEqual(r.sends, 1);
        assert.strictEqual(s.S.core.construction.lastOrderAt(), 888);
        assert.strictEqual(s.S.core.packets.lastSent(null).at, 888);
    });
});

t.test('a throwing upgrade call still stamps the order, since the packet may have left', function () {
    var s = setup({ throwUpgrade: true, mine: upMine() });
    s.S.kernel.now = function () { return 999; };
    var r = run(s, s.S.core.construction.upgrade(12, 'IronMine', 2));
    assert.strictEqual(r.status, s.S.ActionResult.Failed);
    assert.strictEqual(s.S.core.construction.lastOrderAt(), 999);
});

t.test('upgrade: an initiated upgrade is refused as a decision, with no host call', function () {
    var o = upMine();
    o.upgradeInitiated = true;
    var s = setup({ mine: o });
    var def = s.S.core.construction.upgrade(12, 'IronMine', 2);
    assert.strictEqual(def.precheck(), 'upgrade initiated');
    assert.strictEqual(s.S.kernel.read.isReadRefusal('upgrade initiated'), false);
    var r = run(s, def);
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(s.host.upgrades.length, 0);
});

t.test('upgrade: a mine waiting for a command is refused as a decision, with no host call', function () {
    var o = upMine();
    o.waitForCommand = true;
    var s = setup({ mine: o });
    var def = s.S.core.construction.upgrade(12, 'IronMine', 2);
    assert.strictEqual(def.precheck(), 'waiting for command');
    assert.strictEqual(s.S.kernel.read.isReadRefusal('waiting for command'), false);
    var r = run(s, def);
    assert.strictEqual(r.status, s.S.ActionResult.Refused);
    assert.strictEqual(s.host.upgrades.length, 0);
});

t.test('upgrade: a throwing IsWaitForCommand is an unreadable state', function () {
    var o = upMine();
    o.waitForCommand = false;
    var s = setup({ mine: o });
    s.mine.IsWaitForCommand = function () { throw new Error('boom'); };
    var def = s.S.core.construction.upgrade(12, 'IronMine', 2);
    var got = def.precheck();
    assert.strictEqual(got, 'upgrade state unreadable');
    assert.strictEqual(s.S.kernel.read.isReadRefusal(got), true);
});

t.test('upgrade: both flags false pass the precheck', function () {
    var o = upMine();
    o.upgradeInitiated = false;
    o.waitForCommand = false;
    var s = setup({ mine: o });
    assert.strictEqual(s.S.core.construction.upgrade(12, 'IronMine', 2).precheck(), null);
});

t.test('construction: homeRead unreadable when the home check is unreadable', function () {
    var s = setup();
    var R = s.S.kernel.read;
    s.gi.mCurrentPlayer.GetPlayerId = function () { throw new Error('bridge'); };
    var h = s.S.core.construction.homeRead();
    assert.strictEqual(h.state, R.UNREADABLE);
    assert.strictEqual(h.why, 'home check: current player id unreadable');
    assert.strictEqual(h.zoneId, 1);
    assert.strictEqual(s.S.core.construction.place(50, 12, 'IronMine').precheck(), s.S.core.zone.UNREADABLE);
    s.restoreMode();
});

t.test('construction: homeRead not home on player mismatch', function () {
    var s = setup();
    var R = s.S.kernel.read;
    s.gi.mHomePlayer = { GetPlayerId: function () { return 999; } };
    var h = s.S.core.construction.homeRead();
    assert.strictEqual(R.isOk(h), true);
    assert.strictEqual(h.value.home, false);
    assert.strictEqual(h.value.homeWhy, 'another player');
    assert.strictEqual(s.S.core.construction.place(50, 12, 'IronMine').precheck(), 'not on the home island');
    s.restoreMode();
});

// Answers game.def('global') with a building group; every other name falls
// through to the previous definition source.
function installBuildingGroup(H, group) {
    var prev = H.host.game.def;
    H.host.game.def = function (name) {
        if (name === 'global') return group;
        return typeof prev === 'function' ? prev.apply(this, arguments) : null;
    };
}

function durationGroup(map, calls) {
    return {
        buildingGroup: {
            GetSpriteLibContainer: function (n) {
                if (calls) calls.push(n);
                return map.hasOwnProperty(n) ? { mConstructionDuration: map[n] } : null;
            }
        }
    };
}

t.test('buildDuration: the number for a known name, null for an unknown one', function () {
    var s = setup();
    installBuildingGroup(s.H, durationGroup({ BronzeMine: 180000 }));
    assert.strictEqual(s.S.core.construction.buildDuration('BronzeMine'), 180000);
    assert.strictEqual(s.S.core.construction.buildDuration('IronMine'), null);
    s.restoreMode();
});

t.test('buildDuration: null when the host group, its member or the lookup is unusable', function () {
    var s = setup();
    var C = s.S.core.construction;
    installBuildingGroup(s.H, null);
    assert.strictEqual(C.buildDuration('BronzeMine'), null);
    installBuildingGroup(s.H, {});
    assert.strictEqual(C.buildDuration('BronzeMine'), null);
    installBuildingGroup(s.H, { buildingGroup: { GetSpriteLibContainer: 5 } });
    assert.strictEqual(C.buildDuration('BronzeMine'), null);
    installBuildingGroup(s.H, { buildingGroup: { GetSpriteLibContainer: function () { return null; } } });
    assert.strictEqual(C.buildDuration('BronzeMine'), null);
    installBuildingGroup(s.H, { buildingGroup: { GetSpriteLibContainer: function () { throw new Error('host gone'); } } });
    assert.strictEqual(C.buildDuration('BronzeMine'), null);
    s.restoreMode();
});

t.test('buildDuration: null for a zero, negative, NaN or string duration', function () {
    var s = setup();
    var C = s.S.core.construction;
    installBuildingGroup(s.H, durationGroup({ A: 0, B: -5, C: NaN, D: '180000', E: Infinity }));
    ['A', 'B', 'C', 'D', 'E'].forEach(function (n) {
        assert.strictEqual(C.buildDuration(n), null, n);
    });
    s.restoreMode();
});

t.test('buildDuration: a non-string or empty name is null without calling the host', function () {
    var s = setup();
    var calls = [];
    installBuildingGroup(s.H, durationGroup({ BronzeMine: 180000 }, calls));
    var C = s.S.core.construction;
    [undefined, null, 5, {}, ''].forEach(function (n) {
        assert.strictEqual(C.buildDuration(n), null);
    });
    assert.strictEqual(calls.length, 0);
    s.restoreMode();
});

t.test('buildDuration: inside a read pass two calls for one name read the host once', function () {
    var s = setup();
    var calls = [];
    installBuildingGroup(s.H, durationGroup({ BronzeMine: 180000 }, calls));
    var C = s.S.core.construction;
    var got = [];
    s.S.kernel.hostRead.pass(function () {
        got.push(C.buildDuration('BronzeMine'));
        got.push(C.buildDuration('BronzeMine'));
    });
    assert.deepStrictEqual(got, [180000, 180000]);
    assert.strictEqual(calls.length, 1);
    s.restoreMode();
});
