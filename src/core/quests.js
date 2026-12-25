/*
 * Quests: listing, reading, paying and claiming.
 *
 * Reads the quest pool of the current zone and builds the defs that read one
 * unread quest, pay for one running quest or claim one finished quest through
 * message 100. Run a def with S.core.actions.attempt(def, onDone); this file
 * decides nothing about which quest to read, pay or claim or when.
 *
 * The pool is read through the quests.pool source of S.kernel.read, memoized
 * per read pass and viewed zone. It is partial when quest entries could not be
 * read (an empty slot, a quest without a key, or an entry that throws), and
 * unreadable when the pool itself cannot be read. list() keeps its contract:
 * the entries that were read (complete or partial), or null for a failed read,
 * so an empty pool ([]) still differs from an unreadable one. A def that
 * verifies by absence must never mistake an unreadable or partial pool for a
 * claimed quest: a partial pool may have lost exactly that quest. This is the
 * failure contract of core/actions.js. Defs read the pool live, so a send is
 * never checked against a planning-time answer.
 *
 * A claim is verified by the server's result callback for the current send
 * (game.createResponder, a ServerState::ResponderSimple), or by the quest key
 * leaving the same zone's pool. A claimed quest stays in the pool for a while,
 * so absence alone often comes too late. A fault, a result for an earlier
 * send, a missing response or "no longer finished" are never success.
 *
 * named() tells whether a quest with one of the given names exists, asking
 * the client's own game.quests.getQuest(name) and the pool. It fails closed:
 * false (no such quest) only when every lookup answered and the pool read is
 * complete; a throw, a partial or unreadable pool, or an unnamed entry the
 * lookup cannot rule out gives null, never false.
 *
 * Pool entries without an isFinished method are not quests and are skipped.
 *
 * Claiming the last quest of an adventure closes the adventure, so claim()
 * refuses it unless the caller passes allowLast.
 *
 * A quest is unread while it waits in mode 2 for the player's "New Quest"
 * click and the client counts it as active (IsActive, or IsQuestActive where
 * IsActive is absent). An unread quest has not started: a main quest's
 * sub-quests do not enter the pool until it is read. read() sends what the
 * client sends when the player opens it: SetQuestMode(3) and message 100 with
 * server-action type 0 and the quest uid. It is verified by the server's
 * result for the current send, or by new quests entering the same zone's
 * pool. Mode 3 is never proof, because the send sets it on the client itself.
 * The last quest can be read: reading starts it, only claiming closes the
 * adventure.
 *
 * clickNames() names the map objects that open quests still wait to have
 * clicked. It applies the client's own pick-up-all filter: the quest is read
 * and started (not waiting in mode 2, since a click for an unstarted quest
 * does not register), not finished and IsQuestActive() holds, the trigger has type 1 and condition 9
 * (click a named map object) and a non-empty name_string, and its entry in
 * mQuestTriggersFinished_vector (by triggerIdx) is missing or has status 0.
 *
 * destroyNames() names the map objects that an open quest counts as destroyed
 * (end condition buildingdestroyed), such as quest pick-ups like buckets, ore
 * or fire wood. It uses the same quest gate as clickNames(). The main quest is
 * skipped, and the trigger status is not read. The caller must narrow the
 * names to host collectibles, because the same action also names buildings
 * that an item destroys. openDestroyNames() is the same list kept only
 * while the condition's trigger is still open. pickupNeeds() gives, per such
 * step of the running quests, how many pick-ups are still to do.
 *
 * itemWant() tells whether a started quest still waits for an item to be
 * applied, placed or destroyed, so a caller never sends an item before its
 * quest is read and started.
 *
 * All three take opts.running for the strict gate a scenario island needs: only a
 * running quest counts, meaning in the pool, not finished, IsQuestActive()
 * and in READ_MODE. Any other mode (unread, or one the client set for other
 * reasons) never counts, because a pick-up or item spent on a quest that does
 * not take it is lost and the scenario may run short. opts.held, when given,
 * collects what waits only because its quest is not running yet.
 * itemWant() also takes opts.buildings, the names of the buildings at the
 * target grid: a type-1 trigger that is not a click trigger and names one of
 * them counts as asking for the item, under the same gate. The strict gate
 * needs an apply-type condition: buffappliedonadventure, onmap or
 * buildingdestroyed naming the item, or the building at the grid. A type-1
 * trigger that names the item itself is skipped there.
 * itemWant() also takes opts.quest, a full quest name the item is bound to:
 * only that quest counts, under opts.running it also needs the client's
 * IsRunning() where present, and when its definition names neither the item
 * nor the grid's building it counts by the binding (opts.unnamed, an array,
 * then gets its name).
 *
 * stepsOf() is the one reader of what a quest asks for: one step per trigger
 * with its kind (S.QuestStep), item, amount and whether it is still open.
 * state() finds a quest by name and adds where it stands. Both answer null for
 * what cannot be read, and a problem text instead of an empty step list, so an
 * unreadable quest never passes for one with nothing to do. A trigger that fits
 * no known shape is Unknown; its kind is never guessed from a name. The status
 * entry's deltaStart is passed on raw as delta. It counts up what was done for
 * applied and produced steps, for completed adventures, for specialist tasks and
 * for buildingdestroyed steps, and only there: on other kinds a completed trigger
 * and an untouched one can show the same value.
 * step.left turns it into how many are still to do. The host's own counts
 * (total, remaining) are no help: for a trigger that points at an end condition
 * remaining is a filler value, and for a payment it is the amount minus the
 * stock. The one exception is a trigger that asks to have units: there remaining
 * is the amount less the units the game counts as owned, below 0 when there are
 * more. Dumps show one and the same owned number behind steps of different
 * amounts, so left takes it. An end condition that asks to have units has no such
 * count, and left compares its amount with the units at home, free or with a
 * general.
 *
 * The game asks to train units with the end condition produceditemlist, which
 * names what to make. Naming one unit and nothing else makes it a UnitProduced
 * step; several names, or anything but a unit, stay ItemsProduced, as which of
 * them to make is the player's choice. A unit the client does not know, or whose
 * definition cannot be read now, is ItemsProduced for that read only: the kind is
 * worked out anew each time. The trigger form (type 7, condition 15) was never
 * seen in the game. It is read like the produce triggers of resources and buffs,
 * which use the same condition. Any other condition of type 7 is Unknown.
 *
 * A specialist task comes in two forms. The end condition counts finished tasks:
 * closed ones in dumps show exactly their amount. The trigger (type 34, condition
 * 29) counts something else, most likely what the tasks brought home: one closed
 * quest asks for 60 and for 100 of the same search and shows 75 and 750. How much
 * one task adds is not known, so tasksLeft() gives 1 there while any is missing.
 *
 * adventureRule() gives what a completed-adventure step accepts. Which of the
 * step's fields carry the filters is known here only; comparing the rule with
 * an adventure's definition is S.core.adventures.counts.
 *
 * A payment in flight is not a finished quest. Paying sets PAY_MODE on the
 * client, and the client's isFinished is true in that mode too, before the
 * server has answered. So state().finished is false while a payment is out
 * (state().paying is true) and null when the mode cannot be read. The pool
 * entries, list(), finished() and claim() keep the client's plain isFinished:
 * the adventure side uses them, and an adventure's last quest that waits in
 * that mode must stay claimable there. Whoever pays must ask state() before it
 * claims.
 *
 * chain() follows a quest's open sub-quest steps to the quests they name. Those
 * are pool entries of their own, which are read, worked and claimed one by one,
 * and each enters the pool only once the step before it is closed. The names
 * come only from the definitions, never from a search of the pool, so a quest
 * nobody asked for is never found this way.
 *
 * payment() says whether the pay steps of a quest can be paid now. One message
 * pays all of them at once, resources and units together, and the game takes
 * the goods even while another step of the quest is still open. So it is ready
 * only when every other step is surely closed and the stock covers every
 * payment. Gems and buff items are never paid. pay() sends it, once: goods are
 * spent, so there is no retry, and neither the server's callback nor the mode
 * the send sets counts as proof.
 *
 * Bundle slot: core, after production.js and before resources.js (core files
 * load in name order). Everything here runs at call time; the top level only
 * assigns S.core.quests and builds the step tables from the kernel's enums.
 */

(function (S) {

    var R = S.kernel.read;

    // The precheck refusal for a pool that could not be read well enough to
    // decide: nothing was sent.
    var UNREADABLE = R.readRefusal('quests unreadable');
    // The precheck refusal for a quest that a complete pool does not hold. The
    // pool was read, so this is no read refusal.
    var NOT_FOUND = 'quest not found';

    // Defs read the pool live: they run from the queue, after the plan that
    // built them, and must see the pool as it is now.
    var LIVE = { live: true };

    // specialType_string of the adventure's final quest contains this marker.
    var LAST_QUEST_MARK = 'lastQuest';

    // Message that carries the read, the claim and the payment of a quest
    // (COMMAND.QUEST_TRIGGER), and the server-action types it carries:
    // SERVER_STACK_QUEST_BUTTON_OK for the read, SERVER_STACK_REWARD_BUTTON_OK
    // for the claim, SERVER_STACK_PAY_FOR_QUEST_FINISH for the payment.
    var TRIGGER_MESSAGE = 100;
    var READ_TYPE = 0;
    var CLAIM_TYPE = 1;
    var PAY_TYPE = 5;

    // Quest modes. The client sets CLAIM_MODE when a claim is sent and
    // READ_MODE (QUEST_MODE_RUNNING) when a read is sent. UNREAD_MODE
    // (QUEST_MODE_START_WINDOW_DESCRIPTION_WAIT_FOR_BUTTON_PRESSED) is a quest
    // that waits for the player's "New Quest" click. PAY_MODE is set when a
    // payment is sent. Old quests stay in the pool deactivated or collected.
    var CLAIM_MODE = 1;
    var UNREAD_MODE = 2;
    var READ_MODE = 3;
    var PAY_MODE = 10;
    var DEACTIVATED_MODE = 11;
    var COLLECTED_MODE = 12;

    var TRIGGER_TIMEOUT_MS = 15000;

    // Trigger type and condition of "click the named map object".
    var CLICK_TRIGGER_TYPE = 1;
    var CLICK_TRIGGER_CONDITION = 9;

    // A plain array copy of a host vector, or null (see hostRead.list).
    function toList(vec) {
        return S.kernel.hostRead.list(vec);
    }

    // The live quest objects of the pool, or null when the game, the pool or
    // the vector is missing or the read throws.
    function readPool() {
        try {
            if (typeof game === 'undefined' || !game || !game.quests) return null;
            var pool = game.quests.GetQuestPool();
            if (!pool) return null;
            return toList(pool.GetQuest_vector());
        } catch (e) {
            S.kernel.warn('quests', 'quest pool read threw:', e);
            return null;
        }
    }

    function keyOf(q) {
        try {
            return S.core.packets.uidKey(q.GetUniqueId());
        } catch (e) { /* the entry is skipped by the caller */ }
        return null;
    }

    // The pool can hold entries that are not quest objects; they have no
    // isFinished and must neither be listed nor claimed. A site that also
    // calls isFinished reads it once through hostRead instead, so a member
    // that vanishes between the test and the call reads as "not a quest".
    function isQuest(q) {
        return !!q && typeof q.isFinished === 'function';
    }

    // The quest's definition: the getter first, the raw field when the getter
    // is absent, throws or returns nothing. source tells which one answered,
    // so a dump can show where a definition came from.
    function definition(q) {
        try {
            var d = S.kernel.hostRead.call(q, 'GetQuestDefinition');
            if (d) return { def: d, source: 'getter' };
        } catch (e) { /* try the field */ }
        try {
            if (q.mQuestDefinition) return { def: q.mQuestDefinition, source: 'field' };
        } catch (e2) { /* none */ }
        return { def: null, source: 'none' };
    }

    // True when the quest definition carries the last-quest marker.
    function isLast(q) {
        try {
            var special = definition(q).def.specialType_string;
            return typeof special === 'string' && special.indexOf(LAST_QUEST_MARK) !== -1;
        } catch (e) {
            return false;
        }
    }

    // The quest's mode (mQuestMode), or null when it is not a number or the
    // read throws.
    function modeOf(q) {
        try {
            var m = q.mQuestMode;
            return typeof m === 'number' ? m : null;
        } catch (e) {
            return null;
        }
    }

    // Whether a quest is finished, from the client's isFinished and the mode:
    // false in PAY_MODE, where isFinished is true before the server has
    // answered the payment, and null when isFinished is true but the mode that
    // would tell the two apart cannot be read.
    function finishedIn(fin, mode) {
        if (fin !== true) return false;
        if (mode === null) return null;
        return mode !== PAY_MODE;
    }

    // True when the client counts the quest as active. IsActive is the
    // client's own gate for the read; IsQuestActive stands in where it is
    // absent. A missing method means the quest does not count.
    function isActive(q) {
        var f = S.kernel.hostRead.fn(q, 'IsActive');
        if (f) return f.call(q) === true;
        f = S.kernel.hostRead.fn(q, 'IsQuestActive');
        if (f) return f.call(q) === true;
        return false;
    }

    // True for a quest the player could open now: it waits for "New Quest"
    // and is active. The adventure's last quest is included on purpose.
    function isUnread(q) {
        return modeOf(q) === UNREAD_MODE && isActive(q);
    }

    // The quests.pool source: [{ key, name, finished, last, unread }] for the
    // quests on this zone. Unreadable when the pool cannot be read; ok for a
    // pool that reads fine, empty or not. An empty slot, a quest whose key
    // reads null and an entry whose read throws are lost and make the pool
    // partial. A truthy entry without isFinished is not a quest: the pool
    // legitimately holds such entries, so it is skipped and not lost, and a
    // pool of only such extras stays ok. The falsy test comes first so the
    // two cases stay apart.
    function readPoolResult(arg, ctx) {
        var zoneId = ctx ? ctx.zoneId : null;
        var qs = readPool();
        if (qs === null) return R.unreadable('quest pool unreadable', zoneId);
        var out = [];
        var lost = 0;
        for (var i = 0; i < qs.length; i++) {
            try {
                var q = qs[i];
                if (!q) {
                    lost++;
                    continue;
                }
                // isFinished is read once: undefined means it is missing,
                // so the entry is not a quest.
                var fin = S.kernel.hostRead.call(q, 'isFinished');
                if (fin === undefined) {
                    S.kernel.debug('quests', 'quest entry ' + i + ' is not a quest, skipped');
                    continue;
                }
                var key = keyOf(q);
                if (key === null) {
                    lost++;
                    continue;
                }
                var name = '';
                try { name = String(q.getQuestName_string()); } catch (e1) { /* leave default */ }
                out.push({
                    key: key, name: name, finished: fin === true,
                    last: isLast(q), unread: isUnread(q)
                });
            } catch (e2) {
                lost++;
                S.kernel.warn('quests', 'quest entry ' + i + ' threw:', e2);
            }
        }
        if (lost > 0) return R.partial(out, lost, lost + ' quest entries unreadable', zoneId);
        return R.ok(out, zoneId);
    }

    R.source('quests.pool', { scope: 'zone', read: readPoolResult });

    function pool(opts) {
        return R.get('quests.pool', undefined, opts);
    }

    // The entry with this key among a pool Result's entries, or null.
    function entryOf(r, key) {
        var all = r.value;
        for (var i = 0; i < all.length; i++) {
            if (all[i].key === key) return all[i];
        }
        return null;
    }

    // The entries of the quests.pool source, complete or partial, so a caller
    // that lists what is there still sees every quest that was read; null
    // when the pool cannot be read, [] for a pool that reads fine and is
    // empty. Inside a read pass this is the pass's one read of the pool.
    function list() {
        var r = pool();
        return R.has(r) ? r.value : null;
    }

    // True when a quest with one of these names exists: the client's own
    // lookup game.quests.getQuest(name) returns it, or the pool holds an entry
    // of that name. False only when every lookup answered nothing and the pool
    // read is complete (ok). Null otherwise: a lookup that throws, a partial or
    // unreadable pool, or (without getQuest) a pool entry whose name could not
    // be read, since that entry may be the one asked for. opts.live reads the
    // pool live, for a def's check.
    function named(names, opts) {
        if (!S.kernel.is.array(names) || names.length === 0) return null;
        var unknown = false;
        // getQuest is read once for all names.
        var gq = typeof game !== 'undefined' && game ? game.quests : null;
        var getQuest = S.kernel.hostRead.fn(gq, 'getQuest');
        var lookup = getQuest !== null;
        if (lookup) {
            for (var i = 0; i < names.length; i++) {
                try {
                    if (getQuest.call(gq, names[i])) return true;
                } catch (e) {
                    unknown = true;
                }
            }
        }
        var r = pool(opts && opts.live ? LIVE : undefined);
        if (R.has(r)) {
            // Presence counts even from a partial pool: the entry was read.
            var all = r.value;
            for (var j = 0; j < all.length; j++) {
                if (names.indexOf(all[j].name) !== -1) return true;
                if (all[j].name === '' && !lookup) unknown = true;
            }
        }
        if (unknown || !R.isOk(r)) return null;
        return false;
    }

    // The finished entries of list(); null when the pool cannot be read.
    function finished() {
        var all = list();
        if (all === null) return null;
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (all[i].finished) out.push(all[i]);
        }
        return out;
    }

    // The unread entries of list(); null when the pool cannot be read.
    function unread() {
        var all = list();
        if (all === null) return null;
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (all[i].unread) out.push(all[i]);
        }
        return out;
    }

    // True while the quest is open and the client counts it as active. A
    // missing method means the quest does not count; a missing isFinished
    // means it is no quest.
    function isOpenActive(q) {
        var fin = S.kernel.hostRead.call(q, 'isFinished');
        if (fin === undefined || fin === true) return false;
        return S.kernel.hostRead.call(q, 'IsQuestActive') === true;
    }

    // The strict gate: the quest is open, the client counts it as active and
    // it runs in READ_MODE. The one definition questNames and itemWant use
    // under opts.running.
    function isRunning(q) {
        return modeOf(q) === READ_MODE && isOpenActive(q);
    }

    // The strict gate for a quest an item is bound to. A binding spends the
    // item only on that one quest, so the gate also needs the client's own
    // running flag (IsRunning()) where the client has one.
    function boundRunning(q) {
        return isRunning(q) && S.kernel.hostRead.call(q, 'IsRunning', null, true) === true;
    }

    // The quest's name, or '' when the read throws.
    function nameOf(q) {
        try {
            return String(q.getQuestName_string());
        } catch (e) {
            return '';
        }
    }

    function hasOwn(obj, key) { return S.kernel.is.has(obj, key); }

    // True when the trigger asks for a click on a named map object.
    function isClickTrigger(t) {
        return !!t && t.type === CLICK_TRIGGER_TYPE && t.condition === CLICK_TRIGGER_CONDITION &&
            typeof t.name_string === 'string' && t.name_string.length > 0;
    }

    // True while the trigger's status entry is missing or still open. Any
    // other status means the client already counts the trigger as done.
    function isTriggerOpen(statuses, t) {
        if (!statuses) return true;
        var st = statuses[t.triggerIdx];
        if (st === undefined || st === null) return true;
        return st.status === 0;
    }

    // The walker behind clickNames and destroyNames, so both apply one quest
    // gate. namesOf(q) gives the map object names one quest still waits for;
    // it runs only for a quest past the gate (or, under opts.running, one
    // that is held) and may throw, which skips that quest as list() does.
    // { name: true } for the quests that count; null when the pool cannot be
    // read. With opts.running only running quests count, and opts.held (an
    // object), when given, gets name -> { quest, mode } for each object that
    // only a quest not running yet waits for.
    function questNames(opts, namesOf) {
        opts = opts || {};
        var strict = opts.running === true;
        var qs = readPool();
        if (qs === null) return null;
        var out = {};
        var held = {};
        for (var i = 0; i < qs.length; i++) {
            try {
                var q = qs[i];
                var fin = S.kernel.hostRead.call(q, 'isFinished');
                if (fin === undefined || fin === true) continue;
                var counts = strict ? isRunning(q) : (modeOf(q) !== UNREAD_MODE && isOpenActive(q));
                if (!counts && !strict) continue;
                var names = namesOf(q);
                for (var k = 0; k < names.length; k++) {
                    var n = names[k];
                    if (counts) out[n] = true;
                    else if (!hasOwn(held, n)) held[n] = { quest: nameOf(q), mode: modeOf(q) };
                }
            } catch (e) {
                S.kernel.warn('quests', 'quest entry ' + i + ' threw:', e);
            }
        }
        // An object that a running quest also wants is listed, not held.
        if (opts.held) {
            for (var name in held) {
                if (hasOwn(held, name) && !hasOwn(out, name)) opts.held[name] = held[name];
            }
        }
        return out;
    }

    // The name_string of each click trigger of the quest that is still open.
    function clickTargetsOf(q) {
        var def = definition(q).def;
        var triggers = def ? toList(def.questTriggers_vector) : null;
        if (!triggers) return [];
        var statuses = toList(q.mQuestTriggersFinished_vector);
        var out = [];
        for (var k = 0; k < triggers.length; k++) {
            var t = triggers[k];
            if (isClickTrigger(t) && isTriggerOpen(statuses, t)) out.push(t.name_string);
        }
        return out;
    }

    // { name: true } for every map object an open, active, started quest
    // still waits to have clicked; null when the pool cannot be read. A quest
    // whose read throws is skipped, as list() does. opts.running and
    // opts.held work as described at questNames.
    function clickNames(opts) {
        return questNames(opts, clickTargetsOf);
    }

    // End-condition action of a quest that counts a map object as destroyed.
    var DESTROY_ACTION = 'buildingdestroyed';

    // The end-condition actions that name an item to apply, place or destroy.
    var ITEM_ACTIONS = ['buffappliedonadventure', 'onmap', DESTROY_ACTION];

    // The main quest repeats the conditions of its sub-quests, so counting it
    // would report an item as wanted before any sub-quest is started.
    var MAIN_QUEST_MARK = 'Main';

    function isMainQuest(q) {
        return nameOf(q).indexOf(MAIN_QUEST_MARK) !== -1;
    }

    // The item_string of each buildingdestroyed end condition of the quest.
    // The main quest is skipped because it repeats its sub-quests' conditions
    // and would list an object before its sub-quest runs. Without openOnly the
    // trigger status is not read, since a picked-up object leaves the map and
    // an empty map is the done signal. With openOnly a condition whose trigger
    // the client counts as done is dropped, so a caller can tell a pick-up
    // still awaited from a done one (a missing status counts as open).
    function destroyTargetsOf(q, openOnly) {
        if (isMainQuest(q)) return [];
        var def = definition(q).def;
        var ends = def ? toList(def.endConditions_vector) : null;
        if (!ends) return [];
        var statuses = openOnly === true ? toList(q.mQuestTriggersFinished_vector) : null;
        var out = [];
        for (var k = 0; k < ends.length; k++) {
            var en = ends[k];
            if (en && openOnly === true && !isTriggerOpen(statuses, en)) continue;
            if (en && en.action_string === DESTROY_ACTION &&
                typeof en.item_string === 'string' && en.item_string.length > 0) out.push(en.item_string);
        }
        return out;
    }

    // { name: true } for every map object an open, active, started quest
    // counts as destroyed; null when the pool cannot be read. The names are
    // not narrowed to pick-ups: the caller keeps only host collectibles.
    // opts.running and opts.held work as described at questNames.
    function destroyNames(opts) {
        return questNames(opts, destroyTargetsOf);
    }

    // { name: true } for the buildingdestroyed items whose trigger is still
    // open, with the same gate and opts.running / opts.held as destroyNames;
    // null when the pool cannot be read.
    function openDestroyNames(opts) {
        return questNames(opts, function (q) { return destroyTargetsOf(q, true); });
    }

    // One row { name, key, left } per buildingdestroyed step of a running
    // quest, a closed step included with left 0. key tells the step apart and
    // is null, as left is, when the quest's id is unreadable; left is also null
    // when the step's count is. null when the pool cannot be read. The client
    // counts a pick-up only some time after the object is gone, so the caller
    // must subtract what it has already sent.
    function pickupNeeds() {
        var out = [];
        var read = questNames({ running: true }, function (q) {
            // questNames also passes the quests it holds as not running.
            if (!isRunning(q) || isMainQuest(q)) return [];
            var key = keyOf(q);
            var steps = stepsOf(q).steps;
            for (var i = 0; i < steps.length; i++) {
                var s = steps[i];
                if (s.kind !== S.QuestStep.BuildingDestroyed || s.item === null) continue;
                out.push({ name: s.item, key: key === null ? null : key + ':' + s.idx, left: key === null ? null : s.left });
            }
            return [];
        });
        return read === null ? null : out;
    }

    function inList(list, value) {
        for (var i = 0; i < list.length; i++) {
            if (list[i] === value) return true;
        }
        return false;
    }

    // The condition of one quest that names one of the wanted items, or null.
    // In order: (1) an end condition with an item action naming the item or a
    // target, (2) a type-1 trigger naming one of them, only under the loose gate:
    // such a trigger may ask to produce the item, not to apply it, and the strict
    // gate must never spend an item on a produce-only quest, (3) an end condition with
    // an item action naming a building standing at the target grid, (4) a type-1
    // trigger that is not a click trigger and names such a building. Rules 3 and 4
    // let a quest ask for the item without naming it. Rule 3 exists because a
    // quest may ask for an item by the object it removes, naming the object's
    // building in an onmap or buildingdestroyed condition (boulders that dynamite
    // clears, say) and never the item.
    function itemCondition(def, names, buildings, strict) {
        var ends = toList(def.endConditions_vector);
        var trig = toList(def.questTriggers_vector);
        var haveBuildings = buildings && buildings.length;
        var i;
        if (ends) {
            for (i = 0; i < ends.length; i++) {
                var en = ends[i];
                if (en && inList(ITEM_ACTIONS, en.action_string) && inList(names, en.item_string)) return en;
            }
        }
        if (trig && strict !== true) {
            for (i = 0; i < trig.length; i++) {
                var t = trig[i];
                if (t && t.type === 1 && inList(names, t.item_string || t.name_string || t.type_string)) return t;
            }
        }
        if (ends && haveBuildings) {
            for (i = 0; i < ends.length; i++) {
                var eb = ends[i];
                if (eb && inList(ITEM_ACTIONS, eb.action_string) &&
                    typeof eb.item_string === 'string' && eb.item_string.length > 0 &&
                    inList(buildings, eb.item_string)) return eb;
            }
        }
        if (trig && haveBuildings) {
            for (i = 0; i < trig.length; i++) {
                var b = trig[i];
                if (b && b.type === CLICK_TRIGGER_TYPE && b.condition !== CLICK_TRIGGER_CONDITION &&
                    typeof b.name_string === 'string' && b.name_string.length > 0 &&
                    inList(buildings, b.name_string)) return b;
            }
        }
        return null;
    }

    // Whether a started quest still waits for the named item (or one of the
    // extra target names): 'open' while a matching condition is unmet, 'done'
    // when every match is met or its quest finished, 'none' when no quest
    // asks for it, null when the pool cannot be read. Unread quests and the
    // main quest do not count. A quest whose read throws is skipped.
    // With opts.running only a running quest can make it 'open'. A quest not
    // running yet whose condition is still unmet makes it 'held', ahead of
    // 'done' because the item is still needed, and opts.held (an array),
    // when given, gets { quest, mode } for each such quest.
    // opts.buildings (an array of names) lists the buildings at the target grid:
    // a non-click type-1 trigger or an item-action end condition naming one of
    // them counts as asking for the item, under the same gate, so a building
    // match can also yield 'done' (its condition closed or its quest finished)
    // where it used to be 'none'.
    // opts.quest (a full quest name) binds the item to that quest: every other
    // quest is skipped, so a missing bound quest gives 'none'. Under
    // opts.running the bound quest also needs the client's IsRunning() where
    // present. A bound quest whose definition names neither the item nor a
    // building at the grid counts by the binding, since some conditions
    // cannot be read: 'open' while it runs (its name goes to opts.unnamed,
    // when that is an array), 'held' while it waits in the pool, 'done' once
    // finished. Any value other than a non-empty string means unbound.
    function itemWant(name, targets, opts) {
        opts = opts || {};
        var strict = opts.running === true;
        var bound = typeof opts.quest === 'string' && opts.quest.length > 0 ? opts.quest : null;
        var qs = readPool();
        if (qs === null) return null;
        var names = [name].concat(targets || []);
        var buildings = [];
        if (Object.prototype.toString.call(opts.buildings) === '[object Array]') {
            for (var b = 0; b < opts.buildings.length; b++) {
                if (typeof opts.buildings[b] === 'string' && opts.buildings[b].length > 0) buildings.push(opts.buildings[b]);
            }
        }
        var seenDone = false;
        var seenHeld = false;
        for (var i = 0; i < qs.length; i++) {
            try {
                var q = qs[i];
                // isFinished is read once; undefined means no quest.
                var finRead = S.kernel.hostRead.call(q, 'isFinished');
                if (finRead === undefined) continue;
                if (!strict && modeOf(q) === UNREAD_MODE) continue;
                var qname = nameOf(q);
                if (qname.indexOf(MAIN_QUEST_MARK) !== -1) continue;
                if (bound !== null && qname !== bound) continue;
                var fin = finRead === true;
                var gate = strict ? (bound !== null ? boundRunning(q) : isRunning(q)) : isOpenActive(q);
                var counts = fin || gate;
                if (!counts && !strict) continue;
                var def = definition(q).def;
                if (!def) continue;
                var cond = itemCondition(def, names, buildings, strict);
                if (!cond) {
                    if (bound === null) continue;
                    // The binding stands in for a condition the definition
                    // does not show.
                    if (fin) {
                        seenDone = true;
                        continue;
                    }
                    if (!counts) {
                        seenHeld = true;
                        if (opts.held) opts.held.push({ quest: qname, mode: modeOf(q) });
                        continue;
                    }
                    if (Object.prototype.toString.call(opts.unnamed) === '[object Array]') opts.unnamed.push(qname);
                    return 'open';
                }
                var unmet = !fin && isTriggerOpen(toList(q.mQuestTriggersFinished_vector), cond);
                if (!counts) {
                    if (!unmet) continue;
                    seenHeld = true;
                    if (opts.held) opts.held.push({ quest: qname, mode: modeOf(q) });
                    continue;
                }
                if (unmet) return 'open';
                seenDone = true;
            } catch (e) {
                S.kernel.warn('quests', 'quest entry ' + i + ' threw:', e);
            }
        }
        if (seenHeld) return 'held';
        return seenDone ? 'done' : 'none';
    }

    // The live host quest with this uid key, or null. Always re-found, never
    // cached, so a def never acts on a quest object that has left the pool.
    function findQuest(key) {
        var qs = readPool();
        if (qs === null) return null;
        for (var i = 0; i < qs.length; i++) {
            if (!isQuest(qs[i])) continue;
            if (keyOf(qs[i]) === key) return qs[i];
        }
        return null;
    }

    // The trigger type that asks for units.
    var OWN_UNITS_TYPE = 7;

    // The older trigger form of a step to refill deposits. Its name is the deposit and its
    // status counts up the units, as for an end condition that asks to use refills.
    var REFILL_TRIGGER_TYPE = 32;

    // What a trigger asks for by its type and condition; a row without a
    // condition fits every condition of the type.
    var TRIGGER_STEPS = [
        { type: CLICK_TRIGGER_TYPE, condition: CLICK_TRIGGER_CONDITION, kind: S.QuestStep.ClickObject },
        { type: CLICK_TRIGGER_TYPE, condition: 3, kind: S.QuestStep.BuildingOwned },
        { type: 2, condition: 3, kind: S.QuestStep.ResourceOwned },
        { type: 2, condition: 14, kind: S.QuestStep.ResourceGathered },
        { type: 2, condition: 15, kind: S.QuestStep.ResourceProduced },
        { type: 2, condition: 17, kind: S.QuestStep.GoodsBought },
        { type: 2, condition: 18, kind: S.QuestStep.GoodsSold },
        { type: OWN_UNITS_TYPE, condition: 3, kind: S.QuestStep.UnitOwned },
        { type: OWN_UNITS_TYPE, condition: 15, kind: S.QuestStep.UnitProduced },
        { type: 8, condition: 15, kind: S.QuestStep.BuffProduced },
        { type: 8, condition: 16, kind: S.QuestStep.BuffApplied },
        { type: 10, condition: 14, kind: S.QuestStep.AdventureCompleted },
        { type: 16, kind: S.QuestStep.FriendBuffed },
        { type: REFILL_TRIGGER_TYPE, condition: 14, kind: S.QuestStep.BuffApplied },
        { type: 34, condition: 29, kind: S.QuestStep.SpecialistTask }
    ];

    // The payment trigger, and the trigger that only points at its end
    // condition. What both ask for is in that condition's action.
    var PAY_TRIGGER_TYPE = 18;
    var END_TRIGGER_TYPE = 45;

    // What an end condition asks for by its action. paid marks the actions
    // that can name what a payment trigger takes. onmaplist, produceditemlist
    // and completeadventurelist name several things at once, separated by commas.
    var ACTION_STEPS = [
        { action: 'resource', kind: S.QuestStep.ResourceOwned },
        { action: 'onmap', kind: S.QuestStep.BuildingOwned },
        { action: 'onmaplist', kind: S.QuestStep.BuildingOwned },
        { action: 'completeadventurelist', kind: S.QuestStep.AdventureCompleted },
        { action: 'resourcegathered', kind: S.QuestStep.ResourceGathered },
        { action: 'resourceproduced', kind: S.QuestStep.ResourceProduced },
        { action: 'resourcepaid', kind: S.QuestStep.ResourcePaid, paid: true },
        { action: 'unitowned', kind: S.QuestStep.UnitOwned },
        { action: 'unitpaid', kind: S.QuestStep.UnitPaid, paid: true },
        { action: 'buffapplied', kind: S.QuestStep.BuffApplied },
        { action: 'buffproduced', kind: S.QuestStep.BuffProduced },
        { action: 'buffowned', kind: S.QuestStep.BuffOwned },
        { action: 'buffpaid', kind: S.QuestStep.BuffPaid, paid: true },
        { action: 'produceditemlist', kind: S.QuestStep.ItemsProduced },
        { action: 'buffappliedonfriend', kind: S.QuestStep.FriendBuffed },
        { action: 'specialisttaskfinished', kind: S.QuestStep.SpecialistTask },
        { action: DESTROY_ACTION, kind: S.QuestStep.BuildingDestroyed },
        { action: 'questcomplete', kind: S.QuestStep.SubQuest }
    ];

    // The kind for an end condition (stepsOf's plain copy, or null), or null
    // when its action is not known. paidOnly asks for payment actions only.
    function actionKind(end, paidOnly) {
        if (!end) return null;
        for (var i = 0; i < ACTION_STEPS.length; i++) {
            var row = ACTION_STEPS[i];
            if (row.action === end.action && (!paidOnly || row.paid === true)) return row.kind;
        }
        return null;
    }

    // A comma list as the client splits it: entries are not trimmed.
    function splitList(text) {
        return text === '' ? [] : text.split(',');
    }

    // True for a text that names one unit and nothing else.
    function isOneUnit(item) {
        return typeof item === 'string' && splitList(item).length === 1 && !!S.core.army.unitBase(item);
    }

    // The kind of a step whose trigger points at its end condition.
    function endKind(end) {
        var kind = actionKind(end, false) || S.QuestStep.Unknown;
        return kind === S.QuestStep.ItemsProduced && isOneUnit(end.item) ? S.QuestStep.UnitProduced : kind;
    }

    function stepKind(trigger, end) {
        if (trigger.type === END_TRIGGER_TYPE) return endKind(end);
        if (trigger.type === PAY_TRIGGER_TYPE) return actionKind(end, true) || S.QuestStep.Paid;
        for (var i = 0; i < TRIGGER_STEPS.length; i++) {
            var row = TRIGGER_STEPS[i];
            if (row.type === trigger.type &&
                (row.condition === undefined || row.condition === trigger.condition)) return row.kind;
        }
        return S.QuestStep.Unknown;
    }

    // True for a step that hands something in: a payment trigger, or an end
    // condition whose action is a payment.
    function isPayStep(step) {
        if (step.kind === S.QuestStep.Paid) return true;
        for (var i = 0; i < ACTION_STEPS.length; i++) {
            if (ACTION_STEPS[i].paid === true && ACTION_STEPS[i].kind === step.kind) return true;
        }
        return false;
    }

    // One host member as it reads, null when it is missing. May throw.
    function rawOf(o, key) {
        var v = o[key];
        return v === undefined ? null : v;
    }

    // toList for a vector member of o, null also when a read throws.
    function vectorOf(o, key) {
        try {
            return toList(o[key]);
        } catch (e) {
            return null;
        }
    }

    // The end condition of the trigger with this index as plain values, or
    // null. The two vectors are matched by triggerIdx, not by position. A
    // condition that throws is passed over: its trigger then has none and
    // reads as Unknown or Paid. typeString, modeString and tier narrow which
    // adventures a completeadventurelist condition counts; they are passed on
    // raw.
    function endOf(ends, idx) {
        if (!ends || typeof idx !== 'number') return null;
        for (var i = 0; i < ends.length; i++) {
            try {
                var en = ends[i];
                if (!en || en.triggerIdx !== idx) continue;
                return {
                    action: rawOf(en, 'action_string'), item: rawOf(en, 'item_string'),
                    name: rawOf(en, 'name_string'), amount: rawOf(en, 'amount'),
                    min: rawOf(en, 'min'), type: rawOf(en, 'type'), target: rawOf(en, 'target_string'),
                    typeString: rawOf(en, 'type_string'), modeString: rawOf(en, 'mode_string'),
                    tier: rawOf(en, 'tier')
                };
            } catch (e) {
                S.kernel.debug('quests', 'end condition ' + i + ' threw:', e);
            }
        }
        return null;
    }

    function firstText(list) {
        for (var i = 0; i < list.length; i++) {
            if (typeof list[i] === 'string' && list[i].length > 0) return list[i];
        }
        return null;
    }

    function firstCount(list) {
        for (var i = 0; i < list.length; i++) {
            if (S.kernel.is.finite(list[i]) && list[i] > 0) return list[i];
        }
        return null;
    }

    // One of the host's own counts for a trigger: its raw answer, 'absent'
    // without the member, 'threw' when the read or the call throws.
    function hostCount(member, q, idx) {
        try {
            var f = S.kernel.hostRead.fn(game.quests, member);
            if (!f) return 'absent';
            return f.call(game.quests, game.player, q, idx);
        } catch (e) {
            return 'threw';
        }
    }

    // Fills open, status and delta from the finished vector. open stays null
    // when the vector or the entry's status cannot be read: unlike the pick-up
    // names, a step may cost an item, so it must not read as open by default.
    // A missing entry in a readable vector does count as open.
    function readStatus(step, statuses) {
        if (!statuses || typeof step.idx !== 'number') return;
        try {
            var st = statuses[step.idx];
            if (st) {
                step.status = rawOf(st, 'status');
                step.delta = rawOf(st, 'deltaStart');
                if (typeof step.status !== 'number') return;
            }
            step.open = isTriggerOpen(statuses, { triggerIdx: step.idx });
        } catch (e) {
            step.open = null;
        }
    }

    // Kinds whose status entry counts up what was done.
    var COUNTED = [
        S.QuestStep.BuffApplied, S.QuestStep.BuffProduced, S.QuestStep.ResourceProduced,
        S.QuestStep.UnitProduced, S.QuestStep.AdventureCompleted, S.QuestStep.SpecialistTask
    ];

    // Kinds whose end condition has its count in amount, while min reads 0.
    var IN_AMOUNT = [
        S.QuestStep.AdventureCompleted, S.QuestStep.SpecialistTask, S.QuestStep.ItemsProduced, S.QuestStep.UnitProduced
    ];

    // Kinds that compare the whole amount with what is owned. The caller
    // subtracts the stock.
    var OWNED = [S.QuestStep.BuffOwned, S.QuestStep.ResourceOwned, S.QuestStep.BuildingOwned];

    // True for a step whose status entry counts up what was done.
    function isCounted(step) {
        return inList(COUNTED, step.kind);
    }

    // The units of one type at home: { total, free }, total with those the
    // generals hold, or null when any of it is unreadable. One read of all troops
    // per read pass.
    function unitStock(item) {
        var inv = S.kernel.hostRead.cached('quests.troops', function () { return S.core.army.inventory(); });
        if (!inv.ok) return null;
        return {
            total: hasOwn(inv.total, item) ? inv.total[item] : 0,
            free:  hasOwn(inv.free, item) ? inv.free[item] : 0
        };
    }

    // How many units an open step that asks to have some still misses, or null
    // when unreadable. More missing than asked for cannot be a count of units.
    function unitsMissing(q, step) {
        if (step.item === null) return null;
        if (step.trigger.type === OWN_UNITS_TYPE) {
            var n = hostCount('GetRemainingValuesForQuestTrigger', q, step.idx);
            return S.kernel.is.finite(n) && n <= step.amount ? Math.max(0, n) : null;
        }
        var stock = unitStock(step.item);
        return stock === null ? null : Math.max(0, step.amount - stock.total);
    }

    // How many are still to do, 0 for a closed step. null when that cannot be
    // told: the step's state, amount or count is unreadable, or its kind counts
    // in a way that is not known. A payment is made whole, never in parts. q is
    // the live host quest.
    function leftOf(q, step) {
        if (step.open === false) return 0;
        if (step.open === null || step.amount === null) return null;
        if (step.kind === S.QuestStep.UnitOwned) return unitsMissing(q, step);
        if (inList(OWNED, step.kind) || isPayStep(step)) return step.amount;
        // A buildingdestroyed entry counts up too, but the kind is not in COUNTED:
        // that list also decides what the quests window shows as progress.
        if (!isCounted(step) && step.kind !== S.QuestStep.BuildingDestroyed) return null;
        // An open step without a status has no entry yet: nothing was counted.
        if (step.status === null) return step.amount;
        if (!S.kernel.is.finite(step.delta)) return null;
        return Math.max(0, step.amount - step.delta);
    }

    // The step of one trigger. A trigger that throws gives an Unknown step
    // that is neither open nor done, so it still shows that something is asked.
    function stepOf(q, t, ends, statuses) {
        var step = {
            idx: null, kind: S.QuestStep.Unknown, open: null, item: null, amount: null, left: null,
            trigger: null, end: null, status: null, delta: null, total: null, remaining: null
        };
        var trigger;
        try {
            step.idx = rawOf(t, 'triggerIdx');
            trigger = {
                type: rawOf(t, 'type'), condition: rawOf(t, 'condition'),
                name: rawOf(t, 'name_string'), amount: rawOf(t, 'amount'), min: rawOf(t, 'min'),
                item: rawOf(t, 'item_string'), typeString: rawOf(t, 'type_string'),
                target: rawOf(t, 'target_string')
            };
        } catch (e) {
            S.kernel.debug('quests', 'quest trigger threw:', e);
            return step;
        }
        var end = endOf(ends, step.idx);
        step.trigger = trigger;
        step.end = end;
        step.kind = stepKind(trigger, end);
        step.item = firstText([
            trigger.type === END_TRIGGER_TYPE && end ? end.item : null,
            trigger.item, trigger.name, trigger.typeString
        ]);
        // Both forms of a refill step name the item every refill has; refillText tells
        // the deposit.
        if (isRefillTrigger(step)) step.item = S.core.deposits.refill.TYPE;
        // An end condition carries its count in min, except the kinds of IN_AMOUNT.
        // Which adventures a step accepts is more than its item: see adventureRule.
        step.amount = trigger.type === END_TRIGGER_TYPE && inList(IN_AMOUNT, step.kind) ?
            firstCount([end.amount]) :
            firstCount([trigger.amount, end ? end.min : null, trigger.min]);
        readStatus(step, statuses);
        step.left = leftOf(q, step);
        return step;
    }

    // True for a step in the older form that asks for refills.
    function isRefillTrigger(step) {
        return step.kind === S.QuestStep.BuffApplied && step.trigger.type === REFILL_TRIGGER_TYPE;
    }

    // The raw text that names the deposit of a step whose item is S.core.deposits.refill.TYPE.
    function refillText(step) {
        return isRefillTrigger(step) ? step.trigger.name : (step.end || step.trigger).typeString;
    }

    // True for a specialist step whose amount and left are numbers of tasks.
    function countsTasks(step) {
        return step.kind === S.QuestStep.SpecialistTask && !!step.trigger && step.trigger.type === END_TRIGGER_TYPE;
    }

    // How many more tasks a specialist step surely needs, null when unreadable.
    function tasksLeft(step) {
        if (step.kind !== S.QuestStep.SpecialistTask || step.left === null) return null;
        return countsTasks(step) ? step.left : Math.min(1, step.left);
    }

    // What a completed-adventure step accepts: { names, types, modes, level },
    // empty lists and level 0 for no filter. null for any other step, and when a
    // field cannot be read: the client keeps an unset text as '', so a missing
    // one is unread and must not pass for "any adventure". An unset tier is -1
    // in the client, so every tier of 0 or less is no gate. The older trigger
    // form has a name and nothing else.
    function adventureRule(step) {
        if (!step || step.kind !== S.QuestStep.AdventureCompleted) return null;
        if (step.trigger.type !== END_TRIGGER_TYPE) {
            if (typeof step.trigger.name !== 'string') return null;
            return { names: splitList(step.trigger.name), types: [], modes: [], level: 0 };
        }
        var end = step.end;
        if (typeof end.item !== 'string' || typeof end.typeString !== 'string' ||
            typeof end.modeString !== 'string' || !S.kernel.is.finite(end.tier)) return null;
        return {
            names: splitList(end.item), types: splitList(end.typeString),
            modes: splitList(end.modeString), level: Math.max(0, end.tier)
        };
    }

    // What a live host quest asks for: { steps, problem }, one step per trigger
    // in the definition's order. A step is { idx, kind, open, item, amount,
    // left, trigger, end, status, delta, total, remaining }: trigger and end are
    // plain copies of the trigger and of its end condition, open is null when it
    // cannot be told, left is leftOf's answer. problem is a text, with no steps, when the definition or
    // its triggers cannot be read. opts.host also asks the host for total and
    // remaining. Those are for dumps only: for most kinds they do not say how much
    // is left to do, so nothing may decide on them but through left.
    function stepsOf(q, opts) {
        var def = definition(q).def;
        if (!def) return { steps: [], problem: 'quest definition missing' };
        var triggers = vectorOf(def, 'questTriggers_vector');
        if (!triggers) return { steps: [], problem: 'quest steps unreadable' };
        var ends = vectorOf(def, 'endConditions_vector');
        var statuses = vectorOf(q, 'mQuestTriggersFinished_vector');
        var out = [];
        for (var i = 0; i < triggers.length; i++) {
            var step = stepOf(q, triggers[i], ends, statuses);
            if (opts && opts.host === true && typeof step.idx === 'number') {
                step.total = hostCount('GetTotalValuesForQuestTrigger', q, step.idx);
                step.remaining = hostCount('GetRemainingValuesForQuestTrigger', q, step.idx);
            }
            out.push(step);
        }
        return { steps: out, problem: null };
    }

    // The pool entry of the quest with this name, or null. An old run of a quest
    // can stay in the pool next to the current one, so with several entries the
    // first that is neither deactivated nor collected counts, else the first.
    function currentOf(all, name) {
        var hits = [];
        var i;
        for (i = 0; i < all.length; i++) {
            if (all[i].name === name) hits.push(all[i]);
        }
        if (hits.length < 2) return hits.length ? hits[0] : null;
        for (i = 0; i < hits.length; i++) {
            var q = findQuest(hits[i].key);
            var mode = q ? modeOf(q) : COLLECTED_MODE;
            if (mode !== DEACTIVATED_MODE && mode !== COLLECTED_MODE) return hits[i];
        }
        return hits[0];
    }

    // Where the quest with this name stands. present is named()'s answer: false
    // only when the quest is surely not there, null when that cannot be told.
    // The other fields come from its pool entry and are null without one;
    // problem then says why, unless the quest is surely absent. running is the
    // strict gate of isRunning: the client's own IsRunning() is also true for a
    // quest that still waits to be read. finished is finishedIn's answer and
    // paying is true while a payment is out, null when the mode is unreadable.
    function state(name) {
        var out = {
            present: named([name]), key: null, name: null, mode: null, unread: null,
            running: null, finished: null, paying: null, last: null, steps: null, problem: null
        };
        if (out.present === false) return out;
        if (out.present === null) {
            out.problem = UNREADABLE;
            return out;
        }
        var r = pool();
        var all = R.has(r) ? r.value : [];
        var entry = currentOf(all, name);
        var q = entry ? findQuest(entry.key) : null;
        if (!q) {
            out.problem = 'quest not found in the pool';
            return out;
        }
        out.key = entry.key;
        out.name = entry.name;
        out.mode = modeOf(q);
        out.unread = entry.unread;
        out.finished = finishedIn(entry.finished, out.mode);
        out.paying = out.mode === null ? null : out.mode === PAY_MODE;
        out.last = entry.last;
        var read = stepsOf(q);
        out.steps = read.steps;
        out.problem = read.problem;
        try {
            out.running = isRunning(q);
        } catch (e) {
            out.problem = 'quest state unreadable';
        }
        return out;
    }

    // Adds the sub-quests the open steps of one quest name to out, depth first.
    // seen holds the names already in the chain, so quests that name each other
    // end the walk. A closed step is passed over: its quest was claimed and has
    // left the pool, so looking it up would only find it missing.
    function addSubs(of, s, seen, out) {
        var steps = s.steps || [];
        var waits = false;
        for (var i = 0; i < steps.length; i++) {
            var step = steps[i];
            if (step.open === false) continue;
            if (step.kind === S.QuestStep.SubQuest && firstText([step.item]) !== null && !hasOwn(seen, step.item)) {
                seen[step.item] = true;
                var sub = S.core.quests.state(step.item);
                out.push({ quest: step.item, of: of, idx: step.idx, waits: waits, s: sub });
                if (sub.present === true) addSubs(step.item, sub, seen, out);
            }
            waits = true;
        }
    }

    // The quest with this name and the sub-quests it still waits for:
    // { main, subs: [{ quest, of, idx, waits, s }] }. main and s are state()
    // answers, of and idx name the parent and its step. waits is true while an
    // earlier step of the same parent is not surely closed; the game may not
    // have put such a sub-quest into the pool yet, so its absence is expected.
    function chain(name) {
        var seen = {};
        seen[name] = true;
        var out = { main: S.core.quests.state(name), subs: [] };
        addSubs(name, out.main, seen, out.subs);
        return out;
    }

    // Why a payment is not made. The unreadable ones are passing read faults.
    var NO_GEMS = 'gems are never paid';
    var NOT_PAYABLE = 'not a payment steward can make';
    var AMOUNT_UNREADABLE = R.readRefusal('payment amount unreadable');
    var PAY_STOCK_UNREADABLE = R.readRefusal('payment stock unreadable');
    var STEPS_UNREADABLE = R.readRefusal('quest steps unreadable');
    var OTHER_STEPS_OPEN = 'other steps still open';
    var NOTHING_TO_PAY = 'nothing to pay';

    // True for a pay step that takes units. A payment trigger does not say
    // whether it takes a resource or a unit; the client's unit list tells.
    function paysUnit(step) {
        return step.kind === S.QuestStep.UnitPaid ||
            (step.kind === S.QuestStep.Paid && !!S.core.army.unitBase(step.item));
    }

    // How much there is of what a pay step takes, or null when unreadable. Only
    // free units count, never those with a general, and a type missing from a
    // readable pool is none.
    function stockToPay(step) {
        if (paysUnit(step)) {
            var free = S.core.army.readFreeArmy();
            if (!free) return null;
            return hasOwn(free, step.item) ? free[step.item] : 0;
        }
        return S.core.resources.amount(step.item, { quiet: true });
    }

    // Why steward does not pay this open step, or null when it may. The stock
    // only has to be readable; payment() compares it with the amount.
    function payable(step) {
        if (!isPayStep(step) || step.kind === S.QuestStep.BuffPaid) return NOT_PAYABLE;
        if (step.item === S.core.resources.GEMS) return NO_GEMS;
        if (step.item === null || step.amount === null) return AMOUNT_UNREADABLE;
        return S.kernel.is.finite(stockToPay(step)) ? null : PAY_STOCK_UNREADABLE;
    }

    // Whether the pay steps among a quest's steps can be paid now: { open,
    // ready, missing, reason }. open: a pay step is still open. ready: one
    // payment message may go out. missing: [{ name, need, have }], what the stock
    // does not cover, need being the sum over all steps that take it. reason: the
    // first thing in the way, null when ready.
    function payment(steps) {
        var out = { open: false, ready: false, missing: [], reason: null };
        var wants = [];
        var byName = {};
        var i;
        function blocked(reason) {
            if (out.reason === null) out.reason = reason;
        }
        for (i = 0; i < (steps ? steps.length : 0); i++) {
            var step = steps[i];
            if (step.open === false) continue;
            if (step.open !== true) {
                blocked(STEPS_UNREADABLE);
                continue;
            }
            if (!isPayStep(step)) {
                blocked(OTHER_STEPS_OPEN);
                continue;
            }
            out.open = true;
            var why = payable(step);
            if (why !== null) {
                blocked(why);
                continue;
            }
            if (!hasOwn(byName, step.item)) {
                byName[step.item] = { name: step.item, need: 0, have: stockToPay(step) };
                wants.push(byName[step.item]);
            }
            byName[step.item].need += step.amount;
        }
        for (i = 0; i < wants.length; i++) {
            if (wants[i].have >= wants[i].need) continue;
            out.missing.push(wants[i]);
            blocked('short of ' + wants[i].name);
        }
        if (!out.open) blocked(NOTHING_TO_PAY);
        out.ready = out.reason === null;
        return out;
    }

    // Sets the quest's mode on the client and sends message 100 with the
    // given server-action type and the quest uid, as the client does. False
    // when the quest or the server action is missing or the send fails.
    // NOT_SENT when the quest uid read has no parts or no fresh id can be
    // built from them: the read id is never sent, so neither the mode is set
    // nor anything is sent.
    function sendTrigger(key, mode, type, label, ss) {
        var q = findQuest(key);
        if (!q) return false;
        var sa = game.def('Communication.VO::dServerAction', true);
        if (!sa) return false;
        var uid = null;
        try { uid = q.GetUniqueId(); } catch (e) { uid = null; }
        var parts = S.core.packets.uidOk('quests', label, 'quest uid', uid);
        if (!parts) return S.core.actions.NOT_SENT;
        var fresh = S.core.packets.freshUid('quests', label, parts);
        if (!fresh) return S.core.actions.NOT_SENT;
        q.SetQuestMode(mode);
        sa.type = type;
        sa.data = fresh;
        // Sets ss.sent before the send; see packets.trackedResponder.
        var responder = S.core.packets.trackedResponder(ss, 'quests', label);
        return S.core.packets.sendMessage(TRIGGER_MESSAGE, sa, responder) === true;
    }

    // Def that claims the finished quest with this uid key. opts.allowLast
    // lets it claim the adventure's last quest (which closes the adventure).
    // Verified when the server's result callback for the current send fires,
    // or when the quest has left the pool by its key in the same zone. A
    // fault, a result that belongs to an earlier send or no response at all
    // do not verify. "No longer finished" is not a success signal either: the
    // send itself puts the quest into claim mode on the client, which can make
    // isFinished read false. There is no satisfied(): an absent quest is a
    // refusal, not an earlier success.
    function claim(key, opts) {
        var allowLast = !!(opts && opts.allowLast);
        var label = 'claim quest ' + key;
        // ss.sent is set by send. The retry must not refuse because the quest
        // no longer reads finished after our own SetQuestMode.
        var ss = S.core.packets.sendState();

        return {
            label:     label,
            category:  'quests',
            timeoutMs: TRIGGER_TIMEOUT_MS,

            // A key missing from a partial pool may be one of the lost
            // entries, so that is an unreadable pool, not a missing quest.
            precheck: function () {
                var r = pool(LIVE);
                if (!R.has(r)) return UNREADABLE;
                var entry = entryOf(r, key);
                if (!entry) return R.isOk(r) ? NOT_FOUND : UNREADABLE;
                if (entry.last && !allowLast) return 'last quest';
                if (!entry.finished && !ss.sent) return 'quest not finished';
                return null;
            },

            // The zone is part of the baseline: the pool is the current zone's,
            // so a zone change would otherwise read as the quest leaving it.
            baseline: function () {
                return { found: true, zoneId: S.core.zone.id() };
            },

            send: function () {
                return sendTrigger(key, CLAIM_MODE, CLAIM_TYPE, label, ss);
            },

            check: function (base) {
                if (!base || base.found !== true) return false;
                if (S.core.packets.answered(ss)) return true;
                var zoneId = S.core.zone.id();
                if (typeof zoneId !== 'number' || zoneId !== base.zoneId) return false;
                // Only a complete pool proves the quest has left it.
                return R.absent(pool(LIVE), function (e) { return e.key === key; });
            }
        };
    }

    // Def that reads the unread quest with this uid key, as the player's
    // "New Quest" click does. Verified when the server's result callback for
    // the current send fires, or when quests that were not in the baseline
    // enter the same zone's pool (the server started a main quest's
    // sub-quests). Mode 3, or the quest no longer reading unread, is never
    // proof: the send sets mode 3 on the client itself. For the same reason a
    // read that was sent and is neither answered nor followed by new quests
    // fails and is not tried again by a caller that waits for the quest to
    // read unread: on the client it no longer does. The last quest is not
    // refused, since reading it only starts it. There is no satisfied().
    function read(key) {
        var label = 'read quest ' + key;
        // ss.sent is set by send. The retry must not refuse because the quest
        // no longer reads unread after our own SetQuestMode.
        var ss = S.core.packets.sendState();

        return {
            label:     label,
            category:  'quests',
            timeoutMs: TRIGGER_TIMEOUT_MS,

            // A key missing from a partial pool may be one of the lost
            // entries, so that is an unreadable pool, not a missing quest.
            precheck: function () {
                var r = pool(LIVE);
                if (!R.has(r)) return UNREADABLE;
                var entry = entryOf(r, key);
                if (!entry) return R.isOk(r) ? NOT_FOUND : UNREADABLE;
                if (!entry.unread && !ss.sent) return 'quest not unread';
                return null;
            },

            // The keys present before the send, so quests the server starts
            // afterwards can be told apart. The zone is kept so another
            // zone's pool is never read as new quests. Only a complete pool
            // gives keys: a quest lost from a partial baseline would read as
            // new once it is read again.
            baseline: function () {
                var r = pool(LIVE);
                var keys = null;
                if (R.isOk(r)) {
                    keys = {};
                    var all = r.value;
                    for (var i = 0; i < all.length; i++) keys[all[i].key] = true;
                }
                return { found: true, zoneId: S.core.zone.id(), keys: keys };
            },

            send: function () {
                return sendTrigger(key, READ_MODE, READ_TYPE, label, ss);
            },

            check: function (base) {
                if (!base || base.found !== true) return false;
                if (S.core.packets.answered(ss)) return true;
                var zoneId = S.core.zone.id();
                if (typeof zoneId !== 'number' || zoneId !== base.zoneId) return false;
                if (base.keys === null) return false;
                var r = pool(LIVE);
                if (!R.has(r)) return false;
                var all = r.value;
                for (var i = 0; i < all.length; i++) {
                    if (base.keys[all[i].key] !== true) return true;
                }
                return false;
            }
        };
    }

    // Def that pays every open pay step of the running quest with this uid key,
    // as the client's own "Pay" button does. The button is only offered when
    // payment() would be ready, and the game does not check that again, so the
    // precheck does. No retry, since a payment spends goods; after a send the
    // quest is in PAY_MODE, no longer running, and a further payment is refused.
    // Verified when the quest reads finished outside PAY_MODE, or when every
    // step the payment was for is surely closed: only the server writes those.
    // The server's callback also may fire for a payment it refused, PAY_MODE
    // comes from the send itself, and a quest that left the pool shows nothing
    // about the payment, so none of them is proof.
    function pay(key) {
        var label = 'pay for quest ' + key;
        var ss = S.core.packets.sendState();

        return {
            label:     label,
            category:  'quests',
            timeoutMs: TRIGGER_TIMEOUT_MS,
            retries:   0,
            heldByForeign: S.ForeignHold.Quests,

            precheck: function () {
                var off = S.core.zone.homeRefusal(LIVE);
                if (off) return off;
                var r = pool(LIVE);
                if (!R.has(r)) return UNREADABLE;
                var entry = entryOf(r, key);
                if (!entry) return R.isOk(r) ? NOT_FOUND : UNREADABLE;
                var q = findQuest(key);
                if (!q) return UNREADABLE;
                var fin = finishedIn(entry.finished, modeOf(q));
                if (fin === null) return UNREADABLE;
                if (fin) return 'quest already finished';
                if (!isRunning(q)) return 'quest not running';
                var read = stepsOf(q);
                if (read.problem) return STEPS_UNREADABLE;
                return payment(read.steps).reason;
            },

            // The steps this payment is for, by their index.
            baseline: function () {
                var q = findQuest(key);
                var steps = q ? stepsOf(q).steps : [];
                var paid = [];
                for (var i = 0; i < steps.length; i++) {
                    if (isPayStep(steps[i]) && steps[i].open === true) paid.push(steps[i]);
                }
                return { zoneId: S.core.zone.id(), paid: paid };
            },

            send: function () {
                return sendTrigger(key, PAY_MODE, PAY_TYPE, label, ss);
            },

            check: function (base) {
                if (!base) return false;
                var zoneId = S.core.zone.id();
                if (typeof zoneId !== 'number' || zoneId !== base.zoneId) return false;
                var q = findQuest(key);
                if (!q) return false;
                if (finishedIn(S.kernel.hostRead.call(q, 'isFinished'), modeOf(q)) === true) return true;
                if (!base.paid.length) return false;
                var closed = {};
                var steps = stepsOf(q).steps;
                var i;
                for (i = 0; i < steps.length; i++) {
                    if (steps[i].open === false) closed[steps[i].idx] = true;
                }
                for (i = 0; i < base.paid.length; i++) {
                    if (closed[base.paid[i].idx] !== true) return false;
                }
                return true;
            },

            describe: function (base) {
                var out = [];
                for (var i = 0; base && i < base.paid.length; i++) {
                    out.push(base.paid[i].amount + ' ' + S.core.locale.resNamed(base.paid[i].item));
                }
                return 'payment: ' + (out.join(', ') || 'unreadable');
            }
        };
    }

    if (!S.core.quests) S.core.quests = {};
    S.core.quests.LAST_QUEST_MARK = LAST_QUEST_MARK;
    S.core.quests.UNREADABLE = UNREADABLE;
    S.core.quests.NOT_FOUND = NOT_FOUND;
    S.core.quests.list     = list;
    S.core.quests.named    = named;
    S.core.quests.finished = finished;
    S.core.quests.unread   = unread;
    S.core.quests.isLast   = isLast;
    S.core.quests.claim    = claim;
    S.core.quests.read     = read;
    S.core.quests.definition = definition;
    S.core.quests.clickNames = clickNames;
    S.core.quests.destroyNames = destroyNames;
    S.core.quests.openDestroyNames = openDestroyNames;
    S.core.quests.pickupNeeds = pickupNeeds;
    S.core.quests.itemWant = itemWant;
    S.core.quests.stepsOf  = stepsOf;
    S.core.quests.state    = state;
    S.core.quests.chain    = chain;
    S.core.quests.isPayStep = isPayStep;
    S.core.quests.isCounted = isCounted;
    S.core.quests.countsTasks = countsTasks;
    S.core.quests.tasksLeft = tasksLeft;
    S.core.quests.refillText = refillText;
    S.core.quests.paysUnit = paysUnit;
    S.core.quests.unitStock = unitStock;
    S.core.quests.adventureRule = adventureRule;
    S.core.quests.payable  = payable;
    S.core.quests.payment  = payment;
    S.core.quests.pay      = pay;

}(Steward));
