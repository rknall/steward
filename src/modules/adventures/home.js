/*
 * Home steps of an adventure run.
 *
 * Takes a run on the home island from Muster to Depart, and back home from
 * ArriveHome to Next:
 *
 *   Muster -> Validate (-> Deploy) -> Snapshot -> Supply (-> Unload -> Supply)
 *   -> Load -> Verify -> StartBuffs -> StartMap -> Depart, then the island ...,
 *   ArriveHome -> Regroup -> Account -> Population -> Retrain -> Next.
 *
 * A scenario run has no generals: the run kind skips the general and
 * retrain steps, so it takes Muster -> Produce -> StartMap, then the island,
 * and back home ArriveHome -> Produce for its next trip, or Next once the
 * last trip is over. Produce itself lives with the other scenario steps.
 *
 * A template run inside a venture block leg comes home for the block's
 * items while its generals stay on the island: ArriveHome takes it to
 * Produce for the block's next trip, and StartMap only finds the open map
 * again. It never starts one: a map no longer listed waits for the list,
 * and pauses once the adventure has stayed gone for the grace.
 *
 * Deploy runs only when a loadout general stands in the star menu at home: it
 * places him back on the home grid he was last seen on, and waits with no
 * limit when it cannot.
 *
 * Regroup runs once every general is home and idle, whatever the retrain
 * setting and before the troop count: it sends each loadout general who is
 * off his home grid, the one recorded at Snapshot before departure, one
 * plain move back to it. He stands on the map, so the move skips the
 * client's placeable check; a grid held by another own general, a general in
 * the star menu or one with no recorded grid is skipped. A move counts only
 * once the general arrives; it is tried once, waited for until he arrives or
 * the walk window ends, and never paused on. Unlike the other steps, an
 * unreadable grid skips the move instead of holding the step. A persisted
 * mark keeps a reload or Resume from sending the moves again.
 *
 * plan() does one step per call, and only while the home island is viewed.
 * The scheduler calls it only while no adventures queue entry is pending, so
 * a step always observes the game first: when the effect it wants is already
 * there (a general home and idle, the map listed, the population risen, the
 * order queued) it moves on without sending. Every order that must not go
 * out twice (map start, each departure, the population buff, each training
 * order) carries a persisted send marker, so a reload or a kernel Pause
 * right after a send waits for the effect and then pauses instead of
 * sending again. A departure whose send failed is sent again, a bounded
 * number of times and spaced, only once the general reads idle at home; no
 * general counts as departed until his send was seen, he left while nothing
 * of ours went out, or he stays gone from home after a send that was asked
 * for. A failed read holds the step, with no limit: an unreadable
 * source is never taken for an empty one.
 *
 * The map start is also gated by the persisted map record of the run state:
 * an earlier lockout followed a map started soon after the last one, so the
 * gap set by the mapGapSeconds setting after the last map seen closed (or the last start of a run
 * that is gone) is kept as a precaution, not as a known game rule. It is
 * checked at Muster and again right before every send, also before the one
 * resend after a failed send. A map start is further held while any other
 * module has game work pending or in flight in the kernel queue, and for
 * OTHERS_QUIET_MS after this step last saw such work, because a lockout
 * followed a start sent while another home action was still unsettled. That
 * is checked in the step and again in the attempt's precheck, since another
 * module may enqueue a write between the two; the wait has no limit and never
 * skips the start. The start waits the same way while autoTSO runs in this
 * client and Settings > General does not allow both; an attempt the kernel
 * gate refused for that sent nothing, so it is dropped and waited out, never
 * counted as a failure or a read to wait for. Resume never sends a map start again:
 * a start that was sent but never seen is decided by the map stock read
 * before the send and kept on its mark, which tells a started map from a
 * lost packet.
 *
 * The troops at home are counted before the load (free pool plus every
 * general plus what is still queued), so after the map the lost troops are
 * exactly that count minus the same count now. Free troops still on the way
 * home from an earlier island count as owned in both, until they expire or
 * are seen landing, so they are neither retrained nor counted twice.
 * Population and Retrain recompute what is missing from the game on every
 * pass, so an order that reached the queue drops out of the plan by itself.
 * Whether lost troops are retrained at all follows the module setting, read
 * each time a step needs it, so a change applies to the running run. A
 * running queue whose Retrain option is On or Off decides instead, for every
 * entry; Follow settings leaves it to the setting.
 *
 * In a queue, Next hands over to the next entry once the current one has
 * run its count: the entry's first run begins at Muster, so its own
 * generals are gathered there. With the queue's early switch on, the last
 * run of a template entry goes from ArriveHome straight to Next when another
 * template or a scenario follows, without waiting for its generals or
 * retraining their losses.
 *
 * Bundle slot: module file; top level only assigns
 * S.modules.adventures.home; state, loader, executor, run, queues and every
 * core are read at call time.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    // Starting values, to be tuned in game.
    var OTHERS_QUIET_MS        = 10000;     // after another module's work, the map start waits this long
    var PRODUCTION_WAIT_MAX_MS = 21600000;  // the home load waits this long for queued troops
    // A failed placing round is tried again after this, so a host that keeps
    // refusing gets at most one move a minute.
    var DEPLOY_RETRY_MS        = 60000;

    var CATEGORY = 'adventures';

    // The precheck refusal of a map start held back by another module's
    // queue work: nothing is sent, the step waits and tries again.
    var OTHERS_BUSY = 'another module has an action in flight';

    // Mark name prefixes: one mark per general sent and per unit ordered.
    var DEPART = 'depart:';
    var ORDER  = 'order:';

    // Mark name of the one round of moves back to the home grids.
    var REGROUP = 'regroup';

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function st() {
        return S.modules.adventures.state;
    }

    function ld() {
        return S.modules.adventures.loader;
    }

    function now() {
        return S.modules.adventures.state.now();
    }

    function run() {
        return S.modules.adventures.run;
    }

    function queues() {
        return S.modules.adventures.queues;
    }

    function log(text) {
        S.kernel.log(CATEGORY, st().label() + ': ' + text);
    }

    // Built at call time: state.js fills S.RunStep and loads after this file
    // in name order.
    // A run with no start buffs goes from Verify straight to StartMap.
    function homeSteps(r) {
        var RS = S.RunStep;
        var buffs = r && r.startBuffs && r.startBuffs.length;
        return { supply: RS.Supply, unload: RS.Unload, load: RS.Load, verify: RS.Verify,
            done: buffs ? RS.StartBuffs : RS.StartMap };
    }

    function specOf(key) {
        return S.core.specialists.lookup(key).spec;
    }

    // Logs a wait once per run and step instead of on every pass. Kept in
    // memory only: after a reload the wait is logged once more.
    function noteOnce(r, text) {
        var rs = st().current();
        var tag = r.id + ':' + r.step + ':' + text;
        if (rs.homeNote === tag) return;
        rs.homeNote = tag;
        log(text);
    }

    function loadoutLines(r) {
        return ld().linesOf(r, r.loadoutPath, -1, 'loadout');
    }

    // The running queue's Retrain option when it overrides the setting
    // (On or Off), else null: no queue, Follow settings, or a value the
    // queue store does not know.
    function queueRetrain() {
        var req = st().current().request;
        var q = req && req.queue;
        var Q = queues();
        if (!q || !Q || !Q.RETRAIN) return null;
        if (q.retrain === Q.RETRAIN.On || q.retrain === Q.RETRAIN.Off) return q.retrain;
        return null;
    }

    // The module settings, read late: settings.js may be missing from a
    // partial load, and a missing reader reads as off. A queue's own Retrain
    // option comes first.
    function retrainOn() {
        var forced = queueRetrain();
        if (forced !== null) return forced === queues().RETRAIN.On;
        var a = S.modules.adventures;
        return typeof a.retrainOn === 'function' && a.retrainOn() === true;
    }

    function settlersOnly() {
        var a = S.modules.adventures;
        return typeof a.retrainSettlersOnly === 'function' && a.retrainSettlersOnly() === true;
    }

    function resourcesOnly() {
        var a = S.modules.adventures;
        return typeof a.retrainResourcesOnly === 'function' && a.retrainResourcesOnly() === true;
    }

    // ---- Troops on the way home ---------------------------------------------

    function pendingTransit(r) {
        return st().transit(r).army;
    }

    // Home count (free pool, generals and queue) of each unit of army, or
    // null while the troops or any of those queues cannot be read.
    function ownedOf(inv, army) {
        if (!inv.ok) return null;
        var out = {};
        for (var u in army) {
            if (!has(army, u)) continue;
            var q = S.core.production.queued(u);
            if (typeof q !== 'number') return null;
            out[u] = (inv.total[u] || 0) + q;
        }
        return out;
    }

    // Retires travelling troops that this read shows at home. An unreadable
    // read changes nothing; the caller's own read wait follows.
    function settleTransit(r, inv) {
        var pend = pendingTransit(r);
        if (S.core.army.total(pend) <= 0) {
            r.transitBase = null;
            return;
        }
        var o = ownedOf(inv, pend);
        if (!o) return;
        var landed = st().landTransit(r, o);
        if (S.core.army.total(landed) > 0) {
            log('landed at home: ' + S.core.army.text(landed) + ', no longer counted as on the way');
        }
    }

    // ---- Gathering ----------------------------------------------------------

    // Key of the first loadout general this read does not list, or null.
    function firstAbsent(r, inv) {
        var keys = ld().keysOf(r);
        for (var i = 0; i < keys.length; i++) {
            if (!ld().gen(inv, keys[i])) return keys[i];
        }
        return null;
    }

    // A general in the star menu reads grid 0 (or below). A grid that could
    // not be read is not taken for the star menu, so a failed read never sends
    // the run to Deploy.
    function offMap(g) {
        return !!g && typeof g.grid === 'number' && g.grid <= 0;
    }

    // Key of the first loadout general this read lists in the star menu, or
    // null.
    function firstOffMap(r, inv) {
        var keys = ld().keysOf(r);
        for (var i = 0; i < keys.length; i++) {
            if (offMap(ld().gen(inv, keys[i]))) return keys[i];
        }
        return null;
    }

    function waitAbsent(r, inv, key) {
        ld().waitBusy(r, key, ld().who(inv, key) + ' not here yet');
    }

    // Remembers the home grid of every loadout general standing on the map,
    // so Deploy can place one back after he was put into the star menu. The
    // grids written last before departure are also the ones Regroup returns
    // the generals to, so nothing writes them on the way back home.
    function rememberGrids(r, inv) {
        var keys = ld().keysOf(r);
        for (var i = 0; i < keys.length; i++) {
            var g = ld().gen(inv, keys[i]);
            if (ld().onMap(g)) st().setHomeGrid(r, keys[i], g.grid);
        }
    }

    // Holds until every loadout general is listed at home, idle and not
    // travelling, then goes to next. Both a busy general and one not listed
    // are waited for with no limit: he gets ready or comes back by himself, and
    // the game's remaining time runs short, so nothing is built on it. A list
    // that cannot prove his absence never reaches this step, listHold stops it.
    // Only with record true are the grids remembered: on return the generals
    // stand wherever they landed, and the departure grids must stay for
    // Regroup.
    function gather(r, inv, next, why, record) {
        var absent = firstAbsent(r, inv);
        if (absent !== null) {
            waitAbsent(r, inv, absent);
            return;
        }
        var keys = ld().keysOf(r);
        for (var i = 0; i < keys.length; i++) {
            var g = ld().gen(inv, keys[i]);
            if (!g.idle || g.travelling) {
                ld().waitBusy(r, keys[i], ld().who(inv, keys[i]) + ' busy');
                return;
            }
        }
        // go() saves the run, and the grids with it.
        if (record === true) rememberGrids(r, inv);
        st().go(next, why);
    }

    // ---- Before the map -----------------------------------------------------

    // Time left before the game takes another map start: the set gap from the
    // later of the last map seen closed and the last start of a run that is
    // gone, both from the persisted map record, so Stop, a new start and a
    // client restart keep it. 0 when the record holds neither. A time after
    // now is moved back to now first, so the wait is never longer than the set gap.
    function gapLeft() {
        var m = st().clampMaps();
        var last = null;
        if (m && typeof m.closedAt === 'number') last = m.closedAt;
        if (m && typeof m.sentAt === 'number' && (last === null || m.sentAt > last)) last = m.sentAt;
        if (last === null) return 0;
        var left = last + S.modules.adventures.mapGapSeconds() * 1000 - now();
        return left > 0 ? left : 0;
    }

    // Other modules with pending or in-flight queue work, read through the
    // scheduler's one busy list; null when the loaded queue cannot tell.
    function othersBusy() {
        return S.kernel.scheduler.busyModules(run().MODULE_ID);
    }

    // Records that this pass of the step saw another module busy, so the
    // quiet time runs from here. Memory only: after a reload the kernel queue
    // is empty, so no other module's work is in flight.
    function seeOthers(r) {
        st().current().othersSeen = { tag: r.id + ':' + r.step, at: now() };
    }

    // Starting values, to be tuned in game.
    var SEND_QUIET_MS   = 20000;    // the map start waits this long after another module's last packet
    var BUILD_SETTLE_MS = 60000;    // and this long after the last construction order

    // What the map start still waits for after the last real packet of
    // another module and the last construction order, which the server may
    // still be settling: { ms, what } for the larger remainder, or null. A
    // core without the record counts as no stamp.
    function quietLeft() {
        var best = null;
        var t = now();
        function take(at, span, what) {
            if (!S.kernel.is.finite(at)) return;
            var ms = at + span - t;
            if (ms > 0 && (!best || ms > best.ms)) best = { ms: ms, what: what };
        }
        var p = S.core.packets;
        if (p && typeof p.lastSent === 'function') {
            var last = p.lastSent(run().MODULE_ID);
            if (last) take(last.at, SEND_QUIET_MS, 'other modules\' last packet');
        }
        var c = S.core.construction;
        if (c && typeof c.lastOrderAt === 'function') take(c.lastOrderAt(), BUILD_SETTLE_MS, 'the last build order');
        return best;
    }

    // Holds the map start while another module has queue work, and for
    // OTHERS_QUIET_MS after this step last saw it. A busy list that cannot be
    // read counts as busy: a failed read is never taken for a clear queue.
    // It also waits out quietLeft(), counted from the last packet and build
    // order themselves rather than from a sighting. Before all of that it
    // waits while autoTSO runs in this client: the kernel gate would refuse
    // the start anyway, and waiting here keeps the run from counting that as
    // a failed start.
    // True when the step waits.
    function othersWait(r) {
        if (S.kernel.foreign.held(S.ForeignHold.MapStart)) {
            // Only autoTSO holds map starts, so the fallback name is exact even
            // when the detection changed between the gate and this text.
            var by = S.kernel.foreign.heldBy(S.ForeignHold.MapStart) || 'autoTSO';
            ld().waitBusy(r, null, 'map start waits: ' + by + ' is running in this client ' +
                '(Settings > General can allow it)');
            return true;
        }
        var ids = othersBusy();
        if (ids === null) {
            seeOthers(r);
            ld().waitBusy(r, null, 'map start waits: busy modules not readable');
            return true;
        }
        if (ids.length > 0) {
            seeOthers(r);
            ld().waitBusy(r, null, 'map start waits for ' + ids.join(', ') + ' to finish');
            return true;
        }
        var seen = st().current().othersSeen;
        if (seen && seen.tag === r.id + ':' + r.step && now() - seen.at < OTHERS_QUIET_MS) {
            ld().waitBusy(r, null, 'map start waits ' + Math.round(OTHERS_QUIET_MS / 1000) +
                ' s after other modules finished');
            return true;
        }
        var q = quietLeft();
        if (q) {
            ld().waitBusy(r, null, 'map start waits for the game to settle after ' + q.what);
            return true;
        }
        return false;
    }

    // The step's check and the send are apart in queue order: another
    // module's plan may enqueue a write before this attempt runs. So the
    // attempt asks once more in its precheck and refuses, sending nothing,
    // while another module is busy.
    function guardOthers(def) {
        if (!def) return def;
        var pre = def.precheck;
        def.precheck = function () {
            var ids = othersBusy();
            if (ids === null || ids.length > 0) return OTHERS_BUSY;
            return typeof pre === 'function' ? pre.apply(this, arguments) : null;
        };
        return def;
    }

    function muster(r, inv) {
        if (gapLeft() > 0) {
            noteOnce(r, 'waiting ' + Math.round(S.modules.adventures.mapGapSeconds()) + ' s after the last map');
            return;
        }
        // Produce is a scenario step; go() takes a template run on to
        // Validate.
        gather(r, inv, S.RunStep.Produce, 'generals home', true);
    }

    function sameKeys(a, b) {
        var k;
        a = a || {};
        b = b || {};
        for (k in a) if (has(a, k) && !has(b, k)) return false;
        for (k in b) if (has(b, k) && !has(a, k)) return false;
        return true;
    }

    // The template's files are checked again now that the generals are home,
    // since they may have been edited while the run waited. Camps are not
    // checked: they belong to an island that is not open yet. A check over a
    // list that lost entries proves nothing, so the step runs again. A loadout
    // general who is not listed is waited for with no limit, as at Muster: his
    // absence is the game's state, and only a fault in the files pauses. He is
    // looked for first, because every pass of a wait would otherwise read all
    // the files and log a start check. One who leaves between that look and the
    // check shows up as a problem on a loadout key, so it is filtered by code;
    // a key outside the loadout, like a wave naming a stranger, stays a fault.
    function validate(r, inv) {
        var gone = firstAbsent(r, inv);
        if (gone !== null) {
            waitAbsent(r, inv, gone);
            return;
        }
        var c = S.modules.adventures.executor.check({ label: r.label, loadout: r.loadoutPath, waves: r.paths },
            { camps: false });
        if (c.listOk === false) {
            ld().waitRead(r, 'specialist list');
            return;
        }
        for (var i = 0; i < c.warnings.length; i++) log('warning: ' + c.warnings[i].message);
        var fatal = [];
        for (var j = 0; j < c.problems.length; j++) {
            var p = c.problems[j];
            if (p.code === S.BattleProblem.MissingGeneral && st().generalOf(r, p.key) !== null) {
                if (gone === null) gone = p.key;
            } else {
                fatal.push(p);
            }
        }
        if (!c.ok && (fatal.length || gone === null)) {
            var msg = fatal.length ? fatal[0].message : 'loadout cannot be read';
            st().pause(S.RunPause.WaveFile, msg + ' (' + fatal.length + ' problem(s))');
            return;
        }
        if (!sameKeys(c.loadoutKeys, st().keySet(r))) {
            st().pause(S.RunPause.WaveFile,
                'the loadout names other generals than at start; Stop and start the run again');
            return;
        }
        if (gone !== null) {
            waitAbsent(r, inv, gone);
            return;
        }
        if (firstOffMap(r, inv) !== null) {
            st().go(S.RunStep.Deploy, 'template checked');
            return;
        }
        st().go(S.RunStep.Snapshot, 'template checked');
    }

    // ---- Deploy -------------------------------------------------------------

    // Logs once per run and key what the client offers for a general in the
    // star menu at home: whether his remembered grid is placeable and which
    // landing grids the zone lists, with the decoded place code and, when
    // another general stands on that grid, who holds it. Kept in memory only.
    function probe(r, inv, key, spec, grid) {
        var rs = st().current();
        if (!rs.deployProbe) rs.deployProbe = {};
        var tag = r.id + ':' + key;
        if (has(rs.deployProbe, tag)) return;
        rs.deployProbe[tag] = true;
        var lg = S.core.zone.landingGrids();
        var o = S.core.specialists.orders;
        var code = grid === null || !spec ? 'n/a' : o.placeCodeText(o.placeCode(spec, grid));
        var h = grid === null ? null : ld().holderOf(inv, grid);
        log('star menu at home: ' + ld().who(inv, key) + '; home grid ' + (grid === null ? 'unknown' : grid) +
            ', placeCode ' + code + (h !== null && h !== key ? ', held by ' + ld().who(inv, h) : '') + '; landing grids ' + lg.length +
            (lg.length ? ' (' + lg.slice(0, 10).join(', ') + ')' : ''));
    }

    // Places every loadout general standing in the star menu back on his
    // remembered home grid, then goes to Snapshot once all stand on the map,
    // ready and not walking. It never pauses: a general it cannot place is
    // waited for with no limit, so the user can place him by hand. Its rounds
    // are handled here rather than by settleRound, which pauses on a failure
    // and counts rounds without effect: a failed round is only tried again
    // after DEPLOY_RETRY_MS, and r.rounds is never touched.
    function deploy(r, inv) {
        var orders = S.core.specialists.orders;
        ld().dropOrphan(r);
        var gone = firstAbsent(r, inv);
        if (gone !== null) {
            waitAbsent(r, inv, gone);
            return;
        }
        var walking = ld().movingKey(r);
        if (walking !== null) {
            ld().waitBusy(r, walking, ld().who(inv, walking) + ' walking to his grid');
            return;
        }
        var round = ld().currentRound(r, S.RunStep.Deploy);
        if (round) {
            if (ld().roundSettling(round)) return;
            var f = ld().firstFailure(round);
            if (f && typeof round.doneAt === 'number' && now() - round.doneAt < DEPLOY_RETRY_MS) {
                ld().waitBusy(r, f.key, ld().who(inv, f.key) + ' could not be placed (' + f.reason +
                    '); place him on the island');
                return;
            }
            st().dropRound(f ? 'placing failed, trying again' : 'placing sent');
        }

        var keys = ld().keysOf(r);
        var off = [];
        var i;
        for (i = 0; i < keys.length; i++) {
            if (!ld().onMap(ld().gen(inv, keys[i]))) off.push(keys[i]);
        }
        if (!off.length) {
            for (i = 0; i < keys.length; i++) {
                if (!ld().ready(ld().gen(inv, keys[i]))) {
                    ld().waitBusy(r, keys[i], ld().who(inv, keys[i]) + ' busy');
                    return;
                }
            }
            st().go(S.RunStep.Snapshot, 'generals on the map');
            return;
        }

        var moves = [];
        var blocked = null;
        for (i = 0; i < off.length; i++) {
            var k = off[i];
            var g = ld().gen(inv, k);
            var why = null;
            if (!ld().ready(g)) {
                why = 'busy';
            } else if (!offMap(g)) {
                // Neither on the map nor in the star menu: his grid could not
                // be read, so nothing is sent on it.
                why = 'grid not readable';
            } else {
                var spec = specOf(k);
                var grid = st().homeGrid(r, k);
                probe(r, inv, k, spec, grid);
                var code = spec && grid !== null ? orders.placeCode(spec, grid) : null;
                if (grid === null) why = 'no grid';
                else if (!spec || code !== 0) {
                    why = 'not placeable at ' + grid + (spec ? ' (code ' + orders.placeCodeText(code) + ')' : '');
                }
                else moves.push({ key: k, grid: grid });
            }
            if (why !== null && blocked === null) blocked = { key: k, why: why };
        }

        if (moves.length) {
            var nr = ld().startRound(r, S.RunStep.Deploy, []);
            var text = [];
            for (i = 0; i < moves.length; i++) {
                ld().attempt(nr, moves[i].key, orders.move(moves[i].key, moves[i].grid));
                text.push(ld().who(inv, moves[i].key) + ' -> ' + moves[i].grid);
            }
            log('placing ' + moves.length + ' general(s) from the star menu: ' + text.join(', '));
            return;
        }
        var name = ld().who(inv, blocked.key);
        if (blocked.why === 'busy') {
            ld().waitBusy(r, blocked.key, name + ' busy');
            return;
        }
        if (blocked.why === 'grid not readable') {
            ld().waitBusy(r, blocked.key, name + ': grid not readable');
            return;
        }
        ld().waitBusy(r, blocked.key, name + ' is in the star menu; place him on the island (' + blocked.why + ')');
    }

    // Units the loadout carries into the field.
    function loadoutUnits(lines) {
        var sup = S.core.battles.supplyWave(lines);
        var all = {};
        for (var i = 0; i < sup.length; i++) all = S.core.army.add(all, sup[i].army);
        var units = [];
        for (var u in all) if (has(all, u)) units.push(u);
        units.sort();
        return units;
    }

    // Troops at home per loadout unit, free pool plus generals plus queued.
    // A snapshot already taken (a resume or a reload) is kept: the troops may
    // have moved since. Troops still on the way home from an earlier island
    // are added to it, so ones landing during this map do not hide its
    // losses; ones that landed already are retired first and counted once.
    // Every exit to Supply drops the arrival base, because troops leave home
    // from then on and a fall or rise no longer means a landing.
    function snapshot(r, inv) {
        // Every loadout general stands on the map here, on the grid he leaves
        // from, and no step moves him before Depart: this is the grid Regroup
        // returns him to. It also catches one placed by hand while Deploy
        // waited. Every exit saves through go() or pause(); a waiting exit
        // records again on the next pass.
        rememberGrids(r, inv);
        // Only Account, Population and Retrain read the snapshot, and taking it
        // can hold or pause the run, so a run that retrains nothing skips it.
        if (!retrainOn()) {
            r.transitBase = null;
            st().go(S.RunStep.Supply, 'retrain off');
            return;
        }
        if (r.snapshot) {
            r.transitBase = null;
            st().go(S.RunStep.Supply, 'snapshot kept');
            return;
        }
        var ln = loadoutLines(r);
        if (!ln.ok) {
            st().pause(S.RunPause.WaveFile, ln.message);
            return;
        }
        if (!inv.ok) {
            ld().waitRead(r, 'troops');
            return;
        }
        settleTransit(r, inv);
        var pend = pendingTransit(r);
        var units = loadoutUnits(ln.lines);
        var snap = {};
        for (var i = 0; i < units.length; i++) {
            var q = S.core.production.queued(units[i]);
            if (typeof q !== 'number') {
                ld().waitRead(r, 'production queue of ' + units[i]);
                return;
            }
            snap[units[i]] = (inv.total[units[i]] || 0) + q + (pend[units[i]] || 0);
        }
        r.snapshot = snap;
        r.transitBase = null;
        log('snapshot: ' + S.core.army.text(snap) +
            (S.core.army.total(pend) > 0 ? ' (on the way home: ' + S.core.army.text(pend) + ')' : ''));
        st().go(S.RunStep.Supply, 'troops counted');
    }

    // Supply lines of the loadout (Star lines carry no troops), or null after
    // a pause.
    function loadoutSupply(r) {
        var ln = loadoutLines(r);
        if (!ln.ok) {
            st().pause(S.RunPause.WaveFile, ln.message);
            return null;
        }
        return S.core.battles.supplyWave(ln.lines);
    }

    // What a series stopped for short troops tells the user to change.
    function shortHint() {
        if (!retrainOn()) {
            if (queueRetrain() !== null) {
                return 'set the Retrain option of the queue to On or Follow settings, then start the queue again';
            }
            return 'turn on "Retrain lost troops" in Settings > Adventures, then start the run again';
        }
        var settlers = settlersOnly();
        var resources = resourcesOnly();
        if (settlers && resources) {
            return 'lost troops were not retrained for lack of settlers or resources; add settlers, ' +
                'population buffs or the missing resources, or turn off "Only with enough settlers" and ' +
                '"Only with enough resources", then start the run again';
        }
        if (settlers) {
            return 'lost troops were not retrained for lack of settlers; add settlers or population buffs, ' +
                'or turn off "Only with enough settlers", then start the run again';
        }
        if (resources) {
            return 'lost troops were not retrained for lack of resources; add the missing resources to the ' +
                'home island, or turn off "Only with enough resources", then start the run again';
        }
        return 'the lost troops were not all replaced (barracks, or the population limit); check the barracks ' +
            'and free settlers, then start the run again';
    }

    // Troops still in production, and free troops on the way home from an
    // earlier island, are waited for: at home both fill the free pool by
    // themselves. From the second run on, troops short at home mean the
    // earlier maps' losses were not replaced, which no Resume can fix, so the
    // series stops instead of pausing. The loader calls onShort only on a
    // readable count. Troops the loadout needs but which sit on the wrong
    // loadout general count too: when they, with outside donors, cover the
    // plan, those generals are unloaded like any donor.
    function supplyStep(r, inv) {
        var sup = loadoutSupply(r);
        if (!sup) return;
        var opts = { waitQueued: true, waitMaxMs: PRODUCTION_WAIT_MAX_MS, transit: pendingTransit(r), surplus: true };
        if (st().finishedRuns() >= 1) {
            opts.onShort = function (message) { st().stop(message + '; ' + shortHint()); };
        }
        ld().supply(r, sup, inv, homeSteps(r), opts);
    }

    function loadOrders(r, inv) {
        var sup = loadoutSupply(r);
        if (sup) ld().load(r, sup, inv, homeSteps(r));
    }

    function verifyStep(r, inv) {
        var sup = loadoutSupply(r);
        if (sup) ld().verify(r, sup, inv, homeSteps(r));
    }

    function unloadStep(r, inv) {
        ld().unload(r, inv, homeSteps(r));
    }

    function verifiedIn(round, key) {
        var res = ld().resultOf(round, key);
        return !!res && res.status === S.ActionResult.Verified;
    }

    // Optional, like the horseshoe, and before the map starts: a start buff
    // has to be set on the home island. Each buff of the template's list that
    // is in stock and not already running goes out once per run (sentOnce
    // survives a Resume); one that is missing or refused only logs and the
    // run moves on. An open map of the run's adventure has started already,
    // so nothing is applied then.
    function startBuffs(r) {
        var RS = S.RunStep;
        var round = ld().currentRound(r, RS.StartBuffs);
        if (round && ld().complete(round)) {
            for (var k in round.results) {
                if (!Object.prototype.hasOwnProperty.call(round.results, k)) continue;
                var res = round.results[k];
                if (res.status === S.ActionResult.Verified) {
                    ld().markSeen(r, k);
                    log(k + ' applied');
                } else {
                    log(k + ' not applied: ' + res.reason);
                }
            }
            st().go(RS.StartMap, 'start buffs done');
            return;
        }
        if (typeof S.core.adventures.zoneIdOf(r.adventure) === 'number') {
            st().go(RS.StartMap, 'map open, start buffs not applied');
            return;
        }
        var names = [];
        var list = Object.prototype.toString.call(r.startBuffs) === '[object Array]' ? r.startBuffs : [];
        for (var i = 0; i < list.length; i++) {
            var rec = ld().marked(r, 'start:' + list[i]);
            if (rec && (rec.sentOnce || rec.seen)) continue;
            if (S.core.buffs.isRunning(list[i]) === true) {
                log(S.core.locale.resNamed(list[i]) + ' already running');
                continue;
            }
            names.push(list[i]);
        }
        if (!names.length) {
            st().go(RS.StartMap, 'no start buff to apply');
            return;
        }
        // A round lost before its send leaves no marker and is started again.
        ld().dropOrphan(r);
        round = ld().startRound(r, RS.StartBuffs, []);
        for (var j = 0; j < names.length; j++) {
            var key = 'start:' + names[j];
            var sdef = S.core.buffs.startBuff(names[j]);
            ld().attempt(round, key, ld().wrapSend(r, key, sdef, sdef.label));
        }
    }

    // The map is open once it is listed among the player's adventures; its
    // zone id is then the run's island. An open map of that name is taken as
    // it is, so a map started by hand is not started twice. The list is read
    // through the run state, so every map that left it is dated for the gap.
    // A venture block leg comes back to the map it left open and never
    // starts one: a map not listed is waited for, and once the adventure has
    // stayed gone for the grace the run pauses.
    function startMap(r) {
        var RS = S.RunStep;
        var MAP = st().MAP_MARK;
        var list = st().ownRead();
        if (list === null) {
            ld().waitRead(r, 'adventure list');
            return;
        }
        var e = S.core.adventures.entryOf(list, r.adventure);
        var id = e && typeof e.zoneId === 'number' ? e.zoneId : null;
        if (typeof id === 'number') {
            r.zoneId = id;
            if (ld().marked(r, MAP)) ld().markSeen(r, MAP);
            log('map open: zone ' + id);
            st().go(RS.Depart, 'map open');
            return;
        }
        if (st().inLeg(r)) {
            // Its generals are still on the map, so a start round here could
            // only open a second copy; one read that lacks it proves nothing.
            if (ld().missingLong(r, 'adventure')) {
                st().pause(S.RunPause.JumpFailed, 'adventure no longer open');
                return;
            }
            ld().waitBusy(r, null, 'map not listed');
            return;
        }
        var m = ld().marked(r, MAP);
        var round = ld().currentRound(r, RS.StartMap);
        if ((m && m.seen) || (round && ld().complete(round) && verifiedIn(round, MAP))) {
            // A start the game confirmed but whose map is not listed yet. The
            // wait runs from the send, or from a Resume, never sends again.
            var from = m && typeof m.sentAt === 'number' ? Math.max(m.sentAt, r.since) : r.since;
            if (now() - from > ld().ORDER_WAIT_MS) {
                st().pause(S.RunPause.MapFailed, 'map started but not listed among your adventures');
                return;
            }
            ld().waitSent(r, 'map start');
            return;
        }
        var s = ld().staleMark(r, MAP, 'map start');
        if (s === 'wait') return;
        if (s === 'stale') {
            staleStart(r, ld().marked(r, MAP));
            return;
        }
        var res = round && ld().complete(round) ? ld().resultOf(round, MAP) : null;
        if (res && res.status === S.ActionResult.Refused && res.reason === OTHERS_BUSY) {
            // The attempt found another module busy and sent nothing: the
            // sighting starts the quiet time, then the step waits as above.
            st().dropRound('map start: ' + res.reason);
            seeOthers(r);
            othersWait(r);
            return;
        }
        if (res && res.status === S.ActionResult.Refused && res.reason === S.kernel.foreign.HELD) {
            // autoTSO started running between the step and the send, and the
            // kernel gate refused the start before anything went out. Checked
            // before nothingSent, so it is never taken for a read to wait for
            // (that one pauses after READ_MAX_MS) nor settled as a failure.
            st().dropRound('map start: ' + res.reason);
            othersWait(r);
            return;
        }
        var unsent = res ? nothingSent(res) : null;
        if (unsent) {
            // Nothing went out: no failure, only a read to try again (#62).
            st().dropRound('map start: ' + res.reason);
            mapReadWait(r, unsent);
            return;
        }
        var again = false;
        if (res && res.status === S.ActionResult.Failed && res.reason === S.core.actions.SEND_FAILED &&
                !resentInStep(r, m)) {
            var how = afterSendFailed(r, round);
            if (how === 'wait') return;
            again = how === 'send';
        }
        if (!again) {
            var next = ld().settleRound(r, RS.StartMap, function (f) {
                st().pause(S.RunPause.MapFailed, 'start map failed: ' + f.reason);
            }, 'map start');
            if (next !== 'new') return;
        }
        // Checked again right before the send: a map may have been seen
        // closed since Muster, and the resend after a failed send passes
        // here too.
        if (gapLeft() > 0) {
            noteOnce(r, 'waiting ' + Math.round(S.modules.adventures.mapGapSeconds()) + ' s after the last map');
            return;
        }
        if (othersWait(r)) return;
        var n = S.core.buffs.mapStock(r.adventure);
        if (n === null) {
            mapReadWait(r, 'map stock');
            return;
        }
        var nr = ld().startRound(r, RS.StartMap, []);
        // The stock before the send is kept on the persisted mark, so a start
        // that is never seen can still be told from a lost packet after a
        // Resume or a restart. Saved now, so it is on disk even when the send
        // throws before the mark itself is written.
        var mk = ld().mark(r, MAP);
        mk.stock = n;
        if (again) mk.resentAt = now();
        st().save();
        ld().attempt(nr, MAP, guardOthers(ld().wrapSend(r, MAP, S.core.buffs.map(r.adventure))),
            ld().seenOnVerified(MAP));
    }

    // Whether this step already sent a map start again after a failed send:
    // that happens once per step (a Resume starts the step anew).
    function resentInStep(r, m) {
        return !!m && typeof m.resentAt === 'number' && m.resentAt >= r.since;
    }

    // A map start refused before anything went out (a read failed in its
    // precheck, or its send found no usable star-menu entry): the read to
    // wait for, else null.
    function nothingSent(res) {
        if (res.status !== S.ActionResult.Refused) return null;
        if (res.reason === S.core.actions.NOT_SENT) return 'map star-menu entry';
        return S.core.buffs.mapReadRefusal(res.reason);
    }

    // A read the map start needs failed: waits like any read, but only for
    // READ_MAX_MS from the step's first such wait, then pauses (#62).
    function mapReadWait(r, what) {
        ld().waitRead(r, what);
        ld().hold(r, 'start map: ' + what + ' still not readable after ' +
            Math.round(ld().READ_MAX_MS / 1000) + ' s; check the star menu, then Resume');
    }

    // A send that failed (the host call was made, so the packet may still
    // have gone out) is sent once more, but only when the own adventures read
    // (checked by the caller: no map of that name is listed) and the map stock
    // has not dropped below the read kept on the mark before the send, once
    // the round settled. A dropped stock means the map started: it is marked
    // seen and waits to be listed, never sent again. Returns 'wait', 'send'
    // or 'fail' (pause).
    function afterSendFailed(r, round) {
        var MAP = st().MAP_MARK;
        if (ld().roundSettling(round)) {
            ld().waitSent(r, 'map start');
            return 'wait';
        }
        var n = S.core.buffs.mapStock(r.adventure);
        if (n === null) {
            mapReadWait(r, 'map stock');
            return 'wait';
        }
        var m = ld().marked(r, MAP);
        if (!m || typeof m.stock !== 'number') return 'fail';
        if (n < m.stock) {
            ld().markSeen(r, MAP);
            log('map start send failed but the map stock dropped (' + m.stock + ' -> ' + n +
                '); waiting for the map to be listed');
            return 'wait';
        }
        log('map start send failed and no map started (stock ' + n + '); sending once more');
        return 'send';
    }

    // A map start that was sent, never seen, and is past the time its effect
    // may take. It is never sent again: a second start inside the gap locks
    // the game out. The stock read before the send tells a started map from
    // a lost packet. A dropped stock means the map started: it is marked seen
    // and pauses like a seen start that is not listed, so a Resume waits for
    // the list. An unchanged stock (or a mark from before the stock was kept)
    // pauses until the user looks and decides with Stop and a new start.
    function staleStart(r, m) {
        var MAP = st().MAP_MARK;
        var n = S.core.buffs.mapStock(r.adventure);
        if (n === null) {
            mapReadWait(r, 'map stock');
            return;
        }
        if (m && typeof m.stock === 'number' && n < m.stock) {
            ld().markSeen(r, MAP);
            log('map start not seen but the map stock dropped (' + m.stock + ' -> ' + n +
                '); waiting for the map to be listed');
            st().pause(S.RunPause.MapFailed, 'map started but not listed among your adventures');
            return;
        }
        st().pause(S.RunPause.NotObserved, 'map start sent but not seen and the map stock did not drop; ' +
            'check the star menu, then Stop the run and start it again');
    }

    // Sends every loadout general to the island once. A general counts as
    // departed only when his send was seen, when he leaves while nothing of
    // ours went out, or when he stays gone from home after a send that was
    // asked for. A failed send goes out again, bounded and spaced, once he
    // stands idle at home; the run never moves on while one is owed.
    function depart(r, inv) {
        var RS = S.RunStep;
        if (typeof r.zoneId !== 'number') {
            st().go(RS.StartMap, 'no island zone id');
            return;
        }
        noteFailedSends(r);
        var keys = ld().keysOf(r);
        var toSend = [];
        var busy = null;
        var unsure = null;
        var travelling = [];
        var open = [];
        var i;
        for (i = 0; i < keys.length; i++) {
            var k = keys[i];
            var name = DEPART + k;
            var m = ld().marked(r, name);
            var g = ld().gen(inv, k);
            var who = ld().who(inv, k);
            if (!g) {
                if (m && m.seen) continue;
                if (owed(m)) {
                    if (!ld().missingLong(r, k)) {
                        if (unsure === null) {
                            unsure = { key: k, text: who + ' gone from home; his departure is counted once he stays gone' };
                        }
                        continue;
                    }
                    ld().markSeen(r, name);
                    log(who + ' left home after a send that was not confirmed; counted as departed');
                    continue;
                }
                if (!ld().missingLong(r, k)) return;
                st().pause(S.RunPause.GeneralMissing, who + ' left home without being sent', { general: k });
                return;
            }
            if (ld().leaving(g, k) && unconfirmed(m)) {
                if (travelStill(r, k)) {
                    st().pause(S.RunPause.NotObserved, 'departure of ' + who + ' not confirmed: he reads ' +
                        'travelling but is still listed at home and his travel time stands still; ' +
                        'check the general, then Resume', { general: k });
                    return;
                }
                if (unsure === null) {
                    unsure = { key: k, text: who + ' reads travelling; his departure is counted once he has left home' };
                }
                continue;
            }
            if (ld().leaving(g, k)) {
                if (!m || !m.seen) ld().markSeen(r, name);
                travelling.push({ key: k, spec: specOf(k) });
                continue;
            }
            open.push(name);
            if (g.idle) toSend.push(k);
            else if (busy === null) busy = k;
        }

        if (!toSend.length && busy === null && unsure === null) {
            departed(r, travelling, keys.length);
            return;
        }
        if (busy !== null) ld().waitBusy(r, busy, ld().who(inv, busy) + ' busy and cannot leave yet');
        else if (unsure !== null) ld().waitBusy(r, unsure.key, unsure.text);
        if (!toSend.length) return;

        for (i = 0; i < toSend.length; i++) {
            var s = ld().staleMark(r, DEPART + toSend[i], 'departure of ' + ld().who(inv, toSend[i]), { seen: true });
            if (s === 'wait') return;
            if (s === 'stale') {
                st().pause(S.RunPause.NotObserved, 'departure of ' + ld().who(inv, toSend[i]) +
                    ' sent but not seen; check the general, then Resume', { general: toSend[i] });
                return;
            }
        }
        ld().dropShown(r, RS.Depart, open);
        var next = ld().settleRound(r, RS.Depart, function (f) {
            var key = f.key.indexOf(DEPART) === 0 ? f.key.substring(DEPART.length) : f.key;
            var fm = ld().marked(r, f.key);
            var tries = fm && fm.failSince === r.since && fm.failures > 1 ? ' (' + fm.failures + ' tries)' : '';
            st().pause(S.RunPause.DepartFailed, 'send ' + ld().who(null, key) + ' failed: ' + f.reason + tries,
                { general: key });
        }, 'departure', open);
        if (next !== 'new') return;
        // A general whose send just failed waits a little longer after each
        // failure before he is sent again; the others go out now. He stays
        // in open, so the round he is left out of still counts him as here.
        var ready = [];
        var held = null;
        for (i = 0; i < toSend.length; i++) {
            if (spaced(r, ld().marked(r, DEPART + toSend[i]))) {
                if (held === null) held = toSend[i];
                continue;
            }
            ready.push(toSend[i]);
        }
        if (!ready.length) {
            ld().waitSent(r, 'departure of ' + ld().who(inv, held));
            return;
        }
        var round = ld().startRound(r, RS.Depart, []);
        for (i = 0; i < ready.length; i++) sendOne(r, round, ready[i]);
    }

    function sendOne(r, round, key) {
        var name = DEPART + key;
        var shown = function () { return 'depart ' + ld().who(null, key); };
        ld().attempt(round, name, ld().wrapSend(r, name, S.core.specialists.orders.sendToZone(key, r.zoneId), shown),
            ld().seenOnVerified(name));
    }

    // A send that went out is no evidence that he left. sendToZone's own
    // check may trust a local travel task, because it runs only after a host
    // call that returned; this step may not after one that threw, failed or
    // went unseen, since the client can show a travel task for a call that
    // then failed. Only the persisted mark fields are read, so a reload, a
    // restart and an older run file all decide the same way.
    function unconfirmed(m) {
        return !!m && m.sentOnce === true && m.seen !== true;
    }

    // Whether the run asked for his departure: a send went out, or every try
    // made no host call. Either way, once he stays gone from home it can only
    // be that send or the user's own one during the pause that followed, so
    // he is owed a departure rather than missing.
    function owed(m) {
        return unconfirmed(m) || ld().notSentOnly(m);
    }

    // Whether the travel reading of a general who reads travelling but is
    // still listed at home has stood still for ORDER_WAIT_MS. Only a change of
    // the reading counts, never its value, because the game's remaining time
    // runs short. Memory only: a script reload may lack the map and a restart
    // starts the window again. It is not cleared between runs, which is safe
    // because r.since of a new run or step is later than any old reading.
    function travelStill(r, k) {
        var rs = st().current();
        if (!rs.departTravel) rs.departTravel = {};
        var rem = S.core.specialists.orders.remaining(specOf(k));
        var t = now();
        var rec = has(rs.departTravel, k) ? rs.departTravel[k] : null;
        if (!rec || rec.rem !== rem) {
            rec = { rem: rem, at: t };
            rs.departTravel[k] = rec;
        }
        return t - Math.max(rec.at, r.since) >= ld().ORDER_WAIT_MS;
    }

    // Tries a run allows for a departure whose send failed, read at call time
    // like the loader's bound for sends that made no host call.
    function sendTries() {
        var trips = S.modules.adventures.trips;
        return trips ? trips.NOT_SENT_MAX : 1;
    }

    // Whether a general whose send failed in this step is still inside the
    // spacing before his next try: READ_LAG_MS after the first failure, twice
    // that after the second.
    function spaced(r, m) {
        return !!m && typeof m.failedAt === 'number' && m.failSince === r.since && m.seen !== true &&
            now() - m.failedAt < ld().READ_LAG_MS * m.failures;
    }

    // Counts, once per finished Depart round, every departure whose send
    // failed (the host call was made and threw or reported a failure). Only
    // an exact SEND_FAILED is sent again: a precheck refusal or a 'retry
    // refused:' result is another failure and pauses as before. sentAt is
    // cleared (sentOnce stays), so the stale-mark wait does not hold the
    // resend: from here the step decides from the game, and he is sent again
    // only once he reads idle at home. While every failed general is under
    // sendTries() the round is dropped and the step sends again; the try that
    // reaches it keeps the round, which then pauses. A NOT_SENT key in the
    // same round is dropped with it and misses one of the loader's read
    // counts; the failed key's own bound still ends the retries. failures,
    // failSince and failedAt are not among the mark fields a restart keeps,
    // so a client restart only starts the count again; the credit rules read
    // sentOnce, seen and notSent, which it keeps. A Resume moves r.since and
    // so restarts the count too.
    function noteFailedSends(r) {
        var round = ld().currentRound(r, S.RunStep.Depart);
        if (!round || round.failNoted || !ld().complete(round)) return;
        round.failNoted = true;
        var max = sendTries();
        var noted = 0;
        var other = false;
        var under = true;
        for (var k in round.expected) {
            if (!has(round.expected, k)) continue;
            var res = ld().resultOf(round, k);
            if (!res || res.status === S.ActionResult.Verified) continue;
            if (ld().unreadable(res, round) || res.unseen) continue;
            if (res.status !== S.ActionResult.Failed || res.reason !== S.core.actions.SEND_FAILED ||
                    k.indexOf(DEPART) !== 0) {
                other = true;
                continue;
            }
            var m = ld().mark(r, k);
            if (m.failSince !== r.since) {
                m.failures = 0;
                m.failSince = r.since;
            }
            m.failures++;
            m.failedAt = now();
            m.sentAt = null;
            noted++;
            var who = ld().who(null, k.substring(DEPART.length));
            if (m.failures < max) {
                log('departure of ' + who + ': send failed (try ' + m.failures + ' of ' + max +
                    '); sent again once he stands idle at home');
            } else {
                under = false;
                log('departure of ' + who + ': send failed (try ' + m.failures + ' of ' + max + ')');
            }
        }
        if (!noted) return;
        st().save();
        if (!other && under) st().dropRound('departure send failed');
    }

    // Every general is on its way. The game's remaining time is logged only: it
    // runs short, so the arrival is waited for by what the island shows. An
    // 'arrive' mark left in an older run file is read by nothing.
    function departed(r, travelling, n) {
        var raw = [];
        for (var i = 0; i < travelling.length; i++) {
            raw.push(ld().who(null, travelling[i].key) + '=' + S.core.specialists.orders.remaining(travelling[i].spec));
        }
        if (raw.length) log('remaining travel (raw): ' + raw.join(', '));
        st().go(S.RunStep.Jump, n + ' general(s) departed');
    }

    // ---- After the map ------------------------------------------------------

    // Whether the last run of a template entry hands over at once: the
    // queue's early switch is on and the next entry is another template or
    // a scenario (whose templateId is ''). The same template next needs the
    // same generals, so it gathers and retrains as a series does.
    function earlyHandOver(r) {
        var req = st().current().request;
        var q = req && req.queue;
        if (!q || q.early !== true || req.ended === true || st().isScenario(r)) return false;
        if (st().finishedRuns() + 1 < st().requestedRuns()) return false;
        var at = st().queueNext(req);
        var next = at ? q.entries[at.index] : null;
        return !!next && next.templateId !== r.templateId;
    }

    // A scenario run with a trip left goes back to Produce for it; after its
    // last trip it ends the map like a template run, whose retrain steps its
    // kind skips on the way to Next. A template run gathers into Regroup, a
    // scenario run (no generals to move) straight into Account. An early
    // hand-over skips the gather, the regroup and the retrain; the troops
    // still travelling go with the next entry. A venture block leg came home
    // only for its items: it goes to Produce for the block's trip, its
    // generals still on the map, and nothing of the map end runs.
    function arriveHome(r, inv) {
        if (st().inLeg(r)) {
            var t = st().legTrip(r);
            st().go(S.RunStep.Produce, 'block trip ' + (t ? t.k + '/' + t.n + ' ' : '') + 'next');
            return;
        }
        if (st().isScenario(r) && r.trip < r.trips.length) {
            st().go(S.RunStep.Produce, 'trip ' + (r.trip + 1) + ' next');
            return;
        }
        if (earlyHandOver(r)) {
            log('early hand-over: retrain skipped');
            st().go(S.RunStep.Next, 'early hand-over: retrain skipped');
            return;
        }
        gather(r, inv, st().isScenario(r) ? S.RunStep.Account : S.RunStep.Regroup, 'generals home');
    }

    // Sends every loadout general who stands off his home grid, recorded
    // before departure, one plain move back to it, so the next map starts
    // from the same spots. One move per general and one round per run: a
    // grid held by another own general (two generals on each other's grids
    // included), a general in the star menu or one with no recorded grid is
    // skipped, and a move that fails is only logged. The round is read here
    // and never by settleRound, which pauses on a failure and counts rounds;
    // this step must never pause or block the retrain. The round waits for
    // each general to arrive within the plain move's walk window, then
    // Account follows. The persisted mark, written before any send, is the
    // bound across a reload, a kernel Pause or Resume, which lose the round;
    // every run starts with no marks, so the next run moves again.
    function regroup(r, inv) {
        var RS = S.RunStep;
        var orders = S.core.specialists.orders;
        ld().dropOrphan(r);
        var round = ld().currentRound(r, RS.Regroup);
        if (round) {
            if (ld().roundSettling(round)) return;
            var failed = [];
            for (var fk in round.expected) {
                if (!has(round.expected, fk)) continue;
                var res = ld().resultOf(round, fk);
                if (res && res.status === S.ActionResult.Verified) continue;
                failed.push(ld().who(inv, fk) + ' (' + (res && res.reason ? res.reason : 'no result') + ')');
            }
            if (failed.length) log('back to home grids: not moved: ' + failed.join(', ') + '; not tried again');
            ld().markSeen(r, REGROUP);
            st().go(RS.Account, 'generals sent to their home grids');
            return;
        }
        if (ld().marked(r, REGROUP)) {
            log('back to home grids: already sent this run; not sent again');
            st().go(RS.Account, 'generals sent to their home grids');
            return;
        }
        var keys = ld().keysOf(r);
        if (!keys.length || st().isScenario(r)) {
            st().go(RS.Account, 'no generals');
            return;
        }
        var moves = [];
        var sent = [];
        var skipped = [];
        var inPlace = 0;
        var i;
        for (i = 0; i < keys.length; i++) {
            var k = keys[i];
            // A run started from the island never passed Snapshot and has no
            // departure grid to return to.
            var grid = st().homeGrid(r, k);
            if (grid === null) {
                skipped.push(ld().who(inv, k) + ' (no home grid recorded)');
                continue;
            }
            var g = ld().gen(inv, k);
            if (g && g.grid === grid) {
                inPlace++;
                continue;
            }
            var why = regroupSkip(inv, g, grid);
            if (why !== null) {
                skipped.push(ld().who(inv, k) + ' (' + why + ')');
                continue;
            }
            moves.push({ key: k, grid: grid });
            sent.push(ld().who(inv, k) + ' -> ' + grid);
        }

        var parts = [];
        if (sent.length) parts.push(sent.join(', '));
        if (inPlace) parts.push('in place: ' + inPlace);
        if (skipped.length) parts.push('skipped: ' + skipped.join(', '));
        log('back to home grids: ' + (sent.length || skipped.length ? parts.join('; ') : 'all in place'));

        if (!moves.length) {
            st().go(RS.Account, skipped.length ? 'nothing to move' : 'generals on their home grids');
            return;
        }
        var m = ld().mark(r, REGROUP);
        m.sentAt = ld().now();
        m.sentOnce = true;
        st().save();
        var nr = ld().startRound(r, RS.Regroup, []);
        for (i = 0; i < moves.length; i++) {
            // A plain move is tried once and counts only on arrival.
            ld().attempt(nr, moves[i].key, orders.move(moves[i].key, moves[i].grid, { plain: true }));
        }
    }

    // Why a general (read as g) is not moved to grid, or null when he can
    // be. Only a general on the map is moved: one in the star menu would
    // need a placement, which this step does not do.
    function regroupSkip(inv, g, grid) {
        if (!g) return 'not listed';
        if (!ld().ready(g)) return 'busy';
        if (!ld().onMap(g)) return offMap(g) ? 'in the star menu' : 'grid not readable';
        var holder = ld().holderOf(inv, grid);
        if (holder !== null) return 'grid ' + grid + ' held by ' + ld().who(inv, holder);
        return null;
    }

    // Troops missing against the snapshot, from the game as it is now:
    // { ok, orders: [{ unit, count }], lost: { unit: n }, transit: { unit: n } }.
    // Troops on the way home count as owned, and transit names them. ok is
    // false while any count cannot be read.
    function missing(r, inv) {
        var out = { ok: false, orders: [], lost: {}, transit: {} };
        if (!inv.ok || !r.snapshot) return out;
        var pend = pendingTransit(r);
        out.transit = pend;
        var units = [];
        for (var u in r.snapshot) if (has(r.snapshot, u)) units.push(u);
        units.sort();
        for (var i = 0; i < units.length; i++) {
            var q = S.core.production.queued(units[i]);
            if (typeof q !== 'number') return out;
            var n = r.snapshot[units[i]] - ((inv.total[units[i]] || 0) + q + (pend[units[i]] || 0));
            if (n > 0) {
                out.orders.push({ unit: units[i], count: n });
                out.lost[units[i]] = n;
            }
        }
        out.ok = true;
        return out;
    }

    // The setting is read first, so turning it off skips a snapshot already
    // taken as well.
    function account(r, inv) {
        if (!retrainOn()) {
            log('retrain off; retraining skipped');
            st().go(S.RunStep.Next, 'retrain off');
            return;
        }
        if (!r.snapshot) {
            log('no troop snapshot (run started on an open map); retraining skipped');
            st().go(S.RunStep.Next, 'no snapshot');
            return;
        }
        settleTransit(r, inv);
        var m = missing(r, inv);
        if (!m.ok) {
            ld().waitRead(r, 'troops or production queues');
            return;
        }
        log('lost: ' + (m.orders.length ? S.core.army.text(m.lost) : 'none'));
        if (S.core.army.total(m.transit) > 0) {
            log('on the way home, not counted as lost: ' + S.core.army.text(m.transit));
        }
        st().go(S.RunStep.Population, 'troops counted');
    }

    // Moves on without retraining, for the settlers-only and resources-only
    // settings: the user chose to skip a retrain the free settlers or the
    // home stock cannot pay for.
    function skipRetrain(r, why) {
        ld().dropMark(r, 'population');
        log('retraining skipped: ' + why);
        st().go(S.RunStep.Next, 'retrain skipped');
    }

    // The retrain orders without the unit types the population limit left
    // out of this run (r.retrainSkip): those get no order this run. Without a
    // limit decision the orders are returned as they are.
    function retrainOrders(r, orders) {
        if (!S.kernel.is.array(r.retrainSkip)) return orders;
        var out = [];
        for (var i = 0; i < orders.length; i++) {
            if (r.retrainSkip.indexOf(orders[i].unit) < 0) out.push(orders[i]);
        }
        return out;
    }

    // Whether the population buff of mark pm has had its time: 'wait' while
    // it may still show, 'failed' when its round failed (the failure path of
    // the step decides), 'done' after it. The buff action verifies, or ends
    // "not observed", within its own timeout, and a full rise shows within
    // that window (every observed full buff did), so a rise still short
    // after it is the population limit. With the round gone (a reload, a
    // kernel pause) only the send time is left to count from.
    function popJudged(r, pm) {
        ld().dropOrphan(r);
        var round = ld().currentRound(r, S.RunStep.Population);
        if (round && has(round.expected, 'population')) {
            if (!ld().complete(round)) return 'wait';
            // A real failure is checked before the settle time so it pauses
            // at once and never reads as the limit.
            if (ld().firstFailure(round)) return 'failed';
            return ld().roundSettling(round) ? 'wait' : 'done';
        }
        return now() - pm.sentAt >= S.core.buffs.BUFF_TIMEOUT_MS + ld().READ_LAG_MS ? 'done' : 'wait';
    }

    // Decides the retrain once a population buff raised free population by
    // less than it asked: the game's population limit is reached, so no
    // further buff can help. With the settlers-only setting the retrain is
    // skipped as before. Otherwise whole unit types are taken in plan order
    // while the free settlers cover them, priced together like the
    // production plan does; every other cost is already covered jointly
    // here, so only Population can reject a type. The skipped types are kept
    // on the run (retrainSkip), which go() saves together with the step, so
    // a reload neither sends another buff nor orders a skipped type.
    function populationLimit(r, m, j, pm, free) {
        var ask = typeof pm.count === 'number' ? pm.count : '?';
        var rise = typeof r.popBase === 'number' && typeof free === 'number' ? free - r.popBase : '?';
        var why = 'population limit reached: population buff of ' + ask + ' raised free population by ' + rise;
        if (settlersOnly()) {
            skipRetrain(r, why + '; ' + shortText(j));
            return;
        }
        var taken = [];
        var takenMap = {};
        var skipped = [];
        var skippedMap = {};
        for (var i = 0; i < m.orders.length; i++) {
            var o = m.orders[i];
            var rows = S.core.production.jointShortfalls(taken.concat([o]));
            if (rows === null) {
                // The mark stays until the decision is saved, or the next
                // pass would send a second buff.
                ld().waitRead(r, 'unit costs');
                return;
            }
            if (rows.length) {
                skipped.push(o.unit);
                skippedMap[o.unit] = o.count;
            } else {
                taken.push(o);
                takenMap[o.unit] = o.count;
            }
        }
        if (!taken.length) {
            skipRetrain(r, why + '; free settlers cover no lost unit type: ' + shortText(j));
            return;
        }
        r.retrainSkip = skipped;
        ld().dropMark(r, 'population');
        log(why + '; retraining ' + S.core.army.text(takenMap) +
            (skipped.length ? '; skipped: ' + S.core.army.text(skippedMap) : ''));
        st().go(S.RunStep.Retrain, 'population limit');
    }

    // The rows of a joint shortfall as 'name need/have; ...' for pause and
    // wait texts. Exported so the item shortfalls of a scenario read the same.
    function shortText(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            out.push(list[i].name + ' ' + list[i].need + '/' + (list[i].have === null ? '?' : list[i].have));
        }
        return out.join('; ');
    }

    // The rows of a joint shortfall, split into the free settlers, which a
    // population buff can cover, and every other cost, which it cannot:
    // { pop: row or null, others: [rows] }.
    function splitShort(list) {
        var out = { pop: null, others: [] };
        for (var i = 0; i < list.length; i++) {
            if (list[i].name === S.core.resources.POPULATION) out.pop = list[i];
            else out.others.push(list[i]);
        }
        return out;
    }

    // Whether a retrain order of this run went out and still has its mark.
    // Resume clears only the send time of an order that was not seen, so
    // sentOnce still tells that it can reach the queue late.
    function orderWentOut(r) {
        for (var name in (r.marks || {})) {
            if (has(r.marks, name) && name.indexOf(ORDER) === 0 && r.marks[name] &&
                    r.marks[name].sentOnce === true) return true;
        }
        return false;
    }

    // Tops up free population to what the retrain orders need, with as few
    // buffs as the stock allows. The ask of a buff is saved on its mark
    // (count) together with the free population read before it (popBase).
    // A buff that raised free population by its full ask re-enters the step,
    // which may send the next stack. A rise still short once the buff had
    // its time means the game's population limit is reached: no further buff
    // is sent and nothing waits; with the settlers-only setting the retrain
    // is skipped, otherwise only the unit types the free settlers cover are
    // retrained and the rest is skipped and logged. A failed buff and a stock
    // too small for the shortfall keep their skip or pause, and a shortage of
    // any other cost still pauses before anything is spent or, with the
    // resources-only setting, skips the retrain once every amount was read.
    // Accepted risks:
    // a packet that never reached the game reads exactly like a zero rise,
    // and free population that drops for another reason between popBase and
    // the judgement makes a full buff look short; both are judged as the
    // limit, which spends nothing and only narrows this run's retrain.
    // Retrain comes back here when free settlers no longer cover its orders,
    // so these rules decide every shortage of settlers.
    function population(r, inv) {
        var RS = S.RunStep;
        if (!retrainOn()) {
            st().go(RS.Next, 'retrain off');
            return;
        }
        // An order that went out can still raise the queue late. That rise is
        // not a landing, so troops in transit are not settled against it.
        if (orderWentOut(r)) r.transitBase = null;
        else settleTransit(r, inv);
        var m = missing(r, inv);
        if (!m.ok) {
            ld().waitRead(r, 'troops or production queues');
            return;
        }
        if (!m.orders.length) {
            st().go(RS.Next, 'nothing to retrain');
            return;
        }
        // The population limit was already decided this run: no buff, no
        // second judgement.
        if (S.kernel.is.array(r.retrainSkip)) {
            st().go(RS.Retrain, 'population limit');
            return;
        }
        var j = S.core.production.jointShortfalls(m.orders);
        if (j === null) {
            ld().waitRead(r, 'unit costs');
            return;
        }
        var split = splitShort(j);
        var popLine = split.pop;
        var others = split.others;
        if (popLine && popLine.have === null) {
            ld().waitRead(r, 'free population');
            return;
        }
        // Any other shortage stops the series before anything is spent: the
        // orders are paid from one stock, so a partial retrain helps nobody.
        // With "only with enough resources" the retrain is skipped instead,
        // after every amount was read: an unread amount is never judged short.
        if (others.length) {
            if (resourcesOnly()) {
                for (var k = 0; k < others.length; k++) {
                    if (others[k].have === null) {
                        ld().waitRead(r, 'resources');
                        return;
                    }
                }
                skipRetrain(r, 'not enough resources: ' + shortText(others));
                return;
            }
            st().pause(S.RunPause.RetrainShort, 'cannot retrain: ' + shortText(j));
            return;
        }
        var popShort = popLine ? popLine.need - popLine.have : 0;
        if (popShort <= 0) {
            ld().dropMark(r, 'population');
            st().go(RS.Retrain, 'population covers the orders');
            return;
        }

        var pm = ld().marked(r, 'population');
        // Only a buff that went out is judged: Resume clears sentAt on a mark
        // that was not seen and keeps its count, and such a mark must send
        // again instead of reading as the limit.
        if (pm && typeof pm.sentAt === 'number') {
            var free = S.core.resources.freePopulation();
            if (typeof free !== 'number') {
                ld().waitRead(r, 'free population');
                return;
            }
            if (typeof r.popBase === 'number' && typeof pm.count === 'number' && free - r.popBase >= pm.count) {
                ld().dropMark(r, 'population');
                st().go(RS.Population, 'topped up ' + (free - r.popBase));
                return;
            }
            // An unknown ask or popBase (a mark from an older bundle) is
            // judged as the limit too: the covered types are read from the
            // current free population, so nothing is spent twice.
            var judged = popJudged(r, pm);
            if (judged === 'wait') {
                ld().waitSent(r, 'population buff');
                return;
            }
            if (judged === 'done') {
                populationLimit(r, m, j, pm, free);
                return;
            }
            // 'failed': the stock check and settleRound below decide.
        }

        var stock = S.core.buffs.populationStock();
        if (stock === null) {
            ld().waitRead(r, 'population buff stock');
            return;
        }
        if (popShort > stock.total) {
            if (settlersOnly()) {
                skipRetrain(r, 'not enough settlers: ' + shortText(j) +
                    ' (population buffs in stock: ' + stock.total + ')');
                return;
            }
            st().pause(S.RunPause.RetrainShort, 'cannot retrain: ' + shortText(j) +
                ' (population buffs in stock: ' + stock.total + ')');
            return;
        }
        var next = ld().settleRound(r, RS.Population, function (f) {
            if (settlersOnly()) {
                skipRetrain(r, 'population buff failed: ' + f.reason);
                return;
            }
            st().pause(S.RunPause.RetrainFailed, 'population buff failed: ' + f.reason);
        }, 'population buff');
        if (next !== 'new') return;
        var base = S.core.resources.freePopulation();
        if (typeof base !== 'number') {
            ld().waitRead(r, 'free population');
            return;
        }
        r.popBase = base;
        var amount = Math.min(popShort, stock.largest);
        var round = ld().startRound(r, RS.Population, []);
        // wrapSend saves the run before the send, so popBase and the ask
        // (the mark's count) are persisted together with the mark.
        ld().mark(r, 'population').count = amount;
        ld().attempt(round, 'population', ld().wrapSend(r, 'population', S.core.buffs.population(amount)),
            ld().seenOnVerified('population'));
    }

    // Orders every missing unit in its own queue (barracks or elite
    // barracks). An order whose units reached the queue drops out of the
    // recomputed plan, and its mark with it. A verified order keeps its mark
    // until then, so a queue that lags gets no second order. Types the
    // population limit left out are not ordered. When free settlers do not
    // cover a new round of orders, the run goes back to Population, which tops
    // them up, skips the retrain or pauses by its own rules.
    function retrain(r, inv) {
        var RS = S.RunStep;
        if (!retrainOn()) {
            st().go(RS.Next, 'retrain off');
            return;
        }
        // Orders raise the queue from here on, so a rise of the home count no
        // longer means troops landed.
        r.transitBase = null;
        var m = missing(r, inv);
        if (!m.ok) {
            ld().waitRead(r, 'troops or production queues');
            return;
        }
        // The types the population limit left out are never ordered.
        var orders = retrainOrders(r, m.orders);
        var want = {};
        var i;
        for (i = 0; i < orders.length; i++) want[orders[i].unit] = orders[i].count;
        var names = [];
        for (var name in (r.marks || {})) {
            if (has(r.marks, name) && name.indexOf(ORDER) === 0 && !has(want, name.substring(ORDER.length))) {
                names.push(name);
            }
        }
        for (i = 0; i < names.length; i++) ld().dropMark(r, names[i]);
        if (!orders.length) {
            st().go(RS.Next, 'retrain ordered');
            return;
        }
        var open = [];
        for (i = 0; i < orders.length; i++) {
            var u = orders[i].unit;
            open.push(ORDER + u);
            var s = ld().staleMark(r, ORDER + u, 'order of ' + u, { seen: true });
            if (s === 'wait') return;
            if (s === 'stale') {
                st().pause(S.RunPause.NotObserved, 'order of ' + u +
                    ' sent but not seen in the queue; check the barracks, then Resume');
                return;
            }
        }
        var next = ld().settleRound(r, RS.Retrain, function (f) {
            var unit = f.key.indexOf(ORDER) === 0 ? f.key.substring(ORDER.length) : f.key;
            st().pause(S.RunPause.RetrainFailed, 'order ' + unit + ' failed: ' + f.reason);
        }, 'retrain', open);
        if (next !== 'new') return;
        // Checked only here because no order is in flight at this point, so
        // the step can change without losing one. Not after a population
        // limit decision: no buff can help then, and Population would return
        // at once. It cannot loop, because Population prices the same orders
        // with the same check and returns only when the settlers cover them.
        if (!S.kernel.is.array(r.retrainSkip)) {
            var j = S.core.production.jointShortfalls(orders);
            if (j === null) {
                ld().waitRead(r, 'unit costs');
                return;
            }
            var pop = splitShort(j).pop;
            if (pop && pop.have === null) {
                ld().waitRead(r, 'free population');
                return;
            }
            if (pop) {
                st().go(RS.Population, 'not enough settlers: ' + shortText([pop]));
                return;
            }
        }
        log('retrain: ' + S.core.army.text(want));
        var round = ld().startRound(r, RS.Retrain, []);
        for (i = 0; i < orders.length; i++) orderOne(r, round, orders[i]);
    }

    function orderOne(r, round, o) {
        var name = ORDER + o.unit;
        ld().attempt(round, name, ld().wrapSend(r, name, S.core.production.order(o.unit, o.count)),
            ld().seenOnVerified(name));
    }

    // The read a null run().available() waited on: the star menu, or else
    // the own adventures; a failed read is never taken for "no map".
    function unreadMaps(pass) {
        return pass.maps === null ? 'star menu' : 'own adventures';
    }

    // Counts the run and starts the next one at Muster, or ends the series.
    // The counter is saved together with the new run (begin) or the done
    // state, so a reload in between repeats this step instead of counting a
    // run twice. Troops still on the way home go with the new run, together
    // with their home count now, so the new run's Snapshot can tell troops
    // that land in between from ones still travelling. That count is waited
    // for, since without it a landing before Snapshot would be counted twice.
    //
    // In a queue, an entry that has run its count hands over to the next
    // entry (the next pass when the queue loops), past the entries a Skip
    // entry here stepped over. With No map left set to skip, an entry whose
    // map is used up drops its remaining runs and following entries with no
    // map are stepped over; a star menu or own adventures list that cannot
    // be read is waited for, and a looping queue with no map for any entry
    // pauses instead of spinning. The next entry's first run is built before anything is
    // counted: a list it needs that cannot be read now is waited for, and an
    // entry that cannot run pauses here, so Resume repeats this step, Skip
    // entry steps over it, and the finished run is counted once.
    function nextRun(r, inv) {
        var req = st().current().request;
        var q = req && req.queue ? req.queue : null;
        var finished = st().finishedRuns() + 1;
        var total = st().requestedRuns();
        var seriesEnd = !req || finished >= total;
        var skipMaps = !!q && !!queues() && q.noMap === queues().NO_MAP.Skip;
        // One star-menu read for every map count of this pass.
        var pass = {};
        var notes = [];
        var mapSkipped = [];
        var stepped = 0;
        var n;
        if (skipMaps && !seriesEnd) {
            n = run().available(req.adventure, pass);
            if (n === null) {
                ld().waitRead(r, unreadMaps(pass));
                return;
            }
            if (n === 0) {
                seriesEnd = true;
                notes.push('no map left for ' + req.label + ': ' + (total - finished) + ' run(s) dropped');
                mapSkipped.push(req.label);
            }
        }
        var target = (q && seriesEnd) ? st().queueTarget(req) : { at: null, stepped: 0 };
        var at = target.at;
        stepped += target.stepped;
        if (at && skipMaps) {
            // Every entry looked at once with no map: a loop would only come
            // round to them again.
            var empty = 0;
            while (at) {
                var entry = q.entries[at.index];
                n = run().available(entry.adventure, pass);
                if (n === null) {
                    ld().waitRead(r, unreadMaps(pass));
                    return;
                }
                if (n > 0) break;
                notes.push('no map left for ' + entry.label + ': ' + entry.count + ' run(s) dropped');
                mapSkipped.push(entry.label);
                stepped++;
                empty++;
                at = st().queueAt(req, at);
                if (at && empty >= q.entries.length) {
                    q.tried = null;
                    st().pause(S.RunPause.QueueEntry, 'no map for any queue entry');
                    return;
                }
            }
        }
        var over = !req || (seriesEnd && !at);
        var carried = over ? [] : st().transit(r).entries;
        var base = null;
        if (carried.length) {
            // Before the counter changes, so the wait repeats this step only.
            base = ownedOf(inv, pendingTransit(r));
            if (!base) {
                ld().waitRead(r, 'troops or production queues');
                return;
            }
        }
        var e = null;
        if (at) {
            var next = q.entries[at.index];
            e = run().entryRun(next);
            if (e.retry) {
                ld().waitRead(r, e.message);
                return;
            }
            if (!e.ok) {
                // Skip entry steps past this entry, which may lie beyond
                // the one queue.skip reaches when no-map entries came first.
                q.tried = { index: at.index, pass: at.pass };
                st().pause(S.RunPause.QueueEntry, next.label + ': ' + e.message);
                return;
            }
        }
        if (req) req.finished = finished;
        S.kernel.log(CATEGORY, 'run ' + finished + '/' + total + ' done: ' + r.label);
        for (var k = 0; k < notes.length; k++) S.kernel.log(CATEGORY, notes[k]);
        if (stepped > 0) S.kernel.log(CATEGORY, 'queue ' + q.label + ': ' + stepped + ' entry(ies) skipped');
        if (mapSkipped.length) S.kernel.ui.notify('Skipped ' + mapSkipped.join(', ') + ': no map left in the star menu.');
        if (over) {
            if (q) q.skip = 0;
            st().done();
            return;
        }
        if (at) {
            st().enterEntry(req, at);
            var first = e.run;
            // A new id, so nothing of the finished run is taken for this one.
            // Nothing else of it is copied: the entry may be of another kind.
            first.id = Math.max(now(), r.id + 1);
            first.transit = carried;
            first.transitBase = base;
            st().begin(req, first);
            S.kernel.log(CATEGORY, 'queue ' + q.label + ': entry ' + (at.index + 1) + '/' + q.entries.length +
                ' begins: ' + req.label + (q.loop === true ? ', pass ' + (at.pass + 1) : ''));
            return;
        }
        st().begin(req, st().newRun({
            // A new id, so nothing of the finished run is taken for this one.
            id:          Math.max(now(), r.id + 1),
            templateId:  r.templateId,
            scenarioId:  r.scenarioId,
            label:       r.label,
            adventure:   r.adventure,
            zoneId:      null,
            paths:       r.paths,
            loadoutPath: r.loadoutPath,
            // newRun copies the entries: the home grids carry over and the
            // runs share nothing.
            generals:    r.generals,
            waveIndex:   0,
            step:        S.RunStep.Muster,
            speedBuff:   r.speedBuff,
            startBuffs:  r.startBuffs,
            // A series keeps the start's switch, so a template edit mid-series
            // does not change the remaining runs.
            starAll:     r.starAll,
            starCarriers: r.starCarriers,
            transit:     carried,
            transitBase: base,
            // Every map of a scenario series starts again at its first trip.
            trips:       r.trips,
            trip:        0,
            // A template series keeps its venture blocks; each map begins
            // outside any leg.
            blocks:      r.blocks
        }));
        S.kernel.log(CATEGORY, 'run ' + (finished + 1) + '/' + total + ' begins: ' + r.label);
    }

    // Produce belongs to the scenario steps, which load after this file, so
    // it is looked up on each call.
    function produce(r, inv) {
        S.modules.adventures.trips.produce(r, inv);
    }

    // Built at call time: state.js fills S.RunStep and loads after this file
    // in name order.
    function stepFn(step) {
        var RS = S.RunStep;
        if (step === RS.Muster)     return muster;
        if (step === RS.Produce)    return produce;
        if (step === RS.Validate)   return validate;
        if (step === RS.Deploy)     return deploy;
        if (step === RS.Snapshot)   return snapshot;
        if (step === RS.Supply)     return supplyStep;
        if (step === RS.Unload)     return unloadStep;
        if (step === RS.Load)       return loadOrders;
        if (step === RS.Verify)     return verifyStep;
        if (step === RS.StartBuffs) return startBuffs;
        if (step === RS.StartMap)   return startMap;
        if (step === RS.Depart)     return depart;
        if (step === RS.ArriveHome) return arriveHome;
        if (step === RS.Regroup)    return regroup;
        if (step === RS.Account)    return account;
        if (step === RS.Population) return population;
        if (step === RS.Retrain)    return retrain;
        if (step === RS.Next)       return nextRun;
        return null;
    }

    // One home step of the running run. Holds (no send, no pause) while
    // another zone is viewed or the specialist list lost entries or cannot
    // be read, because the steps read a general absent from the list as a
    // fact. A throw leaves the step as it is for the next call.
    function plan() {
        var r = st().run();
        if (!r || r.status !== S.RunStatus.Running) return;
        if (st().partOf(r.step) !== 'home') return;
        if (S.core.zone.isHome() !== true) return;
        var step = r.step;
        try {
            var fn = stepFn(step);
            if (!fn) return;
            var inv = S.core.army.inventory();
            if (ld().listHold(r, inv)) return;
            fn(r, inv);
        } catch (e) {
            S.kernel.error(CATEGORY, st().label() + ': step ' + st().stepName(step) + ' threw:', e);
        }
    }

    S.modules.adventures.home = {
        OTHERS_QUIET_MS:        OTHERS_QUIET_MS,
        SEND_QUIET_MS:          SEND_QUIET_MS,
        BUILD_SETTLE_MS:        BUILD_SETTLE_MS,
        PRODUCTION_WAIT_MAX_MS: PRODUCTION_WAIT_MAX_MS,
        DEPLOY_RETRY_MS:        DEPLOY_RETRY_MS,
        shortText:              shortText,
        plan:                   plan
    };

}(Steward));
