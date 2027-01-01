/*
 * Production orders for troops and produceable buffs.
 *
 * Reads the home production queues (barracks, elite barracks and the buff
 * buildings), prices an order against the player's stock and population, and
 * builds the action def that orders it. An "item" is a unit or a produceable
 * buff; a name is tried as a unit first, then as a buff. Run the def with
 * S.core.actions.attempt. Which item to order and when stays with the caller.
 *
 * Host facts, kept here only:
 *   - queue 0 is the barracks, queue 8 the elite barracks; the unit definition
 *     (GetIsElite) picks which one a unit is trained in
 *   - queue 2 is the Bookbinder: one book per order, no stack setting
 *   - queue 4 holds the Mayor's House collections, ordered one at a time and picked
 *     up. An order there starts only when the collection, its costs and the stock
 *     of every cost are known to be right
 *   - queue 5 is the Rarity Provision House, a timed workshop
 *   - queue 7 trains tier-3 units, one message per order
 *   - a produceable buff (BuffSystem::cBuff GetProduceableBuffDefinitions) is
 *     made in the queue its group names: group '5' in queue 6, group '11' in
 *     queue 11, any other group in queue 1 (the provision house)
 *   - one production run of a buff yields GetProductionAmount() items, and
 *     its costs are per run; for a buff, queued() counts runs
 *   - an order is message 91 with a dTimedProductionVO, one message per stack
 *     shape (a count of full stacks, then the remainder)
 *   - the host's defines.MAX_PRODUCTION_AMOUNT (25) is the most the order
 *     panel allows per message; maxProductionAmount() reads it once and
 *     falls back to STACK_SIZE 25 only while it cannot be read
 *   - an entry can leave its queue minutes before its items show in the star
 *     menu; onTheWay() counts the items in that gap
 *
 * The buff list is read through buffTable(), once per read pass.
 *
 * The other production types (books, workshops, cooldown buildings) and the
 * per-type profiles live in core/production/queues.js; orderIn, queuedIn and
 * a typed costs() serve every type through those profiles.
 *
 * Failure contract: queued() reports an unreadable queue as null, never as 0,
 * so a failed read cannot look like an empty queue or a finished order. A
 * null stock or population reading counts as unaffordable.
 *
 * Bundle slot: core, after packets and before quests, resources and
 * specialists (core files load in name order). The core/production/ folder
 * loads before this file, so the exports are added to the object it started
 * instead of replacing it. Nothing here calls another core at load time.
 */

(function (S) {

    var QUEUE_BARRACKS = 0;
    var QUEUE_BOOKS    = 2;
    var QUEUE_COLLECTIONS = 4;
    var QUEUE_RARE     = 5;
    var QUEUE_TIER3    = 7;
    var QUEUE_ELITE    = 8;
    var STACK_SIZE     = 25;

    var BUFF_QUEUE_DEFAULT = 1;
    var BUFF_GROUP_QUEUES  = { '5': 6, '11': 11 };

    // Every buff queue: the default one and each group's own, ascending.
    var BUFF_QUEUES = (function () {
        var out = [BUFF_QUEUE_DEFAULT];
        for (var g in BUFF_GROUP_QUEUES) {
            if (BUFF_GROUP_QUEUES.hasOwnProperty(g) && out.indexOf(BUFF_GROUP_QUEUES[g]) < 0) out.push(BUFF_GROUP_QUEUES[g]);
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }());

    var ORDER_TIMEOUT_MS = 15000;

    // How long an order may be neither queued nor in the star menu before its
    // caller takes it for lost.
    var ORDER_LOST_MS = 600000;

    var MESSAGE_ORDER = 91;
    var VO_ORDER      = 'Communication.VO::dTimedProductionVO';

    // Precheck refusal for a failed queue read: nothing went out, so a caller
    // may try again.
    var QUEUE_UNREADABLE = S.kernel.read.readRefusal('production queue unreadable');

    // The produceable buff definitions as a plain array, or null when the
    // list cannot be read.
    function produceableDefs() {
        try {
            var defs = game.def('BuffSystem::cBuff');
            var f = S.kernel.hostRead.fn(defs, 'GetProduceableBuffDefinitions');
            if (!f) return null;
            return S.kernel.hostRead.list(f.call(defs, game.gi));
        } catch (e) {
            S.kernel.warn('production', 'GetProduceableBuffDefinitions threw:', e);
            return null;
        }
    }

    function has(o, k) { return S.kernel.is.has(o, k); }

    // One member of a buff definition, or undefined when it is missing or
    // throws. Each member is read once, so a definition the bridge hands out
    // half-readable cannot pass the check and then fail the call.
    function defMember(def, member) {
        try {
            return S.kernel.hostRead.call(def, member);
        } catch (e) {
            return undefined;
        }
    }

    // Builds the buff table from one read of the produceable list: each
    // definition's name and group are read once, so every lookup after it is
    // free of host calls. A definition without a usable name cannot be ordered
    // or matched, so it is skipped and counted instead of failing the list.
    function readBuffTable() {
        var defs = produceableDefs();
        if (defs === null) return null;
        var list = [];
        var byName = {};
        var skipped = 0;
        for (var i = 0; i < defs.length; i++) {
            var def = defs[i];
            var name = defMember(def, 'GetName_string');
            if (typeof name !== 'string' || !name) {
                skipped++;
                continue;
            }
            if (has(byName, name)) continue;
            var g = defMember(def, 'GetGroup_string');
            var group = g === undefined ? null : String(g);
            var queue = group === null ? null
                : (has(BUFF_GROUP_QUEUES, group) ? BUFF_GROUP_QUEUES[group] : BUFF_QUEUE_DEFAULT);
            var rec = { name: name, def: def, group: group, queue: queue };
            list.push(rec);
            byName[name] = rec;
        }
        if (skipped > 0) {
            S.kernel.debug('production', skipped + ' produceable buff definition(s) unreadable - skipped');
        }
        return { list: list, byName: byName, skipped: skipped };
    }

    // The produceable buffs as { list: [rec], byName: { name: rec }, skipped }
    // with rec = { name, def, group, queue }; group and queue are null when the
    // group cannot be read. skipped is the number of definitions without a readable
    // name. null when the list cannot be read. Read once per
    // read pass; the table is shared, so callers never change it.
    function buffTable() {
        return S.kernel.hostRead.cached('production.buffTable', readBuffTable);
    }

    // The buff table's record for a name, or null.
    function buffRec(name) {
        var t = buffTable();
        return (t && has(t.byName, name)) ? t.byName[name] : null;
    }

    // The produceable buff definition with this name, or null.
    function buffDef(name) {
        var rec = buffRec(name);
        return rec ? rec.def : null;
    }

    // true when the name is a produceable buff, false when the list reads and
    // lacks it, null when the list cannot be read. Units are not produceable
    // here.
    function isProduceable(name) {
        var t = buffTable();
        if (t === null) return null;
        return has(t.byName, name);
    }

    // Queue id for an item, or null when neither a unit nor a buff definition
    // knows it.
    function queueIdFor(name) {
        var elite = S.core.army.isElite(name);
        if (elite !== null && elite !== undefined) return elite ? QUEUE_ELITE : QUEUE_BARRACKS;
        var rec = buffRec(name);
        if (!rec) return null;
        if (rec.queue === null) {
            S.kernel.warn('production', 'GetGroup_string(' + name + ') unreadable');
            return null;
        }
        return rec.queue;
    }

    // The page of the Provision House a buff is made on, as the text of its group:
    // false when the list reads and the Provision House does not offer the item, null
    // when the list, a definition that could be the item or its group cannot be
    // read. Buildings with a queue of their own number their pages the same way, so a
    // page alone names no building.
    function provisionPage(name) {
        var t = buffTable();
        if (t === null) return null;
        if (!has(t.byName, name)) return t.skipped > 0 ? null : false;
        var rec = t.byName[name];
        if (rec.queue === null) return null;
        return rec.queue === BUFF_QUEUE_DEFAULT ? rec.group : false;
    }

    // Items one production run yields: 1 for a unit, the buff definition's
    // GetProductionAmount() for a buff, null when unreadable.
    function yieldOf(name) {
        if (S.core.army.unitBase(name)) return 1;
        var def = buffDef(name);
        if (!def) return null;
        try {
            var y = S.kernel.hostRead.call(def, 'GetProductionAmount');
            return (typeof y === 'number' && isFinite(y) && y >= 1) ? y : null;
        } catch (e) {
            S.kernel.warn('production', 'GetProductionAmount(' + name + ') threw:', e);
            return null;
        }
    }

    // Unit type of one queued entry, whichever accessor the host offers.
    function entryType(entry) {
        var v = S.kernel.hostRead.call(entry, 'GetType_string');
        if (v !== undefined) return v;
        v = S.kernel.hostRead.call(entry, 'GetType');
        if (v !== undefined) return v;
        return entry.type_string;
    }

    // Buffs whose queue entry was already logged this session.
    var entryLogged = {};

    // The amount of a buff entry is logged once so the first run can show
    // whether the host counts production runs or items there.
    function logEntry(name, amount) {
        if (entryLogged[name] || S.core.army.unitBase(name)) return;
        entryLogged[name] = true;
        S.kernel.log('production', 'queue entry ' + S.core.locale.resNamed(name) + ': GetAmount ' + amount + ', yield ' + yieldOf(name));
    }

    // One walk over the queue of a production type: { total } when every entry
    // was read, { missing: true } when there is no such queue, or { failed: why },
    // with threw set when why is the exception.
    function queuedOnce(type, item) {
        try {
            var q = S.core.production.queueOf(type);
            if (!q) return { missing: true };
            var vec = S.kernel.hostRead.list(q.mTimedProductions_vector);
            if (!vec) return { failed: 'queue entries unreadable' };
            var total = 0;
            for (var i = 0; i < vec.length; i++) {
                var e = vec[i];
                if (!e) return { failed: 'empty entry' };
                var kind = entryType(e);
                if (typeof kind !== 'string') return { failed: 'entry type unreadable' };
                if (kind !== item) continue;
                var a = S.kernel.hostRead.call(e, 'GetAmount');
                var amount = a === undefined ? e.amount : a;
                if (typeof amount !== 'number' || isNaN(amount)) return { failed: 'entry amount unreadable' };
                logEntry(item, amount);
                total += amount;
            }
            return { total: total };
        } catch (e2) {
            return { failed: e2, threw: true };
        }
    }

    // Amount of this item waiting in the queue of a production type (runs
    // for a buff, the entries' GetAmount summed without subtracting what is
    // already produced): a number, or null when the queue, its vector or an
    // entry cannot be read. An entry whose type cannot be read may be one of
    // this item, so it makes the queue unreadable and never the count smaller:
    // an order is sized from this count. The bridge drops single reads now and
    // then, so a failed walk is tried once more before the answer is null.
    function queuedInNow(type, item) {
        var first = queuedOnce(type, item);
        if (first.missing) return null;
        if (typeof first.total === 'number') return first.total;
        var second = queuedOnce(type, item);
        if (typeof second.total === 'number') {
            S.kernel.debug('production', 'queued(' + item + ') recovered on retry:', first.failed);
            return second.total;
        }
        if (second.threw) S.kernel.warn('production', 'queued(' + item + ') threw:', second.failed);
        return null;
    }

    // Inside a plan pass the queue is read once per type and item; outside a
    // pass (the orderIn verification, which never runs in one) it reads live.
    function queuedIn(type, item) {
        return S.kernel.hostRead.cached('production.queuedIn|' + type + '|' + item, function () {
            return queuedInNow(type, item);
        });
    }

    // Items of this type waiting in the item's queue (production runs for a
    // buff): a number, or null when the item has no queue or it cannot be
    // read.
    function queued(unit) {
        var id = queueIdFor(unit);
        if (id === null) return null;
        return queuedIn(id, unit);
    }

    // Items waiting in the queue: queued runs times the yield of one run.
    // null when either is unreadable.
    function queuedItems(name) {
        var q = queued(name);
        var y = yieldOf(name);
        return (q === null || y === null) ? null : q * y;
    }

    // queuedItems for an item in the queue of a production type.
    function queuedItemsIn(type, item) {
        var q = queuedIn(type, item);
        var y = S.core.production.yieldIn(type, item);
        return (q === null || y === null) ? null : q * y;
    }

    // Pure. Items that were ordered and show in neither the queue nor the stock
    // now: everything queued before the order plus what it added, less what is
    // queued now and what the stock rose since. rec: { count, queued, stock }, the
    // items ordered and the queued items and stock read before the send. An
    // earlier order still queued at that time is counted too. null when any of
    // the numbers is unreadable.
    function onTheWay(rec, queued, stock) {
        var finite = S.kernel.is.finite;
        if (!finite(rec.count) || !finite(rec.queued) || !finite(rec.stock) || !finite(queued) || !finite(stock)) return null;
        return Math.max(0, rec.count + rec.queued - queued - Math.max(0, stock - rec.stock));
    }

    // Cost lines [{ name, amount }] of a definition's GetCosts_vector, or null
    // when unreadable.
    function costLines(holder) {
        var f = S.kernel.hostRead.fn(holder, 'GetCosts_vector');
        if (!f) return null;
        var vec = S.kernel.hostRead.list(f.call(holder));
        if (!vec) return null;
        var out = [];
        for (var i = 0; i < vec.length; i++) {
            var c = vec[i];
            if (!c || typeof c.name_string !== 'string' || typeof c.amount !== 'number') return null;
            out.push({ name: c.name_string, amount: c.amount });
        }
        return out;
    }

    // Cost lines [{ name, amount }] of one item (per production run for a
    // buff), or null when unreadable. With a production type whose items are
    // neither units nor buffs (books, workshops), the type's own item list
    // prices it instead.
    function costs(unit, type) {
        if (typeof type === 'number') {
            var pr = S.core.production.profile(type);
            var K = S.ProductionKind;
            if (pr && pr.kind !== K.Units && pr.kind !== K.Buffs) {
                var info = S.core.production.itemInfo(type, unit);
                return info ? info.costs : null;
            }
        }
        try {
            var ub = S.core.army.unitBase(unit);
            return costLines(ub || buffDef(unit));
        } catch (e) {
            S.kernel.warn('production', 'costs(' + unit + ') threw:', e);
            return null;
        }
    }

    var maxAmount = null;

    // The host's most items per order message, read once because it is a
    // static constant. An unreadable value answers STACK_SIZE and caches
    // nothing, so a later readable value still wins.
    function maxProductionAmount() {
        if (maxAmount !== null) return maxAmount;
        try {
            var d = game.def('defines');
            var v = d ? d.MAX_PRODUCTION_AMOUNT : null;
            if (typeof v === 'number' && v > 0 && v === Math.floor(v)) {
                maxAmount = v;
                return v;
            }
        } catch (e) { /* defines not readable yet */ }
        return STACK_SIZE;
    }

    // Splits n units into stack shapes: [{ amount, count }] with the full
    // stacks first and the remainder last. Each shape is one message.
    function stacks(n, size) {
        var out = [];
        if (typeof n !== 'number' || !(n > 0) || n !== Math.floor(n)) return out;
        var per = (typeof size === 'number' && size > 0) ? size : maxProductionAmount();
        var full = Math.floor(n / per);
        var rest = n - full * per;
        if (full > 0) out.push({ amount: per, count: full });
        if (rest > 0) out.push({ amount: rest, count: 1 });
        return out;
    }

    // Resources missing for n items: [{ name, need, have }]. have is null when
    // that reading failed, and a null reading counts as missing. null when the
    // item's costs cannot be read.
    function shortfalls(unit, n) {
        return jointShortfalls([{ unit: unit, count: n }]);
    }

    // Like shortfalls, for several orders paid from the same stock: the needs
    // are summed per resource over all orders, so two orders that fit alone
    // but not together are reported short. orders: [{ unit, count, type? }];
    // the field is called unit but holds any item name, and the optional type
    // is the production type that prices it (see costs). null when any item's
    // costs cannot be read.
    function jointShortfalls(orders) {
        var names = [];
        var needs = {};
        var i;
        for (i = 0; i < orders.length; i++) {
            var list = costs(orders[i].unit, orders[i].type);
            if (list === null) return null;
            for (var j = 0; j < list.length; j++) {
                var name = list[j].name;
                if (!needs.hasOwnProperty(name)) {
                    needs[name] = 0;
                    names.push(name);
                }
                needs[name] += list[j].amount * orders[i].count;
            }
        }
        var out = [];
        for (i = 0; i < names.length; i++) {
            var have = names[i] === S.core.resources.POPULATION
                ? S.core.resources.freePopulation()
                : S.core.resources.amount(names[i]);
            if (typeof have !== 'number' || have < needs[names[i]]) {
                out.push({ name: names[i], need: needs[names[i]], have: typeof have === 'number' ? have : null });
            }
        }
        return out;
    }

    function affordable(unit, n) {
        var missing = shortfalls(unit, n);
        return missing !== null && missing.length === 0;
    }

    // Population cost of one unit: a number (0 when the unit costs none), or
    // null when the costs cannot be read.
    function populationCost(unit) {
        var list = costs(unit);
        if (list === null) return null;
        for (var i = 0; i < list.length; i++) {
            if (list[i].name === S.core.resources.POPULATION) return list[i].amount;
        }
        return 0;
    }

    // Pure. orders: [{ population, count }], population being the per-unit
    // Population cost. Returns how much population is missing for all of them
    // together, floored at 0; null when an input is not a number.
    function populationShortfall(orders, free) {
        if (typeof free !== 'number' || isNaN(free)) return null;
        var sum = 0;
        for (var i = 0; i < orders.length; i++) {
            if (typeof orders[i].population !== 'number' || typeof orders[i].count !== 'number') return null;
            sum += orders[i].population * orders[i].count;
        }
        return Math.max(0, sum - free);
    }

    // buildings.grid is the one reader of a building's GetGrid; the try covers
    // the productionBuilding read, which can throw.
    function buildingGrid(q) {
        try {
            var g = S.core.buildings.grid(q.productionBuilding);
            return typeof g === 'number' ? g : null;
        } catch (e) {
            return null;
        }
    }

    // Entries in a queue, of any item, or null when unreadable.
    function entryCount(q) {
        try {
            var vec = q.mTimedProductions_vector;
            return (vec && typeof vec.length === 'number') ? vec.length : null;
        } catch (e) {
            return null;
        }
    }

    // Order n of an item into the queue of a production type. opts:
    // { stack, grid, behind }; stack is the items per message of a stackable type
    // (maxProductionAmount() by default), grid the producing building (the queue's own
    // building by default). behind: true lets the order go behind the entries of
    // other items, past the entry limit of the type, but never behind one of its own
    // item; a strict type (see profile) ignores it. Verified once the item's queued total has grown
    // by n over the total read just before the first send, or, for a buff
    // ordered into a queue with none of it queued, once that growth plus the
    // star-menu stock rise (in runs) reaches n: a fast order can reach the
    // star menu before any poll sees it in the queue. A stock unreadable
    // before the send is read once more. A retry orders only what neither
    // shows, so a late first order is never doubled; a buff ordered into a
    // queue with none of it queued is not retried while its stock is
    // unreadable, and a type not confirmed live is never retried. One send never
    // orders more than n, and a send that cannot read the queue orders nothing.
    function orderIn(type, item, n, opts) {
        opts = opts || {};
        var label = 'order ' + n + ' ' + S.core.production.itemNamed(type, item) + ' (queue ' + type + ')';
        var pr = S.core.production.profile(type);
        var isBuff = !!pr && pr.kind === S.ProductionKind.Buffs;
        // True once this attempt has issued an order: the next send is a retry.
        var ordered = false;

        function gridOf(q) {
            return typeof opts.grid === 'number' ? opts.grid : buildingGrid(q);
        }

        // Stackable types split an order into full stacks and a remainder;
        // every other type takes the whole order as one message.
        function shapesOf(remaining) {
            if (pr && pr.stackable) return stacks(remaining, opts.stack || maxProductionAmount());
            if (typeof remaining !== 'number' || !(remaining > 0) || remaining !== Math.floor(remaining)) return [];
            return [{ amount: remaining, count: 1 }];
        }

        // Star-menu stock of a buff, else null. Workshop and resource kinds
        // are left out: the economy moves resource amounts, so a rise there
        // proves nothing about this order.
        function stockNow() {
            if (!isBuff) return null;
            return S.core.production.stockOf(type, item);
        }

        // The stock before the send. The bridge can drop a member for one read and
        // serve it on the next, and without this number a run delivered before any
        // poll could never be verified, so a failed read is tried once more. Null
        // stays null: taking it as 0 would count stock already there as delivered.
        function stockBefore() {
            var first = stockNow();
            if (first !== null || !isBuff) return first;
            var second = stockNow();
            S.kernel.log('production', label + ': stock unreadable before the send, read again:',
                second === null ? 'still unreadable' : second);
            return second;
        }

        // Runs of this order visible now, or null when the queue is
        // unreadable. The stock rise counts only when none of the item was
        // queued before the order: a run delivered from an older entry would
        // raise the stock too and fake a sign of this one. A stock fall only
        // hides a rise, so it counts as none; an unreadable stock adds
        // nothing. With needStock (a retry) an unreadable stock gives null
        // instead: a delivered run could not be told from a lost one, and
        // ordering again could double it.
        function shownRuns(base, needStock) {
            var q = queuedIn(type, item);
            if (!base || typeof q !== 'number' || typeof base.queued !== 'number') return null;
            var runs = q - base.queued;
            if (isBuff && base.queued === 0) {
                var now = stockNow();
                var y = S.core.production.yieldIn(type, item);
                if (typeof base.stock === 'number' && typeof now === 'number' && typeof y === 'number' && y > 0) {
                    runs += Math.floor(Math.max(0, now - base.stock) / y);
                } else if (needStock) {
                    return null;
                }
            }
            return runs;
        }

        function sendShapes(q, remaining) {
            var shapes = shapesOf(remaining);
            var grid = gridOf(q);
            if (shapes.length === 0 || grid === null) return false;
            var pt = q.mProductionType;
            if (!S.kernel.is.finite(pt) || !S.kernel.is.finite(grid) || typeof item !== 'string') {
                S.kernel.warn('production', 'order: not sent, productionType is ' + typeof pt +
                    ', grid is ' + typeof grid + ', item is ' + typeof item);
                return false;
            }
            for (var i = 0; i < shapes.length; i++) {
                var vo = game.def(VO_ORDER, true);
                if (!vo) return false;
                vo.productionType = pt;
                vo.type_string = item;
                vo.amount = shapes[i].amount;
                vo.stacks = shapes[i].count;
                vo.buildingGrid = grid;
                if (!S.core.packets.sendMessage(MESSAGE_ORDER, vo)) return false;
            }
            return true;
        }

        var def = {
            label:     label,
            category:  'production',
            timeoutMs: ORDER_TIMEOUT_MS,

            precheck: function () {
                if (!S.core.zone.isHome()) return 'not on the home zone';
                if (typeof n !== 'number' || !(n > 0) || n !== Math.floor(n)) return 'invalid amount';
                if (!pr || !pr.orderable) return 'not orderable';
                if (typeof pr.perOrderMax === 'number' && n > pr.perOrderMax) return 'one run per order';
                // Read again at the send: what was available at the plan can have ended.
                if (pr.strict && S.core.production.isProducible(type, item) !== true) return 'not confirmed as available';
                var q = S.core.production.queueOf(type);
                if (!q) return 'production queue missing';
                if (gridOf(q) === null) return 'production building missing';
                var own = queuedIn(type, item);
                if (typeof own !== 'number') return QUEUE_UNREADABLE;
                if (pr.maxEntries !== null && !(opts.behind === true && !pr.strict && own === 0)) {
                    var count = entryCount(q);
                    if (count === null) return QUEUE_UNREADABLE;
                    if (count >= pr.maxEntries) return 'queue full';
                }
                var missing = jointShortfalls([{ unit: item, count: n, type: type }]);
                if (missing === null) return 'unit costs unreadable';
                if (missing.length > 0) return 'cannot afford: ' + missing[0].name;
                return null;
            },

            baseline: function () {
                ordered = false;
                return { queued: queuedIn(type, item), stock: stockBefore() };
            },

            send: function (base) {
                var shown = shownRuns(base, ordered);
                if (shown === null) return S.core.actions.NOT_SENT;
                if (shown < 0) {
                    S.kernel.log('production', label + ': queue now ' + (base.queued + shown) +
                        ', below the ' + base.queued + ' before the order, difference ' + shown);
                }
                // An older entry that ended, or a bad read, lowers the count.
                // That says nothing about this order and must never raise it
                // above n.
                var remaining = n - Math.max(0, shown);
                if (!(remaining > 0)) return false;
                var q = S.core.production.queueOf(type);
                if (!q) return false;
                ordered = true;
                return sendShapes(q, remaining);
            },

            check: function (base) {
                var shown = shownRuns(base);
                return shown !== null && shown >= n;
            },

            describe: function (base) {
                var text = 'queued ' + (base ? base.queued : null) + ' -> ' + queuedIn(type, item);
                if (base && base.stock !== null && base.stock !== undefined) {
                    text += ', stock ' + base.stock + ' -> ' + stockNow();
                }
                return text;
            }
        };
        if (!pr || !pr.confirmed) def.retries = 0;
        return def;
    }

    // Order n items (production runs for a buff) into the item's own queue;
    // see orderIn. The label keeps the short form callers log.
    function order(unit, n) {
        var label = 'order ' + n + ' ' + S.core.locale.resNamed(unit);
        var id = queueIdFor(unit);
        if (id === null) {
            return {
                label:     label,
                category:  'production',
                timeoutMs: ORDER_TIMEOUT_MS,
                precheck:  function () {
                    if (!S.core.zone.isHome()) return 'not on the home zone';
                    if (typeof n !== 'number' || !(n > 0) || n !== Math.floor(n)) return 'invalid amount';
                    return 'unknown item';
                },
                send:      function () { return false; },
                check:     function () { return false; }
            };
        }
        var def = orderIn(id, unit, n);
        def.label = label;
        return def;
    }

    if (!S.core.production) S.core.production = {};
    var P = S.core.production;
    P.QUEUE_BARRACKS      = QUEUE_BARRACKS;
    P.QUEUE_BOOKS         = QUEUE_BOOKS;
    P.QUEUE_COLLECTIONS   = QUEUE_COLLECTIONS;
    P.QUEUE_RARE          = QUEUE_RARE;
    P.QUEUE_TIER3         = QUEUE_TIER3;
    P.QUEUE_ELITE         = QUEUE_ELITE;
    P.QUEUE_BUFFS         = BUFF_QUEUE_DEFAULT;
    P.BUFF_QUEUES         = BUFF_QUEUES;
    P.STACK_SIZE          = STACK_SIZE;
    P.QUEUE_UNREADABLE    = QUEUE_UNREADABLE;
    P.maxProductionAmount = maxProductionAmount;
    P.queueIdFor          = queueIdFor;
    P.queued              = queued;
    P.queuedIn            = queuedIn;
    P.isProduceable       = isProduceable;
    P.provisionPage       = provisionPage;
    P.yieldOf             = yieldOf;
    P.queuedItems         = queuedItems;
    P.queuedItemsIn       = queuedItemsIn;
    P.onTheWay            = onTheWay;
    P.ORDER_LOST_MS       = ORDER_LOST_MS;
    P.costs               = costs;
    P.costLines           = costLines;
    P.stacks              = stacks;
    P.shortfalls          = shortfalls;
    P.jointShortfalls     = jointShortfalls;
    P.affordable          = affordable;
    P.populationCost      = populationCost;
    P.populationShortfall = populationShortfall;
    P.entryType           = entryType;
    P.produceableDefs     = produceableDefs;
    P.buffTable           = buffTable;
    P.buildingGrid        = buildingGrid;
    P.order               = order;
    P.orderIn             = orderIn;

}(Steward));
