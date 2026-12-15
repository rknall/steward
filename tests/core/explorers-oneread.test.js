'use strict';

// One read per host member in the explorer rating path (eventTaskRates and
// biasFromTrait). The AIR bridge can show a member as a function and then
// lose it on the next read, so each member is read once into a local. Per
// member: (a) the good path reads it exactly once, (b) a member gone on the
// first read gives today's fallback with no throw and no warning, and the
// diag flag that tells a re-readable fallback from a structural one, (c) a
// member gone only after the first read still gives the good value.

var t = require('../runner');
var harness = require('../harness');
var specStubs = require('../stubs/specialists');

var HOUR = 3600000;

// Treasure searches in ms: Short 1h, Medium 2h, Long 4h, EvenLonger 8h,
// Prolonged 12h. With the XMAS values a plain explorer at time bonus 100
// makes 2.3 items/hour on Medium.
var SUBTASKS = [
    { subTaskID: 0, duration:  1 * HOUR, taskType_string: 'Short' },
    { subTaskID: 1, duration:  2 * HOUR, taskType_string: 'Medium' },
    { subTaskID: 2, duration:  4 * HOUR, taskType_string: 'Long' },
    { subTaskID: 3, duration:  8 * HOUR, taskType_string: 'EvenLonger' },
    { subTaskID: 6, duration: 12 * HOUR, taskType_string: 'Prolonged' }
];

var PLAIN = 2.3;     // Medium items/hour, plain explorer, time bonus 100
var DOUBLED = 4.6;   // the same with x2 rolls on the event's standard table

function boot() {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var em = H.host.game.gi.mEventManager;
    em.GetActiveEventNames = function () { return ['XMAS2026_Content', 'XMAS2026_Shop']; };
    em.GetEventStopDate = function () { return null; };
    H.host.game.def = function (name) {
        if (name === 'global') {
            return { specialistTaskDefinitions_vector: [null, { subtasks_vector: SUBTASKS }] };
        }
        return null;
    };
    H.clearLogs();
    return H;
}

function near(actual, expected) {
    t.assert.ok(Math.abs(actual - expected) <= 1e-6,
        'expected ' + actual + ' to be near ' + expected);
}

// x2 rolls on Medium's standard event table: a skill that is read changes
// the rate, a skill that is skipped leaves the plain rate.
function doubler() {
    return {
        type_string: 'FindTreasureMedium', modifier_string: 'ChangeLoottableRolls',
        multiplier: 2, adder: 0, chance: 1, name_string: ''
    };
}

// A treasure loot effect worth 1 in biasFromTrait's treasure score.
function treasureTrait() {
    return {
        type_string: 'FindTreasureMedium', modifier_string: 'ChangeLoottableRolls',
        multiplier: 1, adder: 1, chance: 1, name_string: ''
    };
}

function skilled(H, opts) {
    opts = opts || {};
    return H.specs.explorer({
        timeBonus: typeof opts.timeBonus === 'number' ? opts.timeBonus : 100,
        skills: [{ id: 'Skill', level: 1, levelVector: [[opts.effect || doubler()]] }]
    });
}

function plain(H, timeBonus) {
    return H.specs.explorer({ timeBonus: typeof timeBonus === 'number' ? timeBonus : 100 });
}

// The one Medium entry eventTaskRates returns for spec.
function medium(H, spec, diag) {
    var S = H.Steward;
    var rs = S.core.specialists.eventTaskRates(spec, 'XMAS', [S.ExplorerTask.Medium], diag);
    t.assert.strictEqual(rs.length, 1);
    return rs[0];
}

function warnings(H) {
    var n = 0;
    for (var i = 0; i < H.logs.length; i++) if (H.logs[i].level === 'warn') n++;
    return n;
}

function firstSkill(spec) {
    return spec.skills.getItems_vector()[0];
}

// Same entries with and without diag: no return value depends on it.
function sameWithoutDiag(H, spec, withDiag) {
    var bare = medium(H, spec);
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(bare)), JSON.parse(JSON.stringify(withDiag)));
}

// --- applySkills: skill.getLevel / skill.getDefinition ---------------------

['getLevel', 'getDefinition'].forEach(function (member) {
    t.test('skill.' + member + ' is read once per rated task', function () {
        var H = boot();
        var spec = skilled(H);
        var fa = specStubs.flipAfter(firstSkill(spec), member, 99);
        var d = {};
        near(medium(H, spec, d).perHour, DOUBLED);
        t.assert.strictEqual(fa.reads(), 1);
        t.assert.strictEqual(d.skill, undefined);
        t.assert.strictEqual(d.fallback, undefined);
    });

    t.test('skill.' + member + ' gone on its read skips the skill and flags it', function () {
        var H = boot();
        var spec = skilled(H);
        specStubs.flipAfter(firstSkill(spec), member, 0);
        var d = {};
        var r = medium(H, spec, d);
        near(r.perHour, medium(H, plain(H)).perHour);
        near(r.perHour, PLAIN);
        t.assert.strictEqual(d.skill, true);
        t.assert.strictEqual(d.fallback, true);
        t.assert.strictEqual(warnings(H), 0);
        sameWithoutDiag(H, spec, r);
    });

    t.test('skill.' + member + ' gone after its read keeps the good value', function () {
        var H = boot();
        var spec = skilled(H);
        specStubs.flipAfter(firstSkill(spec), member, 1);
        var d = {};
        near(medium(H, spec, d).perHour, DOUBLED);
        t.assert.strictEqual(d.fallback, undefined);
    });
});

t.test('a getLevel that is not a number flags the skill', function () {
    var H = boot();
    var spec = skilled(H);
    firstSkill(spec).getLevel = function () { return undefined; };
    var d = {};
    near(medium(H, spec, d).perHour, PLAIN);
    t.assert.strictEqual(d.skill, true);
    t.assert.strictEqual(d.fallback, true);
});

t.test('a getLevel of 0 is an unlearned skill, not a fallback', function () {
    var H = boot();
    var spec = skilled(H);
    firstSkill(spec).getLevel = function () { return 0; };
    var d = {};
    near(medium(H, spec, d).perHour, PLAIN);
    t.assert.strictEqual(d.skill, undefined);
    t.assert.strictEqual(d.fallback, undefined);
});

t.test('a getDefinition that throws flags the skill', function () {
    var H = boot();
    var spec = skilled(H);
    firstSkill(spec).getDefinition = function () { throw new Error('bridge'); };
    var d = {};
    near(medium(H, spec, d).perHour, PLAIN);
    t.assert.strictEqual(d.skill, true);
    t.assert.strictEqual(d.fallback, true);
});

// --- allSpecSkills: spec.getSkillTree / tree.getItems_vector ---------------

// A spec whose doubler skill comes only from its skill tree, with one fixed
// tree object so a member on it can be watched.
function withTree(H) {
    var spec = plain(H);
    var skill = specStubs.skill({ id: 'Tree', level: 1, levelVector: [[doubler()]] });
    var tree = { getItems_vector: function () { return [skill]; } };
    spec.getSkillTree = function () { return tree; };
    return { spec: spec, tree: tree };
}

t.test('spec.getSkillTree is read once', function () {
    var H = boot();
    var w = withTree(H);
    var fa = specStubs.flipAfter(w.spec, 'getSkillTree', 99);
    var d = {};
    near(medium(H, w.spec, d).perHour, DOUBLED);
    t.assert.strictEqual(fa.reads(), 1);
    t.assert.strictEqual(d.fallback, undefined);
});

t.test('spec.getSkillTree gone leaves the tree skills out, silently', function () {
    var H = boot();
    var w = withTree(H);
    specStubs.flipAfter(w.spec, 'getSkillTree', 0);
    var d = {};
    var r = medium(H, w.spec, d);
    near(r.perHour, PLAIN);
    t.assert.strictEqual(d.skills, undefined);
    t.assert.strictEqual(d.fallback, undefined);
    t.assert.strictEqual(warnings(H), 0);
    sameWithoutDiag(H, w.spec, r);
});

t.test('spec.getSkillTree gone after its read keeps the tree skills', function () {
    var H = boot();
    var w = withTree(H);
    specStubs.flipAfter(w.spec, 'getSkillTree', 1);
    near(medium(H, w.spec, {}).perHour, DOUBLED);
});

t.test('tree.getItems_vector is read once', function () {
    var H = boot();
    var w = withTree(H);
    var fa = specStubs.flipAfter(w.tree, 'getItems_vector', 99);
    near(medium(H, w.spec, {}).perHour, DOUBLED);
    t.assert.strictEqual(fa.reads(), 1);
});

t.test('tree.getItems_vector gone leaves the tree skills out, silently', function () {
    var H = boot();
    var w = withTree(H);
    specStubs.flipAfter(w.tree, 'getItems_vector', 0);
    var d = {};
    var r = medium(H, w.spec, d);
    near(r.perHour, PLAIN);
    t.assert.strictEqual(d.skills, undefined);
    t.assert.strictEqual(d.fallback, undefined);
    t.assert.strictEqual(warnings(H), 0);
    sameWithoutDiag(H, w.spec, r);
});

t.test('tree.getItems_vector gone after its read keeps the tree skills', function () {
    var H = boot();
    var w = withTree(H);
    specStubs.flipAfter(w.tree, 'getItems_vector', 1);
    near(medium(H, w.spec, {}).perHour, DOUBLED);
});

t.test('a throwing tree.getItems_vector flags the skill list', function () {
    var H = boot();
    var w = withTree(H);
    w.tree.getItems_vector = function () { throw new Error('bridge'); };
    var d = {};
    var r = medium(H, w.spec, d);
    near(r.perHour, PLAIN);
    t.assert.strictEqual(d.skills, true);
    t.assert.strictEqual(d.fallback, true);
    sameWithoutDiag(H, w.spec, r);
});

// --- allSpecSkills: spec.skills.getItems_vector ----------------------------

t.test('spec.skills.getItems_vector is read once by the rating', function () {
    var H = boot();
    var spec = skilled(H);
    var fa = specStubs.flipAfter(spec.skills, 'getItems_vector', 99);
    near(medium(H, spec, {}).perHour, DOUBLED);
    t.assert.strictEqual(fa.reads(), 1);
});

t.test('spec.skills.getItems_vector gone leaves the dynamic skills out, silently', function () {
    var H = boot();
    var spec = skilled(H);
    specStubs.flipAfter(spec.skills, 'getItems_vector', 0);
    var d = {};
    var r = medium(H, spec, d);
    near(r.perHour, PLAIN);
    t.assert.strictEqual(d.skills, undefined);
    t.assert.strictEqual(d.fallback, undefined);
    t.assert.strictEqual(warnings(H), 0);
    sameWithoutDiag(H, spec, r);
});

t.test('spec.skills.getItems_vector gone after its read keeps the dynamic skills', function () {
    var H = boot();
    var spec = skilled(H);
    specStubs.flipAfter(spec.skills, 'getItems_vector', 1);
    near(medium(H, spec, {}).perHour, DOUBLED);
});

// --- biasFromTrait: spec.skills.getItems_vector and the trait members ------

function bias(H, spec) {
    return H.Steward.core.specialists.biasFromTrait(spec, { activeEvents: null });
}

t.test('biasFromTrait reads spec.skills.getItems_vector once', function () {
    var H = boot();
    var spec = skilled(H, { effect: treasureTrait() });
    var fa = specStubs.flipAfter(spec.skills, 'getItems_vector', 99);
    near(bias(H, spec).treasure, 1);
    t.assert.strictEqual(fa.reads(), 1);
});

t.test('biasFromTrait with spec.skills.getItems_vector gone scores nothing', function () {
    var H = boot();
    var spec = skilled(H, { effect: treasureTrait() });
    specStubs.flipAfter(spec.skills, 'getItems_vector', 0);
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(bias(H, spec))),
        { treasure: 0, adventure: 0, deposit: 0, other: 0 });
    t.assert.strictEqual(warnings(H), 0);
});

t.test('biasFromTrait with spec.skills.getItems_vector gone after its read scores the trait', function () {
    var H = boot();
    var spec = skilled(H, { effect: treasureTrait() });
    specStubs.flipAfter(spec.skills, 'getItems_vector', 1);
    near(bias(H, spec).treasure, 1);
});

['getId', 'getLevel', 'getDefinition'].forEach(function (member) {
    t.test('biasFromTrait reads trait.' + member + ' once per trait', function () {
        var H = boot();
        var spec = skilled(H, { effect: treasureTrait() });
        var fa = specStubs.flipAfter(firstSkill(spec), member, 99);
        near(bias(H, spec).treasure, 1);
        t.assert.strictEqual(fa.reads(), 1);
    });

    t.test('biasFromTrait with trait.' + member + ' gone falls back without a throw', function () {
        var H = boot();
        var spec = skilled(H, { effect: treasureTrait() });
        specStubs.flipAfter(firstSkill(spec), member, 0);
        // A missing id reads -1, which is not the premium buff, so the trait
        // still scores; a missing level or definition skips the trait.
        near(bias(H, spec).treasure, member === 'getId' ? 1 : 0);
        t.assert.strictEqual(warnings(H), 0);
    });

    t.test('biasFromTrait with trait.' + member + ' gone after its read scores the trait', function () {
        var H = boot();
        var spec = skilled(H, { effect: treasureTrait() });
        specStubs.flipAfter(firstSkill(spec), member, 1);
        near(bias(H, spec).treasure, 1);
    });
});

// --- timeBonusOf: spec.GetSpecialistDescription / desc.GetTimeBonus --------

t.test('spec.GetSpecialistDescription is read once', function () {
    var H = boot();
    var spec = plain(H, 200);
    var fa = specStubs.flipAfter(spec, 'GetSpecialistDescription', 99);
    var d = {};
    t.assert.strictEqual(medium(H, spec, d).timeBonus, 200);
    t.assert.strictEqual(fa.reads(), 1);
    t.assert.strictEqual(d.timeBonus, undefined);
    t.assert.strictEqual(d.speedDefault, undefined);
});

t.test('spec.GetSpecialistDescription gone gives 100 and a re-readable flag', function () {
    var H = boot();
    var spec = plain(H, 200);
    specStubs.flipAfter(spec, 'GetSpecialistDescription', 0);
    var d = {};
    var r = medium(H, spec, d);
    t.assert.strictEqual(r.timeBonus, 100);
    t.assert.strictEqual(d.timeBonus, true);
    t.assert.strictEqual(d.fallback, true);
    t.assert.strictEqual(d.speedDefault, undefined);
    t.assert.strictEqual(warnings(H), 0);
    sameWithoutDiag(H, spec, r);
});

t.test('spec.GetSpecialistDescription gone after its read keeps the bonus', function () {
    var H = boot();
    var spec = plain(H, 200);
    specStubs.flipAfter(spec, 'GetSpecialistDescription', 1);
    t.assert.strictEqual(medium(H, spec, {}).timeBonus, 200);
});

t.test('a ghosted explorer gives 100 and a re-readable flag', function () {
    var H = boot();
    var spec = plain(H, 200);
    specStubs.ghost(spec);
    var d = {};
    t.assert.strictEqual(medium(H, spec, d).timeBonus, 100);
    t.assert.strictEqual(d.timeBonus, true);
    t.assert.strictEqual(d.fallback, true);
    t.assert.strictEqual(d.speedDefault, undefined);
});

// One fixed description object, so a member on it can be watched.
function fixedDesc(spec) {
    var desc = spec.GetSpecialistDescription();
    spec.GetSpecialistDescription = function () { return desc; };
    return desc;
}

t.test('desc.GetTimeBonus is read once', function () {
    var H = boot();
    var spec = plain(H, 200);
    var fa = specStubs.flipAfter(fixedDesc(spec), 'GetTimeBonus', 99);
    t.assert.strictEqual(medium(H, spec, {}).timeBonus, 200);
    t.assert.strictEqual(fa.reads(), 1);
});

t.test('desc.GetTimeBonus gone gives 100 and the structural flag only', function () {
    var H = boot();
    var spec = plain(H, 200);
    specStubs.flipAfter(fixedDesc(spec), 'GetTimeBonus', 0);
    var d = {};
    var r = medium(H, spec, d);
    t.assert.strictEqual(r.timeBonus, 100);
    t.assert.strictEqual(d.speedDefault, true);
    t.assert.strictEqual(d.timeBonus, undefined);
    t.assert.strictEqual(d.fallback, undefined);
    t.assert.strictEqual(warnings(H), 0);
    sameWithoutDiag(H, spec, r);
});

t.test('desc.GetTimeBonus gone after its read keeps the bonus', function () {
    var H = boot();
    var spec = plain(H, 200);
    specStubs.flipAfter(fixedDesc(spec), 'GetTimeBonus', 1);
    t.assert.strictEqual(medium(H, spec, {}).timeBonus, 200);
});

t.test('a throwing or non-positive GetTimeBonus gives 100 and a re-readable flag', function () {
    var H = boot();
    var bad = [function () { throw new Error('bridge'); }, function () { return 0; },
               function () { return 'fast'; }];
    for (var i = 0; i < bad.length; i++) {
        var spec = plain(H, 200);
        fixedDesc(spec).GetTimeBonus = bad[i];
        var d = {};
        t.assert.strictEqual(medium(H, spec, d).timeBonus, 100);
        t.assert.strictEqual(d.timeBonus, true);
        t.assert.strictEqual(d.fallback, true);
        t.assert.strictEqual(d.speedDefault, undefined);
    }
});
