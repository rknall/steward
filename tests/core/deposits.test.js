'use strict';

var t = require('../runner');
var harness = require('../harness');

// Boots a harness with a mounted zone holding the given deposits per type.
function setup(byType) {
    var H = harness.boot();
    var zb = H.zone.zone();
    for (var name in byType) {
        if (Object.prototype.hasOwnProperty.call(byType, name)) zb.deposits(name, byType[name]);
    }
    var z = zb.mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    return { H: H, sdm: z.zone.mStreetDataMap };
}

t.test('byType returns the host vector contents', function () {
    var a = harness.boot().zone.deposit({ name: 'IronOre', grid: 1 });
    var b = harness.boot().zone.deposit({ name: 'IronOre', grid: 2 });
    var s = setup({ IronOre: [a, b] });
    var got = s.H.Steward.core.deposits.byType('IronOre');
    t.assert.strictEqual(got.length, 2);
    t.assert.strictEqual(got[0], a);
    t.assert.strictEqual(got[1], b);
});

t.test('byType retries once after a transient throw', function () {
    var d = harness.boot().zone.deposit({ name: 'IronOre', grid: 1 });
    var s = setup({ IronOre: [d] });
    var calls = 0;
    s.sdm.getDeposits_vectorByType = function () {
        calls++;
        if (calls === 1) throw new Error('[undefined] is not a function');
        return [d];
    };
    var got = s.H.Steward.core.deposits.byType('IronOre');
    t.assert.strictEqual(got.length, 1);
    t.assert.strictEqual(got[0], d);
    t.assert.strictEqual(calls, 2);
    var logs = s.H.logs().filter(function (l) {
        return l.level === 'log' && l.category === 'deposits';
    });
    t.assert.ok(logs.length >= 1, 'recovery should be logged');
});

t.test('byType throws when the host call fails twice', function () {
    var s = setup({ IronOre: [] });
    var calls = 0;
    s.sdm.getDeposits_vectorByType = function () {
        calls++;
        throw new Error('[undefined] is not a function');
    };
    var msg = null;
    try { s.H.Steward.core.deposits.byType('IronOre'); }
    catch (e) { msg = e.message; }
    t.assert.ok(msg !== null, 'byType should throw');
    t.assert.ok(msg.indexOf('IronOre') !== -1);
    t.assert.strictEqual(calls, 2);
});

t.test('byType does not fall back to mDepositContainer', function () {
    var d = harness.boot().zone.deposit({ name: 'IronOre', grid: 1 });
    var s = setup({ IronOre: [] });
    s.sdm.mDepositContainer = { length: 1, 0: d };
    s.sdm.getDeposits_vectorByType = function () { throw new Error('boom'); };
    t.assert.throws(function () { s.H.Steward.core.deposits.byType('IronOre'); });
});

t.test('byType throws when the host method is missing', function () {
    var s = setup({ IronOre: [] });
    delete s.sdm.getDeposits_vectorByType;
    t.assert.throws(function () { s.H.Steward.core.deposits.byType('IronOre'); });
});

t.test('byType throws when there is no current zone', function () {
    var s = setup({ IronOre: [] });
    s.H.host.game.gi.mCurrentPlayerZone = null;
    t.assert.throws(function () { s.H.Steward.core.deposits.byType('IronOre'); });
});

t.test('byTypeRead is unreadable where byType throws', function () {
    var d = harness.boot().zone.deposit({ name: 'IronOre', grid: 1 });
    var s = setup({ IronOre: [d] });
    var D = s.H.Steward.core.deposits;
    var ok = D.byTypeRead('IronOre');
    t.assert.strictEqual(ok.state, 'ok');
    t.assert.strictEqual(ok.value.length, 1);
    s.sdm.getDeposits_vectorByType = function () { throw new Error('boom'); };
    var r = D.byTypeRead('IronOre');
    t.assert.strictEqual(r.state, 'unreadable');
    t.assert.ok(r.why.indexOf('boom') !== -1);
    t.assert.throws(function () { D.byType('IronOre'); });
});

t.test('depletedManagedRead is unreadable when the building list is', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var za = H.zone.zone()
        .building(H.zone.building({ name: 'DepletedIronOre', grid: 1 }))
        .building(H.zone.building({ name: 'Farm', grid: 2 }));
    H.installZone(za);
    var r = D.depletedManagedRead();
    t.assert.strictEqual(r.state, 'ok');
    t.assert.strictEqual(r.value.length, 1);
    H.host.game.gi.mCurrentPlayerZone = null;
    t.assert.strictEqual(D.depletedManagedRead().state, 'notReady');
    H.host.game.gi.mCurrentPlayerZone = {};
    t.assert.strictEqual(D.depletedManagedRead().state, 'unreadable');
});

t.test('depleted and depletedManagedRead agree on the Depleted prefix', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var za = H.zone.zone()
        .building(H.zone.building({ name: 'DepletedIronOre', grid: 1 }))
        .building(H.zone.building({ name: 'DepletedFoo', grid: 2 }))
        .building(H.zone.building({ name: 'IronOreMine', grid: 3 }));
    H.installZone(za);
    t.assert.strictEqual(D.depleted().length, 2);
    var r = D.depletedManagedRead();
    t.assert.strictEqual(r.state, 'ok');
    t.assert.strictEqual(r.value.length, 1);
    t.assert.strictEqual(H.Steward.core.buildings.name(r.value[0]), 'DepletedIronOre');
});

t.test('list concatenates byType over types()', function () {
    var Z = harness.boot().zone;
    var s = setup({
        IronOre: [Z.deposit({ name: 'IronOre', grid: 1 })],
        Coal:    [Z.deposit({ name: 'Coal', grid: 2 })]
    });
    t.assert.strictEqual(s.H.Steward.core.deposits.list().length, 2);
});

t.test('byGrid finds a deposit by grid', function () {
    var d = harness.boot().zone.deposit({ name: 'IronOre', grid: 12 });
    var s = setup({ IronOre: [d] });
    t.assert.strictEqual(s.H.Steward.core.deposits.byGrid(12), d);
    t.assert.strictEqual(s.H.Steward.core.deposits.byGrid(99), null);
});

// byTypeRead as a zone source. Runs without a zone-generation provider.
var zonegen = require('../stubs/zonegen');

t.test('byTypeRead is ok with the zoneId', function () {
    var d = harness.boot().zone.deposit({ name: 'IronOre', grid: 1 });
    var s = setup({ IronOre: [d] });
    var restore = zonegen.degraded(s.H.Steward);
    var r = s.H.Steward.core.deposits.byTypeRead('IronOre');
    t.assert.strictEqual(r.state, 'ok');
    t.assert.strictEqual(r.value[0], d);
    t.assert.strictEqual(r.zoneId, s.H.Steward.core.zone.id());
    restore();
});

t.test('byTypeRead is notReady without a zone', function () {
    var s = setup({ IronOre: [] });
    var restore = zonegen.degraded(s.H.Steward);
    s.H.host.game.gi.mCurrentPlayerZone = null;
    t.assert.strictEqual(s.H.Steward.core.deposits.byTypeRead('IronOre').state, 'notReady');
    restore();
});

t.test('byTypeRead is unreadable when both host calls throw', function () {
    var s = setup({ IronOre: [] });
    var restore = zonegen.degraded(s.H.Steward);
    var calls = 0;
    s.sdm.getDeposits_vectorByType = function () { calls++; throw new Error('boom'); };
    var r = s.H.Steward.core.deposits.byTypeRead('IronOre');
    t.assert.strictEqual(r.state, 'unreadable');
    t.assert.strictEqual(calls, 2);
    restore();
});

t.test('byTypeRead is memoized inside a read pass', function () {
    var d = harness.boot().zone.deposit({ name: 'IronOre', grid: 1 });
    var s = setup({ IronOre: [d] });
    var restore = zonegen.degraded(s.H.Steward);
    var calls = 0;
    var orig = s.sdm.getDeposits_vectorByType;
    s.sdm.getDeposits_vectorByType = function (n) { calls++; return orig(n); };
    var D = s.H.Steward.core.deposits;
    s.H.Steward.kernel.hostRead.pass(function () {
        D.byTypeRead('IronOre');
        D.byTypeRead('IronOre');
    });
    t.assert.strictEqual(calls, 1);
    D.byTypeRead('IronOre');
    D.byTypeRead('IronOre');
    t.assert.strictEqual(calls, 3);
    restore();
});

t.test('byType gives an empty result for a vector that is not array-like', function () {
    var s = setup({ IronOre: [] });
    s.sdm.getDeposits_vectorByType = function () { return {}; };
    var got = s.H.Steward.core.deposits.byType('IronOre');
    t.assert.strictEqual(got.length, 0);
});

// removeDepleted bypasses the packets wrapper, so it stamps the packet record itself.
function removalSetup(home, depOpts) {
    var H = harness.boot({ now: function () { return 5000; } });
    var zb = H.zone.zone();
    var dep = { name: 'DepletedIronOre', grid: 7 };
    for (var k in depOpts) if (Object.prototype.hasOwnProperty.call(depOpts, k)) dep[k] = depOpts[k];
    zb.building(H.zone.building(dep));
    zb.building(H.zone.building({ name: 'IronMine', grid: 8 }));
    var z = zb.mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    H.host.game.gi.mCurrentViewedZoneID = 1;
    H.host.game.gi.isOnHomzone = function () { return home !== false; };
    z.zone.sent = [];
    z.zone.SendDestructBuildingCommand = function (b, src) { z.zone.sent.push([b.GetGrid(), src]); };
    var restore = zonegen.degraded(H.Steward);
    return { H: H, zone: z.zone, restore: restore };
}

t.test('removeDepleted stamps the packet record under the calling module', function () {
    var s = removalSetup();
    s.H.Steward.kernel._currentModule = 'geologists';
    var ok = s.H.Steward.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7), { zone: s.zone });
    s.H.Steward.kernel._currentModule = null;
    t.assert.strictEqual(ok, s.H.Steward.RemoveResult.Sent);
    t.assert.strictEqual(s.zone.sent.length, 1);
    var got = s.H.Steward.core.packets.lastSent('adventures');
    t.assert.strictEqual(got.moduleId, 'geologists');
    t.assert.strictEqual(got.at, 5000);
    s.restore();
});

t.test('a refused removeDepleted stamps nothing', function () {
    var away = removalSetup(false);
    t.assert.strictEqual(away.H.Steward.core.deposits.removeDepleted(away.zone.GetBuildingFromGridPosition(7)), away.H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(away.H.Steward.core.packets.lastSent(null), null);
    away.restore();
    var s = removalSetup();
    t.assert.strictEqual(s.H.Steward.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(8)), s.H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(s.H.Steward.core.packets.lastSent(null), null);
    s.restore();
});

t.test('removeDepleted refuses and sends nothing for a zone without SendDestructBuildingCommand', function () {
    var s = removalSetup();
    var live = s.zone.GetBuildingFromGridPosition(7);
    s.zone.SendDestructBuildingCommand = undefined;
    t.assert.strictEqual(s.H.Steward.core.deposits.removeDepleted(live, { zone: s.zone }), s.H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(s.zone.sent.length, 0);
    t.assert.strictEqual(s.H.Steward.core.packets.lastSent(null), null);
    s.restore();
});

t.test('removeDepleted sends nothing to a deposit already being destroyed', function () {
    var s = removalSetup(true, { destroying: true });
    var res = s.H.Steward.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7));
    t.assert.strictEqual(res, s.H.Steward.RemoveResult.Destroying);
    t.assert.strictEqual(s.zone.sent.length, 0);
    t.assert.strictEqual(s.H.Steward.core.packets.lastSent(null), null);
    s.restore();
});

t.test('removeDepleted still sends when the deposit is not being destroyed', function () {
    var s = removalSetup(true, { destroying: false });
    var res = s.H.Steward.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7));
    t.assert.strictEqual(res, s.H.Steward.RemoveResult.Sent);
    t.assert.strictEqual(s.zone.sent.length, 1);
    s.restore();
});

t.test('removeDepleted refuses when the destruction state throws', function () {
    var s = removalSetup();
    s.zone.GetBuildingFromGridPosition(7).IsInDestruction = function () { throw new Error('bridge'); };
    var res = s.H.Steward.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7));
    t.assert.strictEqual(res, s.H.Steward.RemoveResult.Unreadable);
    t.assert.strictEqual(s.zone.sent.length, 0);
    t.assert.strictEqual(s.H.Steward.core.packets.lastSent(null), null);
    s.restore();
});

t.test('removeDepleted sends nothing and stamps nothing while the autoTSO gate holds', function () {
    var s = removalSetup();
    var S = s.H.Steward;
    var noted = 0;
    var realNote = S.core.packets.noteSend;
    S.core.packets.noteSend = function () { noted++; return realNote.apply(this, arguments); };
    S.kernel.foreign.held = function () { return S.kernel.foreign.HELD; };
    var res = S.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7));
    t.assert.strictEqual(res, S.RemoveResult.Held);
    t.assert.strictEqual(s.zone.sent.length, 0);
    t.assert.strictEqual(noted, 0);
    t.assert.strictEqual(S.core.packets.lastSent(null), null);
    S.kernel.foreign.held = function () { return null; };
    t.assert.strictEqual(S.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7)), S.RemoveResult.Sent);
    t.assert.strictEqual(s.zone.sent.length, 1);
    t.assert.strictEqual(noted, 1);
    s.restore();
});

t.test('removeDepleted asks the gate about deposit removal', function () {
    var s = removalSetup();
    var S = s.H.Steward;
    var asked = [];
    S.kernel.foreign.held = function (scope) { asked.push(scope); return null; };
    S.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7));
    t.assert.strictEqual(asked.length, 1);
    t.assert.strictEqual(asked[0], S.ForeignHold.DepositRemoval);
    s.restore();
});

t.test('a busy drunkenMiner does not hold removal', function () {
    var s = removalSetup();
    var S = s.H.Steward;
    s.H.ctx.window = { TSO_DrunkenMiner: {
        apiVersion: 2,
        runs: { build: { active: true, grids: [7] }, upgrade: { active: true, grids: [8] } },
        sender: { items: [{ grid: 7 }] },
        stopWatch: { a: { grid: 8 } },
        receipts: { build: {}, upgrade: {} }
    } };
    t.assert.strictEqual(S.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7)), S.RemoveResult.Sent);
    t.assert.strictEqual(s.zone.sent.length, 1);
    s.restore();
});

t.test('a running autoTSO holds removal', function () {
    var s = removalSetup();
    var S = s.H.Steward;
    s.H.ctx.aQueue = { queue: [], last: 5000 - 1000 };
    t.assert.strictEqual(S.core.deposits.removeDepleted(s.zone.GetBuildingFromGridPosition(7)), S.RemoveResult.Held);
    t.assert.strictEqual(s.zone.sent.length, 0);
    s.restore();
});

t.test('amountOf returns the host amount', function () {
    var Z = harness.boot().zone;
    var D = harness.boot().Steward.core.deposits;
    t.assert.strictEqual(D.amountOf(Z.deposit({ name: 'IronOre', grid: 1, amount: 43 })), 43);
    t.assert.strictEqual(D.amountOf(Z.deposit({ name: 'IronOre', grid: 1, amount: 0 })), 0);
});

t.test('amountOf is null for missing, throwing, NaN, string, undefined, negative and Infinity', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var vals = [NaN, '43', undefined, null, -1, Infinity];
    t.assert.strictEqual(D.amountOf(null), null);
    t.assert.strictEqual(D.amountOf({}), null);
    t.assert.strictEqual(D.amountOf({ GetAmount: function () { throw new Error('boom'); } }), null);
    vals.forEach(function (v) {
        t.assert.strictEqual(D.amountOf({ GetAmount: function () { return v; } }), null, String(v));
    });
});

t.test('amount maps an unreadable amount to 0', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    t.assert.strictEqual(D.amount({ GetAmount: function () { return 7; } }), 7);
    t.assert.strictEqual(D.amount({ GetAmount: function () { return NaN; } }), 0);
    t.assert.strictEqual(D.amount({}), 0);
    t.assert.strictEqual(D.amount(null), 0);
});

t.test('snapshot reads grid, name, amount and max', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var r = D.snapshot(H.zone.deposit({ name: 'GoldOre', grid: 8668, amount: 1200, max: 5000 }));
    t.assert.strictEqual(H.Steward.kernel.read.isOk(r), true);
    t.assert.strictEqual(r.value.grid, 8668);
    t.assert.strictEqual(r.value.gridAfter, 8668);
    t.assert.strictEqual(r.value.name, 'GoldOre');
    t.assert.strictEqual(r.value.amount, 1200);
    t.assert.strictEqual(r.value.max, 5000);
});

t.test('snapshot max is null when GetMaxAmount is missing, throws or is not positive', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    t.assert.strictEqual(D.snapshot(H.zone.deposit({ name: 'GoldOre', grid: 5, amount: 1 })).value.max, null);
    var thrower = H.zone.deposit({ name: 'GoldOre', grid: 5, amount: 1 });
    thrower.GetMaxAmount = function () { throw new Error('boom'); };
    t.assert.strictEqual(D.snapshot(thrower).value.max, null);
    [0, -3, NaN, '9'].forEach(function (v) {
        var d = H.zone.deposit({ name: 'GoldOre', grid: 5, amount: 1 });
        d.GetMaxAmount = function () { return v; };
        t.assert.strictEqual(D.snapshot(d).value.max, null, String(v));
    });
});

t.test('snapshot is unreadable for no deposit, grid 0, empty name, unreadable amount', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var R = H.Steward.kernel.read;
    t.assert.strictEqual(R.isOk(D.snapshot(null)), false);
    t.assert.strictEqual(R.isOk(D.snapshot(H.zone.deposit({ name: 'GoldOre', grid: 0, amount: 1 }))), false);
    var noName = H.zone.deposit({ grid: 5, amount: 1 });
    noName.GetName_string = function () { return ''; };
    t.assert.strictEqual(R.isOk(D.snapshot(noName)), false);
    var noAmt = H.zone.deposit({ name: 'GoldOre', grid: 5, amount: 1 });
    noAmt.GetAmount = function () { return NaN; };
    t.assert.strictEqual(R.isOk(D.snapshot(noAmt)), false);
});

t.test('snapshotMismatch names a foreign name, a grid that moved between reads, and an amount above max', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var Z = H.zone;
    var iron = D.snapshot(Z.deposit({ name: 'IronOre', grid: 8668, amount: 43 })).value;
    t.assert.strictEqual(D.snapshotMismatch(iron, 'GoldOre', 8668), 'deposit reads IronOre, not GoldOre');
    var moving = Z.deposit({ name: 'GoldOre', grid: 8668, amount: 43 });
    var calls = 0;
    moving.GetGrid = function () { calls++; return calls === 1 ? 8668 : 1563; };
    t.assert.strictEqual(D.snapshotMismatch(D.snapshot(moving).value, 'GoldOre', 8668),
        'deposit grid read 8668 then 1563, not 8668');
    var big = D.snapshot(Z.deposit({ name: 'GoldOre', grid: 8668, amount: 6000, max: 5000 })).value;
    t.assert.strictEqual(D.snapshotMismatch(big, 'GoldOre', 8668), 'deposit amount 6000 above its max 5000');
});

t.test('snapshotMismatchKind names the reason kind without the numbers', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var Z = H.zone;
    var iron = D.snapshot(Z.deposit({ name: 'IronOre', grid: 8668, amount: 43 })).value;
    t.assert.strictEqual(D.snapshotMismatchKind(iron, 'GoldOre', 8668), 'name');
    var moving = Z.deposit({ name: 'GoldOre', grid: 8668, amount: 43 });
    var calls = 0;
    moving.GetGrid = function () { calls++; return calls === 1 ? 8668 : 1563; };
    t.assert.strictEqual(D.snapshotMismatchKind(D.snapshot(moving).value, 'GoldOre', 8668), 'grid');
    var big = D.snapshot(Z.deposit({ name: 'GoldOre', grid: 8668, amount: 6000, max: 5000 })).value;
    var bigger = D.snapshot(Z.deposit({ name: 'GoldOre', grid: 8668, amount: 7000, max: 5000 })).value;
    t.assert.strictEqual(D.snapshotMismatchKind(big, 'GoldOre', 8668), 'amount');
    t.assert.strictEqual(D.snapshotMismatchKind(bigger, 'GoldOre', 8668), 'amount');
    var ok = D.snapshot(Z.deposit({ name: 'GoldOre', grid: 8668, amount: 43, max: 5000 })).value;
    t.assert.strictEqual(D.snapshotMismatchKind(ok, 'GoldOre', 8668), null);
});

t.test('snapshotMismatch is null for the expected deposit', function () {
    var H = harness.boot();
    var D = H.Steward.core.deposits;
    var s = D.snapshot(H.zone.deposit({ name: 'GoldOre', grid: 8668, amount: 43, max: 5000 })).value;
    t.assert.strictEqual(D.snapshotMismatch(s, 'GoldOre', 8668), null);
    var noMax = D.snapshot(H.zone.deposit({ name: 'GoldOre', grid: 8668, amount: 43 })).value;
    t.assert.strictEqual(D.snapshotMismatch(noMax, 'GoldOre', 8668), null);
});

t.test('removeDepleted refuses and stamps nothing when the send member is gone after the guard', function () {
    var s = removalSetup();
    var live = s.zone.GetBuildingFromGridPosition(7);
    var probe = require('../stubs/specialists').flipAfter(s.zone, 'SendDestructBuildingCommand', 1);
    var res = s.H.Steward.core.deposits.removeDepleted(live, { zone: s.zone });
    t.assert.strictEqual(res, s.H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(probe.reads(), 2);
    t.assert.strictEqual(s.zone.sent.length, 0);
    t.assert.strictEqual(s.H.Steward.core.packets.lastSent(null), null);
    s.restore();
});

t.test('amountsRead maps grid to amount and max, keeps an amount above max, null max without GetMaxAmount', function () {
    var Z = harness.boot().zone;
    var s = setup({ Corn: [
        Z.deposit({ name: 'Corn', grid: 5, amount: 56, max: 45 }),
        Z.deposit({ name: 'Corn', grid: 6, amount: 10 })
    ] });
    var r = s.H.Steward.core.deposits.amountsRead('Corn');
    t.assert.strictEqual(r.state, s.H.Steward.kernel.read.OK);
    t.assert.strictEqual(r.value[5].amount, 56);
    t.assert.strictEqual(r.value[5].max, 45);
    t.assert.strictEqual(r.value[6].amount, 10);
    t.assert.strictEqual(r.value[6].max, null);
});

t.test('amountsRead gives a null amount for a throwing GetAmount', function () {
    var Z = harness.boot().zone;
    var d = Z.deposit({ name: 'Corn', grid: 7, max: 45 });
    d.GetAmount = function () { throw new Error('boom'); };
    var s = setup({ Corn: [d] });
    var r = s.H.Steward.core.deposits.amountsRead('Corn');
    t.assert.strictEqual(r.value[7].amount, null);
    t.assert.strictEqual(r.value[7].max, 45);
});

t.test('amountsRead is unreadable where byTypeRead is', function () {
    var s = setup({});
    s.sdm.getDeposits_vectorByType = function () { throw new Error('down'); };
    var r = s.H.Steward.core.deposits.amountsRead('Corn');
    t.assert.strictEqual(r.state, s.H.Steward.kernel.read.UNREADABLE);
});

t.test('amountsRead keeps the zoneId of the deposit read', function () {
    var Z = harness.boot().zone;
    var s = setup({ Corn: [Z.deposit({ name: 'Corn', grid: 5, amount: 1, maxAmount: 2 })] });
    var restore = zonegen.degraded(s.H.Steward);
    var r = s.H.Steward.core.deposits.amountsRead('Corn');
    t.assert.strictEqual(r.state, s.H.Steward.kernel.read.OK);
    t.assert.strictEqual(r.zoneId, s.H.Steward.core.zone.id());
    restore();
});

t.test('amountsRead gives a null max for a throwing GetMaxAmount', function () {
    var Z = harness.boot().zone;
    var d = Z.deposit({ name: 'Corn', grid: 7, amount: 3 });
    d.GetMaxAmount = function () { throw new Error('boom'); };
    var s = setup({ Corn: [d] });
    var r = s.H.Steward.core.deposits.amountsRead('Corn');
    t.assert.strictEqual(r.value[7].amount, 3);
    t.assert.strictEqual(r.value[7].max, null);
});

t.test('removeDepleted refuses while home settles and sends once it is ready', function () {
    var H = harness.boot({ now: function () { return 5000; } });
    var zb = H.zone.zone();
    zb.building(H.zone.building({ name: 'DepletedIronOre', grid: 7 }));
    var z = zb.mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    H.host.game.gi.mCurrentViewedZoneID = 1;
    H.host.game.gi.isOnHomzone = function () { return true; };
    z.zone.sent = [];
    z.zone.SendDestructBuildingCommand = function (b) { z.zone.sent.push(b.GetGrid()); };
    var p = zonegen.provider(H.Steward, H.host.game, { settleMs: 20000 });
    var b = z.zone.GetBuildingFromGridPosition(7);
    t.assert.strictEqual(H.Steward.core.deposits.removeDepleted(b), H.Steward.RemoveResult.Refused);
    t.assert.strictEqual(z.zone.sent.length, 0);
    p.restore();
    var ok = zonegen.ready(H.Steward);
    t.assert.strictEqual(H.Steward.core.deposits.removeDepleted(b), H.Steward.RemoveResult.Sent);
    t.assert.strictEqual(z.zone.sent.length, 1);
    ok();
});
