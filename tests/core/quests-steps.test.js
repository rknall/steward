'use strict';

// The quest step reader: which kind of step each trigger maps to, what counts
// as open, and that nothing unreadable ever passes for done, open or absent.

var t = require('../runner');
var harness = require('../harness');
var hostStubs = require('../stubs/host');
var A = require('../stubs/army');

function boot(list, quests) {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    H.host.game.gi.mCurrentViewedZoneID = 5;
    H.host.game.quests = quests || {};
    H.host.game.quests.GetQuestPool = function () {
        return { GetQuest_vector: function () { return list; } };
    };
    return { H: H, S: H.Steward, Q: H.Steward.core.quests };
}

// opts: key, name, mode, finished, active, triggers, ends, statuses, noDef.
function quest(opts) {
    var q = {
        GetUniqueId:         function () { return hostStubs.uid(opts.key || 'k'); },
        getQuestName_string: function () { return opts.name || 'Quest'; },
        isFinished:          function () { return opts.finished === true; },
        IsActive:            function () { return opts.active !== false; },
        IsQuestActive:       function () { return opts.active !== false; },
        IsRunning:           function () { return true; },
        mQuestMode:          opts.mode === undefined ? 3 : opts.mode
    };
    if (opts.statuses !== undefined) q.mQuestTriggersFinished_vector = opts.statuses;
    if (!opts.noDef) {
        q.mQuestDefinition = {
            specialType_string: '',
            questTriggers_vector: opts.triggers,
            endConditions_vector: opts.ends
        };
    }
    return q;
}

function stepsOf(opts, call) {
    return boot([]).Q.stepsOf(quest(opts), call);
}

function thrower(key, idx) {
    var o = { triggerIdx: idx };
    Object.defineProperty(o, key, { get: function () { throw new Error(key + ' failed'); } });
    return o;
}

// One field of every step as text: the arrays come from another realm.
function column(r, key) {
    return JSON.stringify(r.steps.map(function (s) { return s[key]; }));
}

// ---- mapping -----------------------------------------------------------------

// The trigger of BuffQuestSaveTheDeers_Sub6, and of a closed step of another quest, as the
// game gives them: [deposit, amount, status, delta] and the open, left expected.
[
    ['Meat', 16000, 0, 0, true, 16000],
    ['Meat', 16000, 0, 100, true, 15900],
    ['Meat', 16000, 1, 16000, false, 0],
    ['Salpeter', 500, 1, 3600, false, 0]
].forEach(function (row) {
    t.test('a trigger to refill ' + row[0] + ' at ' + row[3] + ' of ' + row[1] + ' is a step to use refills', function () {
        var b = boot([]);
        var s = b.Q.stepsOf(quest({
            triggers: [{ triggerIdx: 0, type: 32, condition: 14, name_string: row[0], amount: row[1] }], ends: [],
            statuses: [{ status: row[2], deltaStart: row[3] }]
        })).steps[0];
        t.assert.strictEqual(s.kind, b.S.QuestStep.BuffApplied);
        t.assert.strictEqual(s.item, b.S.core.deposits.refill.TYPE);
        t.assert.strictEqual(b.Q.refillText(s), row[0]);
        t.assert.strictEqual(s.amount, row[1]);
        t.assert.strictEqual(s.open, row[4]);
        t.assert.strictEqual(s.left, row[5]);
    });
});

t.test('the deposit of a step with an end condition is in its type text', function () {
    var b = boot([]);
    var s = b.Q.stepsOf(quest({
        triggers: [{ triggerIdx: 0, type: 45, condition: 0, name_string: '', amount: 0 }],
        ends: [{ triggerIdx: 0, action_string: 'buffapplied', item_string: 'FillDeposit', min: 200, type_string: 'Fish' }],
        statuses: [{ status: 0, deltaStart: 0 }]
    })).steps[0];
    t.assert.strictEqual(s.item, b.S.core.deposits.refill.TYPE);
    t.assert.strictEqual(b.Q.refillText(s), 'Fish');
});

[
    [1, 9, 'ClickObject'],
    [1, 3, 'BuildingOwned'],
    [2, 3, 'ResourceOwned'],
    [2, 14, 'ResourceGathered'],
    [2, 15, 'ResourceProduced'],
    [2, 17, 'GoodsBought'],
    [2, 18, 'GoodsSold'],
    [7, 3, 'UnitOwned'],
    [7, 15, 'UnitProduced'],
    [7, 0, 'Unknown'],
    [7, 14, 'Unknown'],
    [7, undefined, 'Unknown'],
    [8, 15, 'BuffProduced'],
    [8, 16, 'BuffApplied'],
    [8, 14, 'Unknown'],
    [10, 14, 'AdventureCompleted'],
    [10, 12, 'Unknown'],
    [16, 3, 'FriendBuffed'],
    [34, 29, 'SpecialistTask'],
    [34, 14, 'Unknown'],
    [32, 3, 'Unknown'],
    [18, 0, 'Paid'],
    [1, 12, 'Unknown'],
    [2, 99, 'Unknown'],
    [99, 9, 'Unknown']
].forEach(function (row) {
    t.test('trigger type ' + row[0] + ' condition ' + row[1] + ' is ' + row[2], function () {
        var b = boot([]);
        var r = b.Q.stepsOf(quest({
            triggers: [{ triggerIdx: 0, type: row[0], condition: row[1], name_string: 'Thing', amount: 4 }],
            statuses: [{ status: 0, deltaStart: 1 }]
        }));
        t.assert.strictEqual(r.problem, null);
        t.assert.strictEqual(r.steps.length, 1);
        t.assert.ok(b.S.QuestStep[row[2]]);
        t.assert.strictEqual(r.steps[0].kind, b.S.QuestStep[row[2]]);
        t.assert.strictEqual(r.steps[0].item, 'Thing');
        t.assert.strictEqual(r.steps[0].amount, 4);
        t.assert.strictEqual(r.steps[0].open, true);
    });
});

[
    ['resource', 'ResourceOwned'],
    ['onmap', 'BuildingOwned'],
    ['onmaplist', 'BuildingOwned'],
    ['resourcegathered', 'ResourceGathered'],
    ['resourceproduced', 'ResourceProduced'],
    ['resourcepaid', 'ResourcePaid'],
    ['unitowned', 'UnitOwned'],
    ['unitpaid', 'UnitPaid'],
    ['buffapplied', 'BuffApplied'],
    ['buffproduced', 'BuffProduced'],
    ['buffowned', 'BuffOwned'],
    ['buffpaid', 'BuffPaid'],
    ['buffappliedonfriend', 'FriendBuffed'],
    ['buildingdestroyed', 'BuildingDestroyed'],
    ['questcomplete', 'SubQuest'],
    ['somethingnew', 'Unknown'],
    ['', 'Unknown']
].forEach(function (row) {
    t.test('type 45 with action "' + row[0] + '" is ' + row[1] + ', item and count from the end condition', function () {
        var b = boot([]);
        // The end condition sits at another position: only triggerIdx matches it.
        var r = b.Q.stepsOf(quest({
            triggers: [{ triggerIdx: 1, type: 45, condition: 0, name_string: 'Text', amount: 0, min: 9 }],
            ends: [
                { triggerIdx: 0, action_string: 'buffowned', item_string: 'Wrong', amount: 0, min: 7 },
                { triggerIdx: 1, action_string: row[0], item_string: 'Cake', amount: 0, min: 3 }
            ],
            statuses: [{ status: 1, deltaStart: 0 }, { status: 0, deltaStart: 0 }]
        }));
        t.assert.ok(b.S.QuestStep[row[1]]);
        t.assert.strictEqual(r.steps[0].kind, b.S.QuestStep[row[1]]);
        t.assert.strictEqual(r.steps[0].item, 'Cake');
        t.assert.strictEqual(r.steps[0].amount, 3);
        t.assert.strictEqual(r.steps[0].open, true);
        t.assert.strictEqual(r.steps[0].end.action, row[0]);
    });
});

t.test('type 18 takes its kind from a pay action only', function () {
    var b = boot([]);
    [['unitpaid', 'UnitPaid'], ['resourcepaid', 'ResourcePaid'], ['buffpaid', 'BuffPaid'],
        ['buffapplied', 'Paid']].forEach(function (row) {
        var r = b.Q.stepsOf(quest({
            triggers: [{ triggerIdx: 0, type: 18, item_string: 'Bread', amount: 5 }],
            ends: [{ triggerIdx: 0, action_string: row[0], item_string: 'Other', min: 2 }],
            statuses: []
        }));
        t.assert.strictEqual(r.steps[0].kind, b.S.QuestStep[row[1]]);
        t.assert.strictEqual(r.steps[0].item, 'Bread');
        t.assert.strictEqual(r.steps[0].amount, 5);
    });
});

t.test('a type 45 trigger without a matching or readable end condition is Unknown', function () {
    var b = boot([]);
    [undefined, [], [{ triggerIdx: 4, action_string: 'buffapplied', item_string: 'Cake', min: 1 }],
        [null, thrower('action_string', 0)]].forEach(function (ends) {
        var r = b.Q.stepsOf(quest({
            triggers: [{ triggerIdx: 0, type: 45, name_string: 'buffapplied' }], ends: ends, statuses: []
        }));
        t.assert.strictEqual(r.steps[0].kind, b.S.QuestStep.Unknown);
        t.assert.strictEqual(r.steps[0].end, null);
    });
});

t.test('item takes the first non-empty trigger text, amount falls back to min, then null', function () {
    var r = stepsOf({
        triggers: [
            { triggerIdx: 0, type: 7, item_string: 'I', name_string: 'N', type_string: 'T', amount: 0, min: 6 },
            { triggerIdx: 1, type: 7, item_string: '', name_string: 'N', type_string: 'T', amount: 0, min: 0 },
            { triggerIdx: 2, type: 7, item_string: '', name_string: '', type_string: 'T' },
            { triggerIdx: 3, type: 7 }
        ],
        statuses: []
    });
    t.assert.strictEqual(column(r, 'item'), JSON.stringify(['I', 'N', 'T', null]));
    t.assert.strictEqual(column(r, 'amount'), JSON.stringify([6, null, null, null]));
});

t.test('a step carries the plain values of its trigger, end condition and status', function () {
    var b = boot([]);
    var r = b.Q.stepsOf(quest({
        triggers: [{ triggerIdx: 0, type: 45, condition: 2, name_string: 'n', amount: 0, min: 1,
            item_string: 'i', type_string: 'ts', target_string: 'tg' }],
        ends: [{ triggerIdx: 0, action_string: 'buffapplied', item_string: 'Cake', name_string: 'en',
            amount: 0, min: 2, type: 8, target_string: 'et', type_string: 'et1', mode_string: 'em', tier: 3 }],
        statuses: [{ status: 0, deltaStart: 5 }]
    }));
    t.assert.strictEqual(JSON.stringify(r.steps[0]), JSON.stringify({
        idx: 0, kind: b.S.QuestStep.BuffApplied, open: true, item: 'Cake', amount: 2, left: 0,
        trigger: { type: 45, condition: 2, name: 'n', amount: 0, min: 1, item: 'i', typeString: 'ts', target: 'tg' },
        end: { action: 'buffapplied', item: 'Cake', name: 'en', amount: 0, min: 2, type: 8, target: 'et',
            typeString: 'et1', modeString: 'em', tier: 3 },
        status: 0, delta: 5, total: null, remaining: null
    }));
});

// ---- completed adventures ----------------------------------------------------

function adventure(end, status) {
    var en = { triggerIdx: 0, action_string: 'completeadventurelist', item_string: '', amount: 0, min: 0 };
    Object.keys(end).forEach(function (k) { en[k] = end[k]; });
    return stepsOf({
        triggers: [{ triggerIdx: 0, type: 45, condition: 0, name_string: '', amount: 0 }],
        ends: [en], statuses: status ? [status] : []
    }).steps[0];
}

t.test('an adventure step takes its count from the end condition amount and counts up', function () {
    var kinds = boot([]).S.QuestStep;
    var s = adventure({ item_string: 'OldFriends,MoreSecludedExperiments', amount: 3 }, { status: 0, deltaStart: 1 });
    t.assert.strictEqual(s.kind, kinds.AdventureCompleted);
    t.assert.strictEqual(s.item, 'OldFriends,MoreSecludedExperiments');
    t.assert.strictEqual(s.amount, 3);
    t.assert.strictEqual(s.left, 2);
    s = adventure({ item_string: 'TheSiege', amount: 1 }, { status: 1, deltaStart: 1 });
    t.assert.strictEqual(s.left, 0);
    // min is no count here, so without an amount nothing is known.
    s = adventure({ item_string: 'TheSiege', min: 3 }, { status: 0, deltaStart: 0 });
    t.assert.strictEqual(s.amount, null);
    t.assert.strictEqual(s.left, null);
});

t.test('an adventure step without an item carries its filters, null when missing', function () {
    var s = adventure({ amount: 2, type_string: 'Mini', mode_string: 'pve', tier: 4 });
    t.assert.strictEqual(s.item, null);
    t.assert.strictEqual(JSON.stringify([s.end.typeString, s.end.modeString, s.end.tier]), '["Mini","pve",4]');
    t.assert.strictEqual(s.left, 2);
    s = adventure({ amount: 2 });
    t.assert.strictEqual(JSON.stringify([s.end.typeString, s.end.modeString, s.end.tier]), '[null,null,null]');
});

// The rule of an end condition with every filter field set, unset ones as the
// client fills them. A key set to undefined is a missing field.
function ruleOf(end) {
    var en = { type_string: '', mode_string: '', tier: -1, amount: 1 };
    Object.keys(end).forEach(function (k) { en[k] = end[k]; });
    return JSON.stringify(boot([]).Q.adventureRule(adventure(en)));
}

function ruleText(names, types, modes, level) {
    return JSON.stringify({ names: names, types: types, modes: modes, level: level });
}

t.test('adventureRule reads names, types, modes and level of the end condition', function () {
    t.assert.strictEqual(ruleOf({ item_string: 'TheSiege' }), ruleText(['TheSiege'], [], [], 0));
    t.assert.strictEqual(ruleOf({ item_string: 'OldFriends,%Woodcutter' }), ruleText(['OldFriends', '%Woodcutter'], [], [], 0));
    t.assert.strictEqual(ruleOf({ item_string: 'A, B' }), ruleText(['A', ' B'], [], [], 0));
    t.assert.strictEqual(ruleOf({}), ruleText([], [], [], 0));
    t.assert.strictEqual(ruleOf({ type_string: 'Mini,Mission', mode_string: 'pve,buff', tier: 9 }),
        ruleText([], ['Mini', 'Mission'], ['pve', 'buff'], 9));
});

t.test('adventureRule: a tier of 0 or less is no gate', function () {
    [-1, 0].forEach(function (tier) {
        t.assert.strictEqual(JSON.parse(ruleOf({ tier: tier })).level, 0, String(tier));
    });
});

t.test('adventureRule is null when a filter field was not read', function () {
    ['item_string', 'type_string', 'mode_string', 'tier'].forEach(function (key) {
        [undefined, null].forEach(function (v) {
            var end = { item_string: 'TheSiege' };
            end[key] = v;
            t.assert.strictEqual(ruleOf(end), 'null', key + ' ' + v);
        });
    });
    t.assert.strictEqual(ruleOf({ tier: NaN }), 'null');
    t.assert.strictEqual(ruleOf({ tier: '9' }), 'null');
});

t.test('adventureRule of the older trigger form has a name only', function () {
    var Q = boot([]).Q;
    function of(name) {
        return JSON.stringify(Q.adventureRule(stepsOf({
            triggers: [{ triggerIdx: 0, type: 10, condition: 14, name_string: name, amount: 1 }], statuses: []
        }).steps[0]));
    }
    t.assert.strictEqual(of('SurpriseAttack'), ruleText(['SurpriseAttack'], [], [], 0));
    t.assert.strictEqual(of(''), ruleText([], [], [], 0));
    t.assert.strictEqual(of(undefined), 'null');
});

t.test('adventureRule is null for every other step and for none', function () {
    var b = boot([]);
    t.assert.strictEqual(b.Q.adventureRule(null), null);
    t.assert.strictEqual(b.Q.adventureRule(adventure({ action_string: 'buffapplied', item_string: 'Cake' })), null);
    t.assert.strictEqual(b.Q.adventureRule(stepsOf({ triggers: [thrower('type', 0)] }).steps[0]), null);
});

t.test('other actions keep min as their count although they carry an amount', function () {
    t.assert.strictEqual(adventure({ action_string: 'buffappliedonfriend', item_string: 'X', amount: 5 }).amount, null);
});

t.test('isPayStep and isCounted answer for every kind', function () {
    var b = boot([]);
    var pays = [];
    var counts = [];
    Object.keys(b.S.QuestStep).forEach(function (k) {
        if (b.Q.isPayStep({ kind: b.S.QuestStep[k] })) pays.push(k);
        if (b.Q.isCounted({ kind: b.S.QuestStep[k] })) counts.push(k);
    });
    t.assert.strictEqual(pays.sort().join(','), 'BuffPaid,Paid,ResourcePaid,UnitPaid');
    t.assert.strictEqual(counts.sort().join(','), 'AdventureCompleted,BuffApplied,BuffProduced,ResourceProduced,SpecialistTask,UnitProduced');
});

// ---- left --------------------------------------------------------------------

[
    ['ResourceProduced', 2, 15, null, 7],
    ['BuffProduced', 45, 0, 'buffproduced', 7],
    ['BuffApplied', 45, 0, 'buffapplied', 7],
    ['UnitProduced', 7, 15, null, 7],
    ['AdventureCompleted', 10, 14, null, 7],
    ['BuffOwned', 45, 0, 'buffowned', 10],
    ['ResourceOwned', 45, 0, 'resource', 10],
    ['BuildingOwned', 1, 3, null, 10],
    ['Paid', 18, 0, null, 10],
    ['ResourcePaid', 18, 0, 'resourcepaid', 10],
    ['UnitPaid', 18, 0, 'unitpaid', 10],
    ['BuffPaid', 18, 0, 'buffpaid', 10],
    ['ClickObject', 1, 9, null, null],
    ['ResourceGathered', 2, 14, null, null],
    ['GoodsBought', 2, 17, null, null],
    ['GoodsSold', 2, 18, null, null],
    ['UnitOwned', 7, 3, null, null],
    ['ItemsProduced', 45, 0, 'produceditemlist', null],
    ['FriendBuffed', 16, 0, null, null],
    ['SpecialistTask', 45, 0, 'specialisttaskfinished', 7],
    ['SpecialistTask', 34, 29, null, 7],
    ['BuildingDestroyed', 45, 0, 'buildingdestroyed', null],
    ['SubQuest', 45, 0, 'questcomplete', null],
    ['Unknown', 99, 0, null, null]
].forEach(function (row) {
    t.test('left of a ' + row[0] + ' step, type ' + row[1], function () {
        var counted = row[4] === 7;
        function of(statuses, amount) {
            var b = boot([]);
            var s = b.Q.stepsOf(quest({
                triggers: [{ triggerIdx: 0, type: row[1], condition: row[2], name_string: 'T', amount: amount }],
                ends: row[3] ? [{ triggerIdx: 0, action_string: row[3], item_string: 'T', amount: amount, min: amount }] : [],
                statuses: statuses
            })).steps[0];
            t.assert.strictEqual(s.kind, b.S.QuestStep[row[0]]);
            return s.left;
        }
        t.assert.strictEqual(of([{ status: 0, deltaStart: 3 }], 10), row[4]);
        t.assert.strictEqual(of([{ status: 0, deltaStart: 12 }], 10), counted ? 0 : row[4]);
        t.assert.strictEqual(of([], 10), row[4] === null ? null : 10);
        t.assert.strictEqual(of([{ status: 0 }], 10), counted ? null : row[4]);
        t.assert.strictEqual(of([{ status: 1, deltaStart: 0 }], 10), 0);
        t.assert.strictEqual(of(null, 10), null);
        t.assert.strictEqual(of([{ status: 0, deltaStart: 0 }], 0), null);
    });
});

// A produceditemlist step as [kind, item, amount, left], in the shape the game has it.
// units: the catalogue, or null for a client whose units cannot be read.
function itemList(b, units, item, status) {
    if (units) A.install(b.H, { free: {}, units: units });
    var s = b.Q.stepsOf(quest({
        triggers: [{ triggerIdx: 0, type: 45, condition: 0, name_string: '', amount: 0 }],
        ends: [{ triggerIdx: 0, action_string: 'produceditemlist', item_string: item, name_string: '', amount: 200, min: 0,
            target_string: '', type_string: '', mode_string: '', tier: -1 }],
        statuses: [status]
    })).steps[0];
    return [s.kind, s.item, s.amount, s.left];
}

t.test('a list of items to make that names one unit asks to train it, with the number in amount', function () {
    var b = boot([]);
    var K = b.S.QuestStep;
    var units = A.unitCatalogue(['Swordsman'], ['Recruit', 'Bowman']);
    t.assert.deepStrictEqual(itemList(b, units, 'Recruit', { status: 0, deltaStart: 0 }), [K.UnitProduced, 'Recruit', 200, 200]);
    t.assert.deepStrictEqual(itemList(b, units, 'Swordsman', { status: 0, deltaStart: 75 }), [K.UnitProduced, 'Swordsman', 200, 125]);
    t.assert.deepStrictEqual(itemList(b, units, 'Recruit', { status: 1, deltaStart: 200 }), [K.UnitProduced, 'Recruit', 200, 0]);
    t.assert.deepStrictEqual(itemList(b, units, 'Recruit', { status: 0 }), [K.UnitProduced, 'Recruit', 200, null]);
});

t.test('any other list of items to make stays one, with nothing known to be left', function () {
    var b = boot([]);
    var units = A.unitCatalogue([], ['Recruit', 'Bowman']);
    ['Recruit,Bowman', 'Recruit,', 'Cake', 'AddResource_A,AddResource_B'].forEach(function (item) {
        t.assert.deepStrictEqual(itemList(b, units, item, { status: 0, deltaStart: 50 }),
            [b.S.QuestStep.ItemsProduced, item, 200, null], item);
    });
});

t.test('a unit whose definition cannot be read is no unit step, until it can be read again', function () {
    var b = boot([]);
    var units = A.unitCatalogue([], ['Recruit']);
    var read = units.GetUnitBaseForType;
    units.GetUnitBaseForType = function () { throw new Error('not now'); };
    t.assert.deepStrictEqual(itemList(b, units, 'Recruit', { status: 0, deltaStart: 0 }),
        [b.S.QuestStep.ItemsProduced, 'Recruit', 200, null]);
    units.GetUnitBaseForType = read;
    t.assert.deepStrictEqual(itemList(b, units, 'Recruit', { status: 0, deltaStart: 0 }),
        [b.S.QuestStep.UnitProduced, 'Recruit', 200, 200]);
});

// A specialist step as [step, tasksLeft, countsTasks], as an end condition or a trigger.
function specialist(isEnd, amount, status) {
    var b = boot([]);
    var s = b.Q.stepsOf(quest({
        triggers: [isEnd ? { triggerIdx: 0, type: 45, condition: 0, name_string: '', amount: 0 } :
            { triggerIdx: 0, type: 34, condition: 29, name_string: 'FindTreasureShort', amount: amount }],
        ends: isEnd ? [{ triggerIdx: 0, action_string: 'specialisttaskfinished', item_string: 'FindTreasureShort',
            amount: amount, min: 0 }] : [],
        statuses: [status]
    })).steps[0];
    t.assert.strictEqual(s.kind, b.S.QuestStep.SpecialistTask);
    t.assert.strictEqual(s.item, 'FindTreasureShort');
    return [s.amount, s.left, b.Q.tasksLeft(s), b.Q.countsTasks(s)];
}

t.test('a specialist end condition counts tasks, with the number in amount', function () {
    t.assert.deepStrictEqual(specialist(true, 5, { status: 0, deltaStart: 2 }), [5, 3, 3, true]);
    t.assert.deepStrictEqual(specialist(true, 5, { status: 1, deltaStart: 5 }), [5, 0, 0, true]);
    t.assert.deepStrictEqual(specialist(true, 0, { status: 0, deltaStart: 0 }), [null, null, null, true]);
    t.assert.deepStrictEqual(specialist(true, 5, { status: 0 }), [5, null, null, true]);
});

t.test('a specialist trigger does not count tasks, so one at a time is needed', function () {
    t.assert.deepStrictEqual(specialist(false, 500, { status: 0, deltaStart: 60 }), [500, 440, 1, false]);
    t.assert.deepStrictEqual(specialist(false, 100, { status: 1, deltaStart: 750 }), [100, 0, 0, false]);
    t.assert.deepStrictEqual(specialist(false, 100, { status: 0 }), [100, null, null, false]);
});

t.test('tasksLeft is null for every other step', function () {
    var b = boot([]);
    t.assert.strictEqual(b.Q.tasksLeft({ kind: b.S.QuestStep.BuffApplied, left: 3 }), null);
    t.assert.strictEqual(b.Q.countsTasks({ kind: b.S.QuestStep.BuffApplied, trigger: { type: 45 } }), false);
});

// The one open step that asks to have 200 Recruits, as trigger or end condition.
function haveUnits(b, isEnd) {
    return b.Q.stepsOf(quest({
        triggers: [isEnd ? { triggerIdx: 0, type: 45 } :
            { triggerIdx: 0, type: 7, condition: 3, name_string: 'Recruit', amount: 200 }],
        ends: isEnd ? [{ triggerIdx: 0, action_string: 'unitowned', item_string: 'Recruit', min: 200 }] : [],
        statuses: [{ status: 0, deltaStart: 0 }]
    })).steps[0];
}

t.test('left of a trigger that asks to have units is the game\'s own count', function () {
    [[150, 150], [200, 200], [0, 0], [-3986, 0], [201, null], [NaN, null], [undefined, null], ['3', null]].forEach(function (c) {
        var b = boot([], { GetRemainingValuesForQuestTrigger: function () { return c[0]; } });
        t.assert.strictEqual(haveUnits(b).left, c[1], String(c[0]));
    });
    var b = boot([], { GetRemainingValuesForQuestTrigger: function () { throw new Error('x'); } });
    t.assert.strictEqual(haveUnits(b).left, null);
    t.assert.strictEqual(haveUnits(boot([])).left, null);
});

t.test('left of an end condition that asks to have units counts the troops at home', function () {
    var b = boot([], { GetRemainingValuesForQuestTrigger: function () { return 5; } });
    var inv = { ok: true, total: { Recruit: 60 }, free: { Recruit: 10 } };
    b.S.core.army.inventory = function () { return inv; };
    t.assert.strictEqual(haveUnits(b, true).left, 140);
    inv.total.Recruit = 900;
    t.assert.strictEqual(haveUnits(b, true).left, 0);
    inv.total = {};
    t.assert.strictEqual(haveUnits(b, true).left, 200);
    inv.ok = false;
    t.assert.strictEqual(haveUnits(b, true).left, null);
});

// ---- open --------------------------------------------------------------------

t.test('open follows the status by triggerIdx and a missing entry counts as open', function () {
    var r = stepsOf({
        triggers: [{ triggerIdx: 1, type: 7 }, { triggerIdx: 0, type: 7 }, { triggerIdx: 5, type: 7 }],
        statuses: [{ status: 1, deltaStart: 1 }, { status: 0, deltaStart: 2 }]
    });
    t.assert.strictEqual(column(r, 'open'), JSON.stringify([true, false, true]));
    t.assert.strictEqual(column(r, 'delta'), JSON.stringify([2, 1, null]));
});

t.test('open is null when the finished vector, a status or the index is unreadable', function () {
    var trig = [{ triggerIdx: 0, type: 7 }];
    t.assert.strictEqual(stepsOf({ triggers: trig }).steps[0].open, null);
    t.assert.strictEqual(stepsOf({ triggers: trig, statuses: null }).steps[0].open, null);
    t.assert.strictEqual(stepsOf({ triggers: trig, statuses: [{}] }).steps[0].open, null);
    t.assert.strictEqual(stepsOf({ triggers: trig, statuses: [thrower('status')] }).steps[0].open, null);
    t.assert.strictEqual(stepsOf({ triggers: [{ type: 7 }], statuses: [] }).steps[0].open, null);
    var q = quest({ triggers: trig });
    Object.defineProperty(q, 'mQuestTriggersFinished_vector', { get: function () { throw new Error('x'); } });
    var r = boot([]).Q.stepsOf(q);
    t.assert.strictEqual(r.steps[0].open, null);
    t.assert.strictEqual(r.problem, null);
});

// ---- unreadable quests ---------------------------------------------------------

t.test('a missing definition or trigger vector is a problem, an empty vector is not', function () {
    var r = stepsOf({ noDef: true });
    t.assert.ok(r.problem);
    t.assert.strictEqual(r.steps.length, 0);
    r = stepsOf({ triggers: undefined });
    t.assert.ok(r.problem);
    t.assert.strictEqual(r.steps.length, 0);
    t.assert.ok(boot([]).Q.stepsOf(null).problem);
    var bad = {};
    Object.defineProperty(bad, 'questTriggers_vector', { get: function () { throw new Error('x'); } });
    t.assert.ok(boot([]).Q.stepsOf({ mQuestDefinition: bad }).problem);
    r = stepsOf({ triggers: [], statuses: [] });
    t.assert.strictEqual(r.problem, null);
    t.assert.strictEqual(r.steps.length, 0);
});

t.test('a throwing or empty trigger gives an Unknown step and keeps the others', function () {
    var b = boot([]);
    var r = b.Q.stepsOf(quest({
        triggers: [thrower('type', 0), null, { triggerIdx: 2, type: 7, condition: 3, name_string: 'Bowman', amount: 1 }],
        statuses: []
    }));
    t.assert.strictEqual(r.problem, null);
    t.assert.strictEqual(r.steps.length, 3);
    t.assert.strictEqual(r.steps[0].kind, b.S.QuestStep.Unknown);
    t.assert.strictEqual(r.steps[0].open, null);
    t.assert.strictEqual(r.steps[1].kind, b.S.QuestStep.Unknown);
    t.assert.strictEqual(r.steps[1].open, null);
    t.assert.strictEqual(r.steps[2].kind, b.S.QuestStep.UnitOwned);
});

// ---- host counts ---------------------------------------------------------------

t.test('host counts are read only on request, each on its own', function () {
    var calls = [];
    var b = boot([], {
        GetTotalValuesForQuestTrigger: function (player, q, idx) {
            calls.push([player, q, idx, this]);
            return 4;
        },
        GetRemainingValuesForQuestTrigger: function () { throw new Error('x'); }
    });
    var q = quest({ triggers: [{ triggerIdx: 2, type: 7 }], statuses: [] });
    var s = b.Q.stepsOf(q).steps[0];
    t.assert.strictEqual(calls.length, 0);
    t.assert.strictEqual(s.total, null);
    t.assert.strictEqual(s.remaining, null);
    s = b.Q.stepsOf(q, { host: true }).steps[0];
    t.assert.strictEqual(s.total, 4);
    t.assert.strictEqual(s.remaining, 'threw');
    t.assert.strictEqual(calls.length, 1);
    t.assert.ok(calls[0][0] === b.H.host.game.player);
    t.assert.ok(calls[0][1] === q);
    t.assert.strictEqual(calls[0][2], 2);
    t.assert.ok(calls[0][3] === b.H.host.game.quests);
    delete b.H.host.game.quests.GetTotalValuesForQuestTrigger;
    t.assert.strictEqual(b.Q.stepsOf(q, { host: true }).steps[0].total, 'absent');
});

// ---- state ---------------------------------------------------------------------

t.test('state of a running quest carries its entry and steps', function () {
    var b = boot([
        quest({ key: 'x', name: 'Other', triggers: [] }),
        quest({ key: 'a', name: 'Wedding', triggers: [{ triggerIdx: 0, type: 7 }], statuses: [{ status: 0 }] })
    ]);
    var s = b.Q.state('Wedding');
    t.assert.strictEqual(s.present, true);
    t.assert.strictEqual(s.key, 'a');
    t.assert.strictEqual(s.name, 'Wedding');
    t.assert.strictEqual(s.mode, 3);
    t.assert.strictEqual(s.running, true);
    t.assert.strictEqual(s.unread, false);
    t.assert.strictEqual(s.finished, false);
    t.assert.strictEqual(s.last, false);
    t.assert.strictEqual(s.steps.length, 1);
    t.assert.strictEqual(s.problem, null);
});

t.test('a mode 2 quest is unread and not running although IsRunning is true', function () {
    var s = boot([quest({ name: 'Wedding', mode: 2, triggers: [] })]).Q.state('Wedding');
    t.assert.strictEqual(s.unread, true);
    t.assert.strictEqual(s.running, false);
});

t.test('a finished quest is finished and not running', function () {
    var s = boot([quest({ name: 'Wedding', finished: true, triggers: [] })]).Q.state('Wedding');
    t.assert.strictEqual(s.finished, true);
    t.assert.strictEqual(s.running, false);
});

t.test('state tells absent from unknown', function () {
    var s = boot([quest({ name: 'Other', triggers: [] })]).Q.state('Wedding');
    t.assert.strictEqual(s.present, false);
    t.assert.strictEqual(s.steps, null);
    t.assert.strictEqual(s.problem, null);
    // A lost entry may be the one asked for.
    s = boot([null, quest({ name: 'Other', triggers: [] })]).Q.state('Wedding');
    t.assert.strictEqual(s.present, null);
    t.assert.strictEqual(s.steps, null);
    t.assert.ok(s.problem);
});

t.test('state names the problem when only the client lookup knows the quest', function () {
    var b = boot([], { getQuest: function (n) { return n === 'Wedding' ? {} : null; } });
    var s = b.Q.state('Wedding');
    t.assert.strictEqual(s.present, true);
    t.assert.strictEqual(s.key, null);
    t.assert.strictEqual(s.running, null);
    t.assert.strictEqual(s.finished, null);
    t.assert.strictEqual(s.steps, null);
    t.assert.ok(s.problem);
});

t.test('state passes on an unreadable definition and a throwing activity read', function () {
    var s = boot([quest({ name: 'Wedding', noDef: true })]).Q.state('Wedding');
    t.assert.strictEqual(s.present, true);
    t.assert.strictEqual(s.running, true);
    t.assert.strictEqual(s.steps.length, 0);
    t.assert.ok(s.problem);
    var q = quest({ name: 'Wedding', triggers: [] });
    q.IsQuestActive = function () { throw new Error('x'); };
    s = boot([q]).Q.state('Wedding');
    t.assert.strictEqual(s.present, true);
    t.assert.strictEqual(s.running, null);
    t.assert.ok(s.problem);
});
