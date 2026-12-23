'use strict';

// The quests module against a fake quest pool and star menu: what it may start,
// read and claim, and that it never spends a second start item or touches a
// quest that is not switched on. Each test calls plan() the way the scheduler
// would and plays the queued attempts with the actions stub.

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');
var hostStubs = require('../stubs/host');

var assert = t.assert;

var WEDDING = 'WeddingInvitation';
var WEDDING_QUEST = 'BuffQuestWeddingInvitation';
var PANDA = 'TheLittlePanda';
var PANDA_QUEST = 'BuffQuestTheLittlePanda';
var HOME = { zone: { isHome: true } };

var UNREAD_MODE = 2;
var READ_MODE = 3;
var READ_TYPE = 0;
var CLAIM_TYPE = 1;
var START_ACTION = 61;

function itemOf(id) {
    return 'QuestStart_' + id;
}

// The live object of one pool entry: { key, name, mode, finished, triggers, ends, statuses }.
function fake(q) {
    return {
        GetUniqueId:          function () { return hostStubs.uid(q.key); },
        getQuestName_string:  function () { return q.name; },
        isFinished:           function () { return q.finished === true; },
        IsActive:             function () { return true; },
        IsQuestActive:        function () { return true; },
        SetQuestMode:         function (m) { q.mode = m; },
        mQuestMode:           q.mode === undefined ? READ_MODE : q.mode,
        mQuestTriggersFinished_vector: q.statuses || [],
        mQuestDefinition: q.noDef ? null : {
            specialType_string: '', questTriggers_vector: q.triggers || [], endConditions_vector: q.ends || []
        }
    };
}

// opts: on (ids switched on), quests (pool entries), stock ({ id: amount }),
// settings (replaces the stored settings).
function boot(opts) {
    opts = opts || {};
    var clock = { t: 1000000 };
    var H = harness.boot({ now: function () { return clock.t; } });
    var stock = opts.stock || {};
    var buffs = Object.keys(stock).map(function (id) { return { type: itemOf(id), amount: stock[id] }; });
    A.install(H, { buffs: buffs });
    H.host.game.createResponder = function (ok, fault) { return { ok: ok, fault: fault }; };
    var sent = AC.wire(H);
    var b = {
        H: H, S: H.Steward, mod: H.module('quests'), api: H.Steward.modules.quests, sent: sent, clock: clock,
        quests: opts.quests || [], buffs: buffs, broken: false, cancelled: [], onStart: null
    };
    H.host.game.quests = {
        GetQuestPool: function () {
            if (b.broken) throw new Error('pool failed');
            return { GetQuest_vector: function () {
                return b.quests.map(function (q) { return q === null ? null : fake(q); });
            } };
        }
    };
    var gi = H.host.game.gi;
    var send = gi.SendServerAction;
    gi.SendServerAction = function () {
        send.apply(this, arguments);
        if (b.onStart) b.onStart();
    };
    // The harness captures queue.add, so the cancel has to act on the capture.
    b.S.kernel.queue.cancelByModule = function (id) {
        b.cancelled.push(id);
        H.clearQueued();
        return 0;
    };
    var pick = {};
    (opts.on || []).forEach(function (id) { pick[id] = true; });
    H.settings.write('quests', opts.settings || { enabled: true, quests: pick });
    H.clearLogs();
    H.clearQueued();
    return b;
}

function drive(b, opts) {
    return AC.drive(b.H, opts || { max: 200 });
}

function plan(b) {
    b.mod.plan();
    drive(b);
}

// Two plans far enough apart for an absent quest to count as gone.
function planGone(b) {
    plan(b);
    b.clock.t += b.api.ABSENT_MS;
    plan(b);
}

function starts(b) {
    return b.sent.actions.filter(function (a) { return a.id === START_ACTION; })
        .map(function (a) { return a.data.toKeyString(); });
}

// Uid keys of the read or claim messages sent.
function triggers(b, type) {
    return b.sent.messages.filter(function (m) { return m.id === 100 && m.data.type === type; })
        .map(function (m) { return m.data.data.toKeyString(); });
}

function sends(b) {
    return b.sent.actions.length + b.sent.messages.length;
}

function row(b, id) {
    return b.api.status().rows.filter(function (r) { return r.id === id; })[0] || null;
}

function lines(b, level) {
    return b.H.logs().filter(function (l) { return l.category === 'quests' && l.level === level; })
        .map(function (l) { return l.args.join(' '); });
}

function remove(b, key) {
    b.quests = b.quests.filter(function (q) { return q.key !== key; });
}

function set(b, id, on) {
    var s = JSON.parse(JSON.stringify(b.H.settings.read('quests')));
    s.quests[id] = on;
    b.H.settings.write('quests', s);
    b.api.applySettings();
}

function enable(b, on) {
    var s = JSON.parse(JSON.stringify(b.H.settings.read('quests')));
    s.enabled = on;
    b.H.settings.write('quests', s);
    b.api.applySettings();
}

function autoTso(b) {
    b.H.ctx.aQueue = { queue: [], last: b.clock.t };
}

// A start whose effect shows: one item less, and the quest in the pool.
function startsWell(b, quest) {
    b.onStart = function () {
        b.buffs[0].amount--;
        if (quest) b.quests.push(quest);
    };
}

// ---- list and settings ---------------------------------------------------------

t.test('the list has every quest once, and only two are ready', function () {
    var b = boot();
    var ids = {};
    var ready = [];
    var groups = {};
    b.api.LIST.forEach(function (e) {
        assert.ok(!ids[e.id], e.id + ' is listed once');
        ids[e.id] = true;
        groups[e.group] = (groups[e.group] || 0) + 1;
        if (e.ready) ready.push(e.id);
        if (e.group === 'repeatable') {
            assert.strictEqual(typeof e.match.test, 'function', e.id);
            assert.strictEqual(e.quest, undefined);
        } else {
            assert.strictEqual(e.start, itemOf(e.id));
        }
    });
    assert.strictEqual(JSON.stringify(groups), JSON.stringify({ letter: 8, mini: 6, repeatable: 5 }));
    assert.strictEqual(ready.sort().join(','), [PANDA, WEDDING].join(','));
    assert.strictEqual(b.api.byId('SharpClaw').quest, 'BuffQuestSharpClawMain');
    assert.strictEqual(b.api.byId(WEDDING).quest, WEDDING_QUEST);
    assert.strictEqual(b.api.byId('ANewStone').quest, 'BuffQuestNewStone');
    assert.strictEqual(b.api.byId('Nope'), null);
});

t.test('boot stores the defaults, every quest off, and keeps stored values', function () {
    var b = boot();
    b.H.settings.write('quests', null);
    b.mod.boot();
    assert.strictEqual(JSON.stringify(b.H.settings.read('quests')),
        JSON.stringify({ enabled: true, quests: {}, produce: true, apply: true }));
    assert.strictEqual(b.api.questsOn().length, 0);
    b = boot({ settings: { enabled: false, quests: { WeddingInvitation: true } } });
    b.mod.boot();
    assert.strictEqual(b.H.settings.read('quests').enabled, false);
    assert.strictEqual(b.H.settings.read('quests').quests.WeddingInvitation, true);
    assert.strictEqual(b.H.settings.read('quests').apply, true);
});

t.test('the module is registered on the Quests tab', function () {
    var b = boot();
    assert.strictEqual(b.mod.ui.tab, 'quests');
    assert.strictEqual(b.mod.ui.section.title, 'Quests');
    assert.strictEqual(typeof b.mod.ui.section.tiles, 'function');
    assert.strictEqual(b.mod.menu, null);
    assert.strictEqual(b.mod.homeOnly, true);
    assert.strictEqual(b.mod.priority, b.S.Priority.Idle);
});

t.test('ready only at home with a quest switched on', function () {
    var b = boot({ on: [WEDDING] });
    assert.strictEqual(b.mod.isReady(HOME), true);
    assert.strictEqual(b.mod.isReady({ zone: { isHome: false } }), false);
    assert.strictEqual(b.mod.isReady({}), false);
    assert.strictEqual(boot().mod.isReady(HOME), false);
});

// ---- what is never touched -----------------------------------------------------

[
    ['every switch off', { quests: {} }],
    ['switched off as false', { quests: { WeddingInvitation: false, TheLittlePanda: false } }],
    ['the module off', { enabled: false, quests: { WeddingInvitation: true, TheLittlePanda: true } }],
    ['a quest that is not ready switched on', { quests: { SharpClaw: true, Daily: true } }]
].forEach(function (c) {
    t.test('nothing is sent or queued with ' + c[0], function () {
        var b = boot({
            settings: { enabled: c[1].enabled !== false, quests: c[1].quests },
            stock: { WeddingInvitation: 5, TheLittlePanda: 5, SharpClaw: 5 },
            quests: [
                { key: 'c1', name: WEDDING_QUEST, finished: true },
                { key: 'c2', name: PANDA_QUEST, mode: UNREAD_MODE }
            ]
        });
        assert.strictEqual(b.mod.isReady(HOME), false);
        b.mod.plan();
        assert.strictEqual(b.H.queued().length, 0);
        assert.strictEqual(sends(b), 0);
        assert.strictEqual(b.api.status().rows.length, 0);
    });
});

t.test('quests that are not switched on are left alone', function () {
    var b = boot({
        on: [WEDDING],
        quests: [
            { key: 'd1', name: 'SomeOtherQuest', finished: true },
            { key: 'd2', name: PANDA_QUEST, mode: UNREAD_MODE },
            { key: 'd3', name: 'BuffQuestSharpClawMain', finished: true },
            { key: 'd4', name: WEDDING_QUEST }
        ]
    });
    plan(b);
    assert.strictEqual(sends(b), 0);
});

// ---- start -----------------------------------------------------------------------

t.test('an absent quest is started once with its own item', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    startsWell(b, { key: 'e1', name: WEDDING_QUEST });
    planGone(b);
    assert.strictEqual(starts(b).join(','), itemOf(WEDDING));
    var log = lines(b, 'log').filter(function (l) { return l.indexOf('start done') >= 0; });
    assert.strictEqual(log.length, 1);
    assert.ok(log[0].indexOf(WEDDING_QUEST) >= 0);
    plan(b);
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
    assert.strictEqual(row(b, WEDDING).startStock, 2);
});

t.test('at the normal tick a start comes a minute after the first absent reading, also after a reload', function () {
    // A fresh boot has no memory of an earlier start, as after a reload.
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    var tick = b.S.kernel.TIMEOUTS.TICK_INTERVAL_MS;
    var from = b.clock.t;
    startsWell(b, { key: 'p1', name: WEDDING_QUEST });
    while (starts(b).length === 0 && b.clock.t < from + 2 * b.api.ABSENT_MS) {
        plan(b);
        if (starts(b).length === 0) b.clock.t += tick;
    }
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(b.clock.t - from, b.api.ABSENT_MS);
});

t.test('a present or unreadable reading starts the wait for absence again', function () {
    [function (b) { b.quests = [{ key: 'q1', name: WEDDING_QUEST }]; },
     function (b) { b.broken = true; }].forEach(function (spoil) {
        var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
        plan(b);
        b.clock.t += b.api.ABSENT_MS / 2;
        spoil(b);
        plan(b);
        b.quests = [];
        b.broken = false;
        b.clock.t += b.api.ABSENT_MS / 2;
        plan(b);
        assert.strictEqual(starts(b).length, 0);
        b.clock.t += b.api.ABSENT_MS;
        plan(b);
        assert.strictEqual(starts(b).length, 1);
    });
});

t.test('a running quest that one plan misses is not started again', function () {
    // Once started by this module, once already running after a reload.
    [true, false].forEach(function (own) {
        var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
        var q = { key: 'r1', name: WEDDING_QUEST };
        if (own) {
            startsWell(b, q);
            planGone(b);
        } else {
            b.quests = [q];
        }
        plan(b);
        var n = starts(b).length;
        assert.strictEqual(n, own ? 1 : 0);
        b.clock.t += 2 * b.api.RETRY_MS;
        b.quests = [];
        plan(b);
        assert.strictEqual(starts(b).length, n);
        b.quests = [q];
        b.clock.t += b.api.ABSENT_MS;
        plan(b);
        assert.strictEqual(starts(b).length, n);
        assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
        assert.strictEqual(lines(b, 'warn').length, 0);
    });
});

t.test('a started quest that leaves without being seen finished is blocked', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    startsWell(b, { key: 's1', name: WEDDING_QUEST });
    planGone(b);
    plan(b);
    remove(b, 's1');
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Unknown);
    b.clock.t += b.api.ABSENT_MS;
    plan(b);
    plan(b);
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, WEDDING).reason, b.api.REASON.EndNotSeen);
    assert.strictEqual(lines(b, 'warn').length, 1);
    set(b, WEDDING, false);
    set(b, WEDDING, true);
    b.onStart = null;
    planGone(b);
    assert.strictEqual(starts(b).length, 2);
});

t.test('switching the module off and on does not allow another start', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    startsWell(b, null);
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    enable(b, false);
    enable(b, true);
    b.clock.t += 2 * b.api.RETRY_MS;
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    // The quest's own switch counts also while the module is off.
    enable(b, false);
    set(b, WEDDING, false);
    set(b, WEDDING, true);
    enable(b, true);
    planGone(b);
    assert.strictEqual(starts(b).length, 2);
});

t.test('settings that cannot be read do not clear the start note', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    planGone(b);
    var stored = b.H.settings.read('quests');
    b.H.settings.write('quests', null);
    b.api.applySettings();
    b.H.settings.write('quests', stored);
    b.api.applySettings();
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('a present quest is not started', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 }, quests: [{ key: 'f1', name: WEDDING_QUEST }] });
    planGone(b);
    assert.strictEqual(sends(b), 0);
});

t.test('an unreadable or partial pool starts nothing and reads as Unknown', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    b.broken = true;
    planGone(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Unknown);
    assert.strictEqual(row(b, WEDDING).reason, b.S.core.quests.UNREADABLE);
    b.broken = false;
    b.quests = [null];
    planGone(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Unknown);
});

t.test('a quest that appears between plan and send costs no item', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    plan(b);
    b.clock.t += b.api.ABSENT_MS;
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    b.quests.push({ key: 'g1', name: WEDDING_QUEST });
    drive(b);
    assert.strictEqual(sends(b), 0);
});

t.test('a pool that turns unreadable before the send waits half a minute', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    plan(b);
    b.clock.t += b.api.ABSENT_MS;
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    b.broken = true;
    drive(b);
    b.broken = false;
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(lines(b, 'warn').filter(function (l) { return l.indexOf('not done') >= 0; }).length, 0);
    plan(b);
    assert.strictEqual(sends(b), 0, 'still waiting');
    b.clock.t += b.api.HOLD_MS;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('no start item and an unreadable star menu start nothing', function () {
    var b = boot({ on: [WEDDING] });
    planGone(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NoStartItem);
    assert.strictEqual(row(b, WEDDING).startStock, 0);
    b.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () { throw new Error('boom'); };
    planGone(b);
    assert.strictEqual(row(b, WEDDING).startStock, null);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NotStarted);
    assert.strictEqual(row(b, WEDDING).reason, b.api.REASON.StockUnreadable);
    assert.strictEqual(sends(b), 0);
});

t.test('a start whose quest never shows is reported once and costs one item', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    startsWell(b, null);
    planGone(b);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Starting);
    b.clock.t += b.api.START_SEEN_MS;
    plan(b);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, WEDDING).reason, 'Start sent, quest not seen');
    assert.strictEqual(lines(b, 'warn').length, 1);
    b.clock.t += 100 * b.api.RETRY_MS;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
    set(b, WEDDING, false);
    set(b, WEDDING, true);
    planGone(b);
    assert.strictEqual(starts(b).length, 2, 'switching off and on allows another start');
});

t.test('a start not confirmed by the stock is not repeated', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    planGone(b);
    b.clock.t += 2 * b.api.RETRY_MS;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('a start dropped after its send, by a cancel or by leaving home, is not repeated', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    plan(b);
    b.clock.t += b.api.ABSENT_MS;
    b.mod.plan();
    drive(b, { max: 1 });
    assert.strictEqual(starts(b).length, 1);
    b.S.kernel.queue.cancelByModule('quests');
    b.clock.t += 2 * b.api.RETRY_MS;
    plan(b);
    assert.strictEqual(starts(b).length, 1, 'dropped by the queue');
    b.api.applySettings();
    plan(b);
    assert.strictEqual(starts(b).length, 1, 'also after a settings change that keeps it on');
});

t.test('a start whose host call throws is not repeated until switched off and on', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    b.onStart = function () { throw new Error('host failed'); };
    planGone(b);
    b.onStart = null;
    assert.strictEqual(starts(b).length, 1, 'the packet went out before the throw');
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Starting);
    b.clock.t += 2 * b.api.RETRY_MS;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, WEDDING).reason, b.api.REASON.StartNotSeen);
    set(b, WEDDING, false);
    set(b, WEDDING, true);
    planGone(b);
    assert.strictEqual(starts(b).length, 2);
});

t.test('a start whose send itself throws is not repeated', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    var questStart = b.S.core.buffs.questStart;
    var calls = 0;
    b.S.core.buffs.questStart = function (item) {
        var def = questStart(item);
        def.send = function () { calls++; throw new Error('send failed'); };
        return def;
    };
    planGone(b);
    b.clock.t += 2 * b.api.RETRY_MS;
    plan(b);
    assert.strictEqual(calls, 1);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
});

t.test('a start that sent nothing is tried again later', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    var player = b.H.host.game.gi.mCurrentPlayer;
    var menu = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () {
        var vec = menu.apply(this, arguments);
        for (var i = 0; i < vec.length; i++) vec[i].GetUniqueId = function () { return 'junk'; };
        return vec;
    };
    planGone(b);
    player.getAvailableBuffs_vector = menu;
    assert.strictEqual(sends(b), 0);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NotStarted);
    assert.strictEqual(row(b, WEDDING).reason, b.S.core.actions.NOT_SENT);
    b.clock.t += b.api.RETRY_MS;
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
});

// ---- read and claim --------------------------------------------------------------

t.test('an unread quest is read, never claimed or started', function () {
    var b = boot({
        on: [WEDDING], stock: { WeddingInvitation: 3 },
        quests: [{ key: 'h1', name: WEDDING_QUEST, mode: UNREAD_MODE, finished: true }]
    });
    b.mod.plan();
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Unread);
    drive(b, { max: 200, onStep: function () {
        if (b.sent.messages.length === 1) b.sent.messages[0].responder.ok({});
    } });
    assert.strictEqual(triggers(b, READ_TYPE).join(','), 'h1');
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, 0);
    assert.strictEqual(starts(b).length, 0);
    assert.strictEqual(lines(b, 'log').filter(function (l) { return l.indexOf('read done') >= 0; }).length, 1);
});

t.test('a claimed quest still in the pool is not claimed again, and the next start follows once it left', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    var q = { key: 'i1', name: WEDDING_QUEST };
    startsWell(b, q);
    planGone(b);
    plan(b);
    q.finished = true;
    b.mod.plan();
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Finished);
    drive(b, { max: 200, onStep: function () {
        if (b.sent.messages.length === 1) b.sent.messages[0].responder.ok({});
    } });
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'i1');
    b.clock.t += 2 * b.api.RETRY_MS;
    plan(b);
    plan(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, 1);
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Finished);
    remove(b, 'i1');
    b.onStart = null;
    plan(b);
    assert.strictEqual(starts(b).length, 1, 'not on the first absent reading');
    b.clock.t += b.api.ABSENT_MS;
    plan(b);
    assert.strictEqual(starts(b).length, 2);
});

t.test('a claim that is not answered waits ten minutes', function () {
    var b = boot({ on: [WEDDING], quests: [{ key: 'j1', name: WEDDING_QUEST, finished: true }] });
    plan(b);
    var n = triggers(b, CLAIM_TYPE).length;
    assert.ok(n > 0);
    plan(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, n);
    assert.ok(row(b, WEDDING).reason);
    b.clock.t += b.api.RETRY_MS;
    plan(b);
    assert.ok(triggers(b, CLAIM_TYPE).length > n);
});

t.test('one action per plan: claim before read before start', function () {
    var b = boot({
        on: [WEDDING, PANDA], stock: { WeddingInvitation: 1, TheLittlePanda: 1 },
        quests: [
            { key: 'k1', name: PANDA_QUEST, mode: UNREAD_MODE },
            { key: 'k2', name: WEDDING_QUEST, finished: true }
        ]
    });
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    drive(b, { max: 1 });
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'k2');
    b.H.clearQueued();
    remove(b, 'k2');
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    drive(b, { max: 1 });
    assert.strictEqual(triggers(b, READ_TYPE).join(','), 'k1');
    assert.strictEqual(starts(b).length, 0);
});

// ---- hold and switching off --------------------------------------------------------

t.test('autoTSO running holds everything', function () {
    var b = boot({
        on: [WEDDING, PANDA], stock: { WeddingInvitation: 3 },
        quests: [{ key: 'l1', name: PANDA_QUEST, finished: true }]
    });
    autoTso(b);
    assert.strictEqual(b.mod.isReady(HOME), false);
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 0);
    assert.strictEqual(b.api.status().hold, b.S.kernel.foreign.HELD);
});

t.test('autoTSO starting between plan and send holds a claim too', function () {
    var b = boot({ on: [PANDA], quests: [{ key: 'm1', name: PANDA_QUEST, finished: true }] });
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    autoTso(b);
    b.clock.t += b.S.kernel.TIMEOUTS.FOREIGN_RECHECK_MS;
    b.H.ctx.aQueue.last = b.clock.t;
    drive(b);
    assert.strictEqual(sends(b), 0);
});

t.test('switching a quest off cancels its queued work and drops its needs and row', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    var dropped = [];
    b.S.core.production.demand.dropOwner = function (owner) { dropped.push(owner); };
    plan(b);
    b.clock.t += b.api.ABSENT_MS;
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    b.H.settings.write('quests', { enabled: true, quests: { WeddingInvitation: false } });
    b.S.kernel.lifecycle.applySettings.quests();
    assert.strictEqual(b.cancelled.join(','), 'quests');
    assert.strictEqual(dropped.join(','), 'quests');
    drive(b);
    b.mod.plan();
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(b.api.status().rows.length, 0);
});

// ---- rows and work -------------------------------------------------------------------

function stepped() {
    return {
        key: 'n1', name: WEDDING_QUEST,
        triggers: [
            { triggerIdx: 0, type: 45 }, { triggerIdx: 1, type: 2, condition: 18, name_string: 'Bread', amount: 5 },
            { triggerIdx: 2, type: 99 }, { triggerIdx: 3, type: 45 }
        ],
        ends: [
            { triggerIdx: 0, action_string: 'buffproduced', item_string: 'EffectBuffWeddingCake', min: 4 },
            { triggerIdx: 3, action_string: 'buffapplied', item_string: 'EffectBuffWeddingCake', min: 4 }
        ],
        statuses: [{ status: 0 }, { status: 0 }, { status: 0 }, { status: 1 }]
    };
}

t.test('without work every open step has a blocked reason and the row is blocked', function () {
    var b = boot({ on: [WEDDING], quests: [stepped()] });
    plan(b);
    var r = row(b, WEDDING);
    assert.strictEqual(r.state, b.S.QuestState.Blocked);
    assert.strictEqual(JSON.stringify(r.steps.map(function (s) { return s.blocked; })),
        JSON.stringify(['Not supported yet', 'Not supported yet', 'Unknown step', null]));
    assert.strictEqual(r.steps[0].kind, b.S.QuestStep.BuffProduced);
    assert.strictEqual(r.steps[0].item, 'EffectBuffWeddingCake');
    assert.strictEqual(r.steps[0].amount, 4);
    assert.strictEqual(sends(b), 0);
});

t.test('work gets the rows only when no action is due, and unblocks its steps', function () {
    var b = boot({ on: [WEDDING, PANDA], quests: [stepped(), { key: 'n2', name: PANDA_QUEST, finished: true }] });
    var calls = [];
    b.api.work = {
        canDo: function (s) { return s.kind === b.S.QuestStep.BuffProduced; },
        plan: function (rows) { calls.push(rows); }
    };
    b.mod.plan();
    assert.strictEqual(calls.length, 0);
    b.H.clearQueued();
    remove(b, 'n2');
    b.mod.plan();
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].length, 2);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
    assert.strictEqual(row(b, WEDDING).steps[0].blocked, null);
    assert.strictEqual(row(b, WEDDING).steps[1].blocked, 'Not supported yet');
});

t.test('a quest whose steps cannot be read is Unknown with the reason', function () {
    var b = boot({ on: [WEDDING], quests: [{ key: 'o1', name: WEDDING_QUEST, noDef: true }] });
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Unknown);
    assert.strictEqual(row(b, WEDDING).reason, 'quest definition missing');
});

t.test('a long stretch without a plan starts the wait for an absent quest over', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 2 } });
    startsWell(b, { key: '1.1', name: WEDDING_QUEST });
    plan(b);
    b.clock.t += 3600000;
    plan(b);
    assert.strictEqual(starts(b).length, 0, 'one reading after the gap is not enough');
    b.clock.t += b.api.ABSENT_MS;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('a slow tick still reaches a start', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 2 } });
    startsWell(b, { key: '1.1', name: WEDDING_QUEST });
    var tick = 5 * b.api.ABSENT_MS;
    b.S.kernel.scheduler.state.tickIntervalMs = tick;
    plan(b);
    b.clock.t += 2 * tick;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
});

// ---- the row reader and the switch filter ----------------------------------------------

function read(b, id) {
    var out = null;
    b.S.kernel.hostRead.pass(function () { out = b.api.readRow(b.api.byId(id)); });
    return out;
}

// The reader must agree with the row of the plan that just ran.
function agrees(b, state, reason) {
    var planned = row(b, WEDDING);
    assert.strictEqual(planned.state, state);
    if (reason !== undefined) assert.strictEqual(planned.reason, reason);
    assert.strictEqual(JSON.stringify(read(b, WEDDING)), JSON.stringify(planned));
}

t.test('the row reader agrees with the plan on an absent quest', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    var Q = b.S.QuestState;
    b.mod.plan();
    agrees(b, Q.NotStarted, null);
    b.buffs[0].amount = 0;
    b.mod.plan();
    agrees(b, Q.NoStartItem, null);
    b.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = function () { throw new Error('boom'); };
    b.mod.plan();
    agrees(b, Q.NotStarted, b.api.REASON.StockUnreadable);
});

t.test('the row reader agrees with the plan on a failed start that waits, and after the wait', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    var questStart = b.S.core.buffs.questStart;
    b.S.core.buffs.questStart = function (item) {
        var def = questStart(item);
        def.send = function () { return b.S.core.actions.NOT_SENT; };
        return def;
    };
    planGone(b);
    b.mod.plan();
    agrees(b, b.S.QuestState.NotStarted, b.S.core.actions.NOT_SENT);
    b.clock.t += b.api.RETRY_MS;
    b.mod.plan();
    agrees(b, b.S.QuestState.NotStarted, null);
});

t.test('the row reader agrees with the plan on a sent start', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    startsWell(b, null);
    planGone(b);
    b.mod.plan();
    agrees(b, b.S.QuestState.Starting, null);
    b.clock.t += b.api.START_SEEN_MS;
    b.mod.plan();
    agrees(b, b.S.QuestState.Blocked, b.api.REASON.StartNotSeen);
});

t.test('the row reader agrees with the plan on a quest in the pool', function () {
    [
        ['Unread',   { key: 't1', name: WEDDING_QUEST, mode: UNREAD_MODE }, null],
        ['Finished', { key: 't2', name: WEDDING_QUEST, finished: true }, null],
        ['Running',  { key: 't3', name: WEDDING_QUEST }, null],
        ['Blocked',  stepped(), 'Not supported yet'],
        ['Unknown',  { key: 't4', name: WEDDING_QUEST, noDef: true }, 'quest definition missing']
    ].forEach(function (c) {
        var b = boot({ on: [WEDDING], quests: [c[1]] });
        b.mod.plan();
        agrees(b, b.S.QuestState[c[0]], c[2]);
    });
    var broken = boot({ on: [WEDDING] });
    broken.broken = true;
    broken.mod.plan();
    agrees(broken, broken.S.QuestState.Unknown, broken.S.core.quests.UNREADABLE);
});

t.test('the row reader agrees with the plan on a claimed quest still in the pool', function () {
    var q = { key: 'u1', name: WEDDING_QUEST, finished: true };
    var b = boot({ on: [WEDDING], quests: [q] });
    b.mod.plan();
    drive(b, { max: 200, onStep: function () {
        if (b.sent.messages.length === 1) b.sent.messages[0].responder.ok({});
    } });
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, 1);
    // Only the memory of the claim still tells that this one is over.
    q.finished = false;
    b.mod.plan();
    agrees(b, b.S.QuestState.Finished, null);
});

t.test('with the module off the reader still tells of a start never seen, and leaves the warning to the plan', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    startsWell(b, null);
    planGone(b);
    enable(b, false);
    b.clock.t += b.api.START_SEEN_MS;
    var r = read(b, WEDDING);
    assert.strictEqual(r.state, b.S.QuestState.Blocked);
    assert.strictEqual(r.reason, b.api.REASON.StartNotSeen);
    assert.strictEqual(lines(b, 'warn').length, 0);
    enable(b, true);
    plan(b);
    assert.strictEqual(lines(b, 'warn').length, 1);
    plan(b);
    assert.strictEqual(lines(b, 'warn').length, 1);
    assert.strictEqual(starts(b).length, 1);
});

t.test('with the module off the reader still tells of a quest that left unfinished', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    startsWell(b, { key: 'v1', name: WEDDING_QUEST });
    planGone(b);
    plan(b);
    remove(b, 'v1');
    planGone(b);
    agrees(b, b.S.QuestState.Blocked, b.api.REASON.EndNotSeen);
    enable(b, false);
    var r = read(b, WEDDING);
    assert.strictEqual(r.state, b.S.QuestState.Blocked);
    assert.strictEqual(r.reason, b.api.REASON.EndNotSeen);
    enable(b, true);
    plan(b);
    agrees(b, b.S.QuestState.Unknown, b.api.REASON.EndNotSeen);
    b.clock.t += b.api.ABSENT_MS;
    plan(b);
    agrees(b, b.S.QuestState.Blocked, b.api.REASON.EndNotSeen);
    assert.strictEqual(lines(b, 'warn').length, 1);
    assert.strictEqual(starts(b).length, 1);
});

t.test('the row reader does not count as an absent reading, and sends and logs nothing', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 3 } });
    read(b, WEDDING);
    b.clock.t += b.api.ABSENT_MS;
    read(b, WEDDING);
    assert.strictEqual(b.H.queued().length, 0);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(b.H.logs().length, 0);
    assert.strictEqual(b.api.status().rows.length, 0);
    plan(b);
    assert.strictEqual(starts(b).length, 0);
});

t.test('the switch filter ignores the module switch and entries that are not ready', function () {
    var b = boot();
    var s = { enabled: false, quests: { WeddingInvitation: true, TheLittlePanda: false, SharpClaw: true } };
    var ids = b.api.switchedOn(s).map(function (e) { return e.id; });
    assert.strictEqual(ids.join(','), WEDDING);
    assert.strictEqual(b.api.switchedOn(null).length, 0);
    assert.strictEqual(b.api.questsOn(s).length, 0);
    s.enabled = true;
    assert.strictEqual(b.api.questsOn(s).length, 1);
});
