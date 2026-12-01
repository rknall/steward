/*
 * Scheduler.
 *
 * Cooperative round-robin within priority tiers. On every tick:
 *   - build context (zone, time, session flags)
 *   - for each tier (Critical → Normal → Idle), advance the per-tier cursor
 *     and call isReady → plan on each module starting from cursor offset
 *   - drain the queue (FIFO with per-task delay)
 *
 * Each plan() runs inside one host read pass (isReady does not), so a module
 * plans from one consistent set of reads. ctx.zone carries the zone view's
 * state; isHome and isAdventure are true only when that view is ok.
 *
 * ctx.zone.homeReady is true only while the home map is loaded and has stayed
 * loaded for the settle window (zone.homeHold() is null); ctx.zone.homeHold
 * carries the reason otherwise. A module registered homeOnly gets neither
 * isReady nor plan, from a tick or a wake, until home is ready, and the queue
 * drops its pending entries at fire time while home is held. Each change of
 * that state is logged once, and only when a homeOnly module is registered.
 *
 * While the client reports a lost server connection (zone.connectionLost()),
 * no module gets isReady or plan, from a tick or a wake, and the queue fires
 * nothing, since every send would fail. One line marks each change of that
 * state. A missing or unreadable flag counts as connected, so a client build
 * without it never freezes steward. ctx.session.connectionLost carries it.
 *
 * isReady/plan throws are caught and logged — never propagate to the kernel
 * tick. A misbehaving module does not stop the system.
 *
 * Between ticks a module may ask for one extra plan() with wake(id, delayMs). A
 * wake runs on its own timer and touches no cursor, no tickCount, no tick timer
 * and no other module, so the others keep their tick. It obeys the same busy
 * contract as a tick and ends with a drain, whose pending gap it cannot shorten.
 * A module keeps a chain going by asking again from plan(); the next tick picks
 * up a chain that ended. stop() clears pending wakes, so none survives a kernel
 * Pause or a reload.
 *
 * The tick always reschedules, even when its body throws: each tier is walked
 * in its own try, and the next tick is armed from a finally. The tick writes a
 * heartbeat at most every HEARTBEAT_MS and a gap WARN when the timer was held
 * (e.g. by a locked or disconnected session). A missing heartbeat in the log
 * therefore means the timer itself stopped. The heartbeat's busy list comes from
 * busyModules(), the same read a module uses to see other modules' queue work.
 */

(function (S) {

    var state = {
        running:         false,
        tickIntervalMs:  S.kernel.TIMEOUTS.TICK_INTERVAL_MS,
        tickCount:       0,
        timer:           null,
        cursors:         {},     // { priority: number }
        wakes:           {},     // { moduleId: { timer, due } }
        lastTickAt:      null,   // start of the last tick, for the gap check
        lastHeartbeatAt: null,   // last heartbeat line
        homeReady:       null,   // last logged home gate state; null before the first
        connectionLostAt: null   // start of the current connection hold; null while connected
    };

    // The one home rule for the scheduler gate and the queue check: the zone
    // helper's reason, or null when home is ready. A missing helper or a throw
    // is a hold, never ready on a fault.
    function zoneHomeHold() {
        try {
            if (!S.core.zone || typeof S.core.zone.homeHold !== 'function') return 'zone helper missing';
            return S.core.zone.homeHold();
        } catch (e) {
            return 'home check threw';
        }
    }

    // The connection rule for the scheduler gate and the queue: true only when
    // the zone helper reports a lost connection. Unlike zoneHomeHold() this is
    // fail-open: a missing helper or a throw counts as connected, so a client
    // build without the flag never holds steward forever.
    function connectionHeld() {
        try {
            if (!S.core || !S.core.zone || typeof S.core.zone.connectionLost !== 'function') return false;
            return S.core.zone.connectionLost() === true;
        } catch (e) {
            return false;
        }
    }

    // One line when the hold starts and one when it ends, whichever of the
    // scheduler or the queue reads the change first.
    function noteConnection(lost) {
        try {
            if (lost) {
                if (state.connectionLostAt !== null) return;
                state.connectionLostAt = S.kernel.now();
                S.kernel.warn('scheduler', 'connection lost: holding all modules and the queue');
            } else {
                if (state.connectionLostAt === null) return;
                var since = state.connectionLostAt;
                state.connectionLostAt = null;
                S.kernel.log('scheduler', 'connection restored after ' + S.kernel.text.seconds(S.kernel.now() - since) +
                    ' s: modules and queue resume');
            }
        } catch (e) { /* logging never stops the tick */ }
    }

    // The live connection state; also records and logs its changes.
    function connectionLost() {
        var lost = connectionHeld();
        noteConnection(lost);
        return lost;
    }

    function buildContext() {
        var ctx = {
            now:     S.kernel.now(),
            tick:    state.tickCount,
            zone:    { id: null, isHome: false, isAdventure: false, isFriend: false,
                       homeReady: false, homeHold: null },
            session: { connectionLost: false }
        };
        try {
            ctx.session.connectionLost = connectionLost();
        } catch (e) {
            ctx.session.connectionLost = false;
        }
        try {
            // Read before the view, so a view fault still leaves a reason.
            var hold = zoneHomeHold();
            ctx.zone.homeHold = hold;
            ctx.zone.homeReady = hold === null;
            if (S.core.zone && typeof S.core.zone.view === 'function') {
                // One readiness-aware read: while the client loads a zone the
                // raw members may still describe the previous one, so isHome
                // and isAdventure hold only when the view is ok.
                var v = S.core.zone.view();
                var ok = S.kernel.read.isOk(v);
                ctx.zone.state = v.state;
                ctx.zone.id = v.value ? v.value.id : null;
                ctx.zone.isHome = ok && v.value.home === true;
                ctx.zone.isAdventure = ok && v.value.adventure === true;
            } else if (S.core.zone && typeof S.core.zone.id === 'function') {
                ctx.zone.id = S.core.zone.id();
                ctx.zone.isHome = S.core.zone.isHome();
                ctx.zone.isAdventure = typeof S.core.zone.isAdventure === 'function'
                    ? S.core.zone.isAdventure() : false;
            }
        } catch (e) {
            S.kernel.warn('scheduler', 'buildContext: zone read failed:', e);
        }
        return ctx;
    }

    function safeIsReady(mod, ctx) {
        try {
            return mod.isReady(ctx) === true;
        } catch (e) {
            S.kernel.warn('scheduler', mod.id, 'isReady threw:', e, '— treated as false');
            return false;
        }
    }

    function safePlan(mod, ctx) {
        // Set the kernel-internal "current module" pointer so queue.add can
        // tag enqueued actions with this module's id. This is single-threaded
        // JS — no concurrency to worry about.
        S.kernel._currentModule = mod.id;
        try {
            // One read pass per plan: every host list the module reads is
            // read once, so all its decisions see the same facts.
            S.kernel.hostRead.pass(function () { mod.plan(ctx); });
        } catch (e) {
            S.kernel.error('scheduler', mod.id, 'plan threw:', e);
        }
        S.kernel._currentModule = null;
    }

    // A homeOnly module waits for a loaded, settled home island.
    function homeGated(mod, ctx) {
        return mod.homeOnly === true && ctx.zone.homeReady !== true;
    }

    function anyHomeOnly() {
        var mods = S.kernel.registry.list();
        for (var i = 0; i < mods.length; i++) {
            if (mods[i].homeOnly === true) return true;
        }
        return false;
    }

    // One line on the first context and on each flip of homeReady, so the log
    // says why home-only modules are quiet without a line per tick.
    function noteHomeGate(ctx) {
        try {
            if (!anyHomeOnly()) return;
            var ready = ctx.zone.homeReady === true;
            if (state.homeReady === ready) return;
            state.homeReady = ready;
            if (ready) S.kernel.log('scheduler', 'home ready: home-only modules run');
            else S.kernel.log('scheduler', 'home-only modules held: ' + ctx.zone.homeHold);
        } catch (e) { /* logging never stops the tick */ }
    }

    // The live home hold of one module: null unless it is registered homeOnly.
    function homeHeld(moduleId) {
        var mod = S.kernel.registry.get(moduleId);
        if (!mod || mod.homeOnly !== true) return null;
        return zoneHomeHold();
    }

    function walkTier(priority, ctx) {
        var inTier = S.kernel.registry.byTier(priority);
        if (inTier.length === 0) return;
        var cursor = state.cursors[priority] || 0;
        if (cursor >= inTier.length) cursor = 0;
        for (var offset = 0; offset < inTier.length; offset++) {
            var idx = (cursor + offset) % inTier.length;
            var mod = inTier[idx];
            // Module busy contract: skip plan() while the module has pending
            // or in-flight queue work. Prevents accumulation when drainage is
            // slower than tick rate (e.g. user has a host modal open).
            // See docs/SCHEDULER.md "Module busy contract".
            if (S.kernel.queue.isModuleBusy(mod.id)) continue;
            if (homeGated(mod, ctx)) continue;
            if (safeIsReady(mod, ctx)) safePlan(mod, ctx);
        }
        state.cursors[priority] = (cursor + 1) % inTier.length;
    }

    function drainQueue() {
        try {
            if (S.kernel.queue && typeof S.kernel.queue.drain === 'function') {
                S.kernel.queue.drain();
            }
        } catch (e) {
            S.kernel.error('scheduler', 'queue.drain threw:', e);
        }
    }

    // A tick body throw would repeat on every tick, so it writes one line per
    // LOG_REPEAT_MS with a count of the lines held back. The limiter never
    // throws, so logging cannot stop the tick.
    var tickThrewNote = S.kernel.log.limited(function () { return S.kernel.TIMEOUTS.LOG_REPEAT_MS; });

    function noteTickThrew(err) {
        tickThrewNote('error', 'scheduler', 'tick threw', err);
    }

    // A tick far later than its interval means the host held the timer. The
    // stamp is set on every tick; start() clears it, so a resume after a pause
    // reports no gap. A wake never touches it.
    function noteGap(now) {
        var last = state.lastTickAt;
        state.lastTickAt = now;
        try {
            if (last !== null && now - last > S.kernel.LIMITS.TICK_GAP_FACTOR * state.tickIntervalMs) {
                S.kernel.warn('scheduler', 'tick gap ' + S.kernel.text.seconds(now - last) + ' s (interval ' +
                    S.kernel.text.seconds(state.tickIntervalMs) + ' s): the timer was held, e.g. by a locked or ' +
                    'disconnected session');
            }
        } catch (e) { /* logging never stops the tick */ }
    }

    // The one list of modules with pending or in-flight queue work, in registry
    // order, for the heartbeat and for a module that must not send while other
    // modules have writes in flight. exceptId leaves the caller out. Null when
    // the loaded queue cannot tell (an older queue during a reload), so a caller
    // never reads a failed check as "none busy".
    function busyModules(exceptId) {
        var Q = S.kernel.queue || {};
        if (typeof Q.isModuleBusy !== 'function') return null;
        var mods = S.kernel.registry.list();
        var ids = [];
        for (var i = 0; i < mods.length; i++) {
            if (mods[i].id !== exceptId && Q.isModuleBusy(mods[i].id)) ids.push(mods[i].id);
        }
        return ids;
    }

    // Each queue read is checked, since an older queue may be loaded during a
    // reload; a missing read prints '?'. The busy list comes from busyModules().
    function heartbeatLine() {
        var Q = S.kernel.queue || {};
        var depth = typeof Q.depth === 'function' ? Q.depth() : '?';
        var draining = typeof Q.isDraining === 'function'
            ? (Q.isDraining() ? 'draining' : 'idle') : '?';
        var deferring = '?';
        if (typeof Q.deferral === 'function') {
            var d = Q.deferral();
            if (d === null) {
                deferring = 'no';
            } else {
                deferring = S.kernel.text.seconds(d.ms) + ' s by ' + (typeof Q.dialogList === 'function'
                    ? Q.dialogList(d.ids) : String(d.ids));
            }
        }
        var ids = busyModules();
        var busy = ids === null ? '?' : (ids.length > 0 ? ids.join(', ') : 'none');
        // Appended only during a hold, so the connected line stays as it was.
        var conn = state.connectionLostAt === null ? ''
            : ', connection lost ' + S.kernel.text.seconds(S.kernel.now() - state.connectionLostAt) + ' s';
        return 'heartbeat: tick ' + state.tickCount + ', queue ' + depth + ' (' + draining +
            '), deferring ' + deferring + ', busy ' + busy + conn;
    }

    // A manual tick without start() has no stamp yet; it sets one and writes
    // nothing, so the first line comes one full interval later.
    function noteHeartbeat(now) {
        try {
            if (state.lastHeartbeatAt === null) {
                state.lastHeartbeatAt = now;
                return;
            }
            if (now - state.lastHeartbeatAt < S.kernel.TIMEOUTS.HEARTBEAT_MS) return;
            state.lastHeartbeatAt = now;
            S.kernel.log('scheduler', heartbeatLine());
        } catch (e) { /* logging never stops the tick */ }
    }

    function tickBody() {
        var now = S.kernel.now();
        noteGap(now);
        state.tickCount++;
        var ctx = buildContext();
        noteHomeGate(ctx);
        S.kernel.debug('scheduler', 'tick', state.tickCount, 'modules:', S.kernel.registry.count());

        // While the connection is lost no tier is walked, so no cursor moves.
        // The drain still runs: the queue holds itself and its poll sees the
        // restore.
        if (ctx.session.connectionLost !== true) {
            // One throwing tier still lets the later tiers and the drain run.
            for (var i = 0; i < S.kernel.PRIORITY_ORDER.length; i++) {
                try {
                    walkTier(S.kernel.PRIORITY_ORDER[i], ctx);
                } catch (e) {
                    noteTickThrew(e);
                }
            }
        }

        drainQueue();

        noteHeartbeat(now);
    }

    // The finally keeps the timer chain alive whatever the body does: a tick
    // that stops rescheduling would stop steward for the life of the instance.
    function tick() {
        if (!state.running) return;
        try {
            tickBody();
        } catch (e) {
            noteTickThrew(e);
        } finally {
            scheduleNext();
        }
    }

    function scheduleNext() {
        if (!state.running) return;
        if (state.timer !== null) {
            clearTimeout(state.timer);
            state.timer = null;
        }
        state.timer = setTimeout(function () {
            state.timer = null;
            tick();
        }, state.tickIntervalMs);
    }

    function clearWakes() {
        for (var id in state.wakes) {
            if (state.wakes.hasOwnProperty(id)) clearTimeout(state.wakes[id].timer);
        }
        state.wakes = {};
    }

    // One extra plan() of this module after delayMs, between ticks. One wake per
    // module; the earliest due time wins, so a Resume or a moved step is not held
    // back by a slower wake already pending. Touches no cursor, no tickCount, no
    // other module, so the others keep their tick.
    function wake(id, delayMs) {
        if (!state.running || !S.kernel.registry.get(id)) return false;
        var ms = Math.max(typeof delayMs === 'number' ? delayMs : 0, S.kernel.TIMEOUTS.WAKE_MIN_MS);
        var due = S.kernel.now() + ms;
        if (state.wakes.hasOwnProperty(id)) {
            if (state.wakes[id].due <= due) return false;
            clearTimeout(state.wakes[id].timer);
        }
        state.wakes[id] = {
            due:   due,
            timer: setTimeout(function () {
                delete state.wakes[id];
                runWake(id);
            }, ms)
        };
        return true;
    }

    function runWake(id) {
        if (!state.running) return;
        var mod = S.kernel.registry.get(id);
        if (!mod) return;
        // The busy contract of walkTier. Waits for the queue without a game read.
        if (S.kernel.queue.isModuleBusy(id)) {
            wake(id, S.kernel.TIMEOUTS.WAKE_BUSY_RECHECK_MS);
            return;
        }
        var ctx = buildContext();
        noteHomeGate(ctx);
        // During a connection hold the wake is dropped like a home hold: no
        // plan, no re-arm, no drain; the next tick picks the module up.
        if (ctx.session.connectionLost === true) return;
        // A held home-only module is not re-armed; the next tick picks it up,
        // as for an ended chain, and drains the queue.
        if (homeGated(mod, ctx)) return;
        if (safeIsReady(mod, ctx)) safePlan(mod, ctx);
        // A pending gap keeps the queue draining, so this cannot shorten it.
        drainQueue();
    }

    function configure(cfg) {
        if (!cfg) return;
        if (typeof cfg.tickInterval === 'number' && cfg.tickInterval > 0) {
            state.tickIntervalMs = cfg.tickInterval;
        }
    }

    function start() {
        if (state.running) return;
        state.running = true;
        // A resume after a pause is no gap, and needs no immediate heartbeat.
        state.lastTickAt = null;
        state.lastHeartbeatAt = S.kernel.now();
        // A resume logs the home gate state once more.
        state.homeReady = null;
        S.kernel.log('scheduler', 'started, tickInterval=' + state.tickIntervalMs + 'ms');
        // Defer the first tick to next loop turn so callers can finish setting up.
        state.timer = setTimeout(tick, 0);
    }

    function stop() {
        state.running = false;
        if (state.timer !== null) {
            clearTimeout(state.timer);
            state.timer = null;
        }
        clearWakes();
        S.kernel.log('scheduler', 'stopped');
    }

    S.kernel.scheduler = {
        start:     start,
        stop:      stop,
        tick:      tick,           // manual trigger (mostly for diagnostics)
        wake:      wake,           // one extra plan() of one module, between ticks
        busyModules: busyModules,  // ids with pending or in-flight work, null if unknown
        homeHeld:  homeHeld,       // home hold reason of a homeOnly module, else null
        connectionLost: connectionLost, // true while the client reports a lost connection
        configure: configure,
        state:     state
    };

}(Steward));
