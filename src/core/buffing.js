/*
 * Buffing: the shared building-buff engine.
 *
 * A building buff is sent through S.core.actions with the def from
 * S.core.buffs.building(), so every apply is verified on the building
 * itself. An owner may pass another def (production: S.core.buffs.queueBuff).
 * An apply the client accepts but never shows still reports a send, so the
 * engine judges each outcome:
 *
 *   verified  clears the grid's hold and closes the breaker;
 *   unseen    holds the grid and counts a miss on the breaker, because
 *             the buff may have landed unseen and a second one would be
 *             wasted;
 *   failed    holds the grid, but does not count a miss;
 *   refused   logs at debug only (the def's own checks said no).
 *
 * create() returns an independent engine per owner: mines and masons
 * (mining) own one, timed production buildings (production) another, the
 * buffs a quest step asks for (quests) a third, so a run of unseen applies
 * pauses only the owner that sent them. Each engine keeps one
 * S.core.breaker instance and a map grid -> hold until, both memory only,
 * so a script reload resets them.
 *
 * The owners plan apart but share the buildings, and a queued apply shows
 * nothing on its building yet. So all engines share one map of claims
 * (grid -> engine and end time): eligible() claims the grid it says Ok to
 * and skips one another engine claimed, and an apply holds the claim until
 * it is judged. A claim runs out by itself, so a queue entry that was
 * dropped frees its grid again, and no engine takes over a live claim of
 * another one. An owner that starts its attempts itself asks claim() right
 * before the send and passes the result through judge(). A target that is not
 * a building, such as a deposit, is asked for by its grid with eligibleAt().
 *
 * Bundle slot: core, loads after breaker.js and before buffs.js. The top
 * level only assigns S.core.buffing; every other core (breaker, buffs,
 * buildings, actions) is used at call time.
 */

(function (S) {

    // A grid whose apply was not seen waits 30 min, so a buff that landed
    // unseen is not paid for twice.
    var HOLD_MS = 1800000;

    // How long a claim lasts without a renewal: longer than a queued apply
    // normally waits for its turn and is watched, short enough that a dropped
    // entry does not block its building for long.
    var CLAIM_MS = 120000;

    // grid -> { by: engine, until: end on S.kernel.now() }, for all engines.
    // The engines' breaker clocks may differ, so claims use the kernel's.
    var claims = {};

    // Whether an engine other than this one has a live claim on the grid.
    function claimedByOther(grid, engine) {
        var c = claims[grid];
        return !!c && c.by !== engine && c.until > S.kernel.now();
    }

    // Sets or renews the engine's claim; false while another one's stands.
    function setClaim(grid, engine, ms) {
        if (claimedByOther(grid, engine)) return false;
        claims[grid] = { by: engine, until: S.kernel.now() + ms };
        return true;
    }

    function releaseClaim(grid, engine) {
        if (claims[grid] && claims[grid].by === engine) delete claims[grid];
    }

    // The grids another script in this client is working on, as claims
    // { <grid>: true }. drunkenMiner sends no buffs, but a mine it is about
    // to stop or upgrade would waste a buff, so those grids start the pass
    // claimed and no phase touches them. Only the grids are skipped, not
    // the buff phase: drunkenMiner can stay busy for hours. Empty while
    // Settings lets steward run alongside it, and on a failed read.
    function foreignClaims() {
        var out = {};
        try {
            var grids = S.kernel.foreign.busyGrids();
            for (var i = 0; i < grids.length; i++) out[grids[i]] = true;
        } catch (e) {
            return {};
        }
        return out;
    }

    // opts: { category, label, missText, pausedText, resumeText, holdMs? }.
    // The texts go to the breaker's open/closed log lines.
    function create(opts) {
        var o = opts || {};
        var category = o.category || 'buffing';
        var holdMs   = o.holdMs > 0 ? o.holdMs : HOLD_MS;
        var holds    = {};             // grid -> hold until, on the breaker clock
        var engine   = {};             // the returned object, which its claims name

        var breaker = S.core.breaker.create({
            category:   category,
            label:      o.label,
            missText:   o.missText,
            pausedText: o.pausedText,
            resumeText: o.resumeText
        });

        // The live map, so callers and tests see holds as they change.
        function getHolds() {
            return holds;
        }

        // Claims the grid for this engine or renews its claim. False while
        // another engine's claim stands: a buff is on its way there.
        function claim(grid) {
            return setClaim(grid, engine, CLAIM_MS);
        }

        // S.BuffVerdict.Ok when the target on the grid may be used now, S.BuffVerdict.Skip to
        // try the next one, S.BuffVerdict.Stop when the breaker is open and no probe is due, so the
        // caller ends the whole pass. blockOf is an optional function that answers why
        // the target cannot take it, or null. The cheap per-target checks run
        // before admit(), because admit() spends the probe.
        // Ok claims the grid, so call it only right before the apply is queued.
        function eligibleAt(grid, assigned, blockOf) {
            if (grid === null || typeof grid === 'undefined') return S.BuffVerdict.Skip;
            if (assigned && assigned[grid]) return S.BuffVerdict.Skip;          // another phase claimed it
            if (holds[grid] > breaker.clock()) return S.BuffVerdict.Skip;       // last apply was not seen
            if (claimedByOther(grid, engine)) return S.BuffVerdict.Skip;        // another owner's buff is on its way
            if (typeof blockOf === 'function' && blockOf() !== null) return S.BuffVerdict.Skip;
            if (breaker.admit(1) === 0) return S.BuffVerdict.Stop;              // open and no probe due
            claim(grid);
            return S.BuffVerdict.Ok;
        }

        // eligibleAt for a production buff on a building. A caller that already read
        // the grid passes it as knownGrid, so the building is not read again.
        function eligible(b, assigned, knownGrid) {
            var grid = typeof knownGrid === 'number' ? knownGrid : S.core.buildings.grid(b);
            return eligibleAt(grid, assigned, function () { return S.core.buildings.buffBlock(b); });
        }

        // The function that judges the result of one buff attempt on the grid:
        // hold, breaker, claim and log line. For an owner that starts the
        // attempt itself; apply() uses it for its own. texts is for a target that is no
        // building: { target, buff, done }, what the log lines call the two, and the
        // whole line of a success.
        function judge(grid, bName, buffName, texts) {
            // Display text for log lines; the def and grids keep the raw keys.
            var bShown = texts ? texts.target : S.core.locale.buiNamed(bName);
            var fShown = texts ? texts.buff : S.core.locale.resNamed(buffName);
            return function (r) {
                var R = S.ActionResult;
                if (r.status === R.Verified || r.status === R.Refused) {
                    releaseClaim(grid, engine);
                } else if (r.status === R.Failed) {
                    // The buff may have landed unseen, so the other owners
                    // leave the building alone as long as this one does.
                    setClaim(grid, engine, holdMs);
                }
                if (r.status === R.Verified && r.sends > 0) {
                    delete holds[grid];
                    breaker.verify(bShown + ' grid ' + grid);
                    if (texts) S.kernel.log(category, texts.done);
                    else S.kernel.log(category, 'buffed', bShown, 'on grid', grid, 'with', fShown);
                } else if (r.status === R.Failed && r.unseen) {
                    holds[grid] = breaker.clock() + holdMs;
                    breaker.miss();
                    S.kernel.warn(category, fShown, 'on', bShown, 'grid', grid,
                                  'was not seen to apply — holding the grid');
                } else if (r.status === R.Failed) {
                    // The send itself failed: hold the grid, but only an
                    // unseen apply counts towards the breaker.
                    holds[grid] = breaker.clock() + holdMs;
                    S.kernel.warn(category, fShown, 'on', bShown, 'grid', grid,
                                  'failed:', r.reason, '— holding the grid');
                } else if (r.status === R.Refused) {
                    S.kernel.debug(category, fShown, 'on', bShown, 'grid', grid,
                                   'refused:', r.reason);
                }
            };
        }

        // Sends one verified apply. onResult(r) gets the action result after
        // the engine has judged it. False when the attempt could not start, or
        // when another engine claimed the grid while this apply waited in the
        // queue: then nothing is held or counted, onResult is not called, and
        // the owner's next pass plans the building again. def is the action to
        // send when it is not the ordinary building buff.
        function apply(grid, bName, buffName, workyard, onResult, def) {
            var bShown = S.core.locale.buiNamed(bName);
            var fShown = S.core.locale.resNamed(buffName);
            if (!claim(grid)) {
                S.kernel.log(category, fShown, 'on', bShown, 'grid', grid,
                             'not sent: another buff is on its way there, left for a later pass');
                return false;
            }
            var judged = judge(grid, bName, buffName);
            function onDone(r) {
                judged(r);
                if (typeof onResult === 'function') onResult(r);
            }

            if (!S.core.actions.attempt(
                    def || S.core.buffs.building(buffName, grid, bName, workyard), onDone)) {
                releaseClaim(grid, engine);
                S.kernel.error(category, 'could not start buff', fShown, 'on', bShown,
                               'grid', grid);
                return false;
            }
            return true;
        }

        engine.HOLD_MS  = holdMs;
        engine.breaker  = breaker;
        engine.holds    = getHolds;
        engine.claim    = claim;
        engine.eligible = eligible;
        engine.eligibleAt = eligibleAt;
        engine.judge    = judge;
        engine.apply    = apply;
        return engine;
    }

    S.core.buffing = {
        HOLD_MS:       HOLD_MS,
        CLAIM_MS:      CLAIM_MS,
        create:        create,
        foreignClaims: foreignClaims
    };

}(Steward));
