/*
 * Zone helpers.
 *
 * Thin wrappers around game.gi for current-zone identity and navigation.
 * Modules consult these instead of reaching into game.gi directly so the
 * abstraction can absorb client API changes in one place.
 *
 * Whether the player is home is decided by the kernel home check
 * (S.kernel.home): the client must show a home island, the signed-in player
 * must be its owner and the viewed zone must be the home zone. Nothing here
 * reads isOnHomzone or compares home ids itself; isHome, homeId, view's home
 * fields, homeHold and homeRefusal all derive from that one check, and
 * NOT_HOME is the kernel's reason text.
 *
 * view() is the readiness-aware read of the viewed zone: a Result that says
 * whether the zone is loading (notReady), cannot be read (unreadable) or is
 * known (ok, { id, home, adventure, homeState, homeWhy }). homeState is the
 * state of the home check and homeWhy its reason (why home is false, or why
 * it could not be read). An unreadable home check leaves the view ok with
 * home false, so a player id the bridge cannot hand over never counts as a
 * map change. Inside a read pass the home check is memoized like the view,
 * and view({ live: true }) re-reads the zone but reuses the pass's home
 * answer; queue handlers run outside a pass and so always read both live.
 * current/id/isHome/isAdventure keep their plain contracts, where a failed
 * read looks like "not home"; a caller that must not act on such a guess
 * reads view() or homeRefusal() instead. homeRefusal(opts) is null when home,
 * UNREADABLE when the zone or the home check cannot be read (try again) and
 * NOT_HOME when the player is readably elsewhere.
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

    // The kernel loads before core, so its reason text is there already.
    var NOT_HOME = S.kernel.home.NOT_HOME;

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
        try { return S.kernel.home.isHome(); } catch (e) { return false; }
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
            // The home check never throws; its unreadable answer is carried
            // in the value so the zone itself stays known.
            var h = S.kernel.home.read();
            var homeOk = R.isOk(h);
            var adventure = isAdventure();
            note(true, zid, obj);
            return R.ok({
                id: zid,
                home: homeOk && h.value.home === true,
                adventure: adventure,
                homeState: h.state,
                homeWhy: homeOk ? h.value.why : h.why
            }, zid);
        } catch (e) {
            note(false);
            throw e;
        }
    }

    R.source('zone.view', { read: readView, scope: 'pass' });

    function view(opts) {
        return R.get('zone.view', undefined, opts);
    }

    // The home player object, or null; the kernel home check owns the read.
    function homePlayer() {
        return S.kernel.home.homePlayer();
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

    // Zone id of the player's home island, or null when it cannot be read.
    function homeId() {
        return S.kernel.home.homeZoneId();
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
            if (v.value.homeState !== R.OK) { seen.homeSince = null; return 'home check unreadable'; }
            if (v.value.home !== true) { seen.homeSince = null; return NOT_HOME; }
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

    // Whether home-only work may go out now: null when home, UNREADABLE when
    // the zone or the home check cannot be read (a retry, not a decision),
    // NOT_HOME when the player is readably elsewhere. opts go to view(), so a
    // caller about to send can ask for a live read.
    function homeRefusal(opts) {
        var v;
        try { v = view(opts); } catch (e) { return UNREADABLE; }
        if (!R.isOk(v) || v.value.homeState !== R.OK) return UNREADABLE;
        if (v.value.home !== true) return NOT_HOME;
        return null;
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

    // Causes already warned about, and the last filter note written, so a
    // per-pass read does not repeat itself in the log.
    var warned = {};
    var lastLandingNote = null;

    function landingFallback(why) {
        if (S.kernel.is.has(warned, why)) return;
        warned[why] = true;
        S.kernel.warn('zone', 'landing fields: own zone unknown (' + why + '), listing all fields');
    }

    // The landing zone id of the player whose map is shown, read the way the
    // client's star placement rule does: the field's mId must equal the
    // mLandingZoneID of the player data found by the current player's id.
    // No try here: the caller's try covers a throwing client call.
    function ownLandingZoneId() {
        var p = viewedPlayer();
        var getId = S.kernel.hostRead.fn(p, 'GetPlayerId');
        if (!getId) return { id: null, why: 'no current player id' };
        var pid = getId.call(p);
        var g = gi();
        var find = S.kernel.hostRead.fn(g, 'FindPlayerFromId');
        if (!find) return { id: null, why: 'no FindPlayerFromId' };
        var pd = find.call(g, pid);
        if (!pd || typeof pd !== 'object') return { id: null, why: 'player not on map' };
        var z = pd.mLandingZoneID;
        if (!S.kernel.is.finite(z)) return { id: null, why: 'landing zone id unreadable' };
        return { id: z, why: null };
    }

    // Grids of the player's own landing zone: the only fields where the client
    // places a general from the star (the field's mId equals the landing zone
    // id of the current player's data). An unreadable vector, or a zone view
    // that is not ok, yields an empty list, so a caller finds no grid: while
    // the zone loads or cannot be read, the street data may still belong to the
    // previous zone. When the own zone cannot be told apart, every field is
    // listed with a one-time warn: an empty list would stall each star line,
    // and the place code still refuses a foreign field.
    function landingGrids() {
        if (!R.isOk(view())) return [];
        try {
            if (typeof game === 'undefined' || !game || !game.zone) return [];
            var sdm = game.zone.mStreetDataMap;
            var vec = S.kernel.hostRead.list(sdm ? sdm.mLandingFields_vector : null);
            if (!vec) return [];
            var grids = [];
            var ids = [];
            var i;
            for (i = 0; i < vec.length; i++) {
                var f = vec[i];
                var getGrid = S.kernel.hostRead.fn(f, 'GetGrid');
                if (!getGrid) continue;
                var g = getGrid.call(f);
                if (typeof g !== 'number' || !(g > 0)) continue;
                var fid = f.mId;
                grids.push(g);
                ids.push(S.kernel.is.finite(fid) ? fid : null);
            }
            if (grids.length === 0) return [];
            var all = [];
            for (i = 0; i < grids.length; i++) {
                if (all.indexOf(grids[i]) < 0) all.push(grids[i]);
            }
            var own = ownLandingZoneId();
            if (own.why) {
                landingFallback(own.why);
                return all;
            }
            for (i = 0; i < ids.length; i++) {
                if (ids[i] === null) {
                    landingFallback('field without zone id');
                    return all;
                }
            }
            var out = [];
            for (i = 0; i < grids.length; i++) {
                if (ids[i] === own.id && out.indexOf(grids[i]) < 0) out.push(grids[i]);
            }
            if (out.length === 0) {
                landingFallback('no field of own zone ' + own.id);
                return all;
            }
            var key = own.id + ':' + grids.length;
            if (key !== lastLandingNote) {
                lastLandingNote = key;
                S.kernel.debug('zone', 'landing fields: own zone ' + own.id + ', ' +
                    out.length + ' of ' + all.length);
            }
            return out;
        } catch (e) {
            S.kernel.warn('zone', 'landingGrids threw:', e);
            return [];
        }
    }

    // Width of the zone's street grid in cells (game.zone.mMapWidth), or null
    // when it cannot be read or the zone view is not ok. A grid number is
    // row * width + col, so no grid maths works without it.
    function mapWidth() {
        if (!R.isOk(view())) return null;
        try {
            if (typeof game === 'undefined' || !game || !game.zone) return null;
            var w = game.zone.mMapWidth;
            if (typeof w === 'number' && w > 0 && Math.floor(w) === w) return w;
        } catch (e) {
            S.kernel.warn('zone', 'mapWidth threw:', e);
        }
        return null;
    }

    // Isometric lattice cell { a, b } of a street grid. The client converts a
    // grid to pixels with every even row shifted half a cell left
    // (ConvertStreetGridToPixelPos), which makes two neighbouring grids differ by
    // one step in a and/or b; the pixel constants only scale and are not needed.
    // null for a width or grid that is not a positive integer.
    function latticeOf(grid, width) {
        if (typeof grid !== 'number' || typeof width !== 'number') return null;
        if (grid < 1 || width < 1 || Math.floor(grid) !== grid || Math.floor(width) !== width) return null;
        var col = grid % width;
        var row = Math.floor(grid / width);
        var e = (row % 2 === 0) ? 1 : 0;
        // Both sums are always odd, so the halves below are exact.
        var A = 2 * col - e + row;
        var B = row - 2 * col + e;
        return { a: (A - 1) / 2, b: (B - 1) / 2 };
    }

    // How many lattice cells around its anchor a garrison's footprint reaches.
    // The client never excludes the moving general's own footprint when it
    // judges a placement, so two anchors within twice this distance refuse each
    // other (code 2), and so does a general whose new anchor is that close to
    // the one he stands on. The client's placement check stays the final judge.
    var GARRISON_REACH = 2;

    // True when two garrisons anchored at g1 and g2 can block each other, false
    // when they are farther apart, null when either cell cannot be read.
    function garrisonsOverlap(g1, g2, width) {
        var c1 = latticeOf(g1, width);
        var c2 = latticeOf(g2, width);
        if (!c1 || !c2) return null;
        return Math.abs(c1.a - c2.a) <= GARRISON_REACH && Math.abs(c1.b - c2.b) <= GARRISON_REACH;
    }

    // Squared distance between two grids on the lattice, used only to rank
    // candidate fields (nearest first). Lattice cells, not pixels: the pixel
    // scale lives in the client and ranking among fields is the same either way.
    // null when either grid cannot be read.
    function latticeDistance(g1, g2, width) {
        var c1 = latticeOf(g1, width);
        var c2 = latticeOf(g2, width);
        if (!c1 || !c2) return null;
        var da = c1.a - c2.a;
        var db = c1.b - c2.b;
        return da * da + db * db;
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
        mapWidth:     mapWidth,
        latticeOf:    latticeOf,
        garrisonsOverlap: garrisonsOverlap,
        latticeDistance: latticeDistance,
        GARRISON_REACH: GARRISON_REACH,
        view:         view,
        epoch:        epoch,
        homeHold:     homeHold,
        isHomeReady:  isHomeReady,
        homeRefusal:  homeRefusal,
        UNREADABLE:   UNREADABLE,
        NOT_HOME:     NOT_HOME
    };

}(Steward));
