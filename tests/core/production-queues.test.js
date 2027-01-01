'use strict';

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var PS = require('../stubs/production');

var assert = t.assert;

// A home zone with one queue per production type the profiles know:
// units 0/7/8, buffs 1/6/11, books 2, a culture building 20, a workshop 30,
// and two types without an enum name (40 with a cooldown, 41 without).
// world.queues[type] = { entries: [...], grid, cooldown? }, where an entry is
// { type, amount, produced, timeMs, collectedMs, bonus, producedItems }.
function setup() {
    var world = {
        enumNames: { 0: 'barracks', 1: 'provisionhouse', 2: 'bookbinder', 6: 'fishhouse', 7: 'tier3',
            8: 'elitebarracks', 11: 'winery', 20: 'culturebuilding', 30: 'workshop' },
        enumCalls: 0,
        queues: {},
        unreadable: {},
        home: true,
        elite: { Rifleman: false, Marksman: true, Knight: false },
        costs: {
            Rifleman: [{ name_string: 'Population', amount: 1 }],
            Marksman: [{ name_string: 'Population', amount: 2 }],
            Knight:   [{ name_string: 'Population', amount: 3 }]
        },
        unitDescs: [
            { prod: 'Rifleman', elite: false },
            { prod: 'Marksman', elite: true },
            { prod: 'Ghost', elite: false }
        ],
        tier3: ['Knight', 'Phantom'],
        buffs: [
            { name: 'BB_Plank', group: '3', yield: 3, costs: [{ name_string: 'Gold', amount: 5 }] },
            { name: 'BB_Fish', group: '5', yield: 2, costs: [{ name_string: 'Gold', amount: 7 }] }
        ],
        books: [
            { id_string: 'Manuscript', levels_vector: [
                { amountProduced: 0, costs: [{ name_string: 'Gold', amount: 10 }] },
                { amountProduced: 5, costs: [{ name_string: 'Gold', amount: 20 }] },
                { amountProduced: 10, costs: [{ name_string: 'Gold', amount: 40 }] }
            ] },
            { id_string: 'Tome', levels_vector: [] }
        ],
        producedBooks: { Manuscript: 7 },
        timed: {
            30: [{ name: 'SteelSword', yield: 1, costs: [{ name_string: 'Iron', amount: 5 }] }]
        },
        stock: { Gold: 1000, Iron: 12, Manuscript: 0 },
        free: 1000,
        buildings: []
    };
    var ids = [0, 1, 2, 6, 7, 8, 11, 20, 30, 40, 41];
    for (var i = 0; i < ids.length; i++) world.queues[ids[i]] = { entries: [], grid: 1000 + ids[i] };
    world.queues[20].cooldown = 5000;
    world.queues[40].cooldown = 7000;

    var swmmo = {
        getDefinitionByName: function (name) {
            if (name !== 'Enums::TIMED_PRODUCTION_TYPE') return null;
            return {
                toString: function (type) {
                    world.enumCalls++;
                    if (!(type in world.enumNames)) throw new Error('no enum name');
                    return world.enumNames[type];
                }
            };
        }
    };
    var H = harness.boot({ sections: ['kernel', 'core'], host: { swmmo: swmmo } });
    var sent = AC.wire(H);

    function entryFake(e) {
        return {
            GetType_string:    function () { return e.type; },
            GetAmount:         function () { return e.amount; },
            GetProducedItems:  function () { return e.produced; },
            GetProductionTime: function () { return e.timeMs; },
            GetCollectedTime:  function () { return e.collectedMs; },
            GetProductionOrder: function () {
                return {
                    GetTimeBonus:      function () { return e.bonus; },
                    GetProductionVO:   function () { return { producedItems: e.producedItems }; }
                };
            }
        };
    }

    function queueFake(id) {
        var q = world.queues[id];
        var pb = { GetGrid: function () { return q.grid; } };
        if (typeof q.cooldown === 'number') pb.getRemainingCooldown = function () { return q.cooldown; };
        return {
            mProductionType: id,
            productionBuilding: pb,
            get mTimedProductions_vector() {
                if (world.unreadable[id]) throw new Error('queue read failed');
                return q.entries.map(entryFake);
            }
        };
    }

    var gi = H.host.game.gi;
    gi.mCurrentPlayerZone = {
        GetProductionQueue: function (id) { return world.queues[id] ? queueFake(id) : null; }
    };
    gi.mCurrentViewedZoneID = 77;
    gi.mCurrentPlayer = gi.mCurrentPlayer || {};
    gi.isOnHomzone = function () { return world.home; };
    H.host.game.getResources = function () {
        return {
            GetResourceAmount: function (name) { return world.stock[name]; },
            GetFree: function () { return world.free; },
            GetPlayerResource: function (name) { return { producedAmount: world.producedBooks[name] }; }
        };
    };
    sent.registerDef('MilitarySystem::cMilitaryUnitBase', {
        GetUnitBaseForType: function (name) {
            if (!(name in world.elite)) return null;
            return {
                GetIsElite: function () { return world.elite[name]; },
                GetCosts_vector: function () { return world.costs[name]; }
            };
        }
    });
    sent.registerDef('MilitarySystem::cMilitaryUnitDescription', {
        GetAllUnitDescriptions: function () {
            return world.unitDescs.map(function (u) {
                return {
                    GetIsElite: function () { return u.elite; },
                    GetProductionName_string: function () { return u.prod; }
                };
            });
        }
    });
    sent.registerDef('MilitarySystem::cMilitaryUnitData', {
        GetAllUnitDataByTier: function (all, tier) {
            return tier === 3 ? world.tier3.map(function (n) {
                return { GetProductionName_string: function () { return n; } };
            }) : [];
        }
    });
    sent.registerDef('BuffSystem::cBuff', {
        GetProduceableBuffDefinitions: function () {
            return world.buffs.map(function (d) {
                return {
                    GetName_string: function () { return d.name; },
                    GetGroup_string: function () { return d.group; },
                    GetProductionAmount: function () { return d.yield; },
                    GetCosts_vector: function () { return d.costs; }
                };
            });
        }
    });
    sent.registerDef('global', {
        skillPoints_vector: world.books,
        timedProductions_vector: (function () {
            var v = {};
            Object.keys(world.timed).forEach(function (k) {
                v[k] = world.timed[k].map(function (d) {
                    return {
                        name_string: d.name,
                        GetProductionAmount: function () { return d.yield; },
                        GetCosts_vector: function () { return d.costs; }
                    };
                });
            });
            return v;
        }())
    });

    var S = H.Steward;
    S.core.buildings.listRead = function () {
        if (world.buildingsUnreadable) return S.kernel.read.unreadable('building list unreadable', 1);
        return S.kernel.read.ok(world.buildings, 1);
    };
    return { H: H, S: S, P: S.core.production, sent: sent, world: world };
}

function building(name, grid, level, queueType, fallbackType) {
    var b = {
        GetBuildingName_string: function () { return name; },
        GetGrid: function () { return grid; },
        GetUpgradeLevel: function () { return level; }
    };
    if (queueType !== undefined) b.productionQueue = { mProductionType: queueType };
    if (fallbackType !== undefined) {
        b.productionQueue = {};
        b.productionType = fallbackType;
    }
    return b;
}

function run(b, def, onStep) {
    var results = [];
    var ok = b.S.core.actions.attempt(def, function (r) { results.push(r); });
    AC.drive(b.H, { onStep: onStep });
    return { ok: ok, results: results };
}

function names(list) {
    return list.map(function (x) { return x.name; }).join(',');
}

t.test('profile per kind', function () {
    var b = setup();
    var K = b.S.ProductionKind;
    var p0 = b.P.profile(0);
    assert.strictEqual(p0.kind, K.Units);
    assert.strictEqual(p0.confirmed, true);
    assert.strictEqual(p0.stackable, true);
    assert.strictEqual(p0.maxEntries, null);
    assert.strictEqual(p0.enumName, 'barracks');
    assert.strictEqual(b.P.profile(8).kind, K.Units);
    var p7 = b.P.profile(7);
    assert.strictEqual(p7.kind, K.Units);
    assert.strictEqual(p7.confirmed, false);
    assert.strictEqual(p7.stackable, false);
    assert.strictEqual(p7.maxEntries, 1);
    [1, 6, 11].forEach(function (id) {
        var p = b.P.profile(id);
        assert.strictEqual(p.kind, K.Buffs);
        assert.strictEqual(p.confirmed, true);
        assert.strictEqual(p.stackable, true);
    });
    var p2 = b.P.profile(2);
    assert.strictEqual(p2.kind, K.Books);
    assert.strictEqual(p2.perOrderMax, 1);
    assert.strictEqual(p2.maxEntries, 1);
    assert.strictEqual(p2.needsComplete, true);
    assert.strictEqual(p2.confirmed, false);
    var p20 = b.P.profile(20);
    assert.strictEqual(p20.kind, K.Cooldown);
    assert.strictEqual(p20.orderable, false);
    assert.strictEqual(p20.maxEntries, 0);
    var p30 = b.P.profile(30);
    assert.strictEqual(p30.kind, K.Timed);
    assert.strictEqual(p30.orderable, true);
    assert.strictEqual(p30.maxEntries, 1);
    assert.strictEqual(p30.confirmed, false);
    assert.strictEqual(p30.needsComplete, false);
    assert.strictEqual(b.P.profile('2'), null);
    assert.strictEqual(JSON.stringify(b.P.BUFF_QUEUES), '[1,6,11]');
    assert.strictEqual(b.P.QUEUE_BOOKS, 2);
    assert.strictEqual(b.P.QUEUE_TIER3, 7);
});

t.test('stockOf reads a timed item quietly when the host throws', function () {
    var b = setup();
    b.H.host.game.getResources = function () {
        return {
            GetResourceAmount: function () { throw new Error('not a resource'); }
        };
    };
    assert.strictEqual(b.P.stockOf(30, 'AddResource_AdventureCodex'), null);
    var warns = b.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'resources';
    });
    assert.strictEqual(warns.length, 0);
});

t.test('an unreadable enum name falls back on the cooldown, and a later name wins', function () {
    var b = setup();
    var K = b.S.ProductionKind;
    assert.strictEqual(b.P.typeName(40), null);
    assert.strictEqual(b.P.profile(40).kind, K.Cooldown);
    assert.strictEqual(b.P.profile(41).kind, K.Timed);
    b.world.enumNames[40] = 'workshop';
    b.world.enumNames[41] = 'culturebuilding';
    assert.strictEqual(b.P.profile(40).kind, K.Timed);
    assert.strictEqual(b.P.profile(41).kind, K.Cooldown);
});

t.test('typeName is read once per type', function () {
    var b = setup();
    b.P.typeName(30);
    var calls = b.world.enumCalls;
    b.P.typeName(30);
    b.P.profile(30);
    assert.strictEqual(b.world.enumCalls, calls);
});

t.test('orderMax: the host maximum for every kind, 1 only for books', function () {
    var b = setup();
    assert.strictEqual(b.P.orderMax(0), 25);
    assert.strictEqual(b.P.orderMax(8), 25);
    assert.strictEqual(b.P.orderMax(1), 25);
    assert.strictEqual(b.P.orderMax(6), 25);
    assert.strictEqual(b.P.orderMax(11), 25);
    assert.strictEqual(b.P.orderMax(2), 1);
    assert.strictEqual(b.P.orderMax(30), 25);
    assert.strictEqual(b.P.orderMax(7), 25);
    assert.strictEqual(b.P.orderMax('2'), null);
    assert.strictEqual(b.P.keepMax, undefined);
});

t.test('maxProductionAmount reads defines once and falls back to the stack size', function () {
    var b = setup();
    var game = b.H.host.game;
    var calls = 0;
    var value = null;
    game.def = function (name) {
        if (name !== 'defines') return null;
        calls++;
        return { MAX_PRODUCTION_AMOUNT: value };
    };
    assert.strictEqual(b.P.maxProductionAmount(), 25);
    value = 40;
    assert.strictEqual(b.P.maxProductionAmount(), 40);
    value = 99;
    assert.strictEqual(b.P.maxProductionAmount(), 40);
    assert.strictEqual(b.P.orderMax(30), 40);
    assert.strictEqual(calls, 2);
});

t.test('maxProductionAmount falls back when the read throws', function () {
    var b = setup();
    b.H.host.game.def = function () { throw new Error('no defines'); };
    assert.strictEqual(b.P.maxProductionAmount(), 25);
});

// Availability runs on the shared production stub, which fakes the static
// classes, the recipe locks, the skills and the LAB titles.
var AVAIL_ENUMS = { 0: 'barracks', 1: 'provisionhouse', 2: 'bookbinder', 5: 'RareBuff', 6: 'fishhouse',
    11: 'winery', 30: 'workshop' };

function availSetup(opts) {
    opts = opts || {};
    if (!opts.enumNames) opts.enumNames = AVAIL_ENUMS;
    var w = PS.world(opts);
    var H = harness.boot({ sections: ['kernel', 'core'], host: { swmmo: w.swmmo } });
    var sent = PS.install(H, w);
    w.reset();
    return { H: H, S: H.Steward, P: H.Steward.core.production, w: w, sent: sent };
}

function byName(list) {
    var out = {};
    for (var i = 0; i < list.length; i++) out[list[i].name] = list[i];
    return out;
}

function buff(name, group) {
    return { name: name, group: group, yield: 1, costs: [{ name_string: 'Gold', amount: 1 }] };
}

function timedDef(name, extra) {
    var d = { name: name, yield: 1, costs: [{ name_string: 'Iron', amount: 1 }] };
    Object.keys(extra || {}).forEach(function (k) { d[k] = extra[k]; });
    return d;
}

t.test('a buff of an inactive adventure is not producible, a normal buff is', function () {
    var b = availSetup({ buffs: [buff('BB_Adv', '3'), buff('BB_Plain', '3')],
        adventureBuffs: { BB_Adv: false } });
    var items = byName(b.P.itemsOf(1));
    assert.strictEqual(items.BB_Adv.producible, false);
    assert.strictEqual(items.BB_Adv.why, 'adventure');
    assert.strictEqual(items.BB_Plain.producible, true);
    assert.strictEqual(items.BB_Plain.why, null);
});

t.test('a recipe lock hides a buff; no lock is producible; a throwing lock is unreadable', function () {
    var b = availSetup({ buffs: [buff('BB_Lock', '3'), buff('BB_Free', '3'), buff('BB_Bad', '3')],
        requirements: { BB_Lock: false, BB_Bad: 'throw' } });
    var items = byName(b.P.itemsOf(1));
    assert.strictEqual(items.BB_Lock.producible, false);
    assert.strictEqual(items.BB_Lock.why, 'recipe');
    assert.strictEqual(items.BB_Free.producible, true);
    assert.strictEqual(items.BB_Bad.producible, null);
    assert.strictEqual(items.BB_Bad.why, 'unreadable');
    b.w.requirements.BB_Lock = true;
    assert.strictEqual(byName(b.P.itemsOf(1)).BB_Lock.producible, true);
});

t.test('a timed def needs its event and its level window', function () {
    var b = availSetup({
        timed: { 30: [
            timedDef('EventSword', { requiresEvent: 'Halloween' }),
            timedDef('LowSword', { requiresUpgradeLevelMax: 2 }),
            timedDef('HighSword', { requiresUpgradeLevelMin: 4 }),
            timedDef('MidSword', { requiresUpgradeLevelMin: 3, requiresUpgradeLevelMax: 3 }),
            timedDef('NoBound', { requiresUpgradeLevelMin: 'x' })
        ] },
        buildings: [{ name: 'Workshop', grid: 5, level: 3, type: 30 }, { name: 'Workshop', grid: 6, level: 1, type: 30 }]
    });
    var items = byName(b.P.itemsOf(30));
    assert.strictEqual(items.EventSword.producible, false);
    assert.strictEqual(items.EventSword.why, 'event');
    assert.strictEqual(items.LowSword.why, 'level');
    assert.strictEqual(items.HighSword.producible, false);
    assert.strictEqual(items.HighSword.why, 'level');
    assert.strictEqual(items.MidSword.producible, true);
    assert.strictEqual(items.NoBound.producible, true);
    b.w.events.push('Halloween');
    assert.strictEqual(byName(b.P.itemsOf(30)).EventSword.producible, true);
});

t.test('a missing RequirementsHelper or adventure class reads null, never false', function () {
    var b = availSetup({ timed: { 30: [timedDef('EventSword', { requiresEvent: 'Halloween' })] },
        buffs: [buff('BB_0', '3')] });
    var game = b.H.host.game;
    var def = game.def;
    game.def = function (name) {
        if (name === 'Utils::RequirementsHelper' || name === 'BuffSystem::BuffAdventureController') return null;
        return def(name);
    };
    var sword = b.P.itemsOf(30)[0];
    assert.strictEqual(sword.producible, null);
    assert.strictEqual(sword.why, 'unreadable');
    assert.strictEqual(b.P.itemsOf(1)[0].producible, null);
    assert.strictEqual(b.P.isProducible(30, 'EventSword'), null);
    assert.strictEqual(b.P.isProducible(1, 'BB_0'), null);
});

t.test('pages: buff group and BuffGroup title, timed GetGroup and enum title, Group fallback', function () {
    var b = availSetup({
        buffs: [buff('BB_A', '3'), buff('BB_B', '4')],
        timed: { 5: [timedDef('Rare1', { group: 2 }), timedDef('Rare2', { group: 7 }), timedDef('Rare3')] },
        labels: { BuffGroup3: 'Food', RareBuffGroup2: 'Common' }
    });
    var buffs = byName(b.P.itemsOf(1));
    assert.strictEqual(buffs.BB_A.page, '3');
    assert.strictEqual(buffs.BB_A.pageLabel, 'Food');
    assert.strictEqual(buffs.BB_B.page, '4');
    assert.strictEqual(buffs.BB_B.pageLabel, 'Group 4');
    var rare = byName(b.P.itemsOf(5));
    assert.strictEqual(rare.Rare1.page, '2');
    assert.strictEqual(rare.Rare1.pageLabel, 'Common');
    assert.strictEqual(rare.Rare2.page, '7');
    assert.strictEqual(rare.Rare2.pageLabel, 'Group 7');
    assert.strictEqual(rare.Rare3.page, null);
    assert.strictEqual(rare.Rare3.pageLabel, null);
});

t.test('isProducible is true, false or null per item, and false for an unlisted item', function () {
    var b = availSetup({
        buffs: [buff('BB_Adv', '3'), buff('BB_Lock', '3'), buff('BB_Ok', '3'), buff('BB_Bad', '3'), buff('BB_Fish', '5')],
        adventureBuffs: { BB_Adv: false },
        requirements: { BB_Lock: false, BB_Bad: 'throw' },
        timed: { 30: [timedDef('EventSword', { requiresEvent: 'Halloween' }), timedDef('Sword')] }
    });
    assert.strictEqual(b.P.isProducible(1, 'BB_Ok'), true);
    assert.strictEqual(b.P.isProducible(1, 'BB_Adv'), false);
    assert.strictEqual(b.P.isProducible(1, 'BB_Lock'), false);
    assert.strictEqual(b.P.isProducible(1, 'BB_Bad'), null);
    assert.strictEqual(b.P.isProducible(1, 'BB_Fish'), false, 'a buff of another queue');
    assert.strictEqual(b.P.isProducible(1, 'BB_None'), false);
    assert.strictEqual(b.P.isProducible(30, 'EventSword'), false);
    assert.strictEqual(b.P.isProducible(30, 'Sword'), true);
    assert.strictEqual(b.P.isProducible(30, 'Axe'), false);
    assert.strictEqual(b.P.isProducible(41, 'Sword'), null, 'an unreadable list');
    assert.strictEqual(b.P.isProducible('1', 'BB_Ok'), null);
});

t.test('isProducible for units and books follows the list, and a cooldown makes nothing', function () {
    var b = setup();
    assert.strictEqual(b.P.isProducible(0, 'Rifleman'), true);
    assert.strictEqual(b.P.isProducible(0, 'Marksman'), false);
    assert.strictEqual(b.P.isProducible(2, 'Manuscript'), true);
    assert.strictEqual(b.P.isProducible(2, 'Codex'), false);
    assert.strictEqual(b.P.isProducible(20, 'Anything'), false);
});

t.test('units and books entries are producible and have no page', function () {
    var b = setup();
    [0, 8, 7, 2].forEach(function (type) {
        b.P.itemsOf(type).forEach(function (it) {
            assert.strictEqual(it.producible, true, type + ' ' + it.name);
            assert.strictEqual(it.why, null);
            assert.strictEqual(it.page, null);
            assert.strictEqual(it.pageLabel, null);
        });
    });
});

t.test('itemsOf 0 and 8 split by GetIsElite and use the production name', function () {
    var b = setup();
    b.H.clearLogs();
    assert.strictEqual(names(b.P.itemsOf(0)), 'Rifleman');
    assert.strictEqual(names(b.P.itemsOf(8)), 'Marksman');
    assert.strictEqual(b.P.itemsOf(0)[0].label, 'Rifleman');
    var skipped = b.H.logs().filter(function (l) {
        return l.category === 'production' && String(l.args[0]).indexOf('unit item Ghost') === 0;
    });
    assert.strictEqual(skipped.length, 1);
});

t.test('itemsOf per kind, with unresolvable units dropped', function () {
    var b = setup();
    assert.strictEqual(names(b.P.itemsOf(7)), 'Knight');
    assert.strictEqual(names(b.P.itemsOf(1)), 'BB_Plank');
    assert.strictEqual(names(b.P.itemsOf(6)), 'BB_Fish');
    assert.strictEqual(names(b.P.itemsOf(2)), 'Manuscript,Tome');
    assert.strictEqual(names(b.P.itemsOf(30)), 'SteelSword');
    assert.strictEqual(b.P.itemsOf(20).length, 0);
    assert.strictEqual(b.P.itemsOf(41), null);
});

t.test('producer picks the higher level, then the lower grid, and skips bad grids', function () {
    var b = setup();
    var list = [building('Workshop', 50, 2, 30), building('Workshop', 60, 5, 30),
        building('Workshop', 40, 5, 30), building('Workshop', 'x', 9, 30)];
    b.S.core.buildings.byName = function () { return list; };
    assert.strictEqual(b.S.core.buildings.grid(b.P.producer('Workshop')), 40);
    list = [building('Workshop', 50, 2, 30), building('Workshop', 30, 2, 30)];
    assert.strictEqual(b.S.core.buildings.grid(b.P.producer('Workshop')), 30);
});

t.test('producer is null for an unknown name and warns when byName throws', function () {
    var b = setup();
    b.S.core.buildings.byName = function () { return []; };
    assert.strictEqual(b.P.producer('Nope'), null);
    b.S.core.buildings.byName = function () { throw new Error('boom'); };
    b.H.clearLogs();
    assert.strictEqual(b.P.producer('Nope'), null);
    var w = b.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'production'; });
    assert.strictEqual(w.length, 1);
});

t.test('queueTypes first building equals the producer of the name', function () {
    var b = setup();
    b.world.buildings = [building('Workshop', 50, 2, 30), building('Workshop', 60, 5, 30),
        building('Workshop', 40, 5, 30)];
    b.S.core.buildings.byName = function () { return b.world.buildings; };
    var first = b.P.queueTypes()[0].buildings[0];
    assert.strictEqual(first.grid, b.S.core.buildings.grid(b.P.producer('Workshop')));
});

t.test('queueTypes groups by type, highest level first, and is [] off home', function () {
    var b = setup();
    b.world.buildings = [
        building('Workshop', 50, 2, 30),
        building('Workshop', 60, 5, 30),
        building('Workshop', 40, 5, 30),
        building('Barracks', 10, 1, undefined, 0),
        building('Sawmill', 70, 3)
    ];
    var list = b.P.queueTypes();
    assert.strictEqual(list.length, 2);
    assert.strictEqual(list[0].type, 0);
    assert.strictEqual(list[0].kind, b.S.ProductionKind.Units);
    assert.strictEqual(list[1].type, 30);
    assert.strictEqual(list[1].enumName, 'workshop');
    assert.strictEqual(list[1].buildings.map(function (x) { return x.grid; }).join(','), '40,60,50');
    assert.strictEqual(list[1].buildings[0].level, 5);
    assert.strictEqual(list[1].buildings[0].name, 'Workshop');

    b.world.home = false;
    assert.strictEqual(b.P.queueTypes().length, 0);
});

t.test('queueTypes is null when the building list is unreadable', function () {
    var b = setup();
    b.world.buildings = [building('Workshop', 50, 2, 30)];
    b.world.buildingsUnreadable = true;
    assert.strictEqual(b.P.queueTypes(), null);
});

t.test('queueTypes skips a falsy building slot', function () {
    var b = setup();
    b.world.buildings = [null, building('Workshop', 50, 2, 30), undefined];
    var list = b.P.queueTypes();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].buildings.length, 1);
});

t.test('entries: time left, finished, and null on a throwing vector', function () {
    var b = setup();
    b.world.queues[30].entries.push({ type: 'SteelSword', amount: 3, produced: 1, timeMs: 1000, collectedMs: 500, bonus: 2 });
    b.world.queues[30].entries.push({ type: 'SteelSword', amount: 3, produced: 3, timeMs: 1000, collectedMs: 500, bonus: 2 });
    var list = b.P.entries(30);
    assert.strictEqual(list.length, 2);
    assert.strictEqual(list[0].item, 'SteelSword');
    assert.strictEqual(list[0].remainingMs, 750);
    assert.strictEqual(list[0].finished, false);
    assert.strictEqual(list[0].producedItems, null);
    assert.strictEqual(list[1].remainingMs, 0);
    assert.strictEqual(list[1].finished, true);
    assert.strictEqual(b.P.remainingMs(30), 750);

    b.world.queues[2].entries.push({ type: 'Manuscript', amount: 1, produced: 0, timeMs: 1, collectedMs: 0, bonus: 1, producedItems: 1 });
    assert.strictEqual(b.P.entries(2)[0].finished, true);

    b.world.unreadable[30] = true;
    assert.strictEqual(b.P.entries(30), null);
    assert.strictEqual(b.P.remainingMs(30), null);
    assert.strictEqual(b.P.cooldownMs(20), 5000);
    assert.strictEqual(b.P.cooldownMs(30), null);
});

t.test('timed itemInfo matches the exact name only', function () {
    var b = setup();
    var info = b.P.itemInfo(30, 'SteelSword');
    assert.strictEqual(JSON.stringify(info), '{"costs":[{"name":"Iron","amount":5}],"yield":1}');
    assert.strictEqual(b.P.itemInfo(30, 'Sword'), null);
    assert.strictEqual(b.P.itemInfo(30, 'Steel'), null);
    assert.strictEqual(b.P.yieldIn(30, 'SteelSword'), 1);
    assert.strictEqual(b.P.yieldIn(1, 'BB_Plank'), 3);
    assert.strictEqual(b.P.yieldIn(0, 'Rifleman'), 1);
});

t.test('bookInfo takes the highest level the produced amount reached', function () {
    var b = setup();
    var info = b.P.bookInfo('Manuscript');
    assert.strictEqual(info.level, 1);
    assert.strictEqual(info.produced, 7);
    assert.strictEqual(JSON.stringify(info.costs), '[{"name":"Gold","amount":20}]');
    b.world.producedBooks.Manuscript = 10;
    assert.strictEqual(b.P.bookInfo('Manuscript').level, 2);
    assert.strictEqual(b.P.bookInfo('Tome'), null);
    assert.strictEqual(b.P.bookInfo('Codex'), null);
    assert.strictEqual(JSON.stringify(b.P.itemInfo(2, 'Manuscript').costs), '[{"name":"Gold","amount":40}]');
});

t.test('stockOf by kind, and capacity is unknown', function () {
    var b = setup();
    assert.strictEqual(b.P.stockOf(0, 'Rifleman'), null);
    assert.strictEqual(b.P.stockOf(30, 'Iron'), 12);
    assert.strictEqual(b.P.capacity(30), null);
});

t.test('stockOf passes an unreadable buff stock on as null, not 0', function () {
    var b = setup();
    var real = b.S.core.buffs.stock;
    b.S.core.buffs.stock = function () { return null; };
    try {
        assert.strictEqual(b.P.stockOf(1, 'BB_Fish'), null);
    } finally {
        b.S.core.buffs.stock = real;
    }
});

t.test('a timed order sends one message with stacks 1 and is refused when the queue has an entry', function () {
    var b = setup();
    var def = b.P.orderIn(30, 'SteelSword', 2);
    assert.strictEqual(def.retries, 0);
    assert.strictEqual(def.label, 'order 2 SteelSword (queue 30)');
    var r = run(b, def);
    var m = b.sent.messages;
    assert.strictEqual(r.results[0].sends, 1);
    assert.strictEqual(m.length, 1);
    assert.strictEqual(m[0].id, 91);
    assert.strictEqual(m[0].data.type_string, 'SteelSword');
    assert.strictEqual(m[0].data.amount, 2);
    assert.strictEqual(m[0].data.stacks, 1);
    assert.strictEqual(m[0].data.productionType, 30);
    assert.strictEqual(m[0].data.buildingGrid, 1030);

    b.world.queues[30].entries.push({ type: 'Other', amount: 1 });
    var full = run(b, b.P.orderIn(30, 'SteelSword', 1));
    assert.strictEqual(full.results[0].status, b.S.ActionResult.Refused);
    assert.strictEqual(full.results[0].reason, 'queue full');
});

t.test('a timed order is refused when unaffordable and honours opts.grid', function () {
    var b = setup();
    var r = run(b, b.P.orderIn(30, 'SteelSword', 3));
    assert.strictEqual(r.results[0].reason, 'cannot afford: Iron');
    run(b, b.P.orderIn(30, 'SteelSword', 1, { grid: 4242 }));
    assert.strictEqual(b.sent.messages[0].data.buildingGrid, 4242);
});

t.test('a books order refuses n = 2 and sends one book', function () {
    var b = setup();
    var two = run(b, b.P.orderIn(2, 'Manuscript', 2));
    assert.strictEqual(two.results[0].status, b.S.ActionResult.Refused);
    assert.strictEqual(two.results[0].reason, 'one run per order');
    run(b, b.P.orderIn(2, 'Manuscript', 1));
    assert.strictEqual(b.sent.messages.length, 1);
    assert.strictEqual(b.sent.messages[0].data.stacks, 1);
    assert.strictEqual(b.sent.messages[0].data.amount, 1);
});

t.test('a cooldown building is not orderable', function () {
    var b = setup();
    var r = run(b, b.P.orderIn(20, 'Anything', 1));
    assert.strictEqual(r.results[0].reason, 'not orderable');
    assert.strictEqual(b.sent.messages.length, 0);
});

t.test('unit orders keep full stacks and the remainder; tier 3 is one unconfirmed message', function () {
    var b = setup();
    var def = b.P.orderIn(0, 'Rifleman', 60);
    assert.strictEqual(def.retries, undefined);
    // Nothing lands, so the confirmed order retries once: 2 messages a send.
    run(b, def);
    var m = b.sent.messages;
    assert.strictEqual(m.length, 4);
    assert.strictEqual(m[0].data.amount, 25);
    assert.strictEqual(m[0].data.stacks, 2);
    assert.strictEqual(m[1].data.amount, 10);
    assert.strictEqual(m[1].data.stacks, 1);

    var c = setup();
    run(c, c.P.orderIn(0, 'Rifleman', 30, { stack: 10 }));
    assert.strictEqual(c.sent.messages.length, 2);
    assert.strictEqual(c.sent.messages[0].data.amount, 10);
    assert.strictEqual(c.sent.messages[0].data.stacks, 3);

    var d = setup();
    var t3 = d.P.orderIn(7, 'Knight', 30);
    assert.strictEqual(t3.retries, 0);
    run(d, t3);
    assert.strictEqual(d.sent.messages.length, 1);
    assert.strictEqual(d.sent.messages[0].data.amount, 30);
    assert.strictEqual(d.sent.messages[0].data.stacks, 1);
});

t.test('order keeps its short label and refuses an unknown item', function () {
    var b = setup();
    assert.strictEqual(b.P.order('Rifleman', 5).label, 'order 5 Rifleman');
    var r = run(b, b.P.order('Ghost', 5));
    assert.strictEqual(r.results[0].reason, 'unknown item');
    assert.strictEqual(b.P.queuedIn(30, 'SteelSword'), 0);
});

t.test('complete is verified by the count dropping', function () {
    var b = setup();
    b.world.queues[2].entries.push({ type: 'Manuscript', amount: 1, produced: 1, timeMs: 1, collectedMs: 1, bonus: 1, producedItems: 1 });
    var def = b.P.complete(2);
    assert.strictEqual(def.retries, 0);
    assert.strictEqual(def.label, 'complete queue 2');
    var r = run(b, def, function (n) { if (n === 1) b.world.queues[2].entries.length = 0; });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(b.sent.messages[0].id, 141);
    assert.strictEqual(b.sent.messages[0].data, 2);
});

t.test('complete verifies on a stock rise and fails unseen without retrying', function () {
    var b = setup();
    b.world.queues[2].entries.push({ type: 'Manuscript', amount: 1, produced: 1, timeMs: 1, collectedMs: 1, bonus: 1, producedItems: 1 });
    var up = run(b, b.P.complete(2), function (n) { if (n === 1) b.world.stock.Manuscript = 1; });
    assert.strictEqual(up.results[0].status, b.S.ActionResult.Verified);

    var c = setup();
    c.world.queues[2].entries.push({ type: 'Manuscript', amount: 1, produced: 1, timeMs: 1, collectedMs: 1, bonus: 1, producedItems: 1 });
    var r = run(c, c.P.complete(2));
    assert.strictEqual(r.results[0].status, c.S.ActionResult.Failed);
    assert.strictEqual(r.results[0].sends, 1);
    assert.strictEqual(c.sent.messages.length, 1);
});

t.test('complete refuses an unfinished head and a type without completion', function () {
    var b = setup();
    b.world.queues[2].entries.push({ type: 'Manuscript', amount: 1, produced: 0, timeMs: 1, collectedMs: 0, bonus: 1, producedItems: 0 });
    assert.strictEqual(run(b, b.P.complete(2)).results[0].reason, 'head entry not finished');
    assert.strictEqual(run(b, b.P.complete(30)).results[0].reason, 'not completable');
    b.world.queues[2].entries.length = 0;
    assert.strictEqual(run(b, b.P.complete(2)).results[0].reason, 'queue empty');
    assert.strictEqual(b.sent.messages.length, 0);
});

// The Mayor's House queue with one collection as its head entry. The item is a
// star menu item, so the stock of the world does not know it.
function collections(produced) {
    var b = setup();
    b.world.enumNames[4] = 'Collections';
    b.world.queues[4] = { grid: 1004, entries: [
        { type: 'MasterToolkit', amount: 1, produced: produced, timeMs: 1, collectedMs: 0, bonus: 1, producedItems: produced }
    ] };
    return b;
}

t.test('the collections queue takes one checked order at a time and no buff', function () {
    function check(b, enumName) {
        var p = b.P.profile(4);
        assert.strictEqual(p.kind, b.S.ProductionKind.Collections);
        assert.strictEqual(p.enumName, enumName);
        assert.strictEqual(p.needsComplete, true);
        assert.strictEqual(p.orderable, true);
        assert.strictEqual(p.confirmed, false);
        assert.strictEqual(p.strict, true);
        assert.strictEqual(p.takesBuff, false);
        assert.strictEqual(p.maxEntries, 1);
        assert.strictEqual(p.perOrderMax, 1);
        assert.strictEqual(b.P.orderMax(4), 1);
    }
    assert.strictEqual(setup().P.QUEUE_COLLECTIONS, 4);
    check(collections(1), 'Collections');
    check(setup(), null);
    // Without an enum name a cooldown member marks a culture building, but not here.
    var b = setup();
    b.world.queues[4] = { entries: [], grid: 1004, cooldown: 5000 };
    check(b, null);
    [0, 1, 2, 7, 20, 30].forEach(function (type) {
        assert.strictEqual(b.P.profile(type).strict, false, 'strict ' + type);
        assert.strictEqual(b.P.profile(type).takesBuff, true, 'takesBuff ' + type);
    });
});

t.test('the collections queue takes no order while the collections cannot be read', function () {
    var b = collections(1);
    b.world.queues[4].entries.length = 0;
    var r = run(b, b.P.orderIn(4, 'MasterToolkit', 1));
    assert.strictEqual(r.results[0].reason, 'not confirmed as available');
    assert.strictEqual(b.sent.messages.length, 0);
});

t.test('complete picks up a finished collection with one 141', function () {
    var b = collections(1);
    var r = run(b, b.P.complete(4), function (n) { if (n === 1) b.world.queues[4].entries.length = 0; });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(b.sent.messages.length, 1);
    assert.strictEqual(b.sent.messages[0].id, 141);
    assert.strictEqual(b.sent.messages[0].data, 4);
});

t.test('complete picks up a collection whose item is no resource, without a warning', function () {
    var b = collections(1);
    var reads = 0;
    b.H.host.game.getResources = function () {
        return { GetResourceAmount: function () { reads++; throw new Error('not a resource'); } };
    };
    var r = run(b, b.P.complete(4), function (n) { if (n === 1) b.world.queues[4].entries.length = 0; });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.ok(reads > 0);
    assert.strictEqual(b.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'resources';
    }).length, 0);
});

t.test('a collection that never leaves its queue fails after one send', function () {
    var b = collections(1);
    var r = run(b, b.P.complete(4));
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.strictEqual(r.results[0].sends, 1);
    assert.strictEqual(b.sent.messages.length, 1);
});

t.test('complete refuses an unfinished collection and an empty collections queue', function () {
    var b = collections(0);
    assert.strictEqual(run(b, b.P.complete(4)).results[0].reason, 'head entry not finished');
    b.world.queues[4].entries.length = 0;
    assert.strictEqual(run(b, b.P.complete(4)).results[0].reason, 'queue empty');
    assert.strictEqual(b.sent.messages.length, 0);
});

t.test('jointShortfalls with a type prices a timed item', function () {
    var b = setup();
    assert.strictEqual(b.P.jointShortfalls([{ unit: 'SteelSword', count: 2, type: 30 }]).length, 0);
    var short = b.P.jointShortfalls([{ unit: 'SteelSword', count: 3, type: 30 }]);
    assert.strictEqual(short.length, 1);
    assert.strictEqual(short[0].name, 'Iron');
    assert.strictEqual(short[0].need, 15);
    assert.strictEqual(short[0].have, 12);
    assert.strictEqual(b.P.jointShortfalls([{ unit: 'SteelSword', count: 1 }]), null);
    assert.strictEqual(JSON.stringify(b.P.costs('SteelSword', 30)), '[{"name":"Iron","amount":5}]');
    assert.strictEqual(JSON.stringify(b.P.costs('Rifleman', 0)), '[{"name":"Population","amount":1}]');
    assert.strictEqual(b.P.queuedItemsIn(1, 'BB_Plank'), 0);
});

t.test('cooldownMs reads the cooldown member once', function () {
    var b = setup();
    var reads = 0;
    var present = true;
    var zone = b.H.host.game.gi.mCurrentPlayerZone;
    var pb = { GetGrid: function () { return 1020; } };
    Object.defineProperty(pb, 'getRemainingCooldown', {
        get: function () {
            reads++;
            return present ? function () { return 4321; } : undefined;
        }
    });
    zone.GetProductionQueue = function (id) {
        if (id !== 20) return null;
        return { mProductionType: 20, productionBuilding: pb, mTimedProductions_vector: [] };
    };
    assert.strictEqual(b.P.cooldownMs(20), 4321);
    assert.strictEqual(reads, 1);

    present = false;
    assert.strictEqual(b.P.cooldownMs(20), null);
});

t.test('order labels print the host name with the key', function () {
    var b = setup();
    b.H.host.loca.GetText = function (c, k) { return 'T:' + k; };
    assert.strictEqual(b.P.order('Rifleman', 5).label, 'order 5 T:Rifleman (Rifleman)');
    assert.strictEqual(b.P.orderIn(30, 'SteelSword', 2).label, 'order 2 T:SteelSword (SteelSword) (queue 30)');
});

// ---- names and stocks of what a timed type makes ----------------------------------

// A home zone with a Rarity Provision House that makes these defs, and the texts of
// the game for items.
function rareSetup(defs, texts, opts) {
    opts = opts || {};
    opts.timed = { 5: defs };
    opts.queues = opts.queues || { 5: [] };
    if (!opts.buildings) opts.buildings = [{ name: 'ProvisionHouse2', grid: 12, type: 5 }];
    var b = availSetup(opts);
    b.texts = texts;
    var loca = b.H.host.loca;
    var base = loca.GetText;
    loca.GetText = function (cat, key) {
        return cat === 'RES' && b.texts.hasOwnProperty(key) ? b.texts[key] : base.call(loca, cat, key);
    };
    return b;
}

function rareDef(name, group, extra) {
    var d = timedDef(name, { group: group, requiresQuest: '' });
    Object.keys(extra || {}).forEach(function (k) { d[k] = extra[k]; });
    return d;
}

function pair(p) { return p ? p.order + ' ' + p.page : p; }

t.test('madeAs: the def of the same name, else the one def with the same text', function () {
    var b = rareSetup([
        rareDef('RaritySteak', 0), rareDef('RaritySnack', 0), rareDef('Snack', 2), rareDef('RarityTwin1', 0),
        rareDef('RarityTwin2', 0), rareDef('QuestCake', 0, { requiresQuest: 'SomeQuest' }), rareDef('Plain', 0)
    ], {
        Steak: 'Grilled Steak', RaritySteak: '<b>Grilled  Steak</b>', Snack: 'Snack', RaritySnack: 'Snack',
        Twin: 'Two', RarityTwin1: 'Two', RarityTwin2: 'Two', Cake: 'Wedding Cake', QuestCake: 'Wedding Cake', Soup: 'Soup of the day'
    });
    assert.strictEqual(pair(b.P.madeAs(b.P.QUEUE_RARE, 'Steak')), 'RaritySteak 0');
    assert.strictEqual(pair(b.P.madeAs(5, 'Snack')), 'Snack 2');
    assert.strictEqual(b.P.madeAs(5, 'Twin'), false, 'two defs of one text');
    assert.strictEqual(b.P.madeAs(5, 'Cake'), false, 'the item of a quest');
    assert.strictEqual(b.P.madeAs(5, 'QuestCake'), false, 'the item of a quest');
    assert.strictEqual(b.P.madeAs(5, 'Soup'), false, 'nothing makes it');
    assert.strictEqual(b.P.madeAs(5, 'Stew'), false, 'no text');
    b.texts.Stew = 'Grilled Steak';
    assert.strictEqual(pair(b.P.madeAs(5, 'Stew')), 'RaritySteak 0', 'a no is asked again');
    assert.strictEqual(b.P.madeAs(30, 'Steak'), false, 'no building of the type');
    assert.strictEqual(b.P.madeAs(5, null), null);
    // A pair that was found stays.
    b.H.host.game.def('global').timedProductions_vector = null;
    assert.strictEqual(pair(b.P.madeAs(5, 'Steak')), 'RaritySteak 0');
    assert.strictEqual(b.P.madeAs(5, 'Soup'), null, 'the list is unreadable');
});

t.test('madeAs is null, never false, for what was not read', function () {
    var b = rareSetup([rareDef('RaritySteak', 0), rareDef('RarityOdd', 0, { requiresQuest: undefined })],
        { Steak: 'Grilled Steak', RaritySteak: 'Grilled Steak' });
    assert.strictEqual(b.P.madeAs(5, 'Soup'), null, 'a def is unreadable');
    b.w.home = false;
    assert.strictEqual(b.P.madeAs(5, 'Steak'), null, 'off the home zone');
    b.w.home = true;
    var list = b.S.core.buildings.listRead;
    b.S.core.buildings.listRead = function () { return b.S.kernel.read.unreadable('x'); };
    assert.strictEqual(b.P.madeAs(5, 'Steak'), null, 'the buildings are unreadable');
    b.S.core.buildings.listRead = list;
    assert.strictEqual(pair(b.P.madeAs(5, 'Steak')), 'RaritySteak 0', 'a found def counts');
});

t.test('madeStock reads a deposit refill as units of its resource', function () {
    var b = rareSetup([], {}, { star: [
        { type: 'Steak', amount: 7 }, { type: 'FillDeposit', resource: 'Meat', amount: 500 },
        { type: 'FillDeposit', resource: 'Fish', amount: 80 }, { type: 'FillDeposit_Hunter3', amount: 3 }
    ] });
    var map = b.H.host.game.def('global').map_BuffName_BuffDefinition;
    map.FillDeposit_Hunter3 = { GetResourceName_string: function () { return 'Meat'; } };
    map.FillDeposit_Odd = { GetResourceName_string: function () { return ''; } };
    assert.strictEqual(b.P.madeStock('Steak'), 7);
    assert.strictEqual(b.P.madeStock('Soup'), 0);
    assert.strictEqual(b.P.madeStock('FillDeposit_Hunter3'), 500);
    assert.strictEqual(b.P.madeStock('FillDeposit_Odd'), null);
    assert.strictEqual(b.P.madeStock('FillDeposit_None'), null);
    b.w.star = null;
    assert.strictEqual(b.P.madeStock('FillDeposit_Hunter3'), null);
});

t.test('orderIn with behind goes behind other items, never behind its own', function () {
    var b = setup();
    b.world.queues[30].entries.push({ type: 'Other', amount: 1 });
    assert.strictEqual(run(b, b.P.orderIn(30, 'SteelSword', 1)).results[0].reason, 'queue full');
    var def = b.P.orderIn(30, 'SteelSword', 1, { behind: true });
    assert.strictEqual(def.retries, 0);
    run(b, def);
    assert.strictEqual(b.sent.messages.length, 1);
    b.world.queues[30].entries.push({ type: 'SteelSword', amount: 1 });
    assert.strictEqual(run(b, b.P.orderIn(30, 'SteelSword', 1, { behind: true })).results[0].reason, 'queue full');
    assert.strictEqual(b.sent.messages.length, 1);
});

// ---- where the runs of an item arrive ---------------------------------------------

function effect(item, name, type) {
    return { type_string: type === undefined ? 'Buff' : type, item_string: item, name_string: name, amount: 1 };
}

// One timed def per [name, effects] pair, in the Rarity Provision House.
function arrivalSetup(pairs, opts) {
    opts = opts || {};
    opts.timed = opts.timed || {};
    opts.timed[5] = pairs.map(function (p) { return timedDef(p[0], { effects: p[1] }); });
    return availSetup(opts);
}

function timedList(b) { return b.H.host.game.def('global').timedProductions_vector; }

function buffDefMap(b) { return b.H.host.game.def('global').map_BuffName_BuffDefinition; }

function star(type, resource) { return { star: true, type: type, resource: resource }; }

function arrives(b, type, item, want) {
    var got = b.P.arrivalOf(type, item);
    if (want === null || want === false) assert.strictEqual(got, want, type + ' ' + item);
    else assert.deepStrictEqual(JSON.parse(JSON.stringify(got)), want, type + ' ' + item);
}

t.test('arrivalOf names the star entry the effect of a timed def fills', function () {
    var b = arrivalSetup([
        ['RaritySteak', [effect('Steak', '')]],
        ['RarityPlain', [effect('Cake', null)]],
        ['RarityScript', [effect('AddResource_Manuscript', 'Manuscript')]],
        ['RarityLong', [effect('AddResource_Manuscript_Big', 'Manuscript')]],
        ['RarityRefill', [effect('FillDeposit_Hunter3', 'Meat')]],
        ['RarityPair', [effect('Steak', ''), effect('Steak', null)]]
    ]);
    arrives(b, 5, 'RaritySteak', star('Steak', ''));
    arrives(b, 5, 'RarityPlain', star('Cake', ''));
    arrives(b, 5, 'RarityScript', star('AddResource', 'Manuscript'));
    arrives(b, 5, 'RarityLong', star('AddResource', 'Manuscript'));
    arrives(b, 5, 'RarityRefill', star('FillDeposit', 'Meat'));
    arrives(b, 5, 'RarityPair', star('Steak', ''));
});

t.test('arrivalOf takes the effects of the live client', function () {
    var b = arrivalSetup([
        ['RarityProductivityBuffLvl23', [effect('ProductivityBuffLvl23', '')]],
        ['AddResource_Manuscript', [effect('AddResource', 'Manuscript')]],
        ['FillDeposit_Hunter3', [effect('FillDeposit', 'Meat')]],
        ['RarityStoneRefillBuff', [effect('FillDeposit', 'Stone')]],
        ['ToyFactoryBuff2', [effect('AddResource', 'AdvancedTools')]],
        ['AddResource_XmasResourceToToken', [effect('AddResource', 'Token')]]
    ], {
        buffMap: { Steak: {}, AddResource_XmasResourceToToken: { resource: 'Token', instant: true } },
        star: [{ type: 'AddResource', resource: 'Manuscript', amount: 98 },
            { type: 'FillDeposit', resource: 'Meat', amount: 500 }]
    });
    arrives(b, 5, 'RarityProductivityBuffLvl23', star('ProductivityBuffLvl23', ''));
    arrives(b, 5, 'AddResource_Manuscript', star('AddResource', 'Manuscript'));
    arrives(b, 5, 'FillDeposit_Hunter3', star('FillDeposit', 'Meat'));
    arrives(b, 5, 'RarityStoneRefillBuff', star('FillDeposit', 'Stone'));
    arrives(b, 5, 'ToyFactoryBuff2', star('AddResource', 'AdvancedTools'));
    arrives(b, 5, 'AddResource_XmasResourceToToken', false);
    assert.strictEqual(b.P.madeStock('AddResource_Manuscript', 5), 98);
    assert.strictEqual(b.P.madeStock('FillDeposit_Hunter3', 5), 500);
    assert.strictEqual(b.P.madeStock('AddResource_XmasResourceToToken', 5), null);
});

t.test('the case of the effect type does not count', function () {
    var b = arrivalSetup([
        ['Lower', [effect('Steak', '', 'buff')]],
        ['Live', [effect('Steak', '', 'Buff')]],
        ['Upper', [effect('Steak', '', 'BUFF')]],
        ['Goods', [effect('Steak', '', 'Resource')]]
    ]);
    ['Lower', 'Live', 'Upper'].forEach(function (item) { arrives(b, 5, item, star('Steak', '')); });
    arrives(b, 5, 'Goods', false);
});

t.test('arrivalOf is null for what was not read', function () {
    var bad = effect('Steak', '');
    Object.defineProperty(bad, 'item_string', { get: function () { throw new Error('bridge'); } });
    var b = arrivalSetup([
        ['NoVector', undefined],
        ['NullVector', null],
        ['EmptyVector', []],
        ['NoType', [effect('Steak', '', '')]],
        ['NoItem', [effect(undefined, '')]],
        ['EmptyItem', [effect('', '')]],
        ['NoName', [{ type_string: 'Buff', item_string: 'Steak' }]],
        ['OddName', [effect('Steak', 3)]],
        ['Throws', [bad]],
        ['AddNoName', [effect('AddResource_Manuscript', '')]],
        ['AddNullName', [effect('AddResource_Manuscript', null)]],
        ['FillNoName', [effect('FillDeposit_Hunter3', null)]],
        ['SecondBad', [effect('Steak', ''), effect(undefined, '')]]
    ]);
    ['NoVector', 'NullVector', 'EmptyVector', 'NoType', 'NoItem', 'EmptyItem', 'NoName', 'OddName', 'Throws',
        'AddNoName', 'AddNullName', 'FillNoName', 'SecondBad', 'NoSuchDef'].forEach(function (item) {
        arrives(b, 5, item, null);
    });
    arrives(b, 30, 'NoVector', null);
    assert.strictEqual(b.P.arrivalOf(null, 'Steak'), null);
    assert.strictEqual(b.P.arrivalOf(5, ''), null);
    assert.strictEqual(b.P.arrivalOf(5, null), null);
    timedList(b)[5] = null;
    arrives(b, 5, 'NoVector', null);
});

t.test('arrivalOf is false where there is no single amount to count', function () {
    var b = arrivalSetup([
        ['Goods', [effect('Gold', 'Gold', 'resource')]],
        ['TwoItems', [effect('Steak', ''), effect('Cake', '')]],
        ['TwoNames', [effect('AddResource', 'Wood'), effect('AddResource', 'Iron')]],
        ['ThenGoods', [effect('Steak', ''), effect('Gold', 'Gold', 'resource')]]
    ]);
    ['Goods', 'TwoItems', 'TwoNames', 'ThenGoods'].forEach(function (item) { arrives(b, 5, item, false); });
    arrives(b, 0, 'Rifleman', false);
    arrives(b, 7, 'Knight', false);
    arrives(b, 8, 'Marksman', false);
    // A type with a cooldown and no enum name is a culture building.
    b.w.queues[40] = [];
    b.H.host.game.gi.mCurrentPlayerZone.GetProductionQueue = function () {
        return { mProductionType: 40, productionBuilding: { getRemainingCooldown: function () { return 1; } } };
    };
    arrives(b, 40, 'Play', false);
});

t.test('arrivalOf of a book is the resource in the house of the mayor', function () {
    var b = availSetup({});
    arrives(b, 2, 'Manuscript', { star: false, type: null, resource: 'Manuscript' });
});

t.test('arrivalOf of a buff queue is the buff of the item name, bound to its resource', function () {
    // No dump holds the resources and flags of these items: they are test values.
    var b = availSetup({ buffMap: {
        AddResource_ConvertBeerToGold: { resource: 'Gold', instant: false },
        AddResource_EggToCoin: { resource: 'Coin', instant: true },
        AddResource_ConvertBowToLongbow: { resource: 'Longbow' },
        AddResources_CrystalShardToCrystal: { resource: 'Crystal', instant: true },
        FillDeposit_Hunter: { resource: 'Meat', instant: true },
        AddResource_None: { resource: '' },
        AddResource_Mute: {},
        FillDeposit_Hunter3: { resource: 'Meat' },
        FillDeposit_Odd: { resource: '' }
    } });
    var q = b.P.QUEUE_BUFFS;
    assert.strictEqual(q, 1);
    arrives(b, q, 'BB_Plank', star('BB_Plank', ''));
    arrives(b, q, 'AddResource_ConvertBeerToGold', star('AddResource', 'Gold'));
    arrives(b, q, 'AddResource_EggToCoin', false);
    arrives(b, q, 'AddResource_ConvertBowToLongbow', null);
    // Only a name that holds AddResource_ can be booked into the storehouse.
    arrives(b, q, 'AddResources_CrystalShardToCrystal', star('AddResource', 'Crystal'));
    arrives(b, q, 'FillDeposit_Hunter', star('FillDeposit', 'Meat'));
    arrives(b, q, 'AddResource_None', null);
    arrives(b, q, 'AddResource_Mute', null);
    arrives(b, q, 'AddResource_Gone', null);
    arrives(b, q, 'FillDeposit_Hunter3', star('FillDeposit', 'Meat'));
    arrives(b, q, 'FillDeposit_Odd', null);
    arrives(b, q, 'FillDeposit_None', null);
});

t.test('arrivalOf asks the storehouse flag of a timed item', function () {
    var map = {};
    ['Yes', 'No', 'Odd'].forEach(function (k) { map['AddResource_' + k] = { resource: k }; });
    map.AddResource_Yes.instant = true;
    map.AddResource_No.instant = false;
    map.AddResource_Odd.instant = 'yes';
    map.Steak = { instant: true };
    var b = arrivalSetup([
        ['AddResource_Yes', [effect('AddResource_Yes', 'Yes')]],
        ['AddResource_No', [effect('AddResource_No', 'No')]],
        ['AddResource_Odd', [effect('AddResource_Odd', 'Odd')]],
        ['AddResource_Free', [effect('AddResource_Free', 'Free')]],
        ['Steak', [effect('Steak', '')]]
    ], { buffMap: map });
    arrives(b, 5, 'AddResource_Yes', false);
    arrives(b, 5, 'AddResource_No', star('AddResource', 'No'));
    arrives(b, 5, 'AddResource_Odd', null);
    // No definition has the name, so nothing books it into the storehouse.
    arrives(b, 5, 'AddResource_Free', star('AddResource', 'Free'));
    // Only a name with the prefix can be booked there.
    arrives(b, 5, 'Steak', star('Steak', ''));
});

t.test('arrivalOf is false for the buff queues that fill the storehouse', function () {
    var b = availSetup({ buffMap: {
        AddResource_Combat3WeaponPike: { resource: 'Combat3WeaponPike', instant: false }
    } });
    var queues = b.P.BUFF_QUEUES.filter(function (q) { return q !== b.P.QUEUE_BUFFS; });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(queues)), [6, 11]);
    queues.forEach(function (q) {
        arrives(b, q, 'AddResource_Combat3WeaponPike', false);
        arrives(b, q, 'AddResource_Combat3WeaponPike2', false);
        arrives(b, q, 'BB_Plank', false);
        assert.strictEqual(b.P.madeStock('AddResource_Combat3WeaponPike', q), null);
    });
});

t.test('arrivalOf asks a null again and keeps an answer', function () {
    var b = arrivalSetup([['RaritySteak', [effect('Steak', '')]], ['Goods', [effect('Gold', 'Gold', 'resource')]]]);
    var list = timedList(b)[5];
    timedList(b)[5] = null;
    arrives(b, 5, 'RaritySteak', null);
    timedList(b)[5] = list;
    arrives(b, 5, 'RaritySteak', star('Steak', ''));
    arrives(b, 5, 'Goods', false);
    timedList(b)[5] = null;
    arrives(b, 5, 'RaritySteak', star('Steak', ''));
    arrives(b, 5, 'Goods', false);
});

t.test('arrivalOf shares a null inside one pass only', function () {
    var b = arrivalSetup([['RaritySteak', [effect('Steak', '')]]]);
    var list = timedList(b)[5];
    b.S.kernel.hostRead.pass(function () {
        timedList(b)[5] = null;
        arrives(b, 5, 'RaritySteak', null);
        timedList(b)[5] = list;
        arrives(b, 5, 'RaritySteak', null);
    });
    arrives(b, 5, 'RaritySteak', star('Steak', ''));
});

t.test('madeStock with a type counts at the arrival', function () {
    var b = arrivalSetup([
        ['RaritySteak', [effect('Steak', '')]],
        ['RarityCake', [effect('Cake', '')]],
        ['RarityScript', [effect('AddResource_Manuscript', 'Manuscript')]],
        ['Goods', [effect('Gold', 'Gold', 'resource')]],
        ['NoVector', undefined]
    ], { stock: { Manuscript: 4 }, star: [
        { type: 'Steak', amount: 7 }, { type: 'Steak', amount: 2 }, { type: 'RaritySteak', amount: 50 },
        { type: 'AddResource', resource: 'Manuscript', amount: 98 },
        { type: 'AddResource', resource: 'Wood', amount: 11 }
    ] });
    assert.strictEqual(b.P.madeStock('RaritySteak', 5), 9);
    assert.strictEqual(b.P.madeStock('RarityCake', 5), 0);
    assert.strictEqual(b.P.madeStock('RarityScript', 5), 98);
    assert.strictEqual(b.P.madeStock('Goods', 5), null);
    assert.strictEqual(b.P.madeStock('NoVector', 5), null);
    // A book is counted in the house of the mayor, not in the star menu.
    assert.strictEqual(b.P.madeStock('Manuscript', 2), 4);
    b.w.star = null;
    assert.strictEqual(b.P.madeStock('RaritySteak', 5), null);
    assert.strictEqual(b.P.madeStock('Manuscript', 2), 4);
});

// ---- collections of the Mayor's House ---------------------------------------------

var GEMS = 'HardCurrency';

function cost(name, amount) { return { name_string: name, amount: amount }; }

function toolkit(extra) {
    var c = { name: 'MasterToolkit', level: 20, output: 'ToolkitBuff', costs: [cost('Nail', 5), cost('Saw', 3)] };
    Object.keys(extra || {}).forEach(function (k) { c[k] = extra[k]; });
    return c;
}

// A Mayor's House with an empty queue and everything in stock for one toolkit. The gem
// name is listed as a collectible, so only its name can refuse it.
function houseSetup(opts) {
    var o = {
        enumNames: { 4: 'Collections', 5: 'RareBuff' },
        queues: { 4: [] },
        buildings: [{ name: 'Mayorhouse', grid: 1004, type: 4 }],
        collections: [toolkit()],
        collectibles: ['Nail', 'Saw', GEMS],
        colLabels: { MasterToolkit: 'Master Toolkit' },
        stock: { Nail: 5, Saw: 3, Iron: 100, HardCurrency: 1000 }
    };
    Object.keys(opts || {}).forEach(function (k) { o[k] = opts[k]; });
    return availSetup(o);
}

// 10000 (CREATE_COLLECTION) and 66 (BUY_ONE_CLICK_SHOP_ITEM) are the messages with which
// the game spends gems on a collection. Nothing but the order (91) and the pick-up (141)
// may ever leave.
function onlyFreeMessages(b, what) {
    b.sent.messages.forEach(function (m) {
        assert.ok(m.id === 91 || m.id === 141, what + ': message ' + m.id);
        assert.ok(m.id !== 10000 && m.id !== 66, what + ': gem message');
    });
    assert.strictEqual(b.sent.actions.length, 0, what);
}

function queuedToolkit(produced) {
    return { type: 'MasterToolkit', amount: 1, produced: produced, timeMs: 1, collectedMs: 0, bonus: 1, producedItems: produced };
}

t.test('itemsOf lists the collections with their own names and why one is not offered', function () {
    var b = houseSetup({
        collections: [toolkit(), { name: 'EggBasket', active: false }, { name: 'Crown', level: 51 }, { name: 'Locked' },
            { name: 'OddEvent', active: 'throw' }, { name: 'OddLevel', level: 'throw' }, { name: 'OddLock' }, { name: 'throw' }],
        requirements: { Locked: false, OddLock: 'throw' }
    });
    var list = b.P.itemsOf(4);
    assert.strictEqual(names(list), 'MasterToolkit,EggBasket,Crown,Locked,OddEvent,OddLevel,OddLock');
    assert.strictEqual(list[0].label, 'Master Toolkit');
    assert.strictEqual(list[0].page, null);
    assert.strictEqual(list.map(function (x) { return x.producible + '/' + x.why; }).join(),
        'true/null,false/event,false/level,false/recipe,null/unreadable,null/unreadable,null/unreadable');
    list.forEach(function (x) { assert.strictEqual(b.P.isProducible(4, x.name), x.producible, x.name); });
    // One name was not read, so it may be the one asked for.
    assert.strictEqual(b.P.isProducible(4, 'Nope'), null);
    b.w.collections.pop();
    assert.strictEqual(b.P.isProducible(4, 'Nope'), false);
    b.w.playerLevel = 'throw';
    assert.strictEqual(b.P.isProducible(4, 'MasterToolkit'), null);
    b.w.collections = [];
    assert.strictEqual(b.P.itemsOf(4).length, 0);
    b.w.collections = null;
    assert.strictEqual(b.P.itemsOf(4), null);
    assert.strictEqual(b.P.isProducible(4, 'MasterToolkit'), null);
    assert.strictEqual(houseSetup({ collections: undefined }).P.itemsOf(4), null, 'no manager');
});

t.test('itemInfo prices a collection and is null without one', function () {
    var b = houseSetup({ collections: [toolkit({ yield: 2 }), { name: 'Free', costs: [] }] });
    assert.strictEqual(JSON.stringify(b.P.itemInfo(4, 'MasterToolkit')),
        '{"costs":[{"name":"Nail","amount":5},{"name":"Saw","amount":3}],"yield":2}');
    assert.strictEqual(b.P.yieldIn(4, 'MasterToolkit'), 2);
    assert.strictEqual(b.P.costs('Free', 4), null);
    assert.strictEqual(b.P.jointShortfalls([{ unit: 'Free', count: 1, type: 4 }]), null);
    assert.strictEqual(b.P.itemInfo(4, 'Nope'), null);
});

t.test('a collection with everything in stock starts with exactly one 91', function () {
    var b = houseSetup();
    var def = b.P.orderIn(4, 'MasterToolkit', 1);
    assert.strictEqual(def.label, 'order 1 Master Toolkit (MasterToolkit) (queue 4)');
    assert.strictEqual(def.retries, 0);
    var r = run(b, def, function (n) { if (n === 1) b.w.queues[4].push(queuedToolkit(0)); });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(b.sent.messages.length, 1);
    var m = b.sent.messages[0];
    assert.strictEqual(m.id, 91);
    assert.strictEqual(m.data.voName, 'dTimedProductionVO');
    assert.strictEqual(m.data.productionType, 4);
    assert.strictEqual(m.data.type_string, 'MasterToolkit');
    assert.strictEqual(m.data.amount, 1);
    assert.strictEqual(m.data.stacks, 1);
    assert.strictEqual(m.data.buildingGrid, 1004);
    onlyFreeMessages(b, 'start');
});

t.test('a collection that never shows in the queue fails after one send', function () {
    var b = houseSetup();
    var r = run(b, b.P.orderIn(4, 'MasterToolkit', 1));
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.strictEqual(r.results[0].sends, 1);
    assert.strictEqual(b.sent.messages.length, 1);
    onlyFreeMessages(b, 'unseen');
});

t.test('any doubt about a collection sends nothing', function () {
    var UNSURE = 'not confirmed as available';
    var NO_COSTS = 'unit costs unreadable';
    function recipe(extra) { return { collections: [toolkit(extra)] }; }
    function costs(list) { return recipe({ costs: list }); }
    var cases = [
        ['inactive', recipe({ active: false }), UNSURE],
        ['event unreadable', recipe({ active: 'throw' }), UNSURE],
        ['level low', { playerLevel: 19 }, UNSURE],
        ['level unreadable', { playerLevel: 'throw' }, UNSURE],
        ['level 0', { playerLevel: 0 }, UNSURE],
        ['needed level unreadable', recipe({ level: 'throw' }), UNSURE],
        ['recipe false', { requirements: { MasterToolkit: false } }, UNSURE],
        ['recipe unreadable', { requirements: { MasterToolkit: 'throw' } }, UNSURE],
        ['manager missing', { collections: undefined }, UNSURE],
        ['name unknown', { collections: [toolkit({ name: 'Other' })] }, UNSURE],
        ['name unreadable', { collections: [toolkit({ name: 'throw' })] }, UNSURE],
        ['costs missing', costs(undefined), NO_COSTS],
        ['costs throw', costs('throw'), NO_COSTS],
        ['costs empty', costs([]), NO_COSTS],
        ['amount NaN', costs([cost('Nail', 5), cost('Saw', NaN)]), NO_COSTS],
        ['amount 0', costs([cost('Nail', 5), cost('Saw', 0)]), NO_COSTS],
        ['gem line', costs([cost('Nail', 5), cost(GEMS, 1)]), NO_COSTS],
        ['no collectible', costs([cost('Nail', 5), cost('Iron', 1)]), NO_COSTS],
        ['one short', { stock: { Nail: 5, Saw: 2 } }, 'cannot afford: Saw'],
        ['one stock unreadable', { stock: { Nail: 5 } }, 'cannot afford: Saw'],
        ['queue not empty', { queues: { 4: [{ type: 'Other', amount: 1 }] } }, 'queue full'],
        ['finished entry waits', { queues: { 4: [queuedToolkit(1)] } }, 'queue full'],
        // The option lets other types go behind a running entry, never this one.
        ['behind another entry', { queues: { 4: [{ type: 'Other', amount: 1 }] } }, 'queue full', { behind: true }],
        ['two runs', {}, 'one run per order', null, 2],
        ['off home', { home: false }, 'not on the home zone']
    ];
    cases.forEach(function (c) {
        var b = houseSetup(c[1]);
        var r = run(b, b.P.orderIn(4, 'MasterToolkit', c[4] || 1, c[3] || undefined));
        assert.strictEqual(r.results.length, 1, c[0]);
        assert.strictEqual(r.results[0].reason, c[2], c[0]);
        assert.strictEqual(b.sent.messages.length, 0, c[0]);
        onlyFreeMessages(b, c[0]);
    });
});

t.test('the pick-up of a collection sends the 141 and nothing else', function () {
    var b = houseSetup({ queues: { 4: [queuedToolkit(1)] } });
    var r = run(b, b.P.complete(4), function (n) { if (n === 1) b.w.queues[4].length = 0; });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(b.sent.messages.length, 1);
    assert.strictEqual(b.sent.messages[0].id, 141);
    onlyFreeMessages(b, 'pick-up');
});

t.test('collections do not change what the readers of timed items answer', function () {
    function answers(withHouse) {
        var rare = { name: 'ProvisionHouse2', grid: 12, type: 5 };
        var b = houseSetup({
            timed: { 5: [rareDef('QuestCake', 0, { requiresQuest: 'SomeQuest' }), rareDef('RaritySteak', 0)] },
            queues: withHouse ? { 4: [], 5: [] } : { 5: [] },
            buildings: withHouse ? [{ name: 'Mayorhouse', grid: 1004, type: 4 }, rare] : [rare],
            collections: withHouse ? [toolkit()] : undefined
        });
        return ['QuestCake', 'RaritySteak', 'MasterToolkit'].map(function (item) {
            var p = b.P.madeAs(5, item);
            return [b.P.isQuestItem(item, 'SomeQuest'), b.P.isTimedItem(item), p ? pair(p) : p].join('/');
        }).join();
    }
    assert.strictEqual(answers(false), 'true/true/false,false/true/RaritySteak 0,false/false/false');
    assert.strictEqual(answers(true), answers(false));
});

t.test('arrivalOf and madeStock of a collection follow its output', function () {
    var b = houseSetup({
        collections: [toolkit(), toolkit({ name: 'Bound', output: 'BoundBuff' }), toolkit({ name: 'Goods', output: 'AddResource_Wood' }),
            toolkit({ name: 'Bare', output: 'AddResource_None' }), toolkit({ name: 'NoDef', output: 'Gone' }),
            toolkit({ name: 'Mute', output: 'MuteBuff' }), toolkit({ name: 'NoOutput', output: 'throw' })],
        buffMap: {
            ToolkitBuff: { resource: '' }, BoundBuff: { resource: 'Iron' }, MuteBuff: {},
            // The storehouse flag does not apply to a collection.
            AddResource_Wood: { resource: 'Wood', instant: true }, AddResource_None: { resource: '' }
        },
        star: [{ type: 'ToolkitBuff', amount: 3 }, { type: 'MasterToolkit', amount: 40 },
            { type: 'BoundBuff', resource: 'Iron', amount: 6 }, { type: 'AddResource', resource: 'Wood', amount: 250 }]
    });
    arrives(b, 4, 'MasterToolkit', star('ToolkitBuff', ''));
    arrives(b, 4, 'Bound', star('BoundBuff', 'Iron'));
    arrives(b, 4, 'Goods', star('AddResource', 'Wood'));
    assert.strictEqual(b.P.madeStock('MasterToolkit', 4), 3);
    assert.strictEqual(b.P.madeStock('Bound', 4), 6);
    assert.strictEqual(b.P.madeStock('Goods', 4), 250);
    ['Bare', 'NoDef', 'Mute', 'NoOutput', 'Nope'].forEach(function (item) {
        arrives(b, 4, item, null);
        assert.strictEqual(b.P.madeStock(item, 4), null, item);
    });
    // A null is asked again.
    b.w.collections[6].output = 'ToolkitBuff';
    arrives(b, 4, 'NoOutput', star('ToolkitBuff', ''));
});

t.test('itemLabel and itemNamed take the RES text for every other kind', function () {
    var b = houseSetup({ colLabels: { MasterToolkit: 'Master Toolkit', Steak: 'Wrong group' } });
    var loca = b.H.host.loca;
    var base = loca.GetText;
    loca.GetText = function (cat, key) { return cat === 'RES' ? 'R:' + key : base.call(loca, cat, key); };
    assert.strictEqual(b.P.itemLabel(4, 'MasterToolkit'), 'Master Toolkit');
    assert.strictEqual(b.P.itemNamed(4, 'MasterToolkit'), 'Master Toolkit (MasterToolkit)');
    [0, 1, 2, 5, 20, null].forEach(function (type) {
        assert.strictEqual(b.P.itemLabel(type, 'Steak'), b.S.core.locale.res('Steak'), 'label ' + type);
        assert.strictEqual(b.P.itemLabel(type, 'Steak'), 'R:Steak', 'label ' + type);
        assert.strictEqual(b.P.itemNamed(type, 'Steak'), b.S.core.locale.resNamed('Steak'), 'named ' + type);
    });
});
