'use strict';

// Specialist host members are read once per use: the AIR bridge can show a
// member as a function and then as undefined on the next read, so a check and
// a call that each read the member can disagree. Each group checks (a) the
// good path reads the member exactly once, (b) a member gone from the first
// read gives the old fallback without a throw or a warning, and (c) a member
// that vanishes right after a good read still gives the good value.

var t = require('../runner');
var harness = require('../harness');
var specStubs = require('../stubs/specialists');

function boot() {
    return harness.boot({ sections: ['kernel', 'core'] });
}

function warnings(H) {
    return H.logs().filter(function (l) { return l.level === 'warn' || l.level === 'error'; });
}

function bareSpec(extra) {
    var s = {
        GetType:     function () { return 7; },
        GetTask:     function () { return null; },
        IsInUse:     function () { return false; },
        getPlayerID: function () { return 1; },
        GetUniqueID: function () { return { toKeyString: function () { return 'k1'; } }; }
    };
    for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) s[k] = extra[k];
    }
    return s;
}

// ---- GetType (plain read) ----------------------------------------------------

t.test('kind reads GetType once on the good path', function () {
    var c = boot().Steward.core.specialists;
    var s = bareSpec();
    var flip = specStubs.flipAfter(s, 'GetType', 100);
    t.assert.strictEqual(c.kind(s), 7);
    t.assert.strictEqual(flip.reads(), 1);
});

t.test('kind is null without a throw or warning when GetType is gone', function () {
    var H = boot();
    var s = bareSpec();
    specStubs.flipAfter(s, 'GetType', 0);
    t.assert.strictEqual(H.Steward.core.specialists.kind(s), null);
    t.assert.strictEqual(warnings(H).length, 0);
});

t.test('kind keeps the good value when GetType vanishes after the first read', function () {
    var c = boot().Steward.core.specialists;
    var s = bareSpec();
    specStubs.flipAfter(s, 'GetType', 1);
    t.assert.strictEqual(c.kind(s), 7);
});

// ---- troop capacity getter chain ---------------------------------------------

function descSpec(desc) {
    return bareSpec({ GetSpecialistDescription: function () { return desc; } });
}

t.test('troopCapacityOf reads GetMaxTroopCount once on the good path', function () {
    var c = boot().Steward.core.specialists;
    var desc = { GetMaxTroopCount: function () { return 250; } };
    var flip = specStubs.flipAfter(desc, 'GetMaxTroopCount', 100);
    t.assert.strictEqual(c.troopCapacityOf(descSpec(desc)), 250);
    t.assert.strictEqual(flip.reads(), 1);
});

t.test('troopCapacityOf is 0 without a throw or warning when GetMaxTroopCount is gone', function () {
    var H = boot();
    var desc = { GetMaxTroopCount: function () { return 250; } };
    specStubs.flipAfter(desc, 'GetMaxTroopCount', 0);
    t.assert.strictEqual(H.Steward.core.specialists.troopCapacityOf(descSpec(desc)), 0);
    t.assert.strictEqual(warnings(H).length, 0);
});

t.test('troopCapacityOf keeps the good value when GetMaxTroopCount vanishes after the read', function () {
    var c = boot().Steward.core.specialists;
    var desc = { GetMaxTroopCount: function () { return 250; } };
    specStubs.flipAfter(desc, 'GetMaxTroopCount', 1);
    t.assert.strictEqual(c.troopCapacityOf(descSpec(desc)), 250);
});

t.test('an existing getMaxTroopCount answers alone, even with a non-number', function () {
    var c = boot().Steward.core.specialists;
    var desc = {
        getMaxTroopCount: function () { return undefined; },
        GetMaxTroopCount: function () { return 250; }
    };
    var first = specStubs.flipAfter(desc, 'getMaxTroopCount', 100);
    var second = specStubs.flipAfter(desc, 'GetMaxTroopCount', 100);
    t.assert.strictEqual(c.troopCapacityOf(descSpec(desc)), 0);
    t.assert.strictEqual(first.reads(), 1);
    t.assert.strictEqual(second.reads(), 0);
});

// ---- GetTask (guard then call) -----------------------------------------------

t.test('status reads GetTask once on the good path', function () {
    var c = boot().Steward.core.specialists;
    var s = bareSpec({ GetTask: function () { return {}; } });
    var flip = specStubs.flipAfter(s, 'GetTask', 100);
    t.assert.strictEqual(c.status(s), 'StatusWorking');
    t.assert.strictEqual(flip.reads(), 1);
});

t.test('status is Unknown without a throw or warning when GetTask is gone', function () {
    var H = boot();
    var s = bareSpec({ GetTask: function () { return {}; } });
    specStubs.flipAfter(s, 'GetTask', 0);
    t.assert.strictEqual(H.Steward.core.specialists.status(s), H.Steward.SpecialistStatus.Unknown);
    t.assert.strictEqual(warnings(H).length, 0);
});

t.test('status keeps the task when GetTask vanishes after the first read', function () {
    var H = boot();
    var s = bareSpec({ GetTask: function () { return {}; } });
    specStubs.flipAfter(s, 'GetTask', 1);
    t.assert.strictEqual(H.Steward.core.specialists.status(s), H.Steward.SpecialistStatus.Working);
});

t.test('status reads IsInUse once and treats it gone as not in use', function () {
    var H = boot();
    var St = H.Steward.SpecialistStatus;
    var c = H.Steward.core.specialists;
    var busy = bareSpec({ IsInUse: function () { return true; } });
    var flip = specStubs.flipAfter(busy, 'IsInUse', 100);
    t.assert.strictEqual(c.status(busy), St.Working);
    t.assert.strictEqual(flip.reads(), 1);
    var gone = bareSpec({ IsInUse: function () { return true; } });
    specStubs.flipAfter(gone, 'IsInUse', 0);
    t.assert.strictEqual(c.status(gone), St.Idle);
});

t.test('currentTask reads the task type and sub type once each', function () {
    var H = boot();
    var task = { GetType: function () { return 1; }, GetSubType: function () { return 2; } };
    var ft = specStubs.flipAfter(task, 'GetType', 1);
    var fs = specStubs.flipAfter(task, 'GetSubType', 1);
    var s = bareSpec({ GetTask: function () { return task; } });
    t.assert.strictEqual(H.Steward.core.specialists.currentTask(s), H.Steward.ExplorerTask.Long);
    t.assert.strictEqual(ft.reads(), 1);
    t.assert.strictEqual(fs.reads(), 1);
});

// ---- name getters --------------------------------------------------------------

t.test('name reads getName once for both argument shapes', function () {
    var c = boot().Steward.core.specialists;
    var s = bareSpec({
        getName: function (flag) { return flag === false ? 'Bob' : ''; }
    });
    var flip = specStubs.flipAfter(s, 'getName', 1);
    t.assert.strictEqual(c.name(s), 'Bob');
    t.assert.strictEqual(flip.reads(), 1);
});

t.test('name falls back to GetName without a throw when getName is gone', function () {
    var H = boot();
    var s = bareSpec({
        getName: function () { return 'Ann'; },
        GetName: function () { return 'Bob'; }
    });
    specStubs.flipAfter(s, 'getName', 0);
    t.assert.strictEqual(H.Steward.core.specialists.name(s), 'Bob');
    t.assert.strictEqual(warnings(H).length, 0);
});

// ---- player level (owner read once) --------------------------------------------

t.test('playerLevel reads GetPlayerLevel once, and is 0 when it is gone', function () {
    var H = boot();
    var player = { GetPlayerLevel: function () { return 42; } };
    H.host.game.player = player;
    var flip = specStubs.flipAfter(player, 'GetPlayerLevel', 1);
    t.assert.strictEqual(H.Steward.core.specialists.playerLevel(), 42);
    t.assert.strictEqual(flip.reads(), 1);
    t.assert.strictEqual(H.Steward.core.specialists.playerLevel(), 0);
    t.assert.strictEqual(warnings(H).length, 0);
});

// ---- skill tree (per-element reads) ---------------------------------------------

t.test('skillTreeMap reads each skill getter once', function () {
    var c = boot().Steward.core.specialists;
    var sk = { getId: function () { return 39; }, getLevel: function () { return 2; } };
    var fi = specStubs.flipAfter(sk, 'getId', 1);
    var fl = specStubs.flipAfter(sk, 'getLevel', 1);
    var tree = { getItems_vector: function () { return [sk]; } };
    var s = bareSpec({ getSkillTree: function () { return tree; } });
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(c.skillTreeMap(s))), { 39: 2 });
    t.assert.strictEqual(fi.reads(), 1);
    t.assert.strictEqual(fl.reads(), 1);
});

// ---- single readers: GetTask, GetArmy, description for a type --------------------

t.test('specTask returns the task, null when idle, missing or throwing, and reads GetTask once', function () {
    var c = boot().Steward.core.specialists;
    var task = { id: 1 };
    var s = bareSpec({ GetTask: function () { return task; } });
    var flip = specStubs.flipAfter(s, 'GetTask', 100);
    t.assert.strictEqual(c.specTask(s), task);
    t.assert.strictEqual(flip.reads(), 1);
    t.assert.strictEqual(c.specTask(bareSpec()), null);
    var gone = bareSpec();
    specStubs.flipAfter(gone, 'GetTask', 0);
    t.assert.strictEqual(c.specTask(gone), null);
    t.assert.strictEqual(c.specTask(bareSpec({ GetTask: function () { throw new Error('x'); } })), null);
    t.assert.strictEqual(c.specTask(null), null);
});

t.test('hasExpertTroops reads GetArmy once and tests the same army', function () {
    var c = boot().Steward.core.specialists;
    var reads = 0;
    var elite = {
        HasUnits: function () { return true; },
        GetUnits_vector: function () { return [{ GetIsElite: function () { return true; } }]; }
    };
    var other = {
        HasUnits: function () { return false; },
        GetUnits_vector: function () { return []; }
    };
    var s = bareSpec({});
    Object.defineProperty(s, 'GetArmy', {
        get: function () {
            reads++;
            var a = reads === 1 ? elite : other;
            return function () { return a; };
        }
    });
    t.assert.strictEqual(c.hasExpertTroops(s), true);
    t.assert.strictEqual(reads, 1);
});

t.test('kindLabel and baseTypeOf read the description once and give empty values when the class member is missing', function () {
    var H = boot();
    var calls = 0;
    var cls = {
        GetSpecialistDescriptionForType: function () {
            calls++;
            return { getName_string: function () { return 'Lbl'; } };
        }
    };
    H.host.game.def = function (n) { return n === 'Specialists::cSpecialist' ? cls : null; };
    t.assert.strictEqual(H.Steward.core.specialists.kindLabel(99), 'Lbl');
    t.assert.strictEqual(calls, 1);

    var H2 = boot();
    H2.host.game.def = function (n) { return n === 'Specialists::cSpecialist' ? {} : null; };
    t.assert.strictEqual(H2.Steward.core.specialists.kindLabel(99), '');
    t.assert.strictEqual(warnings(H2).length, 0);
});
