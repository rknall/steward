'use strict';

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');
var Z = require('../stubs/zone');
var ZG = require('../stubs/zonegen');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

var TYPES = ['Stone', 'BronzeOre', 'Marble', 'IronOre', 'GoldOre',
             'Coal', 'Granite', 'TitaniumOre', 'Salpeter'];

// A production buff definition (type 0) aimed at the given targets.
function bdef(targets, type) {
    return {
        GetBuffType:                 function () { return typeof type === 'number' ? type : 0; },
        GetTargetDescription_string: function () { return targets; },
        GetTargetGroup_string:       function () { return ''; }
    };
}

var DEFS = { MineBuff: bdef('Workyard'), BakeryBuff: bdef('Bakery') };

// Mining settings with every type off except the ones in `on`
// (type name -> overrides of the deposit entry).
function settingsFor(on, extra) {
    var deposits = {};
    for (var i = 0; i < TYPES.length; i++) {
        deposits[TYPES[i]] = { enabled: false, build: false, upgrade: false, targetLevel: 3,
                               pause: false, buff: '', refill: '' };
    }
    for (var name in on) {
        deposits[name].enabled = true;
        for (var k in on[name]) deposits[name][k] = on[name][k];
    }
    // buffVersion: these settings model a user who picked buffs in the buff UI.
    var s = { enabled: true, actionDelay: 0, pauseThreshold: 50, buffVersion: 1,
              deposits: deposits };
    for (var e in (extra || {})) s[e] = extra[e];
    return s;
}

// A booted home island. o: buildings (list), deposits (type -> list),
// stock (MineBuff amount, default 5), on / extra (settings). Returns the
// harness plus the mining module, its breaker on a test clock (env.T) and
// the packet recorder.
function setup(o) {
    o = o || {};
    var H = harness.boot();
    // Buff and upgrade logic, not the home gate: no zone-helper provider, so
    // the home settle window does not hold the upgrade pass. Each boot is a
    // fresh Steward, so nothing needs restoring.
    ZG.degraded(H.Steward);
    A.install(H, {
        buffs:    [{ type: 'MineBuff', amount: typeof o.stock === 'number' ? o.stock : 5, uid: 'u1' }],
        buffDefs: DEFS
    });
    var z = H.zone.zone().buildQueue(0, 4);
    var bl = o.buildings || [];
    for (var i = 0; i < bl.length; i++) z.building(bl[i]);
    for (var type in (o.deposits || {})) z.deposits(type, o.deposits[type]);
    H.installZone(z);
    // The home precheck reads the zone view, which needs a numeric viewed zone id.
    H.host.game.gi.mCurrentViewedZoneID = 1;
    var sent = AC.wire(H);
    H.settings.write('mining', settingsFor(o.on || { IronOre: { buff: 'MineBuff' } }, o.extra));

    var env = { T: 1000000, H: H, sent: sent, onSend: null };
    var mining = H.Steward.modules.mining;
    mining.buffBreaker.clock = function () { return env.T; };
    var gi = H.host.game.gi;
    var send = gi.SendServerAction;
    gi.SendServerAction = function () {
        send.apply(this, arguments);
        if (env.onSend) env.onSend(sent.actions[sent.actions.length - 1]);
    };
    env.mining = mining;
    env.mod = H.module('mining');
    env.plan = function () {
        H.clearQueued();
        env.mod.plan({ zone: { isHome: true } });
        return H.queued();
    };
    return env;
}

function mine(grid, opts) {
    var o = { name: 'IronMine', grid: grid, productionState: 0 };
    for (var k in (opts || {})) o[k] = opts[k];
    return Z.building(o);
}

function named(list, name) {
    return list.filter(function (q) { return q.name === name; });
}

function grids(list) {
    return named(list, 'mining.buffBuilding').map(function (q) { return q.params[0]; });
}

// The registered mining.buffBuilding handler, captured while the module boots.
function buffAction(env) {
    var q = env.H.Steward.kernel.queue;
    var orig = q.action;
    var fn = null;
    q.action = function (name, f) {
        if (name === 'mining.buffBuilding') fn = f;
        return orig.apply(q, arguments);
    };
    env.mod.boot();
    q.action = orig;
    return fn;
}

// Runs one queued buffBuilding entry through its attempt to the end. An
// entry given without a home stamp gets the current one, as a plan made
// now would carry it.
function runBuff(env, params) {
    var fn = env.handler || (env.handler = buffAction(env));
    if (params.length < 5) params = params.concat([env.H.Steward.kernel.home.stamp()]);
    env.H.clearQueued();
    fn(params);
    AC.drive(env.H);
}

function logsMatching(env, level, text) {
    return env.H.logs().filter(function (l) {
        return l.level === level && l.category === 'mining' && l.args.join(' ').indexOf(text) >= 0;
    });
}

t.test("buff '' queues nothing", function () {
    var env = setup({ buildings: [mine(3)], on: { IronOre: { buff: '' } } });
    assert.strictEqual(grids(env.plan()).length, 0);
});

t.test('one mining.buffBuilding per eligible mine, at most BUFFS_PER_PLAN', function () {
    var env = setup({ buildings: [mine(9), mine(3), mine(5)] });
    var q = env.plan();
    assert.deepStrictEqual(grids(q), [3, 5]);
    var first = named(q, 'mining.buffBuilding')[0];
    assert.deepStrictEqual(plain(first.params),
        [3, 'IronMine', 'MineBuff', 'IronOre', env.H.Steward.kernel.home.stamp()]);
    assert.strictEqual(typeof first.params[4], 'string', 'a home plan carries a stamp');
    assert.strictEqual(first.delay, 0);
});

t.test('masons are buffed for Stone/Marble/Granite via masonName', function () {
    var env = setup({
        buildings: [Z.building({ name: 'Mason', grid: 4, productionState: 0 }),
                    Z.building({ name: 'GraniteMason', grid: 6, productionState: 0 })],
        on: { Stone: { buff: 'MineBuff' }, Granite: { buff: 'MineBuff' } }
    });
    var q = named(env.plan(), 'mining.buffBuilding');
    assert.strictEqual(q.length, 2);
    assert.deepStrictEqual(plain(q[0].params.slice(0, 2)), [4, 'Mason']);
    assert.deepStrictEqual(plain(q[1].params.slice(0, 2)), [6, 'GraniteMason']);
});

t.test('skips productionBuff, state != 0, upgrading, grids claimed by build/upgrade, zero stock, off home, unmatched buff', function () {
    var env = setup({
        buildings: [mine(1, { productionBuff: {} }), mine(2, { productionState: 2 }),
                    mine(3, { upgrading: true }), mine(4, { upgradable: true, upgrading: false }),
                    mine(5)],
        deposits:  { IronOre: [Z.deposit({ name: 'IronOre', grid: 4, amount: 500 })] },
        on:        { IronOre: { buff: 'MineBuff', upgrade: true, targetLevel: 3 } }
    });
    var q = env.plan();
    assert.strictEqual(named(q, 'mining.upgradeMine').length, 1);
    assert.deepStrictEqual(grids(q), [5]);

    assert.strictEqual(grids(setup({ buildings: [mine(5)], stock: 0 }).plan()).length, 0);

    var away = setup({ buildings: [mine(5)] });
    away.H.host.game.gi.isOnHomzone = function () { return false; };
    assert.strictEqual(grids(away.plan()).length, 0);

    var other = setup({ buildings: [mine(5)], on: { IronOre: { buff: 'BakeryBuff' } } });
    assert.strictEqual(grids(other.plan()).length, 0);
    assert.strictEqual(logsMatching(other, 'debug', 'does not target IronMine').length, 1);
});

t.test('an unreadable upgrade state queues no upgrade for that mine', function () {
    function plan(b) {
        return setup({
            buildings: [b],
            deposits:  { IronOre: [Z.deposit({ name: 'IronOre', grid: 4, amount: 500 })] },
            on:        { IronOre: { buff: 'MineBuff', upgrade: true, targetLevel: 3 } }
        }).plan();
    }
    // Control: a readable upgrade state lets the plan queue the upgrade.
    assert.strictEqual(named(plan(mine(4, { upgradable: true, upgrading: false })), 'mining.upgradeMine').length, 1);
    // Without IsUpgradeInProgress the state is unknown, so the grid waits.
    assert.strictEqual(named(plan(mine(4, { upgradable: true })), 'mining.upgradeMine').length, 0);
});

t.test('stock counts down within one pass', function () {
    var env = setup({
        buildings: [mine(3), mine(5), Z.building({ name: 'CoalMine', grid: 7, productionState: 0 })],
        stock: 1,
        on: { IronOre: { buff: 'MineBuff' }, Coal: { buff: 'MineBuff' } }
    });
    assert.deepStrictEqual(grids(env.plan()), [3]);
});

t.test('verified apply logs buffed and closes the breaker', function () {
    var b = mine(3);
    var env = setup({ buildings: [b] });
    var br = env.mining.buffBreaker;
    for (var i = 0; i < br.MISSES; i++) br.miss();
    assert.strictEqual(br.isOpen(), true);
    env.mining.buffHolds()[3] = env.T - 1;
    env.onSend = function () { b.productionBuff = {}; };
    runBuff(env, [3, 'IronMine', 'MineBuff', 'IronOre']);
    assert.strictEqual(env.sent.actions.length, 1);
    assert.strictEqual(env.sent.actions[0].id, 61);
    assert.strictEqual(env.sent.actions[0].p2, 3);
    assert.strictEqual(br.isOpen(), false);
    assert.strictEqual(br.snapshot().run, 0);
    assert.strictEqual(logsMatching(env, 'log', 'buffed IronMine on grid 3 with MineBuff').length, 1);
    assert.strictEqual(logsMatching(env, 'log', 'buff breaker closed').length, 1);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(env.mining.buffHolds(), 3), false);
});

t.test('5 unseen applies open the buff breaker and hold their grids; the specialist send guard stays closed', function () {
    var list = [mine(1), mine(2), mine(3), mine(4), mine(5)];
    var env = setup({ buildings: list });
    for (var g = 1; g <= 5; g++) runBuff(env, [g, 'IronMine', 'MineBuff', 'IronOre']);
    var br = env.mining.buffBreaker;
    assert.strictEqual(env.sent.actions.length, 5);
    assert.strictEqual(br.isOpen(), true);
    assert.strictEqual(logsMatching(env, 'warn', 'buff breaker open').length, 1);
    var holds = env.mining.buffHolds();
    for (var h = 1; h <= 5; h++) assert.strictEqual(holds[h], env.T + 1800000);
    assert.strictEqual(env.H.Steward.core.specialists.sendGuard.isOpen(), false);

    // Held grids stay skipped after the breaker closes again.
    br.verify('test');
    assert.strictEqual(grids(env.plan()).length, 0);
    env.T += 1800001;
    assert.deepStrictEqual(grids(env.plan()), [1, 2]);
});

t.test('a failed send holds the grid without counting a miss', function () {
    var env = setup({ buildings: [mine(3)] });
    env.H.host.game.gi.SendServerAction = function () { throw new Error('offline'); };
    runBuff(env, [3, 'IronMine', 'MineBuff', 'IronOre']);
    assert.strictEqual(env.mining.buffBreaker.snapshot().run, 0);
    assert.strictEqual(env.mining.buffHolds()[3], env.T + 1800000);
});

t.test('open breaker queues nothing until a probe is due, then one', function () {
    var env = setup({ buildings: [mine(3), mine(5)] });
    var br = env.mining.buffBreaker;
    for (var i = 0; i < br.MISSES; i++) br.miss();
    assert.strictEqual(grids(env.plan()).length, 0);
    env.T += br.COOLDOWN_MS;
    assert.deepStrictEqual(grids(env.plan()), [3]);
    assert.strictEqual(grids(env.plan()).length, 0);
});

t.test('a mine about to be paused is not buffed in the same pass', function () {
    var env = setup({
        buildings: [mine(10, { depositGrid: 10 }), mine(11, { depositGrid: 11 })],
        deposits:  { IronOre: [Z.deposit({ name: 'IronOre', grid: 10, amount: 10 }),
                               Z.deposit({ name: 'IronOre', grid: 11, amount: 100 })] },
        on:        { IronOre: { buff: 'MineBuff', pause: true } }
    });
    // A mine economy: the pause rule needs a positive read of ore per cycle.
    var prev = env.H.host.game.def;
    env.H.host.game.def = function (name) {
        if (name === 'ServerState::gEconomics') {
            return { GetResourcesCreationDefinitionForBuilding: function () {
                return { amountRemoved: 1 };
            } };
        }
        return typeof prev === 'function' ? prev.apply(this, arguments) : null;
    };
    var now = 1700000000000;
    env.mining.builds.clock = function () { return now; };
    function planTick(tick) {
        env.H.clearQueued();
        env.mod.plan({ zone: { isHome: true }, tick: tick });
        return env.H.queued();
    }

    // The low grid is claimed while its pause waits for confirmation, so only
    // the other grid is buffed.
    var first = planTick(1);
    assert.strictEqual(named(first, 'mining.setProduction').length, 0);
    assert.deepStrictEqual(grids(first), [11]);

    // The confirming pass queues the pause and still does not buff grid 10.
    now += env.mining.lowDeposit.CONFIRM_MS;
    var q = planTick(2);
    var pauses = named(q, 'mining.setProduction');
    assert.strictEqual(pauses.length, 1);
    assert.strictEqual(pauses[0].params[0], 10);
    assert.strictEqual(grids(q).indexOf(10), -1);
});

// --- foreign buildings from the host's name index ---------------------------

// The host's name index has been seen returning buildings of other names
// (Forester, Sawmill, event trees). Every name lookup of the installed zone
// answers with all of its buildings, as that index does in the field.
function foreignIndex(env) {
    var sdm = env.H.host.game.gi.mCurrentPlayerZone.mStreetDataMap;
    sdm.getBuildingsByName_vector = function () { return sdm.GetBuildings_vector(); };
}

function hostNames(list) {
    return named(list, 'mining.buffBuilding').map(function (q) { return q.params[1]; });
}

t.test('a name index returning foreign buildings buffs only the type\'s mine', function () {
    var env = setup({
        buildings: [mine(3),
                    Z.building({ name: 'Forester', grid: 4, productionState: 0 }),
                    Z.building({ name: 'StarfallSapling4', grid: 6, productionState: 0 }),
                    Z.building({ name: 'BalloonMarket', grid: 8, productionState: 0 })]
    });
    // MineBuff targets 'Workyard', which the mining pass matches for any
    // building name, so the name match filters none of the foreign ones.
    assert.strictEqual(!!env.H.Steward.core.buffs.buildingBuffMatch('MineBuff', 'Forester', true), true);
    foreignIndex(env);
    var q = env.plan();
    assert.deepStrictEqual(grids(q), [3]);
    assert.deepStrictEqual(hostNames(q), ['IronMine']);
});

t.test('a mason type never buffs foreign buildings from the Mason index', function () {
    var env = setup({
        buildings: [Z.building({ name: 'Mason', grid: 4, productionState: 0 }),
                    Z.building({ name: 'WoodCutter', grid: 5, productionState: 0 }),
                    Z.building({ name: 'Sawmill', grid: 7, productionState: 0 })],
        on: { Stone: { buff: 'MineBuff' } }
    });
    foreignIndex(env);
    var q = env.plan();
    assert.deepStrictEqual(grids(q), [4]);
    assert.deepStrictEqual(hostNames(q), ['Mason']);
});

t.test('special mines on the type\'s deposits are still buffed', function () {
    var env = setup({
        buildings: [mine(3),
                    Z.building({ name: 'Forester', grid: 4, productionState: 0 }),
                    Z.building({ name: 'EpicIronMine', grid: 9, productionState: 0, depositGrid: 9 })],
        deposits:  { IronOre: [Z.deposit({ name: 'IronOre', grid: 9, amount: 500 })] }
    });
    foreignIndex(env);
    var q = env.plan();
    assert.deepStrictEqual(grids(q), [3, 9]);
    assert.deepStrictEqual(hostNames(q), ['IronMine', 'EpicIronMine']);
});

t.test('the Active count excludes foreign buildings', function () {
    var env = setup({
        buildings: [mine(3),
                    Z.building({ name: 'Forester', grid: 4, productionState: 0 }),
                    Z.building({ name: 'EpicIronMine', grid: 9, productionState: 0, depositGrid: 9 })],
        deposits:  { IronOre: [Z.deposit({ name: 'IronOre', grid: 9, amount: 500 })] }
    });
    foreignIndex(env);
    var info = env.H.Steward.core.deposits.types().filter(function (r) {
        return r.name === 'IronOre';
    })[0];
    var g = function (list) {
        return plain(list.map(function (b) { return env.H.Steward.core.buildings.grid(b); }));
    };
    assert.deepStrictEqual(g(env.mining.buildingsOf(info, null)), [3]);
    var depos = env.H.host.game.gi.mCurrentPlayerZone.mStreetDataMap.getDeposits_vectorByType('IronOre');
    assert.deepStrictEqual(g(env.mining.buildingsOf(info, depos)), [3, 9]);
});

// --- grids drunkenMiner is working on ---------------------------------------

// drunkenMiner publishes its runtime on window: a stop watch on grid 3 and a
// queued send on grid 5. The detector caches its answer, so it is told to
// look again.
function dmRuntime(env, busy) {
    env.H.ctx.window = { TSO_DrunkenMiner: {
        apiVersion: 2,
        runs: { build: { active: false }, upgrade: { active: false } },
        sender: { items: busy ? [{ grid: 5 }] : [] },
        stopWatch: busy ? { a: { grid: 3 } } : {},
        receipts: { build: {}, upgrade: {}, stop: {} }
    } };
    env.H.Steward.kernel.foreign.check();
}

t.test('mines drunkenMiner works on are not buffed, another mine of the type is', function () {
    var env = setup({ buildings: [mine(3), mine(5), mine(7)] });
    dmRuntime(env, true);
    assert.deepStrictEqual(grids(env.plan()), [7]);
});

t.test('the drunkenMiner override buffs its grids too', function () {
    var env = setup({ buildings: [mine(3), mine(5), mine(7)] });
    dmRuntime(env, true);
    env.H.settings.write('foreign', { allowDrunkenMiner: true });
    assert.deepStrictEqual(grids(env.plan()), [3, 5]);
});

t.test('an idle drunkenMiner leaves every mine to the buff', function () {
    var env = setup({ buildings: [mine(3), mine(5), mine(7)] });
    dmRuntime(env, false);
    assert.deepStrictEqual(grids(env.plan()), [3, 5]);
});

// A queued buff carries the home stamp of its plan: planned on one home,
// sent on another, it is dropped before anything is sent.
function staleBuff(change) {
    var env = setup({ buildings: [mine(3)] });
    var entry = named(env.plan(), 'mining.buffBuilding')[0];
    assert.ok(entry, 'the plan queues the buff');
    change(env.H.host.game.gi);
    env.H.clearLogs();
    runBuff(env, entry.params);
    return env;
}

t.test('mining-buff: queued buff skipped when the home player changed since the plan', function () {
    var env = staleBuff(function (gi) {
        gi.mHomePlayer = { GetPlayerId: function () { return 2; } };
        gi.mCurrentPlayer.GetPlayerId = function () { return 2; };
    });
    assert.strictEqual(env.sent.actions.length, 0);
    assert.strictEqual(logsMatching(env, 'log',
        'grid 3: player or home island changed since the plan - skipping buff MineBuff').length, 1);
});

t.test('mining-buff: queued buff skipped when the home zone changed since the plan', function () {
    var env = staleBuff(function (gi) { gi.mCurrentViewedZoneID = 2; });
    assert.strictEqual(env.sent.actions.length, 0);
    assert.strictEqual(logsMatching(env, 'log',
        'grid 3: player or home island changed since the plan - skipping buff MineBuff').length, 1);
});

t.test('mining-buff: queued buff still sent when nothing changed', function () {
    var env = staleBuff(function () {});
    assert.strictEqual(env.sent.actions.length, 1);
});

t.test('a paused mine (production off, state 5) is not buffed at plan or at apply', function () {
    var env = setup({ buildings: [mine(5, { producing: false, productionState: 5 }), mine(6)] });
    assert.deepStrictEqual(grids(env.plan()), [6]);
    runBuff(env, [5, 'IronMine', 'MineBuff', 'IronOre']);
    assert.strictEqual(env.sent.actions.length, 0);
    var hits = env.H.logs().filter(function (l) {
        return l.category === 'mining' && l.args.join(' ').indexOf('not producing (state 5)') >= 0;
    });
    assert.ok(hits.length >= 1, 'the refusal is logged');
});

// Makes the namespace name read answer `fake` for the building at `grid`
// while every other read stays real. byName and the filter inside
// buildingsOf use buildings.js's own name function, so only a later read
// through the namespace sees the change. The returned counter holds how
// often that grid's name was read through the namespace.
function readAs(env, grid, fake) {
    var B = env.H.Steward.core.buildings;
    var real = B.name;
    var count = { reads: 0 };
    B.name = function (b) {
        if (b && typeof b.GetGrid === 'function' && b.GetGrid() === grid) {
            count.reads++;
            return fake;
        }
        return real(b);
    };
    return count;
}

t.test('a mine that reads as Sawmill after the filter is queued as IronMine and dropped at the action', function () {
    var env = setup({ buildings: [mine(3), mine(5)], stock: 1 });
    var count = readAs(env, 3, 'Sawmill');
    var q = env.plan();
    assert.deepStrictEqual(grids(q), [3]);
    assert.deepStrictEqual(hostNames(q), ['IronMine']);
    assert.strictEqual(count.reads, 0, 'the plan decides on the name read by the filter');
    assert.strictEqual(logsMatching(env, 'warn', 'buff skipped').length, 0);
    runBuff(env, named(q, 'mining.buffBuilding')[0].params);
    assert.strictEqual(env.sent.actions.length, 0);
    assert.strictEqual(logsMatching(env, 'log', 'grid 3 no longer hosts IronMine').length, 1);
});

t.test('a list-only mine that reads as Sawmill on its grid is skipped with one WARN', function () {
    var env = setup({ buildings: [mine(3), mine(5)] });
    var sdm = env.H.host.game.gi.mCurrentPlayerZone.mStreetDataMap;
    var five = sdm.GetBuildings_vector().filter(function (b) { return b.GetGrid() === 5; });
    // The host index omits grid 3, so only the building list finds it.
    sdm.getBuildingsByName_vector = function () { return five; };
    readAs(env, 3, 'Sawmill');
    assert.deepStrictEqual(grids(env.plan()), [5]);
    var warns = logsMatching(env, 'warn', 'buff skipped');
    assert.strictEqual(warns.length, 1);
    var text = warns[0].args.join(' ');
    ['IronOre', 'list', 'IronMine', 'Sawmill', '3'].forEach(function (part) {
        assert.ok(text.indexOf(part) >= 0, 'the warning names ' + part + ': ' + text);
    });
    env.plan();
    assert.strictEqual(logsMatching(env, 'warn', 'buff skipped').length, 1);
});

t.test('a mine without a readable grid is dropped without a WARN', function () {
    function unread(name) {
        var b = Z.building({ name: name, grid: 0, productionState: 0 });
        b.GetGrid = function () { return null; };
        return b;
    }
    var env = setup({
        buildings: [unread('IronMine'), mine(5), unread('GoldMine')],
        on: { IronOre: { buff: 'MineBuff' }, GoldOre: { buff: 'MineBuff' } }
    });
    assert.deepStrictEqual(grids(env.plan()), [5]);
    assert.strictEqual(logsMatching(env, 'warn', 'buff skipped').length, 0);
    assert.strictEqual(logsMatching(env, 'debug', 'has no readable grid').length, 1);
    env.plan();
    assert.strictEqual(logsMatching(env, 'warn', 'buff skipped').length, 0);
    assert.ok(logsMatching(env, 'debug', 'has no readable grid').length <= 1);
});

t.test('a mason that reads as Sawmill after the filter is queued as Mason and dropped at the action', function () {
    var env = setup({
        buildings: [Z.building({ name: 'Mason', grid: 4, productionState: 0 })],
        on: { Stone: { buff: 'MineBuff' } }
    });
    readAs(env, 4, 'Sawmill');
    var q = env.plan();
    assert.deepStrictEqual(grids(q), [4]);
    assert.deepStrictEqual(hostNames(q), ['Mason']);
    assert.strictEqual(logsMatching(env, 'warn', 'buff skipped').length, 0);
    runBuff(env, named(q, 'mining.buffBuilding')[0].params);
    assert.strictEqual(env.sent.actions.length, 0);
    assert.strictEqual(logsMatching(env, 'log', 'grid 4 no longer hosts Mason').length, 1);
});

// --- claims shared with other buff engines ----------------------------------

// A second engine, as another owner of the buildings has one, with the claims
// on the test clock.
function secondEngine(env) {
    var S = env.H.Steward;
    S.kernel.now = function () { return env.T; };
    var other = S.core.buffing.create({ category: 'other', label: 'other breaker',
                                        missText: 'm', pausedText: 'p', resumeText: 'r' });
    env.claimByOther = function (grid) {
        return other.eligible(S.core.buildings.byGrid(grid), {}, grid);
    };
    env.CLAIM_MS = S.core.buffing.CLAIM_MS;
}

t.test('a mine another engine claimed is not queued until the claim ends', function () {
    var env = setup({ buildings: [mine(3), mine(5), mine(7)] });
    secondEngine(env);
    assert.strictEqual(env.claimByOther(3), env.H.Steward.BuffVerdict.Ok);
    assert.deepStrictEqual(grids(env.plan()), [5, 7]);
    env.T += env.CLAIM_MS + 1;
    assert.deepStrictEqual(grids(env.plan()), [3, 5]);
});

t.test('a queued buff sends nothing once another engine claimed its grid', function () {
    var env = setup({ buildings: [mine(3)] });
    secondEngine(env);
    var entry = named(env.plan(), 'mining.buffBuilding')[0];
    env.T += env.CLAIM_MS + 1;
    assert.strictEqual(env.claimByOther(3), env.H.Steward.BuffVerdict.Ok);
    runBuff(env, entry.params);
    assert.strictEqual(env.sent.actions.length, 0);
    assert.strictEqual(logsMatching(env, 'log', 'another buff is on its way there').length, 1);
});

t.test('a dropped entry does not stop the next plan from queueing its grid', function () {
    var env = setup({ buildings: [mine(3)] });
    assert.deepStrictEqual(grids(env.plan()), [3]);
    assert.deepStrictEqual(grids(env.plan()), [3]);
});
