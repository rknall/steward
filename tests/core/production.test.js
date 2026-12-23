'use strict';

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');

var assert = t.assert;

// A home zone with a barracks (queue 0) and an elite barracks (queue 8).
// world.queues[id] = { entries: [{ type, amount }], grid, throwOn }.
function setup(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var sent = AC.wire(H);
    var world = {
        queues: {
            0: { entries: [], grid: 111, type: 1 },
            8: { entries: [], grid: 222, type: 2 }
        },
        elite: { Rifleman: false, Marksman: true },
        costs: {
            Rifleman: [{ name_string: 'Population', amount: 1 }, { name_string: 'Gold', amount: 10 }],
            Marksman: [{ name_string: 'Population', amount: 2 }]
        },
        stock: { Gold: 1000 },
        free: 100,
        unreadable: false,
        buffs: [
            { name: 'BB_Plank', group: '3', yield: 3, costs: [{ name_string: 'Gold', amount: 5 }] },
            { name: 'BB_Fish', group: '5', yield: 2, costs: [{ name_string: 'Gold', amount: 7 }] },
            { name: 'BB_Wine', group: '11', yield: 1, costs: [{ name_string: 'Gold', amount: 9 }] }
        ],
        buffsUnreadable: false
    };
    world.queues[1] = { entries: [], grid: 333, type: 3 };
    world.queues[6] = { entries: [], grid: 666, type: 6 };
    world.queues[11] = { entries: [], grid: 1111, type: 11 };

    function queueFake(id) {
        var q = world.queues[id];
        return {
            mProductionType: q.type,
            productionBuilding: { GetGrid: function () { return q.grid; } },
            get mTimedProductions_vector() {
                if (world.unreadable) throw new Error('queue read failed');
                var out = [];
                for (var i = 0; i < q.entries.length; i++) {
                    out.push((function (e) {
                        return { GetType_string: function () { return e.type; }, GetAmount: function () { return e.amount; } };
                    }(q.entries[i])));
                }
                return out;
            }
        };
    }

    H.host.game.gi.mCurrentPlayerZone = {
        GetProductionQueue: function (id) { return world.queues[id] ? queueFake(id) : null; }
    };
    H.host.game.gi.mCurrentViewedZoneID = 77;
    H.host.game.gi.mCurrentPlayer = H.host.game.gi.mCurrentPlayer || {};
    H.host.game.getResources = function () {
        return {
            GetResourceAmount: function (name) { return world.stock[name]; },
            GetFree: function () { if (arguments.length) throw new Error('#1063'); return world.free; }
        };
    };
    sent.registerDef('MilitarySystem::cMilitaryUnitBase', {
        GetUnitBaseForType: function (name) {
            if (!(name in world.elite)) return null;
            return {
                GetIsElite: function () { return world.elite[name]; },
                GetCosts_vector: function () { return world.costs[name]; }
            };
        }
    });
    sent.registerDef('BuffSystem::cBuff', {
        GetProduceableBuffDefinitions: function () {
            if (world.buffsUnreadable) throw new Error('buff list failed');
            return world.buffs.map(function (d) {
                return {
                    GetName_string: function () { return d.name; },
                    GetGroup_string: function () { if (d.groupThrows) throw new Error('group failed'); return d.group; },
                    GetProductionAmount: function () { return d.yield; },
                    GetCosts_vector: function () { return d.costs; }
                };
            });
        }
    });
    return { H: H, S: H.Steward, P: H.Steward.core.production, sent: sent, world: world };
}

function run(b, def, onStep) {
    var results = [];
    var ok = b.S.core.actions.attempt(def, function (r) { results.push(r); });
    AC.drive(b.H, { onStep: onStep });
    return { ok: ok, results: results };
}

// Lands every sent message in the matching queue, like the server would.
function deliver(b) {
    var m = b.sent.messages;
    for (var i = 0; i < m.length; i++) {
        var vo = m[i].data;
        var q = b.world.queues[0];
        for (var id in b.world.queues) {
            if (b.world.queues[id].grid === vo.buildingGrid) q = b.world.queues[id];
        }
        q.entries.push({ type: vo.type_string, amount: vo.amount * vo.stacks });
    }
    b.sent.messages.length = 0;
}

t.test('stacks splits 60 into 25, 25 and 10', function () {
    var b = setup();
    // Arrays come from the harness context, so compare their JSON.
    assert.strictEqual(JSON.stringify(b.P.stacks(60, 25)), '[{"amount":25,"count":2},{"amount":10,"count":1}]');
    assert.strictEqual(JSON.stringify(b.P.stacks(50, 25)), '[{"amount":25,"count":2}]');
    assert.strictEqual(JSON.stringify(b.P.stacks(7, 25)), '[{"amount":7,"count":1}]');
    assert.strictEqual(b.P.stacks(0, 25).length, 0);
    assert.strictEqual(b.P.stacks(2.5, 25).length, 0);
});

t.test('elite units use queue 8', function () {
    var b = setup();
    assert.strictEqual(b.P.queueIdFor('Rifleman'), 0);
    assert.strictEqual(b.P.queueIdFor('Marksman'), 8);
    assert.strictEqual(b.P.queueIdFor('Unknown'), null);
    b.world.queues[8].entries.push({ type: 'Marksman', amount: 4 });
    b.world.queues[8].entries.push({ type: 'Other', amount: 9 });
    assert.strictEqual(b.P.queued('Marksman'), 4);
    assert.strictEqual(b.P.queued('Rifleman'), 0);
});

t.test('population shortfall is exact and floored', function () {
    var b = setup();
    assert.strictEqual(b.P.populationShortfall([{ population: 1, count: 30 }, { population: 2, count: 10 }], 20), 30);
    assert.strictEqual(b.P.populationShortfall([{ population: 1, count: 5 }], 20), 0);
    assert.strictEqual(b.P.populationShortfall([{ population: 1, count: 5 }], null), null);
    assert.strictEqual(b.P.populationCost('Marksman'), 2);
});

t.test('population cost follows core.resources.POPULATION', function () {
    var b = setup();
    b.world.elite.Scout = false;
    b.world.costs.Scout = [{ name_string: 'Manpower', amount: 3 }];
    b.world.free = 1;
    b.world.stock.Manpower = 100;
    var original = b.S.core.resources.POPULATION;
    try {
        assert.strictEqual(b.P.populationCost('Scout'), 0);
        assert.strictEqual(b.P.shortfalls('Scout', 5).length, 0);

        b.S.core.resources.POPULATION = 'Manpower';
        assert.strictEqual(b.P.populationCost('Scout'), 3);
        var missing = b.P.shortfalls('Scout', 5);
        assert.strictEqual(missing.length, 1);
        assert.strictEqual(missing[0].name, 'Manpower');
        assert.strictEqual(missing[0].need, 15);
        assert.strictEqual(missing[0].have, 1);
    } finally {
        b.S.core.resources.POPULATION = original;
    }
});

t.test('order refuses when unaffordable', function () {
    var b = setup();
    b.world.free = 3;
    var r = run(b, b.P.order('Rifleman', 5));
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Refused);
    assert.strictEqual(r.results[0].sends, 0);
    assert.strictEqual(b.sent.messages.length, 0);

    // A failed stock read is unaffordable, not free.
    var c = setup();
    c.world.stock = {};
    var r2 = run(c, c.P.order('Rifleman', 5));
    assert.strictEqual(r2.results[0].status, c.S.ActionResult.Refused);
    assert.strictEqual(c.sent.messages.length, 0);
});

t.test('order refuses a missing queue, an unknown unit and a bad amount', function () {
    var b = setup();
    delete b.world.queues[0];
    assert.strictEqual(run(b, b.P.order('Rifleman', 5)).results[0].status, b.S.ActionResult.Refused);

    var c = setup();
    assert.strictEqual(run(c, c.P.order('Ghost', 5)).results[0].status, c.S.ActionResult.Refused);
    assert.strictEqual(run(c, c.P.order('Rifleman', 0)).results[0].status, c.S.ActionResult.Refused);
    assert.strictEqual(run(c, c.P.order('Rifleman', 1.5)).results[0].status, c.S.ActionResult.Refused);
    assert.strictEqual(c.sent.messages.length, 0);
});

t.test('order refuses when the queue cannot be read', function () {
    var b = setup();
    b.world.unreadable = true;
    var r = run(b, b.P.order('Rifleman', 5));
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Refused);
    assert.strictEqual(r.results[0].reason, 'production queue unreadable');
    assert.strictEqual(r.results[0].sends, 0);
    assert.strictEqual(b.sent.messages.length, 0);
});

t.test('order does not verify while the queue cannot be read', function () {
    var b = setup();
    var r = run(b, b.P.order('Rifleman', 5), function (n) {
        if (n === 1) { deliver(b); b.world.unreadable = true; }
    });
    // The first send lands, but every later read fails: not observed, and the
    // retry refuses to send blind, so the order fails after exactly one send.
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.strictEqual(r.results[0].sends, 1);
    assert.strictEqual(b.sent.messages.length, 0);
});

t.test('order sends nothing when the queue\'s production type is not a number', function () {
    var b = setup();
    b.world.queues[0].type = 'x';
    run(b, b.P.order('Rifleman', 10));
    assert.strictEqual(b.sent.messages.length, 0);
});

t.test('order sends one message per stack shape with the building grid', function () {
    var b = setup();
    var r = run(b, b.P.order('Rifleman', 60), function (n) { if (n === 1) deliver(b); });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(r.results[0].sends, 1);
    // deliver() consumed the messages; replay the order to inspect them.
    var c = setup();
    c.world.free = 1000;
    run(c, c.P.order('Marksman', 60));
    var m = c.sent.messages;
    assert.strictEqual(m.length, 4);
    assert.strictEqual(m[0].id, 91);
    assert.strictEqual(m[0].zone, 77);
    assert.strictEqual(m[0].data.voName, 'dTimedProductionVO');
    assert.strictEqual(m[0].data.type_string, 'Marksman');
    assert.strictEqual(m[0].data.productionType, 2);
    assert.strictEqual(m[0].data.buildingGrid, 222);
    assert.strictEqual(m[0].data.amount, 25);
    assert.strictEqual(m[0].data.stacks, 2);
    assert.strictEqual(m[1].data.amount, 10);
    assert.strictEqual(m[1].data.stacks, 1);
});

t.test('a retry orders only the remainder', function () {
    var b = setup();
    b.world.queues[0].entries.push({ type: 'Rifleman', amount: 3 });
    var seen = [];
    var r = run(b, b.P.order('Rifleman', 50), function (n) {
        // Part of the first order arrives, the rest does not.
        if (n === 1) {
            b.world.queues[0].entries.push({ type: 'Rifleman', amount: 20 });
            seen.push(b.sent.messages.length);
        }
    });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.strictEqual(r.results[0].sends, 2);
    var m = b.sent.messages;
    // First send: 50 as two stacks of 25. Retry: 50 - 20 = 30 as 25 + 5.
    assert.strictEqual(seen[0], 1);
    assert.strictEqual(m.length, 3);
    assert.strictEqual(m[1].data.amount, 25);
    assert.strictEqual(m[1].data.stacks, 1);
    assert.strictEqual(m[2].data.amount, 5);
    assert.strictEqual(m[2].data.stacks, 1);
});

t.test('a late first order verifies on the retry without a second send', function () {
    var b = setup();
    var r = run(b, b.P.order('Rifleman', 10), function (n) {
        if (n === 1) deliver(b);
    });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(r.results[0].sends, 1);
});

// Units the messages from index from on order.
function ordered(b, from) {
    return b.sent.messages.slice(from || 0).reduce(function (sum, m) {
        return sum + m.data.amount * m.data.stacks;
    }, 0);
}

t.test('a queue count below the baseline never raises the order above n', function () {
    var b = setup();
    b.world.free = 1000;
    b.world.stock.Gold = 100000;
    b.world.queues[0].entries.push({ type: 'Rifleman', amount: 1506 });
    var def = b.P.order('Rifleman', 241);
    var send = def.send;
    def.send = function (base) {
        b.world.queues[0].entries[0].amount = 1405;
        return send.call(def, base);
    };
    def.retries = 0;
    b.H.clearLogs();
    run(b, def);
    assert.strictEqual(ordered(b), 241);
    var lines = b.H.logs().filter(function (l) {
        return l.category === 'production' && String(l.args[0]).indexOf('below the 1506 before the order') !== -1;
    });
    assert.strictEqual(lines.length, 1);
});

t.test('a retry after an older entry left the queue orders at most n', function () {
    var b = setup();
    b.world.queues[0].entries.push({ type: 'Rifleman', amount: 100 });
    var firstSend = 0;
    var r = run(b, b.P.order('Rifleman', 50), function (n) {
        // The older entry ends and nothing of the first order arrives.
        if (n === 1) {
            firstSend = b.sent.messages.length;
            b.world.queues[0].entries.length = 0;
        }
    });
    assert.strictEqual(r.results[0].sends, 2);
    assert.strictEqual(ordered(b, firstSend), 50);
});

t.test('a queue unreadable at the first send sends nothing and refuses', function () {
    var b = setup();
    var def = b.P.order('Rifleman', 5);
    var send = def.send;
    def.send = function (base) {
        b.world.unreadable = true;
        return send.call(def, base);
    };
    var r = run(b, def);
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Refused);
    assert.strictEqual(r.results[0].reason, b.S.core.actions.NOT_SENT);
    assert.strictEqual(r.results[0].sends, 0);
    assert.strictEqual(b.sent.messages.length, 0);
});

t.test('the unreadable queue refusal is registered as a failed read', function () {
    var b = setup();
    assert.strictEqual(typeof b.P.QUEUE_UNREADABLE, 'string');
    assert.strictEqual(b.S.kernel.read.isReadRefusal(b.P.QUEUE_UNREADABLE), true);
    b.world.unreadable = true;
    var r = run(b, b.P.order('Rifleman', 5));
    assert.strictEqual(r.results[0].reason, b.P.QUEUE_UNREADABLE);
});

t.test('jointShortfalls reports units that fit alone but not together', function () {
    var b = setup();
    b.world.free = 10;
    assert.strictEqual(b.P.jointShortfalls([{ unit: 'Marksman', count: 5 }]).length, 0);
    assert.strictEqual(b.P.jointShortfalls([{ unit: 'Rifleman', count: 10 }]).length, 0);
    var joint = b.P.jointShortfalls([{ unit: 'Marksman', count: 5 }, { unit: 'Rifleman', count: 5 }]);
    assert.strictEqual(joint.length, 1);
    assert.strictEqual(joint[0].name, 'Population');
    assert.strictEqual(joint[0].need, 15);
    assert.strictEqual(joint[0].have, 10);
});

t.test('jointShortfalls returns null when a cost is unreadable; shortfalls answers as before', function () {
    var b = setup();
    assert.strictEqual(b.P.jointShortfalls([{ unit: 'Rifleman', count: 1 }, { unit: 'Nobody', count: 1 }]), null);
    b.world.free = 3;
    var one = b.P.shortfalls('Rifleman', 5);
    assert.strictEqual(one.length, 1);
    assert.strictEqual(one[0].name, 'Population');
    assert.strictEqual(one[0].need, 5);
    assert.strictEqual(one[0].have, 3);
    assert.strictEqual(b.P.shortfalls('Nobody', 1), null);
});

function entryLogs(b) {
    return b.H.logs().filter(function (l) {
        return l.category === 'production' && String(l.args[0]).indexOf('queue entry') === 0;
    });
}

t.test('a buff is queued by its group: other -> 1, 5 -> 6, 11 -> 11', function () {
    var b = setup();
    assert.strictEqual(b.P.queueIdFor('BB_Plank'), 1);
    assert.strictEqual(b.P.queueIdFor('BB_Fish'), 6);
    assert.strictEqual(b.P.queueIdFor('BB_Wine'), 11);
    assert.strictEqual(b.P.queueIdFor('Rifleman'), 0);
    assert.strictEqual(b.P.queueIdFor('Nothing'), null);
});

t.test('isProduceable is true, false or null', function () {
    var b = setup();
    assert.strictEqual(b.P.isProduceable('BB_Fish'), true);
    assert.strictEqual(b.P.isProduceable('Rifleman'), false);
    assert.strictEqual(b.P.isProduceable('Nothing'), false);
    b.world.buffsUnreadable = true;
    assert.strictEqual(b.P.isProduceable('BB_Fish'), null);
    assert.strictEqual(b.P.queueIdFor('BB_Fish'), null);
});

t.test('a buff whose group cannot be read has no queue and warns', function () {
    var b = setup();
    b.world.buffs[0].groupThrows = true;
    b.H.clearLogs();
    assert.strictEqual(b.P.queueIdFor('BB_Plank'), null);
    assert.strictEqual(b.P.isProduceable('BB_Plank'), true);
    var w = b.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'production' && String(l.args[0]) === 'GetGroup_string(BB_Plank) unreadable';
    });
    assert.strictEqual(w.length, 1);
    assert.strictEqual(b.P.queueIdFor('BB_Fish'), 6);
});

t.test('yieldOf: unit 1, buff its production amount, bad amount null', function () {
    var b = setup();
    assert.strictEqual(b.P.yieldOf('Rifleman'), 1);
    assert.strictEqual(b.P.yieldOf('BB_Plank'), 3);
    b.world.buffs[0].yield = 0;
    assert.strictEqual(b.P.yieldOf('BB_Plank'), null);
    b.world.buffs[0].yield = 'x';
    assert.strictEqual(b.P.yieldOf('BB_Plank'), null);
    assert.strictEqual(b.P.yieldOf('Nothing'), null);
});

t.test('queuedItems is runs times yield', function () {
    var b = setup();
    b.world.queues[1].entries.push({ type: 'BB_Plank', amount: 4 });
    b.world.queues[1].entries.push({ type: 'Other', amount: 9 });
    assert.strictEqual(b.P.queued('BB_Plank'), 4);
    assert.strictEqual(b.P.queuedItems('BB_Plank'), 12);
    b.world.queues[0].entries.push({ type: 'Rifleman', amount: 5 });
    assert.strictEqual(b.P.queuedItems('Rifleman'), 5);
    b.world.buffs[0].yield = 0;
    assert.strictEqual(b.P.queuedItems('BB_Plank'), null);
});

t.test('onTheWay counts what neither the queue nor the stock shows yet', function () {
    var P = setup().P;
    var rec = { count: 5, queued: 2, stock: 10 };
    assert.strictEqual(P.onTheWay(rec, 2, 10), 5, 'not in the queue yet');
    assert.strictEqual(P.onTheWay(rec, 7, 10), 0, 'all queued');
    assert.strictEqual(P.onTheWay(rec, 5, 10), 2, 'the earlier order left the queue');
    assert.strictEqual(P.onTheWay(rec, 5, 12), 0);
    assert.strictEqual(P.onTheWay(rec, 0, 13), 4);
    assert.strictEqual(P.onTheWay(rec, 0, 17), 0);
    assert.strictEqual(P.onTheWay(rec, 0, 4), 7, 'used stock does not count as arrived or missing');
    assert.strictEqual(P.onTheWay(rec, 20, 30), 0);
    [null, undefined, NaN, '3'].forEach(function (bad) {
        assert.strictEqual(P.onTheWay(rec, bad, 10), null);
        assert.strictEqual(P.onTheWay(rec, 2, bad), null);
        ['count', 'queued', 'stock'].forEach(function (k) {
            var r = { count: 5, queued: 2, stock: 10 };
            r[k] = bad;
            assert.strictEqual(P.onTheWay(r, 2, 10), null, k);
        });
    });
    assert.strictEqual(P.ORDER_LOST_MS, 600000);
});

t.test('the queue entry line is logged once per buff and never for a unit', function () {
    var b = setup();
    b.world.queues[1].entries.push({ type: 'BB_Plank', amount: 4 });
    b.world.queues[6].entries.push({ type: 'BB_Fish', amount: 1 });
    b.world.queues[0].entries.push({ type: 'Rifleman', amount: 5 });
    b.H.clearLogs();
    b.P.queued('BB_Plank');
    b.P.queued('BB_Plank');
    b.P.queued('Rifleman');
    b.P.queued('BB_Fish');
    var lines = entryLogs(b);
    assert.strictEqual(lines.length, 2);
    assert.strictEqual(lines[0].args[0], 'queue entry BB_Plank: GetAmount 4, yield 3');
    assert.strictEqual(lines[1].args[0], 'queue entry BB_Fish: GetAmount 1, yield 2');
});

t.test('the queue entry line prints the buff by its host name with the key', function () {
    var b = setup();
    b.world.queues[1].entries.push({ type: 'BB_Plank', amount: 4 });
    b.H.host.loca.GetText = function (c, k) { return c === 'RES' ? 'T:' + k : k; };
    b.H.clearLogs();
    assert.strictEqual(b.P.queued('BB_Plank'), 4);
    assert.strictEqual(b.P.queued('BB_Plank'), 4);
    var lines = entryLogs(b);
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(lines[0].args[0], 'queue entry T:BB_Plank (BB_Plank): GetAmount 4, yield 3');
});

t.test('costs of a buff come from its definition, per run', function () {
    var b = setup();
    assert.strictEqual(JSON.stringify(b.P.costs('BB_Fish')), '[{"name":"Gold","amount":7}]');
    assert.strictEqual(b.P.costs('Nothing'), null);
    assert.strictEqual(b.P.shortfalls('BB_Fish', 200).length, 1);
    assert.strictEqual(b.P.shortfalls('BB_Fish', 10).length, 0);
});

t.test('order of a buff sends message 91 to its queue building in stacks of 25', function () {
    var b = setup();
    var r = run(b, b.P.order('BB_Plank', 30));
    var m = b.sent.messages;
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.strictEqual(m[0].id, 91);
    assert.strictEqual(m[0].data.type_string, 'BB_Plank');
    assert.strictEqual(m[0].data.buildingGrid, 333);
    assert.strictEqual(m[0].data.productionType, 3);
    assert.strictEqual(m[0].data.amount, 25);
    assert.strictEqual(m[0].data.stacks, 1);
    assert.strictEqual(m[1].data.amount, 5);

    var c = setup();
    var v = run(c, c.P.order('BB_Wine', 3), function (n) { if (n === 1) deliver(c); });
    assert.strictEqual(v.results[0].status, c.S.ActionResult.Verified);
    assert.strictEqual(c.world.queues[11].entries[0].type, 'BB_Wine');
});

// Fakes the star-menu stock of a buff over a local map; orderIn reads it
// through core.production.stockOf at call time. A null value reads as an
// unreadable menu.
function fakeStock(b, map) {
    b.S.core.buffs.stock = function (item) {
        return item in map ? map[item] : null;
    };
}

t.test('a buff order the queue never shows verifies on the star-menu stock rise', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStock(b, stock);
    var r = run(b, b.P.order('BB_Plank', 2), function (n) {
        // The entry finished before any poll saw it: 2 runs of 3 items.
        if (n === 1) stock.BB_Plank = 6;
    });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(r.results[0].sends, 1);
    var m = b.sent.messages;
    assert.strictEqual(m.length, 1);
    assert.strictEqual(m[0].data.amount, 2);
    assert.strictEqual(m[0].data.stacks, 1);
});

t.test('a partial stock rise retries only the rest', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStock(b, stock);
    var r = run(b, b.P.order('BB_Plank', 2), function (n) {
        if (n === 1) stock.BB_Plank = 3;
    });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.strictEqual(r.results[0].sends, 2);
    var m = b.sent.messages;
    assert.strictEqual(m.length, 2);
    assert.strictEqual(m[0].data.amount, 2);
    assert.strictEqual(m[1].data.amount, 1);
});

t.test('an unreadable star menu verifies on the queue only', function () {
    var b = setup();
    fakeStock(b, {});
    var r = run(b, b.P.order('BB_Plank', 2), function (n) { if (n === 1) deliver(b); });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);

    var c = setup();
    fakeStock(c, {});
    var f = run(c, c.P.order('BB_Plank', 2));
    assert.strictEqual(f.results[0].status, c.S.ActionResult.Failed);
    assert.strictEqual(c.sent.messages.length, 1);
});

// As fakeStock, but the first calls return the values of reads in order, to
// drop single reads the way the live bridge does.
function fakeStockReads(b, reads, map) {
    var left = reads.slice();
    fakeStock(b, map);
    var fromMap = b.S.core.buffs.stock;
    b.S.core.buffs.stock = function (item) {
        return left.length ? left.shift() : fromMap(item);
    };
}

t.test('a null first stock read is read again and the delivery verifies', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStockReads(b, [null, 0], stock);
    var r = run(b, b.P.order('BB_Plank', 2), function (n) {
        if (n === 1) stock.BB_Plank = 6;
    });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Verified);
    assert.strictEqual(r.results[0].sends, 1);
    assert.strictEqual(b.sent.messages.length, 1);
});

t.test('stock already there before the send does not verify the order', function () {
    var b = setup();
    fakeStockReads(b, [null, 5], { BB_Plank: 5 });
    var r = run(b, b.P.order('BB_Plank', 1));
    assert.notStrictEqual(r.results[0].status, b.S.ActionResult.Verified);
});

t.test('a stock first read after the send is no baseline and is not sent again', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStockReads(b, [null, null], stock);
    var r = run(b, b.P.order('BB_Plank', 2), function (n) {
        if (n === 1) stock.BB_Plank = 6;
    });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.ok(r.results[0].reason.indexOf('retry refused') !== -1, r.results[0].reason);
    assert.strictEqual(b.sent.messages.length, 1);
});

t.test('a buff order is not retried once its stock turns unreadable', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStock(b, stock);
    var r = run(b, b.P.order('BB_Plank', 2), function (n) {
        if (n === 1) delete stock.BB_Plank;
    });
    assert.strictEqual(r.results[0].status, b.S.ActionResult.Failed);
    assert.strictEqual(b.sent.messages.length, 1);
});

t.test('a reread stock does not count while the item was already queued', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStockReads(b, [null, 0], stock);
    b.world.queues[1].entries.push({ type: 'BB_Plank', amount: 1 });
    var r = run(b, b.P.order('BB_Plank', 2), function (n) {
        if (n === 1) stock.BB_Plank = 6;
    });
    assert.notStrictEqual(r.results[0].status, b.S.ActionResult.Verified);
});

t.test('a unit order is still retried: the stock guard is for buffs only', function () {
    var b = setup();
    var r = run(b, b.P.order('Rifleman', 1));
    assert.strictEqual(r.results[0].sends, 2);
});

t.test('a stock read again before the send is logged and used', function () {
    var b = setup();
    fakeStockReads(b, [null, 0], { BB_Plank: 0 });
    var def = b.P.order('BB_Plank', 2);
    b.H.clearLogs();
    assert.strictEqual(def.baseline().stock, 0);
    var lines = b.H.logs().filter(function (l) {
        return l.category === 'production' && l.args.join(' ').indexOf('read again') !== -1;
    });
    assert.strictEqual(lines.length, 1);
});

t.test('a stock rise does not count while the item was already queued', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStock(b, stock);
    // An older entry may be the one that delivered, so the rise proves nothing.
    b.world.queues[1].entries.push({ type: 'BB_Plank', amount: 1 });
    var r = run(b, b.P.order('BB_Plank', 2), function (n) {
        if (n === 1) stock.BB_Plank = 6;
    });
    assert.notStrictEqual(r.results[0].status, b.S.ActionResult.Verified);
});

t.test('the describe line of a buff order shows the stock, a unit order does not', function () {
    var b = setup();
    var stock = { BB_Plank: 0 };
    fakeStock(b, stock);
    var def = b.P.order('BB_Plank', 2);
    var base = def.baseline();
    stock.BB_Plank = 6;
    assert.strictEqual(def.describe(base), 'queued 0 -> 0, stock 0 -> 6');

    var u = b.P.order('Rifleman', 2);
    var text = u.describe(u.baseline());
    assert.strictEqual(text, 'queued 0 -> 0');
    assert.ok(text.indexOf('stock') === -1);
});
