'use strict';

var t = require('../runner');
var harness = require('../harness');

var jq = require('../stubs/jq');

var TREASURE_END = 1794819600000;
var SHOP_END     = 1795381200000;

// Subtask durations in ms; with the Halloween values and time bonus 100 the
// items/hour are Short 1.3, Medium 1.95, Long 1.625.
var SUBTASKS = [
    { subTaskID: 0, duration:  7200000, taskType_string: 'Short' },
    { subTaskID: 1, duration:  7200000, taskType_string: 'Medium' },
    { subTaskID: 2, duration: 14400000, taskType_string: 'Long' },
    { subTaskID: 3, duration: 28800000, taskType_string: 'EvenLonger' },
    { subTaskID: 4, duration:  1000,    taskType_string: 'Erudite' },
    { subTaskID: 5, duration:  1000,    taskType_string: 'Bean' },
    { subTaskID: 6, duration: 57600000, taskType_string: 'Prolonged' }
];

function near(actual, expected) {
    t.assert.ok(Math.abs(actual - expected) <= 1e-6,
        'expected ' + actual + ' to be near ' + expected);
}

// Kernel, core and modules loaded, so S.modules.explorers.pick is the real
// one, with a live Halloween event and its task table.
function boot() {
    var H = harness.boot();
    H.$ = jq.install(H);
    var em = H.host.game.gi.mEventManager;
    em.GetActiveEventNames = function () { return ['HW2017plus_Content', 'HW2017plus_Shop']; };
    em.GetEventStopDate = function (n) { return n === 'HW2017plus_Shop' ? SHOP_END : TREASURE_END; };
    H.host.game.def = function (name) {
        if (name === 'global') {
            return { specialistTaskDefinitions_vector: [null, { subtasks_vector: SUBTASKS }] };
        }
        return null;
    };
    return H;
}

function setExplorers(H, list) {
    H.Steward.core.specialists.byTypeRead = function () {
        return H.Steward.kernel.read.ok(list);
    };
}

// The chooser the card passes: the explorers module's pick, task or null.
function cardPick(H) {
    return function (spec, ctx) {
        var p = H.Steward.modules.explorers.pick(spec, ctx);
        return (p && !p.idle) ? p.task : null;
    };
}

function estimateOf(H) {
    return H.Steward.core.specialists.estimateEventItems(TREASURE_END - 10 * 3600000,
        { pick: cardPick(H) });
}

function drawCard(H) {
    var $p = H.$('<div>');
    H.Steward.modules.eventcalc.renderSection($p, H.Steward.kernel.ui.helpers);
    return $p;
}

t.test('an explorer with a name override on Erudite is not counted', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    H.settings.write('explorers', { overrides: { Scout: T.TravellingErudite } });
    setExplorers(H, [H.specs.explorer({ name: 'Scout', timeBonus: 100 }),
                     H.specs.explorer({ name: 'Other', timeBonus: 100 })]);
    var est = estimateOf(H);
    t.assert.strictEqual(est.explorers, 2);
    t.assert.strictEqual(est.counted, 1);
    t.assert.strictEqual(est.elsewhere, 1);
    near(est.perHour, 1.95);
});

t.test('the counted task equals explorers.pick for every fixture explorer', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var S = H.Steward.core.specialists;
    H.settings.write('explorers', {
        overrides: { Chosen: T.Long },
        kinds: { '77': { tasks: [T.Long], events: true } }
    });
    var list = [
        H.specs.explorer({ name: 'Plain', timeBonus: 100 }),
        H.specs.explorer({ name: 'Kinded', kind: 77, timeBonus: 100 }),
        H.specs.explorer({ name: 'Chosen', timeBonus: 100 })
    ];
    setExplorers(H, list);
    var expected = 0;
    var ctx = S.activeEventContext();
    list.forEach(function (e) {
        var p = H.Steward.modules.explorers.pick(e, ctx);
        t.assert.ok(p && !p.idle, 'every fixture picks a task');
        expected += S.eventTaskRates(e, 'HW', [p.task])[0].perHour;
    });
    var est = estimateOf(H);
    t.assert.strictEqual(est.counted, 3);
    near(est.perHour, expected);
    // Plain takes Medium, the other two Long: not the best rate for all.
    near(expected, 1.95 + 1.625 + 1.625);
});

t.test('without the explorers module the estimate still renders', function () {
    var H = boot();
    delete H.Steward.modules.explorers.pick;
    setExplorers(H, [H.specs.explorer({ timeBonus: 100 }), H.specs.explorer({ timeBonus: 100 })]);
    var $p = drawCard(H);
    t.assert.strictEqual($p.find('.steward-stat').length > 0, true, 'stats drawn');
    var text = $p.text();
    t.assert.ok(text.indexOf('Explorers counted') >= 0, 'counted stat');
    // chooseTask rates Medium: 2 * 1.95 * 24 per day.
    t.assert.ok(text.indexOf(String(Math.round(2 * 1.95 * 24))) >= 0, 'figure from chooseTask');
});
