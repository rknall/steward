'use strict';

var t = require('../runner');
var harness = require('../harness');

t.test('S.Deposit enum has nine entries', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    t.assert.strictEqual(Object.keys(H.Steward.Deposit).length, 9);
});

t.test('types() returns subTaskId index 0..8 in canonical order', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var rows = H.Steward.core.deposits.types();
    t.assert.strictEqual(rows.length, 9);
    t.assert.strictEqual(rows[0].name, 'Stone');
    t.assert.strictEqual(rows[0].index, 0);
    t.assert.strictEqual(rows[3].name, 'IronOre');
    t.assert.strictEqual(rows[3].index, 3);
    t.assert.strictEqual(rows[8].name, 'Salpeter');
});

t.test('indexOf returns -1 for unknown deposit name', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    t.assert.strictEqual(H.Steward.core.deposits.indexOf('Mythril'), -1);
    t.assert.strictEqual(H.Steward.core.deposits.indexOf('IronOre'), 3);
});

t.test('depositTypeStringFor prefixes FindDeposit', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    t.assert.strictEqual(
        H.Steward.core.deposits.depositTypeStringFor('IronOre'),
        'FindDepositIronOre');
    t.assert.strictEqual(
        H.Steward.core.deposits.depositTypeStringFor(''),
        '');
});

t.test('types() rows expose mineId / mineName / masonName fields', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var rows = H.Steward.core.deposits.types();

    var iron = rows[3];
    t.assert.strictEqual(iron.name, 'IronOre');
    t.assert.strictEqual(iron.mineId, 50);
    t.assert.strictEqual(iron.mineName, 'IronMine');
    t.assert.strictEqual(iron.masonName, null);

    var stone = rows[0];
    t.assert.strictEqual(stone.name, 'Stone');
    t.assert.strictEqual(stone.mineId, null);
    t.assert.strictEqual(stone.mineName, null);
    t.assert.strictEqual(stone.masonName, 'Mason');
});

t.test('S.MineKind has Regular and Special', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    t.assert.strictEqual(H.Steward.MineKind.Regular, 'MineRegular');
    t.assert.strictEqual(H.Steward.MineKind.Special, 'MineSpecial');
});

t.test('mineKind tells regular, special and other buildings apart', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var S = H.Steward;
    var kind = S.core.deposits.mineKind;
    t.assert.strictEqual(kind('IronOre', 'IronMine'), S.MineKind.Regular);
    t.assert.strictEqual(kind('IronOre', 'EpicIronMine'), S.MineKind.Special);
    t.assert.strictEqual(kind('IronOre', 'ArcticIronMine'), S.MineKind.Special);
    t.assert.strictEqual(kind('IronOre', 'IronMineEndless'), S.MineKind.Special);
    t.assert.strictEqual(kind('BronzeOre', 'SpookyBronzeMine'), S.MineKind.Special);
    t.assert.strictEqual(kind('IronOre', 'MineDepletedDepositIronOre'), null);
    t.assert.strictEqual(kind('IronOre', 'GoldMine'), null);
    t.assert.strictEqual(kind('Stone', 'Mason'), null);
    t.assert.strictEqual(kind('Mythril', 'IronMine'), null);
    t.assert.strictEqual(kind('IronOre', ''), null);
    t.assert.strictEqual(kind('IronOre', undefined), null);
});

t.test('minLevel gives the host level gate per deposit and -1 for an unknown name', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var min = H.Steward.core.deposits.minLevel;
    t.assert.strictEqual(min('Stone'), 0);
    t.assert.strictEqual(min('IronOre'), 20);
    t.assert.strictEqual(min('Granite'), 60);
    t.assert.strictEqual(min('Salpeter'), 62);
    t.assert.strictEqual(min('x'), -1);
    t.assert.strictEqual(min(undefined), -1);
    var rows = H.Steward.core.deposits.types();
    for (var i = 0; i < rows.length; i++) t.assert.strictEqual(min(rows[i].name), rows[i].minLevel);
});

t.test('typeOfBuilding names the type of a mine or mason, null for the rest', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var of = H.Steward.core.deposits.typeOfBuilding;
    t.assert.strictEqual(of('IronMine'), 'IronOre');
    t.assert.strictEqual(of('EpicIronMine'), 'IronOre');
    t.assert.strictEqual(of('Mason'), 'Stone');
    t.assert.strictEqual(of('MarbleMason'), 'Marble');
    ['MineDepletedDepositIronOre', 'Farm', '', null, undefined].forEach(function (name) {
        t.assert.strictEqual(of(name), null);
    });
});
