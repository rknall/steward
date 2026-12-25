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
 * early is lost to them. For the same reason a batch there never takes more
 * objects of one name than a running quest still needs
 * (S.core.quests.pickupNeeds()). The client counts a pick-up only some time
 * after the object is gone, so the clicks already started for a quest step are
 * remembered and are not spent twice while its count is still old. A name
 * whose need is unknown or used up, and each click-trigger object, gets one
 * click per plan().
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
        retries: {},
        // For the scenario island zoneId: quest step key -> { left, rest },
        // the left last read and how many more pickups may still be started
        // for the step.
        rests: { zoneId: null, steps: {} }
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

    // How many more pickups may be started for the step of one pickupNeeds()
    // row, or null when its left is unreadable. An unreadable read keeps the
    // record, so the clicks already started stay remembered.
    function stepRest(need, steps) {
        if (need.left === null) return null;
        var r = S.kernel.is.has(steps, need.key) ? steps[need.key] : null;
        // More left than before is a new round of the quest.
        if (r === null || need.left > r.left) r = steps[need.key] = { left: need.left, rest: need.left };
        r.left = need.left;
        r.rest = Math.min(r.rest, need.left);
        return r.rest;
    }

    // Name -> how many of its pickups one plan may start: the largest rest of
    // the steps that name it, and at least 1. It is 1 when any of these steps
    // is unreadable, because the need is then not known.
    function pickupCaps(needs) {
        var caps = {};
        var unknown = {};
        for (var i = 0; i < needs.length; i++) {
            var name = needs[i].name;
            // Read for every row, so each step's record is brought up to date.
            var rest = stepRest(needs[i], state.rests.steps);
            if (rest === null) unknown[name] = true;
            var cap = S.kernel.is.has(caps, name) ? caps[name] : 1;
            caps[name] = S.kernel.is.has(unknown, name) ? 1 : Math.max(cap, rest);
        }
        return caps;
    }

    // Takes the pickups about to be started off the rest of every step that
    // counts them. One that then misses is taken off too: that can only make
    // the next batch smaller, never too large.
    function noteStarted(dues, needs) {
        var steps = state.rests.steps;
        for (var i = 0; i < dues.length; i++) {
            if (dues[i].t.kind !== 'collectible') continue;
            for (var j = 0; j < needs.length; j++) {
                var n = needs[j];
                if (n.name !== dues[i].t.name || n.key === null || !S.kernel.is.has(steps, n.key)) continue;
                steps[n.key].rest = Math.max(0, steps[n.key].rest - 1);
            }
        }
    }

    // How many targets named like t one plan may take under caps. A
    // click-trigger object has no count to go by, so it gets 1.
    function capOf(t, caps) {
        return t.kind === 'collectible' && S.kernel.is.has(caps, t.name) ? caps[t.name] : 1;
    }

    // Up to max entries of list whose retry wait has passed, as [{ t, key }]
    // in list order. An expired wait is dropped from the table. With caps (see
    // pickupCaps) also no more of one name than its cap; a target that waits
    // for its retry uses none of it.
    function dueTargets(list, max, caps) {
        var at = now();
        var out = [];
        var taken = {};
        for (var i = 0; i < list.length && out.length < max; i++) {
            var k = retryKey(list[i]);
            if (state.retries.hasOwnProperty(k)) {
                if (state.retries[k] > at) continue;
                delete state.retries[k];
            }
            if (caps) {
                var name = list[i].name;
                var count = S.kernel.is.has(taken, name) ? taken[name] : 0;
                if (count >= capOf(list[i], caps)) continue;
                taken[name] = count + 1;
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

    // The due pickups of a scenario island, sized to what its quests still
    // need and noted as started. The records are dropped only on another zone:
    // a quest that is missing from one read must keep what was sent for it.
    function scenarioDues(list) {
        var zoneId = S.core.zone.id();
        if (state.rests.zoneId !== zoneId) state.rests = { zoneId: zoneId, steps: {} };
        var needs = S.core.quests.pickupNeeds() || [];
        var dues = dueTargets(list, CLICK_BATCH_MAX, pickupCaps(needs));
        noteStarted(dues, needs);
        return dues;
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
            // run while later selects go out; on a scenario island it is
            // sized to what the running quests still need. A chosen pickup
            // never hands the turn to a tribute, even when none of its clicks
            // started.
            var dues = scenario ? scenarioDues(list) : dueTargets(list, CLICK_BATCH_MAX);
            if (dues.length > 0) {
                for (var i = 0; i < dues.length; i++) startPickup(dues[i]);
                return;
            }
            if (list.length === 0 && !scenario) noteUnmatched(patterns);
        }

        if (home && s.tributes === true) planTribute(s);
    }

    // Seeded because the adventure run reads adventureZones from the raw
    // stored object, which must therefore carry every default key.
    function boot() {
        S.kernel.settings.seed('collect', S.modules.collect.defaultSettings);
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
