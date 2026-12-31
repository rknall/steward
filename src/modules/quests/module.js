/*
 * Quests module.
 *
 * Runs the home-island quests the user switched on: starts each one from its
 * start item in the star menu, reads it, and claims it once it is finished.
 * While start items last a quest starts again after each claim. Every quest is
 * off by default, and a quest that is not switched on is never touched. The
 * module adds no host access of its own; everything goes through S.core.
 *
 * A quest can be a chain: its steps name sub-quests, which are quests of their
 * own in the pool. They are read, worked and claimed like the main quest, and
 * each enters the pool only once the step before it is closed. Their names come
 * only from the definition of a switched-on quest, so no other quest is ever
 * touched. The main quest stays in the pool for the whole chain and alone
 * decides whether a start is due: a sub-quest that is missing, or that one read
 * misses, never leads to a start.
 *
 * Cadence: there is no timer. Each plan() reads where every switched-on quest
 * and its sub-quests stand and starts at most one action, over all quests in
 * this order: claim (sub-quests first, the deepest before the ones above it),
 * read (the main quest first), start. The busy contract keeps a single action
 * in flight.
 *
 * After a start or a claim that went through, the quest gets no action at all
 * for SETTLE_MS, step work included: the server is still putting its next
 * quests into the pool, and a read or claim sent into that fails or finds the
 * quest gone. Only that quest waits. Its rows are read as usual, so the card
 * shows where it stands, and a wake ends the wait whatever the tick is set to.
 *
 * The steps themselves are the business of S.modules.quests.work, when present:
 *   canDo(step, s, entry)   true, or a text why the step is not worked on. No
 *                           side effects, as the card asks too.
 *   sync(looks)             in every plan(), before any action is picked.
 *   plan(looks, tools)      only when no claim, read or start is due. It starts
 *                           at most one action, through tools.run(entry, action,
 *                           key, def, part, judge) and tools.parked(entry,
 *                           action, key). judge is optional: a function that gets
 *                           the action result before the module judges it.
 *                           looks leaves out the quests in their SETTLE_MS, and
 *                           parked answers for them too, as an order picked in
 *                           sync() may be for one of them. tools.resting is true
 *                           while any quest is left out; no adventure run starts
 *                           then, as that quest would wait for the whole run.
 *   forget(id)              the quest's own switch is off.
 *   openSearches(busyOn)    asked by the geologists module: how many more
 *                           geologists the open steps need per deposit type.
 * A look is { entry, s, subs, items, row, gone }: s is the state of the main
 * quest, subs the chain's sub-quests, gone true once the main quest has surely
 * left the pool, by the rule that guards a start. Only plan() sets gone; the
 * looks the card reads go without it. An item is { s, step, row }: the state of the
 * quest the step belongs to, the step and its row step. Only open steps of a
 * running quest are items, steps that wait for a sub-quest included.
 *
 * A quest whose payment is out is not finished, whatever the client says; the
 * core's state() tells. It is neither claimed nor started again, and its row
 * says that the payment was sent.
 *
 * A start spends an item, so it is guarded twice. It happens only when the
 * quest is surely absent (an unreadable pool is never "absent"): two plans at
 * least ABSENT_MS apart read it as absent with no other reading in between, as
 * a single pool read may miss a running quest, and it is checked again right
 * before the send. A long stretch without any reading starts the wait over, as
 * the quest may have been started in it. And from the moment a start goes out the quest is awaited:
 * it is not started again until it was seen finished and has left the pool. A
 * quest that never shows up, or leaves without having been seen finished, is
 * reported as blocked instead of costing a second item; switching that quest
 * off and on clears it, switching the module off does not. The note is written
 * by the send itself, so it also holds when the action is cancelled or dropped
 * and never reports back. Only a send that says it made no host call takes the
 * note back: a host call that failed or threw may still have spent the item.
 *
 * The note of a quest that was never seen also ends once START_SEEN_MS is over and
 * no start item is left, as there is then nothing left to guard: the row says so,
 * and the next item starts the quest. A star menu that cannot be read never ends
 * it. If the quest stays unseen, this costs at most one item of each new supply.
 *
 * A start whose quest was not seen yet is also stored, under STATE_NS in the
 * settings: { starts: { <quest id>: true } }. It is written before the packet
 * goes out, and set to false once the quest was seen in the pool, when nothing
 * was sent, when the wait is over and no start item is left, or when the quest's
 * own switch is off. Without it every script
 * reload would allow one more start of a quest whose name in the pool is not the
 * expected one. boot() turns a stored true back into an awaited start. As that
 * is runtime state and no setting, the settings backups leave it out and a
 * restore keeps it.
 *
 * The same namespace holds a second record, runs: { <step key>: { ... } }, the
 * adventure runs started for a quest step. runs.js owns what is in it, and its
 * header tells when an entry ends.
 *
 * The third record is rare: { <item>: { ... } }, what is out of the orders in
 * the Rarity Provision House. rare.js owns what is in it, and its header tells
 * what the fields mean.
 *
 * The fourth record is refills: { <quest and step>: { ... } }, the refills used for a
 * step, with the units the game has not counted yet. work.js owns what is in it. All
 * four maps are read and written through storedState and storeState only.
 *
 * A failed action waits RETRY_MS. A refusal that only means a read failed, or
 * that the quest this plan just saw was not in the pool at the send, waits
 * HOLD_MS and is logged at debug level only. These waits, the claims made
 * and the start of a quest that was already seen are memory only: after a script
 * reload the quest pool is their only record.
 *
 * autoTSO starts and claims the same quests, so while the foreign gate holds
 * S.ForeignHold.Quests the module does nothing.
 *
 * Every settings apply cancels the module's queued work, so an action queued
 * for a quest that was just switched off never runs; the next plan() picks
 * again from the current settings.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it dashboard.js
 * loads first, then list.js, this file, rare.js, runs.js, settings.js, ui.js, and work.js
 * where present. Only the surface (the ui and menu specs dashboard.js sets) is
 * read while this file loads; every other name is read through
 * S.modules.quests.* at call time.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    // How long a failed or refused action waits before it is tried again.
    var RETRY_MS = 600000;
    // How long an action waits after a refusal that only means a failed read.
    var HOLD_MS = 30000;
    // How long a quest is left alone after a start or a claim. Actions 2 to 4 s
    // after one failed, later ones worked.
    var SETTLE_MS = 10000;
    // How long a started quest may take to show in the quest pool.
    var START_SEEN_MS = 120000;
    // How long a quest must read as absent before it counts as gone.
    var ABSENT_MS = 60000;

    // Settings namespace of the runtime state, see the file header.
    var STATE_NS = 'questsState';
    // Its map of starts whose quest was not seen yet: quest id -> true.
    var STARTS = 'starts';
    // What the pool names of the home quests start with.
    var POOL_PREFIX = 'BuffQuest';

    // The texts a row or a step gives as its reason; the only copy.
    var REASON = {
        NotSupported:     'Not supported yet',
        UnknownStep:      'Unknown step',
        StepUnreadable:   'Step status unreadable',
        StartNotSeen:     'Start sent, quest not seen',
        EndNotSeen:       'Quest gone, end not seen',
        StockUnreadable:  'Start items unreadable',
        NotRunning:       'Quest is not running',
        StateUnreadable:  'Quest state unreadable',
        NotUnlocked:      'Not unlocked yet',
        PartNotSeen:      'Waiting for the next part to appear',
        Paying:           'Payment sent, waiting for the game'
    };

    // The actions, as retry keys and log words.
    var CLAIM = 'claim';
    var READ = 'read';
    var START = 'start';

    // Module-private state. Persists across ticks but not across reboots.
    var state = {
        // Retry key -> { until, reason }.
        retries: {},
        // Quest id -> when the wait after its latest start or claim ends.
        settled: {},
        // Quest id -> { at, seen, over, lost, warned, names, restored } from the
        // start sent for it: seen once it was in the pool, over once it was
        // finished there, lost while the latest plan() counts it as gone. lost
        // is kept here because absentSince is dropped when the module is
        // switched off, and the row must still say then what became of the
        // start. names holds the quest names of the pool at the send, null when
        // unreadable; restored marks a start taken over from the stored record,
        // for which they are not known.
        awaiting: {},
        // Quest id -> { since, last }: the first and the latest reading of the
        // current run of absent readings.
        absentSince: {},
        // Uid key of a claimed quest or sub-quest -> quest id of the list, until
        // the main quest has left the pool.
        claimed: {},
        rows: []
    };

    function has(obj, key) {
        return S.kernel.is.has(obj, key);
    }

    function held() {
        return S.kernel.foreign.held(S.ForeignHold.Quests);
    }

    // The quest as the log names it. part is the pool name of the sub-quest an
    // action is for; the main quest's own name, or none, adds nothing.
    function nameOf(entry, part) {
        var text = S.core.locale.named('QUL', entry.quest) + ' [' + entry.id + ']';
        if (!part || part === entry.quest) return text;
        return text + ', part ' + S.core.locale.named('QUL', part);
    }

    // The retry key of an action. A read or claim belongs to one quest object
    // (its uid key), a start to the list entry.
    function retryKey(entry, action, key) {
        return entry.id + ':' + action + ':' + (key || '');
    }

    // The running wait of an action, or null. An expired one is left in place,
    // as rows are also read outside a plan and that must change nothing.
    function parked(rkey) {
        if (!has(state.retries, rkey)) return null;
        return state.retries[rkey].until > S.kernel.now() ? state.retries[rkey] : null;
    }

    function park(rkey, ms, reason) {
        state.retries[rkey] = { until: S.kernel.now() + ms, reason: reason };
    }

    function parkedFor(entry, action, key) {
        return parked(retryKey(entry, action, key));
    }

    // How long the quest is still left alone after a start or claim, 0 when it is
    // not.
    function settleLeft(entry) {
        return has(state.settled, entry.id) ? Math.max(0, state.settled[entry.id] - S.kernel.now()) : 0;
    }

    // The running wait of an action of the step work, for either reason, or null.
    function waitOf(entry, action, key) {
        if (settleLeft(entry) > 0) return { until: state.settled[entry.id], reason: null };
        return parkedFor(entry, action, key);
    }

    // Drops the waits whose key starts with prefix, except those of one start
    // text, when given.
    function dropRetries(prefix, except) {
        for (var k in state.retries) {
            if (!has(state.retries, k) || k.indexOf(prefix) !== 0) continue;
            if (except && k.indexOf(except) === 0) continue;
            delete state.retries[k];
        }
    }

    // A copy of one map of the stored state (STARTS, or the runs of runs.js),
    // {} when there is none.
    function storedState(map) {
        var stored = S.kernel.settings.read(STATE_NS);
        var all = stored && stored[map];
        return S.kernel.is.plainObject(all) ? S.kernel.settings.copy(all) : {};
    }

    // Stores one entry of a map of the stored state; false when that failed. The
    // store merges, so an entry is ended by false and never by removing it.
    function storeState(map, key, value) {
        var all = storedState(map);
        if ((has(all, key) ? all[key] : false) === value) return true;
        all[key] = value;
        var patch = {};
        patch[map] = all;
        return S.kernel.settings.write(STATE_NS, patch) === true;
    }

    function noteStart(id, names, restored) {
        state.awaiting[id] = {
            at: S.kernel.now(), seen: false, over: false, lost: false, warned: false,
            names: names, restored: restored
        };
    }

    function dropStart(id) {
        delete state.awaiting[id];
        storeState(STARTS, id, false);
    }

    // The home quests in the pool as { name: true }, or null when unreadable.
    function poolNames() {
        var all = S.core.quests.list();
        if (!all) return null;
        var out = {};
        for (var i = 0; i < all.length; i++) {
            if (all[i].name.indexOf(POOL_PREFIX) === 0) out[all[i].name] = true;
        }
        return out;
    }

    // The home quests that entered the pool since the start was sent, as text.
    // When a start is never seen, the quest may be there under another name than
    // the list expects. That name is only logged, never taken over.
    function newInBook(wait) {
        var now = poolNames();
        if (!now || !wait.names) return 'not readable';
        var out = [];
        for (var k in now) {
            if (has(now, k) && !has(wait.names, k)) out.push(k);
        }
        return out.length ? out.join(', ') : 'none';
    }

    // True when a refusal says nothing about the quest itself: a read failed, or
    // the pool was changing. Actions are only for quests the plan just saw in the
    // pool, so a quest not found there passes as the pool settles.
    function isPassing(reason) {
        var why = S.core.actions.refusalOf(reason);
        return why === S.core.quests.NOT_FOUND || S.kernel.read.isReadRefusal(why);
    }

    function onDone(entry, action, key, part) {
        var rkey = retryKey(entry, action, key);
        return function (result) {
            var status = result && result.status;
            var reason = (result && (result.reason || result.status)) || 'no result';
            if (status === S.ActionResult.Verified) {
                delete state.retries[rkey];
                if (action === CLAIM) state.claimed[key] = entry.id;
                if (action === CLAIM || action === START) state.settled[entry.id] = S.kernel.now() + SETTLE_MS;
                S.kernel.log('quests', 'quest ' + nameOf(entry, part) + ': ' + action + ' done');
                // Skips the wait for the next regular tick; the busy contract
                // still spaces the actions. Not delayed by SETTLE_MS, as another
                // quest may have something to do.
                S.kernel.scheduler.wake('quests', 0);
                return;
            }
            // The gate holds the whole module, so no wait of its own is needed.
            if (reason === S.kernel.foreign.HELD) return;
            var soft = isPassing(reason);
            var ms = soft ? HOLD_MS : RETRY_MS;
            park(rkey, ms, reason);
            var msg = 'quest ' + nameOf(entry, part) + ': ' + action + ' not done (' + reason + '), next look in ' +
                (ms / 1000) + ' s';
            if (status === S.ActionResult.Failed && !soft) S.kernel.warn('quests', msg);
            else S.kernel.debug('quests', msg);
        };
    }

    // Runs one action. True when it was queued. key is the uid key of the quest
    // it is for, part that quest's name when it may be a sub-quest. judge(result),
    // when given, runs first when the action has ended.
    function run(entry, action, key, def, part, judge) {
        // The core read and claim defs ask no gate, as adventures use them too.
        def.heldByForeign = S.ForeignHold.Quests;
        var done = onDone(entry, action, key, part);
        var started = false;
        try {
            started = S.core.actions.attempt(def, typeof judge !== 'function' ? done : function (result) {
                judge(result);
                done(result);
            }) === true;
        } catch (e) {
            S.kernel.error('quests', 'quest ' + nameOf(entry, part) + ': ' + action + ' threw:', e);
        }
        if (!started) park(retryKey(entry, action, key), RETRY_MS, action + ' did not start');
        return started;
    }

    // The core start def with the start guard around it: refused while a start
    // is awaited or the quest may be in the pool, and noted as awaited before
    // the packet goes out, so no way of losing the action loses the note.
    function startDef(entry) {
        var def = S.core.buffs.questStart(entry.start);
        var precheck = def.precheck;
        var send = def.send;
        def.precheck = function () {
            if (has(state.awaiting, entry.id)) return 'start already sent';
            var there = S.core.quests.named([entry.quest], { live: true });
            if (there === true) return 'quest already started';
            if (there !== false) return S.core.quests.UNREADABLE;
            return precheck();
        };
        def.send = function (base) {
            noteStart(entry.id, poolNames(), false);
            storeState(STARTS, entry.id, true);
            var sent = send(base);
            // Any other answer, or a throw, leaves open whether the packet went out.
            if (sent === S.core.actions.NOT_SENT) dropStart(entry.id);
            return sent;
        };
        return def;
    }

    // Why a step other than one that waits for a sub-quest does not move, or null
    // when it is done or can be worked on. s is the state of its quest. While a
    // payment is out nothing can be done for the quest, and its row says why.
    function blockedReason(step, s, entry) {
        if (step.open === false) return null;
        if (step.kind === S.QuestStep.Unknown) return REASON.UnknownStep;
        if (step.open !== true) return REASON.StepUnreadable;
        if (s.paying === true) return null;
        var can = callWork('canDo', [step, s, entry]);
        if (can === true) return null;
        return typeof can === 'string' && can ? can : REASON.NotSupported;
    }

    // Calls one function of S.modules.quests.work, where there is one.
    function callWork(name, args) {
        var work = S.modules.quests.work;
        return work && typeof work[name] === 'function' ? work[name].apply(work, args) : undefined;
    }

    // How much of an item there is, or null when unreadable, for the kinds that
    // ask to own something.
    var OWNED = {};
    OWNED[S.QuestStep.BuffOwned] = function (item) {
        return S.core.buffs.stock(item, '');
    };
    OWNED[S.QuestStep.ResourceOwned] = function (item) {
        return S.core.resources.amount(item, { quiet: true });
    };
    // A step can accept any of several buildings, as a comma list; what counts
    // there is not known. An unreadable building list must not read as none.
    OWNED[S.QuestStep.BuildingOwned] = function (item) {
        if (item.indexOf(',') >= 0 || !S.core.buildings.readable()) return null;
        return S.core.buildings.byName(item).length;
    };

    // How much of the step's amount is done, or null when it cannot be told. A
    // closed step is done in full: what it asked to own may be used up by now.
    function doneOf(step) {
        if (!S.kernel.is.finite(step.amount)) return null;
        if (S.core.quests.isCounted(step)) return step.left === null ? null : step.amount - step.left;
        if (!has(OWNED, step.kind)) return null;
        if (step.open === false) return step.amount;
        var n = step.item ? OWNED[step.kind](step.item) : null;
        return S.kernel.is.finite(n) ? Math.min(n, step.amount) : null;
    }

    // What the open steps of a quest say about its row. moving: something goes
    // on, with why as its text where there is one. broken: the problem of a
    // sub-quest that could not be read. first: the first reason a step is blocked.
    function newVotes() {
        return { moving: false, why: null, broken: null, first: null };
    }

    function addVotes(votes, more) {
        votes.moving = votes.moving || more.moving;
        if (votes.why === null) votes.why = more.why;
        if (votes.broken === null) votes.broken = more.broken;
        if (votes.first === null) votes.first = more.first;
    }

    // State and reason of a running quest from its votes. Without any vote
    // nothing is left to do, and the game finishes the quest.
    function verdict(votes) {
        if (votes.moving) return { state: S.QuestState.Running, reason: votes.why };
        if (votes.broken !== null) return { state: S.QuestState.Unknown, reason: votes.broken };
        if (votes.first !== null) return { state: S.QuestState.Blocked, reason: votes.first };
        return { state: S.QuestState.Running, reason: null };
    }

    // The chain's entry for a sub-quest step of the quest with this name, or null.
    function subOf(subs, of, step) {
        for (var i = 0; i < subs.length; i++) {
            if (subs[i].of === of && subs[i].idx === step.idx && subs[i].quest === step.item) return subs[i];
        }
        return null;
    }

    // Adds the row steps of one quest of the chain to look, each sub-quest step
    // followed by the steps of its quest, and answers their votes. part is the
    // sub-quest's name, null for the main quest.
    function addSteps(look, quest, s, part) {
        var votes = newVotes();
        for (var i = 0; s.steps && i < s.steps.length; i++) {
            var st = s.steps[i];
            var r = {
                kind: st.kind, item: st.item, amount: st.amount, open: st.open, blocked: null,
                done: doneOf(st), part: part, state: null, listed: false, work: null,
                idx: st.idx, rule: S.core.quests.adventureRule(st), tasks: S.core.quests.countsTasks(st),
                refill: S.modules.quests.refillOf(st)
            };
            look.row.steps.push(r);
            if (st.open === true && s.running === true) look.items.push({ s: s, step: st, row: r });
            if (st.kind === S.QuestStep.SubQuest && st.open !== false) {
                addVotes(votes, addSub(look, subOf(look.subs, quest, st), st, r));
                continue;
            }
            r.blocked = blockedReason(st, s, look.entry);
            if (r.blocked !== null) addVotes(votes, { moving: false, why: null, broken: null, first: r.blocked });
            else if (st.open !== false) votes.moving = true;
        }
        return votes;
    }

    // Fills the row step r of an open sub-quest step, adds the steps of its quest
    // and answers what it says about the row.
    function addSub(look, sub, st, r) {
        var votes = newVotes();
        // No name to look up, or one that is in the chain already and is shown
        // there.
        if (!sub) {
            votes.first = r.blocked = REASON.UnknownStep;
            return votes;
        }
        var s = sub.s;
        if (s.present === false) {
            if (st.open !== true) {
                votes.first = r.blocked = REASON.StepUnreadable;
            } else if (sub.waits) {
                // The step before it is still open and tells what is going on.
                r.blocked = REASON.NotUnlocked;
            } else {
                r.blocked = votes.why = REASON.PartNotSeen;
                votes.moving = true;
            }
            return votes;
        }
        var at = standing(look.entry, s);
        r.listed = s.present === true && s.problem === null;
        var inner = r.listed ? addSteps(look, sub.quest, s, sub.quest) : newVotes();
        if (at.bySteps) {
            r.state = verdict(inner).state;
            return inner;
        }
        r.state = at.state;
        if (at.state !== S.QuestState.Unknown) {
            votes.moving = true;
            votes.why = at.reason;
            return votes;
        }
        r.blocked = at.reason;
        // One that reads fine but does not run is no read fault.
        if (at.reason === REASON.NotRunning) votes.first = at.reason;
        else votes.broken = at.reason;
        return votes;
    }

    // True once the quest has read as absent for ABSENT_MS.
    function isGone(entry) {
        return has(state.absentSince, entry.id) &&
            S.kernel.now() - state.absentSince[entry.id].since >= ABSENT_MS;
    }

    // The longest pause between two readings of one run. Twice the tick
    // interval, so a slow tick setting can still reach a start.
    function maxGap() {
        var tick = S.kernel.scheduler.state.tickIntervalMs;
        return S.kernel.is.finite(tick) ? Math.max(ABSENT_MS, 2 * tick) : ABSENT_MS;
    }

    function noteAbsent(id) {
        var now = S.kernel.now();
        var run = has(state.absentSince, id) ? state.absentSince[id] : null;
        if (!run || now - run.last > maxGap()) state.absentSince[id] = { since: now, last: now };
        else run.last = now;
    }

    // Brings the memory of one quest in line with what the pool shows.
    function track(entry, s) {
        var wait = has(state.awaiting, entry.id) ? state.awaiting[entry.id] : null;
        if (s.present === true && wait) {
            if (!wait.seen) storeState(STARTS, entry.id, false);
            wait.seen = true;
            // A claim needs a finished quest, so this covers claimed ones too.
            if (s.finished === true) wait.over = true;
        }
        if (s.present !== false) {
            if (wait) wait.lost = false;
            delete state.absentSince[entry.id];
            return;
        }
        noteAbsent(entry.id);
        if (wait) wait.lost = isGone(entry);
        // Gone after it was finished: that run is over and the next may start.
        if (wait && wait.over && isGone(entry)) delete state.awaiting[entry.id];
        dropClaimed(entry.id);
        dropRetries(entry.id + ':', entry.id + ':' + START + ':');
    }

    function dropClaimed(id) {
        for (var key in state.claimed) {
            if (has(state.claimed, key) && state.claimed[key] === id) delete state.claimed[key];
        }
    }

    // Reports once that an awaited quest is not started again by itself.
    function warnBlocked(entry, wait, what) {
        wait.warned = true;
        S.kernel.warn('quests', 'quest ' + nameOf(entry) + ': ' + what +
            '; not started again until it is switched off and on');
    }

    // What is known of a start whose quest was never seen. A start from before a
    // script reload must not read like a new send.
    function lostText(wait) {
        if (wait.restored) {
            return 'a start from before the last script reload was never seen in the quest book, ' +
                'and nothing was sent since';
        }
        return 'start sent, but the quest was not seen in ' + (START_SEEN_MS / 1000) +
            ' s (new in the quest book: ' + newInBook(wait) + ')';
    }

    // Ends the start note of an absent quest when it is spent. For plan() only: the
    // row reader shows the same state, but must change nothing.
    function endSpent(look) {
        var id = look.entry.id;
        if (look.s.present !== false || !has(state.awaiting, id)) return;
        var wait = state.awaiting[id];
        if (!isSpent(wait, look.row.startStock)) return;
        var what = lostText(wait);
        dropStart(id);
        S.kernel.log('quests', 'quest ' + nameOf(look.entry) + ': ' + what +
            '; no start item is left, so the next one starts it');
    }

    // Warns when the row of a plan shows that a start was lost. Kept out of the
    // row reader, so that drawing the card never uses up the one warning.
    function reportBlocked(entry, row) {
        if (!has(state.awaiting, entry.id) || row.state !== S.QuestState.Blocked) return;
        var wait = state.awaiting[entry.id];
        if (wait.warned) return;
        if (row.reason === REASON.EndNotSeen) {
            warnBlocked(entry, wait, 'left the quest pool, but was not seen finished');
        } else if (row.reason === REASON.StartNotSeen) {
            warnBlocked(entry, wait, lostText(wait));
        }
    }

    // True when a start note has nothing left to guard: its quest was never seen and
    // no start item is left. Only a stock read as 0 counts, as null is unreadable,
    // and only after the wait, as a stock read right after a send can be late.
    function isSpent(wait, stock) {
        return !wait.seen && stock === 0 && S.kernel.now() - wait.at >= START_SEEN_MS;
    }

    // State and reason of an awaited quest that reads as absent.
    function awaitedState(wait, row) {
        if (wait.over) {
            row.state = S.QuestState.Finished;
        } else if (wait.seen) {
            row.reason = REASON.EndNotSeen;
            // Until it is surely gone this may be a pool read that missed it.
            if (wait.lost) row.state = S.QuestState.Blocked;
        } else if (S.kernel.now() - wait.at < START_SEEN_MS) {
            row.state = S.QuestState.Starting;
        } else {
            row.state = S.QuestState.Blocked;
            row.reason = REASON.StartNotSeen;
        }
    }

    // State and reason of a quest that is not in the pool. A spent start note counts
    // as none, so the row is the same before and after a plan ends it.
    function absentState(entry, row) {
        if (has(state.awaiting, entry.id) && !isSpent(state.awaiting[entry.id], row.startStock)) {
            awaitedState(state.awaiting[entry.id], row);
            return;
        }
        if (row.startStock === 0) {
            row.state = S.QuestState.NoStartItem;
            return;
        }
        row.state = S.QuestState.NotStarted;
        var p = parked(retryKey(entry, START));
        if (row.startStock === null) row.reason = REASON.StockUnreadable;
        else if (p) row.reason = p.reason;
    }

    // Where a quest or sub-quest that is not surely absent stands: { state,
    // reason, bySteps }. bySteps: it runs, and its steps tell the rest. A payment
    // that is out comes before finished, so it never reads as over.
    function standing(entry, s) {
        var Q = S.QuestState;
        var claimed = isClaimed(s);
        var p;
        if (s.present !== true) {
            return { state: Q.Unknown, reason: s.problem || REASON.StateUnreadable, bySteps: false };
        }
        if (!claimed && s.paying === true) return { state: Q.Running, reason: REASON.Paying, bySteps: false };
        if (claimed || (s.finished === true && s.unread !== true)) {
            p = parkedFor(entry, CLAIM, s.key);
            return { state: Q.Finished, reason: p ? p.reason : null, bySteps: false };
        }
        if (s.unread === true) {
            p = parkedFor(entry, READ, s.key);
            return { state: Q.Unread, reason: p ? p.reason : null, bySteps: false };
        }
        if (s.problem !== null || s.running === null || s.finished === null) {
            return { state: Q.Unknown, reason: s.problem || REASON.StateUnreadable, bySteps: false };
        }
        if (s.running !== true) return { state: Q.Unknown, reason: REASON.NotRunning, bySteps: false };
        return { state: Q.Running, reason: null, bySteps: true };
    }

    // A claimed quest stays in the pool for a while and must not be claimed again.
    function isClaimed(s) {
        return s.key !== null && has(state.claimed, s.key);
    }

    // One reading of a quest and its sub-quests with the row it gives; see the
    // file header for the shape. Changes no state and logs nothing: plan() and
    // the card both use it.
    function lookAt(entry, chain) {
        var n = S.core.buffs.stock(entry.start, '');
        var look = {
            entry: entry, s: chain.main, subs: chain.subs, items: [],
            row: {
                id: entry.id, state: S.QuestState.Unknown, startStock: S.kernel.is.finite(n) ? n : null,
                steps: [], reason: null
            }
        };
        var votes = addSteps(look, entry.quest, chain.main, null);
        if (chain.main.present === false) {
            absentState(entry, look.row);
            return look;
        }
        var at = standing(entry, chain.main);
        if (at.bySteps) at = verdict(votes);
        look.row.state = at.state;
        look.row.reason = at.reason;
        return look;
    }

    // The row of a quest that has none from the last plan(), read now. For
    // ready entries only, as a quest family has no quest name to look up. Call
    // it at home and inside a read pass. It is not a reading for the start
    // guard: drawing the card must not bring a start closer.
    function readRow(entry) {
        return lookAt(entry, S.core.quests.chain(entry.quest)).row;
    }

    function claimDue(entry, s) {
        return s.present === true && s.finished === true && s.unread !== true && s.key !== null &&
            !isClaimed(s) && !parkedFor(entry, CLAIM, s.key);
    }

    function readDue(entry, s) {
        return s.present === true && s.unread === true && s.key !== null &&
            !isClaimed(s) && !parkedFor(entry, READ, s.key);
    }

    function startDue(look) {
        return look.s.present === false && isGone(look.entry) && look.row.startStock > 0 &&
            !has(state.awaiting, look.entry.id) && !parked(retryKey(look.entry, START));
    }

    function claimIfDue(entry, s, part) {
        return claimDue(entry, s) && run(entry, CLAIM, s.key, S.core.quests.claim(s.key), part);
    }

    function readIfDue(entry, s, part) {
        return readDue(entry, s) && run(entry, READ, s.key, S.core.quests.read(s.key), part);
    }

    // Claims the first finished quest of a chain. The sub-quests come depth
    // first, so from the back each one is met before the quest it belongs to.
    function claimIn(look) {
        for (var i = look.subs.length - 1; i >= 0; i--) {
            if (claimIfDue(look.entry, look.subs[i].s, look.subs[i].quest)) return true;
        }
        return claimIfDue(look.entry, look.s, look.entry.quest);
    }

    // Reads the first unread quest of a chain.
    function readIn(look) {
        if (readIfDue(look.entry, look.s, look.entry.quest)) return true;
        for (var i = 0; i < look.subs.length; i++) {
            if (readIfDue(look.entry, look.subs[i].s, look.subs[i].quest)) return true;
        }
        return false;
    }

    // Starts the first due action over all quests; true when one was queued.
    function act(looks) {
        var i;
        for (i = 0; i < looks.length; i++) {
            if (claimIn(looks[i])) return true;
        }
        for (i = 0; i < looks.length; i++) {
            if (readIn(looks[i])) return true;
        }
        for (i = 0; i < looks.length; i++) {
            if (startDue(looks[i]) && run(looks[i].entry, START, null, startDef(looks[i].entry))) return true;
        }
        return false;
    }

    // The looks of the quests that may act now. Wakes the module when the first
    // of the others may.
    function readyLooks(looks) {
        var out = [];
        var next = 0;
        for (var i = 0; i < looks.length; i++) {
            var left = settleLeft(looks[i].entry);
            if (left === 0) out.push(looks[i]);
            else next = next === 0 ? left : Math.min(next, left);
        }
        if (next > 0) S.kernel.scheduler.wake('quests', next);
        return out;
    }

    function planPass() {
        if (held()) return;
        var on = S.modules.quests.questsOn();
        var looks = [];
        var rows = [];
        for (var i = 0; i < on.length; i++) {
            var chain = S.core.quests.chain(on[i].quest);
            track(on[i], chain.main);
            var look = lookAt(on[i], chain);
            look.gone = isGone(on[i]);
            endSpent(look);
            reportBlocked(on[i], look.row);
            rows.push(look.row);
            looks.push(look);
        }
        state.rows = rows;
        callWork('sync', [looks]);
        var ready = readyLooks(looks);
        if (rows.length === 0 || act(ready)) return;
        callWork('plan', [ready, { run: run, parked: waitOf, resting: ready.length < looks.length }]);
    }

    // One read pass, so all quests of a plan are judged on the same pool.
    function plan() {
        S.kernel.hostRead.pass(planPass);
    }

    function isReady(ctx) {
        if (!ctx || !ctx.zone || ctx.zone.isHome !== true) return false;
        if (S.modules.quests.questsOn().length === 0) return false;
        return !held();
    }

    // What the last plan() saw: { hold, rows }. A row is { id, state,
    // startStock, steps, reason }. startStock is null when the star menu could
    // not be read. A step is { kind, item, amount, open, blocked, done, part,
    // state, listed, work, idx, rule, tasks, refill }: done how much of the amount is there, part the name
    // of the sub-quest it belongs to, null for the main quest's own steps. On a
    // step that waits for a sub-quest, state is the S.QuestState of that quest,
    // null when the step is closed or the quest absent, and listed tells that
    // the quest's steps follow. work is filled by S.modules.quests.work only.
    // idx is the step's trigger index, rule what an adventure step accepts, null
    // for every other kind and when unreadable. tasks is true on a specialist step
    // that counts tasks. refill is the deposit a step to use refills names, as
    // S.modules.quests.refillOf answers it.
    // hold is asked live, because a held module does not plan; its rows are then
    // the last ones seen.
    function status() {
        return { hold: held(), rows: state.rows.slice() };
    }

    // True when the quest's own switch is stored as off, whatever the module's
    // switch says. Settings that cannot be read say nothing.
    function isSwitchedOff(id) {
        var stored = S.kernel.settings.read('quests');
        return !!stored && !(stored.quests && stored.quests[id] === true);
    }

    // Any settings change drops queued work and the module's production needs;
    // plan() derives both again. A quest that no longer runs also loses its
    // waits, its absent readings and its row. Its start note, the stored one
    // included, goes only with its own switch: the module being off does not tell
    // what became of a start. Any settings apply while that switch is off clears it.
    function applySettings() {
        S.kernel.queue.cancelByModule('quests');
        S.core.production.demand.dropOwner('quests');
        var on = S.modules.quests.questsOn();
        var keep = {};
        var i;
        for (i = 0; i < on.length; i++) keep[on[i].id] = true;
        var list = S.modules.quests.LIST;
        for (i = 0; i < list.length; i++) {
            if (has(keep, list[i].id)) continue;
            if (isSwitchedOff(list[i].id)) {
                dropStart(list[i].id);
                callWork('forget', [list[i].id]);
            }
            delete state.absentSince[list[i].id];
            dropRetries(list[i].id + ':');
        }
        var rows = [];
        for (i = 0; i < state.rows.length; i++) {
            if (has(keep, state.rows[i].id)) rows.push(state.rows[i]);
        }
        state.rows = rows;
    }

    if (S.kernel.lifecycle && S.kernel.lifecycle.applySettings) {
        S.kernel.lifecycle.applySettings.quests = applySettings;
    }

    // The stored settings carry every switch from the first run on. Stored
    // starts are awaited again whatever the switches say: a restored backup may
    // have another quest switched off, and that tells nothing about the start.
    function boot() {
        S.kernel.settings.seed('quests', S.modules.quests.defaultSettings);
        var starts = storedState(STARTS);
        var list = S.modules.quests.LIST;
        for (var i = 0; i < list.length; i++) {
            if (starts[list[i].id] === true) noteStart(list[i].id, null, true);
        }
    }

    var surface = S.modules.quests.surface || {};

    S.modules.quests.STATE_NS      = STATE_NS;
    S.modules.quests.RETRY_MS      = RETRY_MS;
    S.modules.quests.HOLD_MS       = HOLD_MS;
    S.modules.quests.SETTLE_MS     = SETTLE_MS;
    S.modules.quests.START_SEEN_MS = START_SEEN_MS;
    S.modules.quests.ABSENT_MS     = ABSENT_MS;
    S.modules.quests.REASON        = REASON;
    S.modules.quests.status        = status;
    S.modules.quests.readRow       = readRow;
    S.modules.quests.storedState   = storedState;
    S.modules.quests.storeState    = storeState;
    S.modules.quests.applySettings = applySettings;

    S.kernel.register({
        id:       'quests',
        priority: S.Priority.Idle,
        homeOnly: true,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        ui:       surface.ui,
        menu:     surface.menu
    });

}(Steward));
