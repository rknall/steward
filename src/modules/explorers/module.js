/*
 * explorers module.
 *
 * Periodically dispatches idle explorers to the task chosen by the
 * precedence chain documented in docs/CORE_USAGE.md (Rule 5):
 *
 *   1. settings.overrides[<name>]                  — Steward's per-explorer
 *                                                     override (most specific)
 *   1a. settings.template.entries[<uid>]            — imported client template,
 *      only in mode Template and only while no treasure event drops items
 *      (the event routing below decides then)
 *   1b. kind allowed searches                       — settings.kinds[<GetType>]
 *      (core.specialists.chooseTask); an explorer that can run none of
 *      its kind's allowed searches is left idle and logged once
 *   1c. treasure event                              — while a treasure event
 *      drops items and "Treasure during events" is on: event treasure
 *      searches only (never the artefact search, BeanACollada or an
 *      adventure-zone search); step 2 is consulted during events only
 *      with settings.eventBeatsHostDefault off
 *   2. mainSettings.explDefTaskByType[<GetType>]   — host's per-type override
 *      (consulted inside core.specialists.pickTask)
 *   3. event-aware optimisation                     — pickTask
 *   4. mainSettings.explDefTask                     — host's global default
 *      (also inside pickTask)
 *   5. Steward.ExplorerTask.Short                   — hardcoded baseline
 *
 * Honours the kernel's busy contract: once plan() has enqueued one
 * dispatch per available explorer, the module is "busy" until those
 * dispatches drain.
 *
 * A send only counts once the explorer is seen to leave Idle: the client
 * can accept a send and never apply it, and the next plan would send the
 * same explorer again without limit. Pending and held explorers, and the
 * breaker shared with every specialist module, live in
 * S.core.specialists.sendGuard.
 *
 * P7d v0.4.0 scope: dispatch idle explorers only. Explorers already
 * working are left alone. Cancellation and re-routing are deferred
 * until the user has a real workflow that needs them.
 */

(function (S) {

    // This file is bundled before settings.js and ui.js, so it may be the
    // first to need the namespace for its exports.
    if (!S.modules.explorers) S.modules.explorers = {};

    // The reader lives in ui.js and is looked up at call time, so the
    // dashboard's merge is the only one.
    function readSettings() {
        return S.modules.explorers.readSettings();
    }

    // Kinds already reported as "left idle", keyed by GetType string, with
    // the signature of what was reported. Memory only: a reload logs again
    // once, which is wanted after a script update.
    var idleNoted = {};

    // Unrecognised override values already warned about, keyed by name and
    // value. pick is also called by UI cards that re-read every few seconds,
    // so an unchanged bad override would otherwise repeat the line forever.
    var badOverrideNoted = {};

    // Per-explorer overrides accept ANY known ExplorerTask — both treasure
    // searches and adventure-zone searches. Dispatch packet selection
    // (taskId=1 vs taskId=2) is handled inside core.specialists.send via
    // EXPLORER_TASK_PACKET. Validation goes through core.specialists.knownTask
    // so we don't duplicate the enum list here.
    // The imported template's task for this explorer, or null. Only in mode
    // Template, and never while a treasure event drops items: the event
    // routing (forceTreasureOnEvents, the kinds' events flags) decides then,
    // as it does for every explorer without a template. `ctx` is one
    // activeEventContext(), built here when a caller has none, so a caller
    // without one never reads an event as "no event". A stored task that is
    // no longer a known ExplorerTask reads as no entry.
    function templateTask(s, uidKey, ctx) {
        if (!s || s.mode !== S.SpecialistMode.Template) return null;
        if (!uidKey || !s.template || !s.template.entries) return null;
        var entries = s.template.entries;
        if (!Object.prototype.hasOwnProperty.call(entries, uidKey)) return null;
        var entry = entries[uidKey];
        if (!entry || !S.core.specialists.knownTask(entry.task)) return null;
        if (!ctx) ctx = S.core.specialists.activeEventContext();
        if (ctx && ctx.anyTreasureEvent) return null;
        return entry.task;
    }

    // Returns { task, source, idle, kindKey, sig, choice }: `source` is a
    // TaskSource value; `idle` when the kind's allowed searches hold nothing
    // this explorer can run; `kindKey` and `sig` feed the once-per-change
    // idle log. `ctx` is one activeEventContext() for the caller's whole
    // pass, built here when omitted.
    function pickForExplorer(explorer, ctx) {
        var s = readSettings();
        var c = S.core.specialists;
        if (!ctx) ctx = c.activeEventContext();

        // 1. Per-name override (Steward's settings).
        if (s.overrides) {
            var name = c.name(explorer);
            var enumVal = c.namedOverride(s.overrides, name);
            if (enumVal) {
                if (c.knownTask(enumVal)) {
                    return { task: enumVal, source: S.TaskSource.Override, idle: false,
                             kindKey: null, sig: null, choice: null };
                }
                var badKey = name + '|' + enumVal;
                if (!badOverrideNoted[badKey]) {
                    badOverrideNoted[badKey] = true;
                    S.kernel.warn('explorers',
                        'override for', name, 'is not a recognised ExplorerTask value:', enumVal);
                }
            }
        }

        // 1a. Imported template entry, keyed by the explorer's uid.
        var tmpl = templateTask(s, c.uniqueIdKey(explorer), ctx);
        if (tmpl) {
            return { task: tmpl, source: S.TaskSource.Template, idle: false,
                     kindKey: null, sig: null, choice: null };
        }

        // 2-5. Kind allowed searches, then host per-type, event-aware, host
        // global, baseline — all behind chooseTask, which never throws.
        var choice = c.chooseTask(explorer, { ctx: ctx });
        var kindKey = (choice.kind === null || choice.kind === undefined) ? null : String(choice.kind);
        if (choice.idle) {
            return {
                task: null, source: S.TaskSource.Auto, idle: true, kindKey: kindKey, choice: choice,
                sig: choice.set.join(',') + '|' + choice.events + '|' + choice.tasks.join(',')
            };
        }
        // The Short fallback only covers an unrestricted pick that failed;
        // a restricted choice always names an allowed task.
        return { task: choice.task || S.ExplorerTask.Short, source: S.TaskSource.Auto, idle: false,
                 kindKey: kindKey, sig: null, choice: choice };
    }

    // One log line per kind and per change of its allowed set, events flag
    // or runnable part, so an explorer left idle every pass does not flood
    // the log.
    function noteIdle(kindKey, result) {
        var key = kindKey === null ? '?' : kindKey;
        if (idleNoted[key] === result.sig) return;
        idleNoted[key] = result.sig;
        var c = S.core.specialists;
        var k = result.choice ? result.choice.kind : null;
        var label = c.indexedKindName(null, (k === null || k === undefined) ? '?' : k);
        var names = [];
        var set = result.choice ? result.choice.set : [];
        for (var i = 0; i < set.length; i++) names.push(c.taskLabel(set[i]) || set[i]);
        S.kernel.log('explorers', label + ': no allowed search can be sent (' +
            names.join(', ') + '; level/skill) - left idle');
    }

    // Signature (`code|force`) of the event routing last logged; undefined
    // so the first pass after boot logs it.
    var lastRoutingSig;

    // One log line per change of the treasure event or of the "Treasure
    // during events" switch, so the routing in force is visible in the log
    // without a line every pass.
    function noteRouting(ctx, force) {
        var code = (ctx && ctx.anyTreasureEvent) ? ctx.treasureEventCode : null;
        var sig = code + '|' + force;
        if (sig === lastRoutingSig) return;
        lastRoutingSig = sig;
        if (code === null) {
            S.kernel.log('explorers', 'no treasure event: normal routing');
        } else {
            S.kernel.log('explorers', 'treasure event', code,
                force ? 'live: event searches only' : 'live: Treasure during events is off');
        }
    }

    function isReady(ctx) {
        var s = readSettings();
        if (!s || !s.enabled) return false;
        if (!ctx.zone || !ctx.zone.isHome) return false;
        return true;
    }

    function plan() {
        var c = S.core.specialists;
        var R = S.kernel.read;
        var r = c.byTypeRead(S.SpecialistType.Explorer);

        // An unreadable or not yet ready list says nothing about any explorer,
        // so nothing is settled or sent; the module is woken to read again
        // soon instead of waiting for the next tick. One warn per window in
        // which the list never became readable.
        if (!R.has(r)) {
            if (R.wait('explorers', 'list', r) === 'expired') {
                S.kernel.warn('explorers', 'explorer list still unreadable:', r.why);
            }
            return;
        }
        R.clearWait('explorers', 'list');
        var all = r.value;

        // One read serves both the guard and the idle filter, so earlier
        // sends are judged against the same state this pass dispatches from.
        c.sendGuard.settle('explorers', all, R.isOk(r));
        if (all.length === 0) return;

        // The reader already leaves out entries without a stable uniqueID; an
        // entry can still lose its members after that read. The queue contract
        // needs the uid for the re-find at fire time. A dropped explorer only
        // leaves fewer candidates, never a wrong count, so unlike geologists
        // this pass does not hold on a partial list. The guard still learns
        // the list was not complete, because a dropped entry reads Idle and
        // must not count as a send that changed nothing.
        // Pending and held explorers are skipped: sending them again is the
        // loop the guard exists to stop. An explorer whose status is Unknown
        // is skipped too: its task could not be read, so it may be busy.
        var idleExplorers = [];
        for (var ie = 0; ie < all.length; ie++) {
            var st;
            try { st = c.status(all[ie]); }
            catch (eStatus) { continue; }
            if (st !== S.SpecialistStatus.Idle) continue;
            var ieKey = c.uniqueIdKey(all[ie]);
            if (!ieKey) continue;
            if (c.sendGuard.blocked(ieKey)) continue;
            idleExplorers.push(all[ie]);
        }
        if (idleExplorers.length === 0) return;

        // While the breaker is open this is 0, or 1 for a probe.
        var room = c.sendGuard.admit(idleExplorers.length);
        if (room <= 0) return;

        var s = readSettings();
        var delay = (typeof s.dispatchDelay === 'number') ? s.dispatchDelay : S.modules.explorers.defaultSettings.dispatchDelay;
        var dispatched = 0;
        // Kinds with an explorer left idle in this pass. Another explorer of
        // the same kind that can run the set (a skill the first lacks) must
        // not clear the note, or every pass would log the idle one again.
        var idleThisPass = {};
        // One event context for the whole pass, so every explorer is routed
        // against the same event state. Without it chooseTask builds its own,
        // so a failed read only costs the shared copy and the log line.
        var evCtx;
        try {
            evCtx = c.activeEventContext();
            noteRouting(evCtx, s.forceTreasureOnEvents !== false);
        } catch (eCtx) { evCtx = undefined; }

        for (var i = 0; i < idleExplorers.length && dispatched < room; i++) {
            var spec = idleExplorers[i];
            var picked = pickForExplorer(spec, evCtx);
            if (picked.idle) {
                // Not sent, so it takes no room from the explorers after it.
                noteIdle(picked.kindKey, picked);
                idleThisPass[picked.kindKey === null ? '?' : picked.kindKey] = true;
                continue;
            }
            if (picked.kindKey !== null && !idleThisPass[picked.kindKey]) {
                delete idleNoted[picked.kindKey];
            }
            var task = picked.task;
            if (!task) continue;

            // Capture uniqueID (a stable per-instance key) so the queue
            // action re-finds the SAME explorer at fire time. Two explorers
            // can share a display name (e.g. multiple "Bewitching Explorer"
            // instances of GetType=51) — name-based lookup picks one and
            // sends to it repeatedly while ignoring the rest.
            // The key is read again here, so an entry can still turn
            // unreadable between the idle filter and this read. A null key
            // would queue an action that can never re-find its explorer.
            var uidKey = c.uniqueIdKey(spec);
            if (!uidKey) continue;
            var name = c.learn(spec, uidKey);
            S.kernel.queue.add('explorers.dispatch',
                [uidKey, name, task],
                i === 0 ? 0 : delay);
            dispatched++;
        }

        if (dispatched > 0) {
            S.kernel.log('explorers', 'queued dispatch for', dispatched, 'idle explorer(s)');
        }
    }

    S.modules.explorers.pick         = pickForExplorer;
    S.modules.explorers.templateTask = templateTask;

    function boot() {
        idleNoted = {};
        lastRoutingSig = undefined;

        // Seed defaults on first run.
        if (!S.kernel.settings.read('explorers')) {
            S.kernel.settings.write('explorers',
                S.modules.explorers.defaultSettings);
        }

        // Register the dispatch action.
        S.kernel.queue.action('explorers.dispatch', function (params) {
            var uidKey = params[0];
            var displayName = params[1] || '';
            var taskEnum = params[2];
            var c = S.core.specialists;

            // Re-find the explorer by uniqueID (display names can repeat
            // across instances; uniqueID is stable per-instance). A read that
            // cannot tell ends here without a warning: the reader already
            // logged and the next plan dispatches again.
            var spec = null;
            try {
                var l = c.lookup(uidKey);
                if (!l.ok) return;
                spec = l.spec;
            } catch (e) {
                S.kernel.error('explorers', 'lookup for', c.label(uidKey, displayName), 'threw:', e);
                return;
            }

            if (!spec) {
                S.kernel.warn('explorers', 'could not re-find', c.label(uidKey, displayName),
                              '— skipping');
                return;
            }
            c.learn(spec, uidKey);
            // An Unknown status is not "busy": its task could not be read, and
            // the log must not claim the explorer was seen working.
            var st = c.status(spec);
            if (st !== S.SpecialistStatus.Idle) {
                S.kernel.log('explorers', c.label(uidKey, displayName),
                    st === S.SpecialistStatus.Unknown
                        ? 'status unknown — skipping'
                        : 'no longer idle — skipping');
                return;
            }

            // A Save between plan and send can take the task out of the
            // kind's allowed searches. A task that came from the by-name
            // override still naming it is the user's explicit choice and is
            // not checked against the kind; nor is a task the template still
            // names, unless a treasure event started since the plan.
            var fireCtx = c.activeEventContext();
            var fromOverride = false;
            var fromTemplate = false;
            try {
                var fireSettings = readSettings();
                fromOverride = c.namedOverride(fireSettings.overrides, c.name(spec)) === taskEnum;
                fromTemplate = !fromOverride &&
                    templateTask(fireSettings, uidKey, fireCtx) === taskEnum;
            } catch (eOv) { fromOverride = false; fromTemplate = false; }
            if (!fromOverride && !fromTemplate && !c.taskAllowed(spec, taskEnum, fireCtx)) {
                S.kernel.log('explorers', c.label(uidKey, displayName), 'task', taskEnum,
                    'no longer allowed — skipping');
                return;
            }

            try {
                var ok = c.send(spec, taskEnum);
                if (ok) {
                    c.sendGuard.note('explorers', uidKey, displayName, taskEnum);
                    S.kernel.log('explorers', 'sent', c.label(uidKey, displayName), '→', taskEnum +
                        (fromTemplate ? ' (template)' : ''));
                } else {
                    S.kernel.warn('explorers', 'send returned false for', c.label(uidKey, displayName));
                }
            } catch (e) {
                S.kernel.error('explorers', 'send threw for', c.label(uidKey, displayName), ':', e);
            }
        });

    }

    S.kernel.register({
        id:       'explorers',
        priority: S.Priority.Normal,
        homeOnly: true,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        // Late-binding refs — see collect/module.js for why.
        ui: {
            tab: 'specialists',
            section: {
                id:    'explorers',
                title: 'Explorers',
                icon:  '⌖',
                side: function ($side, h) {
                    if (S.modules.explorers.side) {
                        return S.modules.explorers.side($side, h);
                    }
                },
                render: function ($main, h) {
                    if (S.modules.explorers.render) {
                        return S.modules.explorers.render($main, h);
                    }
                },
                summary: function (h) {
                    return S.modules.explorers.summary
                        ? S.modules.explorers.summary(h)
                        : '';
                },
                tiles: function (h) {
                    return S.modules.explorers.tiles
                        ? S.modules.explorers.tiles(h)
                        : [];
                }

            }
        }
    });

}(Steward));
