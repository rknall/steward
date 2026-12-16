/*
 * Adventures module.
 *
 * The user builds run templates (attack adventure, a loadout battle file,
 * ordered wave battle files, a horseshoe choice), validated when saved. The
 * menu lists the templates with their map counts and starts a run, which is
 * one persisted series of maps from home back to home: at home the loadout
 * generals are mustered, the template is checked, the troops are
 * snapshotted and loaded, the map is started and the generals are sent; on
 * the island items are picked up (by the collect module, the run only waits
 * for it), the generals are starred and the horseshoe applied, the wave
 * executor takes every wave file (position, supply, load, verify, reach, attack,
 * confirm) while a quest watcher claims finished quests except the last;
 * after the last wave the end of map packs the free troops into carriers,
 * claims the last quest, closes the map, which returns the generals; back
 * home the lost troops are counted and retrained, and the next repetition
 * starts. Any failed check pauses the run with where it stands and why;
 * Resume re-enters that step (a wave step re-enters the gate of its wave),
 * so nothing is skipped. The run state lives in its own steward file
 * (state.js), so a script reload or client restart picks it up again
 * without sending an order twice. The run shows in its own ~Adventures~ bar
 * menu (runmenu.js) while it is Running or Paused.
 *
 * A scenario run (a scenario file instead of a template) is the same run
 * without generals: it walks the same steps table, skipping the general
 * steps, and repeats trips on one map. At home it produces the trip's items,
 * on the island it applies them to their grids while the quests still want
 * them, then the quest watcher and the collect module finish the trip; the
 * last trip ends the map like a template run. Scenarios are listed in their own
 * Scenarios folder of the native ~Steward~ menu, after the template folders.
 *
 * A queue (queues.js) is a saved, ordered list of templates and scenarios,
 * each with its own run count, that may loop. Starting one stores the
 * request with a running copy of the queue; the run state machine stays the
 * same, and at the hand-over home after an entry's last run the next entry
 * begins as a fresh run of its own kind. The copy lives in the run state
 * file, so a restart carries on mid-queue, and a saved edit only applies to
 * the next start. Skip entry drops the current entry while its map is not
 * out yet, or steps over an entry that cannot begin.
 *
 * A run takes its next step as soon as the game allows: a pass that moved a
 * step or left queue work asks the scheduler for another at once, a short
 * wait polls every WAIT_MS, and a long wait stays on the scheduler tick.
 *
 * Each step names where it may run (home, the run's island, or anywhere),
 * and isReady is false on any other zone: nothing is sent and nothing
 * pauses, and the run carries on when the user views that zone again. One
 * log line marks the start and one the end of each such wait.
 *
 * A step on the island that has watched a wait for the stuckMinutes setting
 * takes a zone trip (resolve.js): home, a few minutes there, back, and the
 * step is entered again, because the client may hold a stale read of the
 * island. While the trip lasts it owns every pass and runs on any zone; after
 * a step pass, resolve.watch() feeds the watched-wait clock. Before that, a
 * wave Gate that waits on a busy general sends the game's zone refresh every
 * busyRefreshMinutes (resolve.watch() as well), since the game can keep
 * showing a general busy after his battle is over. Both settings are edited
 * in the Adventures section of the Settings screen.
 *
 * With the pauseHome setting on, a run that pauses on a problem away from
 * home takes one bounded trip home (pausehome.js), so the home-only modules
 * work while the run waits for the user. That trip owns the pass of the
 * Paused run and runs on any zone; the run stays Paused, and Resume does not
 * travel back: the user views the island again.
 *
 * A venture block leg of a template run walks StartMap, Depart and Jump on
 * its way back from home, but its map is already open: no map start is sent,
 * so the other modules are not held while the leg passes those steps.
 *
 * Menu handlers only change state; all queue work is enqueued from plan(),
 * where the scheduler tags it with this module, so Pause and Stop can cancel
 * it by module.
 *
 * The templates live in their own dialog, opened from the native ~Steward~
 * menu, the Overview tile or the Settings group, rather than in a dashboard
 * tab: building a template needs a file picker and a reorderable wave list
 * that do not fit a tab section.
 *
 * The Overview tile only says whether a run is active; the run's progress
 * stays in the ~Adventures~ menu, which is refreshed as the run moves, while
 * the dashboard is drawn once per open.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    var WAIT_MS = 2000;   // next pass while a short wait polls the game

    // Starting value, to be tuned in game: the deadline of the hold over the
    // other modules while the map start is pending. It covers the build settle,
    // the draining of in-flight work, a gap remainder inside StartMap, the
    // start's verify, the unseen-start and listed waits, and Depart with a
    // star-placed general plus the Jump load (about 10 min), plus margin.
    var HOLD_MAX_MS = 900000;

    // Late-bound: state.js loads after this file in name order, and a script
    // reload may replace any part.
    function currentRun() {
        var st = S.modules.adventures.state;
        return st ? st.run() : null;
    }

    // The map start window: StartMap up to, not including, Arrive (StartMap,
    // Depart, Jump), read from the one step table. It ends on the adventure
    // map, not when the map is merely listed. A venture block leg passes
    // those steps with its map already open and starts none, so it is never
    // in the window.
    function inWindow(run) {
        var state = S.modules.adventures.state;
        if (state.inLeg && state.inLeg(run)) return false;
        var p = state.position(run.step);
        var from = state.position(S.RunStep.StartMap);
        var to = state.position(S.RunStep.Arrive);
        return p >= 0 && from >= 0 && to >= 0 && p >= from && p < to;
    }

    // Holds the other modules while the map start is pending, so nothing else
    // plans or sends while the server verifies it, and releases them on every
    // other run state. Called on every visit, which renews the hold. When the
    // kernel expired the hold and the client is still home, the map did not
    // load: the series stops and the expiry is acknowledged. On another or a
    // loading zone the map may still be loading, so the hold stays refused
    // (others stay free) until the run leaves the window. While autoTSO runs
    // and the kernel gate holds map starts, StartMap releases instead: the
    // start cannot go out, so a hold would only run out its 15 minutes at
    // home and stop the series. Once the gate clears the next visit takes a
    // fresh hold; after the start (Depart, Jump) the hold stays either way.
    function syncHold() {
        var sch = S.kernel.scheduler;
        if (!sch || typeof sch.hold !== 'function' || typeof sch.release !== 'function') return;
        try {
            var st = S.modules.adventures.state;
            var run = currentRun();
            var why = null;
            if (!run) why = 'no run';
            else if (run.status === S.RunStatus.Paused) why = 'run paused';
            else if (run.status !== S.RunStatus.Running) why = 'run done';
            else if (!inWindow(run)) {
                if (st.inLeg && st.inLeg(run)) why = 'venture block: map open';
                else why = st.position(run.step) >= st.position(S.RunStep.Arrive) ? 'map loaded' : 'left the map start';
            } else if (run.step === S.RunStep.StartMap && S.kernel.foreign.held(S.ForeignHold.MapStart)) {
                // Only autoTSO holds map starts, so the fallback name is exact.
                var by = S.kernel.foreign.heldBy(S.ForeignHold.MapStart) || 'autoTSO';
                why = 'map start held: ' + by + ' running';
            }
            if (why !== null) {
                sch.release('adventures', why);
                return;
            }
            if (sch.hold('adventures', 'map start pending', HOLD_MAX_MS)) return;
            if (typeof sch.holdExpired !== 'function' || !sch.holdExpired('adventures')) return;
            var v = S.core.zone.view();
            if (!(S.kernel.read.isOk(v) && v.value.home === true)) return;
            st.stop('the adventure map did not load within ' +
                S.kernel.text.minText(HOLD_MAX_MS) + ' of the map start; other modules resume');
            sch.release('adventures', 'run stopped: map did not load');
        } catch (e) {
            S.kernel.error('adventures', 'syncHold threw:', e);
        }
    }

    // One log line when a Running run starts waiting for its zone and one when
    // it may act again, so a run that sends nothing says why. The hold is
    // synced first, since the kernel needs a renewal on every visit.
    function isReady(ctx) {
        syncHold();
        var state = S.modules.adventures.state;
        var run = currentRun();
        if (!run || run.status !== S.RunStatus.Running) {
            if (run) state.current().zoneWait = false;
            // A Paused run gets a pass only for its pending trip home,
            // which runs on any zone.
            var ph = S.modules.adventures.pauseHome;
            if (run && run.status === S.RunStatus.Paused && ph && ph.wants(run)) return true;
            return false;
        }
        var ok = state.readyOn(run, ctx ? ctx.zone : null);
        var rs = state.current();
        if (!ok && rs.zoneWait !== true) {
            rs.zoneWait = true;
            S.kernel.log('adventures', state.label() + ': waiting for the right zone (' + state.viewHint(run) +
                '); nothing is sent');
        }
        if (ok && rs.zoneWait === true) {
            rs.zoneWait = false;
            S.kernel.log('adventures', state.label() + ': zone viewed again, run continues');
        }
        return ok;
    }

    // The next pass, sooner than the tick when there is something to do. One pass
    // stays one step, so each keeps its own turn and its own re-read of the game.
    // A stopped chain costs nothing: the next tick picks the run up again. since
    // counts too, because a step may re-enter itself with no queue work.
    function nextPass(before, step, since) {
        var r = currentRun();
        if (!r || r.status !== S.RunStatus.Running) return;
        var moved = r !== before || r.step !== step || r.since !== since;
        if (moved || S.kernel.queue.isModuleBusy('adventures')) S.kernel.scheduler.wake('adventures', 0);
        else if (!S.modules.adventures.state.waitsLong(r)) S.kernel.scheduler.wake('adventures', WAIT_MS);
    }

    // The watcher runs first so a finished quest is claimed before the
    // executor's Settle step asks whether the island has settled. Then the
    // part that owns the run's step (executor, home or away) does one step.
    // Each part is guarded on its own: a watcher fault must not stall the run.
    function plan() {
        var a = S.modules.adventures;
        // A Paused run acts only for its one trip home: no step, no watcher
        // and no zone trip, so nothing else is sent while it waits for Resume.
        var run0 = currentRun();
        if (run0 && run0.status === S.RunStatus.Paused) {
            if (a.pauseHome) {
                try { a.pauseHome.plan(); }
                catch (e0) { S.kernel.error('adventures', 'pauseHome.plan threw:', e0); }
            }
            syncHold();
            return;
        }
        if (a.watcher) {
            try { a.watcher.plan(); }
            catch (e) { S.kernel.error('adventures', 'watcher.plan threw:', e); }
        }
        var run = currentRun();
        if (!run || !a.state) return;
        var step = run.step;
        var since = run.since;
        // A zone trip under way owns the pass: the step neither acts nor
        // counts its wait until the trip has entered it again.
        if (run.resolve && run.status === S.RunStatus.Running && a.resolve) {
            a.state.passBegins();
            try { a.resolve.plan(); }
            catch (e) { S.kernel.error('adventures', 'resolve.plan threw:', e); }
            a.state.passEnds();
            nextPass(run, step, since);
            syncHold();
            return;
        }
        var name = a.state.partOf(step);
        var part = name ? a[name] : null;
        if (part && part.plan) {
            // A pass that did not wait any more ended the wait.
            a.state.passBegins();
            part.plan();
            // The watched-wait clock reads whether this pass kept a wait
            // going, so it runs before the pass ends.
            if (a.resolve) {
                try { a.resolve.watch(); }
                catch (e2) { S.kernel.error('adventures', 'resolve.watch threw:', e2); }
            }
            a.state.passEnds();
            nextPass(run, step, since);
        }
        // A pass may pause or end the run, or move it out of the map start:
        // the hold follows in the same pass, not on the next visit.
        syncHold();
    }

    // Where the run series stands, for the Overview tile and the template
    // window's banner: 'running', 'paused', 'requested' (a request with no
    // run yet) or 'none'. A finished run counts as none, since nothing is
    // left to pause or stop.
    function runPhase() {
        var st = S.modules.adventures.state;
        if (!st) return 'none';
        var rs = st.current();
        var r = rs.run;
        if (r && r.status === S.RunStatus.Running) return 'running';
        if (r && r.status === S.RunStatus.Paused) return 'paused';
        if (!r && rs.request) return 'requested';
        return 'none';
    }

    var PHASE_LINES = {
        running:   'A run is active',
        paused:    'A run is paused',
        requested: 'A run is requested',
        none:      'No run active'
    };

    function openTemplates() {
        var d = S.modules.adventures.dialog;
        if (d && d.open) d.open();
    }

    function openSettings() {
        if (S.kernel.ui && S.kernel.ui.openSettings) S.kernel.ui.openSettings('adventures');
    }

    // One Overview tile. The template count is the number of template files,
    // broken ones included, as the template window lists them.
    function tiles() {
        var phase = runPhase();
        var t = S.modules.adventures.templates;
        var n = t ? t.ids().length : 0;
        var badge = phase === 'running' ? { kind: 'busy', text: 'Running' }
            : phase === 'paused' ? { kind: 'paused', text: 'Paused' }
            : { kind: 'off', text: 'Idle' };
        return [{
            title: 'Adventures',
            icon:  '⚔',
            lines: [
                PHASE_LINES[phase],
                S.kernel.text.plural(n, 'run template') + ' · progress in the ~Adventures~ menu'
            ],
            badge: badge,
            links: [
                { label: 'Templates', onClick: openTemplates },
                { label: 'Settings',  onClick: openSettings }
            ]
        }];
    }

    S.modules.adventures.runPhase = runPhase;
    S.modules.adventures.tiles = tiles;

    // Seed defaults eagerly so the first read already returns the setting,
    // then pick up a persisted run (a fresh client has none in memory yet).
    function boot() {
        if (!S.kernel.settings.read('adventures')) {
            S.kernel.settings.write('adventures', S.modules.adventures.defaultSettings);
        }
        if (S.modules.adventures.state) S.modules.adventures.state.load();
    }

    S.kernel.register({
        id:       'adventures',
        priority: S.Priority.Idle,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        // The module's settings on the Settings screen. The section id is the
        // module id, because it names the settings buffer. Late-bound:
        // settings.js loads after this file in name order.
        ui: {
            tab: 'misc',
            section: {
                id:    'adventures',
                title: 'Adventures',
                icon:  '⚔',
                render: function ($main, h) {
                    if (S.modules.adventures.renderSettings) {
                        return S.modules.adventures.renderSettings($main, h);
                    }
                },
                tiles: function (h) {
                    return S.modules.adventures.tiles ? S.modules.adventures.tiles(h) : [];
                },
                summary: function () {
                    return S.modules.adventures.settingsSummary
                        ? S.modules.adventures.settingsSummary()
                        : '';
                }
            }
        },
        menu: {
            title: 'Adventures',
            // Late-bound: menu.js loads before this file, but a script
            // reload may replace it.
            items: function () {
                return S.modules.adventures.menu ? S.modules.adventures.menu.items() : [];
            }
        },
        barMenu: {
            title: '~Adventures~',
            // Late-bound for the same reason.
            items: function () {
                return S.modules.adventures.runmenu ? S.modules.adventures.runmenu.items() : [];
            },
            visible: function () {
                var m = S.modules.adventures.runmenu;
                return m ? m.visible() : false;
            }
        }
    });

}(Steward));
