/*
 * Check state machine of the updater module.
 *
 * run(opts, done) asks GitHub for the release list once and decides whether
 * a newer version is available:
 *   Idle -> Checking -> Current | Available | Failed
 * and status() reports Installing while install.busy(). opts.manual marks a
 * check the user asked for; done(status()) runs once the check settled (or
 * at once when a check or install is already running).
 *
 * Every run stores lastCheck before the request and again when it settles,
 * so neither a failure nor a reload in the middle of a request makes the
 * boot check retry within REPO.checkMinIntervalMs. A failed check also
 * counts failures and keeps lastFailure; a successful one resets both.
 *
 * A check that was not asked for (the boot check and the background check)
 * is quiet: it raises no alert, and a failure leaves only debug lines (the
 * request's and the outcome's), never an INFO or WARN line, because being
 * offline or rate limited is expected and the next check follows on
 * schedule. A newer version shows as the "New version
 * available" entry in the menu bar instead. Such a check starts an automatic
 * install only when the user turned it on, both the running and the target
 * version are plain releases with the target newer, GitHub published a
 * checksum, the queue is idle and Settings has no unsaved edits. A manual
 * check keeps its WARN on failure; its result alert is the caller's.
 *
 * schedule drives the background check from the scheduler tick:
 *  - refresh() recomputes whether it is on and when it is due from the
 *    settings and the stored state, and shows or hides the bar entry. It
 *    runs at boot, after every check and after the Updates group is saved;
 *  - isReady() reads only that cached due time, the clock and the memory
 *    state, so a tick stays cheap;
 *  - the wait is checkEveryHours (U().checkIntervalMs) and doubles with each
 *    failure in a row, one step more after a rate limit, capped at
 *    REPO.checkMaxIntervalMs, so the unauthenticated API is never hammered;
 *  - visible() is true while the stored latest release is newer than the
 *    running bundle, so the entry survives reloads and goes once the new
 *    version runs.
 *
 * onBoot() first reports the notice an install left for the next boot (the
 * new version loaded or not, and whether a step-down restore is still
 * pending), clears it, and then runs the boot check when checkOnStart is on
 * and the last check is old enough.
 *
 * No user-facing string lives here: every notice comes from
 * S.modules.updater.text, and a failure stays an S.UpdateFailure code that
 * the group and the menu turn into text. Other updater files are reached
 * through S.modules.updater at call time, because some load after this one.
 * The release list of the last successful check is held by releases.js
 * alone; status() reads it from there.
 */

(function (S) {

    if (!S.modules.updater) S.modules.updater = {};

    // Memory only: a reload starts at Idle again and the boot check (or the
    // stored latest version) fills it in.
    var current = null;     // S.UpdateState, null until first read
    var failure = null;     // S.UpdateFailure of the last failed check
    var latest = null;      // release object of the last successful check

    function U() {
        return S.modules.updater;
    }

    function stateValue() {
        return current || S.UpdateState.Idle;
    }

    function redraw() {
        if (typeof U().redraw !== 'function') return;
        try {
            U().redraw();
        } catch (e) {
            S.kernel.error('updater', 'redraw threw:', e);
        }
    }

    function callDone(done) {
        if (typeof done !== 'function') return;
        try {
            done(status());
        } catch (e) {
            S.kernel.error('updater', 'check callback threw:', e);
        }
    }

    function installBusy() {
        var inst = U().install;
        return !!(inst && typeof inst.busy === 'function' && inst.busy());
    }

    // A build the release list cannot be compared with as a plain release:
    // an unparseable or 0.0.0 version, or a git describe build ahead of its
    // tag. It is shown as such and never updated automatically.
    function isDevBuild(running) {
        var K = S.VersionKind;
        return !running || running.kind === K.Unknown || running.kind === K.Dev;
    }

    // lastCheck as stored; anything not a finite number counts as never
    // checked.
    function storedLastCheck(st) {
        var v = st ? st.lastCheck : null;
        return S.kernel.is.finite(v) ? v : null;
    }

    // Consecutive failed checks as stored; anything hand-edited or missing
    // counts as none.
    function storedFailures(st) {
        var n = st ? st.failures : 0;
        return S.kernel.is.finite(n) && n > 0 ? Math.floor(n) : 0;
    }

    function status() {
        var st = U().state();
        var running = S.kernel.semver.running();
        var c = U().releases && typeof U().releases.cached === 'function'
            ? U().releases.cached()
            : null;
        return {
            state:      installBusy() ? S.UpdateState.Installing : stateValue(),
            failure:    failure,
            latest:     latest,
            list:       c && c.list ? c.list : [],
            checkedAt:  storedLastCheck(st),
            running:    running,
            latestSeen: latest ? latest.text : (typeof st.latest === 'string' ? st.latest : null),
            devBuild:   isDevBuild(running)
        };
    }

    function setState(next) {
        current = next;
        redraw();
    }

    function autoAllowed(cfg, running, rel) {
        var q = S.kernel.queue;
        return cfg.autoInstall === true
            && S.kernel.semver.autoInstallable(running, rel.version)
            && !!rel.asset.digest
            && q.depth() === 0
            && !q.runningModule()
            && !S.kernel.ui.hasOpenEdits();
    }

    // An automatic check's follow-up on an available version: the gated
    // automatic install. No alert; the bar entry shows the version.
    function followUp(cfg, running, rel) {
        if (!autoAllowed(cfg, running, rel)) return;
        S.kernel.log('updater', 'automatic install of', rel.text);
        U().install.run(rel, { auto: true, restore: null }, function (result) {
            if (result && !result.ok) S.kernel.ui.notify(U().text.failure(result.failure));
            redraw();
        });
    }

    function settle(manual, done, fail, fetched) {
        var UP = S.UpdateState;
        var cfg = U().config();
        var running = S.kernel.semver.running();

        if (fail) {
            U().saveState({
                lastCheck:   U().now(),
                failures:    storedFailures(U().state()) + 1,
                lastFailure: fail
            });
            failure = fail;
            if (manual) S.kernel.warn('updater', 'update check failed:', fail);
            else S.kernel.debug('updater', 'automatic update check failed:', fail);
            refreshSchedule();
            setState(UP.Failed);
            callDone(done);
            return;
        }

        var list = fetched || [];
        var prereleases = U().showPrereleases(cfg, running);
        latest = U().releases.latest(list, prereleases);
        var patch = { lastCheck: U().now(), failures: 0, lastFailure: null };
        if (latest) patch.latest = latest.text;
        U().saveState(patch);

        // isNewer is false for a null or 0.0.0 running version, so such a
        // build reads Current and status().devBuild marks it.
        var next = latest && S.kernel.semver.isNewer(latest.version, running)
            ? UP.Available
            : UP.Current;
        S.kernel.log('updater', 'update check:', next, 'latest',
            latest ? latest.text : 'none', 'running', U().runningText(running));
        current = next;

        if (!manual && next === UP.Available) {
            try {
                followUp(cfg, running, latest);
            } catch (e) {
                S.kernel.error('updater', 'update follow-up threw:', e);
            }
        }
        refreshSchedule();
        redraw();
        callDone(done);
    }

    function run(opts, done) {
        var UP = S.UpdateState;
        var manual = !!(opts && opts.manual);
        var quiet = !manual;
        if (stateValue() === UP.Checking || installBusy()) {
            callDone(done);
            return;
        }
        failure = null;
        setState(UP.Checking);
        // Stored before the request too, so a reload while it is in flight
        // still counts as a check.
        U().saveState({ lastCheck: U().now() });

        var settled = false;
        function onFetched(fail, fetched) {
            if (settled) return;
            settled = true;
            try {
                settle(manual, done, fail, fetched);
            } catch (e) {
                // Never leave the machine at Checking, which blocks every
                // later run until a reload.
                S.kernel.error('updater', 'update check threw:', e);
                failure = S.UpdateFailure.BadResponse;
                refreshSchedule();
                setState(UP.Failed);
                callDone(done);
            }
        }
        try {
            U().releases.fetch(onFetched, { quiet: quiet });
        } catch (e) {
            S.kernel.error('updater', 'release fetch threw:', e);
            onFetched(S.UpdateFailure.BadResponse, null);
        }
    }

    // Reports what the install before the reload left behind, once.
    function reportNotice(notice) {
        var T = U().text;
        var runningText = U().runningText();
        var loaded = typeof notice.to === 'string'
            && S.kernel.semver.compare(runningText, notice.to) === 0;
        var msg = loaded ? T.updated(notice) : T.notLoaded(notice, runningText);
        if (notice.restore && !notice.restored) {
            var extra = T.notRestored(notice);
            if (extra) msg = msg ? msg + ' ' + extra : extra;
        }
        S.kernel.log('updater', 'install notice: from', notice.from, 'to', notice.to,
            loaded ? 'loaded' : 'not loaded, running ' + runningText,
            notice.restore ? (notice.restored ? 'settings restored' : 'settings not restored') : '');
        S.kernel.ui.notify(msg);
    }

    function onBoot() {
        var st = U().state();
        if (st.notice) {
            try {
                if (typeof st.notice === 'object') reportNotice(st.notice);
            } catch (e) {
                S.kernel.error('updater', 'install notice threw:', e);
            }
            // The host store deep-merges, so null is what removes it.
            U().saveState({ notice: null });
        }

        var cfg = U().config();
        var last = storedLastCheck(st);
        if (last === null) last = 0;
        if (cfg.checkOnStart && U().now() - last >= U().REPO.checkMinIntervalMs) {
            run({ manual: false });
            return;
        }
        // Idle; status().latestSeen shows the version the last check found.
        current = S.UpdateState.Idle;
        refreshSchedule();
    }

    // ---- Background check schedule ----

    // Cached by refresh() so isReady() reads no settings per tick.
    var schedOn = false;    // checkRegularly at the last refresh
    var due = null;         // ms of the next background check, null when off

    // Wait after `failures` failed checks in a row: the interval at first,
    // then doubling, one step further after a rate limit. The cap never
    // undercuts the interval itself.
    function waitMs(base, failures, lastFailure) {
        if (failures === 0) return base;
        var exp = failures - 1 + (lastFailure === S.UpdateFailure.RateLimited ? 1 : 0);
        if (exp > 10) exp = 10;
        var cap = Math.max(U().REPO.checkMaxIntervalMs, base);
        return Math.min(base * Math.pow(2, exp), cap);
    }

    function refresh() {
        var cfg = U().config();
        var st = U().state();
        schedOn = cfg.checkRegularly === true;
        if (schedOn) {
            var now = U().now();
            var last = storedLastCheck(st);
            if (last === null) last = 0;
            var lastFailure = S.kernel.enumHas(S.UpdateFailure, st.lastFailure) ? st.lastFailure : null;
            // A clock stepped back must not push the next check far ahead.
            due = Math.min(last, now) + waitMs(U().checkIntervalMs(cfg), storedFailures(st), lastFailure);
        } else {
            due = null;
        }
        var ui = S.kernel.ui;
        if (ui && typeof ui.showBarMenu === 'function') ui.showBarMenu('updater', visible());
    }

    // Callers run after a check or at boot; a broken refresh must not undo
    // their work.
    function refreshSchedule() {
        try {
            refresh();
        } catch (e) {
            S.kernel.error('updater', 'schedule refresh threw:', e);
        }
    }

    function isReady() {
        return schedOn && due !== null && U().now() >= due
            && stateValue() !== S.UpdateState.Checking && !installBusy();
    }

    function plan() {
        // Pushed out first, so a throw below can never make the next tick
        // start it again at once; the settled check sets the real due time.
        due = U().now() + U().REPO.checkMinIntervalMs;
        run({ manual: false });
    }

    // Whether the bar entry shows: the stored latest release is newer than
    // the running bundle and is not a test release the user does not see.
    function visible() {
        try {
            var st = U().state();
            var sem = S.kernel.semver;
            var v = sem.parse(st.latest);
            if (!v) return false;
            var running = sem.running();
            if (v.kind === S.VersionKind.Prerelease && !U().showPrereleases(U().config(), running)) {
                return false;
            }
            return sem.isNewer(v, running);
        } catch (e) {
            return false;
        }
    }

    function nextDue() {
        return schedOn ? due : null;
    }

    S.modules.updater.check = {
        status: status,
        run:    run,
        onBoot: onBoot,
        schedule: {
            refresh:  refresh,
            isReady:  isReady,
            plan:     plan,
            visible:  visible,
            nextDue:  nextDue
        }
    };

}(Steward));
