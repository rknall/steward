'use strict';

// One adventure run for a quest step: run.canStart, startOne and questRun.
// A start asks nothing, tells nothing and never replaces a run that is not
// Done, and a refusal stores nothing.
//
// The setup boots the bundle with one template (Knights on BlackKnights) and
// the checked-in twins scenario. The own adventures and the star menu are read
// through the host stubs, so the map record and run.json behave as in the
// game; w.own and w.maps set what they hold (null: unreadable).

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var A = require('../stubs/army');
var FS = require('fs');
var PATH = require('path');

var assert = t.assert;

var ADV = 'BlackKnights';
var TWINS_ADV = 'BuffAdventures_twins_easy';
var TAG = 'coin|Sub1|2';

function plain(v) { return JSON.parse(JSON.stringify(v)); }

// A host over fs; a second one over the same fs is a client restart.
function client(fs) {
    var w = { fs: fs, told: [], own: [], home: true, held: null, known: true,
        check: { ok: true, problems: [], warnings: [], loadoutKeys: { '1.1': true } } };
    var H = harness.boot({ host: { air: fs.air, showGameAlert: function (m) { w.told.push('alert ' + m); } } });
    var S = H.Steward;
    w.H = H;
    w.S = S;
    w.run = S.modules.adventures.run;
    w.st = S.modules.adventures.state;
    S.modules.adventures.builtinScenarios = {
        twins: FS.readFileSync(PATH.join(__dirname, '..', '..', 'scenarios', 'twins.json'), 'utf8')
    };
    A.install(H, { buffs: [], adventureDefs: [A.adventureDef({ name: TWINS_ADV, type: 'Mission' })] });
    var prev = H.host.game.def;
    H.host.game.def = function (name) {
        if (name === 'com.bluebyte.tso.adventure.logic::AdventureManager') {
            return { getInstance: function () { return {
                getAdventures: function () {
                    return w.own === null ? null : w.own.map(function (a) {
                        return { adventureName: a.name, zoneID: a.zoneId };
                    });
                },
                isMyAdventure: function () { return true; }
            }; } };
        }
        return prev(name);
    };
    w.maps = {};
    w.maps[ADV] = 1;
    w.maps[TWINS_ADV] = 1;
    S.core.buffs.mapStock = function (name) { return w.maps === null ? null : (w.maps[name] || 0); };
    S.core.buffs.mapCounts = function () { return w.maps; };
    S.core.zone.isHome = function () { return w.home; };
    S.core.production.isProduceable = function () { return w.known; };
    S.kernel.foreign.held = function (scope) { return scope === S.ForeignHold.MapStart ? w.held : null; };
    S.modules.adventures.executor.check = function () { return w.check; };
    H.ctx.prompt = function (text) { w.told.push('prompt ' + text); return '1'; };
    H.ctx.confirm = function (text) { w.told.push('confirm ' + text); return true; };
    var notify = S.kernel.ui.notify;
    S.kernel.ui.notify = function (m) { w.told.push('notify ' + m); return notify(m); };
    return w;
}

function setup() {
    var w = client(airfs.make());
    var r = w.S.modules.adventures.templates.save({ label: 'Knights', adventure: ADV, loadout: 'C:/b/l.txt',
        waves: ['C:/b/w1.json'], speedBuff: 'SpeedBuffDefault' }, 1001);
    assert.ok(r.ok, JSON.stringify(r.problems));
    w.pick = { kind: 'template', id: r.id };
    return w;
}

function runFile(w) {
    var k = Object.keys(w.fs.disk).filter(function (p) { return /run\.json$/.test(p); })[0];
    return k ? w.fs.disk[k] : null;
}

// The state a refusal must leave as it was.
function slot(w) {
    var rs = w.st.current();
    return JSON.stringify([rs.request, rs.run]);
}

// canStart and startOne both refuse with this answer and store nothing.
function refused(w, wait, message, noMap, pick) {
    var before = slot(w);
    pick = pick === undefined ? w.pick : pick;
    w.told.length = 0;
    var r = plain(w.run.startOne(pick, TAG));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.wait, wait, r.message);
    assert.strictEqual(r.noMap, noMap === true);
    if (message instanceof RegExp) assert.ok(message.test(r.message), r.message);
    else assert.strictEqual(r.message, message);
    assert.strictEqual(slot(w), before);
    assert.deepStrictEqual(w.told, [], 'nothing asked or told');
    return r;
}

// refused, and canStart alone gives the same answer.
function blocked(w, wait, message, noMap, pick) {
    var r = refused(w, wait, message, noMap, pick);
    var c = plain(w.run.canStart(pick === undefined ? w.pick : pick));
    assert.deepStrictEqual(c, { wait: r.wait, noMap: r.noMap, message: r.message });
}

function started(w) {
    assert.deepStrictEqual(plain(w.run.startOne(w.pick, TAG)), { ok: true });
}

// ---- a start -----------------------------------------------------------------

t.test('startOne stores a request of one run with the tag and a run at Muster', function () {
    var w = setup();
    assert.strictEqual(w.run.canStart(w.pick), null);
    started(w);
    var q = w.st.current().request;
    var r = w.st.run();
    assert.strictEqual(q.quest, TAG);
    assert.strictEqual(q.count, 1);
    assert.strictEqual(q.templateId, w.pick.id);
    assert.strictEqual(q.queue, null);
    assert.strictEqual(r.step, w.S.RunStep.Muster);
    assert.strictEqual(r.status, w.S.RunStatus.Running);
    assert.strictEqual(r.zoneId, null);
    assert.strictEqual(JSON.parse(runFile(w)).request.quest, TAG);
    assert.deepStrictEqual(w.told, [], 'nothing asked or told');
    var lines = w.H.logs().filter(function (l) { return l.args.join(' ').indexOf(TAG) !== -1; });
    assert.strictEqual(lines.length, 1);
    refused(w, true, 'Waiting for the run "Knights"');
});

t.test('startOne starts a scenario pick at its first trip', function () {
    var w = setup();
    w.pick = { kind: 'scenario', id: 'twins' };
    started(w);
    assert.strictEqual(w.st.run().scenarioId, 'twins');
    assert.strictEqual(w.st.run().trip, 0);
    assert.strictEqual(w.st.current().request.templateId, '');
    assert.strictEqual(w.st.current().request.quest, TAG);
    assert.deepStrictEqual(w.told, []);
});

t.test('a run started from the menu carries no quest', function () {
    var w = setup();
    assert.strictEqual(w.run.start(w.pick.id), true);
    assert.strictEqual(w.st.current().request.quest, null);
    assert.strictEqual(w.run.questRun(TAG), null);
    assert.strictEqual(w.run.questRun(null), null, 'no tag is no match for a run without one');
});

t.test('canStart writes no file and leaves the map record alone', function () {
    var w = setup();
    var before = JSON.stringify(w.st.current().maps);
    assert.strictEqual(w.run.canStart(w.pick), null);
    w.own = [{ name: 'Bandits', zoneId: 7 }];
    assert.strictEqual(w.run.canStart(w.pick).wait, true);
    assert.strictEqual(runFile(w), null);
    assert.strictEqual(JSON.stringify(w.st.current().maps), before);
});

// ---- the slot -----------------------------------------------------------------

t.test('a running, paused or requested run is waited for', function () {
    var w = setup();
    w.run.start(w.pick.id);
    blocked(w, true, 'Waiting for the run "Knights"');
    w.st.pause(w.S.RunPause.User, 'paused by you');
    blocked(w, true, 'Waiting for the run "Knights"');
    w.st.current().run = null;
    blocked(w, true, 'Waiting for the run "Knights"');
});

t.test('a settled run that still regroups or retrains is waited for', function () {
    var w = setup();
    w.run.start(w.pick.id);
    ['ArriveHome', 'Retrain'].forEach(function (step) {
        w.st.go(w.S.RunStep[step], 'test');
        assert.strictEqual(w.st.settled(w.st.current()), true);
        blocked(w, true, 'Waiting for the run "Knights"');
    });
});

t.test('a stopped series is waited for and names the way out', function () {
    var w = setup();
    w.run.start(w.pick.id);
    w.st.stop('too few troops');
    blocked(w, true, 'The run "Knights" stopped: too few troops. "Stop run" clears it');
    w.run.stop();
    assert.strictEqual(w.run.canStart(w.pick), null);
});

t.test('a Done run is replaced', function () {
    var w = setup();
    w.run.start(w.pick.id);
    w.st.done();
    var old = w.st.run().id;
    w.told.length = 0;
    started(w);
    assert.ok(w.st.run().id > old);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Running);
    assert.strictEqual(w.st.current().request.quest, TAG);
    assert.deepStrictEqual(w.told, []);
});

t.test('a run state file that could not be read is not overwritten', function () {
    var w = setup();
    w.st.current().fileUnread = true;
    blocked(w, true, /saved adventure run cannot be read/);
    assert.strictEqual(runFile(w), null);
});

// ---- the island, the open maps, the star menu --------------------------------

t.test('any own adventure open, the picked one included, is waited for', function () {
    var w = setup();
    w.own = [{ name: ADV, zoneId: 77 }];
    blocked(w, true, 'Waiting, an adventure is open');
    w.own = [{ name: 'Bandits', zoneId: 78 }];
    blocked(w, true, 'Waiting, an adventure is open');
});

t.test('unreadable is never "none open" or "no map"', function () {
    var w = setup();
    w.own = null;
    blocked(w, true, 'Your open adventures cannot be read right now');
    w.own = [{ name: '', zoneId: 5 }];
    blocked(w, true, 'Your open adventures cannot be read right now');
    w.own = [];
    w.maps = null;
    blocked(w, true, 'The star menu cannot be read right now');
});

t.test('no map in the Star waits with noMap', function () {
    var w = setup();
    w.maps[ADV] = 0;
    blocked(w, true, 'No map in the Star', true);
});

t.test('away from home, an unknown zone and autoTSO are waited for', function () {
    var w = setup();
    w.home = false;
    blocked(w, true, 'Waiting for the home island');
    w.home = null;
    blocked(w, true, 'Waiting for the home island');
    w.home = true;
    w.held = w.S.kernel.foreign.HELD;
    blocked(w, true, w.S.kernel.foreign.HELD);
});

// ---- the pick ------------------------------------------------------------------

t.test('a missing, broken or unknown pick needs the user', function () {
    var w = setup();
    var text = 'template is missing or unreadable';
    blocked(w, false, text, false, { kind: 'template', id: 'gone' });
    blocked(w, false, text, false, { kind: 'venture', id: w.pick.id });
    blocked(w, false, text, false, null);
    var path = w.S.modules.adventures.templates.pathOf(w.pick.id);
    var key = Object.keys(w.fs.disk).filter(function (k) {
        return k === String(path).replace(/\\/g, '/') || k === path;
    })[0];
    w.fs.disk[key] = '{ not json';
    blocked(w, false, text);
});

t.test('a refused start check needs the user, an unreadable list waits', function () {
    var w = setup();
    w.check = { ok: false, problems: [{ message: 'wave 1: no such general' }], warnings: [] };
    refused(w, false, 'wave 1: no such general');
    w.check = { listOk: false };
    refused(w, true, 'The specialist list cannot be read right now');
    w.known = null;
    refused(w, true, 'The item definitions cannot be read right now', false, { kind: 'scenario', id: 'twins' });
    w.known = false;
    refused(w, false, /^unknown item /, false, { kind: 'scenario', id: 'twins' });
});

// ---- where the run stands --------------------------------------------------------

t.test('questRun answers for its own tag in every state', function () {
    var w = setup();
    var Q = w.S.QuestRun;
    assert.strictEqual(w.run.questRun(TAG), null);
    started(w);
    assert.strictEqual(w.run.questRun('other|tag|0'), null);
    assert.deepStrictEqual(plain(w.run.questRun(TAG)), { state: Q.Running, text: w.st.label() });
    assert.ok(w.st.label());
    w.st.pause(w.S.RunPause.User, 'paused by you');
    assert.deepStrictEqual(plain(w.run.questRun(TAG)), { state: Q.Paused, text: 'paused by you' });
    w.st.resume();
    w.st.go(w.S.RunStep.ArriveHome, 'test');
    assert.deepStrictEqual(plain(w.run.questRun(TAG)), { state: Q.Finished, text: '' });
    w.st.done();
    assert.deepStrictEqual(plain(w.run.questRun(TAG)), { state: Q.Finished, text: '' });
    started(w);
    w.st.stop('map did not load');
    assert.deepStrictEqual(plain(w.run.questRun(TAG)), { state: Q.Stopped, text: 'map did not load' });
    w.run.stop();
    assert.strictEqual(w.run.questRun(TAG), null);
});

t.test('a request without a run is Running', function () {
    var w = setup();
    started(w);
    w.st.current().run = null;
    assert.strictEqual(w.run.questRun(TAG).state, w.S.QuestRun.Running);
});

t.test('the tag survives a client restart; a file without one loads as null', function () {
    var w = setup();
    started(w);
    var again = client(w.fs);
    again.st.load();
    assert.strictEqual(again.st.current().request.quest, TAG);
    assert.strictEqual(again.run.questRun(TAG).state, again.S.QuestRun.Running);

    var key = Object.keys(w.fs.disk).filter(function (p) { return /run\.json$/.test(p); })[0];
    var f = JSON.parse(w.fs.disk[key]);
    delete f.request.quest;
    w.fs.disk[key] = JSON.stringify(f);
    var old = client(w.fs);
    old.st.load();
    assert.ok(old.st.run(), 'the run itself loads');
    assert.strictEqual(old.st.current().request.quest, null);
});
