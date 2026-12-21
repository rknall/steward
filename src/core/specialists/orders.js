/*
 * General orders: move, attack, back to the star menu, send to another zone
 * (home to an adventure and back).
 *
 * Readers for a general's current task and action defs for the four orders.
 * The defs only describe how to check, send and observe; the caller runs them
 * with S.core.actions.attempt, which sends and verifies. Nothing here decides
 * which order to give or when.
 *
 * Packet: the client sends every order as the specialist task action with the
 * task code in p1, the target grid in p2 and a dStartSpecialistTaskVO carrying
 * the general's uniqueID, after pointing mCurrentCursor.mCurrentSpecialist at
 * the general. Orders set the cursor and call dispatch.sendTask with the grid.
 *
 * Task codes 4 (move), 5 (attack), 7 (travel to zone) and 12 (to star) are
 * autoTSO's GetOriginalType() values and have not been observed in steward
 * yet; they live in RAW_CODES only, and every finished order logs the raw
 * task type it observed so the codes can be confirmed from the console log.
 * Code 6 (Recovering) is different: it was seen in steward logs as the task of
 * a general resting after a lost battle. It is read only; sendTask refuses it.
 *
 * Labels are functions: the general's name is resolved when the label is
 * printed, after precheck has read it, so a log line carries `Name (key)`
 * and falls back to the bare key while no name could be read.
 *
 * precheck finds the general by uid key through S.core.specialists.lookup.
 * send uses the object precheck found instead of reading the list again,
 * because actions.sendStep runs precheck right before send in the same queue
 * step, retries included, and a second read can miss a general the bridge
 * hides for one read. satisfied, check and describe re-find. A failed list
 * read is "not observed", never success; a general that is not listed is a
 * refusal before the first send.
 *
 * Bundle slot: core, after specialists/geologists.js and, like every file
 * under core/specialists/, before specialists.js. The top level fills
 * S.GeneralTask and assigns S.core.specialists.orders; every reference to
 * another core happens at call time.
 */

(function (S) {

    if (!S.core.specialists) S.core.specialists = {};

    S.GeneralTask.Move         = 'GeneralTaskMove';
    S.GeneralTask.Attack       = 'GeneralTaskAttack';
    S.GeneralTask.TravelToZone = 'GeneralTaskTravelToZone';
    S.GeneralTask.ToStar       = 'GeneralTaskToStar';
    S.GeneralTask.Recovering   = 'GeneralTaskRecovering';

    // The client's cursor edit mode for placing a garrison, used by its own
    // placeable check before a move.
    var EDIT_MODE_PLACE_GARRISON = 86;

    // Host task codes per order (autoTSO's GetOriginalType switch).
    var RAW_CODES = {};
    RAW_CODES[S.GeneralTask.Move]         = 4;
    RAW_CODES[S.GeneralTask.Attack]       = 5;
    RAW_CODES[S.GeneralTask.TravelToZone] = 7;
    RAW_CODES[S.GeneralTask.ToStar]       = 12;
    // Read only, never sent: the task a general holds while he recovers after a
    // lost battle (seen in steward logs as raw 6 with a long remaining time). It
    // lives here so taskKind names it; sendTask refuses it.
    RAW_CODES[S.GeneralTask.Recovering]   = 6;

    // The values the client's CheckIfGarrisonIsPlacableInGame can return, named
    // as the client spells them. 1 is also the client's answer for any error it
    // does not name. Any other value is logged raw.
    var PLACE_CODES = {
        OK:                                                         0,
        BUILDING_PLACED_BUILDING_IS_ALREADY_THERE:                  1,
        BUILDING_PLACED_BLOCKED_BY_BLOCKING:                        2,
        SECTOR_DOES_NOT_BELONG_TO_PLAYER:                           4,
        MINE_PLACED_NO_DEPOSIT_HERE:                                5,
        MINE_PLACED_OVER_BUILDING_BUT_IT_IS_NOT_A_DEPLETED_DEPOSIT: 6,
        GARISSON_SECTOR_IS_OWNED_BY_BANDITS:                        7,
        PLACE_IS_COVERED_WITH_FOG:                                  16,
        BUILDING_PLACED_PLACE_IS_COVERED_WITH_FOG:                  31,
        PLACE_IS_NOT_REACHABLE_BY_PATH_FINDING:                     34,
        BUILDING_PLACED_TRY_TO_PLACE_NORMAL_BUILDING_OVER_DEPOSIT:  36,
        BUILDING_PLACED_BUILDING_IS_IN_LIST_SNH:                    47
    };

    // Verify windows per send. The star trip includes the unload, so it gets
    // the longer window.
    var MOVE_TIMEOUT_MS   = 15000;
    // Verify window of a plain move, which waits for the arrival itself; a
    // walk across the home island can take minutes.
    var WALK_TIMEOUT_MS   = 300000;
    var ATTACK_TIMEOUT_MS = 15000;
    var STAR_TIMEOUT_MS   = 30000;
    var ZONE_TIMEOUT_MS   = 15000;

    var CATEGORY = 'specialists';

    function gi() {
        return (typeof game !== 'undefined' && game && game.gi) ? game.gi : null;
    }

    // --- Task readers. null means "no task" or "could not be read"; neither
    // ever equals a task kind or a grid, so a check that compares with ===
    // treats both as not observed.

    function task(spec) {
        return S.core.specialists.specTask(spec);
    }

    function rawTaskType(spec) {
        try {
            var t = task(spec);
            var raw = S.kernel.hostRead.call(t, 'GetOriginalType', null, null);
            return typeof raw === 'number' ? raw : null;
        } catch (e) {
            return null;
        }
    }

    function taskKind(spec) {
        var raw = rawTaskType(spec);
        if (raw === null) return null;
        return S.kernel.enumKey(RAW_CODES, raw);
    }

    // GetRemainingTime() of the running task as the client returns it, any
    // sign, or null. Its meaning differs by task kind: TravelToZone counts
    // down, while Move and Attack report a negative number that grows more
    // negative from the order (elapsed time, reset by the game's Update). So
    // it is logged as it is and nothing may decide on it.
    function rawRemainingTime(spec) {
        try {
            var t = task(spec);
            var v = S.kernel.hostRead.call(t, 'GetRemainingTime', null, null);
            return (typeof v === 'number' && isFinite(v)) ? v : null;
        } catch (e) {
            return null;
        }
    }

    // Time left on a task that counts down (travel), or null. Only a value
    // of 0 or more is a countdown; the negative elapsed time of Move and
    // Attack tasks reads as null.
    function remaining(spec) {
        var v = rawRemainingTime(spec);
        return v !== null && v >= 0 ? v : null;
    }

    // GetGeneralState() of the general as the client returns it (a number or
    // a non-empty string), or null. The codes are not mapped: the value is
    // logged only, to see whether the game's Update changes the state of a
    // general the game keeps showing busy after his battle is over.
    function rawGeneralState(spec) {
        try {
            var v = S.kernel.hostRead.call(spec, 'GetGeneralState', null, null);
            if (typeof v === 'number') return isFinite(v) ? v : null;
            return (typeof v === 'string' && v !== '') ? v : null;
        } catch (e) {
            return null;
        }
    }

    function newGrid(spec) {
        try {
            var t = task(spec);
            var g = S.kernel.hostRead.call(t, 'GetNewGarrisonGridIdx', null, null);
            return typeof g === 'number' ? g : null;
        } catch (e) {
            return null;
        }
    }

    // --- Host checks the client runs before an order.

    // The client's own placeable test. It switches the player's cursor into
    // the garrison edit mode, so the previous mode is restored in finally even
    // when the host throws.
    // placeCode returns the raw host code (0 means placeable, others are named
    // in PLACE_CODES), or null when the spec or cursor is absent or the host
    // throws, so a caller can report why a grid was refused.
    function placeCode(spec, grid) {
        var g = gi();
        if (!spec || !g || !g.mMouseCursor || !g.mCurrentCursor) return null;
        var entered = false;
        try {
            g.mMouseCursor.SetCursorEditMode(EDIT_MODE_PLACE_GARRISON);
            entered = true;
            g.mCurrentCursor.mCurrentSpecialist = spec;
            return g.mMouseCursor.CheckIfGarrisonIsPlacableInGame(grid, true);
        } catch (e) {
            S.kernel.warn(CATEGORY, 'placeCode threw:', e);
            return null;
        } finally {
            if (entered) {
                try { g.mMouseCursor.SetToLastEditMode(); }
                catch (e2) { S.kernel.warn(CATEGORY, 'SetToLastEditMode threw:', e2); }
            }
        }
    }

    function isPlaceable(spec, grid) {
        return placeCode(spec, grid) === 0;
    }

    function placeCodeName(code) {
        return S.kernel.enumKey(PLACE_CODES, code);
    }

    // The one printer of a place code for logs and run texts: the number, plus
    // the client's name when the table knows it.
    function placeCodeText(code) {
        if (typeof code !== 'number' || !isFinite(code)) return 'n/a';
        var name = placeCodeName(code);
        return String(code) + (name ? ' ' + name : '');
    }

    // The client's path test: a path from the target building's street entry
    // to the general's garrison grid with a length above zero.
    function hasPath(spec, target) {
        var g = gi();
        var pathFinder = (spec && g) ? g.mPathFinder : null;
        var calcPath = S.kernel.hostRead.fn(pathFinder, 'CalculatePath');
        if (!calcPath) return false;
        try {
            var b = S.core.buildings.byGrid(target);
            var streetEntry = S.kernel.hostRead.fn(b, 'GetStreetGridEntry');
            if (!streetEntry) return false;
            var from = S.core.army.garrisonGrid(spec);
            if (typeof from !== 'number') return false;
            var p = calcPath.call(pathFinder, streetEntry.call(b), from, null, true);
            return !!p && typeof p.pathLenX10000 === 'number' && p.pathLenX10000 > 0;
        } catch (e) {
            S.kernel.warn(CATEGORY, 'hasPath threw:', e);
            return false;
        }
    }

    // Sends one order packet. kind is an S.GeneralTask value; grid goes to p2.
    // The cursor is pointed at the general first because the client expects it;
    // dispatch builds and sends the packet.
    function sendTask(spec, kind, grid) {
        if (kind === S.GeneralTask.Recovering) {
            S.kernel.warn(CATEGORY, 'sendTask: not an order', kind);
            return false;
        }
        var code = RAW_CODES[kind];
        if (typeof code !== 'number') {
            S.kernel.warn(CATEGORY, 'sendTask: unknown order', kind);
            return false;
        }
        var g = gi();
        if (!spec || !g || !g.mCurrentCursor) return false;
        try {
            g.mCurrentCursor.mCurrentSpecialist = spec;
        } catch (e) {
            S.kernel.warn(CATEGORY, 'sendTask: cursor setup threw:', e);
            return false;
        }
        return S.core.specialists.dispatch.sendTask(spec, code, grid) === true;
    }

    // --- Shared def parts.

    // Found, own and idle; the common precheck of every order.
    function ready(key) {
        var f = S.core.specialists.refind(key);
        if (!f.spec) return f;
        var why = S.core.army.ownReason(f.spec);
        if (why) return { spec: null, reason: why };
        var st = S.core.specialists.status(f.spec);
        // Unknown means the task could not be read, which is a passing bridge
        // fault and not proof that the general is busy, so the caller retries.
        if (st === S.SpecialistStatus.Unknown) return { spec: null, reason: S.core.specialists.UNREADABLE };
        if (st !== S.SpecialistStatus.Idle) return { spec: null, reason: 'not idle' };
        return f;
    }

    function onGrid(spec, grid) {
        var g = S.core.army.garrisonGrid(spec);
        return typeof g === 'number' && g === grid;
    }

    // null = unreadable: a HasUnits member that vanishes on the AIR bridge
    // (before or after the typeof check) must not read as "no units", and only
    // a throw while the member is still there is worth a warning.
    function hasUnits(spec) {
        var hasUnitsFn = S.kernel.hostRead.fn(spec, 'HasUnits');
        if (!hasUnitsFn) return null;
        try { return hasUnitsFn.call(spec) === true; }
        catch (e) {
            if (!S.core.specialists.memberGone(spec, 'HasUnits')) S.kernel.warn(CATEGORY, 'HasUnits threw:', e);
            return null;
        }
    }

    // Off the map (grid 0 or below) with an army that read as empty.
    function atStar(spec) {
        var g = S.core.army.garrisonGrid(spec);
        if (typeof g !== 'number' || g > 0) return false;
        var army = S.core.army.readGeneralArmy(spec);
        return army !== null && S.core.army.isEmpty(army);
    }

    function describeOf(key) {
        return function () {
            var l = S.core.specialists.lookup(key);
            if (!l.ok) return 'specialist list unreadable';
            if (!l.spec) return 'specialist not listed';
            // The task's target grid tells an accepted task that stayed
            // without walking from one that vanished.
            var tg = newGrid(l.spec);
            return 'observed task type ' + rawTaskType(l.spec) +
                (typeof tg === 'number' ? ', task grid ' + tg : '') +
                ', grid ' + S.core.army.garrisonGrid(l.spec);
        };
    }

    // --- Defs.

    // opts.plain sends the same Move packet without the client's placeable
    // check, only for a general already on the map. It verifies on arrival
    // alone within WALK_TIMEOUT_MS and is never resent: a Move task that never
    // walks was once counted as done on the home island, so the task alone
    // proves nothing there.
    function move(key, grid, opts) {
        var found = null;
        var plain = !!(opts && opts.plain === true);
        var def = {
            label:     function () {
                return 'move ' + S.core.specialists.label(key) + ' -> ' + grid + (plain ? ' (plain)' : '');
            },
            category:  CATEGORY,
            timeoutMs: plain ? WALK_TIMEOUT_MS : MOVE_TIMEOUT_MS,
            satisfied: function () {
                var f = S.core.specialists.refind(key);
                return !!f.spec && onGrid(f.spec, grid);
            },
            precheck: function () {
                found = null;
                var r = ready(key);
                if (!r.spec) return r.reason;
                if (typeof grid !== 'number' || !(grid > 0)) return 'bad grid ' + grid;
                if (plain) {
                    var at = S.core.army.garrisonGrid(r.spec);
                    if (typeof at !== 'number' || !(at > 0)) return 'not on the map';
                } else {
                    var code = placeCode(r.spec, grid);
                    if (code !== 0) {
                        return 'not placeable at ' + grid + ' (code ' + placeCodeText(code) + ')';
                    }
                }
                found = r.spec;
                S.core.specialists.learn(found, key);
                return null;
            },
            send: function () {
                if (!found) {
                    S.kernel.warn(CATEGORY, 'move: send without a found general');
                    return false;
                }
                return sendTask(found, S.GeneralTask.Move, grid);
            },
            check: function () {
                var f = S.core.specialists.refind(key);
                if (!f.spec) return false;
                if (plain) return onGrid(f.spec, grid);
                if (taskKind(f.spec) === S.GeneralTask.Move && newGrid(f.spec) === grid) return true;
                return onGrid(f.spec, grid);
            },
            describe: describeOf(key)
        };
        if (plain) def.retries = 0;
        return def;
    }

    // fromGrid (optional): the grid of the wave line the general must stand
    // on before it attacks. No satisfied: an attack task already running is
    // not this order's effect. The check is the attack task alone, which the
    // client keeps for the whole battle; a target that is gone proves nothing,
    // since the building lookup also answers null when it cannot read.
    function attack(key, target, fromGrid) {
        var found = null;
        return {
            label:     function () { return 'attack ' + S.core.specialists.label(key) + ' -> ' + target; },
            category:  CATEGORY,
            timeoutMs: ATTACK_TIMEOUT_MS,
            precheck: function () {
                found = null;
                var r = ready(key);
                if (!r.spec) return r.reason;
                // An unreadable member is the passing bridge fault, so the
                // caller retries instead of acting on a wrong reason.
                var units = hasUnits(r.spec);
                if (units === null) return S.core.specialists.UNREADABLE;
                if (!units) return 'no units';
                var at = S.core.army.garrisonGrid(r.spec);
                if (at === null) return S.core.specialists.UNREADABLE;
                if (typeof fromGrid === 'number' && at !== fromGrid) return 'not on line grid ' + fromGrid;
                if (typeof target !== 'number' || !(target > 0)) return 'bad target ' + target;
                S.core.buildings.invalidate();
                var b = S.core.buildings.byGrid(target);
                if (!b) return 'no building at ' + target;
                if (!S.core.buildings.isEnemy(b)) return 'target ' + target + ' not enemy';
                if (!hasPath(r.spec, target)) return 'no path to ' + target;
                found = r.spec;
                S.core.specialists.learn(found, key);
                return null;
            },
            send: function () {
                if (!found) {
                    S.kernel.warn(CATEGORY, 'attack: send without a found general');
                    return false;
                }
                return sendTask(found, S.GeneralTask.Attack, target);
            },
            check: function () {
                var f = S.core.specialists.refind(key);
                return !!f.spec && taskKind(f.spec) === S.GeneralTask.Attack;
            },
            describe: describeOf(key)
        };
    }

    // Absence from the list only counts as success when the baseline saw the
    // general and the same zone is still viewed: another zone has its own
    // specialist list, which never contains this general.
    function leftList(base) {
        if (!base || base.found !== true || typeof base.zoneId !== 'number') return false;
        return S.core.zone.id() === base.zoneId;
    }

    // Back to the star menu. The client also sets a local TravelToStarMenu
    // task after sending, which proves nothing about the server, so no task is
    // set here and the check looks for the end state instead: off the map with
    // an empty army, or gone from a list that read fine after the precheck saw
    // it on the map.
    function star(key) {
        var found = null;
        return {
            label:     function () { return 'star ' + S.core.specialists.label(key); },
            category:  CATEGORY,
            timeoutMs: STAR_TIMEOUT_MS,
            satisfied: function () {
                var f = S.core.specialists.refind(key);
                return !!f.spec && atStar(f.spec);
            },
            precheck: function () {
                found = null;
                var r = ready(key);
                if (!r.spec) return r.reason;
                var g = S.core.army.garrisonGrid(r.spec);
                if (g === null) return S.core.specialists.UNREADABLE;
                if (typeof g !== 'number' || !(g > 0)) return 'not on the map';
                found = r.spec;
                S.core.specialists.learn(found, key);
                return null;
            },
            baseline: function () {
                return { found: true, zoneId: S.core.zone.id() };
            },
            send: function () {
                if (!found) {
                    S.kernel.warn(CATEGORY, 'star: send without a found general');
                    return false;
                }
                // The client passes the cursor's grid along; copied as it is.
                var pos = 0;
                try {
                    var c = gi() ? gi().mCurrentCursor : null;
                    pos = S.kernel.hostRead.call(c, 'GetGridPosition', null, pos);
                } catch (e) {
                    S.kernel.warn(CATEGORY, 'star: GetGridPosition threw:', e);
                }
                return sendTask(found, S.GeneralTask.ToStar, typeof pos === 'number' ? pos : 0);
            },
            check: function (base) {
                var l = S.core.specialists.lookup(key);
                if (!l.ok) return false;
                if (l.spec === null) return leftList(base);
                return atStar(l.spec);
            },
            describe: describeOf(key)
        };
    }

    // Sends a general from the viewed zone to another: home to an adventure
    // (zoneId from S.core.adventures.zoneIdOf), or an adventure back home. The
    // client's battle window uses the same call for Return home. Seen as sent
    // when it left the viewed list, carries the travel task or reports
    // travelling. A send that made no host call reports NOT_SENT, so the caller
    // may try again with no risk of a double send; a host call that threw
    // reports a failed send, since whether it went out is not known.
    function sendToZone(key, zoneId) {
        var found = null;
        return {
            label:     function () { return 'send ' + S.core.specialists.label(key) + ' to zone ' + zoneId; },
            category:  CATEGORY,
            timeoutMs: ZONE_TIMEOUT_MS,
            precheck: function () {
                found = null;
                if (!S.kernel.is.finite(zoneId)) return 'bad zone id ' + zoneId;
                var viewed = S.core.zone.id();
                if (typeof viewed !== 'number') return 'viewed zone unreadable';
                if (viewed === zoneId) return 'already on zone ' + zoneId;
                var r = ready(key);
                if (!r.spec) return r.reason;
                found = r.spec;
                S.core.specialists.learn(found, key);
                return null;
            },
            baseline: function () {
                return { found: true, zoneId: S.core.zone.id() };
            },
            send: function () {
                if (!found) {
                    S.kernel.warn(CATEGORY, 'sendToZone: send without a found general');
                    return S.core.actions.NOT_SENT;
                }
                try {
                    var sm = game.def('com.bluebyte.tso.service::ServiceManager');
                    var inst = S.kernel.hostRead.call(sm, 'getInstance', null, null);
                    var specService = inst ? inst.specialist : null;
                    var sendToZone = S.kernel.hostRead.fn(specService, 'sendToZone');
                    if (!sendToZone) {
                        S.kernel.warn(CATEGORY, 'sendToZone: ServiceManager.specialist unavailable');
                        return S.core.actions.NOT_SENT;
                    }
                    // The host call bypasses packets.js, so the packet record and
                    // the journal are told here, once the call is certain.
                    if (S.core.packets && typeof S.core.packets.noteSend === 'function') {
                        S.core.packets.noteSend({ kind: S.SendKind.ToZone, zone: zoneId });
                    }
                    sendToZone.call(specService, found, zoneId);
                    return true;
                } catch (e) {
                    S.kernel.warn(CATEGORY, 'sendToZone threw:', e);
                    return false;
                }
            },
            check: function (base) {
                var l = S.core.specialists.lookup(key);
                if (!l.ok) return false;
                if (l.spec === null) return leftList(base);
                if (taskKind(l.spec) === S.GeneralTask.TravelToZone) return true;
                return S.core.army.isTravelling(l.spec) === true;
            },
            describe: describeOf(key)
        };
    }

    S.core.specialists.orders = {
        RAW_CODES:         RAW_CODES,
        PLACE_CODES:       PLACE_CODES,
        MOVE_TIMEOUT_MS:   MOVE_TIMEOUT_MS,
        WALK_TIMEOUT_MS:   WALK_TIMEOUT_MS,
        ATTACK_TIMEOUT_MS: ATTACK_TIMEOUT_MS,
        STAR_TIMEOUT_MS:   STAR_TIMEOUT_MS,
        ZONE_TIMEOUT_MS:   ZONE_TIMEOUT_MS,
        rawTaskType:       rawTaskType,
        taskKind:          taskKind,
        newGrid:           newGrid,
        remaining:         remaining,
        rawRemainingTime:  rawRemainingTime,
        rawGeneralState:   rawGeneralState,
        isPlaceable:       isPlaceable,
        placeCode:         placeCode,
        placeCodeName:     placeCodeName,
        placeCodeText:     placeCodeText,
        hasPath:           hasPath,
        sendTask:          sendTask,
        move:              move,
        attack:            attack,
        star:              star,
        sendToZone:        sendToZone
    };

}(Steward));
