/*
 * Wave executor of an adventure run.
 *
 * Takes the waves of a started run one after the other through
 * Gate -> Position -> Supply (-> Unload -> Supply) -> Load -> Verify ->
 * Reach (-> Settle -> Reach) -> Attack -> Confirm. plan() does one step per
 * call. The scheduler only calls it while no adventures queue entry is
 * pending, so every attempt a step started has finished (or was dropped by a
 * queue reset) when the next step runs. Each step therefore observes the game
 * first and never relies on a callback having fired.
 *
 * A general at the star can only be placed on a free landing field of his own
 * landing zone, so Position reaches any other line grid (a foreign landing
 * field included) in two steps, through an own landing field.
 *
 * Lines that can act go first. A line whose grid is held by a field general
 * who is leaving it himself waits for him, and a swap or a ring of such waits
 * sends one member to the star, from where he hops back like any star
 * general. Each Position round that shows re-enters Position, so a chain of
 * waits costs no round count; only a grid held by something that does not
 * leave goes to Settle. A grid refused because a general of the run's
 * loadout with no line in this wave stands on it or next to it sends him to
 * the star in the same round. A general outside the loadout, or a line of
 * this wave on its own grid, is a blocker and goes to Settle.
 *
 * Every order runs through S.core.actions.attempt with the existing core
 * defs. The round handling (results kept in memory on runState.round, late
 * callbacks dropped) and the Supply -> Unload -> Load -> Verify flow are
 * shared with the load at home and live in the loader; this file passes
 * the wave steps to them.
 *
 * Attacks and camp buffs are paced by the 'adventures.attack' queue action.
 * The battle window sends the first line at once and each later line its own
 * time after the previous send. The kernel delay is a gap after an entry, so
 * the pacer re-enqueues itself and compares wall time instead. The sent
 * marker of a line is persisted before its packet goes out, so a gap is
 * always measured from a real send and a reload never sends a line twice: a
 * line sent but not seen pauses the run until the user has looked. A line
 * refused by a failed read sent nothing and goes again in a fresh round: a
 * buff line pauses once the loader's read bound is spent, an attack line
 * retries until its general reads.
 *
 * A wave is never skipped. Every failed check or timeout pauses with the
 * wave, general, target and reason; Resume re-enters Gate of the same wave.
 * A line whose camp was beaten earlier in the run is dropped, which is no
 * skipped wave: its fight is over, and the rest of the wave still runs.
 * On a wave flagged optional in the template, an attack or buff line whose
 * camp is proven gone (the building list and the grid lookup agree that the
 * grid is empty) and that no earlier line named is skipped the same way:
 * someone else beat that camp, so nothing is left to fight there. The wave
 * itself still runs, and a camp that still stands holds as on any wave.
 * After the last wave is confirmed the run hands over to the end of the
 * map (RunStep.PackStar); the series steps run elsewhere.
 *
 * Template steps (Unload, Send home, Pause, Pause x min, Venture block) are
 * entries of the run's wave list between the battle files. They are no waves: plan() hands
 * such an entry to the shared step driver (loader.runStep) with the contract
 * of its kind from the steps registry, and the kind's next hook moves on
 * through advance(), the same tail a confirmed wave takes. The start check
 * counts only the battle files as waves and has the registry check the step
 * rows in their place in the list, a venture row against the template's map.
 * A Venture block row leaves the island for home, so it first waits until
 * every earlier wave has finished its fights, not only until its attacks
 * were seen started; only then does its leg start.
 *
 * Bundle slot: module file; top level assigns S.modules.adventures.executor
 * and registers the pacer queue action; state, loader, steps, templates,
 * watcher and every core are read at call time.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    var PACE_ACTION = 'adventures.attack';

    // Starting values, to be tuned in game.
    var GATE_MISSING_MS   = 60000;     // a field general absent this long pauses
    var SETTLE_QUIET_MS   = 300000;    // island quiet this long before a blocker pauses
    var SETTLE_MAX_MS     = 900000;    // Settle gives up after this summed time with no battle
    var PACE_MS           = 500;       // pacer poll gap

    // Park score of a landing field next to the hopper's own line grid. The
    // client never leaves the moving general's own footprint out of the
    // check, so parked there he blocks his own move for good; this weight
    // puts such a field behind every field that only touches other lines.
    var PARK_SELF = 1000;

    var CATEGORY = 'adventures';

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function st() {
        return S.modules.adventures.state;
    }

    function now() {
        return S.modules.adventures.state.now();
    }

    // loader.js loads after this file in name order.
    function ld() {
        return S.modules.adventures.loader;
    }

    // steps.js loads after this file in name order. Null when the registry
    // is missing; every entry is then read as a battle file, as before.
    function sp() {
        return S.modules.adventures.steps || null;
    }

    function stepName(step) {
        return st().stepName(step);
    }

    // ---- Wave lines ---------------------------------------------------------

    // Parsed lines of the run's current wave, cached for the wave by the
    // loader together with the loadout check against the run's keys.
    function linesFor(r) {
        return ld().linesOf(r, waveFile(r), r.waveIndex, 'wave');
    }

    // The battle file of the run's current wave entry; the entry itself when
    // the registry is missing (every entry is then a path).
    function waveFile(r) {
        var s = sp();
        var e = r.paths[r.waveIndex];
        return s && typeof s.fileOf === 'function' ? s.fileOf(e) : e;
    }

    // Whether the run's current wave entry is flagged optional. The flag
    // lives on the entry only, so a reordered wave carries it along.
    function optionalWave(r) {
        var s = sp();
        return !!s && typeof s.isOptional === 'function' && s.isOptional(r.paths[r.waveIndex]);
    }

    // The run's record of a line; created on first use. sentOnce stays set
    // when Resume clears sentAt, so a camp that vanished after the line went
    // out can still be counted as this line's win.
    function lineRec(r, key) {
        if (!r.lines) r.lines = {};
        if (!has(r.lines, key)) r.lines[key] = { sentAt: null, seen: false, sentOnce: false };
        return r.lines[key];
    }

    // Whether a camp's absence means anything right now: the run's island is
    // viewed and its building list reads. Refreshes the list first. An
    // unreadable list must never read as beaten. The zone id alone does not
    // say the island is there: nothing shows the id and the client's player
    // and zone objects change together, and the home island's list holds no
    // camp of the adventure. A drop is kept in the run, so a false one lasts.
    function campsReadable(r) {
        S.core.buildings.invalidate();
        return S.core.zone.id() === r.zoneId && S.core.zone.isAdventure() &&
            S.core.buildings.readable();
    }

    // A line that went out once and whose target camp is gone from the map
    // it was sent on: the attack (or a later one on the same camp) won, so
    // it is marked seen instead of blocking Reach or being sent again.
    // Returns true when it marked the line.
    function goneAfterSend(r, l, inv) {
        if (!r.lines || !has(r.lines, l.key)) return false;
        var rec = r.lines[l.key];
        if (rec.seen || rec.sentOnce !== true) return false;
        if (!campsReadable(r) || S.core.buildings.byGrid(l.target)) return false;
        rec.seen = true;
        st().save();
        S.kernel.warn(CATEGORY, st().waveLabel() + ': camp ' + targetText(l) + ' of ' + who(l, inv) +
            ' gone after an earlier send; counted as seen');
        return true;
    }

    function isSeen(r, key) {
        return !!(r.lines && has(r.lines, key) && r.lines[key].seen === true);
    }

    function isSent(r, key) {
        if (!r.lines || !has(r.lines, key)) return false;
        return r.lines[key].seen === true || r.lines[key].sentAt !== null;
    }

    function isSeqKind(line) {
        return line.kind === S.BattleLine.Attack || line.kind === S.BattleLine.Buff;
    }

    // Attack and buff lines of a wave file, and how many of them went out.
    // Exported so a progress display shares the executor's own tests.
    function attackCount(r, lines) {
        var out = { sent: 0, total: 0 };
        for (var i = 0; i < lines.length; i++) {
            if (!isSeqKind(lines[i])) continue;
            out.total++;
            if (isSent(r, lines[i].key)) out.sent++;
        }
        return out;
    }

    // Whether the run already fought over this line's camp. r.lines is emptied
    // at Confirm, so for earlier waves the wave files are the record; a run
    // started at wave N treats the files before it as seen.
    function seenEarlier(r, lines, l) {
        for (var i = 0; i < lines.length; i++) {
            var o = lines[i];
            if (o === l || !isSeqKind(o) || o.target !== l.target) continue;
            if (r.lines && has(r.lines, o.key) && r.lines[o.key].sentOnce === true) return true;
        }
        var camps = ld().campsOf(r, r.waveIndex);
        for (var j = 0; j < camps.length; j++) {
            if (camps[j].grid === l.target) return true;
        }
        return false;
    }

    // A line that never went out and whose camp is gone, beaten by an earlier
    // line of the run: nothing is left to attack. The line counts as seen with
    // no sentAt, so it leaves open, field and supply: his general is not moved
    // or loaded, and his troops count as a donor's. A camp no line of the run
    // named stays a blocker, it may be a bug in the wave file. Returns true
    // when it dropped the line.
    function dropBeaten(r, lines, l, inv) {
        if (!isSeqKind(l)) return false;
        var rec = r.lines && has(r.lines, l.key) ? r.lines[l.key] : null;
        if (rec && (rec.seen || rec.sentOnce)) return false;
        if (S.core.buildings.byGrid(l.target) || !campsReadable(r) || !seenEarlier(r, lines, l)) return false;
        dropLine(r, l, inv, 'beaten earlier in the run; line dropped', true);
        return true;
    }

    // The drop shared by dropBeaten and dropOptional: the line counts as seen
    // with no sentAt, and the reason goes to the log. warn marks a drop the
    // user did not ask for (a beaten camp may hide a wave-file bug); a skip
    // on a wave the user flagged optional is expected and logs as info.
    function dropLine(r, l, inv, why, warn) {
        lineRec(r, l.key).seen = true;
        st().save();
        var msg = st().waveLabel() + ': camp ' + targetText(l) + ' of ' + who(l, inv) + ' ' + why;
        if (warn) S.kernel.warn(CATEGORY, msg);
        else S.kernel.log(CATEGORY, msg);
    }

    // Whether a camp is gone with proof. Nothing else in the run backs the
    // absence up (no earlier line named the camp) and a drop lasts for the
    // wave, so the building list must read and the host's grid lookup must
    // agree with it that the grid is empty. A camp the list still shows is
    // answered first, without re-reading the list.
    function campGone(r, grid) {
        if (S.core.buildings.byGrid(grid) || !campsReadable(r)) return false;
        var o = S.core.buildings.occupantRead(grid);
        return S.kernel.read.isOk(o) && o.value === null;
    }

    // A line that never went out on a wave the user flagged optional, whose
    // camp is gone though no line of the run fought it (a friend or the user
    // beat it): the line is skipped as dropBeaten drops one, and the wave
    // goes on. Opt-in per wave; a camp that still stands (not an enemy, no
    // path) is never dropped. Runs where dropBeaten runs, after it, and also
    // at a refusal before the send, since the camp can fall in between.
    // Returns true when it dropped the line.
    function dropOptional(r, l, inv) {
        if (!isSeqKind(l)) return false;
        var rec = r.lines && has(r.lines, l.key) ? r.lines[l.key] : null;
        if (rec && (rec.seen || rec.sentOnce)) return false;
        if (!optionalWave(r) || !campGone(r, l.target)) return false;
        dropLine(r, l, inv, 'gone, optional wave; line skipped', false);
        return true;
    }

    // The views every step works on. open: lines still to act on (a speed
    // buff line never is, the template horseshoe applies instead; an attack
    // or buff already seen is done). seq: every attack and buff line in
    // parsed order, seen or not, so a line verified early never shifts the
    // gap base of a later one.
    function view(r, lines) {
        var L = S.BattleLine;
        var w = { all: lines, open: [], field: [], stars: [], seq: [], supply: null };
        for (var i = 0; i < lines.length; i++) {
            var l = lines[i];
            if (l.kind === L.Star) w.stars.push(l);
            if (isSeqKind(l)) w.seq.push(l);
            if (l.kind === L.SpeedBuff) continue;
            if (isSeqKind(l) && isSeen(r, l.key)) continue;
            w.open.push(l);
            // Attack and Move lines carry troops and must stand on their grid.
            if (l.kind === L.Attack || l.kind === L.Move) w.field.push(l);
        }
        w.supply = S.core.battles.supplyWave(w.open);
        return w;
    }

    function gen(inv, key) {
        return ld().gen(inv, key);
    }

    function who(line, inv) {
        return ld().who(inv, line.key, line.name);
    }

    function targetText(line) {
        return line.targetName ? line.targetName + ' (' + line.target + ')' : String(line.target);
    }

    // orders.star counts a general that left the list as success, and the
    // inventory lists only the viewed map's generals, so absence after a star
    // is the expected end state.
    function starDone(line, inv) {
        return !ld().onMap(gen(inv, line.key));
    }

    function openStars(w, inv) {
        var out = [];
        for (var i = 0; i < w.stars.length; i++) {
            if (!starDone(w.stars[i], inv)) out.push(w.stars[i]);
        }
        return out;
    }

    function spec(key) {
        return S.core.specialists.refind(key).spec;
    }

    function attacking(key) {
        var s = spec(key);
        return !!s && S.core.specialists.orders.taskKind(s) === S.GeneralTask.Attack;
    }

    // A general walking or on his way to the star frees the grid he holds
    // without an order, and any order to him would be refused.
    function onTheWay(key) {
        var s = spec(key);
        if (!s) return false;
        var kind = S.core.specialists.orders.taskKind(s);
        return kind === S.GeneralTask.Move || kind === S.GeneralTask.ToStar;
    }

    // The place codes an own garrison can cause: one standing on the grid
    // (also the client's unnamed error for it), a footprint on the map
    // reaching the grid, and one reaching it from the star.
    function generalCode(code) {
        var C = S.core.specialists.orders.PLACE_CODES;
        return code === C.BUILDING_PLACED_BUILDING_IS_ALREADY_THERE ||
            code === C.BUILDING_PLACED_BLOCKED_BY_BLOCKING ||
            code === C.BUILDING_PLACED_BUILDING_IS_IN_LIST_SNH;
    }

    // ---- Pause helpers --------------------------------------------------------

    function pause(reason, message, line, inv) {
        st().pause(reason, message, line ? { general: who(line, inv), target: line.target !== null ? line.target : line.grid } : null);
    }

    // ---- Steps ----------------------------------------------------------------

    function gate(r, w, inv) {
        var missing = null;
        var busy = null;
        for (var i = 0; i < w.field.length; i++) {
            var g = gen(inv, w.field[i].key);
            if (!g) { if (!missing) missing = w.field[i]; }
            else if (!(g.idle && !g.travelling)) { if (!busy) busy = w.field[i]; }
        }
        var waited = now() - r.since;
        if (missing) {
            // Called on every pass, so the grace runs even while waited is
            // already over its limit, which it is on a re-entered Gate.
            var gone = ld().missingLong(r, missing.key);
            if (gone && waited > GATE_MISSING_MS) {
                pause(S.RunPause.GeneralMissing, who(missing, inv) + ' is not on the island', missing, inv);
            }
            return;
        }
        if (busy) {
            ld().waitBusy(r, busy.key, who(busy, inv) + ' busy');
            return;
        }
        st().go(S.WaveStep.Position, 'generals ready');
    }

    function lineOf(lines, key) {
        for (var i = 0; i < lines.length; i++) {
            if (lines[i].key === key) return lines[i];
        }
        return null;
    }

    // Rank of a landing field for a hopper whose line grid is own, lower is
    // better: PARK_SELF when it overlaps his own grid, plus one per line grid
    // in others it overlaps. An unknown map width ranks every field 0, which
    // keeps the landing fields' own order.
    function parkScore(width, field, own, others) {
        if (width === null) return 0;
        var zone = S.core.zone;
        var score = zone.garrisonsOverlap(field, own, width) === true ? PARK_SELF : 0;
        for (var i = 0; i < others.length; i++) {
            if (zone.garrisonsOverlap(field, others[i], width) === true) score++;
        }
        return score;
    }

    // Line grids of the other field lines whose general is absent or off his
    // grid. A walker keeps his line grid here until he stands on it, so no
    // field next to where he is going is taken meanwhile.
    function pendingGrids(w, inv, exceptKey) {
        var out = [];
        for (var i = 0; i < w.field.length; i++) {
            var l = w.field[i];
            if (l.key === exceptKey) continue;
            var g = gen(inv, l.key);
            if (!g || g.grid !== l.grid) out.push(l.grid);
        }
        return out;
    }

    // A landing field the line's general can stand on without blocking
    // anyone: clear of his own grid and of every line grid still to be
    // reached. An unknown map width makes no field safe.
    function safeField(width, field, line, w, inv) {
        return width !== null && parkScore(width, field, line.grid, pendingGrids(w, inv, line.key)) === 0;
    }

    // The ranking keys of a hop line, built per line so each closure keeps
    // its own line (a loop variable would be shared by all of them).
    function hopRank(width, line, others) {
        return function (field) { return parkScore(width, field, line.grid, others); };
    }

    function hopNear(width, line) {
        return function (field) { return S.core.zone.latticeDistance(field, line.grid, width); };
    }

    // A field for a safe hop: score 0 and clear of every field already
    // chosen this round, so two hoppers never park next to each other.
    function hopAccept(width, score, chosen) {
        return function (field) {
            if (score(field) !== 0) return false;
            for (var i = 0; i < chosen.length; i++) {
                if (S.core.zone.garrisonsOverlap(field, chosen[i], width) === true) return false;
            }
            return true;
        };
    }

    // How each field line off its grid gets there, and the one judge for
    // Position and Settle: if the two disagreed, the run would spin between
    // them with no wait. A general with no garrison (at the star) can only be
    // placed on a free landing field and a general on the map only off one,
    // so a line the client refuses takes a detour: from the star it hops to a
    // landing field first, and on the map a landing line grid no own fighter
    // holds means a retreat to the star, from where the next pass places him.
    // Here a landing field is a field of the player's own landing zone (see
    // zone.landingGrids); a foreign landing field is an ordinary grid.
    // Neither state leads back to the other for the same line, so no counter
    // is needed: what still refuses after the detour is blocked. A hop never
    // takes a grid another field line of this wave needs. Partial results are
    // used, those without a grid wait for the next pass. No spec: the line is
    // direct as before, and the move's precheck reports it.
    //
    // A refused grid held by a general who leaves it himself (a field line
    // off its grid, or an open Star line) is no blocker: the line waits for
    // him. Waits that close into a swap or a ring would wait for ever, so one
    // member of the cycle, the first in field order, steps aside to the star
    // and reaches his grid later by the hop. A wait that ends at a line that
    // cannot act names that holder. Lines that can act are sent and the rest
    // wait for the next plan, so blocked is set only when nothing at all can
    // act: Settle then has a real blocker and never bounces back to a
    // Position that would send nothing.
    //
    // The place code of a refused line is read once per pass and kept for
    // its reason, so the client's cursor mode is toggled once per line, and
    // isPlaceable is exactly a code of 0.
    //
    // Landing fields can lie inside the formation, so a general parked on one
    // can block the lines around it. A hop line takes a safe field when it
    // can: one whose parkScore is 0 (clear of his own grid and of every line
    // grid still to be reached) and clear of every field chosen this round.
    // Such hops go together, whoever is parked or walking, since they touch
    // no line grid and no other hop; the client's place code judges what
    // stands on the map. Among the safe fields the one nearest his own grid
    // wins, so the walk from it is short. A line with no safe field hops
    // alone and only when no safe hop went this round, nobody is parked and
    // nobody walks or is sent to his grid: it takes the best placeable field
    // by parkScore, next to his own grid last. Parked means standing on a
    // landing field off his grid that is not safe; a safe-parked general
    // blocks nobody. With the
    // map width unknown no field is safe, so hops go one at a time in the
    // landing fields' order. All of it is read from the map on every pass,
    // so a reload resumes it. It stays bounded: each hop ends on the map, a
    // walker only arrives, and the unsafe hop waits for every walk and park
    // to end.
    //
    // A general with a Move task is in flight (walking to his grid, landing
    // on a field, or any walk): he gets no second order (it would be
    // refused, or cross the first one after a reload, and its place code
    // would toggle the cursor), his destination is taken for the hops of
    // this round, he counts as acting, so nothing is blocked while he moves
    // (his arrival can free a grid), and the other lines go meanwhile. A
    // general off his grid whom the inventory reads busy is in flight as
    // well, even when his task read fails this once: an order to him would
    // only be refused. His target is unknown, so it is not taken for the
    // hops.
    //
    // A general on the map, off a landing field, whose grid overlaps his own
    // line grid is refused there with code 2 and no holder, since his own
    // footprint is in the way. He steps back to the star and returns by the
    // hop. That is bounded too: a parked general never takes this retreat,
    // so from the landing field he reaches his grid or is blocked.
    //
    // Any other refusal the client gives for an own garrison (one on the
    // grid, or one whose footprint reaches it) is matched to the generals
    // that stand there; with the map width unknown only one on the grid
    // counts. One who is leaving is waited for like an exact holder, so a
    // cycle of such waits steps aside the same way. A field line of this
    // wave on his own grid is a template conflict and a general outside the
    // run's loadout is never moved: both are blockers and named. A loadout
    // general with no line here who is ready goes to the star in this round,
    // since he can come back by the hop when a later wave needs him; one
    // already moving or on his way to the star gets no second order and
    // counts as acting; any other busy one is named. A general at the star
    // reads off the map and blocks nothing, so each is sent at most once per
    // wave without any stored state, and a reload while he travels sends
    // nothing twice. Every ready one goes even when another blocker of the
    // same line cannot move, as each trip frees a grid for good. When the
    // serial hop finds no free landing field, a ready loadout general with
    // no line in this wave standing on an own landing field goes to the star
    // the same way, one per pass.
    function placePlan(r, w, inv) {
        var o = S.core.specialists.orders;
        var landing = S.core.zone.landingGrids();
        var width = S.core.zone.mapWidth();
        var stars = openStars(w, inv);
        var loadout = ld().fieldKeys(r);
        var out = { direct: [], hops: [], retreats: [], asides: [], selfBlocked: [], blocked: null,
            missing: null, landing: landing, width: width, hopScores: {}, walking: [], clears: [], away: [] };
        var clearing = {};
        var parked = null;
        var hopper = null;
        var hop = [];
        var grids = [];
        var candidate = null;
        var leaving = {};
        var acting = {};
        var walks = {};
        var waits = {};
        var waiters = [];
        var index = {};
        var codes = {};
        var flying = [];
        var i, l, g, t;
        // The generals in the way of a refused line: waits on those leaving,
        // star orders for the ready loadout ones, and the reason text of the
        // first that stays. waited says the line now waits like on an exact
        // holder, whose chain the waiter loop below names.
        function blockerWhy(line) {
            var b = ld().blockersOf(inv, line.grid, width);
            var why = null;
            var waited = false;
            for (var n = 0; n < b.length; n++) {
                var k = b[n];
                var kl = lineOf(w.field, k);
                if (k === line.key) continue;
                if (has(leaving, k)) {
                    if (!has(waits, line.key)) {
                        waits[line.key] = k;
                        waiters.push(line);
                    }
                    waited = true;
                } else if (kl !== null) {
                    if (why === null) why = ', too close to ' + who(kl, inv) + ' on his own grid ' + gen(inv, k).grid;
                } else if (loadout.indexOf(k) < 0) {
                    if (why === null) why = ', held by ' + ld().who(inv, k) + ' outside the loadout';
                } else if (ld().ready(gen(inv, k)) && ld().moveTarget(k) === null) {
                    if (!has(clearing, k)) {
                        clearing[k] = true;
                        out.clears.push(k);
                    }
                } else if (onTheWay(k)) {
                    if (!has(clearing, k)) {
                        clearing[k] = true;
                        out.away.push(k);
                    }
                } else if (why === null) {
                    why = ', held by ' + ld().who(inv, k) + ' who cannot move';
                }
            }
            return { why: why, waited: waited };
        }
        // A ready loadout general with no line in this wave on an own landing
        // field goes to the star so the hop can land there. Fields the hop
        // may not take are skipped, as freeing them would not help it.
        function clearLanding(avoid) {
            for (var n = 0; n < landing.length; n++) {
                if (avoid.indexOf(landing[n]) >= 0) continue;
                var k = ld().holderOf(inv, landing[n]);
                // Already sent away for a refused line: the field frees
                // itself, so nobody else goes for it.
                if (k !== null && has(clearing, k)) return;
                if (k === null || loadout.indexOf(k) < 0 ||
                        lineOf(w.field, k) !== null || lineOf(w.stars, k) !== null) continue;
                if (ld().ready(gen(inv, k)) && ld().moveTarget(k) === null) {
                    clearing[k] = true;
                    out.clears.push(k);
                    return;
                }
                if (onTheWay(k)) {
                    clearing[k] = true;
                    out.away.push(k);
                    return;
                }
            }
        }
        for (i = 0; i < w.field.length; i++) {
            l = w.field[i];
            grids.push(l.grid);
            index[l.key] = i;
            g = gen(inv, l.key);
            if (g && g.grid !== l.grid) leaving[l.key] = true;
            t = g ? ld().moveTarget(l.key) : null;
            if (t !== null || (g && g.grid !== l.grid && !(g.idle && !g.travelling))) {
                out.walking.push(l);
                walks[l.key] = true;
                acting[l.key] = true;
                if (t !== null && t !== l.grid && landing.indexOf(t) >= 0) flying.push(t);
                continue;
            }
            if (!parked && g && g.grid !== l.grid && ld().onMap(g) && landing.indexOf(g.grid) >= 0 &&
                    !safeField(width, g.grid, l, w, inv)) parked = l;
        }
        for (i = 0; i < stars.length; i++) {
            leaving[stars[i].key] = true;
            acting[stars[i].key] = true;
        }
        for (i = 0; i < w.field.length; i++) {
            l = w.field[i];
            g = gen(inv, l.key);
            if (!g || g.grid === l.grid || has(walks, l.key)) continue;
            var s = spec(l.key);
            var code = s ? o.placeCode(s, l.grid) : null;
            if (!s || code === 0) {
                out.direct.push(l);
                acting[l.key] = true;
                continue;
            }
            codes[l.key] = code;
            var isLanding = landing.indexOf(l.grid) >= 0;
            var mapped = ld().onMap(g);
            if (!mapped && !isLanding) {
                hop.push(l);
                continue;
            }
            var h = ld().holderOf(inv, l.grid);
            if (h !== null && h !== l.key && has(leaving, h)) {
                waits[l.key] = h;
                waiters.push(l);
            } else if (mapped && isLanding && h === null) {
                out.retreats.push(l);
                acting[l.key] = true;
            } else if (mapped && h === null && landing.indexOf(g.grid) < 0 &&
                    code === o.PLACE_CODES.BUILDING_PLACED_BLOCKED_BY_BLOCKING &&
                    S.core.zone.garrisonsOverlap(g.grid, l.grid, width) === true) {
                out.retreats.push(l);
                out.selfBlocked.push(l.key);
                acting[l.key] = true;
            } else {
                var bw = generalCode(code) ? blockerWhy(l) : { why: null, waited: false };
                if (!candidate && (bw.why !== null || !bw.waited)) {
                    candidate = { key: l.key, general: who(l, inv), target: l.grid,
                        reason: 'not placeable at ' + l.grid + ' (code ' + o.placeCodeText(code) + ')' +
                            (bw.why !== null ? bw.why : '') };
                }
            }
        }
        // Safe hops first, each judged against the fields chosen before it.
        // A landing field a general is still flying to counts as chosen, so
        // no hop takes it or parks over it.
        var chosen = flying.slice();
        var unsafe = [];
        var others, score, sc;
        if (width === null) unsafe = hop.slice();
        for (i = 0; width !== null && i < hop.length; i++) {
            l = hop[i];
            others = pendingGrids(w, inv, l.key);
            score = hopRank(width, l, others);
            sc = ld().chooseGrids(inv, [l.key], grids.concat(chosen), score,
                { near: hopNear(width, l), accept: hopAccept(width, score, chosen) });
            if (sc.missing !== null) {
                out.missing = sc.missing;
                break;
            }
            if (sc.moves.length) {
                out.hops.push(sc.moves[0]);
                out.hopScores[l.key] = 0;
                chosen.push(sc.moves[0].grid);
                acting[l.key] = true;
            } else {
                unsafe.push(l);
            }
        }
        // The serial hop: a field that may block someone is taken only when
        // nothing else is landing, parked or walking, so the blocked line
        // can be judged on a still map. A direct move sent this pass is a
        // walk that has not begun yet: its arrival or the landing field it
        // leaves may make a field safe. With the width unknown no field is
        // ever safe, so there is nothing to wait for.
        var c = null;
        if (!out.hops.length && out.missing === null && !parked && !out.walking.length &&
                (width === null || !out.direct.length) && unsafe.length) {
            hopper = unsafe[0];
            acting[hopper.key] = true;
            score = hopRank(width, hopper, pendingGrids(w, inv, hopper.key));
            c = ld().chooseGrids(inv, [hopper.key], grids.concat(chosen), score,
                { near: width === null ? null : hopNear(width, hopper) });
            out.hops = c.moves;
            out.missing = c.missing;
            for (i = 0; i < c.moves.length; i++) out.hopScores[c.moves[i].key] = score(c.moves[i].grid);
            if (!c.moves.length && c.missing === null) clearLanding(grids.concat(chosen));
        }
        var asided = {};
        for (i = 0; i < waiters.length; i++) {
            var path = [];
            var seen = {};
            var k = waiters[i].key;
            while (has(waits, k) && !has(seen, k)) {
                seen[k] = path.length;
                path.push(k);
                k = waits[k];
            }
            if (has(waits, k)) {
                // k repeats: path from its first visit is the cycle. Waiters
                // before it only wait for the cycle to open.
                var cycle = path.slice(seen[k]);
                var pick = null;
                var done = false;
                for (var j = 0; j < cycle.length; j++) {
                    if (has(asided, cycle[j])) done = true;
                    if (pick === null || index[cycle[j]] < index[pick]) pick = cycle[j];
                }
                if (!done) {
                    asided[pick] = true;
                    out.asides.push(w.field[index[pick]]);
                }
            } else if (!has(acting, k) && !candidate) {
                var hl = lineOf(w.field, k) || lineOf(w.stars, k) || { key: k };
                candidate = { key: waiters[i].key, general: who(waiters[i], inv), target: waiters[i].grid,
                    reason: 'not placeable at ' + waiters[i].grid + ' (code ' + o.placeCodeText(codes[waiters[i].key]) +
                        '), held by ' + who(hl, inv) + ' who cannot move' };
            }
        }
        // A walk that ends can free a grid, so nothing is blocked while one runs.
        var acts = out.direct.length || out.hops.length || out.retreats.length ||
            out.asides.length || stars.length || out.walking.length || out.clears.length || out.away.length;
        if (!acts) {
            if (candidate) out.blocked = candidate;
            else if (hopper && c.missing === null) {
                out.blocked = { key: hopper.key, general: who(hopper, inv), target: hopper.grid,
                    reason: 'no free landing field' };
            } else if (parked && hop.length) {
                // Not reached while the parked general can move or is a
                // candidate; kept so the run never idles without a blocker.
                out.blocked = { key: hop[0].key, general: who(hop[0], inv), target: hop[0].grid,
                    reason: 'waiting for ' + who(parked, inv) + ' on landing field ' + gen(inv, parked.key).grid };
            }
        }
        // The codes of the landing grids tested for the hop that found none,
        // for Settle's detail line only.
        out.refused = c ? c.refused : null;
        return out;
    }

    // Whether every general of the last round reads where that round put
    // him: via true means on the map, false off it, and at names the grid of
    // a direct move. A general sent to the star who left the list is there,
    // as starDone reads it. A general walking to the grid of his direct
    // move shows it too: his grid read stays at the origin until he arrives,
    // and holding the round for the walk would stop the other lines. A key
    // refused before any send had no effect to show and is skipped; a round
    // with nothing judged is left to the round count.
    function roundShown(round, inv) {
        var k, g;
        var judged = 0;
        for (k in round.via || {}) {
            if (!has(round.via, k)) continue;
            if (ld().unreadable(ld().resultOf(round, k), round)) continue;
            judged++;
            g = gen(inv, k);
            if (!g && round.via[k] === false) continue;
            if (!g || ld().onMap(g) !== round.via[k]) return false;
        }
        for (k in round.at || {}) {
            if (!has(round.at, k)) continue;
            if (ld().unreadable(ld().resultOf(round, k), round)) continue;
            judged++;
            g = gen(inv, k);
            if (!g || (g.grid !== round.at[k] && !ld().walksTo(k, round.at[k]))) return false;
        }
        return judged > 0;
    }

    function anyVia(round) {
        for (var k in round.via || {}) {
            if (!has(round.via, k) || ld().unreadable(ld().resultOf(round, k), round)) continue;
            if (round.via[k] === true) return true;
        }
        return false;
    }

    function widthText(width) {
        return 'map width ' + (width === null ? 'unknown' : width);
    }

    // What a hop's park score says about the field: next to the hopper's own
    // line grid and/or next to other line grids still to be reached.
    function scoreTag(score) {
        if (!score) return '';
        var near = score % PARK_SELF;
        var parts = [];
        if (score >= PARK_SELF) parts.push('near own grid');
        if (near) parts.push('near ' + near + ' line grid(s)');
        return ' [' + parts.join(', ') + ']';
    }

    function hopText(p) {
        if (!p.hops.length) return '';
        var parts = [];
        for (var i = 0; i < p.hops.length; i++) {
            var k = p.hops[i].key;
            parts.push(ld().who(null, k) + ' -> ' + p.hops[i].grid +
                scoreTag(has(p.hopScores, k) ? p.hopScores[k] : 0));
        }
        return ', ' + p.hops.length + ' hop(s): ' + parts.join(', ') +
            ' (landing fields ' + p.landing.join(', ') + '; ' + widthText(p.width) + ')';
    }

    function position(r, w, inv) {
        var i, l, g;
        var moves = [];
        var stars = openStars(w, inv);
        var moving = null;
        var walkers = [];
        for (i = 0; i < w.field.length; i++) {
            l = w.field[i];
            g = gen(inv, l.key);
            if (!g) {
                if (!ld().missingLong(r, l.key)) return;
                pause(S.RunPause.GeneralMissing, who(l, inv) + ' is not on the island', l, inv);
                return;
            }
            // A walking general can show its new grid before it is idle, and
            // any order to it would be refused, so being on the grid is not
            // enough to hand over. One with a Move task (walking to his grid,
            // a hop still landing, any walk) only has to arrive and holds
            // nobody else; any other busy general (to the star, attacking,
            // recovering, travelling) holds the step.
            if (!(g.idle && !g.travelling)) {
                if (ld().moveTarget(l.key) !== null) walkers.push(l);
                else if (!moving) moving = l;
            }
            if (g.grid === l.grid) continue;
            moves.push(l);
        }
        for (i = 0; i < stars.length; i++) {
            l = stars[i];
            g = gen(inv, l.key);
            if (!(g.idle && !g.travelling) && !moving) moving = l;
        }
        if (!moves.length && !stars.length && !moving && !walkers.length) {
            st().go(S.WaveStep.Supply, 'generals on their grids');
            return;
        }
        // A verified move only means the walk began; wait for it to end
        // rather than order a busy general again.
        if (moving) {
            ld().waitBusy(r, moving.key, who(moving, inv) + ' walking to its grid');
            return;
        }
        // A detour belongs to the way to the grid, so once it shows it never
        // counts against the real move and needs no settling time. The same
        // holds for a round that frees a grid another line waits for. It has
        // to read as done: one that does not show falls through to the round
        // count and stays bounded. Each shown round is progress (a line on
        // its grid never waits or steps aside, and a detour never leads
        // back), so re-entering cannot loop.
        var last = ld().currentRound(r, S.WaveStep.Position);
        if (last && (last.via || last.at) && ld().complete(last) && !ld().firstFailure(last) &&
                roundShown(last, inv)) {
            st().go(S.WaveStep.Position, anyVia(last) ? 'on the landing field' : 'round shown');
            return;
        }
        // Before placePlan, so no place code toggles the cursor meanwhile.
        if (ld().reloadHold(r)) return;
        var p = placePlan(r, w, inv);
        if (p.missing !== null) {
            if (!ld().missingLong(r, p.missing)) return;
            l = lineOf(w.field, p.missing);
            pause(S.RunPause.GeneralMissing, who(l, inv) + ' is not on the island', l, inv);
            return;
        }
        var next = ld().settleRound(r, S.WaveStep.Position, function (f) {
            st().pause(S.RunPause.PositionFailed, 'order for ' + ld().who(null, f.key) + ' failed: ' + f.reason, { general: f.key });
        }, 'positioning');
        if (next !== 'new') return;

        if (p.blocked) {
            r.settleFrom = S.WaveStep.Position;
            r.blocker = p.blocked;
            // A new Settle logs its detail line again, even for the blocker
            // the last Settle already logged.
            ld().placeNote(null);
            st().go(S.WaveStep.Settle, p.blocked.general + ' ' + p.blocked.reason);
            return;
        }
        // Only walks left, or generals already leaving a grid this wave
        // needs: wait for them rather than start an empty round.
        if (!p.direct.length && !p.hops.length && !p.retreats.length && !p.asides.length &&
                !p.clears.length && !stars.length && (p.walking.length || p.away.length)) {
            if (p.walking.length) {
                var target = ld().moveTarget(p.walking[0].key);
                ld().waitBusy(r, p.walking[0].key, who(p.walking[0], inv) +
                    (target === null || target === p.walking[0].grid ? ' walking to its grid' : ' moving to ' + target));
            } else {
                ld().waitBusy(r, p.away[0], ld().who(inv, p.away[0]) + ' moving aside');
            }
            return;
        }
        var o = S.core.specialists.orders;
        var round = ld().startRound(r, S.WaveStep.Position, []);
        // A general who reads idle to this pass but busy to the move's
        // precheck was sent nothing; the next pass waits for him and plans
        // again, bounded like a failed read.
        round.busyRetry = true;
        // Memory only, like the round: where each general of this round
        // should read once it shows. via: on the map (true) or off it
        // (false), for detours and stars; at: the grid of a direct move.
        var via = {};
        var at = {};
        var aside = [];
        var own = [];
        var moved = [];
        for (i = 0; i < p.selfBlocked.length; i++) own.push(ld().who(null, p.selfBlocked[i]));
        for (i = 0; i < p.clears.length; i++) moved.push(ld().who(null, p.clears[i]));
        for (i = 0; i < p.hops.length; i++) via[p.hops[i].key] = true;
        for (i = 0; i < p.retreats.length; i++) via[p.retreats[i].key] = false;
        for (i = 0; i < p.asides.length; i++) {
            via[p.asides[i].key] = false;
            aside.push(p.asides[i].key);
        }
        for (i = 0; i < stars.length; i++) via[stars[i].key] = false;
        for (i = 0; i < p.clears.length; i++) via[p.clears[i]] = false;
        for (i = 0; i < p.direct.length; i++) at[p.direct[i].key] = p.direct[i].grid;
        if (p.hops.length || p.retreats.length || p.asides.length || p.clears.length || stars.length) round.via = via;
        if (p.direct.length) round.at = at;
        for (i = 0; i < p.direct.length; i++) {
            ld().attempt(round, p.direct[i].key, o.move(p.direct[i].key, p.direct[i].grid));
        }
        for (i = 0; i < p.hops.length; i++) {
            ld().attempt(round, p.hops[i].key, o.move(p.hops[i].key, p.hops[i].grid));
        }
        for (i = 0; i < p.retreats.length; i++) {
            ld().attempt(round, p.retreats[i].key, o.star(p.retreats[i].key));
        }
        for (i = 0; i < p.asides.length; i++) {
            ld().attempt(round, p.asides[i].key, o.star(p.asides[i].key));
        }
        for (i = 0; i < p.clears.length; i++) {
            ld().attempt(round, p.clears[i], o.star(p.clears[i]));
        }
        for (i = 0; i < stars.length; i++) {
            ld().attempt(round, stars[i].key, o.star(stars[i].key));
        }
        S.kernel.log(CATEGORY, st().waveLabel() + ': positioning, ' + p.direct.length + ' move(s), ' +
            (stars.length + p.retreats.length + p.asides.length + p.clears.length) + ' star(s)' + hopText(p) +
            (aside.length ? ', step aside: ' + aside.join(', ') : '') +
            (moved.length ? ', move aside: ' + moved.join(', ') : '') +
            (own.length ? ', own footprint: ' + own.join(', ') : ''));
    }

    // Wave step values for the shared load flow, built at call time:
    // state.js fills S.WaveStep after this file loads.
    function waveSteps() {
        var W = S.WaveStep;
        return { supply: W.Supply, unload: W.Unload, load: W.Load, verify: W.Verify, done: W.Reach };
    }

    function supply(r, w, inv) {
        ld().supply(r, w.supply, inv, waveSteps(), { untilIdle: true });
    }

    function unload(r, w, inv) {
        ld().unload(r, inv, waveSteps());
    }

    function load(r, w, inv) {
        ld().load(r, w.supply, inv, waveSteps());
    }

    function verify(r, w, inv) {
        ld().verify(r, w.supply, inv, waveSteps(), { untilIdle: true });
    }

    // First open Attack or Buff line that cannot be attacked now, as a
    // blocker, or null. A missing camp of a line sent before is that line's
    // win, not a blocker, and a camp can also fall to an earlier line after
    // Gate looked. A camp standing that is no longer an enemy stays a blocker.
    function reachBlock(r, w, inv) {
        S.core.buildings.invalidate();
        for (var i = 0; i < w.open.length; i++) {
            var l = w.open[i];
            if (!isSeqKind(l)) continue;
            var reason = null;
            var b = S.core.buildings.byGrid(l.target);
            if (!b && (goneAfterSend(r, l, inv) || dropBeaten(r, w.all, l, inv) ||
                dropOptional(r, l, inv))) continue;
            if (!b) reason = 'target missing';
            else if (!S.core.buildings.isEnemy(b)) reason = 'target not enemy';
            else if (l.kind === S.BattleLine.Attack) {
                var s = spec(l.key);
                if (!s) reason = 'general missing';
                else if (!S.core.specialists.orders.hasPath(s, l.target)) reason = 'no path';
            }
            if (reason) {
                return {
                    key:     l.key,
                    general: l.kind === S.BattleLine.Attack ? who(l, inv) : (l.name || l.key),
                    target:  l.target,
                    reason:  reason + ' (' + targetText(l) + ')'
                };
            }
        }
        return null;
    }

    function reach(r, w, inv) {
        var blocked = reachBlock(r, w, inv);
        if (!blocked) {
            st().go(S.WaveStep.Attack, 'all targets reachable');
            return;
        }
        r.settleFrom = S.WaveStep.Reach;
        r.blocker = blocked;
        st().go(S.WaveStep.Settle, blocked.general + ': ' + blocked.reason);
    }

    // No own fighter in battle, no claimable quest waiting, no unread quest
    // and no quest object left to pick up: a picked-up object or a read
    // quest can open the next part of the map just as a claimed quest can.
    // An unread quest cannot hold this for good, since the first read moves
    // it out of the unread state. An unreadable quest list or map (null) or
    // a missing watcher is not settled.
    function islandSettled() {
        if (ld().anyAttacking()) return false;
        var watcher = S.modules.adventures.watcher;
        var pending = watcher && watcher.pending ? watcher.pending() : null;
        if (!pending || pending.length !== 0) return false;
        var unread = watcher.unread ? watcher.unread() : null;
        if (!unread || unread.length !== 0) return false;
        var objs = watcher.objects ? watcher.objects() : null;
        return !!objs && objs.length === 0;
    }

    // The detail of a refused place: the codes of the landing grids tried and
    // every own general on the map, to tell what holds the grid. It changes
    // with every walk, so it is a log line of its own, once per Settle entry
    // and blocker, and never part of the blocker reason, whose change saves
    // the run and restarts nothing else. The map width and the refused
    // general's own blocking cells (pixel offsets as the client keeps them)
    // let a user log confirm the footprint reach the park ranking assumes.
    function placeDetail(r, w, inv, p, blocked) {
        if (!ld().placeNote(r.id + '|' + blocked.key + '|' + blocked.target + '|' + blocked.reason)) return;
        var codes = ld().codesText(p.refused);
        S.kernel.log(CATEGORY, st().waveLabel() + ': ' + blocked.general + ' refused at ' + blocked.target +
            (codes ? '; landing grids: ' + codes : '') + '; own generals on the map: ' +
            ld().mapText(inv, blocked.target, function (k) { return lineOf(w.all, k) !== null; }) +
            '; ' + widthText(p.width) + footprintText(inv, blocked.key));
    }

    // The blocking cells of a general on the map, or '' when he is not on
    // it or the read fails (a general at the star has no garrison).
    function footprintText(inv, key) {
        if (!inv || !inv.byKey || !has(inv.byKey, key) || !ld().onMap(inv.byKey[key])) return '';
        var cells = S.core.army.garrisonBlocking(spec(key));
        if (!cells) return '';
        var parts = [];
        for (var i = 0; i < cells.length; i++) parts.push(cells[i].x + ',' + cells[i].y);
        return '; footprint ' + cells.length + ' cell(s): ' + parts.join(' ');
    }

    function settle(r, w, inv) {
        var fromPosition = r.settleFrom === S.WaveStep.Position;
        var back = fromPosition ? S.WaveStep.Position : S.WaveStep.Reach;
        var was = r.blocker;
        var p = fromPosition ? placePlan(r, w, inv) : null;
        var blocked = p ? p.blocked : reachBlock(r, w, inv);
        if (!blocked) {
            r.settleFrom = null;
            r.blocker = null;
            st().go(back, 'settled: ' + (was ? was.general + ' ' + was.reason + ' cleared' : 'blocker cleared'));
            return;
        }
        // Two clocks. settledAt says the island has nothing left that could
        // clear the blocker, and a view elsewhere restarts it, since nobody
        // watched that time. The summed clock counts every pass with no battle:
        // islandSettled stays false while a quest or a quest object stays
        // pending, and the watcher retries a failing claim (collect a failing
        // pick-up) for ever, so a count of battles alone could hang unseen;
        // SETTLE_MAX_MS still caps it. A running battle never pauses here.
        var q = ld().quietClock(r, !ld().anyAttacking());
        var at = !islandSettled() ? null : (r.settledAt === null || q.gap ? now() : r.settledAt);
        var changed = at !== r.settledAt || !was || was.reason !== blocked.reason;
        r.blocker = blocked;
        r.settledAt = at;
        if (changed) st().save();
        if (fromPosition) placeDetail(r, w, inv, p, blocked);
        // No key: a Buff line's key is no specialist.
        ld().waitBusy(r, null, blocked.general + ': ' + blocked.reason);
        if (at !== null && now() - at >= SETTLE_QUIET_MS) {
            st().pause(fromPosition ? S.RunPause.NotPlaceable : S.RunPause.Unreachable,
                blocked.general + ': ' + blocked.reason + ' with no battle running and no quest waiting' +
                ' (it may be a bug in the wave file)', { general: blocked.general, target: blocked.target });
            return;
        }
        if (q.ms > SETTLE_MAX_MS) {
            st().pause(S.RunPause.SettleTimeout, blocked.general + ': ' + blocked.reason + ' still after ' +
                S.kernel.text.minText(SETTLE_MAX_MS) + ' with no battle', { general: blocked.general, target: blocked.target });
        }
    }

    // Lines sent but not seen when no attempt is running any more (its
    // callback was dropped by a reload, or it ended without seeing the
    // effect). Never re-sent automatically. Returns true when it paused.
    function resolveSent(r, w, inv) {
        var round = ld().currentRound(r, S.WaveStep.Attack);
        for (var i = 0; i < w.seq.length; i++) {
            var l = w.seq[i];
            if (!r.lines || !has(r.lines, l.key)) continue;
            var rec = r.lines[l.key];
            if (rec.seen) continue;
            // Resume cleared the marker but the line went out before: a gone
            // camp is its win; otherwise the pacer sends it again.
            if (rec.sentAt === null) {
                goneAfterSend(r, l, inv);
                continue;
            }
            var res = ld().resultOf(round, l.key);
            var isAttack = l.kind === S.BattleLine.Attack;
            if (isAttack && attacking(l.key)) {
                rec.seen = true;
                st().save();
                S.kernel.log(CATEGORY, st().waveLabel() + ': attack of ' + who(l, inv) + ' seen');
                continue;
            }
            if (!isAttack) {
                // A camp buff is never sent twice (#63): a camp it emptied
                // is its win, otherwise the run pauses with the line still
                // marked sent, so nothing sends it again before a Resume.
                if (goneAfterSend(r, l, inv)) continue;
                if (!res || res.unseen) {
                    pause(S.RunPause.NotObserved, 'buff ' + (l.name || l.key) + ' on ' + targetText(l) +
                        ' sent but not seen (' + (res ? res.reason || res.status : 'sent before a reload') +
                        '); check the camp and the buff stock: Resume sends it again', l, inv);
                    return true;
                }
                pause(S.RunPause.BuffFailed, 'buff ' + (l.name || l.key) + ' on ' + targetText(l) +
                    ' not seen: ' + (res.reason || res.status), l, inv);
                return true;
            }
            if (res && res.status !== S.ActionResult.Verified) {
                pause(S.RunPause.AttackNotSeen, 'attack of ' + who(l, inv) + ' on ' + targetText(l) +
                    ' not seen: ' + res.reason, l, inv);
                return true;
            }
            if (campsReadable(r) && !S.core.buildings.byGrid(l.target)) {
                rec.seen = true;
                st().save();
                S.kernel.warn(CATEGORY, st().waveLabel() + ': camp ' + targetText(l) + ' of ' + who(l, inv) +
                    ' gone after a send before reload; counted as seen');
                continue;
            }
            pause(S.RunPause.AttackUnconfirmed, 'attack of ' + who(l, inv) + ' on ' + targetText(l) +
                ' was sent before a reload and is not seen; check the map, then Resume', l, inv);
            return true;
        }
        return false;
    }

    // Whether a line whose sends made no host call has had its tries: the
    // same bound as an item apply (trips NOT_SENT_MAX), read at call time.
    function notSentOut(r, l, res) {
        if (res.reason !== S.core.actions.NOT_SENT) return false;
        var rec = r.lines && has(r.lines, l.key) ? r.lines[l.key] : null;
        var max = S.modules.adventures.trips ? S.modules.adventures.trips.NOT_SENT_MAX : 0;
        return !!rec && typeof rec.notSent === 'number' && rec.notSent >= max;
    }

    // Whether a buff line refused by a failed read (nothing went out) has had
    // its tries: the bound of a loader round, trips NOT_SENT_MAX tries and
    // READ_MAX_MS, counted once per consumed round in the line record. The
    // record belongs to one Resume (r.since); advance clears r.lines. Returns
    // the pause reason once spent, else null. The count is held in memory
    // only (a reload drops it and starts afresh, which only retries more of
    // what never went out). An attack line keeps retrying an unreadable
    // general as before.
    function readOut(r, l, res) {
        if (l.kind === S.BattleLine.Attack) return null;
        if (res.reason === S.core.actions.NOT_SENT) return null;
        var rec = lineRec(r, l.key);
        var t = now();
        if (!rec.unread || rec.unread.since !== r.since) {
            rec.unread = { since: r.since, tries: 0, first: t };
        }
        rec.unread.tries++;
        st().save();
        var max = S.modules.adventures.trips ? S.modules.adventures.trips.NOT_SENT_MAX : 1;
        var u = rec.unread;
        if (u.tries < max || t - u.first < S.kernel.TIMEOUTS.READ_MAX_MS) return null;
        return ld().refusedText(res.reason, u.tries, t - u.first);
    }

    function attackStep(r, w, inv) {
        if (resolveSent(r, w, inv)) return;
        var round = ld().currentRound(r, S.WaveStep.Attack);
        var all = true;
        var retry = false;
        for (var i = 0; i < w.seq.length; i++) {
            var l = w.seq[i];
            if (isSent(r, l.key)) continue;
            all = false;
            var res = ld().resultOf(round, l.key);
            if (res) {
                var why = res.reason;
                if (ld().unreadable(res) && !notSentOut(r, l, res)) {
                    var spent = readOut(r, l, res);
                    if (spent === null) {
                        retry = true;
                        continue;
                    }
                    why = spent;
                }
                // The camp fell between Reach and the send; on an optional
                // wave that line is skipped, and the next pass sees it sent.
                if (dropOptional(r, l, inv)) continue;
                if (l.kind === S.BattleLine.Attack) {
                    pause(S.RunPause.AttackRefused, 'attack of ' + who(l, inv) + ' on ' + targetText(l) +
                        ' refused: ' + res.reason, l, inv);
                } else {
                    pause(S.RunPause.BuffFailed, 'buff ' + (l.name || l.key) + ' on ' + targetText(l) +
                        ' failed: ' + why, l, inv);
                }
                return;
            }
        }
        if (all) {
            st().go(S.WaveStep.Confirm, 'every line sent', { keepRounds: true });
            return;
        }
        // plan() runs only while the module has no queue work, so an attempt
        // of this round without a result is no longer queued: a kernel Pause
        // or turning the module off dropped it. The pacer would wait for it
        // for ever. A line that went out was already settled above from its
        // sent marker and is not sent again; a line that never went out is
        // sent by the pacer in a fresh round. Dropped only here, after the
        // round's recorded refusals were read. A line refused by a failed
        // read (its general, camp or buff stock) never went out, and the
        // pacer stops at a line with a result, so that round goes the same
        // way.
        if (round && (retry || !ld().complete(round))) {
            st().dropRound(retry ? 'line not readable' : 'attempt no longer queued');
        }
        // Added inside plan(), so the entry carries the module tag.
        S.kernel.queue.add(PACE_ACTION, [r.id, r.waveIndex], PACE_MS);
    }

    function confirm(r, w, inv) {
        if (resolveSent(r, w, inv)) return;
        for (var i = 0; i < w.seq.length; i++) {
            if (!isSeen(r, w.seq[i].key)) {
                // Only an unsent line can be left here; Attack sends it.
                st().go(S.WaveStep.Attack, ld().who(null, w.seq[i].key, w.seq[i].name) + ' not sent');
                return;
            }
        }
        S.kernel.log(CATEGORY, st().waveLabel() + ' confirmed');
        advance(r, 'next wave', 'last wave confirmed');
    }

    // Moves the run past its current entry, a confirmed wave or a finished
    // template step: the next entry starts at Gate with a clean wave record,
    // and after the last entry the run hands over to the end of the map.
    // nextWhy and lastWhy are the logged reasons of the two cases.
    function advance(r, nextWhy, lastWhy) {
        r.waveIndex++;
        r.lines = {};
        r.cycles = 0;
        r.donors = [];
        if (r.waveIndex >= r.paths.length) {
            st().go(S.RunStep.PackStar, lastWhy);
            return;
        }
        st().go(S.WaveStep.Gate, nextWhy);
    }

    // Built at call time: state.js fills S.WaveStep and loads after this
    // file in name order.
    function stepFn(step) {
        var W = S.WaveStep;
        if (step === W.Gate)     return gate;
        if (step === W.Position) return position;
        if (step === W.Supply)   return supply;
        if (step === W.Unload)   return unload;
        if (step === W.Load)     return load;
        if (step === W.Verify)   return verify;
        if (step === W.Reach)    return reach;
        if (step === W.Settle)   return settle;
        if (step === W.Attack)   return attackStep;
        if (step === W.Confirm)  return confirm;
        return null;
    }

    // One step of the running wave. Holds (no send, no pause) while another
    // zone is viewed or the specialist list lost entries, because the steps
    // read a general absent from the list as a fact. A throw leaves the step
    // as it is for the next call.
    function plan() {
        var r = st().run();
        if (!r || r.status !== S.RunStatus.Running) return;
        // Series steps before and after the waves are run by their own part.
        if (!st().isWaveStep(r.step)) return;
        if (!st().readyOn(r, null)) return;
        if (r.waveIndex >= r.paths.length) {
            st().go(S.RunStep.PackStar, 'last wave confirmed');
            return;
        }
        var step = r.step;
        try {
            // A template step entry has no battle file, so it branches off
            // before the file is read. It runs on the step driver on whatever
            // wave step the run stands (Gate after advance or after Resume).
            var steps = sp();
            var item = steps ? steps.itemAt(r) : null;
            if (item) {
                var def = steps.defOf(item);
                if (!def) {
                    st().pause(S.RunPause.WaveFile, 'unknown template step at row ' + (r.waveIndex + 1));
                    return;
                }
                // Only kinds that act on generals read the list, and only
                // they must hold while it lost entries.
                var stepInv = def.inventory ? S.core.army.inventory() : null;
                if (stepInv && ld().listHold(r, stepInv)) return;
                ld().runStep(r, step, def, item, stepInv);
                return;
            }
            var file = linesFor(r);
            if (!file.ok) {
                st().pause(S.RunPause.WaveFile, file.message);
                return;
            }
            var fn = stepFn(step);
            if (!fn) {
                st().go(S.WaveStep.Gate, 'unknown step ' + step);
                return;
            }
            var inv = S.core.army.inventory();
            if (ld().listHold(r, inv)) return;
            if (step === S.WaveStep.Gate) {
                for (var i = 0; i < file.lines.length; i++) {
                    if (!dropBeaten(r, file.lines, file.lines[i], inv)) dropOptional(r, file.lines[i], inv);
                }
            }
            fn(r, view(r, file.lines), inv);
        } catch (e) {
            S.kernel.error(CATEGORY, st().waveLabel() + ': step ' + stepName(step) + ' threw:', e);
        }
    }

    // ---- Attack pacer -------------------------------------------------------

    function repace(params) {
        S.kernel.queue.add(PACE_ACTION, params, PACE_MS);
    }

    // A buff line never goes out twice, whatever its def says (#63).
    function lineDef(l) {
        if (l.kind !== S.BattleLine.Buff) return S.core.specialists.orders.attack(l.key, l.target, l.grid);
        var def = S.core.buffs.camp(l.buffName, l.target);
        if (def && typeof def === 'object') def.retries = 0;
        return def;
    }

    // Queue action: sends the next attack or buff line of the wave once its
    // time after the previous send has passed. params: [runId, waveIndex].
    function pace(params) {
        try {
            paceStep(params || []);
        } catch (e) {
            S.kernel.error(CATEGORY, 'attack pacer threw:', e);
        }
    }

    function paceStep(params) {
        var rs = st().current();
        var r = rs.run;
        if (!r || r.id !== params[0] || r.waveIndex !== params[1]) return;
        if (r.status !== S.RunStatus.Running || r.step !== S.WaveStep.Attack) return;
        if (S.core.zone.id() !== r.zoneId) return;
        var c = rs.cache;
        if (!c || c.runId !== r.id || c.waveIndex !== r.waveIndex || c.path !== waveFile(r) || !c.lines) return;

        var seq = view(r, c.lines).seq;
        var i;
        for (i = 0; i < seq.length; i++) {
            if (!isSent(r, seq[i].key)) break;
        }
        if (i >= seq.length) return;
        var line = seq[i];

        var round = ld().currentRound(r, S.WaveStep.Attack);
        if (round && has(round.expected, line.key)) {
            // Refused or failed before its send: the Attack step pauses.
            if (has(round.results, line.key)) return;
            // Its send step has not run yet; never start it twice.
            repace(params);
            return;
        }

        var base = null;
        for (var j = i - 1; j >= 0; j--) {
            var prev = r.lines && has(r.lines, seq[j].key) ? r.lines[seq[j].key] : null;
            if (prev && prev.sentAt !== null) { base = prev.sentAt; break; }
        }
        var gapMs = typeof line.timeMs === 'number' ? line.timeMs : 0;
        if (base !== null && now() < base + gapMs) {
            repace(params);
            return;
        }

        if (!round) round = ld().startRound(r, S.WaveStep.Attack, []);
        var def = lineDef(line);
        var send = def.send;
        var runId = r.id;
        var key = line.key;
        // The marker is saved before the packet goes out, so a reload right
        // after the send still knows the line went out. A send that made no
        // host call (NOT_SENT) gives the marker back, so the line is sent in
        // a fresh round instead of being taken for one that went out.
        def.send = function (b) {
            var cur = st().run();
            var was = null;
            if (cur && cur.id === runId) {
                var rec = lineRec(cur, key);
                if (rec.sentAt === null) {
                    was = { sentOnce: rec.sentOnce };
                    rec.sentAt = now();
                    rec.sentOnce = true;
                    st().save();
                    S.kernel.log(CATEGORY, 'attack line ' + ld().who(null, key, line.name) + ' sent ' +
                        (base === null ? 'first' : (rec.sentAt - base) + ' ms after the previous') +
                        ' (file: ' + line.timeMs + ')');
                }
            }
            var res = send(b);
            if (was && res === S.core.actions.NOT_SENT) {
                var c = st().run();
                if (c && c.id === runId) {
                    var back = lineRec(c, key);
                    back.sentAt = null;
                    back.sentOnce = was.sentOnce;
                    back.notSent = (back.notSent || 0) + 1;
                    st().save();
                    S.kernel.log(CATEGORY, 'attack line ' + ld().who(null, key, line.name) + ' not sent (nothing went out)');
                }
            }
            return res;
        };
        ld().attempt(round, key, def, function (result, cur) {
            // A line has no loader mark, so the round drops unseen; it is put
            // back here for resolveSent, which tells "not seen" from a failure.
            if (result.unseen === true && has(round.results, key)) round.results[key].unseen = true;
            if (result.status !== S.ActionResult.Verified) return;
            lineRec(cur, key).seen = true;
            st().save();
        });
        if (i < seq.length - 1) repace(params);
    }

    // ---- Start check ----------------------------------------------------------

    // withCamps: camps are looked up on the viewed zone, which is right only
    // while the template's map is viewed; without them validate skips the
    // camp checks.
    function fighterCtx(inv, withCamps) {
        var fighters = {};
        var byKey = (inv && inv.byKey) || {};
        for (var k in byKey) {
            if (!has(byKey, k)) continue;
            var g = byKey[k];
            fighters[k] = { name: g.name, cls: g.cls, capacity: g.capacity, army: g.army };
        }
        var ctx = {
            fighters: fighters,
            isElite:  S.core.army.isElite,
            classOf:  function (a) { return S.core.army.classOf(a); },
            total:    S.core.army.total
        };
        if (withCamps) {
            ctx.camp = function (grid) {
                var b = S.core.buildings.byGrid(grid);
                return b ? { enemy: S.core.buildings.isEnemy(b) } : null;
            };
        }
        return ctx;
    }

    function sortProblems(out, label, problems) {
        for (var i = 0; i < problems.length; i++) {
            var p = problems[i];
            var copy = { code: p.code, fatal: p.fatal, key: p.key, file: label, message: label + ': ' + p.message };
            if (p.fatal) out.problems.push(copy);
            else out.warnings.push(copy);
        }
    }

    // File name of a battle file path, for the start check messages.
    function fileNameOf(path) {
        var t = S.modules.adventures.templates;
        return t && t.fileName ? t.fileName(path) : String(path);
    }

    // Reads the template's loadout and waves fresh and checks them against
    // the island as it is now. Returns { ok, problems (fatal), warnings,
    // loadoutKeys, loadoutNames, listOk }; loadoutKeys and loadoutNames
    // ({ key: name } of the loadout generals, for display) are null when the
    // loadout cannot be read. Template step entries are no files: the steps
    // registry checks them in their place in the list, against the loadout
    // and the generals each later wave names. listOk false means the specialist list lost entries or could not
    // be read, so the general problems of this check are not facts.
    // opts (optional): camps === false leaves out the camp checks (the map
    // is not viewed); fighters === false also skips the general checks (the
    // generals may be away), so only the files and the loadout keys count.
    function check(rec, opts) {
        var o = opts || {};
        var fighters = o.fighters !== false;
        var camps = fighters && o.camps !== false;
        var out = { ok: false, problems: [], warnings: [], loadoutKeys: null, loadoutNames: null, listOk: true };
        var inv = S.core.army.inventory();
        // A list that cannot be read at all sets listOk false. The fighter read
        // can also work while the final sweep fails, which leaves only listRead
        // false, so both flags must hold for the check to count as complete.
        out.listOk = !fighters || (inv.listOk !== false && inv.listRead !== false);
        if (camps) S.core.buildings.invalidate();
        var ctx = fighterCtx(inv, camps);

        var lo = S.core.battles.load(rec.loadout);
        sortProblems(out, 'loadout', lo.problems);
        if (lo.ok) {
            if (fighters) sortProblems(out, 'loadout', S.core.battles.validate(lo.lines, ctx));
            out.loadoutKeys = S.core.battles.loadoutKeys(lo.lines);
        }

        var steps = sp();
        if (lo.ok && steps) out.loadoutNames = steps.namesOf(lo.lines);
        var waves = rec.waves || [];
        var count = steps ? steps.waveCount(waves) : waves.length;
        if (!count) {
            out.problems.push({ code: S.BattleProblem.Empty, fatal: true, key: null, file: 'template',
                message: 'template: no wave files' });
        }
        // General keys of each battle file by entry index, so a Send home
        // row can be checked against the waves after it.
        var keysAt = {};
        for (var w = 0; w < waves.length; w++) {
            if (steps ? !steps.isWave(waves[w]) : typeof waves[w] !== 'string') {
                if (!steps) {
                    out.problems.push({ code: S.BattleProblem.BadLine, fatal: true, key: null, file: 'template',
                        message: 'template: row ' + (w + 1) + ' is a template step this build cannot run' });
                }
                continue;
            }
            var label = steps ? steps.rowLabel(waves, w) : 'wave ' + (w + 1);
            var file = S.core.battles.load(steps ? steps.fileOf(waves[w]) : waves[w]);
            sortProblems(out, label, file.problems);
            if (!file.ok) continue;
            keysAt[w] = S.core.battles.loadoutKeys(file.lines);
            if (fighters) sortProblems(out, label, S.core.battles.validate(file.lines, ctx));
            if (out.loadoutKeys) sortProblems(out, label, S.core.battles.notInLoadout(file.lines, out.loadoutKeys));
        }
        if (steps) {
            var seq = steps.checkSequence(waves, {
                loadoutKeys: out.loadoutKeys,
                names:       out.loadoutNames || {},
                waveKeys:    function (i) { return has(keysAt, i) ? keysAt[i] : null; },
                fileName:    fileNameOf,
                adventure:   rec.adventure
            });
            for (var q = 0; q < seq.length; q++) sortProblems(out, steps.rowLabel(waves, seq[q].index), [seq[q]]);
        }

        out.ok = out.problems.length === 0 && out.loadoutKeys !== null;
        var mode = !fighters ? 'files only' : (camps ? 'generals and camps' : 'generals, no camps');
        S.kernel.log(CATEGORY, 'start check "' + rec.label + '" (' + mode + '): ' + (count + 1) +
            ' files, ' + out.problems.length + ' fatal, ' + out.warnings.length + ' warnings');
        return out;
    }

    S.modules.adventures.executor = {
        PACE_ACTION:       PACE_ACTION,
        GATE_MISSING_MS:   GATE_MISSING_MS,
        SETTLE_QUIET_MS:   SETTLE_QUIET_MS,
        SETTLE_MAX_MS:     SETTLE_MAX_MS,
        PACE_MS:           PACE_MS,
        check:             check,
        plan:              plan,
        advance:           advance,
        pace:              pace,
        linesFor:          linesFor,
        attackCount:       attackCount
    };

    // The kernel queue file runs before every module on each load, so this
    // registers into a fresh action table and never replaces a handler.
    S.kernel.queue.action(PACE_ACTION, pace);

}(Steward));
