'use strict';

// Orders in the Rarity Provision House for a quest step. The real modules run against
// a small game that answers like the client. It makes nothing by itself: a test ends a
// run with finish(), and lets the goods show up with arrive().

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');
var PS = require('../stubs/production');
var QC = require('../stubs/quest-chain');

var assert = t.assert;

var ID = 'WeddingInvitation';
var QUEST = 'BuffQuestWeddingInvitation';
var STEAK = 'ProductivityBuffLvl23';
var STEAK_ORDER = 'RarityProductivityBuffLvl23';
var BASKETS = 'ProductivityBuffLvl3';
// Made under the same name in both, and stored as units of a resource.
var SNACK = 'FillDeposit_Hunter3';
var BAIT = 'FillDeposit_Fishfood6';
// Of the resources tab, of an event page, for gems, and two orders with one text.
var GRANITE = 'RarityGranite';
var CARD = 'RarityEventCard';
var PEARL = 'RarityPearl';
var TWIN = 'ProductivityBuffLvl9';
// The quest's own item, on a tab steward uses.
var OWN = 'EffectBuffOwn';

var TYPE = 1;
var RARE = 5;
var ORDER = 91;
var MINUTE = 60000;

var TEXTS = {};
TEXTS[STEAK] = 'Grilled Steak';
TEXTS[STEAK_ORDER] = '<b>Grilled Steak</b>';
TEXTS[BASKETS] = 'Basket';
TEXTS.RarityBaskets = 'Basket';
TEXTS[TWIN] = 'Twin';
TEXTS.RarityTwin1 = 'Twin';
TEXTS.RarityTwin2 = 'Twin';

function timed(name, group, per, more) {
    var d = { name: name, group: group, yield: per, requiresQuest: '', costs: [{ name_string: 'Bread', amount: 10 }] };
    for (var k in more) d[k] = more[k];
    return d;
}

function questOf(steps) {
    return {
        key: 'w', name: QUEST, mode: 3, finished: false,
        triggers: steps.map(function (s, i) {
            return { triggerIdx: i, type: 45, condition: 0, name_string: '', amount: 0 };
        }),
        ends: steps.map(function (s, i) {
            return {
                triggerIdx: i, action_string: s[0], item_string: s[1], name_string: '', amount: 0, min: s[2],
                target_string: ''
            };
        }),
        statuses: steps.map(function () { return { status: 0, deltaStart: 0 }; })
    };
}

// The client merges what is stored, so one map of the stored state leaves the others.
function mergeState(S) {
    var write = S.kernel.settings.write;
    S.kernel.settings.write = function (id, value) {
        var all = id === S.modules.quests.STATE_NS && S.kernel.settings.read(id) || {};
        return write(id, Object.assign({}, all, value));
    };
}

// What the test host lacks once a harness is up, also after a reload.
function wire(b) {
    b.S = b.H.Steward;
    b.api = b.S.modules.quests;
    b.mod = b.H.module('quests');
    mergeState(b.S);
    b.S.kernel.queue.cancelByModule = function () { b.H.clearQueued(); return 0; };
}

// steps: [[action, item, amount]]. opts: star ({ item: n }), queue (entries of the
// Rarity Provision House), noRare (it is not on the island).
function boot(steps, opts) {
    opts = opts || {};
    var clock = { t: 1000000 };
    var yards = [];
    for (var i = 0; i < 40; i++) yards.push({ name: 'WoodcutterHut', grid: 100 + i, ui: 'workyard', state: 0 });
    var buffMap = {};
    [STEAK, BASKETS, TWIN].forEach(function (name) { buffMap[name] = { target: 'Workyard', group: '', type: 0 }; });
    var w = PS.world({
        enumNames: { 0: 'MilitaryUnit', 1: 'StandardBuff', 5: 'RareBuff' },
        queues: { 0: [], 1: [], 8: [], 5: opts.queue || [{ type: 'Manuscript', amount: 5, produced: 0 }] },
        star: Object.keys(opts.star || {}).map(function (k) { return { type: k, amount: opts.star[k] }; }),
        stock: { Bread: 100000, HardCurrency: 1000 },
        deposits: [],
        buffs: [{ name: BASKETS, group: '0', yield: 1, costs: [{ name_string: 'Bread', amount: 10 }] }],
        buffMap: buffMap, quests: [QUEST], labels: { BuffGroup0: 'Buffs', BuffGroup2: '<i>Deposits</i>' },
        timed: { 5: [
            timed('Manuscript', '3', 1), timed(STEAK_ORDER, '0', 1), timed('RarityBaskets', '0', 1),
            timed(SNACK, '2', 500), timed(BAIT, '2', 500), timed(GRANITE, '1', 1), timed(CARD, '66', 1),
            timed(PEARL, '0', 1, { costs: [{ name_string: 'HardCurrency', amount: 5 }] }),
            timed('RarityTwin1', '0', 1), timed('RarityTwin2', '2', 1), timed(OWN, '0', 1, { requiresQuest: QUEST })
        ] },
        buildings: [{ name: 'ProvisionHouse', grid: 11, type: 1 }].concat(
            opts.noRare ? [] : [{ name: 'ProvisionHouse2', grid: 12, type: 5 }], yards)
    });
    var H = harness.boot({ now: function () { return clock.t; }, host: { swmmo: w.swmmo } });
    A.install(H, { free: {}, units: A.unitCatalogue(['Swordsman'], ['Recruit']) });
    H.host.game.createResponder = function (ok, fault) { return { ok: ok, fault: fault }; };
    var sent = PS.install(H, w);
    H.host.game.gi.mCurrentPlayerZone.GetSpecialists_vector = function () { return []; };
    H.host.game.zone.GetBuildingFromGridPosition = function (grid) {
        return H.host.game.gi.mCurrentPlayerZone.mStreetDataMap.GetBuildings_vector()
            .filter(function (x) { return x.GetGrid() === grid; })[0] || null;
    };
    var map = H.host.game.def('global').map_BuffName_BuffDefinition;
    map[SNACK] = { GetResourceName_string: function () { return 'Meat'; } };
    map[BAIT] = { GetResourceName_string: function () { return 'Fish'; } };
    var loca = H.host.loca;
    var getText = loca.GetText;
    loca.GetText = function (cat, key) {
        return cat === 'RES' && TEXTS.hasOwnProperty(key) ? TEXTS[key] : getText.call(loca, cat, key);
    };
    var b = { H: H, w: w, sent: sent, clock: clock, quest: questOf(steps), mute: {} };
    H.host.game.quests = {
        GetQuestPool: function () { return { GetQuest_vector: function () { return b.quest ? [QC.live(b.quest)] : []; } }; }
    };
    wire(b);
    serve(b);
    var on = {};
    on[ID] = true;
    H.settings.write('quests', { enabled: true, quests: on, produce: true, apply: true });
    H.clearLogs();
    return b;
}

// ---- the game's side -------------------------------------------------------------

function entryOf(b, type, resource) {
    return b.w.star.filter(function (s) { return s.type === type && (s.resource || '') === (resource || ''); })[0] || null;
}

// Items in the star menu, as the client stores them: a refill as units of a resource.
function arrive(b, item, n) {
    var type = item.indexOf('FillDeposit_') === 0 ? 'FillDeposit' : item;
    var resource = type === item ? '' : (item === SNACK ? 'Meat' : 'Fish');
    var s = entryOf(b, type, resource);
    if (s) s.amount += n;
    else b.w.star.push({ type: type, resource: resource, amount: n });
}

// The count of an open step goes up.
function count(b, i, n) {
    if (!b.quest || b.quest.statuses[i].status === 1) return;
    var s = b.quest.statuses[i];
    s.deltaStart += n;
    if (s.deltaStart < b.quest.ends[i].min) return;
    s.status = 1;
    if (b.quest.statuses.every(function (x) { return x.status === 1; })) {
        b.quest.mode = 5;
        b.quest.finished = true;
    }
}

function serve(b) {
    var gi = b.H.host.game.gi;
    var act = gi.SendServerAction;
    gi.SendServerAction = function (id, p1, grid, p3, uid) {
        act.apply(this, arguments);
        var item = uid.toKeyString();
        if (item === 'FillDeposit:Meat') {
            entryOf(b, 'FillDeposit', 'Meat').amount -= p3;
            b.w.deposits[0].amount += p3;
            count(b, 0, p3);
            return;
        }
        arrive(b, item, -1);
        b.w.buildings.filter(function (x) { return x.grid === grid; })[0].buff = item;
        b.quest.ends.forEach(function (e, i) { if (e.action_string === 'buffapplied' && e.item_string === item) count(b, i, 1); });
    };
    var msgs = gi.mClientMessages;
    var send = msgs.SendMessagetoServer;
    msgs.SendMessagetoServer = function (id, zone, data) {
        send.apply(this, arguments);
        if (id === ORDER && !b.mute.order) {
            b.w.queues[data.productionType].push({ type: data.type_string, amount: data.amount, produced: 0 });
        }
        if (id !== ORDER && data && data.type === 1) b.quest = null;
    };
}

// Takes the entry of this order out of the queue; answers its runs.
function finish(b, order) {
    var q = b.w.queues[RARE];
    for (var i = 0; i < q.length; i++) {
        if (q[i].type === order) return q.splice(i, 1)[0].amount;
    }
    return 0;
}

// ---- driving and reading ----------------------------------------------------------

function plans(b, n, ms) {
    for (var i = 0; i < n; i++) {
        b.mod.plan();
        AC.drive(b.H, { max: 300 });
        b.clock.t += ms === undefined ? MINUTE : ms;
    }
}

function orders(b) {
    return b.sent.messages.filter(function (m) { return m.id === ORDER; })
        .map(function (m) { return m.data.productionType + ' ' + m.data.type_string + ' ' + m.data.amount; }).join();
}

function rare(order, n) { return RARE + ' ' + order + ' ' + n; }

function queue(b) { return b.w.queues[RARE].map(function (e) { return e.type + ' ' + e.amount; }).join(); }

function note(b) {
    var names = {};
    Object.keys(b.S.QuestWork).forEach(function (k) { names[b.S.QuestWork[k]] = k; });
    var row = b.api.status().rows.filter(function (r) { return r.id === ID; })[0];
    return row.steps.map(function (s) { return s.blocked || (s.work ? names[s.work.state] : '-'); }).join();
}

function warns(b) { return b.H.logs().filter(function (l) { return l.level === 'warn' && l.args.join(' ').indexOf('Rarity') >= 0; }); }

function change(b, on) {
    var s = JSON.parse(JSON.stringify(b.H.settings.read('quests')));
    s.quests[ID] = on;
    b.H.settings.write('quests', s);
    b.api.applySettings();
}

// The scripts are loaded again: only settings and game stay.
function reload(b) {
    var kept = JSON.parse(JSON.stringify(b.H.settings.store));
    b.H = harness.reload(b.H);
    Object.keys(kept).forEach(function (k) { b.H.settings.store[k] = kept[k]; });
    wire(b);
}

function using(amount, star, opts) {
    opts = opts || {};
    if (star) {
        opts.star = {};
        opts.star[STEAK] = star;
    }
    return boot([['buffapplied', STEAK, amount]], opts);
}

// ---- ordering ----------------------------------------------------------------------

t.test('one order goes behind the queue, and larger ones follow once it arrived under the buff name', function () {
    var b = using(25);
    plans(b, 1);
    var D = b.S.core.production.demand;
    assert.strictEqual(D.holds().length, 0);
    plans(b, 4);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1));
    assert.strictEqual(queue(b), 'Manuscript 5,' + STEAK_ORDER + ' 1');
    assert.strictEqual(note(b), 'Ordered');
    assert.strictEqual(D.holds().length, 0);
    finish(b, STEAK_ORDER);
    plans(b, 3);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1), 'on its way');
    arrive(b, STEAK, 1);
    var made = 1;
    for (var i = 0; i < 12 && b.quest; i++) {
        plans(b, 7, 1000);
        var n = finish(b, STEAK_ORDER);
        assert.ok(n <= 5);
        made += n;
        plans(b, 1);
        if (n) arrive(b, STEAK, n);
    }
    assert.strictEqual(made, 25);
    assert.strictEqual(b.sent.actions.length, 25);
    assert.strictEqual(entryOf(b, STEAK).amount, 0);
    assert.strictEqual(b.quest, null);
    assert.strictEqual(orders(b).split(',').slice(1).join(), [5, 5, 5, 5, 4].map(function (x) { return rare(STEAK_ORDER, x); }).join());
    assert.strictEqual(queue(b), 'Manuscript 5');
    assert.strictEqual(warns(b).length, 0);
});

t.test('an arrival is seen although the stock was used while the order ran', function () {
    var b = using(25, 3);
    // No free workyard, so the stock stands while the rest is ordered.
    b.w.buildings.forEach(function (x) { x.buff = 'Other'; });
    plans(b, 2);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1));
    b.w.buildings.slice(2, 4).forEach(function (x) { x.buff = null; });
    plans(b, 3);
    assert.strictEqual(entryOf(b, STEAK).amount, 1);
    finish(b, STEAK_ORDER);
    plans(b, 1);
    // Somebody else takes the last one, then the order arrives.
    entryOf(b, STEAK).amount = 0;
    plans(b, 1);
    arrive(b, STEAK, 1);
    plans(b, 2);
    assert.strictEqual(orders(b), [rare(STEAK_ORDER, 1), rare(STEAK_ORDER, 5)].join());
});

t.test('an order that never arrives stops the item, and off and on allows one more', function () {
    var b = using(25);
    plans(b, 2);
    finish(b, STEAK_ORDER);
    plans(b, 10);
    assert.strictEqual(note(b), 'Ordered');
    plans(b, 60);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1));
    assert.strictEqual(note(b), 'NotOrderable');
    assert.strictEqual(warns(b).length, 1);
    assert.ok(warns(b)[0].args.join(' ').indexOf(STEAK_ORDER) >= 0);
    change(b, false);
    change(b, true);
    plans(b, 3);
    assert.strictEqual(orders(b), [rare(STEAK_ORDER, 1), rare(STEAK_ORDER, 1)].join());
});

t.test('a late arrival brings no second order, and an unseen send is not repeated', function () {
    var b = using(25);
    plans(b, 2);
    finish(b, STEAK_ORDER);
    plans(b, 9);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1));
    arrive(b, STEAK, 1);
    plans(b, 2);
    assert.strictEqual(orders(b), [rare(STEAK_ORDER, 1), rare(STEAK_ORDER, 5)].join());

    b = using(25);
    b.mute.order = true;
    plans(b, 60);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1));
    assert.strictEqual(note(b), 'NotOrderable');
});

t.test('once an order arrived, a later one that is lost does not stop the item', function () {
    var b = using(25);
    plans(b, 2);
    finish(b, STEAK_ORDER);
    arrive(b, STEAK, 1);
    plans(b, 3);
    finish(b, STEAK_ORDER);
    plans(b, 14);
    assert.strictEqual(orders(b), [rare(STEAK_ORDER, 1), rare(STEAK_ORDER, 5), rare(STEAK_ORDER, 5)].join());
    assert.strictEqual(warns(b).length, 0);
});

// ---- reload --------------------------------------------------------------------------

t.test('a reload orders nothing twice and remembers what was proven', function () {
    var b = using(25);
    plans(b, 2);
    reload(b);
    plans(b, 3);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1), 'queued');
    finish(b, STEAK_ORDER);
    reload(b);
    plans(b, 5);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1), 'on its way');
    // It arrives while no script runs.
    arrive(b, STEAK, 1);
    reload(b);
    plans(b, 2);
    reload(b);
    plans(b, 2);
    assert.strictEqual(orders(b), [rare(STEAK_ORDER, 1), rare(STEAK_ORDER, 5)].join(), 'proven');
});

t.test('an order of the player is waited for', function () {
    var b = using(25, 0, { queue: [{ type: STEAK_ORDER, amount: 3, produced: 0 }] });
    plans(b, 2);
    finish(b, STEAK_ORDER);
    plans(b, 2);
    assert.strictEqual(orders(b), '');
    arrive(b, STEAK, 3);
    plans(b, 5);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 5));
});

t.test('without a stored note nothing is ordered, and what cannot be read changes nothing', function () {
    var b = using(25);
    b.S.kernel.settings.write = function (ns) { return ns !== 'questsState'; };
    plans(b, 2);
    assert.strictEqual(orders(b), '');

    b = using(25);
    plans(b, 2);
    finish(b, STEAK_ORDER);
    var star = b.w.star;
    b.w.star = null;
    plans(b, 30);
    b.w.star = star;
    plans(b, 2);
    assert.strictEqual(orders(b), rare(STEAK_ORDER, 1));
    assert.strictEqual(warns(b).length, 0);
});

// ---- steps that ask to make -------------------------------------------------------------

t.test('a refill arrives as units of its resource, and is made in runs of its yield', function () {
    [[SNACK, 'Meat'], [BAIT, 'Fish']].forEach(function (c) {
        var b = boot([['buffproduced', c[0], 1200]], { star: {} });
        plans(b, 3);
        assert.strictEqual(orders(b), rare(c[0], 1));
        finish(b, c[0]);
        plans(b, 2);
        arrive(b, c[0], 500);
        count(b, 0, 500);
        assert.strictEqual(entryOf(b, c[0]), null);
        assert.strictEqual(entryOf(b, 'FillDeposit', c[1]).amount, 500);
        plans(b, 3);
        assert.strictEqual(orders(b), [rare(c[0], 1), rare(c[0], 2)].join(), 'proven by the stack of the resource');
        finish(b, c[0]);
        arrive(b, c[0], 1000);
        // The step counts late.
        plans(b, 5);
        count(b, 0, 1000);
        plans(b, 5);
        assert.strictEqual(orders(b), [rare(c[0], 1), rare(c[0], 2)].join());
        assert.strictEqual(warns(b).length, 0);
        assert.strictEqual(b.quest, null);
    });
});

t.test('a refill made there for a step that uses one arrives, is used, and the next batch goes out', function () {
    var b = boot([['buffapplied', 'FillDeposit', 6000]]);
    b.quest.ends[0].type_string = 'Meat';
    b.w.deposits.push({ name: 'Meat', grid: 700, amount: 0 });
    plans(b, 3);
    assert.strictEqual(orders(b), rare(SNACK, 1));
    assert.strictEqual(b.api.rare.isOut(SNACK), true);
    finish(b, SNACK);
    plans(b, 2);
    arrive(b, SNACK, 500);
    plans(b, 5);
    assert.strictEqual(b.quest.statuses[0].deltaStart, 500);
    assert.strictEqual(b.sent.actions[0].p3, 500);
    assert.strictEqual(orders(b), [rare(SNACK, 1), rare(SNACK, 5)].join());
    assert.strictEqual(warns(b).length, 0);
});

t.test('the stack of another resource proves nothing, and a refill without a definition is not ordered', function () {
    var b = boot([['buffproduced', SNACK, 500]]);
    plans(b, 2);
    finish(b, SNACK);
    arrive(b, BAIT, 500);
    plans(b, 14);
    assert.strictEqual(orders(b), rare(SNACK, 1));
    assert.strictEqual(warns(b).length, 1);

    b = boot([['buffproduced', SNACK, 500]]);
    delete b.H.host.game.def('global').map_BuffName_BuffDefinition[SNACK];
    plans(b, 5);
    assert.strictEqual(orders(b), '');
});

t.test('what the step never counts is made once', function () {
    var b = boot([['buffproduced', SNACK, 1200]]);
    plans(b, 2);
    finish(b, SNACK);
    arrive(b, SNACK, 500);
    plans(b, 60);
    assert.strictEqual(orders(b), rare(SNACK, 1));
    assert.strictEqual(note(b), 'NotOrderable');
    assert.strictEqual(warns(b).length, 1);
});

// ---- what is not ordered there ------------------------------------------------------------

t.test('the Provision House comes first, and only the two tabs, no gems and no shared text', function () {
    var b = boot([['buffproduced', BASKETS, 3]]);
    plans(b, 2);
    assert.strictEqual(orders(b), TYPE + ' ' + BASKETS + ' 3');
    [[GRANITE, 'Waiting'], [CARD, 'Waiting'], [PEARL, 'NotOrderable'], [TWIN, 'NotOrderable']].forEach(function (c) {
        b = boot([['buffproduced', c[0], 3]]);
        plans(b, 3);
        assert.strictEqual(orders(b), '', c[0]);
        assert.strictEqual(note(b), c[1], c[0]);
    });
    b = boot([['buffapplied', TWIN, 3]]);
    plans(b, 3);
    assert.strictEqual(orders(b), '');
    assert.strictEqual(note(b), 'NotOrderable');
    b = boot([['buffproduced', OWN, 3]]);
    plans(b, 3);
    assert.strictEqual(orders(b), '', 'an own item');
    b = using(3, 0, { noRare: true });
    plans(b, 3);
    assert.strictEqual(orders(b), '');
    assert.strictEqual(note(b), 'NotOrderable');
    assert.strictEqual(b.api.makePagesText(b.api.rare.PAGES), 'Buffs and Deposits');
});

t.test('the automatic queue of the building goes on while the quest still needs more', function () {
    var b = using(25);
    var prod = b.H.module('production');
    var action = b.S.kernel.queue.action;
    var run = null;
    b.S.kernel.queue.action = function (name, fn) { if (name === 'production.order') run = fn; };
    prod.boot();
    b.S.kernel.queue.action = action;
    b.H.settings.write('production', {
        enabled: true, actionDelay: 0, ordersPerPass: 2, buffsPerPass: 2, standing: true, buffs: false, bookComplete: false,
        settingsVersion: 2, buildings: { ProvisionHouse2: { item: 'Manuscript', items: 5, buff: '', enabled: true } }
    });
    function tick() {
        b.H.clearQueued();
        prod.plan({ zone: { isHome: true } });
        var all = b.H.queued().filter(function (q) { return q.name === 'production.order'; });
        b.H.clearQueued();
        all.forEach(function (q) { run(q.params); AC.drive(b.H); });
        plans(b, 1);
    }
    tick();
    assert.strictEqual(queue(b), 'Manuscript 5,' + STEAK_ORDER + ' 1');
    // Everything is done, the steak still on its way: the building is free for the row.
    finish(b, 'Manuscript');
    finish(b, STEAK_ORDER);
    tick();
    assert.strictEqual(queue(b), 'Manuscript 5');
    arrive(b, STEAK, 1);
    tick();
    tick();
    assert.strictEqual(queue(b), 'Manuscript 5,' + STEAK_ORDER + ' 5');
});

t.test('the def asks the note again, and a send that made no host call takes it back', function () {
    var b = using(25);
    var R = b.api.rare;
    var maker = R.makerOf(STEAK);
    var first = R.orderDef({ id: ID }, STEAK, maker, 1);
    var second = R.orderDef({ id: ID }, STEAK, maker, 1);
    b.mute.order = true;
    assert.strictEqual(first.precheck(), null);
    var before = b.api.storedState('rare')[STEAK];
    assert.strictEqual(before, undefined);
    first.send(first.baseline());
    assert.strictEqual(b.api.storedState('rare')[STEAK].out, true);
    assert.strictEqual(second.precheck(), 'an earlier order is on its way');
    R.lose(STEAK, 'test');
    assert.strictEqual(second.precheck(), 'an earlier order did not count or arrive');

    b = using(25);
    var orderIn = b.S.core.production.orderIn;
    b.S.core.production.orderIn = function () {
        var def = orderIn.apply(this, arguments);
        def.send = function () { return b.S.core.actions.NOT_SENT; };
        return def;
    };
    plans(b, 1);
    assert.strictEqual(b.api.storedState('rare')[STEAK].out, false);
});
