'use strict';

var t = require('../runner');
var harness = require('../harness');
var ZG = require('../stubs/zonegen');

var assert = t.assert;

function setup() {
    var H = harness.boot();
    return { H: H, S: H.Steward, game: H.host.game };
}

// A player object for the home check: its id and, optionally, its home zone.
function player(pid, homeZone) {
    var p = { GetPlayerId: function () { return pid; } };
    if (homeZone !== undefined) p.GetHomeZoneId = function () { return homeZone; };
    return p;
}

// The signed-in player 1 owns the viewed zone, so the kernel check says home.
function ownHome(game, zoneId) {
    game.gi.mCurrentPlayer = player(1, zoneId);
    game.gi.mHomePlayer = player(1);
}

// A loaded, readable home zone: the stub starts with no player zone (loading).
function readable(s, zoneId) {
    var z = zoneId === undefined ? 5 : zoneId;
    s.game.gi.mCurrentPlayerZone = {};
    s.game.gi.mCurrentViewedZoneID = z;
    s.game.gi.isOnHomzone = function () { return true; };
    ownHome(s.game, z);
}

// ---- view -----------------------------------------------------------------------

t.test('view is ok on a readable home zone', function () {
    var s = setup();
    readable(s, 7);
    var r = s.S.core.zone.view();
    assert.strictEqual(r.state, 'ok');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.value)),
        { id: 7, home: true, adventure: false, homeState: 'ok', homeWhy: null });
    assert.strictEqual(r.zoneId, 7);
});

t.test('view reports an adventure zone as not home', function () {
    var s = setup();
    readable(s, 9);
    s.game.gi.isOnHomzone = function () { return false; };
    s.game.gi.mCurrentPlayer = { mIsAdventureZone: true };
    var r = s.S.core.zone.view();
    assert.strictEqual(r.state, 'ok');
    assert.strictEqual(r.value.home, false);
    assert.strictEqual(r.value.adventure, true);
});

t.test('view is notReady while the player zone is null', function () {
    var s = setup();
    readable(s);
    s.game.gi.mCurrentPlayerZone = null;
    var r = s.S.core.zone.view();
    assert.strictEqual(r.state, 'notReady');
    assert.strictEqual(r.value, null);
});

t.test('view stays ok with an unreadable home check when isOnHomzone throws or is missing', function () {
    var s = setup();
    readable(s);
    s.game.gi.isOnHomzone = function () { throw new Error('bridge'); };
    var r = s.S.core.zone.view();
    assert.strictEqual(r.state, 'ok');
    assert.strictEqual(r.value.home, false);
    assert.strictEqual(r.value.homeState, 'unreadable');
    assert.ok(/bridge/.test(r.value.homeWhy));
    delete s.game.gi.isOnHomzone;
    r = s.S.core.zone.view();
    assert.strictEqual(r.state, 'ok');
    assert.strictEqual(r.value.homeState, 'unreadable');
    assert.strictEqual(s.S.core.zone.homeRefusal(), s.S.core.zone.UNREADABLE);
});

t.test('view is unreadable when the viewed zone id is not a number', function () {
    var s = setup();
    readable(s);
    s.game.gi.mCurrentViewedZoneID = null;
    assert.strictEqual(s.S.core.zone.view().state, 'unreadable');
});

t.test('view is memoized inside a read pass and live with opts.live', function () {
    var s = setup();
    readable(s, 3);
    var calls = 0;
    s.game.gi.isOnHomzone = function () { calls++; return true; };
    s.S.kernel.hostRead.pass(function () {
        s.S.core.zone.view();
        s.S.core.zone.view();
        assert.strictEqual(calls, 1);
        s.game.gi.mCurrentViewedZoneID = 4;
        assert.strictEqual(s.S.core.zone.view().value.id, 3);
        assert.strictEqual(s.S.core.zone.view({ live: true }).value.id, 4);
        // The home check is memoized per pass, so a live view reuses it.
        assert.strictEqual(calls, 1);
    });
});

t.test('isHome is true only when the kernel check says home', function () {
    var s = setup();
    readable(s, 5);
    assert.strictEqual(s.S.core.zone.isHome(), true);
    s.game.gi.isOnHomzone = function () { return false; };
    assert.strictEqual(s.S.core.zone.isHome(), false);
    s.game.gi = null;
    assert.strictEqual(s.S.core.zone.isHome(), false);
});

t.test('zone: isHome false on player mismatch', function () {
    var s = setup();
    readable(s, 5);
    s.game.gi.mCurrentPlayer = player(2, 5);
    assert.strictEqual(s.S.core.zone.isHome(), false);
    var v = s.S.core.zone.view();
    assert.strictEqual(v.value.home, false);
    assert.strictEqual(v.value.homeState, 'ok');
    assert.strictEqual(v.value.homeWhy, 'another player');
});

t.test('zone: isHome false on zone mismatch', function () {
    var s = setup();
    readable(s, 5);
    s.game.gi.mCurrentPlayer = player(1, 6);
    assert.strictEqual(s.S.core.zone.isHome(), false);
    assert.strictEqual(s.S.core.zone.view().value.homeWhy, 'not the home zone');
});

// The home is ready at once here, so homeRefusal answers on the home check alone.
t.test('zone: homeRefusal null / NOT_HOME / UNREADABLE', function () {
    var s = setup();
    var Z = s.S.core.zone;
    readable(s, 5);
    var restore = ZG.ready(s.S);
    assert.strictEqual(Z.homeRefusal(), null);
    s.game.gi.isOnHomzone = function () { return false; };
    assert.strictEqual(Z.homeRefusal(), Z.NOT_HOME);
    s.game.gi.isOnHomzone = function () { return true; };
    s.game.gi.mCurrentPlayer = player(2, 5);
    assert.strictEqual(Z.homeRefusal(), Z.NOT_HOME);
    s.game.gi.mCurrentPlayer = player(undefined, 5);
    assert.strictEqual(Z.homeRefusal(), Z.UNREADABLE);
    ownHome(s.game, 5);
    s.game.gi.mCurrentPlayerZone = null;
    assert.strictEqual(Z.homeRefusal(), Z.UNREADABLE);
    s.game.gi.mCurrentPlayerZone = {};
    s.game.gi.mCurrentViewedZoneID = 'x';
    assert.strictEqual(Z.homeRefusal(), Z.UNREADABLE);
    s.game.gi.mCurrentViewedZoneID = 5;
    assert.strictEqual(Z.homeRefusal(), null);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(Z.homeRefusal({ live: true })), false);
    restore();
});

t.test('zone: homeRefusal passes opts to view (live read)', function () {
    var s = setup();
    var Z = s.S.core.zone;
    readable(s, 5);
    var restore = ZG.ready(s.S);
    var seen = [];
    var orig = s.S.kernel.read.get;
    s.S.kernel.read.get = function (name, arg, opts) {
        if (name === 'zone.view') seen.push(opts);
        return orig.apply(this, arguments);
    };
    s.S.kernel.hostRead.pass(function () {
        assert.strictEqual(Z.homeRefusal(), null);
        s.game.gi.mCurrentPlayerZone = null;
        assert.strictEqual(Z.homeRefusal(), null);
        assert.strictEqual(Z.homeRefusal({ live: true }), Z.UNREADABLE);
    });
    var live = seen.filter(function (o) { return !!o && o.live === true; });
    assert.strictEqual(live.length, 1);
    restore();
});

t.test('zone: homeRefusal is UNREADABLE when the view throws', function () {
    var s = setup();
    var Z = s.S.core.zone;
    readable(s, 5);
    s.S.kernel.read.get = function () { throw new Error('boom'); };
    assert.strictEqual(Z.homeRefusal(), Z.UNREADABLE);
});

t.test('zone: NOT_HOME is the kernel constant', function () {
    var s = setup();
    assert.strictEqual(s.S.core.zone.NOT_HOME, s.S.kernel.home.NOT_HOME);
    assert.strictEqual(s.S.core.zone.NOT_HOME, 'not on the home island');
});

t.test('UNREADABLE is a read refusal', function () {
    var s = setup();
    assert.strictEqual(s.S.core.zone.UNREADABLE, 'zone unreadable');
    assert.strictEqual(s.S.kernel.read.isReadRefusal(s.S.core.zone.UNREADABLE), true);
});

t.test('homeId reads game.player first', function () {
    var s = setup();
    s.game.player = { GetHomeZoneId: function () { return 11; } };
    s.game.gi.mCurrentPlayer = { GetHomeZoneId: function () { return 22; } };
    assert.strictEqual(s.S.core.zone.homeId(), 11);
});

t.test('homeId falls back to mCurrentPlayer when game.player does not answer a number', function () {
    var s = setup();
    s.game.player = { GetHomeZoneId: function () { return null; } };
    s.game.gi.mCurrentPlayer = { GetHomeZoneId: function () { return 22; } };
    assert.strictEqual(s.S.core.zone.homeId(), 22);
    s.game.player = { GetHomeZoneId: function () { throw new Error('x'); } };
    assert.strictEqual(s.S.core.zone.homeId(), 22);
});

t.test('zone: homeId delegates to the kernel reader', function () {
    var s = setup();
    var calls = 0;
    s.S.kernel.home.homeZoneId = function () { calls++; return 42; };
    assert.strictEqual(s.S.core.zone.homeId(), 42);
    assert.strictEqual(calls, 1);
});

t.test('homeId is null when neither source is readable', function () {
    var s = setup();
    s.game.player = {};
    s.game.gi.mCurrentPlayer = { GetHomeZoneId: function () { return 'x'; } };
    assert.strictEqual(s.S.core.zone.homeId(), null);
    s.game.gi.mCurrentPlayer = null;
    assert.strictEqual(s.S.core.zone.homeId(), null);
});

// ---- landingGrids -------------------------------------------------------------

function field(grid) { return { GetGrid: function () { return grid; } }; }

t.test('landingGrids returns the positive grids of the landing fields, deduped, in vector order', function () {
    var s = setup();
    readable(s);
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [field(12), field(34), field(12), field(0)] };
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())), [12, 34]);
});

t.test('landingGrids is empty when the street data has no landing vector', function () {
    var s = setup();
    readable(s);
    s.game.zone.mStreetDataMap = {};
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())), []);
    delete s.game.zone.mStreetDataMap;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())), []);
});

t.test('landingGrids warns once in zone and returns [] when an entry throws', function () {
    var s = setup();
    readable(s);
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [field(12),
        { GetGrid: function () { throw new Error('boom'); } }] };
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())), []);
    var warns = s.H.logs().filter(function (l) { return l.category === 'zone' && l.level === 'warn'; });
    assert.strictEqual(warns.length, 1);
});

t.test('landingGrids is empty while view is not ok', function () {
    var s = setup();
    readable(s);
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [field(12)] };
    s.game.gi.mCurrentPlayerZone = null;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())), []);
    s.game.gi.mCurrentPlayerZone = {};
    s.game.gi.mCurrentViewedZoneID = undefined;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())), []);
    s.game.gi.mCurrentViewedZoneID = 5;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())), [12]);
});

// A field of landing zone `id`, as the client lists them in the street data.
function zfield(grid, id) {
    var f = { GetGrid: function () { return grid; } };
    if (id !== undefined) f.mId = id;
    return f;
}

// The current player's data answers with landing zone `zid`; call after readable().
function lzPlayer(s, zid) {
    s.game.gi.FindPlayerFromId = function (pid) {
        return pid === s.game.gi.mCurrentPlayer.GetPlayerId() ? { mLandingZoneID: zid } : null;
    };
}

function zoneWarns(s) {
    return s.H.logs().filter(function (l) {
        return l.category === 'zone' && l.level === 'warn';
    });
}

function grids(s) { return JSON.parse(JSON.stringify(s.S.core.zone.landingGrids())); }

t.test('landingGrids keeps only fields of the own landing zone, in vector order, deduped', function () {
    var s = setup();
    readable(s);
    lzPlayer(s, 1);
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [zfield(12, 1), zfield(34, 2),
        zfield(56, 1), zfield(12, 1), zfield(78, 2)] };
    assert.deepStrictEqual(grids(s), [12, 56]);
    assert.strictEqual(zoneWarns(s).length, 0);
});

t.test('landingGrids keeps a grid listed by both an own and a foreign field once', function () {
    var s = setup();
    readable(s);
    lzPlayer(s, 1);
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [zfield(12, 2), zfield(12, 1),
        zfield(34, 1)] };
    assert.deepStrictEqual(grids(s), [12, 34]);
});

t.test('landingGrids lists all fields and warns once when the own zone cannot be read', function () {
    var causes = {
        'no FindPlayerFromId': function (s) { delete s.game.gi.FindPlayerFromId; },
        'player not on map': function (s) {
            s.game.gi.FindPlayerFromId = function () { return null; };
        },
        'NaN zone id': function (s) { lzPlayer(s, NaN); },
        'string zone id': function (s) { lzPlayer(s, 'x'); },
        'undefined zone id': function (s) { lzPlayer(s, undefined); }
    };
    Object.keys(causes).forEach(function (name) {
        var s = setup();
        readable(s);
        causes[name](s);
        s.game.zone.mStreetDataMap = { mLandingFields_vector: [zfield(12, 1), zfield(34, 2),
            zfield(12, 2)] };
        assert.deepStrictEqual(grids(s), [12, 34], name);
        assert.deepStrictEqual(grids(s), [12, 34], name);
        assert.strictEqual(zoneWarns(s).length, 1, name);
    });
});

t.test('landingGrids lists all fields when a field has no zone id', function () {
    var s = setup();
    readable(s);
    lzPlayer(s, 1);
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [zfield(12, 1), zfield(34),
        zfield(56, 2)] };
    assert.deepStrictEqual(grids(s), [12, 34, 56]);
    assert.strictEqual(zoneWarns(s).length, 1);
});

t.test('landingGrids lists all fields when no field matches the own zone', function () {
    var s = setup();
    readable(s);
    lzPlayer(s, 9);
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [zfield(12, 1), zfield(34, 2)] };
    assert.deepStrictEqual(grids(s), [12, 34]);
    assert.strictEqual(zoneWarns(s).length, 1);
});

t.test('landingGrids does not look up the own zone when the vector is empty', function () {
    var s = setup();
    readable(s);
    var calls = 0;
    s.game.gi.FindPlayerFromId = function () { calls++; return { mLandingZoneID: 1 }; };
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [] };
    assert.deepStrictEqual(grids(s), []);
    assert.strictEqual(calls, 0);
    assert.strictEqual(zoneWarns(s).length, 0);
});

t.test('landingGrids returns [] and warns once when FindPlayerFromId throws', function () {
    var s = setup();
    readable(s);
    s.game.gi.FindPlayerFromId = function () { throw new Error('boom'); };
    s.game.zone.mStreetDataMap = { mLandingFields_vector: [zfield(12, 1)] };
    assert.deepStrictEqual(grids(s), []);
    assert.strictEqual(zoneWarns(s).length, 1);
});

// ---- mapWidth and garrison geometry -------------------------------------------

function plain(v) { return JSON.parse(JSON.stringify(v)); }

t.test('mapWidth reads the zone width', function () {
    var s = setup();
    readable(s);
    s.game.zone.mMapWidth = 68;
    assert.strictEqual(s.S.core.zone.mapWidth(), 68);
});

t.test('mapWidth is null for 0, missing, non-number or fractional widths', function () {
    var s = setup();
    readable(s);
    var Z = s.S.core.zone;
    s.game.zone.mMapWidth = 0;
    assert.strictEqual(Z.mapWidth(), null);
    delete s.game.zone.mMapWidth;
    assert.strictEqual(Z.mapWidth(), null);
    s.game.zone.mMapWidth = '68';
    assert.strictEqual(Z.mapWidth(), null);
    s.game.zone.mMapWidth = 6.5;
    assert.strictEqual(Z.mapWidth(), null);
});

t.test('mapWidth is null while view is not ok', function () {
    var s = setup();
    readable(s);
    s.game.zone.mMapWidth = 68;
    s.game.gi.mCurrentPlayerZone = null;
    assert.strictEqual(s.S.core.zone.mapWidth(), null);
});

t.test('mapWidth warns in zone and returns null when the getter throws', function () {
    var s = setup();
    readable(s);
    Object.defineProperty(s.game.zone, 'mMapWidth', { get: function () { throw new Error('boom'); }, configurable: true });
    assert.strictEqual(s.S.core.zone.mapWidth(), null);
    var warns = s.H.logs().filter(function (l) { return l.category === 'zone' && l.level === 'warn'; });
    assert.strictEqual(warns.length, 1);
});

t.test('latticeOf pins the iso lattice formula', function () {
    var Z = setup().S.core.zone;
    assert.deepStrictEqual(plain(Z.latticeOf(5516, 68)), { a: 48, b: 32 });
    assert.deepStrictEqual(plain(Z.latticeOf(5788, 68)), { a: 50, b: 34 });
    assert.strictEqual(Z.latticeOf(0, 68), null);
    assert.strictEqual(Z.latticeOf(5, null), null);
    assert.strictEqual(Z.latticeOf(5.5, 68), null);
});

t.test('garrisonsOverlap follows the reach of 2 on the lattice (width 68)', function () {
    var Z = setup().S.core.zone;
    assert.strictEqual(Z.GARRISON_REACH, 2);
    assert.strictEqual(Z.garrisonsOverlap(5853, 5989, 68), true);   // (1,1)
    assert.strictEqual(Z.garrisonsOverlap(5991, 6059, 68), true);   // (1,0)
    assert.strictEqual(Z.garrisonsOverlap(5516, 5788, 68), true);   // (2,2) corner
    assert.strictEqual(Z.garrisonsOverlap(5650, 5518, 68), false);  // (3,-5)
    assert.strictEqual(Z.garrisonsOverlap(5788, 5518, 68), false);  // (0,4)
    assert.strictEqual(Z.garrisonsOverlap(5853, 5989, null), null);
});

t.test('garrisonsOverlap on a width of 100', function () {
    var Z = setup().S.core.zone;
    assert.strictEqual(Z.garrisonsOverlap(10, 11, 100), true);
    assert.strictEqual(Z.garrisonsOverlap(10, 110, 100), true);
    assert.strictEqual(Z.garrisonsOverlap(10, 500, 100), false);
});

t.test('latticeDistance is the squared lattice distance (width 68)', function () {
    var Z = setup().S.core.zone;
    assert.strictEqual(Z.latticeDistance(6134, 5995, 68), 20);
    assert.strictEqual(Z.latticeDistance(6134, 6668, 68), 232);
    assert.strictEqual(Z.latticeDistance(6873, 6668, 68), 9);
    assert.strictEqual(Z.latticeDistance(5995, 6134, 68), 20);
    assert.strictEqual(Z.latticeDistance(6134, 6134, 68), 0);
    assert.strictEqual(Z.latticeDistance(6134, 5995, null), null);
    assert.strictEqual(Z.latticeDistance(0, 6134, 68), null);
});

// ---- epoch and home readiness ---------------------------------------------------

var SETTLE = 20000;

// A booted Steward with a movable clock, a loaded home zone 5 and readable lists.
function homeSetup() {
    var clock = { T: 1000 };
    var H = harness.boot({ now: function () { return clock.T; } });
    var S = H.Steward;
    var game = H.host.game;
    game.player = { GetHomeZoneId: function () { return 5; } };
    ownHome(game, 5);
    game.gi.mCurrentPlayerZone = {};
    game.gi.mCurrentViewedZoneID = 5;
    game.gi.isOnHomzone = function () { return true; };
    var lists = { ready: true };
    S.core.specialists.listReadable = function () { return lists.ready; };
    S.core.buildings.readable = function () { return lists.ready; };
    return { H: H, S: S, game: game, clock: clock, lists: lists, Z: S.core.zone };
}

t.test('epoch bumps on loading to loaded and back, a new id and a new zone object', function () {
    var s = homeSetup();
    var gi = s.game.gi;
    gi.mCurrentPlayerZone = null;
    var e0 = s.Z.epoch();
    gi.mCurrentPlayerZone = {};
    var e1 = s.Z.epoch();
    assert.ok(e1 > e0);
    gi.mCurrentPlayerZone = null;
    var e2 = s.Z.epoch();
    assert.ok(e2 > e1);
    gi.mCurrentPlayerZone = {};
    var e3 = s.Z.epoch();
    assert.ok(e3 > e2);
    gi.mCurrentViewedZoneID = 6;
    var e4 = s.Z.epoch();
    assert.ok(e4 > e3);
    gi.mCurrentPlayerZone = {};
    assert.ok(s.Z.epoch() > e4);
});

t.test('epoch does not bump on a repeated identical read', function () {
    var s = homeSetup();
    var e = s.Z.epoch();
    s.Z.view();
    s.Z.view({ live: true });
    assert.strictEqual(s.Z.epoch(), e);
    assert.strictEqual(s.Z.epoch(), e);
});

t.test('epoch reflects a change without a prior view call', function () {
    var s = homeSetup();
    var e = s.Z.epoch();
    s.game.gi.mCurrentViewedZoneID = 8;
    assert.ok(s.Z.epoch() > e);
});

t.test('homeHold says the zone is loading or unreadable, or the home check unreadable', function () {
    var s = homeSetup();
    s.game.gi.mCurrentPlayerZone = null;
    assert.strictEqual(s.Z.homeHold(), 'zone loading');
    s.game.gi.mCurrentPlayerZone = {};
    s.game.gi.mCurrentViewedZoneID = 'x';
    assert.strictEqual(s.Z.homeHold(), 'zone unreadable');
    s.game.gi.mCurrentViewedZoneID = 5;
    delete s.game.gi.isOnHomzone;
    assert.strictEqual(s.Z.homeHold(), 'home check unreadable');
    assert.strictEqual(s.Z.isHomeReady(), false);
});

t.test('homeHold holds off the home island, on an id mismatch and with no home id', function () {
    var s = homeSetup();
    s.game.gi.isOnHomzone = function () { return false; };
    assert.strictEqual(s.Z.homeHold(), 'not on the home island');
    s.game.gi.isOnHomzone = function () { return true; };
    s.game.gi.mCurrentViewedZoneID = 6;
    assert.strictEqual(s.Z.homeHold(), 'not on the home island');
    s.game.gi.mCurrentViewedZoneID = 5;
    s.game.player = {};
    s.game.gi.mCurrentPlayer = player(1, undefined);
    s.game.gi.mCurrentPlayer.GetHomeZoneId = function () { return undefined; };
    assert.strictEqual(s.Z.homeHold(), 'home check unreadable');
});

t.test('zone: homeHold not on the home island on player mismatch', function () {
    var s = homeSetup();
    s.Z.homeHold();
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeHold(), null);
    s.game.gi.mCurrentPlayer = player(2, 5);
    assert.strictEqual(s.Z.homeHold(), s.Z.NOT_HOME);
    assert.strictEqual(s.Z.isHomeReady(), false);
    // Back on the own island the settle starts over.
    ownHome(s.game, 5);
    assert.strictEqual(s.Z.homeHold(), 'home settling');
});

t.test('zone: homeHold home check unreadable on an unreadable player id', function () {
    var s = homeSetup();
    s.game.gi.mCurrentPlayer = player('', 5);
    assert.strictEqual(s.Z.homeHold(), 'home check unreadable');
    s.game.gi.mCurrentPlayer = { GetPlayerId: function () { throw new Error('bridge'); } };
    assert.strictEqual(s.Z.homeHold(), 'home check unreadable');
    s.game.gi.mCurrentPlayer = player(1, 5);
    s.game.gi.mHomePlayer = { GetPlayerId: undefined };
    assert.strictEqual(s.Z.homeHold(), 'home check unreadable');
    assert.strictEqual(s.Z.isHomeReady(), false);
});

t.test('zone: homePlayer delegates to the kernel home reader', function () {
    var s = setup();
    var hp = player(3);
    s.game.gi.mHomePlayer = hp;
    assert.strictEqual(s.S.core.zone.homePlayer(), s.S.kernel.home.homePlayer());
    assert.strictEqual(s.S.core.zone.homePlayer(), s.game.gi.mHomePlayer);
    s.game.gi = null;
    assert.strictEqual(s.S.core.zone.homePlayer(), null);
});

t.test('zone: unreadable player id does not bump the epoch', function () {
    var s = homeSetup();
    var e = s.Z.epoch();
    s.game.gi.mCurrentPlayer = player(undefined, 5);
    assert.strictEqual(s.Z.epoch(), e);
    assert.strictEqual(s.Z.view().state, 'ok');
    assert.strictEqual(s.Z.view().value.homeState, 'unreadable');
    ownHome(s.game, 5);
    assert.strictEqual(s.Z.epoch(), e);
});

t.test('homeHold holds while the lists are unreadable, then settles, then is null', function () {
    var s = homeSetup();
    s.lists.ready = false;
    assert.strictEqual(s.Z.homeHold(), 'home still loading');
    s.lists.ready = true;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    s.clock.T += SETTLE - 1;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    assert.strictEqual(s.Z.isHomeReady(), false);
    s.clock.T += 1;
    assert.strictEqual(s.Z.homeHold(), null);
    assert.strictEqual(s.Z.isHomeReady(), true);
});

t.test('a loading blip restarts the settle window', function () {
    var s = homeSetup();
    s.Z.homeHold();
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeHold(), null);
    s.game.gi.mCurrentPlayerZone = null;
    assert.strictEqual(s.Z.homeHold(), 'zone loading');
    s.game.gi.mCurrentPlayerZone = {};
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeHold(), null);
});

t.test('a new zone object at the same id restarts the settle window', function () {
    var s = homeSetup();
    s.Z.homeHold();
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeHold(), null);
    s.game.gi.mCurrentPlayerZone = {};
    assert.strictEqual(s.Z.homeHold(), 'home settling');
});

t.test('homeHold never reports ready on a fault', function () {
    var s = homeSetup();
    s.S.core.buildings.readable = function () { throw new Error('boom'); };
    assert.strictEqual(s.Z.homeHold(), 'home check threw');
    assert.strictEqual(s.Z.isHomeReady(), false);
});

// ---- homeRead and homeRefusal ---------------------------------------------------

t.test('homeHold away answers NOT_HOME, the one wording of away', function () {
    var s = homeSetup();
    assert.strictEqual(s.Z.NOT_HOME, 'not on the home island');
    s.game.gi.isOnHomzone = function () { return false; };
    assert.strictEqual(s.Z.homeHold(), s.Z.NOT_HOME);
});

t.test('homeRead: degraded mode applies the plain view rule', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    var restore = ZG.degraded(s.S);
    var h = s.Z.homeRead();
    assert.strictEqual(R.isOk(h), true);
    assert.strictEqual(h.value.home, true);
    assert.strictEqual(s.Z.homeRefusal(), null);
    s.game.gi.isOnHomzone = function () { return false; };
    var a = s.Z.homeRead();
    assert.strictEqual(R.isOk(a), true);
    assert.strictEqual(a.value.home, false);
    assert.strictEqual(s.Z.homeRefusal(), s.Z.NOT_HOME);
    restore();
});

t.test('homeRead: with the provider, a settling home is notReady until HOME_SETTLE_MS has passed', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    var p = ZG.provider(s.S, s.game, { settleMs: SETTLE });
    var settle = s.S.kernel.TIMEOUTS.HOME_SETTLE_MS;
    var h = s.Z.homeRead();
    assert.strictEqual(h.state, R.NOT_READY);
    assert.strictEqual(h.why, 'home settling');
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
    assert.strictEqual(R.isOk(s.Z.homeRead({ settled: false })), true);
    s.clock.T += settle - 1;
    assert.strictEqual(s.Z.homeRead().state, R.NOT_READY);
    s.clock.T += 1;
    var ok = s.Z.homeRead();
    assert.strictEqual(R.isOk(ok), true);
    assert.strictEqual(ok.value.home, true);
    assert.strictEqual(s.Z.homeRefusal(), null);
    p.restore();
});

t.test('homeRead settled is notReady home settling and carries zoneId and epoch', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    var h = s.Z.homeRead();
    assert.strictEqual(h.state, R.NOT_READY);
    assert.strictEqual(h.why, 'home settling');
    assert.strictEqual(h.zoneId, 5);
    assert.strictEqual(h.epoch, s.Z.view().epoch);
    s.clock.T += SETTLE;
    var ok = s.Z.homeRead();
    assert.strictEqual(R.isOk(ok), true);
    assert.strictEqual(ok.value.id, 5);
});

t.test('homeRead loaded level is ok while the home settles', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    var h = s.Z.homeRead({ settled: false });
    assert.strictEqual(R.isOk(h), true);
    assert.strictEqual(h.value.home, true);
    assert.strictEqual(s.Z.homeRefusal({ settled: false }), null);
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
});

t.test('a loaded read neither starts nor restarts the settle', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    // No settled read yet: a loaded read must not start the settle clock.
    assert.strictEqual(R.isOk(s.Z.homeRead({ settled: false })), true);
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    // A running settle keeps its start through loaded reads.
    s.clock.T += 5000;
    assert.strictEqual(R.isOk(s.Z.homeRead({ settled: false })), true);
    s.clock.T += SETTLE - 5000 - 1;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    s.clock.T += 1;
    assert.strictEqual(s.Z.homeHold(), null);
});

t.test('a failing loaded read does not reset a running settle', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    s.game.gi.mConnectionLost = true;
    var lost = s.Z.homeRead({ settled: false });
    assert.strictEqual(lost.state, R.NOT_READY);
    assert.strictEqual(lost.why, 'connection lost');
    s.game.gi.mConnectionLost = false;
    s.game.gi.isOnHomzone = function () { return false; };
    var away = s.Z.homeRead({ settled: false });
    assert.strictEqual(R.isOk(away), true);
    assert.strictEqual(away.value.home, false);
    s.game.gi.isOnHomzone = function () { return true; };
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeHold(), null);
});

t.test('homeRead loaded level is notReady home still loading while the lists are unreadable', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    s.lists.ready = false;
    var h = s.Z.homeRead({ settled: false });
    assert.strictEqual(h.state, R.NOT_READY);
    assert.strictEqual(h.why, 'home still loading');
    assert.strictEqual(s.Z.homeRefusal({ settled: false }), s.Z.UNREADABLE);
});

t.test('homeRead loaded level does not reread the lists once they came up in the epoch', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    s.Z.homeHold();
    s.lists.ready = false;
    assert.strictEqual(R.isOk(s.Z.homeRead({ settled: false })), true);
});

t.test('homeRead with a home view but no player id is unreadable, never NOT_HOME', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    s.game.player = {};
    s.game.gi.mCurrentPlayer = null;
    var h = s.Z.homeRead();
    assert.strictEqual(h.state, R.UNREADABLE);
    assert.strictEqual(h.why, 'home check: current player id unreadable');
    assert.strictEqual(h.zoneId, 5);
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
    assert.strictEqual(s.Z.homeRefusal({ settled: false }), s.Z.UNREADABLE);
});

t.test('homeRead away is an ok answer with home false', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    s.game.gi.isOnHomzone = function () { return false; };
    var a = s.Z.homeRead();
    assert.strictEqual(R.isOk(a), true);
    assert.strictEqual(a.value.home, false);
    assert.strictEqual(s.Z.homeRefusal(), s.Z.NOT_HOME);
    assert.strictEqual(s.Z.homeRefusal({ settled: false }), s.Z.NOT_HOME);
    assert.strictEqual(s.Z.homeRefusal({ live: true }), s.Z.NOT_HOME);
});

t.test('homeRead returns the view as is while the zone loads or is unreadable', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    s.game.gi.mCurrentPlayerZone = null;
    assert.strictEqual(s.Z.homeRead().state, R.NOT_READY);
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
    s.game.gi.mCurrentPlayerZone = {};
    delete s.game.gi.isOnHomzone;
    assert.strictEqual(s.Z.homeRead().state, R.UNREADABLE);
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
});

t.test('homeRead live reads the view past the pass memo', function () {
    var s = homeSetup();
    var calls = 0;
    var zone = s.game.gi.mCurrentPlayerZone;
    delete s.game.gi.mCurrentPlayerZone;
    Object.defineProperty(s.game.gi, 'mCurrentPlayerZone', {
        configurable: true,
        get: function () { calls++; return zone; }
    });
    s.S.kernel.hostRead.pass(function () {
        s.Z.homeRead();
        var memo = calls;
        s.Z.homeRead();
        assert.strictEqual(calls, memo);
        s.Z.homeRead({ live: true });
        assert.ok(calls > memo);
        var after = calls;
        s.Z.homeRefusal({ live: true });
        assert.ok(calls > after);
    });
});

t.test('homeRefusal is the identical UNREADABLE while loading and settling, NOT_HOME away, null settled', function () {
    var s = homeSetup();
    s.lists.ready = false;
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
    s.lists.ready = true;
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
    assert.strictEqual(s.S.kernel.read.isReadRefusal(s.Z.homeRefusal()), true);
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeRefusal(), null);
    s.game.gi.isOnHomzone = function () { return false; };
    assert.strictEqual(s.Z.homeRefusal(), s.Z.NOT_HOME);
});

t.test('homeRead is unreadable when the homeHold slot is missing or throws', function () {
    var s = homeSetup();
    var R = s.S.kernel.read;
    var real = s.Z.homeHold;
    delete s.Z.homeHold;
    var m = s.Z.homeRead();
    assert.strictEqual(m.state, R.UNREADABLE);
    assert.strictEqual(m.why, 'home check missing');
    assert.strictEqual(m.zoneId, 5);
    assert.strictEqual(s.Z.homeRefusal(), s.Z.UNREADABLE);
    s.Z.homeHold = function () { throw new Error('boom'); };
    var e = s.Z.homeRead();
    assert.strictEqual(e.state, R.UNREADABLE);
    assert.strictEqual(e.why, 'home check threw: boom');
    s.Z.homeHold = real;
});

t.test('homeRead passes the level to the homeHold slot', function () {
    var s = homeSetup();
    var seenOpts = [];
    s.Z.homeHold = function (o) { seenOpts.push(JSON.stringify(o)); return null; };
    s.Z.homeRead();
    s.Z.homeRead({ settled: false });
    s.Z.homeRead({ live: true });
    assert.deepStrictEqual(seenOpts, [
        '{"settled":true,"live":false}',
        '{"settled":false,"live":false}',
        '{"settled":true,"live":true}'
    ]);
});

// ---- connection flag ------------------------------------------------------------

t.test('connectionLost is true only for a real true', function () {
    var s = setup();
    var gi = s.game.gi;
    var Z = s.S.core.zone;
    assert.strictEqual(Z.connectionLost(), false);
    gi.mConnectionLost = true;
    assert.strictEqual(Z.connectionLost(), true);
    gi.mConnectionLost = false;
    assert.strictEqual(Z.connectionLost(), false);
    gi.mConnectionLost = 1;
    assert.strictEqual(Z.connectionLost(), false);
    gi.mConnectionLost = 'true';
    assert.strictEqual(Z.connectionLost(), false);
});

t.test('connectionLost reads false for a throwing getter and with no game.gi', function () {
    var s = setup();
    Object.defineProperty(s.game.gi, 'mConnectionLost', {
        configurable: true,
        get: function () { throw new Error('boom'); }
    });
    assert.strictEqual(s.S.core.zone.connectionLost(), false);
    s.game.gi = null;
    assert.strictEqual(s.S.core.zone.connectionLost(), false);
});

t.test('connectionLost writes one debug line for repeated non-boolean reads', function () {
    var s = setup();
    s.H.clearLogs();
    s.S.core.zone.connectionLost();
    s.S.core.zone.connectionLost();
    s.game.gi.mConnectionLost = 'x';
    s.S.core.zone.connectionLost();
    var lines = s.H.logs().filter(function (l) {
        return l.level === 'debug' && l.category === 'zone' && /mConnectionLost/.test(l.args.join(' '));
    });
    assert.strictEqual(lines.length, 1);
});

// The harness builds the result in another realm, so compare its fields.
function flagOf(f) { return { type: f.type, value: f.value }; }

t.test('connectionFlag returns the raw type, and the value only when boolean', function () {
    var s = setup();
    var gi = s.game.gi;
    var Z = s.S.core.zone;
    delete gi.mConnectionLost;
    assert.deepStrictEqual(flagOf(Z.connectionFlag()), { type: 'undefined', value: null });
    gi.mConnectionLost = true;
    assert.deepStrictEqual(flagOf(Z.connectionFlag()), { type: 'boolean', value: true });
    gi.mConnectionLost = false;
    assert.deepStrictEqual(flagOf(Z.connectionFlag()), { type: 'boolean', value: false });
    gi.mConnectionLost = 1;
    assert.deepStrictEqual(flagOf(Z.connectionFlag()), { type: 'number', value: null });
});

t.test('connectionFlag reads undefined for a throwing getter and with no game.gi', function () {
    var s = setup();
    Object.defineProperty(s.game.gi, 'mConnectionLost', {
        configurable: true,
        get: function () { throw new Error('boom'); }
    });
    assert.deepStrictEqual(flagOf(s.S.core.zone.connectionFlag()), { type: 'undefined', value: null });
    s.game.gi = null;
    assert.deepStrictEqual(flagOf(s.S.core.zone.connectionFlag()), { type: 'undefined', value: null });
});

t.test('connectionFlag writes no debug line', function () {
    var s = setup();
    s.H.clearLogs();
    s.game.gi.mConnectionLost = 'x';
    s.S.core.zone.connectionFlag();
    delete s.game.gi.mConnectionLost;
    s.S.core.zone.connectionFlag();
    var lines = s.H.logs().filter(function (l) {
        return l.level === 'debug' && l.category === 'zone';
    });
    assert.strictEqual(lines.length, 0);
});

t.test('homeHold holds on a lost connection and restarts the settle after it clears', function () {
    var s = homeSetup();
    s.Z.homeHold();
    s.clock.T += SETTLE;
    assert.strictEqual(s.Z.homeHold(), null);
    s.game.gi.mConnectionLost = true;
    assert.strictEqual(s.Z.homeHold(), 'connection lost');
    assert.strictEqual(s.Z.isHomeReady(), false);
    s.game.gi.mConnectionLost = false;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    s.clock.T += SETTLE - 1;
    assert.strictEqual(s.Z.homeHold(), 'home settling');
    s.clock.T += 1;
    assert.strictEqual(s.Z.homeHold(), null);
});

// ---- visit journal ----------------------------------------------------------------

t.test('visit refuses a string or NaN zone id without a host call or journal entry', function () {
    var s = setup();
    readable(s, 7);
    var called = 0;
    s.H.host.game.gi.visitZone = function () { called++; };
    assert.strictEqual(s.S.core.zone.visit('9'), false);
    assert.strictEqual(s.S.core.zone.visit(NaN), false);
    assert.strictEqual(called, 0);
    assert.strictEqual(s.S.core.packets.journalEntries().length, 0);
});

t.test('visit journals one entry and leaves lastSent untouched', function () {
    var s = setup();
    readable(s, 7);
    assert.strictEqual(s.S.core.zone.visit(9), true);
    var e = s.S.core.packets.journalEntries();
    assert.strictEqual(e.length, 1);
    assert.strictEqual(e[0].kind, s.S.SendKind.Visit);
    assert.strictEqual(e[0].zone, 9);
    assert.strictEqual(s.S.core.packets.lastSent(null), null);
});

t.test('isHome and view each read isOnHomzone once; missing gives false / an unreadable home check', function () {
    var s = setup();
    readable(s, 3);
    var calls = 0;
    s.game.gi.isOnHomzone = function () { calls++; return true; };
    assert.strictEqual(s.S.core.zone.isHome(), true);
    assert.strictEqual(calls, 1);
    s.S.kernel.hostRead.pass(function () { s.S.core.zone.view(); });
    assert.strictEqual(calls, 2);
    delete s.game.gi.isOnHomzone;
    assert.strictEqual(s.S.core.zone.isHome(), false);
    var r = s.S.core.zone.view({ live: true });
    assert.strictEqual(r.state, 'ok');
    assert.strictEqual(r.value.home, false);
    assert.strictEqual(r.value.homeState, 'unreadable');
    assert.ok(/missing/.test(r.value.homeWhy));
});
