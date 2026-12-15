/*
 * Home check: is the signed-in player looking at their own home island?
 *
 * isOnHomzone() alone says the client shows a home island, not whose: a
 * client that views a friend's island, or a profile switch that has not
 * finished loading, can still answer true. Steward sends home-only work
 * (builds, buffs, production, mail) on this answer, so it must also be the
 * signed-in player's island. This file is the one place that decides it;
 * core and modules derive from it and never read isOnHomzone themselves.
 *
 * The rule: home only when isOnHomzone() is true AND the current player id
 * equals the home player id AND the viewed zone id equals the home zone id.
 * A readable false from isOnHomzone() is "not home" without reading the ids.
 * Once it says true, every id must be readable; a part that cannot be read
 * makes the whole check unreadable, never home, so a caller waits instead of
 * acting on a guess. Player ids are readable as a finite number or a
 * non-empty string and compare as text, because the bridge can hand the
 * same id over as either; zone ids must be numbers.
 *
 * read() returns a Result (S.kernel.read): ok with
 * { home, why, playerId, homePlayerId, zoneId, homeZoneId } (null where not
 * read; why is NOT_HOME, 'another player' or 'not the home zone' when home is
 * false), or unreadable with the reason. Each host member is read once per
 * read, each in its own try, through hostRead.fn, because the AIR bridge can
 * show a member as a function and then lose it on the next read. The answer
 * is memoized per read pass and read live outside one, so queue handlers
 * always see the current client; a non-ok answer marks the pass unsettled.
 * Each distinct unreadable reason is warned once per script load, except a
 * missing game.gi, which is normal while the client boots.
 *
 * homeZoneId() is the one reader of the home zone id (game.player first, then
 * the viewed player), and homePlayer() the one reader of gi.mHomePlayer.
 * homePlayerId() reads the home player's id wherever the player is looking,
 * so it is readable on an adventure too. stamp() names the home (player and
 * zone) for work queued now and run later; sameStamp() tells the queued work
 * whether it still runs for the same home.
 *
 * Bundle slot: kernel, after 38_foreign.js and before 40_registry.js. It needs
 * the namespace, is, hostRead and read at load; game and the logger are
 * looked up when a check runs. The warned reasons are memory only, so a script reload
 * warns again.
 */

(function (S) {
    'use strict';

    var HR = S.kernel.hostRead;
    var R = S.kernel.read;

    // The one copy of the "not home" reason; core re-exports it.
    var NOT_HOME = 'not on the home island';
    var OTHER_PLAYER = 'another player';
    var OTHER_ZONE = 'not the home zone';
    var NO_GI = 'no game.gi';

    var warned = {};

    function gameObj() {
        return (typeof game !== 'undefined' && game) ? game : null;
    }

    // A player id as text, or null when it is not a finite number or a
    // non-empty string.
    function normId(v) {
        if (typeof v === 'number') return S.kernel.is.finite(v) ? String(v) : null;
        if (typeof v === 'string') return v.length ? v : null;
        return null;
    }

    function zoneNum(v) {
        return S.kernel.is.finite(v) ? v : null;
    }

    // The id of a player object already read, or null; a throwing call is
    // unreadable like a missing one.
    function idOf(player) {
        try {
            var f = HR.fn(player, 'GetPlayerId');
            return f === null ? null : normId(f.call(player));
        } catch (e) {
            return null;
        }
    }

    function zoneOf(player) {
        try {
            var f = HR.fn(player, 'GetHomeZoneId');
            return f === null ? null : zoneNum(f.call(player));
        } catch (e) {
            return null;
        }
    }

    // The home zone id from game.player, then from the viewed player that the
    // caller has already read, so a read never touches a member twice.
    function homeZoneFrom(g, cur) {
        var p = null;
        try { p = g ? g.player : null; } catch (e) { p = null; }
        var a = zoneOf(p);
        if (a !== null) return a;
        return zoneOf(cur);
    }

    function readGi(g) {
        try { return g ? (g.gi || null) : null; } catch (e) { return null; }
    }

    function member(o, name) {
        try { return o[name]; } catch (e) { return undefined; }
    }

    // The home player object, or null when gi is missing or the member is
    // empty or throws. The one reader of mHomePlayer: core and modules reach
    // it through here, so every caller shares the same guard.
    function homePlayerOf(gi) {
        return gi ? (member(gi, 'mHomePlayer') || null) : null;
    }

    function homePlayer() {
        return homePlayerOf(readGi(gameObj()));
    }

    function value(home, why, playerId, homePlayerId, zoneId, homeZoneId) {
        return {
            home: home,
            why: why,
            playerId: playerId,
            homePlayerId: homePlayerId,
            zoneId: zoneId,
            homeZoneId: homeZoneId
        };
    }

    function compute() {
        var g = gameObj();
        var gi = readGi(g);
        if (!gi) return R.unreadable(NO_GI);

        var on;
        try {
            var f = HR.fn(gi, 'isOnHomzone');
            if (f === null) return R.unreadable('isOnHomzone missing');
            on = f.call(gi);
        } catch (e) {
            return R.unreadable('isOnHomzone threw: ' + R.message(e));
        }
        if (!on) return R.ok(value(false, NOT_HOME, null, null, null, null));

        var cur = member(gi, 'mCurrentPlayer');
        var playerId = idOf(cur);
        if (playerId === null) return R.unreadable('current player id unreadable');
        var homePlayerId = idOf(homePlayerOf(gi));
        if (homePlayerId === null) return R.unreadable('home player id unreadable');
        var zoneId = zoneNum(member(gi, 'mCurrentViewedZoneID'));
        if (zoneId === null) return R.unreadable('viewed zone id is not a number');
        var homeZoneId = homeZoneFrom(g, cur);
        if (homeZoneId === null) return R.unreadable('home zone id unreadable');

        if (playerId !== homePlayerId) {
            return R.ok(value(false, OTHER_PLAYER, playerId, homePlayerId, zoneId, homeZoneId), zoneId);
        }
        if (zoneId !== homeZoneId) {
            return R.ok(value(false, OTHER_ZONE, playerId, homePlayerId, zoneId, homeZoneId), zoneId);
        }
        return R.ok(value(true, null, playerId, homePlayerId, zoneId, homeZoneId), zoneId);
    }

    // The logger is looked up per call: it is replaced after load in tests and
    // may be missing very early in boot.
    function warnOnce(why) {
        if (why === NO_GI || S.kernel.is.has(warned, why)) return;
        warned[why] = true;
        try {
            if (typeof S.kernel.warn === 'function') S.kernel.warn('home', 'home check unreadable: ' + why);
        } catch (e) { /* logging must never fail the check */ }
    }

    function guarded() {
        try {
            return compute();
        } catch (e) {
            return R.unreadable('threw: ' + R.message(e));
        }
    }

    function read() {
        var r = HR.cached('kernel.home', guarded);
        if (!R.isOk(r)) {
            HR.markUnsettled();
            warnOnce(String(r.why));
        }
        return r;
    }

    function isHome() {
        var r = read();
        return R.isOk(r) && r.value.home === true;
    }

    function homeZoneId() {
        var g = gameObj();
        return homeZoneFrom(g, member(readGi(g) || {}, 'mCurrentPlayer'));
    }

    function homePlayerId() {
        return idOf(homePlayer());
    }

    function stamp() {
        var r = read();
        if (!R.isOk(r) || r.value.home !== true) return null;
        return String(r.value.homePlayerId) + '|' + r.value.homeZoneId;
    }

    // A missing stamp never matches: work planned without a known home is
    // never run on one.
    function sameStamp(s) {
        return typeof s === 'string' && stamp() === s;
    }

    S.kernel.home = {
        NOT_HOME: NOT_HOME,
        read: read,
        isHome: isHome,
        homeZoneId: homeZoneId,
        homePlayerId: homePlayerId,
        homePlayer: homePlayer,
        stamp: stamp,
        sameStamp: sameStamp
    };

}(Steward));
