/*
 * Mining vacancy evidence: when an empty deposit grid may get a mine.
 *
 * This is evidence about one grid, not a wait for the map to load: home
 * settling after a map jump belongs to the zone helpers, and a sighting is
 * only recorded on a pass where the home read was already ok. One sighting
 * is one occupancy read that was complete, agreed between the building list
 * and the grid lookup, and found the grid empty.
 *
 *   unguarded  a grid never seen occupied is confirmed after MIN_SIGHTINGS
 *              sightings on different scheduler ticks within one zone
 *              epoch. The second read guards against a one-pass glitch in
 *              which list and lookup both miss a building, and, without
 *              the zone helpers, against the first read after a return.
 *   guarded    a grid that held our mine (or any building) keeps its guard
 *              until the building is shown gone: the zone epoch must be a
 *              number (without the zone helpers a guard never lifts), the
 *              chain must stay in that one epoch, and BUILT_CONFIRM_MS must
 *              pass between its first sighting and the confirming one with
 *              no read in between showing the grid occupied. A mine does
 *              not vanish by itself, so its absence has to be sustained.
 *
 * The caller resets a grid's chain on any occupied, disagreeing or
 * unreadable read of it, and every chain on a pass whose readiness check
 * failed. A different epoch starts a new chain here. The confirming caller
 * re-reads the grid and the epoch right before it sends.
 *
 * Memory only: a script reload restarts every chain, which only delays a
 * build.
 *
 * Load order: under src/modules/mining/ after module.js (name order);
 * module.js reaches this file at call time through S.modules.mining.vacancy.
 * S.modules.mining.builds.clock (the clock tests replace) and
 * S.kernel.read.epoch are used at call time.
 */

(function (S) {

    'use strict';

    if (!S.modules.mining) S.modules.mining = {};

    // Two sightings on two ticks: one read can miss a building, two
    // agreeing reads a tick apart are the evidence for an unguarded grid.
    var MIN_SIGHTINGS = 2;

    // A grid that held a building must read empty this long on a settled
    // home before its guard lifts. A half-filled building list right after
    // a return lasts seconds and sightings start only once home has settled,
    // so two minutes of agreeing empty reads (a dozen ticks) show the
    // building is really gone. Whole minutes keep the log text exact.
    var BUILT_CONFIRM_MS = 120000;

    var chains = {};    // String(grid) -> { first, tick, count, epoch }

    var api = {};

    // Records one empty sighting of a grid. tick is the scheduler tick of
    // the pass: a wake shares its tick, so one tick never counts twice, and
    // a pass without a numeric tick never advances a chain. guarded says the
    // grid holds a build guard and needs the sustained window.
    function sight(grid, tick, guarded) {
        var now = S.modules.mining.builds.clock();
        var ep = S.kernel.read.epoch();
        var key = String(grid);
        var c = chains[key];
        // Epochs compare raw: without the zone helpers null === null keeps an
        // unguarded chain, and 0 is a valid epoch. A clock that moved back
        // makes the window meaningless, so the chain starts again.
        if (!c || c.epoch !== ep || now < c.first) {
            chains[key] = { first: now, tick: tick, count: 1, epoch: ep };
            return { started: true, confirmed: false };
        }
        if (typeof tick === 'number' && tick !== c.tick) {
            c.tick = tick;
            c.count++;
        }
        var confirmed = c.count >= MIN_SIGHTINGS &&
            (!guarded || (typeof c.epoch === 'number' && now - c.first >= BUILT_CONFIRM_MS));
        return { started: false, confirmed: confirmed };
    }

    function reset(grid) {
        delete chains[String(grid)];
    }

    function resetAll() {
        chains = {};
    }

    // A copy, so a caller cannot change a chain.
    function entries() {
        var out = {};
        var k, c;
        for (k in chains) {
            if (!S.kernel.is.has(chains, k)) continue;
            c = chains[k];
            out[k] = { first: c.first, tick: c.tick, count: c.count, epoch: c.epoch };
        }
        return out;
    }

    api.MIN_SIGHTINGS    = MIN_SIGHTINGS;
    api.BUILT_CONFIRM_MS = BUILT_CONFIRM_MS;
    api.sight            = sight;
    api.reset            = reset;
    api.resetAll         = resetAll;
    api.entries          = entries;

    S.modules.mining.vacancy = api;

}(Steward));
