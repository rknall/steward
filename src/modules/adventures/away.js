/*
 * Away steps of an adventure run: from leaving home to coming back.
 *
 * Jump -> Arrive -> Pickups -> StarAll -> Horseshoe hand the run to the
 * wave executor at Gate of wave 1; after the last wave the executor hands it
 * back at PackStar -> Pack -> Clear -> LastQuest -> Close -> JumpHome, and
 * the home steps take over at ArriveHome. Closing the map returns the generals
 * home by itself, so no step sends them; ArriveHome waits until each is listed
 * home and idle. StarAll is a template switch (default on) that sends every
 * general, or only the carriers while the others unload on the map, to the
 * star; it runs on the shared step driver, loader.runStep, like the template
 * steps between the waves. A general a Send home step sent off the map is left out of the
 * island steps (Arrive, StarAll, PackStar, Pack, Clear) through
 * loader.fieldKeys; ArriveHome still waits for him. A holder of free
 * troops is placed on a map grid before its raise, because the client has no
 * garrison for a general at the star; Clear goes back to PackStar while free
 * troops are left to pack. plan() does one step per call. The scheduler only calls it while no adventures queue entry is
 * pending, so every step observes the game first and never relies on a
 * callback having fired.
 *
 * A scenario run has no generals, so its run kind skips Depart, Arrive,
 * Pickups, StarAll, the waves, PackStar and Pack. It passes Jump ->
 * Apply -> Trip and then joins the template chain: at JumpHome while trips
 * are left, at Clear after its last trip. Apply and Trip live with the other
 * scenario steps; Jump and Close still hand over to their table successors,
 * and the skip picks the scenario step.
 *
 * Every acting step checks, in this order: the observed exit (the effect
 * is in the game, so the step moves on); a sent but unseen marker (wait
 * for its effect, then pause, never send it again on its own); the last
 * action round (a failure pauses, a last round without the effect waits
 * for it, then pauses); and only then a new round. Each order that must not
 * go out twice (claiming the last quest, closing the adventure, the
 * horseshoe) goes through a persisted marker written before the packet.
 *
 * A zone change has no event, so a jump polls for the zone to load, with no
 * limit: it visits once more after JUMP_MS and then every JUMP_RETRY_MS. Only
 * an adventure that left the own list ends the jump in a pause. The stuck-step
 * zone trip reuses the same jump (toHome, toIsland) and brings its own
 * on-loaded callback.
 *
 * The last quest is the reward of the map, so the run never treats it as
 * claimed without proof: a verified claim, the adventure gone from the own
 * list, or, after a claim went out, a readable quest list that has lacked
 * the quest for the whole grace. The adventure is closed only after such a
 * claim, and only when its name still points at the run's zone.
 *
 * Map objects are picked up by the collect module, never here; the run only
 * waits for them. Pickups gives collect a short watched time after arrival
 * and never pauses. Clear holds while quest objects are left, because an
 * open quest may need them before the last quest can finish; it pauses only
 * after CLEAR_PICKUP_MAX_MS with no battle and no object picked up.
 *
 * Bundle slot: module file; top level only assigns
 * S.modules.adventures.away; state, loader and every core are read at call
 * time.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    // Starting values, to be tuned in game.
    var JUMP_MS             = 60000;    // a visited zone that has not loaded is visited once more
    var JUMP_RETRY_MS       = 300000;   // a further visit restarts a slow load, so later visits stay far apart
    var CLEAR_MAX_MS        = 300000;   // quiet time the last quest gets
    var PLACE_QUIET_MS      = 300000;   // quiet time a holder gets to find a free field
    var PICKUPS_MAX_MS      = 120000;   // watched time collect gets to pick up after arrival
    var CLEAR_PICKUP_MAX_MS = 900000;   // time with no battle and no pick-up quest objects may stay
    var TRANSIT_MS          = 4500000;  // free troops left on the island travel home by themselves (about an hour) and count as owned this long, unless seen landing first

    var CATEGORY = 'adventures';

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

    function log(text) {
        S.kernel.log(CATEGORY, st().label() + ': ' + text);
    }

    function warn(text) {
        S.kernel.warn(CATEGORY, st().label() + ': ' + text);
    }

    // Whether the own adventure list (read, not null) no longer holds the
    // run's zone.
    function goneFrom(own, zoneId) {
        for (var i = 0; i < own.length; i++) {
            if (own[i] && own[i].zoneId === zoneId) return false;
        }
        return true;
    }

    function wt() {
        return S.modules.adventures.watcher;
    }

    function lastQuestOf(list) {
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].last) return list[i];
        }
        return null;
    }

    // The progress of a quiet clock against its limit, for a wait's text.
    function quietText(q, limit) {
        return S.kernel.text.minutes(q.ms, { round: 'floor' }) + ' of ' + S.kernel.text.minText(limit) + ' quiet';
    }

    // ---- Jumps --------------------------------------------------------------

    // A visit the client refuses only warns: the zone may still load, and the
    // next visit comes in its own time.
    function visit(zoneId) {
        if (!S.core.zone.visit(zoneId)) warn('cannot visit zone ' + zoneId);
    }

    // Visits targetId until loaded() holds, with no limit, then marks the jump
    // seen and calls onLoaded. The marker's sentAt is the time of the last
    // visit; sentOnce means "visited again" and is written only by the retry,
    // so a resumed jump (sentAt cleared, sentOnce kept) visits at once and
    // then keeps the long interval. A seen marker belongs to a finished jump
    // under the same name: its old sentAt and sentOnce would hold back or
    // miscount the visits of this one, so it is dropped. An unseen marker is
    // this jump, also after a restart.
    function jump(r, targetId, loaded, name, onLoaded) {
        if (loaded()) {
            ld().markSeen(r, name);
            onLoaded();
            return;
        }
        if (typeof targetId !== 'number') {
            ld().waitRead(r, 'target zone id');
            return;
        }
        var rec = ld().marked(r, name);
        if (rec && rec.seen) {
            ld().dropMark(r, name);
            rec = null;
        }
        if (!rec || typeof rec.sentAt !== 'number') {
            rec = ld().mark(r, name);
            rec.sentAt = now();
            st().save();
            log('visiting zone ' + targetId);
            visit(targetId);
        } else {
            var interval = rec.sentOnce ? JUMP_RETRY_MS : JUMP_MS;
            if (now() - rec.sentAt > interval) {
                rec.sentOnce = true;
                rec.sentAt = now();
                st().save();
                log('zone ' + targetId + ' not loaded after ' + Math.round(interval / 1000) + ' s, visiting again');
                visit(targetId);
            }
        }
        ld().waitBusy(r, null, 'zone ' + targetId + ' not loaded');
    }

    // Whether the run's adventure island is viewed, loaded and listing its
    // generals.
    function islandLoaded(r) {
        return typeof r.zoneId === 'number' && S.core.zone.id() === r.zoneId &&
            S.core.zone.isAdventure() && S.core.specialists.listReadable();
    }

    // Whether the home zone is viewed, loaded and listing its generals. The
    // home check already compares the viewed zone with the home zone and the
    // signed-in player with the home player.
    function homeLoaded() {
        return S.core.zone.isHome() && S.core.specialists.listReadable();
    }

    // Visiting a zone that no longer exists never ends, so an adventure gone
    // from the own list pauses. One read that lacks it proves nothing during
    // a zone load, so it has to stay gone for the grace.
    function toIsland(r, name, onLoaded) {
        if (typeof r.zoneId === 'number' && !islandLoaded(r)) {
            var own = st().ownRead();
            if (own && goneFrom(own, r.zoneId) && ld().missingLong(r, 'adventure')) {
                st().pause(S.RunPause.JumpFailed, 'adventure no longer open');
                return;
            }
        }
        jump(r, r.zoneId, function () { return islandLoaded(r); }, name, onLoaded);
    }

    function toHome(r, name, onLoaded) {
        jump(r, S.core.zone.homeId(), homeLoaded, name, onLoaded);
    }

    function jumpStep(r) {
        toIsland(r, 'visit', function () { st().go(S.RunStep.Arrive, 'adventure loaded'); });
    }

    function jumpHome(r) {
        toHome(r, 'visitHome', function () { st().go(S.RunStep.ArriveHome, 'home loaded'); });
    }

    // ---- Arrival ------------------------------------------------------------

    // Waits per general, not by count: every loadout key must be listed here
    // and idle. There is no deadline: the game's remaining time runs short, so
    // no limit can be built on it, and a general not listed yet is on his way
    // or has to be looked at by the user, who sees the named wait.
    function arrive(r, inv) {
        var keys = ld().fieldKeys(r);
        var missing = null;
        var busy = null;
        for (var i = 0; i < keys.length; i++) {
            var g = ld().gen(inv, keys[i]);
            if (!g) { if (missing === null) missing = keys[i]; }
            else if (!ld().ready(g)) { if (busy === null) busy = keys[i]; }
        }
        if (missing === null && busy === null && inv.ok) {
            st().go(S.RunStep.Pickups, 'every general arrived');
            return;
        }
        if (missing !== null) {
            ld().waitBusy(r, missing, ld().who(inv, missing) + ' not here yet');
            return;
        }
        if (busy !== null) {
            ld().waitBusy(r, busy, ld().who(inv, busy) + ' busy');
            return;
        }
        ld().waitRead(r, 'armies');
    }

    // ---- Pickups ------------------------------------------------------------

    // Gives collect a short watched time to pick up what lies on the island
    // before the generals leave for the star. It never pauses: a pick-up is
    // no reason to stop a run, and Clear holds for the quest objects that
    // matter. When collect does not pick up on adventures there is nothing to
    // wait for.
    function pickups(r) {
        var w = wt();
        var pats = w.patterns();
        if (pats === null) {
            st().go(S.RunStep.StarAll, 'collect does not pick up on adventures');
            return;
        }
        var q = ld().quietClock(r, true, 'pickupClock');
        S.core.buildings.invalidate();
        var list = S.core.pickups.targets({ patterns: pats, quests: true });
        if (list === null) {
            if (q.ms >= PICKUPS_MAX_MS) {
                log('map objects unreadable, going on');
                st().go(S.RunStep.StarAll, 'map objects unreadable');
                return;
            }
            ld().waitRead(r, 'map objects');
            return;
        }
        if (!list.length) {
            st().go(S.RunStep.StarAll, 'nothing to pick up');
            return;
        }
        if (q.ms >= PICKUPS_MAX_MS) {
            log('pickups left: ' + w.pickupText(list));
            st().go(S.RunStep.StarAll, 'pickups left to collect');
            return;
        }
        ld().waitBusy(r, null, 'picking up ' + w.pickupText(list) + ', ' + quietText(q, PICKUPS_MAX_MS));
    }

    // ---- Star ---------------------------------------------------------------

    // At the star with a readable, empty army; the same end state the star
    // order checks.
    function atStar(g) {
        return typeof g.grid === 'number' && g.grid <= 0 && ld().emptyArmy(g);
    }

    // The step contract of StarAll for the shared step driver. Built per call
    // because loader is read at call time. A general that left the list
    // counts as starred only on a positive read of the list and every army
    // (absentDone); a busy general is still sent (sendBusy), as the star
    // order takes him from anywhere on the map. A refusal or failure pauses
    // StarFailed with the general's key in the text.
    function starDef() {
        return ld().orderEach({
            keys: function (r) { return ld().fieldKeys(r); },
            isDone: atStar,
            absentDone: true,
            sendBusy: true,
            def: function (key) { return S.core.specialists.orders.star(key); },
            fail: {
                reason: S.RunPause.StarFailed,
                what: 'star',
                text: function (f, key) { return 'star ' + ld().who(null, key) + ' failed: ' + f.reason; }
            },
            next: function () { st().go(S.RunStep.Horseshoe, 'every general at the star'); }
        });
    }

    // The carriers mode of StarAll: a carrier goes to the star, which empties
    // him from anywhere on the map, so a busy one is still sent. Every other
    // general unloads where he arrived and stays on the map, so wave 1 moves
    // him straight to his grid; he is done once his army reads empty,
    // wherever he stands, which also covers one a Resume finds at the star.
    // A busy fighter waits, as the unload order refuses him. A general whose
    // class is not read yet could be either, so the whole pass waits on that
    // read before anyone is sent, rather than guess his order; at the star
    // empty he is done either way. A refusal or failure pauses StarFailed for
    // a carrier and UnloadFailed for any other general.
    function carrierDef() {
        function isDone(g) {
            return isCarrier(g) || g.cls === null ? atStar(g) : ld().emptyArmy(g);
        }
        return ld().orderEach({
            keys: function (r) { return ld().fieldKeys(r); },
            isDone: isDone,
            absentDone: true,
            sendBusy: function (g) { return isCarrier(g); },
            need: function (r, item, inv) {
                var keys = ld().fieldKeys(r);
                for (var i = 0; i < keys.length; i++) {
                    var g = ld().gen(inv, keys[i]);
                    if (g && g.cls === null && !isDone(g)) return { read: 'class of ' + ld().who(inv, keys[i]) };
                }
                return null;
            },
            def: function (key, r, item, inv) {
                return isCarrier(ld().gen(inv, key)) ? S.core.specialists.orders.star(key) : S.core.army.unload(key);
            },
            fail: {
                reason: function (key, inv) {
                    var g = ld().gen(inv, key);
                    return !g || isCarrier(g) ? S.RunPause.StarFailed : S.RunPause.UnloadFailed;
                },
                what: 'star or unload',
                text: function (f, key, inv) {
                    var g = ld().gen(inv, key);
                    return (!g || isCarrier(g) ? 'star ' : 'unload ') + ld().who(null, key) + ' failed: ' + f.reason;
                }
            },
            next: function () { st().go(S.RunStep.Horseshoe, 'carriers at the star, the others unloaded'); }
        });
    }

    // Three modes. By default every general goes to the star empty before
    // the waves, so each wave loads it from a known state. With starCarriers
    // only the carriers go there and the others unload on the map, which
    // spares wave 1 the trip back from the star. The template can also switch
    // the step off; the generals then walk from wherever they arrived to
    // their wave grids.
    function starAll(r, inv) {
        if (r.starAll === false) {
            st().go(S.RunStep.Horseshoe, 'send all to the star not used');
            return;
        }
        ld().runStep(r, S.RunStep.StarAll, r.starCarriers === true ? carrierDef() : starDef(), null, inv);
    }

    // ---- Horseshoe ----------------------------------------------------------

    // The wave the run reaches next: template steps share the list with the
    // battle files, so the number counts the files before waveIndex, plus
    // the first file at or after it. A list of files only gives
    // waveIndex + 1.
    function firstWaveFrom(r) {
        var sp = S.modules.adventures.steps;
        if (sp && typeof sp.waveNumber === 'function' && r.paths && r.waveIndex > 0) {
            return sp.waveNumber(r.paths, r.waveIndex - 1) + 1;
        }
        return r.waveIndex > 0 ? r.waveIndex + 1 : 1;
    }

    // Optional: a missing horseshoe or a refused one only warns, and a run
    // without one logs that and moves on. It is sent at most once per run; a
    // marker that went out (sentOnce survives a Resume) or was seen moves on
    // without a second send.
    function horseshoe(r) {
        var gate = 'to wave ' + firstWaveFrom(r);
        var round = ld().currentRound(r, S.RunStep.Horseshoe);
        if (round && ld().complete(round)) {
            var res = ld().resultOf(round, 'speed');
            if (res && res.status === S.ActionResult.Verified) {
                ld().markSeen(r, 'speed');
                log('horseshoe applied');
            } else {
                warn('horseshoe not applied: ' + (res ? res.reason : 'no result'));
            }
            st().go(S.WaveStep.Gate, gate);
            return;
        }
        var rec = ld().marked(r, 'speed');
        if (rec && (rec.sentOnce || rec.seen)) {
            log('horseshoe already sent (' + (rec.seen ? 'seen' : 'not seen') + ')');
            st().go(S.WaveStep.Gate, gate);
            return;
        }
        var name = S.modules.adventures.templates.resolveSpeedBuff({ speedBuff: r.speedBuff },
            S.core.buffs.speedBuffs());
        if (name === null) {
            if (r.speedBuff === S.SpeedBuffChoice.None) log('horseshoe not used');
            else warn('no horseshoe in stock');
            st().go(S.WaveStep.Gate, gate);
            return;
        }
        // A round lost before its send leaves no marker and is started again.
        ld().dropOrphan(r);
        round = ld().startRound(r, S.RunStep.Horseshoe, []);
        ld().attempt(round, 'speed', ld().wrapSend(r, 'speed', S.core.buffs.speed(name)));
    }

    // ---- End of map ---------------------------------------------------------

    function standingText(r) {
        S.core.buildings.invalidate();
        var camps = ld().campsOf(r);
        var standing = [];
        for (var i = 0; i < camps.length; i++) {
            var b = S.core.buildings.byGrid(camps[i].grid);
            if (b && S.core.buildings.isEnemy(b)) standing.push(camps[i].text);
        }
        return standing.length ? standing.join(', ') : '';
    }

    function isCarrier(g) {
        return !!g && (g.cls === S.SpecialistType.Carrier || g.cls === S.SpecialistType.AdmiralCarrier);
    }

    // The one pack plan of PackStar, Pack and Clear: carriers first, then the
    // idle loadout generals, each holding one troop class within its
    // capacity. Sharing it keeps the three steps from disagreeing on what is
    // left to pack, so the Pack -> Clear -> PackStar cycle ends.
    // fieldHolders is the one split of the field holders; Clear also uses it
    // for the busy and the recovering generals, so it reads them only once.
    function packPlan(r, inv) {
        return planOf(fieldHolders(r, inv), inv);
    }

    // The loadout's field holders of this read, in key order: carriers in any
    // state, ready generals, busy generals and the keys of recovering ones.
    function fieldHolders(r, inv) {
        var keys = ld().fieldKeys(r);
        var out = { carriers: [], ready: [], busy: [], resting: [] };
        for (var i = 0; i < keys.length; i++) {
            var g = ld().gen(inv, keys[i]);
            if (!g) continue;
            var h = { key: g.key, capacity: g.capacity, army: g.army };
            if (isCarrier(g)) out.carriers.push(h);
            else if (g.cls !== S.SpecialistType.General) continue;
            else if (ld().ready(g)) out.ready.push(h);
            else if (ld().recovering(keys[i])) out.resting.push(keys[i]);
            else out.busy.push(h);
        }
        return out;
    }

    function planOf(h, inv) {
        return S.core.army.planPack(inv.free, h.carriers.concat(h.ready));
    }

    // Key of the first planned raise whose holder is not ready, or null. A
    // carrier is planned in any state, so Clear waits on him here instead of
    // sending PackStar a holder it cannot raise.
    function heldRaise(p, inv) {
        for (var i = 0; i < p.raises.length; i++) {
            if (!ld().ready(ld().gen(inv, p.raises[i].key))) return p.raises[i].key;
        }
        return null;
    }

    // Keys of the planned raises whose holder is not on a map grid, in plan
    // order. PackStar's exit and Pack's way back both test this, so the two
    // steps never disagree on the same inventory.
    function offMap(p, inv) {
        var out = [];
        for (var i = 0; i < p.raises.length; i++) {
            if (!ld().onMap(ld().gen(inv, p.raises[i].key))) out.push(p.raises[i].key);
        }
        return out;
    }

    // The planned raises whose holder stands on a map grid, in plan order.
    function placedRaises(p, inv) {
        var out = [];
        for (var i = 0; i < p.raises.length; i++) {
            if (ld().onMap(ld().gen(inv, p.raises[i].key))) out.push(p.raises[i]);
        }
        return out;
    }

    // The map is clear when its last quest is finished. From then on only
    // free troops hold Clear: generals walking back to their garrison go home
    // with the map anyway, so a busy general is waited on (with no limit)
    // only while he has room for free troops that no ready holder takes.
    // Troops nobody can take stay in the pool and travel home by themselves.
    // A general recovering after a lost battle is not waited on: he takes no
    // order until his rest ends and goes home with the map. Free troops that
    // only he could have held stay in the pool, with one warning when Clear
    // leaves. A camp still standing only warns: it may belong to a side
    // quest or have been beaten in a way the map does not show. While quest
    // objects are left the quest may still need them, so the last quest's
    // own limit does not run; their own clock counts time with no battle and
    // starts again whenever one of them is picked up.
    // Leaving Clear records the leftover free troops as travelling home, so
    // the later home steps count them as owned until they land.
    function clear(r, inv) {
        var list = S.core.quests.list();
        var last = list ? lastQuestOf(list) : null;
        var questDone = !!(last && last.finished);
        if (questDone) {
            if (!inv.ok) {
                ld().waitRead(r, 'free troops and armies');
                return;
            }
            // Troops freed by the last battles, or generals that were still
            // fighting during the first pack, are packed before the claim.
            // A recovering general is not ready, so the plan leaves his share
            // in the remainder.
            var h = fieldHolders(r, inv);
            var p = planOf(h, inv);
            var held = heldRaise(p, inv);
            if (held === null && !p.raises.length && S.core.army.total(p.remainder) > 0) {
                var back = S.core.army.planPack(p.remainder, h.busy);
                if (back.raises.length) held = back.raises[0].key;
            }
            if (held !== null) {
                ld().waitBusy(r, held, ld().who(inv, held) + ' busy, has room for free troops');
                return;
            }
            if (p.raises.length) {
                st().go(S.RunStep.PackStar, 'free troops left to pack');
                return;
            }
            var resting = h.resting;
            if (resting.length && S.core.army.total(p.remainder) > 0) {
                var names = [];
                for (var i = 0; i < resting.length; i++) names.push(ld().who(inv, resting[i]));
                warn('left in the free pool while ' + names.join(', ') +
                    (resting.length === 1 ? ' recovers: ' : ' recover: ') + S.core.army.text(p.remainder));
            }
            var standing = standingText(r);
            if (standing) warn('camps still standing after the last quest: ' + standing);
            st().noteTransit(r, p.remainder, now() + TRANSIT_MS);
            if (S.core.army.total(p.remainder) > 0) {
                log('on the way home by themselves: ' + S.core.army.text(p.remainder) +
                    ', counted as yours for ' + S.kernel.text.minText(TRANSIT_MS));
            }
            st().go(S.RunStep.LastQuest, 'last quest finished');
            return;
        }
        // An unreadable list says nothing about the quest, so it does not feed
        // the clock either.
        if (list === null) {
            ld().waitRead(r, 'quest list');
            return;
        }
        // An unreadable map says nothing about the objects, so like the quest
        // list it holds with no limit and feeds no clock.
        var objs = wt().objects();
        if (objs === null) {
            ld().waitRead(r, 'quest objects');
            return;
        }
        if (objs.length) {
            clearPickups(r, objs);
            return;
        }
        // Only a running battle can still finish the quest, so the limit is
        // quiet time. Moving or idle generals count as quiet on purpose: a
        // general left waiting on a quest nothing works on must not hold the
        // run unseen.
        var q = ld().quietClock(r, !ld().anyAttacking());
        var over = q.ms >= CLEAR_MAX_MS;
        if (!last) {
            ld().waitBusy(r, null, 'last quest not listed, ' + quietText(q, CLEAR_MAX_MS));
            if (over) st().pause(S.RunPause.NotObserved, 'last quest not listed');
            return;
        }
        ld().waitBusy(r, null, 'last quest not finished, ' + quietText(q, CLEAR_MAX_MS));
        if (!over) return;
        var min = S.kernel.text.minutes(CLEAR_MAX_MS);
        var camps = standingText(r) || 'none';
        st().pause(S.RunPause.ClearTimeout, 'last quest not finished after ' + min + ' min; camps standing: ' + camps);
    }

    // The clock of a wait for quest objects: time with no battle, from the
    // 'pickupClock' slot. The plain quiet clock is fed without counting so it
    // stays live and resumes where it was once the objects are gone. Fewer
    // objects than last seen is progress and restarts the pickup clock. Clear
    // and the scenario trip end share it, so both judge progress alike.
    function pickupClock(r, objs) {
        ld().quietClock(r, false);
        var p = ld().quietClock(r, !ld().anyAttacking(), 'pickupClock');
        var c = st().current().pickupClock;
        if (c && typeof c.count === 'number' && objs.length < c.count) {
            c.ms = 0;
            p.ms = 0;
        }
        if (c) c.count = objs.length;
        return p;
    }

    // The hold of Clear while quest objects are left, on the pickup clock.
    function clearPickups(r, objs) {
        var text = wt().pickupText(objs);
        var p = pickupClock(r, objs);
        ld().waitBusy(r, null, 'quest objects left: ' + text + ', ' + quietText(p, CLEAR_PICKUP_MAX_MS));
        if (p.ms < CLEAR_PICKUP_MAX_MS) return;
        var min = S.kernel.text.minutes(CLEAR_PICKUP_MAX_MS);
        st().pause(S.RunPause.ClearTimeout, 'quest objects not picked up after ' + min + ' min: ' + text);
    }

    // Places the planned holders that wait at the star on free landing fields,
    // the only grids a general at the star can be placed on: a raise needs a
    // garrison, which a general has only on the map. A holder already walking
    // is waited on first, with no limit, because it may show its new grid
    // while not yet idle, and so a restart or a kernel Pause never orders it
    // twice.
    // A missing holder and a holder with no field are settled before the last
    // round is: past its read-lag hold, settleRound counts a finished round
    // every time it runs, so a hold after it would count the same round on each
    // pass and end in a false rounds pause. A round with a real failure still
    // goes to settleRound first, because that failure is the news.
    // A holder with no field does not stop the holders already placed: they
    // raise first, and a battle may yet free a field for him, so he waits for
    // quiet time. Pack judges this the same way, so the two steps cannot bounce.
    function packStar(r, inv) {
        if (!inv.ok) {
            ld().waitRead(r, 'free troops and armies');
            return;
        }
        var walking = ld().movingKey(r);
        if (walking !== null) {
            ld().waitBusy(r, walking, ld().who(inv, walking) + ' walking to its grid');
            return;
        }
        var p = packPlan(r, inv);
        var need = offMap(p, inv);
        if (!need.length) {
            st().go(S.RunStep.Pack, 'holders on the map');
            return;
        }
        // An order the earlier script instance sent in its last seconds may not
        // show yet (the movingKey wait above covers one that does), so nothing
        // is placed until the read lag has passed.
        if (ld().reloadHold(r)) return;
        var c = ld().chooseGrids(inv, need);
        if (c.missing !== null) {
            if (!ld().missingLong(r, c.missing)) return;
            st().pause(S.RunPause.GeneralMissing, ld().who(inv, c.missing) + ' is not on the island',
                { general: c.missing });
            return;
        }
        var blocked = c.blocked !== null && !c.moves.length;
        var last = ld().currentRound(r, S.RunStep.PackStar);
        if (blocked && !(last && ld().complete(last) && ld().firstFailure(last))) {
            var who = ld().who(inv, c.blocked);
            if (placedRaises(p, inv).length) {
                st().go(S.RunStep.Pack, who + ' has no field, packing the placed holders first');
                return;
            }
            var q = ld().quietClock(r, !ld().anyAttacking());
            // The codes and the generals on the map go to one detail line per
            // blocked key and to the pause text only: the wait text must stay
            // stable, or the busy wait would log and save on every pass.
            var codes = ld().codesText(c.refused);
            if (ld().placeNote(r.id + '|PackStar|' + c.blocked)) {
                log(who + ' has no placeable grid; landing grids: ' + (codes || 'none tested') +
                    '; own generals on the map: ' + ld().mapText(inv, null, null));
            }
            ld().waitBusy(r, c.blocked, who + ' has no placeable grid, ' + quietText(q, PLACE_QUIET_MS));
            if (q.ms >= PLACE_QUIET_MS) {
                st().pause(S.RunPause.NotPlaceable,
                    who + ' has no placeable grid (' + c.tried + ' tried)' + (codes ? ': ' + codes : ''),
                    { general: c.blocked });
            }
            return;
        }
        var next = ld().settleRound(r, S.RunStep.PackStar, function (f) {
            st().pause(S.RunPause.PackFailed, 'place ' + ld().who(inv, f.key) + ' failed: ' + f.reason, { general: f.key });
        }, 'place');
        if (next !== 'new') return;
        var round = ld().startRound(r, S.RunStep.PackStar, []);
        var text = [];
        for (var i = 0; i < c.moves.length; i++) {
            ld().attempt(round, c.moves[i].key, S.core.specialists.orders.move(c.moves[i].key, c.moves[i].grid));
            text.push(ld().who(inv, c.moves[i].key) + ' -> ' + c.moves[i].grid);
        }
        log('placing ' + c.moves.length + ' holder(s): ' + text.join(', '));
    }

    // Free troops are packed so they travel home, by the shared pack plan.
    // A round with a verified raise is progress and re-enters the step to
    // plan again from the game; every verified raise shrinks the free pool or
    // the room, so this ends. A round in which every raise was refused by a
    // failed read raised nothing, so it is no progress: it goes to
    // settleRound, which drops it uncounted, waits for the read and bounds
    // the retries, so a lasting failed read ends in a PackFailed pause that
    // names it. Re-entering the step would restart that bound every pass.
    // A planned holder off the map goes back to PackStar, so no raise is
    // ever sent to a general at the star. The one exception to going back is
    // PackStar's own: no field for him, nothing to place and holders already
    // placed. Then only those raise, and he stays at the star.
    function pack(r, inv) {
        if (!inv.ok) {
            ld().waitRead(r, 'free troops and armies');
            return;
        }
        var p = packPlan(r, inv);
        if (!p.raises.length) {
            if (S.core.army.total(p.remainder) > 0) warn('left in the free pool: ' + S.core.army.text(p.remainder));
            else log('free troops packed');
            st().go(S.RunStep.Clear, 'troops packed');
            return;
        }
        var round = ld().currentRound(r, S.RunStep.Pack);
        if (round && ld().complete(round) && !ld().firstFailure(round) && !ld().onlyUnread(round)) {
            // A plan on a free pool that still shows the raised troops would
            // raise too much.
            if (ld().roundSettling(round)) return;
            // Only verified raises count: a holder refused by a failed read
            // in the same round was not packed.
            var n = 0;
            for (var k in round.expected) {
                if (!has(round.expected, k)) continue;
                var res = ld().resultOf(round, k);
                if (res && res.status === S.ActionResult.Verified) n++;
            }
            st().go(S.RunStep.Pack, 'packed ' + n + ' holder(s)');
            return;
        }
        var raises = p.raises;
        var away = offMap(p, inv);
        if (away.length) {
            var c = ld().chooseGrids(inv, away);
            raises = placedRaises(p, inv);
            if (c.moves.length || c.missing !== null || !raises.length) {
                st().go(S.RunStep.PackStar, ld().who(inv, away[0]) + ' is not on the map');
                return;
            }
        }
        var next = ld().settleRound(r, S.RunStep.Pack, function (f) {
            st().pause(S.RunPause.PackFailed, 'pack ' + ld().who(inv, f.key) + ' refused: ' + f.reason, { general: f.key });
        }, 'pack');
        if (next !== 'new') return;
        round = ld().startRound(r, S.RunStep.Pack, []);
        for (var i = 0; i < raises.length; i++) {
            ld().attempt(round, raises[i].key, S.core.army.raise(raises[i].key, raises[i].target));
        }
    }

    // Claims the last quest (the map's reward). Moves on only on proof: a
    // verified claim, the adventure gone from a readable own list, or, after a
    // claim went out, a readable list without the quest for the whole grace,
    // because one read can skip an entry. Off the island, or with a readable
    // list that lacks the quest and no claim sent, it holds, then pauses: only
    // the user can fix those. An unreadable list only waits.
    function lastQuest(r) {
        var rec = ld().marked(r, 'lastQuest');
        if (rec && rec.seen) {
            st().go(S.RunStep.Close, 'last quest claimed');
            return;
        }
        if (typeof r.zoneId !== 'number') {
            st().pause(S.RunPause.NotObserved, 'the run has no adventure zone; Stop the run');
            return;
        }
        var own = st().ownRead();
        if (own && goneFrom(own, r.zoneId)) {
            log('adventure left before the last quest was seen claimed');
            st().go(S.RunStep.Close, 'adventure gone');
            return;
        }
        if (S.core.zone.id() !== r.zoneId) {
            ld().hold(r, 'view the adventure island to claim the last quest, then Resume');
            return;
        }
        var list = S.core.quests.list();
        if (list === null) {
            ld().waitRead(r, 'quest list');
            return;
        }
        var last = lastQuestOf(list);
        // A claim already sent is settled before the quest's own state is
        // read: the send itself can make the quest read not finished or take
        // it off the list.
        var s = ld().staleMark(r, 'lastQuest', 'last quest claim');
        if (s === 'wait') {
            if (!last && ld().missingLong(r, 'lastQuest')) {
                log('last quest left the list after the claim');
                ld().markSeen(r, 'lastQuest');
                st().go(S.RunStep.Close, 'last quest claimed');
            }
            return;
        }
        if (s === 'stale') {
            st().pause(S.RunPause.NotObserved, 'last quest claim sent but not seen; check the quest book, then Resume');
            return;
        }
        if (!last) {
            ld().hold(r, 'last quest not readable or not listed; if it was claimed by hand, close the ' +
                'adventure by hand, then Resume');
            return;
        }
        ld().clearHold(r);
        var next = ld().settleRound(r, S.RunStep.LastQuest, function (f) {
            st().pause(S.RunPause.QuestFailed, 'claim last quest failed: ' + f.reason);
        }, 'last quest claim');
        if (next !== 'new') return;
        if (!last.finished) {
            st().pause(S.RunPause.QuestFailed, 'last quest not finished');
            return;
        }
        var round = ld().startRound(r, S.RunStep.LastQuest, []);
        ld().attempt(round, 'lastQuest',
            ld().wrapSend(r, 'lastQuest', S.core.quests.claim(last.key, { allowLast: true })),
            ld().seenOnVerified('lastQuest'));
    }

    // Verifies the adventure left the own list. The client may remove it
    // itself after the last quest, so a close is sent only after a settle
    // window, only after a verified claim, and only when the adventure's name
    // still points at the run's zone (a second open copy would be closed
    // otherwise). The close time feeds the gap before the next map.
    function close(r) {
        if (typeof r.zoneId !== 'number') {
            st().pause(S.RunPause.NotObserved, 'the run has no adventure zone; Stop the run');
            return;
        }
        var own = st().ownRead();
        if (own === null) {
            ld().waitRead(r, 'own adventures');
            return;
        }
        if (goneFrom(own, r.zoneId)) {
            st().mapClosed();
            log('adventure closed');
            st().go(S.RunStep.JumpHome, 'adventure closed');
            return;
        }
        var rec = ld().marked(r, 'lastQuest');
        if (!rec || !rec.seen) {
            st().pause(S.RunPause.CloseFailed, 'last quest not confirmed claimed; claim it by hand and close the ' +
                'adventure, then Resume');
            return;
        }
        if (now() - r.since < ld().MARK_SETTLE_MS) return;
        var s = ld().staleMark(r, 'close', 'close');
        if (s === 'wait') return;
        if (s === 'stale') {
            st().pause(S.RunPause.NotObserved, 'close sent but the adventure is still listed; check the star menu, ' +
                'then Resume');
            return;
        }
        var next = ld().settleRound(r, S.RunStep.Close, function (f) {
            st().pause(S.RunPause.CloseFailed, 'close failed: ' + f.reason);
        }, 'close');
        if (next !== 'new') return;
        if (S.core.adventures.zoneIdOf(r.adventure) !== r.zoneId) {
            st().pause(S.RunPause.CloseFailed, 'another ' + r.adventure + ' is open; close it by hand, then Resume');
            return;
        }
        var round = ld().startRound(r, S.RunStep.Close, []);
        ld().attempt(round, 'close', ld().wrapSend(r, 'close', S.core.adventures.close(r.adventure)));
    }

    // ---- Scenario steps -----------------------------------------------------

    // Apply and Trip belong to the scenario steps, which load after this
    // file, so they are looked up on each call.
    function apply(r) {
        S.modules.adventures.trips.apply(r);
    }

    function trip(r) {
        S.modules.adventures.trips.trip(r);
    }

    // ---- Dispatch -----------------------------------------------------------

    // [step, fn, needs the inventory]. Built at call time: state.js fills
    // S.RunStep and loads after this file in name order. Steps that only
    // read the zone or the quests skip the inventory read, which would warn
    // on every pass while a zone loads.
    function stepRow(step) {
        var R = S.RunStep;
        var rows = [
            [R.Jump,      jumpStep,  false],
            [R.Arrive,    arrive,    true],
            [R.Apply,     apply,     false],
            [R.Pickups,   pickups,   false],
            [R.StarAll,   starAll,   true],
            [R.Trip,      trip,      false],
            [R.Horseshoe, horseshoe, false],
            [R.Clear,     clear,     true],
            [R.PackStar,  packStar,  true],
            [R.Pack,      pack,      true],
            [R.LastQuest, lastQuest, false],
            [R.Close,     close,     false],
            [R.JumpHome,  jumpHome,  false]
        ];
        for (var i = 0; i < rows.length; i++) {
            if (rows[i][0] === step) return rows[i];
        }
        return null;
    }

    // One away step of the running run. Holds (no send, no pause) while the
    // specialist list lost entries, because the steps read a general absent
    // from the list as a fact. A throw leaves the step as it is for the next
    // call.
    function plan() {
        var r = st().run();
        if (!r || r.status !== S.RunStatus.Running) return;
        if (st().partOf(r.step) !== 'away') return;
        var step = r.step;
        try {
            var row = stepRow(step);
            if (!row) return;
            var inv = row[2] ? S.core.army.inventory() : null;
            if (inv && ld().listHold(r, inv)) return;
            row[1](r, inv);
        } catch (e) {
            S.kernel.error(CATEGORY, st().label() + ': step ' + st().stepName(step) + ' threw:', e);
        }
    }

    S.modules.adventures.away = {
        JUMP_MS:             JUMP_MS,
        JUMP_RETRY_MS:       JUMP_RETRY_MS,
        CLEAR_MAX_MS:        CLEAR_MAX_MS,
        PLACE_QUIET_MS:      PLACE_QUIET_MS,
        PICKUPS_MAX_MS:      PICKUPS_MAX_MS,
        CLEAR_PICKUP_MAX_MS: CLEAR_PICKUP_MAX_MS,
        toHome:              toHome,
        toIsland:            toIsland,
        homeLoaded:          homeLoaded,
        quietText:           quietText,
        islandLoaded:        islandLoaded,
        pickupClock:         pickupClock,
        plan:                plan
    };

}(Steward));
