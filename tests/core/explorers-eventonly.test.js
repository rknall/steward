'use strict';

// Event routing: while a treasure event drops items and Treasure during events
// is on, an explorer is sent on an event treasure search only, whatever the
// host's per-type default, the steward default or a skill search would say.
// It also covers the choice with that option off.

var t = require('../runner');
var harness = require('../harness');

var TREASURE_END = 1794819600000;
var SHOP_END     = 1795381200000;
var HOUR = 3600000;
var KIND = 77;
var CODE = 'XMAS';

// With the XMAS values [2.2, 4.6, 9.2, 18.4, 27.2] and time bonus 100 a plain
// explorer makes 2.2, 2.3, 2.3, 2.3, 2.267 items/hour, so Medium wins.
var SUBTASKS = [
    { subTaskID: 0, duration:  1 * HOUR, taskType_string: 'Short' },
    { subTaskID: 1, duration:  2 * HOUR, taskType_string: 'Medium' },
    { subTaskID: 2, duration:  4 * HOUR, taskType_string: 'Long' },
    { subTaskID: 3, duration:  8 * HOUR, taskType_string: 'EvenLonger' },
    { subTaskID: 4, duration:  1000,     taskType_string: 'Erudite' },
    { subTaskID: 5, duration:  1000,     taskType_string: 'Bean' },
    { subTaskID: 6, duration: 12 * HOUR, taskType_string: 'Prolonged' }
];

// Prolonged is by far the best search per hour.
var PROLONGED_BEST = SUBTASKS.map(function (s) {
    return s.subTaskID === 6
        ? { subTaskID: 6, duration: 2 * HOUR, taskType_string: 'Prolonged' } : s;
});

// Long (subTaskID 2) is by far the best search per hour.
var LONG_BEST = SUBTASKS.map(function (s) {
    return s.subTaskID === 2
        ? { subTaskID: 2, duration: 1 * HOUR, taskType_string: 'Long' } : s;
});

// Arrays built inside the harness context have another prototype, so compare
// their contents.
function same(actual, expected) {
    t.assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected));
}

// opts.names: active event names (default the live XMAS event, [] for none).
// opts.mainSettings: host settings. opts.subtasks: the game.def table, or
// null for none. opts.level: player level (default 30).
function boot(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel', 'core'], host: { mainSettings: opts.mainSettings } });
    var cls = H.specs.kindClass({ 77: 'Dorina' }, 1);
    var names = opts.names || ['XMAS2026_Content', 'XMAS2026_Shop'];
    var subtasks = opts.subtasks === undefined ? SUBTASKS : opts.subtasks;
    var stops = { 'XMAS2026_Content': TREASURE_END, 'XMAS2026_Shop': SHOP_END };
    var em = H.host.game.gi.mEventManager;
    em.GetActiveEventNames = function () { return names; };
    em.GetEventStopDate = function (n) { return stops[n] || null; };
    H.host.game.def = function (name) {
        if (name === 'Specialists::cSpecialist') return cls;
        if (name === 'global' && subtasks) {
            return { specialistTaskDefinitions_vector: [null, { subtasks_vector: subtasks }] };
        }
        return null;
    };
    var level = typeof opts.level === 'number' ? opts.level : 30;
    H.host.game.player.GetPlayerLevel = function () { return level; };
    return H;
}

function setLevel(H, level) {
    H.host.game.player.GetPlayerLevel = function () { return level; };
}

function setExplorers(H, list) {
    H.Steward.core.specialists.byTypeRead = function () {
        return H.Steward.kernel.read.ok(list);
    };
}

function setKinds(H, kinds) {
    H.settings.write('explorers', { kinds: kinds });
}

function vanilla(H, kind, extra) {
    var o = extra || {};
    o.kind = kind;
    return H.specs.explorer(o);
}

// A FindTreasure search-time skill gives the treasure family.
function trait(H, kind) {
    return H.specs.explorer({
        kind: kind,
        skills: [{
            id: 500,
            level: 1,
            levelVector: [[{ modifier_string: 'searchtime', multiplier: 0.5, type_string: 'FindTreasure' }]]
        }]
    });
}

function grantErudite(S, spec) {
    spec.getSkillTree = function () {
        return {
            getItems_vector: function () {
                return [{
                    getId:    function () { return S.ExplorerSkill.TravellingErudite; },
                    getLevel: function () { return 1; }
                }];
            }
        };
    };
}

function evt(H) {
    var T = H.Steward.ExplorerTask;
    return [T.Short, T.Medium, T.Long, T.EvenLonger, T.Prolonged];
}

function inList(list, task) {
    for (var i = 0; i < list.length; i++) if (list[i] === task) return true;
    return false;
}

function assertEvent(H, task, msg) {
    t.assert.ok(inList(evt(H), task), (msg || 'task') + ' is an event treasure search, got ' + task);
}

function pickOf(H, spec) {
    return H.Steward.core.specialists.chooseTask(spec).task;
}

function perHourOf(H, spec, task) {
    return H.Steward.core.specialists.eventTaskRates(spec, CODE, [task])[0].perHour;
}

t.test('a host per-type default does not pull an explorer off the event searches', function () {
    var H = boot({ level: 60, mainSettings: { explDefTaskByType: { '77': '1,4' } } });
    var spec = vanilla(H, KIND);
    grantErudite(H.Steward, spec);
    var task = pickOf(H, spec);
    assertEvent(H, task);
    t.assert.notStrictEqual(task, H.Steward.ExplorerTask.TravellingErudite);
});

t.test('the host per-type default wins during the event with the switch off', function () {
    var H = boot({ level: 60, mainSettings: { explDefTaskByType: { '77': '2,3' } } });
    var T = H.Steward.ExplorerTask;
    assertEvent(H, pickOf(H, vanilla(H, KIND)));
    H.settings.write('explorers', { eventBeatsHostDefault: false });
    t.assert.strictEqual(pickOf(H, vanilla(H, KIND)), T.AdventureZoneVeryLong);
});

t.test('an Erudite explorer with no rate table is sent on the longest event search', function () {
    var H = boot({ level: 60, subtasks: null });
    var spec = vanilla(H, KIND);
    grantErudite(H.Steward, spec);
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, CODE,
        H.Steward.core.specialists.eventTreasureAllowed(spec)), null);
    t.assert.strictEqual(pickOf(H, spec), H.Steward.ExplorerTask.Prolonged);
});

t.test('the steward default task is not an override during the event', function () {
    var H = boot({ level: 60 });
    H.settings.write('explorers', { defaultTask: H.Steward.ExplorerTask.AdventureZoneMedium });
    assertEvent(H, pickOf(H, vanilla(H, KIND)));
});

t.test('the host global default is not an override during the event', function () {
    var pairs = ['2,1', '1,4'];
    for (var i = 0; i < pairs.length; i++) {
        var H = boot({ level: 60, mainSettings: { explDefTask: pairs[i] } });
        assertEvent(H, pickOf(H, vanilla(H, KIND)), pairs[i]);
    }
});

t.test('an explorer without skills is sent on an event search', function () {
    var H = boot({ level: 60 });
    var spec = H.specs.explorer();
    assertEvent(H, pickOf(H, spec));
});

t.test('a user kind row with events on still binds the explorer', function () {
    var H = boot({ level: 60 });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, { '77': { tasks: [T.AdventureZoneMedium], events: true } });
    var spec = vanilla(H, KIND);
    t.assert.strictEqual(pickOf(H, spec), T.AdventureZoneMedium);
    t.assert.strictEqual(c.taskAllowed(spec, T.AdventureZoneMedium), true);
});

t.test('with Treasure during events off the host default still wins', function () {
    var H = boot({ level: 60, mainSettings: { explDefTaskByType: { '77': '2,3' } } });
    H.settings.write('explorers', { forceTreasureOnEvents: false });
    t.assert.strictEqual(pickOf(H, vanilla(H, KIND)), H.Steward.ExplorerTask.AdventureZoneVeryLong);
});

t.test('off-event routing is unchanged', function () {
    var H = boot({ level: 60, names: [], mainSettings: { explDefTaskByType: { '77': '1,4' } } });
    var T = H.Steward.ExplorerTask;
    var spec = vanilla(H, KIND);
    grantErudite(H.Steward, spec);
    t.assert.strictEqual(pickOf(H, spec), T.TravellingErudite);

    H = boot({ level: 60, names: [] });
    H.settings.write('explorers', { defaultTask: T.AdventureZoneMedium });
    t.assert.strictEqual(pickOf(H, vanilla(H, KIND)), T.AdventureZoneMedium);
});

t.test('the pick is runnable at the player level, and any search at level 0', function () {
    var H = boot({ level: 30 });
    var c = H.Steward.core.specialists;
    var spec = vanilla(H, KIND);
    var task = pickOf(H, spec);
    assertEvent(H, task);
    t.assert.ok(inList(c.availableTasks(spec), task), 'runnable at level 30');
    setLevel(H, 0);
    assertEvent(H, pickOf(H, spec), 'level 0');
});

t.test('isEventTreasureTask and eventTreasureAllowed', function () {
    var H = boot({ level: 60 });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    for (var i = 0; i < evt(H).length; i++) {
        t.assert.strictEqual(c.isEventTreasureTask(evt(H)[i]), true);
    }
    var no = [T.TravellingErudite, T.BeanACollada, T.AdventureZoneShort, T.AdventureZoneMedium,
              T.AdventureZoneLong, T.AdventureZoneVeryLong, 'junk', null, undefined, 9999];
    for (var j = 0; j < no.length; j++) {
        t.assert.strictEqual(c.isEventTreasureTask(no[j]), false, String(no[j]));
    }
    var spec = vanilla(H, KIND);
    same(c.eventTreasureAllowed(spec), evt(H));
    setLevel(H, 30);
    var low = c.eventTreasureAllowed(spec);
    t.assert.ok(low.length > 0 && low.length < evt(H).length, 'a proper subset');
    for (var k = 0; k < low.length; k++) t.assert.ok(inList(evt(H), low[k]));
});

function withHint(H, hint, fn) {
    var hints = H.Steward.core.specialists.KIND_HINTS;
    var n = hints.length;
    hints.push(hint);
    try { fn(); } finally { hints.length = n; }
}

t.test('a hint with no event treasure search is inactive during the event', function () {
    var H = boot({ level: 60 });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    withHint(H, { kind: 77, tasks: [T.TravellingErudite], events: true, note: 'x' }, function () {
        var spec = vanilla(H, KIND);
        t.assert.strictEqual(c.restrictionFor(spec).active, false);
        var r = c.chooseTask(spec);
        t.assert.strictEqual(r.restricted, false);
        assertEvent(H, r.task);
        t.assert.strictEqual(c.taskAllowed(spec, r.task), true);
        setExplorers(H, [spec]);
        t.assert.strictEqual(c.estimateEventItems().counted, 1);
        // The row stays a hint but never binds the explorer.
        H.settings.write('explorers', { forceTreasureOnEvents: false });
        t.assert.strictEqual(c.restrictionFor(spec).active, true);
    });
});

t.test('a partial hint keeps only its event treasure searches during the event', function () {
    var H = boot({ level: 60 });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    withHint(H, { kind: 77, tasks: [T.TravellingErudite, T.Long], events: true, note: 'x' }, function () {
        var spec = vanilla(H, KIND);
        same(c.restrictionFor(spec).tasks, [T.Long]);
        t.assert.strictEqual(pickOf(H, spec), T.Long);
        t.assert.strictEqual(c.taskAllowed(spec, T.Long), true);
    });
});

t.test('the estimate rates the searches the pick can run, not the best one it cannot', function () {
    var H = boot({ level: 60, subtasks: PROLONGED_BEST });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var spec = H.specs.explorer({ timeBonus: 100 });
    t.assert.strictEqual(pickOf(H, spec), T.Prolonged, 'the fixture favours Prolonged');
    setLevel(H, 30);
    setExplorers(H, [spec]);
    var task = pickOf(H, spec);
    t.assert.notStrictEqual(task, T.Prolonged);
    assertEvent(H, task);
    var est = c.estimateEventItems();
    t.assert.strictEqual(est.counted, 1);
    t.assert.ok(Math.abs(est.perHour - perHourOf(H, spec, task)) <= 1e-6,
        'estimate ' + est.perHour + ' equals the picked search ' + perHourOf(H, spec, task));
});

// An adventure-only kind row without "Also during event season", with the
// game's own per-type default on an adventure search: the shape of the report
// that explorers kept going on adventure searches during a treasure event.
function adventureOnlyRow(H, events) {
    return { '77': { tasks: [H.Steward.ExplorerTask.AdventureZoneVeryLong], events: events } };
}

function bootAdventureOnly(names) {
    var o = { level: 60, mainSettings: { explDefTaskByType: { '77': '2,3' } } };
    if (names) o.names = names;
    return boot(o);
}

t.test('#208: an unmarked adventure-only kind row does not bind during the event', function () {
    var H = bootAdventureOnly();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, adventureOnlyRow(H, false));
    var spec = vanilla(H, KIND);
    t.assert.strictEqual(c.restrictionFor(spec).active, false);
    var r = c.chooseTask(spec);
    assertEvent(H, r.task);
    t.assert.strictEqual(r.restricted, false);
    t.assert.strictEqual(c.taskAllowed(spec, r.task), true);
    t.assert.strictEqual(c.taskAllowed(spec, T.AdventureZoneVeryLong), true);
});

t.test('#208: the event estimate counts an explorer of an unmarked adventure-only row', function () {
    var H = bootAdventureOnly();
    var c = H.Steward.core.specialists;
    setKinds(H, adventureOnlyRow(H, false));
    var spec = vanilla(H, KIND);
    setExplorers(H, [spec]);
    var est = c.estimateEventItems();
    t.assert.strictEqual(est.counted, 1);
    t.assert.ok(Math.abs(est.perHour - perHourOf(H, spec, pickOf(H, spec))) <= 1e-6);
});

t.test('#208: off-event the adventure-only row binds', function () {
    var H = bootAdventureOnly([]);
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    setKinds(H, adventureOnlyRow(H, false));
    var r = c.chooseTask(vanilla(H, KIND));
    t.assert.strictEqual(r.task, T.AdventureZoneVeryLong);
    t.assert.strictEqual(r.restricted, true);
});

t.test('#208: a marked adventure-only row binds during the event', function () {
    var H = bootAdventureOnly();
    var T = H.Steward.ExplorerTask;
    setKinds(H, adventureOnlyRow(H, true));
    var spec = vanilla(H, KIND);
    t.assert.strictEqual(pickOf(H, spec), T.AdventureZoneVeryLong);
    t.assert.strictEqual(H.Steward.core.specialists.restrictionFor(spec).active, true);
});

t.test('#208: with eventBeatsHostDefault off the host adventure default wins again', function () {
    var H = bootAdventureOnly();
    var T = H.Steward.ExplorerTask;
    H.settings.write('explorers', { kinds: adventureOnlyRow(H, false), eventBeatsHostDefault: false });
    t.assert.strictEqual(pickOf(H, vanilla(H, KIND)), T.AdventureZoneVeryLong);
});

t.test('without opts.pick the estimate uses chooseTask', function () {
    var H = bootAdventureOnly();
    var c = H.Steward.core.specialists;
    // A row without "Also during event season" and the forcing switch off:
    // the row binds, so the explorer is on an adventure and not on the event.
    setKinds(H, adventureOnlyRow(H, false));
    H.settings.write('explorers', { kinds: adventureOnlyRow(H, false), forceTreasureOnEvents: false });
    var spec = vanilla(H, KIND);
    setExplorers(H, [spec]);
    var est = c.estimateEventItems();
    t.assert.strictEqual(est.elsewhere, 1);
    t.assert.strictEqual(est.counted, 0);
});

t.test('with the option off a treasure-trait explorer gets only a search the level allows', function () {
    var cases = [[8, 'Short'], [31, 'Medium'], [32, 'Long'], [60, 'Long']];
    for (var i = 0; i < cases.length; i++) {
        var H = boot({ level: cases[i][0], subtasks: LONG_BEST });
        H.settings.write('explorers', { forceTreasureOnEvents: false });
        var spec = trait(H, KIND);
        var task = pickOf(H, spec);
        t.assert.strictEqual(task, H.Steward.ExplorerTask[cases[i][1]], 'level ' + cases[i][0]);
        t.assert.ok(inList(H.Steward.core.specialists.availableTasks(spec), task),
            'runnable at level ' + cases[i][0]);
    }
});

t.test('with the option off and level 0 every event search is rated', function () {
    var H = boot({ level: 0, subtasks: LONG_BEST });
    H.settings.write('explorers', { forceTreasureOnEvents: false });
    var spec = trait(H, KIND);
    var task = pickOf(H, spec);
    t.assert.strictEqual(task, H.Steward.ExplorerTask.Long);
    t.assert.strictEqual(task, H.Steward.core.specialists.bestTaskForEvent(spec, CODE));
});

t.test('with the option on the treasure-trait pick follows the level', function () {
    var cases = [[0, 'Long'], [8, 'Short'], [31, 'Medium'], [32, 'Long'], [60, 'Long']];
    for (var i = 0; i < cases.length; i++) {
        var H = boot({ level: cases[i][0], subtasks: LONG_BEST });
        t.assert.strictEqual(pickOf(H, trait(H, KIND)), H.Steward.ExplorerTask[cases[i][1]],
            'level ' + cases[i][0]);
    }
});

t.test('with the option off the estimate rates the level-gated pick', function () {
    var H = boot({ level: 31, subtasks: LONG_BEST });
    H.settings.write('explorers', { forceTreasureOnEvents: false });
    var spec = trait(H, KIND);
    setExplorers(H, [spec]);
    var task = pickOf(H, spec);
    var est = H.Steward.core.specialists.estimateEventItems();
    t.assert.strictEqual(est.counted, 1);
    t.assert.ok(Math.abs(est.perHour - perHourOf(H, spec, task)) <= 1e-6,
        'estimate ' + est.perHour + ' equals the picked search ' + perHourOf(H, spec, task));
    t.assert.strictEqual(task, H.Steward.ExplorerTask.Medium);
});
