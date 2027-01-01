'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

// A booted steward whose production, building and buff readers are replaced
// by a small world, so each case states only the host facts it needs.
//   world.types:   [{ type, buildings: [{ name, grid, level }] }]
//   world.entries: type -> [{ item, finished, remainingMs }], or null (unreadable)
//   world.queued:  'type|item' -> runs in the queue
//   world.costs:   item -> [{ name, amount }] per run
//   world.res:     resource -> amount
//   world.buffStock, world.block (grid -> reason), world.noMatch (buff names)
//   world.buffed:  grid -> true/false/null (hasProductionBuff; absent is false)
//   world.buffName: grid -> name of the running buff (display only)
//   world.state:   grid -> production state (absent is 0, producing)
//   world.unproducible: 'type|item' -> true or null (isProducible's answer;
//                  absent items are producible)
//   world.star:    item -> amount where its runs arrive, null (unreadable) or
//                  'throw'; absent is 0
//   world.arrival: item -> arrivalOf's answer (false, null) or 'throw'; absent
//                  is a star entry, for books the mayor's house
//   world.reads:   every arrivalOf and madeStock call, as [reader, type, item]
// o.raw writes that settings object as is instead of the current shape, and
// o.beforeBoot(env) runs just before the module boots.
function setup(o) {
    o = o || {};
    var H = harness.boot();
    var S = H.Steward;
    var world = {
        home:      true,
        types:     o.types || [],
        entries:   o.entries || {},
        queued:    o.queued || {},
        costs:     o.costs || {},
        res:       o.res || {},
        buffStock: o.buffStock || {},
        block:     o.block || {},
        noMatch:   o.noMatch || {},
        unproducible: o.unproducible || {},
        star:      o.star || {},
        arrival:   o.arrival || {},
        reads:     [],
        buffed:    o.buffed || {},
        buffName:  o.buffName || {},
        state:     o.state || {},
        attempts:  [],
        orders:    [],
        sends:     [],
        sendResult: true
    };
    var P = S.core.production;
    P.queueTypes = function () {
        if (!world.home) return [];
        return world.types.map(function (tp) {
            var pr = P.profile(tp.type);
            return { type: tp.type, enumName: null, kind: pr.kind, buildings: tp.buildings.slice() };
        });
    };
    // Every world type has a readable queue.
    P.queueOf = function (type) {
        if (!world.home) return null;
        for (var t2 = 0; t2 < world.types.length; t2++) {
            if (world.types[t2].type === type) return { mProductionType: type };
        }
        return null;
    };
    // An own key holding null is an unreadable queue.
    P.entries = function (type) {
        if (Object.prototype.hasOwnProperty.call(world.entries, type) && world.entries[type] === null) return null;
        return (world.entries[type] || []).slice();
    };
    P.queuedIn = function (type, item) { return world.queued[type + '|' + item] || 0; };
    P.yieldIn = function () { return 1; };
    P.stockOf = function (type, item) { return world.res[item] || 0; };
    P.itemInfo = function (type, item) { return { costs: world.costs[item] || [], yield: 1 }; };
    P.isProducible = function (type, item) {
        var k = type + '|' + item;
        if (!Object.prototype.hasOwnProperty.call(world.unproducible, k)) return true;
        return world.unproducible[k] === null ? null : false;
    };
    P.arrivalOf = function (type, item) {
        world.reads.push(['arrivalOf', type, item]);
        if (Object.prototype.hasOwnProperty.call(world.arrival, item)) {
            if (world.arrival[item] === 'throw') throw new Error('arrival of ' + item);
            return world.arrival[item];
        }
        if (P.profile(type).kind === S.ProductionKind.Books) return { star: false, type: null, resource: item };
        return { star: true, type: item, resource: '' };
    };
    P.madeStock = function (item, type) {
        world.reads.push(['madeStock', type, item]);
        if (!Object.prototype.hasOwnProperty.call(world.star, item)) return 0;
        if (world.star[item] === 'throw') throw new Error('amount of ' + item);
        return world.star[item];
    };
    P.jointShortfalls = function (list) {
        var need = {};
        for (var i = 0; i < list.length; i++) {
            var cs = world.costs[list[i].unit] || [];
            for (var j = 0; j < cs.length; j++) {
                need[cs[j].name] = (need[cs[j].name] || 0) + cs[j].amount * list[i].count;
            }
        }
        var out = [];
        for (var n in need) {
            var have = world.res[n] || 0;
            if (have < need[n]) out.push({ name: n, need: need[n], have: have });
        }
        return out;
    };
    P.orderIn = function (type, item, n, opts) {
        var def = {
            label: 'order ' + n + ' ' + item + ' (queue ' + type + ')',
            send: function (base) { world.sends.push(base); return world.sendResult; }
        };
        world.orders.push({ type: type, item: item, n: n, opts: opts, def: def });
        return def;
    };
    P.complete = function (type) { return { label: 'complete queue ' + type }; };

    var B = S.core.buildings;
    var byName = {};
    for (var i = 0; i < world.types.length; i++) {
        var bs = world.types[i].buildings;
        for (var j = 0; j < bs.length; j++) {
            (byName[bs[j].name] = byName[bs[j].name] || []).push(bs[j]);
        }
    }
    B.byName = function (name) { return (byName[name] || []).slice(); };
    B.grid = function (b) { return b.grid; };
    B.level = function (b) { return b.level; };
    B.name = function (b) { return b.name; };
    B.buffBlock = function (b) { return world.block[b.grid] || null; };
    B.hasProductionBuff = function (b) {
        return Object.prototype.hasOwnProperty.call(world.buffed, b.grid) ? world.buffed[b.grid] : false;
    };
    B.productionBuffInfo = function (b) {
        if (world.buffed[b.grid] !== true) return null;
        return { name: world.buffName[b.grid] || null, remainingMs: 60000 };
    };
    B.productionState = function (b) {
        return Object.prototype.hasOwnProperty.call(world.state, b.grid) ? world.state[b.grid] : 0;
    };
    B.PRODUCING_STATE = 0;
    S.core.buffs.queueBuffMatch = function (buff) { return !world.noMatch[buff]; };
    S.core.buffs.stock = function (buff) {
        return Object.prototype.hasOwnProperty.call(world.buffStock, buff) ? world.buffStock[buff] : 5;
    };
    S.core.resources.amount = function (name) { return world.res[name] || 0; };
    S.core.actions.attempt = function (def, onDone) {
        world.attempts.push({ def: def, onDone: onDone });
        return true;
    };

    if (o.raw) {
        H.settings.write('production', o.raw);
    } else if (!o.fresh) {
        var s = { enabled: true, actionDelay: 100, ordersPerPass: 2, buffsPerPass: 2,
                  standing: true, buffs: true, bookComplete: false, settingsVersion: 2,
                  buildings: o.buildings || {} };
        for (var k in (o.extra || {})) s[k] = o.extra[k];
        H.settings.write('production', s);
    }

    var env = { T: 1000000, H: H, S: S, world: world };
    var mod = S.modules.production;
    mod.orderBreaker.clock = function () { return env.T; };
    mod.buffEngine.breaker.clock = function () { return env.T; };
    S.core.production.demand.clock = function () { return env.T; };
    env.mod = mod;
    env.reg = H.module('production');
    env.plan = function () {
        H.clearQueued();
        env.reg.plan({ zone: { isHome: true } });
        return H.queued();
    };
    env.handlers = {};
    var q = S.kernel.queue;
    var orig = q.action;
    q.action = function (name, fn) {
        env.handlers[name] = fn;
        return orig.apply(q, arguments);
    };
    if (o.beforeBoot) o.beforeBoot(env);
    env.reg.boot();
    q.action = orig;
    return env;
}

// One building row in the current shape, switched on unless told otherwise.
function row(item, items, buff, enabled) {
    return { item: item || '', items: items || 1, buff: buff || '', enabled: enabled !== false };
}

function named(list, name) {
    return list.filter(function (e) { return e.name === name; });
}

function logsOf(env, level, text) {
    return env.H.logs().filter(function (l) {
        return l.level === level && l.category === 'production' && l.args.join(' ').indexOf(text) >= 0;
    });
}

function debugs(env, text) {
    return logsOf(env, 'debug', text);
}

function ownNeeds(env) {
    return env.S.core.production.demand.list().filter(function (n) { return n.owner === 'production'; });
}

// Ends the last captured attempt with the given result.
function finish(env, status, extra) {
    var a = env.world.attempts[env.world.attempts.length - 1];
    var r = { status: env.S.ActionResult[status], label: a.def.label, reason: '', sends: 1 };
    for (var k in (extra || {})) r[k] = extra[k];
    a.onDone(r);
}

var BARRACKS = [{ name: 'Barracks', grid: 11, level: 3 }];
var BOOKBINDER = [{ name: 'Bookbinder', grid: 22, level: 1 }];
var MAYORHOUSE = [{ name: 'Mayorhouse', grid: 44, level: 1 }];

t.test('isReady: false when disabled or off home, true when enabled at home', function () {
    var env = setup();
    assert.strictEqual(env.reg.isReady({ zone: { isHome: true } }), true);
    assert.strictEqual(env.reg.isReady({ zone: { isHome: false } }), false);
    var s = env.H.settings.read('production');
    s.enabled = false;
    env.H.settings.write('production', s);
    assert.strictEqual(env.reg.isReady({ zone: { isHome: true } }), false);
});

t.test('phases run in order: complete, automatic queues, reapply; the buff rides on the order', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS },
                { type: 2, buildings: BOOKBINDER },
                { type: 30, buildings: [{ name: 'Workshop', grid: 30, level: 1 }] }],
        entries: { 2: [{ item: 'Manuscript', finished: true }], 30: [{ item: 'Sword', finished: false }] },
        costs: { Rifleman: [{ name: 'Gold', amount: 1 }] },
        res: { Gold: 100 },
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff'), Bookbinder: row(''),
                     Workshop: row('', 1, 'WorkBuff') },
        extra: { bookComplete: true }
    });
    var q = env.plan();
    assert.deepStrictEqual(q.map(function (e) { return e.name; }),
        ['production.complete', 'production.order', 'production.rebuff']);
    assert.deepStrictEqual(plain(q[0].params), [2]);
    assert.deepStrictEqual(plain(q[1].params), [0, 'Rifleman', 5, 5, 'Barracks', 'BarBuff']);
    assert.deepStrictEqual(plain(q[2].params), [30, 'Workshop', 'WorkBuff']);
    assert.deepStrictEqual(q.map(function (e) { return e.delay; }), [0, 100, 100]);
});

// --- migration ---------------------------------------------------------

function oldShape(buildings, extra) {
    var s = { enabled: true, actionDelay: 100, ordersPerPass: 2, buffsPerPass: 2,
              standing: true, buffs: true, bookComplete: false, buildings: buildings };
    for (var k in (extra || {})) s[k] = extra[k];
    return s;
}

t.test('migration: old rows become items and enabled; the switch follows item+amount or a buff', function () {
    var env = setup({ raw: oldShape({
        Barracks:       { item: 'X', amount: 3, stack: 0, buff: '' },
        Workshop:       { item: '', amount: 0, stack: 0, buff: 'WorkBuff' },
        Forge:          { item: '', amount: 0, stack: 0, buff: '' },
        EliteBarracks:  { item: 'Knight', amount: 400, stack: 25, buff: '' },
        ProvisionHouse: { item: 'Fish', items: 7, buff: '', enabled: false }
    }) });
    var b = env.H.settings.read('production').buildings;
    var pick = function (r) { return { item: r.item, items: r.items, buff: r.buff, enabled: r.enabled }; };
    assert.deepStrictEqual(pick(b.Barracks), { item: 'X', items: 3, buff: '', enabled: true });
    assert.deepStrictEqual(pick(b.Workshop), { item: '', items: 1, buff: 'WorkBuff', enabled: true });
    assert.deepStrictEqual(pick(b.Forge), { item: '', items: 1, buff: '', enabled: false });
    // The amount is capped at what one order message may carry (25 without a host).
    assert.strictEqual(b.EliteBarracks.items, env.S.core.production.maxProductionAmount());
    assert.strictEqual(b.EliteBarracks.items, 25);
    // A row already in the new shape keeps its switch and Items.
    assert.deepStrictEqual(pick(b.ProvisionHouse), { item: 'Fish', items: 7, buff: '', enabled: false });
});

t.test('migration: sets bookComplete and the version, logs once, and does not run on a second boot', function () {
    var env = setup({ raw: oldShape({ Barracks: { item: 'X', amount: 3, stack: 0, buff: '' } }) });
    var s = env.H.settings.read('production');
    assert.strictEqual(s.bookComplete, true);
    assert.strictEqual(s.settingsVersion, 2);
    var moved = 'production settings moved to automatic queues: 1 rows; Bookbinder auto-complete on';
    assert.strictEqual(logsOf(env, 'info', moved).length + logsOf(env, 'log', moved).length, 1);
    var writes = 0;
    var write = env.S.kernel.settings.write;
    env.S.kernel.settings.write = function () { writes++; return write.apply(this, arguments); };
    env.reg.boot();
    assert.strictEqual(writes, 0);
    assert.strictEqual(env.H.logs().filter(function (l) { return l.args.join(' ').indexOf(moved) >= 0; }).length, 1);
});

t.test('migration: a failed write warns and leaves the version unset', function () {
    var env = setup({
        raw: oldShape({ Barracks: { item: 'X', amount: 3, stack: 0, buff: '' } }),
        beforeBoot: function (e) {
            e.S.kernel.settings.write = function () { return false; };
        }
    });
    assert.strictEqual(logsOf(env, 'warn', 'could not be moved to automatic queues').length, 1);
    var s = env.H.settings.read('production');
    assert.strictEqual(s.settingsVersion, undefined);
    assert.strictEqual(s.buildings.Barracks.enabled, undefined);
});

t.test('migration: a fresh install writes the defaults and does not migrate', function () {
    var env = setup({ fresh: true });
    var s = env.H.settings.read('production');
    assert.deepStrictEqual(plain(s), plain(env.S.modules.production.defaultSettings));
    assert.strictEqual(env.H.logs().filter(function (l) {
        return l.args.join(' ').indexOf('moved to automatic queues') >= 0;
    }).length, 0);
});

// --- enable gate, idle-only orders, clamps ------------------------------

t.test('a disabled row puts no need and no buff', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        entries: { 0: [] },
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff', false) }
    });
    var q = env.plan();
    assert.strictEqual(q.length, 0);
    assert.strictEqual(ownNeeds(env).length, 0);
    env.world.entries[0] = [{ item: 'Rifleman', finished: false }];
    assert.strictEqual(named(env.plan(), 'production.buff').length, 0);
    assert.strictEqual(named(env.plan(), 'production.rebuff').length, 0);
});

t.test('an enabled row orders Items runs into an empty queue and nothing while it holds any entry', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [{ name: 'Gold', amount: 1 }] },
        res: { Gold: 100 },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var q = named(env.plan(), 'production.order');
    assert.strictEqual(q.length, 1);
    assert.deepStrictEqual(plain(q[0].params), [0, 'Rifleman', 5, 5, 'Barracks', '']);
    var need = ownNeeds(env)[0];
    assert.strictEqual(need.label, 'Automatic queue: ' + env.S.core.locale.bui('Barracks'));
    assert.strictEqual(need.priority, env.S.ProductionPriority.Standing);
    // Any entry, of any item, makes the building busy.
    env.world.entries[0] = [{ item: 'Swordsman', finished: false }];
    assert.strictEqual(named(env.plan(), 'production.order').length, 0);
    assert.strictEqual(env.mod.lastPass().rows[0].status, env.S.DemandStatus.Covered);
});

t.test('itemsFor clamps Items: 40 on Barracks orders 25, Bookbinder 3 orders 1', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }, { type: 2, buildings: BOOKBINDER }],
        costs: { Rifleman: [], Manuscript: [] },
        buildings: { Barracks: row('Rifleman', 40), Bookbinder: row('Manuscript', 3) }
    });
    var q = named(env.plan(), 'production.order');
    var runs = {};
    q.forEach(function (e) { runs[e.params[4]] = [e.params[2], e.params[3]]; });
    assert.deepStrictEqual(runs, { Barracks: [25, 25], Bookbinder: [1, 1] });
    var itemsFor = env.mod.itemsFor;
    assert.strictEqual(itemsFor({ items: 40 }, 0), 25);
    assert.strictEqual(itemsFor({ items: 3 }, 2), 1);
    assert.strictEqual(itemsFor({ items: 2.7 }, 0), 2);
    assert.strictEqual(itemsFor({ items: 0 }, 0), 1);
    assert.strictEqual(itemsFor({ items: 'x' }, 0), 1);
    assert.strictEqual(itemsFor(undefined, 0), 1);
});

t.test('runsMax normalizes orderMax', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }, { type: 2, buildings: BOOKBINDER }],
        costs: {},
        buildings: {}
    });
    var P = env.S.core.production;
    assert.strictEqual(env.mod.runsMax(0), 25);
    assert.strictEqual(env.mod.runsMax(2), 1);
    [undefined, 0, -3].forEach(function (v) {
        var orig = P.orderMax;
        P.orderMax = function () { return v; };
        assert.strictEqual(env.mod.runsMax(0), 1, String(v));
        P.orderMax = orig;
    });
});

t.test('a not-producible item puts no need and logs once until it was producible in between', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        unproducible: { '0|Rifleman': true },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var line = 'Barracks automatic queue Rifleman is not producible now - not ordering';
    for (var i = 0; i < 3; i++) {
        assert.strictEqual(named(env.plan(), 'production.order').length, 0);
        assert.strictEqual(ownNeeds(env).length, 0);
    }
    assert.strictEqual(debugs(env, line).length, 1);
    delete env.world.unproducible['0|Rifleman'];
    env.world.entries[0] = [{ item: 'Rifleman', finished: false }];
    env.plan();
    assert.strictEqual(ownNeeds(env).length, 1);
    env.world.unproducible['0|Rifleman'] = true;
    env.plan();
    assert.strictEqual(debugs(env, line).length, 2);
});

t.test('an unreadable producible check still orders', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        unproducible: { '0|Rifleman': null },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    assert.strictEqual(named(env.plan(), 'production.order').length, 1);
});

// --- completion -----------------------------------------------------------

function bookbinder(rowOn, bookComplete) {
    return { types: [{ type: 2, buildings: BOOKBINDER }],
             entries: { 2: [{ item: 'Manuscript', finished: true }] },
             buildings: { Bookbinder: row('Manuscript', 1, '', rowOn) },
             extra: { bookComplete: bookComplete } };
}

t.test('completion runs only with bookComplete and the Bookbinder row enabled', function () {
    // An entry is queued, so no order competes with the completion.
    assert.strictEqual(named(setup(bookbinder(true, false)).plan(), 'production.complete').length, 0);
    assert.strictEqual(named(setup(bookbinder(false, true)).plan(), 'production.complete').length, 0);
    var env = setup(bookbinder(true, true));
    assert.strictEqual(named(env.plan(), 'production.complete').length, 1);
    env.handlers['production.complete']([2]);
    assert.strictEqual(env.world.attempts.length, 1);
    finish(env, 'Failed', { reason: 'check timed out', unseen: true });
    assert.strictEqual(env.mod.completeHolds()[2], env.T + 1800000);
    assert.strictEqual(named(env.plan(), 'production.complete').length, 0);
});

t.test('a queued completion skips when the Bookbinder row was disabled after queuing', function () {
    var env = setup(bookbinder(true, true));
    assert.strictEqual(named(env.plan(), 'production.complete').length, 1);
    var s = env.H.settings.read('production');
    s.buildings.Bookbinder.enabled = false;
    env.H.settings.write('production', s);
    env.handlers['production.complete']([2]);
    assert.strictEqual(env.world.attempts.length, 0);
    assert.strictEqual(debugs(env, 'is not enabled').length, 1);
});

// A Bookbinder and a Mayor's House, each with a finished head entry.
function bothFinished(bookOn, mayorOn, bookComplete) {
    return { types: [{ type: 2, buildings: BOOKBINDER }, { type: 4, buildings: MAYORHOUSE }],
             entries: { 2: [{ item: 'Manuscript', finished: true }], 4: [{ item: 'MasterToolkit', finished: true }] },
             buildings: { Bookbinder: row('', 1, '', bookOn), Mayorhouse: row('', 1, '', mayorOn) },
             extra: { bookComplete: bookComplete !== false } };
}

// The queue types a pass wants to complete.
function completions(env) {
    return plain(named(env.plan(), 'production.complete').map(function (e) { return e.params[0]; }));
}

t.test('a collection is picked up only with bookComplete and the Mayor\'s House row enabled', function () {
    assert.deepStrictEqual(completions(setup(bothFinished(false, false, false))), []);
    assert.deepStrictEqual(completions(setup(bothFinished(false, true, false))), []);
    assert.deepStrictEqual(completions(setup(bothFinished(false, false, true))), []);
    // The Bookbinder's finished book stays, because its own row is off.
    var env = setup(bothFinished(false, true, true));
    assert.deepStrictEqual(completions(env), [4]);
    env.handlers['production.complete']([4]);
    assert.strictEqual(env.world.attempts.length, 1);
    assert.strictEqual(env.world.attempts[0].def.label, 'complete queue 4');
});

t.test('one completion per pass; a held Bookbinder does not block the collection', function () {
    var env = setup(bothFinished(true, true));
    assert.deepStrictEqual(completions(env), [2]);
    env.handlers['production.complete']([2]);
    finish(env, 'Failed', { reason: 'check timed out', unseen: true });
    assert.deepStrictEqual(completions(env), [4]);
});

t.test('an unfinished collection or an empty collections queue queues nothing', function () {
    var o = bothFinished(false, true);
    o.entries[4] = [{ item: 'MasterToolkit', finished: false }];
    assert.strictEqual(setup(o).plan().length, 0);
    o.entries[4] = [];
    assert.strictEqual(setup(o).plan().length, 0);
});

t.test('a queued pick-up skips when the Mayor\'s House row was disabled after queuing', function () {
    var env = setup(bothFinished(false, true));
    assert.deepStrictEqual(completions(env), [4]);
    var s = env.H.settings.read('production');
    s.buildings.Mayorhouse.enabled = false;
    env.H.settings.write('production', s);
    env.handlers['production.complete']([4]);
    assert.strictEqual(env.world.attempts.length, 0);
    assert.strictEqual(debugs(env, 'is not enabled').length, 1);
});

// A Mayor's House with an empty queue and its row on.
function mayorWorld(r, o) {
    var cfg = { types: [{ type: 4, buildings: MAYORHOUSE }], costs: { MasterToolkit: [] },
                buildings: { Mayorhouse: r }, extra: { bookComplete: true } };
    for (var k in (o || {})) cfg[k] = o[k];
    return setup(cfg);
}

t.test('an enabled Mayor\'s House row with an item orders exactly one run into its empty queue', function () {
    var env = mayorWorld(row('MasterToolkit', 5));
    var q = env.plan();
    assert.deepStrictEqual(q.map(function (e) { return e.name; }), ['production.order']);
    assert.deepStrictEqual(plain(q[0].params), [4, 'MasterToolkit', 1, 1, 'Mayorhouse', '']);
    env.world.entries[4] = [{ item: 'MasterToolkit', finished: false }];
    assert.strictEqual(env.plan().length, 0);
});

t.test('a strict row whose check is unreadable orders nothing and says so once per change', function () {
    var env = mayorWorld(row('MasterToolkit'), { unproducible: { '4|MasterToolkit': null } });
    var unread = 'Mayorhouse automatic queue MasterToolkit is not readable now - not ordering';
    var not = 'Mayorhouse automatic queue MasterToolkit is not producible now - not ordering';
    function pass(want) {
        assert.strictEqual(env.plan().length, want);
        assert.strictEqual(ownNeeds(env).length, want);
    }
    pass(0); pass(0); pass(0);
    assert.strictEqual(debugs(env, unread).length, 1);
    env.world.unproducible['4|MasterToolkit'] = true;
    pass(0); pass(0);
    assert.strictEqual(debugs(env, not).length, 1);
    env.world.unproducible['4|MasterToolkit'] = null;
    pass(0);
    assert.strictEqual(debugs(env, unread).length, 2);
    delete env.world.unproducible['4|MasterToolkit'];
    pass(1);
    env.world.unproducible['4|MasterToolkit'] = null;
    pass(0);
    assert.strictEqual(debugs(env, unread).length, 3);
});

t.test('a buff stored in a Mayor\'s House row is never sent', function () {
    var env = mayorWorld(row('MasterToolkit', 1, 'SomeBuff'));
    assert.strictEqual(named(env.plan(), 'production.order')[0].params[5], '');
    env.world.entries[4] = [{ item: 'MasterToolkit', finished: false }];
    assert.strictEqual(env.plan().length, 0);
    var bare = mayorWorld(row('', 1, 'SomeBuff'), { entries: { 4: [{ item: 'MasterToolkit', finished: false }] },
                                                   extra: { buffsWithoutItem: true } });
    assert.strictEqual(bare.plan().length, 0);
    assert.strictEqual(debugs(env, 'SomeBuff').length + debugs(bare, 'SomeBuff').length, 0);
});

// --- buffs ----------------------------------------------------------------

// The buff sent with each order of a pass, by building name.
function orderBuffs(q) {
    var out = {};
    named(q, 'production.order').forEach(function (e) { out[e.params[4]] = e.params[5]; });
    return out;
}

// Three idle queues, each row with an item; Workshop and Forge carry a buff.
function twoBuffWorld(stock) {
    return setup({
        types: [{ type: 0, buildings: BARRACKS },
                { type: 30, buildings: [{ name: 'Workshop', grid: 30, level: 1 }] },
                { type: 31, buildings: [{ name: 'Forge', grid: 31, level: 1 }] }],
        costs: { Rifleman: [{ name: 'Gold', amount: 1 }], Sword: [], Axe: [] },
        res: { Gold: 100 },
        buffStock: stock,
        buildings: { Barracks: row('Rifleman', 5),
                     Workshop: row('Sword', 1, 'BuffA'),
                     Forge: row('Axe', 1, 'BuffB') },
        extra: { ordersPerPass: 3 }
    });
}

t.test('an unreadable buff stock sends no buff, logs once, and later buildings still get theirs', function () {
    var env = twoBuffWorld({ BuffA: null });
    var q = env.plan();
    assert.strictEqual(named(q, 'production.buff').length, 0);
    assert.deepStrictEqual(orderBuffs(q), { Barracks: '', Forge: 'BuffB', Workshop: '' });
    assert.strictEqual(debugs(env, 'stock unreadable').length, 1);
    env.plan();
    assert.strictEqual(debugs(env, 'stock unreadable').length, 1);
});

t.test('a zero buff stock sends no buff and is not reported unreadable', function () {
    var env = twoBuffWorld({ BuffA: 0 });
    var q = env.plan();
    assert.deepStrictEqual(orderBuffs(q), { Barracks: '', Forge: 'BuffB', Workshop: '' });
    assert.strictEqual(debugs(env, 'stock unreadable').length, 0);
});

t.test('automatic queues still run when every buff stock is unreadable', function () {
    var env = twoBuffWorld({ BuffA: null, BuffB: null });
    var q = env.plan();
    assert.strictEqual(named(q, 'production.buff').length, 0);
    assert.deepStrictEqual(orderBuffs(q), { Barracks: '', Forge: '', Workshop: '' });
});

t.test('a buff choice that throws costs the buff, never the order', function () {
    var env = twoBuffWorld({});
    env.S.core.buildings.hasProductionBuff = function () { throw new Error('boom'); };
    var q = env.plan();
    assert.deepStrictEqual(orderBuffs(q), { Barracks: '', Forge: '', Workshop: '' });
    assert.ok(logsOf(env, 'error', 'buff choice threw').length >= 1);
});

t.test('ordersPerPass and buffsPerPass cap one pass', function () {
    var types = [];
    var buildings = {};
    var costs = {};
    var names = ['A', 'B', 'C'];
    for (var i = 0; i < names.length; i++) {
        types.push({ type: 30 + i, buildings: [{ name: 'W' + names[i], grid: 40 + i, level: 1 }] });
        buildings['W' + names[i]] = row('I' + names[i], 1, 'Buff');
        costs['I' + names[i]] = [];
    }
    // Every queue is idle, so all three order and each could carry the buff.
    var env = setup({ types: types, buildings: buildings, costs: costs,
                      extra: { buffsPerPass: 1, ordersPerPass: 3 } });
    var q = named(env.plan(), 'production.order');
    assert.strictEqual(q.length, 3);
    assert.strictEqual(q.filter(function (e) { return e.params[5]; }).length, 1);

    var env2 = setup({
        types: [{ type: 0, buildings: BARRACKS }, { type: 8, buildings: [{ name: 'EliteBarracks', grid: 12, level: 1 }] },
                { type: 1, buildings: [{ name: 'ProvisionHouse', grid: 13, level: 1 }] }],
        costs: { Rifleman: [], Knight: [], Fish: [] },
        buildings: { Barracks: row('Rifleman'), EliteBarracks: row('Knight'), ProvisionHouse: row('Fish') },
        extra: { ordersPerPass: 2 }
    });
    assert.strictEqual(named(env2.plan(), 'production.order').length, 2);
    var deferred = env2.mod.lastPass().rows.filter(function (r) { return r.status === env2.S.DemandStatus.Deferred; });
    assert.strictEqual(deferred.length, 1);
});

t.test('an item row gets the rider, then the reapply', function () {
    // Item and buff into an idle queue: the order carries the buff.
    var env2 = setup({
        types: [{ type: 30, buildings: [{ name: 'Workshop', grid: 30, level: 1 }] }],
        costs: { Sword: [] },
        buildings: { Workshop: row('Sword', 1, 'WorkBuff') }
    });
    var q2 = env2.plan();
    assert.strictEqual(named(q2, 'production.buff').length, 0);
    assert.deepStrictEqual(orderBuffs(q2), { Workshop: 'WorkBuff' });
    // Once the queue holds the row's item: no order, and the reapply buffs it.
    env2.world.entries[30] = [{ item: 'Sword', finished: false }];
    var q3 = env2.plan();
    assert.strictEqual(named(q3, 'production.order').length, 0);
    assert.strictEqual(q3.length, 1);
    assert.strictEqual(q3[0].name, 'production.rebuff');
    assert.deepStrictEqual(plain(q3[0].params), [30, 'Workshop', 'WorkBuff']);
});

t.test('no buff when one is running or its state is unreadable', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buffed: { 11: true },
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff') }
    });
    assert.deepStrictEqual(orderBuffs(env.plan()), { Barracks: '' });
    assert.deepStrictEqual(orderBuffs(env.plan()), { Barracks: '' });
    assert.strictEqual(debugs(env, 'Barracks already has a production buff — no buff with this order').length, 1);
    env.world.buffed[11] = null;
    assert.deepStrictEqual(orderBuffs(env.plan()), { Barracks: '' });
    assert.strictEqual(debugs(env, 'buff state of Barracks unreadable — no buff with this order').length, 1);
    // Unbuffed again: the buff goes, and a later running buff is said again.
    env.world.buffed[11] = false;
    assert.deepStrictEqual(orderBuffs(env.plan()), { Barracks: 'BarBuff' });
    env.world.buffed[11] = true;
    env.plan();
    assert.strictEqual(debugs(env, 'Barracks already has a production buff').length, 2);
});

t.test('the buff is queued only after a verified order', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff') }
    });
    var run = function (params, status, extra) {
        env.H.clearQueued();
        env.handlers['production.order'](params);
        finish(env, status, extra);
        return env.H.queued();
    };
    var q = run([0, 'Rifleman', 5, 5, 'Barracks', 'BarBuff'], 'Verified');
    assert.deepStrictEqual(q.map(function (e) { return e.name; }), ['production.buff']);
    assert.deepStrictEqual(plain(q[0].params), [11, 'Barracks', 'BarBuff', 0]);
    assert.strictEqual(q[0].delay, 100);
    assert.strictEqual(run([0, 'Rifleman', 5, 5, 'Barracks', 'BarBuff'], 'Failed', { unseen: true }).length, 0);
    assert.strictEqual(run([0, 'Rifleman', 5, 5, 'Barracks', 'BarBuff'], 'Failed').length, 0);
    assert.strictEqual(run([0, 'Rifleman', 5, 5, 'Barracks', 'BarBuff'], 'Refused').length, 0);
    assert.strictEqual(run([0, 'Rifleman', 5, 5, 'Barracks'], 'Verified').length, 0);
    assert.strictEqual(run([0, 'Rifleman', 5, 5, 'Barracks', ''], 'Verified').length, 0);
});

t.test('buffAction waits one retry for producing, then asks the engine', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        state: { 11: 1 },
        block: { 11: 'not producing (state 1)' },
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff') }
    });
    var buffNow = env.handlers['production.buff'];
    env.H.clearQueued();
    buffNow([11, 'Barracks', 'BarBuff', 0]);
    assert.deepStrictEqual(env.H.queued().map(function (e) { return plain(e.params); }),
        [[11, 'Barracks', 'BarBuff', 1]]);
    assert.strictEqual(env.world.attempts.length, 0);
    env.H.clearQueued();
    buffNow([11, 'Barracks', 'BarBuff', 1]);
    assert.strictEqual(env.H.queued().length, 0);
    assert.strictEqual(env.world.attempts.length, 0);
    assert.strictEqual(debugs(env, 'Barracks grid 11 cannot take BarBuff now: not producing (state 1)').length, 1);

    // Producing and the engine Ok: one apply attempt.
    env.world.state = {};
    env.world.block = {};
    buffNow([11, 'Barracks', 'BarBuff', 0]);
    assert.strictEqual(env.world.attempts.length, 1);
    // An engine Stop or Skip: no attempt.
    var S = env.S;
    [S.BuffVerdict.Stop, S.BuffVerdict.Skip].forEach(function (v) {
        env.mod.buffEngine.eligible = function () { return v; };
        buffNow([11, 'Barracks', 'BarBuff', 1]);
    });
    assert.strictEqual(env.world.attempts.length, 1);
    assert.strictEqual(debugs(env, 'cannot take BarBuff now: ' + S.BuffVerdict.Stop).length, 1);
});

t.test('a buff verdict of the shared engine is read through S.BuffVerdict', function () {
    var env = setup({
        types: [{ type: 30, buildings: [{ name: 'Workshop', grid: 30, level: 1 }] }],
        buildings: { Workshop: row('Sword', 1, 'WorkBuff') }
    });
    var S = env.S;
    var verdict = S.BuffVerdict.Ok;
    var asked = [];
    env.mod.buffEngine.eligible = function (b, assigned) { asked.push(assigned); return verdict; };
    var buffNow = env.handlers['production.buff'];
    buffNow([30, 'Workshop', 'WorkBuff', 0]);
    assert.strictEqual(env.world.attempts.length, 1);
    verdict = S.BuffVerdict.Skip;
    buffNow([30, 'Workshop', 'WorkBuff', 0]);
    verdict = S.BuffVerdict.Stop;
    buffNow([30, 'Workshop', 'WorkBuff', 0]);
    assert.strictEqual(env.world.attempts.length, 1);
    assert.deepStrictEqual(asked, [null, null, null]);
});

t.test('a configured buff on a building without a production queue is never buffed', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        buildings: { Sawmill: row('Plank', 1, 'SawBuff') }
    });
    assert.strictEqual(env.plan().length, 0);
    assert.strictEqual(env.plan().length, 0);
});

// --- reapply ----------------------------------------------------------------

// Appended reapply tests (inserted before the "holds, guards, scope" section).
var WORKSHOP = [{ name: 'Workshop', grid: 30, level: 1 }];

// A Workshop working on its row item, no buff running: the reapply case.
function reapplyWorld(o) {
    o = o || {};
    var cfg = {
        types: [{ type: 30, buildings: WORKSHOP }],
        entries: { 30: [{ item: 'Sword', finished: false }] },
        costs: { Sword: [] },
        buildings: { Workshop: row('Sword', 1, 'WorkBuff') }
    };
    for (var k in o) cfg[k] = o[k];
    return setup(cfg);
}

function rebuffs(env) { return named(env.plan(), 'production.rebuff'); }

// Edits the stored settings (switches or the Workshop row) between passes.
function edit(env, fn) {
    var s = env.H.settings.read('production');
    fn(s);
    env.H.settings.write('production', s);
}

t.test('reapply: producing the row item at the head, no buff -> one rebuff, no order', function () {
    var env = reapplyWorld();
    var q = env.plan();
    assert.deepStrictEqual(q.map(function (e) { return e.name; }), ['production.rebuff']);
    assert.deepStrictEqual(plain(q[0].params), [30, 'Workshop', 'WorkBuff']);
    assert.strictEqual(q[0].delay, 0);
});

t.test('reapply: a running buff of the same or another kind stays', function () {
    ['OtherBuff', 'WorkBuff'].forEach(function (nm) {
        var env = reapplyWorld({ buffed: { 30: true }, buffName: { 30: nm } });
        assert.strictEqual(rebuffs(env).length, 0);
        assert.strictEqual(rebuffs(env).length, 0);
        assert.strictEqual(debugs(env, 'Workshop already has a production buff — buff not reapplied').length, 1);
    });
});

t.test('reapply: unreadable buff state, production state or queue waits', function () {
    var env = reapplyWorld({ buffed: { 30: null } });
    assert.strictEqual(rebuffs(env).length, 0);
    assert.strictEqual(debugs(env, 'buff state of Workshop unreadable — buff not reapplied').length, 1);
    var env2 = reapplyWorld({ block: { 30: 'production state unreadable' } });
    assert.strictEqual(rebuffs(env2).length, 0);
    var env3 = reapplyWorld({ entries: { 30: null } });
    assert.strictEqual(rebuffs(env3).length, 0);
    rebuffs(env3);
    assert.strictEqual(debugs(env3, 'queue of Workshop unreadable — buff not reapplied').length, 1);
});

t.test('reapply: idle buildings are left alone', function () {
    var env = reapplyWorld({ entries: { 30: [] } });
    assert.strictEqual(rebuffs(env).length, 0);
    var env2 = reapplyWorld({ entries: { 30: [{ item: 'Sword', finished: true }] } });
    assert.strictEqual(rebuffs(env2).length, 0);
    var env3 = reapplyWorld({ block: { 30: 'not producing (state 1)' }, state: { 30: 1 } });
    assert.strictEqual(rebuffs(env3).length, 0);
});

t.test('reapply: stock 0 or unreadable sends nothing', function () {
    assert.strictEqual(rebuffs(reapplyWorld({ buffStock: { WorkBuff: 0 } })).length, 0);
    var env = reapplyWorld({ buffStock: { WorkBuff: null } });
    assert.strictEqual(rebuffs(env).length, 0);
    assert.strictEqual(debugs(env, 'stock unreadable').length, 1);
});

t.test('reapply: gates (switches, row, match, hidden name, grid hold)', function () {
    var env = reapplyWorld();
    assert.strictEqual(rebuffs(env).length, 1);
    edit(env, function (s) { s.buffs = false; });
    assert.strictEqual(rebuffs(env).length, 0);
    edit(env, function (s) { s.buffs = true; s.standing = false; });
    assert.strictEqual(rebuffs(env).length, 0);
    edit(env, function (s) { s.standing = true; s.buildings.Workshop.enabled = false; });
    assert.strictEqual(rebuffs(env).length, 0);
    edit(env, function (s) { s.buildings.Workshop.enabled = true; });
    assert.strictEqual(rebuffs(env).length, 1);

    assert.strictEqual(rebuffs(reapplyWorld({ noMatch: { WorkBuff: true } })).length, 0);

    var env2 = reapplyWorld();
    env2.mod.model.hiddenByName = function (n) { return n === 'Workshop'; };
    assert.strictEqual(rebuffs(env2).length, 0);

    var env3 = reapplyWorld();
    env3.mod.buffEngine.holds()[30] = env3.T + 1000;
    assert.strictEqual(rebuffs(env3).length, 0);
});

t.test('reapply: buffsPerPass is shared with order riders', function () {
    var types = [{ type: 30, buildings: WORKSHOP },
                 { type: 31, buildings: [{ name: 'Forge', grid: 31, level: 1 }] }];
    var make = function (cap) {
        return setup({
            types: types,
            // Workshop is idle (rider); Forge works on its item (reapply).
            entries: { 31: [{ item: 'Axe', finished: false }] },
            costs: { Sword: [], Axe: [] },
            buildings: { Workshop: row('Sword', 1, 'BuffA'), Forge: row('Axe', 1, 'BuffB') },
            extra: { buffsPerPass: cap, ordersPerPass: 2 }
        });
    };
    var q = make(1).plan();
    var riders = named(q, 'production.order').filter(function (e) { return e.params[5]; }).length;
    assert.strictEqual(riders + named(q, 'production.rebuff').length, 1);
    var q2 = make(2).plan();
    assert.strictEqual(named(q2, 'production.order').filter(function (e) { return e.params[5]; }).length, 1);
    assert.strictEqual(named(q2, 'production.rebuff').length, 1);
});

t.test('reapply: an open breaker sends nothing; one probe is spent once', function () {
    var types = [{ type: 30, buildings: WORKSHOP },
                 { type: 31, buildings: [{ name: 'Forge', grid: 31, level: 1 }] }];
    var env = setup({
        types: types,
        entries: { 30: [{ item: 'Sword', finished: false }], 31: [{ item: 'Axe', finished: false }] },
        costs: { Sword: [], Axe: [] },
        buildings: { Workshop: row('Sword', 1, 'BuffA'), Forge: row('Axe', 1, 'BuffB') }
    });
    var br = env.mod.buffEngine.breaker;
    for (var i = 0; i < br.MISSES; i++) br.miss();
    assert.strictEqual(br.isOpen(), true);
    assert.strictEqual(rebuffs(env).length, 0);
    env.T += br.COOLDOWN_MS;
    var q = rebuffs(env);
    assert.strictEqual(q.length, 1);
    // The queued action asks no second admit: one attempt.
    env.mod.buffEngine.eligible = function () { throw new Error('eligible must not run'); };
    env.handlers['production.rebuff'](q[0].params);
    assert.strictEqual(env.world.attempts.length, 1);
});

t.test('rebuffAction: one attempt, re-checks, and no second eligible', function () {
    var env = reapplyWorld();
    var rebuff = env.handlers['production.rebuff'];
    env.mod.buffEngine.eligible = function () { throw new Error('eligible must not run'); };
    rebuff([30, 'Workshop', 'WorkBuff']);
    assert.strictEqual(env.world.attempts.length, 1);
    finish(env, 'Verified');
    env.world.buffed[30] = true;
    assert.strictEqual(rebuffs(env).length, 0);

    // Producer grid changed.
    rebuff([31, 'Workshop', 'WorkBuff']);
    assert.strictEqual(env.world.attempts.length, 1);
    assert.strictEqual(debugs(env, 'producer of Workshop changed').length, 1);

    // Row buff changed, row off, switches off.
    var cases = [
        function (s) { s.buildings.Workshop.buff = 'Other'; },
        function (s) { s.buildings.Workshop.enabled = false; },
        function (s) { s.buffs = false; },
        function (s) { s.standing = false; }
    ];
    cases.forEach(function (fn) {
        var e = reapplyWorld();
        edit(e, fn);
        e.mod.buffEngine.eligible = function () { throw new Error('eligible must not run'); };
        e.handlers['production.rebuff']([30, 'Workshop', 'WorkBuff']);
        assert.strictEqual(e.world.attempts.length, 0);
    });

    // An emptied item keeps the buff, so the queued action still applies it.
    var bare = reapplyWorld();
    edit(bare, function (s) { s.buildings.Workshop.item = ''; });
    bare.mod.buffEngine.eligible = function () { throw new Error('eligible must not run'); };
    bare.handlers['production.rebuff']([30, 'Workshop', 'WorkBuff']);
    assert.strictEqual(bare.world.attempts.length, 1);
});

t.test('reapply: only for the row own item at the queue head', function () {
    // Another item at the head: nothing, and no buff-state line.
    var env = reapplyWorld({ entries: { 30: [{ item: 'Axe', finished: false }] } });
    assert.strictEqual(rebuffs(env).length, 0);
    assert.strictEqual(debugs(env, 'production buff').length, 0);
    assert.strictEqual(debugs(env, 'buff state of').length, 0);

    // The row item at the head, another behind it: buffed.
    var env2 = reapplyWorld({ entries: { 30: [{ item: 'Sword', finished: false }, { item: 'Axe', finished: false }] } });
    var q = rebuffs(env2);
    assert.strictEqual(q.length, 1);
    assert.deepStrictEqual(plain(q[0].params), [30, 'Workshop', 'WorkBuff']);

    // The row item only behind another one: waits.
    var env3 = reapplyWorld({ entries: { 30: [{ item: 'Axe', finished: false }, { item: 'Sword', finished: false }] } });
    assert.strictEqual(rebuffs(env3).length, 0);

    // An unreadable head item waits and is said once.
    var env4 = reapplyWorld({ entries: { 30: [{ item: null, finished: false }] } });
    assert.strictEqual(rebuffs(env4).length, 0);
    assert.strictEqual(rebuffs(env4).length, 0);
    assert.strictEqual(debugs(env4, 'producing item of Workshop unreadable — buff not reapplied').length, 1);
});

// A Workshop row with a buff and no item, on the same producing queue.
function bareWorld(o) {
    var cfg = { buildings: { Workshop: row('', 1, 'WorkBuff') } };
    for (var k in (o || {})) cfg[k] = o[k];
    return reapplyWorld(cfg);
}

t.test('reapply: a row without an item buffs whatever is producing', function () {
    var env = bareWorld();
    var q;
    ['Sword', 'Axe', null].forEach(function (item) {
        env.world.entries[30] = [{ item: item, finished: false }];
        q = env.plan();
        assert.deepStrictEqual(q.map(function (e) { return e.name; }), ['production.rebuff']);
        assert.deepStrictEqual(plain(q[0].params), [30, 'Workshop', 'WorkBuff']);
        assert.strictEqual(env.mod.lastPass().rows.length, 0);
    });
    env.handlers['production.rebuff'](q[0].params);
    assert.strictEqual(env.world.attempts.length, 1);
    finish(env, 'Verified');
    env.world.buffed[30] = true;
    assert.strictEqual(env.plan().length, 0);
});

t.test('reapply: a row without an item sends nothing when it must not', function () {
    [
        { entries: { 30: [] } },
        { entries: { 30: [{ item: 'Sword', finished: true }] } },
        { entries: { 30: null } },
        { buffed: { 30: true } },
        { buffed: { 30: null } },
        { buffStock: { WorkBuff: 0 } },
        { buffStock: { WorkBuff: null } },
        { buildings: { Workshop: row('', 1, '') } },
        { buildings: { Workshop: row('', 1, 'WorkBuff', false) } },
        { extra: { buffs: false } },
        { extra: { standing: false } },
        { extra: { buffsWithoutItem: false } }
    ].forEach(function (o) {
        assert.strictEqual(bareWorld(o).plan().length, 0, JSON.stringify(o));
    });

    var env = bareWorld();
    env.mod.model.hiddenByName = function (n) { return n === 'Workshop'; };
    assert.strictEqual(env.plan().length, 0);
});

t.test('buffsWithoutItem off: a row with an item is still rebuffed', function () {
    var env = reapplyWorld({ extra: { buffsWithoutItem: false } });
    var q = rebuffs(env);
    assert.strictEqual(q.length, 1);
    assert.deepStrictEqual(plain(q[0].params), [30, 'Workshop', 'WorkBuff']);
    env.handlers['production.rebuff'](q[0].params);
    assert.strictEqual(env.world.attempts.length, 1);

    // The order rider does not read the switch.
    var idle = reapplyWorld({ entries: { 30: [] }, extra: { buffsWithoutItem: false } });
    assert.deepStrictEqual(orderBuffs(idle.plan()), { Workshop: 'WorkBuff' });
});

t.test('buffsWithoutItem off: a queued reapply of a row without an item is not sent', function () {
    var env = bareWorld();
    var q = rebuffs(env);
    assert.strictEqual(q.length, 1);
    edit(env, function (s) { s.buffsWithoutItem = false; });
    env.handlers['production.rebuff'](q[0].params);
    assert.strictEqual(env.world.attempts.length, 0);
    assert.strictEqual(debugs(env, 'buffs of rows without an item are off').length, 1);
    edit(env, function (s) { s.buffsWithoutItem = true; });
    env.handlers['production.rebuff'](q[0].params);
    assert.strictEqual(env.world.attempts.length, 1);
});

t.test('buffsWithoutItem: a stored object without the key reads as on; a stored off survives boot', function () {
    var env = bareWorld();
    assert.strictEqual(env.mod.readSettings().buffsWithoutItem, true);
    assert.strictEqual(env.H.settings.read('production').settingsVersion, 2);

    var off = bareWorld({ extra: { buffsWithoutItem: false } });
    assert.strictEqual(off.mod.readSettings().buffsWithoutItem, false);

    var old = setup({ raw: oldShape({}) });
    assert.strictEqual(old.mod.readSettings().buffsWithoutItem, true);
});

t.test('reapply: a mining-owned name is never rebuffed', function () {
    var env = setup({
        types: [{ type: 50, buildings: [{ name: 'IronMine', grid: 7, level: 1 }] }],
        entries: { 50: [{ item: 'Iron', finished: false }] },
        costs: { Iron: [] },
        buildings: { IronMine: row('Iron', 5, 'MineBuff') }
    });
    assert.strictEqual(env.mod.ownedByMining('IronMine'), true);
    assert.strictEqual(rebuffs(env).length, 0);
});

t.test('reapply: a mining-owned row without an item is not buffed', function () {
    var env = setup({
        types: [{ type: 50, buildings: [{ name: 'IronMine', grid: 7, level: 1 }] }],
        entries: { 50: [{ item: 'Iron', finished: false }] },
        costs: { Iron: [] },
        buildings: { IronMine: row('', 1, 'MineBuff') }
    });
    assert.strictEqual(env.mod.ownedByMining('IronMine'), true);
    assert.strictEqual(rebuffs(env).length, 0);
});

t.test('user cases 4 and 5: empty queue with a running buff orders without a buff', function () {
    ['OtherBuff', 'WorkBuff'].forEach(function (nm) {
        var env = reapplyWorld({ entries: { 30: [] }, buffed: { 30: true }, buffName: { 30: nm } });
        var q = env.plan();
        assert.deepStrictEqual(orderBuffs(q), { Workshop: '' });
        assert.strictEqual(named(q, 'production.rebuff').length, 0);
    });
});

t.test('user case 1: empty queue, no buff -> order with the buff', function () {
    var env = reapplyWorld({ entries: { 30: [] } });
    var q = env.plan();
    assert.deepStrictEqual(orderBuffs(q), { Workshop: 'WorkBuff' });
    assert.strictEqual(named(q, 'production.rebuff').length, 0);
});

// --- holds, guards, scope -----------------------------------------------

t.test('a Units automatic queue is Held while adventures hold Units', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var S = env.S;
    S.core.production.demand.provide('adventures', function () {
        return { needs: [], holds: [{ key: 'troops', label: 'Adventure: wave 2/4 (troops)', kind: S.ProductionKind.Units }] };
    });
    assert.strictEqual(named(env.plan(), 'production.order').length, 0);
    assert.strictEqual(env.mod.lastPass().rows[0].status, S.DemandStatus.Held);
});

t.test('an automatic queue is short because a RunNow need reserves the resource', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [{ name: 'Gold', amount: 1 }] },
        res: { Gold: 10 },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var S = env.S;
    S.core.production.demand.put('adventures', 'wave1', {
        label: 'Run', type: 0, item: 'Rifleman', items: 8, basis: S.DemandBasis.Queue, priority: S.ProductionPriority.RunNow
    });
    assert.strictEqual(named(env.plan(), 'production.order').length, 0);
    var mine = env.mod.lastPass().rows.filter(function (r) { return r.owner === 'production'; })[0];
    assert.strictEqual(mine.status, S.DemandStatus.Short);
});

t.test('an unseen order holds the building for 30 min and counts a miss', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var q = named(env.plan(), 'production.order');
    env.handlers['production.order'](q[0].params);
    assert.strictEqual(env.world.orders[0].opts.grid, 11);
    assert.strictEqual(env.world.orders[0].opts.stack, 5);
    finish(env, 'Failed', { unseen: true, reason: 'not seen' });
    assert.strictEqual(env.mod.orderHolds().Barracks, env.T + 1800000);
    assert.strictEqual(env.mod.orderBreaker.snapshot().run, 1);
    assert.strictEqual(named(env.plan(), 'production.order').length, 0);
    env.T += 1800001;
    assert.strictEqual(named(env.plan(), 'production.order').length, 1);
});

function barracksOrder() {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var q = named(env.plan(), 'production.order');
    env.handlers['production.order'](q[0].params);
    return env;
}

function hasHold(env, name) {
    return Object.prototype.hasOwnProperty.call(env.mod.orderHolds(), name);
}

t.test('the order hold is set at the send, not when the attempt is queued', function () {
    var env = barracksOrder();
    assert.strictEqual(hasHold(env, 'Barracks'), false);
    env.world.attempts[0].def.send();
    assert.strictEqual(env.mod.orderHolds().Barracks, env.T + 1800000);
    assert.strictEqual(env.world.sends.length, 1);
});

t.test('an order dropped after the send keeps the building held without a miss', function () {
    var env = barracksOrder();
    env.world.attempts[0].def.send();
    // No onDone: the queue dropped the attempt after the send.
    assert.strictEqual(named(env.plan(), 'production.order').length, 0);
    assert.strictEqual(env.mod.lastPass().rows[0].status, env.S.DemandStatus.Held);
    assert.strictEqual(env.mod.orderBreaker.snapshot().run, 0);
    env.T += 1800001;
    assert.strictEqual(named(env.plan(), 'production.order').length, 1);
});

t.test('a send that made no host call leaves no hold', function () {
    var env = barracksOrder();
    env.world.sendResult = env.S.core.actions.NOT_SENT;
    env.world.attempts[0].def.send();
    assert.strictEqual(hasHold(env, 'Barracks'), false);
});

t.test('a held name sends nothing and keeps its hold', function () {
    var env = barracksOrder();
    env.mod.orderHolds().Barracks = env.T + 1000;
    var res = env.world.attempts[0].def.send();
    assert.strictEqual(res, env.S.core.actions.NOT_SENT);
    assert.strictEqual(env.world.sends.length, 0);
    assert.strictEqual(env.mod.orderHolds().Barracks, env.T + 1000);
});

t.test('refused clears the hold its own send put', function () {
    var env = barracksOrder();
    env.world.attempts[0].def.send();
    finish(env, 'Refused');
    assert.strictEqual(hasHold(env, 'Barracks'), false);
});

t.test('an unseen order after the send counts one miss', function () {
    var env = barracksOrder();
    env.world.attempts[0].def.send();
    finish(env, 'Failed', { unseen: true });
    assert.strictEqual(env.mod.orderBreaker.snapshot().run, 1);
    assert.strictEqual(env.mod.orderHolds().Barracks, env.T + 1800000);
});

t.test('an order is never retried inside the action, so a gap order is not sent twice', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var q = named(env.plan(), 'production.order');
    env.handlers['production.order'](q[0].params);
    assert.strictEqual(env.world.orders[0].def.retries, 0);
});

t.test('a verified order clears the hold and marks the entry placed', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    env.mod.orderHolds().Barracks = 1;
    env.handlers['production.order']([0, 'Rifleman', 5, 5, 'Barracks']);
    finish(env, 'Verified');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(env.mod.orderHolds(), 'Barracks'), false);
    assert.strictEqual(env.mod.isPlaced(0, 'Rifleman'), true);
});

t.test('five misses open the order breaker; nothing is queued until the probe', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    var br = env.mod.orderBreaker;
    for (var i = 0; i < br.MISSES; i++) br.miss();
    assert.strictEqual(br.isOpen(), true);
    assert.strictEqual(named(env.plan(), 'production.order').length, 0);
    env.T += br.COOLDOWN_MS;
    assert.strictEqual(named(env.plan(), 'production.order').length, 1);
    assert.strictEqual(named(env.plan(), 'production.order').length, 0);
});

t.test('the order breaker texts say automatic queues', function () {
    var env = setup();
    var br = env.mod.orderBreaker;
    for (var i = 0; i < br.MISSES; i++) br.miss();
    br.verify('Barracks');
    var text = env.H.logs().map(function (l) { return l.args.join(' '); }).join('\n');
    assert.ok(text.indexOf('automatic queues are paused') >= 0, text);
    assert.ok(text.indexOf('automatic queues resume') >= 0, text);
    assert.ok(text.toLowerCase().indexOf('standing order') < 0, text);
});

t.test('mines and masons are never buffed or ordered here', function () {
    var env = setup({
        types: [{ type: 50, buildings: [{ name: 'IronMine', grid: 7, level: 1 }, { name: 'Mason', grid: 8, level: 1 }] }],
        costs: { Iron: [] },
        buildings: { IronMine: row('Iron', 5, 'MineBuff'), Mason: row('Stone', 5, 'MineBuff') }
    });
    env.world.entries[50] = [];
    assert.deepStrictEqual(plain(env.mod.queueNames()), {});
    assert.strictEqual(env.mod.ownedByMining('IronMine'), true);
    assert.strictEqual(env.mod.ownedByMining('Mason'), true);
    assert.strictEqual(env.plan().length, 0);
});

t.test('one producer: only the highest-level building is buffed and ordered into, never a lower one', function () {
    var two = [{ name: 'Barracks', grid: 5, level: 3 }, { name: 'Barracks', grid: 9, level: 5 }];
    var env = setup({
        types: [{ type: 0, buildings: two }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 3, 'BarBuff') }
    });
    var q = named(env.plan(), 'production.order');
    assert.deepStrictEqual(plain(q[0].params), [0, 'Rifleman', 3, 3, 'Barracks', 'BarBuff']);
    env.H.clearQueued();
    env.handlers['production.order'](q[0].params);
    assert.strictEqual(env.world.orders[0].opts.grid, 9);
    finish(env, 'Verified');
    assert.deepStrictEqual(env.H.queued().map(function (e) { return e.params[0]; }), [9]);

    // Only the producer's running buff counts: a buffed lower building does not stop it.
    env.world.buffed[5] = true;
    assert.deepStrictEqual(orderBuffs(env.plan()), { Barracks: 'BarBuff' });
    env.world.buffed[9] = true;
    assert.deepStrictEqual(orderBuffs(env.plan()), { Barracks: '' });

    // A grid hold is judged at run time by the engine.
    var buffNow = env.handlers['production.buff'];
    env.mod.buffEngine.holds()[9] = env.T + 1000;
    buffNow([9, 'Barracks', 'BarBuff', 0]);
    assert.strictEqual(env.world.attempts.length, 1);   // only the order above
    delete env.mod.buffEngine.holds()[9];

    // The handler re-checks the producer before it applies.
    buffNow([5, 'Barracks', 'BarBuff']);
    assert.strictEqual(env.world.attempts.length, 1);
    assert.strictEqual(debugs(env, 'producer of Barracks changed').length, 1);
});

t.test('a held order takes no ordersPerPass slot', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }, { type: 1, buildings: [{ name: 'ProvisionHouse', grid: 13, level: 1 }] }],
        costs: { Rifleman: [], Fish: [] },
        buildings: { Barracks: row('Rifleman'), ProvisionHouse: row('Fish') },
        extra: { ordersPerPass: 1 }
    });
    var S = env.S;
    env.mod.orderHolds().Barracks = env.T + 1800000;
    var q = named(env.plan(), 'production.order');
    assert.strictEqual(q.length, 1);
    assert.strictEqual(q[0].params[4], 'ProvisionHouse');
    var rows = env.mod.lastPass().rows;
    var held = rows.filter(function (r) { return r.key === 'Barracks'; })[0];
    assert.strictEqual(held.status, S.DemandStatus.Held);
    assert.strictEqual(rows.filter(function (r) { return r.status === S.DemandStatus.Deferred; }).length, 0);
    env.T += 1800001;
    q = named(env.plan(), 'production.order');
    assert.strictEqual(q.length, 1);
    assert.strictEqual(q[0].params[4], 'Barracks');
});

// --- switches -------------------------------------------------------------

t.test('switching off drops the module demand', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    env.plan();
    var demand = env.S.core.production.demand;
    assert.strictEqual(demand.list().length, 1);
    var s = env.H.settings.read('production');
    s.enabled = false;
    env.H.settings.write('production', s);
    env.S.kernel.lifecycle.applySettings.production();
    assert.strictEqual(demand.list().length, 0);
    assert.strictEqual(env.plan().length, 0);
});

t.test('automatic queues off at Save drops the needs, cancels nothing', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5) }
    });
    env.plan();
    var demand = env.S.core.production.demand;
    assert.strictEqual(demand.list().length, 1);
    var cancelled = [];
    env.S.kernel.queue.cancelByModule = function (id) { cancelled.push(id); return 0; };
    var s = env.H.settings.read('production');
    s.standing = false;
    env.H.settings.write('production', s);
    env.S.kernel.lifecycle.applySettings.production();
    assert.strictEqual(demand.list().length, 0);
    assert.deepStrictEqual(cancelled, []);
});

t.test('a queued action skips when its switch is off', function () {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }, { type: 2, buildings: BOOKBINDER }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff'), Bookbinder: row('') },
        extra: { standing: false, buffs: false, bookComplete: false }
    });
    var attempts = 0;
    env.S.core.actions.attempt = function () { attempts++; return true; };
    env.mod.buffEngine.apply = function () { attempts++; };
    env.handlers['production.order']([0, 'Rifleman', 5, 5, 'Barracks']);
    env.handlers['production.buff']([11, 'Barracks', 'BarBuff']);
    env.handlers['production.complete']([2]);
    assert.strictEqual(attempts, 0);
    assert.strictEqual(debugs(env, 'automatic queues are off - skipping order of').length, 1);
    assert.strictEqual(debugs(env, 'buffs are off').length, 1);
    assert.strictEqual(debugs(env, 'auto-complete is off').length, 1);
});

t.test('removed exports and the note enum are gone; itemsFor is exported', function () {
    var env = setup();
    var P = env.S.modules.production;
    ['recent', 'assess', 'completeNow', 'stackFor', 'defaultStack', 'holdLabel',
     'note', 'noteResult', 'resultText'].forEach(function (k) {
        assert.strictEqual(P[k], undefined, k);
    });
    assert.strictEqual(env.S.ProductionNote, undefined);
    assert.strictEqual(typeof P.itemsFor, 'function');
    assert.strictEqual(typeof P.runsMax, 'function');
});

// A full bundle on the counting host stub: the real core readers, so a plan
// pass shows how many host reads it costs.
var PS = require('../stubs/production');

function countingSetup() {
    var w = PS.world({
        enumNames: { 1: 'provisionhouse', 2: 'bookbinder', 11: 'winery' },
        buffs: PS.buffDefs(4, ['3', '11']),
        stock: { Gold: 100 },
        // Queues 1 and 11 are idle, so both buffed rows order and carry their buff.
        queues: {
            1:  [],
            2:  [{ type: 'Manuscript', amount: 1, produced: 1, timeMs: 1000, collectedMs: 1000, bonus: 1, producedItems: 1 }],
            11: []
        },
        buildings: [{ name: 'ProvisionHouse', grid: 31, level: 2, type: 1, state: 0 },
                    { name: 'Bookbinder', grid: 32, level: 1, type: 2, state: 0 },
                    { name: 'Winery', grid: 33, level: 1, type: 11, state: 0 }]
    });
    var H = harness.boot({ host: { swmmo: w.swmmo } });
    PS.install(H, w);
    var S = H.Steward;
    // Buff targeting and stock are not what this counts; both say yes.
    S.core.buffs.queueBuffMatch = function () { return true; };
    S.core.buffs.stock = function () { return 5; };
    H.settings.write('production', {
        enabled: true, actionDelay: 100, ordersPerPass: 2, buffsPerPass: 2,
        standing: true, buffs: true, bookComplete: true, settingsVersion: 2,
        buildings: {
            ProvisionHouse: { item: 'BB_0', items: 2, buff: 'BB_2', enabled: true },
            Bookbinder:     { item: '', items: 1, buff: '', enabled: true },
            Winery:         { item: 'BB_1', items: 2, buff: 'BB_3', enabled: true }
        }
    });
    var reg = H.module('production');
    reg.boot();
    w.reset();
    return { H: H, S: S, w: w, reg: reg };
}

t.test('plan(): one pass reads the building vector at most twice and each queue at most once', function () {
    var b = countingSetup();
    b.H.clearQueued();
    b.reg.plan({ zone: { isHome: true } });
    var queued = b.H.queued();
    var names = queued.map(function (e) { return e.name; });
    // The pass did real work: the book completion and both orders, each with its buff.
    assert.ok(names.indexOf('production.complete') !== -1, names.join(','));
    assert.strictEqual(queued.filter(function (e) {
        return e.name === 'production.order' && e.params[5];
    }).length, 2, JSON.stringify(queued));
    // GetBuildings_vector: once for the queue types, once for the name index.
    assert.ok(b.w.counts.zoneBuildings <= 2, 'building vector reads: ' + JSON.stringify(b.w.counts));
    // The host's named lookup is asked per producer lookup: buff and need per name.
    assert.ok(b.w.counts.byNameIndex <= 4, 'named lookups: ' + JSON.stringify(b.w.counts));
    Object.keys(b.w.counts.queue).forEach(function (type) {
        assert.ok(b.w.counts.queue[type] <= 1, 'queue ' + type + ' read ' + b.w.counts.queue[type] + ' times');
    });
    assert.ok(b.w.counts.queue[2] === 1 && b.w.counts.queue[1] === 1 && b.w.counts.queue[11] === 1,
        JSON.stringify(b.w.counts.queue));
});

// The live shape of a queue building: no production state and no
// ResourceCreation, so the queue alone says whether it is producing. The real
// core readers and buffBlock run; only buff targeting and stock say yes.
function liveHouse(queue, opts) {
    opts = opts || {};
    var w = PS.world({
        enumNames: { 5: 'provisionhouse2' },
        buffs: PS.buffDefs(4, ['3']),
        stock: { Gold: 100 },
        queues: { 5: queue },
        queueGrids: opts.queueGrids || {},
        buildings: [{ name: 'ProvisionHouse2', grid: 1005, level: 1, type: 5 }]
    });
    var H = harness.boot({ host: { swmmo: w.swmmo } });
    PS.install(H, w);
    var S = H.Steward;
    S.core.buffs.queueBuffMatch = function () { return true; };
    S.core.buffs.stock = function () { return 5; };
    H.settings.write('production', {
        enabled: true, actionDelay: 100, ordersPerPass: 2, buffsPerPass: 2,
        standing: true, buffs: true, bookComplete: false, settingsVersion: 2,
        buildings: { ProvisionHouse2: row('AddResource_Manuscript', 1, 'BB_2') }
    });
    var reg = H.module('production');
    reg.boot();
    w.reset();
    var env = { H: H, S: S, w: w, reg: reg };
    env.plan = function () {
        H.clearQueued();
        reg.plan({ zone: { isHome: true } });
        return H.queued();
    };
    return env;
}

function manuscript(produced) {
    return { type: 'AddResource_Manuscript', amount: 3, produced: produced, timeMs: 1000, collectedMs: 0, bonus: 1 };
}

t.test('a producing queue building without ResourceCreation gets its buff reapplied', function () {
    var env = liveHouse([manuscript(1)]);
    var q = env.plan();
    assert.deepStrictEqual(plain(named(q, 'production.rebuff').map(function (e) { return e.params; })),
        [[1005, 'ProvisionHouse2', 'BB_2']]);
    assert.strictEqual(named(q, 'production.order').length, 0);
    // The order rider's gate and the precheck's last check both accept it.
    var b = env.S.core.buildings.byName('ProvisionHouse2')[0];
    assert.strictEqual(env.S.modules.production.buffEngine.eligible(b, null), env.S.BuffVerdict.Ok);
    assert.strictEqual(env.S.core.buildings.buffBlock(b), null);
});

t.test('an idle or finished queue building is not reapplied', function () {
    assert.strictEqual(named(liveHouse([]).plan(), 'production.rebuff').length, 0);
    assert.strictEqual(named(liveHouse([manuscript(3)]).plan(), 'production.rebuff').length, 0);
});

t.test('a reapply skip says why once, and again after the building was eligible', function () {
    // The queue runs at another building: the head is the row's item, but this
    // building is not producing.
    var env = liveHouse([manuscript(1)], { queueGrids: { 5: 2000 } });
    var line = 'ProvisionHouse2 grid 1005 cannot take BB_2 now: queue not producing';
    assert.strictEqual(named(env.plan(), 'production.rebuff').length, 0);
    assert.strictEqual(named(env.plan(), 'production.rebuff').length, 0);
    assert.strictEqual(debugs(env, line).length, 1);
    // Eligible again: the reapply is queued and the refusal is forgotten.
    env.w.queueGrids = {};
    assert.strictEqual(named(env.plan(), 'production.rebuff').length, 1);
    assert.strictEqual(debugs(env, line).length, 1);
    env.w.queueGrids = { 5: 2000 };
    assert.strictEqual(named(env.plan(), 'production.rebuff').length, 0);
    assert.strictEqual(debugs(env, line).length, 2);
});

t.test('plan() runs in a read pass that is closed afterwards, also when a phase throws', function () {
    var b = countingSetup();
    var HR = b.S.kernel.hostRead;
    var seen = [];
    b.S.core.production.demand.dropOwner = function () {
        seen.push(HR.inPass());
        throw new Error('boom');
    };
    b.reg.plan({ zone: { isHome: true } });
    assert.deepStrictEqual(seen, [true]);
    assert.strictEqual(HR.inPass(), false);
    assert.ok(b.H.logs().some(function (l) {
        return l.level === 'error' && l.args.join(' ').indexOf('standing phase threw') !== -1;
    }));
});

t.test('a hidden-by-name row is never ordered or buffed, even when saved and enabled', function () {
    var env = setup({
        types: [{ type: 77, buildings: [{ name: 'StarfallAirship', grid: 11, level: 1 }] },
                { type: 1, buildings: [{ name: 'ProvisionHouse', grid: 12, level: 1 }] }],
        costs: { StarItem: [], Sandwich: [] },
        buildings: { StarfallAirship: row('StarItem', 5, 'StarBuff'), ProvisionHouse: row('Sandwich', 1) }
    });
    env.world.entries[77] = [];
    env.world.entries[1] = [];
    var q = env.plan();
    var keys = ownNeeds(env).map(function (n) { return n.key; });
    assert.strictEqual(keys.indexOf('StarfallAirship'), -1);
    assert.deepStrictEqual(plain(keys.filter(function (k) { return k === 'ProvisionHouse'; })), ['ProvisionHouse']);
    var orders = named(q, 'production.order');
    assert.deepStrictEqual(plain(orders.map(function (e) { return e.params[4]; })), ['ProvisionHouse']);
    // Running the queued orders reaches the host only for the shown row.
    for (var i = 0; i < orders.length; i++) env.handlers['production.order'](orders[i].params);
    assert.strictEqual(env.world.orders.filter(function (o) { return o.type === 77; }).length, 0);
    assert.strictEqual(env.world.attempts.filter(function (a) {
        return String(a.def && a.def.label).indexOf('StarfallAirship') >= 0;
    }).length, 0);
    assert.strictEqual(debugs(env, 'is hidden by name').length, 1);
    env.plan();
    assert.strictEqual(debugs(env, 'is hidden by name').length, 1);

    // The scope is unchanged: the model still sees the name to hide it.
    assert.strictEqual(env.mod.queueNames().StarfallAirship, 77);
    assert.strictEqual(env.mod.hiddenName('StarfallAirship'), true);
    assert.strictEqual(env.mod.hiddenName('ProvisionHouse'), false);
});

t.test('production declares the Economy Advisor dashboard, fixed at registration', function () {
    var H = harness.boot();
    var S = H.Steward;
    var m = S.kernel.registry.get('production');
    assert.ok(m && m.ui);
    assert.strictEqual(m.ui.dashboard, S.Dashboard.Economy);
    assert.strictEqual(S.kernel.registry.dashboardOf('production'), S.Dashboard.Economy);
    assert.ok(S.kernel.registry.onDashboard(S.Dashboard.Economy).some(function (x) {
        return x.id === 'production';
    }));
});

// An order sent with a rider buff, ended unseen. seen is read by the stub
// check the core would run on its cached queue; bases records what it got.
function lateOrder(extra) {
    var env = setup({
        types: [{ type: 0, buildings: BARRACKS }],
        costs: { Rifleman: [] },
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff') }
    });
    env.late = { seen: false, bases: [] };
    env.handlers['production.order']([0, 'Rifleman', 5, 5, 'Barracks', 'BarBuff']);
    var def = env.world.attempts[0].def;
    def.check = function (base) { env.late.bases.push(base); return env.late.seen; };
    env.late.base = { queued: 0 };
    if (!extra || extra.send !== false) def.send(env.late.base);
    return env;
}

t.test('an unseen order that shows late releases the hold and queues the buff', function () {
    var env = lateOrder();
    finish(env, 'Failed', { unseen: true });
    assert.strictEqual(env.mod.orderBreaker.snapshot().run, 1);
    assert.strictEqual(hasHold(env, 'Barracks'), true);
    env.late.seen = true;
    env.world.entries[0] = [{ item: 'Rifleman', finished: false }];
    var q = env.plan();
    assert.strictEqual(hasHold(env, 'Barracks'), false);
    assert.strictEqual(env.mod.orderBreaker.snapshot().run, 0);
    assert.strictEqual(named(q, 'production.order').length, 0);
    assert.strictEqual(named(q, 'production.rebuff').length, 0);
    assert.strictEqual(env.mod.isPlaced(0, 'Rifleman'), true);
    var b = named(q, 'production.buff');
    assert.strictEqual(b.length, 1);
    assert.deepStrictEqual(plain(b[0].params), [11, 'Barracks', 'BarBuff', 0]);
    assert.strictEqual(env.late.bases[0], env.late.base);
    assert.deepStrictEqual(Object.keys(env.mod.lateSeen()), []);
    assert.strictEqual(logsOf(env, 'log', 'seen late').length, 1);
    assert.strictEqual(env.world.sends.length, 1);
});

t.test('an unseen order still not shown keeps its hold and queues no buff', function () {
    var env = lateOrder();
    finish(env, 'Failed', { unseen: true });
    var q = env.plan();
    assert.strictEqual(env.mod.orderHolds().Barracks, env.T + 1800000);
    assert.strictEqual(env.mod.orderBreaker.snapshot().run, 1);
    assert.strictEqual(named(q, 'production.buff').length, 0);
    assert.strictEqual(named(q, 'production.order').length, 0);
});

t.test('a late sighting after the hold ran out changes nothing', function () {
    var env = lateOrder();
    finish(env, 'Failed', { unseen: true });
    env.plan();
    env.T += 1800001;
    env.plan();
    env.late.seen = true;
    var q = env.plan();
    assert.strictEqual(env.mod.orderBreaker.snapshot().run, 1);
    assert.strictEqual(named(q, 'production.buff').length, 0);
    assert.strictEqual(logsOf(env, 'log', 'seen late').length, 0);
});

t.test('a refused or dropped order is never taken as seen late', function () {
    var refused = lateOrder();
    finish(refused, 'Refused');
    refused.late.seen = true;
    var q = refused.plan();
    assert.strictEqual(named(q, 'production.buff').length, 0);
    assert.strictEqual(refused.mod.orderBreaker.snapshot().run, 0);
    assert.strictEqual(refused.late.bases.length, 0);

    var dropped = lateOrder();
    dropped.late.seen = true;
    q = dropped.plan();
    assert.strictEqual(named(q, 'production.buff').length, 0);
    assert.strictEqual(hasHold(dropped, 'Barracks'), true);
    assert.strictEqual(dropped.late.bases.length, 0);
});

t.test('a late sighting closes an open order breaker', function () {
    var env = lateOrder();
    for (var i = 0; i < 4; i++) env.mod.orderBreaker.miss();
    finish(env, 'Failed', { unseen: true });
    assert.strictEqual(env.mod.orderBreaker.snapshot().open, true);
    env.late.seen = true;
    env.world.entries[0] = [{ item: 'Rifleman', finished: false }];
    env.plan();
    var snap = env.mod.orderBreaker.snapshot();
    assert.strictEqual(snap.open, false);
    assert.strictEqual(snap.run, 0);
});

// --- a type held for another owner --------------------------------------

function twoQueues() {
    return setup({
        types: [{ type: 0, buildings: BARRACKS }, { type: 2, buildings: BOOKBINDER }],
        buildings: { Barracks: row('Rifleman', 5, 'BarBuff'), Bookbinder: row('Manuscript') }
    });
}

t.test('a type hold of quests holds the automatic queue of that type only, until released', function () {
    var env = twoQueues();
    var S = env.S;
    var demand = S.core.production.demand;
    demand.hold('quests', 'q', { type: 0, label: 'Quest' });
    var orders = named(env.plan(), 'production.order');
    assert.deepStrictEqual(orders.map(function (e) { return e.params[4]; }), ['Bookbinder']);
    var mine = env.mod.lastPass().rows.filter(function (r) { return r.key === 'Barracks'; })[0];
    assert.strictEqual(mine.status, S.DemandStatus.Held);

    demand.release('quests', 'q');
    orders = named(env.plan(), 'production.order');
    assert.deepStrictEqual(orders.map(function (e) { return e.params[4]; }).sort(), ['Barracks', 'Bookbinder']);
});

t.test('an order queued before a hold of its type is skipped; other types still go out', function () {
    var env = twoQueues();
    var orders = named(env.plan(), 'production.order');
    assert.strictEqual(orders.length, 2);
    env.S.core.production.demand.hold('quests', 'q', { type: 0, label: 'Quest' });
    orders.forEach(function (e) { env.handlers['production.order'](e.params); });
    assert.deepStrictEqual(env.world.orders.map(function (o) { return o.type; }), [2]);
    assert.strictEqual(env.world.attempts.length, 1);
    assert.strictEqual(logsOf(env, 'log', 'is held for Quest').length, 1);
});

t.test('an order queued before a hold of its kind or item is skipped too', function () {
    [{ item: 'Rifleman' }, { kind: 'units' }].forEach(function (h) {
        var env = twoQueues();
        if (h.kind) h = { kind: env.S.ProductionKind.Units };
        var order = named(env.plan(), 'production.order').filter(function (e) { return e.params[0] === 0; })[0];
        env.S.core.production.demand.hold('adventures', 'run', h);
        env.handlers['production.order'](order.params);
        assert.strictEqual(env.world.orders.length, 0);
    });
});

// --- the Engineering Manual, a zone buff of the Siege Workshop ----------------

var MANUAL = 'ProvisionerBuffArtificerStudy1';

// The reapply world with the manual on the row; world.zone is what the zone
// buff check answers (null: free).
function manualWorld(o) {
    var cfg = { buildings: { Workshop: row('Sword', 1, MANUAL) } };
    for (var k in (o || {})) cfg[k] = o[k];
    var env = reapplyWorld(cfg);
    var F = env.S.core.buffs;
    env.world.zone = null;
    F.isQueueZoneBuff = function (name) { return name === MANUAL; };
    F.zoneBuffBlock = function () { return env.world.zone; };
    F.queueBuff = function (name, grid, bName) { return { label: 'queue buff', args: [name, grid, bName] }; };
    F.queueBuffBlock = function (name, b) { return env.world.zone || env.world.block[b.grid] || null; };
    return env;
}

t.test('manual: reapplied through queueBuff, whatever buff the building has', function () {
    var env = manualWorld({ buffed: { 30: true } });
    var q = rebuffs(env);
    assert.deepStrictEqual(plain(q.map(function (e) { return e.params; })), [[30, 'Workshop', MANUAL]]);
    env.handlers['production.rebuff'](q[0].params);
    assert.strictEqual(env.world.attempts.length, 1);
    assert.deepStrictEqual(plain(env.world.attempts[0].def.args), [MANUAL, 30, 'Workshop']);
});

t.test('manual: a running or unreadable zone buff waits, is said once, and goes again after it ends', function () {
    var env = manualWorld();
    env.world.zone = 'zone buff already running';
    assert.strictEqual(rebuffs(env).length, 0);
    assert.strictEqual(rebuffs(env).length, 0);
    assert.strictEqual(debugs(env, 'zone buff already running').length, 1);
    env.world.zone = null;
    assert.strictEqual(rebuffs(env).length, 1);
    env.world.zone = 'zone buff state unreadable';
    assert.strictEqual(rebuffs(env).length, 0);
    assert.strictEqual(debugs(env, 'zone buff state unreadable').length, 1);
});

t.test('manual: not sent while the workshop is not producing', function () {
    assert.strictEqual(rebuffs(manualWorld({ block: { 30: 'queue not producing' } })).length, 0);
    var env = manualWorld({ block: { 30: 'queue not producing' } });
    env.handlers['production.buff']([30, 'Workshop', MANUAL, 1]);
    assert.strictEqual(env.world.attempts.length, 0);
    env.world.block = {};
    env.handlers['production.buff']([30, 'Workshop', MANUAL, 1]);
    assert.strictEqual(env.world.attempts.length, 1);
});

t.test('manual: rides with an order only while none runs in the zone', function () {
    var env = manualWorld({ entries: { 30: [] } });
    assert.strictEqual(named(env.plan(), 'production.order')[0].params[5], MANUAL);
    env.world.zone = 'zone buff already running';
    assert.strictEqual(named(env.plan(), 'production.order')[0].params[5], '');
});

t.test('manual: a row without an item sends it for any work, not while one runs or the switch is off', function () {
    var bare = { buildings: { Workshop: row('', 1, MANUAL) }, entries: { 30: [{ item: 'Axe', finished: false }] } };
    var env = manualWorld(bare);
    var q = env.plan();
    assert.deepStrictEqual(q.map(function (e) { return e.name; }), ['production.rebuff']);
    env.handlers['production.rebuff'](q[0].params);
    assert.strictEqual(env.world.attempts.length, 1);
    assert.deepStrictEqual(plain(env.world.attempts[0].def.args), [MANUAL, 30, 'Workshop']);

    env = manualWorld(bare);
    env.world.zone = 'zone buff already running';
    assert.strictEqual(env.plan().length, 0);
    env.world.zone = null;
    edit(env, function (s) { s.buffsWithoutItem = false; });
    assert.strictEqual(env.plan().length, 0);
});

// --- the limit of a row ------------------------------------------------------

function limited(r, limit) {
    r.limit = limit;
    return r;
}

// An idle Barracks ordering 5 Rifleman a time up to 100, and an idle
// Provision House without a limit that must go on whatever the first one does.
function limitWorld(o) {
    var cfg = {
        types: [{ type: 0, buildings: BARRACKS }, { type: 1, buildings: [{ name: 'ProvisionHouse', grid: 13, level: 1 }] }],
        costs: { Rifleman: [], Fish: [] },
        buildings: { Barracks: limited(row('Rifleman', 5), 100), ProvisionHouse: row('Fish', 2) }
    };
    for (var k in (o || {})) cfg[k] = o[k];
    return setup(cfg);
}

function orderedNames(env) {
    return named(env.plan(), 'production.order').map(function (e) { return e.params[4]; }).sort();
}

function needKeys(env) {
    return plain(ownNeeds(env).map(function (n) { return n.key; })).sort();
}

t.test('limitOf: whole pieces above 0, anything else is no limit', function () {
    var limitOf = setup().mod.limitOf;
    assert.strictEqual(limitOf(100), 100);
    assert.strictEqual(limitOf(2.7), 2);
    [0, 0.5, -3, NaN, Infinity, '100', null, undefined].forEach(function (v) {
        assert.strictEqual(limitOf(v), 0, String(v));
    });
});

t.test('limitInfo: the amount where the runs arrive, and whether it holds the row', function () {
    var env = setup({ star: { Rifleman: 98, Manuscript: 7 }, arrival: { Knight: false, Archer: null } });
    var info = env.mod.limitInfo;
    assert.deepStrictEqual(plain(info(0, 'Rifleman', 100)),
        { limit: 100, possible: true, amount: 98, where: 'in the star', held: false });
    assert.deepStrictEqual(plain(info(2, 'Manuscript', 7)),
        { limit: 7, possible: true, amount: 7, where: 'in the mayor\'s house', held: true });
    // Without a limit nothing is held, whether the amount is known or not.
    assert.strictEqual(info(0, 'Rifleman', 0).held, false);
    ['Knight', 'Archer'].forEach(function (item) {
        assert.deepStrictEqual(plain(info(0, item, 100)),
            { limit: 100, possible: false, amount: null, where: 'in the star', held: true });
        assert.strictEqual(info(0, item, 0).held, false);
    });
});

t.test('limit: no key and 0 order as before and read no amount', function () {
    var params = [undefined, 0].map(function (v) {
        var r = row('Rifleman', 5);
        if (v !== undefined) r.limit = v;
        var env = limitWorld({ buildings: { Barracks: r }, star: { Rifleman: 1000 } });
        var q = named(env.plan(), 'production.order');
        assert.strictEqual(q.length, 1);
        env.handlers['production.order'](q[0].params);
        assert.strictEqual(env.world.attempts.length, 1);
        assert.deepStrictEqual(env.world.reads, []);
        assert.deepStrictEqual(plain(env.mod.lastPass().limited), []);
        return plain(q[0].params);
    });
    assert.deepStrictEqual(params[0], [0, 'Rifleman', 5, 5, 'Barracks', '']);
    assert.deepStrictEqual(params[1], params[0]);
});

t.test('limit: below it one order of the full Items runs, at or above it none and no need', function () {
    var env = limitWorld({ star: { Rifleman: 98 } });
    var q = named(env.plan(), 'production.order').filter(function (e) { return e.params[4] === 'Barracks'; });
    assert.strictEqual(q.length, 1);
    assert.deepStrictEqual(plain(q[0].params), [0, 'Rifleman', 5, 5, 'Barracks', '']);
    env.handlers['production.order'](q[0].params);
    assert.strictEqual(env.world.orders[0].n, 5);
    assert.strictEqual(env.world.attempts.length, 1);

    [100, 103].forEach(function (amount) {
        var full = limitWorld({ star: { Rifleman: amount } });
        assert.deepStrictEqual(orderedNames(full), ['ProvisionHouse'], String(amount));
        assert.deepStrictEqual(needKeys(full), ['ProvisionHouse'], String(amount));
    });
});

t.test('limit: an amount that cannot be read holds the row, and only that row', function () {
    [
        { star: { Rifleman: null } },
        { arrival: { Rifleman: false } },
        { arrival: { Rifleman: null } },
        { star: { Rifleman: 'throw' } },
        { arrival: { Rifleman: 'throw' } }
    ].forEach(function (o) {
        var env = limitWorld(o);
        assert.deepStrictEqual(orderedNames(env), ['ProvisionHouse'], JSON.stringify(o));
        assert.deepStrictEqual(needKeys(env), ['ProvisionHouse'], JSON.stringify(o));
        assert.strictEqual(env.mod.lastPass().limited[0].amount, null, JSON.stringify(o));
    });
});

t.test('limit: a held row takes no ordersPerPass slot', function () {
    var env = limitWorld({ star: { Rifleman: 100 }, extra: { ordersPerPass: 1 } });
    assert.deepStrictEqual(orderedNames(env), ['ProvisionHouse']);
    // Below the limit the same row does take the one slot.
    env.world.star.Rifleman = 99;
    assert.deepStrictEqual(orderedNames(env), ['Barracks']);
});

t.test('limit: orders go on by themselves once the amount is below it again', function () {
    var env = limitWorld({ star: { Rifleman: 100 } });
    assert.deepStrictEqual(orderedNames(env), ['ProvisionHouse']);
    env.world.star.Rifleman = 99;
    assert.deepStrictEqual(orderedNames(env), ['Barracks', 'ProvisionHouse']);
    assert.deepStrictEqual(plain(env.mod.lastPass().limited), []);
});

t.test('limit: a queued order is not sent when its row is held by then', function () {
    var noLimit = { Barracks: row('Rifleman', 5) };
    [
        { change: function (env) { env.world.star.Rifleman = 100; }, says: 'waits: 100 of 100 in the star' },
        { change: function (env) { env.world.star.Rifleman = null; }, says: 'waits: amount in the star not readable' },
        { change: function (env) { edit(env, function (s) { s.buildings.Barracks.limit = 50; }); },
          says: 'waits: 98 of 50 in the star', buildings: noLimit }
    ].forEach(function (c) {
        var o = { star: { Rifleman: 98 } };
        if (c.buildings) o.buildings = c.buildings;
        var env = limitWorld(o);
        var q = named(env.plan(), 'production.order').filter(function (e) { return e.params[4] === 'Barracks'; });
        assert.strictEqual(q.length, 1, c.says);
        c.change(env);
        env.handlers['production.order'](q[0].params);
        assert.strictEqual(env.world.orders.length, 0, c.says);
        assert.strictEqual(env.world.attempts.length, 0, c.says);
        assert.strictEqual(hasHold(env, 'Barracks'), false, c.says);
        assert.strictEqual(env.mod.orderBreaker.snapshot().run, 0, c.says);
        assert.strictEqual(logsOf(env, 'log', c.says).length, 1, c.says);
    });
});

t.test('limit: lastPass lists the held rows, none with automatic queues off', function () {
    var env = limitWorld({ star: { Rifleman: 103 } });
    env.plan();
    assert.deepStrictEqual(plain(env.mod.lastPass().limited),
        [{ name: 'Barracks', type: 0, item: 'Rifleman', limit: 100, amount: 103 }]);
    assert.deepStrictEqual(plain(env.mod.lastPass().rows.map(function (r) { return r.key; })), ['ProvisionHouse']);
    edit(env, function (s) { s.standing = false; });
    env.plan();
    assert.deepStrictEqual(plain(env.mod.lastPass().limited), []);
});

t.test('limit: the reapply of a buff does not follow it', function () {
    var worlds = [{ make: reapplyWorld, buff: 'WorkBuff' }, { make: manualWorld, buff: MANUAL }];
    worlds.forEach(function (w) {
        [true, false].forEach(function (withoutItem) {
            [0, 100].forEach(function (limit) {
                var text = w.buff + ' ' + withoutItem + ' ' + limit;
                var o = { star: { Sword: 100 }, extra: { buffsWithoutItem: withoutItem },
                          buildings: { Workshop: limited(row('Sword', 1, w.buff), limit) } };
                var env = w.make(o);
                var q = env.plan();
                assert.deepStrictEqual(q.map(function (e) { return e.name; }), ['production.rebuff'], text);
                assert.deepStrictEqual(plain(q[0].params), [30, 'Workshop', w.buff], text);
                assert.strictEqual(env.mod.lastPass().limited.length, limit ? 1 : 0, text);
                env.handlers['production.rebuff'](q[0].params);
                assert.strictEqual(env.world.attempts.length, 1, text);

                // Another item at the head takes no buff, held or not.
                o.entries = { 30: [{ item: 'Axe', finished: false }] };
                assert.strictEqual(w.make(o).plan().length, 0, text);
            });
        });
    });
});

t.test('limit: an idle held row sends neither its order nor the buff that rides on it', function () {
    var env = reapplyWorld({ entries: { 30: [] }, star: { Sword: 100 },
                             buildings: { Workshop: limited(row('Sword', 1, 'WorkBuff'), 100) } });
    assert.strictEqual(env.plan().length, 0);
});

t.test('limit: the Bookbinder at its limit orders nothing but still completes its book', function () {
    var o = bookbinder(true, true);
    o.buildings.Bookbinder.limit = 10;
    o.star = { Manuscript: 10 };
    var env = setup(o);
    assert.deepStrictEqual(env.plan().map(function (e) { return e.name; }), ['production.complete']);
    env.handlers['production.complete']([2]);
    assert.strictEqual(env.world.attempts.length, 1);
    // The queue is empty after the completion, so only the limit keeps it idle.
    env.world.entries[2] = [];
    assert.strictEqual(env.plan().length, 0);
    assert.strictEqual(debugs(env, 'waits: 10 of 10 in the mayor\'s house').length, 1);
    env.world.star.Manuscript = 9;
    assert.deepStrictEqual(orderedNames(env), ['Bookbinder']);
});

t.test('limit: a need of another owner for the same item stays as it was', function () {
    var env = limitWorld({ star: { Rifleman: 100 } });
    var S = env.S;
    S.core.production.demand.put('quests', 'q', {
        label: 'Quest', type: 0, item: 'Rifleman', items: 8, basis: S.DemandBasis.Queue, priority: S.ProductionPriority.RunNow
    });
    function theirs() {
        return plain(S.core.production.demand.list().filter(function (n) { return n.owner === 'quests'; }));
    }
    var before = theirs();
    assert.strictEqual(before.length, 1);
    assert.deepStrictEqual(orderedNames(env), ['ProvisionHouse']);
    assert.deepStrictEqual(theirs(), before);
    assert.deepStrictEqual(needKeys(env), ['ProvisionHouse']);
});

t.test('limit: a held row is said once, and again only after its state changed', function () {
    var env = limitWorld({ star: { Rifleman: 100 } });
    var line = 'Barracks automatic queue Rifleman waits: ';
    env.plan();
    env.plan();
    // Another amount at the limit is the same state.
    env.world.star.Rifleman = 103;
    env.plan();
    assert.strictEqual(debugs(env, line).length, 1);
    assert.strictEqual(debugs(env, line + '100 of 100 in the star').length, 1);

    env.world.star.Rifleman = null;
    env.plan();
    env.plan();
    assert.strictEqual(debugs(env, line).length, 2);
    assert.strictEqual(debugs(env, line + 'amount in the star not readable').length, 1);

    env.world.star.Rifleman = 99;
    env.plan();
    assert.strictEqual(debugs(env, line).length, 2);
    env.world.star.Rifleman = 100;
    env.plan();
    assert.strictEqual(debugs(env, line).length, 3);
});

t.test('limit: a row without an item ignores a stored one; its buff follows buffsWithoutItem alone', function () {
    [true, false].forEach(function (on) {
        // Amounts at the limit, so a limit that did count would show.
        var env = bareWorld({ buildings: { Workshop: limited(row('', 1, 'WorkBuff'), 100) },
                              star: { Sword: 100, '': 100 }, extra: { buffsWithoutItem: on } });
        assert.deepStrictEqual(env.plan().map(function (e) { return e.name; }), on ? ['production.rebuff'] : []);
        env.world.entries[30] = [];
        assert.strictEqual(env.plan().length, 0);
        assert.deepStrictEqual(env.world.reads, []);
        assert.deepStrictEqual(plain(env.mod.lastPass().limited), []);
    });
});
