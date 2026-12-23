'use strict';

// Working on the steps of a quest: using, paying for and ordering what it asks
// for. The real module runs against a small game that answers like the client:
// goods leave the stock, steps close and the next part of a chain opens. A test
// mutes an answer to play a packet whose effect never shows.

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');
var PS = require('../stubs/production');
var QC = require('../stubs/quest-chain');

var assert = t.assert;

var WEDDING = 'WeddingInvitation';
var WEDDING_QUEST = 'BuffQuestWeddingInvitation';
var PANDA = 'TheLittlePanda';
var PANDA_QUEST = 'BuffQuestTheLittlePanda';
var CAKE = 'EffectBuffWeddingCake';
var CAGE = 'EffectBuffPandaCage';

// The Provision House, and the Rarity Provision House whose list holds the items.
var TYPE = 1;
var RARE = 5;
// Where boot({ split: true }) makes the cage instead, by its buff group.
var CAGE_TYPE = 6;
var MAYOR = 300;
var ORDER = 91;
var TRIGGER = 100;

// A running quest whose steps are [action, item, amount]; the action 'pay' is a
// payment trigger, every other one an end condition.
function questOf(key, name, steps) {
    return {
        key: key, name: name, mode: 3, finished: false,
        triggers: steps.map(function (s, i) {
            return s[0] === 'pay' ? { triggerIdx: i, type: 18, condition: 0, name_string: s[1], amount: s[2] } :
                { triggerIdx: i, type: 45, condition: 0, name_string: '', amount: 0 };
        }),
        ends: steps.map(function (s, i) {
            return {
                triggerIdx: i, action_string: s[0], item_string: s[1], name_string: '', amount: 0, min: s[2] || 1
            };
        }).filter(function (e) { return e.action_string !== 'pay'; }),
        statuses: steps.map(function () { return { status: 0, deltaStart: 0 }; })
    };
}

// opts: on, quests, star ({ item: n }), stock ({ resource: n }), free (units),
// queue (entries of the item queue), split (the cage has a queue of its own).
// The Rarity Provision House always works on an order. Also
// settings (extra keys).
function boot(opts) {
    opts = opts || {};
    var clock = { t: 1000000 };
    var cage = {
        name: CAGE, group: opts.split ? '5' : '14', yield: 1,
        costs: [{ name_string: 'Titanium', amount: 10 }], requiresQuest: PANDA_QUEST
    };
    var cake = {
        name: CAKE, group: '14', yield: 1, costs: [{ name_string: 'Titanium', amount: 10 }], requiresQuest: WEDDING_QUEST
    };
    var w = PS.world({
        enumNames: { 0: 'MilitaryUnit', 1: 'StandardBuff', 5: 'RareBuff', 6: 'CombatThreeWeapons' },
        queues: { 1: opts.queue || [], 5: [{ type: 'Manuscript', amount: 5, produced: 0 }], 6: [] },
        star: Object.keys(opts.star || {}).map(function (k) { return { type: k, amount: opts.star[k] }; }),
        stock: opts.stock || { Titanium: 1000, Bread: 10000, Water: 10000, Coin: 1000 },
        buffMap: {
            EffectBuffWeddingCake: { target: 'Mayorhouse', group: '', type: 2 },
            EffectBuffPandaCage: { target: 'Mayorhouse', group: '', type: 2 },
            Basket: { target: 'Farm', group: '', type: 0 }
        },
        timed: { 5: [
            { name: 'Manuscript', yield: 1, costs: [], requiresQuest: '' }, cake, cage
        ] },
        buildings: [
            { name: 'ProvisionHouse', grid: 11, type: 1 }, { name: 'ProvisionHouse2', grid: 12, type: 5 }, { name: 'Mayorhouse', grid: MAYOR }, { name: 'Farm', grid: 20 },
            { name: 'WeaponSmith', grid: 13, type: 6 }
        ]
    });
    var H = harness.boot({ now: function () { return clock.t; }, host: { swmmo: w.swmmo } });
    A.install(H, { free: opts.free || {}, units: A.unitCatalogue([], ['Recruit']) });
    H.host.game.createResponder = function (ok, fault) { return { ok: ok, fault: fault }; };
    var sent = PS.install(H, w);
    H.host.game.zone.GetBuildingFromGridPosition = function (grid) {
        return H.host.game.gi.mCurrentPlayerZone.mStreetDataMap.GetBuildings_vector()
            .filter(function (x) { return x.GetGrid() === grid; })[0] || null;
    };
    var b = {
        H: H, S: H.Steward, mod: H.module('quests'), api: H.Steward.modules.quests, w: w, sent: sent, clock: clock,
        quests: opts.quests || [], mute: {}, results: [], cage: cage
    };
    // A quest item can be made while its main quest is unread or running.
    Object.defineProperty(w, 'quests', { get: function () {
        return b.quests.filter(function (q) { return q.mode === 2 || q.mode === 3; }).map(function (q) { return q.name; });
    } });
    // The game lists a quest's item as produceable only while that quest runs,
    // unless a test sets listAll.
    Object.defineProperty(w, 'buffs', { get: function () {
        return [{ name: 'Basket', group: '3', yield: 1, costs: [] }].concat([cake, cage].filter(function (d) {
            return b.listAll === true || w.quests.indexOf(d.requiresQuest) >= 0;
        }));
    } });
    H.host.game.quests = {
        GetQuestPool: function () { return { GetQuest_vector: function () { return b.quests.map(QC.live); } }; }
    };
    serve(b);
    b.S.kernel.queue.cancelByModule = function () { H.clearQueued(); return 0; };
    var attempt = b.S.core.actions.attempt;
    b.S.core.actions.attempt = function (def, onDone) {
        return attempt(def, function (r) { b.results.push(r); onDone(r); });
    };
    var pick = {};
    (opts.on || []).forEach(function (id) { pick[id] = true; });
    var s = { enabled: true, quests: pick, produce: true, apply: true };
    for (var k in opts.settings) s[k] = opts.settings[k];
    H.settings.write('quests', s);
    H.clearLogs();
    H.clearQueued();
    return b;
}

// ---- the game's side -------------------------------------------------------------

function starOf(b, item) {
    return b.w.star.filter(function (s) { return s.type === item; })[0] || null;
}

function put(b, item, n) {
    var s = starOf(b, item);
    if (s) s.amount += n;
    else b.w.star.push({ type: item, amount: n });
}

function quest(b, key) {
    return b.quests.filter(function (q) { return q.key === key; })[0] || null;
}

function actionOf(q, i) {
    var e = q.ends.filter(function (x) { return x.triggerIdx === i; })[0];
    return e ? e.action_string : 'pay';
}

function itemOfStep(q, i) {
    var e = q.ends.filter(function (x) { return x.triggerIdx === i; })[0];
    return e ? e.item_string : q.triggers[i].name_string;
}

function finishIfDone(q) {
    if (q.statuses.every(function (s) { return s.status === 1; })) {
        q.mode = 5;
        q.finished = true;
    }
}

function close(q, i) {
    q.statuses[i].status = 1;
    finishIfDone(q);
}

// Counts one used item on the first open step that asks for it.
function countUse(b, item) {
    b.quests.some(function (q) {
        return q.statuses.some(function (s, i) {
            if (s.status === 1 || actionOf(q, i) !== 'buffapplied' || itemOfStep(q, i) !== item) return false;
            s.deltaStart++;
            var e = q.ends.filter(function (x) { return x.triggerIdx === i; })[0];
            if (s.deltaStart >= e.min) close(q, i);
            return true;
        });
    });
}

function claimed(b, key) {
    var name = quest(b, key).name;
    b.quests = b.quests.filter(function (q) { return q.key !== key; });
    b.quests.forEach(function (q) {
        q.statuses.forEach(function (s, i) {
            if (actionOf(q, i) === 'questcomplete' && itemOfStep(q, i) === name) close(q, i);
        });
    });
    if (key === 'cub') b.quests.push(QC.cageOpen()[1]);
}

function paid(b, q) {
    q.statuses.forEach(function (s, i) {
        if (actionOf(q, i) !== 'pay' || s.status === 1) return;
        b.w.stock[q.triggers[i].name_string] -= q.triggers[i].amount;
        s.status = 1;
    });
    q.mode = 3;
    finishIfDone(q);
}

function serve(b) {
    var gi = b.H.host.game.gi;
    var act = gi.SendServerAction;
    gi.SendServerAction = function (id, p1, grid, p3, uid) {
        act.apply(this, arguments);
        var item = uid.toKeyString();
        if (item.indexOf('QuestStart_') === 0) {
            put(b, item, -1);
            b.quests = b.quests.concat(QC.unread().slice(item === 'QuestStart_' + PANDA ? 0 : 2).slice(0, 2));
            return;
        }
        if (b.mute.apply) return;
        put(b, item, -1);
        if (!b.mute.count) countUse(b, item);
    };
    var msgs = gi.mClientMessages;
    var send = msgs.SendMessagetoServer;
    msgs.SendMessagetoServer = function (id, zone, data) {
        send.apply(this, arguments);
        if (id === ORDER && !b.mute.order) {
            b.w.queues[data.productionType].push({ type: data.type_string, amount: data.amount, produced: 0 });
        }
        if (id !== TRIGGER) return;
        var key = data.data.toKeyString();
        if (data.type === 1) claimed(b, key);
        if (data.type === 5 && !b.mute.pay) paid(b, quest(b, key));
    };
}

// ---- driving and reading ----------------------------------------------------------

function plan(b) {
    b.mod.plan();
    AC.drive(b.H, { max: 300, onStep: function () {
        b.sent.messages.forEach(function (m) {
            if (m.answered || !m.responder || (b.mute.pay && m.data.type === 5)) return;
            m.answered = true;
            m.responder.ok({});
        });
    } });
}

function plans(b, n, ms) {
    for (var i = 0; i < n; i++) {
        plan(b);
        b.clock.t += ms || 0;
    }
}

// Everything sent, in order of its kind: applies, payments, orders, claims.
function applies(b) {
    return b.sent.actions.filter(function (a) { return a.data.toKeyString().indexOf('QuestStart_') !== 0; });
}

function triggers(b, type) {
    return b.sent.messages.filter(function (m) { return m.id === TRIGGER && m.data.type === type; })
        .map(function (m) { return m.data.data.toKeyString(); }).join(',');
}

function orders(b) {
    return b.sent.messages.filter(function (m) { return m.id === ORDER; })
        .map(function (m) { return m.data.type_string + ' ' + m.data.amount; }).join(',');
}

function sends(b) { return b.sent.actions.length + b.sent.messages.length; }

function row(b, id) {
    return b.api.status().rows.filter(function (r) { return r.id === id; })[0] || null;
}

// 'Kind: work or blocked reason' of every open step but the sub-quest ones.
function notes(b, id) {
    var names = {};
    Object.keys(b.S.QuestWork).forEach(function (k) { names[b.S.QuestWork[k]] = k; });
    return row(b, id).steps.filter(function (s) { return s.open !== false && s.kind !== b.S.QuestStep.SubQuest; })
        .map(function (s) {
            var text = s.blocked || (s.work ? names[s.work.state] + (s.work.detail ? ' ' + s.work.detail : '') : '-');
            return s.kind.replace('QuestStep', '') + ': ' + text;
        }).join('; ');
}

function ledger(b) {
    var d = b.S.core.production.demand;
    return {
        needs: d.list().map(function (n) { return n.key + ' ' + n.items; }).join(','),
        holds: d.holds().map(function (h) { return h.type; }).join(',')
    };
}

function change(b, key, value) {
    var s = JSON.parse(JSON.stringify(b.H.settings.read('quests')));
    if (key in s) s[key] = value;
    else s.quests[key] = value;
    b.H.settings.write('quests', s);
    b.api.applySettings();
}

function offAndOn(b, id) {
    change(b, id, false);
    change(b, id, true);
}

// Panda in its last part, already read. star and the rest as for boot().
function panda(opts) {
    opts = opts || {};
    opts.on = [PANDA];
    opts.quests = QC.cageOpen();
    opts.quests[1].mode = 3;
    if (!(opts.star && opts.star[CAGE])) opts.quests[1].statuses[0].status = 0;
    return boot(opts);
}

// A switched-on Wedding quest with these steps of its own.
function plain(steps, opts) {
    opts = opts || {};
    opts.on = [WEDDING];
    opts.quests = [questOf('w', WEDDING_QUEST, steps)];
    return boot(opts);
}

// ---- whole runs --------------------------------------------------------------------

t.test('Wedding with cakes in the star menu runs through without an order', function () {
    var star = {};
    star[CAKE] = 14;
    star['QuestStart_' + WEDDING] = 1;
    var b = boot({ on: [WEDDING], star: star });
    // Having a cake is met at once by the old ones.
    b.S.core.quests.chain = (function (chain) {
        return function (name) {
            var c = quest(b, 'cake');
            if (c && starOf(b, CAKE).amount > 0 && c.statuses[0].status === 0) c.statuses[0].status = 1;
            return chain(name);
        };
    }(b.S.core.quests.chain));
    for (var i = 0; i < 12; i++) {
        plan(b);
        assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
        b.clock.t += b.api.ABSENT_MS;
    }
    assert.strictEqual(b.quests.length, 0);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(applies(b)[0].p2, MAYOR);
    assert.strictEqual(starOf(b, CAKE).amount, 13);
    assert.strictEqual(triggers(b, 0).split(',').sort().join(','), 'cake,wedding');
    assert.strictEqual(triggers(b, 1), 'cake,wedding');
    assert.strictEqual(orders(b) + triggers(b, 5), '');
});

t.test('the last part of Panda is read, then the cage is used, then it is paid', function () {
    var b = boot({ on: [PANDA], quests: QC.cageOpen(), star: { EffectBuffPandaCage: 1 } });
    plan(b);
    assert.strictEqual(triggers(b, 0), 'cage');
    assert.strictEqual(applies(b).length, 0);
    plan(b);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(triggers(b, 5), '');
    plan(b);
    assert.strictEqual(triggers(b, 5), 'cage');
    plans(b, 3, b.api.SETTLE_MS);
    assert.strictEqual(triggers(b, 1), 'cage,panda');
    assert.strictEqual(sends(b), 5);
    assert.strictEqual(b.w.stock.Coin, 950);
});

t.test('nothing is paid in an unread or a finished part, or with a coin too few', function () {
    var b = boot({ on: [PANDA], quests: QC.unread() });
    b.mod.plan();
    AC.drive(b.H);
    assert.strictEqual(triggers(b, 5), '');
    b = boot({ on: [PANDA], quests: QC.firstPartsDone() });
    b.mod.plan();
    AC.drive(b.H);
    assert.strictEqual(triggers(b, 5), '');
    b = panda({ star: { EffectBuffPandaCage: 1 }, stock: { Coin: 49, Titanium: 0 } });
    plans(b, 4);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(triggers(b, 5), '');
    assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, PANDA).reason, 'Short of Coin');
});

// ---- making an item ------------------------------------------------------------------

t.test('a missing cage goes behind the running order of the Provision House, once, and is used once', function () {
    var b = panda({ queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
    plan(b);
    assert.strictEqual(JSON.stringify(ledger(b)), JSON.stringify({ needs: PANDA + '|' + CAGE + ' 1', holds: '1' }));
    assert.strictEqual(notes(b, PANDA), 'BuffOwned: WaitQueue; BuffApplied: WaitQueue; Paid: ToPay');
    var vo = b.sent.messages[0].data;
    assert.strictEqual(vo.productionType + ' ' + vo.buildingGrid, TYPE + ' ' + (1000 + TYPE));
    plans(b, 3, 60000);
    assert.strictEqual(b.w.queues[TYPE].map(function (e) { return e.type; }).join(','), 'Basket,' + CAGE);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(notes(b, PANDA), 'BuffOwned: Ordered; BuffApplied: Ordered; Paid: ToPay');
    // The entry has left the queue and the star menu does not show it yet.
    b.w.queues[TYPE] = [];
    plans(b, 5, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: Ordered');
    // It is there, but the game has not closed the step that asks to have it.
    put(b, CAGE, 1);
    plan(b);
    assert.strictEqual(applies(b).length, 0);
    assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: Waiting');
    quest(b, 'cage').statuses[0].status = 1;
    plans(b, 6, b.api.SETTLE_MS);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(triggers(b, 1), 'cage,panda');
});

t.test('the Rarity Provision House is neither held nor used', function () {
    var b = panda();
    var P = b.S.core.production;
    function isHeld(kind, item, type) { return P.demand.isHeld(kind, item, 'production', type) !== null; }
    plans(b, 3, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(b.w.queues[RARE].length, 1);
    assert.strictEqual(isHeld(b.S.ProductionKind.Timed, 'Manuscript', RARE), false);
    assert.strictEqual(isHeld(b.S.ProductionKind.Buffs, 'Basket', TYPE), true);

    // An item the game does not list as produceable has no queue: the list of the
    // Rarity Provision House that names it is no way around that.
    b = panda();
    b.S.core.production.isProduceable = function () { return false; };
    b.w.queues[RARE] = [];
    plans(b, 3, 60000);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: NotOrderable');
});

t.test('no item is ordered, used or paid for in the wait after a claim, and one goes out after it', function () {
    [['order', {}, function (b) { return orders(b); }, CAGE + ' 1'],
     ['apply', { EffectBuffPandaCage: 1 }, function (b) { return String(applies(b).length); }, '1'],
     ['pay', { EffectBuffPandaCage: 1 }, function (b) { return triggers(b, 5); }, 'cage']].forEach(function (c) {
        var b = boot({ on: [PANDA], quests: QC.firstPartsDone().slice(0, 2), star: c[1] });
        plan(b);
        assert.strictEqual(triggers(b, 1), 'cub', c[0]);
        // The next part is there and was read already.
        var cage = quest(b, 'cage');
        cage.mode = 3;
        if (c[0] === 'order') cage.statuses[0].status = 0;
        if (c[0] === 'pay') cage.statuses[1].status = 1;
        var n = sends(b);
        b.clock.t += b.api.SETTLE_MS - 1;
        plan(b);
        assert.strictEqual(sends(b), n, c[0]);
        assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Running, c[0]);
        assert.strictEqual(row(b, PANDA).reason, null, c[0]);
        b.clock.t += 1;
        plan(b);
        assert.strictEqual(sends(b), n + 1, c[0]);
        assert.strictEqual(c[2](b), c[3], c[0]);
    });
});

// One pass whose action is planned and then cancelled, so nothing is sent.
function planOnly(b) {
    b.mod.plan();
    b.H.clearQueued();
}

t.test('need and hold go in the pass the main quest finishes, also when a claim is due', function () {
    var b = panda({ queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
    plan(b);
    assert.strictEqual(ledger(b).holds, '1');
    quest(b, 'panda').mode = 5;
    quest(b, 'panda').finished = true;
    // Whatever the item itself still reads.
    b.listAll = true;
    b.mod.plan();
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(b.H.queued().length, 1, 'the claim');
});

t.test('need and hold go with the switches', function () {
    [PANDA, 'produce', 'enabled'].forEach(function (key) {
        var b = panda({ queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
        plan(b);
        assert.strictEqual(ledger(b).holds, '1');
        change(b, key, false);
        b.mod.plan();
        assert.strictEqual(ledger(b).needs + ledger(b).holds, '', key);
    });
});

t.test('while a resource is short nothing is ordered and the queue is not held', function () {
    var b = panda({ stock: { Titanium: 9, Coin: 100 } });
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).holds, '');
    assert.strictEqual(ledger(b).needs, PANDA + '|' + CAGE + ' 1');
    assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: Short Titanium');
    b.w.stock.Titanium = 10;
    planOnly(b);
    assert.strictEqual(ledger(b).holds, '1');
    b.w.stock.Titanium = 9;
    plan(b);
    assert.strictEqual(ledger(b).holds, '');
});

t.test('one failed read keeps the hold and orders nothing', function () {
    [function (b) { b.w.stock.Titanium = undefined; },
     function (b) { b.S.core.buffs.stock = function () { return null; }; },
     function (b) { b.S.core.production.isProducible = function () { return null; }; },
     function (b) { b.S.core.production.isQuestItem = function () { return null; }; },
     function (b) { quest(b, 'cage').statuses.forEach(function (s) { s.status = 'junk'; }); }].forEach(function (spoil, i) {
        var b = panda({ queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
        planOnly(b);
        spoil(b);
        plan(b);
        assert.strictEqual(orders(b), '', 'case ' + i);
        assert.strictEqual(ledger(b).holds, '1', 'case ' + i);
        assert.strictEqual(ledger(b).needs, PANDA + '|' + CAGE + ' 1', 'case ' + i);
        b.clock.t += b.S.core.production.demand.TTL_MS;
        plan(b);
        if (i !== 4) assert.strictEqual(ledger(b).holds, '', 'case ' + i + ' runs out');
    });
});

t.test('an item the game does not offer is not ordered or held', function () {
    var b = panda();
    b.S.core.production.isProducible = function () { return false; };
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: NotOrderable');
});

// Wedding asks for a new cake and Panda for a new cage, each made in its own
// queue. calls counts how often the planner is asked.
function two(titanium) {
    var b = boot({
        on: [WEDDING, PANDA], split: true, stock: { Titanium: titanium },
        quests: [questOf('w', WEDDING_QUEST, [['buffproduced', CAKE]]), questOf('p', PANDA_QUEST, [['buffproduced', CAGE]])]
    });
    var ask = b.S.core.production.plan;
    b.calls = 0;
    b.S.core.production.plan = function () {
        b.calls++;
        return ask.apply(null, arguments);
    };
    return b;
}

t.test('two quests share a resource that covers one item: one hold and order, the other is short', function () {
    var b = two(10);
    plan(b);
    assert.strictEqual(b.calls, 1);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(ledger(b).holds, '6');
    assert.strictEqual(notes(b, PANDA), 'BuffProduced: WaitQueue');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Short Titanium');
    b.w.stock.Titanium = 0;
    plan(b);
    assert.strictEqual(b.calls, 2);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(notes(b, PANDA), 'BuffProduced: Ordered');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Short Titanium');
    assert.strictEqual(ledger(b).holds, '6');

    b = two(20);
    plan(b);
    assert.strictEqual(ledger(b).holds, '1,6');
    plan(b);
    assert.strictEqual(orders(b), CAGE + ' 1,' + CAKE + ' 1', 'one order per pass');
});

t.test('a need left from an earlier pass reserves, but is not ordered', function () {
    var b = two(20);
    planOnly(b);
    assert.strictEqual(ledger(b).holds, '1,6');
    b.w.stock.Titanium = 10;
    var can = b.S.core.production.isProducible;
    b.S.core.production.isProducible = function (type, item) { return item === CAGE ? null : can(type, item); };
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).holds, '6', 'the unread one keeps its hold');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Short Titanium');
    assert.strictEqual(notes(b, PANDA), 'BuffProduced: -');
});

t.test('an item needed more often goes out in one order, for what the resources and the queue leave', function () {
    var b = plain([['buffproduced', CAKE, 3]], { stock: { Titanium: 29 } });
    plan(b);
    assert.strictEqual(orders(b), '');
    assert.strictEqual(ledger(b).holds, '');
    b.w.stock.Titanium = 30;
    plans(b, 3);
    assert.strictEqual(orders(b), CAKE + ' 3');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered');

    b = plain([['buffproduced', CAKE, 3]], { queue: [{ type: CAKE, amount: 1, produced: 0 }] });
    plans(b, 3);
    assert.strictEqual(orders(b), CAKE + ' 2');
});

t.test('a type another owner holds is waited for, a type that takes no orders is not', function () {
    var b = plain([['buffproduced', CAKE]]);
    b.S.core.production.demand.hold('other', 'x', { type: TYPE, label: 'x' });
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).holds, '1', 'only the other one');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: WaitQueue');

    b = plain([['buffproduced', CAKE]]);
    var profile = b.S.core.production.profile;
    b.S.core.production.profile = function (type) {
        var p = profile(type);
        p.orderable = false;
        return p;
    };
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).holds, '');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: NotOrderable');
});

t.test('an order costs nothing when the quest or the item ends before the send', function () {
    [function (b) {
        quest(b, 'panda').mode = 5;
        quest(b, 'panda').finished = true;
        b.listAll = true;
    }, function (b) { b.quests = []; },
     function (b) { b.S.core.production.isProducible = function () { return false; }; },
     function (b) { b.H.settings.write('quests', { enabled: true, quests: { TheLittlePanda: true }, produce: false }); }
    ].forEach(function (end, i) {
        var b = panda();
        b.mod.plan();
        assert.strictEqual(b.H.queued().length, 1, 'case ' + i);
        end(b);
        AC.drive(b.H);
        assert.strictEqual(sends(b), 0, 'case ' + i);
        assert.strictEqual(b.results[0].status, b.S.ActionResult.Refused);
    });
});

t.test('a payment or an order whose quest was not found is tried again after the short wait', function () {
    [['pay', { EffectBuffPandaCage: 1 }, function (b) { return triggers(b, 5); }, 'cage'],
     ['order', {}, orders, CAGE + ' 1']].forEach(function (c) {
        var b = panda({ star: c[1] });
        if (c[0] === 'pay') quest(b, 'cage').statuses[1].status = 1;
        b.mod.plan();
        assert.strictEqual(b.H.queued().length, 1, c[0]);
        // The pool changes between the plan and the send.
        var all = b.quests;
        b.quests = [];
        AC.drive(b.H);
        assert.strictEqual(b.results[0].status, b.S.ActionResult.Refused, c[0]);
        assert.strictEqual(b.S.core.actions.refusalOf(b.results[0].reason), b.S.core.quests.NOT_FOUND, c[0]);
        b.quests = all;
        b.clock.t += b.api.HOLD_MS - 1;
        plan(b);
        assert.strictEqual(sends(b), 0, c[0]);
        b.clock.t += 1;
        plan(b);
        assert.strictEqual(sends(b), 1, c[0]);
        assert.strictEqual(c[2](b), c[3], c[0]);
    });
});

t.test('an order never seen is not repeated while it may still be made, an order never sent is', function () {
    var b = panda();
    b.mute.order = true;
    plans(b, 9, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
    offAndOn(b, PANDA);
    plan(b);
    assert.strictEqual(orders(b), CAGE + ' 1', 'the switch does not clear a real order');
    b.clock.t += 120000;
    plan(b);
    assert.strictEqual(orders(b), CAGE + ' 1,' + CAGE + ' 1', 'given up after ten minutes');

    b = panda();
    var order = b.S.core.production.order;
    b.S.core.production.order = function () {
        var def = order.apply(null, arguments);
        def.send = function () { return b.S.core.actions.NOT_SENT; };
        return def;
    };
    plan(b);
    assert.strictEqual(sends(b), 0);
    b.S.core.production.order = order;
    b.clock.t += b.api.RETRY_MS;
    plan(b);
    assert.strictEqual(orders(b), CAGE + ' 1');
});

// Panda with its cage ordered and seen in the queue.
function cageQueued() {
    var b = panda();
    plans(b, 2, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(b.w.queues[TYPE].length, 1);
    return b;
}

t.test('an item that left the queue during a pause is not ordered again', function () {
    var HOUR = 3600000;
    // Off the home island no plan runs at all.
    var b = cageQueued();
    b.w.queues[TYPE] = [];
    b.clock.t += HOUR;
    plans(b, 9, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
    assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: Ordered');
    put(b, CAGE, 1);
    quest(b, 'cage').statuses[0].status = 1;
    plans(b, 6);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(orders(b), CAGE + ' 1');

    // While autoTSO holds the module the plan answers without looking.
    b = cageQueued();
    var held = b.S.kernel.foreign.held;
    b.S.kernel.foreign.held = function () { return b.S.kernel.foreign.HELD; };
    b.w.queues[TYPE] = [];
    plans(b, 60, 60000);
    b.S.kernel.foreign.held = held;
    plans(b, 9, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
});

t.test('the time until an order is given up starts over after a pause and then runs out', function () {
    var b = cageQueued();
    b.w.queues[TYPE] = [];
    plans(b, 5, 60000);
    b.clock.t += 3600000;
    plans(b, 10, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
    plan(b);
    assert.strictEqual(orders(b), CAGE + ' 1,' + CAGE + ' 1', 'ten minutes after the first look');

    // Seen queued once more, it starts over too.
    b = cageQueued();
    var entries = b.w.queues[TYPE];
    b.w.queues[TYPE] = [];
    plans(b, 9, 60000);
    b.w.queues[TYPE] = entries;
    plans(b, 1, 60000);
    b.w.queues[TYPE] = [];
    plans(b, 9, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');

    // A tick slower than the usual gap is no pause.
    b = cageQueued();
    b.S.kernel.scheduler.state.tickIntervalMs = 300000;
    b.w.queues[TYPE] = [];
    plans(b, 2, 300000);
    assert.strictEqual(orders(b), CAGE + ' 1');
    plan(b);
    assert.strictEqual(orders(b), CAGE + ' 1,' + CAGE + ' 1');
});

t.test('an item found in the queue without a note is not ordered again when it leaves', function () {
    // After a script reload, or ordered by the player, only the queue shows it.
    function found() {
        var b = panda({ queue: [{ type: CAGE, amount: 1, produced: 0 }] });
        plans(b, 2, 60000);
        assert.strictEqual(orders(b), '');
        b.w.queues[TYPE] = [];
        plans(b, 9, 60000);
        assert.strictEqual(orders(b), '');
        assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: Ordered');
        return b;
    }
    var b = found();
    put(b, CAGE, 1);
    quest(b, 'cage').statuses[0].status = 1;
    plans(b, 6);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(orders(b), '');

    // One that never arrives is given up like any other.
    b = found();
    plans(b, 2, 60000);
    assert.strictEqual(orders(b), CAGE + ' 1');
});

t.test('an item that leaves the queue right before a second order is sent is still counted', function () {
    var b = plain([['buffproduced', CAKE]]);
    plans(b, 2);
    assert.strictEqual(orders(b), CAKE + ' 1');
    b.quests[0].ends[0].min = 2;
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    b.w.queues[TYPE] = [];
    AC.drive(b.H);
    assert.strictEqual(orders(b), CAKE + ' 1,' + CAKE + ' 1');
    plans(b, 3, 60000);
    b.w.queues[TYPE] = [];
    plans(b, 5, 60000);
    assert.strictEqual(orders(b), CAKE + ' 1,' + CAKE + ' 1');
});

t.test('an item that costs gems is never ordered', function () {
    function price(b, name) {
        b.cage.costs.push({ name_string: name, amount: 1 });
    }
    var stock = { Titanium: 1000, Coin: 100, HardCurrency: 1000 };
    var b = panda({ stock: stock });
    price(b, 'HardCurrency');
    plans(b, 2, b.api.RETRY_MS);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(notes(b, PANDA).split(';')[0], 'BuffOwned: NotOrderable');

    // The price is asked again before the send, and an unreadable one stops it.
    ['HardCurrency', undefined].forEach(function (name) {
        b = panda({ stock: stock });
        b.mod.plan();
        assert.strictEqual(b.H.queued().length, 1);
        price(b, name);
        AC.drive(b.H);
        assert.strictEqual(sends(b), 0, String(name));
        assert.strictEqual(b.results[0].status, b.S.ActionResult.Refused);
    });
});

t.test('needs: what the star menu, the queue gap and each kind of step leave to make', function () {
    var b = boot();
    var K = b.S.QuestStep;
    function n(rows, star, way) {
        return b.api.work.needs(rows.map(function (r) { return { kind: K[r[0]], left: r[1] }; }), star, way);
    }
    assert.strictEqual(n([['BuffApplied', 3]], 1, 0), 2);
    assert.strictEqual(n([['BuffApplied', 3]], 5, 0), 0);
    assert.strictEqual(n([['BuffOwned', 3]], 1, 1), 1);
    assert.strictEqual(n([['BuffProduced', 3]], 50, 0), 3, 'old stock does not count as produced');
    assert.strictEqual(n([['BuffProduced', 3]], 50, 2), 1);
    assert.strictEqual(n([['BuffProduced', 2], ['BuffApplied', 5]], 1, 0), 4);
    assert.strictEqual(n([['BuffProduced', 4], ['BuffApplied', 5]], 3, 1), 3);
    assert.strictEqual(n([['BuffApplied', 2], ['BuffApplied', 3], ['BuffOwned', 4]], 1, 0), 4, 'uses add up, having does not');
    assert.strictEqual(n([['BuffApplied', 1], ['BuffOwned', 1]], 1, 0), 0);
    assert.strictEqual(n([['Paid', 9], ['ResourceProduced', 9]], 0, 0), 0);
    assert.strictEqual(n([], 0, 0), 0);
    assert.strictEqual(n([['BuffApplied', null]], 5, 0), null);
    assert.strictEqual(n([['BuffApplied', 1]], null, 0), null);
    assert.strictEqual(n([['BuffApplied', 1]], 1, null), null);
});

t.test('surplus in the star menu does not cover a step that counts production', function () {
    var b = plain([['buffproduced', CAKE]], { star: { EffectBuffWeddingCake: 9 } });
    b.quests[0].ends[0].min = 4;
    b.quests[0].statuses[0].deltaStart = 1;
    plan(b);
    assert.strictEqual(orders(b), CAKE + ' 3');
});

// ---- using an item ---------------------------------------------------------------------

function useSteps(b, amount, delta) {
    b.quests[0].ends[0].min = amount;
    b.quests[0].statuses[0].deltaStart = delta;
}

t.test('a step that asks for several uses only what is left', function () {
    var b = plain([['buffapplied', CAKE]], { star: { EffectBuffWeddingCake: 9 } });
    useSteps(b, 5, 2);
    plans(b, 8);
    assert.strictEqual(applies(b).length, 3);
    assert.strictEqual(starOf(b, CAKE).amount, 6);
});

t.test('uses the game does not count never exceed the step, order nothing and block it', function () {
    var b = plain([['buffapplied', CAKE]], { star: { EffectBuffWeddingCake: 2 } });
    useSteps(b, 2, 0);
    b.mute.count = true;
    plans(b, 5);
    assert.strictEqual(applies(b).length, 2);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Counting');
    b.clock.t += b.api.work.COUNT_MS;
    plans(b, 3, b.api.RETRY_MS);
    assert.strictEqual(applies(b).length, 2);
    assert.strictEqual(orders(b), '');
    assert.strictEqual(row(b, WEDDING).reason, 'Applied, but not counted by the game');
    // A late count releases the step.
    b.quests[0].statuses[0].deltaStart = 1;
    plan(b);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Counting');
});

t.test('a step that counts nothing for two minutes blocks before all its items are used', function () {
    var b = plain([['buffapplied', CAKE]], { star: { EffectBuffWeddingCake: 9 } });
    useSteps(b, 9, 0);
    b.mute.count = true;
    plans(b, 8, 70000);
    assert.strictEqual(applies(b).length, 2);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
});

t.test('a use never seen is not repeated until the quest is switched off and on', function () {
    var b = plain([['buffapplied', CAKE]], { star: { EffectBuffWeddingCake: 5 } });
    b.mute.apply = true;
    plans(b, 4, b.api.RETRY_MS);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    b.mute.apply = false;
    offAndOn(b, WEDDING);
    plan(b);
    assert.strictEqual(applies(b).length, 2);
    assert.strictEqual(b.quests[0].mode, 5);
});

t.test('a use costs nothing when the step ended before the send, and a refused one is tried again', function () {
    [function (b) { close(b.quests[0], 0); }, function (b) { b.quests = []; },
     function (b) { b.w.buildings = b.w.buildings.filter(function (x) { return x.name !== 'Mayorhouse'; }); }].forEach(function (end, i) {
        var b = plain([['buffapplied', CAKE], ['resourceproduced', 'Water']], { star: { EffectBuffWeddingCake: 5 } });
        var all = b.w.buildings.slice();
        b.mod.plan();
        end(b);
        AC.drive(b.H);
        assert.strictEqual(sends(b), 0, 'case ' + i);
        if (i !== 2) return;
        b.w.buildings = all;
        b.clock.t += b.api.RETRY_MS;
        plan(b);
        assert.strictEqual(applies(b).length, 1, 'a changed building does not count against the quest');
    });
});

t.test('a use whose quest was not found or not readable is tried again after the short wait', function () {
    [['NOT_FOUND', function (b) { b.quests = []; }],
     ['UNREADABLE', function (b) { b.quests[0].mode = 'junk'; }]].forEach(function (c) {
        var b = plain([['buffapplied', CAKE], ['resourceproduced', 'Water']], { star: { EffectBuffWeddingCake: 5 } });
        var all = b.quests;
        b.mod.plan();
        assert.strictEqual(b.H.queued().length, 1, c[0]);
        c[1](b);
        AC.drive(b.H);
        assert.strictEqual(b.results[0].status, b.S.ActionResult.Refused, c[0]);
        assert.strictEqual(b.S.core.actions.refusalOf(b.results[0].reason), b.S.core.quests[c[0]]);
        b.quests = all;
        b.quests[0].mode = 3;
        b.clock.t += b.api.HOLD_MS - 1;
        plan(b);
        assert.strictEqual(sends(b), 0, c[0]);
        b.clock.t += 1;
        plan(b);
        assert.strictEqual(applies(b).length, 1, c[0]);
    });
});

t.test('a use for a quest that does not run any more waits the long time', function () {
    var b = plain([['buffapplied', CAKE], ['resourceproduced', 'Water']], { star: { EffectBuffWeddingCake: 5 } });
    b.mod.plan();
    b.quests[0].mode = 2;
    AC.drive(b.H);
    assert.strictEqual(b.S.core.actions.refusalOf(b.results[0].reason), 'quest not running');
    b.quests[0].mode = 3;
    b.clock.t += b.api.RETRY_MS - 1;
    plan(b);
    assert.strictEqual(sends(b), 0);
    b.clock.t += 1;
    plan(b);
    assert.strictEqual(applies(b).length, 1);
});

t.test('without a building to use it on nothing is sent, and the step says so', function () {
    var b = plain([['buffapplied', CAKE]], { star: { EffectBuffWeddingCake: 5 } });
    b.w.buildings = [{ name: 'Farm', grid: 20 }, { name: 'ProvisionHouse2', grid: 12, type: 5 }];
    plan(b);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: No building to use it on');
    b.S.core.effectbuffs.targets = function () { return null; };
    plan(b);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Target building unreadable');
    assert.strictEqual(sends(b), 0);
});

// ---- paying -----------------------------------------------------------------------------

// Panda's last part with only its payment open.
function unpaid() {
    var b = panda({ star: { EffectBuffPandaCage: 1 } });
    plan(b);
    b.mute.pay = true;
    return b;
}

t.test('a payment without an answer is never claimed or repeated', function () {
    var b = unpaid();
    b.results = [];
    plan(b);
    assert.strictEqual(triggers(b, 5), 'cage');
    assert.strictEqual(b.results[0].status, b.S.ActionResult.Failed);
    for (var i = 0; i < 4; i++) {
        b.clock.t += b.api.RETRY_MS;
        if (i === 2) offAndOn(b, PANDA);
        plan(b);
        assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Running);
        assert.strictEqual(row(b, PANDA).reason, 'Payment sent, waiting for the game');
    }
    assert.strictEqual(triggers(b, 5), 'cage');
    assert.strictEqual(triggers(b, 1), '');
    paid(b, quest(b, 'cage'));
    plan(b);
    assert.strictEqual(triggers(b, 1), 'cage');
});

t.test('a payment the game took back is made again only after off and on', function () {
    var b = unpaid();
    plan(b);
    quest(b, 'cage').mode = 3;
    plans(b, 3, b.api.RETRY_MS);
    assert.strictEqual(triggers(b, 5), 'cage');
    assert.strictEqual(row(b, PANDA).state, b.S.QuestState.Blocked);
    assert.strictEqual(row(b, PANDA).reason, 'Payment sent, result not seen');
    b.mute.pay = false;
    offAndOn(b, PANDA);
    plan(b);
    assert.strictEqual(triggers(b, 5), 'cage,cage');
});

t.test('one reading that misses the main quest does not forget its payment', function () {
    var b = unpaid();
    plan(b);
    quest(b, 'cage').mode = 3;
    var all = b.quests;
    b.quests = [];
    plan(b);
    b.quests = all;
    b.clock.t += b.api.RETRY_MS;
    plans(b, 2, b.api.RETRY_MS);
    assert.strictEqual(triggers(b, 5), 'cage');
});

t.test('the payment is forgotten only once the main quest has surely gone', function () {
    function lose(between, again) {
        var b = unpaid();
        plan(b);
        quest(b, 'cage').mode = 3;
        var all = b.quests;
        b.quests = [];
        plan(b);
        between(b);
        plan(b);
        b.quests = all;
        b.mute.pay = false;
        plans(b, 2, b.api.RETRY_MS);
        assert.strictEqual(triggers(b, 5), again ? 'cage,cage' : 'cage');
    }
    lose(function (b) { b.clock.t += b.api.RETRY_MS; }, false);
    lose(function (b) {
        change(b, 'enabled', false);
        change(b, 'enabled', true);
        b.clock.t += b.api.ABSENT_MS;
    }, false);
    lose(function (b) { b.clock.t += b.api.ABSENT_MS; }, true);
});

t.test('gems and buff items are never paid', function () {
    var b = plain([['pay', 'HardCurrency', 5]], { stock: { HardCurrency: 1000 } });
    plans(b, 2, b.api.RETRY_MS);
    assert.strictEqual(row(b, WEDDING).reason, 'gems are never paid');
    b = plain([['pay', CAKE, 5]], { star: { EffectBuffWeddingCake: 9 } });
    b.quests[0].ends = [{ triggerIdx: 0, action_string: 'buffpaid', item_string: CAKE }];
    plans(b, 2, b.api.RETRY_MS);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(sends(b), 0);
});

t.test('units and a resource of one part go in one payment, once both are there', function () {
    var steps = [['pay', 'Recruit', 200], ['pay', 'Beer', 3000]];
    var b = plain(steps, { stock: { Beer: 3000 }, free: { Recruit: 199 } });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'Paid: Short of Recruit; Paid: ToPay');
    b = plain(steps, { stock: { Beer: 3000 }, free: { Recruit: 200 } });
    plan(b);
    assert.strictEqual(triggers(b, 5), 'w');
    assert.strictEqual(sends(b), 1);
});

t.test('nothing is paid before the goods of the same part were produced', function () {
    var b = plain([['resourceproduced', 'Water'], ['pay', 'Water', 500]]);
    b.quests[0].ends[0].min = 300;
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'ResourceProduced: Waiting; Paid: ToPay');
    close(b.quests[0], 0);
    plan(b);
    assert.strictEqual(triggers(b, 5), 'w');
});

// ---- switches and steps left to the player ------------------------------------------------

t.test('making off orders nothing and using off uses nothing, both say so, and paying goes on', function () {
    var b = panda({ settings: { produce: false } });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(notes(b, PANDA),
        'BuffOwned: Making quest items is off; BuffApplied: Making quest items is off; Paid: ToPay');
    b = panda({ settings: { apply: false }, star: { EffectBuffPandaCage: 1 } });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, PANDA), 'BuffApplied: Applying quest items is off; Paid: ToPay');
    close(quest(b, 'cage'), 1);
    plan(b);
    assert.strictEqual(triggers(b, 5), 'cage');
});

t.test('a normal buff is waited for, never ordered and never used', function () {
    var b = plain([['buffproduced', 'Basket']]);
    b.quests[0].ends[0].min = 25;
    plans(b, 2);
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Waiting');
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
    b = plain([['buffapplied', 'Basket']], { star: { Basket: 50 } });
    plans(b, 2);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Not supported yet');
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs, '');
});

t.test('a quest item of another type is neither used nor made for using', function () {
    var b = plain([['buffapplied', CAKE]], { star: { EffectBuffWeddingCake: 1 } });
    b.S.core.buffs.buffTypeOf = function () { return 0; };
    plan(b);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Not supported yet');
    b.w.star = [];
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs, '');
});

t.test('every kind is waited for, worked on or says why it is not', function () {
    var b = boot();
    var K = b.S.QuestStep;
    var waits = ['ResourceProduced', 'ResourceGathered', 'ResourceOwned', 'BuildingOwned', 'UnitOwned', 'ItemsProduced'];
    var worked = ['BuffApplied', 'BuffProduced', 'BuffOwned', 'Paid', 'ResourcePaid', 'UnitPaid', 'SubQuest'];
    Object.keys(K).forEach(function (k) {
        if (worked.indexOf(k) >= 0) return;
        var step = {
            idx: 0, kind: K[k], open: true, item: 'Fish', amount: 1, left: 1, status: 0, delta: 0,
            trigger: { type: 10, name: 'Fish' }
        };
        var got = b.api.work.canDo(step, { key: 'k', name: WEDDING_QUEST, steps: [step] }, b.api.byId(WEDDING));
        var want = waits.indexOf(k) >= 0 ? true : {
            Unknown: 'Unknown step', BuffPaid: 'not a payment steward can make', AdventureCompleted: 'User runs the map'
        }[k] || 'Not supported yet';
        assert.strictEqual(got, want, k);
    });
});

t.test('a row runs while something is waited for and is blocked once only unsupported steps are left', function () {
    var b = plain([['resourceproduced', 'Water'], ['completeadventurelist', 'Island'], ['buffonfriend', 'Fish']]);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
    close(b.quests[0], 0);
    plan(b);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    assert.strictEqual(sends(b), 0);
});

t.test('an adventure run is looked at only when nothing was applied, paid or ordered', function () {
    var b = panda();
    var asked = 0;
    b.api.runs.plan = function () { asked++; };
    var kinds = {};
    for (var i = 0; i < 12; i++) {
        var was = sends(b);
        var before = asked;
        plan(b);
        // The game makes the ordered cage and closes the step that asks to have it.
        b.w.queues[TYPE].splice(0).forEach(function (e) { put(b, e.type, e.amount); });
        if (quest(b, 'cage') && starOf(b, CAGE)) quest(b, 'cage').statuses[0].status = 1;
        assert.strictEqual(asked - before, sends(b) > was ? 0 : 1);
        if (orders(b)) kinds.order = true;
        if (applies(b).length) kinds.apply = true;
        if (triggers(b, 5)) kinds.pay = true;
        if (Object.keys(kinds).length === 3) break;
    }
    assert.deepStrictEqual(Object.keys(kinds).sort(), ['apply', 'order', 'pay']);
});
