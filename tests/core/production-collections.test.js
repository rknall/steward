'use strict';

// production.collections: the definitions of the Mayor's House collections, and
// that every doubt about one reads as null, never as a yes or as "free".

var t = require('../runner');
var harness = require('../harness');
var PS = require('../stubs/production');

var assert = t.assert;

var GEMS = 'HardCurrency';

function line(name, amount) { return { name_string: name, amount: amount }; }

function recipe(extra) {
    var c = { name: 'MasterToolkit', level: 20, output: 'ToolkitBuff', yield: 2, costs: [line('Nail', 5), line('Saw', 3)] };
    Object.keys(extra || {}).forEach(function (k) { c[k] = extra[k]; });
    return c;
}

function setup(opts) {
    opts = opts || {};
    var w = PS.world({
        collections: opts.none ? undefined : (opts.collections || [recipe(), { name: 'EggBasket', active: false, costs: [line('Egg', 1)] }]),
        collectibles: ['Nail', 'Saw', 'Egg'],
        colLabels: { MasterToolkit: 'Master Toolkit' }
    });
    var H = harness.boot({ sections: ['kernel', 'core'], host: { swmmo: w.swmmo } });
    PS.install(H, w);
    var def = H.host.game.def('Collections::CollectionsManager');
    return {
        H: H, S: H.Steward, C: H.Steward.core.production.collections, w: w,
        mgr: def ? def.getInstance() : null
    };
}

function thrower() { throw new Error('bridge'); }

// The costs of the first collection with these host lines.
function costsOf(lines, tweak) {
    var b = setup({ collections: [recipe({ costs: lines })] });
    if (tweak) tweak(b);
    return b.C.costs(b.C.all()[0]);
}

t.test('all lists every collection, also an inactive one', function () {
    var b = setup();
    assert.strictEqual(b.C.all().map(b.C.nameOf).join(), 'MasterToolkit,EggBasket');
    b.w.collections = [];
    assert.strictEqual(b.C.all().length, 0);
});

t.test('all reads the game once per read pass', function () {
    var b = setup();
    var n = 0;
    var real = b.mgr.getAllCollections;
    b.mgr.getAllCollections = function () { n++; return real(); };
    b.S.kernel.hostRead.pass(function () {
        b.C.all();
        b.C.byName('EggBasket');
    });
    assert.strictEqual(n, 1);
    b.C.all();
    assert.strictEqual(n, 2);
});

t.test('all is null when the list cannot be read', function () {
    assert.strictEqual(setup({ none: true }).C.all(), null, 'no definition');

    var b = setup();
    b.w.collections = null;
    assert.strictEqual(b.C.all(), null, 'no vector');
    b.mgr.getAllCollections = thrower;
    assert.strictEqual(b.C.all(), null, 'throwing member');
    delete b.mgr.getAllCollections;
    assert.strictEqual(b.C.all(), null, 'missing member');

    b = setup();
    b.H.host.game.def('Collections::CollectionsManager').getInstance = function () { return null; };
    assert.strictEqual(b.C.all(), null, 'no instance');
    b.H.host.game.def = thrower;
    assert.strictEqual(b.C.all(), null, 'throwing def');
});

t.test('nameOf is null without a readable name', function () {
    var C = setup().C;
    [{}, null, { getName: thrower }, { getName: function () { return ''; } }, { getName: function () { return 5; } }]
        .forEach(function (vo, i) { assert.strictEqual(C.nameOf(vo), null, 'case ' + i); });
});

t.test('byName tells "not there" from "not readable"', function () {
    var b = setup();
    assert.strictEqual(b.C.nameOf(b.C.byName('EggBasket')), 'EggBasket');
    assert.strictEqual(b.C.byName('Nope'), false);
    b.w.collections[1].name = 'throw';
    assert.strictEqual(b.C.byName('Nope'), null);
    assert.strictEqual(b.C.nameOf(b.C.byName('MasterToolkit')), 'MasterToolkit');
    b.w.collections = null;
    assert.strictEqual(b.C.byName('MasterToolkit'), null);
});

t.test('label and named use the collection texts', function () {
    var C = setup().C;
    assert.strictEqual(C.label('MasterToolkit'), 'Master Toolkit');
    assert.strictEqual(C.label('EggBasket'), 'EggBasket');
    assert.strictEqual(C.named('MasterToolkit'), 'Master Toolkit (MasterToolkit)');
    assert.strictEqual(C.named('EggBasket'), 'EggBasket');
});

t.test('active asks the game with its interface, and only a boolean counts', function () {
    var b = setup();
    assert.strictEqual(b.C.active(b.C.all()[0]), true);
    assert.strictEqual(b.C.active(b.C.all()[1]), false);
    var seen = null;
    b.C.active({ getIsActive: function (gi) { seen = gi; return true; } });
    assert.strictEqual(seen, b.H.host.game.gi);
    ['throw', undefined, null, 1, 'true'].forEach(function (v) {
        b.w.collections[0].active = v;
        assert.strictEqual(b.C.active(b.C.all()[0]), null, String(v));
    });
    assert.strictEqual(b.C.active({}), null);
});

t.test('levelOk compares the levels, and is null when either is unreadable', function () {
    var b = setup();
    function ok() { return b.C.levelOk(b.C.all()[0]); }
    b.w.playerLevel = 20;
    assert.strictEqual(ok(), true);
    b.w.playerLevel = 19;
    assert.strictEqual(ok(), false);
    ['throw', 0, NaN, undefined].forEach(function (v) {
        b.w.playerLevel = v;
        assert.strictEqual(ok(), null, 'player ' + v);
    });
    b.w.playerLevel = 50;
    b.w.collections[0].level = 0;
    assert.strictEqual(ok(), true);
    ['throw', undefined, NaN, -1, Infinity, '20'].forEach(function (v) {
        b.w.collections[0].level = v;
        assert.strictEqual(ok(), null, 'required ' + v);
    });
    assert.strictEqual(b.C.levelOk({}), null);
});

t.test('costs gives the lines when each one is an island collectible', function () {
    var lines = costsOf([line('Nail', 5), line('Saw', 3)]);
    assert.strictEqual(JSON.stringify(lines), JSON.stringify([{ name: 'Nail', amount: 5 }, { name: 'Saw', amount: 3 }]));
});

t.test('costs is null for a list that is missing, empty or not plausible', function () {
    assert.strictEqual(costsOf(undefined), null, 'no vector');
    assert.strictEqual(costsOf('throw'), null, 'throwing vector');
    assert.strictEqual(costsOf([]), null, 'empty vector');
    [NaN, 0, -1, Infinity, '5', undefined].forEach(function (v) {
        assert.strictEqual(costsOf([line('Nail', 5), line('Saw', v)]), null, 'amount ' + v);
    });
    assert.strictEqual(costsOf([line('Nail', 5), null]), null, 'missing line');
    assert.strictEqual(costsOf([line('Nail', 5), line('Marble', 1)]), null, 'no collectible');
    assert.strictEqual(setup().C.costs({}), null, 'no getter');
    assert.strictEqual(setup().C.costs(null), null, 'no definition');
});

t.test('costs never accepts gems, also when the game calls them a collectible', function () {
    assert.strictEqual(setup().S.core.resources.GEMS, GEMS);
    assert.strictEqual(costsOf([line('Nail', 5), line(GEMS, 1)], function (b) {
        b.w.collectibles.push(GEMS);
    }), null);
});

t.test('costs is null when the collectible check is missing, throws or is no boolean', function () {
    var lines = [line('Nail', 5)];
    assert.strictEqual(costsOf(lines, function (b) { delete b.mgr.isCollectibleResource; }), null);
    assert.strictEqual(costsOf(lines, function (b) { b.mgr.isCollectibleResource = thrower; }), null);
    assert.strictEqual(costsOf(lines, function (b) { b.mgr.isCollectibleResource = function () { return 1; }; }), null);
});

t.test('yieldOf is the amount of one run, at least 1', function () {
    var b = setup();
    assert.strictEqual(b.C.yieldOf(b.C.all()[0]), 2);
    ['throw', 0, NaN, Infinity, '2', undefined].forEach(function (v) {
        b.w.collections[0].yield = v;
        assert.strictEqual(b.C.yieldOf(b.C.all()[0]), null, String(v));
    });
});

t.test('output is the star item, null when unreadable', function () {
    var b = setup();
    assert.strictEqual(b.C.output(b.C.all()[0]), 'ToolkitBuff');
    ['throw', '', null, undefined].forEach(function (v) {
        b.w.collections[0].output = v;
        assert.strictEqual(b.C.output(b.C.all()[0]), null, String(v));
    });
});
