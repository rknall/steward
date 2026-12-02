'use strict';

// The Mining tab and special mines: the "pause special mines only" switch
// in the settings column, and special mines on a type's deposits counted in
// Active, the buffed status, the card meta, the tile line and "Buffed now".

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var Z = require('../stubs/zone');
var ZG = require('../stubs/zonegen');
var jq = require('../stubs/jq');

var assert = t.assert;

var TYPES = ['Stone', 'BronzeOre', 'Marble', 'IronOre', 'GoldOre',
             'Coal', 'Granite', 'TitaniumOre', 'Salpeter'];

function buffDef(targets) {
    return {
        GetBuffType:                 function () { return 0; },
        GetTargetDescription_string: function () { return targets; },
        GetTargetGroup_string:       function () { return ''; }
    };
}

// Stored settings without pauseSpecialOnly; IronOre on with MineBuff.
function stored() {
    var deposits = {};
    for (var i = 0; i < TYPES.length; i++) {
        deposits[TYPES[i]] = { enabled: false, build: false, upgrade: false, targetLevel: 3,
                               pause: false, buff: '', refill: '' };
    }
    deposits.IronOre.enabled = true;
    deposits.IronOre.buff = 'MineBuff';
    return { enabled: true, actionDelay: 0, pauseThreshold: 50, buffVersion: 1,
             deposits: deposits };
}

// o: buildings, deposits (type -> list).
function setup(o) {
    o = o || {};
    var H = harness.boot();
    ZG.degraded(H.Steward);
    A.install(H, {
        buffs:    [{ type: 'MineBuff', amount: 5, uid: 'u1' }],
        buffDefs: { MineBuff: buffDef('Workyard') }
    });
    var z = H.zone.zone().buildQueue(0, 4);
    var bl = o.buildings || [];
    for (var i = 0; i < bl.length; i++) z.building(bl[i]);
    for (var type in (o.deposits || {})) z.deposits(type, o.deposits[type]);
    H.installZone(z);
    H.host.game.gi.mCurrentViewedZoneID = 1;
    H.Steward.core.locale.res = function (name) { return name; };
    H.settings.write('mining', stored());
    return H;
}

// IronMine on grid 3 (buffed) and EpicIronMine on the IronOre deposit at 4.
function withSpecial() {
    return setup({
        buildings: [
            Z.building({ name: 'IronMine', grid: 3, productionState: 0, productionBuff: {} }),
            Z.building({ name: 'EpicIronMine', grid: 4, productionState: 0 })
        ],
        deposits: { IronOre: [Z.deposit({ name: 'IronOre', grid: 3, amount: 500 }),
                              Z.deposit({ name: 'IronOre', grid: 4, amount: 500 })] }
    });
}

function build(H, part) {
    jq.install(H);
    var $el = H.ctx.$('<div>');
    H.Steward.modules.mining[part]($el, H.Steward.kernel.ui.helpers);
    return $el;
}

function rowFor($el, name) {
    var $rows = $el.find('tbody tr');
    for (var i = 0; i < $rows.length; i++) {
        if ($rows.eq(i).find('td').eq(0).attr('title') === name) return $rows.eq(i);
    }
    return null;
}

function activeOf($r) {
    var $td = $r.find('td');
    return $td.eq($td.length - 1).text();
}

function statusOf($r) {
    return $r.find('select').parent().find('.steward-muted').eq(0).text();
}

function fieldNames($side) {
    var out = [];
    var $n = $side.find('.steward-field-name');
    for (var i = 0; i < $n.length; i++) out.push($n.eq(i).text());
    return out;
}

function fieldNamed($side, name) {
    var $f = $side.find('.steward-field');
    for (var i = 0; i < $f.length; i++) {
        if ($f.eq(i).find('.steward-field-name').text() === name) return $f.eq(i);
    }
    return null;
}

t.test('stored settings without the switch read it as off', function () {
    var H = setup();
    assert.strictEqual(H.Steward.modules.mining.defaultSettings.pauseSpecialOnly, false);
    assert.strictEqual(H.Steward.modules.mining.readSettings().pauseSpecialOnly, false);
});

t.test('the switch sits right under Pause threshold', function () {
    var H = setup();
    var $side = build(H, 'side');
    var names = fieldNames($side);
    var at = names.indexOf('Pause threshold');
    assert.ok(at >= 0, names.join(', '));
    assert.strictEqual(names[at + 1], 'Pause special mines only');
    var $f = fieldNamed($side, 'Pause special mines only');
    assert.strictEqual($f.find('.steward-field-help').text(), 'Industrial, arctic, spooky, endless');
    assert.strictEqual($f.find('input').prop('checked'), false);
    assert.strictEqual($side.find('.steward-stat').length, 4);
});

t.test('toggling the switch writes pauseSpecialOnly through the buffer', function () {
    var H = setup();
    var h = H.Steward.kernel.ui.helpers;
    var $f = fieldNamed(build(H, 'side'), 'Pause special mines only');
    $f.find('input').prop('checked', true).trigger('change');
    assert.strictEqual(h.get('mining', 'pauseSpecialOnly'), true);
    // A re-draw shows the pending edit.
    $f = fieldNamed(build(H, 'side'), 'Pause special mines only');
    assert.strictEqual($f.find('input').prop('checked'), true);
});

t.test('a special mine on a deposit counts, named apart in Active', function () {
    var H = withSpecial();
    var $main = build(H, 'render');
    var $r = rowFor($main, 'IronOre');
    assert.strictEqual(activeOf($r), '1 + 1 special');
    assert.strictEqual(statusOf($r), '5 in stock · 1 of 2 buffed');
    assert.strictEqual($main.find('.steward-card-meta').text(),
        '2 mines active · none paused · 1 buffed');
    // A type without special mines keeps the plain number.
    assert.strictEqual(activeOf(rowFor($main, 'GoldOre')), '0');

    var $stats = build(H, 'side').find('.steward-stat');
    assert.strictEqual($stats.eq(2).find('.steward-stat-k').text(), 'Buffed now');
    assert.strictEqual($stats.eq(2).find('.steward-stat-v').text(), '1 of 2');

    var lines = H.Steward.modules.mining.tiles(H.Steward.kernel.ui.helpers)[0].lines;
    assert.strictEqual(lines[1], '2 mines active, none paused');
});

t.test('a special mine off the deposit grids is not counted', function () {
    var H = setup({
        buildings: [
            Z.building({ name: 'IronMine', grid: 3, productionState: 0 }),
            Z.building({ name: 'EpicIronMine', grid: 9, productionState: 0 })
        ],
        deposits: { IronOre: [Z.deposit({ name: 'IronOre', grid: 3, amount: 500 })] }
    });
    assert.strictEqual(activeOf(rowFor(build(H, 'render'), 'IronOre')), '1');
});

t.test('an unreadable or throwing deposit read just drops the special mine', function () {
    var H = withSpecial();
    var R = H.Steward.kernel.read;
    H.Steward.core.deposits.byTypeRead = function () { return R.unreadable('test'); };
    var $main = build(H, 'render');
    assert.strictEqual(activeOf(rowFor($main, 'IronOre')), '1');
    assert.strictEqual(statusOf(rowFor($main, 'IronOre')), '5 in stock · 1 of 1 buffed');

    H.Steward.core.deposits.byTypeRead = function () { throw new Error('gone'); };
    $main = build(H, 'render');
    assert.strictEqual(activeOf(rowFor($main, 'IronOre')), '1');
    assert.strictEqual($main.find('.steward-card-meta').text(),
        '1 mines active · none paused · 1 buffed');
});
