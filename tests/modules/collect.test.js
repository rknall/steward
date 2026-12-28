'use strict';

// Collect clicks map pickups through S.core.pickups and S.core.actions.attempt,
// up to CLICK_BATCH_MAX targets per plan() (on a scenario island never more of
// one name than a running quest still needs). Each test builds a viewed zone of fake map objects and
// plays the queued attempt entries with AC.drive, changing the zone between
// polls the way the host would after a click.
//
// Tributes use the same rig: a placed Balloon Market whose timer quest sits in
// the quest pool while it cools down, taken through S.core.tributes.click.
//
// queue.add is captured by the kernel stub, so the real queue never shows work
// in flight; queue.isModuleBusy is replaced by a switch instead.

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var hostStubs = require('../stubs/host');

var ZONE = 7;
var HOME = { zone: { isHome: true, homeReady: true } };
var ADVENTURE = { zone: { isHome: false, isAdventure: true } };

function trig(name, idx) {
    return { triggerIdx: idx, type: 1, condition: 9, name_string: name };
}

// Quest that waits for the named objects to be clicked.
function quest(names) {
    return {
        isFinished:    function () { return false; },
        IsQuestActive: function () { return true; },
        GetQuestDefinition: function () {
            return { questTriggers_vector: names.map(function (n, i) { return trig(n, i); }) };
        },
        mQuestTriggersFinished_vector: names.map(function () { return { status: 0 }; })
    };
}

// opts.adventure, opts.objects (building opts), opts.quests (fake quests),
// opts.collectibles (names the host flags as collectible).
function boot(opts) {
    var H = harness.boot();
    var gi = H.host.game.gi;
    var z = H.zone.zone();
    var made = (opts.objects || []).map(function (o) { return H.zone.building(o); });
    made.forEach(function (b) { z.building(b); });
    gi.mCurrentPlayer = {};
    gi.mCurrentPlayerZone = z.zone;
    z.mountOnPlayer(gi.mCurrentPlayer);
    gi.mCurrentPlayer.mIsAdventureZone = opts.adventure === true;
    gi.mCurrentViewedZoneID = ZONE;
    var list = opts.quests || [];
    H.host.game.quests = {
        GetQuestPool: function () {
            return { GetQuest_vector: function () { return list; } };
        }
    };
    var flagged = opts.collectibles || [];
    H.Steward.core.buildings.isCollectible = function (b) {
        return flagged.indexOf(H.Steward.core.buildings.name(b)) > -1;
    };
    var sent = AC.wire(H);
    var selected = [];
    gi.SelectBuilding = function (b) { selected.push(b); };
    H.Steward.core.buildings.invalidate();

    var w = {
        H: H, S: H.Steward, mod: H.module('collect'), made: made, selected: selected,
        buildings: z.zone.mStreetDataMap.mBuildingContainer,
        busy: false, clock: 1000000, wakes: []
    };
    H.Steward.kernel.queue.isModuleBusy = function () { return w.busy; };
    H.Steward.kernel.scheduler.wake = function (id, ms) { w.wakes.push([id, ms]); return true; };
    H.Steward.modules.collect.now = function () { return w.clock; };
    return w;
}

function remove(w, building) {
    w.buildings.splice(w.buildings.indexOf(building), 1);
}

function egg(grid) {
    return { name: 'BuildingStripedEggs', grid: grid, playerId: 0 };
}

function crate(grid) {
    return { name: 'crate', grid: grid, selectable: true, attackable: true, playerId: ZONE };
}

function settings(w, extra) {
    var s = { enabled: true, namePatterns: ['StripedEggs'] };
    for (var k in (extra || {})) s[k] = extra[k];
    w.H.settings.write('collect', s);
}

function queuedAttempts(w) {
    return w.H.queued().filter(function (q) { return q.name === 'core.attempt'; });
}

// Plays the queued entries and removes every selected object that is still
// present after each step, as the host does after a successful click.
function settleAll(w) {
    AC.drive(w.H, {
        onStep: function () {
            for (var i = 0; i < w.selected.length; i++) {
                if (w.buildings.indexOf(w.selected[i]) > -1) remove(w, w.selected[i]);
            }
        }
    });
}

// Plays the queued entries; the object is removed after the first poll when
// gone is given, as the host does after a successful click.
function settle(w, gone) {
    var removed = false;
    AC.drive(w.H, {
        onStep: function () {
            if (gone && !removed) {
                removed = true;
                remove(w, gone);
            }
        }
    });
}

// ---- home -----------------------------------------------------------------------

t.test('home clicks only a collectible that matches a pattern, verified once it is gone', function () {
    var w = boot({
        objects: [egg(1), { name: 'BuildingCharcoal', grid: 2, playerId: 0 }],
        collectibles: ['BuildingStripedEggs', 'BuildingCharcoal']
    });
    settings(w);

    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);

    settle(w, w.made[0]);
    t.assert.strictEqual(w.selected.length, 1);
    t.assert.strictEqual(w.selected[0], w.made[0]);
    t.assert.strictEqual(w.wakes.length, 1);
    t.assert.strictEqual(w.wakes[0][0], 'collect');

    // The charcoal pile is not a pattern match and is never clicked.
    w.H.clearQueued();
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 0);
});

t.test('home plans up to CLICK_BATCH_MAX targets per plan, in list order', function () {
    var w0 = boot({ objects: [] });
    var cap = w0.S.modules.collect.CLICK_BATCH_MAX;
    var objs = [];
    for (var i = 0; i < cap + 2; i++) objs.push(egg(i + 1));
    var w = boot({ objects: objs, collectibles: ['BuildingStripedEggs'] });
    settings(w);
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, cap);
    settleAll(w);
    t.assert.strictEqual(w.selected.length, cap);
    for (var k = 0; k < cap; k++) t.assert.strictEqual(w.selected[k], w.made[k]);
    t.assert.strictEqual(collectLogs(w, 'picked up Building').length, cap);

    w.selected.length = 0;
    w.H.clearQueued();
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 2);
});

t.test('home plans nothing when no pattern matches', function () {
    var w = boot({ objects: [egg(7)], collectibles: ['BuildingStripedEggs'] });
    settings(w, { namePatterns: ['NonexistentResource'] });
    w.mod.plan(HOME);
    t.assert.strictEqual(w.H.queued().length, 0);
});

t.test('home ignores quest objects', function () {
    var w = boot({ quests: [quest(['crate'])], objects: [crate(5)] });
    settings(w);
    w.mod.plan(HOME);
    t.assert.strictEqual(w.H.queued().length, 0);
});

t.test('plan does nothing on an unreadable building list', function () {
    var w = boot({ objects: [] });
    settings(w);
    w.mod.plan(HOME);
    t.assert.strictEqual(w.H.queued().length, 0);
});

// ---- adventures -----------------------------------------------------------------

t.test('an adventure zone clicks its quest objects in one plan', function () {
    var w = boot({
        adventure: true,
        quests: [quest(['crate'])],
        objects: [crate(5), crate(6)]
    });
    settings(w, { adventureZones: true });

    t.assert.strictEqual(w.mod.isReady(ADVENTURE), true);
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 2);

    // Selectable going false verifies the click.
    AC.drive(w.H, {
        onStep: function () {
            for (var i = 0; i < w.selected.length; i++) w.selected[i].mIsSelectable = false;
        }
    });
    t.assert.strictEqual(w.selected.length, 2);
    t.assert.strictEqual(w.selected[0], w.made[0]);
    t.assert.strictEqual(w.selected[1], w.made[1]);
});

// ---- scenario island ------------------------------------------------------------

// quest(names) in the given quest mode.
function modeQuest(names, mode) {
    var q = quest(names);
    q.mQuestMode = mode;
    return q;
}

// Puts a scenario run (or, with o.template, a template run) on the run
// state, with its island on o.zoneId (default the viewed zone).
function scenarioRun(w, o) {
    o = o || {};
    var r = {
        id: 'r1', status: o.status || w.S.RunStatus.Running,
        zoneId: o.zoneId === undefined ? ZONE : o.zoneId
    };
    if (!o.template) r.scenarioId = 'test_scenario';
    w.S.modules.adventures.state.current().run = r;
    return r;
}

// An adventure with a striped egg collectible, a crate of an unread quest and
// a barrel of a quest in mode 1.
function scenarioIsland() {
    var w = boot({
        adventure: true,
        quests: [modeQuest(['crate'], 2), modeQuest(['barrel'], 1)],
        objects: [egg(1), crate(5), { name: 'barrel', grid: 6, selectable: true, attackable: true, playerId: ZONE }],
        collectibles: ['BuildingStripedEggs']
    });
    settings(w, { adventureZones: true });
    return w;
}

t.test('a scenario island clicks no collectible and no object of a quest that is not running', function () {
    var w = scenarioIsland();
    scenarioRun(w);
    t.assert.strictEqual(w.S.modules.adventures.trips.scenarioViewed(), true);
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 0);
});

// A quest whose end conditions count the named objects as destroyed. With
// need ({ key, min, statuses }) it also has what the count is read from: an id,
// a type-45 trigger per name, min on each end condition and the status vector.
function destroyQuest(names, mode, need) {
    var q = quest([]);
    q.GetQuestDefinition = function () {
        return {
            questTriggers_vector: need
                ? names.map(function (n, i) { return { triggerIdx: i, type: 45 }; })
                : [],
            endConditions_vector: names.map(function (n, i) {
                var end = { action_string: 'buildingdestroyed', item_string: n, triggerIdx: i };
                if (need) end.min = [].concat(need.min)[i];
                return end;
            })
        };
    };
    q.mQuestMode = mode;
    if (need) {
        q.GetUniqueId = function () { return hostStubs.uid(need.key || 'q1'); };
        q.mQuestTriggersFinished_vector = need.statuses;
    }
    return q;
}

// A flagged egg and a flagged bucket that a buildingdestroyed condition names.
function bucketIsland(mode) {
    var w = boot({
        adventure: true,
        quests: [destroyQuest(['BuildingBucket'], mode)],
        objects: [egg(1), { name: 'BuildingBucket', grid: 8, selectable: false, attackable: false, playerId: ZONE }],
        collectibles: ['BuildingStripedEggs', 'BuildingBucket']
    });
    settings(w, { adventureZones: true });
    return w;
}

t.test('a scenario island clicks a collectible a running quest counts and still no pattern collectible', function () {
    var w = bucketIsland(3);
    scenarioRun(w);
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    AC.drive(w.H, { onStep: function () { remove(w, w.made[1]); } });
    t.assert.strictEqual(w.selected.length, 1);
    t.assert.strictEqual(w.selected[0], w.made[1]);
});

t.test('a scenario island clicks one target per plan when the need is unreadable', function () {
    var w = boot({
        adventure: true,
        quests: [destroyQuest(['BuildingBucket'], 3)],
        objects: [
            { name: 'BuildingBucket', grid: 8, selectable: false, attackable: false, playerId: ZONE },
            { name: 'BuildingBucket', grid: 9, selectable: false, attackable: false, playerId: ZONE }
        ],
        collectibles: ['BuildingBucket']
    });
    settings(w, { adventureZones: true });
    scenarioRun(w);
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
});

// n collectibles of one name, on the grids from first on.
function pile(name, n, first) {
    var out = [];
    for (var i = 0; i < n; i++) {
        out.push({ name: name, grid: first + i, selectable: false, attackable: false, playerId: ZONE });
    }
    return out;
}

// The status entry of an open step with done counted so far.
function counted(done) {
    return { status: 0, deltaStart: done };
}

// A viewed scenario island with a run on it.
function needIsland(quests, objects) {
    var w = boot({
        adventure: true, quests: quests, objects: objects,
        collectibles: objects.map(function (o) { return o.selectable ? '' : o.name; })
    });
    settings(w, { adventureZones: true });
    scenarioRun(w);
    return w;
}

// Plans once and returns how many clicks it started. The queue is dropped
// unplayed, so every object stays on the map.
function clicks(w) {
    w.H.clearQueued();
    w.mod.plan(ADVENTURE);
    var n = queuedAttempts(w).length;
    w.H.clearQueued();
    return n;
}

// Clicks of the next plan by object name.
function clicksByName(w) {
    w.selected.length = 0;
    w.H.clearQueued();
    w.mod.plan(ADVENTURE);
    settleAll(w);
    var out = {};
    w.selected.forEach(function (b) {
        var n = w.S.core.buildings.name(b);
        out[n] = (out[n] || 0) + 1;
    });
    return out;
}

t.test('a scenario batch takes no more than the quest still needs, counted or not', function () {
    [0, 5].forEach(function (done) {
        var q = destroyQuest(['Bucket'], 3, { min: 7, statuses: [counted(0)] });
        var w = needIsland([q], pile('Bucket', 7, 10));
        t.assert.strictEqual(clicks(w), 5, 'first plan, ' + done);
        q.mQuestTriggersFinished_vector = [counted(done)];
        t.assert.strictEqual(clicks(w), 2, 'second plan, ' + done);
    });
});

t.test('a scenario batch leaves the surplus objects', function () {
    var w = needIsland([destroyQuest(['Bucket'], 3, { min: 3, statuses: [counted(2)] })], pile('Bucket', 4, 10));
    t.assert.strictEqual(clicks(w), 1);

    w = needIsland([destroyQuest(['Bucket'], 3, { min: 3, statuses: [counted(0)] })], pile('Bucket', 5, 10));
    t.assert.strictEqual(clicks(w), 3);
    t.assert.strictEqual(clicks(w), 1);
});

t.test('a target that waits for its retry uses none of the scenario batch', function () {
    var q = destroyQuest(['Bucket'], 3, { min: 3, statuses: [counted(0)] });
    var w = needIsland([q], pile('Bucket', 5, 10));
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 3);
    AC.drive(w.H, {
        onStep: function () {
            for (var i = 1; i < 3; i++) {
                if (w.selected.indexOf(w.made[i]) > -1 && w.buildings.indexOf(w.made[i]) > -1) remove(w, w.made[i]);
            }
        }
    });
    t.assert.ok(w.buildings.indexOf(w.made[0]) > -1);

    q.mQuestTriggersFinished_vector = [counted(2)];
    w.selected.length = 0;
    w.H.clearQueued();
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    settleAll(w);
    t.assert.strictEqual(w.selected.length, 1);
    t.assert.strictEqual(w.selected[0], w.made[3]);
});

t.test('a scenario island clicks one per plan when a part of the need is unreadable', function () {
    [
        { min: 7, statuses: [{ status: 0 }] },
        { min: 7, statuses: undefined },
        { min: undefined, statuses: [counted(0)] }
    ].forEach(function (need, i) {
        var w = needIsland([destroyQuest(['Bucket'], 3, need)], pile('Bucket', 4, 10));
        t.assert.strictEqual(clicks(w), 1, 'case ' + i);
    });
});

t.test('an unreadable read does not forget the clicks already started', function () {
    var q = destroyQuest(['Bucket'], 3, { min: 7, statuses: [counted(0)] });
    var w = needIsland([q], pile('Bucket', 8, 10));
    t.assert.strictEqual(clicks(w), 5);
    q.mQuestTriggersFinished_vector = [{ status: 0 }];
    t.assert.strictEqual(clicks(w), 1);
    q.mQuestTriggersFinished_vector = [counted(0)];
    t.assert.strictEqual(clicks(w), 1);
});

t.test('two running quests that need the same name give the larger need', function () {
    var w = needIsland([
        destroyQuest(['Bucket'], 3, { key: 'q1', min: 2, statuses: [counted(0)] }),
        destroyQuest(['Bucket'], 3, { key: 'q2', min: 3, statuses: [counted(0)] })
    ], pile('Bucket', 5, 10));
    t.assert.strictEqual(clicks(w), 3);
});

t.test('one unreadable quest keeps a name that another quest can count at one', function () {
    var readable = destroyQuest(['Bucket'], 3, { key: 'q1', min: 3, statuses: [counted(0)] });
    var unreadable = destroyQuest(['Bucket'], 3, { key: 'q2', min: 3, statuses: [{ status: 0 }] });
    t.assert.strictEqual(clicks(needIsland([readable, unreadable], pile('Bucket', 5, 10))), 1);
    t.assert.strictEqual(clicks(needIsland([unreadable, readable], pile('Bucket', 5, 10))), 1);
});

t.test('two needed names share the batch, each within its own need', function () {
    var w = needIsland([
        destroyQuest(['Bucket', 'Pick'], 3, { min: [3, 4], statuses: [counted(0), counted(0)] })
    ], pile('Bucket', 5, 10).concat(pile('Pick', 5, 20)));
    var first = clicksByName(w);
    t.assert.strictEqual(first.Bucket, 3);
    t.assert.strictEqual(first.Pick, 2);
});

t.test('a closed step still gives one click per plan', function () {
    var w = needIsland([
        destroyQuest(['Bucket'], 3, { min: 3, statuses: [{ status: 1, deltaStart: 0 }] })
    ], pile('Bucket', 2, 10));
    t.assert.strictEqual(clicks(w), 1);
    t.assert.strictEqual(clicks(w), 1);
});

t.test('a new round of the quest and another zone start the need afresh', function () {
    var q = destroyQuest(['Bucket'], 3, { min: 3, statuses: [{ status: 1, deltaStart: 3 }] });
    var w = needIsland([q], pile('Bucket', 5, 10));
    t.assert.strictEqual(clicks(w), 1);
    q.mQuestTriggersFinished_vector = [counted(0)];
    t.assert.strictEqual(clicks(w), 3);
    t.assert.strictEqual(clicks(w), 1);

    w.H.host.game.gi.mCurrentViewedZoneID = ZONE + 1;
    scenarioRun(w, { zoneId: ZONE + 1 });
    t.assert.strictEqual(clicks(w), 3);
});

t.test('a scenario island clicks one click-trigger object of each name per plan', function () {
    var barrel = crate(7);
    barrel.name = 'barrel';
    var w = needIsland([modeQuest(['crate', 'barrel'], 3)], [crate(5), crate(6), barrel]);
    var got = clicksByName(w);
    t.assert.strictEqual(got.crate, 1);
    t.assert.strictEqual(got.barrel, 1);
});

t.test('a scenario island does not click a named collectible of an unread quest', function () {
    var w = bucketIsland(2);
    scenarioRun(w);
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 0);
});

t.test('a scenario island clicks a quest object once its quest is running (mode 3)', function () {
    var w = scenarioIsland();
    scenarioRun(w, { status: w.S.RunStatus.Paused });
    w.H.host.game.quests.GetQuestPool().GetQuest_vector()[0].mQuestMode = 3;
    w.mod.plan(ADVENTURE);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    AC.drive(w.H, { onStep: function () { w.made[1].mIsSelectable = false; } });
    t.assert.strictEqual(w.selected.length, 1);
    t.assert.strictEqual(w.selected[0], w.made[1]);
});

t.test('outside a scenario island collect behaves as before', function () {
    // A template run, a scenario run on another zone, a finished scenario
    // run and no run at all: the egg goes first, then the barrel of the
    // mode-1 quest; the crate of the unread quest is not clicked.
    var cases = [{ template: true }, { zoneId: ZONE + 1 }, { status: 'done' }, null];
    for (var i = 0; i < cases.length; i++) {
        var w = scenarioIsland();
        if (cases[i]) {
            var o = cases[i];
            if (o.status === 'done') o.status = w.S.RunStatus.Done;
            scenarioRun(w, o);
        }
        t.assert.strictEqual(w.S.modules.adventures.trips.scenarioViewed(), false, 'case ' + i);
        w.mod.plan(ADVENTURE);
        t.assert.strictEqual(queuedAttempts(w).length, 2, 'case ' + i);
        settleAll(w);
        t.assert.strictEqual(w.selected.length, 2, 'case ' + i);
        t.assert.strictEqual(w.selected[0], w.made[0], 'case ' + i);
        t.assert.strictEqual(w.selected[1], w.made[2], 'case ' + i);
    }
});

t.test('an adventure with the setting off is not ready', function () {
    var w = boot({ adventure: true, quests: [quest(['crate'])], objects: [crate(5)] });
    settings(w, { adventureZones: false });
    t.assert.strictEqual(w.mod.isReady(ADVENTURE), false);
});

t.test('isReady is false while the adventures module has queue work in flight', function () {
    var w = boot({ adventure: true, quests: [quest(['crate'])], objects: [crate(5)] });
    settings(w, { adventureZones: true });
    w.busy = true;
    t.assert.strictEqual(w.mod.isReady(ADVENTURE), false);
    w.busy = false;
    t.assert.strictEqual(w.mod.isReady(ADVENTURE), true);
});

t.test('the home branch waits for a loaded, settled home', function () {
    var w = boot({ objects: [egg(1)], collectibles: ['BuildingStripedEggs'] });
    settings(w);
    t.assert.strictEqual(w.mod.isReady({ zone: { isHome: true, homeReady: false } }), false);
    t.assert.strictEqual(w.mod.isReady(HOME), true);
});

t.test('the adventures guard does not hold the home island', function () {
    var w = boot({ objects: [egg(1)], collectibles: ['BuildingStripedEggs'] });
    settings(w);
    w.busy = true;
    t.assert.strictEqual(w.mod.isReady(HOME), true);
});

t.test('isReady needs the module enabled and a known zone kind', function () {
    var w = boot({});
    settings(w, { enabled: false, adventureZones: true });
    t.assert.strictEqual(w.mod.isReady(HOME), false);
    t.assert.strictEqual(w.mod.isReady(ADVENTURE), false);

    settings(w, { adventureZones: true });
    t.assert.strictEqual(w.mod.isReady({ zone: { isHome: false, isAdventure: false } }), false);

    // Without a pattern the home island is still ready for the tributes.
    settings(w, { namePatterns: [] });
    t.assert.strictEqual(w.mod.isReady(HOME), true);
    settings(w, { namePatterns: [], tributes: false });
    t.assert.strictEqual(w.mod.isReady(HOME), false);
});

// ---- retry ----------------------------------------------------------------------

t.test('a failed click is not retried before CLICK_RETRY_MS and is retried after it', function () {
    var w = boot({ objects: [egg(1)], collectibles: ['BuildingStripedEggs'] });
    settings(w);
    var retryMs = w.S.modules.collect.CLICK_RETRY_MS;
    t.assert.strictEqual(typeof retryMs, 'number');

    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    // The building never leaves its grid, so the click fails.
    settle(w, null);
    t.assert.strictEqual(w.selected.length > 0, true);
    var clicks = w.selected.length;

    w.H.clearQueued();
    w.clock += retryMs - 1;
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 0);

    w.clock += 1;
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    settle(w, null);
    t.assert.strictEqual(w.selected.length > clicks, true);
});

t.test('a failed target does not hold back the next one', function () {
    var w = boot({ objects: [egg(1), egg(2)], collectibles: ['BuildingStripedEggs'] });
    settings(w);
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 2);
    // Egg 1 never leaves its grid; egg 2 does once selected.
    AC.drive(w.H, {
        onStep: function () {
            if (w.selected.indexOf(w.made[1]) > -1 && w.buildings.indexOf(w.made[1]) > -1) remove(w, w.made[1]);
        }
    });
    t.assert.strictEqual(w.selected[0], w.made[0]);
    t.assert.strictEqual(w.selected[1], w.made[1]);
    t.assert.strictEqual(collectLogs(w, 'picked up Building').length, 1);

    w.selected.length = 0;
    w.H.clearQueued();
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 0);
});

t.test('retry-waiting targets do not use up the cap', function () {
    var w0 = boot({ objects: [] });
    var cap = w0.S.modules.collect.CLICK_BATCH_MAX;
    var objs = [];
    for (var i = 0; i < 2 * cap; i++) objs.push(egg(i + 1));
    var w = boot({ objects: objs, collectibles: ['BuildingStripedEggs'] });
    settings(w);

    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, cap);
    // Egg 0 never leaves its grid, so its click fails and it waits for a retry.
    AC.drive(w.H, {
        onStep: function () {
            for (var j = 0; j < w.selected.length; j++) {
                if (w.selected[j] !== w.made[0] && w.buildings.indexOf(w.selected[j]) > -1) {
                    remove(w, w.selected[j]);
                }
            }
        }
    });

    w.selected.length = 0;
    w.H.clearQueued();
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, cap);
    settleAll(w);
    t.assert.strictEqual(w.selected.length, cap);
    t.assert.strictEqual(w.selected[0], w.made[cap]);
    t.assert.strictEqual(w.selected.indexOf(w.made[0]), -1);
});

// ---- tributes -------------------------------------------------------------------

var BALLOON = 'BalloonMarket_mini';

function timerQuest(name) {
    return {
        GetUniqueId:         function () { return { toKeyString: function () { return name; } }; },
        getQuestName_string: function () { return name; },
        isFinished:          function () { return false; }
    };
}

function lostTimer() {
    return {
        GetUniqueId:         function () { return null; },
        getQuestName_string: function () { return 'lost'; },
        isFinished:          function () { return false; }
    };
}

// A home island with a Balloon Market (grid 11) and the given extra objects;
// w.pool is the quest pool the timer quest joins after a tribute.
function tribBoot(o) {
    o = o || {};
    var pool = (o.pool || []).slice();
    var objs = [{ name: 'Rock', grid: 10, playerId: 0 }];
    if (o.balloon !== false) objs.push({ name: BALLOON, grid: 11, selectable: true, playerId: 0 });
    var w = boot({ objects: objs.concat(o.extra || []), quests: pool, collectibles: o.collectibles });
    w.pool = pool;
    w.home = o.home !== false;
    w.H.host.game.gi.isOnHomzone = function () { return w.home; };
    w.balloon = o.balloon === false ? null : w.made[1];
    w.S.core.buildings.invalidate();
    return w;
}

function tribSettings(w, extra) {
    var s = { namePatterns: [] };
    for (var k in (extra || {})) s[k] = extra[k];
    settings(w, s);
}

// Adds the Balloon Market's timer quest on the first poll, as the server does.
function tributeTaken(w) {
    var added = false;
    AC.drive(w.H, {
        onStep: function () {
            if (!added) { added = true; w.pool.push(timerQuest('BuiBonus_' + BALLOON + '_Timer_Loop')); }
        }
    });
}

function collectLogs(w, text) {
    return w.H.logs().filter(function (l) {
        return l.category === 'collect' && l.args.join(' ').indexOf(text) >= 0;
    });
}

t.test('plan takes a ready tribute on a settled home, logs it and wakes', function () {
    var w = tribBoot();
    tribSettings(w);
    t.assert.strictEqual(w.mod.isReady(HOME), true);
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    tributeTaken(w);
    t.assert.strictEqual(w.selected.length, 1);
    t.assert.strictEqual(w.selected[0], w.balloon);
    t.assert.strictEqual(collectLogs(w, 'collected tribute').length, 1);
    t.assert.strictEqual(collectLogs(w, '(' + BALLOON + ') at 11').length, 1);
    t.assert.strictEqual(w.wakes.length, 1);
    t.assert.strictEqual(w.wakes[0][0], 'collect');
});

t.test('plan takes no tribute while it cools down or its state is unknown', function () {
    var cooling = tribBoot({ pool: [timerQuest('BuiBonus_' + BALLOON + '_Timer')] });
    tribSettings(cooling);
    cooling.mod.plan(HOME);
    t.assert.strictEqual(cooling.H.queued().length, 0);

    var unknown = tribBoot({ pool: [timerQuest('Other'), lostTimer()] });
    tribSettings(unknown);
    unknown.mod.plan(HOME);
    t.assert.strictEqual(unknown.H.queued().length, 0);
});

t.test('plan takes no tribute when the switches or the home state say no', function () {
    var cases = [
        { tributes: false },
        { tributeBuildings: { BalloonMarket_mini: false } },
        { enabled: false }
    ];
    for (var i = 0; i < cases.length; i++) {
        var w = tribBoot();
        tribSettings(w, cases[i]);
        w.mod.plan(HOME);
        t.assert.strictEqual(w.H.queued().length, 0, 'case ' + i);
    }
    var w2 = tribBoot();
    tribSettings(w2);
    t.assert.strictEqual(w2.mod.isReady({ zone: { isHome: true, homeReady: false } }), false);
});

t.test('a pattern pickup goes before a tribute', function () {
    var w = tribBoot({ extra: [egg(2)], collectibles: ['BuildingStripedEggs'] });
    tribSettings(w, { namePatterns: ['StripedEggs'] });
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    settle(w, w.made[2]);
    t.assert.strictEqual(w.selected[0], w.made[2]);

    w.H.clearQueued();
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
    tributeTaken(w);
    t.assert.strictEqual(w.selected[1], w.balloon);
});

t.test('a pickup that fails to start does not fall through to a tribute', function () {
    var w = tribBoot({ extra: [egg(2), egg(3)], collectibles: ['BuildingStripedEggs'] });
    tribSettings(w, { namePatterns: ['StripedEggs'] });
    var calls = 0;
    w.S.core.actions.attempt = function () { calls++; return false; };
    w.mod.plan(HOME);
    t.assert.strictEqual(calls, 2);
    t.assert.strictEqual(w.H.queued().length, 0);
});

t.test('a tribute that did not verify is held for CLICK_RETRY_MS', function () {
    var w = tribBoot();
    tribSettings(w);
    var retryMs = w.S.modules.collect.CLICK_RETRY_MS;
    w.mod.plan(HOME);
    settle(w, null);
    t.assert.strictEqual(w.selected.length, 1);

    w.H.clearQueued();
    w.clock += retryMs - 1;
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 0);

    w.clock += 1;
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
});

t.test('a refused tribute is held for CLICK_RETRY_MS', function () {
    var w = tribBoot();
    tribSettings(w);
    w.mod.plan(HOME);
    // The player leaves home between the plan and the click.
    w.home = false;
    settle(w, null);
    t.assert.strictEqual(w.selected.length, 0);
    w.home = true;

    w.H.clearQueued();
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 0);
    w.clock += w.S.modules.collect.CLICK_RETRY_MS;
    w.mod.plan(HOME);
    t.assert.strictEqual(queuedAttempts(w).length, 1);
});

t.test('readyTributes is null when nothing is in play', function () {
    var off = tribBoot();
    tribSettings(off, { tributes: false });
    t.assert.strictEqual(off.S.modules.collect.readyTributes(), null);

    var disabled = tribBoot();
    tribSettings(disabled, { enabled: false });
    t.assert.strictEqual(disabled.S.modules.collect.readyTributes(), null);

    var away = tribBoot({ home: false });
    tribSettings(away);
    t.assert.strictEqual(away.S.modules.collect.readyTributes(), null);

    var none = tribBoot({ balloon: false });
    tribSettings(none);
    t.assert.strictEqual(none.S.modules.collect.readyTributes(), null);

    var deselected = tribBoot();
    tribSettings(deselected, { tributeBuildings: { BalloonMarket_mini: false } });
    t.assert.strictEqual(deselected.S.modules.collect.readyTributes(), null);
});

t.test('readyTributes is empty while cooling and holds the ready row otherwise', function () {
    var cooling = tribBoot({ pool: [timerQuest('BuiBonus_' + BALLOON + '_Timer_Loop')] });
    tribSettings(cooling);
    t.assert.strictEqual(JSON.stringify(cooling.S.modules.collect.readyTributes()), '[]');

    var ready = tribBoot();
    tribSettings(ready);
    var rows = ready.S.modules.collect.readyTributes();
    t.assert.strictEqual(rows.length, 1);
    t.assert.strictEqual(rows[0].building, BALLOON);
    t.assert.strictEqual(rows[0].state, ready.S.TributeState.Ready);
});

t.test('the defaults and the seeding carry the tribute settings', function () {
    var w = boot({});
    var d = w.S.modules.collect.defaultSettings;
    t.assert.strictEqual(d.tributes, true);
    t.assert.strictEqual(JSON.stringify(d.tributeBuildings), '{}');
    w.H.settings.write('collect', { enabled: true, namePatterns: ['Eggs'] });
    w.mod.boot();
    var s = w.H.settings.read('collect');
    t.assert.strictEqual(s.tributes, true);
    t.assert.strictEqual(JSON.stringify(s.tributeBuildings), '{}');
});

// ---- boot -----------------------------------------------------------------------

t.test('boot writes the defaults when nothing is stored', function () {
    var w = boot({});
    w.mod.boot();
    var s = w.H.settings.read('collect');
    t.assert.strictEqual(s.adventureZones, true);
    t.assert.strictEqual(s.enabled, w.S.modules.collect.defaultSettings.enabled);
});

t.test('boot seeds adventureZones into stored settings that lack it', function () {
    var w = boot({});
    w.H.settings.write('collect', { enabled: true, namePatterns: ['Eggs'] });
    w.mod.boot();
    var s = w.H.settings.read('collect');
    t.assert.strictEqual(s.adventureZones, true);
    t.assert.strictEqual(s.enabled, true);
    t.assert.deepStrictEqual(s.namePatterns, ['Eggs']);
});

t.test('boot does not overwrite a stored adventureZones false', function () {
    var w = boot({});
    w.H.settings.write('collect', { enabled: true, namePatterns: ['Eggs'], adventureZones: false });
    w.mod.boot();
    t.assert.strictEqual(w.H.settings.read('collect').adventureZones, false);
});

// ---- dashboard surface ----------------------------------------------------------

var jq = require('../stubs/jq');

function uiRig(groups) {
    var H = harness.boot();
    var $ = jq.install(H);
    H.Steward.core.buildings.collectiblesByName = function () { return groups; };
    H.Steward.core.buildings.invalidate = function () {};
    return { H: H, $: $, h: H.Steward.kernel.ui.helpers, mod: H.Steward.modules.collect };
}

t.test('the section keeps "Collect Pickups" as the quick-toggle title and a sentence-case heading', function () {
    var section = harness.boot().module('collect').ui.section;
    t.assert.strictEqual(section.title, 'Collect Pickups');
    t.assert.strictEqual(section.heading, 'Collect pickups');
});

t.test('render lists the collectibles on the zone with their counts', function () {
    var r = uiRig([{ name: 'Bush', count: 3 }, { name: 'Chest', count: 1 }]);
    var $main = r.$('<div>');
    r.mod.render($main, r.h);
    t.assert.strictEqual($main.find('.steward-card-meta').eq(0).text(), '2 collectible types');
    var $rows = $main.find('tbody tr');
    t.assert.strictEqual($rows.length, 2);
    t.assert.strictEqual($rows.eq(0).children('td').eq(0).text(), 'Bush');
    t.assert.strictEqual($rows.eq(0).children('td').eq(1).text(), '3 on zone');
    t.assert.strictEqual($main.find('.steward-card').eq(0).find('.steward-empty').length, 0);
});

t.test('render with no collectibles shows the empty state and still offers Discover', function () {
    var r = uiRig([]);
    var $main = r.$('<div>');
    r.mod.render($main, r.h);
    var $zone = $main.find('.steward-card').eq(0);
    t.assert.strictEqual($zone.find('.steward-empty-title').text(), 'Nothing to collect here right now.');
    t.assert.strictEqual($zone.find('table').length, 0);
    t.assert.strictEqual($main.find('.steward-card-meta').eq(0).text(), '0 collectible types');
    t.assert.strictEqual($zone.find('button').length, 1);
});

t.test('the Discover control has a space between the label and the button', function () {
    var r = uiRig([]);
    var $main = r.$('<div>');
    r.mod.render($main, r.h);
    var $ctl = $main.find('.steward-card').eq(0).find('.steward-field-ctl');
    t.assert.strictEqual($ctl.text(), r.h.now().text() + ' Discover');
});

t.test('tiles describe the zone and the adventure setting from the buffer', function () {
    var r = uiRig([{ name: 'Bush', count: 3 }]);
    var one = r.mod.tiles(r.h);
    t.assert.strictEqual(one.length, 1);
    t.assert.strictEqual(one[0].title, 'Collect pickups');
    t.assert.strictEqual(one[0].lines[0], '1 collectible type on this zone');
    t.assert.strictEqual(one[0].lines[1], 'Home island only');
    r.h.set('collect', 'adventureZones', true);
    t.assert.strictEqual(r.mod.tiles(r.h)[0].lines[1], 'Also picks up on adventures');
    r.H.Steward.core.buildings.collectiblesByName = function () { return []; };
    t.assert.strictEqual(r.mod.tiles(r.h)[0].lines[0], 'Nothing collectible on this zone');
});

// ---- gem pits and mayor's house -------------------------------------------------

t.test('the settings column shows the gem pit table with a total under the settings card', function () {
    var r = uiRig([]);
    r.H.Steward.core.events.refill.rates12h = function (names) {
        t.assert.strictEqual(JSON.stringify(names), '["GemPit"]');
        return {
            rows: [{ building: 'GemPit', grid: 10, rate12h: 2, rate12hBuffed: 4 },
                   { building: 'GemPit', grid: 20, rate12h: 2, rate12hBuffed: null }],
            totalRate12h: 4, totalRate12hBuffed: 6
        };
    };
    var $side = r.$('<div>');
    r.mod.side($side, r.h);
    var $cards = $side.find('.steward-card');
    t.assert.strictEqual($cards.length, 2);
    t.assert.ok($cards.eq(0).text().indexOf('Collect pickups') >= 0, 'settings card first');
    var $pits = $cards.eq(1);
    t.assert.strictEqual($pits.find('.steward-card-meta').text(), '2 gem pits');
    var $rows = $pits.find('tbody tr');
    t.assert.strictEqual($rows.length, 2);
    t.assert.strictEqual($rows.eq(0).children('td').eq(0).text(), 'GemPit (grid 10)');
    t.assert.strictEqual($rows.eq(0).children('td').eq(1).text(), '2 (4)');
    t.assert.strictEqual($rows.eq(1).children('td').eq(1).text(), '2');
    t.assert.strictEqual($pits.find('tfoot td').eq(1).text(), '4 (6)');
});

t.test('the gem pit card shows the time to 20000 gems from the storehouse stock', function () {
    var r = uiRig([]);
    var S = r.H.Steward;
    S.core.events.refill.rates12h = function () {
        return { rows: [{ building: 'GemPit', grid: 10, rate12h: 2, rate12hBuffed: null }],
                 totalRate12h: 2, totalRate12hBuffed: null };
    };
    S.core.resources.amount = function () { return 19976; };
    var $side = r.$('<div>');
    r.mod.side($side, r.h);
    t.assert.ok($side.text().indexOf('20000 Gems in 6d 0h 00m (now 19976)') >= 0, $side.text());
    S.core.resources.amount = function () { return null; };
    $side = r.$('<div>');
    r.mod.side($side, r.h);
    t.assert.strictEqual($side.text().indexOf('20000 Gems'), -1);
});

t.test('the settings column shows no gem pit table without a pit or off the home island', function () {
    var r = uiRig([]);
    var R = r.H.Steward.core.events.refill;
    R.rates12h = function () { return { rows: [], totalRate12h: 0, totalRate12hBuffed: null }; };
    var $side = r.$('<div>');
    r.mod.side($side, r.h);
    t.assert.strictEqual($side.find('.steward-card').length, 1);

    R.rates12h = function () { return null; };
    $side = r.$('<div>');
    r.mod.side($side, r.h);
    t.assert.strictEqual($side.find('.steward-card').length, 1);
});

t.test('the main column no longer holds the gem pit table', function () {
    var r = uiRig([]);
    r.H.Steward.core.events.refill.rates12h = function () {
        return { rows: [{ building: 'GemPit', grid: 10, rate12h: 2, rate12hBuffed: null }],
                 totalRate12h: 2, totalRate12hBuffed: null };
    };
    var $main = r.$('<div>');
    r.mod.render($main, r.h);
    t.assert.strictEqual($main.text().indexOf('Gem pits'), -1);
});

t.test('render lists the mayor house items less the population and the Events tab resources', function () {
    var r = uiRig([]);
    var S = r.H.Steward;
    S.core.resources.uncategorized = function () {
        return [
            { name: 'CollectibleWineBarrel', label: 'Barrel', amount: 7515 },
            { name: 'HalloweenResource', label: 'Pumpkins', amount: 30 },
            { name: 'Population', label: 'Settlers', amount: 26104 }
        ];
    };
    S.core.events.heldResources = function () {
        return { source: 'host', rows: [
            { resource: 'HalloweenResource', amount: 30, code: 'HW' },
            { resource: 'CollectibleWineBarrel', amount: 7515, code: null }
        ] };
    };

    var $main = r.$('<div>');
    r.mod.render($main, r.h);
    var $mayor = $main.find('.steward-card').eq(2);
    t.assert.strictEqual($mayor.find('.steward-card-meta').text(), '1 item');
    var $rows = $mayor.find('tbody tr');
    t.assert.strictEqual($rows.length, 1);
    t.assert.strictEqual($rows.eq(0).children('td').eq(0).text(), 'Barrel');
    t.assert.strictEqual($rows.eq(0).children('td').eq(1).text(), '7515');
});

t.test('the mayor house card shows the empty state, and is left out when unreadable', function () {
    var r = uiRig([]);
    var S = r.H.Steward;
    S.core.resources.uncategorized = function () { return []; };
    var $main = r.$('<div>');
    r.mod.render($main, r.h);
    t.assert.strictEqual($main.find('.steward-card').length, 3);
    t.assert.strictEqual($main.find('.steward-card').eq(2).find('.steward-empty-title').text(),
        'No items in the mayor\'s house.');

    S.core.resources.uncategorized = function () { return null; };
    $main = r.$('<div>');
    r.mod.render($main, r.h);
    t.assert.strictEqual($main.find('.steward-card').length, 2);
});

// ---- tributes card --------------------------------------------------------------

// The row state values come from the booted Steward, as the module reads them.
function tributeStates() {
    return uiRig([]).H.Steward.TributeState;
}

// states holds S.TributeState values; a missing entry is an unplaced kind.
function tributeRows(states) {
    var TS = tributeStates();
    var ks = ['GiftChristmasTree', BALLOON, 'FlyingHouse', 'GiftGhostShip'];
    return ks.map(function (b, i) {
        var st = states[i] || TS.Absent;
        return { building: b, timer: b, name: b, grid: st === TS.Absent ? null : 20 + i,
                 zoneId: ZONE, placed: st !== TS.Absent, state: st };
    });
}

// The Tributes card of a main-column render with the given list() answer.
function tributesCard(rows, tweak) {
    var r = uiRig([]);
    r.H.Steward.core.tributes.list = function () { return rows; };
    if (tweak) tweak(r);
    var $main = r.$('<div>');
    r.mod.render($main, r.h);
    var $card = $main.find('.steward-card').eq(1);
    t.assert.ok($card.text().indexOf('Tributes') >= 0, 'second card is the Tributes card');
    return $card;
}

t.test('the Tributes card lists only the placed buildings with their state', function () {
    var TS = tributeStates();
    var $card = tributesCard(tributeRows([null, TS.Ready, TS.Cooling, TS.Absent]), function (r) {
        r.h.set('collect', 'tributes', true);
    });
    var $rows = $card.find('tbody tr');
    t.assert.strictEqual($rows.length, 2);
    t.assert.strictEqual($rows.eq(0).children('td').eq(1).text(), 'Ready');
    t.assert.strictEqual($rows.eq(1).children('td').eq(1).text(), 'Cooling down');
    t.assert.strictEqual($card.find('.steward-empty').length, 0);
    t.assert.ok($card.text().indexOf('Only buildings placed on this island are listed.') >= 0, $card.text());
});

t.test('an unreadable state shows as Unknown', function () {
    var TS = tributeStates();
    var $card = tributesCard(tributeRows([null, TS.Unknown]));
    t.assert.strictEqual($card.find('tbody tr').eq(0).children('td').eq(1).text(), 'Unknown');
});

t.test('with the master switch off the building switches are disabled and the note says so', function () {
    var TS = tributeStates();
    var $card = tributesCard(tributeRows([null, TS.Ready]), function (r) {
        r.h.set('collect', 'tributes', false);
    });
    t.assert.strictEqual($card.find('tbody tr').length, 1);
    t.assert.strictEqual($card.find('tbody input').attr('disabled'), 'disabled');
    t.assert.ok($card.text().indexOf('Master switch off: no tribute is taken;') >= 0);
});

t.test('the Tributes card says so away from home', function () {
    var $card = tributesCard(null, function (r) {
        r.H.Steward.core.zone.isHome = function () { return false; };
    });
    t.assert.strictEqual($card.find('.steward-empty-title').text(), 'Not on the home island');
    t.assert.strictEqual($card.find('table').length, 0);
});

t.test('the Tributes card says so when the home island cannot be read', function () {
    var $card = tributesCard(null, function (r) {
        r.H.Steward.core.zone.isHome = function () { return true; };
    });
    t.assert.strictEqual($card.find('.steward-empty-title').text(), 'Tributes cannot be read right now');
});

t.test('the Tributes card says so when no tribute building is placed', function () {
    var $card = tributesCard(tributeRows([]));
    t.assert.strictEqual($card.find('.steward-empty-title').text(), 'No tribute building on this island');
    t.assert.strictEqual($card.find('table').length, 0);
});

t.test('the Collect tile lines do not mention tributes', function () {
    var r = uiRig([{ name: 'Bush', count: 3 }]);
    var lines = r.mod.tiles(r.h)[0].lines;
    t.assert.strictEqual(lines.length, 2);
    t.assert.strictEqual(lines.join(' ').toLowerCase().indexOf('tribute'), -1);
});
