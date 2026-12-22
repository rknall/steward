/*
 * Mining build and upgrade sends: one per grid, verified on the grid.
 *
 * A mine placement or upgrade the client accepts is not visible on the grid
 * until the server answers, so a plan that re-derives its work from the
 * grid would send the same build or upgrade again every tick. This file
 * guards each send:
 *
 *   hold     before the host call a 30 min hold for the grid is written
 *            to the hold file; while it stands no second send goes out for
 *            that grid. A send that made no host call gives the hold back.
 *   verify   each send goes through S.core.actions with no retry and
 *            counts only once the mine (or its new level, or its upgrade
 *            in progress) is seen on the grid; that clears the hold.
 *   unseen   a send that was never seen keeps its hold for the full 30 min,
 *            because it may have landed unseen and a second one would be
 *            wasted or doubled; it also counts a miss on the build breaker.
 *   breaker  5 unseen sends in a row open it, which pauses mine building
 *            and upgrading except one probe every 5 min. The breaker is
 *            memory only, so a script reload resets it, like the buff
 *            breaker.
 *   guard    once our mine is verified on a grid, or any building is seen
 *            on a deposit grid, the grid gets a build guard. While it
 *            stands no build is sent there. It never expires: a building
 *            list that is still loading after a zone change reads the grid
 *            empty, and a time limit would let that read place a second
 *            mine. Only the build action lifts it, after a chain of empty
 *            reads on one settled home map.
 *
 * Only positive reads change a hold early: an absent or unreadable building
 * never verifies, never fails and never lifts a hold. After a hold runs out,
 * one new send may go out once the def's precheck reads the grid ready (empty
 * for a build, not upgrading for an upgrade), and that send writes a new hold.
 *
 * The hold file is read back at boot, so a script reload or a client restart
 * keeps every hold that was written before its send. Without a writable
 * folder, or while the file cannot be read, nothing is sent: an unguarded
 * send is what this file exists to prevent.
 *
 * Storage: <steward folder>/mining/holds.json, written whole with
 * S.kernel.files.writeText (temp file, then move). File format (version 3):
 * JSON.stringify of { version, players }, indented, where players maps a
 * home player id (as a string) to that player's { holds, built }. holds maps
 * a key ('build|<grid>' or 'upgrade|<grid>|<level>') to { until, sent, name }
 * (until and sent are wall clock ms, name is the mine's building name) and
 * built maps a grid (as a string) to its guard { name, seen }, seen in wall
 * clock ms. A player with no hold and no guard is left out.
 *
 * The file is split by player because one steward folder serves every
 * profile signed in on this client, and grid numbers of one player's island
 * mean nothing on another's: a guard of player A must never block, and a
 * hold of A must never clear, a grid of player B. The partition is the home
 * player's (S.kernel.home.homePlayerId()), read on every use, so a profile
 * switch without a script reload moves to the new player's partition. While
 * no home player id can be read nothing is sent and every grid is guarded.
 * A send and its verify stay on the partition the send was made for, even
 * when the player changes in between.
 *
 * A version 1 (holds only) or version 2 ({ version, holds, built }) file
 * carries no player. It is kept as read and adopted by the first player
 * whose id can be read, then rewritten as version 3; until then it is not
 * rewritten, so it is not lost while no player id is readable.
 *
 * Load order: under src/modules/mining/ before module.js (name order); the
 * top level only creates the breaker and assigns S.modules.mining.builds;
 * every core is used at call time.
 */

(function (S) {

    if (!S.modules.mining) S.modules.mining = {};

    // A placement or upgrade that was not seen may still land: the server
    // can take minutes to answer under load. 30 min outlasts any answer that
    // still arrives, so a second send never doubles one that did land. The
    // hold is persisted, unlike the buff hold of the same length.
    var HOLD_MS = 1800000;

    var SUBDIR       = 'mining';
    var FILE_NAME    = 'holds.json';
    var FILE_VERSION = 3;

    // A file that could not be read is tried again after this long, so a
    // passing read error neither blocks sends for good nor floods the log.
    var UNREAD_RETRY_MS = 10000;

    // Guard name for a building whose name cannot be read; the guard file
    // keeps only string names.
    var UNNAMED = 'unnamed building';

    // One partition per home player id: { holds, built }, where holds maps
    // key -> { until, sent, name } (ms on api.clock()) and built maps
    // String(grid) -> { name, seen }, the build guards.
    var parts       = {};
    var cur         = null;     // the home player id of the partition in use
    var legacy      = null;     // { version, holds, built } of a v1/v2 file not yet adopted
    var loaded      = false;
    var persist     = true;     // false: no writable folder, nothing is sent
    var unread      = false;    // the last read failed; retried at retryAt
    var retryAt     = 0;
    var warnedNoDir = false;
    var warnedUnread = false;
    var warnedGuardWrite = false;

    var api = {};

    // One line per LOG_REPEAT_MS while another script holds the gate: the plan
    // asks for the same send on every tick.
    var waitNote = S.kernel.log.limited(function () { return S.kernel.TIMEOUTS.LOG_REPEAT_MS; });

    // Wall clock, because holds outlive the session in the file. Tests
    // replace it through S.modules.mining.builds.clock.
    api.clock = function () { return S.kernel.now(); };

    var breaker = S.core.breaker.create({
        category:   'mining',
        label:      'build breaker',
        missText:   'mine builds or upgrades in a row were not seen on their grid',
        pausedText: 'mine building and upgrading is paused',
        resumeText: 'building and upgrading resume',
        clock:      function () { return api.clock(); }
    });

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function isPlainObject(v) {
        return v !== null && typeof v === 'object' && !Array.isArray(v);
    }

    function buildKey(grid) {
        return 'build|' + grid;
    }

    function upgradeKey(grid, lvl) {
        return 'upgrade|' + grid + '|' + lvl;
    }

    function filePath() {
        var d = S.kernel.files.stewardDir(SUBDIR);
        if (!d || !d.dir) return null;
        try {
            return d.dir.resolvePath(FILE_NAME).nativePath;
        } catch (e) {
            S.kernel.warn('mining', 'cannot resolve the build hold path:', e);
            return null;
        }
    }

    // Writes every partition: its unexpired holds and every build guard. A
    // partition with neither is left out. False when nothing could be
    // written, and always while a v1/v2 body waits for its player: the file
    // still holds it, and a write without it would lose it.
    function write() {
        if (legacy) return false;
        var path = filePath();
        if (!path) return false;
        var now = api.clock();
        var players = {};
        var pid, key, p, out, n;
        for (pid in parts) {
            if (!has(parts, pid)) continue;
            p = parts[pid];
            out = {};
            n = 0;
            for (key in p.holds) {
                if (has(p.holds, key) && p.holds[key].until > now) {
                    out[key] = p.holds[key];
                    n++;
                }
            }
            for (key in p.built) {
                if (has(p.built, key)) n++;
            }
            if (n > 0) players[pid] = { holds: out, built: p.built };
        }
        var w;
        try {
            w = S.kernel.files.writeText(path,
                JSON.stringify({ version: FILE_VERSION, players: players }, null, 2));
        } catch (e) {
            S.kernel.warn('mining', 'build hold file not written:', e);
            return false;
        }
        if (!w || !w.ok) {
            S.kernel.warn('mining', 'build hold file not written: ' +
                (w ? (w.message || w.error) : 'no result'));
            return false;
        }
        return true;
    }

    // The holds of one stored body. st.changed is set when an entry was
    // dropped or capped, st.holds counts what was kept.
    function readHolds(src, now, st) {
        var out = {};
        if (!isPlainObject(src)) {
            st.changed = true;
            return out;
        }
        var key, e1, until;
        for (key in src) {
            if (!has(src, key)) continue;
            e1 = src[key];
            if (!isPlainObject(e1) || typeof e1.until !== 'number') {
                st.changed = true;
                continue;
            }
            if (e1.until <= now) {
                S.kernel.log('mining', 'build hold ' + key + ' (' + e1.name + ') expired');
                st.changed = true;
                continue;
            }
            until = e1.until;
            // The clock moved back since the file was written: never hold
            // longer than one full hold from now.
            if (until > now + HOLD_MS) {
                until = now + HOLD_MS;
                st.changed = true;
            }
            out[key] = {
                until: until,
                sent:  typeof e1.sent === 'number' ? e1.sent : now,
                name:  e1.name
            };
            st.holds++;
        }
        return out;
    }

    // The build guards of one stored body, counted in st.guards.
    function readGuards(src, now, st) {
        var out = {};
        if (!isPlainObject(src)) {
            st.changed = true;
            return out;
        }
        var key, e1;
        for (key in src) {
            if (!has(src, key)) continue;
            e1 = src[key];
            if (!isPlainObject(e1) || typeof e1.name !== 'string') {
                st.changed = true;
                continue;
            }
            out[key] = {
                name: e1.name,
                seen: typeof e1.seen === 'number' ? e1.seen : now
            };
            st.guards++;
        }
        return out;
    }

    function resetStore() {
        parts = {};
        cur = null;
        legacy = null;
    }

    // Idempotent. True when the hold store may be used: read, missing, or
    // known to be unavailable (persist false). False while the file could
    // not be read; the read is retried after UNREAD_RETRY_MS.
    function load() {
        if (loaded) return true;
        var now = api.clock();
        if (unread && now < retryAt) return false;

        var path = filePath();
        if (!path) {
            persist = false;
            loaded = true;
            if (!warnedNoDir) {
                warnedNoDir = true;
                S.kernel.warn('mining', 'no writable steward/mining folder: mine builds and upgrades are not sent');
            }
            return true;
        }

        var r;
        try {
            r = S.kernel.files.readText(path);
        } catch (e) {
            r = { ok: false, error: S.FileError.Unreadable, message: String(e) };
        }
        if (!r.ok && r.error === S.FileError.Missing) {
            resetStore();
            loaded = true;
            unread = false;
            warnedUnread = false;
            return true;
        }
        if (!r.ok) {
            unread = true;
            retryAt = now + UNREAD_RETRY_MS;
            if (!warnedUnread) {
                warnedUnread = true;
                S.kernel.warn('mining', 'build hold file not read: ' + r.message +
                    '; mine builds and upgrades wait');
            }
            return false;
        }

        var data = null;
        try {
            data = JSON.parse(r.text);
        } catch (e) {
            data = null;
        }
        resetStore();
        loaded = true;
        unread = false;
        warnedUnread = false;
        var v = isPlainObject(data) ? data.version : null;
        var valid = (v === FILE_VERSION) ? isPlainObject(data.players) :
            ((v === 1 || v === 2) && isPlainObject(data.holds));
        if (!valid) {
            // The next write replaces the file.
            S.kernel.warn('mining', 'build hold file is invalid, starting empty');
            return true;
        }

        var st = { changed: false, holds: 0, guards: 0 };
        var where;
        if (v === FILE_VERSION) {
            var pid, body, n = 0;
            for (pid in data.players) {
                if (!has(data.players, pid)) continue;
                body = data.players[pid];
                if (!isPlainObject(body)) {
                    st.changed = true;
                    continue;
                }
                parts[pid] = { holds: readHolds(body.holds, now, st), built: readGuards(body.built, now, st) };
                n++;
            }
            where = n + ' player(s)';
        } else {
            // A version 1 file has no guards. The body waits for the first
            // readable player, who adopts it; select() writes it then.
            legacy = {
                version: v,
                holds: readHolds(data.holds, now, st),
                built: v === 2 ? readGuards(data.built, now, st) : {}
            };
            where = 'version ' + v + ' file';
        }
        if (st.holds > 0) {
            S.kernel.log('mining', 'read back ' + st.holds + ' build/upgrade hold(s) from ' +
                S.kernel.files.stewardPath(SUBDIR) + '/' + FILE_NAME + ', ' + where);
        }
        if (st.guards > 0) {
            S.kernel.log('mining', 'read back ' + st.guards + ' build guard(s), ' + where);
        }
        if (st.changed && !legacy) write();
        return true;
    }

    // Points the store at the home player's partition. False while the file
    // cannot be read or no home player id can be read: callers then send
    // nothing and guard every grid. The first readable player adopts a
    // pending v1/v2 body.
    function select() {
        if (!load()) return false;
        var pid = S.kernel.home.homePlayerId();
        if (pid === null) return false;
        if (pid === cur && has(parts, pid)) return true;
        var fresh = !has(parts, pid);
        if (fresh) parts[pid] = { holds: {}, built: {} };
        cur = pid;
        if (legacy && fresh) {
            var v = legacy.version;
            parts[pid] = { holds: legacy.holds, built: legacy.built };
            legacy = null;
            S.kernel.log('mining', 'build holds and guards of the version ' + v +
                ' file adopted for player ' + pid);
            write();
        }
        return true;
    }

    // The partition of the home player pid, when one stands; otherwise the
    // current one, or null while there is none. Send callbacks pass the id
    // the send was made for, so a player change in between never touches
    // another player's holds or guards.
    function partFor(pid) {
        if (typeof pid === 'string' && has(parts, pid)) return parts[pid];
        return select() ? parts[cur] : null;
    }

    function heldIn(p, key) {
        if (!has(p.holds, key)) return false;
        var h = p.holds[key];
        if (h.until > api.clock()) return true;
        delete p.holds[key];
        S.kernel.log('mining', 'build hold ' + key + ' (' + h.name + ') expired after 30 min; ' +
            'one new send may go out once the grid reads ready');
        write();
        return false;
    }

    // Whether key may not be sent now. An unread store, or no readable home
    // player, holds everything.
    function held(key) {
        if (!select()) return true;
        return heldIn(parts[cur], key);
    }

    // Writes a fresh hold. False (and no hold in memory) when it could not
    // be written, so no send goes out unguarded.
    function put(p, key, name) {
        if (!loaded || !persist) return false;
        var now = api.clock();
        var prev = has(p.holds, key) ? p.holds[key] : null;
        p.holds[key] = { until: now + HOLD_MS, sent: now, name: name };
        if (!write()) {
            if (prev) p.holds[key] = prev;
            else delete p.holds[key];
            return false;
        }
        return true;
    }

    function drop(p, key) {
        if (!has(p.holds, key)) return false;
        delete p.holds[key];
        write();
        return true;
    }

    // A positive late observation of the effect: the hold for key (expired
    // or not) is cleared and the breaker closes. False when there was none.
    function seen(key, what) {
        if (!select()) return false;
        if (!drop(parts[cur], key)) return false;
        breaker.verify(what);
        S.kernel.log('mining', what + ' seen, build hold cleared');
        return true;
    }

    // Copy of the current player's unexpired holds.
    function entries() {
        var out = {};
        if (!select()) return out;
        var holds = parts[cur].holds;
        var now = api.clock();
        var key;
        for (key in holds) {
            if (!has(holds, key) || !(holds[key].until > now)) continue;
            out[key] = { until: holds[key].until, sent: holds[key].sent, name: holds[key].name };
        }
        return out;
    }

    function markIn(p, grid, name) {
        var g = String(grid);
        if (has(p.built, g) && p.built[g].name === name) return true;
        p.built[g] = { name: name, seen: api.clock() };
        S.kernel.log('mining', 'grid ' + grid + ': build guard set for ' + name);
        if (persist && !write() && !warnedGuardWrite) {
            warnedGuardWrite = true;
            S.kernel.warn('mining', 'build guard file not written; the guard for grid ' + grid +
                ' stands until the script reloads');
        }
        return true;
    }

    // Guards the grid against a build: a building stands there. Called on
    // every plan for every occupied deposit grid, so an unchanged guard
    // writes nothing. A guard that could not be written still counts in
    // memory, because a build onto a standing mine is what it prevents.
    // False only while the store or the home player cannot be read
    // (guarded() then holds every grid anyway, and the next plan sets it
    // again). A name that cannot be read (empty) keeps the name of a
    // standing guard and only names a new guard with the placeholder, which
    // the next readable name replaces.
    function markBuilt(grid, name) {
        if (!select()) return false;
        if (!name && has(parts[cur].built, String(grid))) return true;
        return markIn(parts[cur], grid, name || UNNAMED);
    }

    // Whether no build may go to grid. An unread store, or no readable home
    // player, guards every grid.
    function guarded(grid) {
        if (!select()) return true;
        return has(parts[cur].built, String(grid));
    }

    // The guarded building's name, or null.
    function guardName(grid) {
        if (!select()) return null;
        var g = String(grid);
        return has(parts[cur].built, g) ? parts[cur].built[g].name : null;
    }

    // A lift request names the guard it was confirmed against.
    function isLiftGuard(v) {
        return !!v && typeof v === 'object' && typeof v.name === 'string' &&
            typeof v.why === 'string';
    }

    function liftIn(p, grid, why) {
        var g = String(grid);
        if (!has(p.built, g)) return false;
        var name = p.built[g].name;
        delete p.built[g];
        write();
        S.kernel.log('mining', 'grid ' + grid + ' build guard (' + name + ') lifted: ' + why);
        return true;
    }

    // Removes the guard for grid. False when there was none.
    function lift(grid, why) {
        if (!select()) return false;
        return liftIn(parts[cur], grid, why);
    }

    // Copy of the current player's build guards.
    function builtEntries() {
        var out = {};
        if (!select()) return out;
        var built = parts[cur].built;
        var key;
        for (key in built) {
            if (!has(built, key)) continue;
            out[key] = { name: built[key].name, seen: built[key].seen };
        }
        return out;
    }

    // Whether the build breaker lets one more send out now. Spends the
    // probe while it is open, so callers ask only right before queuing.
    function admit() {
        return breaker.admit(1) > 0;
    }

    // Puts back a guard the send took off when the send did not confirm that
    // anything went out; a guard only blocks, so back is the safe side.
    function restore(p, grid, entry, note) {
        p.built[String(grid)] = entry;
        write();
        S.kernel.log('mining', 'grid ' + grid + ' build guard (' + entry.name + ') restored, ' + note);
    }

    // guardGrid is the grid for a build and null for an upgrade, which goes
    // onto a mine that stands and so is never guarded against. liftGuard is
    // null, or { name, why } when the caller's evidence confirmed the grid
    // empty while it held the guard named name.
    function run(def, key, grid, name, sentLine, okLine, unseenLine, guardGrid, liftGuard) {
        var orig = def.send;
        var label = def.label;
        // The home player the send went out for; the verify works on that
        // partition even after a player change.
        var sentPid = null;
        def.category = 'mining';
        def.retries = 0;

        // The hold goes to the file before the host call, so a reload right
        // after the send still finds it.
        def.send = function (base) {
            load();
            if (!loaded || !persist) {
                S.kernel.debug('mining', 'build hold store unavailable, nothing sent');
                return S.core.actions.NOT_SENT;
            }
            if (!select()) {
                S.kernel.debug('mining', 'home player id unreadable, nothing sent');
                return S.core.actions.NOT_SENT;
            }
            sentPid = cur;
            var p = parts[sentPid];
            if (heldIn(p, key)) {
                S.kernel.log('mining', key + ' is held, nothing sent');
                return S.core.actions.NOT_SENT;
            }
            // The guard comes off only here, after the precheck passed, and
            // only when it is still the one the caller's evidence was read
            // against; a guard set since then refuses the send. It comes back
            // unless the send returns true.
            var g = guardGrid === null ? null : String(guardGrid);
            var lifting = false;
            if (g !== null && has(p.built, g)) {
                if (!liftGuard || p.built[g].name !== liftGuard.name) {
                    S.kernel.log('mining', 'grid ' + guardGrid + ' holds a guarded building, nothing sent');
                    return S.core.actions.NOT_SENT;
                }
                lifting = true;
            }
            if (!put(p, key, name)) {
                S.kernel.warn('mining', 'could not write the build hold for ' + key + ', nothing sent');
                return S.core.actions.NOT_SENT;
            }
            var entry = lifting ? p.built[g] : null;
            if (lifting) liftIn(p, guardGrid, liftGuard.why);
            var res;
            try {
                res = orig(base);
            } catch (e) {
                // Whether anything went out is unknown; a guard only blocks,
                // so putting it back is the safe side.
                if (entry) restore(p, guardGrid, entry, 'send threw');
                throw e;
            }
            if (res === S.core.actions.NOT_SENT) {
                drop(p, key);
                if (entry) restore(p, guardGrid, entry, 'nothing sent');
            } else if (res === true) {
                S.kernel.log('mining', sentLine);
            } else {
                // false can also mean the host call threw after the packet
                // left, so the hold stays as for any failed send.
                if (entry) restore(p, guardGrid, entry, 'send not confirmed');
            }
            return res;
        };

        // While another script that builds runs in this client (autoTSO, or
        // drunkenMiner while busy) nothing is started: no attempt, no hold
        // file entry. True, not false, so the caller does not log a failed
        // start; the next plan asks again once the gate is open. The def
        // stays flagged, so the actions gate still refuses a send that slips
        // in between this check and the host call.
        var by = S.kernel.foreign.heldBy(S.ForeignHold.Building);
        if (by) {
            waitNote('log', 'mining', 'mine builds and upgrades wait: ' + by + ' is running');
            return true;
        }

        function onDone(r) {
            var R = S.ActionResult;
            var p = partFor(sentPid);
            if (r.status === R.Verified && guardGrid !== null && p) markIn(p, guardGrid, name);
            if (r.status === R.Verified && r.sends > 0) {
                if (p) drop(p, key);
                breaker.verify(name + ' grid ' + grid);
                S.kernel.log('mining', okLine);
            } else if (r.status === R.Verified) {
                // Satisfied before any send: the effect is already there.
                if (p) drop(p, key);
                S.kernel.debug('mining', label + ' already done');
            } else if (r.status === R.Failed && r.unseen) {
                breaker.miss();
                S.kernel.warn('mining', unseenLine + ' — holding the grid for 30 min');
            } else if (r.status === R.Failed) {
                // The send itself failed; it may still have gone out, so the
                // hold stays, but only an unseen send counts on the breaker.
                S.kernel.warn('mining', label + ' failed: ' + r.reason + ' — holding the grid for 30 min');
            } else if (r.status === R.Refused) {
                S.kernel.debug('mining', label + ' refused: ' + r.reason);
            }
        }

        return S.core.actions.attempt(def, onDone);
    }

    // liftGuard: null, or { name: <guardName(grid) read when the evidence
    // chain ran>, why: <text for the lift log line> }. With it the send lifts
    // a guard of that name right before the host call; without it a guarded
    // grid refuses the send.
    function build(mineId, grid, depoName, mineName, liftGuard) {
        return run(S.core.construction.place(mineId, grid, mineName),
            buildKey(grid), grid, mineName,
            // "placed" is the wording the log scans look for.
            'placed ' + mineName + ' on grid ' + grid + ' (' + depoName + ')',
            mineName + ' on grid ' + grid + ' seen, build hold cleared',
            mineName + ' on grid ' + grid + ' was not seen after the build',
            grid, isLiftGuard(liftGuard) ? liftGuard : null);
    }

    function upgrade(grid, mineName, nextLvl) {
        return run(S.core.construction.upgrade(grid, mineName, nextLvl),
            upgradeKey(grid, nextLvl), grid, mineName,
            'upgrading ' + mineName + ' on grid ' + grid + ' to level ' + nextLvl,
            mineName + ' on grid ' + grid + ' upgrade to level ' + nextLvl + ' seen, hold cleared',
            mineName + ' on grid ' + grid + ' upgrade to level ' + nextLvl + ' was not seen',
            null, null);
    }

    api.HOLD_MS      = HOLD_MS;
    api.SUBDIR       = SUBDIR;
    api.FILE_NAME    = FILE_NAME;
    api.FILE_VERSION = FILE_VERSION;
    api.breaker      = breaker;
    api.load         = load;
    api.held         = held;
    api.seen         = seen;
    api.entries      = entries;
    api.admit        = admit;
    api.build        = build;
    api.upgrade      = upgrade;
    api.buildKey     = buildKey;
    api.upgradeKey   = upgradeKey;
    api.markBuilt    = markBuilt;
    api.guarded      = guarded;
    api.guardName    = guardName;
    api.lift         = lift;
    api.builtEntries = builtEntries;

    S.modules.mining.builds = api;

}(Steward));
