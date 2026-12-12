'use strict';

// The explorers module with an imported client template: precedence against
// the by-name override and auto routing, the pause during a treasure event,
// and the send-time check of the queue action.

var t = require('../runner');
var harness = require('../harness');

var KIND = 77;

var SUBTASKS = [
    { subTaskID: 0, duration:  7200000, taskType_string: 'Short' },
    { subTaskID: 1, duration:  7200000, taskType_string: 'Medium' },
    { subTaskID: 2, duration: 14400000, taskType_string: 'Long' },
    { subTaskID: 3, duration: 28800000, taskType_string: 'EvenLonger' },
    { subTaskID: 6, duration: 57600000, taskType_string: 'Prolonged' }
];

function boot() {
    var H = harness.boot();
    var cls = H.specs.kindClass({ 77: 'Dorina' }, 1);
    H.host.game.def = function (name) {
        if (name === 'Specialists::cSpecialist') return cls;
        if (name === 'global') {
            return { specialistTaskDefinitions_vector: [null, { subtasks_vector: SUBTASKS }] };
        }
        return null;
    };
    H.host.game.player = { GetPlayerLevel: function () { return 60; } };
    return H;
}

// The classifier takes base type 1 for an explorer.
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

// entries: { uid: task }. The stored entry shape is { key, task, name }.
function write(H, mode, entries, extra) {
    var s = extra || {};
    s.enabled = true;
    s.dispatchDelay = 0;
    if (mode) s.mode = mode;
    var map = {};
    for (var uid in entries) {
        if (Object.prototype.hasOwnProperty.call(entries, uid)) {
            map[uid] = { key: uid, task: entries[uid], name: uid };
        }
    }
    s.template = { file: 'explorers.json', entries: map };
    H.settings.write('explorers', s);
}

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

function plan(H) {
    H.module('explorers').plan({ zone: { isHome: true } });
    return H.queued().map(function (e) { return e.params[0] + '>' + e.params[2]; }).sort();
}

function treasureEvent(H) {
    H.Steward.core.events.active = function () {
        return [{ code: 'HW', categories: { treasure: true } }];
    };
}

t.test('mode Template sends the template task over auto routing', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    write(H, H.Steward.SpecialistMode.Template, { e1: T.Prolonged });
    t.assert.deepStrictEqual(plan(H), ['e1>' + T.Prolonged]);
    var p = H.Steward.modules.explorers.pick(H.specs.spec({ type: 1, uid: 'e1' }));
    t.assert.strictEqual(p.source, H.Steward.TaskSource.Template);
});

t.test('mode Auto ignores the stored template', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    write(H, H.Steward.SpecialistMode.Auto, { e1: T.Short });
    var p = H.Steward.modules.explorers.pick(explorer(H, { name: 'one', uid: 'e1' }));
    t.assert.strictEqual(p.source, H.Steward.TaskSource.Auto);
    t.assert.notStrictEqual(p.task, T.Short);
});

t.test('a by-name override beats the template', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    var ov = { one: T.Long };
    write(H, H.Steward.SpecialistMode.Template, { e1: T.Prolonged }, { overrides: ov });
    t.assert.deepStrictEqual(plan(H), ['e1>' + T.Long]);
    var p = H.Steward.modules.explorers.pick(explorer(H, { name: 'one', uid: 'e1' }));
    t.assert.strictEqual(p.source, H.Steward.TaskSource.Override);
});

t.test('a treasure event pauses the template entry and auto routing decides', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var e1 = explorer(H, { name: 'one', uid: 'e1' });
    mount(H, [e1]);
    write(H, H.Steward.SpecialistMode.Template, { e1: T.Prolonged });
    treasureEvent(H);
    var m = H.Steward.modules.explorers;
    var p = m.pick(e1);
    t.assert.strictEqual(p.source, H.Steward.TaskSource.Auto);
    t.assert.strictEqual(m.templateTask(m.readSettings(), 'e1', null), null);
});

t.test('a stale uid entry makes no log line and sends nobody else', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    write(H, H.Steward.SpecialistMode.Template, { gone: T.Prolonged });
    H.clearLogs();
    var sent = plan(H);
    t.assert.strictEqual(sent.length, 1);
    t.assert.notStrictEqual(sent[0], 'gone>' + T.Prolonged);
    var mentions = H.logs().filter(function (l) {
        return /gone/.test(l.args.join(' ')) || l.level === 'warn' || l.level === 'error';
    });
    t.assert.strictEqual(mentions.length, 0);
});

t.test('dispatch sends a template task that the kind restriction excludes, and logs it', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var sends = [];
    c.send = function (spec, task) { sends.push(task); return true; };
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    write(H, H.Steward.SpecialistMode.Template, { e1: T.Prolonged },
          { kinds: { '77': { tasks: [T.Long], events: false } } });
    var fire = dispatchAction(H);
    H.clearLogs();

    fire(['e1', 'one', T.Prolonged]);

    t.assert.deepStrictEqual(sends, [T.Prolonged]);
    var line = H.logs().filter(function (l) {
        return l.level === 'log' && l.category === 'explorers' && l.args[0] === 'sent';
    });
    t.assert.strictEqual(line.length, 1);
    t.assert.ok(/\(template\)/.test(line[0].args.join(' ')), line[0].args.join(' '));
});

t.test('dispatch without a template still skips a task the kind no longer allows', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    var sends = [];
    c.send = function (spec, task) { sends.push(task); return true; };
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    write(H, H.Steward.SpecialistMode.Auto, { e1: T.Prolonged },
          { kinds: { '77': { tasks: [T.Long], events: false } } });
    var fire = dispatchAction(H);

    fire(['e1', 'one', T.Prolonged]);

    t.assert.strictEqual(sends.length, 0);
});

t.test('a plain auto send carries no template suffix', function () {
    var H = boot();
    var T = H.Steward.ExplorerTask;
    var c = H.Steward.core.specialists;
    c.send = function () { return true; };
    mount(H, [explorer(H, { name: 'one', uid: 'e1' })]);
    write(H, H.Steward.SpecialistMode.Template, {});
    var fire = dispatchAction(H);
    H.clearLogs();

    fire(['e1', 'one', T.Short]);

    var line = H.logs().filter(function (l) {
        return l.level === 'log' && l.category === 'explorers' && l.args[0] === 'sent';
    });
    t.assert.strictEqual(line.length, 1);
    t.assert.ok(!/template/.test(line[0].args.join(' ')));
});
