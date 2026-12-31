'use strict';

// The quest JSON dump: the document's shape, what a failing host leaves in it,
// and that dumping sends and queues nothing.

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var hostStubs = require('../stubs/host');

var assert = t.assert;

var MANAGER = 'converted.bluebyte.tso.quests.logic::QuestManagerStatic';

function thrower() { throw new Error('boom'); }

function quest(name) {
    return {
        GetUniqueId:         function () { return hostStubs.uid(name); },
        getQuestName_string: function () { return name; },
        isFinished:          function () { return false; },
        IsActive:            function () { return true; },
        IsQuestActive:       function () { return true; },
        IsRunning:           function () { return true; },
        mQuestMode:          3,
        mQuestDefinition:    {
            specialType_string: '',
            questTriggers_vector: [{ triggerIdx: 0, type: 45, condition: 0, amount: 0 }],
            endConditions_vector: [{ triggerIdx: 0, action_string: 'buffapplied', item_string: 'Cake', min: 2 }]
        },
        mQuestTriggersFinished_vector: [{ status: 0, deltaStart: 1 }]
    };
}

function def(targets) {
    return {
        GetBuffType:                 function () { return 3; },
        GetTargetDescription_string: function () { return targets; },
        GetTargetGroup_string:       function () { return ''; }
    };
}

// opts: quests, container (the manager class member; absent when not given).
function setup(opts) {
    var fs = airfs.make();
    var H = harness.boot({ host: { air: fs.air } });
    H.installZone(H.zone.zone().building(H.zone.building({ name: 'Bakery', grid: 4 })));
    H.host.game.quests = {
        GetQuestPool: function () {
            return { GetQuest_vector: function () { return opts.quests || []; } };
        },
        GetTotalValuesForQuestTrigger:     function () { return 5; },
        GetRemainingValuesForQuestTrigger: thrower
    };
    var global = {
        map_BuffName_BuffDefinition: { QuestStart_Wedding: def('Bakery,Mill'), Cake: def('Bakery') },
        timedProductions_vector: {}
    };
    H.host.game.def = function (name) {
        if (name === 'global') return global;
        if (name === MANAGER) return opts.container ? { mQuestContainer_map: opts.container } : null;
        return null;
    };
    var sent = [];
    H.host.game.gi.SendServerAction = function () { sent.push('action'); };
    H.host.game.gi.mClientMessages.SendMessagetoServer = function () { sent.push('message'); };
    return { H: H, fs: fs, sent: sent, D: H.Steward.modules.diagnostics };
}

function written(s) {
    var files = Object.keys(s.fs.disk).filter(function (k) {
        return /\/steward\/dumps\/quests-[A-Za-z0-9_-]+-\d+\.json$/.test(k);
    });
    assert.strictEqual(files.length, 1);
    return JSON.parse(s.fs.disk[files[0]]);
}

t.test('dump writes pool, definitions, start items and quest items', function () {
    var s = setup({
        quests: [quest('BuffQuestWedding')],
        container: {
            BuffQuestWedding: { mQuestDefinition: quest('x').mQuestDefinition },
            BuffQuestOdd: {},
            DailyQuest: {}
        }
    });
    s.D.quests.dump();
    var doc = written(s);
    assert.deepStrictEqual(Object.keys(doc),
        ['zoneId', 'home', 'pool', 'definitions', 'startItems', 'questItems', 'workyards']);
    var q = doc.pool[0];
    assert.strictEqual(q.name, 'BuffQuestWedding');
    assert.strictEqual(q.mode, 3);
    assert.strictEqual(q.IsRunning, true);
    assert.strictEqual(q.isFinished, false);
    assert.strictEqual(q.steps[0].total, 5);
    assert.strictEqual(q.steps[0].remaining, 'threw');
    assert.strictEqual(q.steps[0].end.item, 'Cake');
    assert.strictEqual(doc.definitions.count, 3);
    assert.strictEqual(doc.definitions.quests.length, 2);
    assert.strictEqual(doc.definitions.quests[0].steps[0].amount, 2);
    assert.strictEqual(doc.definitions.quests[1].problem, 'entry is not a definition');
    assert.strictEqual(doc.startItems.length, 1);
    assert.strictEqual(doc.startItems[0].name, 'QuestStart_Wedding');
    assert.strictEqual(doc.startItems[0].buffType, 3);
    assert.deepStrictEqual(doc.startItems[0].targets, ['Bakery', 'Mill']);
    assert.ok(Array.isArray(doc.questItems));
    assert.strictEqual(s.H.queued().length, 0);
    assert.strictEqual(s.sent.length, 0);
});

t.test('quest items come from the timed definitions that require a quest', function () {
    var s = setup({});
    var global = s.H.host.game.def('global');
    global.timedProductions_vector[5] = [
        { name_string: 'Cake', requiresQuest: 'BuffQuestWedding' },
        { name_string: 'Plank', requiresQuest: '' }
    ];
    s.H.Steward.core.production.queueTypes = function () { return [{ type: 5 }]; };
    var items = s.D.quests.record().questItems;
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].name, 'Cake');
    assert.strictEqual(items[0].requiresQuest, 'BuffQuestWedding');
    assert.strictEqual(items[0].buffType, 3);
    assert.strictEqual(items[0].buildings, 1);
    assert.strictEqual(items[0].type, 5, 'the list it stands in');
    assert.strictEqual(items[0].queue, null, 'not offered by the game');
    s.H.Steward.core.production.queueIdFor = function () { return 1; };
    items = s.D.quests.record().questItems;
    assert.strictEqual(items[0].queue, 1);
    assert.strictEqual(items[0].profile.type, 1);
    assert.strictEqual(s.H.queued().length, 0);
});

t.test('a throwing quest leaves the others and the container may be missing', function () {
    var bad = quest('BuffQuestBad');
    bad.getQuestName_string = thrower;
    Object.defineProperty(bad, 'mQuestDefinition', { get: thrower });
    var s = setup({ quests: [bad, {}, quest('BuffQuestGood')] });
    s.D.quests.dump();
    var doc = written(s);
    assert.strictEqual(doc.pool.length, 3);
    assert.ok(doc.pool[0].name.error);
    assert.strictEqual(doc.pool[0].problem, 'quest definition missing');
    assert.ok(doc.pool[1].skipped);
    assert.strictEqual(doc.pool[2].name, 'BuffQuestGood');
    assert.strictEqual(doc.definitions, 'absent');
    assert.strictEqual(s.H.queued().length, 0);
});

t.test('the log quest dump also writes the JSON document', function () {
    var s = setup({ quests: [quest('BuffQuestWedding')] });
    s.D.army.dumpQuests();
    assert.strictEqual(written(s).pool.length, 1);
    assert.strictEqual(s.H.queued().length, 0);
});

t.test('workyards gives the raw flags and the verdict, and null away from home', function () {
    var s = setup({});
    function workyard(name, grid, flags) {
        var b = s.H.zone.building({ name: name, grid: grid });
        b.GetGOContainer = function () { return { ui: 'workyard' }; };
        for (var k in flags) b[k] = flags[k];
        return b;
    }
    s.H.installZone(s.H.zone.zone()
        .building(workyard('Farm', 5, { IsBuffable: function () { return false; } }))
        .building(workyard('Mason', 6, { IsProductionLevelTooLow: thrower }))
        .building(s.H.zone.building({ name: 'Bakery', grid: 4 })));
    var list = s.D.quests.record().workyards;
    assert.strictEqual(list.map(function (w) { return w.name; }).join(), 'Farm,Mason');
    assert.strictEqual(list[0].grid, 5);
    assert.strictEqual(list[0].flags.buffable.present, true);
    assert.strictEqual(list[0].flags.buffable.value, false);
    assert.strictEqual(list[0].takesWorkyardBuff, false);
    assert.strictEqual(list[1].flags.levelTooLow.present, true);
    assert.strictEqual(list[1].flags.levelTooLow.value, null);
    assert.strictEqual(list[1].takesWorkyardBuff, null);
    s.H.Steward.core.zone.isHome = function () { return false; };
    assert.strictEqual(s.D.quests.record().workyards, null);
    assert.strictEqual(s.H.queued().length, 0);
});
