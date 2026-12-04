/*
 * Mining sighting chains: evidence about one grid gathered over several
 * passes before the module acts on it. One chain implementation serves two
 * questions, each with its own instance and its own private chains.
 *
 * A chain counts sightings of one grid on different scheduler ticks. It
 * starts again when the zone epoch differs (raw compare), when the clock
 * moved back, or, where the instance sets a gap limit, when the last
 * sighting is older than that limit. It is confirmed after MIN_SIGHTINGS
 * ticks and, when the caller asks for the window, once WINDOW_MS has passed
 * since its first sighting. The caller resets a grid's chain on any read
 * that contradicts the evidence, so a confirmed chain means no such read
 * came in between.
 *
 * vacancy: when an empty deposit grid may get a mine.
 *
 *   This is evidence about one grid, not a wait for the map to load: home
 *   settling after a map jump belongs to the zone helpers, and a sighting is
 *   only recorded on a pass where the home read was already ok. One sighting
 *   is one occupancy read that was complete, agreed between the building
 *   list and the grid lookup, and found the grid empty.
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
 *   The caller resets a grid's chain on any occupied, disagreeing or
 *   unreadable read of it, and every chain on a pass whose readiness check
 *   failed. The confirming caller re-reads the grid and the epoch right
 *   before it sends.
 *
 * lowDeposit: when a mine's deposit really is below the pause threshold.
 *
 *   One sighting is one low amount read on a deposit snapshot that agreed
 *   with the grid and the mine. A pause needs MIN_SIGHTINGS such reads on
 *   different ticks spread over CONFIRM_MS, with no high, refused or
 *   unreadable read of the grid in between (the caller resets on those).
 *   The first sighting keeps the caller's note (the first low amount) for
 *   the pause log line.
 *
 * Memory only: a script reload restarts every chain, which only delays a
 * build or a pause.
 *
 * Load order: under src/modules/mining/ after module.js (name order);
 * module.js reaches this file at call time through S.modules.mining.vacancy
 * and S.modules.mining.lowDeposit. S.modules.mining.builds.clock (the clock
 * tests replace) and S.kernel.read.epoch are used at call time.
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

    // A real deposit only falls between refills, so a low read repeats on
    // every later pass, while a bridge fault that returns a wrong amount
    // lasts seconds and does not survive two minutes of reads on separate
    // ticks. Waiting costs at most two minutes of mining a nearly empty
    // deposit. Whole minutes keep the log text exact.
    var PAUSE_CONFIRM_MS = 120000;

    // Two stray low reads an hour apart must not confirm each other. Passes
    // can stall while the queue is busy, so the gap allowed between two
    // sightings is wider than the window itself.
    var PAUSE_MAX_GAP_MS = 300000;

    // opts.minSightings   ticks needed before a chain can confirm
    // opts.windowMs       time from the first sighting a windowed check needs
    // opts.windowNeedsEpoch  a windowed check also needs a numeric epoch
    // opts.maxGapMs       a number restarts a chain whose last sighting is
    //                     older than this; null keeps it
    function createChain(opts) {
        var minSightings = opts.minSightings;
        var windowMs = opts.windowMs;
        var windowNeedsEpoch = opts.windowNeedsEpoch === true;
        var maxGapMs = opts.maxGapMs;

        var chains = {};    // String(grid) -> { first, last, tick, count, epoch, note }

        // Records one sighting of a grid. tick is the scheduler tick of the
        // pass: a wake shares its tick, so one tick never counts twice, and a
        // pass without a numeric tick never advances a chain. needWindow says
        // the confirmation also needs the time window. note is kept from the
        // sighting that starts a chain and returned with every later one.
        function sight(grid, tick, needWindow, note) {
            var now = S.modules.mining.builds.clock();
            var ep = S.kernel.read.epoch();
            var key = String(grid);
            var c = chains[key];
            // Epochs compare raw: without the zone helpers null === null keeps
            // a chain, and 0 is a valid epoch. A clock that moved back makes
            // the window meaningless, so the chain starts again.
            var started = !c || c.epoch !== ep || now < c.first ||
                (typeof maxGapMs === 'number' && now - c.last > maxGapMs);
            if (started) {
                c = { first: now, last: now, tick: tick, count: 1, epoch: ep, note: note };
                chains[key] = c;
            } else {
                if (typeof tick === 'number' && tick !== c.tick) {
                    c.tick = tick;
                    c.count++;
                }
                c.last = now;
            }
            var confirmed = c.count >= minSightings &&
                (!needWindow || ((!windowNeedsEpoch || typeof c.epoch === 'number') &&
                    now - c.first >= windowMs));
            return { started: started, confirmed: confirmed, count: c.count, first: c.first, note: c.note };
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

        return {
            MIN_SIGHTINGS: minSightings,
            WINDOW_MS:     windowMs,
            sight:         sight,
            reset:         reset,
            resetAll:      resetAll,
            entries:       entries
        };
    }

    var vacancy = createChain({
        minSightings: MIN_SIGHTINGS, windowMs: BUILT_CONFIRM_MS,
        windowNeedsEpoch: true, maxGapMs: null
    });
    vacancy.BUILT_CONFIRM_MS = vacancy.WINDOW_MS;

    // No epoch is needed for the window: pauses are planned only at home and
    // the module resets every chain on a pass that is not ready, so a null
    // epoch (no zone helpers) is safe; with the helpers a map jump still
    // restarts the chain through the epoch compare.
    var lowDeposit = createChain({
        minSightings: MIN_SIGHTINGS, windowMs: PAUSE_CONFIRM_MS,
        windowNeedsEpoch: false, maxGapMs: PAUSE_MAX_GAP_MS
    });
    lowDeposit.CONFIRM_MS = lowDeposit.WINDOW_MS;
    lowDeposit.MAX_GAP_MS = PAUSE_MAX_GAP_MS;

    S.modules.mining.vacancy    = vacancy;
    S.modules.mining.lowDeposit = lowDeposit;

}(Steward));
