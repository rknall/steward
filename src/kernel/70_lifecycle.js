/*
 * Lifecycle.
 *
 * Steward.kernel.lifecycle.boot() runs once after the bundle finishes loading.
 * Sequence:
 *   1. Load settings from disk
 *   2. Configure logger from settings (also applied once at bundle load, at
 *      the end of this file, so the first file write already honours them)
 *   3. Run each registered module's boot() hook
 *   4. Check once for autoTSO in this client, so a running one is held from
 *      the first tick
 *   5. Initialize UI shell
 *   6. Start the scheduler
 *   7. Log the build and any dialog already visible (a steward window
 *      survives a script reload and holds the queue)
 *
 * Boot is auto-scheduled at the end of this file via a deferred setTimeout —
 * by the time the timer fires, every other source file in the bundle (kernel,
 * core, modules) has finished its IIFE and registered itself.
 *
 * Steward.kernel.lifecycle.shutdown() stops the scheduler, resets the queue,
 * disposes the UI shell (status interval) and flushes settings. It is used
 * when the host reloads userscripts into the same page: the next bundle calls
 * it before replacing the kernel, so the old instance stops acting.
 */

(function (S) {

    var booted = false;
    // Set by shutdown(). A reload can land inside the boot defer below; the
    // stale timer must then not boot an instance that was already torn down.
    var disposed = false;

    function applyLoggerSettings() {
        var s = S.kernel.settings.read('logger');
        if (s) S.kernel.log.configure(s);
    }

    function applySchedulerSettings() {
        var s = S.kernel.settings.read('scheduler');
        if (s && S.kernel.scheduler.configure) S.kernel.scheduler.configure(s);
    }

    function readPausedFlag() {
        var s = S.kernel.settings.read('kernel');
        return !!(s && s.paused);
    }

    function runModuleBoots() {
        var mods = S.kernel.registry.list();
        for (var i = 0; i < mods.length; i++) {
            var m = mods[i];
            if (!m.boot) continue;
            // Tag any queue.add calls inside boot() with this module's id
            // so cancelByModule can clean them up later.
            S.kernel._currentModule = m.id;
            try {
                m.boot();
                S.kernel.log('lifecycle', 'boot hook ran for', m.id);
            } catch (e) {
                S.kernel.error('lifecycle', m.id, 'boot threw:', e);
            }
            S.kernel._currentModule = null;
        }
    }

    function boot() {
        if (booted || disposed) return;
        booted = true;

        S.kernel.log('lifecycle', 'boot starting');
        try { S.kernel.settings.load(); } catch (e) {
            S.kernel.error('lifecycle', 'settings.load threw:', e);
        }

        applyLoggerSettings();
        applySchedulerSettings();

        runModuleBoots();

        try {
            if (S.kernel.foreign) S.kernel.foreign.check();
        } catch (e) {
            S.kernel.warn('lifecycle', 'foreign check threw:', e);
        }

        // Honour persisted master-pause state. Seed the UI's flag *before*
        // ui.init() so the menu's pause toggle renders with the right label,
        // then conditionally start the scheduler.
        var startPaused = readPausedFlag();
        if (startPaused && S.kernel.ui && typeof S.kernel.ui.seedPaused === 'function') {
            S.kernel.ui.seedPaused(true);
        }

        try {
            if (S.kernel.ui && S.kernel.ui.init) S.kernel.ui.init();
        } catch (e) {
            S.kernel.error('lifecycle', 'ui.init threw:', e);
        }

        if (startPaused) {
            S.kernel.log('lifecycle', 'boot honouring persisted pause — scheduler not started');
        } else {
            try {
                S.kernel.scheduler.start();
            } catch (e) {
                S.kernel.error('lifecycle', 'scheduler.start threw:', e);
            }
        }

        logBootComplete(startPaused);
    }

    // The boot line names the build, so a log can be matched to the bundle
    // that wrote it, and any dialog already visible: a steward window that
    // survived a script reload holds the queue from the first tick. Each
    // lookup is guarded on its own, so a missing or throwing piece reads as
    // '?' and the boot line is always written.
    function logBootComplete(startPaused) {
        var k = S.kernel;
        var label = '?';
        var dialogs = '?';
        var count = 0;
        try {
            if (typeof k.buildLabel === 'function') label = k.buildLabel();
        } catch (e) { label = '?'; }
        try {
            if (k.queue && typeof k.queue.visibleDialogs === 'function' &&
                    typeof k.queue.dialogList === 'function') {
                var ids = k.queue.visibleDialogs();
                count = (ids && ids.length) || 0;
                dialogs = k.queue.dialogList(ids);
            }
        } catch (e) {
            count = 0;
            dialogs = '?';
        }
        if (count > 0) {
            k.warn('lifecycle', count + ' dialog(s) visible at boot: ' + dialogs +
                   '; queued actions wait until they close');
        }
        k.log('lifecycle', 'boot complete — ' + label +
              ' — modules: ' + k.registry.count() +
              ' — state: ' + (startPaused ? 'paused' : 'active') +
              ' — dialogs visible: ' + dialogs);
    }

    // Calls obj[name]() if it exists. Returns true only when the call ran
    // without throwing, so shutdown can fall back to an older entry point and
    // a failing step never stops the remaining ones.
    function callIf(obj, name) {
        if (!obj || typeof obj[name] !== 'function') return false;
        try {
            obj[name]();
            return true;
        } catch (e) {
            return false;
        }
    }

    // The single teardown sequence: scheduler, queue, status interval, then a
    // settings flush. Shutdown reaches the kernel through the shared Steward
    // global at call time, so on a script reload it must run before the next
    // bundle replaces those slots; the next bundle's 05_reload.js calls it
    // first thing for that reason. It changes no setting (the flush only
    // persists pending writes), so the persisted pause survives the reload.
    // A second call is a no-op.
    function shutdown() {
        if (disposed) return;
        disposed = true;
        var k = S.kernel;
        callIf(k.scheduler, 'stop');
        // Same stop + reset pairing as pausing: queued work of this instance
        // must not be picked up by anything after it.
        callIf(k.queue, 'reset');
        if (!callIf(k.ui, 'dispose')) callIf(k.ui, 'stopStatusUpdater');
        callIf(k.settings, 'flush');
        try { k.log('lifecycle', 'shutdown complete'); } catch (e) { /* logger gone */ }
    }

    // Applies a namespace after its stored settings changed. wasEnabled is the
    // top-level enabled flag as it was before the write; the caller must take
    // it then, because the store may hand out its live object.
    // A module that went off loses its queued work first, so a hook that
    // throws cannot keep it queued. The hook runs on every change, not only on
    // off, because a module's sub-switches need it too. Its error stays here:
    // the value is already stored, so the caller's own work must go on.
    function applyStored(ns, wasEnabled) {
        var s = S.kernel.settings.read(ns);
        if (wasEnabled && !(s && s.enabled)) S.kernel.queue.cancelByModule(ns);
        var apply = S.kernel.lifecycle.applySettings[ns];
        if (typeof apply !== 'function') return;
        try {
            apply();
        } catch (e) {
            S.kernel.error('lifecycle', 'applySettings threw for', ns, ':', e);
        }
    }

    S.kernel.lifecycle = {
        boot:        boot,
        shutdown:    shutdown,
        booted:      function () { return booted; },
        applyStored: applyStored,
        // The hooks, keyed by settings namespace. applyStored runs them after
        // a change; boot applies the kernel sections directly.
        applySettings: {
            logger:    applyLoggerSettings,
            scheduler: applySchedulerSettings
        }
    };

    // Modules load after this file and their registry lines are the first file
    // writes, and the host has loaded settings before injecting any userscript.
    // Applying here is what makes rotation and fileEnabled honour saved values
    // from the very first line, instead of only once boot runs.
    applyLoggerSettings();

    // Defer boot until the bundle finishes loading. setTimeout(0) would fire
    // after the current synchronous run completes; we use a small extra delay
    // to give the host client time to finish its own init.
    setTimeout(boot, S.kernel.TIMEOUTS.BOOT_DEFER_MS);

}(Steward));
