/*
 * Mining module.
 *
 * Manages the mine and mason lifecycle on the home zone, one phase per
 * step for every enabled deposit type, in this order:
 *
 *   build    places a mine on every deposit grid that has no building,
 *            subject to build-queue slots, building licenses and
 *            per-mine affordability. The confirmed empty grids of all
 *            enabled types are queued together, shortest host build time
 *            first (ties: deposit type order, then deposit list order; a
 *            build time that cannot be read sorts last), and every build
 *            of a pass goes out before any upgrade.
 *   upgrade  raises mines below the configured target level. Special
 *            mines (industrial, arctic, event) are never upgraded, nor is
 *            a mine whose production is switched off, by the pause phase
 *            or by hand. An upgrade the game refuses for missing
 *            resources waits and is logged once per mine, again only when
 *            its reason changes.
 *
 *            Each build and upgrade of a grid goes out once, through
 *            S.core.construction and S.core.actions with no retry. A grid
 *            whose send was not seen stays held for 30 min in
 *            steward/mining/holds.json; the hold is written before the
 *            send, so a script reload keeps it. 5 unseen sends in a row
 *            open the build breaker (memory only), which pauses build and
 *            upgrade except one probe every 5 min. See builds.js.
 *            A grid is empty only when S.core.buildings.occupantRead says
 *            so; a null byGrid proves nothing. Once our mine is verified
 *            on a grid, or any building is seen on a deposit grid, a build
 *            guard is written to the same file and never expires. An
 *            empty grid is built only after its vacancy evidence confirms
 *            (vacancy.js): two empty reads on two ticks, or, for a guarded
 *            grid, sustained empty reads on a settled home map, which also
 *            lifts the guard right before the send. A queued build carries
 *            the zone epoch it was planned in and is skipped once the map
 *            changed. A queued upgrade or buff carries the home stamp
 *            (player and home island) and is skipped once either changed.
 *            Build and upgrade wait, without spending a slot or the
 *            breaker probe, while the home map, build queue, building
 *            list, deposit list or a mine's level, upgrade state,
 *            production state or permission cannot be read.
 *   pause    stops producing mines whose deposit fell below the global
 *            pause threshold, verified through S.core.production.setActive
 *            so the pause counts only once the mine reads paused.
 *            Special mines are paused too; pauseSpecialOnly limits the
 *            pause to them. Endless mines, which take no ore from their
 *            deposit, are never paused. A pause needs low reads on
 *            separate ticks over two minutes (the lowDeposit chain in
 *            vacancy.js), a deposit snapshot whose name, grid and max
 *            agree, and a mine whose grid and deposit link name that
 *            grid. An amount or production state that cannot be read
 *            never pauses; the queued pause judges the grid again with
 *            the same rule before it sends. A confirmed pause waits while
 *            another script that switches production (drunkenMiner while
 *            busy) runs in this client, unless Settings allows it.
 *   buff     applies the configured production buff (deposits.<Type>.buff)
 *            to every mine or mason that is producing, unbuffed and not
 *            upgrading, through S.core.buffs and S.core.actions, so each
 *            apply is verified on the building itself. Special mines on
 *            the type's deposits are buffed like the regular mine. A
 *            building whose name the type does not accept is skipped
 *            with one warning per grid naming where it was found.
 *   refill   still a stub.
 *
 * The buff phase owns its own engine from the shared S.core.buffing:
 * applies that are sent but never seen on their building open its
 * breaker, which pauses mine and mason buffing only (geologists and
 * explorers keep the specialist send guard, production buildings their
 * own engine). A building whose apply was not seen is also held for a
 * while, because the buff may have landed unseen and a second one would
 * be wasted. Breaker and holds are memory only, so a script reload
 * resets both.
 * Buff values stored before the buff phase existed are cleared once at
 * boot (the `buffVersion` marker), and the buff phase runs only once
 * that marker is stored.
 *
 * The geologists module covers deposit-search dispatch. This module
 * runs independently on the same tick: geos find deposits → next tick,
 * mining sees them on map → queues build. No coupling beyond shared
 * S.core.deposits.types().
 *
 * Honours the kernel's busy contract: once plan() has enqueued one
 * action per available slot the module is "busy" until the queue
 * drains. No second plan() call piles work on top.
 */

(function (S) {

    if (!S.modules.mining) S.modules.mining = {};

    // Each buff apply holds the shared queue for up to its verify window,
    // and the busy contract re-plans only once the queue drains, so a
    // pass sends only a few and the next pass picks up the rest.
    var BUFFS_PER_PLAN = 2;

    // One line per LOG_REPEAT_MS while another script holds the pauses: the
    // plan confirms the same pause on every pass.
    var pauseWait = S.kernel.log.limited(function () { return S.kernel.TIMEOUTS.LOG_REPEAT_MS; });

    // A building found without a readable grid cannot be buffed; it is
    // noted at debug once per window and never warned, because it repeats
    // on every pass while the host cannot read it.
    var unreadNote = S.kernel.log.limited(function () { return S.kernel.TIMEOUTS.LOG_REPEAT_MS; });

    var buffEngine = S.core.buffing.create({
        category:   'mining',
        label:      'buff breaker',
        missText:   'buff applies in a row were not seen on their building',
        pausedText: 'mine and mason buffing is paused',
        resumeText: 'buffing resumes'
    });

    // Deposit rows merge per field: a stored row missing fields (an
    // older build, a hand-edited file) still reads whole, the gaps filled
    // from its default row. Types without a default row stay as stored.
    function mergeSettings() {
        return S.kernel.settings.merged('mining',
            S.modules.mining.defaultSettings, { rows: { deposits: 'fields' } });
    }

    // Every reader, this file included, goes through the export, so the
    // dashboard, diagnostics and the tests all see one merge.
    function readSettings() {
        return S.modules.mining.readSettings();
    }

    // The pause threshold from settings, or the default when it is not a
    // number. Planning and the queued pause both judge against this.
    function pauseThresholdOf(settings) {
        return (typeof settings.pauseThreshold === 'number')
            ? settings.pauseThreshold : S.modules.mining.defaultSettings.pauseThreshold;
    }

    // Reads the raw store, not readSettings(): the merge would fill in the
    // default marker and hide that the stored values predate the buff UI.
    function buffSettingsCurrent() {
        try {
            var raw = S.kernel.settings.read('mining');
            var defaults = S.modules.mining.defaultSettings || {};
            return !!(raw && typeof raw === 'object' &&
                      raw.buffVersion === defaults.buffVersion);
        } catch (e) {
            return false;
        }
    }

    // Before the buff phase, deposits.<Type>.buff was a placeholder that
    // nothing read, so stored values are stale names the user never picked
    // for buffing. Clear them once and store the marker; every other field
    // stays as stored. A failed write leaves the marker missing, which keeps
    // the buff phase off and retries the clear on the next boot.
    function migrateBuffSettings() {
        try {
            var raw = S.kernel.settings.read('mining');
            if (!raw || buffSettingsCurrent()) return;
            var next = {};
            var key;
            for (key in raw) next[key] = raw[key];
            var deps = {};
            var rawDeps = raw.deposits || {};
            var cleared = [];
            for (key in rawDeps) {
                var entry = rawDeps[key];
                if (entry && typeof entry === 'object' &&
                    typeof entry.buff === 'string' && entry.buff !== '') {
                    var copy = {};
                    for (var f in entry) copy[f] = entry[f];
                    copy.buff = '';
                    deps[key] = copy;
                    cleared.push(key + '=' + entry.buff);
                } else {
                    deps[key] = entry;
                }
            }
            next.deposits = deps;
            next.buffVersion = S.modules.mining.defaultSettings.buffVersion;
            var ok = S.kernel.settings.write('mining', next);
            if (ok && cleared.length) {
                S.kernel.log('mining', 'buff settings reset once: cleared',
                             cleared.join(', '), '— pick buffs in the Mining tab');
            } else if (ok) {
                S.kernel.log('mining', 'buff settings marked current, nothing to clear');
            } else {
                S.kernel.warn('mining', 'buff settings reset could not be written;' +
                              ' buffing stays off until it is');
            }
        } catch (e) {
            S.kernel.error('mining', 'buff settings reset threw:', e);
        }
    }

    // Grids whose "guard kept" line was already logged this boot: without
    // the zone helpers that state lasts until they land, so once is enough.
    var noLiftLogged = {};

    // Grids whose "special mine - not upgraded" line was already logged this
    // boot: the mine stays special, so repeating it every pass adds nothing.
    var specialUpgradeLogged = {};

    // Why a mine whose production is off is not upgraded, in the plan and in
    // the queued upgrade alike.
    var PAUSED_REASON = 'production is paused';

    // A pass that does not run breaks every vacancy and low-deposit chain,
    // as a failed readiness check does: their sightings must be
    // consecutive evidence.
    function resetChains() {
        if (S.modules.mining.vacancy) S.modules.mining.vacancy.resetAll();
        if (S.modules.mining.lowDeposit) S.modules.mining.lowDeposit.resetAll();
    }

    function isReady(ctx) {
        var s = readSettings();
        if (!s || !s.enabled || !ctx.zone || !ctx.zone.isHome) {
            resetChains();
            return false;
        }
        return true;
    }

    // The grids another script in this client is working on, as claims
    // { <grid>: true }. drunkenMiner sends no buffs, but a mine it is about
    // to stop or upgrade would waste a buff, so those grids start the pass
    // claimed and no phase touches them. Only the grids are skipped, not
    // the buff phase: drunkenMiner can stay busy for hours. Empty while
    // Settings lets steward run alongside it, and on a failed read.
    function foreignClaims() {
        var claims = {};
        try {
            var grids = S.kernel.foreign.busyGrids();
            for (var i = 0; i < grids.length; i++) claims[grids[i]] = true;
        } catch (e) {
            return {};
        }
        return claims;
    }

    function readPlanContext(tick) {
        var s = readSettings();
        var cap = S.core.construction.capacity();
        var slotsRemaining = 0;
        var licensesRemaining = 0;
        if (S.kernel.read.isOk(cap)) {
            slotsRemaining    = cap.value.slotsTotal - cap.value.slotsUsed;
            licensesRemaining = cap.value.licMax - cap.value.licUsed;
        }
        return {
            slotsRemaining:    slotsRemaining,
            licensesRemaining: licensesRemaining,
            capacity:           cap,    // build queue Result, waited on by buildReady
            tick:               tick,   // scheduler tick: a vacancy sighting counts once per tick
            ready:              null,   // buildReady answer, worked out once per pass
            depos:              {},     // deposit type -> on-map list, null while unreadable
            queued:             0,
            assigned:           foreignClaims(),
            buffs:              0,      // buff applies queued this pass
            buffStock:          {},     // buff name -> stock left this pass
            buffsCurrent:       buffSettingsCurrent(),
            buildStop:          false,  // build breaker open, no probe left this pass
            buildCandidates:    [],     // confirmed empty grids, queued by queueBuilds in build-time order
            actionDelay:       (typeof s.actionDelay === 'number')
                ? s.actionDelay : S.modules.mining.defaultSettings.actionDelay
        };
    }

    function canAffordMine(mineName) {
        if (!mineName) return false;
        try {
            var res = game.zone.GetResources(game.player);
            return !!(res && S.kernel.hostRead.call(res, 'CanPlayerAffordBuilding', [mineName], false));
        } catch (e) {
            S.kernel.warn('mining', 'canAffordMine threw for', mineName, ':', e);
            return false;
        }
    }

    // True only on a good read. A read that may still settle wakes mining
    // after the retry delay, and one that stays bad warns once per window
    // instead of on every pass.
    function awaited(key, r, what) {
        var w = S.kernel.read.wait('mining', key, r);
        if (w === 'go') return true;
        if (w === 'expired') {
            S.kernel.warn('mining', what + ' still not readable:', r && r.why);
        }
        return false;
    }

    // Gates the build and upgrade pass: a loaded home map, the build queue
    // read, and a building list read completely and non-empty. It only gates
    // the pass; the proof that a grid is empty is occupantRead plus confirmed
    // vacancy evidence. Worked out once per pass, before any slot, licence or
    // breaker probe is spent. A failed pass breaks every vacancy chain,
    // because their sightings must be consecutive evidence.
    function buildReady(ctx) {
        if (ctx.ready !== null) return ctx.ready;
        ctx.ready = false;
        if (!buildReadyChecks(ctx)) {
            S.modules.mining.vacancy.resetAll();
            return false;
        }
        ctx.ready = true;
        return true;
    }

    function buildReadyChecks(ctx) {
        var home = S.core.construction.homeRead();
        if (!awaited('zone', home, 'home map')) return false;
        if (home.value.home !== true) return false;                         // a real answer: away from home
        if (!awaited('capacity', ctx.capacity, 'build queue')) return false;
        var lr = S.core.buildings.nonEmptyListRead();
        if (!awaited('buildings', lr, 'building list')) return false;
        return true;
    }

    // Read once per type per pass, a failed read included, so build and
    // upgrade do not count two tries of the same wait in one pass.
    function depositsOf(info, ctx) {
        if (Object.prototype.hasOwnProperty.call(ctx.depos, info.name)) {
            return ctx.depos[info.name];
        }
        var r = S.core.deposits.byTypeRead(info.name);
        var list = awaited('deposits.' + info.name, r, info.name + ' deposits') ? r.value : null;
        ctx.depos[info.name] = list;
        return list;
    }

    // Phase functions; tryRefill is still a stub. Tests inject stubs via
    // S.modules.mining._phases — see tests/modules/mining.test.js.
    //
    // tryBuild guards before it builds. Every pass where buildReady passed
    // walks the deposit grids of every mine type while Mining is on (a type
    // that is off only guards, see guardOnly), whatever cfg.build, the
    // breaker, the slots or the licences say, and guards every grid it
    // reads occupied. A mine seen only while those were closed (a full
    // build queue is common) would otherwise stay unguarded, and a
    // half-loaded list after a return could rebuild it on two empty reads.
    // Build switch, breaker, slots and licences only decide which grids
    // become candidates. tryBuild only collects the confirmed grids;
    // queueBuilds decides, across all types, which of them are queued.
    function tryBuild(info, cfg, ctx) {
        if (!info.mineId || !info.mineName) return;
        if (!buildReady(ctx)) return;
        var builds = S.modules.mining.builds;
        var vacancy = S.modules.mining.vacancy;

        var onMapDepos = depositsOf(info, ctx);
        if (!onMapDepos) return;

        for (var i = 0; i < onMapDepos.length; i++) {
            var depo = onMapDepos[i];
            if (!depo) continue;

            var grid = S.core.deposits.grid(depo);
            if (!grid) continue;
            if (ctx.assigned[grid]) continue;

            var key = builds.buildKey(grid);
            if (!guardRead(info, grid)) continue;
            if (!buildOpen(cfg, ctx)) continue;
            // A build sent earlier may still land unseen.
            if (builds.held(key)) continue;

            var guarded = builds.guarded(grid);
            var v = vacancy.sight(grid, ctx.tick, guarded);
            if (v.started && guarded) {
                if (S.kernel.read.epoch() === null) {
                    if (!noLiftLogged[grid]) {
                        noLiftLogged[grid] = true;
                        S.kernel.log('mining', 'grid ' + grid + ' reads empty but held a ' +
                                     builds.guardName(grid) +
                                     '; guard kept until the zone helpers can tell a fresh map');
                    }
                } else {
                    S.kernel.log('mining', 'grid ' + grid + ' (' + builds.guardName(grid) +
                                 ' stood here) reads empty; no build before ' +
                                 S.kernel.text.minText(vacancy.BUILT_CONFIRM_MS) +
                                 ' of consistent reads on this map');
                }
            } else if (v.started) {
                S.kernel.debug('mining', 'grid ' + grid + ' reads empty; ' + info.mineName +
                               ' goes out once a later tick reads it empty too');
            }
            if (!v.confirmed) continue;

            ctx.buildCandidates.push({ info: info, grid: grid, guarded: guarded, pos: i });
        }
    }

    // A readable host build time sorts before an unreadable one, the
    // shorter first; ties go by deposit type order, then by the grid's
    // place in its deposit list. That pair is unique, so the order never
    // depends on whether the client's sort is stable.
    function byBuildTime(a, b) {
        if (a.time !== null && b.time === null) return -1;
        if (a.time === null && b.time !== null) return 1;
        if (a.time !== null && a.time !== b.time) return a.time - b.time;
        if (a.info.index !== b.info.index) return a.info.index - b.info.index;
        return a.pos - b.pos;
    }

    // Queues the confirmed grids of every type, quickest mine first, so a
    // slow mine does not take a scarce build slot while quick ones wait.
    // The build time is the host's own figure per mine type, read once per
    // type; one that cannot be read only sorts last and never blocks a
    // build. A grid left unqueued keeps its vacancy evidence and is judged
    // again on the next pass.
    function queueBuilds(ctx) {
        var list = ctx.buildCandidates;
        if (!list || list.length === 0) return;
        var builds = S.modules.mining.builds;
        var vacancy = S.modules.mining.vacancy;

        var times = {};
        for (var i = 0; i < list.length; i++) {
            var name = list[i].info.mineName;
            if (!Object.prototype.hasOwnProperty.call(times, name)) {
                times[name] = S.core.construction.buildDuration(name);
            }
            list[i].time = times[name];
        }
        list.sort(byBuildTime);

        var order = [];
        for (var j = 0; j < list.length; j++) {
            if (ctx.buildStop || ctx.slotsRemaining <= 0 || ctx.licensesRemaining <= 0) break;
            var c = list[j];
            var info = c.info;
            var grid = c.grid;
            if (!canAffordMine(info.mineName)) continue;
            if (!builds.admit()) {
                ctx.buildStop = true;           // every grid was guarded in the walk
                break;
            }

            ctx.assigned[grid] = true;
            ctx.slotsRemaining--;
            ctx.licensesRemaining--;
            ctx.queued++;

            var delay = (ctx.queued === 1) ? 0 : ctx.actionDelay;
            // The last entry names the guard this grid held when its
            // evidence confirmed (null when unguarded): the send may lift
            // that guard and no other.
            S.kernel.queue.add('mining.buildMine',
                [info.mineId, grid, info.name, info.mineName, S.kernel.read.epoch(),
                 c.guarded ? builds.guardName(grid) : null],
                delay);
            vacancy.reset(grid);
            // The raw host value: its unit is not yet confirmed, so it is
            // shown unconverted for comparison with the client's own queue.
            order.push(info.mineName + ' grid ' + grid + ' (' +
                       (c.time === null ? 'build time unknown' : 'build time ' + c.time) + ')');
        }
        if (order.length > 0) {
            S.kernel.log('mining', 'build order (shortest build time first): ' + order.join(', '));
        }
    }

    // A building (any building, including a depleted shell) on a deposit
    // grid means the deposit is covered, and guards the grid so a later
    // empty read alone never rebuilds it; this runs on every grid, before
    // any build gate. Our own mine seen there also clears the grid's build
    // hold. An empty grid is built only once its vacancy evidence confirms;
    // an unreadable or disagreeing read breaks that evidence. A depleted
    // shell resolves the same way: the shell goes, the grid reads empty
    // long enough, and the send lifts the guard. True only when the grid
    // reads empty.
    function guardRead(info, grid) {
        var builds = S.modules.mining.builds;
        var vacancy = S.modules.mining.vacancy;
        var occ = S.core.buildings.occupantRead(grid);
        if (!S.kernel.read.isOk(occ)) {
            vacancy.reset(grid);
            return false;
        }
        if (occ.value) {
            vacancy.reset(grid);
            var occName = S.core.buildings.name(occ.value);
            if (occName === info.mineName) {
                builds.seen(builds.buildKey(grid), info.mineName + ' grid ' + grid);
            }
            // A building without a readable name still guards the grid.
            builds.markBuilt(grid, occName);
            return false;
        }
        return true;
    }

    // A type that is off still guards the mines on its deposits, so turning
    // it on after a return with a half-loaded list cannot rebuild one. It
    // gathers no vacancy evidence and stays quiet: an unreadable deposit
    // list neither waits nor warns.
    function guardOnly(info, ctx) {
        if (!info.mineId || !info.mineName) return;
        if (!buildReady(ctx)) return;
        var r = S.core.deposits.byTypeRead(info.name);
        if (!S.kernel.read.isOk(r) || !r.value) return;
        for (var i = 0; i < r.value.length; i++) {
            var depo = r.value[i];
            if (!depo) continue;
            var grid = S.core.deposits.grid(depo);
            if (!grid) continue;
            guardRead(info, grid);
            S.modules.mining.vacancy.reset(grid);
        }
    }

    // Whether this pass may still queue a build of this type.
    function buildOpen(cfg, ctx) {
        return !!cfg.build && !ctx.buildStop &&
            ctx.slotsRemaining > 0 && ctx.licensesRemaining > 0;
    }
    // The last refusal logged per kind of work and grid, so a refusal that
    // holds pass after pass is logged once and again only when it changes.
    // level: true logs at debug, 'warn' at warn, anything else at log. A caller
    // may pass a stable reason key, so a refusal whose text carries a changing
    // number (an amount) is still logged only once.
    var skipNotes = {};

    function skipNoted(kind, grid, mine, text, level, reason) {
        var key = kind + ':' + grid;
        var note = (typeof reason === 'string') ? reason : text;
        if (skipNotes[key] === note) return;
        skipNotes[key] = note;
        if (level === 'warn') {
            S.kernel.warn('mining', mine, 'on grid', grid + ':', text);
        } else if (level) {
            S.kernel.debug('mining', mine, 'on grid', grid + ':', text);
        } else {
            S.kernel.log('mining', mine, 'on grid', grid + ':', text);
        }
    }

    function skipClear(kind, grid) {
        delete skipNotes[kind + ':' + grid];
    }

    function tryUpgrade(info, cfg, ctx) {
        if (!cfg.upgrade) return;
        if (!info.mineName) return;
        var target = (typeof cfg.targetLevel === 'number') ? cfg.targetLevel : 0;
        if (target <= 0) return;
        if (ctx.buildStop) return;
        if (!buildReady(ctx)) return;
        if (ctx.slotsRemaining <= 0) return;
        var builds = S.modules.mining.builds;

        var onMapDepos = depositsOf(info, ctx);
        if (!onMapDepos) return;

        for (var i = 0; i < onMapDepos.length; i++) {
            var depo = onMapDepos[i];
            if (!depo) continue;
            var grid = S.core.deposits.grid(depo);
            if (!grid) continue;
            if (ctx.assigned[grid]) continue;            // tryBuild already claimed this grid

            var bld = S.core.buildings.byGrid(grid);
            if (!bld) continue;                                              // no mine to upgrade
            var hostName = S.core.buildings.name(bld);
            var kind = S.core.deposits.mineKind(info.name, hostName);
            if (kind === S.MineKind.Special) {
                // Special mines cannot be upgraded in game.
                if (!specialUpgradeLogged[grid]) {
                    specialUpgradeLogged[grid] = true;
                    S.kernel.debug('mining', 'grid ' + grid + ': ' + hostName +
                                   ' is a special mine - not upgraded');
                }
                continue;
            }
            if (kind !== S.MineKind.Regular) continue;                       // wrong building (depleted shell, etc.)

            // An unread level is never level 0: skip the grid, the next pass
            // reads it again.
            var lvl = S.core.buildings.levelOf(bld);
            if (lvl === null) {
                S.kernel.debug('mining', info.mineName, 'grid', grid, 'level unreadable — waiting');
                continue;
            }
            // The level read now proves any upgrade to it landed.
            builds.seen(builds.upgradeKey(grid, lvl),
                info.mineName + ' grid ' + grid + ' level ' + lvl);
            if (lvl >= target) {                                             // already at or above target
                skipClear('upgrade', grid);
                continue;
            }

            var nextLevel = lvl + 1;
            var ukey = builds.upgradeKey(grid, nextLevel);
            if (builds.held(ukey)) {
                // Only a running upgrade proves the send landed; a waiting or
                // initiated flag does not, so it never drops the hold.
                if (S.core.buildings.upgrading(bld) === true) {
                    builds.seen(ukey, info.mineName + ' grid ' + grid + ' level ' + nextLevel);
                }
                continue;
            }
            var busy = S.core.buildings.upgradeBusy(bld);
            if (busy === null) {
                S.kernel.debug('mining', info.mineName, 'grid', grid, 'upgrade state unreadable — waiting');
                continue;
            }
            // Already upgrading: a new attempt would only end satisfied and
            // hold a slot every pass. Initiated or waiting for a command: the
            // client would return without sending.
            if (busy) {
                if (busy !== S.core.buildings.UPGRADING_REASON) {
                    S.kernel.debug('mining', info.mineName, 'grid', grid, busy, '— waiting');
                }
                continue;
            }
            // A mine whose production is switched off, by the pause phase or
            // by hand, is not upgraded; an unreadable state waits for the
            // next pass. Checked before the permission, so a paused mine
            // reports paused even when it also lacks resources.
            var active = S.core.production.isActive(bld);
            if (active === null) {
                S.kernel.debug('mining', info.mineName, 'grid', grid, 'production state unreadable — waiting');
                continue;
            }
            if (active === false) {
                skipNoted('upgrade', grid, info.mineName,
                    'upgrade to ' + nextLevel + ' waits — ' + PAUSED_REASON, false);
                continue;
            }
            var block = S.core.buildings.upgradeBlock(bld);
            if (block === null) {
                S.kernel.debug('mining', info.mineName, 'grid', grid, 'upgrade permission unreadable — waiting');
                continue;
            }
            // Missing resources is logged; any other refusal (top level,
            // event lock) stays a debug line, since a target above the top
            // level is normal.
            if (block) {
                skipNoted('upgrade', grid, info.mineName, 'upgrade to ' + nextLevel + ' waits — ' + block,
                    block !== S.core.buildings.UPGRADE_COST_REASON);
                continue;
            }
            if (!builds.admit()) {
                ctx.buildStop = true;
                return;
            }

            skipClear('upgrade', grid);
            ctx.assigned[grid] = true;
            ctx.slotsRemaining--;
            ctx.queued++;

            var delay = (ctx.queued === 1) ? 0 : ctx.actionDelay;
            S.kernel.queue.add('mining.upgradeMine',
                [grid, info.mineName, nextLevel, S.kernel.home.stamp()],
                delay);

            if (ctx.slotsRemaining <= 0) return;
        }
    }
    // The one pause decision, used when planning and again right before the
    // queued pause sends, so both judge a grid by the same rule. `list` is
    // the type's deposit list, `bld` the building on the grid and hostName
    // its name. Returns { low, amount, max, threshold } for a pause-worthy
    // read, { high, amount } when the deposit is not low, or { skip, quiet, why }
    // with the reason it cannot be judged; quiet marks reads that are
    // usually transient and only worth a debug line, and why is a stable key
    // for the log dedup, unlike the skip text, whose numbers can change.
    function pauseEvidence(type, grid, list, bld, hostName, threshold) {
        var matches = [];
        for (var i = 0; i < list.length; i++) {
            if (list[i] && S.core.deposits.grid(list[i]) === grid) matches.push(list[i]);
        }
        if (!matches.length) return { skip: 'no deposit on the grid', quiet: true, why: 'no-deposit' };
        // Two objects on one grid cannot both be the deposit, and there is
        // no way to tell which one the mine draws from.
        if (matches.length > 1) {
            return { skip: matches.length + ' deposits report the grid', quiet: false, why: 'multiple' };
        }

        var r = S.core.deposits.snapshot(matches[0]);
        if (!S.kernel.read.isOk(r)) {
            return { skip: 'deposit unreadable (' + r.why + ')', quiet: true, why: 'unreadable' };
        }
        var m = S.core.deposits.snapshotMismatch(r.value, type, grid);
        if (m !== null) {
            return { skip: m, quiet: false,
                     why: 'mismatch-' + S.core.deposits.snapshotMismatchKind(r.value, type, grid) };
        }

        // A deposit with plenty of ore is judged before the mine pairing
        // and consumption reads, so a mine far from empty logs nothing.
        if (r.value.amount >= threshold) return { high: true, amount: r.value.amount };

        // The building found by grid must be the mine on that grid and be
        // linked by the host to that same deposit; a grid lookup alone
        // could pair the low amount with another mine.
        var bg = S.core.buildings.grid(bld);
        if (bg !== grid) return { skip: 'mine reads grid ' + bg, quiet: false, why: 'mine-grid' };
        var link = S.core.buildings.depositGrid(bld);
        if (link === null) return { skip: 'mine has no readable deposit link', quiet: false, why: 'no-link' };
        if (link !== grid) return { skip: 'mine is linked to deposit grid ' + link, quiet: false, why: 'linked-elsewhere' };

        // A mine that removes nothing per cycle never empties its deposit,
        // so pausing it saves nothing; one whose consumption cannot be read
        // is not paused either, since a pause needs positive reads.
        if (S.core.buildings.amountPerCycle(hostName) === null) {
            return { skip: 'mine removes no ore per cycle (endless) or its consumption cannot be read',
                     quiet: false, why: 'endless' };
        }
        return { low: true, amount: r.value.amount, max: r.value.max, threshold: threshold };
    }

    function tryPause(info, cfg, ctx) {
        // Pause-only. Steward only undoes what Steward did:
        //   cfg.pause=true  ⇒ pause producing mines whose deposit has
        //                     dropped below pauseThreshold (mine longevity).
        //   cfg.pause=false ⇒ inert. Manual user pauses stay intact.
        //
        // Auto-unpause is NOT a tryPause job. It belongs to tryRefill: when
        // a Steward-initiated refill brings a deposit's remaining back above
        // pauseThreshold, that phase queues the unpause as a side-step. This
        // ties auto-unpause to a causal Steward action (the refill we just
        // sent) rather than a periodic reconciler — the user can pause/unpause
        // by hand without Steward second-guessing them.
        //
        // Pause/resume is a state toggle, not construction — no slot gate.
        //
        // The global pauseSpecialOnly switch picks the mines: off pauses
        // every mine of the type (regular and special), on pauses only the
        // special ones. Either way the phase stays pause-only.
        //
        // A wrong but well-formed read must not pause a mine with plenty of
        // ore, so a pause needs, for one deposit grid: exactly one deposit
        // object on the grid; a deposit snapshot whose name, grid (read
        // before and after) and max agree; a mine whose own grid and host
        // deposit link name that grid; a mine that removes ore per cycle
        // (endless mines are never paused); and a low read confirmed by the
        // low-deposit chain, i.e. low reads on separate ticks over
        // CONFIRM_MS with no high or refused read in between. A real deposit
        // only falls between refills, so its low read repeats; a passing
        // bridge fault does not. Each refusal is logged once per grid and
        // leaves the grid unclaimed, so the other phases still see it. The
        // queued pause judges the grid again with the same rule before it
        // sends. Mines on depleted shells (no on-map deposit) are skipped.
        if (cfg.pause !== true) return;
        if (!info.mineName) return;

        var settings  = readSettings();
        var threshold = pauseThresholdOf(settings);
        var specialOnly = settings.pauseSpecialOnly === true;
        var lowDeposit = S.modules.mining.lowDeposit;

        var depos = depositsOf(info, ctx);
        if (!depos || !depos.length) return;

        var seen = {};
        for (var i = 0; i < depos.length; i++) {
            var depo = depos[i];
            if (!depo) continue;
            var grid = S.core.deposits.grid(depo);
            if (!grid) continue;
            // A grid that two deposit objects report is judged once; the
            // decision itself refuses it.
            if (seen[grid]) continue;
            seen[grid] = true;
            if (ctx.assigned[grid]) continue;

            var bld = S.core.buildings.byGrid(grid);
            var hostName = bld ? S.core.buildings.name(bld) : null;
            var kind = bld ? S.core.deposits.mineKind(info.name, hostName) : null;
            if (!kind || (specialOnly && kind !== S.MineKind.Special)) {
                // depleted shell, another building or a filtered mine
                lowDeposit.reset(grid);
                skipClear('pause', grid);
                continue;
            }

            var isActive = S.core.production.isActive(bld);
            if (isActive === null) {
                skipNoted('pause', grid, hostName, 'pause skipped — production state unreadable', true);
                lowDeposit.reset(grid);
                continue;
            }
            if (!isActive) {                               // already paused
                lowDeposit.reset(grid);
                skipClear('pause', grid);
                continue;
            }

            var ev = pauseEvidence(info.name, grid, depos, bld, hostName, threshold);
            if (ev.skip) {
                skipNoted('pause', grid, hostName, 'pause skipped — ' + ev.skip, ev.quiet, ev.why);
                lowDeposit.reset(grid);
                continue;
            }
            skipClear('pause', grid);
            if (ev.high) {                                 // still high-yield
                lowDeposit.reset(grid);
                continue;
            }

            var v = lowDeposit.sight(grid, ctx.tick, true, ev.amount);
            // A mine about to be paused is not buffed, also while its
            // confirmation is still pending.
            ctx.assigned[grid] = true;
            if (v.started) {
                S.kernel.debug('mining', 'grid ' + grid + ': ' + info.name + ' deposit ' +
                               ev.amount + ' below threshold ' + threshold + ' under ' + hostName +
                               (ev.max !== null ? ' (max ' + ev.max + ')' : '') +
                               '; pause once reads on later ticks over ' +
                               S.kernel.text.minText(lowDeposit.CONFIRM_MS) + ' agree');
            }
            if (!v.confirmed) continue;

            // While another script that switches production runs, the
            // confirmed pause waits: the grid stays claimed (not buffed) and
            // the low-deposit chain is kept, so the pause queues on the first
            // pass after the gate opens without a new confirmation.
            var by = S.kernel.foreign.heldBy(S.ForeignHold.Production);
            if (by) {
                pauseWait('log', 'mining', 'mine pauses wait: ' + by + ' is running');
                continue;
            }

            // A later pause of this grid needs fresh evidence.
            lowDeposit.reset(grid);
            ctx.queued++;

            var delay = (ctx.queued === 1) ? 0 : ctx.actionDelay;
            // Always the pause direction; the plan epoch, the first low
            // amount, the low-read count and their span go along so the
            // action can skip a stale plan and log the evidence.
            S.kernel.queue.add('mining.setProduction',
                [grid, hostName, false, info.name, S.kernel.read.epoch(),
                 v.note, v.count, S.modules.mining.builds.clock() - v.first],
                delay);
        }
    }

    // Judges the grid again right before a queued pause is sent, with the
    // same rule as the plan, on a live deposit list. Returns
    // { amount, threshold } while the pause is still due, or
    // { skip: <reason> } when it is not or cannot be judged: an unreadable
    // read never pauses.
    function pauseCheck(depositType, grid, bld, mineName) {
        var threshold = pauseThresholdOf(readSettings());
        if (typeof depositType !== 'string' || !depositType) {
            return { skip: 'deposit type unknown' };
        }
        var r = S.core.deposits.byTypeRead(depositType);
        if (!S.kernel.read.isOk(r)) {
            return { skip: 'deposit amount unreadable (' + (r && r.why) + ')' };
        }
        var ev = pauseEvidence(depositType, grid, r.value || [], bld, mineName, threshold);
        if (ev.low) return { amount: ev.amount, threshold: ev.threshold };
        if (ev.high) {
            return { skip: 'deposit ' + ev.amount + ' not below threshold ' + threshold };
        }
        return { skip: ev.skip };
    }

    // A mine type's deposits, read without waiting or warning, for the
    // callers that only draw or dump: the dashboard and the diagnostics
    // must never wait or warn. null means the read failed; [] means there
    // is nothing to search. buildingsOf treats both as by-name only, so a
    // failed read still finds the regular mines.
    function quietDeposits(info) {
        if (!info || !info.mineName) return [];
        try {
            var r = S.core.deposits.byTypeRead(info.name);
            return (S.kernel.read.isOk(r) && r.value) ? r.value : null;
        } catch (e) { return null; }
    }

    // The buildings of one deposit type, in grid order: the mason for a
    // mason type; for a mine type the regular mines by name plus every
    // special mine standing on one of the given deposit grids. Special
    // names (industrial, arctic, event) are not known up front, so they are
    // found by deposit grid instead. The by-name part does not need the
    // deposits, so a regular mine is still found when the deposit read
    // missed it; a null or empty depos gives only that part. byName may
    // throw, so callers keep their try/catch. A reads array, when given,
    // gets one record { b, grid, name, path } per returned building, in the
    // same order: the grid and name read together when the building was
    // found, and the source that found it ('index', 'list', 'scan' or
    // 'deposit-grid'). The buff phase decides on those values instead of
    // reading the held object again.
    function buildingsOf(info, depos, reads) {
        var bName = info.mineName || info.masonName;
        if (!bName) return [];
        var recs = [];
        S.core.buildings.byName(bName, { reads: recs });
        if (info.mineName && depos && depos.length) {
            var seen = {};
            var g;
            for (var i = 0; i < recs.length; i++) {
                if (recs[i].grid !== null && recs[i].grid !== undefined) seen[recs[i].grid] = true;
            }
            for (var j = 0; j < depos.length; j++) {
                if (!depos[j]) continue;
                g = S.core.deposits.grid(depos[j]);
                if (!g || Object.prototype.hasOwnProperty.call(seen, g)) continue;
                var b = S.core.buildings.byGrid(g);
                if (!b) continue;
                var sName = S.core.buildings.name(b);
                if (S.core.deposits.mineKind(info.name, sName) !==
                        S.MineKind.Special) continue;
                seen[g] = true;
                recs.push({ b: b, grid: g, name: sName, path: 'deposit-grid' });
            }
        }
        // Sorted on the grids already read, so the order costs no host read.
        recs.sort(function (x, y) { return (x.grid || 0) - (y.grid || 0); });
        var hasReads = !!(reads && typeof reads.push === 'function');
        var out = [];
        for (var k = 0; k < recs.length; k++) {
            out.push(recs[k].b);
            if (hasReads) reads.push(recs[k]);
        }
        return out;
    }

    // The names a deposit type's buff phase may buff: its regular or a
    // special mine, or its mason.
    function ownName(info, hostName) {
        return info.mineName
            ? S.core.deposits.mineKind(info.name, hostName) !== null
            : hostName === info.masonName;
    }

    // Mine OR mason: each deposit type names exactly one of the two.
    // Whether a building can take a buff (producing, unbuffed, not
    // upgrading) is S.core.buildings' call; this phase only adds the
    // per-pass limit, the grids other phases claimed, the holds and the
    // breaker. The buff is matched per host name, because a special mine
    // carries its own name and a buff may name some mines and not others.
    function tryBuff(info, cfg, ctx) {
        // Stale buff names from before the buff UI must never buff.
        if (ctx.buffsCurrent !== true) return;
        if (typeof cfg.buff !== 'string' || !cfg.buff) return;
        if (!info.mineName && !info.masonName) return;
        if (ctx.buffs >= BUFFS_PER_PLAN) return;
        if (S.core.zone.isHome() !== true) return;
        // Stock is read once per buff per pass and counted down locally,
        // because the applies queued so far have not left the stock yet.
        // An empty stock is acted on at the first matching building, so a
        // buff that targets none of them still logs why.
        var stock = Object.prototype.hasOwnProperty.call(ctx.buffStock, cfg.buff)
            ? ctx.buffStock[cfg.buff]
            : S.core.buffs.stock(cfg.buff, '');

        // The decision uses the name and grid read when the list was built,
        // never a second read through the held object. A building-list hit,
        // the one source seen to answer a wrong name, is confirmed by a live
        // lookup of its grid; the action checks again before it sends.
        var reads = [];
        try { buildingsOf(info, info.mineName ? depositsOf(info, ctx) : null, reads); }
        catch (e) {
            S.kernel.warn('mining', 'byName threw for', info.mineName || info.masonName, ':', e);
            return;
        }

        var match = {};                                  // host name -> buff targets it, this pass
        for (var i = 0; i < reads.length; i++) {
            var r = reads[i];
            // Without a grid there is nothing to buff or to key a note on.
            if (r.grid === null || r.grid === undefined || !r.name) {
                unreadNote('debug', 'mining', info.name + ': ' + (r.name || '?') + ' found by ' +
                           r.path + ' has no readable grid — not buffed');
                continue;
            }
            // A building that is no mine or mason of this type is never
            // buffed; the warning names how it was found and as what, once
            // per grid.
            if (!ownName(info, r.name)) {
                skipNoted('buff-stray', r.grid, r.name,
                          'buff skipped — not a ' + info.name + ' mine or mason; found by ' +
                          r.path + ' as ' + r.name, 'warn');
                continue;
            }
            var bObj = r.b;
            if (r.path === 'list') {
                var live = S.core.buildings.byGrid(r.grid);
                var liveName = live ? S.core.buildings.name(live) : '';
                if (liveName !== r.name) {
                    skipNoted('buff-stray', r.grid, liveName || '?',
                              'buff skipped — not a ' + info.name + ' mine or mason; found by ' +
                              r.path + ' as ' + r.name, 'warn');
                    continue;
                }
                bObj = live;
            }
            var hostName = r.name;
            if (!Object.prototype.hasOwnProperty.call(match, hostName)) {
                match[hostName] = !!S.core.buffs.buildingBuffMatch(cfg.buff, hostName, true);
                if (!match[hostName]) {
                    S.kernel.debug('mining', 'buff', cfg.buff, 'does not target', hostName,
                                   '— skipping buff');
                }
            }
            if (!match[hostName]) continue;
            if (!(stock > 0)) return;
            // The grids build/upgrade/pause claimed are skipped as well.
            var verdict = buffEngine.eligible(bObj, ctx.assigned, r.grid);
            if (verdict === S.BuffVerdict.Stop) {                            // open and no probe due
                ctx.buffs = BUFFS_PER_PLAN;
                return;
            }
            if (verdict !== S.BuffVerdict.Ok) continue;
            var grid = r.grid;

            ctx.assigned[grid] = true;
            ctx.queued++;
            ctx.buffs++;
            stock--;
            ctx.buffStock[cfg.buff] = stock;

            var delay = (ctx.queued === 1) ? 0 : ctx.actionDelay;
            S.kernel.queue.add('mining.buffBuilding',
                [grid, hostName, cfg.buff, info.name, S.kernel.home.stamp()],
                delay);

            if (ctx.buffs >= BUFFS_PER_PLAN || stock <= 0) return;
        }
    }
    function tryRefill()  { /* v2 — all types; takes (info, cfg, ctx) like the others */ }

    function phase(name, info, cfg, ctx) {
        var override = S.modules.mining._phases && S.modules.mining._phases[name];
        if (typeof override === 'function') return override(info, cfg, ctx);
        if (name === 'tryBuild')   return tryBuild(info, cfg, ctx);
        if (name === 'tryUpgrade') return tryUpgrade(info, cfg, ctx);
        if (name === 'tryPause')   return tryPause(info, cfg, ctx);
        if (name === 'tryBuff')    return tryBuff(info, cfg, ctx);
        if (name === 'tryRefill')  return tryRefill(info, cfg, ctx);
    }

    function planPass(s, sched) {
        if (!S.core.deposits || !S.core.deposits.types) {
            S.kernel.error('mining', 'core.deposits.types unavailable — bundle order issue?');
            return;
        }
        var ctx = readPlanContext((sched && typeof sched.tick === 'number') ? sched.tick : null);
        var types = S.core.deposits.types();
        var depCfg = (s && s.deposits) || {};
        var t, info, cfg;

        // Phase order:
        //   tryBuild for every enabled mine type, then queueBuilds, which
        //   queues the confirmed grids of all types together, shortest
        //   build time first; so every build of a pass goes out before any
        //   upgrade. Then per type:
        //   tryUpgrade → tryPause → tryBuff → tryRefill
        // Buff runs after build and upgrade so the grids they claimed
        // are skipped. Pause runs before buff so a mine about to be
        // paused claims its grid and is not buffed in the same pass;
        // the next pass sees it stopped, which the buff eligibility
        // check rejects. The grids another script is working on start
        // the pass claimed (foreignClaims), so every phase skips them.
        for (t = 0; t < types.length; t++) {
            info = types[t];
            cfg = depCfg[info.name];
            if (!cfg || !cfg.enabled) {
                guardOnly(info, ctx);
                continue;
            }
            if (info.mineName) phase('tryBuild', info, cfg, ctx);
        }
        queueBuilds(ctx);
        for (t = 0; t < types.length; t++) {
            info = types[t];
            cfg = depCfg[info.name];
            if (!cfg || !cfg.enabled) continue;
            if (info.mineName) {
                phase('tryUpgrade', info, cfg, ctx);
                phase('tryPause',   info, cfg, ctx);
            }
            phase('tryBuff', info, cfg, ctx);            // mine OR mason
            phase('tryRefill', info, cfg, ctx);
        }
        if (ctx.queued > 0) {
            S.kernel.log('mining', 'queued', ctx.queued, 'action(s)');
        }
    }

    // The phases share one read pass, so the star menu, the target table and
    // the building name index are read once per plan. The queued actions run
    // later from the kernel queue, outside the pass, and read live.
    function plan(ctx) {
        var s = readSettings();
        if (!s || !s.enabled) {
            resetChains();
            return;
        }
        S.kernel.hostRead.pass(function () { planPass(s, ctx); });
    }

    function boot() {
        if (!S.kernel.settings.read('mining')) {
            S.kernel.settings.write('mining', S.modules.mining.defaultSettings);
        }
        migrateBuffSettings();
        // Reads the build holds back (and logs them) before the first plan.
        S.modules.mining.builds.load();

        S.kernel.queue.action('mining.buildMine', function (params) {
            var mineId   = params[0];
            var grid     = params[1];
            var depoName = params[2];
            var mineName = params[3];
            var planned  = params[4];
            var planGuard = (typeof params[5] === 'string') ? params[5] : null;
            var builds   = S.modules.mining.builds;

            // The plan's evidence holds only for the map it was read on;
            // after a jump the grid is judged again from scratch.
            if (!S.kernel.read.inEpoch(planned)) {
                S.kernel.log('mining', 'grid ' + grid + ': map changed since the plan - skipping ' + mineName);
                return;
            }
            // Re-check: state may have drifted since plan() queued.
            var occ = S.core.buildings.occupantRead(grid);
            if (!S.kernel.read.isOk(occ)) {
                S.kernel.log('mining', 'grid ' + grid + ' not readable - skipping ' + mineName);
                return;
            }
            if (occ.value) {
                S.kernel.log('mining', 'grid', grid, 'now occupied — skipping', mineName);
                return;
            }
            if (!canAffordMine(mineName)) {
                S.kernel.log('mining', 'no longer affordable — skipping', mineName);
                return;
            }
            // A guard that appeared after the plan (a building read there
            // since, or a verified build) was never weighed by the evidence
            // that queued this, so one live empty read must not remove it.
            if (builds.guarded(grid) &&
                    (planGuard === null || builds.guardName(grid) !== planGuard)) {
                S.kernel.log('mining', 'grid ' + grid + ' gained a build guard (' +
                             builds.guardName(grid) + ') since the plan - skipping ' + mineName);
                return;
            }
            // A guarded grid was queued only after sustained empty reads on
            // a settled home map. The send lifts the guard itself, once the
            // hold and precheck let it out, so a refused send keeps it.
            var liftGuard = (planGuard === null) ? null : {
                name: planGuard,
                why:  'read empty for ' +
                      S.kernel.text.minText(S.modules.mining.vacancy.BUILT_CONFIRM_MS) +
                      ' on a settled home map'
            };
            if (!builds.build(mineId, grid, depoName, mineName, liftGuard)) {
                S.kernel.error('mining', 'could not start build of', mineName, 'on grid', grid);
            }
        });

        S.kernel.queue.action('mining.upgradeMine', function (params) {
            var grid     = params[0];
            var mineName = params[1];
            var nextLvl  = params[2];

            // A grid number means another mine once the player or the home
            // island changed, so work planned for the old home is dropped.
            // A missing stamp never matches.
            if (!S.kernel.home.sameStamp(params[3])) {
                S.kernel.log('mining', 'grid ' + grid + ': player or home island changed since the plan - skipping upgrade of ' + mineName);
                return;
            }

            // Re-check: state may have drifted since plan() queued.
            var bld = S.core.buildings.byGrid(grid);
            if (!bld || S.core.buildings.name(bld) !== mineName) {
                S.kernel.log('mining', 'grid', grid, 'no longer hosts', mineName,
                             '— skipping upgrade');
                return;
            }
            // A level or permission that cannot be read falls through to the
            // upgrade def, whose precheck refuses it before anything is sent.
            // An unreadable production state does not: the def has no
            // production read, since not upgrading a paused mine is mining's
            // rule.
            var lvl = S.core.buildings.levelOf(bld);
            if (lvl !== null && lvl >= nextLvl) {
                S.kernel.log('mining', mineName, 'on grid', grid,
                             'already at level', lvl,
                             '— skipping upgrade');
                return;
            }
            // A mine paused since the plan, or one whose state cannot be
            // read, is not upgraded; the next plan judges it again.
            var active = S.core.production.isActive(bld);
            if (active !== true) {
                S.kernel.log('mining', mineName, 'on grid', grid + ':', 'upgrade to ' + nextLvl + ' skipped —',
                             active === false ? PAUSED_REASON : 'production state unreadable');
                return;
            }
            var block = S.core.buildings.upgradeBlock(bld);
            if (block) {
                S.kernel.log('mining', mineName, 'on grid', grid + ':', 'upgrade to ' + nextLvl + ' skipped —',
                             block);
                return;
            }
            if (!S.modules.mining.builds.upgrade(grid, mineName, nextLvl)) {
                S.kernel.error('mining', 'could not start upgrade of', mineName, 'on grid', grid);
            }
        });

        S.kernel.queue.action('mining.setProduction', function (params) {
            var grid        = params[0];
            var mineName    = params[1];
            var active      = !!params[2];
            var depositType = params[3];
            var planned     = params[4];

            // Re-check: state may have drifted since plan() queued.
            var bld = S.core.buildings.byGrid(grid);
            if (!bld || S.core.buildings.name(bld) !== mineName) {
                S.kernel.log('mining', 'grid', grid, 'no longer hosts', mineName,
                             '— skipping setProduction');
                return;
            }
            var current = S.core.production.isActive(bld);
            if (current === null) {
                S.kernel.log('mining', mineName, 'on grid', grid + ':',
                             'production state unreadable — skipping');
                return;
            }
            if (current === active) {
                S.kernel.log('mining', mineName, 'on grid', grid, 'already',
                             active ? 'active' : 'paused', '— skipping');
                return;
            }
            // The plan's low reads hold only for the map they were taken
            // on; after a jump the grid is judged again from scratch.
            if (!active && typeof planned !== 'undefined' &&
                    !S.kernel.read.inEpoch(planned)) {
                S.kernel.log('mining', mineName, 'on grid', grid + ':',
                             'map changed since the plan — skipping pause');
                return;
            }
            // The deposit may have been refilled, or its reads changed, since
            // planning, so a pause goes out only while the same rule as the
            // plan still finds the grid's own deposit below the threshold.
            var check = null;
            var evidence = '';
            if (!active) {
                check = pauseCheck(depositType, grid, bld, mineName);
                if (check.skip) {
                    S.kernel.log('mining', mineName, 'on grid', grid + ':', check.skip,
                                 '— skipping pause');
                    return;
                }
                if (typeof params[6] === 'number') {
                    evidence = ' (' + params[6] + ' low reads over ' +
                               S.kernel.text.minText(params[7]) + ', first ' + params[5] + ')';
                }
            }
            function onDone(r) {
                var R = S.ActionResult;
                if (r.status === R.Verified) {
                    if (check) {
                        S.kernel.log('mining', 'paused', mineName, 'on grid', grid,
                                     '— deposit', check.amount, 'below threshold', check.threshold + evidence);
                    } else {
                        S.kernel.log('mining', active ? 'resumed' : 'paused',
                                     mineName, 'on grid', grid);
                    }
                } else if (r.status === R.Failed) {
                    if (check) {
                        S.kernel.warn('mining', 'could not pause', mineName, 'on grid', grid,
                                      '— deposit', check.amount, 'below threshold', check.threshold + evidence,
                                      ':', r.reason);
                    } else {
                        S.kernel.warn('mining', 'could not', active ? 'resume' : 'pause',
                                      mineName, 'on grid', grid, ':', r.reason);
                    }
                } else if (r.status === R.Refused) {
                    S.kernel.debug('mining', active ? 'resume' : 'pause', mineName,
                                   'on grid', grid, 'refused:', r.reason);
                }
            }

            if (!S.core.actions.attempt(
                    S.core.production.setActive(grid, mineName, active), onDone)) {
                S.kernel.error('mining', 'could not start setProduction for', mineName,
                               'on grid', grid);
            }
        });

        S.kernel.queue.action('mining.buffBuilding', function (params) {
            var grid     = params[0];
            var bName    = params[1];
            var buffName = params[2];

            // Same rule as the upgrade: a buff planned for another player
            // or home island is dropped, and a missing stamp never matches.
            if (!S.kernel.home.sameStamp(params[4])) {
                S.kernel.log('mining', 'grid ' + grid + ': player or home island changed since the plan - skipping buff ' + buffName);
                return;
            }

            // Re-check: state may have drifted since plan() queued. The
            // action def checks eligibility again right before it sends.
            var bld = S.core.buildings.byGrid(grid);
            if (!bld || S.core.buildings.name(bld) !== bName) {
                S.kernel.log('mining', 'grid', grid, 'no longer hosts', bName,
                             '— skipping buff');
                return;
            }

            // The engine judges the outcome: holds, breaker and log lines.
            buffEngine.apply(grid, bName, buffName, true);
        });
    }

    // The one settings reader, shared with ui.js, diagnostics and the
    // tests. buildingsOf and quietDeposits are shared with ui.js and
    // diagnostics, so both read the same building list; the buff handles
    // are exposed for ui.js and the tests.
    S.modules.mining.readSettings = mergeSettings;
    S.modules.mining.buffBreaker  = buffEngine.breaker;
    S.modules.mining.buffHolds    = buffEngine.holds;
    S.modules.mining.buildingsOf  = buildingsOf;
    S.modules.mining.quietDeposits = quietDeposits;

    S.kernel.register({
        id:       'mining',
        priority: S.Priority.Normal,
        homeOnly: true,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        ui: {
            tab: 'mining',
            section: {
                id:    'mining',
                title: 'Mining',
                icon:  '⚒',
                side: function ($side, h) {
                    if (S.modules.mining.side) return S.modules.mining.side($side, h);
                },
                render: function ($main, h) {
                    if (S.modules.mining.render) return S.modules.mining.render($main, h);
                },
                summary: function (h) {
                    return S.modules.mining.summary ? S.modules.mining.summary(h) : '';
                },
                tiles: function (h) {
                    return S.modules.mining.tiles ? S.modules.mining.tiles(h) : [];
                }
            }
        }
    });

}(Steward));
