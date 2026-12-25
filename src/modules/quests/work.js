/*
 * Works on the open steps of the quests the module runs: uses quest items and
 * ordinary buffs on their buildings, pays, and orders what is missing. module.js
 * calls it, see its header for the hooks and the shape of a look, { entry, s,
 * subs, items, row, gone }.
 *
 * What is done, at most one action per plan() and in this order:
 *   apply  one quest item on the building its definition names, and never while
 *          the same quest still asks to have that item: using it first would
 *          leave that step open with an empty star menu and cost a second item.
 *          An ordinary production buff goes on one free workyard of the player, and
 *          refills go on one deposit of the type the step names.
 *   pay    everything one quest asks for in one payment, once every other step
 *          of that quest is closed. Resources, Coins included, and free units.
 *   order  a missing quest item or missing units. The core picks the queue, as for
 *          every buff and unit.
 *   run    one adventure for a step that asks to finish one, only with a template
 *          the user picked for that step. runs.js decides and starts it.
 *
 * What is never done: gems are never paid, neither to a quest nor as the price
 * of an item to make, and nothing is bought. Only an item the game itself ties to
 * the running quest (S.core.production.isQuestItem) is made or used, with two
 * exceptions. A step that asks to make an ordinary buff gets
 * it made when list.js knows a maker for it (makerOf). A step that asks to apply an
 * ordinary production buff gets it applied, and what is missing made by that maker.
 * Any other normal buff a quest asks for is waited for, or left to the player to
 * use: resource items, lists of items, refills for any deposit or for several, steps
 * that name only a building.
 * While the maker of an item cannot be read, nothing is ordered for the step.
 *
 * An ordinary buff goes to mines and masons first, then to farms, then to the other
 * workyards it reaches, and only to those the step names, when it names some. A
 * running buff is never replaced: with no free building the step waits, which is no
 * fault. The mining and production modules buff the same buildings, so this file
 * has its own engine of S.core.buffing, whose claims keep two buffs from going to
 * one building. A refused or unseen buff parks its building only, not the step.
 * Nothing is made to be applied while "Apply quest items" is off or the player has
 * no building for it; a step that asks to make the same buff is not affected.
 *
 * Refills for one deposit type are used and made as well. Such a step counts units, and
 * one send spends all it still needs, as far as the star menu holds them, on the
 * deposit with the smallest amount. A refill cannot be taken back and may be large, so
 * the note of one that went out is the guard against a second: see "applied" below.
 * Refills have an engine of their own, so unseen ones do not pause the ordinary buffs,
 * but its claims stand against those of all others: a mine is on the grid of its
 * deposit.
 *
 * A step to use refills names the deposit, not an item to make. refillItem() picks the
 * item, and the step joins the steps that ask to make that one, so both share one need.
 * All refills of a deposit share one stack in the star menu. Units used while an order
 * runs can hide its arrival; the next order then waits until the first is given up.
 *
 * The maker of an item is { type, order, rare }: its production type and the name it
 * has in the queue. The item's own name stays its name in the star menu, in every
 * note and in the retry keys. All a maker with rare: true needs beyond that is
 * asked of S.modules.quests.rare: look() what is queued and on its way, batch() how
 * many to ask for at once, orderDef() and profile() for the order, lose() when a
 * batch was never counted, and forget(). Its queue is never held, and no order goes
 * out while one of the item is queued or on its way.
 *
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
 * What is remembered, in memory only but for the refills:
 *   applied  per quest object and step, how many items were used that the game
 *            has not counted yet, so no more are used than the step asks for. For
 *            refills these are units, and the note is stored too (STORE), as a reload
 *            before the count would else send all of them again. No refill goes out
 *            for the step until the count rose by all units sent, and none while the
 *            count reads lower than before. So the note stays with nothing open.
 *   chosen   per deposit, which refill item is made for the steps that use one.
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
 * Applied, paid, orders and unseen are noted before the packet goes out, and only a send that
 * says it made no host call takes the note back: any other outcome may have spent
 * the goods.
 * forget() drops the applied and paid notes of one quest: when its main quest is
 * gone (look.gone), and when the player switches it off, which is what allows
 * another try. Switching off keeps the note of a refill that can still be counted:
 * only after COUNT_MS, when the step says it was not, is another one the player's
 * choice. Order notes stay, the order is real. runs.js keeps its own notes,
 * and sync(), plan() and forget() pass every call on to it.
 * After a script reload the quest's own step status and mode are the guard, and
 * for an item its queue. One that left the queue before the first look after the
 * reload and is not in the star menu yet is not known, and is ordered again.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/, and this file is the last in it.
 * Every other name is read at call time, except S.QuestStep and the read
 * refusal registry, which are kernel, and two of core, which loads first: the
 * lost time of an order in core/production.js, and core/buffing.js.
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

    // The map of the module's stored state the notes of the refills are in: quest name
    // and step index -> { id, quest, key, idx, sent, delta }, see applied.
    var STORE = 'refills';

    // The groups of the steps that name an item, see groupOf.
    var ORDINARY = 'ordinary';
    var REFILL = 'refill';
    var OWN = 'own';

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
        NoDeposit:        'No deposit to refill',
        DepositUnreadable: 'Deposits unreadable',
        GeologistsOff:    'The Geologists module is off',
        SearchOff:        'Search for this deposit is off on the Geologists tab',
        SearchUnreadable: 'Number of searches unreadable'
    };

    // Precheck refusal for a passing read fault, so it is tried again soon.
    var ITEM_UNREADABLE = S.kernel.read.readRefusal('quest item unreadable');

    // Refusal of an ordinary buff, asked right before the send.
    var CLAIMED = 'another buff is on its way to this building';

    // Refusal of a refill, asked right before the send.
    var REFILL_OUT = 'the last refill for this step is not counted yet';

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

    // Uid key and step index -> { id, sent, delta, at, refill }: sent items since the
    // game's count read delta; at is the last progress. refill is null, or for units of
    // a refill where the step is and since when the quest reads as another object:
    // { quest, key, idx, since, last }, see settleRefills.
    var applied = {};
    // Deposit name -> refill item.
    var chosen = {};
    // Uid key -> quest id of the list.
    var paid = {};
    // Item -> { unit, maker, count, queued, stock, way, since, last }: count items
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
    // [{ entry, item, maker, unit, runs }], what the planner said to order in the latest
    // sync(), most urgent first. Only needs that sync() read in full are in it,
    // never one it left in the ledger from an earlier pass.
    var due = [];

    // Holds and breaker for the ordinary buffs, and the claims on their buildings.
    var buffEngine = S.core.buffing.create({
        category:   OWNER,
        label:      'quest buff breaker',
        missText:   'buff applies in a row were not seen on their building',
        pausedText: 'applying buffs for quests is paused',
        resumeText: 'applying resumes'
    });

    // The same for the refills, on the grids of the deposits.
    var refillEngine = S.core.buffing.create({
        category:   OWNER,
        label:      'quest refill breaker',
        missText:   'refills in a row were not seen on their deposit',
        pausedText: 'refilling deposits for quests is paused',
        resumeText: 'refilling resumes'
    });

    function has(o, k) { return S.kernel.is.has(o, k); }

    function finite(v) { return S.kernel.is.finite(v); }

    // How many of an item the star menu holds, for a refill item the units of its
    // deposit; also null while that deposit cannot be read.
    function starStock(item) {
        var n = S.core.production.madeStock(item);
        return finite(n) ? n : null;
    }

    // How much of what a step uses the star menu holds, or null when unreadable.
    function starOf(step) {
        var resource = S.modules.quests.refillOf(step);
        return resource === false ? starStock(step.item) : refillStock(resource);
    }

    function refillStock(resource) {
        var stack = S.core.deposits.refill.stack(resource);
        return stack === null ? null : stack.total;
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
        var note = applied[key];
        var rest = uncounted(s, step);
        if (rest === 0 && !note.refill) {
            delete applied[key];
            return;
        }
        applied[key] = { id: note.id, sent: rest, delta: n, at: S.kernel.now(), refill: note.refill };
        if (!note.refill) return;
        storeRefill(applied[key]);
        if (note.sent > 0) {
            S.kernel.log(OWNER, 'quest ' + S.modules.quests.nameOf(S.modules.quests.byId(note.id)) +
                ': the game counted a refill (' + S.modules.quests.refillOf(step) + ', count ' + note.delta +
                ' -> ' + n + ', ' + rest + ' units not counted yet)');
        }
    }

    // ---- Notes of refills ------------------------------------------------------

    function storeKeyOf(from) { return (from.quest + '|' + from.idx).replace(/\./g, '_'); }

    // Stores the note of a refill; false when that failed.
    function storeRefill(note) {
        var from = note.refill;
        return S.modules.quests.storeState(STORE, storeKeyOf(from), {
            id: note.id, quest: from.quest, key: from.key, idx: from.idx, sent: note.sent, delta: note.delta
        });
    }

    // Takes up the stored notes that are not known, after a script reload. How long ago
    // the send was is not told, so the time to be counted starts anew.
    function restoreRefills() {
        var notes = S.modules.quests.storedState(STORE);
        for (var k in notes) {
            var n = has(notes, k) ? notes[k] : null;
            if (!S.kernel.is.plainObject(n) || typeof n.key !== 'string' || !finite(n.sent) || !finite(n.delta)) continue;
            var key = n.key + '|' + n.idx;
            if (has(applied, key)) continue;
            applied[key] = {
                id: n.id, sent: n.sent, delta: n.delta, at: S.kernel.now(),
                refill: { quest: n.quest, key: n.key, idx: n.idx, since: null, last: null }
            };
        }
    }

    // Gives up a note.
    function dropApplied(key) {
        var from = applied[key].refill;
        delete applied[key];
        if (from) S.modules.quests.storeState(STORE, storeKeyOf(from), false);
    }

    // Notes units that go out now, before the packet, in place of an older note for the
    // step. Answers what takes it back, null when the store refused the note: without it a
    // reload would send the same again. A failed save to disk is not seen here, as the
    // client keeps that to itself; the note then lasts until the client restarts.
    function noteRefill(key, note) {
        var was = null;
        for (var k in applied) {
            if (!has(applied, k) || !applied[k].refill || storeKeyOf(applied[k].refill) !== storeKeyOf(note.refill)) continue;
            was = { key: k, note: applied[k] };
            delete applied[k];
        }
        applied[key] = note;
        function undo() {
            dropApplied(key);
            if (was === null) return;
            applied[was.key] = was.note;
            storeRefill(was.note);
        }
        if (storeRefill(note)) return undo;
        undo();
        return null;
    }

    // True when this look at a refill step does not fit the notes, so what it says is
    // left is not to be trusted: the count reads lower than before, or units for another
    // quest object of this name are open. Which of the two the game means is not sure
    // until that note is given up.
    function isOddLook(s, step) {
        var key = stepKey(s, step);
        if (has(applied, key)) {
            var n = countOf(step);
            if (n === null || n < applied[key].delta) return true;
        }
        for (var k in applied) {
            if (!has(applied, k) || !applied[k].refill || applied[k].sent === 0) continue;
            if (applied[k].refill.quest === s.name && applied[k].refill.key !== s.key) return true;
        }
        return false;
    }

    // Why no refill may go out for this step now, or null.
    function refillRefusal(s, step) {
        return isOddLook(s, step) || uncounted(s, step) > 0 ? REFILL_OUT : null;
    }

    // The state of a quest of the chain by its name, null when it is not in it.
    function stateIn(look, name) {
        if (name === look.entry.quest) return look.s;
        for (var i = 0; i < look.subs.length; i++) {
            if (look.subs[i].quest === name) return look.subs[i].s;
        }
        return null;
    }

    function stepIn(s, idx) {
        if (s === null || s.present !== true) return null;
        for (var i = 0; i < s.steps.length; i++) {
            if (s.steps[i].idx === idx) return s.steps[i];
        }
        return null;
    }

    // Brings the notes of the refills in line with this look, as a step the refill closed
    // is no item of it any more. A note is given up here only when all looks show another
    // quest of that name for as long as a quest must be absent to be gone. One look may
    // read an old quest or miss it, and a closed step may read open again.
    function settleRefills(look) {
        for (var key in applied) {
            if (!has(applied, key) || !applied[key].refill || applied[key].id !== look.entry.id) continue;
            var from = applied[key].refill;
            var s = stateIn(look, from.quest);
            if (s === null || s.present !== true || s.key === null) continue;
            if (s.key !== from.key) {
                if (missedFor(from, S.modules.quests.ABSENT_MS)) dropApplied(key);
                continue;
            }
            from.since = from.last = null;
            var step = stepIn(s, from.idx);
            if (step !== null) settleApplied(s, step);
        }
    }

    // ---- What a step allows ----------------------------------------------------

    // True for a buff that stays on a building and speeds up its production.
    function isPlainBuff(item) {
        return S.core.buffs.buffTypeOf(item) === S.core.buffs.PRODUCTION_BUFF_TYPE;
    }

    // The buildings a step names, in lower case, as its text and the building names
    // differ in case: [] when any will do, null when unreadable. The older trigger
    // form may have no such text at all.
    function namedTargets(step) {
        var text = (step.end || step.trigger).target;
        if (typeof text !== 'string') return step.end ? null : [];
        return text.toLowerCase().split(',').map(S.kernel.is.trim).filter(function (name) { return name !== ''; });
    }

    // Where an ordinary buff goes first: mines and masons, then farms, then the rest.
    function rankOf(name) {
        if (S.core.deposits.typeOfBuilding(name) !== null) return 0;
        return name.indexOf(S.Building.Farm) >= 0 ? 1 : 2;
    }

    function plainTargets(step) {
        var named = namedTargets(step);
        var all = named === null ? null : S.kernel.hostRead.cached('quests.workyards|' + step.item, function () {
            return S.core.effectbuffs.targets(step.item, { workyards: true });
        });
        if (all === null) return null;
        return all.filter(function (to) {
            return named.length === 0 || named.indexOf(to.name.toLowerCase()) >= 0;
        }).map(function (to) {
            return { name: to.name, grid: to.grid, rank: rankOf(to.name) };
        }).sort(function (a, b) { return a.rank - b.rank || a.grid - b.grid; });
    }

    // The buildings the item of a step may go to, in the order to use them, or the
    // deposits that take its refills, as the game lists them; null when unreadable. Read once per pass,
    // as both the plan and every row ask.
    function targetsOf(step) {
        var resource = S.modules.quests.refillOf(step);
        if (resource !== false) {
            return S.kernel.hostRead.cached('quests.refills|' + resource, function () {
                return S.core.deposits.refill.targets(resource);
            });
        }
        if (!isPlainBuff(step.item)) {
            return S.kernel.hostRead.cached('quests.targets|' + step.item, function () {
                return S.core.effectbuffs.targets(step.item);
            });
        }
        return S.kernel.hostRead.cached(plainKey('quests.targets', step), function () { return plainTargets(step); });
    }

    function plainKey(what, step) {
        return what + '|' + step.item + '|' + (step.end || step.trigger).target;
    }

    // Whether any building of a step for an ordinary buff could take one now. The
    // look ends at the first free one, so it walks all of them only when none is.
    function hasFreeTarget(step) {
        return S.kernel.hostRead.cached(plainKey('quests.free', step), function () {
            var to = targetsOf(step) || [];
            for (var i = 0; i < to.length; i++) {
                if (S.core.buildings.buffBlock(S.core.buildings.byGrid(to[i].grid)) === null) return true;
            }
            return false;
        });
    }

    // plain: the step asks for an ordinary buff or for refills. For those the target is
    // asked for without stock too, as they would be made for it.
    function canApply(step, s, settings, plain) {
        if (settings.apply !== true) return REASON.ApplyOff;
        if (!plain) {
            var type = S.core.buffs.buffTypeOf(step.item);
            if (type === null) return REASON.ItemUnreadable;
            if (type !== S.core.buffs.INSTANT_BUFF_TYPE) return S.modules.quests.REASON.NotSupported;
        }
        if (isStuck(s, step)) return REASON.NotCounted;
        // Everything was used; only the game's count is missing.
        if (step.left !== null && step.left <= uncounted(s, step)) return true;
        var n = starOf(step);
        if (n === null) return REASON.StockUnreadable;
        if (n <= 0 && settings.produce !== true) return REASON.MakeOff;
        if (n <= 0 && !plain) return true;
        var to = targetsOf(step);
        var refills = S.modules.quests.refillOf(step) !== false;
        if (to === null) return refills ? REASON.DepositUnreadable : REASON.TargetUnreadable;
        if (to.length > 0) return true;
        return refills ? REASON.NoDeposit : REASON.NoTarget;
    }

    // Whether the item of a step is the quest's own, null when unreadable. A step that
    // may ask for an ordinary buff steward makes, but whose page is unread, is not
    // known to ask for an item of the player.
    function isOwnItem(step, entry) {
        var own = S.core.production.isQuestItem(step.item, entry.quest);
        return own === false && S.modules.quests.isBuffToMake(step) === null ? null : own;
    }

    function canItem(step, s, entry) {
        // First, as the item every refill step names has a definition of its own.
        var resource = S.modules.quests.refillOf(step);
        if (resource === null) return REASON.ItemUnreadable;
        if (resource === '') return S.modules.quests.REASON.NotSupported;
        if (resource !== false) return canApply(step, s, S.modules.quests.readSettings(), true);
        if (S.modules.quests.isBuffToMake(step)) {
            return S.modules.quests.readSettings().produce === true ? true : REASON.MakeOff;
        }
        var own = isOwnItem(step, entry);
        if (own === null) return REASON.ItemUnreadable;
        var settings = S.modules.quests.readSettings();
        if (own === false) {
            // Made or had by the player.
            if (step.kind !== S.QuestStep.BuffApplied) return true;
            // A name without a definition reads as no type.
            return isPlainBuff(step.item) ? canApply(step, s, settings, true) : S.modules.quests.REASON.NotSupported;
        }
        if (step.kind === S.QuestStep.BuffApplied) return canApply(step, s, settings, false);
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

    // The maker of a unit or of a quest's own item: the queue the core picks.
    function ownMaker(item) {
        return { type: S.core.production.queueIdFor(item), order: item, rare: false };
    }

    // How many of a maker's item are queued, null when unreadable or without a queue.
    function queuedOf(maker) {
        return maker.type === null ? null : S.core.production.queuedItemsIn(maker.type, maker.order);
    }

    // Whether what a record waits for was missed for its whole time. The time runs
    // from the first look that misses it, and only while looks follow each other.
    // rec is { since, last }, the first and the latest such look, null before one.
    function overdue(rec) { return missedFor(rec, ORDER_SEEN_MS); }

    // The same for a time of the caller.
    function missedFor(rec, ms) {
        var now = S.kernel.now();
        if (rec.since === null || now - rec.last > lookGapMs()) rec.since = now;
        rec.last = now;
        return now - rec.since >= ms;
    }

    // Works out what is on its way. A note ends when its items arrived and none
    // is queued any more, not before: while the entry is still queued nothing is
    // on its way yet, but the gap after it is still to come.
    // The time until an order is given up runs from the first look that misses
    // it, and only while looks follow each other: away from the home island, or
    // while autoTSO holds the module, nobody sees when the entry leaves its queue,
    // so after a long pause the item may have left it just now.
    function settleOrders() {
        for (var item in orders) {
            if (!has(orders, item)) continue;
            var o = orders[item];
            var queued = queuedOf(o.maker);
            var star = stockOf(item, o.unit);
            o.way = S.core.production.onTheWay(o, queued, star);
            if (o.way === null) continue;
            if (queued > 0) {
                o.since = o.last = null;
                continue;
            }
            if (o.way === 0 || overdue(o)) delete orders[item];
        }
    }

    // Notes an item that is queued without a note, as nothing else would tell that
    // it is on its way once it leaves the queue. What cannot be read now is noted
    // by a later look.
    function noteQueued(item, maker, unit, queued, star) {
        if (has(orders, item) || !(queued > 0) || star === null) return;
        orders[item] = {
            unit: unit, maker: maker, count: 0, queued: queued, stock: star, way: 0, since: null, last: null
        };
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
    // the numbers is unreadable. A rare maker is told of a batch that was given up,
    // so that it makes no more of what the step does not count.
    function uncountedWay(look, item, maker, kind, left, queued, way, next) {
        var key = look.entry.id + '|' + item + (kind === null ? '' : '|' + kind);
        next.counted[key] = true;
        if (!finite(left) || !finite(queued) || !finite(way)) return null;
        var now = S.kernel.now();
        var was = has(unseen, key) ? unseen[key] : null;
        // More left than before is a new round of the quest.
        if (was !== null && left > was.left) was = null;
        var at = queued > 0 || was === null || now - was.last > lookGapMs() ? now : was.at;
        var owed = queued + way;
        var still = was === null ? 0 : was.owed - (was.left - left);
        if (now - at < ORDER_SEEN_MS) owed = Math.max(owed, still);
        else if (maker.rare && still > owed) S.modules.quests.rare.lose(item, 'made, but not counted by the step');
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

    // Whether steward may order the item of a maker: true or false, null when
    // unreadable. An item that costs gems counts as one the game does not offer. The game lists a
    // quest item as produceable only while its quest runs, and without that it has
    // no queue. A unit has the queue its definition names, but the list of that
    // queue must hold it: some are trained in another building. What a rare maker
    // makes is not on the list of produceable buffs, only on that of its queue.
    function canOrder(maker, unit) {
        var P = S.core.production;
        var listed = unit || maker.rare ? true : P.isProduceable(maker.order);
        if (listed !== true) return listed;
        var can = P.isProducible(maker.type, maker.order);
        if (can !== true) return can;
        var costs = P.costs(maker.order, maker.type);
        if (costs === null) return null;
        for (var i = 0; i < costs.length; i++) {
            if (costs[i].name === S.core.resources.GEMS) return false;
        }
        return true;
    }

    function work(state, detail) {
        return { state: state, detail: detail === undefined ? null : detail };
    }

    // Leaves alone what stands for an item that could not be judged in this pass: its
    // need in the ledger, and its uncounted note, whose time must not run on.
    function keepAll(look, item, next) {
        var key = look.entry.id + '|' + item;
        next.keep[key] = true;
        next.counted[key] = true;
    }

    // What is queued of an item and on its way: { queued, way }, each null when
    // unreadable.
    function supplyOf(look, item, maker, unit, star) {
        if (maker.rare) return S.modules.quests.rare.look(look.entry, item, maker);
        var queued = queuedOf(maker);
        noteQueued(item, maker, unit, queued, star);
        return { queued: queued, way: onWay(item) };
    }

    // The need for what the steps in items still miss of a quest item. Answers as
    // declare does.
    function want(look, item, items, star, next) {
        var maker = ownMaker(item);
        var there = supplyOf(look, item, maker, false, star);
        var n = needs(needRows(items, item, S.core.buffs.INSTANT_BUFF_TYPE), star, there.way);
        return declare(look, { item: item, maker: maker, unit: false, items: items, star: star }, n, there.queued, there.way, next);
    }

    // The same for an ordinary buff or a refill item. The steps to make it wait for the game's count,
    // the steps to use it only for the star menu, so what is on its way is not the
    // same for both. One new buff serves a step of each sort.
    function wantBuff(look, item, items, star, next) {
        var rows = needRows(items, item, S.core.buffs.PRODUCTION_BUFF_TYPE);
        var need = needs(rows, star, 0);
        var maker = S.modules.quests.makerOf(item);
        if (need === null || (need > 0 && maker === null)) {
            keepAll(look, item, next);
            return null;
        }
        if (!maker) return work(need > 0 ? S.QuestWork.NotOrderable : S.QuestWork.Waiting);

        var made = rows.filter(function (r) { return r.kind === S.QuestStep.BuffProduced; });
        var rest = rows.filter(function (r) { return r.kind !== S.QuestStep.BuffProduced; });
        var there = supplyOf(look, item, maker, false, star);
        var way = there.way;
        var makeWay = made.length === 0 ? way :
            uncountedWay(look, item, maker, null, needs(made, star, 0), there.queued, way, next);
        var toMake = needs(made, star, makeWay);
        var toUse = needs(rest, star, way);
        return declare(look, { item: item, maker: maker, unit: false, items: items, star: star },
            toMake === null || toUse === null ? null : Math.max(toMake, toUse), there.queued, Math.max(way, makeWay), next);
    }

    // Declares the need for n of the item in ask ({ item, maker, unit, items, star }), n
    // with what is queued, to be priced by priceNeeds. Answers the steps' note
    // when nothing was declared, null when that is because something was
    // unreadable; what stands in the ledger is then kept through next.
    function declare(look, ask, n, queued, way, next) {
        var P = S.core.production;
        var item = ask.item;
        var maker = ask.maker;
        var key = look.entry.id + '|' + item;
        if (n === null) {
            next.keep[key] = true;
            return null;
        }
        if (n === 0) return work(queued > 0 || way > 0 ? S.QuestWork.Ordered : S.QuestWork.Waiting);
        if (maker.rare) {
            // One order at a time, so the player's own orders there get their turn.
            if (queued > 0 || way > 0) return work(S.QuestWork.Ordered);
            n = S.modules.quests.rare.batch(item, maker, n);
            if (n === null) {
                next.keep[key] = true;
                return null;
            }
            if (n === 0) return work(S.QuestWork.NotOrderable);
        }
        var can = canOrder(maker, ask.unit);
        if (can === null) {
            next.keep[key] = true;
            return null;
        }
        if (can === false) return work(queued > 0 ? S.QuestWork.Ordered : S.QuestWork.NotOrderable);

        var type = maker.type;
        var label = 'Quest: ' + S.modules.quests.nameOf(look.entry);
        P.demand.put(OWNER, key, {
            label: label, type: type, item: maker.order, items: n,
            basis: S.DemandBasis.Queue, priority: S.ProductionPriority.Quest
        });
        next.needs[key] = { id: look.entry.id, type: type };
        next.asked[key] = {
            entry: look.entry, item: item, maker: maker, unit: ask.unit, type: type, label: label,
            items: ask.items, star: ask.star
        };
        return null;
    }

    // The note of a declared need from its planner row, null when something was
    // unreadable. Holds the need's type while the order could be paid; a type that
    // is neither held nor kept in next is released. The type of a rare maker is never
    // held: its runs are long, and the player's orders there must go on.
    function judge(ask, r, next) {
        var D = S.DemandStatus;
        if (r.status === D.Order || r.status === D.Covered) {
            if (!ask.maker.rare) next.holds[ask.type] = ask.label;
            return work(r.status === D.Covered ? S.QuestWork.Ordered : S.QuestWork.WaitQueue);
        }
        if (r.status === D.NotOrderable) return work(S.QuestWork.NotOrderable);
        if (r.status === D.Short && r.shortfall.have !== null) return work(S.QuestWork.Short, r.shortfall.name);
        if (!ask.maker.rare) next.keepTypes[ask.type] = true;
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
        var opts = { actFor: OWNER, isHeld: heldFrom };
        if (S.modules.quests.rare) opts.read = { profile: S.modules.quests.rare.profile };
        var got = P.plan(P.demand.list(), opts);
        for (i = 0; i < got.rows.length; i++) {
            var r = got.rows[i];
            if (r.owner !== OWNER || !has(next.asked, r.key)) continue;
            var ask = next.asked[r.key];
            noteItems(ask.items, ask.star, judge(ask, r, next));
        }
        for (i = 0; i < got.orders.length; i++) {
            var o = got.orders[i];
            if (!has(next.asked, o.key)) continue;
            var from = next.asked[o.key];
            due.push({ entry: from.entry, item: from.item, maker: from.maker, unit: from.unit, runs: o.runs });
        }
    }

    // Whether a step to have something names what step uses, or may do so.
    function isSameItem(have, step) {
        var resource = S.modules.quests.refillOf(step);
        if (resource === false) return have.item === step.item;
        var named = S.modules.quests.refillName(have);
        if (named === false) named = S.core.deposits.refill.resourceOf(have.item);
        return named === null || named === resource;
    }

    // True while the quest still asks to have what the step uses, or may do so.
    function asksToHave(s, step) {
        for (var i = 0; i < s.steps.length; i++) {
            var st = s.steps[i];
            if (st.kind === S.QuestStep.BuffOwned && st.open !== false && isSameItem(st, step)) return true;
        }
        return false;
    }

    // The steps' left for needs(), less what was used and not counted yet: those
    // items are gone from the star menu already. A step to use an item of another
    // buff type than usedType is not worked on, so it asks for nothing. A step to use
    // refills always counts, as item is only what was picked to be made for it, but what
    // an odd look says of it is unknown: runs made for it could not be taken back.
    function needRows(items, item, usedType) {
        var out = [];
        for (var i = 0; i < items.length; i++) {
            var step = items[i].step;
            var left = step.left;
            if (step.kind === S.QuestStep.BuffApplied) {
                var isRefill = !!S.modules.quests.refillOf(step);
                var type = isRefill ? usedType : S.core.buffs.buffTypeOf(item);
                if (type !== null && type !== usedType) continue;
                if (type === null || (isRefill && isOddLook(items[i].s, step))) left = null;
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
            if (S.modules.quests.refillOf(step) && refillRefusal(it.s, step) !== null) return work(S.QuestWork.Counting);
            if (star > 0 && !asksToHave(it.s, step)) {
                // Buffs run out by themselves, so a full island is only a wait.
                return work(isPlainBuff(step.item) && !hasFreeTarget(step) ? S.QuestWork.Waiting : S.QuestWork.ToApply);
            }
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
            keepAll(look, item, next);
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

    // The steps of one chain that ask to make or to use the same ordinary buff or
    // refill. For a step to make it, what the star menu holds never stands in for a new one.
    function syncBuff(look, item, items, produce, next) {
        var star = starStock(item);
        noteItems(items, star, produce ? wantBuff(look, item, items, star, next) : null);
    }

    // Whether a step that uses an ordinary buff or refills asks for more: false when
    // steward may not use it or there is no target for it, null when its targets
    // could not be read. For refills the game does not count, no more are made.
    function wantsBuff(it) {
        var why = it.row.blocked;
        if (why === REASON.NotCounted && S.modules.quests.refillOf(it.step) !== false) return false;
        if (why === REASON.ApplyOff || why === REASON.NoTarget || why === REASON.NoDeposit) return false;
        return why === REASON.TargetUnreadable || why === REASON.DepositUnreadable ? null : true;
    }

    // ---- Which refill to make --------------------------------------------------

    // Remembers the refill item for a deposit.
    function choose(resource, item) {
        if (has(chosen, resource) && chosen[resource] === item) return item;
        chosen[resource] = item;
        var others = (S.core.deposits.refill.items(resource) || []).filter(function (name) { return name !== item; });
        S.kernel.log(OWNER, 'refills for ' + resource + ' deposits are made as ' + item +
            (others.length ? ', not as ' + others.join(', ') : ''));
        return item;
    }

    // The best refill item the game offers now for a deposit: the Provision House
    // first, then the smallest run, so little is left over. false without any, null
    // when that is not known.
    function bestRefill(resource) {
        var names = S.core.deposits.refill.items(resource);
        var unknown = names === null;
        var found = [];
        for (var i = 0; names !== null && i < names.length; i++) {
            var maker = S.modules.quests.makerOf(names[i]);
            var can = maker ? canOrder(maker, false) : maker;
            if (can === null) unknown = true;
            if (can !== true) continue;
            var per = S.core.production.yieldIn(maker.type, maker.order);
            found.push({ item: names[i], late: maker.rare ? 1 : 0, per: finite(per) ? per : Number.MAX_VALUE });
        }
        if (found.length === 0) return unknown ? null : false;
        found.sort(function (a, b) { return a.late - b.late || a.per - b.per || (a.item < b.item ? -1 : 1); });
        return choose(resource, found[0].item);
    }

    // The refill item to make for the steps that use one on this deposit, false when
    // there is none, null when that is not known. An order that is out keeps its item,
    // as another item would be ordered on top of it. buffs: the groups of the chain by
    // item; one that a step asks to make anyway comes next.
    function refillItem(resource, buffs) {
        var rare = S.modules.quests.rare;
        var was = has(chosen, resource) ? chosen[resource] : null;
        if (was !== null && (has(orders, was) || (rare && rare.isOut(was)) || has(buffs, was))) return was;
        for (var item in buffs) {
            if (has(buffs, item) && S.core.deposits.refill.resourceOf(item) === resource) return choose(resource, item);
        }
        return was !== null && S.modules.quests.makerOf(was) !== false ? was : bestRefill(resource);
    }

    // Leaves alone what stands for the refills of a deposit, or of any when it is null.
    function keepRefills(look, resource, next) {
        for (var name in chosen) {
            if (has(chosen, name) && (resource === null || name === resource)) keepAll(look, chosen[name], next);
        }
    }

    // Puts the steps that use refills on this deposit into the group of the item to
    // make for them. Without one they get their notes here.
    function joinRefill(look, resource, items, buffs, produce, next) {
        var item = produce ? refillItem(resource, buffs) : null;
        if (item) {
            buffs[item] = (has(buffs, item) ? buffs[item] : []).concat(items);
            return;
        }
        if (produce && item === null) keepRefills(look, resource, next);
        noteItems(items, refillStock(resource), item === false ? work(S.QuestWork.NotOrderable) : null);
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
        var maker = ownMaker(item);
        var there = supplyOf(look, item, maker, true, total);
        var queued = there.queued;
        var way = there.way;
        var haveWay = uncountedWay(look, item, maker, S.QuestStep.UnitOwned, asked.have, queued, way, next);
        var makeWay = uncountedWay(look, item, maker, S.QuestStep.UnitProduced, asked.make, queued, way, next);
        var n = haveWay === null || makeWay === null || unpaid === null ? null :
            Math.max(0, asked.have - haveWay, asked.make - makeWay, unpaid - way);
        noteItems(open, null, declare(look, { item: item, maker: maker, unit: true, items: open, star: total }, n, queued,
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

    // Where a step that names an item belongs: ORDINARY with the steps that make or use
    // the same ordinary buff, REFILL with those that use refills on the same deposit,
    // OWN with all others, null when it asks for nothing. What stands for a step that
    // could not be judged is kept.
    function groupOf(look, it, next) {
        var step = it.step;
        if (S.modules.quests.isBuffToMake(step)) return ORDINARY;
        var resource = S.modules.quests.refillOf(step);
        if (resource !== false) {
            var more = resource === '' ? false : (resource === null ? null : wantsBuff(it));
            if (more === null) keepRefills(look, resource, next);
            return more ? REFILL : null;
        }
        if (step.kind !== S.QuestStep.BuffApplied || isOwnItem(step, look.entry) !== false) return OWN;
        if (S.core.buffs.buffTypeOf(step.item) === null) keepAll(look, step.item, next);
        if (!isPlainBuff(step.item)) return OWN;
        var asks = wantsBuff(it);
        if (asks === null) keepAll(look, step.item, next);
        return asks ? ORDINARY : null;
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
        var refills = {};
        var units = {};
        for (var i = 0; i < look.items.length; i++) {
            var it = look.items[i];
            var step = it.step;
            if (has(ITEMS, step.kind)) {
                if (step.kind === S.QuestStep.BuffApplied) settleApplied(it.s, step);
                if (typeof step.item !== 'string') continue;
                var group = groupOf(look, it, next);
                if (group === null) continue;
                var into = group === REFILL ? refills : (group === ORDINARY ? buffs : byItem);
                var name = group === REFILL ? S.modules.quests.refillOf(step) : step.item;
                if (!has(into, name)) into[name] = [];
                into[name].push(it);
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
        for (var resource in refills) {
            if (has(refills, resource)) joinRefill(look, resource, refills[resource], buffs, produce, next);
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
        if (S.modules.quests.status().hold || !S.core.zone.isHome()) return {};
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
        restoreRefills();
        var i;
        for (i = 0; i < looks.length; i++) settleRefills(looks[i]);
        for (i = 0; i < looks.length; i++) {
            if (looks[i].gone === true) drop(looks[i].entry.id, true);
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
    // note back, called only when nothing went out, or null when nothing may go out.
    // A throw leaves the note.
    function noted(def, note) {
        var send = def.send;
        def.send = function (base) {
            var undo = note();
            if (undo === null) return S.core.actions.NOT_SENT;
            var sent = send(base);
            if (sent === S.core.actions.NOT_SENT) undo();
            return sent;
        };
        return def;
    }

    // Why this many must not be used on this step any more, asked right before the
    // send, or null.
    function applyRefusal(s, step, units) {
        var live = S.core.quests.state(s.name);
        if (live.present === false) return S.core.quests.NOT_FOUND;
        // Without its mode a quest reads as not running, which would not be known.
        if (live.present === null || live.problem !== null || live.mode === null) return S.core.quests.UNREADABLE;
        if (live.key !== s.key || live.running !== true) return 'quest not running';
        for (var i = 0; i < live.steps.length; i++) {
            var now = live.steps[i];
            if (now.idx !== step.idx) continue;
            if (now.open === null || (now.open === true && now.left === null)) return S.core.quests.UNREADABLE;
            if (now.open !== true || now.left - uncounted(live, now) < units) return 'step needs no more';
            return S.modules.quests.refillOf(now) === false ? null : refillRefusal(live, now);
        }
        return 'quest step missing';
    }

    // The core def for one use, with the step asked again before the send and the use
    // noted. units: how much of the step it is, 1 but for a refill. check, when given,
    // is one more refusal or null.
    function applyDef(core, look, s, step, units, check) {
        var refill = S.modules.quests.refillOf(step) === false ? null :
            { quest: s.name, key: s.key, idx: step.idx, since: null, last: null };
        var def = guard(core, function () {
            return applyRefusal(s, step, units) || (check ? check() : null);
        });
        return noted(def, function () {
            var key = stepKey(s, step);
            var was = has(applied, key) ? applied[key] : null;
            var open = uncounted(s, step);
            // While earlier items still wait to be counted their time runs on, so
            // a step that counts nothing blocks however many it asks for.
            var note = {
                id: look.entry.id, sent: open + units, delta: countOf(step) || 0,
                at: open > 0 ? was.at : S.kernel.now(), refill: refill
            };
            if (refill) return noteRefill(key, note);
            applied[key] = note;
            return function () {
                if (was) applied[key] = was;
                else delete applied[key];
            };
        });
    }

    // The first of these targets that can be used now and the retry key for it, { to,
    // key }, or null. The key has the grid in it, so a target that refused is passed
    // over and the step goes on. verdictOf(grid, taken) asks the engine, whose Ok
    // claims the grid.
    function firstFree(look, it, targets, tools, verdictOf) {
        var taken = S.core.buffing.foreignClaims();
        for (var i = 0; i < targets.length; i++) {
            var key = stepKey(it.s, it.step) + '|' + targets[i].grid;
            // Asked first, because of that claim.
            if (tools.parked(look.entry, APPLY, key)) continue;
            var verdict = verdictOf(targets[i].grid, taken);
            if (verdict === S.BuffVerdict.Stop) return null;
            if (verdict === S.BuffVerdict.Ok) return { to: targets[i], key: key };
        }
        return null;
    }

    // Puts an ordinary buff on the first building that can take one now.
    function tryBuff(look, it, tools) {
        var step = it.step;
        if (!hasFreeTarget(step)) return false;
        var free = firstFree(look, it, targetsOf(step), tools, function (grid, taken) {
            return buffEngine.eligible(S.core.buildings.byGrid(grid), taken, grid);
        });
        if (free === null) return false;
        var to = free.to;
        // Only workyards are targets.
        var core = S.core.buffs.building(step.item, to.grid, to.name, true);
        var def = applyDef(core, look, it.s, step, 1, function () {
            return buffEngine.claim(to.grid) ? null : CLAIMED;
        });
        return tools.run(look.entry, APPLY, free.key, def, it.s.name, buffEngine.judge(to.grid, to.name, step.item));
    }

    // Puts all refill units the step still needs on the first deposit that can take some.
    function tryRefill(look, it, resource, tools) {
        var R = S.core.deposits.refill;
        var step = it.step;
        var stack = refillRefusal(it.s, step) === null ? R.stack(resource) : null;
        if (stack === null) return false;
        var units = Math.min(step.left, stack.largest);
        var free = firstFree(look, it, R.ranked(resource) || [], tools, function (grid, taken) {
            return refillEngine.eligibleAt(grid, taken, null);
        });
        if (free === null) return false;
        var grid = free.to.grid;
        var def = applyDef(R.apply(resource, grid, units), look, it.s, step, units, function () {
            return refillEngine.claim(grid) ? null : CLAIMED;
        });
        var deposit = S.core.locale.resNamed(resource) + ' deposit';
        return tools.run(look.entry, APPLY, free.key, def, it.s.name, refillEngine.judge(grid, resource, step.item, {
            target: deposit, buff: 'refill of ' + units + ' units',
            done: 'refilled the ' + deposit + ' on grid ' + grid + ' with ' + units + ' units'
        }));
    }

    function tryApply(look, tools) {
        for (var i = 0; i < look.items.length; i++) {
            var it = look.items[i];
            var step = it.step;
            if (step.kind !== S.QuestStep.BuffApplied || it.row.blocked !== null) continue;
            if (step.left === null || step.left <= uncounted(it.s, step)) continue;
            if (!(starOf(step) > 0) || asksToHave(it.s, step)) continue;
            var resource = S.modules.quests.refillOf(step);
            if (resource !== false) {
                if (tryRefill(look, it, resource, tools)) return true;
                continue;
            }
            if (isPlainBuff(step.item)) {
                if (tryBuff(look, it, tools)) return true;
                continue;
            }
            var key = stepKey(it.s, step);
            var to = targetsOf(step);
            if (!to || !to.length || tools.parked(look.entry, APPLY, key)) continue;
            var core = S.core.effectbuffs.apply(step.item, to[0].grid, to[0].name);
            if (tools.run(look.entry, APPLY, key, applyDef(core, look, it.s, step, 1), it.s.name)) return true;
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
        var can = canOrder(need.maker, need.unit);
        if (can === true) return null;
        return can === false ? 'item not orderable' : ITEM_UNREADABLE;
    }

    // An order of a rare maker, which keeps its own note of what is out. The steps
    // that count it are told here, as for every other order.
    function rareOrderDef(need) {
        var made = 0;
        var core = S.modules.quests.rare.orderDef(need.entry, need.item, need.maker, need.runs);
        var def = guard(core, function () {
            var why = orderRefusal(need);
            if (why !== null) return why;
            var per = S.core.production.yieldIn(need.maker.type, need.maker.order);
            if (!finite(per)) return ITEM_UNREADABLE;
            made = need.runs * per;
            return null;
        });
        return noted(def, function () {
            oweOrdered(need.item, made);
            return function () { oweOrdered(need.item, -made); };
        });
    }

    function orderDef(need) {
        if (need.maker.rare) return rareOrderDef(need);
        var P = S.core.production;
        var rec = null;
        var made = 0;
        var def = guard(P.order(need.item, need.runs), function () {
            var why = orderRefusal(need);
            if (why !== null) return why;
            var per = P.yieldIn(need.maker.type, need.maker.order);
            var queued = queuedOf(need.maker);
            var star = stockOf(need.item, need.unit);
            // Not the last look's answer: an item may have left the queue since.
            var way = has(orders, need.item) ? P.onTheWay(orders[need.item], queued, star) : 0;
            // Without these numbers the order could not be told from a missing one.
            if (!finite(per) || !finite(queued) || star === null || way === null) return ITEM_UNREADABLE;
            made = need.runs * per;
            rec = {
                unit: need.unit, maker: need.maker, count: way + made, queued: queued, stock: star,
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

    // True for a note of refill units the game may still count.
    function isFresh(note) {
        return note.refill !== null && note.sent > 0 && S.kernel.now() - note.at < COUNT_MS;
    }

    // Allows another apply, payment and adventure run for the quest with this list
    // id, but no other refill while one may still be counted.
    function forget(id) { drop(id, false); }

    // gone: the quest itself is, so nothing of it is counted any more.
    function drop(id, gone) {
        var key;
        for (key in applied) {
            if (has(applied, key) && applied[key].id === id && (gone || !isFresh(applied[key]))) dropApplied(key);
        }
        for (key in paid) {
            if (has(paid, key) && paid[key] === id) delete paid[key];
        }
        if (S.modules.quests.rare) S.modules.quests.rare.forget(id);
        S.modules.quests.runs.forget(id);
    }

    S.modules.quests.work = {
        REASON:        REASON,
        COUNT_MS:      COUNT_MS,
        ORDER_SEEN_MS: ORDER_SEEN_MS,
        buffEngine:    buffEngine,
        refillEngine:  refillEngine,
        canDo:  canDo,
        sync:   sync,
        plan:   plan,
        forget: forget,
        needs:  needs,
        openSearches: openSearches,
        overdue: overdue
    };

}(Steward));
