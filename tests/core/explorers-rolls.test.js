'use strict';

var t = require('../runner');
var harness = require('../harness');

var TREASURE_END = 1794819600000;
var SHOP_END     = 1795381200000;
var HOUR = 3600000;

// Treasure searches in ms: Short 1h, Medium 2h, Long 4h, EvenLonger 8h,
// Prolonged 12h. With the XMAS values [2.2, 4.6, 9.2, 18.4, 27.2] and time
// bonus 100 a plain explorer makes 2.2, 2.3, 2.3, 2.3, 2.267 items/hour, so
// Medium wins and Prolonged sits inside the 10% band. IDs 4 and 5 are skipped
// by treasureTaskTable.
var SUBTASKS = [
    { subTaskID: 0, duration:  1 * HOUR, taskType_string: 'Short' },
    { subTaskID: 1, duration:  2 * HOUR, taskType_string: 'Medium' },
    { subTaskID: 2, duration:  4 * HOUR, taskType_string: 'Long' },
    { subTaskID: 3, duration:  8 * HOUR, taskType_string: 'EvenLonger' },
    { subTaskID: 4, duration:  1000,     taskType_string: 'Erudite' },
    { subTaskID: 5, duration:  1000,     taskType_string: 'Bean' },
    { subTaskID: 6, duration: 12 * HOUR, taskType_string: 'Prolonged' }
];

var TASKS = ['Short', 'Medium', 'Long', 'EvenLonger', 'Prolonged'];

function bootEvent(names) {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var stops = {};
    stops['XMAS2026_Content'] = TREASURE_END;
    stops['XMAS2026_Shop']    = SHOP_END;
    stops['HW2017plus_Content'] = TREASURE_END;
    var em = H.host.game.gi.mEventManager;
    em.GetActiveEventNames = function () {
        return names || ['XMAS2026_Content', 'XMAS2026_Shop'];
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

function bootHW() { return bootEvent(['HW2017plus_Content']); }

function near(actual, expected) {
    t.assert.ok(Math.abs(actual - expected) <= 1e-6,
        'expected ' + actual + ' to be near ' + expected);
}

// One loot-table effect the way the host reports it.
function eff(type, mul, add, ch, names) {
    return {
        type_string: type, modifier_string: 'ChangeLoottableRolls',
        multiplier: mul, adder: add, chance: ch, name_string: names
    };
}

// A name_string of `base + suffix` entries, comma-joined; cut short with the
// host's ellipsis when `truncated`.
function list(base, suffixes, truncated) {
    var out = [];
    for (var i = 0; i < suffixes.length; i++) out.push(base + suffixes[i]);
    return out.join(', ') + (truncated ? ', …' : '');
}

function explorerWith(H, effects) {
    return H.specs.explorer({
        timeBonus: 100,
        skills: [{ id: 'Skill', level: 1, levelVector: [effects] }]
    });
}

function rateOf(rates, task) {
    for (var i = 0; i < rates.length; i++) if (rates[i].enumVal === task) return rates[i];
    return null;
}

function rates(H, spec, code) {
    return H.Steward.core.specialists.eventTaskRates(spec, code || 'XMAS');
}

function assertRolls(rs, expected) {
    t.assert.strictEqual(rs.length, expected.length);
    for (var i = 0; i < expected.length; i++) near(rs[i].rolls, expected[i]);
}

// Same task on every skill: Long/EvenLonger/Prolonged buff tables, one effect
// each, as Chummy, Blacktree and Benevolent carry them.
function buffs(names, adds, chances) {
    var out = [];
    for (var i = 0; i < names.length; i++) {
        out.push(eff(names[i][0], 1, adds[i], chances ? chances[i] : 1, names[i][1]));
    }
    return out;
}

function chummy() {
    return buffs([
        ['FindTreasureLong',       'FindTreasure_ChummyExplorer_Buffs1'],
        ['FindTreasureEvenLonger', 'FindTreasure_ChummyExplorer_Buffs2'],
        ['FindTreasureProlonged',  'FindTreasure_ChummyExplorer_Buffs3']
    ], [1, 1, 2], [0.75, 1, 1]);
}

function ghost() {
    var out = [];
    var spec = [
        ['Long', 'FindTreasureLong', [0.7, 0.7, 0.35]],
        ['EvenLonger', 'FindTreasureEvenLonger', [0.85, 0.85, 0.42]],
        ['Prolonged', 'FindTreasureProlonged', [1, 1, 0.5]]
    ];
    var parts = ['Buff', 'Pumpkin', 'Page'];
    for (var i = 0; i < spec.length; i++) {
        for (var j = 0; j < parts.length; j++) {
            out.push(eff(spec[i][1], 1, 1, spec[i][2][j],
                'FindTreasure_GhostExplorer_' + spec[i][0] + '_' + parts[j]));
        }
    }
    return out;
}

// Lovely (event add 1) and Bewitching (event add 2): per task a Soccer table
// pair, the standard event table at -1 and the Lovely event table.
function lovely(lovelyEventAdd) {
    var out = [];
    for (var i = 0; i < TASKS.length; i++) {
        var T = TASKS[i], type = 'FindTreasure' + T;
        var edge = (T === 'Short' || T === 'Prolonged');
        out.push(eff(type, 1, -2, 1, edge
            ? type + ', ' + type + '_SoccerResources'
            : type + '_SoccerResources'));
        out.push(eff(type, 1, 2, 1, edge
            ? 'FindTreasure_Lovely_' + T + ', FindTreasure_Lovely_' + T + '_SoccerResources'
            : 'FindTreasure_Lovely_' + T + '_SoccerResources'));
        out.push(eff(type, 1, -1, 1,
            list(type, ['_Easter', '_XMAS', '_SoccerBalls', '_Halloween', '_Valentine'], true)));
        out.push(eff(type, 1, lovelyEventAdd, 1,
            list('FindTreasure_Lovely_' + T,
                ['_Easter', '_XMAS', '_SoccerBalls', '_Halloween', '_Valentine'], true)));
    }
    out.push(eff('FindTreasureBeanACollada', 1, -1, 1, 'FindTreasureBeanACollada'));
    out.push(eff('FindTreasureBeanACollada', 1, 2, 1, 'FindTreasureBeanACollada_Lovely'));
    return out;
}

// A multiplier on the given tasks, listing the event tables as the host does.
function mult(tasks, m, suffixes) {
    var out = [];
    for (var i = 0; i < tasks.length; i++) {
        var type = 'FindTreasure' + tasks[i];
        out.push(eff(type, m, 0, 1, list(type, suffixes, true)));
    }
    return out;
}

var SUFFIXES = ['', '_RedNose', '_XMAS', '_Easter', '_SoccerResources', '_SoccerBalls', '_Halloween'];
var SUFFIXES_NO_PLAIN = ['_Easter', '_XMAS', '_SoccerResources', '_SoccerBalls', '_Halloween', '_RedNose'];

t.test('a plain explorer is sent on Medium with one roll and no bonus rolls', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = H.specs.explorer({ timeBonus: 100 });
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Medium);
    var rs = rates(H, spec);
    t.assert.strictEqual(rs.length, 5);
    for (var i = 0; i < rs.length; i++) {
        t.assert.strictEqual(rs[i].rolls, 1);
        t.assert.strictEqual(rs[i].bonusRolls, 0);
    }
});

t.test('Chummy is sent on Prolonged for the bonus rolls of its buff tables', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, chummy());
    var rs = rates(H, spec);
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Prolonged);
    near(rateOf(rs, T.Long).bonusRolls, 0.75);
    near(rateOf(rs, T.EvenLonger).bonusRolls, 1);
    near(rateOf(rs, T.Prolonged).bonusRolls, 2);
    near(rateOf(rs, T.Medium).bonusRolls, 0);
    assertRolls(rs, [1, 1, 1, 1, 1]);
});

t.test('Ghost is sent on Prolonged with 2.5 bonus rolls', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, ghost());
    t.assert.strictEqual(ghost().length, 9);
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Prolonged);
    var rs = rates(H, spec);
    near(rateOf(rs, T.Long).bonusRolls, 1.75);
    near(rateOf(rs, T.EvenLonger).bonusRolls, 2.12);
    near(rateOf(rs, T.Prolonged).bonusRolls, 2.5);
});

t.test('Blacktree keeps Long on a tie of bonus rolls and items per hour', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, buffs([
        ['FindTreasureLong',       'FindTreasure_BlacktreeExplorer_Buffs1'],
        ['FindTreasureEvenLonger', 'FindTreasure_BlacktreeExplorer_Buffs2'],
        ['FindTreasureProlonged',  'FindTreasure_BlacktreeExplorer_Buffs3']
    ], [1, 1, 1]));
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Long);
});

t.test('Benevolent is sent on EvenLonger, the faster of its two buff searches', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, buffs([
        ['FindTreasureEvenLonger', 'FindTreasure_Benevolent_Buffs1'],
        ['FindTreasureProlonged',  'FindTreasure_Benevolent_Buffs2']
    ], [1, 1]));
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.EvenLonger);
});

t.test('Zoe, Keener and Pirate add no rolls and stay on Medium', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var cases = [
        [eff('', 1, 1, 1, 'FindTreasure_Zoe_Buffs'),
         eff('', 1, 1, 1, 'FindTreasure_Zoe_Adventures'),
         eff('', 1, 1, 1, 'FindAdventure_Zoe_Buffs')],
        [eff('', 1, 2, 1, 'IntrepidLoot')],
        [eff('', 1, 1, 1, 'FindTreasure_Pirate_Buffs'),
         { type_string: 'FindTreasureMedium', modifier_string: 'ChangeLootCount',
           multiplier: 2, adder: 0, chance: 1,
           name_string: list('FindTreasureMedium', ['', '_XMAS'], true) },
         { type_string: 'FindTreasureLong', modifier_string: 'ChangeLootCount',
           multiplier: 2, adder: 0, chance: 1,
           name_string: list('FindTreasureLong', ['', '_XMAS'], true) }]
    ];
    for (var c = 0; c < cases.length; c++) {
        var spec = explorerWith(H, cases[c]);
        t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Medium);
        var rs = rates(H, spec);
        for (var i = 0; i < rs.length; i++) {
            t.assert.strictEqual(rs[i].rolls, 1);
            t.assert.strictEqual(rs[i].bonusRolls, 0);
        }
        if (c === 2) {
            // The loot count is not a roll: it doubles the items of the two
            // listed sizes and leaves the others alone.
            var base = rates(H, H.specs.explorer({ timeBonus: 100 }));
            near(rateOf(rs, T.Medium).perHour, 2 * rateOf(base, T.Medium).perHour);
            near(rateOf(rs, T.Long).perHour, 2 * rateOf(base, T.Long).perHour);
            near(rateOf(rs, T.Short).perHour, rateOf(base, T.Short).perHour);
        }
    }
});

t.test('a shorter Medium search outside the band beats the bonus rolls', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var faster = { type_string: 'FindTreasureMedium', modifier_string: 'searchtime',
                   value: 0, multiplier: 0.8, adder: 0 };
    var spec = H.specs.explorer({
        timeBonus: 100,
        skills: [
            { id: 'Chummy', level: 1, levelVector: [chummy()] },
            { id: 'Quick',  level: 1, levelVector: [[faster]] }
        ]
    });
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Medium);
});

t.test('Lovely counts one roll and Bewitching two on every search', function () {
    var H = bootEvent();
    t.assert.strictEqual(lovely(1).length, 22);
    t.assert.strictEqual(lovely(2).length, 22);
    assertRolls(rates(H, explorerWith(H, lovely(1))), [1, 1, 1, 1, 1]);
    assertRolls(rates(H, explorerWith(H, lovely(2))), [2, 2, 2, 2, 2]);
});

t.test('a negative standard-table adder floors the rolls at 0', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, [eff('FindTreasureMedium', 1, -3, 1,
        list('FindTreasureMedium', ['', '_XMAS'], false))]);
    var rs = rates(H, spec);
    t.assert.strictEqual(rateOf(rs, T.Medium).rolls, 0);
    t.assert.strictEqual(rateOf(rs, T.Short).rolls, 1);
});

t.test('Fluffy counts 5 rolls under XMAS', function () {
    var H = bootEvent();
    var spec = explorerWith(H, mult(TASKS, 5, SUFFIXES_NO_PLAIN));
    assertRolls(rates(H, spec), [5, 5, 5, 5, 5]);
});

t.test('a truncated list showing other events counts as listing the live one', function () {
    var H = bootHW();
    var shown = ['_Easter', '_XMAS', '_RedNose'];
    var cut = explorerWith(H, mult(TASKS, 5, shown));
    assertRolls(rates(H, cut, 'HW'), [5, 5, 5, 5, 5]);

    var whole = [];
    for (var i = 0; i < TASKS.length; i++) {
        var type = 'FindTreasure' + TASKS[i];
        whole.push(eff(type, 5, 0, 1, list(type, shown, false)));
    }
    assertRolls(rates(H, explorerWith(H, whole), 'HW'), [1, 1, 1, 1, 1]);
});

t.test('Snowy counts 4 rolls under XMAS and ignores its plain-only table', function () {
    var H = bootEvent();
    var effects = mult(TASKS, 4, SUFFIXES_NO_PLAIN);
    for (var i = 0; i < TASKS.length; i++) {
        var type = 'FindTreasure' + TASKS[i];
        effects.push(eff(type, 2, 0, 1, type));
    }
    assertRolls(rates(H, explorerWith(H, effects)), [4, 4, 4, 4, 4]);
});

t.test('Humble counts 6 rolls on Short and Medium only', function () {
    var H = bootEvent();
    var spec = explorerWith(H, mult(['Short', 'Medium'], 6, SUFFIXES));
    assertRolls(rates(H, spec), [6, 6, 1, 1, 1]);
});

t.test('Romantic is sent on Long with 12 rolls on Long, EvenLonger and Prolonged', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, mult(['Long', 'EvenLonger', 'Prolonged'], 12, SUFFIXES));
    assertRolls(rates(H, spec), [1, 1, 12, 12, 12]);
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Long);
});

t.test('Courageous counts 2 rolls on every search', function () {
    var H = bootEvent();
    var spec = explorerWith(H, mult(TASKS, 2, SUFFIXES));
    assertRolls(rates(H, spec), [2, 2, 2, 2, 2]);
});

t.test('a search time multiplier without a task type shortens every search', function () {
    var H = bootEvent();
    var plain = rates(H, H.specs.explorer({ timeBonus: 100 }));
    var spec = explorerWith(H, [{ type_string: '', modifier_string: 'searchtime',
        value: 0, multiplier: 0.5, adder: 0 }]);
    var rs = rates(H, spec);
    for (var i = 0; i < rs.length; i++) {
        near(rs[i].duration, plain[i].duration / 2);
        t.assert.strictEqual(rs[i].rolls, 1);
    }
});

t.test('estimateEventItems counts the task each explorer is sent on', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var S = H.Steward.core.specialists;
    var plain = H.specs.explorer({ timeBonus: 100 });
    var withChummy = explorerWith(H, chummy());
    S.byTypeRead = function () { return H.Steward.kernel.read.ok([plain, withChummy]); };
    var est = S.estimateEventItems(TREASURE_END - 10 * HOUR);
    t.assert.strictEqual(est.code, 'XMAS');
    t.assert.strictEqual(est.counted, 2);
    near(est.perHour, rateOf(rates(H, plain), T.Medium).perHour
        + rateOf(rates(H, withChummy), T.Prolonged).perHour);
});

t.test('chooseTask sends Chummy on Prolonged during the event', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, chummy());
    t.assert.strictEqual(H.Steward.core.specialists.chooseTask(spec).task, T.Prolonged);
});

// --- loot count traits (ChangeLootCount) ---------------------------------------

// A ChangeLootCount effect listing the event's standard table for one size.
function countEff(task, mul, chance, suffixes) {
    var type = 'FindTreasure' + task;
    return {
        type_string: type, modifier_string: 'ChangeLootCount',
        multiplier: mul, adder: 0, chance: chance,
        name_string: list(type, suffixes || ['', '_XMAS'], true)
    };
}

function countOnAll(mul, chance) {
    var out = [];
    for (var i = 0; i < TASKS.length; i++) out.push(countEff(TASKS[i], mul, chance));
    return out;
}

function plainRates(H) {
    return rates(H, H.specs.explorer({ timeBonus: 100 }));
}

function assertScaled(H, spec, factor) {
    var base = plainRates(H);
    var rs = rates(H, spec);
    t.assert.strictEqual(rs.length, base.length);
    for (var i = 0; i < rs.length; i++) near(rs[i].perHour, base[i].perHour * factor);
}

t.test('sturdyShovel L3 raises every event rate by x1.09', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var spec = explorerWith(H, countOnAll(1.09, 1));
    assertScaled(H, spec, 1.09);
    t.assert.strictEqual(H.Steward.core.specialists.bestTaskForEvent(spec, 'XMAS'), T.Medium);
});

t.test('Pirate, Adventurous, Bold and Scared multiply on all five sizes and keep the pick', function () {
    var H = bootEvent();
    var S = H.Steward.core.specialists;
    var base = S.bestTaskForEvent(H.specs.explorer({ timeBonus: 100 }), 'XMAS');
    var factors = [2, 1.5, 1.5, 4];
    for (var f = 0; f < factors.length; f++) {
        var spec = explorerWith(H, countOnAll(factors[f], 1));
        assertScaled(H, spec, factors[f]);
        t.assert.strictEqual(S.bestTaskForEvent(spec, 'XMAS'), base);
    }
});

t.test('a loot count listing only Long moves the pick to Long', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var S = H.Steward.core.specialists;
    var spec = explorerWith(H, [countEff('Long', 2, 1)]);
    t.assert.strictEqual(S.bestTaskForEvent(H.specs.explorer({ timeBonus: 100 }), 'XMAS'), T.Medium);
    t.assert.strictEqual(S.bestTaskForEvent(spec, 'XMAS'), T.Long);
});

t.test('lootWagon, heroOre, powderSack and ChangeLootChance skills leave the event rate unchanged', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var cases = [
        [countEff('Medium', 3, 1, [''])],
        [countEff('Medium', 3, 1, ['', '_Lovely'])],
        [{ type_string: 'FindTreasureMedium', modifier_string: 'ChangeLootChance',
           multiplier: 1, adder: 8, chance: 1,
           name_string: list('FindTreasureMedium', ['', '_XMAS'], true) },
         { type_string: 'FindTreasureMedium', modifier_string: 'ChangeLootChance',
           multiplier: 1, adder: 5, chance: 1, name_string: 'FindTreasureMedium' },
         { type_string: 'FindTreasureMedium', modifier_string: 'ChangeLootChance',
           multiplier: 1, adder: 30, chance: 1, name_string: 'FindTreasureMedium' }]
    ];
    var base = rateOf(plainRates(H), T.Medium).perHour;
    for (var c = 0; c < cases.length; c++) {
        var rs = rates(H, explorerWith(H, cases[c]));
        near(rateOf(rs, T.Medium).perHour, base);
    }
});

t.test('loot count on two effects multiplies; chance 0.5 halves the gain', function () {
    var H = bootEvent();
    var T = H.Steward.ExplorerTask;
    var base = rateOf(plainRates(H), T.Medium).perHour;
    var two = explorerWith(H, [countEff('Medium', 2, 1), countEff('Medium', 1.09, 1)]);
    near(rateOf(rates(H, two), T.Medium).perHour, base * 2.18);
    var half = explorerWith(H, [countEff('Medium', 2, 0.5)]);
    near(rateOf(rates(H, half), T.Medium).perHour, base * 1.5);
});
