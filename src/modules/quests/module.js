/*
 * Quests module.
 *
 * Runs the home-island quests the user switched on: starts each one from its
 * start item in the star menu, reads it, and claims it once it is finished.
 * While start items last a quest starts again after each claim. Every quest is
 * off by default, and a quest that is not switched on is never touched. The
 * module adds no host access of its own; everything goes through S.core.
 *
 * Cadence: there is no timer. Each plan() reads where every switched-on quest
 * stands and starts at most one action, over all quests in this order: claim,
 * read, start. The busy contract keeps a single action in flight. With nothing
 * of that due, S.modules.quests.work (when present) does the quest's steps.
 *
 * A start spends an item, so it is guarded twice. It happens only when the
 * quest is surely absent (an unreadable pool is never "absent"), checked again
 * right before the send. And from the moment a start goes out the quest is
 * awaited: it is not started again until it was seen in the pool and has left
 * it. A quest that never shows up is reported as blocked instead of costing a
 * second item. The note is written by the send itself, so it also holds when
 * the action is cancelled or dropped and never reports back. Only a send that
 * says it made no host call takes the note back: a host call that failed or
 * threw may still have spent the item.
 *
 * A failed action waits RETRY_MS. A refusal that only means a read failed
 * waits HOLD_MS and is logged at debug level only. All of this is memory only:
 * after a script reload the quest pool is the only record.
 *
 * autoTSO starts and claims the same quests, so while the foreign gate holds
 * S.ForeignHold.Quests the module does nothing.
 *
 * Every settings apply cancels the module's queued work, so an action queued
 * for a quest that was just switched off never runs; the next plan() picks
 * again from the current settings.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it a dashboard.js would
 * load first, then list.js, this file, settings.js, and then ui.js and work.js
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
    // How long a started quest may take to show in the quest pool.
    var START_SEEN_MS = 120000;

    // core/actions.js wraps a refusal on a retry's precheck in this prefix.
    var RETRY_REFUSED = 'retry refused: ';

    // The texts a row or a step gives as its reason; the only copy.
    var REASON = {
        NotSupported:     'Not supported yet',
        UnknownStep:      'Unknown step',
        StepUnreadable:   'Step status unreadable',
        StartNotSeen:     'Start sent, quest not seen',
        StockUnreadable:  'Start items unreadable',
        NotRunning:       'Quest is not running',
        StateUnreadable:  'Quest state unreadable'
    };

    // The actions, as retry keys and log words.
    var CLAIM = 'claim';
    var READ = 'read';
    var START = 'start';

    // Module-private state. Persists across ticks but not across reboots.
    var state = {
        // Retry key -> { until, reason }.
        retries: {},
        // Quest id -> { at, seen, warned } from the start sent for it.
        awaiting: {},
        // Quest id -> uid key of its claimed quest while that is in the pool.
        claimed: {},
        rows: []
    };

    function has(obj, key) {
        return S.kernel.is.has(obj, key);
    }

    function held() {
        return S.kernel.foreign.held(S.ForeignHold.Quests);
    }

    function nameOf(entry) {
        return S.core.locale.named('QUL', entry.quest) + ' [' + entry.id + ']';
    }

    // The retry key of an action. A read or claim belongs to one quest object
    // (its uid key), a start to the list entry.
    function retryKey(entry, action, key) {
        return entry.id + ':' + action + ':' + (key || '');
    }

    // The running wait of an action, or null.
    function parked(rkey) {
        if (!has(state.retries, rkey)) return null;
        if (state.retries[rkey].until > S.kernel.now()) return state.retries[rkey];
        delete state.retries[rkey];
        return null;
    }

    function park(rkey, ms, reason) {
        state.retries[rkey] = { until: S.kernel.now() + ms, reason: reason };
    }

    function dropRetries(prefix) {
        for (var k in state.retries) {
            if (has(state.retries, k) && k.indexOf(prefix) === 0) delete state.retries[k];
        }
    }

    // True when a refusal only means that a read failed.
    function isReadRefusal(reason) {
        if (typeof reason !== 'string') return false;
        if (reason.indexOf(RETRY_REFUSED) === 0) reason = reason.substring(RETRY_REFUSED.length);
        return S.kernel.read.isReadRefusal(reason);
    }

    function onDone(entry, action, key) {
        var rkey = retryKey(entry, action, key);
        return function (result) {
            var status = result && result.status;
            var reason = (result && (result.reason || result.status)) || 'no result';
            if (status === S.ActionResult.Verified) {
                delete state.retries[rkey];
                if (action === CLAIM) state.claimed[entry.id] = key;
                S.kernel.log('quests', 'quest ' + nameOf(entry) + ': ' + action + ' done');
                // Skips the wait for the next regular tick; the busy contract
                // still spaces the actions.
                S.kernel.scheduler.wake('quests', 0);
                return;
            }
            // The gate holds the whole module, so no wait of its own is needed.
            if (reason === S.kernel.foreign.HELD) return;
            var soft = isReadRefusal(reason);
            var ms = soft ? HOLD_MS : RETRY_MS;
            park(rkey, ms, reason);
            var msg = 'quest ' + nameOf(entry) + ': ' + action + ' not done (' + reason + '), next look in ' +
                (ms / 1000) + ' s';
            if (status === S.ActionResult.Failed && !soft) S.kernel.warn('quests', msg);
            else S.kernel.debug('quests', msg);
        };
    }

    // Runs one action. True when it was queued.
    function run(entry, action, key, def) {
        // The core read and claim defs ask no gate, as adventures use them too.
        def.heldByForeign = S.ForeignHold.Quests;
        var started = false;
        try {
            started = S.core.actions.attempt(def, onDone(entry, action, key)) === true;
        } catch (e) {
            S.kernel.error('quests', 'quest ' + nameOf(entry) + ': ' + action + ' threw:', e);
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
            state.awaiting[entry.id] = { at: S.kernel.now(), seen: false, warned: false };
            var sent = send(base);
            // Any other answer, or a throw, leaves open whether the packet went out.
            if (sent === S.core.actions.NOT_SENT) delete state.awaiting[entry.id];
            return sent;
        };
        return def;
    }

    // Why a step does not move, or null when it is done or can be worked on.
    function blockedReason(step) {
        if (step.open === false) return null;
        if (step.kind === S.QuestStep.Unknown) return REASON.UnknownStep;
        if (step.open !== true) return REASON.StepUnreadable;
        var work = S.modules.quests.work;
        if (work && work.canDo(step) === true) return null;
        return REASON.NotSupported;
    }

    function stepRows(steps) {
        var out = [];
        for (var i = 0; steps && i < steps.length; i++) {
            var st = steps[i];
            out.push({
                kind: st.kind, item: st.item, amount: st.amount, open: st.open, blocked: blockedReason(st)
            });
        }
        return out;
    }

    // The reason the row of a running quest is blocked, or null while at least
    // one step can be worked on or nothing is left to do.
    function rowBlock(steps) {
        var first = null;
        for (var i = 0; i < steps.length; i++) {
            if (steps[i].open === false) continue;
            if (steps[i].blocked === null) return null;
            if (first === null) first = steps[i].blocked;
        }
        return first;
    }

    // Brings the memory of one quest in line with what the pool shows.
    function track(entry, s) {
        var wait = has(state.awaiting, entry.id) ? state.awaiting[entry.id] : null;
        if (s.present === true && wait) wait.seen = true;
        if (s.present !== false) return;
        // Gone after it was seen: that run is over and the next may start.
        if (wait && wait.seen) delete state.awaiting[entry.id];
        delete state.claimed[entry.id];
        dropRetries(entry.id + ':' + CLAIM + ':');
        dropRetries(entry.id + ':' + READ + ':');
    }

    // State and reason of a quest that is surely not in the pool.
    function absentState(entry, row) {
        if (has(state.awaiting, entry.id)) {
            var wait = state.awaiting[entry.id];
            if (S.kernel.now() - wait.at < START_SEEN_MS) {
                row.state = S.QuestState.Starting;
                return;
            }
            row.state = S.QuestState.Blocked;
            row.reason = REASON.StartNotSeen;
            if (!wait.warned) {
                wait.warned = true;
                S.kernel.warn('quests', 'quest ' + nameOf(entry) + ': start sent, but the quest was not seen in ' +
                    (START_SEEN_MS / 1000) + ' s; not started again until it is switched off and on');
            }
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

    // State and reason of a quest that is in the pool.
    function presentState(entry, s, row) {
        var p = null;
        if (isClaimed(entry, s) || (s.finished === true && s.unread !== true)) {
            row.state = S.QuestState.Finished;
            p = parked(retryKey(entry, CLAIM, s.key));
        } else if (s.unread === true) {
            row.state = S.QuestState.Unread;
            p = parked(retryKey(entry, READ, s.key));
        } else if (s.problem !== null || s.running === null) {
            row.reason = s.problem || REASON.StateUnreadable;
        } else if (s.running !== true) {
            row.reason = REASON.NotRunning;
        } else {
            row.reason = rowBlock(row.steps);
            row.state = row.reason === null ? S.QuestState.Running : S.QuestState.Blocked;
        }
        if (p) row.reason = p.reason;
    }

    // A claimed quest stays in the pool for a while and must not be claimed again.
    function isClaimed(entry, s) {
        return s.key !== null && has(state.claimed, entry.id) && state.claimed[entry.id] === s.key;
    }

    function rowOf(entry, s) {
        var n = S.core.buffs.stock(entry.start, '');
        var row = {
            id: entry.id, state: S.QuestState.Unknown, startStock: S.kernel.is.finite(n) ? n : null,
            steps: stepRows(s.steps), reason: null
        };
        if (s.present === false) absentState(entry, row);
        else if (s.present === true) presentState(entry, s, row);
        else row.reason = s.problem || REASON.StateUnreadable;
        return row;
    }

    function claimDue(look) {
        var s = look.s;
        return s.present === true && s.finished === true && s.unread !== true && s.key !== null &&
            !isClaimed(look.entry, s) && !parked(retryKey(look.entry, CLAIM, s.key));
    }

    function readDue(look) {
        var s = look.s;
        return s.present === true && s.unread === true && s.key !== null &&
            !isClaimed(look.entry, s) && !parked(retryKey(look.entry, READ, s.key));
    }

    function startDue(look) {
        return look.s.present === false && look.row.startStock > 0 &&
            !has(state.awaiting, look.entry.id) && !parked(retryKey(look.entry, START));
    }

    // Starts the first due action over all quests; true when one was queued.
    function act(looks) {
        var i;
        for (i = 0; i < looks.length; i++) {
            if (claimDue(looks[i]) &&
                run(looks[i].entry, CLAIM, looks[i].s.key, S.core.quests.claim(looks[i].s.key))) return true;
        }
        for (i = 0; i < looks.length; i++) {
            if (readDue(looks[i]) &&
                run(looks[i].entry, READ, looks[i].s.key, S.core.quests.read(looks[i].s.key))) return true;
        }
        for (i = 0; i < looks.length; i++) {
            if (startDue(looks[i]) && run(looks[i].entry, START, null, startDef(looks[i].entry))) return true;
        }
        return false;
    }

    function planPass() {
        if (held()) return;
        var on = S.modules.quests.questsOn();
        var looks = [];
        var rows = [];
        for (var i = 0; i < on.length; i++) {
            var s = S.core.quests.state(on[i].quest);
            track(on[i], s);
            var row = rowOf(on[i], s);
            rows.push(row);
            looks.push({ entry: on[i], s: s, row: row });
        }
        state.rows = rows;
        if (rows.length === 0 || act(looks)) return;
        if (S.modules.quests.work) S.modules.quests.work.plan(rows);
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
    // startStock, steps, reason }, a step { kind, item, amount, open, blocked }.
    // startStock is null when the star menu could not be read. hold is asked
    // live, because a held module does not plan; its rows are then the last
    // ones seen.
    function status() {
        return { hold: held(), rows: state.rows.slice() };
    }

    // Any settings change drops queued work and the module's production needs;
    // plan() derives both again. A quest that is now off also loses its start
    // note, its waits and its row.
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
            delete state.awaiting[list[i].id];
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

    // Writes the defaults when nothing is stored or a default key is missing,
    // so the stored settings carry every switch. A stored value always wins.
    function boot() {
        var defaults = S.modules.quests.defaultSettings;
        var stored = S.kernel.settings.read('quests') || {};
        for (var key in defaults) {
            if (has(defaults, key) && !has(stored, key)) {
                S.kernel.settings.write('quests', S.modules.quests.readSettings());
                return;
            }
        }
    }

    var surface = S.modules.quests.surface || {};

    S.modules.quests.RETRY_MS      = RETRY_MS;
    S.modules.quests.HOLD_MS       = HOLD_MS;
    S.modules.quests.START_SEEN_MS = START_SEEN_MS;
    S.modules.quests.REASON        = REASON;
    S.modules.quests.status        = status;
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
