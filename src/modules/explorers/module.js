/*
 * explorers module.
 *
 * Periodically dispatches idle explorers to the task chosen by the
 * precedence chain documented in docs/CORE_USAGE.md (Rule 5):
 *
 *   1. settings.overrides[<name>]                  — Steward's per-explorer
 *                                                     override (most specific)
 *   1b. kind allowed searches                       — settings.kinds[<GetType>]
 *      (core.specialists.chooseTask); an explorer that can run none of
 *      its kind's allowed searches is left idle and logged once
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

    // The reader lives in ui.js and is looked up at call time, so the
    // dashboard's merge is the only one.
    function readSettings() {
        return S.modules.explorers.readSettings();
    }

    // Kinds already reported as "left idle", keyed by GetType string, with
    // the signature of what was reported. Memory only: a reload logs again
    // once, which is wanted after a script update.
    var idleNoted = {};

    // Per-explorer overrides accept ANY known ExplorerTask — both treasure
    // searches and adventure-zone searches. Dispatch packet selection
    // (taskId=1 vs taskId=2) is handled inside core.specialists.send via
    // EXPLORER_TASK_PACKET. Validation goes through core.specialists.knownTask
    // so we don't duplicate the enum list here.
    // Returns { task, idle, kindKey, sig, choice }: `idle` when the kind's
    // allowed searches hold nothing this explorer can run; `kindKey` and
    // `sig` feed the once-per-change idle log.
    function pickForExplorer(explorer, ctx) {
        var s = readSettings();
        var c = S.core.specialists;

        // 1. Per-name override (Steward's settings).
        if (s.overrides) {
            var name = c.name(explorer);
            var enumVal = c.namedOverride(s.overrides, name);
            if (enumVal) {
                if (c.knownTask(enumVal)) {
                    return { task: enumVal, idle: false, kindKey: null, sig: null, choice: null };
                }
                S.kernel.warn('explorers',
                    'override for', name, 'is not a recognised ExplorerTask value:', enumVal);
            }
        }

        // 2-5. Kind allowed searches, then host per-type, event-aware, host
        // global, baseline — all behind chooseTask, which never throws.
        var choice = c.chooseTask(explorer, ctx ? { ctx: ctx } : undefined);
        var kindKey = (choice.kind === null || choice.kind === undefined) ? null : String(choice.kind);
        if (choice.idle) {
            return {
                task: null, idle: true, kindKey: kindKey, choice: choice,
                sig: choice.set.join(',') + '|' + choice.events + '|' + choice.tasks.join(',')
            };
        }
        // The Short fallback only covers an unrestricted pick that failed;
        // a restricted choice always names an allowed task.
        return { task: choice.task || S.ExplorerTask.Short, idle: false,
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

        for (var i = 0; i < idleExplorers.length && dispatched < room; i++) {
            var spec = idleExplorers[i];
            var picked = pickForExplorer(spec);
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

    function boot() {
        idleNoted = {};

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
            // not checked against the kind.
            var fromOverride = false;
            try {
                fromOverride = c.namedOverride(readSettings().overrides, c.name(spec)) === taskEnum;
            } catch (eOv) { fromOverride = false; }
            if (!fromOverride && !c.taskAllowed(spec, taskEnum)) {
                S.kernel.log('explorers', c.label(uidKey, displayName), 'task', taskEnum,
                    'no longer allowed — skipping');
                return;
            }

            try {
                var ok = c.send(spec, taskEnum);
                if (ok) {
                    c.sendGuard.note('explorers', uidKey, displayName, taskEnum);
                    S.kernel.log('explorers', 'sent', c.label(uidKey, displayName), '→', taskEnum);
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
