/*
 * Zone helpers.
 *
 * Thin wrappers around game.gi for current-zone identity and navigation.
 * Modules consult these instead of reaching into game.gi directly so the
 * abstraction can absorb client API changes in one place.
 *
 * view() is the readiness-aware read of the viewed zone: a Result that says
 * whether the zone is loading (notReady), cannot be read (unreadable) or is
 * known (ok, { id, home, adventure }). current/id/isHome/isAdventure keep their
 * plain contracts, where a failed read looks like "not home"; a caller that
 * must not act on such a guess reads view() instead.
 *
 * Every view read also records what it saw. epoch() is a counter that bumps
 * on each change of the observed map load: loaded after loading (or the
 * reverse), another viewed zone id, or a new player zone object for the same
 * id, so a cache stamped with it goes stale on any map jump. homeHold() says
 * why the home island is not ready yet (null once it is): it must be viewed,
 * loaded with readable specialist and building lists, and have stayed so for
 * TIMEOUTS.HOME_SETTLE_MS within one epoch, because the lists still fill in
 * for a while after the zone object appears. The scheduler and the queue hold
 * home-only modules on it. connectionLost() reads the client's connection flag
 * (true only on a real true), and homeHold() also holds, and restarts the
 * settle, while it is set. connectionFlag() returns the raw read as
 * { type, value } for reports.
 */

(function (S) {

    var R = S.kernel.read;

    // A precheck refusal that only means the zone could not be read and nothing
    // went out, so callers can treat it as "try again", not as a decision.
    var UNREADABLE = R.readRefusal('zone unreadable');

    function gi() {
        try {
            if (typeof game !== 'undefined' && game && game.gi) return game.gi;
        } catch (e) { /* fall through */ }
        return null;
    }

    function current() {
        var g = gi();
        if (!g) return null;
        try { return g.mCurrentPlayerZone || null; }
        catch (e) {
            S.kernel.warn('zone', 'current() threw:', e);
            return null;
        }
    }

    function id() {
        var g = gi();
        if (!g) return null;
        try { return g.mCurrentViewedZoneID; }
        catch (e) { return null; }
    }

    // The one reader of the host's home flag: true or false, or null when the
    // client does not expose the member. A throwing member propagates.
    function homeFlag(g) {
        var fn = S.kernel.hostRead.fn(g, 'isOnHomzone');
        if (!fn) return null;
        return !!fn.call(g);
    }

    function isHome() {
        var g = gi();
        if (!g) return false;
        try {
            return homeFlag(g) === true;
        } catch (e) { /* swallow */ }
        return false;
    }

    function isAdventure() {
        try {
            var p = gi() ? gi().mCurrentPlayer : null;
            if (p && typeof p.mIsAdventureZone !== 'undefined') return !!p.mIsAdventureZone;
        } catch (e) { /* swallow */ }
        try {
            var z = current();
            if (z && z.mAdventureName && z.mAdventureName !== 'Home') return true;
        } catch (e2) { /* swallow */ }
        return false;
    }

    // The one read of the client's connection flag. read is false when there
    // is no game.gi or the getter throws, so callers can tell "unreadable"
    // apart from a readable but odd value.
    function readConnFlag() {
        var g = gi();
        if (!g) return { read: false };
        try { return { read: true, v: g.mConnectionLost }; }
        catch (e) { return { read: false }; }
    }

    // Fail-open on purpose: only a real true counts, so a client build without
    // the field (or with another type) never freezes steward.
    var connFlagNoted = false;
    function connectionLost() {
        var r = readConnFlag();
        if (!r.read) return false;
        if (typeof r.v !== 'boolean' && !connFlagNoted) {
            connFlagNoted = true;
            S.kernel.debug('zone', 'mConnectionLost is ' + typeof r.v + ', not a boolean: treated as connected');
        }
        return r.v === true;
    }

    // Raw read for diagnostics: the type, and the value only when boolean.
    function connectionFlag() {
        var r = readConnFlag();
        var v = r.read ? r.v : undefined;
        return { type: typeof v, value: typeof v === 'boolean' ? v : null };
    }

    // What the last view read saw. homeSince is when the home island was
    // first found loaded with readable lists in the current epoch.
    var seen = { ok: false, id: null, obj: null, epoch: 0, homeSince: null };

    // Records one view read. The player zone object is compared too because a
    // trip away and back between two reads keeps the id but loads a new zone.
    function note(ok, zid, obj) {
        try {
            var changed = ok
                ? (!seen.ok || seen.id !== zid || seen.obj !== obj)
                : seen.ok;
            seen.ok = ok;
            seen.id = ok ? zid : null;
            seen.obj = ok ? obj : null;
            if (changed) {
                seen.epoch++;
                seen.homeSince = null;
            }
        } catch (e) { /* bookkeeping must never fail a read */ }
    }

    // A read that throws is left to the read engine, which reports it as
    // unreadable and does not memoize it, so the next read in the pass retries.
    // The throw is noted as a non-ok read first.
    function readView() {
        var g = gi();
        if (!g) { note(false); return R.notReady('no game.gi'); }
        try {
            // The player zone is null while the client loads a zone; the other
            // members may still describe the previous one.
            var obj = g.mCurrentPlayerZone;
            if (!obj) { note(false); return R.notReady('zone loading'); }
            var zid = g.mCurrentViewedZoneID;
            if (typeof zid !== 'number') {
                note(false);
                return R.unreadable('viewed zone id is not a number');
            }
            var home = homeFlag(g);
            if (home === null) {
                note(false);
                return R.unreadable('isOnHomzone missing');
            }
            var adventure = isAdventure();
            note(true, zid, obj);
            return R.ok({ id: zid, home: home, adventure: adventure }, zid);
        } catch (e) {
            note(false);
            throw e;
        }
    }

    R.source('zone.view', { read: readView, scope: 'pass' });

    function view(opts) {
        return R.get('zone.view', undefined, opts);
    }

    function homePlayer() {
        var g = gi();
        if (!g) return null;
        try { return g.mHomePlayer || null; } catch (e) { return null; }
    }

    // Id of the player whose army and specialists are "own" in the current zone.
    // Falls back to the home player when the zone call is unavailable.
    function playerId() {
        try {
            var pl = (typeof game !== 'undefined' && game) ? game.player : null;
            var getId = S.kernel.hostRead.fn(pl, 'GetPlayerId');
            if (getId) return getId.call(pl);
        } catch (e) { /* fall through to the home player */ }
        try {
            var hp = homePlayer();
            var hpId = S.kernel.hostRead.fn(hp, 'GetPlayerId');
            if (hpId) return hpId.call(hp);
        } catch (e2) { /* swallow */ }
        return null;
    }

    // Zone id of the player's home island, or null when neither player object
    // answers. The viewed player is the fallback because it is the home player
    // while the home island is shown.
    function homeId() {
        try {
            var pl = (typeof game !== 'undefined' && game) ? game.player : null;
            var getHome = S.kernel.hostRead.fn(pl, 'GetHomeZoneId');
            if (getHome) {
                var a = getHome.call(pl);
                if (typeof a === 'number') return a;
            }
        } catch (e) { /* fall through to the viewed player */ }
        try {
            var p = gi() ? gi().mCurrentPlayer : null;
            var getViewedHome = S.kernel.hostRead.fn(p, 'GetHomeZoneId');
            if (getViewedHome) {
                var b = getViewedHome.call(p);
                if (typeof b === 'number') return b;
            }
        } catch (e2) { /* swallow */ }
        return null;
    }

    // The map-load counter, after a view read so it reflects the current state
    // (live outside a pass, the pass's read inside one).
    function epoch() {
        view();
        return seen.epoch;
    }

    function listsReadable() {
        var sp = S.core.specialists;
        var bl = S.core.buildings;
        return !!(sp && typeof sp.listReadable === 'function' && sp.listReadable() &&
                  bl && typeof bl.readable === 'function' && bl.readable());
    }

    // null when the home island is viewed, loaded and settled, else why not.
    // The lists are read only until they first come up in an epoch, which
    // keeps a check per queue step cheap; a reload bumps the epoch and starts
    // over. A fault never reads as ready.
    function homeHold() {
        try {
            // A reconnect restarts the settle because the lists may refill.
            if (connectionLost()) { seen.homeSince = null; return 'connection lost'; }
            var v = view();
            if (!R.isOk(v)) {
                seen.homeSince = null;
                return v.state === R.NOT_READY ? 'zone loading' : 'zone unreadable';
            }
            var hid = homeId();
            if (v.value.home !== true || typeof hid !== 'number' || hid !== v.value.id) {
                seen.homeSince = null;
                return 'not on the home island';
            }
            if (seen.homeSince === null) {
                if (!listsReadable()) return 'home still loading';
                seen.homeSince = S.kernel.now();
            }
            if (S.kernel.now() - seen.homeSince < S.kernel.TIMEOUTS.HOME_SETTLE_MS) return 'home settling';
            return null;
        } catch (e) {
            return 'home check threw';
        }
    }

    function isHomeReady() {
        return homeHold() === null;
    }

    function adventureName() {
        if (!isAdventure()) return null;
        try {
            var z = current();
            if (z && z.mAdventureName) return z.mAdventureName;
        } catch (e) { /* swallow */ }
        return null;
    }

    function viewedPlayer() {
        var g = gi();
        if (!g) return null;
        try { return g.mCurrentPlayer || null; } catch (e) { return null; }
    }

    function visit(zoneId) {
        if (!S.kernel.is.finite(zoneId)) {
            S.kernel.warn('zone', 'visit: zone id is not a finite number:', zoneId);
            return false;
        }
        var g = gi();
        var visitFn = S.kernel.hostRead.fn(g, 'visitZone');
        if (!visitFn) {
            S.kernel.warn('zone', 'visit: game.gi.visitZone unavailable');
            return false;
        }
        // Journal only: whether a zone visit sends a packet is undocumented, so
        // it must not count as the last send. core/packets.js loads after this
        // file, hence the call-time guard.
        if (S.core.packets && typeof S.core.packets.noteSend === 'function') {
            S.core.packets.noteSend({ kind: S.SendKind.Visit, zone: zoneId, journalOnly: true });
        }
        try { visitFn.call(g, zoneId); return true; }
        catch (e) { S.kernel.error('zone', 'visit', zoneId, 'threw:', e); return false; }
    }

    function scrollTo(grid) {
        try {
            var zn = (typeof game !== 'undefined' && game) ? game.zone : null;
            var scroll = S.kernel.hostRead.fn(zn, 'ScrollToGrid');
            if (scroll) {
                scroll.call(zn, grid);
                return true;
            }
        } catch (e) {
            S.kernel.error('zone', 'scrollTo', grid, 'threw:', e);
        }
        return false;
    }

    // Grids of the landing fields: where the client lets a general be placed on
    // an adventure map. An unreadable vector, or a zone view that is not ok,
    // yields an empty list, so a caller finds no grid: while the zone loads or
    // cannot be read, the street data may still belong to the previous zone.
    function landingGrids() {
        var out = [];
        if (!R.isOk(view())) return out;
        try {
            if (typeof game === 'undefined' || !game || !game.zone) return out;
            var sdm = game.zone.mStreetDataMap;
            var vec = S.kernel.hostRead.list(sdm ? sdm.mLandingFields_vector : null);
            if (!vec) return out;
            for (var i = 0; i < vec.length; i++) {
                var f = vec[i];
                var getGrid = S.kernel.hostRead.fn(f, 'GetGrid');
                if (!getGrid) continue;
                var g = getGrid.call(f);
                if (typeof g === 'number' && g > 0 && out.indexOf(g) < 0) out.push(g);
            }
        } catch (e) {
            S.kernel.warn('zone', 'landingGrids threw:', e);
            return [];
        }
        return out;
    }

    S.core.zone = {
        current:      current,
        id:           id,
        isHome:       isHome,
        isAdventure:  isAdventure,
        connectionLost: connectionLost,
        connectionFlag: connectionFlag,
        homePlayer:  homePlayer,
        playerId:     playerId,
        homeId:       homeId,
        adventureName: adventureName,
        viewedPlayer: viewedPlayer,
        visit:        visit,
        scrollTo:     scrollTo,
        landingGrids: landingGrids,
        view:         view,
        epoch:        epoch,
        homeHold:     homeHold,
        isHomeReady:  isHomeReady,
        UNREADABLE:   UNREADABLE
    };

}(Steward));
