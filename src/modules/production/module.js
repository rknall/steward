/*
 * Production module.
 *
 * Keeps the timed production queues of the home zone busy. Each plan pass
 * runs three phases, each capped per pass and each in its own try/catch:
 *
 *   complete  (bookComplete) finishes the head entry of a queue that waits
 *             for completion (the Bookbinder and the Mayor's House), at
 *             most one per pass, and only while that building's row is
 *             enabled.
 *   standing  (standing) runs the automatic queues: one need per enabled
 *             row goes into the demand ledger, and the planner orders it
 *             only while that building's queue holds no entry. The order
 *             is one message of the row's Items runs (itemsFor), at most
 *             ordersPerPass orders, each verified through
 *             S.core.production.orderIn. A building that is producing
 *             anything needs nothing added. The Mayor's House is such a
 *             row too: one collection at a time, next to its pick-up, and
 *             a row of it without an item is only picked up.
 *
 *             (limit) A row with a limit is ordered only while the amount
 *             of its item, where its runs arrive, is below the limit
 *             (limitInfo). An amount that cannot be read holds the row too:
 *             it is never taken as 0. The amount is read anew on each pass,
 *             so ordering resumes by itself, and once more when the queued
 *             order runs. A held row puts no need in the ledger, because a
 *             need would also reserve resources against the other owners.
 *             Buffs and the complete phase do not follow the limit.
 *
 *             (buffs) Each order of an enabled row with a buff carries that
 *             buff when the producer shows no running production buff, at
 *             most buffsPerPass per pass. A buff is spent only on a
 *             building that works on the row's item, either just given
 *             work by this module or found producing it (reapply below),
 *             or, for a row without an item, on any unfinished production,
 *             never on one that already has a buff. A running buff of
 *             another kind is left alone too: it is never replaced or
 *             topped up. The order's buff is queued only after the order
 *             is verified, because S.core.actions.attempt queues its steps
 *             at the end of the kernel queue: a buff queued in the same
 *             pass would run before the order is sent, against an idle
 *             building. The shared S.core.buffing engine re-checks the
 *             building then, so each apply is verified on it. A row with a
 *             buff but no item orders nothing, and while buffsWithoutItem
 *             is on the reapply buffs whatever its building produces.
 *             The Engineering Manual of the Siege Workshop is a zone buff:
 *             it goes to the zone under the same rules, but what counts is
 *             whether it runs in the zone, not the building's own buff.
 *   reapply   (tryReapply) gives the buff back to a building whose buff ran
 *             out while it still works: the order rider reaches only idle
 *             queues. It runs only while both buffs and standing are on,
 *             for an enabled row with a buff whose producer is producing the
 *             row's own item, or anything when the row has no item (the
 *             queue's current entry, unfinished), and shows no production
 *             buff of any kind. A row without an item also needs
 *             buffsWithoutItem on. Each is one verified apply through the
 *             buff engine, sharing buffsPerPass, the stock count and the
 *             grid claims with the order riders, which go first. An
 *             unreadable buff state, queue or stock waits, and so does an
 *             unreadable head item when the row has an item; none is ever
 *             read as "expired".
 *
 * A row acts only while its own switch (enabled) is on. An item the host
 * would not let the player order now (S.core.production.isProducible gives
 * false) is not ordered, and that is said once per row until it changes.
 * An unreadable check does not stop an order, except on a strict queue type
 * (the Mayor's House): a collection uses up items found on the island, so it
 * starts only when it is known to be available. A type that takes no
 * production buff (the Mayor's House again) is never buffed, even when its
 * row has a stored buff.
 *
 * One producer per name: the host queue is per production type and runs at
 * one building, and autoTSO picks the highest-level building of a name for
 * both orders and buffs. highest(name) is that building, as
 * S.core.production.producer(name) picks it. It is the only
 * order grid and the only buff target, and a lower-level building of the
 * same name is never used as a fallback, because it does not run the
 * queue.
 *
 * Scope: only names whose buildings have a productionQueue (queueNames()).
 * Continuous resource production without a queue (sawmills, farms) is
 * buffed and run elsewhere. Mines and masons belong to the mining module,
 * which derives them from S.core.deposits.types(); this module derives the
 * same names and never orders into or buffs them. A name the manager
 * hides by name (the model's list) is never ordered or buffed either, even
 * when a saved row of it is enabled.
 *
 * Automatic queues are priced by the planner against every other owner's
 * needs in priority order, so an adventure run's RunNow need keeps its
 * resources and an automatic queue waits. A kind, item or production type
 * another owner holds (adventure troops while a run is active) is not
 * ordered here. The hold is asked again when a queued order runs, so an
 * order planned just before the hold does not go out; an entry already in
 * the host queue is never touched.
 *
 * Guards: an order not seen in its queue holds that building for 30 min
 * and counts a miss on the order breaker. The hold is a planner hold, so a
 * held name reads Held and takes no ordersPerPass slot or resources from
 * another name. Five misses in a row pause all
 * automatic queues until a probe is verified or the user resets the
 * breaker. The buff engine keeps its own breaker and grid holds the same
 * way. The order hold is set right before the send and cleared when the
 * order is verified or refused, so an order the queue drops after it went
 * out (leaving home) still holds the building for 30 min. An unseen order
 * whose entry shows up while its hold stands is taken as verified then:
 * the hold is cleared, the breaker verified and the rider buff queued.
 * Breakers, holds
 * and the placed set are memory only, so a script reload resets them.
 *
 * Off (enabled false) stops only this module's own work: its queued
 * actions are cancelled and its needs dropped. Adventure runs keep
 * ordering their own items and troops. Automatic queues off drops the
 * needs only. A queued action re-checks its own switch when it runs, so a
 * sub-switch turned off needs no cancel.
 *
 * Settings stored before the automatic-queue shape are migrated once at
 * boot (migrateSettings), because a deep merge alone never drops the old
 * keys or shows a new default.
 *
 * Honours the kernel's busy contract: the queued actions keep the module
 * busy until they drain, so a second plan() never piles work on top.
 */

(function (S) {

    if (!S.modules.production) S.modules.production = {};

    var OWNER = 'production';

    // An order not seen in its queue may still have landed; waiting 30 min
    // keeps a wrong assumption to one order per building per half hour.
    var ORDER_HOLD_MS    = 1800000;
    // A completion that failed is not resent for 30 min, so a message with no
    // seen effect goes out at most once per queue in that time.
    var COMPLETE_HOLD_MS = 1800000;
    // The order's entry can need a host tick before the building reads
    // producing, so a buff waits this many retries before the engine judges it.
    var BUFF_START_RETRIES = 1;
    // The hold label of a name whose last order was not seen or failed.
    var UNSEEN_HOLD      = 'an unseen order';

    var orderBreaker = S.core.breaker.create({
        category:   'production',
        label:      'order breaker',
        missText:   'orders in a row were not seen in their queue',
        pausedText: 'automatic queues are paused',
        resumeText: 'automatic queues resume'
    });

    var buffEngine = S.core.buffing.create({
        category:   'production',
        label:      'buff breaker',
        missText:   'buff applies in a row were not seen on their building',
        pausedText: 'production building buffing is paused',
        resumeText: 'buffing resumes'
    });

    var holds         = {};   // building name -> order hold until, on the order breaker clock
    var lateSeen      = {};   // building name -> unseen order still watched while its hold stands
    var completeHolds = {};   // type -> completion hold until, on the order breaker clock
    var placed        = {};   // 'type|item' -> true for entries this module placed this session
    var unproducible  = {};   // building name -> the item last said to be not orderable, and why
    var atLimit       = {};   // building name -> the held state last said for its limit
    var lastPass      = { at: 0, rows: [], limited: [] };
    var said          = {};   // debug lines already written this session

    function has(o, k) { return S.kernel.is.has(o, k); }

    function debugOnce(key) {
        if (said[key]) return;
        said[key] = true;
        S.kernel.debug.apply(S.kernel, ['production'].concat(Array.prototype.slice.call(arguments, 1)));
    }

    // Merged per building (the building template, the default row, then the
    // stored row) so a partly stored entry keeps the default fields it lacks.
    function readSettings() {
        return S.kernel.settings.merged('production', S.modules.production.defaultSettings, {
            rows: { buildings: { template: S.modules.production.defaultBuilding || {} } }
        });
    }

    // One stored row in the automatic-queue shape. The old shape kept an
    // amount to top up to; that amount becomes the runs of one order, so a
    // row that ordered before keeps ordering about as much. A row that
    // already has its switch was written in the new shape and keeps it.
    function migrateRow(row) {
        var out = {};
        var f;
        for (f in row) out[f] = row[f];
        out.item = typeof row.item === 'string' ? row.item : '';
        out.buff = typeof row.buff === 'string' ? row.buff : '';
        if (typeof row.enabled === 'boolean') return out;
        var amount = typeof row.amount === 'number' ? Math.floor(row.amount) : 0;
        out.items = amount > 0 ? Math.min(amount, S.core.production.maxProductionAmount()) : 1;
        out.enabled = !!((out.item && row.amount > 0) || out.buff);
        return out;
    }

    // Once per stored settings shape: rows move to { item, items, buff,
    // enabled }, and Bookbinder collection is switched on, since it now
    // follows the Bookbinder row's own switch. A fresh install has nothing
    // stored and gets the defaults instead. A failed write leaves the
    // version as it was, so the next boot tries again.
    function migrateSettings() {
        try {
            var raw = S.kernel.settings.read('production');
            var version = (S.modules.production.defaultSettings || {}).settingsVersion;
            if (!raw || raw.settingsVersion === version) return;
            var next = {};
            var key;
            for (key in raw) next[key] = raw[key];
            var rows = {};
            var count = 0;
            var stored = raw.buildings || {};
            for (key in stored) {
                if (!has(stored, key)) continue;
                var row = stored[key];
                if (!row || typeof row !== 'object') { rows[key] = row; continue; }
                rows[key] = migrateRow(row);
                count++;
            }
            next.buildings = rows;
            next.bookComplete = true;
            next.settingsVersion = version;
            if (S.kernel.settings.write('production', next)) {
                S.kernel.log('production', 'production settings moved to automatic queues: ' + count +
                             ' rows; Bookbinder auto-complete on');
            } else {
                S.kernel.warn('production', 'production settings could not be moved to automatic queues;' +
                              ' trying again on the next boot');
            }
        } catch (e) {
            S.kernel.error('production', 'settings migration threw:', e);
        }
    }

    function clock() {
        return orderBreaker.clock();
    }

    // True only while the module and the given sub-switch are both on.
    function switchOn(key) {
        var s = readSettings();
        return !!(s && s.enabled && s[key]);
    }

    function rowOn(cfg) {
        return !!(cfg && cfg.enabled === true);
    }

    // Whether the reapply serves this row. A row with an item always
    // qualifies; one without needs its own switch on.
    function reapplies(s, cfg) {
        return !!S.kernel.is.str(cfg.item) || !!s.buffsWithoutItem;
    }

    function orderHeld(key) {
        return holds[key] > clock();
    }

    // The runs one order message of the type can carry, normalized once: a
    // number above 0, else 1. itemsFor and the window's fixed-1 decision
    // both read it.
    function runsMax(type) {
        var max = S.core.production.orderMax(type);
        return typeof max === 'number' && max > 0 ? max : 1;
    }

    // The runs of one order for a row: its Items value, whole and at least
    // 1, never more than one order message of the type can carry. The one
    // clamp, so a stored value is never trusted as is.
    function itemsFor(cfg, type) {
        var v = cfg ? Math.floor(cfg.items) : NaN;
        if (!(v > 0)) v = 1;
        return Math.min(v, runsMax(type));
    }

    // A stored limit in whole pieces; 0 is no limit.
    function limitOf(value) {
        var v = S.kernel.is.finite(value) ? Math.floor(value) : 0;
        return v > 0 ? v : 0;
    }

    // The one rule for "does the limit hold this row", for the plan pass, the
    // queued order and the views. possible is false when the item has no single
    // amount to count. amount is null when it cannot be read, and then a limit
    // holds the row: read as 0, it would order without end. A throw counts as
    // not readable, so one bad row never ends the phase for the others.
    function limitInfo(type, item, value) {
        var limit = limitOf(value);
        var arrival = null;
        var amount = null;
        try {
            arrival = S.core.production.arrivalOf(type, item);
            if (arrival) amount = S.core.production.madeStock(item, type);
        } catch (e) {
            S.kernel.warn('production', 'amount of', item, 'threw:', e);
        }
        if (!S.kernel.is.finite(amount)) amount = null;
        return {
            limit:    limit,
            possible: !!arrival,
            amount:   amount,
            where:    arrival && arrival.star === false ? 'in the mayor\'s house' : 'in the star',
            held:     limit > 0 && (amount === null || amount >= limit)
        };
    }

    // Why a held row waits, for the log.
    function waitText(info) {
        if (info.amount === null) return 'amount ' + info.where + ' not readable';
        return info.amount + ' of ' + info.limit + ' ' + info.where;
    }

    // Mines and masons are the mining module's; their names come from the
    // deposit types it manages.
    function ownedByMining(name) {
        var types;
        try { types = S.core.deposits.types(); }
        catch (e) { return false; }
        for (var i = 0; i < (types ? types.length : 0); i++) {
            if (types[i] && (types[i].mineName === name || types[i].masonName === name)) return true;
        }
        return false;
    }

    // Names the manager hides are never ordered or buffed, even from a
    // stale saved row: the model's hidden list is the one gate.
    function hiddenName(name) {
        var m = S.modules.production.model;
        return !!(m && typeof m.hiddenByName === 'function' && m.hiddenByName(name));
    }

    // The producer of a name; the rule lives in core.
    function highest(name) {
        return S.core.production.producer(name);
    }

    // name -> production type for every queue building name on the home
    // zone, mines and masons left out. {} when the buildings cannot be read.
    function queueNames() {
        var out = {};
        var types = S.core.production.queueTypes();
        for (var i = 0; i < (types ? types.length : 0); i++) {
            var bs = types[i].buildings || [];
            for (var j = 0; j < bs.length; j++) {
                var n = bs[j].name;
                if (typeof n !== 'string' || !n || has(out, n) || ownedByMining(n)) continue;
                out[n] = types[i].type;
            }
        }
        return out;
    }

    // True when a name of the given type has its row enabled. Collection
    // of a queue follows the switch of the building that runs it.
    function typeRowOn(s, names, type) {
        var cfgs = s.buildings || {};
        for (var name in names) {
            if (has(names, name) && names[name] === type && rowOn(cfgs[name])) return true;
        }
        return false;
    }

    function sortedKeys(o) {
        var out = [];
        for (var k in o) if (has(o, k)) out.push(k);
        out.sort();
        return out;
    }

    function isReady(ctx) {
        var s = readSettings();
        if (!s || !s.enabled) return false;
        if (!ctx || !ctx.zone || !ctx.zone.isHome) return false;
        return true;
    }

    function enqueue(ctx, name, params) {
        ctx.queued++;
        S.kernel.queue.add(name, params, ctx.queued === 1 ? 0 : ctx.delay);
    }

    // The steps of a verified order, shared by the in-time verify and a
    // late one. The buff waits for the verify because only then does the
    // building have work to buff; queueBuff says where it is queued.
    function orderSeen(name, type, item, grid, buff, queueBuff) {
        orderBreaker.verify(name);
        delete holds[name];
        delete lateSeen[name];
        placed[type + '|' + item] = true;
        if (buff) queueBuff('production.buff', [grid, name, buff, 0]);
    }

    // An unseen order can land after the observation window. While its
    // hold stands, the core's own check of that order runs each pass; once
    // the entry shows, the order counts as verified then. A record whose
    // hold ran out or was replaced ends here.
    function tryLate(s, ctx) {
        // The rider buff claims its grid, a cap slot and a stock unit the
        // way the other buff paths do: the released entry heads the queue
        // of a building that still reads unbuffed, so without the claim the
        // reapply phase of this same pass would buff that grid a second
        // time. A grid already claimed or a spent cap skips the rider; the
        // reapply of a later pass covers the building then.
        var queueBuff = function (n, p) {
            var grid = p[0];
            var buff = p[2];
            if (ctx.assigned[grid] || !(ctx.buffs < buffCap(s))) return;
            ctx.assigned[grid] = true;
            ctx.buffs++;
            var stock = has(ctx.buffStock, buff) ? ctx.buffStock[buff] : S.core.buffs.stock(buff, '');
            if (typeof stock === 'number') ctx.buffStock[buff] = stock - 1;
            enqueue(ctx, n, p);
        };
        for (var name in lateSeen) {
            if (!has(lateSeen, name)) continue;
            var rec = lateSeen[name];
            if (holds[name] !== rec.until || !orderHeld(name)) {
                delete lateSeen[name];
                continue;
            }
            if (rec.def.check(rec.base) === true) {
                S.kernel.log('production', rec.def.label, 'seen late — releasing', name);
                orderSeen(name, rec.type, rec.item, rec.grid, rec.buff, queueBuff);
            }
        }
    }

    function tryComplete(s, ctx, names) {
        if (!s.bookComplete) return;
        var types = S.core.production.queueTypes() || [];
        for (var i = 0; i < types.length; i++) {
            var type = types[i].type;
            var pr = S.core.production.profile(type);
            if (!pr || !pr.needsComplete) continue;
            if (!typeRowOn(s, names, type)) continue;
            if (completeHolds[type] > clock()) continue;
            var list = S.core.production.entries(type);
            if (!list || !list.length || !list[0].finished) continue;
            enqueue(ctx, 'production.complete', [type]);
            return;                               // one completion per pass
        }
    }

    // The buffs one plan pass may choose, shared by the order riders and
    // the reapply.
    function buffCap(s) {
        return s.buffsPerPass > 0 ? s.buffsPerPass : 0;
    }

    // The row gates both buff paths share: buffs on, a cap slot left, the
    // row on and not hidden, a buff that targets a queue name this module
    // owns and whose queue type takes buffs, and stock above 0. Returns
    // { cfg, buff, stock } or null. It claims nothing, so the caller decides
    // when the slot and stock are spent.
    function buffRow(s, ctx, names, name) {
        if (!s.buffs) return null;
        if (!(ctx.buffs < buffCap(s))) return null;
        var cfg = (s.buildings || {})[name];
        if (!rowOn(cfg)) return null;
        // refreshNeeds reports a hidden row that has an item; a hidden row
        // without one is skipped silently.
        if (hiddenName(name)) return null;
        var buff = cfg.buff;
        if (typeof buff !== 'string' || !buff) return null;
        if (ownedByMining(name)) {
            debugOnce('mining|' + name, name, 'is buffed by mining — skipping buff');
            return null;
        }
        if (!has(names, name)) {
            debugOnce('scope|' + name, name, 'has no production queue — its buff is not managed here');
            return null;
        }
        // A buff there would be spent without effect. The window offers none, so
        // a stored one is an old value and not worth a log line.
        var pr = S.core.production.profile(names[name]);
        if (pr && pr.takesBuff === false) return null;
        if (!S.core.buffs.queueBuffMatch(buff, name)) {
            debugOnce('match|' + name + '|' + buff, 'buff', buff, 'does not target', name, '— skipping buff');
            return null;
        }
        // Stock is read once per buff per pass and counted down locally,
        // because the buffs chosen so far have not left the stock yet.
        var stock = has(ctx.buffStock, buff) ? ctx.buffStock[buff] : S.core.buffs.stock(buff, '');
        // An unreadable stock is not an empty one: skip, say so once, and
        // leave ctx.buffStock alone so a null is never cached or counted down.
        if (typeof stock !== 'number') {
            debugOnce('stock|' + buff, 'buff', buff, 'stock unreadable — skipping buff');
            return null;
        }
        if (!(stock > 0)) return null;
        return { cfg: cfg, buff: buff, stock: stock };
    }

    // True only when the producer reads no running production buff of any
    // kind. A running buff is never replaced or topped up, whatever its
    // name, so only its presence is read. A running or unreadable state is
    // said once under the caller's key prefix, and again only after a
    // readable unbuffed read in between. A zone buff (the Engineering Manual)
    // runs on the zone, so for it the zone is asked instead of the building.
    function unbuffed(b, name, buff, key, tail) {
        if (S.core.buffs.isQueueZoneBuff(buff)) {
            var why = S.core.buffs.zoneBuffBlock(buff);
            if (why === null) {
                delete said[key + 'zone|' + name];
                return true;
            }
            debugOnce(key + 'zone|' + name, buff, 'for', name + ':', why, '— ' + tail);
            return false;
        }
        var on = S.core.buildings.hasProductionBuff(b);
        if (on === true) {
            debugOnce(key + 'buffed|' + name, name, 'already has a production buff — ' + tail);
            return false;
        }
        if (on !== false) {
            debugOnce(key + 'buffread|' + name, 'buff state of', name, 'unreadable — ' + tail);
            return false;
        }
        delete said[key + 'buffed|' + name];
        delete said[key + 'buffread|' + name];
        return true;
    }

    // The engine's verdict for a row's buff on its building.
    function verdictOf(b, buff, assigned) {
        if (!S.core.buffs.isQueueZoneBuff(buff)) return buffEngine.eligible(b, assigned);
        return buffEngine.eligibleAt(S.core.buildings.grid(b), assigned, function () {
            return S.core.buffs.queueBuffBlock(buff, b);
        });
    }

    function applyBuff(grid, name, buff) {
        buffEngine.apply(grid, name, buff, false, null, S.core.buffs.queueBuff(buff, grid, name));
    }

    // The buff to send with the order this pass places for a name, or ''.
    // A buff goes with an own order only to a producer that shows no
    // running production buff, so none is spent on top of a running one.
    // The row gates are buffRow's, shared with the reapply. The engine is
    // not asked here: the queue is idle by construction at plan time, so
    // the building would always read "not producing"; the buff action asks
    // it once the order has landed. A throw costs only the buff, never the
    // order.
    function buffFor(s, ctx, names, name) {
        try {
            var r = buffRow(s, ctx, names, name);
            if (!r) return '';
            var b = highest(name);
            if (!b) return '';
            if (!unbuffed(b, name, r.buff, '', 'no buff with this order')) return '';
            var grid = S.core.buildings.grid(b);
            if (ctx.assigned[grid]) return '';
            ctx.assigned[grid] = true;
            ctx.buffs++;
            ctx.buffStock[r.buff] = r.stock - 1;
            return r.buff;
        } catch (e) {
            S.kernel.error('production', 'buff choice threw:', e);
            return '';
        }
    }

    // Drops this module's needs and, when automatic queues are on, puts one
    // need per enabled row with an item whose name has a producer. An item
    // the host would not let the player order now puts no need; that is
    // said once, and again only after the row was orderable or changed in
    // between. A null (unreadable) check still puts the need, but not for a
    // strict type; that is said the same way with its own text. A row held by
    // its limit puts none either; it is said the same way, by state and not by
    // amount, and the held rows are returned as { name, type, item, limit, amount }.
    function refreshNeeds(s, names) {
        var demand = S.core.production.demand;
        demand.dropOwner(OWNER);
        var limited = [];
        if (!s.standing) return limited;
        var cfgs = s.buildings;
        var keys = sortedKeys(cfgs);
        var stillOut = {};
        var stillAtLimit = {};
        for (var i = 0; i < keys.length; i++) {
            var name = keys[i];
            var cfg = cfgs[name];
            if (!rowOn(cfg) || !S.kernel.is.str(cfg.item)) continue;
            if (hiddenName(name)) {
                debugOnce('hidden|' + name, name, 'is hidden by name — not ordered or buffed');
                continue;
            }
            if (!has(names, name) || !highest(name)) continue;
            var type = names[name];
            var producible = S.core.production.isProducible(type, cfg.item);
            var pr = S.core.production.profile(type);
            if (producible === false || (producible !== true && pr && pr.strict)) {
                var why = producible === false ? 'not producible' : 'not readable';
                var out = cfg.item + '|' + why;
                stillOut[name] = out;
                if (unproducible[name] !== out) {
                    S.kernel.debug('production', name + ' automatic queue ' + cfg.item +
                                   ' is ' + why + ' now - not ordering');
                }
                continue;
            }
            var info = limitOf(cfg.limit) > 0 ? limitInfo(type, cfg.item, cfg.limit) : null;
            if (info && info.held) {
                var state = cfg.item + (info.amount === null ? '|unreadable' : '|at limit');
                stillAtLimit[name] = state;
                if (atLimit[name] !== state) {
                    S.kernel.debug('production', name + ' automatic queue ' + cfg.item +
                                   ' waits: ' + waitText(info));
                }
                limited.push({ name: name, type: type, item: cfg.item, limit: info.limit, amount: info.amount });
                continue;
            }
            demand.put(OWNER, name, {
                label:    'Automatic queue: ' + S.core.locale.bui(name),
                type:     type,
                item:     cfg.item,
                items:    itemsFor(cfg, type),
                basis:    S.DemandBasis.Queue,
                priority: S.ProductionPriority.Standing
            });
        }
        unproducible = stillOut;
        atLimit = stillAtLimit;
        return limited;
    }

    // The hold another owner has on this kind, item or production type, or
    // null.
    function foreignHold(kind, item, type) {
        return S.core.production.demand.isHeld(kind, item, OWNER, type);
    }

    // An order hold is a planner hold, so a held name reads Held and is
    // neither priced nor counted against maxOrders. The planner's hook is
    // keyed by item, so two names standing on the same item are both held
    // while one of them is: an unseen order of that item may still land,
    // and holding both is the safe side. orderRuns makes every own need an
    // idle-only order of the row's Items runs.
    function planOpts(s) {
        var heldItems = {};
        var cfgs = s.buildings || {};
        for (var key in cfgs) {
            if (!has(cfgs, key) || !orderHeld(key)) continue;
            var item = cfgs[key] && cfgs[key].item;
            if (S.kernel.is.str(item)) heldItems[item] = true;
        }
        return {
            actFor:    OWNER,
            maxOrders: s.ordersPerPass > 0 ? s.ordersPerPass : 0,
            orderRuns: function (n) { return n.owner === OWNER ? itemsFor(cfgs[n.key], n.type) : null; },
            isHeld:    function (kind, it, type) {
                return foreignHold(kind, it, type) ||
                    (has(heldItems, it) ? { owner: OWNER, label: UNSEEN_HOLD } : null);
            }
        };
    }

    function tryStanding(s, ctx, names) {
        var limited = refreshNeeds(s, names);
        if (!s.standing) {
            lastPass = { at: S.kernel.now(), rows: [], limited: limited };
            return;
        }
        var r = S.core.production.plan(S.core.production.demand.list(), planOpts(s));
        lastPass = { at: S.kernel.now(), rows: r.rows, limited: limited };
        for (var i = 0; i < r.orders.length; i++) {
            var o = r.orders[i];
            if (orderBreaker.admit(1) === 0) return;         // open and no probe due
            ctx.orders++;
            var buff = buffFor(s, ctx, names, o.key);
            // The stack equals the runs, so one message carries the whole order.
            enqueue(ctx, 'production.order', [o.type, o.item, o.runs, o.runs, o.key, buff]);
        }
    }

    // True when the entry producing now (the queue head) is unfinished and
    // is the row's own item, or the row has no item. A buff acts on current
    // production, so one spent while the building works on another item
    // (manual work) would go to that item; such a queue waits until the
    // row's item is the head. An empty queue is the order path's case
    // and a finished head waits for completion, so both are skipped
    // silently. An unreadable queue or head item waits and is said once. A
    // row without an item has no item to wait for, so any unfinished head
    // takes its buff, also one whose item name cannot be read.
    function headTakesBuff(type, name, item) {
        var list = S.core.production.entries(type);
        if (!S.kernel.is.array(list)) {
            debugOnce('entries|' + name, 'queue of', name, 'unreadable — buff not reapplied');
            return false;
        }
        delete said['entries|' + name];
        if (!list.length || list[0].finished) return false;
        if (!S.kernel.is.str(item)) return true;
        var head = list[0];
        if (typeof head.item !== 'string' || !head.item) {
            debugOnce('headitem|' + name, 'producing item of', name, 'unreadable — buff not reapplied');
            return false;
        }
        delete said['headitem|' + name];
        return head.item === item;
    }

    // Reapplies a row's buff that ran out while its queue still holds work:
    // the order rider only reaches idle queues. For a row without an item
    // this is the only buff path, since no order of its own carries the
    // buff, so it also gives the first buff; such a row is served only while
    // buffsWithoutItem is on. Runs after the standing phase, so the riders
    // take their cap slots first, and shares their cap, stock count and
    // grid claims. The engine's eligible is the only check that admits
    // through the breaker, so it is asked once per reapply, here, and never
    // again by the action.
    function tryReapply(s, ctx, names) {
        if (!s.buffs || !s.standing) return;
        var cfgs = s.buildings || {};
        var keys = sortedKeys(cfgs);
        for (var i = 0; i < keys.length; i++) {
            var name = keys[i];
            var cfg = cfgs[name];
            if (!rowOn(cfg)) continue;
            if (!reapplies(s, cfg)) continue;
            if (!(ctx.buffs < buffCap(s))) return;
            var r = buffRow(s, ctx, names, name);
            if (!r) continue;
            var b = highest(name);
            if (!b) continue;
            // The head is read before the buff state, so idle buildings and
            // other-item heads log no buff-state lines.
            if (!headTakesBuff(names[name], name, cfg.item)) continue;
            if (!unbuffed(b, name, r.buff, 're', 'buff not reapplied')) continue;
            var grid = S.core.buildings.grid(b);
            var verdict = verdictOf(b, r.buff, ctx.assigned);
            if (verdict === S.BuffVerdict.Stop) return;   // open and no probe due
            if (verdict !== S.BuffVerdict.Ok) {
                // Said once per refusal so a building that never gets its
                // buff back is not skipped without a trace.
                debugOnce('reblock|' + name, name, 'grid', grid,
                    'cannot take', r.buff, 'now:', S.core.buffs.queueBuffBlock(r.buff, b) || verdict);
                continue;
            }
            delete said['reblock|' + name];
            ctx.assigned[grid] = true;
            ctx.buffs++;
            ctx.buffStock[r.buff] = r.stock - 1;
            enqueue(ctx, 'production.rebuff', [grid, name, r.buff]);
        }
    }

    // The gap between queued actions; s defaults to the stored settings.
    function delayOf(s) {
        if (!s) s = readSettings();
        return typeof s.actionDelay === 'number' ? s.actionDelay : S.modules.production.defaultSettings.actionDelay;
    }

    // The phases share one read pass, so queueNames(), the phases and
    // the producer lookups read the queue types, each type's entries and the
    // building name index once per plan instead of once per caller. The pass
    // is safe because nothing in it sends: enqueue only adds to the kernel
    // queue, whose actions run later, outside this pass, and read fresh.
    function planPass(s) {
        var ctx = { assigned: {}, queued: 0, orders: 0, buffs: 0, buffStock: {},
                    delay: delayOf(s) };
        var names = {};
        try { names = queueNames(); }
        catch (e) { S.kernel.warn('production', 'queueNames threw:', e); }

        // First, so a released hold is gone before standing plans orders.
        try { tryLate(s, ctx); }
        catch (e0) { S.kernel.error('production', 'late check threw:', e0); }
        try { tryComplete(s, ctx, names); }
        catch (e1) { S.kernel.error('production', 'complete phase threw:', e1); }
        try { tryStanding(s, ctx, names); }
        catch (e3) { S.kernel.error('production', 'standing phase threw:', e3); }
        try { tryReapply(s, ctx, names); }
        catch (e4) { S.kernel.error('production', 'reapply phase threw:', e4); }
        return ctx;
    }

    function plan() {
        var s = readSettings();
        if (!s || !s.enabled) return;
        var ctx = S.kernel.hostRead.pass(function () { return planPass(s); });
        if (ctx.queued > 0) S.kernel.log('production', 'queued', ctx.queued, 'action(s)');
        return ctx;
    }

    function orderAction(params) {
        var type  = params[0];
        var item  = params[1];
        var runs  = params[2];
        var stack = params[3];
        var name  = params[4];
        var buff  = typeof params[5] === 'string' ? params[5] : '';

        if (!switchOn('standing')) {
            S.kernel.debug('production', 'automatic queues are off - skipping order of', item);
            return;
        }
        // Re-check: the producer may have changed since plan() queued.
        var b = highest(name);
        if (!b) {
            S.kernel.log('production', 'no', name, 'left — skipping order of', item);
            return;
        }
        // Re-check: another owner may have put a hold since plan() queued,
        // and this order would then take the queue ahead of it.
        var pr = S.core.production.profile(type);
        var held = foreignHold(pr ? pr.kind : null, item, type);
        if (held) {
            S.kernel.log('production', name, 'is held for', held.label || held.owner,
                         '— skipping order of', item);
            return;
        }
        // Re-check: the amount may have reached the limit, or the limit may
        // have been saved, since plan() queued.
        var cfg = (readSettings().buildings || {})[name];
        var info = cfg && limitOf(cfg.limit) > 0 ? limitInfo(type, item, cfg.limit) : null;
        if (info && info.held) {
            S.kernel.log('production', name, 'waits:', waitText(info), '— skipping order of', item);
            return;
        }
        var grid = S.core.buildings.grid(b);
        var def = S.core.production.orderIn(type, item, runs, { stack: stack, grid: grid });
        // An order can leave the queue for the star menu before a poll sees
        // it, and stay out of both for minutes. A retry inside this action
        // would order it twice. The hold set at the send is the one
        // try-again.
        def.retries = 0;
        var mine = false;   // true while this attempt owns holds[name]
        var sentBase;       // the queue read the send was made against
        if (typeof def.send === 'function') {
            var send = def.send;
            // The hold is in place before the host call, so an attempt the
            // queue drops after the send (leaving home ends it without
            // onDone) still holds the building, as an unseen order does.
            def.send = function (base) {
                if (orderHeld(name)) {
                    S.kernel.log('production', name + ' is held, nothing sent');
                    return S.core.actions.NOT_SENT;
                }
                holds[name] = clock() + ORDER_HOLD_MS;
                delete lateSeen[name];   // a new order replaces an older watch
                mine = true;
                sentBase = base;
                var res = send(base);
                if (res === S.core.actions.NOT_SENT) {
                    delete holds[name];
                    mine = false;
                }
                return res;
            };
        }

        function onDone(r) {
            var R = S.ActionResult;
            if (r.status === R.Verified) {
                // This runs inside a queued action, so the kernel files the
                // buff under this module: it stays cancellable and keeps it busy.
                orderSeen(name, type, item, grid, buff, function (n, p) {
                    S.kernel.queue.add(n, p, delayOf());
                });
            } else if (r.status === R.Failed && r.unseen) {
                holds[name] = clock() + ORDER_HOLD_MS;
                orderBreaker.miss();
                S.kernel.warn('production', r.label, 'was not seen in the queue — holding', name);
                if (mine && typeof def.check === 'function') {
                    lateSeen[name] = { def: def, base: sentBase, until: holds[name],
                                       type: type, item: item, grid: grid, buff: buff };
                }
            } else if (r.status === R.Failed) {
                holds[name] = clock() + ORDER_HOLD_MS;
                delete lateSeen[name];
            } else if (r.status === R.Refused) {
                delete lateSeen[name];
                // A refusal never leaves behind a hold this attempt put;
                // an older hold of another attempt stays.
                if (mine) delete holds[name];
                S.kernel.debug('production', r.label, 'refused:', r.reason);
            }
        }

        if (!S.core.actions.attempt(def, onDone)) {
            S.kernel.error('production', 'could not start', def.label);
        }
    }

    function buffAction(params) {
        var grid = params[0];
        var name = params[1];
        var buff = params[2];
        var tries = typeof params[3] === 'number' ? params[3] : 0;

        if (!switchOn('buffs')) {
            S.kernel.debug('production', 'buffs are off — skipping buff of', name);
            return;
        }
        // The producer may have changed (a building upgraded past it) since
        // the order was queued.
        var b = highest(name);
        if (!b || S.core.buildings.grid(b) !== grid) {
            S.kernel.debug('production', 'producer of', name, 'changed — skipping buff on grid', grid);
            return;
        }
        var st = S.core.buildings.productionState(b);
        if (st !== S.core.buildings.PRODUCING_STATE && tries < BUFF_START_RETRIES) {
            S.kernel.queue.add('production.buff', [grid, name, buff, tries + 1], delayOf());
            return;
        }
        // The engine holds the building checks (already buffed, not
        // producing, blockers), the grid hold and the breaker.
        var verdict = verdictOf(b, buff, null);
        if (verdict !== S.BuffVerdict.Ok) {
            S.kernel.debug('production', name, 'grid', grid, 'cannot take', buff, 'now:',
                           S.core.buffs.queueBuffBlock(buff, b) || verdict);
            return;
        }
        applyBuff(grid, name, buff);
    }

    // The reapply queued by tryReapply. Eligibility (and the breaker admit)
    // was judged at plan time, so it is not asked again: a second admit
    // would spend a probe twice. The switches, the row and the producer are
    // re-read, since any may have changed since plan() queued. The queue
    // head is not: that check is seconds old, and the engine's precheck
    // re-reads the building ("already buffed" by any buff, stock, match)
    // right before the send, so a buff that appeared in between is refused,
    // never sent on top.
    function rebuffAction(params) {
        var grid = params[0];
        var name = params[1];
        var buff = params[2];

        if (!switchOn('buffs') || !switchOn('standing')) {
            S.kernel.debug('production', 'buffs or automatic queues are off — skipping reapply of', name);
            return;
        }
        var s = readSettings();
        var cfg = (s.buildings || {})[name];
        if (!rowOn(cfg) || cfg.buff !== buff) {
            S.kernel.debug('production', 'row of', name, 'is off — skipping reapply');
            return;
        }
        if (!reapplies(s, cfg)) {
            S.kernel.debug('production', 'buffs of rows without an item are off — skipping reapply of', name);
            return;
        }
        var b = highest(name);
        if (!b || S.core.buildings.grid(b) !== grid) {
            S.kernel.debug('production', 'producer of', name, 'changed — skipping reapply on grid', grid);
            return;
        }
        applyBuff(grid, name, buff);
    }

    // Completes the head entry of a type's queue. A failure holds the queue,
    // so the next plans do not resend it at once.
    function completeNow(type) {
        var def = S.core.production.complete(type);
        var ok = S.core.actions.attempt(def, function (r) {
            if (r && r.status === S.ActionResult.Failed) completeHolds[type] = clock() + COMPLETE_HOLD_MS;
        });
        if (!ok) S.kernel.error('production', 'could not start', def.label);
    }

    // The switch and the building's row are both read again here, because
    // either may have been turned off since plan() queued the completion.
    function completeAction(params) {
        var type = params[0];
        var s = readSettings();
        if (!s.enabled || !s.bookComplete) {
            S.kernel.debug('production', 'auto-complete is off — skipping completion of queue', type);
            return;
        }
        if (!typeRowOn(s, queueNames(), type)) {
            S.kernel.debug('production', 'the row of queue', type, 'is not enabled — skipping completion');
            return;
        }
        completeNow(type);
    }

    function boot() {
        migrateSettings();
        if (!S.kernel.settings.read('production')) {
            S.kernel.settings.write('production', S.modules.production.defaultSettings);
        }
        S.kernel.queue.action('production.order', orderAction);
        S.kernel.queue.action('production.buff', buffAction);
        S.kernel.queue.action('production.rebuff', rebuffAction);
        S.kernel.queue.action('production.complete', completeAction);
    }

    // Called after a dashboard Save, after every submenu flip and after a
    // quick toggle to off. The kernel drops the queued work when the module
    // goes off; this hook withdraws the needs at once, instead of waiting for
    // them to expire. Automatic queues off withdraws them too. Other
    // sub-switches need nothing here, because each queued action re-checks its
    // switch when it runs.
    function applySettings() {
        var s = readSettings();
        var demand = S.core.production.demand;
        if (!s.enabled) {
            if (demand) demand.dropOwner(OWNER);
            return;
        }
        if (!s.standing && demand) demand.dropOwner(OWNER);
    }

    if (S.kernel.lifecycle && S.kernel.lifecycle.applySettings) {
        S.kernel.lifecycle.applySettings.production = applySettings;
    }

    var P = S.modules.production;
    P.readSettings  = readSettings;
    P.orderBreaker  = orderBreaker;
    P.buffEngine    = buffEngine;
    P.orderHolds    = function () { return holds; };
    P.lateSeen      = function () { return lateSeen; };
    P.completeHolds = function () { return completeHolds; };
    P.isPlaced      = function (type, item) { return placed[type + '|' + item] === true; };
    P.ownedByMining = ownedByMining;
    P.hiddenName    = hiddenName;
    P.highest       = highest;
    P.queueNames    = queueNames;
    P.itemsFor      = itemsFor;
    P.limitOf       = limitOf;
    P.limitInfo     = limitInfo;
    P.runsMax       = runsMax;
    P.lastPass      = function () { return lastPass; };

    S.kernel.register({
        id:       'production',
        priority: S.Priority.Normal,
        homeOnly: true,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        ui: {
            tab: 'production',
            dashboard: S.Dashboard.Economy,
            section: {
                id:    'production',
                title: 'Production',
                icon:  '⚙',
                side: function ($side, h) {
                    if (S.modules.production.side) return S.modules.production.side($side, h);
                },
                render: function ($main, h) {
                    if (S.modules.production.render) return S.modules.production.render($main, h);
                },
                summary: function (h) {
                    return S.modules.production.summary ? S.modules.production.summary(h) : '';
                },
                tiles: function (h) {
                    return S.modules.production.tiles ? S.modules.production.tiles(h) : [];
                }
            }
        },
        menu: {
            title: 'Production',
            items: function () {
                return S.modules.production.menu ? S.modules.production.menu.items() : [];
            }
        }
    });

}(Steward));
