/*
 * Shared test world of the adventures module.
 *
 * The game is the army/actions stub host; the world applies the effect of
 * each order the way the client would, and play() runs the queued entries in
 * order with a test clock that advances by each entry's delay. The waves test
 * uses the island world; the series test passes { home: true } for a home
 * island and an adventure island with their own specialist lists, free pools,
 * travel between them, map and population buffs and the production queues.
 *
 *   var W = require('../stubs/adventures');
 *   var w = W.world({ generals: [g1, g2] });            // viewing the island
 *   var w = W.world({ home: true, generals: [g1] });     // viewing home
 *   W.startRun(w, ['C:/b/w1.txt'], { step: w.S.WaveStep.Attack });
 *   W.tick(w); W.play(w); W.runOut(w);
 *   w.ghost(g1, 3);                                      // a ghost for 3 ticks
 *   W.ticksFor(w, 60000);                                // the clock, tick by tick
 *
 * Set w.pickups to a list of { grid, name, kind, zoneId } to put map objects on
 * the viewed zone (null: the map cannot be read); the world's pickups.click
 * removes the object that was clicked.
 *
 * Set w.awaited to a list of { name, zoneId } to name pick-ups a running quest
 * still counts that are not on the map yet; the world's pickups.targets lists
 * them (as collectibles) when asked with opts.awaited. Set w.held to a list of
 * { name, quest, mode, zoneId } for pick-ups whose quest is not running yet;
 * they are listed when asked with opts.held.
 *
 * Set w.campsUnreadable = true to make the building list of the viewed zone
 * read as unreadable (core.buildings.readable() false), so no camp counts as
 * gone.
 *
 * Set w.gridDisagree[grid] = true to make the host's grid lookup (the stricter
 * core.buildings.occupantRead) answer not ready for that grid while the list
 * still reads, so an empty list entry has no second witness.
 *
 * Scenario items: o.items = { buffName: { group, yield, costs } } makes those
 * names produceable buffs (game.def('BuffSystem::cBuff')) and installs a host
 * quest pool (game.quests) built from w.quests, so core quests.itemWant reads
 * the world. W.startScenario(w, rec, opts) stores a scenario run. Knobs:
 *   - w.setStock(buff, n) / w.stockOf(buff): the star-menu stock of an item;
 *   - an order of an item lands in queue 1 (group other), 6 (group '5') or 11
 *     (group '11'); w.produce() moves runs x yield into the star-menu stock;
 *   - action 61 of an item to a grid takes min(amount, what the grid still
 *     needs): w.gridNeed[buff + ':' + grid], else w.gridNeed[grid], else the
 *     whole amount. A grid with nothing left takes 0, so the stock does not
 *     drop. Every item send lands in w.itemSends { buff, grid, amount, took };
 *   - a quest { key, name, item, grids, finished, unread, stayOpen } wants
 *     item: its end condition 'buffappliedonadventure' (triggerIdx 0) stays
 *     open until every grid of grids has a need of 0, then the quest is met
 *     and finished (stayOpen: met but not finished). An unread quest is in
 *     mode 2 (not started), others in mode 3;
 *   - a quest { key, name, building, items, grids } names no item: it has no
 *     end condition and one type-1 trigger (condition 12, triggerIdx 0) on the
 *     building name, the way a quest asks for items by the building they go
 *     to. It is met once every item of items has a need of 0 on every grid;
 *   - a quest { key, name, onmap, unread, stayOpen } names no item either: one
 *     'onmap' end condition (min 0) and one unnamed type-45 trigger per name
 *     of onmap, the way Storm Recovery asks for dynamite by the boulders it
 *     clears. A condition is met (status 1) once no grid of w.gridBuildings
 *     holds its name; the quest is finished once all are met (not with stayOpen).
 *     With building it also holds that trigger, which stays open until q.met,
 *     the way a quest asks for camps and for items by their building;
 *   - a quest { key, name, produce, collect, unread, met } asks only to make
 *     items, the way Storm Recovery's Buff_Adv_StormRecovery_SubQuest03 (the
 *     default name) does in a quest dump: per name of collect a
 *     'buildingdestroyed' end condition (min 11) on a collectible, then per
 *     buff of produce a 'buffowned' end condition (min 11), each with an
 *     unnamed type-45 trigger. Every condition is open (met: all met); the
 *     quest never finishes. It names no grid, so no send meets it;
 *   - a quest { key, name, applied, extra, unread, stayOpen } asks for items
 *     applied anywhere on the map, the way Storm Recovery's
 *     Buff_Adv_StormRecovery_SubQuest05 asks for the kits: per buff of
 *     applied ({ buff: min }) a 'buffappliedonadventure' end condition (idx k,
 *     with min), then `extra` unnamed type-45 triggers. A condition is met
 *     (status 1) once the took of that buff over w.itemSends reaches min; the
 *     quest is finished once all are met (not with stayOpen);
 *   - every quest reads mQuestMode q.mode when that is a number, else 2 when
 *     unread and 3 otherwise. Its IsRunning() is true while q.running is not
 *     false, the mode is 3 and the quest is not finished;
 *   - w.gridBuildings[grid] (o.gridBuildings) names the building standing at
 *     grid: core.buildings.byGrid returns an object whose name reads it (a
 *     camp grid may carry a name too). Delete the entry and the grid is empty;
 *   - w.sendCap[buff] (o.sendCap, default none) caps what one send of that
 *     item takes, the way the game may take less than offered per send;
 *   - w.produceableUnreadable = true makes the definition list unreadable;
 *   - w.noUid[buff] (o.noUid, default none) makes the star-menu entries of
 *     that item read with no unique id (GetUniqueId() null), as a bridge read
 *     that misses the id does;
 *   - w.buffSendThrows = true makes every action 61 throw before it is sent or
 *     recorded, a real packet failure (packets.js catches it and reports false).
 *
 * Home world send knobs (the service manager serves every zone of the home world):
 *   - w.zoneSendThrows = n (default 0): the next n sendToZone calls are recorded
 *     in w.zoneSends with threw: true and throw, leaving the general where he is;
 *   - w.zoneSendLocal = true: a throwing call first puts the general on the local
 *     travel state (travelling, a travel task of w.travelMs) while he stays on
 *     his list, as a send that reached the client but not the caller does;
 *   - w.noSpecialist = true: the service manager has no specialist service
 *     (getInstance() returns { specialist: null });
 *   - w.handSend(g, zoneId): a send the user made in the client; it moves the
 *     general like sendToZone but records no w.zoneSends entry.
 *
 * Nothing here edits the shared stubs; host fakes are installed on the booted
 * harness only.
 */

'use strict';

var harness = require('../harness');
var airfs = require('./airfs');
var A = require('./army');
var AC = require('./actions');
var hostStubs = require('./host');
var SP = require('./specialists');

var HOME = 1;
var ZONE = 7;
var OWN_LZ = 1;
var FOREIGN_LZ = 2;
var RUN_FILE = 'C:/client/steward/adventures/run.json';
var LOADOUT = 'C:/b/loadout.txt';
var ADVENTURE_MANAGER = 'com.bluebyte.tso.adventure.logic::AdventureManager';
var SERVICE_MANAGER = 'com.bluebyte.tso.service::ServiceManager';

// Host message and action ids the world reacts to.
var ACTION_BUFF = 61;
var MESSAGE_RAISE = 1031;
var MESSAGE_ORDER = 91;

// Star-menu types; the population resource name is read from the core.
var MAP_TYPE = 'Adventure';
var POPULATION_TYPE = 'AddResource';

// The scheduler's plan gap; the grace of a missing general restarts when
// reports are further apart than a few of these.
var TICK_MS = 10000;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

// Null for a ghost, which the world's own lookups walk past like the client's
// list does: its id is unreadable, not gone.
function keyOf(spec) {
    return typeof spec.GetUniqueID === 'function' ? spec.GetUniqueID().toKeyString() : null;
}

// Iso lattice cell of a street grid: even rows sit half a cell left, so
// (A, B) are odd and neighbours differ by one step in a and/or b.
function cellOf(grid, width) {
    var col = grid % width;
    var row = Math.floor(grid / width);
    var e = row % 2 === 0 ? 1 : 0;
    return { a: (2 * col - e + row - 1) / 2, b: (row - 2 * col + e - 1) / 2 };
}

// Two garrison anchors within two lattice cells of each other.
function withinReach(g1, g2, width) {
    var c1 = cellOf(g1, width);
    var c2 = cellOf(g2, width);
    return Math.abs(c1.a - c2.a) <= 2 && Math.abs(c1.b - c2.b) <= 2;
}

function writeJson(fs, path, data) { fs.disk[path] = JSON.stringify(data); }

// ---- world ----------------------------------------------------------------

// The world's view of the core library: camps, camp buffs and quests. Core
// functions live in the bundle, so a script reload needs this applied again.
function patchCore(w) {
    var S = w.S;
    S.core.buildings.byGrid = function (grid) {
        var named = Object.prototype.hasOwnProperty.call(w.gridBuildings, grid);
        if (!w.camps[grid] && !named) return null;
        var b = { grid: grid, GetStreetGridEntry: function () { return grid + 1000; } };
        if (named) b.GetBuildingName_string = function () { return w.gridBuildings[grid]; };
        return b;
    };
    S.core.buildings.isEnemy = function (b) { return !!b && w.camps[b.grid] === true; };
    S.core.buildings.readable = function () { return w.campsUnreadable !== true; };
    S.core.buildings.occupantRead = function (grid) {
        if (w.campsUnreadable === true) return S.kernel.read.unreadable('stub list');
        if (w.gridDisagree && w.gridDisagree[grid]) return S.kernel.read.notReady('stub disagree');
        return S.kernel.read.ok(S.core.buildings.byGrid(grid));
    };

    S.core.buffs.camp = function (name, grid) {
        var done = false;
        return {
            label: 'buff ' + name + ' -> ' + grid,
            timeoutMs: 15000,
            send: function () { w.buffs.push({ name: name, grid: grid, t: w.t }); done = true; return true; },
            check: function () { return done; }
        };
    };

    // Map objects of the viewed zone: w.pickups is null (unreadable) or a
    // list of { grid, name, kind, zoneId, named }. Like the real read, an ask with no
    // patterns lists quest objects and the collectibles a quest names
    S.core.pickups.targets = function (opts) {
        if (w.pickups === null) return null;
        var withPatterns = !!(opts && opts.patterns && opts.patterns.length);
        var list = w.pickups.filter(function (p) { return withPatterns || p.kind === 'quest' || p.named === true; })
            .map(function (p) { return { grid: p.grid, name: p.name, kind: p.kind, zoneId: p.zoneId }; });
        if (opts && Array.isArray(opts.awaited) && Array.isArray(w.awaited)) {
            w.awaited.forEach(function (a) {
                opts.awaited.push({ name: a.name, kind: 'collectible', zoneId: a.zoneId });
            });
        }
        if (opts && Array.isArray(opts.held) && Array.isArray(w.held)) {
            w.held.forEach(function (h) {
                opts.held.push({ name: h.name, kind: 'collectible', zoneId: h.zoneId, quest: h.quest, mode: h.mode });
            });
        }
        return list;
    };
    S.core.pickups.click = function (target) {
        var done = false;
        return {
            label: 'pick up ' + target.name + ' at ' + target.grid,
            timeoutMs: 6000,
            send: function () {
                if (w.pickups) {
                    w.pickups = w.pickups.filter(function (p) { return p.grid !== target.grid; });
                }
                done = true;
                return true;
            },
            check: function () { return done; }
        };
    };

    S.core.quests.list = function () {
        if (w.quests === null) return null;
        return w.quests.map(function (q) {
            return { key: q.key, name: q.name, finished: !!q.finished, last: !!q.last, unread: !!q.unread };
        });
    };
    S.core.quests.unread = function () {
        if (w.quests === null) return null;
        return w.quests.filter(function (q) { return q.unread; });
    };
    S.core.quests.read = function (key) {
        w.reads.push({ key: key });
        return {
            label: 'read quest ' + key,
            timeoutMs: 15000,
            send: function () {
                if (w.auto.readFails) return true;
                for (var i = 0; i < w.quests.length; i++) {
                    if (w.quests[i].key === key) w.quests[i].unread = false;
                }
                return true;
            },
            check: function () { return !w.auto.readFails; }
        };
    };
    S.core.quests.finished = function () {
        if (w.quests === null) return null;
        return w.quests.filter(function (q) { return q.finished; });
    };
    S.core.quests.claim = function (key, opts) {
        w.claims.push({ key: key, opts: opts });
        return {
            label: 'claim quest ' + key,
            timeoutMs: 15000,
            send: function () {
                w.quests = w.quests.filter(function (q) { return q.key !== key; });
                return true;
            },
            check: function () { return true; }
        };
    };
}

// A copy of the list of entries for the star menu; amounts are read at call
// time, so the world can spend them.
function buffVector(stock, noUid) {
    return stock.filter(function (b) { return b.amount > 0; }).map(function (b) {
        var e = A.buffEntry(b);
        // A fresh entry per read, so clearing its unique id touches no other read.
        if (noUid[b.type] === true) e.GetUniqueId = function () { return null; };
        return e;
    });
}

// Adds a GetRemainingTime to the task of a general whose state.task carries
// `remaining`, the way the client reports travel and busy time.
function withRemaining(g) {
    var base = g.GetTask;
    g.GetTask = function () {
        var t = base.apply(g, arguments);
        if (t && g.state.task && typeof g.state.task.remaining === 'number') {
            var rem = g.state.task.remaining;
            t.GetRemainingTime = function () { return rem; };
        }
        return t;
    };
    return g;
}

// Star-menu stock of the home world: o.maps adventure maps of BlackKnights
// and one population stack of o.population.
function homeStock(o, popName) {
    return [
        { type: MAP_TYPE, resource: 'BlackKnights', amount: typeof o.maps === 'number' ? o.maps : 3, uid: 'map' },
        { type: POPULATION_TYPE, resource: popName,
            amount: typeof o.population === 'number' ? o.population : 50, uid: 'pop' }
    ];
}

// o.generals: AC.general list (the viewed zone's specialist list, mutable
// through w.fighters); o.free: free pool map; o.camps: grid -> true (enemy)
// or 'own'; o.quests: [{ key, name, finished, last, unread }] or null (unreadable);
// o.fs: an airfs disk to boot on (fresh boot on the same disk); o.settings:
// the module's stored settings, written right after boot; o.mapsUnknown (off
// by default) leaves the map record unknown, so no earlier map is assumed
// (a fresh world otherwise has seen no map for long: open [], closedAt null).
// A restart on a disk that holds the file takes the file's record instead.
//
// o.home (off by default) builds two zones, HOME (viewed at start, holding
// o.generals and o.free) and ZONE (o.away generals, o.awayFree pool):
//   - gi.visitZone(id) switches the viewed zone, its specialist list
//     (w.fighters) and its free pool (w.free);
//   - sendToZone moves a general to the other zone's list with a travel task
//     (remaining w.travelMs) that w.arrive() clears;
//   - a star keeps the general listed at grid 0 and moves its army into the
//     free pool;
//   - o.mapOpen lists the adventure from the start; a map buff (o.maps in
//     stock) opens it; the manager's removeAdventure closes it and returns the
//     island's generals home;
//   - production queues 0 and 8 fill from order messages; w.produce() moves
//     them into the home free pool;
//   - free population is w.pop (o.pop, default 100); a population buff
//     (o.population in stock) raises it unless w.popNoEffect (o.popNoEffect),
//     and never above w.popLimit (o.popLimit, a number; null: no cap). The
//     stock drops by the amount either way, unless w.popKeepsStock
//     (o.popKeepsStock) keeps it, which ends the action "not observed";
//   - unit costs are w.costs (o.costs, default one Population per unit) and
//     other resources w.resources (o.resources);
//   - the quest pool has a last quest that is not finished;
//   - w.reads lists every core.quests.read(key) send, and a read clears the
//     quest's unread flag. w.auto.readFails models a read that never reached
//     the client (quest not found, no server action): the quest stays unread
//     and the check fails. It does not model a server refusal.
//
// On either world:
//   - w.landing(grids, foreign) fills the map's landing fields (none by
//     default): grids are the player's own, the optional foreign grids belong
//     to another player's landing zone;
//   - w.blocked[grid] = true makes the client refuse that grid for a placement;
//   - the client's star rule holds on the adventure: a general at the star can
//     only be placed on a landing field of his own zone (a foreign field is
//     refused with code 4), a general on the map never on an own one, and a
//     landing field an own fighter stands on is refused;
//   - w.auto.taken (default off) makes the client refuse, with code 1, any grid
//     an own fighter on the viewed zone stands on, as the live client does off a
//     landing field; landing fields keep answering 9;
//   - w.mapWidth(W) sets the map width (game.zone.mMapWidth; unset by
//     default). With a width, w.reach = true makes a garrison footprint
//     refuse: a placement within two lattice cells of any general on the
//     map, the moving one included (the client never leaves him out), is
//     refused with code 2 for a general on the map and 47 for one at the
//     star. The lattice is computed here, apart from core.zone, as an oracle;
//   - w.auto.walk makes a move a walk: a Move task that holds until
//     w.endWalks() puts each walker on its grid (default: instant move);
//     w.endWalk(g) ends only g's walk, so the others keep walking;
//   - w.auto.land (default off) makes a move order to a general at the star
//     (grid <= 0) a landing hop, the way the live client shows one once the
//     server answers: his grid reads the landing field and a Move task to it,
//     both at once, until w.endWalk(g). It wins over auto.walk and auto.move
//     for a general at the star; w.land(g, grid) applies the same state by
//     hand, the server's reply arriving late;
//   - a general at the star (grid <= 0) has no garrison, so a raise is refused;
//   - w.auto.starKeep keeps a starred general listed at grid 0, as the live
//     client does, with his army in the free pool (default on the island world:
//     he leaves the list, as tests on that end state expect);
//   - w.ghost(g, passes) makes g a bridge ghost for the next passes ticks
//     (default 1), play() in between included;
//   - w.ghostAfterRead(g) does the same from the moment the next inventory
//     read ends, for a flip inside a pass;
//   - w.afterRead(fn) runs fn once the next inventory read ends, for any
//     change inside a pass (ghostAfterRead is one such fn);
//   - w.nullListRead(n) makes the n-th specialist list read from now return
//     null, the way the client does for a moment; earlier reads pass through;
//   - w.hideReads(g, n, mode) hides g from the next n specialist list reads:
//     each returns a copy of the list without g (mode 'short', the default)
//     or with a null slot in his place (mode 'falsy'), the way the bridge
//     loses an entry for a moment; then the real getter is back.
function world(o) {
    o = o || {};
    var fs = o.fs || airfs.make();
    var alerts = [];
    var H = harness.boot({ host: { air: fs.air, showGameAlert: function (m) { alerts.push(m); } } });
    var S = H.Steward;
    if (o.settings && typeof o.settings === 'object' && !Array.isArray(o.settings)) {
        S.kernel.settings.write('adventures', o.settings);
    }
    var home = o.home === true;
    var fighters = (o.generals || []).slice(0);
    var units = A.unitCatalogue([], ['Rifle', 'Bow']);
    A.install(H, { fighters: fighters, units: units });
    var sent = AC.wire(H);
    var gi = H.host.game.gi;

    var defaultQuests = home ? [{ key: 'q9', name: 'Final', finished: false, last: true }] : [];
    var w = {
        fs: fs, H: H, S: S, sent: sent, alerts: alerts, fighters: fighters,
        home: home,
        t: 1000000,
        free: o.free || { Rifle: 100, Bow: 100 },
        camps: o.camps || { 100: true, 200: true, 300: true },
        quests: o.quests === undefined ? defaultQuests : o.quests,
        auto: { move: true, attack: true, star: true, raise: true, unload: true,
            map: true, visit: true, travel: true, close: true, walk: false, land: false, starKeep: false, taken: false },
        blocked: {},
        reach: false,
        pickups: [],
        awaited: [],
        held: [],
        orders: [], raises: [], unloads: [], buffs: [], claims: [], reads: [],
        zoneSends: [], buffActions: [], productionOrders: [], closes: [],
        pending: [], entries: [], ghosts: [],
        adventures: home && !o.mapOpen ? [] : [{ adventureName: 'BlackKnights', zoneID: ZONE }],
        stock: [],
        lists: {},
        frees: {},
        items: o.items || {},
        gridNeed: o.gridNeed || {},
        gridBuildings: o.gridBuildings || {},
        sendCap: o.sendCap || {},
        noUid: o.noUid || {},
        buffSendThrows: false,
        itemSends: []
    };
    w.lists[home ? HOME : ZONE] = fighters;
    w.frees[home ? HOME : ZONE] = w.free;
    w.st = S.modules.adventures.state;
    w.ex = S.modules.adventures.executor;
    w.mod = H.module('adventures');

    w.st.now = function () { return w.t; };
    // A fresh world has seen no map for long: the history is known and empty.
    // o.mapsUnknown keeps the module's own default (no history at all).
    if (o.mapsUnknown !== true) {
        S.modules.adventures.runState.maps = { open: [], closedAt: null, sentAt: null };
    }
    gi.mCurrentViewedZoneID = home ? HOME : ZONE;
    gi.mCurrentPlayer.mIsAdventureZone = !home;
    gi.isOnHomzone = function () { return gi.mCurrentViewedZoneID === HOME; };
    gi.FindPlayerFromId = function (pid) {
        var p = gi.mCurrentPlayer;
        return p && p.GetPlayerId && pid === p.GetPlayerId() ? { mLandingZoneID: OWN_LZ } : null;
    };
    H.host.game.zone.GetArmy = function () { return A.armyOf(w.free); };
    gi.mCurrentPlayer.getAvailableBuffs_vector = function () { return buffVector(w.stock, w.noUid); };
    gi.mMouseCursor.CheckIfGarrisonIsPlacableInGame = function (grid) {
        var spec = gi.mCurrentCursor.mCurrentSpecialist;
        var at = spec && spec.GetGarrisonGridIdx ? spec.GetGarrisonGridIdx() : 1;
        var map = H.host.game.zone.mStreetDataMap;
        var fields = (map && map.mLandingFields_vector) || [];
        var landing = fields.some(function (f) { return f.mId !== FOREIGN_LZ && f.GetGrid() === grid; });
        var foreign = fields.some(function (f) { return f.mId === FOREIGN_LZ && f.GetGrid() === grid; });
        var taken = (w.lists[gi.mCurrentViewedZoneID] || []).some(function (g) {
            return typeof g.GetGarrisonGridIdx === 'function' && g.GetGarrisonGridIdx() === grid;
        });
        if (w.blocked[grid]) return 1;
        if (!gi.isOnHomzone() && !(at > 0) && foreign) return 4;
        if (!gi.isOnHomzone() && !(at > 0) && !landing) return 7;
        if (!gi.isOnHomzone() && at > 0 && landing) return 8;
        if (landing && taken) return 9;
        if (w.auto.taken && taken) return 1;
        var width = H.host.game.zone.mMapWidth;
        if (w.reach && typeof width === 'number' && width > 0) {
            var near = (w.lists[gi.mCurrentViewedZoneID] || []).some(function (g) {
                if (typeof g.GetGarrisonGridIdx !== 'function') return false;
                var on = g.GetGarrisonGridIdx();
                return on > 0 && on !== grid && withinReach(on, grid, width);
            });
            if (near) return at > 0 ? 2 : 47;
        }
        return sent.placeable;
    };

    w.mapWidth = function (width) { H.host.game.zone.mMapWidth = width; };

    // Landing fields of the map: the grids the client lets a general be
    // placed on. Without a call there is no vector to read. The optional
    // foreign grids are other players' landing fields, listed in the same
    // vector after the own ones.
    w.landing = function (grids, foreign) {
        var zone = H.host.game.zone;
        if (!zone.mStreetDataMap) zone.mStreetDataMap = {};
        function field(g, id) {
            return { mId: id, GetGrid: function () { return g; } };
        }
        zone.mStreetDataMap.mLandingFields_vector = grids.map(function (g) {
            return field(g, OWN_LZ);
        }).concat((foreign || []).map(function (g) {
            return field(g, FOREIGN_LZ);
        }));
    };

    // Ends one walk: a general with a Move task stands on its target grid.
    w.endWalk = function (g) {
        var t = g.state.task;
        if (!t || t.type !== w.code.move) return;
        g.state.grid = t.newGrid;
        g.state.task = null;
    };

    // A landing hop as the client shows it: on the field with a Move task
    // to it, ended by endWalk.
    w.land = function (g, grid) {
        g.state.grid = grid;
        g.state.task = { type: w.code.move, newGrid: grid };
    };

    // Ends every walk.
    w.endWalks = function () {
        Object.keys(w.lists).forEach(function (id) {
            w.lists[id].forEach(w.endWalk);
        });
    };

    w.ghost = function (g, passes) {
        w.ghosts.push({ restore: SP.ghost(g), left: passes || 1 });
    };

    w.afterRead = function (fn) {
        var army = S.core.army;
        var inventory = army.inventory;
        army.inventory = function () {
            army.inventory = inventory;
            var inv = inventory.apply(army, arguments);
            fn();
            return inv;
        };
    };

    w.ghostAfterRead = function (g) {
        w.afterRead(function () { w.ghost(g); });
    };

    w.nullListRead = function (n) {
        var zone = gi.mCurrentPlayerZone;
        var real = zone.GetSpecialists_vector;
        var left = n;
        zone.GetSpecialists_vector = function () {
            left--;
            if (left === 0) {
                zone.GetSpecialists_vector = real;
                return null;
            }
            return real.apply(this, arguments);
        };
    };

    w.hideReads = function (g, n, mode) {
        var zone = gi.mCurrentPlayerZone;
        var real = zone.GetSpecialists_vector;
        var left = typeof n === 'number' ? n : 1;
        zone.GetSpecialists_vector = function () {
            var list = real.apply(this, arguments);
            left--;
            if (left <= 0) zone.GetSpecialists_vector = real;
            if (!list) return list;
            var out = [];
            for (var i = 0; i < list.length; i++) {
                if (list[i] !== g) out.push(list[i]);
                else if (mode === 'falsy') out.push(null);
            }
            return out;
        };
    };

    // The general with this key on any zone.
    w.byKey = function (key) {
        for (var id in w.lists) {
            if (!Object.prototype.hasOwnProperty.call(w.lists, id)) continue;
            var list = w.lists[id];
            for (var i = 0; i < list.length; i++) if (keyOf(list[i]) === key) return list[i];
        }
        return null;
    };

    // The zone id whose list holds the general.
    w.zoneOf = function (g) {
        for (var id in w.lists) {
            if (Object.prototype.hasOwnProperty.call(w.lists, id) && w.lists[id].indexOf(g) >= 0) return Number(id);
        }
        return null;
    };

    // Order codes come from the orders table, so the test follows it.
    var RAW = S.core.specialists.orders.RAW_CODES;
    w.code = {
        move: RAW[S.GeneralTask.Move], attack: RAW[S.GeneralTask.Attack], star: RAW[S.GeneralTask.ToStar],
        travel: RAW[S.GeneralTask.TravelToZone], recover: RAW[S.GeneralTask.Recovering]
    };

    // The key of w.gridNeed that holds what a grid still takes of an item,
    // or null when the grid takes whatever it is offered.
    function needKey(buff, grid) {
        if (typeof w.gridNeed[buff + ':' + grid] === 'number') return buff + ':' + grid;
        if (typeof w.gridNeed[grid] === 'number') return String(grid);
        return null;
    }

    function gridMet(buff, grid) {
        var k = needKey(buff, grid);
        return k !== null && w.gridNeed[k] <= 0;
    }

    // An item applied to a grid: the game takes at most what the grid still
    // needs (and at most w.sendCap of the item per send), and a quest whose
    // items are met on all its grids finishes.
    function itemAction(e, grid, amount) {
        var k = needKey(e.type, grid);
        var left = k === null ? amount : Math.max(0, w.gridNeed[k]);
        var took = Math.min(amount, left, e.amount);
        if (typeof w.sendCap[e.type] === 'number') took = Math.min(took, w.sendCap[e.type]);
        e.amount -= took;
        if (k !== null) w.gridNeed[k] -= took;
        w.itemSends.push({ buff: e.type, grid: grid, amount: amount, took: took, t: w.t });
        (w.quests || []).forEach(function (q) {
            var wanted = q.items || (q.item ? [q.item] : []);
            if (wanted.indexOf(e.type) < 0 || !q.grids || q.met) return;
            if (!wanted.every(function (b) {
                return q.grids.every(function (g) { return gridMet(b, g); });
            })) return;
            q.met = true;
            if (!q.stayOpen) q.finished = true;
        });
    }

    // Buff action: spends the star-menu entry and applies its effect.
    function buffAction(grid, amount, uid) {
        var key = uid && typeof uid.toKeyString === 'function' ? uid.toKeyString() : null;
        var e = null;
        for (var i = 0; i < w.stock.length && !e; i++) {
            if ((w.stock[i].uid || w.stock[i].type) === key) e = w.stock[i];
        }
        w.buffActions.push({ type: e ? e.type : null, resource: e ? e.resource : null, grid: grid, amount: amount, t: w.t });
        if (!e) return;
        if (Object.prototype.hasOwnProperty.call(w.items, e.type)) {
            itemAction(e, grid, amount);
            return;
        }
        if (e.type === POPULATION_TYPE) {
            if (!w.popKeepsStock) e.amount -= amount;
            if (!w.popNoEffect) {
                w.pop += amount;
                if (typeof w.popLimit === 'number') w.pop = Math.min(w.pop, w.popLimit);
            }
            return;
        }
        e.amount -= 1;
        if (e.type === MAP_TYPE && w.auto.map) {
            w.adventures.push({ adventureName: e.resource, zoneID: ZONE });
        }
    }

    var sendAction = gi.SendServerAction;
    gi.SendServerAction = function (id, p1, p2, p3, data) {
        // A throw before the call is what a real packet failure looks like to
        // the caller: nothing left the client, and packets.js reports false.
        if (id === ACTION_BUFF && w.buffSendThrows) throw new Error('buff packet refused');
        sendAction.apply(this, arguments);
        if (id === ACTION_BUFF) {
            buffAction(p2, p3, data);
            return;
        }
        var key = data && data.uniqueID ? data.uniqueID.toKeyString() : null;
        w.orders.push({ key: key, code: p1, grid: p2, t: w.t });
        var g = w.byKey(key);
        if (!g) return;
        if (p1 === w.code.move && w.auto.land && !(g.state.grid > 0)) w.land(g, p2);
        else if (p1 === w.code.move && w.auto.walk) g.state.task = { type: w.code.move, newGrid: p2 };
        else if (p1 === w.code.move && w.auto.move) g.state.grid = p2;
        if (p1 === w.code.attack && w.auto.attack) g.state.task = { type: w.code.attack };
        if (p1 === w.code.star && w.auto.star) {
            if (!home && !w.auto.starKeep) {
                var list = w.lists[w.zoneOf(g)];
                list.splice(list.indexOf(g), 1);
                return;
            }
            Object.keys(g.state.army).forEach(function (u) {
                w.free[u] = (w.free[u] || 0) + g.state.army[u];
            });
            g.state.army = {};
            g.state.grid = 0;
        }
    };

    // Raise: message 1031 with the full target composition. Order: message
    // 91, landing in the queue of its building's grid.
    var sendMessage = gi.mClientMessages.SendMessagetoServer;
    gi.mClientMessages.SendMessagetoServer = function (id, zone, data) {
        sendMessage.apply(this, arguments);
        if (id === MESSAGE_ORDER && home) {
            w.productionOrders.push({ unit: data.type_string, amount: data.amount * data.stacks, t: w.t });
            var q = w.queues[0];
            Object.keys(w.queues).forEach(function (id) {
                if (w.queues[id].grid === data.buildingGrid) q = w.queues[id];
            });
            q.entries.push({ type: data.type_string, amount: data.amount * data.stacks });
            return;
        }
        if (id !== MESSAGE_RAISE) return;
        var key = data.armyHolderSpecialistVO.uid;
        w.raises.push(key);
        var g = w.byKey(key);
        if (!g || !w.auto.raise) return;
        var want = {};
        data.unitSquads.items.forEach(function (r) { want[r.name_string] = r.amount; });
        Object.keys(want).forEach(function (u) {
            var draw = want[u] - (g.state.army[u] || 0);
            if (draw > 0) w.free[u] = (w.free[u] || 0) - draw;
        });
        g.state.army = want;
    };

    sent.registerDef('MilitarySystem::cMilitaryUtil', {
        SendRaiseArmyToServer: function (host, spec) {
            w.unloads.push(keyOf(spec));
            if (!w.auto.unload) return;
            Object.keys(spec.state.army).forEach(function (u) {
                w.free[u] = (w.free[u] || 0) + spec.state.army[u];
            });
            spec.state.army = {};
        }
    });

    sent.registerDef(ADVENTURE_MANAGER, {
        getInstance: function () {
            return {
                getAdventures: function () { return w.adventures; },
                isMyAdventure: function () { return true; },
                removeAdventure: function (zoneId) {
                    w.closes.push({ zoneId: zoneId, t: w.t });
                    if (!w.auto.close) return;
                    w.adventures = w.adventures.filter(function (a) { return a.zoneID !== zoneId; });
                    // Closing the map returns every general still on it.
                    if (w.lists && w.lists[zoneId]) {
                        w.lists[zoneId].slice().forEach(function (spec) { moveTo(w, spec, HOME); });
                    }
                }
            };
        }
    });

    if (home) installHome(w, o, gi, units);
    installItems(w);

    // A Steward Pause: the kernel queue is emptied with no reload, so the
    // pending attempts vanish while the sends they made have gone out.
    w.kernelPause = function () {
        if (S.kernel.queue && typeof S.kernel.queue.reset === 'function') S.kernel.queue.reset();
        w.H.clearQueued();
        w.pending = [];
    };

    patchCore(w);

    return w;
}

// Moves a general to another zone's list and puts him on the travel task, the
// way both a send and a closing map do.
function moveTo(w, spec, zoneId) {
    var from = w.lists[w.zoneOf(spec)];
    if (from) from.splice(from.indexOf(spec), 1);
    if (!w.lists[zoneId]) w.lists[zoneId] = [];
    w.lists[zoneId].push(spec);
    spec.state.task = { type: w.code.travel, remaining: w.travelMs };
    spec.state.travelling = true;
}

// The second zone, travel, map, population and production of the home world.
function installHome(w, o, gi, units) {
    var S = w.S;
    var game = w.H.host.game;
    var awayList = (o.away || []).slice(0);
    w.lists[ZONE] = awayList;
    w.frees[ZONE] = o.awayFree || {};
    w.travelMs = 600000;
    w.pop = typeof o.pop === 'number' ? o.pop : 100;
    w.popNoEffect = o.popNoEffect === true;
    w.popLimit = typeof o.popLimit === 'number' ? o.popLimit : null;
    w.popKeepsStock = o.popKeepsStock === true;
    w.resources = o.resources || {};
    w.costs = o.costs || {
        Rifle: [{ name_string: 'Population', amount: 1 }],
        Bow:   [{ name_string: 'Population', amount: 1 }]
    };
    w.stock = homeStock(o, S.core.resources.POPULATION);
    w.queues = {
        0: { entries: [], grid: 111, type: 1 },
        8: { entries: [], grid: 222, type: 2 },
        1: { entries: [], grid: 333, type: 3 },
        6: { entries: [], grid: 444, type: 4 },
        11: { entries: [], grid: 555, type: 5 }
    };
    w.lists[HOME].forEach(withRemaining);
    awayList.forEach(withRemaining);

    var zoneObj = gi.mCurrentPlayerZone;
    zoneObj.GetSpecialists_vector = function () { return w.lists[gi.mCurrentViewedZoneID] || []; };
    zoneObj.GetProductionQueue = function (id) {
        var q = w.queues[id];
        if (!q) return null;
        return {
            mProductionType: q.type,
            productionBuilding: { GetGrid: function () { return q.grid; } },
            mTimedProductions_vector: q.entries.map(function (e) {
                return { GetType_string: function () { return e.type; }, GetAmount: function () { return e.amount; } };
            })
        };
    };

    units.GetAllUnit().forEach(function (u) {
        u.GetCosts_vector = function () { return w.costs[u.GetType()] || []; };
    });

    game.getResources = function () {
        return {
            GetResourceAmount: function (name) { return w.resources[name]; },
            GetFree: function () {
                // The client's GetFree takes no argument and throws on one.
                if (arguments.length) throw new Error('#1063');
                return w.pop;
            }
        };
    };

    game.player.GetHomeZoneId = function () { return HOME; };
    gi.mCurrentPlayer.GetHomeZoneId = function () { return HOME; };

    // Switches the viewed zone in place: the zone object stays, its list,
    // free pool and adventure flags follow the id.
    gi.visitZone = function (id) {
        if (!w.auto.visit) return;
        gi.mCurrentViewedZoneID = id;
        if (!w.lists[id]) w.lists[id] = [];
        if (!w.frees[id]) w.frees[id] = {};
        w.fighters = w.lists[id];
        w.free = w.frees[id];
        gi.mCurrentPlayer.mIsAdventureZone = id !== HOME;
        zoneObj.mAdventureName = id === HOME ? 'Home' : 'BlackKnights';
    };
    gi.visitZone(HOME);

    w.zoneSendThrows = 0;
    w.zoneSendLocal = false;
    w.noSpecialist = false;

    w.sent.registerDef(SERVICE_MANAGER, {
        getInstance: function () {
            if (w.noSpecialist) return { specialist: null };
            return {
                specialist: {
                    sendToZone: function (spec, zoneId) {
                        var key = keyOf(spec);
                        if (w.zoneSendThrows > 0) {
                            w.zoneSendThrows--;
                            w.zoneSends.push({ key: key, zoneId: zoneId, t: w.t, threw: true });
                            if (w.zoneSendLocal) {
                                spec.state.task = { type: w.code.travel, remaining: w.travelMs };
                                spec.state.travelling = true;
                            }
                            throw new Error('sendToZone');
                        }
                        w.zoneSends.push({ key: key, zoneId: zoneId, t: w.t });
                        if (!w.auto.travel) return;
                        moveTo(w, spec, zoneId);
                    }
                }
            };
        }
    });

    // Every general on its way arrives: the travel task ends.
    w.arrive = function () {
        Object.keys(w.lists).forEach(function (id) {
            w.lists[id].forEach(function (g) {
                if (!g.state.travelling && !(g.state.task && g.state.task.type === w.code.travel)) return;
                g.state.travelling = false;
                g.state.task = null;
            });
        });
    };

    // The production queues finish: their units join the home free pool, and
    // each item run puts its yield into the star-menu stock.
    w.produce = function () {
        var pool = w.frees[HOME];
        Object.keys(w.queues).forEach(function (id) {
            w.queues[id].entries.forEach(function (e) {
                if (Object.prototype.hasOwnProperty.call(w.items, e.type)) {
                    w.setStock(e.type, w.stockOf(e.type) + e.amount * itemYield(w, e.type));
                    return;
                }
                pool[e.type] = (pool[e.type] || 0) + e.amount;
            });
            w.queues[id].entries = [];
        });
    };

    // Adds a general to a zone's list with GetRemainingTime support.
    w.place = function (g, zoneId) {
        withRemaining(g);
        if (!w.lists[zoneId]) w.lists[zoneId] = [];
        w.lists[zoneId].push(g);
        return g;
    };

    // A send the user made in the client: the general travels, but the
    // steward's own send log stays untouched.
    w.handSend = function (g, zoneId) {
        moveTo(w, g, zoneId);
    };
}

function itemYield(w, buff) {
    var it = w.items[buff];
    return it && typeof it.yield === 'number' ? it.yield : 1;
}

// Item stock helpers on every world; the produceable buff definitions and the
// host quest pool only with o.items, so the other tests keep their host as it
// was.
function installItems(w) {
    w.stockOf = function (buff) {
        for (var i = 0; i < w.stock.length; i++) if (w.stock[i].type === buff) return w.stock[i].amount;
        return 0;
    };
    w.setStock = function (buff, n) {
        for (var i = 0; i < w.stock.length; i++) {
            if (w.stock[i].type === buff) {
                w.stock[i].amount = n;
                return;
            }
        }
        w.stock.push({ type: buff, resource: '', amount: n, uid: 'item:' + buff });
    };
    if (!Object.keys(w.items).length) return;
    var game = w.H.host.game;

    w.sent.registerDef('BuffSystem::cBuff', {
        GetProduceableBuffDefinitions: function () {
            if (w.produceableUnreadable) return null;
            return Object.keys(w.items).map(function (name) {
                var it = w.items[name];
                return {
                    GetName_string: function () { return name; },
                    GetGroup_string: function () { return it.group || '0'; },
                    GetCosts_vector: function () { return it.costs || []; },
                    GetProductionAmount: function () { return itemYield(w, name); }
                };
            });
        }
    });

    // Whether a building of that name still stands on any grid.
    function standing(name) {
        for (var g in w.gridBuildings) {
            if (Object.prototype.hasOwnProperty.call(w.gridBuildings, g) && w.gridBuildings[g] === name) return true;
        }
        return false;
    }

    // What the game took of an item over all sends so far.
    function tookOf(buff) {
        return w.itemSends.reduce(function (n, s) { return s.buff === buff ? n + s.took : n; }, 0);
    }

    function hostQuest(q) {
        var ends = q.item ? [{ action_string: 'buffappliedonadventure', item_string: q.item, triggerIdx: 0 }] : [];
        var triggers = q.building ? [{ type: 1, condition: 12, name_string: q.building, amount: 1, triggerIdx: 0 }] : [];
        var onmap = q.onmap || [];
        var statuses = [{ status: q.met ? 1 : 0 }];
        if (onmap.length) {
            ends = [];
            triggers = [];
            statuses = [];
            onmap.forEach(function (name, k) {
                ends.push({ action_string: 'onmap', item_string: name, min: 0, triggerIdx: k });
                triggers.push({ type: 45, condition: 0, triggerIdx: k });
                statuses.push({ status: standing(name) ? 0 : 1 });
            });
            if (q.building) {
                triggers.push({ type: 1, condition: 12, name_string: q.building, amount: 1, triggerIdx: onmap.length });
                statuses.push({ status: q.met ? 1 : 0 });
            }
        }
        var makes = (q.collect || []).map(function (name) { return { action: 'buildingdestroyed', name: name }; })
            .concat((q.produce || []).map(function (buff) { return { action: 'buffowned', name: buff }; }));
        if (makes.length) {
            ends = [];
            triggers = [];
            statuses = [];
            makes.forEach(function (c, k) {
                ends.push({ action_string: c.action, item_string: c.name, min: 11, triggerIdx: k });
                triggers.push({ type: 45, condition: 0, triggerIdx: k });
                statuses.push({ status: q.met ? 1 : 0 });
            });
        }
        var applied = q.applied ? Object.keys(q.applied) : [];
        if (applied.length) {
            ends = [];
            triggers = [];
            statuses = [];
            applied.forEach(function (buff, k) {
                ends.push({ action_string: 'buffappliedonadventure', item_string: buff, min: q.applied[buff], triggerIdx: k });
                statuses.push({ status: tookOf(buff) >= q.applied[buff] ? 1 : 0 });
            });
            for (var x = 0; x < (q.extra || 0); x++) {
                triggers.push({ type: 45, condition: 0, triggerIdx: x });
                if (x >= statuses.length) statuses.push({ status: 0 });
            }
        }
        // The building trigger of a camp quest has to be met too.
        var camps = onmap.length + (onmap.length && q.building ? 1 : 0);
        var gone = (onmap.length > 0 || applied.length > 0) && !q.stayOpen &&
            statuses.slice(0, Math.max(camps, applied.length)).every(function (s) { return s.status === 1; });
        var name = q.name || (makes.length ? 'Buff_Adv_StormRecovery_SubQuest03' : '');
        var mode = typeof q.mode === 'number' ? q.mode : (q.unread ? 2 : 3);
        var finished = !!q.finished || gone;
        return {
            isFinished: function () { return finished; },
            getQuestName_string: function () { return name; },
            mQuestMode: mode,
            IsRunning: function () { return q.running !== false && mode === 3 && !finished; },
            IsActive: function () { return true; },
            IsQuestActive: function () { return true; },
            GetUniqueId: function () { return hostStubs.uid(q.key); },
            GetQuestDefinition: function () { return { endConditions_vector: ends, questTriggers_vector: triggers }; },
            mQuestTriggersFinished_vector: statuses
        };
    }

    game.quests = {
        GetQuestPool: function () {
            return {
                GetQuest_vector: function () { return w.quests === null ? null : w.quests.map(hostQuest); }
            };
        }
    };
}

// Moves the captured queue into w.pending, keeping FIFO order.
function drain(w) {
    w.pending = w.pending.concat(w.H.queued());
    w.H.clearQueued();
}

// One scheduler tick: plan() only when isReady, tagged with the module as
// the scheduler does. The scheduler's zone is { id, isHome, isAdventure } as
// the zone core reads it.
function tick(w) {
    var z = w.S.core.zone;
    var ready = w.mod.isReady({ zone: { id: z.id(), isHome: z.isHome(), isAdventure: z.isAdventure() } });
    if (ready) {
        w.S.kernel._currentModule = 'adventures';
        try { w.mod.plan({}); }
        finally { w.S.kernel._currentModule = null; }
        drain(w);
    }
    endGhosts(w);
    return ready;
}

// Ghosts whose last tick this was read normally again.
function endGhosts(w) {
    w.ghosts = w.ghosts.filter(function (e) {
        e.left--;
        if (e.left > 0) return true;
        e.restore();
        return false;
    });
}

// Moves the clock forward by ms with a tick every TICK_MS. A jump over the
// same time would look like nobody having looked, which restarts a grace.
function ticksFor(w, ms) {
    var end = w.t + ms;
    while (w.t < end) {
        w.t = Math.min(w.t + TICK_MS, end);
        tick(w);
    }
}

// Runs queued entries one by one (core.attempt through actions.step, the
// pacer through executor.pace) until none is left or until() holds. Each
// entry advances the clock by its delay and runs under its own module tag,
// so a re-enqueue inherits it as in the kernel queue.
function play(w, until) {
    drain(w);
    for (var n = 0; n < 2000 && w.pending.length; n++) {
        var e = w.pending.shift();
        w.entries.push(e);
        w.t += e.delay || 0;
        w.S.kernel._currentModule = e.moduleId;
        try {
            if (e.name === 'core.attempt') w.S.core.actions.step(e.params);
            else if (e.name === w.ex.PACE_ACTION) w.ex.pace(e.params);
        } finally {
            w.S.kernel._currentModule = null;
        }
        drain(w);
        if (until && until()) return n + 1;
    }
    return n;
}

// Ticks and plays until the run is no longer Running, has left the waves, or
// `max` ticks passed.
function runOut(w, max) {
    for (var i = 0; i < (max || 40); i++) {
        var r = w.st.run();
        if (!r || r.status !== w.S.RunStatus.Running || !w.st.isWaveStep(r.step)) return;
        tick(w);
        play(w);
    }
}

// A run at `step` of wave index `waveIndex` over the given wave files.
function startRun(w, paths, over) {
    over = over || {};
    var keys = {};
    w.fighters.forEach(function (g) { keys[keyOf(g)] = true; });
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', zoneId: ZONE,
        paths: paths, loadoutPath: LOADOUT, loadoutKeys: over.loadoutKeys || keys,
        waveIndex: over.waveIndex || 0
    });
    if (over.step) r.step = over.step;
    w.st.begin({
        templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    return w.st.run();
}

// A scenario run at opts.step (default Muster), trip opts.trip (default 0),
// of a series of opts.count maps. rec: { id, label, trips } as the scenario
// store gives it; the map is the world's BlackKnights. opts.zoneId is the
// open map's zone (default none); opts.closedAt the end of the previous map, stored in the map record.
function startScenario(w, rec, opts) {
    opts = opts || {};
    var r = w.st.newRun({
        id: opts.id || 42, templateId: '', scenarioId: rec.id, label: rec.label, adventure: 'BlackKnights',
        zoneId: opts.zoneId === undefined ? null : opts.zoneId,
        paths: [], loadoutPath: '', loadoutKeys: {}, waveIndex: 0,
        step: opts.step || w.S.RunStep.Muster, speedBuff: w.S.SpeedBuffChoice.None,
        trips: plain(rec.trips), trip: opts.trip || 0
    });
    w.st.begin({
        templateId: '', label: rec.label, adventure: 'BlackKnights', count: opts.count || 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    if (opts.closedAt !== undefined) w.st.maps().closedAt = opts.closedAt;
    return w.st.run();
}

function stepName(w) { return w.st.stepName(w.st.run().step); }

// The run's remembered home grids by key (generals without one are left out).
function gridsOf(r) {
    var out = {};
    r.generals.forEach(function (g) { if (g.homeGrid !== null) out[g.key] = g.homeGrid; });
    return out;
}

module.exports = {
    HOME:              HOME,
    ZONE:              ZONE,
    RUN_FILE:          RUN_FILE,
    LOADOUT:           LOADOUT,
    ADVENTURE_MANAGER: ADVENTURE_MANAGER,
    plain:             plain,
    keyOf:             keyOf,
    writeJson:         writeJson,
    patchCore:         patchCore,
    world:             world,
    drain:             drain,
    tick:              tick,
    ticksFor:          ticksFor,
    play:              play,
    runOut:            runOut,
    startRun:          startRun,
    startScenario:     startScenario,
    stepName:          stepName,
    gridsOf:           gridsOf
};
