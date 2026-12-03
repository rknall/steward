/*
 * Mining build and upgrade sends: one per grid, verified on the grid.
 *
 * A mine placement or upgrade the client accepts is not visible on the grid
 * until the server answers, so a plan that re-derives its work from the
 * grid would send the same build or upgrade again every tick. This file
 * guards each send:
 *
 *   hold     before the host call a 30 min hold for the grid is written
 *            to the send ledger (S.core.ledger, owner 'mining'); while it
 *            stands no second send goes out for that grid. A send that
 *            made no host call gives the hold back.
 *   verify   each send goes through the ledger with no retry and counts
 *            only once the mine (or its new level, or its upgrade in
 *            progress) is seen on the grid; that clears the hold.
 *   unseen   a send that was never seen keeps its hold for the full 30 min,
 *            because it may have landed unseen and a second one would be
 *            wasted or doubled; it also counts a miss on the build breaker.
 *   breaker  5 unseen sends in a row open it, which pauses mine building
 *            and upgrading except one probe every 5 min. It is the ledger's
 *            breaker for owner 'mining', memory only, so a script reload
 *            resets it, like the buff breaker.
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
 * The ledger and the guard file are read back at boot, so a script reload or
 * a client restart keeps every hold and guard written before its send.
 * Without a writable folder, or while either file cannot be read, nothing is
 * sent: an unguarded send is what this file exists to prevent.
 *
 * Keys: 'build|home|<grid>' and 'upgrade<level>|home|<grid>', so the ledger's
 * targetOf() reads the grid of either.
 *
 * Guard storage: <steward folder>/mining/holds.json through S.core.fileStore.
 * File format (version 2): JSON.stringify of { version, ledgerExport, holds,
 * built }, indented. built maps a grid (as a string) to its guard { name,
 * seen }, seen in wall clock ms. holds is a copy of the live mining holds of
 * the ledger in the format an older steward reads ('build|<grid>' or
 * 'upgrade|<grid>|<level>' to { until, sent, name }), rewritten after every
 * ledger write that changed them, so going back to that version keeps every
 * hold. This file never reads that copy back: ledgerExport true marks it as
 * ours. A file without the marker was written by the older version (or before
 * the ledger kept the holds); its live holds are moved into the ledger once,
 * each expiring at its old until. A version 1 file (holds only) is read the
 * same way, with no guards, and rewritten as version 2.
 *
 * Load order: under src/modules/mining/ before module.js (name order); the
 * top level registers the owner 'mining' with the ledger, creates the guard
 * store and assigns S.modules.mining.builds; the ledger, file store and every
 * other core are used at call time.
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
    var FILE_VERSION = 2;

    var OWNER = 'mining';

    var built     = {};     // String(grid) -> { name, seen }, the build guards
    var pending   = [];     // holds read from an older file, not yet in the ledger
    var importing = false;  // the ledger is taking the pending holds now
    var exportDue = false;  // the ledger changed before the guard file was read
    var warnedGuardWrite = false;

    var api = {};

    // The ledger's clock, which holds and guard stamps share. Tests replace
    // it through S.core.ledger.clock.
    api.clock = function () { return S.core.ledger.clock(); };

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function buildKey(grid) {
        return S.core.ledger.key('build', 'home', grid);
    }

    function upgradeKey(grid, lvl) {
        return S.core.ledger.key('upgrade' + lvl, 'home', grid);
    }

    // The ledger key for a key of the older hold file ('build|<grid>',
    // 'upgrade|<grid>|<level>'); null for anything else.
    function fromOld(oldKey) {
        if (typeof oldKey !== 'string') return null;
        var p = oldKey.split('|');
        if (p.length === 2 && p[0] === 'build' && p[1] !== '') return buildKey(p[1]);
        if (p.length === 3 && p[0] === 'upgrade' && p[1] !== '' && p[2] !== '') {
            return upgradeKey(p[1], p[2]);
        }
        return null;
    }

    // The older hold file's key for a ledger key; the inverse of fromOld.
    function toOld(key) {
        var grid = S.core.ledger.targetOf(key);
        if (grid === null) return null;
        var kind = key.split('|')[0];
        if (kind === 'build') return 'build|' + grid;
        if (kind.indexOf('upgrade') === 0 && kind.length > 7) {
            return 'upgrade|' + grid + '|' + kind.substring(7);
        }
        return null;
    }

    function resetFile() {
        built = {};
        pending = [];
    }

    // Reads the guards, and the holds of a file the ledger did not write
    // into pending. A version 1 file has no guards; rewriting it stores the
    // new format.
    function parseFile(data, now) {
        if (!S.kernel.is.plainObject(data) || (data.version !== 1 && data.version !== FILE_VERSION) ||
                !S.kernel.is.plainObject(data.holds)) {
            return null;
        }
        var changed = data.version !== FILE_VERSION;
        var key, e1;

        if (data.ledgerExport !== true) {
            for (key in data.holds) {
                if (!has(data.holds, key)) continue;
                e1 = data.holds[key];
                if (!S.kernel.is.plainObject(e1) || typeof e1.until !== 'number') {
                    changed = true;
                    continue;
                }
                if (e1.until <= now) {
                    S.kernel.log('mining', 'build hold ' + key + ' (' + e1.name + ') expired');
                    changed = true;
                    continue;
                }
                var nk = fromOld(key);
                if (nk === null) {
                    changed = true;
                    continue;
                }
                // The clock moved back since the file was written: never hold
                // longer than one full hold from now.
                var until = e1.until > now + HOLD_MS ? now + HOLD_MS : e1.until;
                pending.push({
                    key: nk, owner: OWNER, name: e1.name, label: key,
                    sentAt: until - HOLD_MS, holdMs: HOLD_MS
                });
            }
        }

        var guards = 0;
        if (data.version === FILE_VERSION) {
            if (!S.kernel.is.plainObject(data.built)) {
                changed = true;
            } else {
                for (key in data.built) {
                    if (!has(data.built, key)) continue;
                    e1 = data.built[key];
                    if (!S.kernel.is.plainObject(e1) || typeof e1.name !== 'string') {
                        changed = true;
                        continue;
                    }
                    built[key] = {
                        name: e1.name,
                        seen: typeof e1.seen === 'number' ? e1.seen : now
                    };
                    guards++;
                }
            }
        }
        if (guards > 0) {
            S.kernel.log('mining', 'read back ' + guards + ' build guard(s)');
        }
        return { changed: changed };
    }

    // The one derivation of a live mining hold, shared by the export and
    // entries(): every ledger item of this owner whose hold runs past now.
    function liveHolds(now) {
        var snap = S.core.ledger.snapshot(OWNER);
        var out = [];
        for (var i = 0; i < snap.length; i++) {
            var it = snap[i];
            if (typeof it.holdMs !== 'number' || !(it.sentAt + it.holdMs > now)) continue;
            out.push({ key: it.key, until: it.sentAt + it.holdMs, sent: it.sentAt, name: it.name });
        }
        return out;
    }

    // The guards and the copy of the live mining holds. Holds still waiting
    // for the ledger are written too, without the marker, so the next boot
    // moves them again.
    function emitFile() {
        var now = api.clock();
        var holds = {};
        var live = liveHolds(now);
        var i, it, old, until;
        for (i = 0; i < live.length; i++) {
            old = toOld(live[i].key);
            if (old === null) continue;
            holds[old] = { until: live[i].until, sent: live[i].sent, name: live[i].name };
        }
        for (i = 0; i < pending.length; i++) {
            it = pending[i];
            until = it.sentAt + it.holdMs;
            if (!(until > now) || (has(holds, it.label) && holds[it.label].until >= until)) continue;
            holds[it.label] = { until: until, sent: it.sentAt, name: it.name };
        }
        var out = { version: FILE_VERSION };
        if (pending.length === 0) out.ledgerExport = true;
        out.holds = holds;
        out.built = built;
        return out;
    }

    var guardStore = S.core.fileStore.create({
        subdir:    SUBDIR,
        file:      FILE_NAME,
        category:  'mining',
        what:      'build hold file',
        noDirText: 'no writable steward/mining folder: mine builds and upgrades are not sent',
        waitText:  'mine builds and upgrades wait',
        clock:     function () { return api.clock(); },
        reset:     resetFile,
        parse:     parseFile,
        emit:      emitFile
    });

    // The ledger's write hook: keeps the copy of the holds current. Never
    // reads the guard file from inside a ledger write, and never writes it
    // before it was read, since that would lose its guards.
    function exportHolds() {
        if (importing) return;
        if (!guardStore.loaded()) {
            exportDue = true;
            return;
        }
        guardStore.write();
    }

    S.core.ledger.register(OWNER, {
        category: 'mining',
        holdText: 'build hold',
        ownLines: true,
        onWrite:  exportHolds,
        breaker:  {
            label:      'build breaker',
            missText:   'mine builds or upgrades in a row were not seen on their grid',
            pausedText: 'mine building and upgrading is paused',
            resumeText: 'building and upgrading resume'
        }
    });

    // Moves the holds of an older file into the ledger. The ledger is
    // written first, then the guard file with the marker, so a failure in
    // between leaves the holds in both and the next boot keeps the later
    // expiry. False while the ledger could not take them.
    function importPending() {
        if (pending.length === 0) return true;
        importing = true;
        var ok = false;
        try {
            ok = S.core.ledger.adopt(pending);
        } finally {
            importing = false;
        }
        if (!ok) return false;
        var n = pending.length;
        pending = [];
        S.kernel.log('mining', 'moved ' + n + ' build/upgrade hold(s) from ' + guardStore.where() +
            ' to the send ledger');
        guardStore.write();
        return true;
    }

    // Idempotent. True when holds and guards may be used: both files read,
    // missing, or known to be unavailable, and any older holds moved into
    // the ledger. The ledger is read first, so its read-back writes are over
    // before the guard file exists here.
    function load() {
        var ledgerOk = S.core.ledger.load();
        if (!guardStore.load()) return false;
        if (exportDue) {
            exportDue = false;
            guardStore.write();
        }
        if (!ledgerOk) return false;
        return importPending();
    }

    // Whether key may not be sent now. An unread store holds everything.
    function held(key) {
        if (!load()) return true;
        return S.core.ledger.blocked(key) !== null;
    }

    // A positive late observation of the effect: the hold for key (expired
    // or not) is cleared and the breaker closes. False when there was none.
    function seen(key, what) {
        load();
        return S.core.ledger.seen(key, what);
    }

    // Copy of the unexpired holds, by ledger key.
    function entries() {
        load();
        var live = liveHolds(api.clock());
        var out = {};
        for (var i = 0; i < live.length; i++) {
            out[live[i].key] = { until: live[i].until, sent: live[i].sent, name: live[i].name };
        }
        return out;
    }

    // Guards the grid against a build: a building stands there. Called on
    // every plan for every occupied deposit grid, so an unchanged guard
    // writes nothing. A guard that could not be written still counts in
    // memory, because a build onto a standing mine is what it prevents.
    // False only while the guard file cannot be read (guarded() then holds
    // every grid anyway, and the next plan sets it again).
    function markBuilt(grid, name) {
        if (!guardStore.load()) return false;
        var g = String(grid);
        if (has(built, g) && built[g].name === name) return true;
        built[g] = { name: name, seen: api.clock() };
        S.kernel.log('mining', 'grid ' + grid + ': build guard set for ' + name);
        if (guardStore.persist() && !guardStore.write() && !warnedGuardWrite) {
            warnedGuardWrite = true;
            S.kernel.warn('mining', 'build guard file not written; the guard for grid ' + grid +
                ' stands until the script reloads');
        }
        return true;
    }

    // Whether no build may go to grid. An unread guard file guards every grid.
    function guarded(grid) {
        if (!guardStore.load()) return true;
        return has(built, String(grid));
    }

    // The guarded building's name, or null.
    function guardName(grid) {
        var g = String(grid);
        return has(built, g) ? built[g].name : null;
    }

    // A lift request names the guard it was confirmed against.
    function isLiftGuard(v) {
        return !!v && typeof v === 'object' && typeof v.name === 'string' &&
            typeof v.why === 'string';
    }

    // Removes the guard for grid. False when there was none.
    function lift(grid, why) {
        var g = String(grid);
        if (!has(built, g)) return false;
        var name = built[g].name;
        delete built[g];
        guardStore.write();
        S.kernel.log('mining', 'grid ' + grid + ' build guard (' + name + ') lifted: ' + why);
        return true;
    }

    // Copy of the build guards.
    function builtEntries() {
        var out = {};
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
        return S.core.ledger.admit(OWNER);
    }

    // Puts back a guard the send took off when the send did not confirm that
    // anything went out; a guard only blocks, so back is the safe side.
    function restore(grid, entry, note) {
        built[String(grid)] = entry;
        guardStore.write();
        S.kernel.log('mining', 'grid ' + grid + ' build guard (' + entry.name + ') restored, ' + note);
    }

    // guardGrid is the grid for a build and null for an upgrade, which goes
    // onto a mine that stands and so is never guarded against. liftGuard is
    // null, or { name, why } when the caller's evidence confirmed the grid
    // empty while it held the guard named name.
    function run(def, key, grid, name, sentLine, okLine, unseenLine, guardGrid, liftGuard) {
        var orig = def.send;
        var label = def.label;

        // The ledger wraps this send: its hold is on disk (ledger.json, then
        // the copy in holds.json) before this runs, and it gives the hold
        // back when this returns NOT_SENT.
        def.send = function (base) {
            if (!load() || !guardStore.usable()) {
                S.kernel.debug('mining', 'build hold store unavailable, nothing sent');
                return S.core.actions.NOT_SENT;
            }
            // The guard comes off only here, after the precheck passed, and
            // only when it is still the one the caller's evidence was read
            // against; a guard set since then refuses the send. It comes back
            // unless the send returns true.
            var lifting = false;
            if (guardGrid !== null && guarded(guardGrid)) {
                if (!liftGuard || guardName(guardGrid) !== liftGuard.name) {
                    S.kernel.log('mining', 'grid ' + guardGrid + ' holds a guarded building, nothing sent');
                    return S.core.actions.NOT_SENT;
                }
                lifting = true;
            }
            var entry = lifting ? built[String(guardGrid)] : null;
            if (lifting) lift(guardGrid, liftGuard.why);
            var res;
            try {
                res = orig.call(def, base);
            } catch (e) {
                // Whether anything went out is unknown; a guard only blocks,
                // so putting it back is the safe side.
                if (entry) restore(guardGrid, entry, 'send threw');
                throw e;
            }
            if (res === S.core.actions.NOT_SENT) {
                if (entry) restore(guardGrid, entry, 'nothing sent');
            } else if (res === true) {
                S.kernel.log('mining', sentLine);
            } else if (entry) {
                // false can also mean the host call threw after the packet
                // left, so the hold stays as for any failed send.
                restore(guardGrid, entry, 'send not confirmed');
            }
            return res;
        };

        // The ledger has settled the hold and the breaker by now; this adds
        // the guard and mining's own lines.
        function onDone(r) {
            var R = S.ActionResult;
            if (r.status === R.Verified && guardGrid !== null) markBuilt(guardGrid, name);
            if (r.status === R.Verified && r.sends > 0) {
                S.kernel.log('mining', okLine);
            } else if (r.status === R.Failed && r.unseen) {
                S.kernel.warn('mining', unseenLine + ' — holding the grid for 30 min');
            } else if (r.status === R.Failed) {
                // The send itself failed; it may still have gone out, so the
                // hold stays, but only an unseen send counts on the breaker.
                S.kernel.warn('mining', label + ' failed: ' + r.reason + ' — holding the grid for 30 min');
            } else if (r.status === R.Refused) {
                S.kernel.debug('mining', label + ' refused: ' + r.reason);
            }
        }

        return S.core.ledger.attempt(def, {
            key: key, owner: OWNER, name: name, holdMs: HOLD_MS,
            verifyText: name + ' grid ' + grid
        }, onDone);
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
    api.breaker      = S.core.ledger.breaker(OWNER);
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
