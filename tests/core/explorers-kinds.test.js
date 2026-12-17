'use strict';

// Per-kind allowed searches: the settings row reader, the normaliser, the
// hint table, the shared pick (chooseTask) and the send-time check.

var t = require('../runner');
var harness = require('../harness');

var TREASURE_END = 1794819600000;
var SHOP_END     = 1795381200000;

// Subtask durations in ms. With HW values [2.6, 3.9, 6.5, 11.8, 15.6] and
// time bonus 100 the items/hour are 1.3, 1.95, 1.625, ... so Medium wins.
var SUBTASKS = [
    { subTaskID: 0, duration:  7200000, taskType_string: 'Short' },
    { subTaskID: 1, duration:  7200000, taskType_string: 'Medium' },
    { subTaskID: 2, duration: 14400000, taskType_string: 'Long' },
    { subTaskID: 3, duration: 28800000, taskType_string: 'EvenLonger' },
    { subTaskID: 4, duration:  1000,    taskType_string: 'Erudite' },
    { subTaskID: 5, duration:  1000,    taskType_string: 'Bean' },
    { subTaskID: 6, duration: 57600000, taskType_string: 'Prolonged' }
];

var KIND = 77;

// Arrays built inside the harness context have another prototype, so compare
// their contents.
function same(actual, expected) {
    t.assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected));
}

// opts.event: a treasure event is live. opts.level: player level (default 60).
function boot(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var cls = H.specs.kindClass({ 77: 'Dorina', 78: 'Other' }, 1);
    var em = H.host.game.gi.mEventManager;
    var names = opts.event ? ['HW2017plus_Content', 'HW2017plus_Shop'] : [];
    em.GetActiveEventNames = function () { return names; };
    em.GetEventStopDate = function (n) {
        if (n === 'HW2017plus_Content') return TREASURE_END;
        if (n === 'HW2017plus_Shop') return SHOP_END;
        return null;
    };
    H.host.game.def = function (name) {
        if (name === 'Specialists::cSpecialist') return cls;
        if (name === 'global') {
            return { specialistTaskDefinitions_vector: [null, { subtasks_vector: SUBTASKS }] };
        }
        return null;
    };
    if (typeof opts.level === 'number') {
        H.host.game.player = { GetPlayerLevel: function () { return opts.level; } };
    }
    return H;
}

function setKinds(H, kinds) {
    H.settings.write('explorers', { kinds: kinds });
}

function kinded(H, kind, extra) {
    var o = extra || {};
    o.kind = kind;
    return H.specs.explorer(o);
}

t.test('normalizeKindTasks drops unknown and duplicates and sorts by core order', function () {
    var H = boot();
    var S = H.Steward;
    var c = S.core.specialists;
    var T = S.ExplorerTask;
    same(
        c.normalizeKindTasks([T.Prolonged, 'Nope', T.Long, T.Prolonged, T.Short, 7, null]),
        [T.Short, T.Long, T.Prolonged]);
    same(c.normalizeKindTasks('x'), []);
    same(c.normalizeKindTasks(null), []);
    same(c.normalizeKindTasks({ length: 1, 0: T.Short }), []);
});

t.test('kindSetting is null when absent, for an explicit auto and for a bad kind', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    t.assert.strictEqual(c.kindSetting(KIND), null);
    setKinds(H, { '77': { tasks: [], events: true } });
    t.assert.strictEqual(c.kindSetting(KIND), null);
    t.assert.strictEqual(c.kindSetting(null), null);
    t.assert.strictEqual(c.kindSetting('77'), null);
});

t.test('kindSetting reads a stored row as a user source and ignores stale keys', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, {
        '77': { tasks: [T.Prolonged, T.Long, 'Gone'], events: true },
        '99': { tasks: [T.Short], events: false }
    });
    var row = c.kindSetting(KIND);
    t.assert.strictEqual(row.source, 'user');
    same(row.tasks, [T.Long, T.Prolonged]);
    t.assert.strictEqual(row.events, true);
    // A row whose tasks are all stale values is an empty set, so plain routing.
    setKinds(H, { '77': { tasks: ['Gone'], events: true } });
    t.assert.strictEqual(c.kindSetting(KIND), null);
    // A stored row without an array of tasks is not a row.
    setKinds(H, { '77': 'junk' });
    t.assert.strictEqual(c.kindSetting(KIND), null);
});

t.test('kindSettingFrom reads the given map, not the saved settings', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, { '77': { tasks: [T.Short], events: false } });
    var row = c.kindSettingFrom({ '77': { tasks: [T.Prolonged, T.Long], events: true } }, KIND);
    t.assert.strictEqual(row.source, 'user');
    same(row.tasks, [T.Long, T.Prolonged]);
    t.assert.strictEqual(row.events, true);
    t.assert.strictEqual(c.kindSettingFrom({}, KIND), null);
    same(c.kindSetting(KIND).tasks, [T.Short]);
});

t.test('kindSettingFrom handles bad input like kindSetting', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    t.assert.strictEqual(c.kindSettingFrom(null, KIND), null);
    t.assert.strictEqual(c.kindSettingFrom('junk', KIND), null);
    t.assert.strictEqual(c.kindSettingFrom({ '77': 'junk' }, KIND), null);
    t.assert.strictEqual(c.kindSettingFrom({ '77': { tasks: [] } }, KIND), null);
    var good = { '77': { tasks: [T.Long], events: true } };
    t.assert.strictEqual(c.kindSettingFrom(good, '77'), null);
    t.assert.strictEqual(c.kindSettingFrom(good, null), null);
});

t.test('kindSettingFrom falls back to a hint and an explicit auto silences it', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    c.KIND_HINTS.push({ kind: 77, tasks: [T.Long], events: true, note: 'x' });
    var row = c.kindSettingFrom({}, KIND);
    t.assert.strictEqual(row.source, 'hint');
    t.assert.strictEqual(row.note, 'x');
    t.assert.strictEqual(c.kindSettingFrom({ '77': { tasks: [], events: false } }, KIND), null);
});

t.test('chooseTask with a single allowed task sends that task', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, { '77': { tasks: [T.Medium], events: false } });
    var r = c.chooseTask(kinded(H, KIND));
    t.assert.strictEqual(r.task, T.Medium);
    t.assert.strictEqual(r.restricted, true);
    t.assert.strictEqual(r.idle, false);
    t.assert.strictEqual(r.source, 'user');
});

t.test('chooseTask leaves other kinds and an absent key on the plain routing', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, { '77': { tasks: [T.Medium], events: false } });
    var other = kinded(H, 78);
    var r = c.chooseTask(other);
    t.assert.strictEqual(r.restricted, false);
    t.assert.strictEqual(r.task, c.pickTask(other));
    var absent = kinded(H, 90);
    t.assert.strictEqual(c.chooseTask(absent).task, c.pickTask(absent));
    t.assert.strictEqual(c.chooseTask(absent).restricted, false);
});

t.test('chooseTask off-event keeps the pickTask result when it is in the set', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var spec = kinded(H, KIND);
    t.assert.strictEqual(c.pickTask(spec), T.Prolonged);
    setKinds(H, { '77': { tasks: [T.Short, T.Prolonged], events: false } });
    t.assert.strictEqual(c.chooseTask(spec).task, T.Prolonged);
});

t.test('chooseTask off-event takes the longest of the family when pickTask is not in the set', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var spec = kinded(H, KIND);
    setKinds(H, { '77': { tasks: [T.Medium, T.Long, T.AdventureZoneShort], events: false } });
    t.assert.strictEqual(c.chooseTask(spec).task, T.Long);
    // No treasure task in the set: the longest entry overall.
    setKinds(H, { '77': { tasks: [T.AdventureZoneShort, T.AdventureZoneLong], events: false } });
    t.assert.strictEqual(c.chooseTask(spec).task, T.AdventureZoneLong);
});

t.test('chooseTask in the event phase picks the best rate inside the set', function () {
    var H = boot({ event: true });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var spec = kinded(H, KIND);
    // Unrestricted best is Medium (1.95 items/h).
    t.assert.strictEqual(c.pickTask(spec), T.Medium);
    // Long (1.625/h) beats Prolonged and EvenLonger inside this set.
    setKinds(H, { '77': { tasks: [T.Long, T.EvenLonger, T.Prolonged], events: true } });
    var r = c.chooseTask(spec);
    t.assert.strictEqual(r.task, T.Long);
    t.assert.strictEqual(r.restricted, true);
});

t.test('chooseTask with events off routes as today during an event and binds off-event', function () {
    var H = boot({ event: true });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var spec = kinded(H, KIND);
    setKinds(H, { '77': { tasks: [T.Long], events: false } });
    var r = c.chooseTask(spec);
    t.assert.strictEqual(r.restricted, false);
    t.assert.strictEqual(r.task, T.Medium);
    var H2 = boot();
    var c2 = H2.Steward.core.specialists;
    setKinds(H2, { '77': { tasks: [H2.Steward.ExplorerTask.Long], events: false } });
    var r2 = c2.chooseTask(kinded(H2, KIND));
    t.assert.strictEqual(r2.restricted, true);
    t.assert.strictEqual(r2.task, H2.Steward.ExplorerTask.Long);
});

t.test('chooseTask idles when the set holds nothing the player level can run', function () {
    var H = boot({ level: 30 });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, { '77': { tasks: [T.EvenLonger, T.Prolonged], events: true } });
    var spec = kinded(H, KIND);
    var r = c.chooseTask(spec);
    t.assert.strictEqual(r.idle, true);
    t.assert.strictEqual(r.task, null);
    t.assert.strictEqual(r.why, 'none');
    same(r.set, [T.EvenLonger, T.Prolonged]);
    same(r.tasks, []);
    t.assert.strictEqual(c.taskAllowed(spec, T.Short), false);
});

t.test('an Erudite task in the set applies only to an explorer with the skill', function () {
    var H = boot();
    var S = H.Steward;
    var T = S.ExplorerTask;
    var c = S.core.specialists;
    setKinds(H, { '77': { tasks: [T.Long, T.TravellingErudite], events: false } });
    var plain = kinded(H, KIND);
    same(c.restrictionFor(plain).tasks, [T.Long]);
    var skilled = kinded(H, KIND);
    var skill = { getId: function () { return S.ExplorerSkill.TravellingErudite; }, getLevel: function () { return 1; } };
    skilled.getSkillTree = function () { return { getItems_vector: function () { return [skill]; } }; };
    same(c.restrictionFor(skilled).tasks, [T.Long, T.TravellingErudite]);
    t.assert.strictEqual(c.chooseTask(skilled).task, T.TravellingErudite);
    t.assert.strictEqual(c.chooseTask(plain).task, T.Long);
});

t.test('the shipped hint table matches only the Dorina kind', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    var kinds = [KIND, 78, 1, 2, 3, 0];
    for (var i = 0; i < kinds.length; i++) {
        t.assert.strictEqual(c.kindHint(kinds[i]), null, 'kind ' + kinds[i]);
    }
    t.assert.strictEqual(c.kindHint(null), null);
    t.assert.strictEqual(c.kindSetting(KIND), null);
});

t.test('the shipped Dorina hint gives Long, EvenLonger and Prolonged for kind 100', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    t.assert.strictEqual(c.KIND_HINTS[0].kind, 100);
    var hint = c.kindHint(100);
    t.assert.ok(hint, 'the shipped hint matches kind 100');
    t.assert.ok(hint.note && hint.note.length > 0, 'the hint carries a note');
    var row = c.kindSetting(100);
    t.assert.ok(row, 'kind 100 has a setting');
    t.assert.strictEqual(row.source, 'hint');
    same(row.tasks, [T.Long, T.EvenLonger, T.Prolonged]);
    t.assert.strictEqual(row.events, true);
});

t.test('an explicit auto silences the shipped Dorina hint', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    setKinds(H, { '100': { tasks: [] } });
    t.assert.strictEqual(c.kindSetting(100), null);
});

t.test('a pushed hint is the default for its kind, auto silences it, a stored set wins', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    c.KIND_HINTS.push({ kind: 77, tasks: [T.Long], events: true, note: 'x' });
    var row = c.kindSetting(KIND);
    t.assert.strictEqual(row.source, 'hint');
    same(row.tasks, [T.Long]);
    t.assert.strictEqual(row.events, true);
    t.assert.strictEqual(row.note, 'x');
    var r = c.chooseTask(kinded(H, KIND));
    t.assert.strictEqual(r.task, T.Long);
    t.assert.strictEqual(r.source, 'hint');

    setKinds(H, { '77': { tasks: [], events: false } });
    t.assert.strictEqual(c.kindSetting(KIND), null);
    t.assert.strictEqual(c.chooseTask(kinded(H, KIND)).restricted, false);

    setKinds(H, { '77': { tasks: [T.Medium], events: false } });
    var user = c.kindSetting(KIND);
    t.assert.strictEqual(user.source, 'user');
    same(user.tasks, [T.Medium]);
});

t.test('taskAllowed is true without a restriction and checks the effective set with one', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var spec = kinded(H, KIND);
    t.assert.strictEqual(c.taskAllowed(spec, T.Short), true);
    setKinds(H, { '77': { tasks: [T.Long, T.Prolonged], events: false } });
    t.assert.strictEqual(c.taskAllowed(spec, T.Long), true);
    t.assert.strictEqual(c.taskAllowed(spec, T.Short), false);
    t.assert.strictEqual(c.taskAllowed(kinded(H, 78), T.Short), true);
});
