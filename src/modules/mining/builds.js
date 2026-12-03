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
 * Holds and guards are kept per home player, because one steward folder
 * serves every profile signed in on this client, and grid numbers of one
 * player's island mean nothing on another's: a guard of player A must never
 * block, and a hold of A must never clear, a grid of player B. The player is
 * the home player (S.kernel.home.homePlayerId()), read on every use, so a
 * profile switch without a script reload moves to the new player's holds
 * and guards. While no home player id can be read nothing is sent and every
 * grid is guarded. A send and its verify stay with the player the send was
 * made for, even when the player changes in between.
 *
 * Keys: 'build|home:<player>|<grid>' and 'upgrade<level>|home:<player>|<grid>',
 * so the ledger's targetOf() reads the grid of either.
 *
 * Guard storage: <steward folder>/mining/holds.json through S.core.fileStore.
 * File format (version 3): JSON.stringify of { version, ledgerExport,
 * players }, indented, where players maps a home player id (as a string) to
 * that player's { holds, built }. built maps a grid (as a string) to its
 * guard { name, seen }, seen in wall clock ms. holds is a copy of the
 * player's live mining holds of the ledger in the format an older steward
 * reads ('build|<grid>' or 'upgrade|<grid>|<level>' to { until, sent, name }),
 * rewritten after every ledger write that changed them, so going back to that
 * version keeps every hold. A player with no hold and no guard is left out.
 * This file never reads that copy back: ledgerExport true marks it as ours. A
 * file without the marker was written by the older version; its live holds
 * are moved into the ledger once, each expiring at its old until.
 *
 * A version 1 (holds only) or version 2 ({ version, ledgerExport?, holds,
 * built }) file carries no player. It is kept as read and adopted by the
 * first player whose id can be read, then rewritten as version 3; until then
 * it is not rewritten, so it is not lost while no player id is readable.
 * Ledger holds a version 2 file left with no player in their key
 * ('build|home|<grid>') move to that first player's keys the same way.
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
    var FILE_VERSION = 3;

    var OWNER = 'mining';

    // Guard name for a building whose name cannot be read; the guard file
    // keeps only string names.
    var UNNAMED = 'unnamed building';

    // The key scope of a version 2 hold, which named no player.
    var UNSCOPED = 'home';
    var SCOPE_PREFIX = 'home:';

    var parts     = {};     // player id -> { built }, built: String(grid) -> { name, seen }
    var cur       = null;   // the home player id in use
    var legacy    = null;   // { version, holds, built } of a v1/v2 file not yet adopted
    var pending   = [];     // holds not yet in the ledger, each with its player id
    var importing = false;  // the ledger is taking the pending holds now
    var exportDue = false;  // the ledger changed before the guard file could be written
    var unscopedDone = false; // ledger holds without a player were moved once
    var warnedGuardWrite = false;

    var api = {};

    // One line per LOG_REPEAT_MS while another script holds the gate: the plan
    // asks for the same send on every tick.
    var waitNote = S.kernel.log.limited(function () { return S.kernel.TIMEOUTS.LOG_REPEAT_MS; });

    // The ledger's clock, which holds and guard stamps share. Tests replace
    // it through S.core.ledger.clock.
    api.clock = function () { return S.core.ledger.clock(); };

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function isObj(v) { return S.kernel.is.plainObject(v); }

    function scopeOf(pid) {
        return typeof pid === 'string' ? SCOPE_PREFIX + pid : null;
    }

    // The player id given, or the home player's when it is left out.
    function pidOr(pid) {
        return pid === undefined ? S.kernel.home.homePlayerId() : pid;
    }

    // Null while no player id is known: such a key holds everything.
    function buildKey(grid, pid) {
        return S.core.ledger.key('build', scopeOf(pidOr(pid)), grid);
    }

    function upgradeKey(grid, lvl, pid) {
        return S.core.ledger.key('upgrade' + lvl, scopeOf(pidOr(pid)), grid);
    }

    // The scope part of a ledger key, or null.
    function scopePart(key) {
        if (typeof key !== 'string') return null;
        var p = key.split('|');
        return p.length === 3 ? p[1] : null;
    }

    // The player id of a ledger key, or null for an unscoped or foreign key.
    function playerOf(key) {
        var s = scopePart(key);
        return (s !== null && s.indexOf(SCOPE_PREFIX) === 0) ? s.substring(SCOPE_PREFIX.length) : null;
    }

    // The parts of a key of the older hold file ('build|<grid>',
    // 'upgrade|<grid>|<level>') as { grid, lvl } (lvl null for a build), or
    // null for anything else.
    function oldParts(oldKey) {
        if (typeof oldKey !== 'string') return null;
        var p = oldKey.split('|');
        if (p.length === 2 && p[0] === 'build' && p[1] !== '') return { grid: p[1], lvl: null };
        if (p.length === 3 && p[0] === 'upgrade' && p[1] !== '' && p[2] !== '') {
            return { grid: p[1], lvl: p[2] };
        }
        return null;
    }

    // The ledger key of player pid for a key of the older hold file.
    function fromOld(oldKey, pid) {
        var o = oldParts(oldKey);
        if (o === null) return null;
        return o.lvl === null ? buildKey(o.grid, pid) : upgradeKey(o.grid, o.lvl, pid);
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
        parts = {};
        cur = null;
        legacy = null;
        pending = [];
    }

    // The live holds of one stored body as { oldKey, name, sentAt }, each
    // expiring at its old until; st.changed is set when one was dropped.
    function readHolds(src, now, st) {
        var out = [];
        if (!isObj(src)) {
            st.changed = true;
            return out;
        }
        var key, e1;
        for (key in src) {
            if (!has(src, key)) continue;
            e1 = src[key];
            if (!isObj(e1) || typeof e1.until !== 'number' || oldParts(key) === null) {
                st.changed = true;
                continue;
            }
            if (e1.until <= now) {
                S.kernel.log('mining', 'build hold ' + key + ' (' + e1.name + ') expired');
                st.changed = true;
                continue;
            }
            // The clock moved back since the file was written: never hold
            // longer than one full hold from now.
            var until = e1.until > now + HOLD_MS ? now + HOLD_MS : e1.until;
            out.push({ oldKey: key, name: e1.name, sentAt: until - HOLD_MS });
        }
        return out;
    }

    // The build guards of one stored body, counted in st.guards.
    function readGuards(src, now, st) {
        var out = {};
        if (!isObj(src)) {
            st.changed = true;
            return out;
        }
        var key, e1;
        for (key in src) {
            if (!has(src, key)) continue;
            e1 = src[key];
            if (!isObj(e1) || typeof e1.name !== 'string') {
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

    // Queues the holds of player pid for the ledger.
    function queueHolds(list, pid) {
        for (var i = 0; i < list.length; i++) {
            pending.push({
                key: fromOld(list[i].oldKey, pid), owner: OWNER, name: list[i].name,
                label: list[i].oldKey, sentAt: list[i].sentAt, holdMs: HOLD_MS, pid: pid
            });
        }
    }

    // Reads the guards, and the holds of a file the ledger did not write
    // into pending. A version 1 or 2 file waits in legacy for its player.
    function parseFile(data, now) {
        if (!isObj(data)) return null;
        var v = data.version;
        var valid = (v === FILE_VERSION) ? isObj(data.players) :
            ((v === 1 || v === 2) && isObj(data.holds));
        if (!valid) return null;
        var ours = data.ledgerExport === true;
        var st = { changed: false, guards: 0 };
        var held = 0;
        var where;
        if (v === FILE_VERSION) {
            var pid, body, n = 0;
            for (pid in data.players) {
                if (!has(data.players, pid)) continue;
                body = data.players[pid];
                if (!isObj(body)) {
                    st.changed = true;
                    continue;
                }
                parts[pid] = { built: readGuards(body.built, now, st) };
                if (!ours) {
                    var hs = readHolds(body.holds, now, st);
                    queueHolds(hs, pid);
                    held += hs.length;
                }
                n++;
            }
            where = n + ' player(s)';
        } else {
            // The body waits for the first readable player, who adopts it;
            // select() writes it then. A version 1 file has no guards.
            legacy = {
                version: v,
                holds: ours ? [] : readHolds(data.holds, now, st),
                built: v === 2 ? readGuards(data.built, now, st) : {}
            };
            held = legacy.holds.length;
            where = 'version ' + v + ' file';
        }
        if (held > 0) {
            S.kernel.log('mining', 'read back ' + held + ' build/upgrade hold(s) from ' +
                S.kernel.files.stewardPath(SUBDIR) + '/' + FILE_NAME + ', ' + where);
        }
        if (st.guards > 0) {
            S.kernel.log('mining', 'read back ' + st.guards + ' build guard(s), ' + where);
        }
        return { changed: st.changed && !legacy };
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

    function anyKey(obj) {
        for (var k in obj) {
            if (has(obj, k)) return true;
        }
        return false;
    }

    // The body of player pid in the file being built.
    function bodyOf(players, pid) {
        if (!has(players, pid)) players[pid] = { holds: {}, built: {} };
        return players[pid];
    }

    // Every player's guards and the copy of their live holds. Holds still
    // waiting for the ledger are written too, without the marker, so the
    // next boot moves them again.
    function emitFile() {
        var now = api.clock();
        var players = {};
        var pid, b, i, it, old, until;
        for (pid in parts) {
            if (has(parts, pid) && anyKey(parts[pid].built)) {
                bodyOf(players, pid).built = parts[pid].built;
            }
        }
        var live = liveHolds(now);
        for (i = 0; i < live.length; i++) {
            pid = playerOf(live[i].key);
            old = toOld(live[i].key);
            if (pid === null || old === null) continue;
            bodyOf(players, pid).holds[old] = { until: live[i].until, sent: live[i].sent, name: live[i].name };
        }
        for (i = 0; i < pending.length; i++) {
            it = pending[i];
            until = it.sentAt + it.holdMs;
            if (typeof it.pid !== 'string' || !(until > now)) continue;
            b = bodyOf(players, it.pid);
            if (has(b.holds, it.label) && b.holds[it.label].until >= until) continue;
            b.holds[it.label] = { until: until, sent: it.sentAt, name: it.name };
        }
        var out = { version: FILE_VERSION };
        if (pending.length === 0) out.ledgerExport = true;
        out.players = players;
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

    // Writes the guard file. False, and nothing written, while a version 1
    // or 2 body waits for its player: the file still holds it, and a write
    // without it would lose it.
    function writeFile() {
        if (legacy) return false;
        return guardStore.write();
    }

    // The ledger's write hook: keeps the copy of the holds current. Never
    // reads the guard file from inside a ledger write, and never writes it
    // before it was read, since that would lose its guards.
    function exportHolds() {
        if (importing) return;
        if (!guardStore.loaded() || legacy) {
            exportDue = true;
            return;
        }
        writeFile();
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

    // Moves the pending holds into the ledger, and drops the unscoped ledger
    // holds they replace. The ledger is written first, then the guard file
    // with the marker, so a failure in between leaves the holds in both and
    // the next boot keeps the later expiry. False while the ledger could not
    // take them.
    function importPending() {
        if (pending.length === 0) return true;
        importing = true;
        var ok = false;
        var i;
        try {
            ok = S.core.ledger.adopt(pending);
            if (ok) {
                for (i = 0; i < pending.length; i++) {
                    if (pending[i].from) {
                        S.core.ledger.resolve(pending[i].from, 'mining: moved to player ' + pending[i].pid);
                    }
                }
            }
        } finally {
            importing = false;
        }
        if (!ok) return false;
        var n = pending.length;
        pending = [];
        S.kernel.log('mining', 'moved ' + n + ' build/upgrade hold(s) from ' + guardStore.where() +
            ' to the send ledger');
        writeFile();
        return true;
    }

    // Idempotent. True when holds and guards may be used: both files read,
    // missing, or known to be unavailable, and any older holds of a known
    // player moved into the ledger. The ledger is read first, so its
    // read-back writes are over before the guard file exists here.
    function load() {
        var ledgerOk = S.core.ledger.load();
        if (!guardStore.load()) return false;
        if (exportDue && !legacy) {
            exportDue = false;
            writeFile();
        }
        if (!ledgerOk) return false;
        return importPending();
    }

    // Ledger holds a version 2 file left with no player in their key move to
    // player pid, once per session.
    function moveUnscoped(pid) {
        unscopedDone = true;
        var snap = S.core.ledger.snapshot(OWNER);
        for (var i = 0; i < snap.length; i++) {
            var it = snap[i];
            if (scopePart(it.key) !== UNSCOPED || typeof it.holdMs !== 'number') continue;
            var nk = S.core.ledger.key(it.key.split('|')[0], scopeOf(pid), S.core.ledger.targetOf(it.key));
            if (nk === null) continue;
            pending.push({
                key: nk, owner: OWNER, name: it.name, label: toOld(it.key) || it.key,
                sentAt: it.sentAt, holdMs: it.holdMs, pid: pid, from: it.key
            });
        }
    }

    // Points the store at the home player. False while a file cannot be read
    // or no home player id can be read: callers then send nothing and guard
    // every grid. The first readable player adopts a pending v1/v2 body and
    // any unscoped ledger holds.
    function select() {
        if (!load()) return false;
        var pid = S.kernel.home.homePlayerId();
        if (pid === null) return false;
        if (pid === cur && has(parts, pid)) return true;
        var fresh = !has(parts, pid);
        if (fresh) parts[pid] = { built: {} };
        cur = pid;
        var adopted = false;
        if (legacy && fresh) {
            var v = legacy.version;
            parts[pid] = { built: legacy.built };
            queueHolds(legacy.holds, pid);
            legacy = null;
            adopted = true;
            S.kernel.log('mining', 'build holds and guards of the version ' + v +
                ' file adopted for player ' + pid);
        }
        if (!unscopedDone) moveUnscoped(pid);
        if (pending.length > 0) importPending();
        else if (adopted || exportDue) {
            exportDue = false;
            writeFile();
        }
        return true;
    }

    // The guards of player pid, when known; otherwise the current player's,
    // or null while there is none. Send callbacks pass the id the send was
    // made for, so a player change in between never touches another
    // player's guards.
    function guardsFor(pid) {
        if (typeof pid === 'string' && has(parts, pid)) return parts[pid].built;
        return select() ? parts[cur].built : null;
    }

    // Whether key may not be sent now. An unread store, no readable home
    // player, or a key with no player holds everything.
    function held(key) {
        if (key === null || !select()) return true;
        return S.core.ledger.blocked(key) !== null;
    }

    // A positive late observation of the effect: the hold for key (expired
    // or not) is cleared and the breaker closes. False when there was none.
    function seen(key, what) {
        if (key === null) return false;
        select();
        return S.core.ledger.seen(key, what);
    }

    // Copy of the current player's unexpired holds, by ledger key.
    function entries() {
        var out = {};
        if (!select()) return out;
        var live = liveHolds(api.clock());
        for (var i = 0; i < live.length; i++) {
            if (playerOf(live[i].key) !== cur) continue;
            out[live[i].key] = { until: live[i].until, sent: live[i].sent, name: live[i].name };
        }
        return out;
    }

    function markIn(built, grid, name) {
        var g = String(grid);
        if (has(built, g) && built[g].name === name) return true;
        built[g] = { name: name, seen: api.clock() };
        S.kernel.log('mining', 'grid ' + grid + ': build guard set for ' + name);
        if (guardStore.persist() && !writeFile() && !warnedGuardWrite) {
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
    // False only while a file or the home player cannot be read (guarded()
    // then holds every grid anyway, and the next plan sets it again). A name
    // that cannot be read (empty) keeps the name of a standing guard and only
    // names a new guard with the placeholder, which the next readable name
    // replaces.
    function markBuilt(grid, name) {
        if (!select()) return false;
        if (!name && has(parts[cur].built, String(grid))) return true;
        return markIn(parts[cur].built, grid, name || UNNAMED);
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

    function liftIn(built, grid, why) {
        var g = String(grid);
        if (!has(built, g)) return false;
        var name = built[g].name;
        delete built[g];
        writeFile();
        S.kernel.log('mining', 'grid ' + grid + ' build guard (' + name + ') lifted: ' + why);
        return true;
    }

    // Removes the guard for grid. False when there was none.
    function lift(grid, why) {
        if (!select()) return false;
        return liftIn(parts[cur].built, grid, why);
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
        return S.core.ledger.admit(OWNER);
    }

    // Puts back a guard the send took off when the send did not confirm that
    // anything went out; a guard only blocks, so back is the safe side.
    function restore(built, grid, entry, note) {
        built[String(grid)] = entry;
        writeFile();
        S.kernel.log('mining', 'grid ' + grid + ' build guard (' + entry.name + ') restored, ' + note);
    }

    // pid is the home player the send is made for, and key its ledger key.
    // guardGrid is the grid for a build and null for an upgrade, which goes
    // onto a mine that stands and so is never guarded against. liftGuard is
    // null, or { name, why } when the caller's evidence confirmed the grid
    // empty while it held the guard named name.
    function run(def, pid, key, grid, name, sentLine, okLine, unseenLine, guardGrid, liftGuard) {
        var orig = def.send;
        var label = def.label;

        if (key === null) {
            S.kernel.debug('mining', label + ': home player id unreadable, nothing started');
            return true;
        }

        // The ledger wraps this send: its hold is on disk (ledger.json, then
        // the copy in holds.json) before this runs, and it gives the hold
        // back when this returns NOT_SENT.
        def.send = function (base) {
            if (!load() || !guardStore.usable()) {
                S.kernel.debug('mining', 'build hold store unavailable, nothing sent');
                return S.core.actions.NOT_SENT;
            }
            if (!select() || cur !== pid) {
                S.kernel.debug('mining', 'home player changed or unreadable, nothing sent');
                return S.core.actions.NOT_SENT;
            }
            var built = parts[pid].built;
            // The guard comes off only here, after the precheck passed, and
            // only when it is still the one the caller's evidence was read
            // against; a guard set since then refuses the send. It comes back
            // unless the send returns true.
            var g = guardGrid === null ? null : String(guardGrid);
            var lifting = false;
            if (g !== null && has(built, g)) {
                if (!liftGuard || built[g].name !== liftGuard.name) {
                    S.kernel.log('mining', 'grid ' + guardGrid + ' holds a guarded building, nothing sent');
                    return S.core.actions.NOT_SENT;
                }
                lifting = true;
            }
            var entry = lifting ? built[g] : null;
            if (lifting) liftIn(built, guardGrid, liftGuard.why);
            var res;
            try {
                res = orig.call(def, base);
            } catch (e) {
                // Whether anything went out is unknown; a guard only blocks,
                // so putting it back is the safe side.
                if (entry) restore(built, guardGrid, entry, 'send threw');
                throw e;
            }
            if (res === S.core.actions.NOT_SENT) {
                if (entry) restore(built, guardGrid, entry, 'nothing sent');
            } else if (res === true) {
                S.kernel.log('mining', sentLine);
            } else if (entry) {
                // false can also mean the host call threw after the packet
                // left, so the hold stays as for any failed send.
                restore(built, guardGrid, entry, 'send not confirmed');
            }
            return res;
        };

        // While another script that builds runs in this client (autoTSO, or
        // drunkenMiner while busy) nothing is started: no attempt, no ledger
        // entry. True, not false, so the caller does not log a failed start;
        // the next plan asks again once the gate is open. The def stays
        // flagged, so the actions gate still refuses a send that slips in
        // between this check and the host call.
        var by = S.kernel.foreign.heldBy(S.ForeignHold.Building);
        if (by) {
            waitNote('log', 'mining', 'mine builds and upgrades wait: ' + by + ' is running');
            return true;
        }

        // The ledger has settled the hold and the breaker by now; this adds
        // the guard and mining's own lines.
        function onDone(r) {
            var R = S.ActionResult;
            if (r.status === R.Verified && guardGrid !== null) {
                var built = guardsFor(pid);
                if (built) markIn(built, guardGrid, name);
            }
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
        var pid = S.kernel.home.homePlayerId();
        return run(S.core.construction.place(mineId, grid, mineName),
            pid, buildKey(grid, pid), grid, mineName,
            // "placed" is the wording the log scans look for.
            'placed ' + mineName + ' on grid ' + grid + ' (' + depoName + ')',
            mineName + ' on grid ' + grid + ' seen, build hold cleared',
            mineName + ' on grid ' + grid + ' was not seen after the build',
            grid, isLiftGuard(liftGuard) ? liftGuard : null);
    }

    function upgrade(grid, mineName, nextLvl) {
        var pid = S.kernel.home.homePlayerId();
        return run(S.core.construction.upgrade(grid, mineName, nextLvl),
            pid, upgradeKey(grid, nextLvl, pid), grid, mineName,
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
