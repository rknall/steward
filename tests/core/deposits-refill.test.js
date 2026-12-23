'use strict';

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');

var assert = t.assert;

var UNREADABLE = 'refill deposit unreadable';
var NO_REFILL = 'deposit does not take a refill';

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function boom() { throw new Error('boom'); }

// A buff definition bound to a resource.
function bound(resource) {
    return { GetResourceName_string: function () { return resource; } };
}

// A deposit whose fields can change between two reads.
function dep(H, o) {
    if (!('refillable' in o)) o.refillable = true;
    var d = H.zone.deposit(o);
    d.IsRefillable = function () { return o.refillable; };
    d.state = o;
    return d;
}

// A booted home island. opts: star (stacks), defs (buff definitions), deposits
// (Meat deposits as stub options), buildings (stub options), removed (building
// name -> amountRemoved). env.onSend runs when a packet goes out.
function setup(opts) {
    opts = opts || {};
    var H = harness.boot();
    var S = H.Steward;
    var star = opts.star || [
        { type: 'FillDeposit', resource: 'Fish', amount: 900, uid: '1' },
        { type: 'FillDeposit', amount: 900, uid: '2' },
        { type: 'FillDeposit', resource: 'Meat', amount: 500, uid: '3' }
    ];
    A.install(H, { buffs: star, buffDefs: opts.defs || {} });
    var z = H.zone.zone();
    var meat = (opts.deposits || [{ grid: 500, amount: 40, max: 200 }]).map(function (o) {
        o.name = o.name || 'Meat';
        return dep(H, o);
    });
    z.deposits('Meat', meat);
    (opts.buildings || [{ name: 'Mayorhouse', grid: 9 }]).forEach(function (b) {
        z.building(H.zone.building(b));
    });
    H.installZone(z);
    var sent = AC.wire(H);
    sent.registerDef('ServerState::gEconomics', {
        GetResourcesCreationDefinitionForBuilding: function (n) {
            var r = opts.removed || {};
            return Object.prototype.hasOwnProperty.call(r, n) ? { amountRemoved: r[n] } : null;
        }
    });
    var env = { home: true, onSend: null };
    var gi = H.host.game.gi;
    var send = gi.SendServerAction;
    gi.SendServerAction = function () {
        send.apply(this, arguments);
        if (env.onSend) env.onSend();
    };
    gi.isOnHomzone = function () { return env.home; };
    return { H: H, S: S, R: S.core.deposits.refill, sent: sent, env: env, star: star, meat: meat, z: z };
}

function run(s, d, drive) {
    var res = null;
    s.S.core.actions.attempt(d, function (r) { res = r; });
    AC.drive(s.H, drive);
    return res;
}

// Runs one refill that must be refused with this reason and send nothing.
// isRead: whether the reason only means that a read failed.
function refused(s, reason, isRead, args) {
    var a = args || ['Meat', 500, 100];
    var res = run(s, s.R.apply(a[0], a[1], a[2]));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, reason);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(reason), isRead);
    assert.strictEqual(s.sent.actions.length, 0);
}

function grids(list) { return list && plain(list.map(function (d) { return d.grid; })); }

t.test('apply sends the exact units of the resource stack to the deposit, once', function () {
    var s = setup();
    s.env.onSend = function () { s.meat[0].state.amount += 100; s.star[2].amount -= 100; };
    var def = s.R.apply('Meat', 500, 100);
    assert.strictEqual(def.retries, 0);
    assert.strictEqual(def.category, 'buffs');
    assert.strictEqual(def.timeoutMs, s.S.core.buffs.BUFF_TIMEOUT_MS);
    var res = run(s, def);
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(s.sent.actions.length, 1);
    var a = s.sent.actions[0];
    assert.deepStrictEqual([a.id, a.p1, a.p2, a.p3], [61, 0, 500, 100]);
    var own = s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector()[2].GetUniqueId();
    assert.strictEqual(s.S.core.packets.uidKey(a.data), s.S.core.packets.uidKey(own));
    var other = s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector()[0].GetUniqueId();
    assert.notStrictEqual(s.S.core.packets.uidKey(a.data), s.S.core.packets.uidKey(other));
});

t.test('apply refuses a bad amount, resource, grid or stock', function () {
    [0, 1.5, -1, NaN, Infinity, '5', null].forEach(function (n) {
        refused(setup(), 'invalid amount', false, ['Meat', 500, n]);
    });
    ['', null, undefined].forEach(function (n) { refused(setup(), 'no resource', false, [n, 500, 100]); });
    [0, -1, null].forEach(function (g) { refused(setup(), 'no target grid', false, ['Meat', g, 100]); });
    refused(setup(), 'not enough refill units in stock', false, ['Meat', 500, 501]);
    refused(setup({ star: [
        { type: 'FillDeposit', resource: 'Meat', amount: 60, uid: '1' },
        { type: 'FillDeposit', resource: 'Meat', amount: 60, uid: '2' }
    ] }), 'no single stack of 100', false);
});

t.test('apply refuses away from home', function () {
    var s = setup();
    s.env.home = false;
    refused(s, s.S.core.zone.NOT_HOME, false);
});

t.test('apply refuses a deposit that is gone, of another name or not refillable', function () {
    refused(setup({ deposits: [{ grid: 501, amount: 40 }] }), NO_REFILL, false);
    refused(setup({ deposits: [] }), NO_REFILL, false);
    refused(setup({ deposits: [{ grid: 500, name: 'Fish' }] }), NO_REFILL, false);
    refused(setup({ deposits: [{ grid: 500, refillable: false }] }), NO_REFILL, false);
});

t.test('apply: an unreadable deposit is a read refusal', function () {
    var s = setup();
    delete s.meat[0].IsRefillable;
    refused(s, UNREADABLE, true);
    s.meat[0].IsRefillable = boom;
    refused(s, UNREADABLE, true);
    s = setup();
    s.meat[0].GetAmount = boom;
    refused(s, UNREADABLE, true);
    s = setup();
    s.meat[0].GetGrid = boom;
    refused(s, UNREADABLE, true);
    s = setup();
    s.z.zone.mStreetDataMap.getDeposits_vectorByType = boom;
    refused(s, UNREADABLE, true);
    // The grid answers another number on every read.
    s = setup();
    var reads = 0;
    s.meat[0].GetGrid = function () { reads++; return reads % 2 ? 500 : 501; };
    refused(s, UNREADABLE, true);
});

t.test('apply: the building on the grid decides with what it takes', function () {
    function on(o, removed) {
        o.grid = 500;
        return setup({ buildings: [o], removed: removed });
    }
    var mine = function () { return { name: 'MineEndless', depositGrid: 500 }; };
    refused(on(mine(), { MineEndless: 0 }), NO_REFILL, false);
    refused(on(mine(), {}), UNREADABLE, true);
    var s = on(mine(), { MineEndless: 1 });
    run(s, s.R.apply('Meat', 500, 100));
    assert.strictEqual(s.sent.actions.length, 1);
    // No ResourceCreation: it draws on no deposit, with or without a definition.
    s = on({ name: 'Garden' }, {});
    run(s, s.R.apply('Meat', 500, 100));
    assert.strictEqual(s.sent.actions.length, 1);
    s = setup();
    s.z.zone.mStreetDataMap.GetBuildings_vector = boom;
    refused(s, UNREADABLE, true);
});

t.test('apply: an unreadable star menu or a bad unique id is a read refusal', function () {
    var s = setup();
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = boom;
    refused(s, s.S.core.buffs.STOCK_UNREADABLE, true);

    // Junk on the first menu read only: the second read serves the send.
    function junk(reads) {
        var j = setup();
        var player = j.H.host.game.gi.mCurrentPlayer;
        var menu = player.getAvailableBuffs_vector;
        var n = 0;
        player.getAvailableBuffs_vector = function () {
            var vec = menu.apply(this, arguments);
            if (++n <= reads) vec.forEach(function (b) { b.GetUniqueId = function () { return 'string'; }; });
            return vec;
        };
        return j;
    }
    refused(junk(99), s.S.core.buffs.UID_UNREADABLE, true);
    s = junk(1);
    run(s, s.R.apply('Meat', 500, 100));
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('a deposit above its maximum and an empty one are targets and get units', function () {
    var s = setup({ deposits: [{ grid: 700, amount: 0, max: 200 }, { grid: 500, amount: 12151, max: 972 }] });
    assert.deepStrictEqual(plain(s.R.targets('Meat')), [
        { grid: 500, amount: 12151, max: 972 }, { grid: 700, amount: 0, max: 200 }
    ]);
    run(s, s.R.apply('Meat', 500, 100));
    run(s, s.R.apply('Meat', 700, 100));
    assert.deepStrictEqual(s.sent.actions.map(function (a) { return a.p2; }), [500, 700]);
});

t.test('seen as done by the deposit while production fills the stack again', function () {
    var s = setup();
    s.env.onSend = function () { s.meat[0].state.amount += 100; };
    assert.strictEqual(run(s, s.R.apply('Meat', 500, 100)).status, s.S.ActionResult.Verified);
    assert.ok(s.H.logs().some(function (l) {
        return l.args.join(' ').indexOf('deposit 40 -> 140, stock 500 -> 500') !== -1;
    }), 'the log line names both amounts');
});

t.test('seen as done by the stock while the buildings took more than was added', function () {
    var s = setup();
    s.env.onSend = function () { s.star[2].amount -= 100; s.meat[0].state.amount = 10; };
    assert.strictEqual(run(s, s.R.apply('Meat', 500, 100)).status, s.S.ActionResult.Verified);
});

t.test('neither sign, or no readable value: unseen after the time, one message only', function () {
    var s = setup();
    var res = run(s, s.R.apply('Meat', 500, 100));
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
    assert.strictEqual(res.unseen, true);
    assert.strictEqual(s.sent.actions.length, 1);

    s = setup();
    s.env.onSend = function () {
        s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = boom;
        s.meat[0].GetAmount = boom;
    };
    res = run(s, s.R.apply('Meat', 500, 100));
    assert.strictEqual(res.unseen, true);
    assert.strictEqual(s.sent.actions.length, 1);
});

t.test('resourceOf: the resource, false for no refill item, null until it can be read', function () {
    var defs = { FillDeposit: {}, FillDeposit_Hunter: bound('Meat'), FillDeposit_Any: bound(''), RarityStoneRefillBuff: bound('Stone') };
    var s = setup({ defs: defs });
    assert.strictEqual(s.R.resourceOf('FillDeposit_Hunter'), 'Meat');
    assert.strictEqual(s.R.resourceOf('FillDeposit_Any'), '');
    ['FillDeposit', 'RarityStoneRefillBuff', '', null].forEach(function (n) {
        assert.strictEqual(s.R.resourceOf(n), false);
    });
    defs.FillDeposit_Late = { GetResourceName_string: boom };
    assert.strictEqual(s.R.resourceOf('FillDeposit_Late'), null);
    assert.strictEqual(s.R.resourceOf('FillDeposit_None'), null);
    defs.FillDeposit_Late = bound('Fish');
    assert.strictEqual(s.R.resourceOf('FillDeposit_Late'), 'Fish');
    // Kept for the session once read.
    defs.FillDeposit_Late = { GetResourceName_string: boom };
    assert.strictEqual(s.R.resourceOf('FillDeposit_Late'), 'Fish');
});

t.test('items: the refill items of a resource, null when none was found and not all was read', function () {
    var defs = {
        FillDeposit: {}, FillDeposit_Hunter3: bound('Meat'), FillDeposit_Hunter: bound('Meat'),
        FillDeposit_Fishfood: bound('Fish'), RarityStoneRefillBuff: bound('Meat')
    };
    var s = setup({ defs: defs });
    assert.deepStrictEqual(plain(s.R.items('Meat')), ['FillDeposit_Hunter', 'FillDeposit_Hunter3']);
    assert.deepStrictEqual(plain(s.R.items('Corn')), []);
    assert.strictEqual(s.R.items(''), null);
    defs.FillDeposit_Odd = {};
    assert.deepStrictEqual(plain(s.R.items('Meat')), ['FillDeposit_Hunter', 'FillDeposit_Hunter3']);
    assert.strictEqual(s.R.items('Corn'), null);
    assert.strictEqual(setup({ defs: {} }).R.items('Corn'), null);
    s = setup({ defs: defs });
    s.H.host.game.def = boom;
    assert.strictEqual(s.R.items('Corn'), null);
});

t.test('stack: the units of one resource, null when unreadable or unnamed', function () {
    var s = setup();
    s.star.push({ type: 'FillDeposit', resource: 'Meat', amount: 20, uid: '4' });
    assert.deepStrictEqual(plain(s.R.stack('Meat')), { total: 520, largest: 500 });
    assert.deepStrictEqual(plain(s.R.stack('Corn')), { total: 0, largest: 0 });
    assert.strictEqual(s.R.stack(''), null);
    s.H.host.game.gi.mCurrentPlayer.getAvailableBuffs_vector = boom;
    assert.strictEqual(s.R.stack('Meat'), null);
});

t.test('targets: [] when all was read, null when not known, else what could be read', function () {
    var s = setup({ deposits: [{ grid: 500, refillable: false }] });
    assert.deepStrictEqual(plain(s.R.targets('Meat')), []);
    assert.deepStrictEqual(plain(s.R.targets('Corn')), []);
    assert.strictEqual(s.R.targets(''), null);
    s = setup({ deposits: [{ grid: 500 }, { grid: 600 }] });
    s.meat[0].IsRefillable = boom;
    assert.deepStrictEqual(grids(s.R.targets('Meat')), [600]);
    s.meat[1].state.refillable = false;
    assert.strictEqual(s.R.targets('Meat'), null);
    s.z.zone.mStreetDataMap.getDeposits_vectorByType = boom;
    assert.strictEqual(s.R.targets('Meat'), null);
    assert.strictEqual(s.R.ranked('Meat'), null);
});

t.test('ranked: deposits a building draws on first, then the emptiest, then the lowest grid', function () {
    var s = setup({
        deposits: [
            { grid: 100, amount: 5 }, { grid: 200, amount: 300 }, { grid: 300, amount: 80 },
            { grid: 400, amount: 1 }, { grid: 50, amount: 5 }
        ],
        buildings: [{ name: 'Hunter', grid: 10, depositGrid: 200 }, { name: 'Hunter', grid: 11, depositGrid: 300 }]
    });
    assert.deepStrictEqual(grids(s.R.ranked('Meat')), [300, 200, 400, 50, 100]);
    s.S.core.buildings.depositGrid = function () { return null; };
    assert.deepStrictEqual(grids(s.R.ranked('Meat')), [400, 50, 100, 300, 200]);
});
