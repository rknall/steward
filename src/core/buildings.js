/*
 * Building search, listing, and state predicates.
 *
 * Returns raw game objects — modules read fields via the helpers below or
 * via GetBuildingName_string() / GetGrid() directly.
 *
 * Buff eligibility: buffState reads every raw fact, buffBlock turns it into
 * null (eligible) or the first reason a production buff must not be applied;
 * a queue building without ResourceCreation is producing when its queue says so.
 * The upgrade state (upgrading), level (levelOf) and permission (isUpgradable,
 * upgradeBlock with its reason) answer null when the read failed, never a guessed false.
 *
 * Cache: there is no snapshot across ticks. list, byPredicate, listMines,
 * collectiblesByName, readable and the byName/byGrid fallbacks read the
 * buildings.list source, which is memoized only inside a read pass and per
 * viewed zone id, so a zone switch or the next pass reads the host again and a
 * failed read is never kept as an empty list. Outside a pass every call reads
 * live. listRead() tells "no buildings" (ok, empty) from "could not read"
 * (unreadable) and "no zone yet" (notReady); falsy vector slots are skipped and
 * do not make the list partial, since nothing shows a hole hides a building.
 * opts.zone always reads that zone live. invalidate() drops the open pass's
 * building reads so a caller that just changed the map reads it fresh; outside
 * a pass it has nothing to drop. byName answers inside a pass from one name
 * index per zone. Every byName result carries the asked-for name, whatever
 * source it came from.
 *
 * Empty grids: occupantRead(grid) is the only proof that a grid is empty. It is
 * ok only on a readable non-empty list whose answer agrees with the host's grid
 * lookup; byGrid's null proves nothing, since either source alone can miss a
 * building on a map that is still filling. nonEmptyListRead() holds the one
 * "ok and non-empty" rule that readable() and occupantRead() share.
 */

(function (S) {

    var R = S.kernel.read;
    var lastGapLog = {};     // last logged name-index gap per building name
    var lastIndexErr = {};   // last logged name-index error text per building name
    var lastForeignLog = {}; // last logged foreign name-index hits per building name
    var lastDisagree = {};   // last logged list/lookup disagreement per grid

    // GetProductionState() value of a building that is working. MISSING_INPUT_STATE,
    // 2 (warehouse full) and 5 (stopped) must not take a buff.
    var PRODUCING_STATE = 0;

    // switched on but an input is missing; such a building does not produce
    var MISSING_INPUT_STATE = 1;

    // Optional host methods that say a building cannot take a buff right now.
    // Feature-detected: buffState records whether each exists.
    var DESTRUCTION_METHOD = 'IsInDestruction';
    var UPGRADE_METHOD = 'IsUpgradeInProgress';
    var BUFF_BLOCKERS = [
        { method: UPGRADE_METHOD, reason: 'upgrading' },
        { method: 'IsInConstructionMode', reason: 'under construction' },
        { method: DESTRUCTION_METHOD, reason: 'being destroyed' }
    ];

    // Optional host flags that also mean an upgrade cannot be started now. They
    // are not buff blockers, so they stay out of BUFF_BLOCKERS. Feature-detected:
    // a missing one is skipped, a throwing one is unreadable.
    var UPGRADE_BUSY_FLAGS = [
        { method: 'IsUpgradeInitiated', reason: 'upgrade initiated' },
        { method: 'IsWaitForCommand', reason: 'waiting for command' }
    ];
    var UPGRADING_REASON = 'already upgrading';
    // Reasons of the upgrade verdict: only the cost blocks, or the game refuses.
    var UPGRADE_COST_REASON = 'not enough resources';
    var UPGRADE_REFUSED_REASON = 'upgrade not allowed';

    // Whether a blocker method the build does not have blocks the building.
    // Off: production state 0 already excludes a building under construction.
    var MISSING_BLOCKER_BLOCKS = false;

    // Building name without its level digit. The S.C.R.A.P.P.E.R. takes only
    // the buffs that name it, and the game refused every other one, so it is
    // ruled out even if its flags read otherwise.
    var STAR_EXTRACTOR = 'StarfallStarExtractor';

    function currentZone(zoneOverride) {
        if (zoneOverride) return zoneOverride;
        return S.core.zone.current();
    }

    // The zone's buildings, or null when the list cannot be read: no street
    // map, no vector, a vector without a numeric length, or a throw. Falsy
    // slots are skipped.
    function readList(zone) {
        if (!zone) return null;
        try {
            var sdm = zone.mStreetDataMap;
            if (!sdm) return null;

            var src = null;
            var getBuildings = S.kernel.hostRead.fn(sdm, 'GetBuildings_vector');
            if (getBuildings) {
                src = getBuildings.call(sdm);
            } else if (sdm.mBuildingContainer) {
                src = sdm.mBuildingContainer;
            }
            var arr = S.kernel.hostRead.list(src);
            if (!arr) return null;

            var out = [];
            for (var i = 0; i < arr.length; i++) {
                var b = arr[i];
                if (b) out.push(b);
            }
            return out;
        } catch (e) {
            S.kernel.warn('buildings', 'readList threw:', e);
            return null;
        }
    }

    // Callers that only want an array keep their contract: a failure is [].
    function readAllFromZone(zone) {
        return readList(zone) || [];
    }

    R.source('buildings.list', {
        scope: 'zone',
        read: function (arg, ctx) {
            var z = ctx.zone || currentZone();
            if (!z) return R.notReady('no zone', ctx.zoneId);
            var l = readList(z);
            if (l === null) return R.unreadable('building list unreadable', ctx.zoneId);
            return R.ok(l, ctx.zoneId);
        }
    });

    function listRead(opts) {
        return R.get('buildings.list', undefined, opts);
    }

    // The array behind the listing helpers. A memoized value is shared for
    // the pass, so callers copy or filter it and never change it in place.
    function readAll(opts) {
        if (opts && opts.zone) return readAllFromZone(opts.zone);
        return listRead().value || [];
    }

    // Drops this pass's building reads (list and name index), so the next
    // read asks the host again. Outside a pass nothing is memoized.
    function invalidate() {
        S.kernel.hostRead.forget('read.buildings.');
        S.kernel.hostRead.forget('buildings.');
    }

    // True when the viewed zone's building list was read completely and holds
    // anything. byGrid returns null for a missing zone, so a building's absence
    // only means something on a non-empty list. The caller checks that the
    // viewed zone is the one it means.
    function readable() {
        return R.isOk(nonEmptyListRead());
    }

    // The building list as a read that proves something: ok only when it is
    // readable and holds a building. An empty list is never proof of anything,
    // since a map still filling after a jump reads as empty. This is the one home
    // of that rule; every "list is usable" check goes through it.
    function nonEmptyListRead() {
        var lr = listRead();
        if (R.isOk(lr) && !lr.value.length) {
            var e = R.unreadable('building list empty', lr.zoneId);
            e.epoch = lr.epoch;
            return e;
        }
        return lr;
    }

    // The host's own answer for a grid, kept in one place so a renamed host
    // method or a different null convention is fixed once. has is false when the
    // host offers no lookup; a throw from the host propagates to the caller.
    function gridLookup(targetGrid) {
        var g = typeof game !== 'undefined' ? game : null;
        var zone = g ? g.zone : null;
        var lookup = S.kernel.hostRead.fn(zone, 'GetBuildingFromGridPosition');
        if (lookup) {
            return { has: true, value: lookup.call(zone, targetGrid) || null };
        }
        return { has: false, value: null };
    }

    // Whether the grid holds a building, as a read that can be trusted: ok with
    // the building or null for an empty grid, notReady/unreadable otherwise.
    // The list and the host's grid lookup must agree about the grid; either
    // one alone can miss a building while the map is still filling.
    function occupantRead(targetGrid) {
        var lr = nonEmptyListRead();
        if (!R.isOk(lr)) return lr;

        var fromList = null;
        for (var i = 0; i < lr.value.length; i++) {
            if (grid(lr.value[i]) === targetGrid) { fromList = lr.value[i]; break; }
        }

        var hasFast = false;
        var fast = null;
        try {
            var gl = gridLookup(targetGrid);
            hasFast = gl.has;
            fast = gl.value;
        } catch (e) {
            var u = R.unreadable('grid lookup threw: ' + R.message(e), lr.zoneId);
            u.epoch = lr.epoch;
            return u;
        }

        var key = String(targetGrid);
        if (hasFast && (!!fast) !== (!!fromList)) {
            var sig = (fromList ? name(fromList) : 'empty') + '/' + (fast ? name(fast) : 'empty');
            if (lastDisagree[key] !== sig) {
                lastDisagree[key] = sig;
                S.kernel.debug('buildings', 'grid ' + targetGrid +
                    ': building list and grid lookup disagree (list ' +
                    (fromList ? name(fromList) : 'empty') + ', lookup ' +
                    (fast ? name(fast) : 'empty') + ')');
            }
            var n = R.notReady('building list and grid lookup disagree', lr.zoneId);
            n.epoch = lr.epoch;
            return n;
        }
        delete lastDisagree[key];

        var ok = R.ok(fromList || fast, lr.zoneId);
        ok.epoch = lr.epoch;
        return ok;
    }

    function name(b) {
        if (!b) return '';
        try {
            var v = S.kernel.hostRead.call(b, 'GetBuildingName_string');
            return v === undefined ? '' : v;
        } catch (e) { return ''; }
    }

    function grid(b) {
        if (!b) return null;
        try {
            var v = S.kernel.hostRead.call(b, 'GetGrid');
            return v === undefined ? null : v;
        } catch (e) { return null; }
    }

    function level(b) {
        if (!b) return 0;
        try {
            var v = S.kernel.hostRead.call(b, 'GetUpgradeLevel');
            return v === undefined ? 0 : v;
        } catch (e) { return 0; }
    }

    // The upgrade level, or null when it cannot be read, for a caller that
    // must not show an unread level as 0.
    function levelOf(b) {
        if (!b) return null;
        try {
            var v = S.kernel.hostRead.call(b, 'GetUpgradeLevel');
            return (typeof v === 'number' && isFinite(v)) ? v : null;
        } catch (e) { return null; }
    }

    function playerId(b) {
        if (!b) return null;
        try {
            var v = S.kernel.hostRead.call(b, 'getPlayerID');
            return v === undefined ? null : v;
        } catch (e) { return null; }
    }

    function goContainer(b) {
        if (!b) return null;
        try {
            var v = S.kernel.hostRead.call(b, 'GetGOContainer');
            return v === undefined ? null : v;
        } catch (e) { return null; }
    }

    // Whether the building is a workyard, the kind a buff's Workyard target
    // stands for: null when its container or that field could not be read. The
    // only place that knows the host's word for it.
    function isWorkyard(b) {
        var c = goContainer(b);
        if (!c) return null;
        try {
            var ui = c.ui;
            return typeof ui === 'string' ? ui === 'workyard' : null;
        } catch (e) { return null; }
    }

    // True while the host still lets the object be clicked. A clicked map
    // object drops this flag, so it is the positive sign that a click landed.
    function isSelectable(b) {
        if (!b) return false;
        try { return b.mIsSelectable === true; }
        catch (e) { return false; }
    }

    function isMine(b) { return playerId(b) === 0; }

    function isEnemy(b) {
        if (playerId(b) === -1) return true;
        var c = goContainer(b);
        return !!(c && c.ui === 'enemy');
    }

    function isAttackable(b) {
        var c = goContainer(b);
        return !!(c && c.mIsAttackable && !c.mIsLeaderCamp);
    }

    function hasArmy(b) {
        if (!b) return false;
        try {
            var a = S.kernel.hostRead.call(b, 'GetArmy');
            return !!(a && S.kernel.hostRead.call(a, 'HasUnits'));
        } catch (e) { return false; }
    }

    // The upgrade verdict: false when the host allows the upgrade now, a reason
    // string when it does not, null when that cannot be read. IsUpgradeAllowed(true)
    // includes the upgrade's cost; only when it says no is IsUpgradeAllowed(false),
    // which leaves the cost out, read to tell missing resources from a refusal
    // (top level, event lock). A second read that fails still refuses, only
    // without the resources reason.
    function upgradeBlock(b) {
        if (!b) return null;
        var allowed;
        try {
            allowed = S.kernel.hostRead.fn(b, 'IsUpgradeAllowed');
            if (!allowed) return null;
            if (allowed.call(b, true)) return false;
        } catch (e) { return null; }
        try {
            if (allowed.call(b, false)) return UPGRADE_COST_REASON;
        } catch (e2) { /* refused either way; only the reason is lost */ }
        return UPGRADE_REFUSED_REASON;
    }

    // True/false as the host answers, null when that cannot be read (no building,
    // no such method, a throw). Callers test === true / === false, never truthiness.
    function isUpgradable(b) {
        var bl = upgradeBlock(b);
        return bl === null ? null : bl === false;
    }

    function isCollectible(b) {
        if (!b) return false;
        try {
            if (typeof game === 'undefined' || !game.def) return false;
            var cm = game.def('Collections::CollectionsManager');
            if (!cm) return false;
            var getInstance = S.kernel.hostRead.fn(cm, 'getInstance');
            var inst = getInstance ? getInstance.call(cm) : cm;
            var collectible = S.kernel.hostRead.fn(inst, 'getBuildingIsCollectible');
            if (collectible) {
                return !!collectible.call(inst, name(b));
            }
        } catch (e) { /* swallow */ }
        return false;
    }

    function matchesType(b, type) {
        // type may be either an internal building name (Steward.Building.Foo
        // value) or an array of names.
        var n = name(b);
        if (!n) return false;
        if (type && typeof type === 'string') return n === type;
        if (type && type.length) {
            for (var i = 0; i < type.length; i++) {
                if (n === type[i]) return true;
            }
        }
        return false;
    }

    function list(opts) {
        opts = opts || {};
        var src = readAll(opts);
        if (!opts.type) return src.slice();
        var out = [];
        for (var i = 0; i < src.length; i++) {
            if (matchesType(src[i], opts.type)) out.push(src[i]);
        }
        return out;
    }

    // Buildings of the zone named targetName, as { b, grid } entries. Inside a
    // read pass byName scans the zone once for all names and answers from that
    // index; outside a pass it filters a fresh read, so a caller without a pass
    // sees no memo. The grid is read right after the name of the same object,
    // so a later read through the held object never stands in for the value
    // the scan saw. The cached arrays and entries are shared within the pass
    // and must never be changed by a caller.
    function sameNamed(z, targetName) {
        if (!S.kernel.hostRead.inPass()) {
            var all = readAllFromZone(z);
            var out = [];
            for (var i = 0; i < all.length; i++) {
                if (name(all[i]) !== targetName) continue;
                out.push({ b: all[i], grid: grid(all[i]) });
            }
            return out;
        }
        // Keyed by zone id so a zone switch inside a pass never answers from
        // the index of the island viewed before.
        var index = S.kernel.hostRead.cached('buildings.nameIndex|' + S.core.zone.id(), function () {
            var map = {};
            var src = readAllFromZone(z);
            for (var j = 0; j < src.length; j++) {
                var n = name(src[j]);
                if (!n) continue;
                var g = grid(src[j]);
                if (!Object.prototype.hasOwnProperty.call(map, n)) map[n] = [];
                map[n].push({ b: src[j], grid: g });
            }
            return map;
        });
        return Object.prototype.hasOwnProperty.call(index, targetName) ? index[targetName] : [];
    }

    function byName(targetName, opts) {
        opts = opts || {};
        // Fast path: ask the host's named lookup, then merge in the building
        // list. Neither source is complete: the name index can omit a whole
        // type that GetBuildings_vector holds, and the building list omits
        // masons that the name index holds. The result is the union, deduped
        // by grid. The list comes from the same zone as the index: read live
        // outside a pass, from the pass's name index of that zone inside one.
        // The host index can also return buildings of other names, so each hit
        // is kept only when its own name is the one asked for.
        // When opts.reads is an array, byName pushes one record per returned
        // building, in return order: { b, grid, name, path }. grid is the value
        // read together with the name when the building was matched, and path
        // names the source that answered it ('index', 'list' or 'scan'). A
        // caller can then decide on what was read once instead of reading the
        // held object again, and say where a wrong building came from. A hit
        // without a readable grid is recorded with grid null.
        var reads = (opts.reads && typeof opts.reads.push === 'function') ? opts.reads : null;
        if (!opts.zone) {
            var z = null;
            try { z = S.core.zone.current(); } catch (e0) { z = null; }
            var sdm = z ? z.mStreetDataMap : null;
            var byNameFn = S.kernel.hostRead.fn(sdm, 'getBuildingsByName_vector');
            if (byNameFn) {
                // hitGrids runs parallel to hits: the grid read right after
                // each hit's name, null when it could not be read.
                var hits = [];
                var hitGrids = [];
                var foreign = 0;
                var foreignNames = [];
                try {
                    var v = byNameFn.call(sdm, targetName);
                    var arr = S.kernel.hostRead.list(v) || [];
                    for (var i = 0; i < arr.length; i++) {
                        if (!arr[i]) continue;
                        var hn = name(arr[i]);
                        if (hn === targetName) {
                            var hg = grid(arr[i]);
                            hits.push(arr[i]);
                            hitGrids.push(hg);
                        } else {
                            foreign++;
                            if (foreignNames.length < 3) foreignNames.push(hn || '?');
                        }
                    }
                } catch (e) {
                    hits = [];
                    hitGrids = [];
                    foreign = 0;
                    foreignNames = [];
                    // Log a failing index only when its error text changes,
                    // so a render loop stays quiet.
                    try {
                        var msg = S.kernel.read.message(e);
                        if (lastIndexErr[targetName] !== msg) {
                            lastIndexErr[targetName] = msg;
                            S.kernel.debug('buildings', 'byName ' + targetName +
                                ': name index threw: ' + msg);
                        }
                    } catch (e3) { /* logging never breaks the read */ }
                }

                // Log dropped foreign hits only when they change so a render
                // loop stays quiet.
                try {
                    if (foreign > 0) {
                        var fsig = foreign + ':' + foreignNames.join(',');
                        if (lastForeignLog[targetName] !== fsig) {
                            lastForeignLog[targetName] = fsig;
                            S.kernel.debug('buildings', 'byName ' + targetName +
                                ': name index returned ' + foreign +
                                ' building(s) of another name (' +
                                foreignNames.join(', ') + '), dropped');
                        }
                    } else {
                        delete lastForeignLog[targetName];
                    }
                } catch (e4) { /* logging never breaks the read */ }

                var seen = {};
                for (var h = 0; h < hitGrids.length; h++) {
                    if (hitGrids[h] !== null) seen[hitGrids[h]] = true;
                }
                var indexCount = hits.length;
                var same = sameNamed(z, targetName);
                var extras = 0;
                for (var k = 0; k < same.length; k++) {
                    var b = same[k].b;
                    var bg = same[k].grid;
                    if (bg !== null) {
                        if (Object.prototype.hasOwnProperty.call(seen, bg)) continue;
                        seen[bg] = true;
                    } else if (hits.indexOf(b) !== -1) {
                        continue;
                    }
                    hits.push(b);
                    hitGrids.push(bg);
                    extras++;
                }
                if (reads) {
                    for (var r = 0; r < hits.length; r++) {
                        reads.push({
                            b: hits[r],
                            grid: hitGrids[r],
                            name: targetName,
                            path: r < indexCount ? 'index' : 'list'
                        });
                    }
                }
                // Log a gap only when it changes so a render loop stays quiet.
                try {
                    if (extras > 0) {
                        var sig = (hits.length - extras) + '/' + extras;
                        if (lastGapLog[targetName] !== sig) {
                            lastGapLog[targetName] = sig;
                            S.kernel.debug('buildings', 'byName ' + targetName +
                                ': name index returned ' + (hits.length - extras) +
                                ', building list added ' + extras);
                        }
                    } else {
                        delete lastGapLog[targetName];
                    }
                } catch (e2) { /* logging never breaks the read */ }
                return hits;
            }
        }
        var src = readAll(opts);
        var out = [];
        for (var j = 0; j < src.length; j++) {
            if (name(src[j]) !== targetName) continue;
            out.push(src[j]);
            if (reads) {
                var sg = grid(src[j]);
                reads.push({ b: src[j], grid: sg, name: targetName, path: 'scan' });
            }
        }
        return out;
    }

    function byGrid(targetGrid, opts) {
        opts = opts || {};
        if (!opts.zone) {
            // Fast path: ask the game directly when on the current zone.
            try {
                var gl = gridLookup(targetGrid);
                if (gl.has) return gl.value;
            } catch (e) { /* fall through */ }
        }
        var src = readAll(opts);
        for (var i = 0; i < src.length; i++) {
            if (grid(src[i]) === targetGrid) return src[i];
        }
        return null;
    }

    function byPredicate(fn, opts) {
        opts = opts || {};
        var src = readAll(opts);
        var out = [];
        for (var i = 0; i < src.length; i++) {
            try { if (fn(src[i])) out.push(src[i]); }
            catch (e) { /* skip */ }
        }
        return out;
    }

    function listMines(opts) {
        return byPredicate(function (b) {
            var n = name(b);
            return typeof n === 'string' && n.indexOf('Mine') > -1;
        }, opts);
    }

    // Group every collectible building on the zone by display name and
    // count occurrences. Returns [{ name, count }] sorted by count desc
    // then by name. Used by the dashboard's Collect Pickups section, but
    // intentionally lives here so any module ("how much is on the ground
    // right now") can consume the same query without re-implementing the
    // walk + filter + group.
    function collectiblesByName(opts) {
        opts = opts || {};
        var src = readAll(opts);
        var groups = {};
        for (var i = 0; i < src.length; i++) {
            if (!isCollectible(src[i])) continue;
            var n = name(src[i]);
            if (!n) continue;
            groups[n] = (groups[n] || 0) + 1;
        }
        var out = [];
        var keys = Object.keys(groups);
        for (var k = 0; k < keys.length; k++) {
            out.push({ name: keys[k], count: groups[keys[k]] });
        }
        out.sort(function (a, b) {
            if (b.count !== a.count) return b.count - a.count;
            return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
        });
        return out;
    }

    // Resource-creation definition of a building type from the economy
    // definitions, or null when the host cannot answer. Shared by every
    // accessor that reads per-type production data, so there is one lookup path.
    function creationDef(buildingName) {
        try {
            if (typeof game === 'undefined' || !game.def) return null;
            var econ = game.def('ServerState::gEconomics');
            var creation = S.kernel.hostRead.fn(econ, 'GetResourcesCreationDefinitionForBuilding');
            if (!creation) return null;
            return creation.call(econ, buildingName) || null;
        } catch (e) {
            return null;
        }
    }

    // Seconds per produced unit, read from the economy definition rather than
    // from a placed building, so it is available for any building type even when
    // none is on the current island. Mirrors how autoTSO derives production time.
    // Returns null when the host cannot answer, so callers can fall back safely.
    function workTime(buildingName) {
        var def = creationDef(buildingName);
        if (!def) return null;
        var wt = def.workTime;
        return (typeof wt === 'number' && wt > 0) ? wt : null;
    }

    // Units delivered per production cycle before any buff (amountRemoved),
    // or null when the definition is unavailable.
    function amountPerCycle(buildingName) {
        var def = creationDef(buildingName);
        if (!def) return null;
        var a = def.amountRemoved;
        return (typeof a === 'number' && a > 0) ? a : null;
    }

    // Factor the host applies to a delivery, buffs included. Null when missing.
    function outputFactor(b) {
        if (!b) return null;
        try {
            var getFactor = S.kernel.hostRead.fn(b, 'GetResourceOutputFactor');
            if (!getFactor) return null;
            var f = getFactor.call(b);
            return (typeof f === 'number' && f > 0) ? f : null;
        } catch (e) { return null; }
    }

    // Unbuffed factor from the upgrade level. The host truncates it to an
    // integer before applying buffs, so do the same.
    function baseOutputFactor(b) {
        if (!b) return null;
        try {
            var getExact = S.kernel.hostRead.fn(b, 'GetExactOutputFactor');
            if (!getExact) return null;
            var f = Math.floor(getExact.call(b));
            return (typeof f === 'number' && f > 0) ? f : null;
        } catch (e) { return null; }
    }

    // Host game clock. Same time base as buff start times; not epoch, so only
    // differences against it are meaningful.
    function clientTime() {
        try {
            if (typeof swmmo === 'undefined' || !swmmo) return null;
            var gi = swmmo.application && swmmo.application.mGameInterface;
            var getTime = S.kernel.hostRead.fn(gi, 'GetClientTime');
            if (!getTime) return null;
            var t = getTime.call(gi);
            return typeof t === 'number' ? t : null;
        } catch (e) { return null; }
    }

    // knownDef spares a second read of the definition when the caller has it.
    // Milliseconds left on one buff appliance (duration minus elapsed time, as
    // the client's own time-left label does), or null when it has run out or
    // the host cannot answer.
    function applianceRemainingMs(a, now, knownDef) {
        try {
            if (!a) return null;
            var def = knownDef || S.kernel.hostRead.call(a, 'GetBuffDefinition');
            if (!S.kernel.is.hostObject(def, ['getDuration']) ||
                !S.kernel.is.hostObject(a, ['GetApplicanceMode', 'GetStartTime'])) return null;
            // The guard only picks the fallback; each member is read once more
            // for its call, and one that vanished since fails the number check.
            var H = S.kernel.hostRead;
            var left = H.call(def, 'getDuration', [H.call(a, 'GetApplicanceMode')]) -
                (now - H.call(a, 'GetStartTime'));
            return (typeof left === 'number' && left > 0) ? left : null;
        } catch (e) { return null; }
    }

    // Milliseconds left on one buff appliance if it raises output, else null.
    function applianceOutputRemainingMs(a, now) {
        try {
            var getDef = S.kernel.hostRead.fn(a, 'GetBuffDefinition');
            if (!getDef) return null;
            var def = getDef.call(a);
            var percent = S.kernel.hostRead.fn(def, 'getProductivityOutputPercent');
            if (!percent) return null;
            if (!(percent.call(def) > 100)) return null;
        } catch (e) { return null; }
        return applianceRemainingMs(a, now);
    }

    // Remaining milliseconds of the shortest active output buff on a building,
    // or null when none is running or the clock/host cannot answer.
    function buffRemainingMs(b) {
        if (!b) return null;
        var now = clientTime();
        if (now === null) return null;
        var best = null;
        var v = null;
        try { v = b.mBuffs_vector; } catch (e) { v = null; }
        var arr = S.kernel.hostRead.list(v) || [];
        for (var i = 0; i < arr.length; i++) {
            var left = applianceOutputRemainingMs(arr[i], now);
            if (left !== null && (best === null || left < best)) best = left;
        }
        if (best === null) {
            var single = null;
            try { single = b.productionBuff; } catch (e2) { single = null; }
            best = applianceOutputRemainingMs(single, now);
        }
        return best;
    }

    // The GetProductionState() number of a building, or null when there is no
    // building, a method is missing, a call throws or the value is not a number.
    function productionState(b) {
        if (!b) return null;
        try {
            var rc = S.kernel.hostRead.call(b, 'GetResourceCreation');
            if (!rc) return null;
            var ps = S.kernel.hostRead.call(rc, 'GetProductionState');
            return (typeof ps === 'number') ? ps : null;
        } catch (e) { return null; }
    }

    // The grid of the deposit the host links the building to
    // (GetResourceCreation().GetDepositBuildingGridPos()), or null when it
    // cannot be read or is not a number > 0.
    function depositGrid(b) {
        if (!b) return null;
        try {
            var rc = S.kernel.hostRead.call(b, 'GetResourceCreation');
            if (!rc) return null;
            var g = S.kernel.hostRead.call(rc, 'GetDepositBuildingGridPos');
            return (S.kernel.is.finite(g) && g > 0) ? g : null;
        } catch (e) { return null; }
    }

    // True when the building has no ResourceCreation: the method is missing or
    // answers nothing. False when it answers an object or the call throws, so a
    // throwing read stays unreadable instead of passing for a queue building.
    function noResourceCreation(b) {
        try { return !S.kernel.hostRead.call(b, 'GetResourceCreation'); }
        catch (e) { return false; }
    }

    // Whether the building works without taking anything from its deposit (an
    // endless mine: amountRemoved 0), so the game refuses a refill there. False for
    // a building without a ResourceCreation, which draws on no deposit; null when
    // the definition cannot be read.
    function takesNothing(b) {
        if (noResourceCreation(b)) return false;
        try {
            var def = creationDef(name(b));
            var a = def ? def.amountRemoved : null;
            if (a === 0) return true;
            return (S.kernel.is.finite(a) && a > 0) ? false : null;
        } catch (e) { return null; }
    }

    // Whether a queue building is producing, from the production core's queue
    // reader, looked up at call time because that core loads after this file.
    // True or false; null when the reader is missing, throws or answers
    // anything else.
    function queueProducing(b) {
        try {
            var P = S.core.production;
            if (!P || typeof P.producing !== 'function') return null;
            var v = P.producing(b);
            return (v === true || v === false) ? v : null;
        } catch (e) { return null; }
    }

    // One optional host flag: present tells a missing method from one that
    // threw (value null), so every caller reads such flags the same way.
    function flagRead(b, m) {
        var f = S.kernel.hostRead.fn(b, m);
        var value = null;
        if (f) {
            try { value = !!f.call(b); } catch (e) { value = null; }
        }
        return { method: m, present: f !== null, value: value };
    }

    // The host flags that decide whether a workyard takes a general buff.
    function workyardBuffFlags(b) {
        return {
            buffable:    flagRead(b, 'IsBuffable'),
            levelTooLow: flagRead(b, 'IsProductionLevelTooLow')
        };
    }

    // Whether a workyard takes a buff that reaches it only as "every workyard":
    // true, false, or null when a flag threw and no other one refuses. The
    // client applies such a buff only to a building that is buffable and whose
    // production level is not too low. A method the build does not have does
    // not count. A buff that names the building (or its group) skips this rule
    // in the client, so it must not be asked here.
    function takesWorkyardBuff(b) {
        if (String(name(b)).indexOf(STAR_EXTRACTOR) === 0) return false;
        var f = workyardBuffFlags(b);
        if (f.buffable.value === false || f.levelTooLow.value === true) return false;
        if (f.buffable.present && f.buffable.value === null) return null;
        if (f.levelTooLow.present && f.levelTooLow.value === null) return null;
        return true;
    }

    // Every raw read that decides whether a production buff may be applied.
    // Unknown facts are null; presence flags tell a missing optional method
    // from one that threw. queueBuilding is a shape fact only: no production
    // state, a productionQueue and no ResourceCreation. No queue is read here,
    // since many callers read this state in any zone. Null for no building.
    function buffState(b) {
        if (!b) return null;
        var st = { productionBuff: null, buffsVector: null, productionState: null,
            queueBuilding: false, blockers: [] };
        try { st.productionBuff = b.productionBuff ? true : false; }
        catch (e) { st.productionBuff = null; }
        try {
            var v = b.mBuffs_vector;
            st.buffsVector = (v && typeof v.length === 'number') ? v.length : null;
        } catch (e2) { st.buffsVector = null; }
        st.productionState = productionState(b);
        if (st.productionState === null) {
            var hasQueue = false;
            try { hasQueue = !!b.productionQueue; } catch (e3) { hasQueue = false; }
            st.queueBuilding = hasQueue && noResourceCreation(b);
        }
        for (var i = 0; i < BUFF_BLOCKERS.length; i++) {
            st.blockers.push(flagRead(b, BUFF_BLOCKERS[i].method));
        }
        return st;
    }

    // The blockers entry of a buffState for one method, or null.
    function blockerOf(st, method) {
        for (var i = 0; i < st.blockers.length; i++) {
            if (st.blockers[i].method === method) return st.blockers[i];
        }
        return null;
    }

    // Null when the building may take a production buff, else the first reason
    // it may not.
    function buffBlock(b) {
        var st = buffState(b);
        if (!st) return 'no building';
        if (st.productionBuff === null) return 'buff state unreadable';
        if (st.productionBuff) return 'already buffed';
        return workBlockOf(b, st);
    }

    // buffBlock without the building's own buff: null when the building is
    // producing and nothing blocks it, else the first reason. For a zone buff,
    // which the game keeps on the zone and not on the building.
    function workBlock(b) {
        var st = buffState(b);
        return st ? workBlockOf(b, st) : 'no building';
    }

    // The part of buffBlock that both share, on a state already read.
    function workBlockOf(b, st) {
        if (st.queueBuilding) {
            // A queue building has no production state; its queue tells
            // whether it is producing. Read only now, after the cheaper checks.
            var q = queueProducing(b);
            if (q === null) return 'queue state unreadable';
            if (!q) return 'queue not producing';
        } else if (st.productionState === null) {
            return 'production state unreadable';
        } else if (st.productionState !== PRODUCING_STATE) {
            return 'not producing (state ' + st.productionState + ')';
        }
        for (var i = 0; i < st.blockers.length; i++) {
            var bl = st.blockers[i];
            if (bl.present) {
                if (bl.value === null) return bl.method + ' unreadable';
                if (bl.value) return BUFF_BLOCKERS[i].reason;
            } else if (MISSING_BLOCKER_BLOCKS) {
                return bl.method + ' missing';
            }
        }
        return null;
    }

    // True when the building is being destroyed, false when it is not or the host
    // has no such method, null when there is no building or the method is present
    // but its call fails. Callers usually only log this, since a designed flow
    // can send to a building that is coming down; a destroy command (core
    // deposits removeDepleted) refuses on it so a building is never destroyed
    // twice.
    function inDestruction(b) {
        var st = buffState(b);
        if (!st) return null;
        var bl = blockerOf(st, DESTRUCTION_METHOD);
        if (!bl || !bl.present) return false;
        if (bl.value === null) return null;
        return bl.value ? true : false;
    }

    // True when the building is upgrading, false when it is not, null when there
    // is no building, the host has no such method or its call fails. Unlike
    // inDestruction a missing method is null: a caller that sends an upgrade
    // needs a positive "not upgrading", never a guess.
    function upgrading(b) {
        var st = buffState(b);
        if (!st) return null;
        var bl = blockerOf(st, UPGRADE_METHOD);
        if (!bl || !bl.present) return null;
        if (bl.value === null) return null;
        return bl.value ? true : false;
    }

    // The gate before an upgrade is sent: false when an upgrade may start, a
    // reason string when the building is busy, null when it cannot be told.
    // A missing or throwing IsUpgradeInProgress stays unreadable (never a
    // positive "idle"); the optional flags are skipped when absent, and a
    // throwing one reads as unreadable so the caller waits.
    function upgradeBusy(b) {
        var up = upgrading(b);
        if (up === null) return null;
        if (up) return UPGRADING_REASON;
        for (var i = 0; i < UPGRADE_BUSY_FLAGS.length; i++) {
            var fr = flagRead(b, UPGRADE_BUSY_FLAGS[i].method);
            if (!fr.present) continue;
            if (fr.value === null) return null;
            if (fr.value) return UPGRADE_BUSY_FLAGS[i].reason;
        }
        return false;
    }

    // True/false when the building shows a running production buff, null when
    // the host cannot answer.
    function hasProductionBuff(b) {
        var st = buffState(b);
        return st ? st.productionBuff : null;
    }

    // { name, remainingMs } of the running production buff, null without one.
    function productionBuffInfo(b) {
        if (!b) return null;
        var a = null;
        var def = null;
        try { a = b.productionBuff || null; } catch (e) { a = null; }
        if (!a) return null;
        var nm = null;
        try {
            def = S.kernel.hostRead.call(a, 'GetBuffDefinition') || null;
            if (def) {
                var readers = ['GetName_string', 'GetBuffName_string'];
                for (var i = 0; i < readers.length && nm === null; i++) {
                    var v = S.kernel.hostRead.call(def, readers[i]);
                    if (typeof v === 'string') nm = v;
                }
                if (nm === null && typeof def.name === 'string') nm = def.name;
            }
        } catch (e2) { /* name stays null */ }
        return { name: nm, remainingMs: applianceRemainingMs(a, clientTime(), def) };
    }

    S.core.buildings = {
        // listing
        list:               list,
        byName:             byName,
        byGrid:             byGrid,
        byPredicate:        byPredicate,
        listMines:          listMines,
        collectiblesByName: collectiblesByName,
        listRead:           listRead,
        invalidate:         invalidate,
        readable:           readable,
        nonEmptyListRead:   nonEmptyListRead,
        occupantRead:       occupantRead,

        // accessors
        name:         name,
        grid:         grid,
        level:        level,
        levelOf:      levelOf,
        playerId:     playerId,
        workTime:     workTime,
        amountPerCycle:    amountPerCycle,
        outputFactor:      outputFactor,
        baseOutputFactor:  baseOutputFactor,
        buffRemainingMs:   buffRemainingMs,
        buffState:         buffState,
        buffBlock:         buffBlock,
        workBlock:         workBlock,
        inDestruction:     inDestruction,
        upgrading:         upgrading,
        upgradeBusy:       upgradeBusy,
        hasProductionBuff: hasProductionBuff,
        productionBuffInfo: productionBuffInfo,
        BUFF_BLOCKERS:     BUFF_BLOCKERS,
        UPGRADE_BUSY_FLAGS: UPGRADE_BUSY_FLAGS,
        UPGRADING_REASON:  UPGRADING_REASON,
        upgradeBlock:      upgradeBlock,
        UPGRADE_COST_REASON: UPGRADE_COST_REASON,
        UPGRADE_REFUSED_REASON: UPGRADE_REFUSED_REASON,
        PRODUCING_STATE:   PRODUCING_STATE,
        MISSING_INPUT_STATE: MISSING_INPUT_STATE,
        productionState:   productionState,
        depositGrid:       depositGrid,
        takesNothing:      takesNothing,
        isSelectable:      isSelectable,

        // state predicates
        isMine:       isMine,
        isEnemy:      isEnemy,
        isWorkyard:   isWorkyard,
        workyardBuffFlags: workyardBuffFlags,
        takesWorkyardBuff: takesWorkyardBuff,
        isAttackable: isAttackable,
        hasArmy:      hasArmy,
        isUpgradable: isUpgradable,
        isCollectible:isCollectible
    };

}(Steward));
