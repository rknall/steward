'use strict';

// The quests module against a fake quest pool and star menu: what it may start,
// read and claim, and that it never spends a second start item or touches a
// quest that is not switched on. Each test calls plan() the way the scheduler
// would and plays the queued attempts with the actions stub.

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var airfs = require('../stubs/airfs');
var AC = require('../stubs/actions');
var hostStubs = require('../stubs/host');
var QC = require('../stubs/quest-chain');

var assert = t.assert;

var WEDDING = 'WeddingInvitation';
var WEDDING_QUEST = 'BuffQuestWeddingInvitation';
var PANDA = 'TheLittlePanda';
var PANDA_QUEST = 'BuffQuestTheLittlePanda';
// The letter quests that can be switched on.
var LETTERS = ['SharpClaw', 'StrangeIdols', 'Annoholics', 'SilkCat', 'Vigilante'];
var HOME = { zone: { isHome: true } };

var UNREAD_MODE = 2;
var READ_TYPE = 0;
var CLAIM_TYPE = 1;
var START_ACTION = 61;

function itemOf(id) {
    return 'QuestStart_' + id;
}

// opts: on (ids switched on), quests (pool entries), stock ({ id: amount }),
// settings (replaces the stored settings), store (a settings host that several
// boots share, as a script reload does; it merges like the client's), air (a
// file system fake).
function boot(opts) {
    opts = opts || {};
    var clock = { t: 1000000 };
    var H = harness.boot({
        now: function () { return clock.t; }, realSettings: !!opts.store,
        host: opts.store ? { settings: opts.store, air: opts.air } : {}
    });
    // The module alone; a case that needs the step work sets a stub.
    delete H.Steward.modules.quests.work;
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
                return b.quests.map(function (q) { return q === null ? null : QC.live(q); });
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

// Lets the wait after a start or a claim run out.
function settle(b) {
    b.clock.t += b.api.SETTLE_MS;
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

t.test('the list has every quest once, and which ones are ready', function () {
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
    assert.strictEqual(JSON.stringify(groups), JSON.stringify({ letter: 9, mini: 6, repeatable: 5 }));
    assert.strictEqual(ready.sort().join(','),
        ['ANewStone', 'MysteriousCoin', 'SaveTheDeers', PANDA, WEDDING, 'WolfPuppy'].concat(LETTERS).sort().join(','));
    // The quest names that the letter quests' own items carry in the game.
    LETTERS.forEach(function (id) {
        assert.strictEqual(b.api.byId(id).quest, 'BuffQuest' + id + 'Main');
    });
    assert.strictEqual(b.api.byId(WEDDING).quest, WEDDING_QUEST);
    assert.strictEqual(b.api.byId('ANewStone').quest, 'BuffQuestNewStone');
    assert.strictEqual(b.api.byId('Nope'), null);
});

t.test('boot stores the defaults, every quest off, and keeps stored values', function () {
    var b = boot();
    b.H.settings.write('quests', null);
    b.mod.boot();
    assert.strictEqual(JSON.stringify(b.H.settings.read('quests')),
        JSON.stringify({ enabled: true, quests: {}, produce: true, apply: true, picks: {} }));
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
    ['a quest that is not ready switched on', { quests: { Miranda: true, Daily: true } }]
].forEach(function (c) {
    t.test('nothing is sent or queued with ' + c[0], function () {
        var b = boot({
            settings: { enabled: c[1].enabled !== false, quests: c[1].quests },
            stock: { WeddingInvitation: 5, TheLittlePanda: 5, Miranda: 5 },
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

t.test('a letter quest that shows under another name costs one item, and the log gives that name', function () {
    LETTERS.forEach(function (id) {
        var stock = {};
        stock[id] = 9;
        var b = boot({ on: [id], stock: stock });
        startsWell(b, { key: 'x1', name: 'BuffQuest' + id + 'Other' });
        planGone(b);
        for (var i = 0; i < 5; i++) {
            b.clock.t += b.api.START_SEEN_MS;
            plan(b);
        }
        assert.strictEqual(starts(b).join(','), itemOf(id));
        assert.strictEqual(row(b, id).reason, b.api.REASON.StartNotSeen);
        assert.ok(lines(b, 'warn').join().indexOf('new in the quest book: BuffQuest' + id + 'Other)') >= 0, id);
    });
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

t.test('a start whose item id cannot be read is tried again after the short wait', function () {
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
    b.clock.t += b.api.HOLD_MS - 1;
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NotStarted);
    assert.strictEqual(row(b, WEDDING).reason, b.S.core.buffs.UID_UNREADABLE);
    b.clock.t += 1;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('a start stopped by the guard before the packet is tried again after the long wait', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    var packets = b.S.core.packets;
    var freshUid = packets.freshUid;
    packets.freshUid = function () { return null; };
    planGone(b);
    packets.freshUid = freshUid;
    assert.strictEqual(sends(b), 0);
    // A long gap restarts the count of absent readings, so it is run again
    // inside the wait: only the wait is left to hold the start.
    b.clock.t += b.api.RETRY_MS - b.api.ABSENT_MS - 1;
    planGone(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NotStarted, 'not noted as started');
    assert.strictEqual(row(b, WEDDING).reason, b.S.core.actions.NOT_SENT);
    b.clock.t += 1;
    plan(b);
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
    settle(b);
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
    var s = { enabled: false, quests: { WeddingInvitation: true, TheLittlePanda: false, Miranda: true } };
    var ids = b.api.switchedOn(s).map(function (e) { return e.id; });
    assert.strictEqual(ids.join(','), WEDDING);
    assert.strictEqual(b.api.switchedOn(null).length, 0);
    assert.strictEqual(b.api.questsOn(s).length, 0);
    s.enabled = true;
    assert.strictEqual(b.api.questsOn(s).length, 1);
});

// ---- chains ----------------------------------------------------------------------------

var CUB_QUEST = 'BuffQuestThePandaCub';
var CAGE_QUEST = 'BuffQuestTravelCage';
var CAKE_QUEST = 'BuffQuestWeddingCake';
var BOTH = [WEDDING, PANDA];

function answerAll(b) {
    b.sent.messages.forEach(function (m) {
        if (!m.done && m.responder) {
            m.done = true;
            m.responder.ok({});
        }
    });
}

// A plan whose sent messages the server answers.
function planAnswered(b) {
    b.mod.plan();
    AC.drive(b.H, { max: 200, onStep: function () { answerAll(b); } });
}

function entryOf(b, key) {
    return b.quests.filter(function (q) { return q.key === key; })[0];
}

// The row steps as kind (without the common prefix), part, state, listed, blocked.
function shape(b, id) {
    return row(b, id).steps.map(function (s) {
        return [s.kind.replace('QuestStep', ''), s.part, s.state, s.listed, s.blocked];
    });
}

function same(a, b, msg) {
    assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);
}

// The card's reader must give the row the plan gave.
function agreesOn(b, id) {
    same(read(b, id), row(b, id), 'plan() and readRow agree on ' + id);
}

t.test('a freshly started chain: main quests and sub-quests are read, nothing is claimed or started', function () {
    var b = boot({ on: BOTH, quests: QC.unread(), stock: { WeddingInvitation: 3, TheLittlePanda: 3 } });
    for (var i = 0; i < 8; i++) {
        b.clock.t += b.api.ABSENT_MS;
        planAnswered(b);
    }
    assert.strictEqual(triggers(b, READ_TYPE).sort().join(','), 'cake,cub,panda,wedding');
    assert.strictEqual(triggers(b, READ_TYPE).length, 4);
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, 0);
    assert.strictEqual(starts(b).length, 0);
    assert.ok(lines(b, 'log').some(function (l) {
        return l.indexOf(CUB_QUEST) >= 0 && l.indexOf(PANDA) >= 0 && l.indexOf('read done') >= 0;
    }), 'the log names the sub-quest and its quest');
});

t.test('finished sub-quests are claimed before the main quest is read, and only once while they stay', function () {
    var b = boot({ on: BOTH, quests: QC.firstPartsDone() });
    planAnswered(b);
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).sort().join(','), 'cake,cub');
    assert.strictEqual(triggers(b, READ_TYPE).length, 0);
    settle(b);
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).join(','), 'wedding');
    b.clock.t += 2 * b.api.RETRY_MS;
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, 2);
    // The sub-quest still lingers; the main quest's own claim goes out.
    entryOf(b, 'panda').finished = true;
    entryOf(b, 'panda').mode = 5;
    planAnswered(b);
    b.clock.t += 2 * b.api.RETRY_MS;
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).filter(function (k) { return k === 'panda'; }).length, 1);
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, 3);
});

t.test('the next part is read once it is open', function () {
    var b = boot({ on: [PANDA], quests: QC.cageOpen() });
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).join(','), 'cage');
    assert.strictEqual(sends(b), 1);
});

t.test('the main quest is claimed once when every part is done', function () {
    var b = boot({ on: [PANDA], quests: QC.mainDone(), stock: { TheLittlePanda: 3 } });
    planAnswered(b);
    b.clock.t += 2 * b.api.RETRY_MS;
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'panda');
    assert.strictEqual(starts(b).length, 0);
});

t.test('the deepest sub-quest is claimed first', function () {
    var b = boot({ on: [WEDDING], quests: [
        chained('m', WEDDING_QUEST, ['A']), chained('a', 'A', ['B'], true), chained('b', 'B', [], true)
    ] });
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'b');
    settle(b);
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'b,a');
});

// A quest whose steps wait for the named quests.
function chained(key, name, subs, finished) {
    return {
        key: key, name: name, finished: !!finished,
        triggers: subs.map(function (s, i) { return { triggerIdx: i, type: 45 }; }),
        ends: subs.map(function (s, i) {
            return { triggerIdx: i, action_string: 'questcomplete', item_string: s, min: 1 };
        }),
        statuses: subs.map(function () { return { status: 0 }; })
    };
}

t.test('a sub-quest that is missing or once missed starts nothing, and other home quests are not touched', function () {
    var b = boot({ on: [PANDA], quests: QC.unread(), stock: { TheLittlePanda: 5, WeddingInvitation: 5 } });
    entryOf(b, 'panda').mode = 3;
    b.quests.push({ key: 'x', name: 'BuffQuestSomethingElse', finished: true });
    b.quests.push({ key: 'y', name: 'BuffQuestAnother', mode: UNREAD_MODE });
    var pool = b.quests;
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).join(','), 'cub');
    b.quests = pool.filter(function (q) { return q.key !== 'cub'; });
    for (var i = 0; i < 6; i++) {
        b.clock.t += b.api.ABSENT_MS;
        planAnswered(b);
    }
    assert.strictEqual(sends(b), 1);
    assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Running);
    b.quests = pool;
    planAnswered(b);
    assert.strictEqual(sends(b), 1);
});

t.test('row steps list a sub-quest with its steps, and the reader agrees', function () {
    var b = boot({ on: BOTH, quests: QC.unread() });
    var Q = b.S.QuestState;
    b.mod.plan();
    same(shape(b, PANDA), [
        ['SubQuest', null, Q.Unread, true, null],
        ['Paid', CUB_QUEST, null, false, 'Not supported yet'],
        ['Paid', CUB_QUEST, null, false, 'Not supported yet'],
        ['SubQuest', null, null, false, 'Not unlocked yet']
    ]);
    assert.strictEqual(row(b, PANDA).state, Q.Unread);
    agreesOn(b, PANDA);
    agreesOn(b, WEDDING);
});

t.test('the row of a running main quest follows its sub-quests', function () {
    function check(quests, state, reason, prepare) {
        var b = boot({ on: [PANDA], quests: quests });
        if (prepare) prepare(b);
        b.mod.plan();
        assert.strictEqual(row(b, PANDA).state, b.S.QuestState[state]);
        assert.strictEqual(row(b, PANDA).reason, reason);
        agreesOn(b, PANDA);
        return b;
    }
    function part(key, change) {
        var pool = QC.unread().filter(function (q) { return q.key === 'panda' || q.key === 'cub'; });
        pool[0].mode = 3;
        change(pool[1]);
        return pool;
    }
    // Steward's own next action counts as moving.
    check(part('cub', function () {}), 'Running', null);
    check(QC.firstPartsDone(), 'Running', null);
    // Read, and nothing can be done for it.
    var b = check(part('cub', function (q) { q.mode = 3; }), 'Blocked', 'Not supported yet');
    assert.strictEqual(row(b, PANDA).steps[0].state, b.S.QuestState.Blocked);
    // One step that can be worked on is enough.
    check(part('cub', function (q) { q.mode = 3; }), 'Running', null, function (x) {
        x.api.work = { canDo: function (s) { return s.item === 'Water' ? true : 'Short of ' + s.item; } };
    });
    check(part('cub', function (q) { q.mode = 3; }), 'Blocked', 'Short of Bread', function (x) {
        x.api.work = { canDo: function (s) { return 'Short of ' + s.item; } };
    });
    // A part that should be there by now.
    b = check(part('cub', function (q) { q.name = 'BuffQuestOther'; }), 'Running', b.api.REASON.PartNotSeen);
    same(shape(b, PANDA)[0], ['SubQuest', null, null, false, b.api.REASON.PartNotSeen]);
    // Unreadable, and one that neither runs nor is finished.
    b = check(part('cub', function (q) { q.noDef = true; q.mode = 3; }), 'Unknown', 'quest definition missing');
    same(shape(b, PANDA)[0], ['SubQuest', null, 'QuestStateUnknown', false, 'quest definition missing']);
    b = check(part('cub', function (q) { q.mode = 1; }), 'Blocked', 'Quest is not running');
    same(shape(b, PANDA)[0][4], 'Quest is not running');
    // Every step of the part closed: the game finishes it.
    check(part('cub', function (q) {
        q.mode = 3;
        q.statuses.forEach(function (s) { s.status = 1; });
    }), 'Running', null);
    // Everything closed on the main quest.
    b = check([QC.cageOpen()[0]].map(function (q) {
        q.statuses.forEach(function (s) { s.status = 1; });
        return q;
    }), 'Running', null);
    same(shape(b, PANDA), [['SubQuest', null, null, false, null], ['SubQuest', null, null, false, null]]);
    // A step without a name, or with one that leads back into the chain.
    check([chained('p', PANDA_QUEST, [''])], 'Blocked', 'Unknown step');
    check([chained('p', PANDA_QUEST, [PANDA_QUEST])], 'Blocked', 'Unknown step');
    // Whether the step is open is unreadable, so a missing part may be a claimed one.
    var q = chained('p', PANDA_QUEST, [CUB_QUEST]);
    q.statuses = [{ status: 'junk' }];
    check([q], 'Blocked', 'Step status unreadable');
});

t.test('a failed read or claim of a sub-quest shows on the row and is not repeated at once', function () {
    [['unread', READ_TYPE], ['firstPartsDone', CLAIM_TYPE]].forEach(function (c) {
        var pool = QC[c[0]]().filter(function (q) { return q.key === 'panda' || q.key === 'cub'; });
        pool[0].mode = 3;
        var b = boot({ on: [PANDA], quests: pool });
        b.S.core.quests[c[1] === READ_TYPE ? 'read' : 'claim'] = function (key) {
            return { label: key, category: 'quests', timeoutMs: 1000, precheck: function () { return 'refused here'; },
                send: function () { return true; }, check: function () { return false; } };
        };
        plan(b);
        plan(b);
        assert.strictEqual(sends(b), 0);
        assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Running);
        assert.ok(String(row(b, PANDA).reason).indexOf('refused here') >= 0, String(row(b, PANDA).reason));
        assert.strictEqual(b.H.queued().length, 0);
        agreesOn(b, PANDA);
    });
});

t.test('a step shows how much of it is done', function () {
    function one(b, action, min, status, delta) {
        b.quests = [{
            key: 'z', name: WEDDING_QUEST, triggers: [{ triggerIdx: 0, type: 45 }],
            ends: [{ triggerIdx: 0, action_string: action[0], item_string: action[1], amount: min, min: min }],
            statuses: [{ status: status, deltaStart: delta }]
        }];
        b.mod.plan();
        agreesOn(b, WEDDING);
        return row(b, WEDDING).steps[0].done;
    }
    var b = boot({ on: [WEDDING] });
    b.S.core.resources.amount = function (name) { return name === 'Fish' ? 70 : null; };
    b.S.core.buffs.stock = function () { return 9; };
    var list = true;
    b.S.core.buildings.readable = function () { return list; };
    b.S.core.buildings.byName = function () { return [{}, {}]; };
    assert.strictEqual(one(b, ['buffapplied', 'Cake'], 5, 0, 2), 2);
    assert.strictEqual(one(b, ['buffproduced', 'Cake'], 5, 0, 7), 5);
    assert.strictEqual(one(b, ['buffproduced', 'Cake'], 5, 0, 'junk'), null);
    assert.strictEqual(one(b, ['resourceproduced', 'Fish'], 5, 1, 0), 5);
    assert.strictEqual(one(b, ['completeadventurelist', 'Isle'], 3, 0, 1), 1);
    assert.strictEqual(one(b, ['buffowned', 'Cake'], 4, 0, 0), 4);
    assert.strictEqual(one(b, ['buffowned', 'Cake'], 12, 0, 0), 9);
    assert.strictEqual(one(b, ['resource', 'Fish'], 100, 0, 0), 70);
    assert.strictEqual(one(b, ['resource', 'Junk'], 100, 0, 0), null);
    assert.strictEqual(one(b, ['resource', 'Junk'], 100, 1, 0), 100, 'closed is done');
    assert.strictEqual(one(b, ['onmap', 'Farm'], 3, 0, 0), 2);
    assert.strictEqual(one(b, ['onmaplist', 'Farm,Mill'], 3, 0, 0), null);
    list = false;
    assert.strictEqual(one(b, ['onmap', 'Farm'], 3, 0, 0), null);
    assert.strictEqual(one(b, ['unitowned', 'Recruit'], 3, 0, 1), null);
});

// ---- payments in flight -------------------------------------------------------------------

t.test('a sub-quest whose payment is out is not claimed until the game finished it', function () {
    var pool = QC.cageOpen();
    pool[1].mode = 10;
    var b = boot({ on: [PANDA], quests: pool, stock: { TheLittlePanda: 5 } });
    for (var i = 0; i < 4; i++) {
        planAnswered(b);
        assert.strictEqual(sends(b), 0);
        assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Running);
        assert.strictEqual(row(b, PANDA).reason, 'Payment sent, waiting for the game');
        assert.strictEqual(row(b, PANDA).steps[1].state, b.S.QuestState.Running);
        agreesOn(b, PANDA);
        b.clock.t += b.api.RETRY_MS;
    }
    pool[1].mode = 5;
    pool[1].finished = true;
    planAnswered(b);
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'cage');
    assert.strictEqual(sends(b), 1);
});

t.test('a main quest whose payment is out is neither claimed nor over', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 } });
    var q = { key: 'pay', name: WEDDING_QUEST, triggers: [{ triggerIdx: 0, type: 18, name_string: 'Coin', amount: 5 }],
        statuses: [{ status: 0 }] };
    startsWell(b, q);
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    q.mode = 10;
    for (var i = 0; i < 4; i++) {
        planAnswered(b);
        assert.strictEqual(triggers(b, CLAIM_TYPE).length, 0);
        assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
        assert.strictEqual(row(b, WEDDING).reason, b.api.REASON.Paying);
        assert.strictEqual(row(b, WEDDING).steps[0].blocked, null);
        agreesOn(b, WEDDING);
        b.clock.t += b.api.RETRY_MS;
    }
    remove(b, 'pay');
    planGone(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, WEDDING).reason, 'Quest gone, end not seen');
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('a paid main quest is claimed once when the game finished it', function () {
    var q = { key: 'pay', name: WEDDING_QUEST, mode: 10 };
    var b = boot({ on: [WEDDING], quests: [q] });
    planAnswered(b);
    assert.strictEqual(sends(b), 0);
    q.mode = 5;
    q.finished = true;
    planAnswered(b);
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'pay');
});

// ---- a start is remembered over a reload ------------------------------------------------------

function sharedStore() {
    return hostStubs.makeSettingsHost({ merge: true });
}

// A start whose quest never shows, on a store that a later boot can take over.
function lostStart(store) {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 }, store: store });
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    return b;
}

function reboot(store, quests, amount) {
    var stock = { WeddingInvitation: amount === undefined ? 9 : amount };
    var b = boot({ on: [WEDDING], stock: stock, store: store, quests: quests });
    b.mod.boot();
    b.H.clearLogs();
    return b;
}

function record(b) {
    var s = b.H.settings.read(b.api.STATE_NS);
    return s ? s.starts[WEDDING] : undefined;
}

t.test('a start never seen is not repeated after a script reload', function () {
    var store = sharedStore();
    var b = lostStart(store);
    assert.strictEqual(record(b), true);
    b = reboot(store);
    planGone(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Starting);
    b.clock.t += b.api.START_SEEN_MS;
    planGone(b);
    planGone(b);
    assert.strictEqual(starts(b).length, 0);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, WEDDING).reason, 'Start sent, quest not seen');
    var warns = lines(b, 'warn');
    assert.strictEqual(warns.length, 1);
    assert.ok(warns[0].indexOf('from before the last script reload') >= 0, warns[0]);
    assert.ok(warns[0].indexOf('nothing was sent since') >= 0, warns[0]);
    assert.ok(warns[0].indexOf('start sent, but') < 0, warns[0]);
    set(b, WEDDING, false);
    assert.strictEqual(record(b), false);
    set(b, WEDDING, true);
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('the record is written before the packet goes out', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 }, store: sharedStore() });
    var seen = null;
    b.onStart = function () { seen = record(b); };
    planGone(b);
    assert.strictEqual(seen, true);
});

t.test('a quest seen in the pool leaves no record, so a reload changes nothing for it', function () {
    var store = sharedStore();
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 }, store: store });
    var q = { key: 'w1', name: WEDDING_QUEST };
    startsWell(b, q);
    planGone(b);
    plan(b);
    assert.strictEqual(record(b), false);
    q.finished = true;
    settle(b);
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).length, 1);
    b = reboot(store);
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    // Seen only after the reload.
    b = reboot(store, [{ key: 'w2', name: WEDDING_QUEST }]);
    assert.strictEqual(record(b), true);
    plan(b);
    assert.strictEqual(record(b), false);
});

t.test('restoring an older settings backup does not forget a start', function () {
    var store = sharedStore();
    var fs = airfs.make();
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 }, store: store, air: fs.air });
    b.H.ctx.settingsFile = 'settings.json';
    var backups = b.S.modules.updater.backups;
    var made = backups.create('0.1.0', '0.2.0');
    assert.strictEqual(made.ok, true, made.message);
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(backups.restore(made.record, {}), true);
    b = reboot(store);
    planGone(b);
    b.clock.t += b.api.START_SEEN_MS;
    planGone(b);
    assert.strictEqual(starts(b).length, 0);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
});

t.test('a start that sent nothing leaves no record', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 9 }, store: sharedStore() });
    var questStart = b.S.core.buffs.questStart;
    b.S.core.buffs.questStart = function (item) {
        var def = questStart(item);
        def.send = function () { return b.S.core.actions.NOT_SENT; };
        return def;
    };
    planGone(b);
    assert.strictEqual(record(b), false);
});

t.test('switching only the module off keeps the record', function () {
    var b = lostStart(sharedStore());
    enable(b, false);
    enable(b, true);
    assert.strictEqual(record(b), true);
});

t.test('the warning names the home quests that are new since the start', function () {
    [[[], '(new in the quest book: none)'],
     [[{ key: 'n', name: 'BuffQuestWrongName' }, { key: 'o', name: 'DailyQuest' }],
         '(new in the quest book: BuffQuestWrongName)']].forEach(function (c) {
        var b = boot({
            on: [WEDDING], stock: { WeddingInvitation: 9 }, quests: [{ key: 'old', name: 'BuffQuestOld' }]
        });
        startsWell(b, null);
        planGone(b);
        b.quests = b.quests.concat(c[0]);
        b.clock.t += b.api.START_SEEN_MS;
        plan(b);
        plan(b);
        var warns = lines(b, 'warn');
        assert.strictEqual(warns.length, 1);
        assert.ok(warns[0].indexOf(c[1]) >= 0, warns[0]);
        assert.strictEqual(starts(b).length, 1);
        assert.strictEqual(triggers(b, READ_TYPE).length, 0);
    });
});

// The lines that tell of a start note that ended with no start item left.
function ended(b) {
    return lines(b, 'log').filter(function (l) { return l.indexOf('no start item is left') >= 0; });
}

// A reload after a start never seen, with no start item left, past the wait.
function spentReload(store) {
    lostStart(store);
    var b = reboot(store, undefined, 0);
    planGone(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Starting);
    b.clock.t += b.api.START_SEEN_MS;
    plan(b);
    return b;
}

t.test('a stored start note ends once no start item is left, without a warning', function () {
    var store = sharedStore();
    var b = spentReload(store);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NoStartItem);
    assert.strictEqual(row(b, WEDDING).reason, null);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(lines(b, 'warn').length, 0);
    assert.strictEqual(lines(b, 'log').length, 1);
    assert.strictEqual(ended(b).length, 1);
    assert.ok(ended(b)[0].indexOf('from before the last script reload') >= 0, ended(b)[0]);
    assert.strictEqual(record(b), false);
    b = reboot(store, undefined, 0);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NoStartItem);
    planGone(b);
    assert.strictEqual(lines(b, 'log').length, 0);
    assert.strictEqual(lines(b, 'warn').length, 0);
    assert.strictEqual(sends(b), 0);
});

t.test('an item that arrives after the note ended starts the quest once', function () {
    var b = spentReload(sharedStore());
    startsWell(b, null);
    b.buffs[0].amount = 1;
    planGone(b);
    assert.strictEqual(starts(b).join(','), itemOf(WEDDING));
    plan(b);
    assert.strictEqual(starts(b).length, 1);
    assert.strictEqual(record(b), true);
});

t.test('an unreadable star menu does not end a stored start note', function () {
    var store = sharedStore();
    lostStart(store);
    var b = reboot(store, undefined, 0);
    planGone(b);
    var player = b.H.host.game.gi.mCurrentPlayer;
    var buffs = player.getAvailableBuffs_vector;
    player.getAvailableBuffs_vector = function () { throw new Error('boom'); };
    b.clock.t += b.api.START_SEEN_MS;
    plan(b);
    assert.strictEqual(row(b, WEDDING).startStock, null);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, WEDDING).reason, b.api.REASON.StartNotSeen);
    assert.strictEqual(record(b), true);
    assert.strictEqual(sends(b), 0);
    player.getAvailableBuffs_vector = buffs;
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NoStartItem);
    assert.strictEqual(record(b), false);
    assert.strictEqual(ended(b).length, 1);
});

t.test('a start that used the last item ends its note after the wait, with no warning', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 1 }, store: sharedStore() });
    startsWell(b, null);
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    b.clock.t += b.api.START_SEEN_MS / 2;
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Starting);
    assert.strictEqual(record(b), true);
    b.clock.t += b.api.START_SEEN_MS / 2;
    plan(b);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.NoStartItem);
    assert.strictEqual(record(b), false);
    assert.strictEqual(ended(b).length, 1);
    assert.ok(ended(b)[0].indexOf('new in the quest book') >= 0, ended(b)[0]);
    assert.strictEqual(lines(b, 'warn').length, 0);
    assert.strictEqual(starts(b).length, 1);
});

t.test('the row reader shows a spent note as ended before and after the plan ends it', function () {
    var store = sharedStore();
    lostStart(store);
    var b = reboot(store, undefined, 0);
    planGone(b);
    b.clock.t += b.api.START_SEEN_MS;
    var r = read(b, WEDDING);
    assert.strictEqual(r.state, b.S.QuestState.NoStartItem);
    assert.strictEqual(r.reason, null);
    assert.strictEqual(record(b), true);
    assert.strictEqual(ended(b).length, 0);
    b.mod.plan();
    agrees(b, b.S.QuestState.NoStartItem, null);
    assert.strictEqual(record(b), false);
});

t.test('a quest that was seen and left unfinished is not reset by an empty star menu', function () {
    var b = boot({ on: [WEDDING], stock: { WeddingInvitation: 1 } });
    startsWell(b, { key: 'y1', name: WEDDING_QUEST });
    planGone(b);
    plan(b);
    remove(b, 'y1');
    planGone(b);
    b.clock.t += b.api.START_SEEN_MS;
    planGone(b);
    assert.strictEqual(row(b, WEDDING).startStock, 0);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, WEDDING).reason, b.api.REASON.EndNotSeen);
    assert.strictEqual(ended(b).length, 0);
});

// ---- work hooks ----------------------------------------------------------------------------------

t.test('sync runs in every pass and before a claim, plan only when nothing is due', function () {
    var b = boot({ on: [PANDA], quests: QC.firstPartsDone() });
    var calls = [];
    b.api.work = {
        canDo: function () { return true; },
        sync: function (looks) { calls.push(['sync', looks, b.H.queued().length]); },
        plan: function (looks, tools) { calls.push(['plan', looks, tools]); }
    };
    b.mod.plan();
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0][0], 'sync');
    assert.strictEqual(calls[0][2], 0, 'before the claim is queued');
    assert.strictEqual(b.H.queued().length, 1);
    b.H.clearQueued();
    calls = [];
    b.quests = QC.cageOpen();
    b.quests[1].mode = 3;
    b.mod.plan();
    assert.strictEqual(calls.map(function (c) { return c[0]; }).join(','), 'sync,plan');
    var look = calls[1][1][0];
    assert.strictEqual(look.entry.id, PANDA);
    assert.strictEqual(look.s.name, PANDA_QUEST);
    assert.strictEqual(look.subs[0].quest, CAGE_QUEST);
    assert.strictEqual(look.row, b.api.status().rows[0]);
    // The open steps of running quests, each with its row step.
    same(look.items.map(function (it) { return [it.s.name, it.step.item, it.row.item]; }), [
        [PANDA_QUEST, CAGE_QUEST, CAGE_QUEST],
        [CAGE_QUEST, 'EffectBuffPandaCage', 'EffectBuffPandaCage'],
        [CAGE_QUEST, 'Coin', 'Coin']
    ]);
    look.items.forEach(function (it) { assert.ok(look.row.steps.indexOf(it.row) >= 0); });
    // run and parked share the module's waits.
    var tools = calls[1][2];
    assert.strictEqual(tools.parked(look.entry, 'apply', 'cage'), null);
    tools.run(look.entry, 'apply', 'cage', {
        label: 'x', category: 'quests', timeoutMs: 1000, precheck: function () { return 'not now'; },
        send: function () { return true; }, check: function () { return false; }
    }, CAGE_QUEST);
    drive(b);
    assert.ok(tools.parked(look.entry, 'apply', 'cage').reason.indexOf('not now') >= 0);
});

t.test('steps of a quest that is not running are no items', function () {
    [2, 10].forEach(function (mode) {
        var b = boot({ on: [PANDA], quests: QC.cageOpen() });
        b.quests[1].mode = mode;
        var looks = null;
        b.api.work = { canDo: function () { return true; }, sync: function (l) { looks = l; } };
        b.mod.plan();
        assert.strictEqual(looks[0].items.length, 1, 'only the main quest\'s step');
        assert.strictEqual(looks[0].items[0].s.name, PANDA_QUEST);
    });
});

t.test('work forgets a quest only with its own switch', function () {
    var b = boot({ on: [WEDDING] });
    var ids = [];
    b.api.work = { forget: function (id) { ids.push(id); } };
    b.api.applySettings();
    enable(b, false);
    enable(b, true);
    assert.strictEqual(ids.indexOf(WEDDING), -1);
    set(b, WEDDING, false);
    assert.ok(ids.indexOf(WEDDING) >= 0);
});

// ---- the wait after a start or a claim -----------------------------------------------------------

// The delays the module asked the scheduler to wake it after.
function wakes(b) {
    var out = [];
    b.S.kernel.scheduler.wake = function (id, ms) {
        assert.strictEqual(id, 'quests');
        out.push(ms);
        return true;
    };
    return out;
}

t.test('a started quest is read only after the wait, and a wake ends it', function () {
    var b = boot({ on: [PANDA], stock: { TheLittlePanda: 2 } });
    var asked = wakes(b);
    b.onStart = function () {
        b.buffs[0].amount--;
        b.quests = QC.unread().slice(0, 2);
    };
    planGone(b);
    assert.strictEqual(starts(b).length, 1);
    asked.length = 0;
    b.clock.t += 2000;
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).length, 0);
    same(asked, [b.api.SETTLE_MS - 2000]);
    // Nothing on the row tells of a problem.
    assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Unread);
    assert.strictEqual(row(b, PANDA).reason, null);
    agreesOn(b, PANDA);
    b.clock.t += b.api.SETTLE_MS - 2001;
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).length, 0);
    b.clock.t += 1;
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).join(','), 'panda');
    // A read starts no such wait.
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).join(','), 'panda,cub');
});

t.test('after a claim the next part waits, while another quest goes on', function () {
    var b = boot({ on: [PANDA, WEDDING], quests: QC.firstPartsDone().slice(0, 2) });
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'cub');
    b.quests = QC.cageOpen().concat(QC.unread().slice(2));
    b.clock.t += 4000;
    planAnswered(b);
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).sort().join(','), 'cake,wedding');
    assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Running);
    assert.strictEqual(row(b, PANDA).reason, null);
    b.clock.t += b.api.SETTLE_MS - 4000;
    planAnswered(b);
    assert.strictEqual(triggers(b, READ_TYPE).sort().join(','), 'cage,cake,wedding');
});

t.test('a claim that was not confirmed starts no such wait', function () {
    var b = boot({ on: [PANDA], quests: QC.firstPartsDone().slice(0, 2) });
    plan(b);
    var asked = wakes(b);
    plan(b);
    assert.strictEqual(asked.length, 0);
});

t.test('the wait after the main claim does not bring the next start closer', function () {
    var b = boot({ on: [PANDA], quests: QC.mainDone(), stock: { TheLittlePanda: 3 } });
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'panda');
    b.quests = [];
    plan(b);
    b.clock.t += b.api.SETTLE_MS;
    plan(b);
    b.clock.t += b.api.ABSENT_MS - b.api.SETTLE_MS - 1;
    plan(b);
    assert.strictEqual(starts(b).length, 0);
    b.clock.t += 1;
    plan(b);
    assert.strictEqual(starts(b).length, 1);
});

t.test('a read or claim whose quest was not found is tried again after the short wait', function () {
    [[UNREAD_MODE, READ_TYPE], [5, CLAIM_TYPE]].forEach(function (c) {
        var q = { key: 'z1', name: WEDDING_QUEST, mode: c[0], finished: c[0] === 5 };
        var b = boot({ on: [WEDDING], quests: [q] });
        b.mod.plan();
        // The pool changes between the plan and the send.
        b.quests = [];
        drive(b);
        assert.strictEqual(sends(b), 0);
        b.quests = [q];
        b.clock.t += b.api.HOLD_MS - 1;
        planAnswered(b);
        assert.strictEqual(sends(b), 0);
        assert.ok(row(b, WEDDING).reason.indexOf('quest not found') >= 0);
        b.clock.t += 1;
        planAnswered(b);
        assert.strictEqual(triggers(b, c[1]).join(','), 'z1');
    });
});

t.test('step work gets neither the look nor an order of a quest that waits', function () {
    var b = boot({ on: [PANDA, WEDDING], quests: QC.firstPartsDone().slice(0, 2).concat(QC.unread().slice(2)) });
    entryOf(b, 'wedding').mode = 3;
    entryOf(b, 'cake').mode = 3;
    planAnswered(b);
    assert.strictEqual(triggers(b, CLAIM_TYPE).join(','), 'cub');
    var synced = null;
    var got = null;
    b.api.work = {
        canDo: function () { return true; },
        sync: function (looks) { synced = looks; },
        plan: function (looks, tools) { got = { looks: looks, tools: tools }; }
    };
    b.mod.plan();
    var ids = function (looks) { return looks.map(function (l) { return l.entry.id; }).sort().join(','); };
    assert.strictEqual(ids(synced), [PANDA, WEDDING].sort().join(','));
    assert.strictEqual(ids(got.looks), WEDDING);
    assert.ok(got.tools.parked(b.api.byId(PANDA), 'order', 'x'));
    assert.strictEqual(got.tools.parked(b.api.byId(WEDDING), 'order', 'x'), null);
    settle(b);
    assert.strictEqual(got.tools.parked(b.api.byId(PANDA), 'order', 'x'), null);
});
