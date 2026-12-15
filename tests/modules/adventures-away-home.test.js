'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

// A booted home island whose specialists list reads (or not, per opts.list).
function setup(opts) {
    opts = opts || {};
    var H = harness.boot({});
    H.installZone(H.zone.zone());
    var S = H.Steward;
    var listOk = opts.list !== false;
    S.core.specialists.listReadable = function () { return listOk; };
    return {
        H: H,
        gi: H.host.game.gi,
        away: S.modules.adventures.away
    };
}

t.test('adventures-away: homeLoaded true on home with readable list', function () {
    var s = setup();
    assert.strictEqual(s.away.homeLoaded(), true);
});

t.test('adventures-away: homeLoaded false on home with an unreadable list', function () {
    var s = setup({ list: false });
    assert.strictEqual(s.away.homeLoaded(), false);
});

t.test('adventures-away: homeLoaded false on player mismatch', function () {
    var s = setup();
    s.gi.mCurrentPlayer = { GetPlayerId: function () { return 2; } };
    assert.strictEqual(s.gi.isOnHomzone(), true);
    assert.strictEqual(s.away.homeLoaded(), false);
});

t.test('adventures-away: homeLoaded false on zone mismatch', function () {
    var s = setup();
    s.H.host.game.player = { GetHomeZoneId: function () { return 987654; } };
    assert.strictEqual(s.gi.isOnHomzone(), true);
    assert.strictEqual(s.away.homeLoaded(), false);
});
