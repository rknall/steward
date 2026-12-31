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
var HUNTER = 'FillDeposit_Hunter';
var FISHFOOD = 'FillDeposit_Fishfood';
var BASKETS = 'ProductivityBuffLvl3';
var SANDWICH = 'ProductivityBuffLvl2';
var STEAK = 'ProductivityBuffLvl23';
var GRANITE = 'AddResource_ConvertMarbleToGranite';
// Items of an adventure page, of an event page and of another building.
var DYNAMITE = 'BattleBuffHurt_BuffAd_SmallDynamite';
var CARD = 'ProductivityBuff_ChristmasCard';
var PIKE = 'AddResource_Combat3WeaponPike';
// Only the Rarity Provision House makes it, on a page of the same number as refills.
var SNACK = 'FillDeposit_Hunter3';

// The Provision House, and the Rarity Provision House whose list holds the items.
var TYPE = 1;
var RARE = 5;
// Where boot({ split: true }) makes the cage instead, by its buff group.
var CAGE_TYPE = 6;
var MAYOR = 300;
var ORDER = 91;
var TRIGGER = 100;

// A running quest whose steps are [action, item, amount]; the action 'pay' is a
// payment trigger, 'have' and 'train' are the triggers that ask for units, 'sell'
// asks to sell goods, 'friend' to buff a friend, every other one is an end condition,
// which has its count in min, or in amount for a list of items to make. 'use' asks to
// apply a buff without an end condition, 'refill' to refill deposits of the type item
// names. A fourth entry is the text of the buildings, a fifth that of the deposit.
var TRIGGERS = { use: [8, 16], pay: [18, 0], have: [7, 3], train: [7, 15], other: [7, 4], sell: [2, 18], friend: [16, 14], refill: [32, 14] };

function questOf(key, name, steps) {
    return {
        key: key, name: name, mode: 3, finished: false,
        triggers: steps.map(function (s, i) {
            var own = TRIGGERS[s[0]];
            return own ? { triggerIdx: i, type: own[0], condition: own[1], name_string: s[1], amount: s[2] } :
                { triggerIdx: i, type: 45, condition: 0, name_string: '', amount: 0 };
        }),
        ends: steps.map(function (s, i) {
            return {
                triggerIdx: i, action_string: s[0], item_string: s[1], name_string: '',
                amount: s[0] === 'produceditemlist' ? s[2] : 0, min: s[0] === 'produceditemlist' ? 0 : s[2] || 1,
                target_string: s[3] || '', type_string: s[4]
            };
        }).filter(function (e) { return !TRIGGERS[e.action_string]; }),
        statuses: steps.map(function () { return { status: 0, deltaStart: 0 }; })
    };
}

// A workyard that produces, with these fields changed.
function yard(name, grid, more) {
    var b = { name: name, grid: grid, ui: 'workyard', state: 0 };
    for (var k in more) b[k] = more[k];
    return b;
}

// opts: on, quests, star ({ item: n }), stock ({ resource: n }), free (units),
// queue (entries of the item queue), split (the cage has a queue of its own).
// The Rarity Provision House always works on an order. Also
// settings (extra keys), held (units a general holds), barracks (entries), items
// (more quest items, { name, group, quest, target }), buildings (more of them, as yard
// gives), deposits ({ name, grid, amount, max }).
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
    var own = [cake, cage].concat((opts.items || []).map(function (d) {
        return {
            name: d.name, group: d.group, yield: 1, costs: [{ name_string: 'Titanium', amount: 10 }], requiresQuest: d.quest
        };
    }));
    var w = PS.world({
        enumNames: { 0: 'MilitaryUnit', 1: 'StandardBuff', 5: 'RareBuff', 6: 'CombatThreeWeapons' },
        queues: { 0: opts.barracks || [], 8: [], 1: opts.queue || [], 5: [{ type: 'Manuscript', amount: 5, produced: 0 }], 6: [] },
        star: Object.keys(opts.star || {}).map(function (k) { return stackOf(k, opts.star[k]); }),
        deposits: opts.deposits,
        stock: opts.stock || { Titanium: 1000, Bread: 10000, Water: 10000, Coin: 1000 },
        buffMap: {
            EffectBuffWeddingCake: { target: 'Mayorhouse', group: '', type: 2 },
            EffectBuffPandaCage: { target: 'Mayorhouse', group: '', type: 2 },
            Basket: { target: 'Farm', group: '', type: 0 },
            ProductivityBuffLvl2: { target: 'Workyard', group: '', type: 0 },
            ProductivityBuffLvl3: { target: 'Workyard', group: '', type: 0 },
            ProductivityBuffLvl23: { target: 'Workyard,Residence', group: '', type: 0 },
            ProductivityBuff_ChristmasCard: { target: 'Workyard', group: '', type: 0 },
            FillDeposit: { target: '', group: '', resource: '' },
            FillDeposit_Hunter: { target: '', group: '', resource: 'Meat' },
            FillDeposit_Hunter3: { target: '', group: '', resource: 'Meat' },
            FillDeposit_Fishfood: { target: '', group: '', resource: 'Fish' }
        },
        timed: { 5: [
            { name: 'Manuscript', yield: 1, costs: [], requiresQuest: '' },
            { name: SNACK, group: '2', yield: 1, costs: [], requiresQuest: '' }
        ].concat(own) },
        buildings: [
            { name: 'ProvisionHouse', grid: 11, type: 1 }, { name: 'ProvisionHouse2', grid: 12, type: 5 }, { name: 'Mayorhouse', grid: MAYOR }, yard('Farm', 20),
            { name: 'WeaponSmith', grid: 13, type: 6 }
        ].concat(opts.buildings || [])
    });
    (opts.items || []).forEach(function (d) { w.buffMap[d.name] = { target: d.target, group: '', type: 2 }; });
    var H = harness.boot({ now: function () { return clock.t; }, host: { swmmo: w.swmmo } });
    var army = { free: opts.free || {}, held: opts.held || {} };
    var general = A.fighter({ uid: 'g1', army: army.held });
    var units = A.unitCatalogue(['Swordsman'], ['Recruit', 'ExpeditionPikeman']);
    units.GetAllUnit().forEach(function (u) {
        u.GetCosts_vector = function () {
            return [{ name_string: 'Population', amount: 1 }, { name_string: 'Beer', amount: 5 }].concat(army.extra || []);
        };
    });
    A.install(H, { free: {}, units: units });
    H.host.game.zone.GetArmy = function () { return army.free && A.armyOf(army.free); };
    H.host.game.createResponder = function (ok, fault) { return { ok: ok, fault: fault }; };
    var sent = PS.install(H, w);
    H.host.game.gi.mCurrentPlayerZone.GetSpecialists_vector = function () { return [general]; };
    sent.registerDef('MilitarySystem::cMilitaryUnitDescription', { GetAllUnitDescriptions: function () {
        return units.GetAllUnit().filter(function (u) { return u.GetType() !== 'ExpeditionPikeman'; }).map(function (u) {
            return { GetIsElite: u.GetIsElite, GetProductionName_string: u.GetType };
        });
    } });
    H.host.game.zone.GetBuildingFromGridPosition = function (grid) {
        return H.host.game.gi.mCurrentPlayerZone.mStreetDataMap.GetBuildings_vector()
            .filter(function (x) { return x.GetGrid() === grid; })[0] || null;
    };
    var b = {
        H: H, S: H.Steward, mod: H.module('quests'), api: H.Steward.modules.quests, w: w, sent: sent, clock: clock,
        quests: opts.quests || [], mute: {}, results: [], cage: cage, army: army,
        ordinary: [[HUNTER, '2', 100], [FISHFOOD, '2', 100], [BASKETS, '0', 1], [SANDWICH, '0', 1],
            [GRANITE, '1', 50], [DYNAMITE, '12', 1], [CARD, '66', 1], [PIKE, '5', 1]].map(function (d) {
            return { name: d[0], group: d[1], yield: d[2], costs: [{ name_string: 'Bread', amount: 10 }] };
        })
    };
    // A quest item can be made while its main quest is unread or running.
    Object.defineProperty(w, 'quests', { get: function () {
        return b.quests.filter(function (q) { return q.mode === 2 || q.mode === 3; }).map(function (q) { return q.name; });
    } });
    // The game lists a quest's item as produceable only while that quest runs,
    // unless a test sets listAll.
    Object.defineProperty(w, 'buffs', { get: function () {
        return [{ name: 'Basket', group: '3', yield: 1, costs: [] }].concat(b.ordinary, own.filter(function (d) {
            return b.listAll === true || w.quests.indexOf(d.requiresQuest) >= 0;
        }));
    } });
    H.host.game.quests = {
        GetQuestPool: function () { return { GetQuest_vector: function () { return b.quests.map(QC.live); } }; },
        // What a unit trigger still misses, as the game tells it.
        GetRemainingValuesForQuestTrigger: function (player, q, idx) {
            var tr = q.mQuestDefinition.questTriggers_vector[idx];
            return b.missing !== undefined ? b.missing : tr.amount - ownUnits(b, tr.name_string);
        }
    };
    serve(b);
    mergeState(b.S);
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

// The star-menu entry of an item: a refill is kept as units of its deposit.
function stackOf(item, n) {
    var resource = { FillDeposit_Hunter: 'Meat', FillDeposit_Hunter3: 'Meat', FillDeposit_Fishfood: 'Fish' }[item];
    return resource ? { type: 'FillDeposit', resource: resource, amount: n } : { type: item, amount: n };
}

function starOf(b, item) {
    var want = stackOf(item, 0);
    return b.w.star.filter(function (s) { return s.type === want.type && s.resource === want.resource; })[0] || null;
}

function put(b, item, n) {
    var s = starOf(b, item);
    if (s) s.amount += n;
    else b.w.star.push(stackOf(item, n));
}

function at(b, grid) {
    return b.w.buildings.filter(function (x) { return x.grid === grid; })[0] || null;
}

function quest(b, key) {
    return b.quests.filter(function (q) { return q.key === key; })[0] || null;
}

function ownUnits(b, unit) {
    return ((b.army.free || {})[unit] || 0) + (b.army.held[unit] || 0);
}

// The barracks finish everything queued: the units are free, and with count the
// steps that ask to train them have counted them.
function trained(b, count) {
    b.w.queues[0].splice(0).forEach(function (e) {
        b.army.free[e.type] = (b.army.free[e.type] || 0) + e.amount;
        b.quests.forEach(function (q) {
            q.triggers.forEach(function (tr, i) {
                if (count && tr.type === 7 && tr.condition === 15 && tr.name_string === e.type) q.statuses[i].deltaStart += e.amount;
            });
        });
    });
}

function actionOf(q, i) {
    if (q.triggers[i].type === TRIGGERS.refill[0]) return 'refill';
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

// Counts refill units on the first open step that asks for them, in either form.
function countRefill(b, resource, n) {
    b.quests.some(function (q) {
        return q.statuses.some(function (s, i) {
            var end = q.ends.filter(function (x) { return x.triggerIdx === i; })[0];
            var old = actionOf(q, i) === 'refill';
            if (s.status === 1 || (old ? q.triggers[i].name_string : end && end.type_string) !== resource) return false;
            s.deltaStart += n;
            if (s.deltaStart >= (old ? q.triggers[i].amount : end.min)) close(q, i);
            return true;
        });
    });
}

function refillSent(b, resource, grid, n) {
    if (b.mute.apply) return;
    b.w.star.filter(function (s) { return s.resource === resource; })[0].amount -= n;
    b.w.deposits.filter(function (d) { return d.grid === grid; })[0].amount += n;
    if (!b.mute.count) countRefill(b, resource, n);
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
        var goods = q.triggers[i].name_string in b.army.free ? b.army.free : b.w.stock;
        goods[q.triggers[i].name_string] -= q.triggers[i].amount;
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
        if (item.indexOf('FillDeposit:') === 0) {
            refillSent(b, item.split(':')[1], grid, p3);
            return;
        }
        if (b.mute.apply) return;
        put(b, item, -1);
        if (b.w.buffMap[item].type === 0) at(b, grid).buff = item;
        if (!b.mute.count) countUse(b, item);
    };
    var msgs = gi.mClientMessages;
    var send = msgs.SendMessagetoServer;
    msgs.SendMessagetoServer = function (id, zone, data) {
        send.apply(this, arguments);
        if (id === ORDER && !b.mute.order) {
            for (var i = 0; i < data.stacks; i++) {
                b.w.queues[data.productionType].push({ type: data.type_string, amount: data.amount, produced: 0 });
            }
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

// The client merges what is stored, so one map of the stored state leaves the others.
function mergeState(S) {
    var write = S.kernel.settings.write;
    S.kernel.settings.write = function (id, value) {
        var all = id === S.modules.quests.STATE_NS && S.kernel.settings.read(id) || {};
        return write(id, Object.assign({}, all, value));
    };
}

// The scripts are loaded again: only settings and game stay.
function reload(b) {
    var kept = JSON.parse(JSON.stringify(b.H.settings.store));
    b.H = harness.reload(b.H);
    Object.keys(kept).forEach(function (k) { b.H.settings.store[k] = kept[k]; });
    b.S = b.H.Steward;
    b.mod = b.H.module('quests');
    b.api = b.S.modules.quests;
    mergeState(b.S);
    b.S.kernel.queue.cancelByModule = function () { b.H.clearQueued(); return 0; };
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

t.test('a quest\'s own item never goes to the Rarity Provision House', function () {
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
    var b = plain(steps, { stock: { Beer: 3000 }, free: { Recruit: 199 }, settings: { produce: false } });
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

t.test('a normal buff of another page is waited for and never ordered, and is used when a step asks for that', function () {
    var b = plain([['buffproduced', 'Basket']]);
    b.quests[0].ends[0].min = 25;
    plans(b, 2);
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Waiting');
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
    b = plain([['buffapplied', 'Basket']], { star: { Basket: 50 } });
    plans(b, 2);
    assert.strictEqual(applies(b).map(function (a) { return a.p2; }).join(), '20');
    assert.strictEqual(orders(b) + ledger(b).needs, '');
});

// ---- letter quests ---------------------------------------------------------------

// Quest id -> its items as [name, buff group, target], as the game defines them. The
// last item is made up: another kind of name and another building.
var LETTER_ITEMS = {
    SharpClaw:    [['EffectBuffArmoredCage', '36', 'Mayorhouse']],
    StrangeIdols: [['EffectBuffRustBGone', '35', 'Mayorhouse']],
    Annoholics:   [['EffectBuffLiveStage', '33', 'Mayorhouse'], ['EffectBuffLute', '33', 'Mayorhouse'],
        ['EffectBuffFlute', '33', 'Mayorhouse'], ['EffectBuffDrum', '33', 'Mayorhouse']],
    SilkCat:      [['EffectBuffTentDecoration', '44', 'Mayorhouse'], ['EffectBuffCatChow', '44', 'Mayorhouse'],
        ['EffectBuffScratchingPost', '44', 'Mayorhouse']],
    Vigilante:    [['EffectBuffFakeCoins', '38', 'Mayorhouse'], ['EffectBuffFlimsyProp', '38', 'Mayorhouse'],
        ['MadeUpItem', '38', 'Farm']]
};

// The letter quest running with one part that has these steps.
function letter(id, steps, opts) {
    opts = opts || {};
    var name = 'BuffQuest' + id + 'Main';
    opts.on = [id];
    opts.items = LETTER_ITEMS[id].map(function (d) {
        return { name: d[0], group: d[1], quest: name, target: d[2] };
    });
    opts.quests = [questOf('main', name, [['questcomplete', name + '_Sub1']]), questOf('part', name + '_Sub1', steps)];
    return boot(opts);
}

// The Provision House finishes everything queued.
function made(b) {
    b.w.queues[TYPE].splice(0).forEach(function (e) { put(b, e.type, e.amount); });
}

t.test('every item of a letter quest is made in the Provision House and used once on its building', function () {
    Object.keys(LETTER_ITEMS).forEach(function (id) {
        var items = LETTER_ITEMS[id];
        var b = letter(id, items.map(function (d) { return ['buffapplied', d[0]]; }));
        plans(b, items.length + 1, 1000);
        assert.strictEqual(orderSends(b), items.map(function (d) { return '1: 1x1 ' + d[0]; }).sort().join(', '), id);
        assert.strictEqual(applies(b).length, 0, id);
        made(b);
        plans(b, items.length + 4, b.api.SETTLE_MS);
        assert.strictEqual(applies(b).map(function (a) { return a.data.toKeyString() + ' ' + a.p2; }).join(),
            items.map(function (d) { return d[0] + ' ' + (d[2] === 'Farm' ? 20 : MAYOR); }).join(), id);
        assert.strictEqual(orders(b).split(',').length, items.length, id);
        assert.strictEqual(b.w.queues[RARE].length, 1, id);
        assert.strictEqual(triggers(b, 1), 'part,main', id);
    });
});

t.test('a step to sell goods or to buff a friend stays with the player and holds up no other step', function () {
    var b = letter('StrangeIdols', [
        ['sell', 'Corn', 1000], ['friend', '', 15], ['have', 'Recruit', 5], ['resourceproduced', 'Stone', 200],
        ['buffapplied', 'EffectBuffRustBGone']
    ], { free: { Recruit: 0 }, stock: { Titanium: 1000, Beer: 1000, Corn: 5000, Population: 100 } });
    plans(b, 4, 1000);
    made(b);
    trained(b);
    plans(b, 4, 1000);
    assert.strictEqual(orders(b).split(',').sort().join(), 'EffectBuffRustBGone 1,Recruit 5');
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(sends(b), 3);
    assert.strictEqual(b.w.stock.Corn, 5000);
    assert.strictEqual(notes(b, 'StrangeIdols'),
        'GoodsSold: Not supported yet; FriendBuffed: Not supported yet; UnitOwned: Waiting; ResourceProduced: Waiting');
    assert.strictEqual(row(b, 'StrangeIdols').state, b.S.QuestState.Running);
    close(quest(b, 'part'), 2);
    close(quest(b, 'part'), 3);
    plans(b, 2, 1000);
    assert.strictEqual(row(b, 'StrangeIdols').state, b.S.QuestState.Blocked);
    assert.strictEqual(sends(b), 3);
    // The player sells and helps the friend.
    close(quest(b, 'part'), 0);
    close(quest(b, 'part'), 1);
    plans(b, 3, b.api.SETTLE_MS);
    assert.strictEqual(triggers(b, 1), 'part,main');
});

// ---- ordinary buffs a step asks to make ------------------------------------------

// Wedding with one step that asks to make this much of a buff, of which done
// was counted.
function making(item, amount, done, opts) {
    var b = plain([['buffproduced', item, amount]], opts);
    b.quests[0].statuses[0].deltaStart = done || 0;
    return b;
}

// Runs of an item in the queue of the Provision House.
function runs(b, item) {
    return b.w.queues[TYPE].reduce(function (n, e) { return n + (e.type === item ? e.amount : 0); }, 0);
}

function orderSends(b) {
    return b.sent.messages.filter(function (m) { return m.id === ORDER; }).map(function (m) {
        return m.data.productionType + ': ' + m.data.stacks + 'x' + m.data.amount + ' ' + m.data.type_string;
    }).join(', ');
}

t.test('a refill step is made in the Provision House, in runs of what one yields', function () {
    [[HUNTER, 16000, 0, 160, '1: 6x25 X, 1: 1x10 X'],
     [HUNTER, 16000, 4000, 120, '1: 4x25 X, 1: 1x20 X'],
     [HUNTER, 16000, 15950, 1, '1: 1x1 X'],
     [FISHFOOD, 200, 0, 2, '1: 1x2 X']].forEach(function (c) {
        // The star menu holds plenty, which does not count for a step that makes.
        var star = {};
        star[c[0]] = 50000;
        var b = making(c[0], c[1], c[2], { star: star, queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
        plans(b, 4, 60000);
        assert.strictEqual(orderSends(b), c[4].replace(/X/g, c[0]));
        assert.strictEqual(runs(b, c[0]), c[3]);
        assert.strictEqual(b.w.queues[TYPE][0].type, 'Basket');
        assert.strictEqual(b.w.queues[RARE].length, 1);
        assert.strictEqual(ledger(b).holds, '1');
        assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered');
        assert.strictEqual(applies(b).length, 0);
    });
});

t.test('refills already queued are not ordered again, only what is missing', function () {
    var b = making(HUNTER, 16000, 0, { queue: [{ type: HUNTER, amount: 25, produced: 0 }] });
    plans(b, 3, 60000);
    assert.strictEqual(runs(b, HUNTER), 160);
    assert.strictEqual(orderSends(b), '1: 5x25 ' + HUNTER + ', 1: 1x10 ' + HUNTER);
});

t.test('refills between queue, star menu and count are on their way, each step of it', function () {
    var b = making(HUNTER, 5000);
    var step = b.quests[0].statuses[0];
    plans(b, 2, 30000);
    assert.strictEqual(runs(b, HUNTER), 50);
    // The first batch left the queue, then shows in the star menu, then counts.
    b.w.queues[TYPE].shift();
    plans(b, 3, 30000);
    put(b, HUNTER, 2500);
    plans(b, 10, 30000);
    step.deltaStart = 2500;
    plans(b, 2, 30000);
    // The last one too.
    b.w.queues[TYPE] = [];
    put(b, HUNTER, 2500);
    plans(b, 10, 30000);
    assert.strictEqual(orders(b), HUNTER + ' 25');
    step.deltaStart = 5000;
    close(b.quests[0], 0);
    plans(b, 2, 30000);
    assert.strictEqual(orders(b), HUNTER + ' 25');
});

t.test('a batch that is never counted is made again after ten minutes', function () {
    var b = making(FISHFOOD, 200);
    plans(b, 2, 60000);
    b.w.queues[TYPE] = [];
    put(b, FISHFOOD, 200);
    plans(b, 8, 60000);
    assert.strictEqual(orders(b), FISHFOOD + ' 2');
    plans(b, 3, 60000);
    assert.strictEqual(orders(b), FISHFOOD + ' 2,' + FISHFOOD + ' 2');
});

t.test('a step that counts items instead of deposit units gets too few refills, not too many', function () {
    var b = making(HUNTER, 300);
    plans(b, 2, 60000);
    b.w.queues[TYPE] = [];
    put(b, HUNTER, 300);
    b.quests[0].statuses[0].deltaStart = 3;
    plans(b, 12, 60000);
    assert.strictEqual(orders(b), HUNTER + ' 3,' + HUNTER + ' 3');
});

t.test('without a readable yield no refill is ordered, and it is tried again', function () {
    [undefined, 0, NaN].forEach(function (bad) {
        var b = making(HUNTER, 16000);
        b.ordinary[0].yield = bad;
        plans(b, 3, 60000);
        assert.strictEqual(orders(b), '');
        b.ordinary[0].yield = 100;
        plan(b);
        assert.strictEqual(runs(b, HUNTER), 160);
    });
});

t.test('refills short of a resource for all of them are not ordered and do not hold the queue', function () {
    var b = making(HUNTER, 16000, 0, { stock: { Bread: 1599 } });
    plan(b);
    assert.strictEqual(orders(b) + ledger(b).holds, '');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Short Bread');
    b.w.stock.Bread = 1600;
    plan(b);
    assert.strictEqual(runs(b, HUNTER), 160);
});

// A basket step of 25 in a game whose star menu holds 1911 of them.
function baskets(queue) {
    return making(BASKETS, 25, 0, { star: { ProductivityBuffLvl3: 1911 }, queue: queue });
}

t.test('a basket step orders what it misses, one run for each, however many there are', function () {
    var b = baskets();
    plans(b, 4, 60000);
    assert.strictEqual(orderSends(b), '1: 1x25 ' + BASKETS);
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered');
    assert.strictEqual(applies(b).length, 0);

    b = making(BASKETS, 25, 10, { star: { ProductivityBuffLvl3: 1911 } });
    plans(b, 4, 60000);
    assert.strictEqual(orderSends(b), '1: 1x15 ' + BASKETS);
});

t.test('baskets go behind every refill that is queued, and show as ordered', function () {
    var b = plain([['buffproduced', HUNTER, 16000], ['buffproduced', BASKETS, 25]]);
    b.quests[0].statuses[0].status = 1;
    b.w.queues[TYPE] = [25, 25, 25, 25, 25, 25, 10].map(function (n, i) {
        return { type: HUNTER, amount: n, produced: i ? 0 : 8 };
    });
    plans(b, 4, 60000);
    assert.strictEqual(orderSends(b), '1: 1x25 ' + BASKETS);
    assert.strictEqual(b.w.queues[TYPE].length, 8);
    assert.strictEqual(b.w.queues[TYPE][7].type, BASKETS);
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered');
});

t.test('refills and baskets asked for at once are each ordered once', function () {
    var b = plain([['buffproduced', HUNTER, 16000], ['buffproduced', BASKETS, 25]]);
    plans(b, 6, 60000);
    assert.strictEqual(runs(b, HUNTER) + ' ' + runs(b, BASKETS), '160 25');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered; BuffProduced: Ordered');
});

t.test('baskets used or got elsewhere meanwhile lead to no second order', function () {
    // What the star menu gains or loses while the order is queued and after it left.
    [-300, -7, 7, 300].forEach(function (n) {
        var b = baskets();
        plans(b, 2, 30000);
        put(b, BASKETS, n);
        plans(b, 3, 30000);
        b.w.queues[TYPE] = [];
        plans(b, 3, 30000);
        put(b, BASKETS, n);
        plans(b, 3, 30000);
        put(b, BASKETS, 25);
        plans(b, 6, 30000);
        assert.strictEqual(orders(b), BASKETS + ' 25', 'change ' + n);
        close(b.quests[0], 0);
        plans(b, 25, 30000);
        assert.strictEqual(orders(b), BASKETS + ' 25', 'change ' + n);
    });
});

t.test('baskets the automatic row has queued count once, and only the rest is ordered', function () {
    [[10, BASKETS + ' 15'], [25, ''], [40, '']].forEach(function (c) {
        var b = baskets([{ type: BASKETS, amount: c[0], produced: 0 }]);
        plans(b, 3, 60000);
        assert.strictEqual(orders(b), c[1], 'queued ' + c[0]);
        assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered');
        // The batch of the row is done and counted.
        b.w.queues[TYPE].shift();
        put(b, BASKETS, c[0]);
        b.quests[0].statuses[0].deltaStart = Math.min(24, c[0]);
        plans(b, 5, 60000);
        assert.strictEqual(orders(b), c[1], 'queued ' + c[0]);
    });
});

t.test('a batch the automatic row orders before the step counts leads to no second order', function () {
    var b = baskets();
    plans(b, 2, 60000);
    b.w.queues[TYPE] = [];
    plan(b);
    // Nothing is queued or missing, so the row may order again.
    assert.strictEqual(ledger(b).holds, '');
    b.w.queues[TYPE] = [{ type: BASKETS, amount: 10, produced: 0 }];
    plans(b, 3, 60000);
    put(b, BASKETS, 25);
    plans(b, 20, 60000);
    assert.strictEqual(orders(b), BASKETS + ' 25');
    close(b.quests[0], 0);
    plans(b, 15, 60000);
    assert.strictEqual(orders(b), BASKETS + ' 25');
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
});

t.test('the automatic row for baskets waits while the order for the step stands', function () {
    var b = baskets();
    var demand = b.S.core.production.demand;
    // A row's own need, less urgent, must neither pay for nor stop the step's order.
    demand.put('production', 'ProvisionHouse', {
        label: 'row', type: TYPE, item: BASKETS, items: 10, basis: b.S.DemandBasis.Queue, priority: b.S.ProductionPriority.Standing
    });
    plans(b, 3, 30000);
    assert.strictEqual(orders(b), BASKETS + ' 25');
    assert.strictEqual(demand.isHeld(b.S.ProductionKind.Buffs, BASKETS, 'production', TYPE) !== null, true);
});

t.test('one item of each of the three tabs is made, in runs of what one yields', function () {
    [[SANDWICH, 10, '1: 1x10 X'], [GRANITE, 120, '1: 1x3 X'], [FISHFOOD, 200, '1: 1x2 X']].forEach(function (c) {
        var b = making(c[0], c[1]);
        plans(b, 4, 60000);
        assert.strictEqual(orderSends(b), c[2].replace(/X/g, c[0]));
        assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered');
        assert.strictEqual(applies(b).length, 0);
    });
});

t.test('a step that counts items of the resources tab gets too few, not too many', function () {
    var b = making(GRANITE, 5);
    plans(b, 2, 60000);
    assert.strictEqual(orders(b), GRANITE + ' 1');
    b.w.queues[TYPE] = [];
    // The star menu shows a resource item in a way that is not known.
    b.quests[0].statuses[0].deltaStart = 1;
    plans(b, 5, 60000);
    assert.strictEqual(orders(b), GRANITE + ' 1');
    plans(b, 8, 60000);
    assert.strictEqual(orders(b), GRANITE + ' 1,' + GRANITE + ' 1');
});

// Makes the list of the Provision House unreadable, or readable again.
function hideList(b, hidden) {
    var defs = b.H.host.game.def('BuffSystem::cBuff');
    if (!b.readList) b.readList = defs.GetProduceableBuffDefinitions;
    defs.GetProduceableBuffDefinitions = hidden ? function () { return null; } : b.readList;
}

t.test('while the list or the page of the item is unreadable nothing is ordered, then it is', function () {
    [[function (b) { hideList(b, true); }, function (b) { hideList(b, false); }],
     [function (b) { b.list = b.ordinary; b.ordinary = [null]; }, function (b) { b.ordinary = b.list; }],
     [function (b) { b.ordinary[3].group = undefined; }, function (b) { b.ordinary[3].group = '0'; }]
    ].forEach(function (c, i) {
        var b = making(SANDWICH, 25);
        c[0](b);
        plans(b, 2, 1000);
        assert.strictEqual(sends(b), 0, 'case ' + i);
        assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Quest item unreadable', 'case ' + i);
        c[1](b);
        plan(b);
        assert.strictEqual(orders(b), SANDWICH + ' 25', 'case ' + i);
        // A list that is lost while the order stands: hold and need stay, and what
        // left the queue and reached the star menu meanwhile is not ordered again.
        plan(b);
        var before = ledger(b);
        assert.strictEqual(before.holds, '1', 'case ' + i);
        c[0](b);
        plans(b, 1, 1000);
        assert.deepStrictEqual(ledger(b), before, 'case ' + i);
        b.w.queues[TYPE] = [];
        put(b, SANDWICH, 25);
        plans(b, 14, 60000);
        c[1](b);
        plans(b, 5, 60000);
        assert.strictEqual(orders(b), SANDWICH + ' 25', 'case ' + i);
    });
});

t.test('an item the game does not offer now is not ordered, and the step says so', function () {
    // Locked by a recipe, or not in the list at all.
    var b = making(SANDWICH, 25);
    var can = b.S.core.production.isProducible;
    b.S.core.production.isProducible = function (type, item) { return item === SANDWICH ? false : can(type, item); };
    plans(b, 2, 60000);
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: NotOrderable');
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');

    b = making('ProductivityBuffNew', 25);
    plans(b, 2, 60000);
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: NotOrderable');
    assert.strictEqual(sends(b), 0);
});

t.test('only a step that makes an item of the three tabs orders it, and only with making on', function () {
    [[['buffproduced', DYNAMITE, 2], {}, 'BuffProduced: Waiting'],
     [['buffproduced', CARD, 9], {}, 'BuffProduced: Waiting'],
     [['buffproduced', PIKE, 150], {}, 'BuffProduced: Waiting'],
     [['produceditemlist', SANDWICH + ',' + BASKETS, 5], {}, 'ItemsProduced: Waiting'],
     [['produceditemlist', SANDWICH, 5], {}, 'ItemsProduced: Waiting'],
     [['produceditemlist', 'Recruit,Swordsman', 5], {}, 'ItemsProduced: Waiting'],
     [['buffproduced', GRANITE, 50], { produce: false }, 'BuffProduced: Making quest items is off'],
     [['buffowned', BASKETS, 25], {}, 'BuffOwned: Waiting'],
     [['buffproduced', BASKETS, 25], { produce: false }, 'BuffProduced: Making quest items is off'],
     [['buffapplied', HUNTER, 200], {}, 'BuffApplied: Not supported yet'],
     [['buffapplied', 'FillDeposit', 200], {}, 'BuffApplied: Quest item unreadable'],
     [['buffapplied', 'FillDeposit', 200, '', ''], {}, 'BuffApplied: Not supported yet'],
     [['buffapplied', 'FillDeposit', 200, '', 'Fish,Meat'], {}, 'BuffApplied: Not supported yet'],
     [['buffapplied', 'FillDeposit', 200, '', '*'], {}, 'BuffApplied: Not supported yet'],
     [['refill', '', 200], {}, 'BuffApplied: Not supported yet'],
     [['buffowned', FISHFOOD, 200], {}, 'BuffOwned: Waiting'],
     [['buffproduced', HUNTER, 200], { produce: false }, 'BuffProduced: Making quest items is off']
    ].forEach(function (c) {
        var b = plain([c[0]], { settings: c[1], star: { FillDeposit_Hunter: 500, ProductivityBuffLvl3: 20 } });
        plans(b, 2, 60000);
        assert.strictEqual(sends(b), 0, c[2]);
        assert.strictEqual(ledger(b).needs + ledger(b).holds, '', c[2]);
        assert.strictEqual(notes(b, WEDDING), c[2]);
    });
});

// ---- ordinary buffs a step asks to apply ------------------------------------------

// Wedding with one step that asks to apply this many of a buff. star: how many there
// are, yards: more buildings, target: the buildings the step names.
function using(item, amount, star, yards, target, opts) {
    opts = opts || {};
    opts.star = opts.star || {};
    if (star) opts.star[item] = star;
    opts.buildings = yards;
    return plain([['buffapplied', item, amount, target]], opts);
}

function grids(b) { return applies(b).map(function (a) { return a.p2; }).join(); }

// n free workyards that are neither mine, mason nor farm, from this grid on.
function huts(n, from) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(yard('WoodcutterHut', from + i));
    return out;
}

t.test('a buff goes on free workyards: mines and masons, then farms, then the others', function () {
    var b = using(STEAK, 25, 30, huts(20, 100).concat([
        yard('Mason', 500), yard('MarbleMason', 501), yard('IronMine', 400), yard('BioFarm', 30), yard('SunflowerFarm', 32),
        yard('ImprovedFarm', 31), yard('IronMine', 401, { upgrading: true }), yard('Mason', 502, { state: 2 }),
        yard('Farm', 21, { buff: SANDWICH }), { name: 'Residence', grid: 40, ui: 'residence', state: 0 }
    ]));
    plans(b, 1);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: ToApply');
    plans(b, 27);
    var want = [400, 500, 501, 20, 30, 31, 32];
    for (var i = 100; i < 118; i++) want.push(i);
    assert.strictEqual(grids(b), want.join());
    assert.strictEqual(starOf(b, STEAK).amount, 5);
    assert.strictEqual(orders(b), '');
    assert.strictEqual(triggers(b, 1), 'w');
    assert.strictEqual(at(b, 21).buff, SANDWICH);
});

t.test('a buff for every workyard never goes on a star extractor', function () {
    [{}, { buffable: true, levelTooLow: false }].forEach(function (flags) {
        var extractors = [1, 2, 3, 4].map(function (n) { return yard('StarfallStarExtractor' + n, 30 + n, flags); });
        var b = using(STEAK, 6, 9, extractors.concat([yard('WoodcutterHut', 100)]));
        plans(b, 8);
        assert.strictEqual(grids(b), '20,100');
    });
});

t.test('a step whose only building takes no general buff says so and sends nothing', function () {
    [[yard('StarfallStarExtractor1', 30), 'StarfallStarExtractor1'],
        [yard('WoodcutterHut', 30, { buffable: false }), 'WoodcutterHut'],
        [yard('WoodcutterHut', 30, { levelTooLow: true }), 'WoodcutterHut']].forEach(function (c) {
        [9, 0].forEach(function (star) {
            var b = using(STEAK, 5, star, [c[0]], c[1]);
            plans(b, 2);
            assert.strictEqual(sends(b), 0);
            assert.strictEqual(notes(b, WEDDING), 'BuffApplied: No building to use it on');
        });
    });
});

t.test('a building that refuses the buff is passed over, and the step goes on', function () {
    [['already buffed', { buff: SANDWICH }, { buff: null }], ['building changed', { name: 'Hunter' }, { name: 'Mason' }],
        ['not producing', { state: 2 }, { state: 0 }]].forEach(function (c) {
        var b = using(STEAK, 5, 9, [yard('Mason', 500), yard('Hunter', 100)]);
        function set(fields) { for (var k in fields) at(b, 500)[k] = fields[k]; }
        b.mod.plan();
        set(c[1]);
        AC.drive(b.H);
        assert.strictEqual(b.results[0].status, b.S.ActionResult.Refused, c[0]);
        assert.ok(b.results[0].reason.indexOf(c[0]) >= 0, b.results[0].reason);
        set(c[2]);
        plans(b, 4);
        assert.strictEqual(grids(b), '20,100', c[0]);
        b.clock.t += b.api.RETRY_MS - 1;
        plan(b);
        assert.strictEqual(grids(b), '20,100', c[0]);
        b.clock.t += 1;
        plan(b);
        assert.strictEqual(grids(b), '20,100,500', c[0]);
    });
    // One whose effect never shows is held longer, and the next building is taken at once.
    var b = using(STEAK, 5, 9, [yard('Mason', 500)]);
    b.mute.apply = true;
    plan(b);
    assert.strictEqual(b.results[0].status, b.S.ActionResult.Failed);
    b.mute.apply = false;
    plan(b);
    assert.strictEqual(grids(b), '500,20');
});

// Mining set to put this buff on masons, and the handler of its queue entries.
function withMining(b, item) {
    var mod = b.H.module('mining');
    var queue = b.S.kernel.queue;
    var action = queue.action;
    var run = null;
    queue.action = function (name, fn) { if (name === 'mining.buffBuilding') run = fn; };
    mod.boot();
    queue.action = action;
    b.H.settings.write('mining', {
        enabled: true, actionDelay: 0, buffVersion: 1,
        deposits: { Stone: { enabled: true, build: false, upgrade: false, pause: false, buff: item, refill: '' } }
    });
    b.H.clearQueued();
    return {
        // The queue entries of one plan of the module, taken off the queue.
        plan: function () {
            mod.plan({ zone: { isHome: true } });
            var all = b.H.queued().filter(function (q) { return q.name === 'mining.buffBuilding'; });
            b.H.clearQueued();
            return all;
        },
        run: function (entry) {
            run(entry.params);
            AC.drive(b.H);
        }
    };
}

t.test('mining and a quest never send a buff to the same building', function () {
    var b = using(STEAK, 5, 9, [yard('Mason', 500)]);
    var mining = withMining(b, STEAK);
    // Mining plans first; its entry still waits when the quest plans.
    var entries = mining.plan();
    assert.strictEqual(entries.map(function (q) { return q.params[0]; }).join(), '500');
    plan(b);
    assert.strictEqual(grids(b), '20');
    mining.run(entries[0]);
    assert.strictEqual(grids(b), '20,500');

    // The quest plans first.
    b = using(STEAK, 5, 9, [yard('Mason', 500)]);
    mining = withMining(b, STEAK);
    b.mod.plan();
    var own = b.H.queued();
    b.H.clearQueued();
    assert.strictEqual(mining.plan().length, 0);
    own.forEach(function (q) { b.S.core.actions.step(q.params); });
    AC.drive(b.H);
    assert.strictEqual(grids(b), '500');

    // The buff of mining was not seen, so it may be there.
    b = using(STEAK, 5, 9, [yard('Mason', 500)]);
    mining = withMining(b, STEAK);
    b.mute.apply = true;
    mining.run(mining.plan()[0]);
    b.mute.apply = false;
    b.sent.actions.length = 0;
    plans(b, 3);
    assert.strictEqual(grids(b), '20');
    b.clock.t += b.S.core.buffing.HOLD_MS - 1;
    plan(b);
    assert.strictEqual(grids(b), '20');
    b.clock.t += 1;
    plan(b);
    assert.strictEqual(grids(b), '20,500');
});

t.test('a building another buff was claimed for between the plan and the send gets no second one', function () {
    var b = using(STEAK, 5, 9, []);
    var other = b.S.core.buffing.create({ category: 'x' });
    b.mod.plan();
    b.clock.t += b.S.core.buffing.CLAIM_MS;
    assert.strictEqual(other.claim(20), true);
    AC.drive(b.H);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(b.S.core.actions.refusalOf(b.results[0].reason), 'another buff is on its way to this building');
    assert.strictEqual(b.api.work.buffEngine.claim(20), false, 'the claim of the other one stands');
});

t.test('a buff somebody else applies counts for the step, with at most one too many', function () {
    var b = using(STEAK, 5, 9, huts(9, 100));
    plan(b);
    countUse(b, STEAK);
    plans(b, 6);
    assert.strictEqual(applies(b).length, 4);
    assert.strictEqual(triggers(b, 1), 'w');
    // Counted while one of the quest was sent and not counted yet.
    b = using(STEAK, 5, 9, huts(9, 100));
    b.mute.count = true;
    plan(b);
    b.mute.count = false;
    countUse(b, STEAK);
    plans(b, 6);
    assert.strictEqual(applies(b).length, 5);
});

t.test('with too few free buildings the step uses those there are and waits for the next', function () {
    var b = using(STEAK, 5, 9, [yard('Mason', 500, { buff: BASKETS }), yard('Hunter', 100)]);
    plans(b, 4);
    assert.strictEqual(grids(b), '20,100');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Waiting');
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
    b.clock.t += 2 * b.api.work.COUNT_MS;
    at(b, 500).buff = null;
    plan(b);
    assert.strictEqual(grids(b), '20,100,500');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: ToApply');
});

t.test('a step without a free building walks over them once per pass', function () {
    var b = using(STEAK, 5, 9, huts(9, 100).map(function (y) { y.buff = BASKETS; return y; }));
    at(b, 20).buff = BASKETS;
    var asked = 0;
    var block = b.S.core.buildings.buffBlock;
    b.S.core.buildings.buffBlock = function (x) {
        asked++;
        return block(x);
    };
    plan(b);
    assert.strictEqual(asked, 10);
    assert.strictEqual(sends(b), 0);
});

t.test('a step that names buildings uses the buff only there', function () {
    var more = [yard('Mason', 500), yard('BioFarm', 30), yard('Hunter', 100)];
    var b = using(STEAK, 5, 9, more, 'farm');
    plans(b, 3);
    assert.strictEqual(grids(b), '20');
    b = using(STEAK, 5, 9, more, 'hunter, MASON');
    plans(b, 4);
    assert.strictEqual(grids(b), '500,100');
    // One the player has not: nothing is made for it either.
    [9, 0].forEach(function (star) {
        b = using(SANDWICH, 5, star, more, 'SteelForge');
        plans(b, 2);
        assert.strictEqual(sends(b), 0);
        assert.strictEqual(notes(b, WEDDING), 'BuffApplied: No building to use it on');
        assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    });
});

t.test('an unread building or name of a building sends nothing', function () {
    [function (b) { b.quests[0].ends[0].target_string = undefined; }, function (b) { at(b, 20).ui = undefined; }].forEach(function (spoil, i) {
        [9, 0].forEach(function (star) {
            var b = using(SANDWICH, 5, star);
            spoil(b);
            plans(b, 2);
            assert.strictEqual(sends(b), 0, 'case ' + i);
            assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Target building unreadable', 'case ' + i);
        });
    });
    // What was needed before stays for that pass.
    var b = using(SANDWICH, 5, 0, [], '', { queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
    planOnly(b);
    var before = ledger(b);
    assert.strictEqual(before.needs, WEDDING + '|' + SANDWICH + ' 5');
    at(b, 20).ui = undefined;
    plan(b);
    assert.deepStrictEqual(ledger(b), before);
    assert.strictEqual(sends(b), 0);
});

t.test('the older form of a step to apply a buff is worked on as well', function () {
    var b = plain([['use', STEAK, 1]], { star: { ProductivityBuffLvl23: 3 }, buildings: [yard('Mason', 500)] });
    plans(b, 3);
    assert.strictEqual(grids(b), '500');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Counting');
});

t.test('what is missing to apply is made once and used as it arrives', function () {
    var b = using(SANDWICH, 25, 10, huts(29, 100), '', { queue: [{ type: SANDWICH, amount: 5, produced: 0 }] });
    plans(b, 14, 1000);
    assert.strictEqual(applies(b).length, 10);
    assert.strictEqual(orderSends(b), '1: 1x10 ' + SANDWICH);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Ordered');
    assert.strictEqual(ledger(b).holds, '1');
    b.w.queues[TYPE] = [];
    put(b, SANDWICH, 5);
    plans(b, 7, 1000);
    assert.strictEqual(applies(b).length, 15);
    put(b, SANDWICH, 10);
    plans(b, 12, 1000);
    assert.strictEqual(applies(b).length, 25);
    assert.strictEqual(orders(b), SANDWICH + ' 10');
    assert.strictEqual(triggers(b, 1), 'w');
});

t.test('a buff of an event page is used from the star menu and never ordered', function () {
    var b = using(CARD, 5, 2, huts(9, 100));
    plans(b, 4, 60000);
    assert.strictEqual(applies(b).length, 2);
    assert.strictEqual(orders(b) + ledger(b).needs, '');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: NotOrderable');
});

t.test('steps to make and to use the same buff share one need', function () {
    var b = plain([['buffproduced', SANDWICH, 5], ['buffapplied', SANDWICH, 5]], { buildings: huts(9, 100) });
    plan(b);
    assert.strictEqual(ledger(b).needs, WEDDING + '|' + SANDWICH + ' 5');
    assert.strictEqual(orders(b), SANDWICH + ' 5');
    plans(b, 2, 1000);
    b.w.queues[TYPE] = [];
    put(b, SANDWICH, 5);
    // All are used before the game counts them as made.
    plans(b, 7, 1000);
    assert.strictEqual(applies(b).length, 5);
    close(b.quests[0], 0);
    plans(b, 3, 60000);
    assert.strictEqual(orders(b), SANDWICH + ' 5');
    assert.strictEqual(triggers(b, 1), 'w');
});

t.test('each switch stops its own part of a step to apply a buff', function () {
    var b = using(SANDWICH, 5, 9, [], '', { settings: { apply: false } });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Applying quest items is off');
    b = using(SANDWICH, 5, 0, [], '', { settings: { produce: false } });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Making quest items is off');
    b = using(SANDWICH, 5, 1, [], '', { settings: { produce: false } });
    plan(b);
    assert.strictEqual(applies(b).length, 1);
});

t.test('with applying off no buff is made to be used, and only the steps that make it order', function () {
    var b = using(SANDWICH, 25, 0, [], '', { settings: { apply: false } });
    plans(b, 3, 60000);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Applying quest items is off');

    b = using(SANDWICH, 25, 0, []);
    planOnly(b);
    assert.strictEqual(ledger(b).needs, WEDDING + '|' + SANDWICH + ' 25');
    var s = b.H.settings.read('quests');
    s.apply = false;
    b.H.settings.write('quests', s);
    plan(b);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(sends(b), 0);

    b = plain([['buffproduced', SANDWICH, 5], ['buffapplied', SANDWICH, 25]], { settings: { apply: false } });
    plans(b, 3, 60000);
    assert.strictEqual(orders(b), SANDWICH + ' 5');
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: Ordered; BuffApplied: Applying quest items is off');
    change(b, 'apply', true);
    plans(b, 3, 60000);
    assert.strictEqual(orders(b), SANDWICH + ' 5,' + SANDWICH + ' 20');
});

t.test('while applying is paused no buff goes out, orders and payments do', function () {
    var b = plain([['buffapplied', STEAK, 5], ['buffproduced', SANDWICH, 5]], { star: { ProductivityBuffLvl23: 9 } });
    b.quests.push(questOf('p', PANDA_QUEST, [['pay', 'Coin', 5]]));
    var on = b.H.settings.read('quests');
    on.quests[PANDA] = true;
    b.H.settings.write('quests', on);
    var breaker = b.api.work.buffEngine.breaker;
    for (var i = 0; i < breaker.MISSES; i++) breaker.miss();
    plans(b, 4, 1000);
    assert.strictEqual(applies(b).length, 0);
    assert.strictEqual(orders(b), SANDWICH + ' 5');
    assert.strictEqual(triggers(b, 5), 'p');
    b.clock.t += breaker.COOLDOWN_MS;
    plan(b);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(breaker.isOpen(), false);
});

t.test('buffs the game does not count block the step, and a late count lets it finish', function () {
    var b = using(STEAK, 5, 9, huts(9, 100));
    b.mute.count = true;
    plans(b, 3, 90000);
    assert.strictEqual(applies(b).length, 2);
    assert.strictEqual(row(b, WEDDING).reason, 'Applied, but not counted by the game');
    b.quests[0].statuses[0].deltaStart = 2;
    b.mute.count = false;
    plans(b, 6);
    assert.strictEqual(applies(b).length, 5);
    assert.strictEqual(triggers(b, 1), 'w');
});

t.test('a buff the Provision House does not offer is used, and the step says when there is none', function () {
    var b = using(STEAK, 2, 1, [yard('Mason', 500)]);
    b.api.rare = undefined;
    plan(b);
    assert.strictEqual(applies(b).length, 1);
    plans(b, 2, 60000);
    assert.strictEqual(applies(b).length, 1);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: NotOrderable');
    assert.strictEqual(sends(b), 1);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
});

// ---- refills a step asks to use -----------------------------------------------------

function refilling(resource, amount) { return ['buffapplied', 'FillDeposit', amount, '', resource]; }

var MEAT = [
    { name: 'Meat', grid: 700, amount: 500, max: 972 }, { name: 'Meat', grid: 701, amount: 1500, max: 972 },
    { name: 'Meat', grid: 702, amount: 0, max: 972 }
];

// Wedding with these steps, meat deposits as in MEAT and one with fish. meat and fish: units
// in the star menu.
function refill(steps, meat, fish, opts) {
    opts = opts || {};
    opts.star = {};
    if (meat) opts.star[HUNTER] = meat;
    if (fish) opts.star[FISHFOOD] = fish;
    opts.deposits = opts.deposits || MEAT.map(function (d) {
        return { name: d.name, grid: d.grid, amount: d.amount, max: d.max };
    }).concat([{ name: 'Fish', grid: 800, amount: 5, max: 900 }]);
    return plain(steps, opts);
}

function refillsSent(b) {
    return applies(b).map(function (a) { return a.data.toKeyString().split(':')[1] + ' ' + a.p3 + ' @' + a.p2; });
}

function unitsSent(b) { return applies(b).reduce(function (n, a) { return n + a.p3; }, 0); }

// The queue ends its work: every refill order becomes units.
function refillsMade(b) {
    b.w.queues[TYPE].splice(0).forEach(function (e) { put(b, e.type, e.amount * 100); });
}

function linesWith(b, text) {
    return b.H.logs().map(function (l) { return l.args.join(' '); }).filter(function (l) { return l.indexOf(text) >= 0; });
}

[['buffapplied', refilling('Meat', 16000)], ['trigger', ['refill', 'Meat', 16000]]].forEach(function (form) {
    t.test('a refill step (' + form[0] + ' form) gets all its units in one send', function () {
        var b = refill([form[1]], 16050, 500);
        b.mute.count = true;
        plan(b);
        assert.deepStrictEqual(refillsSent(b), ['Meat 16000 @702']);
        assert.strictEqual(b.api.status().rows[0].steps[0].refill, 'Meat');
        assert.deepStrictEqual(linesWith(b, 'grid 702'), ['refilled the Meat deposit on grid 702 with 16000 units']);
        plans(b, 5, 10000);
        assert.strictEqual(applies(b).length, 1);
        assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Counting');
        b.mute.count = false;
        countRefill(b, 'Meat', 16000);
        plans(b, 5, 1000);
        assert.strictEqual(applies(b).length, 1);
        assert.strictEqual(starOf(b, HUNTER).amount, 50);
        assert.strictEqual(starOf(b, FISHFOOD).amount, 500);
        assert.strictEqual(orders(b), '');
        assert.strictEqual(triggers(b, 1), 'w');
        assert.strictEqual(linesWith(b, 'the game counted a refill (Meat, count 0 -> 16000, 0 units not counted yet)').length, 1);
    });
});

t.test('the log line of a refill has the host name of the resource', function () {
    var b = refill([refilling('Meat', 90)], 500);
    b.H.host.loca.GetText = function (cat, key) { return cat === 'RES' && key === 'Meat' ? 'Fleisch' : '[undefined text]'; };
    plan(b);
    assert.deepStrictEqual(linesWith(b, 'refilled'), ['refilled the Fleisch (Meat) deposit on grid 702 with 90 units']);
});

// A step of 16000 whose one refill went out and is not counted.
function sentAll(more) {
    var b = refill([refilling('Meat', 16000)].concat(more || []), 50000);
    b.mute.count = true;
    plans(b, 1, 1000);
    assert.deepStrictEqual(refillsSent(b), ['Meat 16000 @702']);
    return b;
}

// Nothing more goes out, and the count of the refill then ends the step.
function onlyOnce(b, ms) {
    plans(b, 4, ms || 5000);
    assert.strictEqual(unitsSent(b), 16000);
    b.mute.count = false;
    countRefill(b, 'Meat', 16000);
    plans(b, 4, 5000);
    assert.strictEqual(unitsSent(b), 16000);
    assert.strictEqual(orders(b), '');
}

// [what is odd for one look, change, change back]
[['the quest is absent', function (b) { b.kept = b.quests; b.quests = []; }, function (b) { b.quests = b.kept; }],
    ['another uid key', function (b) { b.quests[0].key = 'junk'; }, function (b) { b.quests[0].key = 'w'; }],
    ['an old quest of that name', function (b) {
        b.kept = b.quests;
        b.quests = [questOf('old', WEDDING_QUEST, [refilling('Meat', 16000)])];
    }, function (b) { b.quests = b.kept; }],
    ['the step closed', function (b) { b.quests[0].statuses[0].status = 1; }, function (b) { b.quests[0].statuses[0].status = 0; }],
    ['no status entry', function (b) { b.kept = b.quests[0].statuses; b.quests[0].statuses = [undefined]; },
        function (b) { b.quests[0].statuses = b.kept; }]
].forEach(function (c) {
    t.test('a refill is not sent again after one odd look: ' + c[0], function () {
        // The step that stays open keeps a closed one from ending the quest.
        var b = sentAll([['buffapplied', 'BuffNobodyKnows', 1]]);
        c[1](b);
        plans(b, 1, 5000);
        c[2](b);
        onlyOnce(b);
        // The same once it was counted.
        c[1](b);
        if (c[0] === 'no status entry') plans(b, 3, 5000);
        assert.strictEqual(applies(b).length, 1);
    });
});

t.test('a refill is not sent again after a reload, or off and on, while it may still be counted', function () {
    [reload, function (b) { offAndOn(b, WEDDING); }].forEach(function (again) {
        var b = sentAll();
        again(b);
        onlyOnce(b);
        // Also with an odd look right after it.
        b = sentAll();
        again(b);
        b.quests[0].key = 'junk';
        plans(b, 1, 5000);
        b.quests[0].key = 'w';
        onlyOnce(b);
    });
});

t.test('an unseen refill is not sent again, at once, after a reload or off and on', function () {
    [function () {}, reload, function (b) { offAndOn(b, WEDDING); }].forEach(function (again) {
        var b = refill([refilling('Meat', 16000)], 50000);
        b.mute.apply = true;
        plan(b);
        assert.strictEqual(b.results[0].status, b.S.ActionResult.Failed);
        assert.strictEqual(linesWith(b, 'refill of 16000 units on Meat deposit grid 702 was not seen').length, 1);
        again(b);
        onlyOnce(b);
    });
});

t.test('a refill not counted in time stops the step, and off and on then allows one more', function () {
    var b = sentAll();
    plans(b, 40, 60000);
    assert.strictEqual(unitsSent(b), 16000);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Applied, but not counted by the game');
    offAndOn(b, WEDDING);
    plans(b, 40, 60000);
    assert.deepStrictEqual(refillsSent(b), ['Meat 16000 @702', 'Meat 16000 @700']);
});

t.test('a refill counted in part keeps the rest open', function () {
    var b = sentAll();
    for (var i = 0; i < 5; i++) {
        countRefill(b, 'Meat', 1);
        plans(b, 1, 5000);
        if (i === 2) reload(b);
    }
    assert.strictEqual(unitsSent(b), 16000);
    assert.strictEqual(b.api.storedState('refills')[WEDDING_QUEST + '|0'].sent, 15995);
    plans(b, 5, 60000);
    assert.strictEqual(unitsSent(b), 16000);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Applied, but not counted by the game');
});

t.test('no packet leaves no note, and a write the store refuses holds the packet back', function () {
    var b = refill([refilling('Meat', 16000)], 50000);
    var send = b.S.core.buffs.sendStack;
    b.S.core.buffs.sendStack = function () { return b.S.core.actions.NOT_SENT; };
    plan(b);
    assert.strictEqual(b.api.storedState('refills')[WEDDING_QUEST + '|0'], false);
    b.S.core.buffs.sendStack = send;
    b.clock.t += b.api.RETRY_MS;
    plan(b);
    assert.strictEqual(unitsSent(b), 16000);

    b = refill([refilling('Meat', 16000)], 50000);
    var write = b.S.kernel.settings.write;
    b.S.kernel.settings.write = function () { return false; };
    plans(b, 3, b.api.RETRY_MS);
    assert.strictEqual(sends(b), 0);
    b.S.kernel.settings.write = write;
    plan(b);
    assert.strictEqual(unitsSent(b), 16000);
});

t.test('the note is stored before the packet leaves', function () {
    var b = refill([refilling('Meat', 16000)], 50000);
    var send = b.S.core.buffs.sendStack;
    var seen = null;
    b.S.core.buffs.sendStack = function () {
        seen = b.api.storedState('refills')[WEDDING_QUEST + '|0'];
        return send.apply(this, arguments);
    };
    plan(b);
    assert.strictEqual(seen.sent + ' ' + seen.key, '16000 w');
});

t.test('a deposit above its maximum is refilled too', function () {
    var b = refill([refilling('Meat', 100)], 100, 0, { deposits: [{ name: 'Meat', grid: 701, amount: 12151, max: 972 }] });
    plan(b);
    assert.deepStrictEqual(refillsSent(b), ['Meat 100 @701']);
});

t.test('units in the star menu are used, and only the missing ones are made', function () {
    var b = refill([refilling('Meat', 300)], 250);
    plans(b, 6, 1000);
    assert.strictEqual(unitsSent(b), 250);
    assert.strictEqual(orders(b), HUNTER + ' 1');
    refillsMade(b);
    plans(b, 5, 1000);
    assert.strictEqual(unitsSent(b), 300);
    assert.strictEqual(starOf(b, HUNTER).amount, 50);
    assert.strictEqual(orders(b), HUNTER + ' 1');
    assert.strictEqual(triggers(b, 1), 'w');
});

t.test('short of stock, what is there goes out, the rest is made and then sent', function () {
    var b = refill([refilling('Meat', 16000)], 5000);
    plans(b, 6, 60000);
    assert.deepStrictEqual(refillsSent(b), ['Meat 5000 @702']);
    assert.strictEqual(runs(b, HUNTER), 110);
    refillsMade(b);
    plans(b, 6, 1000);
    assert.deepStrictEqual(refillsSent(b), ['Meat 5000 @702', 'Meat 11000 @700']);
    assert.strictEqual(runs(b, HUNTER), 0);
    assert.strictEqual(triggers(b, 1), 'w');

    // While what went out is not counted, only the missing rest is made and nothing sent.
    b = refill([refilling('Meat', 16000)], 5000);
    b.mute.count = true;
    plans(b, 6, 1000);
    assert.strictEqual(runs(b, HUNTER), 110);
    refillsMade(b);
    plans(b, 6, 1000);
    assert.strictEqual(unitsSent(b), 5000);
});

// One look without a status entry, then two good ones.
function noStatus(b) {
    var kept = b.quests[0].statuses;
    b.quests[0].statuses = [undefined];
    plans(b, 1, 1000);
    b.quests[0].statuses = kept;
    plans(b, 2, 1000);
}

t.test('one look with another uid key orders no refills, with all units out and an empty star menu', function () {
    var b = refill([refilling('Meat', 16000)], 16000);
    b.mute.count = true;
    plans(b, 1, 1000);
    b.quests[0].key = 'junk';
    plans(b, 1, 1000);
    b.quests[0].key = 'w';
    plans(b, 2, 1000);
    assert.strictEqual(unitsSent(b), 16000);
    assert.strictEqual(orders(b), '');
});

t.test('one look without a status entry orders no refills beside the queued rest', function () {
    // A part was counted.
    var b = refill([refilling('Meat', 16000)], 10000);
    plans(b, 6, 1000);
    assert.strictEqual(runs(b, HUNTER), 60);
    noStatus(b);
    assert.strictEqual(runs(b, HUNTER), 60);
});

t.test('the same while a second part is not counted yet', function () {
    var b = refill([refilling('Meat', 16000)], 5000);
    plans(b, 1, 1000);
    b.mute.count = true;
    put(b, HUNTER, 5000);
    plans(b, 6, 1000);
    assert.strictEqual(unitsSent(b), 10000);
    assert.strictEqual(runs(b, HUNTER), 60);
    noStatus(b);
    assert.strictEqual(runs(b, HUNTER), 60);
});

t.test('for a refill the game does not count nothing more is made', function () {
    var b = refill([refilling('Meat', 16000)], 100, 0, { settings: { produce: false } });
    b.mute.count = true;
    plans(b, 4, 60000);
    change(b, 'produce', true);
    plans(b, 4, 60000);
    assert.strictEqual(unitsSent(b), 100);
    assert.strictEqual(orders(b) + ledger(b).needs, '');
    // A late count lets it go on.
    countRefill(b, 'Meat', 100);
    plans(b, 5, 1000);
    assert.strictEqual(runs(b, HUNTER), 159);
});

t.test('an open breaker of the refills does not stop the ordinary buffs', function () {
    var b = refill([refilling('Meat', 16000), ['buffapplied', STEAK, 1]], 5000);
    put(b, STEAK, 1);
    for (var i = 0; i < b.api.work.refillEngine.breaker.MISSES; i++) b.api.work.refillEngine.breaker.miss();
    plan(b);
    assert.strictEqual(grids(b), '20');
    assert.strictEqual(b.api.work.buffEngine.breaker.isOpen(), false);
});

t.test('a refill is refused when the step needs less by then, or the deposit takes none', function () {
    var b = refill([refilling('Meat', 90)], 5000);
    b.mod.plan();
    countRefill(b, 'Meat', 40);
    AC.drive(b.H);
    assert.strictEqual(sends(b), 0);
    plan(b);
    assert.deepStrictEqual(refillsSent(b), ['Meat 50 @700']);

    b = refill([refilling('Meat', 90)], 5000);
    b.mod.plan();
    b.w.deposits[2].refillable = false;
    AC.drive(b.H);
    assert.strictEqual(sends(b), 0);
    b.w.deposits[2].refillable = true;
    plan(b);
    assert.deepStrictEqual(refillsSent(b), ['Meat 90 @700']);
});

t.test('what a refill step needs but cannot be read sends nothing and keeps the need', function () {
    var sdm = function (b) { return b.H.host.game.gi.mCurrentPlayerZone.mStreetDataMap; };
    function boom() { throw new Error('boom'); }
    [[function (b) { sdm(b).getDeposits_vectorByType = boom; }, 'Deposits unreadable'],
        [function (b) { b.w.star = null; }, 'Star menu unreadable'],
        [function (b) { b.quests[0].ends[0].type_string = undefined; }, 'Quest item unreadable']].forEach(function (c) {
        var b = refill([refilling('Meat', 300)], 0, 0, { queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
        planOnly(b);
        var before = ledger(b);
        assert.strictEqual(before.needs, WEDDING + '|' + HUNTER + ' 300');
        c[0](b);
        plan(b);
        assert.deepStrictEqual(ledger(b), before, c[1]);
        assert.strictEqual(sends(b), 0);
        assert.strictEqual(notes(b, WEDDING), 'BuffApplied: ' + c[1]);
    });
    [500, 0].forEach(function (meat) {
        var b = refill([refilling('Meat', 300)], meat, 0, { deposits: [{ name: 'Meat', grid: 700, amount: 1, refillable: false }] });
        plans(b, 2);
        assert.strictEqual(sends(b), 0);
        assert.strictEqual(ledger(b).needs, '');
        assert.strictEqual(notes(b, WEDDING), 'BuffApplied: No deposit to refill');
    });
    // The definition every refill shares is no ordinary buff, whatever its type.
    var b = refill([refilling('Meat', 90)], 500);
    b.H.host.game.def('global').map_BuffName_BuffDefinition.FillDeposit.GetBuffType = function () { return 0; };
    plan(b);
    assert.deepStrictEqual(refillsSent(b), ['Meat 90 @702']);
});

t.test('each switch, the home island, the other script and a claim hold a refill back', function () {
    var b = refill([refilling('Meat', 300)], 500, 0, { settings: { apply: false } });
    plans(b, 2);
    assert.strictEqual(sends(b) + ledger(b).needs, '0');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Applying quest items is off');
    b = refill([refilling('Meat', 300)], 0, 0, { settings: { produce: false } });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Making quest items is off');
    b = refill([refilling('Meat', 90)], 500, 0, { settings: { produce: false } });
    plan(b);
    assert.strictEqual(unitsSent(b), 90);

    b = refill([refilling('Meat', 300)], 500);
    b.S.kernel.foreign.held = function () { return true; };
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    b = refill([refilling('Meat', 300)], 500);
    b.mod.plan();
    b.w.home = false;
    AC.drive(b.H);
    assert.strictEqual(sends(b), 0);

    // A buff of another module is on its way to the mine on that deposit.
    b = refill([refilling('Meat', 90)], 500);
    b.S.core.buffing.create({ category: 'x' }).claim(702);
    plan(b);
    assert.deepStrictEqual(refillsSent(b), ['Meat 90 @700']);
});

t.test('steps to make and to use the same refill share one need, others have their own', function () {
    var b = refill([['buffproduced', FISHFOOD, 200], refilling('Fish', 200)]);
    plans(b, 3, 1000);
    assert.strictEqual(orders(b), FISHFOOD + ' 2');
    refillsMade(b);
    b.quests[0].statuses[0].deltaStart = 200;
    close(b.quests[0], 0);
    plans(b, 5, 1000);
    assert.strictEqual(unitsSent(b), 200);
    assert.strictEqual(orders(b), FISHFOOD + ' 2');
    assert.strictEqual(triggers(b, 1), 'w');

    b = refill([refilling('Meat', 300), refilling('Fish', 300)], 0, 0, { queue: [{ type: 'Basket', amount: 5, produced: 0 }] });
    planOnly(b);
    assert.strictEqual(ledger(b).needs.split(',').sort().join(), [FISHFOOD, HUNTER].map(function (x) {
        return WEDDING + '|' + x + ' 300';
    }).join());
});

t.test('a quest that also asks to have the refills keeps them until then', function () {
    [['buffowned', 'FillDeposit', 500, '', 'Meat'], ['buffowned', HUNTER, 500]].forEach(function (have) {
        var b = refill([have, refilling('Meat', 90), refilling('Fish', 90)], 100, 100);
        plans(b, 3, 1000);
        assert.deepStrictEqual(refillsSent(b), ['Fish 90 @800']);
    });
});

t.test('the refill item comes from the Provision House, costs no gems, and stays while its order is out', function () {
    var b = refill([refilling('Meat', 90)]);
    plans(b, 2);
    assert.strictEqual(orders(b), HUNTER + ' 1');
    // For gems there, so the other building makes it.
    b = refill([refilling('Meat', 90)]);
    b.ordinary[0].costs = [{ name_string: 'HardCurrency', amount: 1 }];
    plans(b, 2);
    assert.strictEqual(orderSends(b), RARE + ': 1x1 ' + SNACK);
    // Nobody makes corn refills; what there is is used.
    b = refill([refilling('Corn', 90)], 0, 0, { deposits: [{ name: 'Corn', grid: 900, amount: 1 }] });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: NotOrderable');
    b.w.star.push({ type: 'FillDeposit', resource: 'Corn', amount: 500 });
    plan(b);
    assert.deepStrictEqual(refillsSent(b), ['Corn 90 @900']);
    // While the items are not known the step does not say that there is none.
    b = refill([refilling('Meat', 90)]);
    b.S.core.deposits.refill.items = function () { return null; };
    plan(b);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: -');

    // A step to make another one opens while the order is out, in either building.
    [HUNTER, SNACK].forEach(function (first) {
        var other = first === HUNTER ? SNACK : HUNTER;
        b = refill([['buffproduced', other, 1], refilling('Meat', 90)]);
        b.quests[0].statuses[0].status = 1;
        var costs = b.ordinary[0].costs;
        if (first === SNACK) b.ordinary[0].costs = [{ name_string: 'HardCurrency', amount: 1 }];
        plans(b, 2, 1000);
        assert.strictEqual(orders(b), first + ' 1');
        b.ordinary[0].costs = costs;
        b.quests[0].statuses[0].status = 0;
        plans(b, 4, 1000);
        assert.strictEqual(orders(b), first + ' 1,' + other + ' 1');
    });
});

t.test('refills for other steps and quests do not wait for one that is not counted', function () {
    var b = refill([refilling('Meat', 300)], 500, 500);
    b.quests.push(questOf('p', PANDA_QUEST, [refilling('Fish', 300)]));
    change(b, PANDA, true);
    b.mute.count = true;
    plans(b, 5, 1000);
    // Panda is before Wedding in the list.
    assert.deepStrictEqual(refillsSent(b), ['Fish 300 @800', 'Meat 300 @702']);
});

t.test('a def that still waits asks again before it sends', function () {
    var b = refill([refilling('Meat', 16000)], 50000);
    b.mute.count = true;
    b.mod.plan();
    var own = b.H.queued();
    b.H.clearQueued();
    b.clock.t += b.S.core.buffing.CLAIM_MS;
    plan(b);
    own.forEach(function (q) { b.S.core.actions.step(q.params); });
    AC.drive(b.H);
    assert.strictEqual(unitsSent(b), 16000);
});

t.test('a new round of a quest gets its refill once the old one is surely over', function () {
    var b = sentAll();
    var q = b.quests[0];
    b.quests = [];
    plans(b, 4, b.api.ABSENT_MS / 2);
    b.quests = [questOf('w2', WEDDING_QUEST, [refilling('Meat', 300)])];
    plans(b, 2, 1000);
    assert.deepStrictEqual(refillsSent(b).slice(1), ['Meat 300 @700'], 'was gone');

    // Never seen as gone: the other object must stand as long.
    b = sentAll();
    q = b.quests[0];
    b.quests = [questOf('w2', WEDDING_QUEST, [refilling('Meat', 300)])];
    plans(b, 5, 10000);
    b.quests = [q];
    plans(b, 1, 10000);
    b.quests = [questOf('w2', WEDDING_QUEST, [refilling('Meat', 300)])];
    plans(b, 5, 10000);
    assert.strictEqual(applies(b).length, 1);
    plans(b, 3, 10000);
    assert.strictEqual(applies(b).length, 2);

    // Counted in full, so nothing is waited for.
    b = refill([refilling('Meat', 300)], 5000);
    plans(b, 1, 1000);
    planOnly(b);
    b.quests = [questOf('w2', WEDDING_QUEST, [refilling('Meat', 300)])];
    plans(b, 1, 1000);
    assert.strictEqual(unitsSent(b), 600);
});

// What makes an item under another name in the Rarity Provision House, as far as
// work.js asks for it. The queue is read like any other.
function rareMaker(b, order) {
    var P = b.S.core.production;
    var rare = { out: 0, most: 1, lost: [], forgot: [] };
    b.H.host.game.def('global').timedProductions_vector[RARE].push({
        name_string: order, requiresQuest: '', GetGroup: function () { return '0'; },
        GetType: function () { return order; }, GetProductionName_string: function () { return order; },
        GetProductionAmount: function () { return 1; }, GetCosts_vector: function () { return []; }
    });
    rare.makerOf = function (item) { return item === STEAK ? { type: RARE, order: order, rare: true } : false; };
    rare.look = function (entry, item, maker) { return { queued: P.queuedItemsIn(maker.type, maker.order), way: rare.out }; };
    rare.batch = function (item, maker, n) { return Math.min(n, rare.most); };
    rare.profile = function (type) {
        var p = P.profile(type);
        if (type === RARE) p.maxEntries = null;
        return p;
    };
    rare.orderDef = function (entry, item, maker, n) {
        return {
            label: 'x', category: 'quests', timeoutMs: 1000, retries: 0,
            precheck: function () { return null; },
            send: function () {
                b.w.queues[RARE].push({ type: maker.order, amount: n, produced: 0 });
                rare.sent = (rare.sent || 0) + n;
                return true;
            },
            check: function () { return true; }
        };
    };
    rare.lose = function (item) {
        rare.lost.push(item);
        rare.most = 0;
    };
    rare.forget = function (id) { rare.forgot.push(id); };
    rare.PAGES = ['0', '2'];
    b.api.rare = rare;
    return rare;
}

t.test('what only the Rarity Provision House makes goes behind its queue one order at a time, without a hold', function () {
    var b = using(STEAK, 5, 0, [yard('Mason', 500)]);
    var rare = rareMaker(b, 'RaritySteak');
    plan(b);
    assert.strictEqual(ledger(b).needs, WEDDING + '|' + STEAK + ' 1');
    assert.strictEqual(ledger(b).holds, '');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: WaitQueue');
    plans(b, 3, 60000);
    assert.strictEqual(rare.sent, 1);
    assert.strictEqual(b.w.queues[RARE].map(function (e) { return e.type; }).join(), 'Manuscript,RaritySteak');
    assert.strictEqual(notes(b, WEDDING), 'BuffApplied: Ordered');
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    // Out of the queue and still on its way, then there.
    b.w.queues[RARE].pop();
    rare.out = 1;
    plans(b, 2, 60000);
    assert.strictEqual(rare.sent, 1);
    rare.out = 0;
    rare.most = 2;
    put(b, STEAK, 1);
    plans(b, 2, 60000);
    assert.strictEqual(grids(b), '500');
    assert.strictEqual(rare.sent, 3);
    // Unknown numbers order nothing.
    b.w.queues[RARE].pop();
    rare.out = null;
    plans(b, 2, 60000);
    assert.strictEqual(rare.sent, 3);
    offAndOn(b, WEDDING);
    assert.strictEqual(rare.forgot.indexOf(WEDDING) >= 0, true);
});

t.test('a batch of the Rarity Provision House that no step counts is reported once and not made again', function () {
    var b = plain([['buffproduced', STEAK, 5]]);
    var rare = rareMaker(b, 'RaritySteak');
    plans(b, 2, 60000);
    b.w.queues[RARE].pop();
    put(b, STEAK, 1);
    plans(b, 30, 60000);
    assert.strictEqual(rare.lost.join(), STEAK);
    assert.strictEqual(rare.sent, 1);
    assert.strictEqual(notes(b, WEDDING), 'BuffProduced: NotOrderable');
});

// ---- units --------------------------------------------------------------------

function barracks(b) { return b.w.queues[0].reduce(function (n, e) { return n + e.amount; }, 0); }

// Wedding with these steps, beer and settlers for 1000 units, and no unit there.
function army(steps, opts) {
    opts = opts || {};
    if (!opts.stock) opts.stock = { Beer: 5000 };
    return plain(steps, opts);
}

t.test('a step that asks to have units trains only what the game counts as missing', function () {
    var b = army([['have', 'Recruit', 200]], {
        free: { Recruit: 30 }, held: { Recruit: 20 }, barracks: [{ type: 'Bowman', amount: 5, produced: 0 }]
    });
    plans(b, 4, 60000);
    assert.strictEqual(orderSends(b), '0: 6x25 Recruit');
    assert.strictEqual(b.w.queues[0][0].type, 'Bowman');
    assert.strictEqual(ledger(b).holds, '0');
    assert.strictEqual(notes(b, WEDDING), 'UnitOwned: Ordered');
    // The first units come out one by one, while their entry is still queued.
    b.army.free.Recruit += 24;
    plans(b, 3, 60000);
    b.army.free.Recruit -= 24;
    trained(b);
    plans(b, 3, 60000);
    assert.strictEqual(orders(b), 'Recruit 25');
    assert.strictEqual(notes(b, WEDDING), 'UnitOwned: Waiting');
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
});

t.test('an elite unit is trained in the elite barracks, one of another building not at all', function () {
    var b = army([['unitowned', 'Swordsman', 10]], { free: { Swordsman: 4 } });
    plans(b, 3);
    assert.strictEqual(orderSends(b), '8: 1x6 Swordsman');
    b = army([['have', 'ExpeditionPikeman', 10]]);
    plans(b, 3);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'UnitOwned: NotOrderable');
});

t.test('a step that asks to train units orders the rest of its count, whatever is at home', function () {
    var b = army([['train', 'Recruit', 200]], { free: { Recruit: 4000 } });
    b.quests[0].statuses[0].deltaStart = 75;
    plans(b, 3, 60000);
    assert.strictEqual(orderSends(b), '0: 5x25 Recruit');
    // The units are there before the step counts them.
    trained(b);
    plans(b, 5, 60000);
    assert.strictEqual(orders(b), 'Recruit 25');
    b.quests[0].statuses[0].deltaStart = 200;
    plans(b, 2, 60000);
    assert.strictEqual(orders(b), 'Recruit 25');
    assert.strictEqual(notes(b, WEDDING), 'UnitProduced: Waiting');
});

t.test('units to have and to hand in are trained once, and go in one payment', function () {
    var b = army([['have', 'Recruit', 200], ['pay', 'Recruit', 200]]);
    plans(b, 3, 60000);
    assert.strictEqual(orderSends(b), '0: 8x25 Recruit');
    assert.strictEqual(notes(b, WEDDING), 'UnitOwned: Ordered; Paid: Ordered');
    trained(b);
    plan(b);
    assert.strictEqual(notes(b, WEDDING), 'UnitOwned: Waiting; Paid: ToPay');
    assert.strictEqual(triggers(b, 5), '');
    close(b.quests[0], 0);
    plans(b, 3, 60000);
    assert.strictEqual(triggers(b, 5), 'w');
    assert.strictEqual(b.army.free.Recruit, 0);
    assert.strictEqual(orders(b), 'Recruit 25');
});

t.test('only free units count for a payment, and each payment takes its own', function () {
    var b = army([['pay', 'Recruit', 50], ['unitpaid', 'Recruit', 30]], { free: { Recruit: 60 }, held: { Recruit: 500 } });
    b.quests[0].triggers[1].type = 18;
    b.quests[0].triggers[1].name_string = 'Recruit';
    b.quests[0].triggers[1].amount = 30;
    plans(b, 2);
    assert.strictEqual(orderSends(b), '0: 1x20 Recruit');
});

t.test('a payment that was sent and not seen trains nothing', function () {
    var b = army([['pay', 'Recruit', 50]], { free: { Recruit: 50 } });
    b.mute.pay = true;
    plan(b);
    assert.strictEqual(triggers(b, 5), 'w');
    b.quests[0].mode = 3;
    b.army.free.Recruit = 0;
    plans(b, 3, 60000);
    assert.strictEqual(orders(b), '');
});

t.test('units already queued or found after a reload are not trained twice', function () {
    var b = army([['have', 'Recruit', 200]], { barracks: [{ type: 'Recruit', amount: 50, produced: 0 }] });
    plans(b, 2, 60000);
    assert.strictEqual(orderSends(b), '0: 6x25 Recruit');
    [['have', 'UnitOwned: Ordered'], ['pay', 'Paid: Ordered']].forEach(function (c) {
        b = army([[c[0], 'Recruit', 200]], { barracks: [{ type: 'Recruit', amount: 200, produced: 0 }] });
        plans(b, 2, 60000);
        b.w.queues[0] = [];
        plans(b, 5, 60000);
        assert.strictEqual(orders(b), '', c[0]);
        assert.strictEqual(notes(b, WEDDING), c[1]);
        b.army.free.Recruit = 200;
        plans(b, 1, 60000);
        assert.strictEqual(orders(b), '', c[0]);
    });
});

t.test('short of settlers or of a resource nothing is trained, and the row says which', function () {
    [['free', 199, 200, 'Population'], ['stock', { Beer: 999 }, { Beer: 1000 }, 'Beer']].forEach(function (c) {
        var b = army([['have', 'Recruit', 200]]);
        b.w[c[0]] = c[1];
        plans(b, 2);
        assert.strictEqual(sends(b), 0);
        assert.strictEqual(ledger(b).holds, '');
        assert.strictEqual(notes(b, WEDDING), 'UnitOwned: Short ' + c[3]);
        b.w[c[0]] = c[2];
        plan(b);
        assert.strictEqual(barracks(b), 200);
    });
    var gem = army([['have', 'Recruit', 200]], { stock: { Beer: 5000, HardCurrency: 9000 } });
    gem.army.extra = [{ name_string: 'HardCurrency', amount: 1 }];
    plans(gem, 2);
    assert.strictEqual(sends(gem), 0);
    assert.strictEqual(notes(gem, WEDDING), 'UnitOwned: NotOrderable');
});

// What the adventures module can have going on: [name, state fields].
function runStates(b) {
    var R = b.S.RunStatus;
    var away = [{ from: 1, army: { Recruit: 200 }, until: b.clock.t + 9000000 }];
    return [['none', {}], ['requested', { request: { label: 'x' } }], ['unread', { fileUnread: true }],
        ['running', { run: { status: R.Running } }], ['paused', { run: { status: R.Paused } }],
        ['stopped', { run: { status: R.Done, stopReason: 'x' } }],
        ['going home', { run: { status: R.Done, transit: away } }]];
}

function setRun(b, fields) {
    var rs = b.S.modules.adventures.state.current();
    rs.request = fields.request || null;
    rs.run = fields.run || null;
    rs.fileUnread = fields.fileUnread === true;
}

t.test('only what is queued holds units back, whoever ordered it, and no adventure run does', function () {
    [['produceditemlist', 'UnitProduced'], ['train', 'UnitProduced'], ['have', 'UnitOwned']].forEach(function (c) {
        [[0, '0: 8x25 Recruit'], [50, '0: 6x25 Recruit'], [190, '0: 1x10 Recruit'], [200, ''], [250, '']].forEach(function (q) {
            for (var i = 0; i < 7; i++) {
                var b = army([[c[0], 'Recruit', 200]], {
                    barracks: q[0] ? [{ type: 'Bowman', amount: 300, produced: 0 }, { type: 'Recruit', amount: q[0], produced: 0 }] : []
                });
                var run = runStates(b)[i];
                var name = c[0] + ', ' + q[0] + ' queued, run ' + run[0];
                setRun(b, run[1]);
                plans(b, 4, 60000);
                assert.strictEqual(orderSends(b), q[1], name);
                assert.strictEqual(notes(b, WEDDING), c[1] + ': Ordered', name);
            }
        });
    });
});

t.test('a run that begins between the look and the send does not stop an order of units', function () {
    var b = army([['have', 'Recruit', 200]]);
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    setRun(b, { run: { status: b.S.RunStatus.Running } });
    AC.drive(b.H);
    assert.strictEqual(orderSends(b), '0: 8x25 Recruit');
});

t.test('missing units to hand in are trained during a run, and handed in after it', function () {
    var b = army([['pay', 'Recruit', 200]]);
    setRun(b, { run: { status: b.S.RunStatus.Running } });
    plans(b, 2, 60000);
    assert.strictEqual(orderSends(b), '0: 8x25 Recruit');
    assert.strictEqual(notes(b, WEDDING), 'Paid: Ordered');
    trained(b);
    plans(b, 3, 60000);
    assert.strictEqual(notes(b, WEDDING), 'Paid: AfterRun');
    assert.strictEqual(triggers(b, 5), '');
    setRun(b, {});
    plans(b, 2, 60000);
    assert.strictEqual(triggers(b, 5), 'w');
    assert.strictEqual(orders(b), 'Recruit 25');
});

t.test('A New Stone part 3 trains its 200 Recruits once and closes when the game has counted them', function () {
    var STONE = 'BuffQuestNewStone';
    var id = 'ANewStone';
    var b = boot({
        on: [id], stock: { Beer: 5000 }, free: { Recruit: 4000 },
        quests: [questOf('main', STONE, [['questcomplete', STONE + '_Sub3']]),
            questOf('part', STONE + '_Sub3', [['produceditemlist', 'Recruit', 200]])]
    });
    var made = [];
    var order = b.S.core.production.order;
    b.S.core.production.order = function (item, runs) {
        made.push(item + ' ' + runs);
        return order.apply(null, arguments);
    };
    setRun(b, { run: { status: b.S.RunStatus.Running } });
    plans(b, 3, 60000);
    assert.strictEqual(made.join(), 'Recruit 200');
    assert.strictEqual(orderSends(b), '0: 8x25 Recruit');
    assert.strictEqual(notes(b, id), 'UnitProduced: Ordered');
    // The batches finish one by one, each counted a while after it left the queue.
    for (var n = 1; n <= 8; n++) {
        b.w.queues[0].shift();
        b.army.free.Recruit += 25;
        plans(b, 2, 60000);
        quest(b, 'part').statuses[0].deltaStart = n * 25;
        if (n < 8) plans(b, 2, 60000);
    }
    close(quest(b, 'part'), 0);
    plans(b, 4, 60000);
    assert.strictEqual(made.join(), 'Recruit 200');
    assert.strictEqual(triggers(b, 1), 'part,main');
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
});

t.test('a unit that cannot be read is not ordered as anything, and is ordered once it can be', function () {
    var b = army([['produceditemlist', 'Recruit', 200]]);
    var unitBase = b.S.core.army.unitBase;
    b.S.core.army.unitBase = function () { return null; };
    plans(b, 2, 60000);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'ItemsProduced: Waiting');
    b.S.core.army.unitBase = unitBase;
    plans(b, 2, 60000);
    assert.strictEqual(orderSends(b), '0: 8x25 Recruit');
});

t.test('a payment that takes units waits for an adventure run, one without units does not', function () {
    var b = army([['pay', 'Recruit', 200], ['pay', 'Bread', 100]], { free: { Recruit: 200 }, stock: { Bread: 1000 } });
    var rs = b.S.modules.adventures.state.current();
    var R = b.S.RunStatus;
    var away = [{ from: 1, army: { Recruit: 5 }, until: b.clock.t + 9000000 }];
    [{ status: R.Running }, { status: R.Paused }, { status: R.Done, stopReason: 'x' },
     { status: R.Done, transit: away }].forEach(function (run, i) {
        rs.run = run;
        plan(b);
        assert.strictEqual(sends(b), 0, 'case ' + i);
        assert.strictEqual(notes(b, WEDDING), 'Paid: AfterRun; Paid: AfterRun', 'case ' + i);
    });
    // A run that begins between the look and the send stops the payment too.
    rs.run = { status: R.Done };
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    rs.run = { status: R.Running };
    AC.drive(b.H);
    assert.strictEqual(triggers(b, 5), '');
    rs.run = { status: R.Done };
    b.clock.t += b.api.RETRY_MS;
    plans(b, 3, 60000);
    assert.strictEqual(triggers(b, 5), 'w');
    assert.strictEqual(b.army.free.Recruit, 0);

    b = army([['pay', 'Bread', 100]], { stock: { Bread: 1000 } });
    b.S.modules.adventures.state.current().run = { status: R.Running };
    plan(b);
    assert.strictEqual(triggers(b, 5), 'w');
});

// A refill step, a basket step, one that trains and one that has units, each with a full order
// and the way its batch is finished before the step counts it.
var LATE = [
    { boot: function () { return making(FISHFOOD, 200); }, order: FISHFOOD + ' 2', done: function (b) {
        b.w.queues[TYPE] = [];
        put(b, FISHFOOD, 200);
    } },
    { boot: function () { return baskets(); }, order: BASKETS + ' 25', done: function (b) {
        b.w.queues[TYPE] = [];
        put(b, BASKETS, 25);
    } },
    { boot: function () { return army([['train', 'Recruit', 20]]); }, order: 'Recruit 20', done: function (b) { trained(b); } },
    { boot: function () {
        var b = army([['have', 'Recruit', 20]]);
        b.missing = 20;
        return b;
    }, order: 'Recruit 20', done: function (b) { trained(b); } }
];

t.test('a batch that finishes during a pause and counts late is not ordered again', function () {
    // Looks before the pause: with none after the order, only the send knows of it.
    [1, 3].forEach(function (looks) {
        LATE.forEach(function (c, i) {
            var name = 'case ' + i + ', looks ' + looks;
            var b = c.boot();
            plans(b, looks, 30000);
            assert.strictEqual(orders(b), c.order, name);
            c.done(b);
            b.clock.t += 7200000;
            plans(b, 9, 60000);
            assert.strictEqual(orders(b), c.order, name);
            // Never counted: made again once ten minutes of looking are over.
            plans(b, 3, 60000);
            assert.strictEqual(orders(b), c.order + ',' + c.order, name);
        });
    });
});

t.test('an order that never went out is not taken as on its way', function () {
    var b = making(FISHFOOD, 200);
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
    plans(b, 2, 1000);
    assert.strictEqual(orders(b), FISHFOOD + ' 2');
});

t.test('the note of a step that closed long ago does not hold up the next round', function () {
    LATE.forEach(function (c, i) {
        var b = c.boot();
        plans(b, 2, 30000);
        c.done(b);
        plans(b, 2, 30000);
        b.quests[0].statuses[0].status = 1;
        b.quests[0].mode = 3;
        plans(b, 12, 60000);
        b.clock.t += 7200000;
        b.quests[0].statuses[0] = { status: 0, deltaStart: 0 };
        plans(b, 1, 1000);
        assert.strictEqual(orders(b), c.order + ',' + c.order, 'case ' + i);
    });
});

t.test('an unreadable count, troop list or queue trains nothing, and it is tried again', function () {
    [[function (b) { b.missing = NaN; }, function (b) { delete b.missing; }],
     [function (b) { b.army.free = null; }, function (b) { b.army.free = {}; }],
     [function (b) { b.saved = b.w.queues[0]; delete b.w.queues[0]; }, function (b) { b.w.queues[0] = b.saved; }]
    ].forEach(function (c, i) {
        var b = army([['have', 'Recruit', 200]]);
        c[0](b);
        plans(b, 2);
        assert.strictEqual(orders(b), '', 'case ' + i);
        c[1](b);
        plan(b);
        assert.strictEqual(barracks(b), 200, 'case ' + i);
    });
});

t.test('an unknown unit condition or making switched off trains nothing', function () {
    var b = army([['other', 'Recruit', 200]]);
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(notes(b, WEDDING), 'Unknown: Unknown step');
    b = army([['have', 'Recruit', 200], ['train', 'Recruit', 200], ['pay', 'Recruit', 200]], { settings: { produce: false } });
    plans(b, 2);
    assert.strictEqual(sends(b), 0);
    assert.strictEqual(ledger(b).needs + ledger(b).holds, '');
    assert.strictEqual(notes(b, WEDDING), 'UnitOwned: Making quest items is off; UnitProduced: Making quest items is off; ' +
        'Paid: Short of Recruit');
});

// ---- geologist searches ------------------------------------------------------------

// Wedding asking for these searches, each [task, amount, done], with these
// geologists; one with a task searches for stone.
function searches(steps, geos, opts) {
    var b = plain(steps.map(function (s) { return ['specialisttaskfinished', s[0]]; }), opts);
    var q = b.quests[0];
    steps.forEach(function (s, i) {
        q.ends[i].amount = s[1];
        q.ends[i].min = 0;
        q.statuses[i].deltaStart = s[2] || 0;
    });
    b.geos = geos || [];
    b.H.host.game.gi.mCurrentPlayerZone.GetSpecialists_vector = function () { return b.geos; };
    geoSettings(b, true, true);
    return b;
}

function geoSettings(b, enabled, stone) {
    b.H.settings.write('geologists', {
        enabled: enabled, dispatchDelay: 0, deposits: {
            Stone: { enabled: stone, max: 0 }, BronzeOre: { enabled: true, max: 0 }
        }
    });
}

function geo(b, uid, busy) {
    return b.H.specs.geologist({ name: uid, uid: uid, task: busy ? b.H.specs.task(1, 0, 1000) : null });
}

// What is asked for with these geologists out for every type, given by uid or as
// a number, and with this many sends not confirmed yet.
function wanted(b, busy, sent) {
    var uids = Array.isArray(busy) ? busy : ['g1', 'g2', 'g3', 'g4', 'g5'].slice(0, busy || 0);
    return JSON.stringify(b.api.work.openSearches(function () { return { searching: uids, sent: sent || 0 }; }));
}

t.test('the searches of open steps are summed per deposit, less those that are out', function () {
    var b = searches([['FindDepositStone', 6, 2], ['FindDepositBronzeOre', 5], ['FindDepositStone', 1]]);
    assert.strictEqual(wanted(b, 0), '{"Stone":5,"BronzeOre":5}');
    assert.strictEqual(wanted(b, 1), '{"Stone":4,"BronzeOre":4}');
    assert.strictEqual(wanted(b, 5), '{}');
    assert.strictEqual(wanted(searches([['FindDepositStone', 6, 6]]), 0), '{}');
    b = searches([['FindDepositStone', 6], ['FindDepositBronzeOre', 5]]);
    close(b.quests[0], 0);
    assert.strictEqual(wanted(b, 0), '{"BronzeOre":5}');
});

t.test('explorer searches and unknown names stay with the player', function () {
    var b = searches([['FindTreasureShort', 5], ['FindAdventureZoneShort', 2], ['FindDepositNothing', 2]]);
    plan(b);
    assert.strictEqual(wanted(b), '{}');
    assert.strictEqual(notes(b, WEDDING), [1, 2, 3].map(function () { return 'SpecialistTask: Not supported yet'; }).join('; '));
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
});

t.test('no search is asked for unless the quest runs, is on and can be read', function () {
    var one = [['FindDepositStone', 3]];
    assert.strictEqual(wanted(searches(one)), '{"Stone":3}');
    var cases = {
        unread:     function (b) { b.quests[0].mode = 2; },
        paying:     function (b) { b.quests[0].mode = 10; },
        finished:   function (b) { b.quests[0].finished = true; },
        closed:     function (b) { b.quests[0].statuses[0].status = 1; },
        noCount:    function (b) { delete b.quests[0].statuses[0].deltaStart; },
        noStatus:   function (b) { b.quests[0].statuses[0] = {}; },
        noPool:     function (b) { b.H.host.game.quests.GetQuestPool = function () { return null; }; },
        gone:       function (b) { b.quests = []; },
        off:        function (b) { change(b, WEDDING, false); },
        moduleOff:  function (b) { change(b, 'enabled', false); },
        away:       function (b) { b.S.core.zone.isHome = function () { return false; }; },
        held:       function (b) { b.S.kernel.foreign.held = function () { return 'held'; }; }
    };
    Object.keys(cases).forEach(function (k) {
        var b = searches(one);
        cases[k](b);
        assert.strictEqual(wanted(b), '{}', k);
    });
});

t.test('a quest that cannot be read does not stop the searches of another one', function () {
    var b = searches([['FindDepositStone', 3]]);
    b.quests.push(questOf('x', PANDA_QUEST, [['buffapplied', CAGE]]));
    b.quests[1].noDef = true;
    change(b, PANDA, true);
    assert.strictEqual(wanted(b), '{"Stone":3}');
});

t.test('a trigger that does not count searches asks for one at a time', function () {
    var b = searches([['FindDepositStone', 3]]);
    b.quests[0].triggers[0] = { triggerIdx: 0, type: 34, condition: 29, name_string: 'FindDepositStone', amount: 500 };
    b.quests[0].ends = [];
    assert.strictEqual(wanted(b), '{"Stone":1}');
    assert.strictEqual(wanted(b, 1), '{}');
});

t.test('a search that ended is not repeated until the game counted it, or ten minutes passed', function () {
    var b = searches([['FindDepositStone', 3]]);
    assert.strictEqual(wanted(b, 0), '{"Stone":3}');
    assert.strictEqual(wanted(b, 3), '{}');
    assert.strictEqual(wanted(b, 2), '{}');
    b.quests[0].statuses[0].deltaStart = 1;
    assert.strictEqual(wanted(b, 2), '{}');
    assert.strictEqual(wanted(b, 1), '{}');
    b.clock.t += b.api.work.ORDER_SEEN_MS - 1;
    assert.strictEqual(wanted(b, 1), '{}');
    b.clock.t += 1;
    assert.strictEqual(wanted(b, 1), '{"Stone":1}');
});

t.test('each search that ended has its own ten minutes, and a count takes the oldest', function () {
    var b = searches([['FindDepositStone', 3]]);
    var SEEN = b.api.work.ORDER_SEEN_MS;
    wanted(b, ['g1', 'g2', 'g3']);
    assert.strictEqual(wanted(b, ['g2', 'g3']), '{}');
    b.clock.t += SEEN / 2;
    assert.strictEqual(wanted(b, ['g3']), '{}');
    b.clock.t += SEEN / 2;
    assert.strictEqual(wanted(b, ['g3']), '{"Stone":1}');

    // One ended before a long pause and is counted in it, while another one ends.
    b = searches([['FindDepositStone', 3]]);
    wanted(b, ['g1', 'g2', 'g3']);
    wanted(b, ['g2', 'g3']);
    b.clock.t += 12 * SEEN;
    b.quests[0].statuses[0].deltaStart = 1;
    assert.strictEqual(wanted(b, ['g3']), '{}');
    b.clock.t += SEEN - 1;
    assert.strictEqual(wanted(b, ['g3']), '{}');
    b.clock.t += 1;
    assert.strictEqual(wanted(b, ['g3']), '{"Stone":1}');
});

t.test('a send that is confirmed is no ended search, one that is gone is', function () {
    var b = searches([['FindDepositStone', 3]]);
    assert.strictEqual(wanted(b, ['g1'], 1), '{"Stone":1}');
    assert.strictEqual(wanted(b, ['g1', 'g2'], 0), '{"Stone":1}');
    assert.strictEqual(wanted(b, ['g1', 'g2'], 1), '{}');
    // g1 came back while the last send was confirmed.
    assert.strictEqual(wanted(b, ['g2', 'g3'], 0), '{}');

    b = searches([['FindDepositStone', 3]]);
    wanted(b, ['g1'], 2);
    assert.strictEqual(wanted(b, ['g1'], 1), '{}');
});

t.test('a search that ends while another geologist is sent brings no search too many', function () {
    var b = searches([['FindDepositStone', 3]], []);
    var geologists = b.H.module('geologists');
    b.geos = [geo(b, 'g1', true), geo(b, 'g2', true)];
    // Plans, lets the queued sends go out and answers who was sent.
    function look() {
        b.H.clearQueued();
        geologists.plan();
        var sent = b.H.queued().map(function (q) { return q.params[0]; });
        sent.forEach(function (u) { b.S.core.specialists.sendGuard.note('geologists', u, u, 'Stone'); });
        b.H.clearQueued();
        b.clock.t += 60000;
        return sent.join(',');
    }
    assert.strictEqual(look(), '');
    b.geos = [geo(b, 'g1'), geo(b, 'g2', true)];
    assert.strictEqual(look(), 'g1');
    b.geos = [geo(b, 'g1', true), geo(b, 'g2')];
    assert.strictEqual(look(), '');
    assert.strictEqual(look(), '');
    b.quests[0].statuses[0].deltaStart = 2;
    assert.strictEqual(look(), '');
});

t.test('the row says why no geologist goes, or that one searches', function () {
    var b = searches([['FindDepositStone', 3]]);
    function note() {
        plan(b);
        return notes(b, WEDDING);
    }
    assert.strictEqual(note(), 'SpecialistTask: Waiting');
    assert.strictEqual(row(b, WEDDING).steps[0].work.detail, false);
    assert.strictEqual(row(b, WEDDING).steps[0].tasks, true);
    b.geos = [geo(b, 'g1', true)];
    assert.strictEqual(note(), 'SpecialistTask: Waiting true');
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Running);
    geoSettings(b, true, false);
    assert.strictEqual(note(), 'SpecialistTask: ' + b.api.work.REASON.SearchOff);
    geoSettings(b, false, true);
    assert.strictEqual(note(), 'SpecialistTask: ' + b.api.work.REASON.GeologistsOff);
    assert.strictEqual(row(b, WEDDING).state, b.S.QuestState.Blocked);
    geoSettings(b, true, true);
    delete b.quests[0].statuses[0].deltaStart;
    assert.strictEqual(note(), 'SpecialistTask: ' + b.api.work.REASON.SearchUnreadable);
    assert.strictEqual(sends(b), 0);
});

t.test('the geologists module sends for the quest although the maximum is 0, no more than are left', function () {
    var b = searches([['FindDepositStone', 3, 1]]);
    b.geos = ['g1', 'g2', 'g3', 'g4'].map(function (u) { return geo(b, u); });
    b.H.clearQueued();
    b.H.module('geologists').plan();
    assert.strictEqual(b.H.queued().map(function (q) { return q.name + ' ' + q.params[2]; }).join(', '),
        'geologists.dispatch Stone, geologists.dispatch Stone');
    b.H.clearQueued();
    close(b.quests[0], 0);
    b.H.module('geologists').plan();
    assert.strictEqual(b.H.queued().length, 0);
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
    var waits = ['ResourceProduced', 'ResourceGathered', 'ResourceOwned', 'BuildingOwned', 'UnitOwned', 'UnitProduced',
        'ItemsProduced'];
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
