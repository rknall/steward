'use strict';

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var AC = require('../stubs/actions');
var Z = require('../stubs/zone');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function thrower() { throw new Error('member'); }

// A cost line is read by its fields; the host's has no getters.
function costLine(name, amount) {
    return { name_string: name, amount: amount };
}

function collection(o) {
    return {
        getName:                function () { return o.name; },
        getIsActive:            function () { return o.active; },
        getRequiresEvent:       function () { return o.event || ''; },
        getRequiredPlayerLevel: function () { return o.level; },
        GetProductionTime:      function () { return o.throws ? thrower() : 60000; },
        GetProductionAmount:    function () { return 1; },
        GetType:                function () { return o.name; },
        getOutputBuffName:      function () { return o.output; },
        GetCosts_vector:        function () { return o.costs; }
    };
}

function entry(o) {
    return {
        GetType:             function () { return o.type; },
        GetType_string:      function () { return o.type; },
        GetAmount:           function () { return o.amount; },
        GetProducedItems:    function () { return o.produced; },
        GetProductionTime:   function () { return 1000; },
        GetCollectedTime:    function () { return 10; },
        GetProductionOrder:  function () {
            return {
                GetTimeBonus:     function () { return 1; },
                GetProductionVO:  function () {
                    return { type_string: o.type, amount: o.amount, stacks: 1,
                             producedItems: o.vo, productionType: o.pt, buildingGrid: o.grid };
                }
            };
        }
    };
}

// A building that carries a production queue the way the host's does.
function qbuilding(opts, queue) {
    var b = Z.building(opts);
    b.productionQueue = queue;
    b.IsProductionActive = function () { return true; };
    return b;
}

function setup(opts) {
    opts = opts || {};
    var fs = airfs.make();
    var swmmoStub = {
        getDefinitionByName: function () {
            return { toString: function (n) { return n === 5 ? 'culturebuilding' : 'enum' + n; } };
        }
    };
    var H = harness.boot({ host: { air: fs.air, swmmo: swmmoStub } });
    var sent = AC.wire(H);

    var timedQueue = {
        mProductionType: 3,
        maxSlots: 4,
        label: 'q',
        getMaxEntries: function () { return 6; },
        productionBuilding: { GetGrid: function () { return 11; } },
        mTimedProductions_vector: [entry({ type: 'Plank', amount: 3, produced: 1, vo: 0, pt: 3, grid: 11 })]
    };
    var cultureQueue = {
        mProductionType: 5,
        productionBuilding: { GetGrid: function () { return 12; }, getRemainingCooldown: function () { return 777; } },
        mTimedProductions_vector: []
    };
    var z = H.zone.zone();
    z.building(qbuilding({ name: 'Sawmill', grid: 11, level: 2 }, timedQueue));
    z.building(qbuilding({ name: 'Theater', grid: 12 }, cultureQueue));
    z.building(Z.building({ name: 'Plain', grid: 13 }));
    H.installZone(z);
    H.Steward.core.zone.isHome = function () { return true; };
    H.host.game.zone.GetProductionQueue = undefined;
    H.host.game.gi.mCurrentPlayerZone.GetProductionQueue = function (type) {
        return type === 3 ? timedQueue : (type === 5 ? cultureQueue : null);
    };

    var unitBase = { GetType: function () { return 'Recruit'; } };
    var globalDef = {
        timedProductions_vector: { 3: [{ name_string: 'Plank', GetProductionAmount: function () { return 2; },
                                         GetGroup: function () { return opts.badGroup ? thrower() : 'grp'; },
                                         GetType: function () { return 'Plank'; },
                                         requiresEvent: 'Fest', requiresQuest: 'Q1',
                                         requiresUpgradeLevelMin: 1, requiresUpgradeLevelMax: 3,
                                         GetCosts_vector: function () { return [costLine('Wood', 5)]; } }] },
        map_BuffName_BuffDefinition: opts.buffMap || {},
        skillPoints_vector: [{ id_string: 'Manuscript',
                               levels_vector: [{ amountProduced: 0, costs: [costLine('Paper', 1)] }] }]
    };
    if (opts.items) globalDef.timedProductions_vector[3] = opts.items;
    H.host.game.def = function (name) {
        if (name === 'global') return opts.noGlobal ? null : globalDef;
        if (name === 'MilitarySystem::cMilitaryUnitBase') {
            return { GetUnitBaseForType: function (n) { return n === 'Recruit' ? unitBase : null; } };
        }
        if (name === 'MilitarySystem::cMilitaryUnitData') {
            return { GetAllUnitDataByTier: function (a, tier) {
                return tier === 3 ? [{ GetProductionName_string: function () { return 'Recruit'; } }] : [];
            } };
        }
        if (name === 'MilitarySystem::cMilitaryUnitDescription') {
            return { GetAllUnitDescriptions: function () {
                return [{ GetIsElite: function () { return false; }, GetProductionName_string: function () { return 'Recruit'; } },
                        { GetIsElite: function () { return true; }, GetProductionName_string: function () { return 'Ghost'; } }];
            } };
        }
        if (name === 'BuffSystem::cBuff') {
            return { GetProduceableBuffDefinitions: function () {
                return [{ GetName_string: function () { return 'Tonic'; }, GetGroup_string: function () { return '5'; },
                          GetProductionAmount: function () { return 3; }, GetCosts_vector: function () { return []; } }];
            } };
        }
        if (name === 'Collections::CollectionsManager') {
            if (opts.noManager) return null;
            return { getInstance: function () {
                return {
                    getAllCollections:     function () { return opts.collections || []; },
                    isCollectibleResource: function (res) { return res === 'Shell'; }
                };
            } };
        }
        return null;
    };
    H.host.game.getResources = function () {
        return {
            GetPlayerResource: function () { return { producedAmount: 42 }; },
            GetResourceAmount: function (res) { return res === 'Shell' ? 7 : 0; }
        };
    };
    return { H: H, fs: fs, sent: sent, dg: H.Steward.modules.diagnostics.production };
}

function typeOf(doc, type) {
    for (var i = 0; i < doc.types.length; i++) if (doc.types[i].type === type) return doc.types[i];
    return null;
}

t.test('record lists each queue type with enum name, buildings and entries', function () {
    var s = setup();
    var doc = plain(s.dg.record());
    assert.deepStrictEqual(doc.types.map(function (x) { return x.type; }), [3, 5]);
    var timed = typeOf(doc, 3);
    assert.strictEqual(timed.enumName, 'enum3');
    assert.strictEqual(timed.buildings[0].name, 'Sawmill');
    assert.strictEqual(timed.buildings[0].level, 2);
    assert.strictEqual(timed.queue.buildingGrid, 11);
    assert.strictEqual(timed.queue.entries.length, 1);
    var e = timed.queue.entries[0];
    assert.strictEqual(e.typeString, 'Plank');
    assert.strictEqual(e.amount, 3);
    assert.strictEqual(e.produced, 1);
    assert.strictEqual(e.timeBonus, 1);
    assert.strictEqual(e.vo.producedItems, 0);
    assert.strictEqual(e.vo.buildingGrid, 11);
    assert.strictEqual(timed.items[0].name, 'Plank');
    assert.strictEqual(timed.items[0].yield, 2);
    assert.strictEqual(timed.items[0].costs[0].name, 'Wood');
});

t.test('record holds the steward availability, orderMax and the timed requirement fields', function () {
    var s = setup();
    var P = s.H.Steward.core.production;
    P.itemsOf = function (type) {
        return type === 3 ? [{ name: 'Plank', producible: true }] : [];
    };
    P.orderMax = function () { return 5; };
    var timed = typeOf(plain(s.dg.record()), 3);
    assert.strictEqual(timed.steward[0].name, 'Plank');
    assert.strictEqual(timed.steward[0].producible, true);
    assert.strictEqual(timed.orderMax, 5);
    var it = timed.items[0];
    assert.strictEqual(it.group, 'grp');
    assert.strictEqual(it.typeKey, 'Plank');
    assert.strictEqual(it.requiresEvent, 'Fest');
    assert.strictEqual(it.requiresQuest, 'Q1');
    assert.strictEqual(it.requiresUpgradeLevelMin, 1);
    assert.strictEqual(it.requiresUpgradeLevelMax, 3);
});

t.test('a throwing member writes an error marker and the dump goes on', function () {
    var s = setup({ badGroup: true });
    s.H.Steward.core.production.itemsOf = function () { throw new Error('items'); };
    var timed = typeOf(plain(s.dg.record()), 3);
    assert.ok(/member/.test(timed.items[0].group.error));
    assert.strictEqual(timed.items[0].typeKey, 'Plank');
    assert.ok(/items/.test(timed.steward.error));
    assert.strictEqual(timed.queue.entries.length, 1);
});

t.test('record keeps queue fields and calls capacity-looking getters', function () {
    var s = setup();
    var q = typeOf(plain(s.dg.record()), 3).queue;
    assert.strictEqual(q.fields.maxSlots, 4);
    assert.strictEqual(q.fields.label, 'q');
    assert.strictEqual(q.fields.productionBuilding, 'object');
    assert.strictEqual(q.fields.getMaxEntries, 'function');
    assert.strictEqual(q.capacityCalls.getMaxEntries, 6);
    assert.strictEqual(q.mProductionType, 3);
});

t.test('record reads the culture cooldown and the enum name', function () {
    var s = setup();
    var c = typeOf(plain(s.dg.record()), 5);
    assert.strictEqual(c.enumName, 'culturebuilding');
    assert.strictEqual(c.buildings[0].cooldown, 777);
    assert.strictEqual(c.queue.entries.length, 0);
});

t.test('record covers units, books and buffs once per document', function () {
    var s = setup();
    var doc = plain(s.dg.record());
    assert.deepStrictEqual(doc.unitsByTier['3'], [{ name: 'Recruit', resolves: true }]);
    assert.deepStrictEqual(doc.unitsByTier['1'], []);
    var elite = doc.unitDescriptions.filter(function (u) { return u.elite; })[0];
    assert.strictEqual(elite.prodName, 'Ghost');
    assert.strictEqual(elite.resolves, false);
    assert.strictEqual(doc.skillPoints[0].id, 'Manuscript');
    assert.strictEqual(doc.skillPoints[0].produced, 42);
    assert.strictEqual(doc.skillPoints[0].levels[0].costs[0].name, 'Paper');
    assert.strictEqual(doc.produceableBuffs[0].name, 'Tonic');
    assert.strictEqual(doc.produceableBuffs[0].group, '5');
    assert.strictEqual(doc.produceableBuffs[0].yield, 3);
    assert.strictEqual(doc.produceableBuffs[0].stock, s.H.Steward.core.buffs.stock('Tonic', ''));
});

t.test('throwing accessors become error fields, not exceptions', function () {
    var s = setup({ noGlobal: true });
    s.H.Steward.core.army.unitBase = function () { throw new Error('ub'); };
    s.H.host.game.getResources = function () { throw new Error('res'); };
    var doc = plain(s.dg.record());
    assert.ok(/no global definition/.test(doc.skillPoints.error));
    assert.ok(/no global definition/.test(typeOf(doc, 3).items.error));
    assert.ok(/ub/.test(doc.unitsByTier['3'][0].resolves.error));
    s.H.host.game.gi.mCurrentPlayerZone.GetProductionQueue = function () { throw new Error('zone'); };
    var doc2 = plain(s.dg.record());
    assert.ok(/zone/.test(typeOf(doc2, 3).queue.error));
});

t.test('record holds the arrival the core gives a produceable buff', function () {
    var s = setup();
    var P = s.H.Steward.core.production;
    P.queueIdFor = function (item) { return item === 'Tonic' ? 6 : null; };
    P.arrivalOf = function (type, item) { return { type: type, item: item }; };
    assert.deepStrictEqual(plain(s.dg.record()).produceableBuffs[0].arrival, { type: 6, item: 'Tonic' });
    P.arrivalOf = thrower;
    var b = plain(s.dg.record()).produceableBuffs[0];
    assert.ok(/member/.test(b.arrival.error));
    assert.strictEqual(b.name, 'Tonic');
    assert.strictEqual(b.yield, 3);
});

t.test('dump writes production-<zone>-<epoch>.json through S.kernel.files.writeDump', function () {
    var s = setup();
    var calls = [];
    var files = s.H.Steward.kernel.files;
    var real = files.writeDump;
    files.writeDump = function (name, text) { calls.push(name); return real(name, text); };
    s.dg.dump();
    assert.strictEqual(calls.length, 1);
    assert.ok(/^production-[A-Za-z0-9_-]+-\d+\.json$/.test(calls[0]));
    var found = Object.keys(s.fs.disk).filter(function (k) { return /\/steward\/dumps\/production-/.test(k); });
    assert.strictEqual(found.length, 1);
    assert.strictEqual(JSON.parse(s.fs.disk[found[0]]).types.length, 2);
});

t.test('dump logs chunks when no folder is writable and never sends', function () {
    var s = setup();
    s.H.Steward.kernel.files.stewardDir = function () { return null; };
    s.H.clearLogs();
    s.dg.dump();
    var logs = s.H.logs().filter(function (l) { return l.category === 'diag:production'; });
    assert.ok(logs.some(function (l) { return /^type 3 1\/\d+: /.test(String(l.args[0])); }));
    assert.strictEqual(s.sent.actions.length, 0);
    assert.strictEqual(s.sent.messages.length, 0);
    assert.strictEqual(s.H.queued().length, 0);
});

function flagDef(value) {
    return { isAllowInstantApplyOnProduce: function () { return value; } };
}

t.test('record lists the effects of each timed item with raw values', function () {
    var odd = { type_string: 'Buff', item_string: 'AddResource_Manuscript', amount: 2 };
    Object.defineProperty(odd, 'name_string', { enumerable: true, get: thrower });
    var broken = { name_string: 'Broken' };
    Object.defineProperty(broken, 'effects_vector', { enumerable: true, get: thrower });
    var s = setup({ items: [
        { name_string: 'Two', effects_vector: [
            { type_string: 'Buff', item_string: 'AddResource_Manuscript', name_string: 'Manuscript', amount: 1 },
            { type_string: 'resource', item_string: '', name_string: null, amount: 5 },
            odd
        ] },
        { name_string: 'Absent' },
        { name_string: 'Nulled', effects_vector: null },
        { name_string: 'Empty', effects_vector: [] },
        broken,
        { name_string: 'Last', effects_vector: [] }
    ] });
    var items = typeOf(plain(s.dg.record()), 3).items;
    assert.deepStrictEqual(items[0].effects[0],
        { type: 'Buff', item: 'AddResource_Manuscript', name: 'Manuscript', amount: 1 });
    assert.deepStrictEqual(items[0].effects[1], { type: 'resource', item: '', name: null, amount: 5 });
    assert.ok(/member/.test(items[0].effects[2].name.error));
    assert.strictEqual(items[0].effects[2].item, 'AddResource_Manuscript');
    assert.strictEqual(items[0].effects[2].amount, 2);
    assert.strictEqual(items[1].effects, null);
    assert.strictEqual(items[2].effects, null);
    assert.deepStrictEqual(items[3].effects, []);
    assert.ok(/member/.test(items[4].effects.error));
    assert.strictEqual(items[5].name, 'Last');
});

t.test('record holds the storehouse flag of the definition with the item name', function () {
    var s = setup({
        items: [{ name_string: 'Yes' }, { name_string: 'No' }, { name_string: 'Bad' }, { name_string: 'Absent' }],
        buffMap: { Yes: flagDef(true), No: flagDef(false), Bad: { isAllowInstantApplyOnProduce: thrower } }
    });
    var items = typeOf(plain(s.dg.record()), 3).items;
    assert.strictEqual(items[0].instantOnProduce, true);
    assert.strictEqual(items[1].instantOnProduce, false);
    assert.ok(/member/.test(items[2].instantOnProduce.error));
    assert.strictEqual(items[3].instantOnProduce, null);
});

// An active and an inactive collection, one with a lock, and a buff definition
// behind the first output only.
function collectionWorld(first) {
    var s = setup({
        collections: [
            collection(first || { name: 'Shells', active: true, level: 20, output: 'Pearl',
                                  costs: [costLine('Shell', 3), costLine('Wood', 2)] }),
            collection({ name: 'Eggs', active: false, level: 30, event: 'Easter', output: 'Egg', costs: [] })
        ],
        buffMap: { Pearl: { GetResourceName_string: function () { return 'Gold'; }, GetAmount: function () { return 5; } } }
    });
    var gi = s.H.host.game.gi;
    gi.mCurrentPlayer = { GetPlayerLevel: function () { return 44; }, getSkills: function () { return []; } };
    gi.mRequirements = { timedProductionRequirements_vector: {
        Shells: { isFulfilledForSkillList: function () { return true; } }
    } };
    s.H.host.loca.GetText = function (group, key) { return group + ':' + key; };
    var P = s.H.Steward.core.production;
    P.itemInfo = function (type, item) { return { type: type, item: item }; };
    P.arrivalOf = function (type, item) { return { type: type, item: item }; };
    P.madeStock = function (item, type) { return item + '@' + type; };
    return s;
}

t.test('record lists every collection with its raw values and the core readings', function () {
    var s = collectionWorld();
    var c = plain(s.dg.record()).collections;
    assert.strictEqual(c.playerLevel, 44);
    assert.deepStrictEqual(c.items[0], {
        name: 'Shells', text: 'COL:Shells', active: true, requiresEvent: '', requiredLevel: 20,
        durationMs: 60000, yield: 1, typeKey: 'Shells', recipe: true,
        costs: [
            { name: 'Shell', amount: 3, text: 'RES:Shell', stock: 7, collectible: true },
            { name: 'Wood', amount: 2, text: 'RES:Wood', stock: 0, collectible: false }
        ],
        output: { name: 'Pearl', resource: 'Gold', amount: 5 },
        steward: { info: { type: 4, item: 'Shells' }, arrival: { type: 4, item: 'Shells' }, starStock: 'Shells@4' }
    });
    var eggs = c.items[1];
    assert.strictEqual(eggs.active, false);
    assert.strictEqual(eggs.requiresEvent, 'Easter');
    assert.strictEqual(eggs.recipe, null);
    assert.deepStrictEqual(eggs.costs, []);
    assert.ok(eggs.output.resource.error);
    assert.strictEqual(s.sent.actions.length, 0);
    assert.strictEqual(s.sent.messages.length, 0);
    assert.strictEqual(s.H.queued().length, 0);
});

t.test('a throwing collection member leaves the rest of the entry and of the list', function () {
    var s = collectionWorld({ name: 'Shells', active: true, level: 20, output: 'Pearl', throws: true });
    var items = plain(s.dg.record()).collections.items;
    assert.ok(/member/.test(items[0].durationMs.error));
    assert.strictEqual(items[0].requiredLevel, 20);
    assert.strictEqual(items[0].costs, null);
    assert.strictEqual(items[1].name, 'Eggs');
});

t.test('a missing collections manager is an error in that section only', function () {
    var s = setup({ noManager: true });
    var doc = plain(s.dg.record());
    assert.ok(/no CollectionsManager definition/.test(doc.collections.items.error));
    assert.strictEqual(doc.types.length, 2);
    assert.strictEqual(doc.skillPoints[0].levels[0].costs[0].amount, 1);
    assert.strictEqual(typeOf(doc, 3).items[0].costs[0].amount, 5);
});

t.test('the logged document holds the collections section', function () {
    var s = collectionWorld();
    s.H.Steward.kernel.files.stewardDir = function () { return null; };
    s.H.clearLogs();
    s.dg.dump();
    assert.ok(s.H.logs().some(function (l) { return /^collections 1\/\d+: /.test(String(l.args[0])); }));
});
