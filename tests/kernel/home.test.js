'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

// A player object whose GetPlayerId and GetHomeZoneId return the given values.
function player(id, homeZone) {
    var p = { GetPlayerId: function () { return id; } };
    if (homeZone !== undefined) p.GetHomeZoneId = function () { return homeZone; };
    return p;
}

// A plain gi for one case, assigned wholesale so no stub accessor is involved.
// Defaults describe the home island of player 7, zone 100.
function setup(o) {
    o = o || {};
    var H = harness.boot({ sections: ['kernel'] });
    var gi = {
        isOnHomzone: function () { return o.on === undefined ? true : o.on; },
        mCurrentPlayer: o.cur !== undefined ? o.cur : player(7, 100),
        mHomePlayer: o.homePlayer !== undefined ? o.homePlayer : player(7),
        mCurrentViewedZoneID: o.zone !== undefined ? o.zone : 100
    };
    H.host.game.gi = gi;
    H.host.game.player = o.gamePlayer !== undefined ? o.gamePlayer : {};
    return { H: H, S: H.Steward, K: H.Steward.kernel.home, R: H.Steward.kernel.read, gi: gi };
}

function warns(e) {
    return e.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'home'; });
}

t.test('home: home when on homzone, same player, same zone', function () {
    var e = setup();
    var r = e.K.read();
    assert.strictEqual(r.state, e.R.OK);
    // The value comes from the script context, so compare it as plain data.
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.value)), {
        home: true, why: null, playerId: '7', homePlayerId: '7', zoneId: 100, homeZoneId: 100
    });
    assert.strictEqual(e.K.isHome(), true);
    assert.strictEqual(warns(e).length, 0);
});

t.test('home: not home when isOnHomzone is false', function () {
    // The ids are unreadable here on purpose: a readable false needs none of them.
    var e = setup({ on: false, cur: null, homePlayer: null, zone: null });
    var r = e.K.read();
    assert.strictEqual(r.state, e.R.OK);
    assert.strictEqual(r.value.home, false);
    assert.strictEqual(r.value.why, e.K.NOT_HOME);
    assert.strictEqual(r.value.playerId, null);
    assert.strictEqual(r.value.homeZoneId, null);
    assert.strictEqual(e.K.isHome(), false);
});

t.test('home: not home on player mismatch', function () {
    var e = setup({ cur: player(8, 100) });
    var r = e.K.read();
    assert.strictEqual(r.state, e.R.OK);
    assert.strictEqual(r.value.home, false);
    assert.strictEqual(r.value.why, 'another player');
    assert.strictEqual(r.value.playerId, '8');
    assert.strictEqual(r.value.homePlayerId, '7');
    assert.strictEqual(e.K.isHome(), false);
});

t.test('home: player mismatch is reported before zone mismatch', function () {
    var e = setup({ cur: player(8, 100), zone: 200 });
    assert.strictEqual(e.K.read().value.why, 'another player');
});

t.test('home: not home on zone mismatch', function () {
    var e = setup({ zone: 200 });
    var r = e.K.read();
    assert.strictEqual(r.state, e.R.OK);
    assert.strictEqual(r.value.home, false);
    assert.strictEqual(r.value.why, 'not the home zone');
    assert.strictEqual(r.value.zoneId, 200);
    assert.strictEqual(r.value.homeZoneId, 100);
    assert.strictEqual(e.K.isHome(), false);
});

t.test('home: unreadable without game.gi / isOnHomzone missing / isOnHomzone throws', function () {
    var e = setup();
    e.H.host.game.gi = null;
    var r = e.K.read();
    assert.strictEqual(r.state, e.R.UNREADABLE);
    assert.strictEqual(r.why, 'no game.gi');
    assert.strictEqual(e.K.isHome(), false);
    // Normal while the client boots: no warning.
    assert.strictEqual(warns(e).length, 0);

    var m = setup();
    delete m.gi.isOnHomzone;
    assert.strictEqual(m.K.read().why, 'isOnHomzone missing');
    assert.strictEqual(m.K.isHome(), false);

    var th = setup();
    th.gi.isOnHomzone = function () { throw new Error('bridge'); };
    var rt = th.K.read();
    assert.strictEqual(rt.state, th.R.UNREADABLE);
    assert.strictEqual(rt.why, 'isOnHomzone threw: bridge');
    assert.strictEqual(th.K.isHome(), false);
});

t.test('home: unreadable on unreadable current player id, home player id, viewed zone id, home zone id', function () {
    function throwing(name) {
        var o = {};
        Object.defineProperty(o, name, { get: function () { throw new Error('bridge'); } });
        return o;
    }
    function throwingCall() {
        return { GetPlayerId: function () { throw new Error('bridge'); }, GetHomeZoneId: function () { return 100; } };
    }
    var cases = [
        // current player id
        [{ cur: null }, 'current player id unreadable'],
        [{ cur: { GetHomeZoneId: function () { return 100; } } }, 'current player id unreadable'],
        [{ cur: throwing('GetPlayerId') }, 'current player id unreadable'],
        [{ cur: throwingCall() }, 'current player id unreadable'],
        [{ cur: player('', 100) }, 'current player id unreadable'],
        [{ cur: player(NaN, 100) }, 'current player id unreadable'],
        [{ cur: player(null, 100) }, 'current player id unreadable'],
        // home player id
        [{ homePlayer: null }, 'home player id unreadable'],
        [{ homePlayer: {} }, 'home player id unreadable'],
        [{ homePlayer: throwing('GetPlayerId') }, 'home player id unreadable'],
        [{ homePlayer: { GetPlayerId: function () { throw new Error('x'); } } }, 'home player id unreadable'],
        [{ homePlayer: player('') }, 'home player id unreadable'],
        [{ homePlayer: player({}) }, 'home player id unreadable'],
        // viewed zone id
        [{ zone: null }, 'viewed zone id is not a number'],
        [{ zone: '100' }, 'viewed zone id is not a number'],
        [{ zone: NaN }, 'viewed zone id is not a number'],
        // home zone id: neither game.player nor the viewed player gives a number
        [{ cur: player(7) }, 'home zone id unreadable'],
        [{ cur: player(7, '100') }, 'home zone id unreadable'],
        [{ cur: { GetPlayerId: function () { return 7; }, GetHomeZoneId: function () { throw new Error('x'); } } },
            'home zone id unreadable']
    ];
    for (var i = 0; i < cases.length; i++) {
        var e = setup(cases[i][0]);
        var r = e.K.read();
        assert.strictEqual(r.state, e.R.UNREADABLE, 'case ' + i);
        assert.strictEqual(r.why, cases[i][1], 'case ' + i);
        assert.strictEqual(r.value, null, 'case ' + i);
        assert.strictEqual(e.K.isHome(), false, 'case ' + i);
    }

    // A throwing gi member read is unreadable too.
    var g = setup();
    Object.defineProperty(g.gi, 'mCurrentViewedZoneID', { get: function () { throw new Error('bridge'); } });
    assert.strictEqual(g.K.read().why, 'viewed zone id is not a number');
});

t.test('home: string and number ids compare equal', function () {
    var e = setup({ cur: player('7', 100), homePlayer: player(7) });
    var r = e.K.read();
    assert.strictEqual(r.value.home, true);
    assert.strictEqual(r.value.playerId, '7');
    assert.strictEqual(r.value.homePlayerId, '7');
    var s = setup({ cur: player('abc', 100), homePlayer: player('abc') });
    assert.strictEqual(s.K.isHome(), true);
});

t.test('home: each host member read once per read', function () {
    var counts = {};
    function counted(o, name, v) {
        counts[name] = 0;
        Object.defineProperty(o, name, { get: function () { counts[name]++; return v; } });
    }
    var cur = {};
    counted(cur, 'GetPlayerId', function () { return 7; });
    counted(cur, 'GetHomeZoneId', function () { return 100; });
    var homeCount = { n: 0 };
    var hp = {};
    Object.defineProperty(hp, 'GetPlayerId', { get: function () { homeCount.n++; return function () { return 7; }; } });
    // game.player without a home zone, so the viewed player's is read too.
    var gpCount = { n: 0 };
    var gp = {};
    Object.defineProperty(gp, 'GetHomeZoneId', { get: function () { gpCount.n++; return undefined; } });

    var e = setup({ gamePlayer: gp });
    var gi = {};
    var giCounts = {};
    function giMember(name, v) {
        giCounts[name] = 0;
        Object.defineProperty(gi, name, { get: function () { giCounts[name]++; return v; } });
    }
    giMember('isOnHomzone', function () { return true; });
    giMember('mCurrentPlayer', cur);
    giMember('mHomePlayer', hp);
    giMember('mCurrentViewedZoneID', 100);
    var giReads = { n: 0 };
    var game = e.H.host.game;
    Object.defineProperty(game, 'gi', { get: function () { giReads.n++; return gi; }, configurable: true });

    assert.strictEqual(e.K.read().value.home, true);
    assert.strictEqual(giReads.n, 1);
    assert.strictEqual(giCounts.isOnHomzone, 1);
    assert.strictEqual(giCounts.mCurrentPlayer, 1);
    assert.strictEqual(giCounts.mHomePlayer, 1);
    assert.strictEqual(giCounts.mCurrentViewedZoneID, 1);
    assert.strictEqual(counts.GetPlayerId, 1);
    assert.strictEqual(counts.GetHomeZoneId, 1);
    assert.strictEqual(homeCount.n, 1);
    assert.strictEqual(gpCount.n, 1);
});

t.test('home: memoized inside a pass, live outside', function () {
    var e = setup();
    var calls = { n: 0 };
    e.gi.isOnHomzone = function () { calls.n++; return true; };
    var HR = e.S.kernel.hostRead;

    HR.pass(function () {
        assert.strictEqual(e.K.isHome(), true);
        e.gi.mCurrentViewedZoneID = 200;
        // Same answer within the pass.
        assert.strictEqual(e.K.isHome(), true);
        assert.strictEqual(e.K.read().value.zoneId, 100);
    });
    assert.strictEqual(calls.n, 1);

    // Outside a pass every read is live.
    assert.strictEqual(e.K.isHome(), false);
    e.gi.mCurrentViewedZoneID = 100;
    assert.strictEqual(e.K.isHome(), true);
    assert.strictEqual(calls.n, 3);

    // A non-ok answer marks the pass unsettled.
    e.gi.mCurrentViewedZoneID = null;
    HR.pass(function () {
        assert.strictEqual(HR.unsettled(), false);
        assert.strictEqual(e.K.read().state, e.R.UNREADABLE);
        assert.strictEqual(HR.unsettled(), true);
    });
});

t.test('home: homeZoneId falls back to the viewed player', function () {
    // game.player wins when it gives a number.
    var a = setup({ gamePlayer: { GetHomeZoneId: function () { return 100; } }, cur: player(7, 555) });
    assert.strictEqual(a.K.homeZoneId(), 100);
    assert.strictEqual(a.K.read().value.homeZoneId, 100);

    // game.player without the member, with a non-number, or throwing: the viewed player.
    var gps = [{}, { GetHomeZoneId: function () { return 'x'; } },
        { GetHomeZoneId: function () { throw new Error('bridge'); } }, null];
    for (var i = 0; i < gps.length; i++) {
        var b = setup({ gamePlayer: gps[i] });
        assert.strictEqual(b.K.homeZoneId(), 100, 'case ' + i);
        assert.strictEqual(b.K.read().value.home, true, 'case ' + i);
    }

    // Neither gives a number: null.
    var c = setup({ cur: player(7) });
    assert.strictEqual(c.K.homeZoneId(), null);
    var d = setup();
    d.H.host.game.gi = null;
    assert.strictEqual(d.K.homeZoneId(), null);
});

t.test('home: homePlayerId reads the home player wherever the player looks', function () {
    var e = setup({ on: false, zone: 999 });
    assert.strictEqual(e.K.homePlayerId(), '7');
    var n = setup({ homePlayer: player(42) });
    assert.strictEqual(n.K.homePlayerId(), '42');
    var u = setup({ homePlayer: {} });
    assert.strictEqual(u.K.homePlayerId(), null);
    var g = setup();
    g.H.host.game.gi = null;
    assert.strictEqual(g.K.homePlayerId(), null);
});

t.test('home: homePlayer is the one mHomePlayer read, null when missing or throwing', function () {
    var e = setup({ on: false });
    assert.strictEqual(e.K.homePlayer(), e.gi.mHomePlayer);
    var z = setup({ homePlayer: 0 });
    assert.strictEqual(z.K.homePlayer(), null);
    var t2 = setup();
    Object.defineProperty(t2.gi, 'mHomePlayer', { get: function () { throw new Error('bridge'); } });
    assert.strictEqual(t2.K.homePlayer(), null);
    assert.strictEqual(t2.K.homePlayerId(), null);
    var g = setup();
    g.H.host.game.gi = null;
    assert.strictEqual(g.K.homePlayer(), null);
});

t.test('home: stamp and sameStamp', function () {
    var e = setup();
    var s = e.K.stamp();
    assert.strictEqual(s, '7|100');
    assert.strictEqual(e.K.sameStamp(s), true);
    assert.strictEqual(e.K.sameStamp('8|100'), false);
    assert.strictEqual(e.K.sameStamp(null), false);
    assert.strictEqual(e.K.sameStamp(undefined), false);

    // Another player on the same island: the old stamp no longer matches.
    e.gi.mCurrentPlayer = player(8, 100);
    e.gi.mHomePlayer = player(8);
    assert.strictEqual(e.K.stamp(), '8|100');
    assert.strictEqual(e.K.sameStamp(s), false);

    // Not home or unreadable: no stamp, and nothing matches.
    e.gi.isOnHomzone = function () { return false; };
    assert.strictEqual(e.K.stamp(), null);
    assert.strictEqual(e.K.sameStamp(s), false);
    e.gi.isOnHomzone = function () { return true; };
    e.gi.mCurrentViewedZoneID = null;
    assert.strictEqual(e.K.stamp(), null);
    assert.strictEqual(e.K.sameStamp(null), false);
});

t.test('home: warns once per why', function () {
    var e = setup({ zone: null });
    e.K.read();
    e.K.read();
    e.K.isHome();
    var w = warns(e);
    assert.strictEqual(w.length, 1);
    assert.strictEqual(w[0].args[0], 'home check unreadable: viewed zone id is not a number');

    // Another reason warns once on its own.
    e.gi.mCurrentViewedZoneID = 100;
    e.gi.mHomePlayer = {};
    e.K.read();
    e.K.read();
    w = warns(e);
    assert.strictEqual(w.length, 2);
    assert.strictEqual(w[1].args[0], 'home check unreadable: home player id unreadable');

    // An ok read logs nothing.
    e.gi.mHomePlayer = player(7);
    e.K.read();
    assert.strictEqual(warns(e).length, 2);
    assert.strictEqual(e.H.logs().filter(function (l) { return l.category === 'home'; }).length, 2);
});

t.test('home: not-home why is the exported NOT_HOME', function () {
    var e = setup({ on: false });
    assert.strictEqual(e.K.NOT_HOME, 'not on the home island');
    assert.strictEqual(e.K.read().value.why, e.K.NOT_HOME);
});
