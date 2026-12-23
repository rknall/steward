/*
 * Works on the open steps of the quests the module runs: uses quest items on
 * their building, pays, and orders missing quest items. module.js calls it, see
 * its header for the hooks and the shape of a look, { entry, s, subs, items,
 * row, gone }.
 *
 * What is done, at most one action per plan() and in this order:
 *   apply  one quest item on the building its definition names, and never while
 *          the same quest still asks to have that item: using it first would
 *          leave that step open with an empty star menu and cost a second item.
 *   pay    everything one quest asks for in one payment, once every other step
 *          of that quest is closed. Resources, Coins included, and free units.
 *   order  a missing quest item or missing units. The core picks the queue, as for
 *          every buff and unit.
 *   run    one adventure for a step that asks to finish one, only with a template
 *          the user picked for that step. runs.js decides and starts it.
 *
 * What is never done: gems are never paid, neither to a quest nor as the price
 * of an item to make, and nothing is bought. Only an item
 * the game itself ties to the running quest (S.core.production.isQuestItem) is
 * made or used. The one exception is a step that asks to make an ordinary buff of
 * the Provision House pages in list.js (isBuffToMake): it is made as a quest item
 * is, but never used. Any other normal buff a quest asks for is waited for, or left
 * to the player to use, so "Make quest items" never orders those. While the page
 * of an item cannot be read, nothing is ordered for the step.
 * Resources are not produced: such steps are waited for. A running order is never
 * cancelled.
 *
 * Units are trained for a step that asks to have, to train or to hand in some, as
 * many as are missing. The steps of one chain that ask for the same unit share
 * them: one unit can be had first and handed in later. For a payment only free
 * units count, as only those are paid. What is in the queue counts too, whoever
 * ordered it, so only the rest is ordered. An adventure run does not stop the
 * training: the player wants it to go on, although troops that are away can read
 * as missing, and the run can take the new units for its own and retrain fewer of
 * its losses. So the hold a run puts on units in the ledger is passed over (see
 * heldFrom). Only a payment that takes units waits while a run is requested,
 * goes, or still has troops on their way home: the run would train the paid ones
 * again as losses, or miss them when it loads its troops. A series
 * that stopped with a reason counts as such a run until the player clears it.
 * Settlers are a cost like any other, and no buff is used to get more.
 *
 * sync() keeps what the quests need in the demand ledger. A missing item is a
 * need of owner 'quests' on the Queue basis, already reduced by the star menu
 * and by what is on its way, because the planner cannot read the stock of these
 * items. Next to it the production type is held, so the automatic queue
 * does not take the building first. The hold stands only while the order can be
 * paid: holding the queue while a resource is short would leave the building
 * idle for as long as it is missing. Whether it can be paid is the planner's
 * answer alone, asked once per pass for everything in the ledger: hold, note and
 * order all come from it, so the queue is never held for an item that an earlier
 * need leaves too little for. What is surely no longer needed goes in the
 * same pass, before any other action, because the item stops being orderable
 * the moment the main quest finishes. What could not be read is left as it is
 * and runs out with the ledger's TTL, so one failed read does not let the
 * automatic queue in. Nothing is ordered from such a leftover.
 *
 * Amounts are what the game counts: for an ordinary buff what its runs yield, such
 * as the deposit units of a refill, of which one run yields many. The counter of a
 * step, the queue readers and the planner all use that unit, and only the planner
 * turns it into runs, by the yield it reads. One run of a unit is one unit.
 *
 * A step that asks for geologist searches is worked on by the geologists module,
 * which does every send. It asks openSearches() how many more each deposit type
 * needs, and for those it passes over the maximum it keeps on the map. Explorer
 * searches are left to the player.
 *
 * What is remembered, in memory only:
 *   applied  per quest object and step, how many items were used that the game
 *            has not counted yet, so no more are used than the step asks for.
 *   paid     the quest objects a payment was sent for. None gets a second one.
 *   orders   per item, what was ordered and what was there before, as an entry
 *            leaves its queue a while before the item shows in the star menu. An
 *            item found queued without a note, after a script reload or ordered
 *            by the player, gets one too. For a unit the troops at home stand in
 *            for the star menu.
 *   unseen   per quest and ordinary buff or unit, how much was made or queued that the
 *            step has not counted yet, so a late count orders no batch twice.
 *            An order adds to it as it goes out, as the next look may come late.
 *   searched per deposit type, how many searches ended that no step has counted
 *            yet, so a late count sends no geologist twice.
 * Each of the first three is noted before the packet goes out, and only a send that
 * says it made no host call takes the note back: any other outcome may have spent
 * the goods.
 * forget() drops the applied and paid notes of one quest: when its main quest is
 * gone (look.gone), and when the player switches it off, which is what allows
 * another try. Order notes stay, the order is real. runs.js keeps its own notes,
 * and sync(), plan() and forget() pass every call on to it.
 * After a script reload the quest's own step status and mode are the guard, and
 * for an item its queue. One that left the queue before the first look after the
 * reload and is not in the star menu yet is not known, and is ordered again.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/, and this file is the last in it.
 * Every other name is read at call time, except S.QuestStep and the read
 * refusal registry, which are kernel, and the lost time of an order, which is
 * read from core/production.js while this file loads, as core loads first.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    var OWNER = 'quests';

    // How long a used item may take to be counted before the step is blocked.
    var COUNT_MS = 120000;
    // How long an ordered item that is no longer queued may take to show in the
    // star menu before it is given up and may be ordered again.
    var ORDER_SEEN_MS = S.core.production.ORDER_LOST_MS;
    // The longest pause between two looks at a missing item that still counts
    // towards that time. Well above a tick, as a busy queue delays a plan.
    var ORDER_GAP_MS = 120000;

    // The actions, as retry keys and log words.
    var APPLY = 'apply';
    var PAY = 'pay';
    var ORDER = 'order';

    // Why a step is not worked on; the only copy of these texts.
    var REASON = {
        ApplyOff:         'Applying quest items is off',
        MakeOff:          'Making quest items is off',
        NotCounted:       'Applied, but not counted by the game',
        PaymentNotSeen:   'Payment sent, result not seen',
        ItemUnreadable:   'Quest item unreadable',
        StockUnreadable:  'Star menu unreadable',
        TargetUnreadable: 'Target building unreadable',
        NoTarget:         'No building to use it on',
        GeologistsOff:    'The Geologists module is off',
        SearchOff:        'Search for this deposit is off on the Geologists tab',
        SearchUnreadable: 'Number of searches unreadable'
    };

    // Precheck refusal for a passing read fault, so it is tried again soon.
    var ITEM_UNREADABLE = S.kernel.read.readRefusal('quest item unreadable');

    // Refusal of a payment of units, asked right before the send.
    var RUN_OUT = 'an adventure run has troops away';

    // Kinds that need nothing from steward but time.
    var WAITS = {};
    WAITS[S.QuestStep.ResourceProduced] = true;
    WAITS[S.QuestStep.ResourceGathered] = true;
    WAITS[S.QuestStep.ResourceOwned] = true;
    WAITS[S.QuestStep.BuildingOwned] = true;
    WAITS[S.QuestStep.ItemsProduced] = true;

    // Kinds that can ask for a quest item.
    var ITEMS = {};
    ITEMS[S.QuestStep.BuffApplied] = true;
    ITEMS[S.QuestStep.BuffProduced] = true;
    ITEMS[S.QuestStep.BuffOwned] = true;

    // Kinds that ask to have or train units. Paying some is a pay step.
    var UNITS = {};
    UNITS[S.QuestStep.UnitOwned] = true;
    UNITS[S.QuestStep.UnitProduced] = true;

    // Uid key and step index -> { id, sent, delta, at }: sent items since the
    // game's count read delta; at is the last progress.
    var applied = {};
    // Uid key -> quest id of the list.
    var paid = {};
    // Item -> { unit, count, queued, stock, way, since, last }: count items
    // ordered while queued were in the queue and stock in the star menu (for a
    // unit, at home, with or without a general), way how
    // many are in neither place now, null when unreadable. since and last are the
    // first and the latest look of the run that found items in neither place and
    // none queued, null outside of one.
    var orders = {};
    // Need key of an ordinary buff, or need key and step kind of a unit -> { id, item, left,
    // owed, at, last }: id of the quest, left as last read, owed what was ordered,
    // queued or on its way and is not counted since, at the start of the time after
    // which it is given up, last the latest look.
    var unseen = {};
    // Deposit type -> { left, searching, sent, late }: searches left and who was out
    // at the last look (see openSearches), late the times at which uncounted ones
    // were seen to have ended, oldest first.
    var searched = {};
    // What this file has in the demand ledger: need key -> { id, type }, and
    // held type -> true.
    var placed = {};
    var holding = {};
    // [{ entry, item, unit, runs }], what the planner said to order in the latest
    // sync(), most urgent first. Only needs that sync() read in full are in it,
    // never one it left in the ledger from an earlier pass.
    var due = [];

    function has(o, k) { return S.kernel.is.has(o, k); }

    function finite(v) { return S.kernel.is.finite(v); }

    function starStock(item) {
        var n = S.core.buffs.stock(item, '');
        return finite(n) ? n : null;
    }

    // How many of an item there are, or null when unreadable: units at home, or
    // items in the star menu.
    function stockOf(item, unit) {
        if (!unit) return starStock(item);
        var units = S.core.quests.unitStock(item);
        return units === null ? null : units.total;
    }

    // ---- Items used and not counted yet ---------------------------------------

    function stepKey(s, step) { return s.key + '|' + step.idx; }

    // The game's count of a step, null when unreadable. Without a status entry
    // nothing was counted yet.
    function countOf(step) {
        if (step.status === null) return 0;
        return finite(step.delta) ? step.delta : null;
    }

    // How many items used on this step the game has not counted yet.
    function uncounted(s, step) {
        var key = stepKey(s, step);
        if (!has(applied, key)) return 0;
        var n = countOf(step);
        return n === null ? applied[key].sent : Math.max(0, applied[key].sent - Math.max(0, n - applied[key].delta));
    }

    // True when used items were not counted in time and nothing moved since.
    function isStuck(s, step) {
        if (uncounted(s, step) === 0) return false;
        var note = applied[stepKey(s, step)];
        var n = countOf(step);
        return !(n !== null && n > note.delta) && S.kernel.now() - note.at >= COUNT_MS;
    }

    // Brings the note of a step in line with the count that arrived.
    function settleApplied(s, step) {
        var key = stepKey(s, step);
        if (!has(applied, key)) return;
        var n = countOf(step);
        if (n === null || n <= applied[key].delta) return;
        var rest = uncounted(s, step);
        if (rest === 0) delete applied[key];
        else applied[key] = { id: applied[key].id, sent: rest, delta: n, at: S.kernel.now() };
    }

    // ---- What a step allows ----------------------------------------------------

    // The buildings the item may go to, read once per pass as both the plan and
    // every row ask.
    function targetsOf(item) {
        return S.kernel.hostRead.cached('quests.targets|' + item, function () {
            return S.core.effectbuffs.targets(item);
        });
    }

    function canApply(step, s, settings) {
        if (settings.apply !== true) return REASON.ApplyOff;
        var type = S.core.buffs.buffTypeOf(step.item);
        if (type === null) return REASON.ItemUnreadable;
        if (type !== S.core.buffs.INSTANT_BUFF_TYPE) return S.modules.quests.REASON.NotSupported;
        if (isStuck(s, step)) return REASON.NotCounted;
        // Everything was used; only the game's count is missing.
        if (step.left !== null && step.left <= uncounted(s, step)) return true;
        var n = starStock(step.item);
        if (n === null) return REASON.StockUnreadable;
        if (n <= 0) return settings.produce === true ? true : REASON.MakeOff;
        var to = targetsOf(step.item);
        if (to === null) return REASON.TargetUnreadable;
        return to.length > 0 ? true : REASON.NoTarget;
    }

    // Whether the item of a step is the quest's own, null when unreadable. A step that
    // may ask for an ordinary buff steward makes, but whose page is unread, is not
    // known to ask for an item of the player.
    function isOwnItem(step, entry) {
        var own = S.core.production.isQuestItem(step.item, entry.quest);
        return own === false && S.modules.quests.isBuffToMake(step) === null ? null : own;
    }

    function canItem(step, s, entry) {
        if (S.modules.quests.isBuffToMake(step)) {
            return S.modules.quests.readSettings().produce === true ? true : REASON.MakeOff;
        }
        var own = isOwnItem(step, entry);
        if (own === null) return REASON.ItemUnreadable;
        // A normal buff: made or had by the player, never used by steward.
        if (own === false) return step.kind === S.QuestStep.BuffApplied ? S.modules.quests.REASON.NotSupported : true;
        var settings = S.modules.quests.readSettings();
        if (step.kind === S.QuestStep.BuffApplied) return canApply(step, s, settings);
        if (settings.produce === true) return true;
        if (step.kind === S.QuestStep.BuffProduced) return REASON.MakeOff;
        var n = starStock(step.item);
        if (n === null) return REASON.StockUnreadable;
        return step.amount !== null && n >= step.amount ? true : REASON.MakeOff;
    }

    function canPay(step, s) {
        if (s.key !== null && has(paid, s.key)) return REASON.PaymentNotSeen;
        var why = S.core.quests.payable(step);
        if (why !== null) return why;
        // Asked over the whole quest, as several steps can take the same goods.
        var missing = S.core.quests.payment(s.steps).missing;
        for (var i = 0; i < missing.length; i++) {
            if (missing[i].name !== step.item) continue;
            // Missing units are trained.
            if (S.core.quests.paysUnit(step) && S.modules.quests.readSettings().produce === true) return true;
            return 'Short of ' + S.core.locale.res(step.item);
        }
        return true;
    }

    function canTrain(step) {
        return step.left === 0 || S.modules.quests.readSettings().produce === true ? true : REASON.MakeOff;
    }

    // A search goes out only through the geologists module, so its switches decide.
    function canSearch(step) {
        var deposit = S.modules.quests.depositOf(step);
        if (deposit === null) return S.modules.quests.REASON.NotSupported;
        var geologists = S.modules.geologists.searchState(deposit);
        if (!geologists.enabled) return REASON.GeologistsOff;
        if (!geologists.searched) return REASON.SearchOff;
        return S.core.quests.tasksLeft(step) === null ? REASON.SearchUnreadable : true;
    }

    // True when steward works on this open step or waits for it, else a text
    // that says why not. Changes nothing: the card asks too.
    function canDo(step, s, entry) {
        if (has(WAITS, step.kind)) return true;
        if (S.core.quests.isPayStep(step)) return canPay(step, s);
        if (has(ITEMS, step.kind)) return canItem(step, s, entry);
        if (has(UNITS, step.kind)) return canTrain(step);
        if (step.kind === S.QuestStep.AdventureCompleted) return S.modules.quests.runs.canDo(step, s, entry);
        if (step.kind === S.QuestStep.SpecialistTask) return canSearch(step);
        return step.kind === S.QuestStep.Unknown ?
            S.modules.quests.REASON.UnknownStep : S.modules.quests.REASON.NotSupported;
    }

    // ---- What has to be made ---------------------------------------------------

    // How many of one item are still to be ordered or queued, or null when any
    // part is unreadable. rows: [{ kind, left }], the steps of one chain that ask
    // for it. star: how many are in the star menu; onWay: ordered, but in neither
    // the queue nor the star menu. The star menu covers steps that use or have
    // the item, but never one that counts production: that one counts new items.
    function needs(rows, star, onWay) {
        var use = 0;
        var own = 0;
        var make = 0;
        if (!finite(star) || !finite(onWay)) return null;
        for (var i = 0; i < rows.length; i++) {
            if (!finite(rows[i].left)) return null;
            if (rows[i].kind === S.QuestStep.BuffApplied) use += rows[i].left;
            else if (rows[i].kind === S.QuestStep.BuffOwned) own = Math.max(own, rows[i].left);
            else if (rows[i].kind === S.QuestStep.BuffProduced) make = Math.max(make, rows[i].left);
        }
        return Math.max(0, Math.max(make, Math.max(use, own) - star) - onWay);
    }

    // The longest pause after which two looks still follow each other. A tick set
    // slower than the usual gap must still reach the end of a wait.
    function lookGapMs() {
        var tick = S.kernel.scheduler.state.tickIntervalMs;
        return finite(tick) ? Math.max(ORDER_GAP_MS, S.kernel.LIMITS.TICK_GAP_FACTOR * tick) : ORDER_GAP_MS;
    }

    // Works out what is on its way. A note ends when its items arrived and none
    // is queued any more, not before: while the entry is still queued nothing is
    // on its way yet, but the gap after it is still to come.
    // The time until an order is given up runs from the first look that misses
    // it, and only while looks follow each other: away from the home island, or
    // while autoTSO holds the module, nobody sees when the entry leaves its queue,
    // so after a long pause the item may have left it just now.
    function settleOrders() {
        var now = S.kernel.now();
        var gap = lookGapMs();
        for (var item in orders) {
            if (!has(orders, item)) continue;
            var o = orders[item];
            var queued = S.core.production.queuedItems(item);
            var star = stockOf(item, o.unit);
            o.way = S.core.production.onTheWay(o, queued, star);
            if (o.way === null) continue;
            if (queued > 0) {
                o.since = o.last = null;
                continue;
            }
            if (o.since === null || now - o.last > gap) o.since = now;
            o.last = now;
            if (o.way === 0 || now - o.since >= ORDER_SEEN_MS) delete orders[item];
        }
    }

    // Notes an item that is queued without a note, as nothing else would tell that
    // it is on its way once it leaves the queue. What cannot be read now is noted
    // by a later look.
    function noteQueued(item, unit, queued, star) {
        if (has(orders, item) || !(queued > 0) || star === null) return;
        orders[item] = { unit: unit, count: 0, queued: queued, stock: star, way: 0, since: null, last: null };
    }

    function onWay(item) {
        return has(orders, item) ? orders[item].way : 0;
    }

    // What to take as on its way for ordinary buffs and units. The game's count of a step
    // may come after they left the queue and reached the star menu, or the troops
    // at home. Until it does they stay on their way, or the same batch would be
    // ordered again. Given up after the time an order may take to show, so a lost
    // batch is made in the end. As in settleOrders, that time starts anew after a
    // long pause, as the batch may have left the queue just now. null when any of
    // the numbers is unreadable.
    function uncountedWay(look, item, kind, left, queued, way, next) {
        var key = look.entry.id + '|' + item + (kind === null ? '' : '|' + kind);
        next.counted[key] = true;
        if (!finite(left) || !finite(queued) || !finite(way)) return null;
        var now = S.kernel.now();
        var was = has(unseen, key) ? unseen[key] : null;
        // More left than before is a new round of the quest.
        if (was !== null && left > was.left) was = null;
        var at = queued > 0 || was === null || now - was.last > lookGapMs() ? now : was.at;
        var owed = queued + way;
        if (was !== null && now - at < ORDER_SEEN_MS) owed = Math.max(owed, was.owed - (was.left - left));
        // Kept with nothing owed too, for an order that goes out now.
        if (left === 0) delete unseen[key];
        else unseen[key] = { id: look.entry.id, item: item, left: left, owed: owed, at: at, last: now };
        return Math.max(way, owed - queued);
    }

    // Adds n ordered pieces of an item to what its steps have not counted yet; a
    // negative n takes them back.
    function oweOrdered(item, n) {
        var now = S.kernel.now();
        for (var key in unseen) {
            if (!has(unseen, key) || unseen[key].item !== item) continue;
            unseen[key].owed += n;
            unseen[key].at = unseen[key].last = now;
        }
    }

    // Lets the time run on for the notes of a quest that no open step asked about
    // in this look, and drops them at its end. Else the pause rule would revive the
    // note of a step that closed long ago, and hold up the next round of the quest.
    function ageUnseen(id, next) {
        var now = S.kernel.now();
        for (var key in unseen) {
            if (!has(unseen, key) || unseen[key].id !== id || has(next.counted, key)) continue;
            unseen[key].last = now;
            if (now - unseen[key].at >= ORDER_SEEN_MS) delete unseen[key];
        }
    }

    // Whether steward may order the item: true or false, null when unreadable. An
    // item that costs gems counts as one the game does not offer. The game lists a
    // quest item as produceable only while its quest runs, and without that it has
    // no queue. A unit has the queue its definition names, but the list of that
    // queue must hold it: some are trained in another building.
    function canOrder(item, unit) {
        var P = S.core.production;
        var listed = unit ? true : P.isProduceable(item);
        if (listed !== true) return listed;
        var can = P.isProducible(P.queueIdFor(item), item);
        if (can !== true) return can;
        var costs = P.costs(item);
        if (costs === null) return null;
        for (var i = 0; i < costs.length; i++) {
            if (costs[i].name === S.core.resources.GEMS) return false;
        }
        return true;
    }

    function work(state, detail) {
        return { state: state, detail: detail === undefined ? null : detail };
    }

    // The need for what the steps in items still miss of a quest item or an
    // ordinary buff. Answers as declare does.
    function want(look, item, items, star, next) {
        var queued = S.core.production.queuedItems(item);
        noteQueued(item, false, queued, star);
        var rows = needRows(items, item);
        var way = onWay(item);
        if (S.modules.quests.isBuffToMake(items[0].step)) {
            way = uncountedWay(look, item, null, needs(rows, star, 0), queued, way, next);
        }
        return declare(look, { item: item, unit: false, items: items, star: star }, needs(rows, star, way), queued, way, next);
    }

    // Declares the need for n of the item in ask ({ item, unit, items, star }), n
    // with what is queued, to be priced by priceNeeds. Answers the steps' note
    // when nothing was declared, null when that is because something was
    // unreadable; what stands in the ledger is then kept through next.
    function declare(look, ask, n, queued, way, next) {
        var P = S.core.production;
        var item = ask.item;
        var key = look.entry.id + '|' + item;
        if (n === null) {
            next.keep[key] = true;
            return null;
        }
        if (n === 0) return work(queued > 0 || way > 0 ? S.QuestWork.Ordered : S.QuestWork.Waiting);
        var can = canOrder(item, ask.unit);
        if (can === null) {
            next.keep[key] = true;
            return null;
        }
        if (can === false) return work(queued > 0 ? S.QuestWork.Ordered : S.QuestWork.NotOrderable);

        var type = P.queueIdFor(item);
        var label = 'Quest: ' + S.modules.quests.nameOf(look.entry);
        P.demand.put(OWNER, key, {
            label: label, type: type, item: item, items: n,
            basis: S.DemandBasis.Queue, priority: S.ProductionPriority.Quest
        });
        next.needs[key] = { id: look.entry.id, type: type };
        next.asked[key] = {
            entry: look.entry, item: item, unit: ask.unit, type: type, label: label, items: ask.items, star: ask.star
        };
        return null;
    }

    // The note of a declared need from its planner row, null when something was
    // unreadable. Holds the need's type while the order could be paid; a type that
    // is neither held nor kept in next is released.
    function judge(ask, r, next) {
        var D = S.DemandStatus;
        if (r.status === D.Order || r.status === D.Covered) {
            next.holds[ask.type] = ask.label;
            return work(r.status === D.Covered ? S.QuestWork.Ordered : S.QuestWork.WaitQueue);
        }
        if (r.status === D.NotOrderable) return work(S.QuestWork.NotOrderable);
        if (r.status === D.Short && r.shortfall.have !== null) return work(S.QuestWork.Short, r.shortfall.name);
        next.keepTypes[ask.type] = true;
        return r.status === D.Held ? work(S.QuestWork.WaitQueue) : null;
    }

    // The hold that keeps an order of the quests back, or null. Units are never held:
    // only adventures hold them, for the time of a run, and that must not stop the
    // training for a quest. The production module still keeps to that hold.
    function heldFrom(kind, item, type) {
        if (kind === S.ProductionKind.Units) return null;
        return S.core.production.demand.isHeld(kind, item, OWNER, type);
    }

    // Prices the needs this pass declared, with everything else in the ledger, and
    // takes their notes, holds and orders from that one answer.
    function priceNeeds(next) {
        var P = S.core.production;
        var any = false;
        var i;
        for (var key in next.asked) any = any || has(next.asked, key);
        if (!any) return;
        // Not limited to one order, so that an order that waits after a refusal
        // does not stand in front of the others. Only one is started.
        var got = P.plan(P.demand.list(), { actFor: OWNER, isHeld: heldFrom });
        for (i = 0; i < got.rows.length; i++) {
            var r = got.rows[i];
            if (r.owner !== OWNER || !has(next.asked, r.key)) continue;
            var ask = next.asked[r.key];
            noteItems(ask.items, ask.star, judge(ask, r, next));
        }
        for (i = 0; i < got.orders.length; i++) {
            var o = got.orders[i];
            if (!has(next.asked, o.key)) continue;
            due.push({ entry: next.asked[o.key].entry, item: o.item, unit: next.asked[o.key].unit, runs: o.runs });
        }
    }

    // True while the quest still asks to have the item, or may do so.
    function asksToHave(s, item) {
        for (var i = 0; i < s.steps.length; i++) {
            var st = s.steps[i];
            if (st.kind === S.QuestStep.BuffOwned && st.item === item && st.open !== false) return true;
        }
        return false;
    }

    // The steps' left for needs(), less what was used and not counted yet: those
    // items are gone from the star menu already. A step whose item does not act
    // at once is not worked on, so it asks for nothing.
    function needRows(items, item) {
        var out = [];
        for (var i = 0; i < items.length; i++) {
            var step = items[i].step;
            var left = step.left;
            if (step.kind === S.QuestStep.BuffApplied) {
                var type = S.core.buffs.buffTypeOf(item);
                if (type !== null && type !== S.core.buffs.INSTANT_BUFF_TYPE) continue;
                if (type === null) left = null;
                else if (left !== null) left = Math.max(0, left - uncounted(items[i].s, step));
            }
            out.push({ kind: step.kind, left: left });
        }
        return out;
    }

    function itemNote(it, star, make) {
        var step = it.step;
        if (step.kind === S.QuestStep.BuffApplied) {
            var open = uncounted(it.s, step);
            if (open > 0 && step.left !== null && step.left <= open) return work(S.QuestWork.Counting);
            if (star > 0 && !asksToHave(it.s, step.item)) return work(S.QuestWork.ToApply);
        }
        // Enough is there already; the game closes the step.
        if (step.kind === S.QuestStep.BuffOwned && star !== null && step.left !== null && star >= step.left) {
            return work(S.QuestWork.Waiting);
        }
        return make;
    }

    function noteItems(items, star, make) {
        for (var i = 0; i < items.length; i++) {
            if (items[i].row.blocked === null) items[i].row.work = itemNote(items[i], star, make);
        }
    }

    // True when a step asks to make an item that the Provision House does not offer now
    // and no other building makes, so waiting alone brings nothing. items: the steps
    // of one chain that ask for it.
    function isNotOffered(item, items) {
        var P = S.core.production;
        var asked = false;
        for (var i = 0; i < items.length; i++) asked = asked || items[i].step.kind === S.QuestStep.BuffProduced;
        return asked && P.provisionPage(item) === false && P.queueIdFor(item) === null && P.isTimedItem(item) === false;
    }

    // The steps of one chain that ask for the same item. A need declared here gets
    // its final note from priceNeeds.
    function syncItem(look, item, items, produce, next) {
        var own = false;
        var star = null;
        var make = null;
        for (var i = 0; i < items.length && own !== null; i++) own = isOwnItem(items[i].step, look.entry);
        if (own === null) {
            var key = look.entry.id + '|' + item;
            next.keep[key] = true;
            // Asked about, only not readable: its time must not run on.
            next.counted[key] = true;
            return;
        }
        if (own === false || !produce) {
            make = work(produce && isNotOffered(item, items) ? S.QuestWork.NotOrderable : S.QuestWork.Waiting);
        }
        if (own !== false) {
            star = starStock(item);
            if (produce) make = want(look, item, items, star, next);
        }
        noteItems(items, star, make);
    }

    // The steps of one chain that ask to make the same ordinary buff. What the star
    // menu holds never stands in for a new one; it only tells when an order arrived.
    function syncBuff(look, item, items, produce, next) {
        var star = starStock(item);
        noteItems(items, star, produce ? want(look, item, items, star, next) : null);
    }

    // True while an adventure run has troops away, or may take or count them soon.
    // Only a run that is done without a reason to stop gives way, as for the start
    // of a run. A state file that could not be read may hold a run.
    function isRunOut() {
        var A = S.modules.adventures.state;
        var now = A.current();
        if (!now.run) return !!now.request || now.fileUnread === true;
        if (now.run.status !== S.RunStatus.Done || now.run.stopReason) return true;
        return S.core.army.total(A.transit(now.run).army) > 0;
    }

    // True when the payment these steps ask for takes units.
    function takesUnits(steps) {
        for (var i = 0; i < steps.length; i++) {
            if (steps[i].open !== false && S.core.quests.paysUnit(steps[i])) return true;
        }
        return false;
    }

    // The note of a pay step whose goods are there. One payment takes everything the
    // quest asks for, so its units hold back the other goods too.
    function payNote(s) {
        return work(takesUnits(s.steps) && isRunOut() ? S.QuestWork.AfterRun : S.QuestWork.ToPay);
    }

    // Pure. How many units of one type are asked for: { have, make, pay }, each
    // null when a step of that sort is unreadable. steps: the open ones of one
    // chain. One unit counts for every step that asks to have or train some, but
    // each payment takes its own.
    function unitsAsked(steps) {
        var out = { have: 0, make: 0, pay: 0 };
        for (var i = 0; i < steps.length; i++) {
            var sort = steps[i].kind === S.QuestStep.UnitOwned ? 'have' :
                (steps[i].kind === S.QuestStep.UnitProduced ? 'make' : 'pay');
            var left = steps[i].left;
            if (left === null || out[sort] === null) out[sort] = null;
            else out[sort] = sort === 'pay' ? out.pay + left : Math.max(out[sort], left);
        }
        return out;
    }

    // The steps of one chain that ask for the same unit.
    function syncUnit(look, item, items, produce, next) {
        var asked = unitsAsked(items.map(function (it) { return it.step; }));
        var units = S.core.quests.unitStock(item);
        var unpaid = asked.pay === null || units === null ? null : Math.max(0, asked.pay - units.free);
        var open = [];
        for (var i = 0; i < items.length; i++) {
            var isPay = !has(UNITS, items[i].step.kind);
            if ((isPay ? unpaid : items[i].step.left) !== 0) open.push(items[i]);
            else noteItems([items[i]], null, isPay ? payNote(items[i].s) : work(S.QuestWork.Waiting));
        }
        if (!produce || open.length === 0) return;

        var total = units === null ? null : units.total;
        var queued = S.core.production.queuedItems(item);
        noteQueued(item, true, queued, total);
        var way = onWay(item);
        var haveWay = uncountedWay(look, item, S.QuestStep.UnitOwned, asked.have, queued, way, next);
        var makeWay = uncountedWay(look, item, S.QuestStep.UnitProduced, asked.make, queued, way, next);
        var n = haveWay === null || makeWay === null || unpaid === null ? null :
            Math.max(0, asked.have - haveWay, asked.make - makeWay, unpaid - way);
        noteItems(open, null, declare(look, { item: item, unit: true, items: open, star: total }, n, queued,
            Math.max(way, haveWay, makeWay), next));
    }

    // True when the state of a quest, or of one of its steps, could not be read,
    // so that a step it lacks may only be unread.
    function isUnsure(s) {
        if (s.present === false) return false;
        if (s.present !== true || s.problem !== null) return true;
        if (s.running === null || s.finished === null || s.paying === null) return true;
        for (var i = 0; i < s.steps.length; i++) {
            if (s.steps[i].open === null) return true;
        }
        return false;
    }

    function isChainUnsure(look) {
        if (isUnsure(look.s)) return true;
        for (var i = 0; i < look.subs.length; i++) {
            if (isUnsure(look.subs[i].s)) return true;
        }
        return false;
    }

    function syncChain(look, produce, next) {
        // The items stop being orderable when the main quest finishes, whatever
        // the rest of the chain reads.
        if (look.s.present === false || look.s.finished === true) return;
        if (isChainUnsure(look)) {
            for (var key in placed) {
                if (has(placed, key) && placed[key].id === look.entry.id) next.keep[key] = true;
            }
        }
        var byItem = {};
        var buffs = {};
        var units = {};
        for (var i = 0; i < look.items.length; i++) {
            var it = look.items[i];
            var step = it.step;
            if (has(ITEMS, step.kind)) {
                if (step.kind === S.QuestStep.BuffApplied) settleApplied(it.s, step);
                if (typeof step.item !== 'string') continue;
                var into = S.modules.quests.isBuffToMake(step) ? buffs : byItem;
                if (!has(into, step.item)) into[step.item] = [];
                into[step.item].push(it);
            } else if (has(UNITS, step.kind) || S.core.quests.paysUnit(step)) {
                // A blocked payment was sent already, or cannot be made.
                if (typeof step.item !== 'string' || it.row.blocked !== null) continue;
                if (!has(units, step.item)) units[step.item] = [];
                units[step.item].push(it);
            } else if (it.row.blocked === null) {
                if (has(WAITS, step.kind)) it.row.work = work(S.QuestWork.Waiting);
                else if (S.core.quests.isPayStep(step)) it.row.work = payNote(it.s);
                else if (step.kind === S.QuestStep.SpecialistTask) {
                    var deposit = S.modules.quests.depositOf(step);
                    it.row.work = work(S.QuestWork.Waiting, S.modules.geologists.searchState(deposit).searching);
                }
            }
        }
        for (var item in byItem) {
            if (has(byItem, item)) syncItem(look, item, byItem[item], produce, next);
        }
        for (var buff in buffs) {
            if (has(buffs, buff)) syncBuff(look, buff, buffs[buff], produce, next);
        }
        for (var unit in units) {
            if (has(units, unit)) syncUnit(look, unit, units[unit], produce, next);
        }
    }

    // ---- Geologist searches ----------------------------------------------------

    // The searches the open steps of the switched-on quests still need: { left,
    // sure }. left: deposit type -> number, null when a step of it is unreadable.
    // sure: false when a quest could not be read; it adds nothing then.
    function searchesLeft() {
        var out = { left: {}, sure: true };
        function add(s) {
            if (s.running !== true) return;
            for (var i = 0; i < s.steps.length; i++) {
                var deposit = s.steps[i].open === true ? S.modules.quests.depositOf(s.steps[i]) : null;
                if (deposit === null) continue;
                var sum = has(out.left, deposit) ? out.left[deposit] : 0;
                var n = S.core.quests.tasksLeft(s.steps[i]);
                out.left[deposit] = sum === null || n === null ? null : sum + n;
            }
        }
        var on = S.modules.quests.questsOn();
        for (var i = 0; i < on.length; i++) {
            var chain = S.core.quests.chain(on[i].quest);
            if (isChainUnsure({ s: chain.main, subs: chain.subs })) {
                out.sure = false;
                continue;
            }
            add(chain.main);
            for (var k = 0; k < chain.subs.length; k++) add(chain.subs[k].s);
        }
        return out;
    }

    // How many entries of list are not in other.
    function countMissing(list, other) {
        var n = 0;
        for (var i = 0; i < list.length; i++) {
            if (other.indexOf(list[i]) < 0) n++;
        }
        return n;
    }

    // How many searches ended between two looks. A geologist that searched and no
    // longer does has ended, whoever was sent meanwhile. An unconfirmed send has
    // no uid here: one that is gone ended too, unless a geologist began to search.
    function endedSearches(was, out) {
        var begun = countMissing(out.searching, was.searching);
        return countMissing(was.searching, out.searching) + Math.max(0, was.sent - out.sent - begun);
    }

    // How many searches of a deposit type ended that the game has not counted yet.
    // Each is given up ORDER_SEEN_MS after its end was seen, as a search the game
    // never counts must be made again. The times are kept one by one, so a count
    // takes the oldest away and a search that just ended keeps its full wait.
    function lateSearches(deposit, left, out) {
        var now = S.kernel.now();
        var was = has(searched, deposit) ? searched[deposit] : null;
        // More left than before is a new round, or one more quest.
        if (was !== null && left > was.left) was = null;
        var late = [];
        if (was !== null) {
            late = was.late.slice();
            for (var n = endedSearches(was, out); n > 0; n--) late.push(now);
            late.splice(0, was.left - left);
            while (late.length && now - late[0] >= ORDER_SEEN_MS) late.shift();
        }
        searched[deposit] = { left: left, searching: out.searching, sent: out.sent, late: late };
        return late.length;
    }

    // Deposit type -> how many more geologists the open quest steps need. busyOn
    // answers who is out for a type: { searching, sent }, the uids of the geologists
    // that search and the number of sends not confirmed yet. {} while the module may
    // not act.
    function openSearches(busyOn) {
        if (S.modules.quests.status().hold || S.core.zone.homeRefusal() !== null) return {};
        var asked = searchesLeft();
        var out = {};
        var types = S.core.deposits.types();
        for (var i = 0; i < types.length; i++) {
            var deposit = types[i].name;
            if (!has(asked.left, deposit)) {
                if (asked.sure) delete searched[deposit];
                continue;
            }
            var left = asked.left[deposit];
            if (left === null) continue;
            var busy = busyOn(deposit);
            var n = left - busy.searching.length - busy.sent - lateSearches(deposit, left, busy);
            if (n > 0) out[deposit] = n;
        }
        return out;
    }

    // Takes every need out of the ledger that this pass neither declared nor
    // could not judge.
    function dropNeeds(next) {
        var demand = S.core.production.demand;
        for (var key in placed) {
            if (!has(placed, key) || has(next.needs, key)) continue;
            if (has(next.keep, key)) {
                next.needs[key] = placed[key];
                next.keepTypes[placed[key].type] = true;
            } else {
                demand.drop(OWNER, key);
            }
        }
        placed = next.needs;
    }

    // Holds the types whose order could be paid and releases the rest, but not one
    // this pass could not judge.
    function setHolds(next) {
        var demand = S.core.production.demand;
        var type;
        for (type in next.holds) {
            if (!has(next.holds, type)) continue;
            demand.hold(OWNER, type, { type: Number(type), label: next.holds[type] });
            holding[type] = true;
        }
        for (type in holding) {
            if (!has(holding, type) || has(next.holds, type) || has(next.keepTypes, type)) continue;
            demand.release(OWNER, type);
            delete holding[type];
        }
    }

    // Every pass, before any action is picked: brings needs, holds and the notes
    // on the row steps in line with what the quests ask for now.
    function sync(looks) {
        var produce = S.modules.quests.readSettings().produce === true;
        var next = { needs: {}, asked: {}, holds: {}, keep: {}, keepTypes: {}, counted: {} };
        due = [];
        settleOrders();
        for (var i = 0; i < looks.length; i++) {
            if (looks[i].gone === true) forget(looks[i].entry.id);
            syncChain(looks[i], produce, next);
            // With making off no count is looked at, so no time passes.
            if (produce) ageUnseen(looks[i].entry.id, next);
        }
        // Before pricing, so what nobody needs any more reserves nothing.
        dropNeeds(next);
        priceNeeds(next);
        setHolds(next);
        S.modules.quests.runs.sync(looks);
    }

    // ---- Actions ---------------------------------------------------------------

    // Puts a check in front of the def's own precheck.
    function guard(def, check) {
        var precheck = def.precheck;
        def.precheck = function () {
            var why = check();
            return why === null ? precheck() : why;
        };
        return def;
    }

    // Runs note before the def's send. note answers the function that takes the
    // note back, called only when nothing went out. A throw leaves the note.
    function noted(def, note) {
        var send = def.send;
        def.send = function (base) {
            var undo = note();
            var sent = send(base);
            if (sent === S.core.actions.NOT_SENT) undo();
            return sent;
        };
        return def;
    }

    // Why the item must not be used on this step any more, asked right before the
    // send, or null.
    function applyRefusal(s, step) {
        var live = S.core.quests.state(s.name);
        if (live.present === false) return S.core.quests.NOT_FOUND;
        // Without its mode a quest reads as not running, which would not be known.
        if (live.present === null || live.problem !== null || live.mode === null) return S.core.quests.UNREADABLE;
        if (live.key !== s.key || live.running !== true) return 'quest not running';
        for (var i = 0; i < live.steps.length; i++) {
            var now = live.steps[i];
            if (now.idx !== step.idx) continue;
            if (now.open === null || (now.open === true && now.left === null)) return S.core.quests.UNREADABLE;
            return now.open === true && now.left > uncounted(live, now) ? null : 'step needs no more';
        }
        return 'quest step missing';
    }

    function applyDef(entry, s, step, to) {
        var def = guard(S.core.effectbuffs.apply(step.item, to.grid, to.name), function () {
            return applyRefusal(s, step);
        });
        return noted(def, function () {
            var key = stepKey(s, step);
            var was = has(applied, key) ? applied[key] : null;
            var open = uncounted(s, step);
            // While earlier items still wait to be counted their time runs on, so
            // a step that counts nothing blocks however many it asks for.
            applied[key] = {
                id: entry.id, sent: open + 1, delta: countOf(step) || 0, at: open > 0 ? was.at : S.kernel.now()
            };
            return function () {
                if (was) applied[key] = was;
                else delete applied[key];
            };
        });
    }

    function tryApply(look, tools) {
        for (var i = 0; i < look.items.length; i++) {
            var it = look.items[i];
            var step = it.step;
            if (step.kind !== S.QuestStep.BuffApplied || it.row.blocked !== null) continue;
            if (step.left === null || step.left <= uncounted(it.s, step)) continue;
            if (!(starStock(step.item) > 0) || asksToHave(it.s, step.item)) continue;
            var key = stepKey(it.s, step);
            var to = targetsOf(step.item);
            if (!to || !to.length || tools.parked(look.entry, APPLY, key)) continue;
            if (tools.run(look.entry, APPLY, key, applyDef(look.entry, it.s, step, to[0]), it.s.name)) return true;
        }
        return false;
    }

    function payDef(entry, s) {
        var key = s.key;
        // Asked again at the send, as the note must hold whoever queued the def, and
        // a run may have begun since.
        var def = guard(S.core.quests.pay(key), function () {
            if (has(paid, key)) return 'payment already sent';
            return takesUnits(s.steps) && isRunOut() ? RUN_OUT : null;
        });
        return noted(def, function () {
            paid[key] = entry.id;
            return function () { delete paid[key]; };
        });
    }

    function tryPay(look, tools) {
        for (var i = 0; i < look.items.length; i++) {
            var s = look.items[i].s;
            if (!S.core.quests.isPayStep(look.items[i].step) || has(paid, s.key)) continue;
            if (tools.parked(look.entry, PAY, s.key) || !S.core.quests.payment(s.steps).ready) continue;
            if (takesUnits(s.steps) && isRunOut()) continue;
            if (tools.run(look.entry, PAY, s.key, payDef(look.entry, s), s.name)) return true;
        }
        return false;
    }

    // Why the item must not be ordered any more, asked right before the send, or
    // null. The ledger and the planner do not know that the item belongs to a
    // quest.
    function orderRefusal(need) {
        var id = need.entry.id;
        var on = S.modules.quests.questsOn();
        var isOn = false;
        for (var i = 0; i < on.length; i++) isOn = isOn || on[i].id === id;
        if (!isOn) return 'quest is off';
        if (S.modules.quests.readSettings().produce !== true) return 'making quest items is off';
        var main = S.core.quests.state(need.entry.quest);
        if (main.present === null) return S.core.quests.UNREADABLE;
        if (main.present === false) return S.core.quests.NOT_FOUND;
        if (main.finished === null) return S.core.quests.UNREADABLE;
        if (main.finished === true) return 'quest finished';
        var can = canOrder(need.item, need.unit);
        if (can === true) return null;
        return can === false ? 'item not orderable' : ITEM_UNREADABLE;
    }

    function orderDef(need) {
        var P = S.core.production;
        var rec = null;
        var made = 0;
        var def = guard(P.order(need.item, need.runs), function () {
            var why = orderRefusal(need);
            if (why !== null) return why;
            var per = P.yieldOf(need.item);
            var queued = P.queuedItems(need.item);
            var star = stockOf(need.item, need.unit);
            // Not the last look's answer: an item may have left the queue since.
            var way = has(orders, need.item) ? P.onTheWay(orders[need.item], queued, star) : 0;
            // Without these numbers the order could not be told from a missing one.
            if (!finite(per) || !finite(queued) || star === null || way === null) return ITEM_UNREADABLE;
            made = need.runs * per;
            rec = {
                unit: need.unit, count: way + made, queued: queued, stock: star,
                way: null, since: null, last: null
            };
            return null;
        });
        // An item unseen in queue and star menu may still be made.
        def.retries = 0;
        return noted(def, function () {
            var was = has(orders, need.item) ? orders[need.item] : null;
            orders[need.item] = rec;
            oweOrdered(need.item, made);
            return function () {
                oweOrdered(need.item, -made);
                if (was) orders[need.item] = was;
                else delete orders[need.item];
            };
        });
    }

    // Starts the first order that does not wait after a refusal.
    function tryOrder(tools) {
        for (var i = 0; i < due.length; i++) {
            var need = due[i];
            if (tools.parked(need.entry, ORDER, need.item)) continue;
            if (tools.run(need.entry, ORDER, need.item, orderDef(need))) return true;
        }
        return false;
    }

    // Starts at most one action. Called only when no quest has to be claimed,
    // read or started.
    function plan(looks, tools) {
        var i;
        for (i = 0; i < looks.length; i++) {
            if (tryApply(looks[i], tools)) return;
        }
        for (i = 0; i < looks.length; i++) {
            if (tryPay(looks[i], tools)) return;
        }
        if (tryOrder(tools)) return;
        // A run takes the troops and the client off the island for long, so it waits
        // for the claim or read a resting quest may have next.
        if (!tools.resting) S.modules.quests.runs.plan(looks);
    }

    // Allows another apply, payment and adventure run for the quest with this list
    // id.
    function forget(id) {
        var key;
        for (key in applied) {
            if (has(applied, key) && applied[key].id === id) delete applied[key];
        }
        for (key in paid) {
            if (has(paid, key) && paid[key] === id) delete paid[key];
        }
        S.modules.quests.runs.forget(id);
    }

    S.modules.quests.work = {
        REASON:        REASON,
        COUNT_MS:      COUNT_MS,
        ORDER_SEEN_MS: ORDER_SEEN_MS,
        canDo:  canDo,
        sync:   sync,
        plan:   plan,
        forget: forget,
        needs:  needs,
        openSearches: openSearches
    };

}(Steward));
