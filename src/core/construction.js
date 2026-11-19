/*
 * Verified building placement and upgrade for one grid.
 *
 * Builds the action defs that place a building on an empty grid, upgrade
 * the building on a grid by one level, or rebuild a well or field on the
 * depleted shell it left behind, so a caller can send each exactly once and
 * know whether the host took it. Run the defs with
 * S.core.actions.attempt. Which building goes where, and how often a caller
 * may try again, stays with the caller.
 *
 * Host facts, kept here only:
 *   - action 50 is SET_BUILDING_IN_GAME: SendServerAction(50, buildingId,
 *     grid, 0, null) places a building of that id on that grid; on a
 *     depleted shell's grid the same call starts its rebuild
 *   - an upgrade is started with zone.UpgradeBuildingOnGridPosition(grid)
 *     (docs/TSO_API.md, "Zones and buildings")
 *   - that call returns false when the client returned without sending
 *     (missing building, waiting for a command); any other return value,
 *     undefined included, counts as issued
 *   - the build queue: game.gi.mCurrentPlayer.mBuildQueue.GetTotalAvailableSlots()
 *     and .GetQueue_vector().length, and the licences GetMaxBuildingCount()
 *     and mCurrentBuildingsCountAll on the same player
 *   - the construction duration of a building type:
 *     game.def('global').buildingGroup.GetSpriteLibContainer(name)
 *     .mConstructionDuration, read by buildDuration (unit not yet confirmed
 *     live)
 * The upgrade state, level and permission of a building are read through
 * S.core.buildings (upgrading, levelOf, upgradeBlock, which gives the
 * permission and its reason). Whether an upgrade
 * may start is read through S.core.buildings.upgradeBusy, which also honours
 * the optional host flags; whether the send took effect is read through
 * upgrading.
 * The time of the last place or upgrade order is kept in memory only
 * (lastOrderAt), so a caller can let the server settle after a build.
 * Whether a grid holds an idle shell, and whether a rebuild reached it, is
 * judged by S.core.shells; the caller passes the shell name in.
 * capacity() and freeSlots() are the build-queue surface for modules: they
 * read and count the queue through these two, never from the host members.
 *
 * Failure contract: only positive reads count. A missing or unreadable
 * building never verifies a send and never clears the way for one: placing
 * needs a grid that reads empty while the building list is readable, and
 * upgrading needs a building whose level, upgrade state and permission all
 * read. Every home check reads S.core.zone.view(), so a loading or unreadable
 * zone never counts as home. A rebuild is verified on the grid itself, never
 * on the build queue, whose count lags the grid. A refusal that only means "a read failed" is a
 * registered read refusal, so a caller can tell "try again" from a decision.
 * Every def defaults to no retry, since a resend of an unseen build, upgrade
 * or rebuild can go out twice. Every def carries heldByForeign, so none starts
 * while autoTSO runs in this client (it builds on its own) unless Settings
 * allows it.
 *
 * Bundle slot: core, loads after buildings.js and core/buildings/ and before
 * deposits.js (core files load in name order). Other cores are used at call
 * time only. The capacity source registers at load and uses S.core.zone at
 * call time only, since zone.js loads later.
 */

(function (S) {

    var R = S.kernel.read;

    var ACTION_SET_BUILDING = 50;
    // The server normally answers a build or upgrade in 4 to 10 s; a slow
    // server takes 20 s or more.
    var TIMEOUT_MS = 30000;

    // Precheck refusals that only mean a read failed and nothing went out, so
    // callers can treat them as "try again", not as a decision.
    // An unreadable list looks empty everywhere, so no grid counts as empty.
    var BUILDINGS_UNREADABLE = R.readRefusal('buildings unreadable');
    // The build queue or licence counts could not be read, so a free slot
    // cannot be told from a full queue.
    var CAPACITY_UNREADABLE = R.readRefusal('build queue unreadable');
    // Whether the building is upgrading could not be read.
    var UPGRADE_STATE_UNREADABLE = R.readRefusal('upgrade state unreadable');
    // GetUpgradeLevel could not be read; a guessed level 0 would aim too low.
    var LEVEL_UNREADABLE = R.readRefusal('upgrade level unreadable');
    // IsUpgradeAllowed could not be read on the building.
    var PERMISSION_UNREADABLE = R.readRefusal('upgrade permission unreadable');

    // Stamp of the last place or upgrade order sent, from the kernel clock.
    // Memory only; a reload starts with no order.
    var lastOrder = null;

    function noteOrder() {
        lastOrder = S.kernel.now();
    }

    function homeView() {
        return S.core.zone.view();
    }

    function onHome(v) {
        return R.isOk(v) && v.value.home === true;
    }

    // The zone view, narrowed to "home is viewed and its map is loaded". The
    // zone helpers own that judgement (home viewed, lists up, settled); this is
    // its one reader for every send that needs a loaded home map (construction,
    // mining's plan, geologists' removal verdicts). Without the helper the
    // plain view rule stands.
    function homeRead() {
        var v = S.core.zone.view();
        if (!R.isOk(v)) return v;
        // The zone stays readable when the home check is not; that is a
        // retry, never a "not home" answer.
        if (v.value.homeState !== R.OK) {
            var u0 = R.unreadable('home check: ' + v.value.homeWhy, v.zoneId);
            u0.epoch = v.epoch;
            return u0;
        }
        if (v.value.home !== true) return v;
        if (typeof S.core.zone.homeHold !== 'function') return v;
        var hold;
        try {
            hold = S.core.zone.homeHold();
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

    // Why a send may not go out because of the zone, or null when the viewed
    // zone reads as home. Not home is a real answer; an unread zone is not.
    function homeRefusal() {
        var v = homeRead();
        if (!R.isOk(v)) return S.core.zone.UNREADABLE;
        if (v.value.home !== true) return 'not on the home island';
        return null;
    }

    // Action 50 for buildingId on grid, stamped for lastOrderAt. The list is
    // dropped afterwards so the check reads the grid again instead of this
    // pass's copy.
    function sendSet(buildingId, grid) {
        noteOrder();
        var ok = S.core.packets.sendAction(ACTION_SET_BUILDING, buildingId, grid, 0, null);
        S.core.buildings.invalidate();
        return ok;
    }

    function onHomeWith(grid, buildingName) {
        return onHome(homeView()) &&
            S.core.buildings.name(S.core.buildings.byGrid(grid)) === buildingName;
    }

    function homeObservable() {
        return onHome(homeView());
    }

    function place(buildingId, grid, buildingName) {
        return {
            label:     'build ' + buildingName + ' ' + grid,
            category:  'construction',
            timeoutMs: TIMEOUT_MS,
            retries:   0,
            heldByForeign: true,
            satisfied: function () {
                return onHomeWith(grid, buildingName);
            },
            precheck: function () {
                if (!S.kernel.is.num(buildingId) || !(buildingId > 0)) return 'unknown building id';
                var home = homeRefusal();
                if (home) return home;
                S.core.buildings.invalidate();
                // An empty grid only counts as empty when the list was read
                // and the host's grid lookup agrees; an unreadable list looks
                // empty everywhere.
                var occ = S.core.buildings.occupantRead(grid);
                if (!R.isOk(occ)) return BUILDINGS_UNREADABLE;
                if (occ.value) return 'grid occupied';
                return null;
            },
            send: function () {
                return sendSet(buildingId, grid);
            },
            check: function () {
                return onHomeWith(grid, buildingName);
            },
            observable: homeObservable
        };
    }

    function upgrade(grid, buildingName, nextLevel) {
        // A running upgrade is the effect of the send, so it counts as
        // reached before the level changes. An unread level never counts.
        function reached(b) {
            if (!b || S.core.buildings.name(b) !== buildingName) return false;
            var lvl = S.core.buildings.levelOf(b);
            if (lvl !== null && lvl >= nextLevel) return true;
            return S.core.buildings.upgrading(b) === true;
        }
        return {
            label:     'upgrade ' + buildingName + ' ' + grid + ' to ' + nextLevel,
            category:  'construction',
            timeoutMs: TIMEOUT_MS,
            retries:   0,
            heldByForeign: true,
            satisfied: function () {
                return onHome(homeView()) && reached(S.core.buildings.byGrid(grid));
            },
            precheck: function () {
                var home = homeRefusal();
                if (home) return home;
                S.core.buildings.invalidate();
                var b = S.core.buildings.byGrid(grid);
                if (S.core.buildings.name(b) !== buildingName) return 'building changed';
                if (S.core.buildings.levelOf(b) === null) return LEVEL_UNREADABLE;
                // Initiated or waiting for a command are decisions, not read
                // failures: the client would return without sending.
                var busy = S.core.buildings.upgradeBusy(b);
                if (busy === null) return UPGRADE_STATE_UNREADABLE;
                if (busy) return busy;
                var block = S.core.buildings.upgradeBlock(b);
                if (block === null) return PERMISSION_UNREADABLE;
                if (block) return block;
                return null;
            },
            send: function () {
                var z = (typeof game !== 'undefined' && game) ? game.zone : null;
                var upgrade = S.kernel.hostRead.fn(z, 'UpgradeBuildingOnGridPosition');
                if (!upgrade) {
                    return S.core.actions.NOT_SENT;
                }
                // Stamped only when a packet may have left: after any return
                // but false, and after a throw, since the packet can go out
                // before the host throws.
                function stamp() {
                    noteOrder();
                    // This host call bypasses packets.js, so the packet record
                    // is told here; a plain place goes through sendAction,
                    // which records itself.
                    if (S.core.packets && typeof S.core.packets.noteSend === 'function') {
                        S.core.packets.noteSend({
                            kind: S.SendKind.Upgrade, zone: S.core.zone.id(), args: 'grid=' + grid
                        });
                    }
                }
                var r;
                try {
                    r = upgrade.call(z, grid);
                } catch (e) {
                    stamp();
                    S.kernel.warn('construction', 'UpgradeBuildingOnGridPosition threw for',
                                  buildingName, 'on grid', grid, ':', e);
                    S.core.buildings.invalidate();
                    return false;
                }
                S.core.buildings.invalidate();
                // A host that returns nothing (undefined) is treated as sent, so
                // a void host keeps working; only an explicit false means the
                // client returned before sending (missing building, waiting for
                // a command).
                if (r === false) {
                    S.kernel.debug('construction', 'UpgradeBuildingOnGridPosition returned false for',
                                   buildingName, 'on grid', grid, '— not sent');
                    return S.core.actions.NOT_SENT;
                }
                stamp();
                return true;
            },
            check: function () {
                return onHome(homeView()) && reached(S.core.buildings.byGrid(grid));
            },
            observable: homeObservable
        };
    }

    function isCount(v) {
        return typeof v === 'number' && isFinite(v);
    }

    // A call that throws is left to the read engine, which reports it as
    // unreadable and does not memoize it, so the next read in the pass retries.
    // A member read that throws while checking the shape is caught by the guard
    // and gives 'build queue unreadable' instead; that result is memoized for
    // this pass only and marks it unsettled, so the next pass reads again.
    function readCapacity(arg, ctx) {
        var gi = (typeof game !== 'undefined' && game) ? game.gi : null;
        if (!gi) return R.notReady('no game.gi', ctx.zoneId);
        var p = gi.mCurrentPlayer;
        if (!p) return R.notReady('no player', ctx.zoneId);
        var q = p.mBuildQueue;
        if (!S.kernel.is.hostObject(q, ['GetTotalAvailableSlots', 'GetQueue_vector']) ||
            !S.kernel.is.hostObject(p, ['GetMaxBuildingCount'])) {
            return R.unreadable('build queue unreadable', ctx.zoneId);
        }
        // The shape guard picks the reason; a member gone after it reads as
        // undefined and fails the count check below.
        var H = S.kernel.hostRead;
        var vec = H.call(q, 'GetQueue_vector');
        var c = {
            slotsTotal: H.call(q, 'GetTotalAvailableSlots'),
            slotsUsed:  vec ? vec.length : null,
            licMax:     H.call(p, 'GetMaxBuildingCount'),
            licUsed:    p.mCurrentBuildingsCountAll
        };
        if (!isCount(c.slotsTotal) || !isCount(c.slotsUsed) ||
            !isCount(c.licMax) || !isCount(c.licUsed)) {
            return R.unreadable('build queue or licence count not a number', ctx.zoneId);
        }
        return R.ok(c, ctx.zoneId);
    }

    R.source('construction.capacity', { scope: 'zone', read: readCapacity });

    // Build-queue slots and building licences of the viewed player, as a
    // Result { slotsTotal, slotsUsed, licMax, licUsed }. This is the one owner
    // of those host members; nothing else reads them directly.
    function capacity(opts) {
        return R.get('construction.capacity', undefined, opts);
    }

    // Construction duration of a building type, as the host states it, or null
    // when it cannot be read. The client scales its own remaining-build time
    // from this per-type value (walk time and time scale are the same for every
    // type), so it orders types correctly. It is returned in host units,
    // unconverted. Null means "unknown" on any failure and must never be a
    // reason to block a caller.
    function buildDuration(buildingName) {
        if (typeof buildingName !== 'string' || buildingName === '') return null;
        return S.kernel.hostRead.cached('construction.duration|' + buildingName, function () {
            try {
                var g = (typeof game !== 'undefined' && game) ? game.def('global') : null;
                var group = g ? g.buildingGroup : null;
                var c = S.kernel.hostRead.call(group, 'GetSpriteLibContainer', [buildingName], null);
                var d = c ? c.mConstructionDuration : null;
                return (typeof d === 'number' && isFinite(d) && d > 0) ? d : null;
            } catch (e) {
                return null;
            }
        });
    }

    // Free build-queue slots from a capacity value. Every caller counts them
    // through this one, so the rule lives in one place.
    function freeSlots(c) {
        return c.slotsTotal - c.slotsUsed;
    }

    // Rebuild of buildingName on the grid where its depleted shell shellName
    // stands. Only buildingId is sent; buildingName feeds the label and the
    // log line's id lookup.
    function rebuild(buildingId, grid, buildingName, shellName) {
        function seen() {
            return onHome(homeView()) &&
                S.core.shells.changed(S.core.buildings.byGrid(grid), shellName);
        }
        // Grid facts and the queue count for the log line; never decides.
        function facts() {
            var f = S.core.shells.snapshot(grid, buildingName);
            var q = '?';
            try {
                var c = capacity({ live: true });
                if (R.isOk(c)) q = c.value.slotsUsed + '/' + c.value.slotsTotal;
            } catch (e) { q = '?'; }
            f.q = q;
            return f;
        }
        return {
            label:     'rebuild ' + buildingName + ' ' + grid,
            category:  'construction',
            timeoutMs: TIMEOUT_MS,
            retries:   0,
            heldByForeign: true,
            satisfied: seen,
            precheck: function () {
                var home = homeRefusal();
                if (home) return home;
                if (!S.kernel.is.num(buildingId) || !(buildingId > 0)) return 'unknown building id';
                S.core.buildings.invalidate();
                if (!R.isOk(S.core.buildings.listRead({ live: true }))) return BUILDINGS_UNREADABLE;
                var shell = S.core.shells.ready(S.core.buildings.byGrid(grid), shellName);
                if (shell) return shell;
                var c = capacity({ live: true });
                if (!R.isOk(c)) return CAPACITY_UNREADABLE;
                if (!(freeSlots(c.value) > 0)) return 'build queue full';
                return null;
            },
            baseline: facts,
            send: function () {
                return sendSet(buildingId, grid);
            },
            check: seen,
            observable: homeObservable,
            describe: function (base) {
                var now = facts();
                var q0 = (base && base.q !== undefined) ? base.q : '?';
                return S.core.shells.describe(base, now) + ', queue ' + q0 + ' -> ' + now.q +
                    ', id ' + buildingId;
            },
            // A positive proof that the send had no effect: the home grid
            // still shows the idle shell. Any unread state gives no proof.
            failedProof: function () {
                if (!onHome(homeView())) return null;
                if (!S.core.shells.unchanged(S.core.buildings.byGrid(grid), shellName)) return null;
                return 'grid ' + grid + ' still shows ' + shellName + ', not under construction';
            }
        };
    }

    S.core.construction = {
        ACTION_SET_BUILDING: ACTION_SET_BUILDING,
        TIMEOUT_MS:          TIMEOUT_MS,
        homeRead:            homeRead,
        place:               place,
        upgrade:             upgrade,
        rebuild:             rebuild,
        capacity:            capacity,
        buildDuration:       buildDuration,
        freeSlots:           freeSlots,
        lastOrderAt:         function () { return lastOrder; }
    };

}(Steward));
