'use strict';

var t = require('../runner');
var realHarness = require('../harness');
var ZG = require('../stubs/zonegen');

// Mining logic tests, not the home gate: boot with no zone-helper provider so
// a build waits on two agreeing empty reads on two ticks.
var harness = Object.create(realHarness);
harness.boot = function () {
    var H = realHarness.boot.apply(realHarness, arguments);
    H.restoreZone = ZG.degraded(H.Steward);
    return H;
};

var ALL = ['Stone', 'BronzeOre', 'Marble', 'IronOre', 'GoldOre',
           'Coal', 'Granite', 'TitaniumOre', 'Salpeter'];
var MINE = { BronzeOre: 'BronzeMine', IronOre: 'IronMine', TitaniumOre: 'TitaniumMine' };

// Settings with only the named deposit types enabled, build on, the rest off.
function settingsFor(names, tweak) {
    var deposits = {};
    for (var i = 0; i < ALL.length; i++) {
        var on = names.indexOf(ALL[i]) >= 0;
        deposits[ALL[i]] = { enabled: on, build: on, upgrade: false,
                             targetLevel: 3, pause: false, buff: '', refill: '' };
    }
    if (tweak) tweak(deposits);
    return { enabled: true, actionDelay: 0, deposits: deposits };
}

// Answers def('global') with per-mine construction durations. A mine missing
// from `durations` gets a container without the field; `durations` null removes
// the global definition altogether.
function installDurations(H, durations) {
    var prev = H.host.game.def;
    H.host.game.def = function (name) {
        if (name === 'global') {
            if (!durations) return null;
            return { buildingGroup: { GetSpriteLibContainer: function (n) {
                return Object.prototype.hasOwnProperty.call(durations, n)
                    ? { mConstructionDuration: durations[n] } : {};
            } } };
        }
        return typeof prev === 'function' ? prev.apply(this, arguments) : null;
    };
}

// grids: ordered list of [depositName, grid]; slots: free build slots.
function fixture(grids, slots, durations, tweak) {
    var H = harness.boot();
    var byType = {};
    var names = [];
    for (var i = 0; i < grids.length; i++) {
        var n = grids[i][0];
        if (!byType[n]) { byType[n] = []; names.push(n); }
        byType[n].push(H.zone.deposit({ name: n, grid: grids[i][1] }));
    }
    // A building on the map so the building list reads.
    var z = H.zone.zone().building(H.zone.building({ name: 'Woodcutter', grid: 99 }));
    for (var k = 0; k < names.length; k++) z.deposits(names[k], byType[names[k]]);
    z.buildQueue(0, slots).mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    H.host.game.gi.mCurrentViewedZoneID = 1;
    installDurations(H, durations);
    H.settings.write('mining', settingsFor(names, tweak));
    return { H: H, z: z };
}

function plan(H, tick) {
    H.module('mining').plan({ zone: { isHome: true }, tick: tick });
}

function confirm(H) {
    plan(H, 1);
    H.clearQueued();
    plan(H, 2);
}

function builds(H) {
    return H.queued().filter(function (e) { return e.name === 'mining.buildMine'; });
}

function mineNames(H) {
    return builds(H).map(function (e) { return e.params[3]; });
}

function orderLogs(H) {
    return H.logs().filter(function (l) {
        return l.category === 'mining' &&
               l.args.join(' ').indexOf('build order (shortest build time first)') >= 0;
    });
}

var TITANIUM_FIRST = [['TitaniumOre', 5], ['IronOre', 6], ['BronzeOre', 7]];
var D = { BronzeMine: 180000, IronMine: 360000, TitaniumMine: 2400000 };

t.test('builds go shortest first, limited by the free slots', function () {
    var f = fixture(TITANIUM_FIRST, 1, D);
    confirm(f.H);
    t.assert.deepStrictEqual(mineNames(f.H), ['BronzeMine']);
    t.assert.strictEqual(builds(f.H)[0].params[1], 7);

    f = fixture(TITANIUM_FIRST, 3, D);
    confirm(f.H);
    t.assert.deepStrictEqual(mineNames(f.H), ['BronzeMine', 'IronMine', 'TitaniumMine']);
    t.assert.deepStrictEqual(builds(f.H).map(function (e) { return e.params[1]; }), [7, 6, 5]);
});

t.test('a shorter build time beats the deposit type order', function () {
    var f = fixture(TITANIUM_FIRST, 3,
        { BronzeMine: 900000, IronMine: 360000, TitaniumMine: 100000 });
    confirm(f.H);
    t.assert.deepStrictEqual(mineNames(f.H), ['TitaniumMine', 'IronMine', 'BronzeMine']);
});

t.test('equal build times go by type order, then deposit list order', function () {
    var f = fixture([['IronOre', 9], ['IronOre', 4], ['BronzeOre', 7]], 3,
        { BronzeMine: 200000, IronMine: 200000 });
    confirm(f.H);
    t.assert.deepStrictEqual(mineNames(f.H), ['BronzeMine', 'IronMine', 'IronMine']);
    t.assert.deepStrictEqual(builds(f.H).map(function (e) { return e.params[1]; }), [7, 9, 4]);
});

t.test('with no readable build time the order is type order, then list order', function () {
    [null, {}].forEach(function (durations) {
        var f = fixture([['TitaniumOre', 5], ['IronOre', 9], ['IronOre', 4], ['BronzeOre', 7]],
            4, durations);
        confirm(f.H);
        t.assert.deepStrictEqual(mineNames(f.H),
            ['BronzeMine', 'IronMine', 'IronMine', 'TitaniumMine']);
        t.assert.deepStrictEqual(builds(f.H).map(function (e) { return e.params[1]; }),
            [7, 9, 4, 5]);
    });
});

t.test('an unreadable build time sorts after every readable one', function () {
    // Bronze is unreadable although it is first in type order.
    var f = fixture(TITANIUM_FIRST, 3, { IronMine: 360000, TitaniumMine: 2400000 });
    confirm(f.H);
    t.assert.deepStrictEqual(mineNames(f.H), ['IronMine', 'TitaniumMine', 'BronzeMine']);
});

t.test('an unaffordable shortest mine does not take the only slot', function () {
    var f = fixture(TITANIUM_FIRST, 1, D);
    var real = f.z.zone.GetResources;
    f.z.zone.GetResources = function () {
        var res = real.apply(this, arguments);
        res.CanPlayerAffordBuilding = function (n) { return n !== 'BronzeMine'; };
        return res;
    };
    confirm(f.H);
    t.assert.deepStrictEqual(mineNames(f.H), ['IronMine']);
});

t.test('a build of a later type goes before an upgrade of an earlier one', function () {
    var H = harness.boot();
    var mine = H.zone.building({ name: 'IronMine', grid: 13, level: 1,
                                 upgradable: true, upgrading: false });
    var z = H.zone.zone()
        .deposits('IronOre', [H.zone.deposit({ name: 'IronOre', grid: 13 })])
        .deposits('TitaniumOre', [H.zone.deposit({ name: 'TitaniumOre', grid: 20 })])
        .building(mine)
        .buildQueue(0, 1)
        .mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    H.host.game.gi.mCurrentViewedZoneID = 1;
    installDurations(H, D);
    H.settings.write('mining', settingsFor(['IronOre', 'TitaniumOre'], function (d) {
        d.IronOre.build = false;
        d.IronOre.upgrade = true;
        d.TitaniumOre.build = true;
    }));
    confirm(H);
    var names = H.queued().map(function (e) { return e.name + ':' + e.params[1]; });
    t.assert.deepStrictEqual(names, ['mining.buildMine:20']);
});

t.test('the order line names the queued builds and their raw build times', function () {
    var f = fixture([['TitaniumOre', 5], ['BronzeOre', 7]], 2, { BronzeMine: 180000 });
    confirm(f.H);
    var lines = orderLogs(f.H);
    t.assert.strictEqual(lines.length, 1);
    var text = lines[0].args.join(' ');
    var b = text.indexOf('BronzeMine grid 7 (build time 180000)');
    var ti = text.indexOf('TitaniumMine grid 5 (build time unknown)');
    t.assert.ok(b >= 0 && ti > b, text);
});

t.test('a pass that queues no build logs no order line', function () {
    var f = fixture(TITANIUM_FIRST, 3, D);
    plan(f.H, 1);                       // first sighting only
    t.assert.strictEqual(builds(f.H).length, 0);
    t.assert.strictEqual(orderLogs(f.H).length, 0);
});
