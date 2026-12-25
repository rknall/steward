'use strict';

// pickTask against the player level: without an event it returns the longest
// search of the trait family the level allows and ignores a default task above
// the level. A level that leaves no unskilled search (unreadable, or below the
// first gate) lists every search.

var t = require('../runner');
var harness = require('../harness');

var KIND = 42;

// level may be 0, so it is returned as given. mainSettings are the host settings.
function boot(level, mainSettings) {
    var H = harness.boot({ sections: ['kernel', 'core'], host: { mainSettings: mainSettings } });
    H.host.game.player = { GetPlayerLevel: function () { return level; } };
    return H;
}

// A search-time skill on `effect` gives the family its type_string names.
function traited(H, effect) {
    return H.specs.explorer({
        kind: KIND,
        skills: [{
            id: 500,
            level: 1,
            levelVector: [[{ modifier_string: 'searchtime', multiplier: 0.5, type_string: effect }]]
        }]
    });
}

function treasure(H) { return traited(H, 'FindTreasure'); }
function adventurer(H) { return traited(H, 'FindAdventureZone'); }
function vanilla(H) { return H.specs.explorer({ kind: KIND }); }

// Replaces the skill tree only, so a trait stays in place.
function grant(spec, skillId) {
    spec.getSkillTree = function () {
        return {
            getItems_vector: function () {
                return [{
                    getId:    function () { return skillId; },
                    getLevel: function () { return 1; }
                }];
            }
        };
    };
    return spec;
}

function pick(H, spec) {
    return H.Steward.core.specialists.pickTask(spec);
}

function setDefault(H, task) {
    H.settings.write('explorers', { defaultTask: task });
}

// Each row is [level, ExplorerTask key].
function checkRows(make, rows) {
    for (var i = 0; i < rows.length; i++) {
        var H = boot(rows[i][0]);
        t.assert.strictEqual(pick(H, make(H)), H.Steward.ExplorerTask[rows[i][1]], 'level ' + rows[i][0]);
    }
}

t.test('the fixtures carry the trait family they stand for', function () {
    var H = boot(60);
    var family = H.Steward.core.specialists.familyFromBias;
    t.assert.strictEqual(family(treasure(H)), 'treasure');
    t.assert.strictEqual(family(adventurer(H)), 'adventure');
    t.assert.strictEqual(family(vanilla(H)), null);
});

var TREASURE_ROWS = [
    [8, 'Short'], [19, 'Short'], [20, 'Medium'], [39, 'Long'], [40, 'EvenLonger'],
    [53, 'EvenLonger'], [54, 'Prolonged'], [55, 'Prolonged'], [60, 'Prolonged']
];

t.test('a treasure trait gets the longest treasure search of the level', function () {
    checkRows(treasure, TREASURE_ROWS);
});

t.test('no trait gets the longest treasure search of the level', function () {
    checkRows(vanilla, TREASURE_ROWS);
});

t.test('an adventure trait gets the longest adventure search of the level', function () {
    checkRows(adventurer, [
        [26, 'AdventureZoneShort'], [41, 'AdventureZoneMedium'], [42, 'AdventureZoneLong'],
        [55, 'AdventureZoneLong'], [56, 'AdventureZoneVeryLong'], [60, 'AdventureZoneVeryLong']
    ]);
});

t.test('an adventure trait below the adventure levels gets a treasure search', function () {
    checkRows(adventurer, [[25, 'Medium'], [8, 'Short']]);
});

t.test('level 0 and a level below every gate keep the longest search and the default task', function () {
    var levels = [0, 5];
    for (var i = 0; i < levels.length; i++) {
        var H = boot(levels[i]);
        var T = H.Steward.ExplorerTask;
        var msg = 'level ' + levels[i];
        t.assert.strictEqual(pick(H, treasure(H)), T.Prolonged, msg);
        t.assert.strictEqual(pick(H, vanilla(H)), T.Prolonged, msg);
        t.assert.strictEqual(pick(H, adventurer(H)), T.AdventureZoneVeryLong, msg);
        setDefault(H, T.Medium);
        t.assert.strictEqual(pick(H, treasure(H)), T.Medium, msg);
        t.assert.strictEqual(pick(H, vanilla(H)), T.Medium, msg);
    }
});

t.test('a learned skill search does not shorten the list at level 0', function () {
    var H = boot(0);
    var T = H.Steward.ExplorerTask;
    var id = H.Steward.ExplorerSkill.TravellingErudite;
    t.assert.strictEqual(pick(H, grant(vanilla(H), id)), T.Prolonged);
    t.assert.strictEqual(pick(H, grant(adventurer(H), id)), T.AdventureZoneVeryLong);
});

t.test('a player without GetPlayerLevel behaves as level 0', function () {
    var H = boot(60);
    H.host.game.player = {};
    var T = H.Steward.ExplorerTask;
    t.assert.strictEqual(pick(H, treasure(H)), T.Prolonged);
    t.assert.strictEqual(pick(H, vanilla(H)), T.Prolonged);
    t.assert.strictEqual(pick(H, adventurer(H)), T.AdventureZoneVeryLong);
});

t.test('a treasure trait uses the default task at its level and ignores it below', function () {
    var rows = [[32, 'Long'], [31, 'Medium']];
    for (var i = 0; i < rows.length; i++) {
        var H = boot(rows[i][0]);
        setDefault(H, H.Steward.ExplorerTask.Long);
        t.assert.strictEqual(pick(H, treasure(H)), H.Steward.ExplorerTask[rows[i][1]], 'level ' + rows[i][0]);
    }
});

t.test('no trait uses the default task at its level and ignores it below', function () {
    var rows = [[42, 'AdventureZoneLong'], [41, 'EvenLonger']];
    for (var i = 0; i < rows.length; i++) {
        var H = boot(rows[i][0]);
        setDefault(H, H.Steward.ExplorerTask.AdventureZoneLong);
        t.assert.strictEqual(pick(H, vanilla(H)), H.Steward.ExplorerTask[rows[i][1]], 'level ' + rows[i][0]);
    }
});

t.test('an ignored default task leaves the host global default in force', function () {
    var H = boot(45, { explDefTask: '1,1' });
    setDefault(H, H.Steward.ExplorerTask.AdventureZoneVeryLong);
    t.assert.strictEqual(pick(H, vanilla(H)), H.Steward.ExplorerTask.Medium);
});

t.test('a treasure trait with a learned skill search keeps it at any level', function () {
    var names = ['TravellingErudite', 'BeanACollada'];
    var levels = [0, 30, 60];
    for (var n = 0; n < names.length; n++) {
        for (var i = 0; i < levels.length; i++) {
            var H = boot(levels[i]);
            var spec = grant(treasure(H), H.Steward.ExplorerSkill[names[n]]);
            t.assert.strictEqual(pick(H, spec), H.Steward.ExplorerTask[names[n]],
                names[n] + ' at level ' + levels[i]);
        }
    }
});

t.test('a skill search as default task needs the skill', function () {
    var H = boot(60);
    var T = H.Steward.ExplorerTask;
    setDefault(H, T.TravellingErudite);
    var skilled = grant(vanilla(H), H.Steward.ExplorerSkill.TravellingErudite);
    t.assert.strictEqual(pick(H, skilled), T.TravellingErudite);
    t.assert.strictEqual(pick(H, vanilla(H)), T.Prolonged);
});

t.test('a kind set picks its longest runnable search when the default task is ignored', function () {
    var H = boot(45);
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var kinds = {};
    kinds[KIND] = { tasks: [T.Long, T.AdventureZoneLong], events: false };
    H.settings.write('explorers', { defaultTask: T.AdventureZoneVeryLong, kinds: kinds });
    t.assert.strictEqual(c.chooseTask(vanilla(H)).task, T.Long);

    kinds[KIND] = { tasks: [T.Long, T.Prolonged], events: false };
    H.settings.write('explorers', { kinds: kinds });
    t.assert.strictEqual(c.chooseTask(vanilla(H)).task, T.Long);
});
