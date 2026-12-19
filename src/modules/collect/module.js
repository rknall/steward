/*
 * Collect module.
 *
 * Clicks map pickups, up to CLICK_BATCH_MAX per plan(). The targets come from
 * S.core.pickups.targets(): on the home island the collectibles whose name
 * matches the pattern list, on an adventure zone also the quest objects an
 * open quest still waits to have clicked. Every other zone is left alone.
 * On the island of a scenario run only what a running quest names is clicked:
 * its click-trigger objects and the host collectibles its end conditions
 * count, as S.core.pickups.targets() lists them. Pattern collectibles are not
 * clicked, because the scenario's quests count each pick-up and one taken
 * early is lost to them. For the same reason a scenario island gets one
 * click per plan(): its quests carry no remaining counts, so a batch chosen
 * from one read could overshoot a quest.
 *
 * Each click runs as S.core.pickups.click(target) through
 * S.core.actions.attempt, so it counts only once the object is seen gone
 * from its grid or no longer selectable. One plan() starts a batch of these
 * attempts; the queue keeps its send gap between the selects, and each
 * check then runs after the whole batch's selects, by which time the object
 * has usually left its grid. All the batch's queue entries keep this module
 * busy, so the next plan() comes only after every click of the batch
 * settled and no target is clicked twice at once; a verified click wakes the
 * module for the next batch.
 *
 * On adventures the setting adventureZones switches clicking on or off, and
 * isReady() holds while the adventures module has queue work in flight, so a
 * click never lands between the steps of an attack it is pacing.
 *
 * A click that did not verify (or did not start) puts its zone and grid into
 * a memory-only retry table and is not tried again for CLICK_RETRY_MS; other
 * targets go first meanwhile.
 *
 * Tributes: on the home island the module also takes the tribute of the
 * placed bonus buildings (S.core.tributes), at most one per plan() and only
 * when no pickup was chosen. A tribute counts once the building's timer quest
 * appears, and a quest read that is unreadable or partial never counts as
 * ready. readyTributes() is the one answer to "which tributes would collect
 * take now"; the production window header reads it too, so its count and the
 * click choice cannot differ. A missed tribute uses the same retry table.
 *
 * Collectible detection: the host flag
 * CollectionsManager.getBuildingIsCollectible(name) alone also matches
 * terrain rocks, depleted mines and charcoal piles (what the client's F4
 * "pickup all" sweeps), so a name pattern is required on top. Use
 * the Discover button on the Buildings tab to log every candidate on
 * the current map and tune the pattern list.
 */

(function (S) {

    if (!S.modules.collect) S.modules.collect = {};

    // How long a failed click waits before the same target is tried again.
    var CLICK_RETRY_MS = 60000;

    // Up to this many clicks start per plan(). Each check then runs this many
    // queue gaps after its select, long enough for the object to leave its
    // grid so it verifies on its first poll; more would add no speed and only
    // make other modules' queue work wait behind the batch.
    var CLICK_BATCH_MAX = 5;

    // Module-private state. Persists across ticks but not across reboots.
    var state = {
        lastUnmatchedSig: null,
        // 'zoneId:grid' -> time from which that target may be clicked again.
        retries: {}
    };

    // The reader lives in ui.js; it is looked up on each call so the module
    // object can be replaced in tests.
    function readSettings() {
        return S.modules.collect.readSettings();
    }

    // Read through the module object at call time so tests can replace it.
    function now() {
        return S.modules.collect.now();
    }

    function retryKey(t) {
        return t.zoneId + ':' + t.grid;
    }

    function isReady(ctx) {
        var s = readSettings();
        if (!s || !s.enabled) return false;
        if (!ctx.zone) return false;
        if (ctx.zone.isHome) {
            // The home branch waits for a loaded, settled home, as the
            // home-only modules do; collect itself stays ungated for adventures.
            return ctx.zone.homeReady === true &&
                (!!(s.namePatterns && s.namePatterns.length) || s.tributes === true);
        }
        if (ctx.zone.isAdventure) {
            if (s.adventureZones !== true) return false;
            // The adventure run paces attacks through the queue; a click in
            // between would delay or reorder its steps.
            return !S.kernel.queue.isModuleBusy('adventures');
        }
        return false;
    }

    // Collectibles exist but none match. Logged once per distinct unmatched
    // set so a stale map doesn't spam the log every tick; repeats go to debug.
    function noteUnmatched(patterns) {
        var bld = S.core.buildings;
        var src = bld.list();
        var collectibleCount = 0;
        var unmatchedSamples = [];
        var seenUnmatched = {};
        var MAX_SAMPLES = 8;

        for (var i = 0; i < src.length; i++) {
            if (!bld.isCollectible(src[i])) continue;
            var name = bld.name(src[i]);
            if (S.core.pickups.matches(name, patterns)) continue;
            collectibleCount++;
            if (!seenUnmatched[name] && unmatchedSamples.length < MAX_SAMPLES) {
                seenUnmatched[name] = true;
                unmatchedSamples.push(name);
            }
        }
        if (collectibleCount === 0) return;

        var sig = patterns.join('|') + '|' + unmatchedSamples.join(',');
        var firstTime = (state.lastUnmatchedSig !== sig);
        state.lastUnmatchedSig = sig;
        var msg = ['host has', collectibleCount,
                   'collectible(s) on map but none match patterns:',
                   patterns.join(',') || '(empty)',
                   '— unmatched samples:',
                   unmatchedSamples.length ? unmatchedSamples.join(', ') : '(none)'];
        if (firstTime) S.kernel.log.apply(null, ['collect'].concat(msg));
        else            S.kernel.debug.apply(null, ['collect'].concat(msg));
    }

    function onClickDone(t, key, tribute) {
        return function (result) {
            if (result && result.status === S.ActionResult.Verified) {
                delete state.retries[key];
                if (tribute) {
                    S.kernel.log('collect', 'collected tribute ' + S.core.locale.bui(t.name) +
                                 ' (' + t.name + ') at ' + t.grid);
                } else {
                    S.kernel.log('collect', 'picked up ' + t.name + ' at ' + t.grid);
                }
                // The busy contract still spaces the clicks; this only skips
                // the wait for the next regular tick.
                S.kernel.scheduler.wake('collect', 0);
                return;
            }
            state.retries[key] = now() + CLICK_RETRY_MS;
            S.kernel.debug('collect', t.name + ' at ' + t.grid + ' not picked up (' +
                           ((result && (result.reason || result.status)) || 'no result') +
                           '), retry in ' + (CLICK_RETRY_MS / 1000) + ' s');
        };
    }

    // True while a scenario run's island is viewed. Asked of the adventures
    // module at call time (S.modules.adventures.trips.scenarioViewed, read-only);
    // without it no zone is a scenario island. Renaming it must update this.
    function scenarioIsland() {
        var a = S.modules.adventures;
        var tr = a && a.trips;
        return !!(tr && typeof tr.scenarioViewed === 'function' && tr.scenarioViewed());
    }

    // The tributes collect would take now: placed, ready and switched on.
    // Null when there is nothing to report: the module or its Tributes switch
    // is off, the list is unreadable (off home, building read failed), or no
    // placed building has its switch on. [] means tributes are in play but
    // none is ready. plan() and the production window header both read this.
    function readyTributes(s) {
        s = s || readSettings();
        if (!s || s.enabled !== true || s.tributes !== true) return null;
        var rows;
        try {
            rows = S.core.tributes.list();
        } catch (e) {
            // Fail closed: a read that throws is unreadable, never "none".
            rows = null;
        }
        if (!rows) return null;
        var pick = s.tributeBuildings || {};
        var inPlay = 0;
        var ready = [];
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (!r.placed || pick[r.building] === false) continue;
            inPlay++;
            if (r.state === S.TributeState.Ready) ready.push(r);
        }
        if (inPlay === 0) return null;
        return ready;
    }

    // Up to max entries of list whose retry wait has passed, as [{ t, key }]
    // in list order. An expired wait is dropped from the table.
    function dueTargets(list, max) {
        var at = now();
        var out = [];
        for (var i = 0; i < list.length && out.length < max; i++) {
            var k = retryKey(list[i]);
            if (state.retries.hasOwnProperty(k)) {
                if (state.retries[k] > at) continue;
                delete state.retries[k];
            }
            out.push({ t: list[i], key: k });
        }
        return out;
    }

    // Starts one click attempt; a def that throws or does not start puts the
    // target into the retry table like a miss.
    function start(t, key, def, tribute) {
        var started = false;
        try {
            started = S.core.actions.attempt(def(), onClickDone(t, key, tribute));
        } catch (e) {
            S.kernel.error('collect', 'click on ' + t.name + ' at ' + t.grid + ' threw:', e);
        }
        if (!started) {
            state.retries[key] = now() + CLICK_RETRY_MS;
            S.kernel.debug('collect', 'click on ' + t.name + ' at ' + t.grid + ' did not start');
        }
    }

    // Starts the pickup click of one due entry. A function of its own, so the
    // click closure binds this entry and not a loop variable.
    function startPickup(d) {
        start(d.t, d.key, function () { return S.core.pickups.click(d.t); }, false);
    }

    // Takes at most one ready, switched-on tribute that is not waiting out a
    // retry.
    function planTribute(s) {
        var rows = readyTributes(s);
        if (!rows) return;
        var due = dueTargets(rows, 1)[0];
        if (!due) return;
        start(due.t, due.key, function () { return S.core.tributes.click(due.t); }, true);
    }

    function plan(ctx) {
        var s = readSettings();
        var patterns = S.core.pickups.patterns(s.namePatterns || []);
        var adventure = !!(ctx && ctx.zone && ctx.zone.isAdventure);
        var home = !!(ctx && ctx.zone && ctx.zone.isHome);
        // A scenario's quests count every pick-up, so there only what a
        // running quest names is clicked: its click-trigger objects and the
        // host collectibles its end conditions count. Pattern collectibles
        // are not clicked.
        var scenario = adventure && scenarioIsland();
        S.core.buildings.invalidate();

        // With no pattern on home there is nothing to pick up and nothing to
        // report as unmatched; the plan runs only for the tributes.
        if (!(home && patterns.length === 0)) {
            var list = S.core.pickups.targets(scenario
                ? { quests: true, running: true }
                : { patterns: patterns, quests: adventure });
            if (list === null) return;

            // A batch of attempts per plan, so the checks of earlier clicks
            // run while later selects go out; a scenario island takes one,
            // since its quests have no counts to size a batch against. A
            // chosen pickup never hands the turn to a tribute, even when
            // none of its clicks started.
            var dues = dueTargets(list, scenario ? 1 : CLICK_BATCH_MAX);
            if (dues.length > 0) {
                for (var i = 0; i < dues.length; i++) startPickup(dues[i]);
                return;
            }
            if (list.length === 0 && !scenario) noteUnmatched(patterns);
        }

        if (home && s.tributes === true) planTribute(s);
    }

    // Seeds every default key the stored settings lack, so readers of the raw
    // stored object (the adventure run reads adventureZones) see them. A
    // stored value always wins; nothing is written when no key was missing.
    function seedSettings() {
        var defaults = S.modules.collect.defaultSettings;
        var stored = S.kernel.settings.read('collect');
        if (!stored) {
            S.kernel.settings.write('collect', defaults);
            return;
        }
        var missing = false;
        for (var key in defaults) {
            if (defaults.hasOwnProperty(key) && !stored.hasOwnProperty(key)) missing = true;
        }
        if (missing) S.kernel.settings.write('collect', readSettings());
    }

    function boot() {
        seedSettings();
    }

    S.modules.collect.CLICK_RETRY_MS = CLICK_RETRY_MS;
    S.modules.collect.CLICK_BATCH_MAX = CLICK_BATCH_MAX;
    S.modules.collect.readyTributes = readyTributes;
    S.modules.collect.now = function () { return S.kernel.now(); };

    S.kernel.register({
        id:       'collect',
        priority: S.Priority.Normal,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        // Hooks are wrapped in closures so they resolve S.modules.collect.*
        // at call time. ui.js loads AFTER module.js (alphabetical concat
        // order), so a direct reference here would be undefined and
        // validateUi would reject the spec.
        ui: {
            tab: 'buildings',
            section: {
                id:      'collect_pickups',
                title:   'Collect Pickups',
                heading: 'Collect pickups',
                icon:    '★',
                side: function ($side, h) {
                    if (S.modules.collect.side) S.modules.collect.side($side, h);
                },
                render: function ($main, h) {
                    if (S.modules.collect.render) S.modules.collect.render($main, h);
                },
                summary: function (h) {
                    return S.modules.collect.summary ? S.modules.collect.summary(h) : '';
                },
                tiles: function (h) {
                    return S.modules.collect.tiles ? S.modules.collect.tiles(h) : [];
                }
            }
        }
    });

}(Steward));
