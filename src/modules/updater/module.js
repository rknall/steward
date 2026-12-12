/*
 * Updater module.
 *
 * Registers the "Updates" Settings section (misc tab), the ~Steward~ >
 * Updates submenu and the "New version available" root entry beside
 * ~Steward~. Besides the check-on-start in boot, the buttons and the menu,
 * the scheduler drives a quiet background check at Idle priority through
 * check.schedule; that check raises no alert, a newer version shows as the
 * bar entry instead, which opens the Updates group and goes once the new
 * version runs.
 *
 * Every label and notification text comes from S.modules.updater.text at call
 * time. Only the registry metadata (section, menu and bar entry titles) is
 * literal here, because register() runs at bundle load, before texts.js has
 * loaded.
 *
 * Output goes to category 'updater' in the standard log file.
 */

(function (S) {

    if (!S.modules.updater) S.modules.updater = {};

    // Late-bound: check.js loads after this file, and a script reload may
    // replace it, so the tick asks for the schedule at call time.
    function schedule() {
        var check = S.modules.updater.check;
        return check && check.schedule ? check.schedule : null;
    }

    function isReady() {
        var sched = schedule();
        return sched ? sched.isReady() === true : false;
    }

    function plan() {
        var sched = schedule();
        if (sched) sched.plan();
    }

    // A Save of the Updates group recomputes the due time and the bar entry
    // at once, so turning checks or test releases off takes effect without a
    // reload.
    function applySettings() {
        var U = S.modules.updater;
        U.check.schedule.refresh();
        if (typeof U.redraw === 'function') U.redraw();
    }

    // Each step in its own try: a failing seed must not skip the start check,
    // and neither may stop the background schedule from starting.
    function boot() {
        var U = S.modules.updater;
        try { U.seed(); }
        catch (e) { S.kernel.warn('updater', 'seed failed', e && e.message ? e.message : e); }
        try { U.check.onBoot(); }
        catch (e2) { S.kernel.warn('updater', 'boot check failed', e2 && e2.message ? e2.message : e2); }
        try {
            S.kernel.lifecycle.applySettings.updater = applySettings;
            U.check.schedule.refresh();
        } catch (e3) {
            S.kernel.warn('updater', 'schedule start failed', e3 && e3.message ? e3.message : e3);
        }
    }

    function menuStatusLabel() {
        var U = S.modules.updater;
        return U.text.menuStatus(U.check.status());
    }

    function menuCheckLabel() {
        return S.modules.updater.text.menuCheck();
    }

    function menuOpenLabel() {
        var U = S.modules.updater;
        return U.text.menuOpen(U.check.status());
    }

    function barInfoLabel() {
        var U = S.modules.updater;
        return U.text.barInfo(U.check.status().latestSeen);
    }

    function barOpenLabel() {
        return S.modules.updater.text.barOpen();
    }

    function barVisible() {
        var sched = schedule();
        return sched ? sched.visible() === true : false;
    }

    function onCheck() {
        var U = S.modules.updater;
        U.check.run({ manual: true }, function (status) {
            S.kernel.ui.notify(U.text.checkResult(status));
        });
    }

    function onOpen() {
        S.kernel.ui.openSettings('updater');
    }

    S.kernel.register({
        id:       'updater',
        priority: S.Priority.Idle,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        // Late-binding refs: ui.js and texts.js load after this file.
        ui: {
            tab: 'misc',
            section: {
                id:      'updater',
                title:   'Updates',
                heading: 'Updates',
                icon:    '⟳',
                render: function ($body, h) {
                    if (S.modules.updater.renderSection) {
                        return S.modules.updater.renderSection($body, h);
                    }
                },
                summary: function () {
                    return S.modules.updater.summary
                        ? S.modules.updater.summary()
                        : '';
                }
            }
        },
        menu: {
            title: 'Updates',
            items: [
                { label: menuStatusLabel, enabled: false },
                { label: menuCheckLabel,  onSelect: onCheck },
                { label: menuOpenLabel,   onSelect: onOpen }
            ]
        },
        // A root entry with a submenu, never a plain clickable root item: the
        // AIR host does not reliably fire SELECT on root items.
        barMenu: {
            title: 'New version available',
            items: [
                { label: barInfoLabel, enabled: false },
                { label: barOpenLabel, onSelect: onOpen }
            ],
            visible: barVisible
        }
    });

}(Steward));
