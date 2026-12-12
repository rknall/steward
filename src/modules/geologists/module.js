/*
 * Geologists module.
 *
 * Dispatches idle geologists to deposit-search tasks. Each tick:
 *
 *   0. Settle earlier sends through the shared send guard
 *      (S.core.specialists.sendGuard): a send counts once the geologist
 *      leaves Idle. Pending and held geologists are not candidates, and
 *      pending ones count as on task for their deposit.
 *   1. Walk every enabled deposit type (ordered by S.core.deposits.types).
 *   2. Compute "wanted slots" per deposit:
 *        wanted = max - onMapCount - onTaskCount
 *      where onMapCount = current deposits of that type on the home zone,
 *            onTaskCount = busy geologists currently searching it.
 *   3. For each wanted slot, pick the best idle geologist via
 *      S.core.specialists.bestGeologistForDeposit (capacity primary,
 *      speed tiebreak; ignores friendpremiumbuff1 — see core/specialists/
 *      geologists.js for the algorithm). Two filters narrow the pool
 *      first, and a geologist must pass both (an intersection):
 *        - a geologist pinned by name in `overrides` is only eligible
 *          for the deposits in its override list;
 *        - a deposit row may carry `kinds`, a list of geologist kinds
 *          (host GetType numbers). A listed type takes only geologists
 *          of those kinds. A kind listed for any type is reserved: it
 *          searches only the types that list it and stays idle
 *          otherwise. A geologist whose kind cannot be read never
 *          enters a listed type, and searches default types as usual.
 *   4. Collect the picks, then enqueue them via
 *      queue.add('geologists.dispatch', ...) unless the specialist list
 *      lost entries during the pass; such a pass queues nothing. While
 *      the guard's breaker is open it stops this step or limits it to
 *      a single probe.
 *
 * Honours the kernel's busy contract: once plan() has enqueued one
 * dispatch per intended slot the module is "busy" until the queue
 * drains. No second plan() call piles work on top.
 *
 * With the removeDepleted setting on, plan() also removes depleted deposit
 * buildings of the managed types, one per tick (see planRemoval).
 *
 * Mine building / leveling / buffing is intentionally out of v1 scope
 * (see plan: defer to v2 once core/buildings.place() exists). v1 is
 * dispatch-only.
 */

(function (S) {

    if (!S.modules.geologists) S.modules.geologists = {};

    // The reader lives in ui.js; it is looked up at call time.
    function readSettings() {
        return S.modules.geologists.readSettings();
    }

    function isReady(ctx) {
        var s = readSettings();
        if (!s || !s.enabled) return false;
        if (!ctx.zone || !ctx.zone.isHome) return false;
        return true;
    }

    // Count busy geologists currently searching the given depositIndex
    // (their task sub type matches). autoTSO counts the same way.
    function busyOnDeposit(geos, depositIndex) {
        var c = S.core.specialists;
        var count = 0;
        for (var i = 0; i < geos.length; i++) {
            var g = geos[i];
            if (!g) continue;
            var st;
            try { st = c.status(g); }
            catch (e) { continue; }
            // An Unknown geologist's task could not be read, so it is not
            // known to be searching this deposit and is not counted here.
            if (st === S.SpecialistStatus.Idle || st === S.SpecialistStatus.Unknown) continue;
            if (c.searchingIndex(g) === depositIndex) count++;
        }
        return count;
    }

    // Number of entries in `tags` equal to `name`.
    function countTag(tags, name) {
        var n = 0;
        for (var i = 0; i < tags.length; i++) {
            if (tags[i] === name) n++;
        }
        return n;
    }

    // The kind list of a deposit row: finite numbers only, without
    // duplicates, sorted ascending. An absent key and a stored [] both give
    // [], so readers never have to tell the two apart.
    function rowKinds(row) {
        var out = [];
        if (!row || !Array.isArray(row.kinds)) return out;
        var seen = {};
        for (var i = 0; i < row.kinds.length; i++) {
            var k = row.kinds[i];
            if (typeof k !== 'number' || !isFinite(k)) continue;
            if (seen[String(k)] === true) continue;
            seen[String(k)] = true;
            out.push(k);
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }

    // Kind lists per deposit name and the set of reserved kinds, built from
    // the rows of the known deposit types only, so stale keys in the stored
    // map have no effect. A row counts whether its Search toggle is on or
    // off: listing a kind reserves it, even for a type that is not searched.
    function kindRule(depCfg, types) {
        var rule = { lists: {}, reserved: {} };
        depCfg = depCfg || {};
        types = types || [];
        for (var t = 0; t < types.length; t++) {
            var info = types[t];
            if (!info || !Object.prototype.hasOwnProperty.call(depCfg, info.name)) continue;
            var ks = rowKinds(depCfg[info.name]);
            if (!ks.length) continue;
            var list = {};
            for (var i = 0; i < ks.length; i++) {
                list[String(ks[i])] = true;
                rule.reserved[String(ks[i])] = true;
            }
            rule.lists[info.name] = list;
        }
        return rule;
    }

    // Filter `geos` to those eligible for `depositName`. A geologist with a
    // name override is eligible only when that list contains the deposit. On
    // top of that, a deposit with a kind list takes only geologists of a
    // listed kind, and a deposit without one takes every geologist whose
    // kind is not reserved. An unreadable kind (null) fails closed for
    // listed deposits. Without `rule` no kind lists apply.
    function eligibleForDeposit(geos, depositName, overrides, rule) {
        var c = S.core.specialists;
        var lists = (rule && rule.lists) || {};
        var reserved = (rule && rule.reserved) || {};
        var list = Object.prototype.hasOwnProperty.call(lists, depositName) ? lists[depositName] : null;
        var out = [];
        for (var i = 0; i < geos.length; i++) {
            var g = geos[i];
            var ov = c.namedOverride(overrides, c.name(g));
            if (ov && ov.length) {
                var allowed = false;
                for (var j = 0; j < ov.length; j++) {
                    if (ov[j] === depositName) { allowed = true; break; }
                }
                if (!allowed) continue;
            }
            var k = c.kind(g);
            if (list) {
                if (k === null || list[String(k)] !== true) continue;
            } else if (k !== null && reserved[String(k)] === true) {
                continue;
            }
            out.push(g);
        }
        return out;
    }

    // Depleted-deposit removal. One removal per plan, spaced by the dispatch
    // delay, each checked on a later plan: the grid must lose its depleted
    // building. REMOVE_MISSES unverified removals in a row open the breaker
    // (same pattern as the specialist send guard) and pause removal.
    // A removal is judged only on a read of the same map generation it was
    // sent in, on a loaded home map: a building list read right after a map
    // change may still be filling, and every building would read as gone.
    // A deposit that is already being destroyed (for example after a script
    // reload forgot the earlier send) is recorded as pending too, so it is
    // judged the same way and never sent a second destruct.
    var REMOVE_VERIFY_MS = 30000;
    var removePending = {};   // grid -> { at: time sent, epoch: zone epoch then }
    var removeBreaker = S.core.breaker.create({
        category:   'geologists',
        label:      'depleted removal',
        missText:   'removals in a row did not remove their deposit',
        pausedText: 'depleted-deposit removal is paused',
        resumeText: 'removal resumes'
    });

    function removeKey(g) { return String(g); }

    function markRemovePending(g) {
        removePending[removeKey(g)] = {
            at:    S.kernel.now(),
            epoch: S.kernel.read.epoch()
        };
    }

    function planRemoval(s, delay) {
        if (!s || !s.removeDepleted) return;
        if (!S.core.deposits || !S.core.deposits.depletedManagedRead) return;
        var r;
        try { r = S.core.deposits.depletedManagedRead(); }
        catch (e) {
            S.kernel.warn('geologists', 'depleted list failed:', e);
            return;
        }
        // A pending removal is verified by its building being gone, so an
        // unreadable or not yet ready building list must not touch the
        // pending set: every building would read as gone.
        if (!S.kernel.read.isOk(r)) return;
        // The same holds while the home map is not loaded or not viewed.
        var home = S.core.construction.homeRead();
        if (!S.kernel.read.isOk(home) || home.value.home !== true) return;
        var list = r.value;
        var present = {};
        var i;
        for (i = 0; i < list.length; i++) {
            present[removeKey(S.core.buildings.grid(list[i]))] = true;
        }
        var t = S.kernel.now();
        var waiting = false;
        for (var k in removePending) {
            if (!Object.prototype.hasOwnProperty.call(removePending, k)) continue;
            var p = removePending[k];
            // Sent before the last map change: this list may predate the
            // reload, so restart the judgement in the current generation
            // and keep the send time for the timeout.
            if (!S.kernel.read.inEpoch(p.epoch)) {
                p.epoch = S.kernel.read.epoch();
                waiting = true;
                S.kernel.debug('geologists', 'removal of grid ' + k +
                               ' carried over a map change - judged on the next read');
                continue;
            }
            if (!present[k]) {
                delete removePending[k];
                removeBreaker.verify('removal of grid ' + k);
            } else if (t - p.at >= REMOVE_VERIFY_MS) {
                delete removePending[k];
                removeBreaker.miss();
            } else {
                waiting = true;
            }
        }
        if (waiting) return;
        for (i = 0; i < list.length; i++) {
            var key = removeKey(S.core.buildings.grid(list[i]));
            if (removePending[key]) continue;
            if (removeBreaker.admit(1) <= 0) return;
            S.kernel.queue.add('geologists.removeDepleted', [S.core.buildings.grid(list[i])], delay);
            return;
        }
    }

    function plan() {
        var c = S.core.specialists;
        var s = readSettings();
        // One delay for both queues. A stored value that is not a number falls
        // back to the default, not to 0, so a bad setting cannot send at once.
        var delay = (s && typeof s.dispatchDelay === 'number') ? s.dispatchDelay
            : S.modules.geologists.defaultSettings.dispatchDelay;
        planRemoval(s, delay);
        if (!S.core.deposits || !S.core.deposits.types) {
            S.kernel.error('geologists', 'core.deposits.types unavailable — bundle order issue?');
            return;
        }

        var R = S.kernel.read;
        var r = c.byTypeRead(S.SpecialistType.Geologist);
        // A dropped busy geologist would shorten busyOnDeposit, raise wanted
        // and over-dispatch the healthy idle ones, and an Unknown one may be
        // busy on any deposit, so a list that is not complete, or that holds
        // an Unknown status, plans nothing. The module is woken to read again
        // soon instead of waiting for the next tick.
        if (R.isOk(r)) {
            var unknown = 0;
            for (var iu = 0; iu < r.value.length; iu++) {
                var su;
                try { su = c.status(r.value[iu]); }
                catch (eU) { su = S.SpecialistStatus.Unknown; }
                if (su === S.SpecialistStatus.Unknown) unknown++;
            }
            // The wait takes an ok Result as go, so the Unknown case waits on
            // a partial Result of the same list.
            if (unknown > 0) r = R.partial(r.value, unknown, 'status unknown ' + unknown, r.zoneId);
        }
        if (!R.isOk(r)) {
            if (R.wait('geologists', 'list', r) === 'expired') {
                S.kernel.warn('geologists', 'geologist list still not readable:', r.why);
            }
            return;
        }
        R.clearWait('geologists', 'list');
        var allGeos = r.value;
        // The checks above make this read complete, so the guard may judge
        // an Idle geologist as a missed send.
        c.sendGuard.settle('geologists', allGeos, true);
        if (!allGeos.length) return;

        // Idle pool: idle status AND a stable uniqueID. The reader already
        // leaves out entries without one; an entry can still lose its members
        // after that read, and the queue action could not re-find it at fire
        // time. A geologist whose last send is pending or held stays out, so
        // ranking picks another one for the slot.
        var idleGeos = [];
        for (var ig = 0; ig < allGeos.length; ig++) {
            var g0 = allGeos[ig];
            try {
                if (c.status(g0) !== S.SpecialistStatus.Idle) continue;
            } catch (e) { continue; }
            var uid0 = c.uniqueIdKey(g0);
            if (!uid0) continue;
            if (c.sendGuard.blocked(uid0)) continue;
            idleGeos.push(g0);
        }
        if (!idleGeos.length) return;

        var types = S.core.deposits.types();
        var depCfg = (s && s.deposits) || {};
        var overrides = (s && s.overrides) || {};
        var rule = kindRule(depCfg, types);
        var assigned = {};   // uid → true (this tick)
        var picks = [];
        // A sent geologist can read Idle for a while before its task shows;
        // counting it as on task keeps a second geologist off the same slot.
        var pendingTags = c.sendGuard.pendingTags('geologists');

        for (var t = 0; t < types.length; t++) {
            var info = types[t];
            var cfg = depCfg[info.name];
            if (!cfg || !cfg.enabled) continue;
            var max = (typeof cfg.max === 'number') ? cfg.max : 0;
            if (max <= 0) continue;

            // An unknown count must not read as zero: wanted would then equal
            // max and over-dispatch, so this type is skipped for this tick.
            var onMapR = S.core.deposits.byTypeRead(info.name);
            if (!R.isOk(onMapR)) {
                S.kernel.warn('geologists', 'byType failed for', info.name, '- skipping this tick:', onMapR.why);
                continue;
            }
            var onMap = onMapR.value.length;
            var onTask = busyOnDeposit(allGeos, info.index) + countTag(pendingTags, info.name);
            var wanted = max - onMap - onTask;
            if (wanted <= 0) continue;

            // Apply the name and kind constraints to the candidate pool, then
            // ask the scoring helper for ranking. We re-rank per slot so the
            // exclude set updates between picks.
            var pool = eligibleForDeposit(idleGeos, info.name, overrides, rule);
            for (var w = 0; w < wanted; w++) {
                var best = c.bestGeologistForDeposit(info.name, {
                    from:            pool,
                    exclude:         assigned,
                    requirePositive: false   // accept vanilla geo when no specialist is idle
                });
                if (!best) break;
                // best.uid is non-null: the ranking skips entries without one.
                assigned[best.uid] = true;

                var displayName = c.learn(best.geo, best.uid);
                picks.push([best.uid, displayName, info.name]);
            }
        }

        if (!picks.length) return;
        // An entry that lost its members inside this pass reads Idle, so the
        // counts above may be wrong. One last read decides before anything is
        // queued.
        if (!c.listComplete()) return;
        // The shared breaker allows nothing, or a single probe, while
        // recent sends keep failing to change their specialist.
        var room = c.sendGuard.admit(picks.length);
        if (room <= 0) return;
        var count = Math.min(room, picks.length);

        for (var p = 0; p < count; p++) {
            S.kernel.queue.add('geologists.dispatch', picks[p], p === 0 ? 0 : delay);
        }
        S.kernel.log('geologists', 'queued dispatch for', count, 'geologist(s)');
    }

    S.modules.geologists.busyOnDeposit = busyOnDeposit;
    // Shared with the dashboard, so its ranking log filters the same way.
    S.modules.geologists.rowKinds = rowKinds;
    S.modules.geologists.kindRule = kindRule;
    S.modules.geologists.eligibleForDeposit = eligibleForDeposit;

    function boot() {
        if (!S.kernel.settings.read('geologists')) {
            S.kernel.settings.write('geologists', S.modules.geologists.defaultSettings);
        }

        var removeHeldNote = S.kernel.log.limited(function () { return S.kernel.TIMEOUTS.LOG_REPEAT_MS; });

        S.kernel.queue.action('geologists.removeDepleted', function (params) {
            var g = params[0];
            var s = readSettings();
            if (!s || !s.removeDepleted) return;
            if (!S.core.zone.isHome()) return;
            var b = S.core.buildings.byGrid(g);
            if (!b || !S.core.deposits.isManagedDepleted(b)) return;
            try {
                var res = S.core.deposits.removeDepleted(b);
                if (res === S.RemoveResult.Sent) {
                    markRemovePending(g);
                    S.kernel.log('geologists', 'removing depleted deposit',
                                 S.core.buildings.name(b), 'at grid', g);
                } else if (res === S.RemoveResult.Destroying) {
                    markRemovePending(g);
                    S.kernel.log('geologists', 'depleted deposit',
                                 S.core.buildings.name(b), 'at grid', g,
                                 'is already being destroyed - waiting for it to go');
                } else if (res === S.RemoveResult.Held) {
                    // Not pending: nothing was sent, so the next plan queues
                    // the removal again once the gate is open.
                    removeHeldNote('log', 'geologists',
                        'depleted deposit removal waits: autoTSO is running');
                } else if (res === S.RemoveResult.Unreadable) {
                    S.kernel.warn('geologists', 'removal refused for grid', g,
                                  '- destruction state unreadable');
                } else {
                    S.kernel.warn('geologists', 'removal refused for grid', g);
                }
            } catch (e) {
                S.kernel.error('geologists', 'removal threw for grid', g, ':', e);
            }
        });

        S.kernel.queue.action('geologists.dispatch', function (params) {
            var uidKey = params[0];
            var displayName = params[1] || '';
            var depositName = params[2];
            var c = S.core.specialists;

            var depIdx = (S.core.deposits && S.core.deposits.indexOf)
                ? S.core.deposits.indexOf(depositName) : -1;
            if (depIdx < 0) {
                S.kernel.warn('geologists', 'unknown deposit', depositName, '— skipping dispatch for', c.label(uidKey, displayName));
                return;
            }

            // Re-find by uniqueID so the dispatch hits the same instance
            // we ranked. Names can collide across multiple specimens of
            // the same GetType. A read that cannot tell ends here without a
            // warning: the reader already logged and the next plan dispatches
            // again.
            var spec = null;
            try {
                var l = c.lookup(uidKey);
                if (!l.ok) return;
                spec = l.spec;
            } catch (e) {
                S.kernel.error('geologists', 'lookup for', c.label(uidKey, displayName), 'threw:', e);
                return;
            }

            if (!spec) {
                S.kernel.warn('geologists', 'could not re-find', c.label(uidKey, displayName),
                              '— skipping');
                return;
            }
            c.learn(spec, uidKey);
            if (c.status(spec) !== S.SpecialistStatus.Idle) {
                S.kernel.log('geologists', c.label(uidKey, displayName), 'no longer idle — skipping');
                return;
            }

            try {
                var ok = c.send(spec, S.GeologistTask.Search, depIdx);
                if (ok) {
                    c.sendGuard.note('geologists', uidKey, displayName, depositName);
                    S.kernel.log('geologists', 'sent', c.label(uidKey, displayName), '→', depositName,
                                 '(subTaskId', depIdx + ')');
                } else {
                    S.kernel.warn('geologists', 'send returned false for', c.label(uidKey, displayName));
                }
            } catch (e) {
                S.kernel.error('geologists', 'send threw for', c.label(uidKey, displayName), ':', e);
            }
        });
    }

    S.kernel.register({
        id:       'geologists',
        priority: S.Priority.Normal,
        homeOnly: true,
        boot:     boot,
        isReady:  isReady,
        plan:     plan,
        ui: {
            tab: 'geologists',
            section: {
                id:    'geologists',
                title: 'Geologists',
                icon:  '⛏',
                wide:  true,
                side: function ($side, h) {
                    if (S.modules.geologists.side) S.modules.geologists.side($side, h);
                },
                render: function ($main, h) {
                    if (S.modules.geologists.render) S.modules.geologists.render($main, h);
                },
                summary: function (h) {
                    return S.modules.geologists.summary ? S.modules.geologists.summary(h) : '';
                },
                tiles: function (h) {
                    return S.modules.geologists.tiles ? S.modules.geologists.tiles(h) : [];
                }
            }
        }
    });

}(Steward));
