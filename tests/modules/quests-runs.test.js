'use strict';

// An adventure run for a quest step: which templates fit, the note that stands
// before the start, and that no step ever gets a second run it did not earn.
//
// The setup boots the whole bundle over a stored settings host and a file system
// fake, so a second client over the same two is a restart. The quest pool, the
// adventure definitions, the open adventures and the maps in the star menu are
// plain data; a run is moved on through the adventures module's own store.
// Actions of the quests module are only recorded.

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var hostStubs = require('../stubs/host');
var A = require('../stubs/army');
var QC = require('../stubs/quest-chain');
var FS = require('fs');
var PATH = require('path');

var assert = t.assert;

var COIN = 'MysteriousCoin';
var COIN_QUEST = 'BuffQuestMysteriousCoin';
var PART = 'BuffQuestCoinPart';
var WEDDING = 'WeddingInvitation';
var WEDDING_QUEST = 'BuffQuestWeddingInvitation';
var TIKKI = 'TikkiIsland';
var ARCTIC = 'ArcticExplosion';
var VENTURE = 'SomeVenture';
var TWINS = 'BuffAdventures_twins_easy';
var KEY = COIN + '|' + PART + '|0';
var MINUTE = 60000;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

// A quest with one adventure step. opts: names, types, modes, level, amount,
// delta, drop (a field of the end condition the client does not have).
function island(opts) {
    opts = opts || {};
    var end = {
        triggerIdx: 0, action_string: 'completeadventurelist', item_string: opts.names || '', name_string: '',
        type_string: opts.types || '', mode_string: opts.modes || '',
        tier: opts.level === undefined ? -1 : opts.level, amount: opts.amount || 1, min: 0
    };
    if (opts.drop) delete end[opts.drop];
    return {
        key: 'part', name: PART, mode: 3, finished: false,
        triggers: [{ triggerIdx: 0, type: 45, condition: 0, name_string: '', amount: 0 }],
        ends: [end], statuses: [{ status: 0, deltaStart: opts.delta || 0 }]
    };
}

function main() {
    return {
        key: 'coin', name: COIN_QUEST, mode: 3, finished: false,
        triggers: [{ triggerIdx: 0, type: 45, condition: 0, name_string: '', amount: 0 }],
        ends: [{ triggerIdx: 0, action_string: 'questcomplete', item_string: PART, name_string: '', amount: 0, min: 1 }],
        statuses: [{ status: 0, deltaStart: 0 }]
    };
}

function client(w) {
    var H = harness.boot({
        now: function () { return w.clock.t; }, realSettings: true,
        host: { settings: w.store, air: w.fs.air, showGameAlert: function (m) { w.told.push('alert ' + m); } }
    });
    var S = H.Steward;
    w.H = H;
    w.S = S;
    w.api = S.modules.quests;
    w.run = S.modules.adventures.run;
    w.st = S.modules.adventures.state;
    S.modules.adventures.builtinScenarios = {
        twins: FS.readFileSync(PATH.join(__dirname, '..', '..', 'scenarios', 'twins.json'), 'utf8')
    };
    A.install(H, { buffs: [], adventureDefs: w.defs });
    H.host.game.quests = {
        GetQuestPool: function () { return { GetQuest_vector: function () { return w.quests.map(QC.live); } }; }
    };
    S.core.adventures.own = function () { return w.own; };
    S.core.buffs.mapStock = function (name) { return w.maps === null ? null : (w.maps[name] || 0); };
    S.core.buffs.mapCounts = function () { return w.maps; };
    S.core.zone.isHome = function () { return true; };
    S.core.production.isProduceable = function () { return true; };
    S.modules.adventures.executor.check = function () { return w.check; };
    H.ctx.prompt = function (text) { w.told.push('prompt ' + text); return '1'; };
    H.ctx.confirm = function (text) { w.told.push('confirm ' + text); return true; };
    S.kernel.ui.notify = function (m) { w.told.push('notify ' + m); };
    S.core.actions.attempt = function (def) { w.actions.push(def.label); return true; };
    var startOne = w.run.startOne;
    w.run.startOne = function (pick, tag) {
        w.noted.push(!!note(w, tag));
        var r = startOne(pick, tag);
        if (r.ok) w.starts.push({ tag: tag, pick: pick.kind + ':' + pick.id });
        return r;
    };
    H.module('quests').boot();
    w.st.load();
    return w;
}

// opts: step (of island()), pick (false: none), quests.
function setup(opts) {
    opts = opts || {};
    var w = {
        clock: { t: 1000000 }, fs: airfs.make(), store: hostStubs.makeSettingsHost({ merge: true }),
        told: [], actions: [], starts: [], noted: [], own: [], maps: {},
        check: { ok: true, problems: [], warnings: [], loadoutKeys: { '1.1': true } },
        defs: [
            A.adventureDef({ name: TIKKI, type: 'Mini', difficulty: 8, mode: 0, theme: 'Sea' }),
            A.adventureDef({ name: ARCTIC, type: 'Mini', difficulty: 12, mode: 2 }),
            A.adventureDef({ name: VENTURE, type: 'Venture', difficulty: 12, mode: 0 }),
            A.adventureDef({ name: TWINS, type: 'Mission', difficulty: 12, mode: 0 })
        ],
        quests: opts.quests || [main(), island(opts.step)]
    };
    [TIKKI, ARCTIC, VENTURE, TWINS].forEach(function (n) { w.maps[n] = 1; });
    client(w);
    w.tikki = template(w, 'My Tikki', TIKKI, 1001);
    w.arctic = template(w, 'Arctic farm', ARCTIC, 1002);
    w.venture = template(w, 'Venture run', VENTURE, 1003);
    w.twins = 'scenario:twins';
    var on = {};
    on[COIN] = true;
    w.S.kernel.settings.write('quests', { quests: on });
    if (opts.pick !== false) pick(w, w.tikki);
    return w;
}

function template(w, label, adventure, now) {
    var r = w.S.modules.adventures.templates.save({
        label: label, adventure: adventure, loadout: 'C:/b/l.txt', waves: ['C:/b/w1.json'], speedBuff: 'SpeedBuffDefault'
    }, now);
    assert.ok(r.ok, JSON.stringify(r.problems));
    return 'template:' + r.id;
}

function pick(w, value, key) {
    var picks = {};
    picks[key || KEY] = value;
    w.S.kernel.settings.write('quests', { picks: picks });
    w.api.applySettings();
}

function turn(w, on, id) {
    var q = {};
    q[id || COIN] = on;
    w.S.kernel.settings.write('quests', { quests: q });
    w.api.applySettings();
}

function plans(w, n, ms) {
    for (var i = 0; i < (n || 1); i++) {
        w.H.module('quests').plan();
        w.clock.t += ms === undefined ? 1000 : ms;
    }
}

function note(w, key) {
    var s = w.S.kernel.settings.read('questsState');
    return (s && s.runs && s.runs[key || KEY]) || null;
}

function row(w) {
    return w.api.status().rows.filter(function (r) { return r.id === COIN; })[0];
}

function step(w) {
    return row(w).steps.filter(function (s) { return s.kind === w.S.QuestStep.AdventureCompleted; })[0];
}

// The step's reason, or its work as 'Key' or 'Key: detail'.
function says(w) {
    var s = step(w);
    if (s.blocked !== null) return s.blocked;
    if (!s.work) return null;
    return w.S.kernel.enumKey(w.S.QuestWork, s.work.state) + (s.work.detail ? ': ' + s.work.detail : '');
}

function part(w) {
    return w.quests.filter(function (q) { return q.name === PART; })[0];
}

// The game counts one finished adventure.
function count(w) {
    var q = part(w);
    if (++q.statuses[0].deltaStart < q.ends[0].amount) return;
    q.statuses[0].status = 1;
    q.mode = 5;
    q.finished = true;
}

// The map is over and the troops are home and trained.
function finish(w) {
    w.st.go(w.S.RunStep.ArriveHome, 'test');
    w.st.done();
}

function choices(w) {
    plans(w, 1, 0);
    return w.S.kernel.hostRead.pass(function () { return w.api.runs.choices(w.api.byId(COIN), step(w)); });
}

function values(w) {
    return choices(w).options.map(function (o) { return o.value; });
}

function begun(opts) {
    var w = setup(opts);
    plans(w);
    assert.strictEqual(w.starts.length, 1);
    w.told.length = 0;
    return w;
}

// ---- the pick ------------------------------------------------------------------

t.test('nothing picked: no start, the user runs the map, and the quest goes on once it counts', function () {
    var w = setup({ pick: false });
    plans(w, 20, MINUTE);
    assert.strictEqual(w.starts.length, 0);
    assert.strictEqual(says(w), 'User runs the map');
    assert.strictEqual(row(w).state, w.S.QuestState.Blocked);
    assert.strictEqual(note(w), null);
    count(w);
    plans(w);
    assert.ok(/claim/.test(w.actions.join()), w.actions.join());
});

t.test('a picked template starts exactly one run, noted before the start', function () {
    var w = setup();
    plans(w);
    assert.deepStrictEqual(w.starts, [{ tag: KEY, pick: w.tikki }]);
    assert.deepStrictEqual(w.noted, [true]);
    var q = w.st.current().request;
    assert.strictEqual(q.count, 1);
    assert.strictEqual(q.quest, KEY);
    assert.deepStrictEqual(plain(note(w)), { pick: w.tikki, delta: 0, at: 1000000, over: null });
    plans(w, 20, MINUTE);
    assert.strictEqual(w.starts.length, 1);
    assert.strictEqual(says(w), 'RunGoing: ' + w.st.label());
    assert.strictEqual(row(w).state, w.S.QuestState.Running);
    assert.deepStrictEqual(w.told, [], 'nobody is asked or told');
});

t.test('the key takes the main quest too, and a dot becomes an underscore', function () {
    var w = setup({ pick: false });
    assert.strictEqual(w.api.runs.keyOf('A', 'Quest.B', 2), 'A|Quest_B|2');
    var q = island();
    q.name = COIN_QUEST;
    w.quests = [q];
    var key = COIN + '|' + COIN_QUEST + '|0';
    assert.strictEqual(choices(w).key, key);
    pick(w, w.tikki, key);
    plans(w);
    assert.strictEqual(w.starts[0].tag, key);
});

t.test('a missing, broken or misfit pick names the problem and starts nothing', function () {
    var w = setup({ step: { names: TIKKI } });
    pick(w, 'template:gone');
    plans(w);
    assert.strictEqual(says(w), 'Template problem: template is missing or unreadable');
    pick(w, 'junk');
    plans(w);
    assert.strictEqual(says(w), 'Template problem: template is missing or unreadable');
    pick(w, w.arctic);
    plans(w);
    assert.strictEqual(says(w), 'Template problem: does not count for this step');
    pick(w, '');
    plans(w);
    assert.strictEqual(says(w), 'User runs the map');
    assert.strictEqual(w.starts.length, 0);
});

// ---- no second run -------------------------------------------------------------

t.test('a finished run waits for its count, and is not repeated when none comes', function () {
    var w = begun();
    finish(w);
    plans(w);
    assert.strictEqual(says(w), 'RunCounting');
    assert.ok(note(w).over > 0);
    plans(w, 1, 2 * MINUTE);
    plans(w);
    assert.strictEqual(says(w), 'Adventure finished, but not counted');
    assert.strictEqual(row(w).state, w.S.QuestState.Blocked);
    plans(w, 30, MINUTE);
    assert.strictEqual(w.starts.length, 1);
    count(w);
    plans(w);
    assert.strictEqual(note(w), null, 'a late count still ends the note');
});

t.test('a paused and a stopped run start nothing', function () {
    var w = begun();
    w.st.pause(w.S.RunPause.User, 'paused by you');
    plans(w, 10, MINUTE);
    assert.strictEqual(says(w), 'Run paused: paused by you');
    w.st.resume();
    w.st.stop('too few troops');
    plans(w, 10, MINUTE);
    assert.strictEqual(says(w), 'Run stopped: too few troops');
    w.run.stop();
    plans(w, 10, MINUTE);
    assert.strictEqual(says(w), 'Run stopped');
    assert.strictEqual(w.starts.length, 1);
});

t.test('a series that stops after its map was finished counts as finished', function () {
    var w = begun();
    w.st.go(w.S.RunStep.ArriveHome, 'test');
    plans(w);
    w.st.stop('too few troops');
    plans(w);
    assert.strictEqual(says(w), 'RunCounting');
});

t.test('a restart in the middle of the run, and after it, starts nothing', function () {
    var w = begun();
    client(w);
    plans(w, 3, MINUTE);
    assert.ok(/^RunGoing/.test(says(w)), says(w));
    finish(w);
    plans(w);
    client(w);
    assert.strictEqual(w.run.questRun(KEY), null);
    plans(w);
    assert.strictEqual(says(w), 'RunCounting');
    plans(w, 5, MINUTE);
    assert.strictEqual(says(w), 'Adventure finished, but not counted');
    assert.strictEqual(w.starts.length, 1);
});

t.test('a restored backup starts nothing', function () {
    var w = setup();
    var B = w.S.modules.updater.backups;
    var res = B.create('0.1.0', '0.2.0');
    plans(w);
    w.run.stop();
    assert.strictEqual(B.restore(res.record, {}), true);
    client(w);
    plans(w, 10, MINUTE);
    assert.strictEqual(w.starts.length, 1);
    assert.strictEqual(says(w), 'Run stopped');
});

t.test('a step that cannot be read, or a missing quest, ends no note', function () {
    var w = begun();
    w.run.stop();
    pick(w, w.arctic);
    part(w).statuses[0].status = 'junk';
    var q = part(w);
    plans(w, 2);
    assert.ok(note(w));
    w.quests = [w.quests[0]];
    plans(w, 2);
    assert.ok(note(w));
    q.statuses[0].status = 0;
    q.statuses[0].deltaStart = 'junk';
    w.quests.push(q);
    pick(w, w.tikki);
    plans(w, 2);
    assert.ok(note(w));
    assert.strictEqual(w.starts.length, 1);
});

t.test('an unreadable count starts nothing', function () {
    var w = setup();
    part(w).statuses[0].deltaStart = 'junk';
    plans(w, 3);
    assert.strictEqual(says(w), 'Step status unreadable');
    assert.strictEqual(w.starts.length, 0);
    assert.strictEqual(note(w), null);
});

t.test('a note that could not be stored starts nothing', function () {
    var w = setup();
    var store = w.store.store;
    w.store.store = function (v, ns) {
        if (ns === 'steward.questsState') throw new Error('disk');
        store(v, ns);
    };
    plans(w, 3);
    assert.strictEqual(w.starts.length, 0);
    assert.strictEqual(w.st.run(), null);
});

// ---- several runs and the next round -------------------------------------------

t.test('three adventures take three runs, each after the count of the one before', function () {
    var w = begun({ step: { amount: 3 } });
    for (var n = 1; n <= 3; n++) {
        finish(w);
        plans(w, 3);
        assert.strictEqual(w.starts.length, n);
        count(w);
        plans(w);
        if (n === 1) assert.strictEqual(step(w).done, 1);
    }
    plans(w, 3);
    assert.strictEqual(w.starts.length, 3);
    assert.strictEqual(note(w), null);
});

t.test('the next round of the quest runs the same template once more', function () {
    var w = begun();
    finish(w);
    plans(w);
    count(w);
    plans(w);
    w.quests = [];
    plans(w, 3, MINUTE);
    w.quests = [main(), island()];
    plans(w, 5);
    assert.strictEqual(w.starts.length, 2);
    assert.strictEqual(w.starts[1].pick, w.tikki);
});

t.test('the main quest surely gone drops the note, a run that still goes keeps it', function () {
    var w = begun();
    w.quests = [];
    plans(w, 4, MINUTE);
    assert.ok(note(w));
    w.run.stop();
    plans(w);
    assert.strictEqual(note(w), null);
});

// ---- the user tries again --------------------------------------------------------

t.test('another pick allows a start, but not while the old run goes or may still count', function () {
    var w = begun();
    pick(w, w.arctic);
    plans(w, 3);
    assert.strictEqual(w.starts.length, 1);
    finish(w);
    plans(w, 3);
    assert.strictEqual(w.starts.length, 1);
    assert.strictEqual(says(w), 'RunCounting');
    plans(w, 1, 2 * MINUTE);
    plans(w, 2);
    assert.strictEqual(w.starts.length, 2);
    assert.strictEqual(w.starts[1].pick, w.arctic);

    w = begun();
    w.run.stop();
    pick(w, w.arctic);
    plans(w, 3);
    assert.strictEqual(w.starts.length, 2);
});

t.test('off and on during the run, then a late count: one start in all', function () {
    var w = begun();
    turn(w, false);
    turn(w, true);
    assert.ok(note(w));
    plans(w, 2);
    finish(w);
    plans(w);
    turn(w, false);
    turn(w, true);
    assert.ok(note(w), 'also while the game may still count it');
    plans(w, 1, MINUTE);
    count(w);
    plans(w, 3);
    assert.strictEqual(w.starts.length, 1);
    assert.strictEqual(note(w), null);
});

t.test('off and on after "not counted" or "Run stopped" allows one new start', function () {
    var w = begun();
    finish(w);
    plans(w, 4, MINUTE);
    turn(w, false);
    turn(w, true);
    plans(w, 5);
    assert.strictEqual(w.starts.length, 2);

    w = begun();
    w.run.stop();
    plans(w);
    turn(w, false);
    turn(w, true);
    plans(w, 5);
    assert.strictEqual(w.starts.length, 2);
});

t.test('an ended note is false, and is not written again by every pass or apply', function () {
    var w = begun();
    w.run.stop();
    turn(w, false);
    assert.strictEqual(w.S.kernel.settings.read('questsState').runs[KEY], false);
    var writes = 0;
    var store = w.store.store;
    w.store.store = function (v, ns) {
        if (ns === 'steward.questsState') writes++;
        store(v, ns);
    };
    w.api.applySettings();
    w.api.applySettings();
    assert.strictEqual(writes, 0);
});

// ---- waiting ---------------------------------------------------------------------

t.test('a run of the user or an open adventure is waited for, never replaced', function () {
    var w = setup();
    w.own = [{ name: 'Bandits', zoneId: 7 }];
    plans(w, 3);
    assert.strictEqual(says(w), 'RunWaits: Waiting, an adventure is open');
    w.own = null;
    plans(w);
    assert.ok(/^RunWaits: .*cannot be read/.test(says(w)));
    w.own = [];
    assert.strictEqual(w.run.start(w.arctic.split(':')[1]), true);
    var id = w.st.run().id;
    plans(w, 3);
    assert.strictEqual(says(w), 'RunWaits: Waiting for the run "Arctic farm"');
    assert.strictEqual(w.st.run().id, id);
    assert.strictEqual(w.starts.length, 0);
    assert.strictEqual(note(w), null);
    w.st.done();
    plans(w);
    assert.strictEqual(w.starts.length, 1);
});

t.test('without a map the step says so and starts once one is there', function () {
    var w = setup();
    w.maps[TIKKI] = 0;
    plans(w, 3);
    assert.strictEqual(says(w), 'RunNoMap');
    assert.strictEqual(w.starts.length, 0);
    w.maps[TIKKI] = 1;
    plans(w);
    assert.strictEqual(w.starts.length, 1);
});

t.test('a start refused for good waits, a refusal that passes does not', function () {
    var w = setup();
    w.check = { listOk: false };
    plans(w, 2);
    assert.strictEqual(w.noted.length, 2);
    assert.strictEqual(note(w), null);
    assert.strictEqual(says(w), 'RunDue');
    w.check = { ok: false, problems: [{ message: 'no such general' }], warnings: [] };
    plans(w, 4);
    assert.strictEqual(w.noted.length, 3, 'asked once');
    assert.strictEqual(note(w), null);
    assert.strictEqual(says(w), 'Template problem: no such general');
    w.check = { ok: true, problems: [], warnings: [], loadoutKeys: { '1.1': true } };
    w.clock.t += w.api.RETRY_MS;
    plans(w);
    assert.strictEqual(w.starts.length, 1);
    assert.deepStrictEqual(w.told, []);
});

t.test('claims, reads and payments go first', function () {
    var other = { key: 'wed', name: WEDDING_QUEST, mode: 5, finished: true, triggers: [], ends: [], statuses: [] };
    var w = setup({ quests: [main(), island(), other] });
    turn(w, true, WEDDING);
    plans(w);
    other.mode = 2;
    other.finished = false;
    plans(w);
    other.mode = 3;
    other.triggers = [{ triggerIdx: 0, type: 18, condition: 0, name_string: 'Bread', amount: 5 }];
    other.statuses = [{ status: 0, deltaStart: 0 }];
    w.S.core.resources.amount = function () { return 100; };
    plans(w);
    assert.strictEqual(w.actions.length, 3, w.actions.join());
    assert.strictEqual(w.starts.length, 0);
    w.S.core.resources.amount = function () { return 0; };
    plans(w);
    assert.strictEqual(w.starts.length, 1);
});

t.test('no run starts while another quest rests after its claim, and its read goes first', function () {
    var sub = { key: 'cake', name: 'BuffQuestWeddingCake', mode: 5, finished: true, triggers: [], ends: [], statuses: [] };
    var wed = main();
    wed.key = 'wed';
    wed.name = WEDDING_QUEST;
    wed.ends[0].item_string = sub.name;
    var w = setup({ quests: [main(), island(), wed, sub] });
    turn(w, true, WEDDING);
    w.S.core.actions.attempt = function (def, onDone) {
        w.actions.push(def.label);
        onDone({ status: w.S.ActionResult.Verified });
        return true;
    };
    plans(w, 1, 0);
    assert.strictEqual(w.actions.length, 1);
    // The claim closed the first step, and the next part is there, unread.
    wed.mode = 2;
    w.quests.pop();
    w.clock.t += w.api.SETTLE_MS - 1;
    plans(w, 1, 0);
    assert.strictEqual(w.starts.length, 0);
    assert.strictEqual(w.noted.length, 0);
    assert.strictEqual(w.actions.length, 1);
    w.clock.t += 1;
    plans(w, 1, 0);
    assert.strictEqual(w.actions.length, 2, w.actions.join());
    assert.strictEqual(w.starts.length, 0, 'the read goes first');
    wed.mode = 3;
    plans(w, 1, 0);
    assert.strictEqual(w.starts.length, 1);
    assert.strictEqual(w.starts[0].tag, KEY);
});

t.test('two quests: one start, the other waits for that run', function () {
    var second = island();
    second.name = WEDDING_QUEST;
    second.key = 'wed';
    var w = setup({ quests: [main(), island(), second] });
    turn(w, true, WEDDING);
    pick(w, w.tikki, WEDDING + '|' + WEDDING_QUEST + '|0');
    plans(w);
    assert.strictEqual(w.noted.length, 1, 'one start per pass');
    plans(w, 5);
    assert.strictEqual(w.starts.length, 1);
    assert.strictEqual(w.starts[0].tag, KEY);
});

// ---- which templates fit ---------------------------------------------------------

t.test('a level gate leaves out what is below it, also a pick made before', function () {
    var w = setup({ step: { level: 9 } });
    plans(w, 3);
    assert.strictEqual(w.starts.length, 0);
    assert.strictEqual(says(w), 'Template problem: does not count for this step');
    var c = choices(w);
    assert.deepStrictEqual(plain(c.options.map(function (o) { return o.value; })), [w.arctic, w.tikki]);
    assert.strictEqual(c.options[1].label, 'My Tikki (does not fit)');
    assert.strictEqual(c.picked, w.tikki);
    assert.strictEqual(c.unread, false);
    pick(w, w.arctic);
    plans(w);
    assert.strictEqual(w.starts.length, 1);
});

t.test('an unreadable level or filter starts nothing until it reads again', function () {
    var w = setup({ step: { level: 9 } });
    pick(w, w.arctic);
    var d = w.defs[1].GetDifficulty;
    w.defs[1].GetDifficulty = function () { throw new Error('bridge'); };
    plans(w, 2);
    assert.strictEqual(says(w), 'Template problem: adventure level or type not readable');
    assert.strictEqual(choices(w).unread, true);
    w.defs[1].GetDifficulty = d;
    var tier = part(w).ends[0].tier;
    delete part(w).ends[0].tier;
    plans(w, 2);
    assert.strictEqual(says(w), 'User runs the map');
    var c = choices(w);
    assert.strictEqual(c.unread, true);
    assert.deepStrictEqual(plain(c.options.map(function (o) { return o.value; })), [w.arctic], 'only the stored pick');
    assert.strictEqual(w.starts.length, 0);
    part(w).ends[0].tier = tier;
    plans(w);
    assert.strictEqual(w.starts.length, 1);
});

t.test('scenarios and ventures are offered only when the step names them', function () {
    function offered(opts) { return values(setup({ step: opts, pick: false })).join(); }
    var w = setup({ pick: false });
    var both = [w.arctic, w.tikki].sort().join();
    function sorted(s) { return s.split(',').sort().join(); }
    assert.strictEqual(sorted(offered({})), both);
    assert.strictEqual(sorted(offered({ modes: 'classic,pve' })), both);
    assert.strictEqual(offered({ names: '%Venture' }), '');
    assert.strictEqual(offered({ names: '%twins' }), '');
    assert.strictEqual(offered({ types: 'Venture' }), w.venture);
    assert.strictEqual(offered({ names: VENTURE }), w.venture);
    assert.strictEqual(offered({ names: TWINS }), w.twins);
    assert.strictEqual(offered({ types: 'Mission' }), w.twins);
});

t.test('a picked venture does not start for "any adventure"', function () {
    var w = setup();
    pick(w, w.venture);
    plans(w, 3);
    assert.strictEqual(w.starts.length, 0);
    assert.strictEqual(says(w), 'Template problem: does not count for this step');
});

t.test('choices name template, adventure and maps', function () {
    var w = setup({ step: { names: TIKKI }, pick: false });
    var name = w.S.core.adventures.label(TIKKI);
    function label() { return choices(w).options[0].label; }
    assert.strictEqual(label(), 'My Tikki - ' + name + ' (1 map)');
    w.maps[TIKKI] = 3;
    assert.strictEqual(label(), 'My Tikki - ' + name + ' (3 maps)');
    delete w.maps[TIKKI];
    assert.strictEqual(label(), 'My Tikki - ' + name + ' (0 maps)');
    w.maps = null;
    assert.strictEqual(label(), 'My Tikki - ' + name);
    assert.strictEqual(choices(w).picked, '');
    pick(w, 'template:gone');
    var last = choices(w).options[1];
    assert.deepStrictEqual(plain(last), { value: 'template:gone', label: 'gone (does not fit)', group: 'Adventures' });
});

t.test('choices keep the kinds together, a pick that does not fit last in its kind', function () {
    var w = setup({ step: { names: TIKKI + ',' + TWINS }, pick: false });
    function groups() { return plain(choices(w).options.map(function (o) { return [o.value, o.group]; })); }
    var tikki = [w.tikki, 'Adventures'], twins = [w.twins, 'Scenarios'];
    assert.deepStrictEqual(groups(), [tikki, twins]);
    pick(w, w.arctic);
    assert.deepStrictEqual(groups(), [tikki, [w.arctic, 'Adventures'], twins]);
    pick(w, 'scenario:gone');
    assert.deepStrictEqual(groups(), [tikki, twins, ['scenario:gone', 'Scenarios']]);
    pick(w, 'nonsense');
    assert.deepStrictEqual(groups(), [tikki, twins, ['nonsense', null]]);
});

t.test('the card reads write nothing', function () {
    var w = setup();
    plans(w, 1, 0);
    w.run.stop();
    var writes = 0;
    var store = w.store.store;
    w.store.store = function (v, ns) { writes++; store(v, ns); };
    var disk = JSON.stringify(w.fs.disk);
    pick(w, w.arctic);
    writes = 0;
    w.S.kernel.hostRead.pass(function () {
        var r = w.api.readRow(w.api.byId(COIN));
        r.steps.forEach(function (s) {
            if (s.rule) w.api.runs.choices(w.api.byId(COIN), s);
        });
    });
    assert.strictEqual(writes, 0);
    assert.strictEqual(JSON.stringify(w.fs.disk), disk);
    assert.strictEqual(w.starts.length, 1);
});
