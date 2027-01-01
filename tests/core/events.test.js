'use strict';

var t = require('../runner');
var harness = require('../harness');

var TREASURE_END = 1794819600000;
var SHOP_END     = 1795381200000;

function stubEvents(H, names, stops) {
    var em = H.host.game.gi.mEventManager;
    em.GetActiveEventNames = function () { return names; };
    em.GetEventStopDate    = function (n) {
        return Object.prototype.hasOwnProperty.call(stops, n) ? stops[n] : null;
    };
}

function bothPhases() {
    var stops = {};
    stops['HW2017plus_Content'] = TREASURE_END;
    stops['HW2017plus_Shop']    = SHOP_END;
    return stops;
}

t.test('active() reports the latest stop date per category and overall', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    stubEvents(H, ['HW2017plus_Content', 'HW2017plus_Shop'], bothPhases());

    var list = H.Steward.core.events.active();
    t.assert.strictEqual(list.length, 1);
    var ev = list[0];
    t.assert.strictEqual(ev.code, 'HW');
    t.assert.strictEqual(ev.endTimes.treasure, TREASURE_END);
    t.assert.strictEqual(ev.endTimes.shop, SHOP_END);
    t.assert.strictEqual(ev.endTimes.other, null);
    t.assert.strictEqual(ev.endTime, SHOP_END);
});

t.test('active() keeps categories unchanged', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    stubEvents(H, ['HW2017plus_Content', 'HW2017plus_Shop'], bothPhases());

    var ev = H.Steward.core.events.active()[0];
    t.assert.strictEqual(ev.categories.treasure, true);
    t.assert.strictEqual(ev.categories.shop, true);
    t.assert.strictEqual(ev.categoryList.length, 2);
    t.assert.strictEqual(ev.category, 'treasure');
});

t.test('active() leaves endTimes null for categories without a stop date', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    stubEvents(H, ['HW2017plus_Shop'], {});

    var ev = H.Steward.core.events.active()[0];
    t.assert.strictEqual(ev.endTimes.treasure, null);
    t.assert.strictEqual(ev.endTimes.shop, null);
    t.assert.strictEqual(ev.endTime, null);
});

t.test('HW depositInfo is data-driven and has no depositsPerRefill', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var info = H.Steward.core.events.data.events.HW.depositInfo;
    t.assert.strictEqual(info.buildings.length, 3);
    t.assert.strictEqual(info.variants.length, 3);
    for (var v = 0; v < info.variants.length; v++) {
        t.assert.strictEqual(info.buildings.indexOf(info.variants[v]), -1);
    }
    t.assert.strictEqual(info.fieldsPerType, 3);
    t.assert.strictEqual(typeof info.depositsPerRefill, 'undefined');
});

t.test('XMAS treasure values equal the wiki expected values', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var values = H.Steward.core.events.data.events.XMAS.treasureValues;
    // Each value is 0.8 * n1 + 0.2 * n2 for the two item counts of a search.
    var counts = [[2, 3], [4, 7], [8, 14], [16, 28], [24, 40]];
    t.assert.strictEqual(values.length, counts.length);
    for (var i = 0; i < counts.length; i++) {
        var expected = 0.8 * counts[i][0] + 0.2 * counts[i][1];
        t.assert.ok(Math.abs(values[i] - expected) < 1e-9,
            'value ' + i + ': ' + values[i] + ' vs ' + expected);
    }
    t.assert.strictEqual(JSON.stringify(values), JSON.stringify([2.2, 4.6, 9.2, 18.4, 27.2]));
});

t.test('liveEventNames is empty for a name list that is not array-like', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    stubEvents(H, {}, {});
    t.assert.strictEqual(H.Steward.core.events.liveEventNames().length, 0);
});

t.test('liveEventNames drops entries that are not strings', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    stubEvents(H, ['HW2017plus_Shop', 5, null, 'HW2017plus_Content'], {});
    t.assert.strictEqual(JSON.stringify(H.Steward.core.events.liveEventNames()),
        '["HW2017plus_Shop","HW2017plus_Content"]');
});

// ---- playerLevel -------------------------------------------------------------

t.test('playerLevel gives the home player level', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    H.host.game.gi.mHomePlayer = { GetPlayerLevel: function () { return 42; } };
    t.assert.strictEqual(H.Steward.core.events.playerLevel(), 42);
});

t.test('playerLevel is null, never 0, when the level cannot be read', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var gi = H.host.game.gi;
    var level = H.Steward.core.events.playerLevel;
    gi.mHomePlayer = null;
    t.assert.strictEqual(level(), null, 'missing player');
    gi.mHomePlayer = {};
    t.assert.strictEqual(level(), null, 'missing getter');
    gi.mHomePlayer = { GetPlayerLevel: function () { throw new Error('bridge'); } };
    t.assert.strictEqual(level(), null, 'throw');
    [NaN, 0, -1, Infinity, '42', null, undefined].forEach(function (v) {
        gi.mHomePlayer = { GetPlayerLevel: function () { return v; } };
        t.assert.strictEqual(level(), null, String(v));
    });
});

t.test('the level-dependent event values keep their answers', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var E = H.Steward.core.events;
    var gi = H.host.game.gi;
    var ev = E.data.events.Anniversary;

    gi.mHomePlayer = { GetPlayerLevel: function () { return 1000; } };
    t.assert.strictEqual(E.eventResource('Anniversary'), ev.resourceHighLevel);
    t.assert.strictEqual(E.levelMultiplier('Anniversary'), 1);

    [{ GetPlayerLevel: function () { return 1; } }, {}, null].forEach(function (p) {
        gi.mHomePlayer = p;
        t.assert.strictEqual(E.eventResource('Anniversary'), ev.resourceLowLevel);
        t.assert.strictEqual(E.levelMultiplier('Anniversary'), ev.lowLevelMultiplier);
    });

    // A throwing getter has no level to compare, so no multiplier applies.
    gi.mHomePlayer = { GetPlayerLevel: function () { throw new Error('bridge'); } };
    t.assert.strictEqual(E.eventResource('Anniversary'), ev.resourceLowLevel);
    t.assert.strictEqual(E.levelMultiplier('Anniversary'), 1);
});
