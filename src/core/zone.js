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
 * settle, while it is set.
 *
 * homeRead() and homeRefusal() are the home rule for sends: every home-only
 * send, plan and verify asks these, and no module or core keeps a private
 * home check. homeRead() is the zone view narrowed to that rule (not home is
 * an ok answer; a home that is not ready yet is notReady), homeRefusal() the
 * precheck form (UNREADABLE while not ready, NOT_HOME away, else null). Both
 * take the level as options:
 *   - settled (default): home ready and settled for HOME_SETTLE_MS; for every
 *     send, precheck and plan gate, and for anything that frees a ledger key
 *   - loaded ({ settled: false }): home viewed with its lists up, no settle
 *     wait; for verify reads (satisfied, check, observable) and waits for
 *     the home map. It never starts or restarts a running settle.
 *   - live ({ live: true }): the view is read past the pass memo, for sends
 *     that must see the zone as it is right now.
 * Plain isHome() and view() stay for views and flows that send nothing.
 */

(function (S) {

    var R = S.kernel.read;

    // A precheck refusal that only means the zone could not be read and nothing
    // went out, so callers can treat it as "try again", not as a decision.
    var UNREADABLE = R.readRefusal('zone unreadable');

    // The one wording of "away from home" in a refusal or a hold.
    var NOT_HOME = 'not on the home island';

    var LIVE = { live: true };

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

    function isHome() {
        var g = gi();
        if (!g) return false;
        try {
            if (typeof g.isOnHomzone === 'function') return !!g.isOnHomzone();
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

    // Fail-open on purpose: only a real true counts, so a client build without
    // the field (or with another type) never freezes steward.
    var connFlagNoted = false;
    function connectionLost() {
        var g = gi();
        if (!g) return false;
        var v;
        try { v = g.mConnectionLost; }
        catch (e) { return false; }
        if (typeof v !== 'boolean' && !connFlagNoted) {
            connFlagNoted = true;
            S.kernel.debug('zone', 'mConnectionLost is ' + typeof v + ', not a boolean: treated as connected');
        }
        return v === true;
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
            if (typeof g.isOnHomzone !== 'function') {
                note(false);
                return R.unreadable('isOnHomzone missing');
            }
            var home = !!g.isOnHomzone();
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
            if (typeof game !== 'undefined' && game && game.player &&
                typeof game.player.GetPlayerId === 'function') {
                return game.player.GetPlayerId();
            }
        } catch (e) { /* fall through to the home player */ }
        try {
            var hp = homePlayer();
            if (hp && typeof hp.GetPlayerId === 'function') return hp.GetPlayerId();
        } catch (e2) { /* swallow */ }
        return null;
    }

    // Zone id of the player's home island, or null when neither player object
    // answers. The viewed player is the fallback because it is the home player
    // while the home island is shown.
    function homeId() {
        try {
            if (typeof game !== 'undefined' && game && game.player &&
                typeof game.player.GetHomeZoneId === 'function') {
                var a = game.player.GetHomeZoneId();
                if (typeof a === 'number') return a;
            }
        } catch (e) { /* fall through to the viewed player */ }
        try {
            var p = gi() ? gi().mCurrentPlayer : null;
            if (p && typeof p.GetHomeZoneId === 'function') {
                var b = p.GetHomeZoneId();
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
    // opts.live reads the view past the pass memo. opts.settled === false asks
    // only for a loaded home (lists up, no settle wait) and never writes
    // homeSince, so a verify read never starts or restarts a running settle.
    function homeHold(opts) {
        var live = !!(opts && opts.live === true);
        var loadedOnly = !!(opts && opts.settled === false);
        try {
            // A reconnect restarts the settle because the lists may refill.
            if (connectionLost()) {
                if (!loadedOnly) seen.homeSince = null;
                return 'connection lost';
            }
            var v = live ? view(LIVE) : view();
            if (!R.isOk(v)) {
                if (!loadedOnly) seen.homeSince = null;
                return v.state === R.NOT_READY ? 'zone loading' : 'zone unreadable';
            }
            var hid = homeId();
            if (v.value.home !== true || typeof hid !== 'number' || hid !== v.value.id) {
                if (!loadedOnly) seen.homeSince = null;
                return NOT_HOME;
            }
            if (loadedOnly) {
                if (seen.homeSince !== null || listsReadable()) return null;
                return 'home still loading';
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

    // The zone view narrowed to the home rule. Away from home is an ok answer
    // (value.home false); a home view that is not ready at the asked level is
    // notReady with the reason, so no caller acts on a half-loaded home. The
    // judgement is read through the zone slot so a stand-in can replace it;
    // without one the home is never ready.
    function homeRead(opts) {
        var o = opts || {};
        var v = view(o.live === true ? LIVE : undefined);
        if (!R.isOk(v) || v.value.home !== true) return v;
        var hh = S.core.zone.homeHold;
        if (typeof hh !== 'function') {
            var m = R.unreadable('home check missing', v.zoneId);
            m.epoch = v.epoch;
            return m;
        }
        var hold;
        try {
            hold = hh({ settled: o.settled !== false, live: o.live === true });
        } catch (e) {
            var u = R.unreadable('home check threw: ' + R.message(e), v.zoneId);
            u.epoch = v.epoch;
            return u;
        }
        if (hold !== null) {
            var n = R.notReady(String(hold), v.zoneId);
            n.epoch = v.epoch;
            return n;
        }
        return v;
    }

    // Why a home-only send may not go out because of the zone, or null when it
    // may. Away is a decision (NOT_HOME); a zone or home that is not ready yet
    // is the UNREADABLE read refusal itself, so a caller retries it later.
    function homeRefusal(opts) {
        var v = homeRead(opts);
        if (!R.isOk(v)) return UNREADABLE;
        if (v.value.home !== true) return NOT_HOME;
        return null;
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
        var g = gi();
        if (!g || typeof g.visitZone !== 'function') {
            S.kernel.warn('zone', 'visit: game.gi.visitZone unavailable');
            return false;
        }
        try { g.visitZone(zoneId); return true; }
        catch (e) { S.kernel.error('zone', 'visit', zoneId, 'threw:', e); return false; }
    }

    function scrollTo(grid) {
        try {
            if (typeof game !== 'undefined' && game && game.zone && typeof game.zone.ScrollToGrid === 'function') {
                game.zone.ScrollToGrid(grid);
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
                if (!f || typeof f.GetGrid !== 'function') continue;
                var g = f.GetGrid();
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
        homePlayer:   homePlayer,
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
        homeRead:     homeRead,
        homeRefusal:  homeRefusal,
        NOT_HOME:     NOT_HOME,
        UNREADABLE:   UNREADABLE
    };

}(Steward));
