/*
 * Tributes: the placed bonus buildings on the home island that hand out a
 * tribute every few days, their state, and the click that takes one.
 *
 * kinds() is the one list of tribute buildings, built from the S.Building
 * enum: Christmas Tree, Balloon Market, Flying House and Ghost Ship. Each
 * building's cooldown is a quest named BuiBonus_<key>_Timer_Loop or
 * BuiBonus_<key>_Timer, where <key> is the building name except for the few
 * buildings whose timer key differs (TIMER_KEYS). A placed building with
 * neither quest has a tribute waiting.
 *
 * list() reads the state of each kind on the viewed home island: S.TributeState
 * Absent (not placed), Ready, Cooling or Unknown. It fails closed: an
 * unreadable or partial quest read is Unknown, never Ready, and an
 * unreadable zone or building list gives null instead of rows. It does not
 * invalidate the building cache; the caller decides when to.
 *
 * click(row) builds the def for S.core.actions.attempt from the pickup click
 * (selecting the building takes the tribute). It is verified by a timer quest
 * appearing on the same zone; the quest comes back from the server, so the
 * window is longer than a pickup's. When to click stays with the caller; this
 * file decides nothing.
 *
 * Bundle slot: core, after specialists.js and before zone.js (core files load
 * in name order). Everything here runs at call time; the top level only
 * fills S.TributeState and assigns S.core.tributes.
 */

(function (S) {

    // Row states of list(); compare against these, never the strings.
    S.TributeState.Absent  = 'TributeAbsent';
    S.TributeState.Ready   = 'TributeReady';
    S.TributeState.Cooling = 'TributeCooling';
    S.TributeState.Unknown = 'TributeUnknown';

    // Timer quest key per building name. Only names whose timer key differs
    // from the building name are listed; every other building uses its name.
    var TIMER_KEYS = { GiftGhostShip: 'GhostLantern' };

    // The timer quest is created by the server after the click, so the few
    // polls a pickup waits are too short.
    var TRIBUTE_TIMEOUT_MS = 15000;

    // No immediate retry: the caller's retry table covers a miss, and a
    // second select right after the first gains nothing.
    var TRIBUTE_RETRIES = 0;

    // [{ building, timer }] in display order, read from the enum at call time.
    function kinds() {
        var names = [S.Building.GiftChristmasTree, S.Building.BalloonMarket_mini,
            S.Building.FlyingHouse, S.Building.GiftGhostShip];
        var out = [];
        for (var i = 0; i < names.length; i++) {
            var name = names[i];
            out.push({
                building: name,
                timer: S.kernel.is.has(TIMER_KEYS, name) ? TIMER_KEYS[name] : name
            });
        }
        return out;
    }

    // The quest names that mark a kind's tribute as cooling down.
    function timerNames(kind) {
        return ['BuiBonus_' + kind.timer + '_Timer_Loop', 'BuiBonus_' + kind.timer + '_Timer'];
    }

    // Cooling when a timer quest exists, Ready when it surely does not,
    // Unknown when the quests cannot be read completely.
    function state(kind, opts) {
        var has = S.core.quests.named(timerNames(kind), opts);
        if (has === true) return S.TributeState.Cooling;
        if (has === false) return S.TributeState.Ready;
        return S.TributeState.Unknown;
    }

    // Grid of the first placed building of that name, or null.
    function firstGrid(name) {
        var bld = S.core.buildings;
        var hits;
        try { hits = bld.byName(name) || []; } catch (e) { hits = []; }
        for (var i = 0; i < hits.length; i++) {
            var g = bld.grid(hits[i]);
            if (g !== null && g !== undefined) return g;
        }
        return null;
    }

    // One row per kind, in kinds() order, for the viewed home island:
    // { building, timer, name, grid, zoneId, placed, state }. Null off home or
    // when the zone id or the building list cannot be read, so an unreadable
    // map is never mistaken for one without tribute buildings. Home is the
    // loaded level of the zone's home rule: a read needs the map, not the
    // settle a click waits for.
    function list() {
        var v = S.core.zone.homeRead({ settled: false });
        if (!S.kernel.read.isOk(v) || v.value.home !== true) return null;
        var zoneId = v.value.id;
        if (!S.core.buildings.readable()) return null;
        var ks = kinds();
        var out = [];
        for (var i = 0; i < ks.length; i++) {
            var k = ks[i];
            var g = firstGrid(k.building);
            var placed = g !== null;
            out.push({
                building: k.building,
                timer:    k.timer,
                name:     k.building,
                grid:     g,
                zoneId:   zoneId,
                placed:   placed,
                state:    placed ? state(k) : S.TributeState.Absent
            });
        }
        return out;
    }

    // Def that takes the tribute of one row from list(). It refuses what the
    // pickup click refuses (zone changed, gone, other building), then off
    // home, then while a timer quest exists or the quests cannot be read.
    // Verified when a timer quest appears on the same zone.
    function click(row) {
        var timers = timerNames(row);
        var def = S.core.pickups.click({
            grid: row.grid, name: row.building, kind: 'tribute', zoneId: row.zoneId
        });
        var pickupPrecheck = def.precheck;

        def.label = 'take tribute ' + row.name + ' at ' + row.grid;
        def.category = 'tributes';
        def.timeoutMs = TRIBUTE_TIMEOUT_MS;
        def.retries = TRIBUTE_RETRIES;

        def.precheck = function () {
            var refused = pickupPrecheck();
            if (refused) return refused;
            var home = S.core.zone.homeRefusal();
            if (home) return home;
            var has = S.core.quests.named(timers, { live: true });
            if (has === true) return 'cooling';
            if (has === null) return S.core.quests.UNREADABLE;
            return null;
        };

        def.baseline = function () {
            return { zoneId: row.zoneId };
        };

        def.check = function (base) {
            if (!base) return false;
            if (S.core.zone.id() !== base.zoneId) return false;
            return S.core.quests.named(timers, { live: true }) === true;
        };

        return def;
    }

    S.core.tributes = {
        kinds:      kinds,
        timerNames: timerNames,
        state:      state,
        list:       list,
        click:      click,
        TIMEOUT_MS: TRIBUTE_TIMEOUT_MS
    };

}(Steward));
