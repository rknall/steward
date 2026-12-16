/*
 * Shared action rounds, troop loading and send markers of an adventure run.
 *
 * The wave executor and the home and away steps all act the same way: a
 * step starts a batch of S.core.actions attempts (a "round"), the next
 * plan() call reads the round's results and the game, and a step retries
 * once before it pauses. The round helpers and the Supply -> Unload ->
 * Load -> Verify flow live here once, so the load at home before the map
 * and the load of each wave on the island are the same code.
 *
 * A round remembers the zone it was started on. A callback writes its
 * result only while that round is still the current one of the same run
 * and that zone is still viewed, so a pause, a step change, a newer run or
 * a zone change turns a late callback into a no-op. On the island this is
 * the run's zone; at home it is the home zone. A step may mark its round
 * busyRetry, so a move refused before any send because its general turned
 * busy is retried like a failed read instead of counted (see unreadable()).
 *
 * The load steps take their step values from the caller ({ supply, unload,
 * load, verify, done }), built at call time, so the waves move through the
 * wave steps and the home load through the run steps.
 *
 * Send markers ("marks", persisted on run.marks with the same record shape
 * as run.lines) cover every order that must not go out twice: the marker
 * is written and saved before the packet goes out, so a reload right after
 * a send still knows it was sent. A marked attempt uses the mark name as
 * its round key. A marked order is never sent again on its own: the action's
 * retry is off, and a mark sent but never seen waits ORDER_WAIT_MS for the
 * step's own observation, after which the step pauses until the user has
 * looked.
 *
 * The game may show a verified effect some seconds after the verify. A pass
 * can come right after a round ends, so a step that would count, retry or
 * pause on such a read waits READ_LAG_MS first, and the last round of a step
 * waits ORDER_WAIT_MS before it counts. Only those paths wait; a read that
 * already shows the effect moves on at once.
 *
 * The per-general helpers that the home and away steps share (read waits,
 * loadout key order, names, the departure test) live here as well. A wait
 * names what it waits for and has no limit of its own: waitBusy() is the one
 * wait for a general or an order, and waitRead() the one for a read that
 * failed. hold() is the deadline for a fact that only the user can fix.
 * quietClock() sums the time of a wait that does end in a pause, counting only
 * the passes that really watched the island. Each caller names its own memory
 * slot, so two clocks of one step never share a record. With restart set it
 * measures continuous quiet instead: a busy pass or a gap starts it at zero.
 *
 * wavesDone() is the wave-finish gate of a venture block row, built only from
 * the shared island reads (fieldKeys, ready, recovering, anyAttacking): the
 * block leaves for home only once every earlier wave is over and that has read
 * so continuously for READ_LAG_MS.
 *
 * A round's attempts refuse to send once another zone than the round's own is
 * viewed (ZONE_CHANGED); such a refusal sent nothing, like an unreadable one.
 *
 * A specialist list that lost entries says nothing about what it does not
 * show. listHold() holds a step on such a read with no limit, missingLong()
 * lets a general that a clean read lacks stay gone for a while before anyone
 * pauses, and unreadable() tells a refusal over such a read from a real one.
 * All three work from memory only and survive no restart: a new client reads
 * afresh.
 *
 * A wave that is short may only look short: troops can sit with a general
 * who is fighting or walking, and they reach the pool when he is done. So the
 * wave's Supply waits, with no limit, while the plan cannot cover and any own
 * general or carrier on the island is busy, and calls the troops short only
 * with everyone idle and nothing left to unload. The load at home keeps its
 * pause: nothing there brings troops back by itself.
 *
 * The step contract and its one driver live here too. A step that sends
 * orders between waves, or StarAll, is one contract object ({ done, blocked,
 * orders, fail, next }, optional skip and reads); runStep() runs its hooks in
 * the one canonical order (skip -> done -> blocked -> stale marks -> settle
 * -> new round), so no step writes that order again. orderEach() builds
 * those hooks for the common "each general once" shape and sends nothing
 * itself. A Send home step marks each general HOME_PREFIX + key; fieldKeys()
 * leaves a general with a seen mark out of the island steps, while the home
 * steps keep keysOf() and wait for him to arrive. A marked order whose tries
 * all made no host call counts as done once its general is seen leaving or
 * stays gone past the missing grace: only the user can have sent him.
 *
 * Bundle slot: module file; top level only assigns
 * S.modules.adventures.loader; state, trips and every core are read at call
 * time.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    // Starting values, to be tuned in game.
    var MAX_ROUNDS        = 2;         // action rounds per step before a pause
    var MAX_UNLOAD_CYCLES = 2;         // Supply -> Unload -> Supply cycles per load at home
    var READ_LAG_MS       = 10000;     // a verified effect may read this late; the old gap between two looks
    var READ_MAX_MS       = S.kernel.TIMEOUTS.READ_MAX_MS;  // a hold pauses after this long; the one read-wait limit
    var MISSING_GRACE_MS  = READ_MAX_MS;  // a general stays gone this long before a pause
    var MISSING_GAP_MS    = 30000;     // a longer silence restarts that grace and is not counted as watched time
    var MARK_SETTLE_MS    = 30000;     // a step that closes the adventure waits this long before it sends
    var ORDER_WAIT_MS     = 180000;    // a marked order or a last round waits this long to show its effect
    var BUSY_LOG_MS       = 60000;     // a wait logs this seldom

    var CATEGORY = 'adventures';

    // Prefix of the blocker reason while a load waits for queued troops; the
    // blocker is cleared again only when it is this one.
    var WAIT_PREFIX = 'waiting for production: ';

    // Refusal reason of a round's attempt whose zone is no longer viewed.
    var ZONE_CHANGED = 'viewed zone changed';

    // Mark prefix of a Send home step, one mark per general. Its seen mark is
    // the only record that a general left the map early, so fieldKeys()
    // derives the island's generals from it instead of keeping a list.
    var HOME_PREFIX = 'home:';

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function st() {
        return S.modules.adventures.state;
    }

    function now() {
        return S.modules.adventures.state.now();
    }

    function gen(inv, key) {
        return inv && inv.byKey && has(inv.byKey, key) ? inv.byKey[key] : null;
    }

    // ---- Shared step helpers ------------------------------------------------

    // A general that can take an order now: present, idle and not travelling.
    function ready(g) {
        return !!g && g.idle && !g.travelling;
    }

    // A general whose army was read and holds nothing: the one rule for
    // "unloaded", so an unreadable army never counts as empty.
    function emptyArmy(g) {
        return !!g && g.armyOk === true && S.core.army.total(g.army) === 0;
    }

    // Key of the first general or carrier of this read that is not ready, in
    // key order, or null. inv.byKey is every own fighter on the viewed zone,
    // whether the loadout holds him or not and whatever he carries.
    function firstBusy(inv) {
        var keys = [];
        for (var k in inv.byKey) if (has(inv.byKey, k)) keys.push(k);
        keys.sort();
        for (var i = 0; i < keys.length; i++) {
            if (!ready(inv.byKey[keys[i]])) return keys[i];
        }
        return null;
    }

    // A hold on the step's own deadline (r.waitUntil), set on the first pass.
    // Only for a fact that the user alone can fix: every other wait ends by
    // itself, so it has no business with a deadline.
    function hold(r, text) {
        keepBusy();
        if (typeof r.waitUntil !== 'number') {
            r.waitUntil = now() + READ_MAX_MS;
            st().save();
            return;
        }
        if (now() > r.waitUntil) st().pause(S.RunPause.NotObserved, text);
    }

    function clearHold(r) {
        if (r.waitUntil === null || r.waitUntil === undefined) return;
        r.waitUntil = null;
        st().save();
    }

    // This pass says nothing about a busy wait (a read failed or lacks a
    // general), so it must not end it. Otherwise a read that flaps restarts the
    // record, logs every other pass and falls back to the fast polls.
    function keepBusy() {
        st().current().busySeen = true;
    }

    // The one wait for a general or an order: no limit, it ends when a pass no
    // longer waits. It neither moves the step nor saves, so
    // r.since stays put, the next pass does not read the wait as progress and
    // the run file is not rewritten each pass. One record per run and step: a
    // change of general keeps since and noted, so the log stays at one line a
    // minute whatever the generals do. GetRemainingTime is logged as the
    // client returns it and nothing is built on it.
    function waitBusy(r, key, text) {
        var rs = st().current();
        var t = now();
        var b = st().busyOf(r);
        if (!b) {
            b = { runId: r.id, step: r.step, key: key, text: text, since: t, noted: null };
            rs.busy = b;
        }
        b.key = key;
        b.text = text;
        b.read = false;
        keepBusy();
        if (b.noted !== null && t - b.noted < BUSY_LOG_MS) return;
        b.noted = t;
        var spec = key ? S.core.specialists.lookup(key).spec : null;
        S.kernel.log(CATEGORY, st().label() + ': ' + text + ', waited ' +
            S.kernel.text.minText(t - b.since) + (spec ? busyDetail(spec) : ''));
    }

    // An order the earlier script instance sent in its last seconds shows on
    // the general only when the server answers, so right after a reload he
    // still reads idle at the star and could be placed a second time. This
    // instance holds star placement until READ_LAG_MS after its first pass,
    // the time a verified effect may take to read. A fresh client needs no
    // hold, and each reload holds at most once. Only the steps that place
    // generals from the star call this; true means the pass waits.
    function reloadHold(r) {
        var age = st().takeoverAge();
        if (age === null || age >= READ_LAG_MS) return false;
        waitBusy(r, null, 'script reloaded, waiting for orders sent before it to show');
        return true;
    }

    // The one wording of what the game shows for a busy general, shared by
    // the busy line and the busy gate refresh line: the task, then
    // GetRemainingTime and GetGeneralState as the client returns them, each
    // left out when it cannot be read. Log only: nothing decides on these
    // values, because their meaning is not known for every task kind.
    function busyDetail(spec) {
        var orders = S.core.specialists.orders;
        var rem = orders.rawRemainingTime(spec);
        var state = orders.rawGeneralState(spec);
        return ', task ' + taskText(spec) +
            (rem !== null ? ', GetRemainingTime ' + rem : '') +
            (state !== null ? ', GetGeneralState ' + state : '');
    }

    // What holds a busy general: the task kind, else the raw task code, else
    // 'none'. A busy general with no task means the in-use flag holds him.
    function taskText(spec) {
        var orders = S.core.specialists.orders;
        var kind = orders.taskKind(spec);
        if (kind !== null && kind !== undefined) return kind;
        var raw = orders.rawTaskType(spec);
        return raw !== null && raw !== undefined ? 'raw ' + raw : 'none';
    }

    // A read that failed holds the step with no limit: the wait is the read
    // itself, and only a good read can tell what to do next. No save and no
    // step change. Reads are mostly momentary, so a new record holds its first
    // log line back for BUSY_LOG_MS, and a passing bad read leaves a busy text
    // and its since alone. A read that stays bad takes the record over, because
    // the menu must name the real cause and the log must keep its line a
    // minute; since stays, and a later real wait restores its text. The shared
    // noted keeps the log to one line a minute across those changes.
    function waitRead(r, what) {
        var text = what + ' not readable';
        var rs = st().current();
        var t = now();
        var b = st().busyOf(r);
        if (!b) {
            rs.busy = { runId: r.id, step: r.step, key: null, text: text, since: t, noted: t, read: true };
            keepBusy();
            return;
        }
        if (!b.read && t - b.noted < BUSY_LOG_MS) {
            keepBusy();
            return;
        }
        waitBusy(r, null, text);
        rs.busy.read = true;
    }

    // The one wording of an order that went out and waits for its effect.
    function waitSent(r, what) {
        waitBusy(r, null, what + ' sent, waiting to see it');
    }

    // Holds the step, with no limit, on a read that lost entries or found no
    // list at all: either way absence means nothing, so no step may act on it.
    // Sends nothing and saves nothing.
    function listHold(r, inv) {
        if (!inv || (inv.listOk !== false && inv.listRead !== false)) return false;
        waitRead(r, inv.listRead === false ? 'specialist list' : 'complete specialist list');
        return true;
    }

    // Summed time of a wait, from the runState slot named by slot (default
    // 'quiet'): { ms, gap }. ms grows only while quiet is true. Passes stop
    // while another zone is viewed, so a bare difference would count that time
    // and pause on the return; a silence over gapMs() is reported as gap and
    // not counted. A new step starts a new record, and its first pass is a gap
    // too. Memory only: a restart gives a fresh window, which errs to waiting.
    // With restart true ms is one unbroken quiet stretch rather than a sum: a
    // pass that is not quiet, or a gap, sets it back to 0, and the time up to
    // the next pass counts only when that pass and the one before both read
    // quiet, since the quiet began somewhere in between.
    function quietClock(r, quiet, slot, restart) {
        var name = slot || 'quiet';
        var rs = st().current();
        var t = now();
        var q = rs[name];
        if (!q || q.since !== r.since) {
            rs[name] = { since: r.since, last: t, ms: 0, quiet: !!quiet };
            return { ms: 0, gap: true };
        }
        var gap = t - q.last > gapMs();
        if (restart) q.ms = quiet && !gap && q.quiet ? q.ms + (t - q.last) : 0;
        else if (quiet && !gap) q.ms += t - q.last;
        q.quiet = !!quiet;
        q.last = t;
        return { ms: q.ms, gap: gap };
    }

    // Longest silence between two passes that still counts as watched time.
    // Passes come once a scheduler tick, so a tick the user raised must not
    // turn every pass into a gap and stop the clock.
    function gapMs() {
        var s = S.kernel.scheduler && S.kernel.scheduler.state;
        var tick = s && typeof s.tickIntervalMs === 'number' ? s.tickIntervalMs : 0;
        return Math.max(MISSING_GAP_MS, 3 * tick);
    }

    // Whether a general that a read lacks has now been gone long enough to
    // pause over: false until reports have run for MISSING_GRACE_MS. A longer
    // gap than MISSING_GAP_MS between two reports means the general was seen,
    // or nobody looked, in between, so the time starts again. The record is
    // kept after a true result: a Resume with the general still gone pauses
    // on the next report. A script reload keeps runState without going
    // through resetMemory, so the map may be absent.
    function missingLong(r, key) {
        keepBusy();
        var rs = st().current();
        if (!rs.missing) rs.missing = {};
        var t = now();
        var rec = has(rs.missing, key) ? rs.missing[key] : null;
        if (!rec || t - rec.last > MISSING_GAP_MS) {
            rs.missing[key] = { since: t, last: t };
            return false;
        }
        rec.last = t;
        return t - rec.since >= MISSING_GRACE_MS;
    }

    // Every pass treats the generals in the same order. Every loadout general,
    // also one a Send home step sent away: the home steps use this, since
    // they must wait for him to arrive and stand idle at home.
    function keysOf(r) {
        return st().generalKeys(r);
    }

    // keysOf() without the generals that a Send home step saw leave: the
    // island steps use this, as such a general is no longer theirs. Only a
    // seen mark counts; a send that went out but was never seen keeps him,
    // because nothing shows yet that he left.
    function fieldKeys(r) {
        var keys = keysOf(r);
        var out = [];
        for (var i = 0; i < keys.length; i++) {
            var rec = marked(r, HOME_PREFIX + keys[i]);
            if (!rec || !rec.seen) out.push(keys[i]);
        }
        return out;
    }

    // The name a run file holds for a general, '' when there is no run or no
    // such entry. Only a last resort: the live name wins.
    function runName(key) {
        try {
            var e = st().generalOf(st().run(), key);
            return e && typeof e.name === 'string' ? e.name : '';
        } catch (e2) {
            return '';
        }
    }

    // The one printer for a general in adventures: Name (key) once a name is
    // known (inventory entry, the caller's hint, the run file's name, in that
    // order; the core resolver prefers a name it read live itself), the bare
    // key until then. inv may be null.
    function who(inv, key, hint) {
        var g = gen(inv, key);
        return S.core.specialists.label(key, (g && g.name) || hint || runName(key));
    }

    // The keys of several generals, each through who, joined for a log line.
    function whoAll(keys) {
        var out = [];
        for (var i = 0; i < keys.length; i++) out.push(who(null, keys[i]));
        return out.join(', ');
    }

    // The onDone follow-up of a marked attempt: a verified result marks it
    // seen, so a later pass moves on without sending again.
    function seenOnVerified(name) {
        return function (result, cur) {
            if (result && result.status === S.ActionResult.Verified) markSeen(cur, name);
        };
    }

    // A general is leaving its zone while it travels or while its task is
    // TravelToZone.
    function leaving(g, key) {
        if (g.travelling) return true;
        return S.core.specialists.orders.taskKind(S.core.specialists.lookup(key).spec) ===
            S.GeneralTask.TravelToZone;
    }

    // A raise needs the general's garrison, which only a general on a map
    // grid has. A general at the star reads grid 0.
    function onMap(g) {
        return !!g && typeof g.grid === 'number' && g.grid > 0;
    }

    // The keys of the generals in the way of a garrison on the grid: the
    // exact holders first, in list order, then every general on the map
    // whose footprint reaches the grid. A null width leaves the footprints
    // out, since the reach cannot be read without it. Occupancy is read from
    // the inventory only: a placeable code says the client refuses a grid,
    // not who is in the way.
    function blockersOf(inv, grid, width) {
        var out = [];
        if (!inv || !inv.byKey) return out;
        var k, g;
        for (k in inv.byKey) {
            if (has(inv.byKey, k) && inv.byKey[k] && inv.byKey[k].grid === grid) out.push(k);
        }
        if (width === null) return out;
        for (k in inv.byKey) {
            if (!has(inv.byKey, k)) continue;
            g = inv.byKey[k];
            if (!g || g.grid === grid || !onMap(g)) continue;
            if (S.core.zone.garrisonsOverlap(g.grid, grid, width) === true) out.push(k);
        }
        return out;
    }

    // The key of the first listed general standing on the grid, or null.
    function holderOf(inv, grid) {
        var b = blockersOf(inv, grid, null);
        return b.length ? b[0] : null;
    }

    // The first loadout key whose general is walking to a grid, or null. A
    // key that cannot be looked up does not count as walking. A general sent
    // home walks to no grid of this map, so he is left out.
    function movingKey(r) {
        var keys = fieldKeys(r);
        for (var i = 0; i < keys.length; i++) {
            var spec = S.core.specialists.lookup(keys[i]).spec;
            if (spec && S.core.specialists.orders.taskKind(spec) === S.GeneralTask.Move) return keys[i];
        }
        return null;
    }

    // The grid the key's general is moving to, or null when he has no Move
    // task. His grid read stays at the origin until he arrives, so the
    // order's target is the only sign of where he is going; it covers a
    // landing from the star as well as a walk on the map. A key whose spec
    // cannot be read has no target.
    function moveTarget(key) {
        var spec = S.core.specialists.lookup(key).spec;
        if (!spec) return null;
        var orders = S.core.specialists.orders;
        return orders.taskKind(spec) === S.GeneralTask.Move ? orders.newGrid(spec) : null;
    }

    // Whether the key's general is walking to exactly this grid. A key whose
    // spec cannot be read is not walking.
    function walksTo(key, grid) {
        var t = moveTarget(key);
        return t !== null && t === grid;
    }

    // A general resting after a lost battle takes no order until the rest
    // ends, and he goes home with the map, so the map-end steps do not wait
    // on him. A key that cannot be looked up does not count as recovering,
    // so an unreadable general is still waited on.
    function recovering(key) {
        var spec = S.core.specialists.lookup(key).spec;
        return !!spec && S.core.specialists.orders.taskKind(spec) === S.GeneralTask.Recovering;
    }

    // A free placeable grid for each key. Landing fields are the only grids a
    // general at the star can be placed on, and the candidates are the own
    // landing zone's fields (zone.landingGrids); the client's own placeable
    // test still decides which is free, and the move's precheck runs it again
    // before the packet. Never a grid an own fighter
    // stands on, one already chosen or one in the optional avoid array.
    // Returns { moves, missing, blocked, tried, refused }; missing or blocked
    // names the first key without a spec or without a grid, and moves holds
    // what was chosen before it. refused holds { grid, code } for each grid
    // tested and refused for the blocked key, for the log.
    // An optional rank(grid) -> number orders the candidates, lower first, so a
    // caller can prefer fields that stay clear of grids still to be filled. It
    // runs once per candidate before any placeable test; ties keep vector
    // order through an explicit index, since the AS3 sort is not stable.
    // Without rank the vector order is kept.
    // An optional fifth argument opts = { near, accept } refines the choice.
    // near(grid) -> number|null is a second sort key after rank (lower first,
    // so the field closest to where the general belongs wins among equally
    // good ones); it runs next to rank, before any placeable test, and a null
    // on either side compares equal so the index decides. accept(grid) ->
    // boolean drops a candidate before the placeable test, like a taken grid:
    // it is neither tested nor listed in refused. Callers passing no opts get
    // the vector order as before.
    function chooseGrids(inv, keys, avoid, rank, opts) {
        var cands = S.core.zone.landingGrids();
        var near = opts && typeof opts.near === 'function' ? opts.near : null;
        var accept = opts && typeof opts.accept === 'function' ? opts.accept : null;
        if (typeof rank === 'function' || near) {
            var scored = [];
            for (var c = 0; c < cands.length; c++) {
                scored.push({
                    grid: cands[c],
                    score: typeof rank === 'function' ? rank(cands[c]) : 0,
                    near: near ? near(cands[c]) : null,
                    i: c
                });
            }
            scored.sort(function (x, y) {
                if (x.score !== y.score) return x.score - y.score;
                if (typeof x.near === 'number' && typeof y.near === 'number' && x.near !== y.near) {
                    return x.near - y.near;
                }
                return x.i - y.i;
            });
            cands = [];
            for (var s = 0; s < scored.length; s++) cands.push(scored[s].grid);
        }
        var taken = {};
        for (var k in inv.byKey) {
            if (has(inv.byKey, k) && onMap(inv.byKey[k])) taken[String(inv.byKey[k].grid)] = true;
        }
        if (avoid) {
            for (var a = 0; a < avoid.length; a++) taken[String(avoid[a])] = true;
        }
        var out = { moves: [], missing: null, blocked: null, tried: cands.length,
            refused: [] };
        for (var i = 0; i < keys.length; i++) {
            var spec = S.core.specialists.lookup(keys[i]).spec;
            if (!spec) {
                out.missing = keys[i];
                return out;
            }
            var chosen = null;
            var refused = [];
            for (var j = 0; j < cands.length; j++) {
                if (has(taken, String(cands[j]))) continue;
                if (accept && !accept(cands[j])) continue;
                var code = S.core.specialists.orders.placeCode(spec, cands[j]);
                if (code === 0) {
                    chosen = cands[j];
                    break;
                }
                refused.push({ grid: cands[j], code: code });
            }
            if (chosen === null) {
                out.blocked = keys[i];
                out.refused = refused;
                return out;
            }
            taken[String(chosen)] = true;
            out.moves.push({ key: keys[i], grid: chosen });
        }
        return out;
    }

    // The refused grids of chooseGrids summarised by code, in order of first
    // appearance: "3x code 7 NAME, 1x code 1 NAME". Empty for no entries.
    function codesText(refused) {
        if (!refused || !refused.length) return '';
        var count = {};
        var order = [];
        for (var i = 0; i < refused.length; i++) {
            var c = String(refused[i].code);
            if (!has(count, c)) {
                count[c] = 0;
                order.push(refused[i].code);
            }
            count[c]++;
        }
        var parts = [];
        for (var j = 0; j < order.length; j++) {
            parts.push(count[String(order[j])] + 'x code ' +
                S.core.specialists.orders.placeCodeText(order[j]));
        }
        return parts.join(', ');
    }

    // Every own general on the viewed map with his grid, sorted by key, for
    // the detail line of a refused place. A mark says he stands on the
    // refused grid, and inWave (optional, key -> bool) says he holds a line in
    // the current wave. Off-map generals are left out. 'none' when empty.
    function mapText(inv, grid, inWave) {
        var keys = [];
        if (inv && inv.byKey) {
            for (var k in inv.byKey) {
                if (has(inv.byKey, k) && onMap(inv.byKey[k])) keys.push(k);
            }
        }
        if (!keys.length) return 'none';
        keys.sort();
        var parts = [];
        for (var i = 0; i < keys.length; i++) {
            var g = inv.byKey[keys[i]];
            parts.push(who(inv, keys[i]) + ' at ' + g.grid + (g.grid === grid ? ' on it' : '') +
                (inWave && inWave(keys[i]) ? ' in wave' : ''));
        }
        return parts.join(', ');
    }

    // Whether a place-refusal detail line with this tag is new. The line lists
    // the generals on the map and so changes every pass; it must log once per
    // blocker, which the tag (never the blocker reason) tells apart. null
    // clears the marker. Memory only: a reload logs the line once more.
    function placeNote(tag) {
        var rs = st().current();
        if (tag === null) {
            rs.placeNote = null;
            return false;
        }
        if (tag === rs.placeNote) return false;
        rs.placeNote = tag;
        return true;
    }

    // Whether any own fighter on the viewed zone has an Attack task; the wave
    // settle and the Clear step both need the island quiet. A read that lost
    // entries cannot show quiet, so it counts as not quiet.
    function anyAttacking() {
        var rf = S.core.army.readFighters();
        if (!rf.complete) return true;
        var list = rf.list;
        for (var i = 0; i < list.length; i++) {
            if (S.core.specialists.orders.taskKind(list[i]) === S.GeneralTask.Attack) return true;
        }
        return false;
    }

    // The wave-finish gate of a venture block row: null once every earlier
    // wave is over, else a blocked result for apply(). A wave counts as
    // confirmed once its attacks are seen started, so its fights may still
    // run when the run reaches the block row, and the block must not leave
    // for home before they end. Over means: every loadout general still on
    // the island (fieldKeys, so one a seen Send home row sent away is out)
    // that the inventory lists is ready or resting after a lost battle (his
    // attack is over); one the complete list lacks is not on this island and
    // has nothing left to fight here; and no own fighter attacks. The loadout
    // is a superset of the earlier waves' generals, but a loadout general no
    // wave used has stood idle since Arrive, so the answer is the same. A
    // fight's end and the walk back may read idle for a moment, so the answer
    // must hold for READ_LAG_MS of continuous reads; any busy or unreadable
    // pass, or a gap in the passes, restarts that window. The wait has no
    // limit, like Gate, and the window lives in memory only: a restart opens
    // a fresh one, which errs to waiting. waitBusy keeps r.since, so the
    // window survives the wait passes; a Resume or a new Gate starts anew.
    function wavesDone(r, inv) {
        var busy = null;
        if (!inv || !inv.ok) {
            busy = { read: 'armies' };
        } else {
            var keys = fieldKeys(r);
            for (var i = 0; i < keys.length; i++) {
                var g = gen(inv, keys[i]);
                if (!g || ready(g) || recovering(keys[i])) continue;
                busy = { key: keys[i], text: who(inv, keys[i]) + ' still busy from an earlier wave' };
                break;
            }
            if (!busy && anyAttacking()) busy = { key: null, text: 'a battle still runs' };
        }
        var q = quietClock(r, busy === null, 'wavesClock', true);
        if (busy) return busy;
        if (q.ms < READ_LAG_MS) return { key: null, text: 'earlier waves finishing' };
        return null;
    }

    // ---- Rounds -------------------------------------------------------------

    function startRound(r, step, keys) {
        var round = { runId: r.id, waveIndex: r.waveIndex, step: step, zoneId: S.core.zone.id(),
            expected: {}, results: {} };
        for (var i = 0; i < keys.length; i++) round.expected[keys[i]] = true;
        st().current().round = round;
        return round;
    }

    function currentRound(r, step) {
        var round = st().current().round;
        if (round && round.runId === r.id && round.waveIndex === r.waveIndex && round.step === step) return round;
        return null;
    }

    function complete(round) {
        for (var k in round.expected) {
            if (has(round.expected, k) && !has(round.results, k)) return false;
        }
        return true;
    }

    // Whether a finished round is still inside the time its effect may take
    // to read. doneAt lives in memory like the round, so a reload forgets it
    // together with the round.
    function roundSettling(round) {
        return typeof round.doneAt === 'number' && now() - round.doneAt < READ_LAG_MS;
    }

    // Whether res is a refusal by a failed read: the owner registered its
    // reason (S.kernel.read), nothing went out, and a later look may read.
    function readRefused(res) {
        return !!res && res.status === S.ActionResult.Refused &&
            S.kernel.read.isReadRefusal(res.reason);
    }

    // Whether a result is a first-step refusal that sent nothing: a read the
    // precheck needed failed (a general, the viewed zone or the quest pool;
    // each owner registers its reason as a read refusal, so the list has one
    // home), the round's zone was no longer viewed, or the send made no host
    // call (NOT_SENT). Either way the round had no effect. A ZONE_CHANGED result is normally already
    // discarded by record() (its zone differs from the round's), so this branch
    // is a defence for a result that still arrives. Only this exact form counts. A Failed 'retry
    // refused: ...' went out once, and taking it for no effect would send a
    // marked order again. A round may set busyRetry (memory only) to take a
    // precheck refusal for a busy general (NOT_IDLE) as one that sent
    // nothing too: the precheck stopped it before the first send, and the
    // next pass waits for the general and plans again. Only the Refused form
    // counts there as well.
    function unreadable(res, round) {
        return readRefused(res) || (!!res && res.status === S.ActionResult.Refused &&
            (res.reason === ZONE_CHANGED || res.reason === S.core.actions.NOT_SENT)) ||
            (!!round && round.busyRetry === true && !!res && res.status === S.ActionResult.Refused &&
                res.reason === S.core.specialists.NOT_IDLE);
    }

    // First Refused or Failed result: { key, status, reason } or null. A
    // refusal that sent nothing (unreadable, or the zone changed) is no
    // failure: no packet left, so settleRound drops such a round without
    // counting it and noteUnread bounds the retries per key. A marked order
    // that was not observed in time is none either: nothing refused it, and
    // the mark decides how long it may still show.
    function firstFailure(round) {
        for (var k in round.expected) {
            if (!has(round.expected, k) || !has(round.results, k)) continue;
            if (unreadable(round.results[k], round) || round.results[k].unseen) continue;
            if (round.results[k].status !== S.ActionResult.Verified) {
                return { key: k, status: round.results[k].status, reason: round.results[k].reason };
            }
        }
        return null;
    }

    function resultOf(round, key) {
        return round && has(round.results, key) ? round.results[key] : null;
    }

    // onDone for an attempt of this round. The result counts only while the
    // round is still the current one of the same run and the zone it was
    // started on is viewed; a result that spans a zone change says nothing
    // about the zone the step observes. unseen stays only on a marked round:
    // the mark is what bounds its wait. Without one nothing would end it, and a
    // raise never seen would read as packed and go out again for ever, so an
    // unmarked round keeps its failure. keys lists the round keys of one
    // action: a burst passes all its grids' marks and every key gets the same
    // result, each with its own unseen, while after runs once. The attempt
    // holds its check while another zone is viewed, so a result only arrives
    // off-zone once that hold ran out. A result dropped for the zone change is
    // logged, so a lost verify can be told from one never received.
    function record(round, keys, after) {
        return function (result) {
            var rs = st().current();
            var r = rs.run;
            if (rs.round !== round || !r || r.id !== round.runId) return;
            if (S.core.zone.id() !== round.zoneId) {
                try {
                    S.kernel.warn(CATEGORY, st().label() + ': result of ' + whoAll(keys) + ' (' + result.status +
                        (result.reason ? ': ' + result.reason : '') + ') dropped: viewed zone ' +
                        S.core.zone.id() + ', round zone ' + round.zoneId);
                } catch (e) { /* logging never stops the result path */ }
                return;
            }
            for (var i = 0; i < keys.length; i++) {
                var stored = { status: result.status, reason: result.reason || '' };
                if (result.unseen === true && marked(r, keys[i])) stored.unseen = true;
                round.results[keys[i]] = stored;
            }
            // A later attempt added to this round writes this again when it ends.
            if (complete(round)) round.doneAt = now();
            if (after) after(result, r);
        };
    }

    // A queued order never goes out on another zone than the one its round
    // started on, at home and on the island alike: the queue may run it after
    // the user switched, and the step's read no longer holds there. key is a
    // round key, or an array of them for one action that sends several marked
    // orders (a burst passes all its grids' marks); a string acts as before.
    // While another zone is viewed the attempt also holds its check instead of
    // reading there, so a verify that lands during a short zone switch is read
    // on the round's zone once it is back and counts.
    function attempt(round, key, def, after) {
        var keys = Array.isArray(key) ? key : [key];
        for (var i = 0; i < keys.length; i++) round.expected[keys[i]] = true;
        if (def && typeof def === 'object') {
            var pre = def.precheck;
            var zoneId = round.zoneId;
            def.precheck = function (arg) {
                if (S.core.zone.id() !== zoneId) return ZONE_CHANGED;
                return typeof pre === 'function' ? pre.call(def, arg) : null;
            };
            var obs = def.observable;
            def.observable = function () {
                if (S.core.zone.id() !== zoneId) return false;
                return typeof obs === 'function' ? obs.call(def) : true;
            };
        }
        if (!S.core.actions.attempt(def, record(round, keys, after))) {
            for (var j = 0; j < keys.length; j++) {
                round.results[keys[j]] = { status: S.ActionResult.Failed, reason: 'attempt not started' };
            }
        }
    }

    // A round finished without any Refused/Failed result but the effect is
    // still not seen: pauses after MAX_ROUNDS counted rounds. A round whose
    // only shortfall was a refusal that sent nothing is not counted, since
    // nothing went out that could have shown. Returns true when it paused.
    function roundsExhausted(r, what) {
        if (r.rounds < MAX_ROUNDS) return false;
        st().pause(S.RunPause.NotObserved, what + ' verified but not observed after ' + r.rounds + ' rounds');
        return true;
    }

    // plan() runs only while the module has no queue work, so a round of this
    // run that is still incomplete when a step runs lost its attempts to a
    // kernel Pause (queue reset) or a module disable (queue cancel), or its
    // result arrived while another zone was viewed and record() discarded it;
    // its sends may already have gone out. Dropping it keeps a step from
    // taking it for a round still running or from reading it as a reason to
    // send again.
    function dropOrphan(r) {
        var rs = st().current();
        if (rs.round && rs.round.runId === r.id && !complete(rs.round)) {
            st().dropRound('attempt no longer queued or its result came on another zone');
        }
    }

    // Whether a finished round without failure is a read round: at least one
    // of its results is a refusal that sent nothing, and every other key has
    // already shown, so it is no longer in open (the round keys the step still
    // plans to send this pass). Without open the step cannot tell, so every
    // result must be such a refusal. A shown key still in open has to count:
    // for an unmarked order the round count is its only bound. The Pack step
    // also uses it to tell a round that raised nothing from one that made
    // progress.
    function onlyUnread(round, open) {
        var any = false;
        for (var k in round.expected) {
            if (!has(round.expected, k)) continue;
            if (unreadable(resultOf(round, k), round)) {
                any = true;
                continue;
            }
            if (!open) return false;
            for (var i = 0; i < open.length; i++) {
                if (open[i] === k) return false;
            }
        }
        return any;
    }

    // The one wording of a read retry bound that ran out: the refusal, how
    // often it came and over how long. The executor's buff lines use it too.
    function refusedText(reason, tries, ms) {
        return reason + '; refused ' + tries + ' times in ' + Math.round(ms / 1000) + ' s';
    }

    // Counts, once per consumed round, the refusals that sent nothing per round
    // key in runState.unread. A key whose result was anything else went out or
    // was decided, so its record goes. The slot belongs to one run and step
    // (r.since), so a step change, Resume or a new run starts fresh; it is
    // memory only, and a restart that forgets it errs to retrying, which the
    // marks keep safe. Returns { key, status, reason } of the first key whose
    // read stayed bad for both NOT_SENT_MAX tries and READ_MAX_MS, else null:
    // the tries alone would pause on a few quick passes, the time alone on the
    // long waits a list hold puts between two rounds. The trips bound is read
    // at call time; without trips the time alone bounds the retries.
    function noteUnread(r, round) {
        var rs = st().current();
        var t = now();
        if (!rs.unread || rs.unread.runId !== r.id || rs.unread.since !== r.since) {
            rs.unread = { runId: r.id, since: r.since, keys: {} };
        }
        var keys = rs.unread.keys;
        var max = S.modules.adventures.trips ? S.modules.adventures.trips.NOT_SENT_MAX : 1;
        var hit = null;
        for (var k in round.expected) {
            if (!has(round.expected, k)) continue;
            var res = resultOf(round, k);
            if (!res) continue;
            if (!unreadable(res, round)) {
                delete keys[k];
                continue;
            }
            if (!has(keys, k)) keys[k] = { tries: 0, first: t };
            var rec = keys[k];
            rec.tries++;
            if (!hit && rec.tries >= max && t - rec.first >= READ_MAX_MS) {
                hit = { key: k, status: res.status, reason: refusedText(res.reason, rec.tries, t - rec.first) };
            }
        }
        return hit;
    }

    // Shared round handling of an acting step. Returns 'new' when the caller
    // should start a new round, 'paused' when it paused, 'wait' while a round
    // without failure may still show its effect late: counting it now could
    // send the same order twice or end in a false rounds pause. The round that
    // would end the step waits ORDER_WAIT_MS in the same way. A failed round
    // has no effect to wait for and pauses at once. doneAt is memory, so a
    // restart forgets the wait together with the round and the step re-plans.
    // open (optional) lists the round keys the step still plans to send this
    // pass, as given to dropShown. A read round (onlyUnread) sent no packet
    // for its open keys, so it is dropped uncounted and with no settle wait,
    // and the next pass sends them again: a bad read must not use up the
    // rounds meant for orders that went out and did not show. noteUnread
    // bounds those retries and pauses through onFailure, naming the read.
    function settleRound(r, step, onFailure, what, open) {
        dropOrphan(r);
        var round = currentRound(r, step);
        if (!round || !complete(round)) return 'new';     // none yet, or dropped above
        var f = firstFailure(round);
        if (!f && onlyUnread(round, open)) {
            var bad = noteUnread(r, round);
            if (bad) {
                onFailure(bad);
                return 'paused';
            }
            st().dropRound(what + ' order not readable');
            waitRead(r, what + ' order');
            return 'wait';
        }
        if (!f && roundSettling(round)) return 'wait';
        if (!f && r.rounds + 1 >= MAX_ROUNDS && typeof round.doneAt === 'number' &&
                now() - round.doneAt < ORDER_WAIT_MS) {
            waitSent(r, what);
            return 'wait';
        }
        if (!f) noteUnread(r, round);       // keeps the per-key records current
        r.rounds++;
        st().save();
        if (f) {
            onFailure(f);
            return 'paused';
        }
        if (roundsExhausted(r, what)) return 'paused';
        return 'new';
    }

    // Takes a finished round out of settleRound's count when it has no failure
    // and none of its orders is still open. A step that sends as generals get
    // ready starts many rounds, and each order of this one took effect, so it
    // has nothing left to count, nothing to send again and no reason to wait
    // the settling time. open lists the mark names of the generals that still
    // read as here and not on their way. r.rounds and the step stay as they
    // are, so a count from a round that truly did not show is kept and the
    // busy wait goes on. A key refused by a failed read took no effect, so
    // its round is not shown either: it stays for settleRound, which counts
    // it as a read round, and noteUnread bounds its retries. The item Apply
    // step lists only sent marks in open, so without this such a refusal
    // would be dropped and retried with no bound. A NOT_SENT or zone-changed
    // round is still dropped: the step that sent it bounds that itself.
    function dropShown(r, step, open) {
        var round = currentRound(r, step);
        if (!round || !complete(round) || firstFailure(round)) return;
        for (var k in round.expected) {
            if (has(round.expected, k) && readRefused(resultOf(round, k))) return;
        }
        for (var i = 0; i < open.length; i++) {
            if (has(round.expected, open[i])) return;
        }
        st().dropRound('orders shown');
    }

    // ---- Battle files -------------------------------------------------------

    // Number of the wave at entry waveIndex. The list mixes battle files and
    // steps, and only the files count as waves, so the pause text names the
    // same wave as the status line. The steps registry is read late since it
    // may be absent in a reduced harness; the entry number is the fallback.
    function waveNo(r, waveIndex) {
        var sp = S.modules.adventures.steps;
        if (sp && typeof sp.waveNumber === 'function' && r && r.paths && r.paths.length) {
            return sp.waveNumber(r.paths, waveIndex);
        }
        return waveIndex + 1;
    }

    // Parsed lines of one battle file of the run, cached until another file
    // or wave is read. The loadout keys come from the run (persisted at
    // start), never from a reload of the loadout file, so a file edited
    // mid-run cannot widen the general set. waveIndex < 0 names a file that
    // is not a wave (the loadout); tag then labels the log line.
    function linesOf(r, path, waveIndex, tag) {
        var rs = st().current();
        var c = rs.cache;
        if (c && c.runId === r.id && c.path === path && c.waveIndex === waveIndex && c.lines) {
            return { ok: true, lines: c.lines };
        }
        var label = waveIndex >= 0 ? 'wave ' + waveNo(r, waveIndex) : tag;
        if (typeof path !== 'string' || !path) return { ok: false, message: label + ' has no file' };
        var ld = S.core.battles.load(path);
        if (!ld.ok) {
            var msg = label + ' file cannot be used';
            for (var i = 0; i < ld.problems.length; i++) {
                if (ld.problems[i].fatal) { msg = ld.problems[i].message; break; }
            }
            return { ok: false, message: msg };
        }
        var extra = S.core.battles.notInLoadout(ld.lines, st().keySet(r));
        if (extra.length) return { ok: false, message: extra[0].message };
        rs.cache = { runId: r.id, path: path, waveIndex: waveIndex, lines: ld.lines };
        S.kernel.log(CATEGORY, (waveIndex >= 0 ? st().waveLabel() : tag) + ': file read, ' +
            ld.lines.length + ' lines: ' + path);
        return { ok: true, lines: ld.lines };
    }

    // Grids of the attack and buff targets of the waves before end (all waves
    // without it), deduped, with a label. A file that no longer loads adds
    // nothing, and a template step entry has no file and so no targets. A
    // wave flagged optional is an object too; its file still counts. The
    // steps registry loads after this file, so it is read here at call time.
    function campsOf(r, end) {
        var out = [];
        var seenGrid = {};
        var L = S.BattleLine;
        var stop = typeof end === 'number' ? Math.min(end, r.paths.length) : r.paths.length;
        var sp = S.modules.adventures.steps;
        for (var i = 0; i < stop; i++) {
            var file = sp && typeof sp.fileOf === 'function' ? sp.fileOf(r.paths[i]) : r.paths[i];
            if (typeof file !== 'string') continue;
            var f = S.core.battles.load(file);
            if (!f || !f.ok) continue;
            for (var j = 0; j < f.lines.length; j++) {
                var l = f.lines[j];
                if (l.kind !== L.Attack && l.kind !== L.Buff) continue;
                if (typeof l.target !== 'number' || has(seenGrid, String(l.target))) continue;
                seenGrid[String(l.target)] = true;
                out.push({ grid: l.target, text: l.targetName ? l.targetName + ' (' + l.target + ')' : String(l.target) });
            }
        }
        return out;
    }

    // ---- Loading ------------------------------------------------------------

    // First supply line whose general's army differs or whose general is
    // gone (missing: true), or null.
    function firstMismatch(supply, inv) {
        for (var i = 0; i < supply.length; i++) {
            var g = gen(inv, supply[i].key);
            if (!g) return { key: supply[i].key, missing: true };
            if (!S.core.army.matches(g.army, supply[i].army)) return { key: supply[i].key, missing: false };
        }
        return null;
    }

    // True when every unit still short is already queued, together with the
    // extra troops (those on the way home), in at least the short amount, so
    // the troops arrive without a new order. An unreadable queue never counts
    // as covered.
    function shortQueued(shortAfter, extra) {
        for (var u in shortAfter) {
            if (!has(shortAfter, u) || !(shortAfter[u] > 0)) continue;
            var q = S.core.production.queued(u);
            if (typeof q !== 'number') return false;
            var x = extra && has(extra, u) && typeof extra[u] === 'number' ? extra[u] : 0;
            if (q + x < shortAfter[u]) return false;
        }
        return true;
    }

    // What of a short read cannot be trusted, or null: the free pool, else the
    // production queue of the first short unit in name order. A source that
    // cannot be read must never look empty, so a caller that would end the
    // series on this read waits for it instead.
    function unreadableShort(inv, shortAfter) {
        if (!inv.ok) return 'troops';
        var units = [];
        for (var u in shortAfter) {
            if (has(shortAfter, u) && shortAfter[u] > 0) units.push(u);
        }
        units.sort();
        for (var i = 0; i < units.length; i++) {
            if (typeof S.core.production.queued(units[i]) !== 'number') return 'production queue of ' + units[i];
        }
        return null;
    }

    // The one way supply() gives up on short troops. Without opts.onShort it
    // pauses TroopsShort. With it the caller decides what a short means, but
    // only on a read where the pool and every short unit's queue are known.
    function shortStop(r, inv, shortAfter, opts, message) {
        if (!opts || typeof opts.onShort !== 'function') {
            st().pause(S.RunPause.TroopsShort, message);
            return;
        }
        var what = unreadableShort(inv, shortAfter);
        if (what) {
            waitRead(r, what);
            return;
        }
        opts.onShort(message);
    }

    function isWaitBlocker(b) {
        return !!b && b.key === '' && typeof b.reason === 'string' && b.reason.indexOf(WAIT_PREFIX) === 0;
    }

    // The one plan of Supply and Verify: both must agree on what is short, so
    // the flag is read only here. A run's own generals may donate their
    // surplus with untilIdle (a wave) or surplus (at home).
    function planOf(lines, inv, opts) {
        return S.core.army.planSupply(lines, inv, { surplus: !!(opts && (opts.untilIdle || opts.surplus)) });
    }

    // Holds a wave's Supply that the plan cannot cover; true when the step
    // holds this pass. An unreadable source only lowers what is available, so
    // a short plan may be false on such a read, while a covered one never is.
    // A wait that just ended moves to the same step: r.since is old by then,
    // so this gives the first idle read its READ_LAG_MS and lets a general who
    // turns busy again be waited for, instead of pausing on that one read.
    function holdShort(r, inv, steps, shortText) {
        if (!inv.ok) {
            waitRead(r, 'troops');
            return true;
        }
        var key = firstBusy(inv);
        if (key) {
            waitBusy(r, key, who(inv, key) + ' busy, troops short: ' + shortText);
            return true;
        }
        if (!st().busyOf(r)) return false;
        st().go(steps.supply, 'every general idle');
        return true;
    }

    // opts: { waitQueued, waitMaxMs, untilIdle, surplus, transit, onShort },
    // optional.
    // With waitQueued, troops that are short but already in production are
    // waited for (up to waitMaxMs since the step began) instead of pausing at
    // once. transit is an army map of troops on the way home, which count like
    // queued ones for that wait. onShort(message) replaces the TroopsShort
    // pause of a plain short and of exhausted unload cycles; it is called only
    // on a readable free pool and readable queues of every short unit, and an
    // unreadable one waits for the read. The production wait limit still
    // pauses. surplus lets the run's own idle generals donate what they hold
    // beyond their own line, without any of the untilIdle rules: no busy wait,
    // donors only when they cover, and MAX_UNLOAD_CYCLES applies.
    //
    // untilIdle is the wave's Supply. A plan that cannot cover then goes, in
    // this order: an unreadable read holds; a busy general is waited for; a
    // wait that just ended re-arms the step; donors are unloaded, partial
    // ones too, since with everyone idle nothing else can add troops; the
    // read lag passes; TroopsShort. MAX_UNLOAD_CYCLES does not apply to a
    // wave: no raise happens inside the Supply -> Unload loop and each cycle
    // empties at least one donor, so the loop ends by itself.
    function supply(r, lines, inv, steps, opts) {
        var untilIdle = !!(opts && opts.untilIdle);
        var p = planOf(lines, inv, opts);
        if (p.missing.length) {
            if (!missingLong(r, p.missing[0])) return;
            st().pause(S.RunPause.GeneralMissing, who(inv, p.missing[0]) + ' is not on the island', { general: p.missing[0] });
            return;
        }
        var settling = now() - r.since < READ_LAG_MS;
        if (!p.covered) {
            var shortText = S.core.army.text(p.shortAfter);
            var transit = opts ? opts.transit : null;
            if (opts && opts.waitQueued && shortQueued(p.shortAfter, transit)) {
                if (now() - r.since > opts.waitMaxMs) {
                    st().pause(S.RunPause.TroopsShort, 'troops short: ' + shortText + ' (still in production after ' +
                        S.kernel.text.minText(opts.waitMaxMs) + ')');
                    return;
                }
                var reason = WAIT_PREFIX + shortText + (!S.core.army.isEmpty(transit) ? ' (part on the way home)' : '');
                if (!r.blocker || r.blocker.reason !== reason) {
                    r.blocker = { key: '', general: null, target: null, reason: reason };
                    S.kernel.log(CATEGORY, st().label() + ': ' + reason);
                    st().save();
                }
                return;
            }
            if (untilIdle && holdShort(r, inv, steps, shortText)) return;
            if (!untilIdle || !p.donors.length) {
                if (settling) return;
                shortStop(r, inv, p.shortAfter, opts, 'troops short: ' + shortText);
                return;
            }
        }
        if (isWaitBlocker(r.blocker)) r.blocker = null;
        if (p.donors.length) {
            // Unload verifies the general's army and not the pool, so right
            // after an Unload a short read may be lag, and acting on it would
            // empty a further donor. With no unload cycle yet there is nothing
            // to lag, so that Supply keeps its speed.
            if (r.cycles > 0 && settling) return;
            var keys = [];
            for (var i = 0; i < p.donors.length; i++) keys.push(p.donors[i].key);
            r.donors = keys;
            r.cycles++;
            if (!untilIdle && r.cycles > MAX_UNLOAD_CYCLES) {
                shortStop(r, inv, p.shortBefore, opts, 'donors unloaded but the free pool is still short: ' +
                    S.core.army.text(p.shortBefore));
                return;
            }
            st().go(steps.unload, 'unload ' + whoAll(keys));
            return;
        }
        st().go(steps.load, 'troops covered');
    }

    function unload(r, inv, steps) {
        var pending = [];
        var donors = r.donors || [];
        for (var i = 0; i < donors.length; i++) {
            var g = gen(inv, donors[i]);
            if (!g) {
                if (!missingLong(r, donors[i])) return;
                st().pause(S.RunPause.GeneralMissing, 'donor ' + who(inv, donors[i]) + ' is not on the island', { general: donors[i] });
                return;
            }
            if (S.core.army.total(g.army) > 0) pending.push(donors[i]);
        }
        if (!pending.length) {
            st().go(steps.supply, 'donors unloaded');
            return;
        }
        var next = settleRound(r, steps.unload, function (f) {
            st().pause(S.RunPause.UnloadFailed, 'unload of ' + who(inv, f.key) + ' failed: ' + f.reason, { general: f.key });
        }, 'unload', pending);
        if (next !== 'new') return;
        var round = startRound(r, steps.unload, []);
        for (i = 0; i < pending.length; i++) attempt(round, pending[i], S.core.army.unload(pending[i]));
    }

    // Only supply lines (Attack and Move) are loaded; a Star line holds no
    // troops. Unloads go first so the troops they free are in the pool before
    // a raise checks it.
    function load(r, lines, inv, steps) {
        var empties = [];
        var raises = [];
        for (var i = 0; i < lines.length; i++) {
            var s = lines[i];
            var g = gen(inv, s.key);
            if (!g) {
                if (!missingLong(r, s.key)) return;
                st().pause(S.RunPause.GeneralMissing, who(inv, s.key) + ' is not on the island', { general: s.key });
                return;
            }
            if (S.core.army.matches(g.army, s.army)) continue;
            if (S.core.army.total(s.army) === 0) empties.push(s);
            else raises.push(s);
        }
        if (!empties.length && !raises.length) {
            st().go(steps.done, 'all armies match');
            return;
        }
        var round = startRound(r, steps.load, []);
        for (i = 0; i < empties.length; i++) attempt(round, empties[i].key, S.core.army.unload(empties[i].key));
        for (i = 0; i < raises.length; i++) attempt(round, raises[i].key, S.core.army.raise(raises[i].key, raises[i].army));
        st().go(steps.verify, 'loading ' + (empties.length + raises.length) + ' general(s)', { keepRounds: true });
    }

    function verify(r, lines, inv, steps, opts) {
        var m = firstMismatch(lines, inv);
        if (!m) {
            st().go(steps.done, 'all armies match');
            return;
        }
        if (m.missing) {
            if (!missingLong(r, m.key)) return;
            st().pause(S.RunPause.GeneralMissing, who(inv, m.key) + ' is not on the island', { general: m.key });
            return;
        }
        var round = currentRound(r, steps.load);
        if (!round || !complete(round)) {
            st().go(steps.load, 'load round dropped, load again', { keepRounds: true });
            return;
        }
        // Whatever the round's results: this step retries a failed round too,
        // and a raise refused on a pool that lags after an unload needs the
        // time before the retry can succeed.
        if (roundSettling(round)) return;
        // A retry cannot succeed on this pool, and Supply decides whether to
        // wait, unload or pause.
        if (opts && opts.untilIdle && !S.core.army.isEmpty(planOf(lines, inv, opts).shortBefore)) {
            st().go(steps.supply, 'troops short, supply again');
            return;
        }
        r.rounds++;
        if (r.rounds < MAX_ROUNDS) {
            st().go(steps.load, 'mismatch, retry once', { keepRounds: true });
            return;
        }
        var f = firstFailure(round);
        st().pause(S.RunPause.LoadMismatch, who(inv, m.key) +
            ' army does not match the battle file' + (f ? ': ' + who(inv, f.key) + ' ' + f.reason : ''), { general: m.key });
    }

    // ---- Send markers -------------------------------------------------------

    // The run's record of a mark; created on first use. sentOnce stays set
    // when Resume clears sentAt, so a step can still tell that the order
    // went out once. A send that made no host call adds the optional fields
    // notSent (how often that happened) and notSentAt (when it last did), so
    // a step can bound and space its tries again.
    function mark(r, name) {
        if (!r.marks) r.marks = {};
        if (!has(r.marks, name)) r.marks[name] = { sentAt: null, seen: false, sentOnce: false };
        return r.marks[name];
    }

    function marked(r, name) {
        return r.marks && has(r.marks, name) ? r.marks[name] : null;
    }

    function markSeen(r, name) {
        mark(r, name).seen = true;
        st().save();
    }

    function dropMark(r, name) {
        if (!r.marks || !has(r.marks, name)) return;
        delete r.marks[name];
        st().save();
    }

    // What a marked order's log lines print: the step's verb and the general.
    function shownOf(what, inv, key) {
        return function () { return what + ' of ' + who(inv, key); };
    }

    // def with its send wrapped: the mark is written and saved before the
    // packet goes out, so a reload right after the send still knows it went
    // out. Written on the current run only while it is still the same run.
    // This is the one place for "must not go out twice", so the action's own
    // retry goes off here: a slow effect would otherwise be sent again.
    // A send that made no host call (NOT_SENT) gives the mark back, so the
    // order may go out in a later round, and counts that on the mark
    // (notSent, notSentAt). The 'sent' line was logged before the packet and
    // stays; the 'not sent' line after it says nothing went out. name is one
    // mark, or an array of them for a send that issues several packets (a
    // burst passes all its grids' marks): every mark is written before the
    // first packet and saved once, and every mark is given back on NOT_SENT.
    // A string acts as before.
    function wrapSend(r, name, def, shown) {
        if (!def || typeof def.send !== 'function') return def;
        var send = def.send;
        var runId = r.id;
        var names = Array.isArray(name) ? name : [name];
        var label = names.join(', ');
        // shown names what the log lines print when the marks are not what a
        // reader would recognise (a general's key mark). It is a function, or
        // a fixed string (a def's own label) when the caller has the text
        // ready and no closure is needed.
        function text() {
            var t = typeof shown === 'function' ? shown() : shown;
            return typeof t === 'string' && t ? t : label;
        }
        def.send = function (b) {
            var cur = st().run();
            var was = null;
            var i;
            if (cur && cur.id === runId) {
                was = [];
                for (i = 0; i < names.length; i++) {
                    var rec = mark(cur, names[i]);
                    was.push({ sentAt: rec.sentAt, sentOnce: rec.sentOnce });
                    rec.sentAt = now();
                    rec.sentOnce = true;
                }
                st().save();
                S.kernel.log(CATEGORY, st().label() + ': ' + text() + ' sent');
            }
            var res = send(b);
            // Only a mark written above is given back; with no mark written
            // (the run changed before the send) there is nothing to restore.
            if (was && res === S.core.actions.NOT_SENT) {
                var c = st().run();
                if (c && c.id === runId) {
                    for (i = 0; i < names.length; i++) {
                        var m = mark(c, names[i]);
                        m.sentAt = was[i].sentAt;
                        m.sentOnce = was[i].sentOnce;
                        m.notSent = (m.notSent || 0) + 1;
                        m.notSentAt = now();
                    }
                    st().save();
                    S.kernel.log(CATEGORY, st().label() + ': ' + text() +
                        ' not sent (nothing went out); tried again in a later round');
                }
            }
            return res;
        };
        def.retries = 0;
        return def;
    }

    // A marked order the run asked for whose every try made no host call
    // (wrapSend gave the mark back each time). The user may have done it by
    // hand during the pause that followed, so a step credits him on evidence
    // (seen leaving, or gone past the missing grace) instead of pausing him
    // as missing. Reads only fields normLines keeps, so a restart agrees.
    function notSentOnly(rec) {
        return !!rec && rec.seen !== true && rec.sentOnce !== true &&
            typeof rec.notSent === 'number' && rec.notSent > 0;
    }

    // Whether a mark sent but not seen blocks a new send: null when there is
    // nothing to wait for (no mark, not sent, seen, or the round that expects
    // it failed and decides through settleRound), 'wait' for ORDER_WAIT_MS from
    // the send, 'stale' after it. what names the order in the wait. opts.seen
    // counts a seen mark too, for an order whose effect only a later read can
    // show; a seen mark from before the step's start is not counted, because
    // Resume keeps seen marks and must be able to send. An orphaned round is
    // dropped first, so a send whose round was lost always waits and then goes
    // stale; it is never sent again without a Resume.
    function staleMark(r, name, what, opts) {
        dropOrphan(r);
        var rec = marked(r, name);
        if (!rec || typeof rec.sentAt !== 'number') return null;
        if (rec.seen && !(opts && opts.seen && rec.sentAt >= r.since)) return null;
        var round = currentRound(r, r.step);
        if (round && has(round.expected, name) && (!complete(round) || firstFailure(round))) return null;
        if (now() - rec.sentAt >= ORDER_WAIT_MS) return 'stale';
        waitSent(r, what);
        return 'wait';
    }

    // ---- Step driver --------------------------------------------------------

    // The pause a failed round of def raises: the general is the order whose
    // round key failed (a marked order's key is its mark name), and the text
    // is fail.text(f, key, inv) when given, else '<what> of <who> failed: ...'.
    // fail.reason may be a function of (key, inv), for a step whose generals
    // get different orders and so fail with different reasons.
    function pauseWith(fail, os, inv) {
        return function (f) {
            var key = f.key;
            for (var i = 0; i < os.length; i++) {
                if ((os[i].mark || os[i].key) === f.key) {
                    key = os[i].key;
                    break;
                }
            }
            var reason = typeof fail.reason === 'function' ? fail.reason(key, inv) : fail.reason;
            var text = typeof fail.text === 'function' ? fail.text(f, key, inv) :
                fail.what + ' of ' + who(inv, key) + ' failed: ' + f.reason;
            st().pause(reason, text, { general: key });
        };
    }

    // Carries out one blocked result of a step. Each one is a kind of wait
    // that already exists:
    //   { key, text }               a busy general: waitBusy;
    //   { key, text, absent: true } a general not listed: waitBusy until
    //                               missingLong, then a GeneralMissing pause;
    //   { read: what }              a read that failed: waitRead;
    //   { hold: text, mark: name }  a planned wait: its start goes on the
    //                               mark once and is logged once, then nothing.
    //                               It feeds neither waitBusy nor waitRead, as
    //                               both feed the zone-trip stuck clock and a
    //                               planned wait is no stuck read;
    //   { pause: reason, text, mark: name } a planned pause: the mark is seen
    //                               before the pause, and pause() saves once,
    //                               so a reload finds both or neither;
    //   { leg: why }                a venture block row whose gate passed:
    //                               trips.beginLeg starts the block's leg.
    function apply(r, b) {
        var rec;
        if (typeof b.leg === 'string') {
            S.modules.adventures.trips.beginLeg(r, b.leg);
            return;
        }
        if (b.pause) {
            rec = mark(r, b.mark);
            rec.seen = true;
            rec.sentOnce = true;
            rec.sentAt = now();
            st().pause(b.pause, b.text);
            return;
        }
        if (typeof b.hold === 'string') {
            rec = marked(r, b.mark);
            if (rec && typeof rec.sentAt === 'number') return;
            rec = mark(r, b.mark);
            rec.sentAt = now();
            rec.sentOnce = true;
            st().save();
            S.kernel.log(CATEGORY, st().label() + ': ' + b.hold);
            return;
        }
        if (typeof b.read === 'string') {
            waitRead(r, b.read);
            return;
        }
        if (b.absent) {
            if (missingLong(r, b.key)) {
                st().pause(S.RunPause.GeneralMissing, b.text, { general: b.key });
                return;
            }
        }
        waitBusy(r, b.key, b.text);
    }

    // The one driver of the step contract: every template step entry and
    // StarAll run their pass through here, so the order of the hooks is
    // written once. def holds the hooks:
    //   skip(r, item, inv)    optional; a text skips the step: logged, then next;
    //   done(r, item, inv)    true -> next; null -> waitRead(def.reads or
    //                         'generals'); false -> go on;
    //   blocked(r, item, inv) optional; null, or a blocked result (see apply),
    //                         { leg: why } handing a venture row to its leg;
    //   orders(r, item, inv)  optional; [{ key, mark, def }], mark '' or absent
    //                         for an order that may go out again;
    //   fail                  { reason, what, text(f, key, inv)? }, needed with
    //                         orders; reason may be a function of (key, inv);
    //   next(r, item)         moves the run on.
    // A marked order sent but not seen waits ORDER_WAIT_MS and then pauses
    // NotObserved; it never goes out twice. The rest is the shared round:
    // dropShown and settleRound, then one new round of every order.
    function runStep(r, step, def, item, inv) {
        if (typeof def.skip === 'function') {
            var t = def.skip(r, item, inv);
            if (t !== null && t !== undefined) {
                S.kernel.log(CATEGORY, st().label() + ': ' + (def.label || step) + ' skipped: ' + t);
                def.next(r, item);
                return;
            }
        }
        var d = def.done(r, item, inv);
        if (d === true) {
            def.next(r, item);
            return;
        }
        if (d === null) {
            waitRead(r, def.reads || 'generals');
            return;
        }
        var b = typeof def.blocked === 'function' ? def.blocked(r, item, inv) : null;
        if (b) {
            apply(r, b);
            return;
        }
        var os = typeof def.orders === 'function' ? def.orders(r, item, inv) : [];
        if (!os || !os.length) return;
        var i;
        for (i = 0; i < os.length; i++) {
            if (!os[i].mark) continue;
            var s = staleMark(r, os[i].mark, def.fail.what + ' of ' + who(inv, os[i].key));
            if (s === 'wait') return;
            if (s === 'stale') {
                st().pause(S.RunPause.NotObserved, def.fail.what + ' of ' + who(inv, os[i].key) +
                    ' sent but not seen; check the general, then Resume', { general: os[i].key });
                return;
            }
        }
        var names = [];
        for (i = 0; i < os.length; i++) names.push(os[i].mark || os[i].key);
        dropShown(r, step, names);
        if (settleRound(r, step, pauseWith(def.fail, os, inv), def.fail.what, names) !== 'new') return;
        var round = startRound(r, step, []);
        for (i = 0; i < os.length; i++) {
            var o = os[i];
            attempt(round, o.mark || o.key, o.mark ? wrapSend(r, o.mark, o.def, shownOf(def.fail.what, inv, o.key)) : o.def,
                o.mark ? seenOnVerified(o.mark) : undefined);
        }
    }

    // Builds the hooks of a step that gives each general of a list one order
    // (Unload, Send home, StarAll), to hand to runStep. It sends nothing
    // itself, so the canonical order stays in runStep alone. opts:
    //   keys(r, item)          the generals, in pass order;
    //   isDone(g, key, rec)    a listed general needs nothing more;
    //   absentDone             a general a good read lacks counts as done;
    //   mark                   mark prefix of each order, '' for none;
    //   sendBusy               a busy general is sent anyway; may be a function
    //                          of (g, key) when only some orders take a busy one;
    //   need(r, item, inv)     optional; a blocked result ahead of every send;
    //   def(key, r, item, inv) the action def of one order; inv lets it pick
    //                          the order by the general it reads;
    //   fail, next             as in runStep.
    // Ready generals are sent while busy ones keep waiting; the step waits on
    // the first busy or absent general only once nobody is left to send.
    // A general gone whose mark made no host call (notSentOnly) is owed, not
    // absent: blocked credits him once he stays gone past the missing grace.
    function orderEach(opts) {
        // Few generals, so each hook classifies again; that keeps the hooks
        // free of state shared between them.
        function sendsBusy(g, key) {
            return typeof opts.sendBusy === 'function' ? !!opts.sendBusy(g, key) : !!opts.sendBusy;
        }
        function classify(r, item, inv) {
            var keys = opts.keys(r, item);
            var c = { done: 0, total: keys.length, unread: false, send: [], busy: [], absent: [], owed: [] };
            var dirty = false;
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                var g = gen(inv, key);
                var rec = opts.mark ? marked(r, opts.mark + key) : null;
                if (!g) {
                    // A marked order that went out explains why he left the list;
                    // one that only ever made no host call is owed (see blocked).
                    if (rec && (rec.seen || rec.sentOnce)) {
                        if (!rec.seen) {
                            rec.seen = true;
                            dirty = true;
                        }
                        c.done++;
                    } else if (!inv || !inv.ok) {
                        c.unread = true;
                    } else if (opts.absentDone) {
                        c.done++;
                    } else if (notSentOnly(rec)) {
                        c.owed.push(key);
                    } else {
                        c.absent.push(key);
                    }
                    continue;
                }
                if (rec && rec.seen) {
                    c.done++;
                } else if (opts.isDone(g, key, rec)) {
                    if (rec) {
                        rec.seen = true;
                        dirty = true;
                    }
                    c.done++;
                } else if (!ready(g) && !sendsBusy(g, key)) {
                    c.busy.push(key);
                } else {
                    c.send.push(key);
                }
            }
            if (dirty) st().save();
            return c;
        }
        return {
            reads: 'generals',
            done: function (r, item, inv) {
                var c = classify(r, item, inv);
                if (c.done === c.total) return true;
                if (c.unread && !c.send.length) return null;
                return false;
            },
            blocked: function (r, item, inv) {
                var b = typeof opts.need === 'function' ? opts.need(r, item, inv) : null;
                if (b) return b;
                var c = classify(r, item, inv);
                if (c.send.length) return null;
                if (c.busy.length) return { key: c.busy[0], text: who(inv, c.busy[0]) + ' busy' };
                if (c.absent.length) {
                    return { key: c.absent[0], text: who(inv, c.absent[0]) + ' is not on the island', absent: true };
                }
                // An owed general was asked for and nothing of ours went out,
                // so his absence can only be the user's own order. He is
                // credited once he stays gone past the missing grace, so a
                // one-read list glitch does not count; missingLong is called
                // only here because it keeps the pass busy, and classify also
                // runs on passes that send.
                var first = null;
                var credited = false;
                for (var i = 0; i < c.owed.length; i++) {
                    var key = c.owed[i];
                    if (missingLong(r, key)) {
                        marked(r, opts.mark + key).seen = true;
                        credited = true;
                        S.kernel.log(CATEGORY, st().label() + ': ' + who(inv, key) + ' gone after a ' +
                            opts.fail.what + ' that made no host call; counted as done');
                    } else if (first === null) {
                        first = key;
                    }
                }
                if (credited) st().save();
                if (first !== null) {
                    return { key: first, text: who(inv, first) + ' gone; counted as done once he stays gone' };
                }
                return null;
            },
            orders: function (r, item, inv) {
                var c = classify(r, item, inv);
                var os = [];
                for (var i = 0; i < c.send.length; i++) {
                    os.push({ key: c.send[i], mark: opts.mark ? opts.mark + c.send[i] : '',
                        def: opts.def(c.send[i], r, item, inv) });
                }
                return os;
            },
            fail: opts.fail,
            next: opts.next
        };
    }

    S.modules.adventures.loader = {
        MAX_ROUNDS:        MAX_ROUNDS,
        MAX_UNLOAD_CYCLES: MAX_UNLOAD_CYCLES,
        READ_LAG_MS:       READ_LAG_MS,
        READ_MAX_MS:       READ_MAX_MS,
        MISSING_GRACE_MS:  MISSING_GRACE_MS,
        MARK_SETTLE_MS:    MARK_SETTLE_MS,
        ORDER_WAIT_MS:     ORDER_WAIT_MS,
        BUSY_LOG_MS:       BUSY_LOG_MS,
        ZONE_CHANGED:      ZONE_CHANGED,
        HOME_PREFIX:       HOME_PREFIX,
        now:               now,
        gen:               gen,
        ready:             ready,
        emptyArmy:         emptyArmy,
        firstBusy:         firstBusy,
        waitRead:          waitRead,
        hold:              hold,
        clearHold:         clearHold,
        keepBusy:          keepBusy,
        waitBusy:          waitBusy,
        reloadHold:        reloadHold,
        busyDetail:        busyDetail,
        waitSent:          waitSent,
        listHold:          listHold,
        quietClock:        quietClock,
        missingLong:       missingLong,
        keysOf:            keysOf,
        fieldKeys:         fieldKeys,
        who:               who,
        seenOnVerified:    seenOnVerified,
        leaving:           leaving,
        onMap:             onMap,
        blockersOf:        blockersOf,
        holderOf:          holderOf,
        movingKey:         movingKey,
        moveTarget:        moveTarget,
        walksTo:           walksTo,
        recovering:        recovering,
        chooseGrids:       chooseGrids,
        codesText:         codesText,
        mapText:           mapText,
        placeNote:         placeNote,
        anyAttacking:      anyAttacking,
        wavesDone:         wavesDone,
        startRound:        startRound,
        currentRound:      currentRound,
        complete:          complete,
        roundSettling:     roundSettling,
        firstFailure:      firstFailure,
        unreadable:        unreadable,
        onlyUnread:        onlyUnread,
        readRefused:       readRefused,
        refusedText:       refusedText,
        resultOf:          resultOf,
        record:            record,
        attempt:           attempt,
        roundsExhausted:   roundsExhausted,
        dropOrphan:        dropOrphan,
        settleRound:       settleRound,
        dropShown:         dropShown,
        linesOf:           linesOf,
        campsOf:           campsOf,
        firstMismatch:     firstMismatch,
        supply:            supply,
        unload:            unload,
        load:              load,
        verify:            verify,
        mark:              mark,
        marked:            marked,
        markSeen:          markSeen,
        dropMark:          dropMark,
        wrapSend:          wrapSend,
        staleMark:         staleMark,
        runStep:           runStep,
        notSentOnly:       notSentOnly,
        orderEach:         orderEach
    };

}(Steward));
