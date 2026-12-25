'use strict';

// The explorers module with per-kind allowed searches: the plan pass, the
// once-per-change idle line and the send-time check of the queue action.

var t = require('../runner');
var harness = require('../harness');

var KIND = 77;

// Subtask durations in ms; only the ids and labels matter here.
var SUBTASKS = [
    { subTaskID: 0, duration:  7200000, taskType_string: 'Short' },
    { subTaskID: 1, duration:  7200000, taskType_string: 'Medium' },
    { subTaskID: 2, duration: 14400000, taskType_string: 'Long' },
    { subTaskID: 3, duration: 28800000, taskType_string: 'EvenLonger' },
    { subTaskID: 6, duration: 57600000, taskType_string: 'Prolonged' }
];

// level: player level for the task level gates (default 60). opts (optional):
// mainSettings are the host settings, names the active event names; giving
// names also stubs the event stop dates so a treasure event reads as live.
function boot(level, opts) {
    var H = harness.boot(opts ? { host: { mainSettings: opts.mainSettings } } : undefined);
    if (opts && opts.names) {
        var stops = { 'XMAS2026_Content': 1794819600000, 'XMAS2026_Shop': 1795381200000 };
        var em = H.host.game.gi.mEventManager;
        em.GetActiveEventNames = function () { return opts.names; };
        em.GetEventStopDate = function (n) { return stops[n] || null; };
    }
    var cls = H.specs.kindClass({ 77: 'Dorina' }, 1);
    H.host.game.def = function (name) {
        if (name === 'Specialists::cSpecialist') return cls;
        if (name === 'global') {
            return { specialistTaskDefinitions_vector: [null, { subtasks_vector: SUBTASKS }] };
        }
        return null;
    };
    H.host.game.player = { GetPlayerLevel: function () { return level; } };
    return H;
}

function explorer(H, opts) {
    opts.type = 1;
    opts.kind = KIND;
    return H.specs.spec(opts);
}

function mount(H, list) {
    var z = H.zone.zone()
        .specialists(list)
        .mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    return z;
}

function writeSettings(H, kinds, extra) {
    var s = extra || {};
    s.enabled = true;
    s.dispatchDelay = 0;
    s.kinds = kinds;
    H.settings.write('explorers', s);
}

function tasksOf(H) {
    return H.queued().map(function (e) { return e.params[2]; });
}

function idleLines(H) {
    return H.logs().filter(function (l) {
        return l.category === 'explorers' && /left idle/.test(String(l.args && l.args[0]));
    });
}

function skipLines(H) {
    return H.logs().filter(function (l) {
        return l.category === 'explorers' && /no longer allowed/.test(l.args.join(' '));
    });
}

// The registered dispatch queue action, captured while the module boots.
function dispatchAction(H) {
    var q = H.Steward.kernel.queue;
    var orig = q.action;
    var fn = null;
    q.action = function (name, f) {
        if (name === 'explorers.dispatch') fn = f;
        return orig.apply(q, arguments);
    };
    H.module('explorers').boot();
    q.action = orig;
    return fn;
}

// Counts the send-guard notes made from now on.
function spyNotes(H) {
    var g = H.Steward.core.specialists.sendGuard;
    var note = g.note;
    var n = { count: 0 };
    g.note = function () { n.count++; return note.apply(g, arguments); };
    return n;
}

t.test('a stored kind set sends every explorer of that kind on the set task', function () {
    var H = boot(60);
    var T = H.Steward.ExplorerTask;
    mount(H, [explorer(H, { name: 'one', uid: 'e1' }), explorer(H, { name: 'two', uid: 'e2' })]);
    writeSettings(H, { '77': { tasks: [T.Long], events: false } });

    H.module('explorers').plan({ zone: { isHome: true } });

    t.assert.strictEqual(H.queued().length, 2);
    t.assert.strictEqual(JSON.stringify(tasksOf(H)), JSON.stringify([T.Long, T.Long]));
    t.assert.strictEqual(idleLines(H).length, 0);
});

t.test('the by-name override still wins over the kind set', function () {
    var H = boot(60);
    var T = H.Steward.ExplorerTask;
    mount(H, [explorer(H, { name: 'one', uid: 'e1' }), explorer(H, { name: 'two', uid: 'e2' })]);
    var ov = {};
    ov.one = T.Medium;
    writeSettings(H, { '77': { tasks: [T.Long], events: false } }, { overrides: ov });

    H.module('explorers').plan({ zone: { isHome: true } });

    var byKey = {};
    H.queued().forEach(function (e) { byKey[e.params[0]] = e.params[2]; });
    t.assert.strictEqual(byKey.e1, T.Medium);
    t.assert.strictEqual(byKey.e2, T.Long);
});

t.test('an unrunnable set queues nothing, logs once across passes and sends when the level allows', function () {
    var level = 30;
    var H = boot(30);
    H.host.game.player = { GetPlayerLevel: function () { return level; } };
    var T = H.Steward.ExplorerTask;
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    writeSettings(H, { '77': { tasks: [T.EvenLonger, T.Prolonged], events: true } });
    var notes = spyNotes(H);
    var m = H.module('explorers');

    m.plan({ zone: { isHome: true } });
    m.plan({ zone: { isHome: true } });

    t.assert.strictEqual(H.queued().length, 0);
    t.assert.strictEqual(idleLines(H).length, 1);
    t.assert.ok(/Dorina/.test(String(idleLines(H)[0].args[0])), String(idleLines(H)[0].args[0]));
    t.assert.strictEqual(notes.count, 0);

    level = 60;
    m.plan({ zone: { isHome: true } });

    t.assert.strictEqual(H.queued().length, 1);
    t.assert.strictEqual(H.queued()[0].params[2], T.Prolonged);
    t.assert.strictEqual(idleLines(H).length, 1);
});

t.test('the queue action skips a task a Save removed from the set, with one log and no note', function () {
    var H = boot(60);
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var sends = [];
    c.send = function (spec, task) { sends.push(task); return true; };
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    writeSettings(H, { '77': { tasks: [T.Long], events: false } });
    var fire = dispatchAction(H);
    var notes = spyNotes(H);
    H.clearLogs();

    fire(['e1', 'one', T.Short]);

    t.assert.strictEqual(sends.length, 0);
    t.assert.strictEqual(skipLines(H).length, 1);
    t.assert.strictEqual(notes.count, 0);

    fire(['e1', 'one', T.Long]);

    t.assert.strictEqual(sends.length, 1);
    t.assert.strictEqual(sends[0], T.Long);
});

t.test('an override-sourced task is not re-checked against the kind set', function () {
    var H = boot(60);
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var sends = [];
    c.send = function (spec, task) { sends.push(task); return true; };
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    var ov = {};
    ov.one = T.Short;
    writeSettings(H, { '77': { tasks: [T.Long], events: false } }, { overrides: ov });
    var fire = dispatchAction(H);
    H.clearLogs();

    fire(['e1', 'one', T.Short]);

    t.assert.strictEqual(sends.length, 1);
    t.assert.strictEqual(sends[0], T.Short);
    t.assert.strictEqual(skipLines(H).length, 0);
});

t.test('#208: during the event an unmarked adventure-only row sends an event treasure search', function () {
    var H = boot(60, {
        mainSettings: { explDefTaskByType: { '77': '2,3' } },
        names: ['XMAS2026_Content', 'XMAS2026_Shop']
    });
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var sends = [];
    c.send = function (spec, task) { sends.push(task); return true; };
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    writeSettings(H, { '77': { tasks: [T.AdventureZoneVeryLong], events: false } });
    var fire = dispatchAction(H);
    H.clearLogs();

    H.module('explorers').plan({ zone: { isHome: true } });

    t.assert.strictEqual(H.queued().length, 1);
    var q = H.queued()[0].params[2];
    t.assert.strictEqual(c.isEventTreasureTask(q), true);
    t.assert.ok(q !== T.AdventureZoneVeryLong, 'queued ' + q);

    fire(H.queued()[0].params);

    t.assert.strictEqual(sends.length, 1);
    t.assert.strictEqual(sends[0], q);
    t.assert.strictEqual(skipLines(H).length, 0);
});

// Plans one explorer with no kind set, then fires the queued action. Returns
// the queued task, the module's pick and what the action sent.
function planAndSend(level) {
    var H = boot(level);
    var c = H.Steward.core.specialists;
    var sends = [];
    c.send = function (spec, task) { sends.push(task); return true; };
    var spec = explorer(H, { name: 'one', uid: 'e1' });
    mount(H, [spec]);
    writeSettings(H, {});
    var fire = dispatchAction(H);

    H.module('explorers').plan({ zone: { isHome: true } });
    t.assert.strictEqual(H.queued().length, 1);
    var params = H.queued()[0].params;
    var picked = H.Steward.modules.explorers.pick(spec).task;
    fire(params);

    return { T: H.Steward.ExplorerTask, queued: params[2], picked: picked, sends: sends };
}

t.test('plan and send use the longest search the player level allows', function () {
    var r = planAndSend(45);
    t.assert.strictEqual(r.queued, r.T.EvenLonger);
    t.assert.strictEqual(r.picked, r.queued);
    t.assert.strictEqual(r.sends.length, 1);
    t.assert.strictEqual(r.sends[0], r.queued);
});

t.test('an unreadable level still plans and sends the longest search', function () {
    var r = planAndSend(0);
    t.assert.strictEqual(r.queued, r.T.Prolonged);
    t.assert.strictEqual(r.sends.length, 1);
    t.assert.strictEqual(r.sends[0], r.T.Prolonged);
});
