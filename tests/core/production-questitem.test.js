'use strict';

// production.isQuestItem: whether an item is a quest's own, and when the answer
// is "no" (false) rather than "could not be read" (null). Also provisionPage, the page
// an item has in the Provision House, and isTimedItem.

var t = require('../runner');
var harness = require('../harness');
var PS = require('../stubs/production');

var assert = t.assert;

var ENUMS = { 0: 'MilitaryUnit', 1: 'StandardBuff', 5: 'RareBuff', 18: 'simpleproduction', 19: 'culturebuilding' };
var CAKE = 'EffectBuffWeddingCake';
var WEDDING = 'BuffQuestWeddingInvitation';
var PANDA = 'BuffQuestTheLittlePanda';

function timed() {
    return {
        5: [
            { name: 'PlainRareBuff', yield: 1, costs: [], requiresQuest: '' },
            { name: CAKE, yield: 1, costs: [], requiresQuest: WEDDING },
            { name: 'PandaCage', yield: 1, costs: [], requiresQuest: PANDA },
            { name: 'SweetTreat', yield: 1, costs: [], requiresQuest: 'Easter_Sub6_Lvl16, Easter_Sub7_Lvl16,Easter_Sub6_Lvl26' }
        ],
        18: [{ name: 'Snack', yield: 1, costs: [], requiresQuest: '' }],
        19: [{ name: 'Show', yield: 1, costs: [], requiresQuest: WEDDING }]
    };
}

function setup(opts) {
    opts = opts || {};
    var w = PS.world({
        enumNames: ENUMS,
        buffs: [
            { name: 'BB_Fish', group: '3', yield: 1, costs: [] },
            { name: CAKE, group: '14', yield: 1, costs: [] }
        ],
        timed: opts.timed || timed(),
        home: opts.home,
        buildings: [
            { name: 'Barracks', grid: 10, type: 0 },
            { name: 'ProvisionHouse', grid: 11, type: 1 },
            { name: 'ProvisionHouse2', grid: 12, type: 5 },
            { name: 'SnackStand', grid: 13, type: 18 },
            { name: 'Theatre', grid: 14, type: 19 }
        ]
    });
    var H = harness.boot({ sections: ['kernel', 'core'], host: { swmmo: w.swmmo } });
    PS.install(H, w);
    w.reset();
    return { H: H, S: H.Steward, P: H.Steward.core.production, w: w, lists: H.host.game.def('global').timedProductions_vector };
}

function throwing(o, key) {
    Object.defineProperty(o, key, { configurable: true, get: function () { throw new Error('bridge'); } });
}

t.test('an item whose def names the quest is its own', function () {
    var b = setup();
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), true);
    assert.strictEqual(b.P.isQuestItem('PandaCage', PANDA), true);
});

t.test('every quest of a comma-separated list owns the item, compared whole', function () {
    var b = setup();
    assert.strictEqual(b.P.isQuestItem('SweetTreat', 'Easter_Sub6_Lvl16'), true);
    assert.strictEqual(b.P.isQuestItem('SweetTreat', 'Easter_Sub7_Lvl16'), true, 'a space after the comma');
    assert.strictEqual(b.P.isQuestItem('SweetTreat', 'Easter_Sub6_Lvl26'), true);
    assert.strictEqual(b.P.isQuestItem('SweetTreat', 'Easter_Sub6'), false, 'a part of a name');
    assert.strictEqual(b.P.isQuestItem('SweetTreat', 'Easter_Sub6_Lvl16, Easter_Sub7_Lvl16,Easter_Sub6_Lvl26'), false);
});

t.test('what the quest does not own is false', function () {
    var b = setup();
    assert.strictEqual(b.P.isQuestItem(CAKE, PANDA), false, 'the item of another quest');
    assert.strictEqual(b.P.isQuestItem('PlainRareBuff', WEDDING), false, 'an item without a quest');
    assert.strictEqual(b.P.isQuestItem('BB_Fish', WEDDING), false, 'a normal buff');
    assert.strictEqual(b.P.isQuestItem('Recruit', WEDDING), false, 'a unit');
    assert.strictEqual(b.P.isQuestItem('NoSuchItem', WEDDING), false, 'an unknown item');
    assert.strictEqual(b.P.isQuestItem('Show', WEDDING), false, 'a cooldown building takes no order');
});

t.test('an empty list is read, not unreadable', function () {
    var lists = timed();
    lists[18] = [];
    var b = setup({ timed: lists });
    assert.strictEqual(b.P.isQuestItem('NoSuchItem', WEDDING), false);
});

t.test('an unreadable list is null, unless another list holds the item', function () {
    var b = setup();
    delete b.lists[18];
    assert.strictEqual(b.P.isQuestItem('NoSuchItem', WEDDING), null);
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), true);
    throwing(b.lists, 5);
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), null);
});

t.test('an unreadable requiresQuest is null for its own item only', function () {
    var b = setup();
    b.lists[5][1].requiresQuest = undefined;
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), null, 'the member is missing');
    assert.strictEqual(b.P.isQuestItem('PandaCage', PANDA), true);
    assert.strictEqual(b.P.isQuestItem('PlainRareBuff', WEDDING), false);
    throwing(b.lists[5][1], 'requiresQuest');
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), null, 'the member throws');
});

t.test('a def without a readable name could be the item', function () {
    var b = setup();
    throwing(b.lists[5][0], 'name_string');
    assert.strictEqual(b.P.isQuestItem('NoSuchItem', WEDDING), null);
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), true);
    b.lists[5][0] = null;
    assert.strictEqual(b.P.isQuestItem('NoSuchItem', WEDDING), null);
});

t.test('off the home zone or with an unreadable building list it is null', function () {
    assert.strictEqual(setup({ home: false }).P.isQuestItem(CAKE, WEDDING), null);
    var b = setup();
    b.S.core.buildings.listRead = function () { return b.S.kernel.read.unreadable('test'); };
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), null);
});

t.test('an argument that is no text is null', function () {
    var b = setup();
    [undefined, null, '', 5].forEach(function (bad) {
        assert.strictEqual(b.P.isQuestItem(bad, WEDDING), null);
        assert.strictEqual(b.P.isQuestItem(CAKE, bad), null);
    });
});

t.test('one read pass scans once per item and quest, outside a pass it reads live', function () {
    var b = setup();
    var reads = 0;
    var list = b.lists[5];
    Object.defineProperty(b.lists, 5, { configurable: true, get: function () { reads++; return list; } });
    b.S.kernel.hostRead.pass(function () {
        assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), true);
        assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), true);
        assert.strictEqual(reads, 1);
        assert.strictEqual(b.P.isQuestItem(CAKE, PANDA), false, 'another quest has its own answer');
    });
    list[1].requiresQuest = PANDA;
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), false);
});

t.test('the list an item stands in does not say where it is made', function () {
    var b = setup();
    assert.strictEqual(b.P.isQuestItem(CAKE, WEDDING), true);
    assert.strictEqual(b.P.queueIdFor(CAKE), 1);
    assert.strictEqual(b.P.isQuestItem('PandaCage', PANDA), true);
    assert.strictEqual(b.P.queueIdFor('PandaCage'), null, 'not offered now, so it has no queue');
});

t.test('provisionPage: the group in the Provision House, false elsewhere, null when unreadable', function () {
    var b = setup();
    b.w.buffs = b.w.buffs.concat([
        { name: 'Platter', group: '0', yield: 1, costs: [] },
        { name: 'Pike', group: '5', yield: 1, costs: [] },
        { name: 'NoGroup', group: undefined, yield: 1, costs: [] }
    ]);
    assert.strictEqual(b.P.provisionPage('Platter'), '0');
    assert.strictEqual(b.P.provisionPage(CAKE), '14');
    assert.strictEqual(b.P.provisionPage('Pike'), false, 'made in another building');
    assert.strictEqual(b.P.provisionPage('PlainRareBuff'), false, 'only in the Rarity Provision House');
    assert.strictEqual(b.P.provisionPage('NoGroup'), null, 'its group is unreadable');
    b.w.buffs = b.w.buffs.concat([null]);
    assert.strictEqual(b.P.provisionPage('Platter'), '0');
    assert.strictEqual(b.P.provisionPage('PlainRareBuff'), null, 'a definition is unreadable');
    b.H.host.game.def('BuffSystem::cBuff').GetProduceableBuffDefinitions = function () { return null; };
    assert.strictEqual(b.P.provisionPage('Platter'), null, 'the list is unreadable');
});

t.test('isTimedItem: any list of the island holds it, null while one cannot be read', function () {
    var b = setup();
    assert.strictEqual(b.P.isTimedItem('PlainRareBuff'), true);
    assert.strictEqual(b.P.isTimedItem('Snack'), true);
    assert.strictEqual(b.P.isTimedItem('BB_Fish'), false);
    b.lists[18] = null;
    assert.strictEqual(b.P.isTimedItem('PlainRareBuff'), true);
    assert.strictEqual(b.P.isTimedItem('BB_Fish'), null);
});
