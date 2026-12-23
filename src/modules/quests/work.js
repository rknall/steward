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
 *   order  a missing quest item. The core picks its queue, as for every buff.
 *   run    one adventure for a step that asks to finish one, only with a template
 *          the user picked for that step. runs.js decides and starts it.
 *
 * What is never done: gems are never paid, neither to a quest nor as the price
 * of an item to make, and nothing is bought. Only an item
 * the game itself ties to the running quest (S.core.production.isQuestItem) is
 * made or used. A normal buff a quest asks for is waited for, or left to the
 * player to use, so "Make quest items" never orders ordinary buffs. Units are
 * not trained and resources not produced: such steps are waited for. A running
 * order is never cancelled.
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
 * What is remembered, in memory only:
 *   applied  per quest object and step, how many items were used that the game
 *            has not counted yet, so no more are used than the step asks for.
 *   paid     the quest objects a payment was sent for. None gets a second one.
 *   orders   per item, what was ordered and what was there before, as an entry
 *            leaves its queue a while before the item shows in the star menu. An
 *            item found queued without a note, after a script reload or ordered
 *            by the player, gets one too.
 * Each is noted before the packet goes out, and only a send that says it made
 * no host call takes the note back: any other outcome may have spent the goods.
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
        NoTarget:         'No building to use it on'
    };

    // Precheck refusal for a passing read fault, so it is tried again soon.
    var ITEM_UNREADABLE = S.kernel.read.readRefusal('quest item unreadable');

    // Kinds that need nothing from steward but time.
    var WAITS = {};
    WAITS[S.QuestStep.ResourceProduced] = true;
    WAITS[S.QuestStep.ResourceGathered] = true;
    WAITS[S.QuestStep.ResourceOwned] = true;
    WAITS[S.QuestStep.BuildingOwned] = true;
    WAITS[S.QuestStep.UnitOwned] = true;
    WAITS[S.QuestStep.ItemsProduced] = true;

    // Kinds that can ask for a quest item.
    var ITEMS = {};
    ITEMS[S.QuestStep.BuffApplied] = true;
    ITEMS[S.QuestStep.BuffProduced] = true;
    ITEMS[S.QuestStep.BuffOwned] = true;

    // Uid key and step index -> { id, sent, delta, at }: sent items since the
    // game's count read delta; at is the last progress.
    var applied = {};
    // Uid key -> quest id of the list.
    var paid = {};
    // Item -> { count, queued, stock, way, since, last }: count items
    // ordered while queued were in the queue and stock in the star menu, way how
    // many are in neither place now, null when unreadable. since and last are the
    // first and the latest look of the run that found items in neither place and
    // none queued, null outside of one.
    var orders = {};
    // What this file has in the demand ledger: need key -> { id, type }, and
    // held type -> true.
    var placed = {};
    var holding = {};
    // [{ entry, item, runs }], what the planner said to order in the latest
    // sync(), most urgent first. Only needs that sync() read in full are in it,
    // never one it left in the ledger from an earlier pass.
    var due = [];

    function has(o, k) { return S.kernel.is.has(o, k); }

    function finite(v) { return S.kernel.is.finite(v); }

    function starStock(item) {
        var n = S.core.buffs.stock(item, '');
        return finite(n) ? n : null;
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

    function canItem(step, s, entry) {
        var own = S.core.production.isQuestItem(step.item, entry.quest);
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
            if (missing[i].name === step.item) return 'Short of ' + S.core.locale.res(step.item);
        }
        return true;
    }

    // True when steward works on this open step or waits for it, else a text
    // that says why not. Changes nothing: the card asks too.
    function canDo(step, s, entry) {
        if (has(WAITS, step.kind)) return true;
        if (S.core.quests.isPayStep(step)) return canPay(step, s);
        if (has(ITEMS, step.kind)) return canItem(step, s, entry);
        if (step.kind === S.QuestStep.AdventureCompleted) return S.modules.quests.runs.canDo(step, s, entry);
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

    // Works out what is on its way. A note ends when its items arrived and none
    // is queued any more, not before: while the entry is still queued nothing is
    // on its way yet, but the gap after it is still to come.
    // The time until an order is given up runs from the first look that misses
    // it, and only while looks follow each other: away from the home island, or
    // while autoTSO holds the module, nobody sees when the entry leaves its queue,
    // so after a long pause the item may have left it just now.
    function settleOrders() {
        var now = S.kernel.now();
        // A tick set slower than the usual gap must still reach the end.
        var tick = S.kernel.scheduler.state.tickIntervalMs;
        var gap = finite(tick) ? Math.max(ORDER_GAP_MS, S.kernel.LIMITS.TICK_GAP_FACTOR * tick) : ORDER_GAP_MS;
        for (var item in orders) {
            if (!has(orders, item)) continue;
            var o = orders[item];
            var queued = S.core.production.queuedItems(item);
            var star = starStock(item);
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
    function noteQueued(item, queued, star) {
        if (has(orders, item) || !(queued > 0) || star === null) return;
        orders[item] = { count: 0, queued: queued, stock: star, way: 0, since: null, last: null };
    }

    function onWay(item) {
        return has(orders, item) ? orders[item].way : 0;
    }

    // Whether steward may order the item: true or false, null when unreadable. An
    // item that costs gems counts as one the game does not offer. The game lists a
    // quest item as produceable only while its quest runs, and without that it has
    // no queue.
    function canOrder(item) {
        var P = S.core.production;
        var listed = P.isProduceable(item);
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

    // Declares the need for what the steps in items still miss of an item, to be
    // priced by priceNeeds. Answers the steps' note when nothing was declared,
    // null when that is because something was unreadable; what stands in the
    // ledger is then kept through next.
    function want(look, item, items, star, next) {
        var P = S.core.production;
        var key = look.entry.id + '|' + item;
        var queued = P.queuedItems(item);
        noteQueued(item, queued, star);
        var n = needs(needRows(items, item), star, onWay(item));
        if (n === null) {
            next.keep[key] = true;
            return null;
        }
        if (n === 0) return work(queued > 0 || onWay(item) > 0 ? S.QuestWork.Ordered : S.QuestWork.Waiting);
        var can = canOrder(item);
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
        next.asked[key] = { entry: look.entry, item: item, type: type, label: label, items: items, star: star };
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
        var got = P.plan(P.demand.list(), { actFor: OWNER });
        for (i = 0; i < got.rows.length; i++) {
            var r = got.rows[i];
            if (r.owner !== OWNER || !has(next.asked, r.key)) continue;
            var ask = next.asked[r.key];
            noteItems(ask.items, ask.star, judge(ask, r, next));
        }
        for (i = 0; i < got.orders.length; i++) {
            var o = got.orders[i];
            if (!has(next.asked, o.key)) continue;
            due.push({ entry: next.asked[o.key].entry, item: o.item, runs: o.runs });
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

    // The steps of one chain that ask for the same item. A need declared here gets
    // its final note from priceNeeds.
    function syncItem(look, item, items, produce, next) {
        var own = S.core.production.isQuestItem(item, look.entry.quest);
        var star = null;
        var make = null;
        if (own === null) {
            next.keep[look.entry.id + '|' + item] = true;
            return;
        }
        if (own === false || !produce) make = work(S.QuestWork.Waiting);
        if (own !== false) {
            star = starStock(item);
            if (produce) make = want(look, item, items, star, next);
        }
        noteItems(items, star, make);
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
        for (var i = 0; i < look.items.length; i++) {
            var it = look.items[i];
            var step = it.step;
            if (has(ITEMS, step.kind)) {
                if (step.kind === S.QuestStep.BuffApplied) settleApplied(it.s, step);
                if (typeof step.item !== 'string') continue;
                if (!has(byItem, step.item)) byItem[step.item] = [];
                byItem[step.item].push(it);
            } else if (it.row.blocked === null) {
                if (has(WAITS, step.kind)) it.row.work = work(S.QuestWork.Waiting);
                else if (S.core.quests.isPayStep(step)) it.row.work = work(S.QuestWork.ToPay);
            }
        }
        for (var item in byItem) {
            if (has(byItem, item)) syncItem(look, item, byItem[item], produce, next);
        }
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
        var next = { needs: {}, asked: {}, holds: {}, keep: {}, keepTypes: {} };
        due = [];
        settleOrders();
        for (var i = 0; i < looks.length; i++) {
            if (looks[i].gone === true) forget(looks[i].entry.id);
            syncChain(looks[i], produce, next);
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

    function payDef(entry, key) {
        // Asked again at the send, as the note must hold whoever queued the def.
        var def = guard(S.core.quests.pay(key), function () {
            return has(paid, key) ? 'payment already sent' : null;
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
            if (tools.run(look.entry, PAY, s.key, payDef(look.entry, s.key), s.name)) return true;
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
        var can = canOrder(need.item);
        if (can === true) return null;
        return can === false ? 'item not orderable' : ITEM_UNREADABLE;
    }

    function orderDef(need) {
        var P = S.core.production;
        var rec = null;
        var def = guard(P.order(need.item, need.runs), function () {
            var why = orderRefusal(need);
            if (why !== null) return why;
            var per = P.yieldOf(need.item);
            var queued = P.queuedItems(need.item);
            var star = starStock(need.item);
            // Not the last look's answer: an item may have left the queue since.
            var way = has(orders, need.item) ? P.onTheWay(orders[need.item], queued, star) : 0;
            // Without these numbers the order could not be told from a missing one.
            if (!finite(per) || !finite(queued) || star === null || way === null) return ITEM_UNREADABLE;
            rec = { count: way + need.runs * per, queued: queued, stock: star, way: null, since: null, last: null };
            return null;
        });
        // An item unseen in queue and star menu may still be made.
        def.retries = 0;
        return noted(def, function () {
            var was = has(orders, need.item) ? orders[need.item] : null;
            orders[need.item] = rec;
            return function () {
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
        needs:  needs
    };

}(Steward));
