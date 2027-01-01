/*
 * Production queues by type: profiles, readers and the completion def.
 *
 * Every timed production type has one queue on the home zone, but the types
 * do not share one queue model. A profile, derived only from the type id and
 * the host enum name and never from a list of building names, says what a
 * queue accepts and how its entries read. The readers return null when the
 * host cannot be read, never an empty value.
 *
 * Host facts, kept here only:
 *   - queues are per type, not per building: an order goes to
 *     GetProductionQueue(type) and the VO's buildingGrid picks the building;
 *     the highest-level building of a name is the one that produces, which
 *     producer(name) returns
 *   - the host enum Enums::TIMED_PRODUCTION_TYPE names a type id
 *   - units: queue 0 (barracks) and 8 (elite barracks) take any number of
 *     stacked orders; queue 7 (tier-3 units) is not confirmed live
 *   - buffs: queues 1, 6 and 11 by buff group, stacked like units; one run
 *     yields GetProductionAmount() items
 *   - books (queue 2, the Bookbinder): the items are the skill point ids, one
 *     book per order with no stack setting, and the price is the level whose
 *     amountProduced the player's producedAmount of that book has reached;
 *     a finished head entry (VO producedItems 1) waits for message 141 with
 *     the type as data
 *   - collections (queue 4, the Mayor's House): one run per order into an empty
 *     queue, and a finished head entry waits for message 141 like a book. The
 *     definitions are not in timedProductions_vector; every read of them goes
 *     through production/collections.js. What a collection makes is a star menu
 *     item, so the entry's name may be no resource
 *   - queue buildings have no ResourceCreation (GetResourceCreation() is
 *     null), so whether one is producing is read from its type queue, not
 *     from a production state
 *   - the culture building has a cooldown (getRemainingCooldown on the queue's
 *     productionBuilding), not a queue, and cannot be ordered into
 *   - any other type with a productionQueue is a timed workshop whose items
 *     are global.timedProductions_vector[type]
 *   - a VO's amount is items per stack and stacks the stack count; the stack
 *     count of every type is bounded by the host's defines.MAX_PRODUCTION_AMOUNT
 *     (read by maxProductionAmount()), and the SiegeWorkshop and Bookbinder
 *     have no stack setting
 *   - an entry's GetAmount() is summed for in-progress counts without
 *     subtracting GetProducedItems(); time left is
 *     ((amount - produced) * productionTime - collectedTime) / timeBonus
 *   - no queue capacity is known for any type, and event and special
 *     buildings have no known rules, so they read as unconfirmed workshops
 *   - one order message carries at most perOrderMax runs, else the host's
 *     maxProductionAmount() for every kind (orderMax), as the order panel's
 *     own amount slider does
 *
 * Availability, also host facts kept here only. Each item of itemsOf says
 * whether it can be ordered now (producible true, false or null) and, when
 * not, why:
 *   - the produceable buff list (GetProduceableBuffDefinitions) is already
 *     filtered by the event and quest rules, so a buff adds only two checks
 *   - adventure: BuffSystem::BuffAdventureController's static
 *     isActiveBuffAdventureBuffOrNormalBuff(name) is false for a buff of an
 *     adventure that is not running
 *   - recipe: gi.mRequirements.timedProductionRequirements_vector[key] is the
 *     lock of an item, a player skill, fulfilled when
 *     isFulfilledForSkillList(mCurrentPlayer.getSkills()) is true; an item
 *     without an entry has no lock. The key is the buff name, or a timed
 *     def's GetType()
 *   - a timed def (every other orderable type) also has an event and quest
 *     rule, Utils::RequirementsHelper's static checkRequirements(gi,
 *     requiresEvent, requiresQuest), and an upgrade-level window
 *     requiresUpgradeLevelMin..Max on the producing building's level; a
 *     bound that is not a number is no bound
 *   - a collection is offered while its event runs (event), from a player level
 *     on (level), and can have a recipe lock under its name (recipe)
 *   - pages: a buff's page is its group, titled LAB 'BuffGroup<g>'; a timed
 *     def's page is GetGroup() (else its group slot), titled LAB
 *     '<enum name>Group<g>'; a missing title reads 'Group <g>'
 *   - a check whose class, member or result cannot be read is null, never
 *     false: an unreadable check never hides an item
 *
 * A quest's own item is a timed def whose requiresQuest names that quest: one
 * text, several quest names separated by commas, empty for an item no quest
 * owns. isQuestItem(item, quest) reads this relation, and nothing else. The
 * timed lists also hold most produceable buffs, so the list a def stands in
 * does not say where its item is made: queueIdFor(item) does, for quest items
 * as for every other produceable buff. isTimedItem(item) tells whether any
 * timed list holds the item, which for one that is no produceable buff now means
 * that another building makes it.
 *
 * A timed list can hold a buff under another name than the star menu gives it:
 * RarityProductivityBuffLvl23 is the order of ProductivityBuffLvl23. Only the text
 * the game shows ties the two together, as no rule on the names holds for all of
 * them. madeAs(type, item) reads this pair.
 *
 * Where the runs of an item arrive, arrivalOf(type, item) answers, and only it:
 *   - a timed def carries its delivery in effects_vector. Of an effect with
 *     type_string 'buff' in any case (live: Buff), item_string is the star type
 *     and name_string the resource (null for none). Any other type_string
 *     delivers no plain star stack. GetProductionAmount() counts the first
 *     effect only
 *   - the default buff queue delivers the buff of the item's own name, bound to
 *     the resource its definition names. The other buff queues always book into
 *     the storehouse
 *   - the star menu collapses names: a type that starts with AddResource is stored
 *     as AddResource and one that starts with FillDeposit as FillDeposit, each
 *     bound to its resource, with the units as amount
 *   - an order of a timed queue or the default buff queue whose name holds
 *     AddResource_ goes to the storehouse when the buff definition of that name
 *     has isAllowInstantApplyOnProduce() true
 *   - a book is a resource in the mayor's house, not a star entry
 *   - a collection puts its output buff straight into the star menu, bound to the
 *     resource the definition of that buff names. The output's name can differ
 *     from the collection's
 *
 * madeStock(item, type) reads the stock at that place. madeStock(item), without a
 * type, takes the name the star menu gives the item and reads that stack, for a
 * deposit refill the one of its resource.
 *
 * Unconfirmed profiles (confirmed false) order with retries 0 and at most one
 * entry in the queue, so a wrong assumption costs one order, not a loop.
 *
 * queueOf, queueTypes, entries and itemsOf memoize inside a read pass
 * (S.kernel.hostRead.pass), so one render or planning pass reads each queue
 * and the building list once. So do the availability reads: the result per
 * item (production.avail|type|name), the player's skills (production.skills)
 * and each static class (production.static|name). So does isQuestItem
 * (production.isQuestItem|item|quest). Outside a pass they read
 * live. The action defs
 * (orderIn, complete) never run inside a pass, so their verification reads
 * always see the host as it is now.
 *
 * Bundle slot: core, under core/production/ and, like every file there,
 * before production.js. Every S.core.production.* reference happens at call
 * time; the top level only adds properties to S.core.production.
 */

(function (S) {

    if (!S.core.production) S.core.production = {};

    var COMPLETE_TIMEOUT_MS = 15000;
    var MESSAGE_COMPLETE    = 141;
    var ENUM_TYPES          = 'Enums::TIMED_PRODUCTION_TYPE';
    var CULTURE_ENUM        = 'culturebuilding';
    var ADVENTURE_BUFFS     = 'BuffSystem::BuffAdventureController';
    var REQUIREMENTS_HELPER = 'Utils::RequirementsHelper';
    // The type_string of a timed effect that puts a buff into the star menu, in lower
    // case: the live value is Buff, and the client ignores the case.
    var EFFECT_BUFF         = 'buff';

    function P() { return S.core.production; }

    // A host vector as a plain array, or null when it is not array-like.
    function toArray(vec) {
        return S.kernel.hostRead.list(vec);
    }

    function hostGlobal() {
        try { return game.def('global') || null; }
        catch (e) { return null; }
    }

    function num(v) {
        return S.kernel.is.num(v) ? v : null;
    }

    // Enum names read once per type. A failed read is not kept, so a later
    // readable name wins.
    var typeNames = {};

    function typeName(type) {
        if (typeof type !== 'number') return null;
        if (typeNames.hasOwnProperty(type)) return typeNames[type];
        try {
            if (typeof swmmo === 'undefined' || !swmmo || typeof swmmo.getDefinitionByName !== 'function') return null;
            var en = swmmo.getDefinitionByName(ENUM_TYPES);
            var name = S.kernel.hostRead.call(en, 'toString', [type], null);
            if (typeof name !== 'string' || !name) return null;
            typeNames[type] = name;
            return name;
        } catch (e) {
            return null;
        }
    }

    function readQueue(type) {
        try {
            var zone = S.core.zone.current();
            return S.kernel.hostRead.call(zone, 'GetProductionQueue', [type], null) || null;
        } catch (e) {
            S.kernel.warn('production', 'GetProductionQueue threw:', e);
            return null;
        }
    }

    function queueOf(type) {
        if (typeof type !== 'number') return null;
        return S.kernel.hostRead.cached('production.queueOf|' + type, function () { return readQueue(type); });
    }

    function isBuffQueue(type) {
        var list = P().BUFF_QUEUES;
        for (var i = 0; i < list.length; i++) if (list[i] === type) return true;
        return false;
    }

    function hasCooldown(type) {
        try {
            var q = queueOf(type);
            return !!(q && q.productionBuilding && typeof q.productionBuilding.getRemainingCooldown === 'function');
        } catch (e) {
            return false;
        }
    }

    function makeProfile(type, kind, enumName, o) {
        return {
            type:          type,
            kind:          kind,
            enumName:      enumName,
            orderable:     o.orderable !== false,
            perOrderMax:   typeof o.perOrderMax === 'number' ? o.perOrderMax : null,
            maxEntries:    typeof o.maxEntries === 'number' ? o.maxEntries : null,
            needsComplete: !!o.needsComplete,
            confirmed:     !!o.confirmed,
            stackable:     !!o.stackable,
            strict:        !!o.strict,
            takesBuff:     o.takesBuff !== false
        };
    }

    // What a production type accepts, or null for a non-number. strict: an order
    // starts only when its item is known to be available, so an unreadable check
    // refuses it. takesBuff false: a production buff has no effect there. Built fresh
    // on every call, so a culture building first seen without its enum name
    // is reclassified once the name reads.
    function profile(type) {
        if (typeof type !== 'number') return null;
        var p = P();
        var K = S.ProductionKind;
        var en = typeName(type);
        if (type === p.QUEUE_BARRACKS || type === p.QUEUE_ELITE) {
            return makeProfile(type, K.Units, en, { confirmed: true, stackable: true });
        }
        if (type === p.QUEUE_TIER3) return makeProfile(type, K.Units, en, { maxEntries: 1 });
        if (isBuffQueue(type)) return makeProfile(type, K.Buffs, en, { confirmed: true, stackable: true });
        if (type === p.QUEUE_BOOKS) {
            return makeProfile(type, K.Books, en, { perOrderMax: 1, maxEntries: 1, needsComplete: true });
        }
        // Strict, because a collection uses up items found on the island, which are
        // slow to replace: a doubt must cost a later start, never the items. No
        // buff, because the game's time bonus of a collection is always 1, so a
        // buff would be spent for nothing. Its cooldown member, if any, does not
        // matter.
        if (type === p.QUEUE_COLLECTIONS) {
            return makeProfile(type, K.Collections, en,
                { perOrderMax: 1, maxEntries: 1, needsComplete: true, strict: true, takesBuff: false });
        }
        var culture = en !== null ? String(en).toLowerCase() === CULTURE_ENUM : hasCooldown(type);
        if (culture) return makeProfile(type, K.Cooldown, en, { orderable: false, maxEntries: 0 });
        return makeProfile(type, K.Timed, en, { maxEntries: 1 });
    }

    // The most runs one order message of a type carries, or null for a
    // non-number type.
    function orderMax(type) {
        var pr = profile(type);
        if (!pr) return null;
        if (typeof pr.perOrderMax === 'number') return pr.perOrderMax;
        return P().maxProductionAmount();
    }

    // The queue type a building feeds: its queue's mProductionType, else the
    // building's own productionType.
    function buildingType(b) {
        var q = b.productionQueue;
        var t = q ? q.mProductionType : undefined;
        if (typeof t !== 'number') t = b.productionType;
        return typeof t === 'number' ? t : null;
    }

    // Every production type of the home zone with its buildings, highest
    // level first: [{ type, enumName, kind, buildings: [{ name, grid, level }] }],
    // sorted by type. [] off the home zone, null when the building list
    // cannot be read.
    function queueTypes() {
        return S.kernel.hostRead.cached('production.queueTypes', readQueueTypes);
    }

    function readQueueTypes() {
        if (S.core.zone.isHome() !== true) return [];
        var r = S.core.buildings.listRead();
        // Not ok means unreadable or still loading; the next tick retries.
        if (!S.kernel.read.isOk(r)) return null;
        var all = r.value;
        var bl = S.core.buildings;
        var byType = {};
        var types = [];
        for (var i = 0; i < all.length; i++) {
            var b = all[i];
            var t;
            try {
                if (!b || !b.productionQueue) continue;
                t = buildingType(b);
            } catch (e2) { continue; }
            if (t === null) continue;
            if (!byType.hasOwnProperty(t)) {
                byType[t] = [];
                types.push(t);
            }
            byType[t].push({ name: bl.name(b), grid: bl.grid(b), level: bl.level(b) });
        }
        types.sort(function (a, c) { return a - c; });
        var out = [];
        for (var j = 0; j < types.length; j++) {
            var list = byType[types[j]];
            list.sort(producerOrder);
            var pr = profile(types[j]);
            out.push({ type: types[j], enumName: pr.enumName, kind: pr.kind, buildings: list });
        }
        return out;
    }

    // Producer order over { level, grid }: level descending, then grid
    // ascending. The one comparator for "which building of a name produces".
    function producerOrder(x, y) {
        var lx = x.level || 0, ly = y.level || 0;
        if (lx !== ly) return ly - lx;
        return (x.grid || 0) - (y.grid || 0);
    }

    // The one building of a name that produces: the host queue is per type
    // and runs at one building, and autoTSO orders into and buffs the
    // highest-level one. Returns the host building, or null.
    function producer(name) {
        var list;
        try { list = S.core.buildings.byName(name); }
        catch (e) {
            S.kernel.warn('production', 'byName threw for', name, ':', e);
            return null;
        }
        var bl = S.core.buildings;
        var best = null, bestKey = null;
        for (var i = 0; i < (list ? list.length : 0); i++) {
            var b = list[i];
            var g = b ? bl.grid(b) : null;
            if (typeof g !== 'number') continue;
            var key = { level: bl.level(b), grid: g };
            if (!best || producerOrder(key, bestKey) < 0) {
                best = b;
                bestKey = key;
            }
        }
        return best;
    }

    // Whether a queue building is producing now: true when its type queue has an
    // unfinished head and runs at this building, false when the queue is empty,
    // the head is finished or the queue runs at another building of the type,
    // null when any of it cannot be read. An unreadable produced count is null,
    // not unfinished. Reads go through S.core.production, the readers every
    // caller uses.
    function producing(b) {
        if (!b) return null;
        var t;
        try {
            if (!b.productionQueue) return null;
            t = buildingType(b);
        } catch (e) { return null; }
        if (t === null) return null;
        var list = P().entries(t);
        if (!S.kernel.is.array(list)) return null;
        if (!list.length) return false;
        var head = list[0];
        if (!head) return null;
        var pr = P().profile(t);
        var books = !!pr && pr.kind === S.ProductionKind.Books;
        var count = books ? head.producedItems : head.produced;
        if (typeof count !== 'number') return null;
        if (head.finished) return false;
        var at = P().buildingGrid(P().queueOf(t));
        var g = S.core.buildings.grid(b);
        if (typeof at !== 'number' || typeof g !== 'number') return null;
        return at === g;
    }

    function call(o, method) {
        return S.kernel.hostRead.call(o, method);
    }

    // The VO's producedItems of an entry, or null when the host has none.
    function voProduced(e) {
        try {
            var order = call(e, 'GetProductionOrder');
            var vo = call(order, 'GetProductionVO');
            return vo ? num(vo.producedItems) : null;
        } catch (err) {
            return null;
        }
    }

    function timeBonus(e) {
        try { return num(call(call(e, 'GetProductionOrder'), 'GetTimeBonus')); }
        catch (err) { return null; }
    }

    // One entry as plain values, or null when its item or amount cannot be
    // read. Time fields the host does not offer read as null, and so does a
    // time left that depends on them.
    function entryOf(e, books) {
        if (!e) return null;
        var item = P().entryType(e);
        var a = call(e, 'GetAmount');
        var amount = num(a === undefined ? e.amount : a);
        if (typeof item !== 'string' || amount === null) return null;
        var produced = num(call(e, 'GetProducedItems'));
        var timeMs = num(call(e, 'GetProductionTime'));
        var collectedMs = num(call(e, 'GetCollectedTime'));
        var bonus = timeBonus(e);
        var producedItems = voProduced(e);
        var remaining = null;
        if (produced !== null && timeMs !== null && collectedMs !== null && bonus !== null && bonus > 0) {
            remaining = Math.max(0, ((amount - produced) * timeMs - collectedMs) / bonus);
        }
        return {
            item:          item,
            amount:        amount,
            produced:      produced,
            timeMs:        timeMs,
            collectedMs:   collectedMs,
            bonus:         bonus,
            remainingMs:   remaining,
            finished:      books ? producedItems === 1 : (produced !== null && produced >= amount),
            producedItems: producedItems
        };
    }

    // One read of a type's entries: { list } on success, { missing: true }
    // when the type has no queue, { failed, threw } when the vector or an
    // entry cannot be read or the read throws.
    function readEntriesOnce(type) {
        try {
            var q = queueOf(type);
            if (!q) return { missing: true };
            var vec = toArray(q.mTimedProductions_vector);
            if (vec === null) return { failed: 'vector unreadable', threw: false };
            var pr = profile(type);
            var books = !!pr && pr.kind === S.ProductionKind.Books;
            var out = [];
            for (var i = 0; i < vec.length; i++) {
                var rec = entryOf(vec[i], books);
                if (rec === null) return { failed: 'entry ' + i + ' unreadable', threw: false };
                out.push(rec);
            }
            return { list: out };
        } catch (e) {
            return { failed: e, threw: true };
        }
    }

    // Types whose unreadable entry was already logged this session.
    var unreadableSaid = {};

    // A failed read is tried once more: the bridge can drop a member for one
    // read and serve it on the next, and a whole queue shown as unreadable
    // over one such read would hide every entry in it.
    function readEntries(type) {
        var first = readEntriesOnce(type);
        if (first.list) return first.list;
        if (first.missing) return null;
        var second = readEntriesOnce(type);
        if (second.list) {
            S.kernel.log('production', 'entries(' + type + ') recovered on retry:', first.failed);
            return second.list;
        }
        if (second.missing) return null;
        if (second.threw) {
            S.kernel.warn('production', 'entries(' + type + ') threw:', second.failed);
        } else if (!unreadableSaid[type]) {
            unreadableSaid[type] = true;
            S.kernel.debug('production', 'entries(' + type + ') has an unreadable entry');
        }
        return null;
    }

    // The entries of a type's queue in queue order, or null when the queue,
    // its vector or any entry cannot be read.
    function entries(type) {
        return S.kernel.hostRead.cached('production.entries|' + type, function () { return readEntries(type); });
    }

    // Time left on the whole queue, or null when any part is unreadable.
    function remainingMs(type) {
        var list = entries(type);
        if (list === null) return null;
        var sum = 0;
        for (var i = 0; i < list.length; i++) {
            if (list[i].remainingMs === null) return null;
            sum += list[i].remainingMs;
        }
        return sum;
    }

    function cooldownMs(type) {
        try {
            var q = queueOf(type);
            var pb = q && q.productionBuilding;
            if (!pb) return null;
            return num(call(pb, 'getRemainingCooldown'));
        } catch (e) {
            return null;
        }
    }

    // Unit names that no unit base resolves, logged once each.
    var unitSkipLogged = {};

    // Keeps a unit name only when the unit base resolves it: the order VO
    // carries that name, and the base matches the type the host accepts.
    function pushUnit(out, name) {
        if (typeof name !== 'string' || !name) return;
        if (!S.core.army.unitBase(name)) {
            if (!unitSkipLogged[name]) {
                unitSkipLogged[name] = true;
                S.kernel.debug('production', 'unit item ' + name + ' does not resolve — skipped');
            }
            return;
        }
        out.push(itemEntry(name));
    }

    function unitItems(type) {
        var out = [];
        var p = P();
        var vec;
        if (type === p.QUEUE_TIER3) {
            vec = toArray(game.def('MilitarySystem::cMilitaryUnitData').GetAllUnitDataByTier(true, 3));
            if (vec === null) return null;
            for (var i = 0; i < vec.length; i++) pushUnit(out, vec[i].GetProductionName_string());
            return out;
        }
        var elite = type === p.QUEUE_ELITE;
        vec = toArray(game.def('MilitarySystem::cMilitaryUnitDescription').GetAllUnitDescriptions(true));
        if (vec === null) return null;
        for (var j = 0; j < vec.length; j++) {
            if (!!vec[j].GetIsElite() !== elite) continue;
            pushUnit(out, vec[j].GetProductionName_string());
        }
        return out;
    }

    function isCollections(type) {
        var pr = profile(type);
        return !!pr && pr.kind === S.ProductionKind.Collections;
    }

    // The shown name of an item in a type's queue, and the same with its key as
    // log lines print it. The one place that knows that a collection has its text
    // in a group of its own, so an item has one name everywhere.
    function itemLabel(type, item) {
        return isCollections(type) ? P().collections.label(item) : S.core.locale.res(item);
    }

    function itemNamed(type, item) {
        return isCollections(type) ? P().collections.named(item) : S.core.locale.resNamed(item);
    }

    // An entry of itemsOf. Kinds without checks or pages pass only the name; the
    // label is the text of the name unless given.
    function itemEntry(name, avail, page, pageLabel, label) {
        return {
            name:       name,
            label:      label === undefined ? S.core.locale.res(name) : label,
            producible: avail ? avail.producible : true,
            why:        avail ? avail.why : null,
            page:       typeof page === 'string' ? page : null,
            pageLabel:  typeof pageLabel === 'string' ? pageLabel : null
        };
    }

    // A host class for its statics, looked up once per read pass; null when
    // the host has none.
    function staticClass(name) {
        return S.kernel.hostRead.cached('production.static|' + name, function () {
            try { return game.def(name) || null; }
            catch (e) { return null; }
        });
    }

    // Calls a static of a host class: true or false, or null when the class,
    // the member or a boolean result is missing.
    function staticCheck(className, member, args) {
        var cls = staticClass(className);
        if (!cls) return null;
        try {
            var f = S.kernel.hostRead.fn(cls, member);
            if (!f) return null;
            var v = f.apply(cls, args);
            return typeof v === 'boolean' ? v : null;
        } catch (e) {
            return null;
        }
    }

    // The player's skills, read once per read pass; null when unreadable.
    function skills() {
        return S.kernel.hostRead.cached('production.skills', function () {
            try {
                var v = call(game.gi.mCurrentPlayer, 'getSkills');
                return v === undefined ? null : v;
            } catch (e) {
                return null;
            }
        });
    }

    // Whether the player has the recipe of an item: true when the host keeps
    // no lock for the key, null when the lock or the skills cannot be read.
    function requirement(key) {
        try {
            var reqs = game.gi.mRequirements;
            var vec = reqs ? reqs.timedProductionRequirements_vector : null;
            if (!vec) return null;
            var lock = vec[key];
            if (!lock) return true;
            var sk = skills();
            if (sk === null) return null;
            var f = S.kernel.hostRead.fn(lock, 'isFulfilledForSkillList');
            if (!f) return null;
            var v = f.call(lock, sk);
            return typeof v === 'boolean' ? v : null;
        } catch (e) {
            return null;
        }
    }

    function adventureOk(name) {
        return staticCheck(ADVENTURE_BUFFS, 'isActiveBuffAdventureBuffOrNormalBuff', [name]);
    }

    // Folds checks run in order, [[why, thunk], ...], into { producible, why }:
    // the first false names why and stops, so nothing after it is read; a
    // null and no false reads as unreadable.
    function fold(checks) {
        var unknown = false;
        for (var i = 0; i < checks.length; i++) {
            var v = checks[i][1]();
            if (v === false) return { producible: false, why: checks[i][0] };
            if (v !== true) unknown = true;
        }
        return unknown ? { producible: null, why: 'unreadable' } : { producible: true, why: null };
    }

    function checkBuff(rec) {
        return fold([
            ['adventure', function () { return adventureOk(rec.name); }],
            ['recipe',    function () { return requirement(rec.name); }]
        ]);
    }

    // The producing building's level of a type: the first building of its
    // queueTypes entry, which is sorted highest level first; null when unknown.
    function producerLevel(type) {
        var list = queueTypes();
        if (!list) return null;
        for (var i = 0; i < list.length; i++) {
            if (list[i].type !== type) continue;
            var b = list[i].buildings[0];
            return b ? num(b.level) : null;
        }
        return null;
    }

    // The producer level read at most once per list, and only for a def that
    // has a level bound.
    function levelOnce(type) {
        var done = false, v = null;
        return function () {
            if (!done) { v = producerLevel(type); done = true; }
            return v;
        };
    }

    function inLevelWindow(def, levelOf) {
        var lo = num(def.requiresUpgradeLevelMin);
        var hi = num(def.requiresUpgradeLevelMax);
        if (lo === null && hi === null) return true;
        var level = levelOf();
        if (level === null) return null;
        return (lo === null || level >= lo) && (hi === null || level <= hi);
    }

    // A def without an event or quest has no rule to ask the host about, so
    // the common case costs no bridge call.
    function eventOk(def) {
        var ev = def.requiresEvent, qu = def.requiresQuest;
        if (!ev && !qu) return true;
        return staticCheck(REQUIREMENTS_HELPER, 'checkRequirements', [game.gi, ev, qu]);
    }

    function timedName(def) {
        var n = call(def, 'GetProductionName_string');
        return (typeof n === 'string' && n) ? n : def.name_string;
    }

    function timedKey(def) {
        var key = call(def, 'GetType');
        return (key === undefined || key === null) ? null : requirement(key);
    }

    function checkTimed(def, levelOf) {
        return fold([
            ['event',     function () { return eventOk(def); }],
            ['level',     function () { return inLevelWindow(def, levelOf); }],
            ['adventure', function () { return adventureOk(timedName(def)); }],
            ['recipe',    function () { return timedKey(def); }]
        ]);
    }

    // The availability of one item, { producible, why }, memoized per read
    // pass, so itemsOf and isProducible share one result.
    function availability(type, name, compute) {
        return S.kernel.hostRead.cached('production.avail|' + type + '|' + name, function () {
            try { return compute(); }
            catch (e) { return { producible: null, why: 'unreadable' }; }
        });
    }

    function buffAvail(type, rec) {
        return availability(type, rec.name, function () { return checkBuff(rec); });
    }

    function timedAvail(type, def, levelOf) {
        return availability(type, def.name_string, function () { return checkTimed(def, levelOf); });
    }

    // A page title from LAB, or 'Group <page>' when the host has none (`known`
    // gives null when the host has no text).
    function pageTitle(key, page) {
        return S.core.locale.known('LAB', key) || 'Group ' + page;
    }

    // The title of a page of a buff queue's building.
    function buffPageTitle(page) {
        return pageTitle('BuffGroup' + page, page);
    }

    function timedPage(def) {
        var g;
        try { g = call(def, 'GetGroup'); }
        catch (e) { g = undefined; }
        if (g === undefined || g === null) g = def.group;
        return (typeof g === 'number' || (typeof g === 'string' && g)) ? String(g) : null;
    }

    // The buffs a buff queue makes, straight from the buff table: a buff is
    // made in the queue of its group, so its name and group need no further
    // host call here.
    function buffItems(type) {
        var t = P().buffTable();
        if (t === null) return null;
        var out = [];
        for (var i = 0; i < t.list.length; i++) {
            var rec = t.list[i];
            if (rec.queue !== type) continue;
            var page = rec.group || null;
            out.push(itemEntry(rec.name, buffAvail(type, rec), page,
                page === null ? null : buffPageTitle(page)));
        }
        return out;
    }

    function timedItems(type) {
        var vec = timedDefs(type);
        if (vec === null) return null;
        var levelOf = levelOnce(type);
        var en = typeName(type);
        var out = [];
        for (var i = 0; i < vec.length; i++) {
            var def = vec[i];
            var name = def ? def.name_string : null;
            if (typeof name !== 'string' || !name) continue;
            var page = timedPage(def);
            out.push(itemEntry(name, timedAvail(type, def, levelOf), page,
                page === null ? null : pageTitle(en === null ? '' : en + 'Group' + page, page)));
        }
        return out;
    }

    function collectionAvail(type, name, vo) {
        var c = P().collections;
        return availability(type, name, function () {
            return fold([
                ['event',  function () { return c.active(vo); }],
                ['level',  function () { return c.levelOk(vo); }],
                ['recipe', function () { return requirement(name); }]
            ]);
        });
    }

    function collectionItems(type) {
        var c = P().collections;
        var list = c.all();
        if (list === null) return null;
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var name = c.nameOf(list[i]);
            if (name === null) continue;
            out.push(itemEntry(name, collectionAvail(type, name, list[i]), null, null, itemLabel(type, name)));
        }
        return out;
    }

    function collectionProducible(type, item) {
        var vo = P().collections.byName(item);
        return vo ? collectionAvail(type, item, vo).producible : vo;
    }

    function bookDefs() {
        var g = hostGlobal();
        return g ? toArray(g.skillPoints_vector) : null;
    }

    function timedDefs(type) {
        var g = hostGlobal();
        if (!g || !g.timedProductions_vector) return null;
        return toArray(g.timedProductions_vector[type]);
    }

    function namedItems(vec, key) {
        if (vec === null) return null;
        var out = [];
        for (var i = 0; i < vec.length; i++) {
            var name = vec[i] ? vec[i][key] : null;
            if (typeof name === 'string' && name) out.push(itemEntry(name));
        }
        return out;
    }

    // The items a type's queue can make in host order, [{ name, label,
    // producible, why, page, pageLabel }], or null when the list cannot be
    // read. A cooldown building makes nothing to order. Nothing is sorted or
    // left out here: what to show is the caller's choice.
    function itemsOf(type) {
        return S.kernel.hostRead.cached('production.itemsOf|' + type, function () { return readItems(type); });
    }

    function readItems(type) {
        var pr = profile(type);
        if (!pr) return null;
        var K = S.ProductionKind;
        try {
            if (pr.kind === K.Units) return unitItems(type);
            if (pr.kind === K.Buffs) return buffItems(type);
            if (pr.kind === K.Books) return namedItems(bookDefs(), 'id_string');
            if (pr.kind === K.Collections) return collectionItems(type);
            if (pr.kind === K.Cooldown) return [];
            return timedItems(type);
        } catch (e) {
            S.kernel.warn('production', 'itemsOf(' + type + ') threw:', e);
            return null;
        }
    }

    function listed(list, item) {
        if (list === null) return null;
        for (var i = 0; i < list.length; i++) if (list[i].name === item) return true;
        return false;
    }

    function timedProducible(type, item) {
        var vec = timedDefs(type);
        if (vec === null) return null;
        for (var i = 0; i < vec.length; i++) {
            if (vec[i] && vec[i].name_string === item) return timedAvail(type, vec[i], levelOnce(type)).producible;
        }
        return false;
    }

    // Whether one item can be ordered into a type's queue now: true, false,
    // or null when that cannot be read. Only this item's checks run, so a
    // planning pass never builds a whole list for it. An item the readable
    // list does not hold is false.
    function isProducible(type, item) {
        var pr = profile(type);
        if (!pr || typeof item !== 'string' || !item) return null;
        var K = S.ProductionKind;
        try {
            if (pr.kind === K.Units || pr.kind === K.Books) return listed(itemsOf(type), item);
            if (pr.kind === K.Cooldown) return false;
            if (pr.kind === K.Collections) return collectionProducible(type, item);
            if (pr.kind === K.Buffs) {
                var t = P().buffTable();
                if (t === null) return null;
                var rec = t.byName.hasOwnProperty(item) ? t.byName[item] : null;
                if (!rec || rec.queue !== type) return false;
                return buffAvail(type, rec).producible;
            }
            return timedProducible(type, item);
        } catch (e) {
            S.kernel.warn('production', 'isProducible(' + type + ', ' + item + ') threw:', e);
            return null;
        }
    }

    // Whether a comma-separated list of quest names holds this quest as a whole
    // name; quest names share long prefixes, so a part must never match.
    function namesQuest(text, quest) {
        var parts = text.split(',');
        for (var i = 0; i < parts.length; i++) {
            if (S.kernel.is.trim(parts[i]) === quest) return true;
        }
        return false;
    }

    // Whether one timed def is this quest's own item, or null when the def
    // cannot be read. The game keeps both fields as text, also when empty, so
    // anything else is a failed read and not an item without a quest.
    function defOfQuest(def, item, quest) {
        try {
            var name = def.name_string;
            if (typeof name !== 'string') return null;
            if (name !== item) return false;
            var owner = def.requiresQuest;
            return typeof owner === 'string' ? namesQuest(owner, quest) : null;
        } catch (e) {
            return null;
        }
    }

    // Whether one timed def is of this item, or null when it cannot be read.
    function defIs(def, item) {
        try { return typeof def.name_string === 'string' ? def.name_string === item : null; }
        catch (e) { return null; }
    }

    // Whether a type's list holds a def that test accepts, or null when the list
    // or a def that could be it cannot be read. test answers true, false or null.
    function listHas(type, test) {
        var vec;
        try { vec = timedDefs(type); }
        catch (e) { return null; }
        if (vec === null) return null;
        var unknown = false;
        for (var i = 0; i < vec.length; i++) {
            var fits = test(vec[i]);
            if (fits === true) return true;
            if (fits === null) unknown = true;
        }
        return unknown ? null : false;
    }

    // Off the home zone queueTypes() is empty because nothing was read, which
    // says nothing about the item.
    function anyListHas(test) {
        if (S.core.zone.isHome() !== true) return null;
        var types = queueTypes();
        if (types === null) return null;
        var unknown = false;
        for (var i = 0; i < types.length; i++) {
            if (types[i].kind !== S.ProductionKind.Timed) continue;
            var fits = listHas(types[i].type, test);
            if (fits === true) return true;
            if (fits === null) unknown = true;
        }
        return unknown ? null : false;
    }

    // Whether the item is this quest's own: false for a normal buff, a unit,
    // another quest's item or an unknown one, null when that cannot be read. A
    // def that was found counts even when another list could not be read. It says
    // nothing about where the item is made or whether it can be ordered now;
    // queueIdFor and isProducible do.
    function isQuestItem(item, quest) {
        if (typeof item !== 'string' || !item || typeof quest !== 'string' || !quest) return null;
        return S.kernel.hostRead.cached('production.isQuestItem|' + item + '|' + quest, function () {
            return anyListHas(function (def) { return defOfQuest(def, item, quest); });
        });
    }

    // Whether the timed list of any building on the island holds the item, null when
    // that cannot be read.
    function isTimedItem(item) {
        return anyListHas(function (def) { return defIs(def, item); });
    }

    // Production type and item -> the pair madeAs found. Only a found one is kept: a
    // text or a def that is not there now can be there later.
    var madePairs = {};

    // The host's text of an item for a comparison, '' when it has none.
    function itemText(item) {
        return S.kernel.text.plain(S.core.locale.known('RES', item));
    }

    // One timed def as madeAs needs it, null when a member cannot be read. The page
    // may be null, as for itemsOf.
    function orderDefOf(def) {
        try {
            var name = def.name_string;
            var owner = def.requiresQuest;
            if (typeof name !== 'string' || typeof owner !== 'string') return null;
            return { order: name, page: timedPage(def), owned: S.kernel.is.trim(owner) !== '' };
        } catch (e) {
            return null;
        }
    }

    function findMadeAs(type, item) {
        // Off the home zone nothing was read, which says nothing about the item.
        if (S.core.zone.isHome() !== true) return null;
        var types = queueTypes();
        if (types === null) return null;
        if (!types.some(function (t) { return t.type === type; })) return false;
        var vec = timedDefs(type);
        if (vec === null) return null;
        var text = itemText(item);
        var same = [];
        var unknown = false;
        for (var i = 0; i < vec.length; i++) {
            var rec = orderDefOf(vec[i]);
            if (rec === null) {
                unknown = true;
                continue;
            }
            if (rec.order === item) return rec.owned ? false : { order: rec.order, page: rec.page };
            if (!rec.owned && text !== '' && itemText(rec.order) === text) same.push(rec);
        }
        if (same.length === 1) return { order: same[0].order, page: same[0].page };
        return same.length === 0 && unknown ? null : false;
    }

    // Under which name a building of a timed type makes an item: { order, page }, the
    // def of the item's own name, else the one def with the same text; page is null
    // when the def names none. false when there is no such building or def, when more
    // than one def has the text, and for a quest's own item, which is no choice of
    // the player. null when that cannot be read.
    function madeAs(type, item) {
        if (typeof type !== 'number' || typeof item !== 'string' || !item) return null;
        var key = type + '|' + item;
        if (S.kernel.is.has(madePairs, key)) return madePairs[key];
        return S.kernel.hostRead.cached('production.madeAs|' + key, function () {
            var got;
            try { got = findMadeAs(type, item); }
            catch (e) {
                S.kernel.warn('production', 'madeAs(' + key + ') threw:', e);
                return null;
            }
            if (got && got.page !== null) madePairs[key] = got;
            return got;
        });
    }

    // Production type and item -> what arrivalOf read. The definitions behind it do
    // not change in a session, so an answer stays; a failed read is never kept.
    var arrivals = {};

    // The type the star menu stores a buff under, for a name with a resource in it
    // the shared type of its family.
    function starType(name) {
        var add = S.core.buffs.ADD_RESOURCE_TYPE;
        var fill = S.core.deposits.refill.TYPE;
        if (name.indexOf(add) === 0) return add;
        if (name.indexOf(fill) === 0) return fill;
        return name;
    }

    // A star entry as arrivalOf answers it. A family type without its resource names
    // no stack, and its stock would read as 0, so that is null.
    function starArrival(name, resource) {
        var type = starType(name);
        var shared = type === S.core.buffs.ADD_RESOURCE_TYPE || type === S.core.deposits.refill.TYPE;
        if (shared && !S.kernel.is.str(resource)) return null;
        return { star: true, type: type, resource: resource };
    }

    function buffArrival(item) {
        var type = starType(item);
        if (type === S.core.buffs.ADD_RESOURCE_TYPE) return starArrival(item, S.core.buffs.definedResource(item));
        if (type === S.core.deposits.refill.TYPE) return starArrival(item, S.core.deposits.refill.resourceOf(item));
        return starArrival(item, '');
    }

    // One effect of a timed def: its star entry, false when it delivers something
    // else, null when a member cannot be read. The client takes a null name as none;
    // an undefined one is a member the bridge did not give.
    function effectArrival(effect) {
        var kind = effect.type_string;
        if (!S.kernel.is.str(kind)) return null;
        if (kind.toLowerCase() !== EFFECT_BUFF) return false;
        var item = effect.item_string;
        var name = effect.name_string;
        if (!S.kernel.is.str(item)) return null;
        if (name !== null && typeof name !== 'string') return null;
        return starArrival(item, name === null ? '' : name);
    }

    // The one star entry all effects of a timed def fill, false when they do not
    // share one: the yield counts the first effect only.
    function timedArrival(type, item) {
        var vec = timedDefs(type);
        if (vec === null) return null;
        var def = null;
        for (var i = 0; i < vec.length && def === null; i++) {
            if (defIs(vec[i], item) === true) def = vec[i];
        }
        if (def === null) return null;
        var effects = toArray(def.effects_vector);
        if (effects === null || !effects.length) return null;
        var first = null;
        for (var k = 0; k < effects.length; k++) {
            var a = effectArrival(effects[k]);
            if (!a) return a;
            if (first === null) first = a;
            else if (a.type !== first.type || a.resource !== first.resource) return false;
        }
        return first;
    }

    // The output goes straight into the star menu, so the storehouse flag is not
    // asked. An output whose definition names no resource text is null, not a buff
    // without one: the stock of that stack would read 0, and a limit never hold.
    function collectionArrival(item) {
        var c = P().collections;
        var vo = c.byName(item);
        var output = vo ? c.output(vo) : null;
        if (output === null) return null;
        var resource = S.core.buffs.definedResource(output);
        return resource === null ? null : starArrival(output, resource);
    }

    function readArrival(type, item) {
        var pr = profile(type);
        if (!pr) return null;
        var K = S.ProductionKind;
        if (pr.kind === K.Units || pr.kind === K.Cooldown) return false;
        if (pr.kind === K.Books) return { star: false, type: null, resource: item };
        if (pr.kind === K.Collections) return collectionArrival(item);
        // The client always books the runs of these queues (combat weapons) into the
        // storehouse; only what does not fit there reaches the star menu.
        if (pr.kind === K.Buffs && type !== P().QUEUE_BUFFS) return false;
        var got = pr.kind === K.Buffs ? buffArrival(item) : timedArrival(type, item);
        if (!got) return got;
        if (item.indexOf(S.core.buffs.ADD_RESOURCE_TYPE + '_') !== -1) {
            var instant = S.core.buffs.instantOnProduce(item);
            if (instant !== false) return instant === true ? false : null;
        }
        return got;
    }

    // Where the runs of an item in a type's queue arrive. This is the one place that
    // maps a production item to the star amount its runs fill; nothing else derives a
    // star name from it. { star: true, type, resource } is a star entry, { star: false,
    // type: null, resource } a resource in the mayor's house. false when there is no
    // single amount to count: units, a cooldown, the storehouse, an effect that is no
    // buff, or mixed effects. null when that cannot be read, never a guess: the stock
    // of a wrong name reads as 0. The answer is shared, so it is read-only.
    function arrivalOf(type, item) {
        if (typeof type !== 'number' || !S.kernel.is.str(item)) return null;
        var key = type + '|' + item;
        if (S.kernel.is.has(arrivals, key)) return arrivals[key];
        return S.kernel.hostRead.cached('production.arrival|' + key, function () {
            var got;
            try { got = readArrival(type, item); }
            catch (e) {
                S.kernel.warn('production', 'arrivalOf(' + key + ') threw:', e);
                return null;
            }
            if (got !== null) arrivals[key] = got;
            return got;
        });
    }

    // The price of the next book: the highest level whose amountProduced the
    // player's producedAmount has reached. level is the index into
    // levels_vector. null when unreadable or when no level is reached.
    function bookInfo(item) {
        try {
            var defs = bookDefs();
            if (defs === null) return null;
            var book = null;
            for (var i = 0; i < defs.length; i++) {
                if (defs[i] && defs[i].id_string === item) { book = defs[i]; break; }
            }
            if (!book) return null;
            var levels = toArray(book.levels_vector);
            var produced = num(game.getResources().GetPlayerResource(item).producedAmount);
            if (levels === null || produced === null) return null;
            var at = -1;
            for (var k = 0; k < levels.length; k++) {
                if (levels[k] && num(levels[k].amountProduced) !== null && levels[k].amountProduced <= produced) at = k;
            }
            if (at < 0) return null;
            var costsVec = levels[at].costs;
            // A level holds its cost vector as a field; costLines reads it
            // through the same accessor every other cost holder offers.
            var lines = P().costLines({ GetCosts_vector: function () { return costsVec; } });
            return { level: at, produced: produced, costs: lines };
        } catch (e) {
            S.kernel.warn('production', 'bookInfo(' + item + ') threw:', e);
            return null;
        }
    }

    function timedInfo(type, item) {
        var vec = timedDefs(type);
        if (vec === null) return null;
        for (var i = 0; i < vec.length; i++) {
            if (!vec[i] || vec[i].name_string !== item) continue;
            var y = num(vec[i].GetProductionAmount());
            return { costs: P().costLines(vec[i]), yield: (y !== null && y >= 1) ? y : null };
        }
        return null;
    }

    function collectionInfo(item) {
        var c = P().collections;
        var vo = c.byName(item);
        return vo ? { costs: c.costs(vo), yield: c.yieldOf(vo) } : null;
    }

    // { costs, yield } of one item in a type's queue (costs per run), or
    // null when the item is unknown there or unreadable.
    function itemInfo(type, item) {
        var pr = profile(type);
        if (!pr || typeof item !== 'string' || !item) return null;
        var K = S.ProductionKind;
        try {
            if (pr.kind === K.Units) return { costs: P().costs(item), yield: 1 };
            if (pr.kind === K.Buffs) return { costs: P().costs(item), yield: P().yieldOf(item) };
            if (pr.kind === K.Books) {
                var b = bookInfo(item);
                return b ? { costs: b.costs, yield: 1 } : null;
            }
            if (pr.kind === K.Collections) return collectionInfo(item);
            if (pr.kind === K.Timed) return timedInfo(type, item);
            return null;
        } catch (e) {
            S.kernel.warn('production', 'itemInfo(' + type + ', ' + item + ') threw:', e);
            return null;
        }
    }

    function yieldIn(type, item) {
        var info = itemInfo(type, item);
        return (info && typeof info.yield === 'number') ? info.yield : null;
    }

    // Items of this kind in stock: star buffs for a buff, the resource
    // amount for anything else, null for units (not shown). A timed item can
    // be a def type key that is not a resource name, and a collection's name
    // is none either, which makes the host throw on every read, so that read
    // is quiet.
    function stockOf(type, item) {
        var pr = profile(type);
        if (!pr) return null;
        var K = S.ProductionKind;
        if (pr.kind === K.Units) return null;
        if (pr.kind === K.Buffs) return S.core.buffs.stock(item, '');
        if (pr.kind === K.Timed || pr.kind === K.Collections) return S.core.resources.amount(item, { quiet: true });
        return S.core.resources.amount(item);
    }

    // How many of an item there are where its runs arrive. With a production type,
    // item is the name of the order and the amount is the one arrivalOf names, null
    // when it names none. Without one, item is the star menu's own name: units for a
    // deposit refill, shared by every refill of that resource, null also when the
    // definition of a refill names no resource. null when unreadable.
    function madeStock(item, type) {
        if (type !== undefined) {
            var a = arrivalOf(type, item);
            if (!a) return null;
            return a.star ? S.core.buffs.stock(a.type, a.resource) : S.core.resources.amount(a.resource);
        }
        var refill = S.core.deposits.refill;
        var res = refill.resourceOf(item);
        if (res === false) return S.core.buffs.stock(item, '');
        return res ? S.core.buffs.stock(refill.TYPE, res) : null;
    }

    // Queue capacity is not known for any type: neither the host nor the
    // reference scripts expose a limit. Always null until one is found.
    function capacity() {
        return null;
    }

    // Finish the head entry of a queue that waits for completion (message
    // 141 with the type). Verified once the queue holds fewer entries than
    // before or the item's stock grew. It is never retried: the message names
    // only the queue, so a second send would act on whatever is head by then.
    function complete(type) {
        function head() {
            var list = entries(type);
            return (list && list.length) ? list[0] : null;
        }

        return {
            label:     'complete queue ' + type,
            category:  'production',
            timeoutMs: COMPLETE_TIMEOUT_MS,
            retries:   0,

            precheck: function () {
                if (!S.core.zone.isHome()) return 'not on the home zone';
                var pr = profile(type);
                if (!pr || !pr.needsComplete) return 'not completable';
                var list = entries(type);
                if (list === null) return 'production queue unreadable';
                if (list.length === 0) return 'queue empty';
                if (!list[0].finished) return 'head entry not finished';
                return null;
            },

            baseline: function () {
                var list = entries(type);
                var h = head();
                return {
                    count: list ? list.length : null,
                    stock: h ? stockOf(type, h.item) : null,
                    item:  h ? h.item : null
                };
            },

            send: function () {
                return S.core.packets.sendMessage(MESSAGE_COMPLETE, type);
            },

            check: function (base) {
                if (!base) return false;
                var list = entries(type);
                if (list !== null && typeof base.count === 'number' && list.length < base.count) return true;
                if (typeof base.stock !== 'number' || !base.item) return false;
                var now = stockOf(type, base.item);
                return typeof now === 'number' && now > base.stock;
            },

            describe: function (base) {
                var list = entries(type);
                var now = base && base.item ? stockOf(type, base.item) : null;
                return 'entries ' + (base ? base.count : null) + ' -> ' + (list ? list.length : null) +
                    ', stock ' + (base ? base.stock : null) + ' -> ' + now;
            }
        };
    }

    var P0 = S.core.production;
    P0.profile     = profile;
    P0.orderMax    = orderMax;
    P0.typeName    = typeName;
    P0.queueOf     = queueOf;
    P0.queueTypes  = queueTypes;
    P0.producer    = producer;
    P0.producing   = producing;
    P0.entries     = entries;
    P0.remainingMs = remainingMs;
    P0.cooldownMs  = cooldownMs;
    P0.itemsOf     = itemsOf;
    P0.itemLabel   = itemLabel;
    P0.itemNamed   = itemNamed;
    P0.isProducible = isProducible;
    P0.isQuestItem = isQuestItem;
    P0.isTimedItem = isTimedItem;
    P0.buffPageTitle = buffPageTitle;
    P0.itemInfo    = itemInfo;
    P0.yieldIn     = yieldIn;
    P0.bookInfo    = bookInfo;
    P0.stockOf     = stockOf;
    P0.madeAs      = madeAs;
    P0.arrivalOf   = arrivalOf;
    P0.madeStock   = madeStock;
    P0.capacity    = capacity;
    P0.complete    = complete;
    // The host enum that names a timed production type; the diagnostics dump reads it from here.
    P0.ENUM_TYPES  = ENUM_TYPES;

}(Steward));
