/*
 * Trip home after a problem pause of an adventure run (setting pauseHome).
 *
 * A run that pauses on a problem away from home leaves the client on the
 * adventure island, and every home-only module (explorers, geologists,
 * mining, production) waits for the home island meanwhile. With the setting
 * on, such a pause takes the client home once, so those modules work again
 * while the run waits for the user.
 *
 * A problem pause is any pause but the user's own Pause and a template Pause
 * step, derived from the RunPause enum, so a new pause reason counts too. A
 * pause raised while home is viewed needs no trip. The end-of-map pack
 * pauses are included: the troops the pack could not raise stay on the
 * island whether or not the client views it, and the map's timer runs on
 * either way, so the trip loses nothing and Resume packs them as before.
 *
 * The attempt is bounded: one visit at once, one more after away's JUMP_MS,
 * and it gives up JUMP_RETRY_MS after it began. away.jump() is not used: it
 * visits without a limit and writes the run's busy record and send marks,
 * which a paused run must leave as they are. The run stays Paused with its
 * reason and message throughout; Resume clears the record and does not
 * travel back, the user views the island first. The record lives on the run
 * (run.json), so a reload carries on within the same bound, and one pause
 * gets one attempt.
 *
 * Bundle slot: module file; top level only assigns
 * S.modules.adventures.pauseHome; state, away and settings are read at call
 * time.
 */

(function (S) {
    'use strict';

    if (!S.modules.adventures) S.modules.adventures = {};

    var MAX_VISITS = 2;     // the first visit and one more after away's JUMP_MS

    var CATEGORY = 'adventures';

    function st() {
        return S.modules.adventures.state;
    }

    function aw() {
        return S.modules.adventures.away;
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

    // Every pause but the user's own and a planned one is a problem.
    function isProblem(reason) {
        return reason !== S.RunPause.User && reason !== S.RunPause.Planned;
    }

    function enabled() {
        var a = S.modules.adventures;
        return typeof a.pauseHomeOn === 'function' && a.pauseHomeOn() === true;
    }

    // The record of a new attempt for a pause with this reason, or null when
    // the setting is off, the pause is no problem or home is already viewed.
    function arm(reason) {
        if (!enabled() || !isProblem(reason) || S.core.zone.isHome() === true) return null;
        return { reason: reason, since: now(), sentAt: null, visits: 0 };
    }

    function wants(r) {
        return !!r && r.status === S.RunStatus.Paused && S.kernel.is.plainObject(r.pauseHome);
    }

    function end(r) {
        r.pauseHome = null;
        st().save();
    }

    // One pass of the attempt: done once home is loaded, given up at the
    // deadline, otherwise a visit when one is due.
    function plan() {
        var r = st().run();
        if (!wants(r)) return;
        try {
            var p = r.pauseHome;
            var name = st().nameOf(S.RunPause, p.reason);
            // The loaded level of the one home rule: the trip ends once home
            // is up, the settle is the home modules' own wait.
            if (S.core.zone.homeRefusal({ settled: false }) === null) {
                log('pause: home loaded; home modules resume, the run stays paused (' + name + ')');
                end(r);
                return;
            }
            if (now() - p.since >= aw().JUMP_RETRY_MS) {
                warn('pause: home not loaded within ' + S.kernel.text.minText(aw().JUMP_RETRY_MS) +
                    '; no further visit, the run stays paused');
                end(r);
                return;
            }
            var homeId = S.core.zone.homeId();
            if (typeof homeId !== 'number') return;    // the deadline still ends the attempt
            var first = p.sentAt === null;
            if (!first && !(p.visits < MAX_VISITS && now() - p.sentAt >= aw().JUMP_MS)) return;
            p.visits++;
            p.sentAt = now();
            st().save();
            if (first) {
                log('pause: returning home (' + name + '), visiting zone ' + homeId);
            } else {
                log('pause: home not loaded after ' + Math.round(aw().JUMP_MS / 1000) + ' s, visiting again');
            }
            if (!S.core.zone.visit(homeId)) warn('pause: cannot visit zone ' + homeId);
        } catch (e) {
            S.kernel.error(CATEGORY, st().label() + ': pause home threw:', e);
        }
    }

    S.modules.adventures.pauseHome = {
        MAX_VISITS: MAX_VISITS,
        isProblem:  isProblem,
        arm:        arm,
        wants:      wants,
        plan:       plan
    };

}(Steward));
