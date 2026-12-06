/*
 * Mail module.
 *
 * Opens the home-island mails whose type the user switched on: collect types
 * (loot, geologist finds, adventure loot, gifts) are collected and dismissed,
 * the delete-only type (battle reports) is deleted. Every type is off by
 * default. Only the kinds S.core.mail.openable() lists can ever be picked, so
 * trades, invites, mails written by players and unknown types are never
 * touched. The module adds no host access of its own; everything goes
 * through S.core.mail.
 *
 * Cadence: there is no timer. Each plan() asks S.core.mail.refresh() for a
 * header list no older than POLL_MS (core itself spaces header requests),
 * then re-reads headers(). It acts only on a complete read: a partial list
 * may hide a mail that changes what a batch would hold.
 *
 * Each candidate is first asked of S.core.mail.dismissRefusal(id), core's
 * own per-mail rule, so one refused mail never blocks a whole batch. Up to
 * BATCH_MAX ids then go out as one S.core.mail.dismiss(ids) def through
 * S.core.actions.attempt; the busy contract keeps a single def in flight.
 *
 * A refused or failed mail is parked in a memory-only retry table for
 * RETRY_MS. A hold (the game's mail window is open, or a read refusal)
 * parks the whole module for HOLD_MS and is logged at debug only; a retry
 * that core refused for a hold reason counts as a hold too. The window is
 * read before a def starts, so an open window never reaches the action log.
 *
 * Home island only. Each opened mail is logged at info level with its kind,
 * raw type number and sender id; the sender name and subject are never read.
 * Every settings apply cancels the module's queued work, so a delete queued
 * before its switch went off never runs; the next plan() picks again from the
 * current settings. The module's card lives on the Collect tab.
 *
 * Bundle place: modules load in directory then file name order, so mail/
 * sits after geologists/ and before mining/; inside it this file loads
 * first, then settings.js, then ui.js. Names from the other files are read
 * through S.modules.mail.* at call time.
 */

(function (S) {

    if (!S.modules.mail) S.modules.mail = {};

    // Oldest header list plan() acts on.
    var POLL_MS = 60000;
    // How long a refused or failed mail waits before it is tried again.
    var RETRY_MS = 600000;
    // How long a hold (mail window open, unreadable state) parks the module.
    var HOLD_MS = 30000;
    // Ids per dismiss; core's own cap still applies.
    var BATCH_MAX = 10;

    // core/actions.js wraps a refusal on a retry's precheck in this prefix.
    var RETRY_REFUSED = 'retry refused: ';

    // Module-private state. Persists across ticks but not across reboots.
    var state = {
        // Mail id -> time from which it may be tried again.
        retries: {},
        holdUntil: 0,
        hold: null
    };

    // Read through the module object at call time so tests can replace it.
    function now() {
        return S.modules.mail.now();
    }

    function kindsOn() {
        return S.modules.mail.kindsOn();
    }

    function kindName(kind) {
        return S.kernel.enumKey(S.MailKind, kind) || kind;
    }

    function plural(n, word) {
        return S.kernel.text.plural(n, word);
    }

    // The hold reason behind a refusal, or null when it is no hold.
    function holdOf(reason) {
        if (S.core.mail.isHold(reason)) return reason;
        if (typeof reason === 'string' && reason.indexOf(RETRY_REFUSED) === 0) {
            var rest = reason.substring(RETRY_REFUSED.length);
            if (S.core.mail.isHold(rest)) return rest;
        }
        return null;
    }

    function setHold(why) {
        state.holdUntil = now() + HOLD_MS;
        state.hold = why;
        S.kernel.debug('mail', 'held (' + why + '), next try in ' + (HOLD_MS / 1000) + ' s');
    }

    // The hold the game's mail window puts on a dismiss, or null. Core's
    // dismissRefusal() skips the window on purpose, so without this check a
    // dismiss would start and its precheck refusal would reach the action
    // log as a warning on every HOLD_MS while the player reads mail.
    function windowHold() {
        var w = S.core.mail.windowOpen();
        if (!S.kernel.read.isOk(w)) return S.core.mail.WINDOW_UNREADABLE;
        return w.value === true ? S.core.mail.HELD : null;
    }

    function park(picked) {
        var at = now() + RETRY_MS;
        for (var i = 0; i < picked.length; i++) state.retries[picked[i].id] = at;
    }

    function isReady(ctx) {
        if (!ctx || !ctx.zone || ctx.zone.isHome !== true) return false;
        if (kindsOn().length === 0) return false;
        return now() >= state.holdUntil;
    }

    function onDone(picked) {
        return function (result) {
            var status = result && result.status;
            var reason = (result && (result.reason || result.status)) || 'no result';
            if (status === S.ActionResult.Verified) {
                state.holdUntil = 0;
                state.hold = null;
                for (var i = 0; i < picked.length; i++) {
                    var m = picked[i];
                    delete state.retries[m.id];
                    var verb = S.core.mail.deleteOnly(m.kind) ? 'deleted' : 'collected';
                    S.kernel.log('mail', verb + ' mail ' + m.id + ': ' + kindName(m.kind) +
                                 ' (type ' + m.type + '), sender ' + m.senderId);
                }
                // The busy contract still spaces the defs; this only skips
                // the wait for the next regular tick.
                S.kernel.scheduler.wake('mail', 0);
                return;
            }
            var why = holdOf(result && result.reason);
            if (why) {
                setHold(why);
                return;
            }
            park(picked);
            var msg = 'could not open ' + plural(picked.length, 'mail') + ' (' + reason +
                      '), retry in ' + (RETRY_MS / 1000) + ' s';
            if (status === S.ActionResult.Failed) S.kernel.warn('mail', msg);
            else S.kernel.debug('mail', msg);
        };
    }

    function plan() {
        var on = kindsOn();
        if (on.length === 0) return;

        var rr = S.core.mail.refresh({ maxAgeMs: POLL_MS });
        if (rr === S.core.mail.REFRESH.Queued) return;

        var r = S.core.mail.headers();
        if (!S.kernel.read.isOk(r)) return;
        var list = r.value;

        // Forget retry entries of mails that are gone.
        var present = {};
        for (var p = 0; p < list.length; p++) present[list[p].id] = true;
        for (var id in state.retries) {
            if (state.retries.hasOwnProperty(id) && !present.hasOwnProperty(id)) delete state.retries[id];
        }

        var max = Math.min(BATCH_MAX, S.core.mail.DISMISS_MAX);
        var at = now();
        var picked = [];
        for (var i = 0; i < list.length && picked.length < max; i++) {
            var h = list[i];
            if (on.indexOf(h.kind) < 0) continue;
            if (state.retries.hasOwnProperty(h.id)) {
                if (state.retries[h.id] > at) continue;
                delete state.retries[h.id];
            }
            var why = S.core.mail.dismissRefusal(h.id);
            if (why !== null && why !== undefined) {
                if (holdOf(why)) {
                    setHold(holdOf(why));
                    return;
                }
                state.retries[h.id] = at + RETRY_MS;
                S.kernel.debug('mail', 'mail ' + h.id + ' (' + kindName(h.kind) + ' type ' + h.type +
                               ') skipped: ' + why + ', retry in ' + (RETRY_MS / 1000) + ' s');
                continue;
            }
            picked.push({ id: h.id, type: h.type, kind: h.kind, senderId: h.senderId });
        }
        if (picked.length === 0) return;

        var held = windowHold();
        if (held) {
            setHold(held);
            return;
        }

        var ids = [];
        for (var k = 0; k < picked.length; k++) ids.push(picked[k].id);
        var started = false;
        try {
            started = S.core.actions.attempt(S.core.mail.dismiss(ids), onDone(picked));
        } catch (e) {
            S.kernel.error('mail', 'dismiss of ' + ids.join(',') + ' threw:', e);
        }
        if (!started) {
            park(picked);
            S.kernel.debug('mail', 'dismiss of ' + ids.join(',') + ' did not start, retry in ' +
                           (RETRY_MS / 1000) + ' s');
        }
    }

    function status() {
        return { hold: state.holdUntil > now() ? state.hold : null };
    }

    // Any settings change drops queued work, so a mail whose switch just
    // went off is never opened by a def queued before; plan() re-picks.
    function applySettings() {
        if (S.kernel.queue && S.kernel.queue.cancelByModule) S.kernel.queue.cancelByModule('mail');
    }

    if (S.kernel.lifecycle && S.kernel.lifecycle.applySettings) {
        S.kernel.lifecycle.applySettings.mail = applySettings;
    }

    // Writes the defaults when nothing is stored or a default key is
    // missing, so the stored settings carry `enabled` and the kernel shows
    // the tile switch and quick toggle. A stored value always wins.
    function seedSettings() {
        var defaults = S.modules.mail.defaultSettings;
        var stored = S.kernel.settings.read('mail');
        if (!stored) {
            S.kernel.settings.write('mail', S.modules.mail.readSettings());
            return;
        }
        var missing = false;
        for (var key in defaults) {
            if (defaults.hasOwnProperty(key) && !stored.hasOwnProperty(key)) missing = true;
        }
        if (missing) S.kernel.settings.write('mail', S.modules.mail.readSettings());
    }

    function boot() {
        seedSettings();
    }

    S.modules.mail.POLL_MS       = POLL_MS;
    S.modules.mail.RETRY_MS      = RETRY_MS;
    S.modules.mail.HOLD_MS       = HOLD_MS;
    S.modules.mail.BATCH_MAX     = BATCH_MAX;
    S.modules.mail.now           = function () { return S.kernel.now(); };
    S.modules.mail.status        = status;
    S.modules.mail.applySettings = applySettings;

    S.kernel.register({
        id:       'mail',
        priority: S.Priority.Idle,
        homeOnly: true,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        // Hooks are wrapped in closures so they resolve S.modules.mail.* at
        // call time: ui.js loads after this file, so a direct reference here
        // would be undefined and validateUi would reject the spec. No side
        // column: the card sits below the collect module on the Collect tab.
        ui: {
            tab: 'buildings',
            section: {
                id:      'mail',
                title:   'Mail',
                heading: 'Mail',
                icon:    '✉',
                render: function ($main, h) {
                    if (S.modules.mail.render) S.modules.mail.render($main, h);
                },
                tiles: function (h) {
                    return S.modules.mail.tiles ? S.modules.mail.tiles(h) : [];
                }
            }
        }
    });

}(Steward));
