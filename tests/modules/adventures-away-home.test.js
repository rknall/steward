'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

// The run's jump home waits on the loaded level of the one home rule
// (zone.homeRefusal({ settled: false })): home viewed, own player and home
// zone, lists up, no settle wait. A booted home island whose specialists list
// reads (or not, per opts.list).
function setup(opts) {
    opts = opts || {};
    var H = harness.boot({});
    H.installZone(H.zone.zone());
    var S = H.Steward;
    var listOk = opts.list !== false;
    S.core.specialists.listReadable = function () { return listOk; };
    S.core.buildings.readable = function () { return true; };
    return {
        H: H,
        gi: H.host.game.gi,
        homeLoaded: function () { return S.core.zone.homeRefusal({ settled: false }) === null; }
    };
}

t.test('adventures-away: homeLoaded true on home with readable list', function () {
    var s = setup();
    assert.strictEqual(s.homeLoaded(), true);
});

t.test('adventures-away: homeLoaded false on home with an unreadable list', function () {
    var s = setup({ list: false });
    assert.strictEqual(s.homeLoaded(), false);
});

t.test('adventures-away: homeLoaded false on player mismatch', function () {
    var s = setup();
    s.gi.mCurrentPlayer = { GetPlayerId: function () { return 2; } };
    assert.strictEqual(s.gi.isOnHomzone(), true);
    assert.strictEqual(s.homeLoaded(), false);
});

t.test('adventures-away: homeLoaded false on zone mismatch', function () {
    var s = setup();
    s.H.host.game.player = { GetHomeZoneId: function () { return 987654; } };
    assert.strictEqual(s.gi.isOnHomzone(), true);
    assert.strictEqual(s.homeLoaded(), false);
});
