'use strict';

// The low-deposit chain that confirms a mine's deposit really is below the
// pause threshold before the mine is paused (src/modules/mining/vacancy.js).
// It shares one chain implementation with the vacancy evidence; these tests
// cover the pause rules (ticks, window, gap limit, epoch, note) and that the
// two instances keep separate chains.

var t = require('../runner');
var harness = require('../harness');
var ZG = require('../stubs/zonegen');

var assert = t.assert;

var T0 = 1700000000000;
// Used only when the zone constants do not define the settle time yet.
var SETTLE_FALLBACK_MS = 20000;

// A booted harness on one fake clock, shared by the kernel and the mining
// clock the chains read. No zone mode is installed; each test picks one.
function setup() {
    var clock = { now: T0 };
    var H = harness.boot({ now: function () { return clock.now; } });
    var S = H.Steward;
    S.modules.mining.builds.clock = function () { return clock.now; };
    return { H: H, S: S, clock: clock, low: S.modules.mining.lowDeposit, vac: S.modules.mining.vacancy };
}

// Runs fn in degraded zone mode (epoch null), restoring afterwards.
function degraded(s, fn) {
    var restore = ZG.degraded(s.S);
    try { fn(); } finally { restore(); }
}

t.test('one sighting never confirms', function () {
    var s = setup();
    degraded(s, function () {
        var r = s.low.sight(8668, 1, true, 43);
        assert.strictEqual(r.started, true);
        assert.strictEqual(r.confirmed, false);
        assert.strictEqual(r.count, 1);
        s.clock.now += s.low.CONFIRM_MS * 10;
        assert.deepStrictEqual(Object.keys(s.low.entries()), ['8668']);
    });
});

t.test('two sightings on one tick do not confirm', function () {
    var s = setup();
    degraded(s, function () {
        s.low.sight(8668, 1, true, 43);
        s.clock.now += s.low.CONFIRM_MS;
        var r = s.low.sight(8668, 1, true, 43);
        assert.strictEqual(r.started, false);
        assert.strictEqual(r.count, 1);
        assert.strictEqual(r.confirmed, false);
    });
});

t.test('two ticks inside CONFIRM_MS do not confirm', function () {
    var s = setup();
    degraded(s, function () {
        s.low.sight(8668, 1, true, 43);
        s.clock.now += s.low.CONFIRM_MS - 1;
        var r = s.low.sight(8668, 2, true, 43);
        assert.strictEqual(r.count, 2);
        assert.strictEqual(r.confirmed, false);
    });
});

t.test('two ticks CONFIRM_MS apart confirm', function () {
    var s = setup();
    degraded(s, function () {
        assert.strictEqual(s.low.MIN_SIGHTINGS, 2);
        assert.strictEqual(s.low.CONFIRM_MS, 120000);
        s.low.sight(8668, 1, true, 43);
        s.clock.now += s.low.CONFIRM_MS;
        var r = s.low.sight(8668, 2, true, 40);
        assert.strictEqual(r.started, false);
        assert.strictEqual(r.confirmed, true);
        assert.strictEqual(r.count, 2);
        assert.strictEqual(r.first, T0);
    });
});

t.test('reset restarts the chain', function () {
    var s = setup();
    degraded(s, function () {
        s.low.sight(8668, 1, true, 43);
        s.low.reset(8668);
        assert.deepStrictEqual(Object.keys(s.low.entries()), []);
        s.clock.now += s.low.CONFIRM_MS;
        var r = s.low.sight(8668, 2, true, 43);
        assert.strictEqual(r.started, true);
        assert.strictEqual(r.confirmed, false);

        s.low.sight(9377, 1, true, 10);
        s.low.resetAll();
        assert.deepStrictEqual(Object.keys(s.low.entries()), []);
    });
});

t.test('a gap over MAX_GAP_MS restarts the chain', function () {
    var s = setup();
    degraded(s, function () {
        assert.ok(s.low.MAX_GAP_MS > s.low.CONFIRM_MS, 'the gap limit is wider than the window');
        s.low.sight(8668, 1, true, 43);
        s.clock.now += s.low.MAX_GAP_MS + 1;
        var r = s.low.sight(8668, 2, true, 40);
        assert.strictEqual(r.started, true);
        assert.strictEqual(r.confirmed, false);
        assert.strictEqual(r.note, 40);

        // Sightings within the gap keep one chain, even past the gap in total.
        var at = s.clock.now;
        s.clock.now = at + s.low.MAX_GAP_MS;
        r = s.low.sight(8668, 3, true, 39);
        assert.strictEqual(r.started, false);
        assert.strictEqual(r.confirmed, true);
        s.clock.now += s.low.MAX_GAP_MS;
        assert.strictEqual(s.low.sight(8668, 4, true, 38).started, false);
    });
});

t.test('a clock that moved back restarts the chain', function () {
    var s = setup();
    degraded(s, function () {
        s.low.sight(8668, 1, true, 43);
        s.clock.now -= 1000;
        assert.strictEqual(s.low.sight(8668, 2, true, 43).started, true);
    });
});

t.test('a null epoch does not block the window', function () {
    var s = setup();
    degraded(s, function () {
        s.low.sight(8668, 1, true, 43);
        s.clock.now += s.low.CONFIRM_MS;
        assert.strictEqual(s.low.sight(8668, 2, true, 43).confirmed, true);
        assert.strictEqual(s.low.entries()['8668'].epoch, null);
    });
});

t.test('an epoch change restarts the chain', function () {
    var s = setup();
    var p = ZG.provider(s.S, s.H.host.game, { settleMs: SETTLE_FALLBACK_MS });
    try {
        s.low.sight(8668, 1, true, 43);
        assert.strictEqual(s.low.entries()['8668'].epoch, p.epoch());
        p.bump();
        s.clock.now += s.low.CONFIRM_MS;
        var r = s.low.sight(8668, 2, true, 40);
        assert.strictEqual(r.started, true);
        assert.strictEqual(r.confirmed, false);
        assert.strictEqual(s.low.entries()['8668'].epoch, p.epoch());
        s.clock.now += s.low.CONFIRM_MS;
        assert.strictEqual(s.low.sight(8668, 3, true, 39).confirmed, true);
    } finally { p.restore(); }
});

t.test('the first note is returned and kept', function () {
    var s = setup();
    degraded(s, function () {
        assert.strictEqual(s.low.sight(8668, 1, true, 43).note, 43);
        s.clock.now += 60000;
        assert.strictEqual(s.low.sight(8668, 2, true, 41).note, 43);
        s.clock.now += 60000;
        var r = s.low.sight(8668, 3, true, 40);
        assert.strictEqual(r.note, 43);
        assert.strictEqual(r.count, 3);
        assert.strictEqual(r.confirmed, true);
        // A chain started without a note returns undefined.
        assert.strictEqual(s.low.sight(9377, 1, true).note, undefined);
        // entries() keeps its shape: no note, no last.
        assert.deepStrictEqual(Object.keys(s.low.entries()['8668']).sort(),
            ['count', 'epoch', 'first', 'tick']);
    });
});

t.test('lowDeposit and vacancy chains are independent', function () {
    var s = setup();
    degraded(s, function () {
        s.low.sight(8668, 1, true, 43);
        assert.deepStrictEqual(Object.keys(s.vac.entries()), []);
        s.vac.sight(1563, 1, false);
        assert.deepStrictEqual(Object.keys(s.low.entries()), ['8668']);
        assert.deepStrictEqual(Object.keys(s.vac.entries()), ['1563']);
        s.vac.resetAll();
        assert.deepStrictEqual(Object.keys(s.low.entries()), ['8668']);
        s.low.resetAll();
        s.vac.sight(1563, 1, false);
        assert.deepStrictEqual(Object.keys(s.vac.entries()), ['1563']);
        assert.strictEqual(s.vac.BUILT_CONFIRM_MS, 120000);
        assert.strictEqual(s.vac.MIN_SIGHTINGS, 2);
    });
});
