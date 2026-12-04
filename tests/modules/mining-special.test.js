'use strict';

// Special mines (industrial, arctic, event variants of a type's mine): the
// buff and pause phases see them, upgrade skips them, the build guard keeps
// covering them.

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

var REGULAR = { IronOre: 'IronMine', BronzeOre: 'BronzeMine' };

function bdef(targets) {
    return {
        GetBuffType:                 function () { return 0; },
        GetTargetDescription_string: function () { return targets; },
        GetTargetGroup_string:       function () { return ''; }
    };
}

var DEFS = { MineBuff: bdef('Workyard'), NamedBuff: bdef('IronMine') };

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
    var s = { enabled: true, actionDelay: 0, pauseThreshold: 50, buffVersion: 1,
              deposits: deposits };
    for (var e in (extra || {})) s[e] = extra[e];
    return s;
}

// o: buildings, deposits (type -> list), on, extra (settings).
function setup(o) {
    var H = harness.boot();
    ZG.degraded(H.Steward);
    A.install(H, {
        buffs:    [{ type: 'MineBuff', amount: 5, uid: 'u1' },
                   { type: 'NamedBuff', amount: 5, uid: 'u2' }],
        buffDefs: DEFS
    });
    var z = H.zone.zone().buildQueue(0, 4);
    var bl = o.buildings || [];
    for (var i = 0; i < bl.length; i++) z.building(bl[i]);
    for (var type in (o.deposits || {})) z.deposits(type, o.deposits[type]);
    H.installZone(z);
    H.host.game.gi.mCurrentViewedZoneID = 1;
    var sent = AC.wire(H);
    H.settings.write('mining', settingsFor(o.on, o.extra));

    var env = { H: H, sent: sent, onSend: null };
    env.mining = H.Steward.modules.mining;
    var gi = H.host.game.gi;
    var send = gi.SendServerAction;
    gi.SendServerAction = function () {
        send.apply(this, arguments);
        if (env.onSend) env.onSend(sent.actions[sent.actions.length - 1]);
    };
    env.mod = H.module('mining');
    env.plan = function () {
        H.clearQueued();
        env.mod.plan({ zone: { isHome: true } });
        return H.queued();
    };
    return env;
}

function bld(name, grid, opts) {
    var o = { name: name, grid: grid, productionState: 0 };
    for (var k in (opts || {})) o[k] = opts[k];
    return Z.building(o);
}

function depo(type, grid, amount) {
    return Z.deposit({ name: type, grid: grid, amount: typeof amount === 'number' ? amount : 500 });
}

function named(list, name) {
    return list.filter(function (q) { return q.name === name; });
}

function params(list, name) {
    return named(list, name).map(function (q) { return plain(q.params); });
}

function logsMatching(env, level, text) {
    return env.H.logs().filter(function (l) {
        return l.level === level && l.category === 'mining' && l.args.join(' ').indexOf(text) >= 0;
    });
}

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

function onType(type, cfg) {
    var on = {};
    on[type] = cfg;
    return on;
}

function depos(type, list) {
    var d = {};
    d[type] = list;
    return d;
}

var CASES = [['IronOre', 'EpicIronMine'], ['IronOre', 'ArcticIronMine'],
             ['IronOre', 'IronMineEndless'], ['BronzeOre', 'SpookyBronzeMine']];

CASES.forEach(function (c) {
    var type = c[0];
    var special = c[1];
    var regular = REGULAR[type];

    t.test('buff: ' + special + ' on a ' + type + ' deposit is buffed under its own name', function () {
        var b = bld(special, 4);
        var env = setup({
            buildings: [b],
            deposits:  depos(type, [depo(type, 4)]),
            on:        onType(type, { buff: 'MineBuff' })
        });
        var q = params(env.plan(), 'mining.buffBuilding');
        assert.deepStrictEqual(q, [[4, special, 'MineBuff', type]]);

        var fn = buffAction(env);
        env.onSend = function () { b.productionBuff = {}; };
        env.H.clearQueued();
        fn(q[0]);
        AC.drive(env.H);
        assert.strictEqual(logsMatching(env, 'log',
            'buffed ' + special + ' on grid 4 with MineBuff').length, 1);
    });

    t.test('buff: ' + regular + ' and ' + special + ' in grid order, capped per pass', function () {
        var env = setup({
            buildings: [bld(regular, 7), bld(special, 5), bld(regular, 3)],
            deposits:  depos(type, [depo(type, 3), depo(type, 5), depo(type, 7)]),
            on:        onType(type, { buff: 'MineBuff' })
        });
        var q = params(env.plan(), 'mining.buffBuilding');
        // Three eligible mines, two applies: grid 7 waits for the next pass.
        assert.deepStrictEqual(q, [[3, regular, 'MineBuff', type],
                                   [5, special, 'MineBuff', type]]);
    });

    t.test('buff: ' + special + ' off the type\'s deposit grids is not buffed', function () {
        var env = setup({
            buildings: [bld(special, 8)],
            deposits:  depos(type, [depo(type, 4)]),
            on:        onType(type, { buff: 'MineBuff' })
        });
        assert.strictEqual(named(env.plan(), 'mining.buffBuilding').length, 0);
    });

    t.test('pause, switch off: ' + regular + ' and ' + special + ' both pause', function () {
        [undefined, false].forEach(function (sw) {
            var extra = (typeof sw === 'undefined') ? {} : { pauseSpecialOnly: sw };
            var env = setup({
                buildings: [bld(regular, 3), bld(special, 4)],
                deposits:  depos(type, [depo(type, 3, 20), depo(type, 4, 20)]),
                on:        onType(type, { pause: true }),
                extra:     extra
            });
            assert.deepStrictEqual(params(env.plan(), 'mining.setProduction'),
                [[3, regular, false, type], [4, special, false, type]]);
        });
    });

    t.test('pause, switch on: only ' + special + ' pauses; shells never; Pause off nothing', function () {
        var shell = 'MineDepletedDeposit' + type;
        var bl = [bld(regular, 3), bld(special, 4), bld(shell, 5)];
        var dl = [depo(type, 3, 20), depo(type, 4, 20), depo(type, 5, 20)];
        var on = setup({ buildings: bl, deposits: depos(type, dl),
                         on: onType(type, { pause: true }), extra: { pauseSpecialOnly: true } });
        var q = params(on.plan(), 'mining.setProduction');
        assert.deepStrictEqual(q, [[4, special, false, type]]);

        var off = setup({ buildings: bl, deposits: depos(type, dl),
                          on: onType(type, { pause: true }) });
        var all = params(off.plan(), 'mining.setProduction');
        assert.deepStrictEqual(all, [[3, regular, false, type], [4, special, false, type]]);
        all.concat(q).forEach(function (p) { assert.strictEqual(p[2], false); });

        var none = setup({ buildings: bl, deposits: depos(type, dl),
                           on: onType(type, { pause: false }), extra: { pauseSpecialOnly: true } });
        assert.strictEqual(named(none.plan(), 'mining.setProduction').length, 0);
    });

    t.test('upgrade: ' + special + ' is skipped with one debug line; ' + regular + ' still upgrades', function () {
        var env = setup({
            buildings: [bld(special, 4, { upgradable: true, upgrading: false }),
                        bld(regular, 6, { upgradable: true, upgrading: false })],
            deposits:  depos(type, [depo(type, 4), depo(type, 6)]),
            on:        onType(type, { upgrade: true, targetLevel: 3 })
        });
        var first = params(env.plan(), 'mining.upgradeMine');
        var second = params(env.plan(), 'mining.upgradeMine');
        assert.deepStrictEqual(first, [[6, regular, 1]]);
        assert.deepStrictEqual(second, [[6, regular, 1]]);
        assert.strictEqual(logsMatching(env, 'debug',
            'grid 4: ' + special + ' is a special mine - not upgraded').length, 1);
    });

    t.test('build guard: ' + special + ' on a deposit grid is guarded, never built over', function () {
        var env = setup({
            buildings: [bld(special, 4)],
            deposits:  depos(type, [depo(type, 4)]),
            on:        onType(type, { build: true })
        });
        var q = env.plan();
        assert.strictEqual(named(q, 'mining.buildMine').length, 0);
        assert.strictEqual(env.mining.builds.guarded(4), true);
    });
});

t.test('buff: a buff naming only IronMine skips EpicIronMine and buffs IronMine', function () {
    var env = setup({
        buildings: [bld('EpicIronMine', 4), bld('IronMine', 6)],
        deposits:  { IronOre: [depo('IronOre', 4), depo('IronOre', 6)] },
        on:        { IronOre: { buff: 'NamedBuff' } }
    });
    assert.deepStrictEqual(params(env.plan(), 'mining.buffBuilding'),
        [[6, 'IronMine', 'NamedBuff', 'IronOre']]);
    assert.strictEqual(logsMatching(env, 'debug', 'does not target EpicIronMine').length, 1);
});

t.test('buildingsOf is exported and finds regular plus special mines', function () {
    var env = setup({
        buildings: [bld('EpicIronMine', 4), bld('IronMine', 2), bld('GoldMine', 5)],
        deposits:  { IronOre: [depo('IronOre', 4), depo('IronOre', 5)] },
        on:        { IronOre: {} }
    });
    var S = env.H.Steward;
    var info = S.core.deposits.types().filter(function (r) { return r.name === 'IronOre'; })[0];
    var list = env.mining.buildingsOf(info, S.core.deposits.byType('IronOre'));
    assert.deepStrictEqual(plain(list.map(function (b) { return S.core.buildings.grid(b); })), [2, 4]);
    var byName = env.mining.buildingsOf(info, null);
    assert.deepStrictEqual(plain(byName.map(function (b) { return S.core.buildings.grid(b); })), [2]);
});

function setProductionAction(env) {
    var q = env.H.Steward.kernel.queue;
    var orig = q.action;
    var fn = null;
    q.action = function (name, f) {
        if (name === 'mining.setProduction') fn = f;
        return orig.apply(q, arguments);
    };
    env.mod.boot();
    q.action = orig;
    return fn;
}

function threeEpic(amounts, extra) {
    var bl = [];
    var dl = [];
    for (var i = 0; i < amounts.length; i++) {
        bl.push(bld('EpicGoldMine', 3 + i));
        dl.push(depo('GoldOre', 3 + i, amounts[i]));
    }
    var env = setup({ buildings: bl, deposits: depos('GoldOre', dl),
                      on: onType('GoldOre', { pause: true }), extra: extra || {} });
    env.bl = bl;
    return env;
}

t.test('pause: three EpicGoldMines 43/1200/1500 pause only the 43 grid', function () {
    [undefined, false, true].forEach(function (sw) {
        var extra = (typeof sw === 'undefined') ? {} : { pauseSpecialOnly: sw };
        var env = threeEpic([43, 1200, 1500], extra);
        var q = params(env.plan(), 'mining.setProduction');
        assert.deepStrictEqual(q, [[3, 'EpicGoldMine', false, 'GoldOre']]);

        var fn = setProductionAction(env);
        // The host takes the absolute state action 107 asks for.
        env.onSend = function (a) {
            if (a.id === 107) env.bl[a.p2 - 3].IsProductionActive = function () { return a.p1 === 1; };
        };
        env.H.clearQueued();
        fn(q[0]);
        AC.drive(env.H);
        var sends = env.sent.actions.filter(function (a) { return a.id === 107; });
        assert.strictEqual(sends.length, 1);
        assert.strictEqual(sends[0].p2, 3);
    });
});

t.test('pause: mixed regular and special, one low each', function () {
    var bl = [bld('GoldMine', 3), bld('GoldMine', 6), bld('EpicGoldMine', 4), bld('EpicGoldMine', 5)];
    var dl = [depo('GoldOre', 3, 20), depo('GoldOre', 6, 900),
              depo('GoldOre', 4, 43), depo('GoldOre', 5, 1200)];
    var off = setup({ buildings: bl, deposits: depos('GoldOre', dl),
                      on: onType('GoldOre', { pause: true }) });
    assert.deepStrictEqual(params(off.plan(), 'mining.setProduction'),
        [[3, 'GoldMine', false, 'GoldOre'], [4, 'EpicGoldMine', false, 'GoldOre']]);
    var on = setup({ buildings: bl, deposits: depos('GoldOre', dl),
                     on: onType('GoldOre', { pause: true }), extra: { pauseSpecialOnly: true } });
    assert.deepStrictEqual(params(on.plan(), 'mining.setProduction'),
        [[4, 'EpicGoldMine', false, 'GoldOre']]);
});

t.test('pause: an unreadable amount on one special grid pauses nothing there', function () {
    var env = threeEpic([43, 1200, 1500]);
    var list = env.H.Steward.core.deposits.byType('GoldOre');
    list[0].GetAmount = function () { throw new Error('gone'); };
    list[1].GetAmount = function () { return NaN; };
    list[2].GetAmount = function () { return 1500; };
    assert.strictEqual(named(env.plan(), 'mining.setProduction').length, 0);
});

t.test('pause: an unreadable amount leaves the grid unclaimed, so the buff phase buffs it', function () {
    var d = depo('GoldOre', 4, 43);
    d.GetAmount = function () { throw new Error('gone'); };
    var env = setup({
        buildings: [bld('EpicGoldMine', 4)],
        deposits:  depos('GoldOre', [d]),
        on:        onType('GoldOre', { pause: true, buff: 'MineBuff' })
    });
    var q = env.plan();
    assert.strictEqual(named(q, 'mining.setProduction').length, 0);
    assert.deepStrictEqual(params(q, 'mining.buffBuilding'),
        [[4, 'EpicGoldMine', 'MineBuff', 'GoldOre']]);
});
