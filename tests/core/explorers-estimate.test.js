'use strict';

var t = require('../runner');
var harness = require('../harness');

var TREASURE_END = 1794819600000;
var SHOP_END     = 1795381200000;

// Subtask durations in ms. With HW values [2.6, 3.9, 6.5, 11.8, 15.6] and
// time bonus 100 the items/hour are 1.3, 1.95, 1.625, ... so Medium wins.
// IDs 4 and 5 are skipped by treasureTaskTable.
var SUBTASKS = [
    { subTaskID: 0, duration:  7200000, taskType_string: 'Short' },
    { subTaskID: 1, duration:  7200000, taskType_string: 'Medium' },
    { subTaskID: 2, duration: 14400000, taskType_string: 'Long' },
    { subTaskID: 3, duration: 28800000, taskType_string: 'EvenLonger' },
    { subTaskID: 4, duration:  1000,    taskType_string: 'Erudite' },
    { subTaskID: 5, duration:  1000,    taskType_string: 'Bean' },
    { subTaskID: 6, duration: 57600000, taskType_string: 'Prolonged' }
];

function bootEstimate(eventNames) {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var stops = {};
    stops['HW2017plus_Content'] = TREASURE_END;
    stops['HW2017plus_Shop']    = SHOP_END;
    var em = H.host.game.gi.mEventManager;
    em.GetActiveEventNames = function () {
        return eventNames || ['HW2017plus_Content', 'HW2017plus_Shop'];
    };
    em.GetEventStopDate = function (n) { return stops[n] || null; };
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

function near(actual, expected) {
    t.assert.ok(Math.abs(actual - expected) <= 1e-6,
        'expected ' + actual + ' to be near ' + expected);
}

t.test('eventTaskRates skips tasks 4 and 5 and pairs tasks with values', function () {
    var H = bootEstimate();
    var rates = H.Steward.core.specialists.eventTaskRates(H.specs.explorer(), 'HW');
    t.assert.strictEqual(rates.length, 5);
    near(rates[0].perHour, 1.3);
    near(rates[1].perHour, 1.95);
    t.assert.strictEqual(rates[1].duration, 7200000);
    t.assert.strictEqual(rates[1].timeBonus, 100);
});

t.test('eventTaskRates is empty without spec, code or host data', function () {
    var H = bootEstimate();
    var S = H.Steward.core.specialists;
    t.assert.strictEqual(S.eventTaskRates(null, 'HW').length, 0);
    t.assert.strictEqual(S.eventTaskRates(H.specs.explorer(), null).length, 0);
    H.host.game.def = function () { return null; };
    t.assert.strictEqual(S.eventTaskRates(H.specs.explorer(), 'HW').length, 0);
});

t.test('bestTaskForEvent equals the max perHour task of eventTaskRates', function () {
    var H = bootEstimate();
    var S = H.Steward.core.specialists;
    var spec = H.specs.explorer();
    var rates = S.eventTaskRates(spec, 'HW');
    var best = rates[0];
    for (var i = 1; i < rates.length; i++) {
        if (rates[i].perHour > best.perHour) best = rates[i];
    }
    t.assert.strictEqual(S.bestTaskForEvent(spec, 'HW'), best.enumVal);
    t.assert.strictEqual(best.enumVal, H.Steward.ExplorerTask.Medium);
});

t.test('bestTaskForEvent is null when no rate is computable', function () {
    var H = bootEstimate();
    H.host.game.def = function () { return null; };
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(H.specs.explorer(), 'HW'), null);
});

t.test('time bonus 300 triples perHour against 100', function () {
    var H = bootEstimate();
    var S = H.Steward.core.specialists;
    var base = S.eventTaskRates(H.specs.explorer({ timeBonus: 100 }), 'HW')[1].perHour;
    var triple = S.eventTaskRates(H.specs.explorer({ timeBonus: 300 }), 'HW')[1].perHour;
    near(triple, base * 3);
    // A spec that exposes no time bonus counts as 100.
    near(S.eventTaskRates(H.specs.explorer(), 'HW')[1].perHour, base);
});

t.test('estimateEventItems sums only the best rate per explorer', function () {
    var H = bootEstimate();
    setExplorers(H, [H.specs.explorer({ timeBonus: 100 }), H.specs.explorer({ timeBonus: 300 })]);
    var now = TREASURE_END - 10 * 3600000;

    var est = H.Steward.core.specialists.estimateEventItems(now);
    t.assert.strictEqual(est.code, 'HW');
    t.assert.strictEqual(est.resource, 'HalloweenResource');
    t.assert.strictEqual(est.explorers, 2);
    t.assert.strictEqual(est.counted, 2);
    // Best only: 1.95 + 5.85, not the sum of every task rate.
    near(est.perHour, 7.8);
    near(est.perDay, 187.2);
    t.assert.strictEqual(est.endTime, TREASURE_END);
    near(est.hoursLeft, 10);
    t.assert.ok(Math.abs(est.untilEnd - 78) <= 1);
});

t.test('estimateEventItems uses the treasure end, not the shop end', function () {
    var H = bootEstimate();
    setExplorers(H, [H.specs.explorer()]);
    var est = H.Steward.core.specialists.estimateEventItems(TREASURE_END + 3600000);
    t.assert.strictEqual(est.endTime, TREASURE_END);
    t.assert.strictEqual(est.hoursLeft, 0);
    t.assert.strictEqual(est.untilEnd, 0);
});

t.test('estimateEventItems is null for a shop-only event', function () {
    var H = bootEstimate(['HW2017plus_Shop']);
    setExplorers(H, [H.specs.explorer()]);
    t.assert.strictEqual(H.Steward.core.specialists.estimateEventItems(0), null);
});

t.test('estimateEventItems is null without any live event', function () {
    var H = bootEstimate([]);
    t.assert.strictEqual(H.Steward.core.specialists.estimateEventItems(0), null);
});

t.test('estimateEventItems counts only explorers with a computable rate', function () {
    var H = bootEstimate();
    setExplorers(H, [H.specs.explorer(), null]);
    var est = H.Steward.core.specialists.estimateEventItems(TREASURE_END - 3600000);
    t.assert.strictEqual(est.explorers, 2);
    t.assert.strictEqual(est.counted, 1);
});

function restrict(H, kinds) {
    H.settings.write('explorers', { kinds: kinds });
}

t.test('estimateEventItems rates a restricted explorer on its allowed searches only', function () {
    var H = bootEstimate();
    var T = H.Steward.ExplorerTask;
    restrict(H, { '77': { tasks: [T.Long], events: true } });
    setExplorers(H, [H.specs.explorer({ kind: 77 }), H.specs.explorer()]);
    var est = H.Steward.core.specialists.estimateEventItems(TREASURE_END - 10 * 3600000);
    t.assert.strictEqual(est.counted, 2);
    // Long 6.5 / 4h = 1.625 for the restricted one, Medium 1.95 for the other.
    near(est.perHour, 1.625 + 1.95);
});

t.test('estimateEventItems skips a restricted explorer with no treasure search left', function () {
    var H = bootEstimate();
    var T = H.Steward.ExplorerTask;
    restrict(H, { '77': { tasks: [T.AdventureZoneShort], events: true } });
    setExplorers(H, [H.specs.explorer({ kind: 77 }), H.specs.explorer()]);
    var est = H.Steward.core.specialists.estimateEventItems(TREASURE_END - 3600000);
    t.assert.strictEqual(est.explorers, 2);
    t.assert.strictEqual(est.counted, 1);
    near(est.perHour, 1.95);
});

t.test('estimateEventItems ignores a set whose events switch is off', function () {
    var H = bootEstimate();
    var T = H.Steward.ExplorerTask;
    restrict(H, { '77': { tasks: [T.Long], events: false } });
    setExplorers(H, [H.specs.explorer({ kind: 77 })]);
    var est = H.Steward.core.specialists.estimateEventItems(TREASURE_END - 3600000);
    near(est.perHour, 1.95);
});

// --- incomplete reads: what the estimate says it could not read ---------------

function setList(H, result) {
    H.Steward.core.specialists.byTypeRead = function () { return result; };
}

function inPass(H, fn) {
    var hr = H.Steward.kernel.hostRead;
    var out = {};
    hr.pass(function () {
        out.est = fn();
        out.unsettled = hr.unsettled();
    });
    return out;
}

function estimateOf(H) {
    return H.Steward.core.specialists.estimateEventItems(TREASURE_END - 10 * 3600000);
}

t.test('a partial list gives read partial, lost, complete false', function () {
    var H = bootEstimate();
    var R = H.Steward.kernel.read;
    setList(H, R.partial([H.specs.explorer({ timeBonus: 100 }), H.specs.explorer({ timeBonus: 100 })], 3, 'test'));
    var est = estimateOf(H);
    t.assert.strictEqual(est.read, 'partial');
    t.assert.strictEqual(est.lost, 3);
    t.assert.strictEqual(est.explorers, 2);
    t.assert.strictEqual(est.counted, 2);
    near(est.perHour, 1.95 * 2);
    t.assert.strictEqual(est.complete, false);
});

t.test('an unreadable list gives read unreadable and no figures', function () {
    var H = bootEstimate();
    setList(H, H.Steward.kernel.read.unreadable('test'));
    var est = estimateOf(H);
    t.assert.strictEqual(est.read, 'unreadable');
    t.assert.strictEqual(est.explorers, 0);
    t.assert.strictEqual(est.counted, 0);
    t.assert.strictEqual(est.perHour, 0);
    t.assert.strictEqual(est.untilEnd, null);
    t.assert.strictEqual(est.complete, false);
});

t.test('a rating fallback counts as unrated', function () {
    var H = bootEstimate();
    var spec = H.specs.explorer({ timeBonus: 100 });
    spec.GetSpecialistDescription = function () { throw new Error('gone'); };
    setExplorers(H, [spec]);
    var res = inPass(H, function () { return estimateOf(H); });
    t.assert.strictEqual(res.est.unrated, 1);
    t.assert.strictEqual(res.est.complete, false);
    // Still counted, at the default time bonus 100.
    t.assert.strictEqual(res.est.counted, 1);
    near(res.est.perHour, 1.95);
    t.assert.strictEqual(res.unsettled, true);
});

t.test('a ghosted explorer counts as unrated', function () {
    var H = bootEstimate();
    var spec = H.specs.explorer({ timeBonus: 100 });
    H.specs.ghost(spec);
    setExplorers(H, [spec]);
    var est = estimateOf(H);
    t.assert.strictEqual(est.unrated, 1);
    t.assert.strictEqual(est.complete, false);
});

t.test('a description without GetTimeBonus is counted at 100 and stays complete', function () {
    var H = bootEstimate();
    // No timeBonus on purpose: the structural speedDefault path.
    setExplorers(H, [H.specs.explorer()]);
    var res = inPass(H, function () { return estimateOf(H); });
    t.assert.strictEqual(res.est.speedDefault, 1);
    t.assert.strictEqual(res.est.unrated, 0);
    t.assert.strictEqual(res.est.complete, true);
    t.assert.strictEqual(res.est.counted, 1);
    near(res.est.perHour, 1.95);
    t.assert.strictEqual(res.unsettled, false);
});

t.test('a getLevel of 0 is not a fallback', function () {
    var H = bootEstimate();
    setExplorers(H, [H.specs.explorer({ timeBonus: 100, skills: [{ id: 'S', level: 0, levelVector: [[]] }] })]);
    var est = estimateOf(H);
    t.assert.strictEqual(est.unrated, 0);
    t.assert.strictEqual(est.complete, true);
});

t.test('a skill whose getDefinition throws counts as unrated', function () {
    var H = bootEstimate();
    var spec = H.specs.explorer({ timeBonus: 100, skills: [{ id: 'S', level: 1, levelVector: [[]] }] });
    spec.skills.getItems_vector()[0].getDefinition = function () { throw new Error('gone'); };
    setExplorers(H, [spec]);
    var est = estimateOf(H);
    t.assert.strictEqual(est.unrated, 1);
    t.assert.strictEqual(est.complete, false);
});

t.test('a kind read of null counts as unrated but is still counted', function () {
    var H = bootEstimate();
    var S = H.Steward.core.specialists;
    var odd = H.specs.explorer({ timeBonus: 100 });
    setExplorers(H, [odd, H.specs.explorer({ timeBonus: 100 })]);
    var kind = S.kind;
    S.kind = function (spec) { return spec === odd ? null : kind(spec); };
    var est = estimateOf(H);
    t.assert.strictEqual(est.unrated, 1);
    t.assert.strictEqual(est.counted, 2);
    t.assert.strictEqual(est.complete, false);
});

t.test('an unclassified partial list marks the pass', function () {
    var H = bootEstimate();
    var R = H.Steward.kernel.read;
    setList(H, R.partial([H.specs.explorer({ timeBonus: 100 })], 1, 'unclassified 1'));
    var res = inPass(H, function () { return estimateOf(H); });
    t.assert.strictEqual(res.unsettled, true);
    t.assert.strictEqual(res.est.complete, false);
});

t.test('opts.pick decides the task', function () {
    var H = bootEstimate();
    var T = H.Steward.ExplorerTask;
    var S = H.Steward.core.specialists;
    setExplorers(H, [H.specs.explorer({ timeBonus: 100 })]);
    var now = TREASURE_END - 10 * 3600000;
    function withPick(pick) { return S.estimateEventItems(now, { pick: pick }); }

    var away = withPick(function () { return T.TravellingErudite; });
    t.assert.strictEqual(away.elsewhere, 1);
    t.assert.strictEqual(away.counted, 0);

    var none = withPick(function () { return null; });
    t.assert.strictEqual(none.idle, 1);
    t.assert.strictEqual(none.counted, 0);

    // Long is 6.5 / 4h = 1.625 although Medium rates higher.
    var long = withPick(function () { return T.Long; });
    t.assert.strictEqual(long.counted, 1);
    near(long.perHour, 1.625);

    var broken = withPick(function () { throw new Error('pick'); });
    t.assert.strictEqual(broken.unrated, 1);
    t.assert.strictEqual(broken.counted, 0);
    t.assert.strictEqual(broken.complete, false);
});

t.test('dispatch callers are unchanged: eventTaskRates without diag', function () {
    var H = bootEstimate();
    var S = H.Steward.core.specialists;
    var rs = S.eventTaskRates(H.specs.explorer({ timeBonus: 100 }), 'HW');
    t.assert.strictEqual(rs.length, 5);
    near(rs[1].perHour, 1.95);
    near(rs[2].perHour, 1.625);
});
