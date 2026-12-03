/*
 * Zone-generation modes for tests that reach the epoch or the home gate.
 *
 * The zone helpers may or may not provide epoch(), homeHold() and
 * isHomeReady() depending on the branch, so a test picks its mode explicitly:
 *
 *   var ZG = require('../stubs/zonegen');
 *   var restore = ZG.degraded(S);              // no epoch, home always ready
 *   var restore = ZG.ready(S);                 // real epoch, home always ready
 *   var p = ZG.provider(S, game, { settleMs: 20000 });
 *   p.bump();                                  // force a map-jump bump
 *   p.restore();
 *
 * degraded() removes epoch() and installs homeHold() answering null and
 * isHomeReady() answering true for any options, so zone.homeRead() and
 * zone.homeRefusal() apply the plain view rule (home viewed is home ready, no
 * settle). ready() installs the same two stand-ins and leaves epoch() as it
 * is. provider() installs a stand-in of the real contract: epoch() reads
 * zone.view through the read engine first (as the real one does, so
 * reentrancy is exercised), bumps its counter when gi.mCurrentPlayerZone
 * turns null or becomes another object, and homeHold(opts) answers null only
 * once the settle time has passed since the arrival; with opts.settled ===
 * false (the loaded level) it skips the settle-time check. Each mode returns
 * a restore that puts the originals back.
 */

'use strict';

var NAMES = ['epoch', 'homeHold', 'isHomeReady'];

function save(zone) {
    var saved = {};
    NAMES.forEach(function (n) {
        saved[n] = { had: Object.prototype.hasOwnProperty.call(zone, n), fn: zone[n] };
    });
    return saved;
}

function put(zone, saved) {
    NAMES.forEach(function (n) {
        if (saved[n].had) zone[n] = saved[n].fn;
        else delete zone[n];
    });
}

// Home ready at once, at any level.
function installReady(zone) {
    zone.homeHold = function () { return null; };
    zone.isHomeReady = function () { return true; };
}

function degraded(S) {
    var zone = S.core.zone;
    var saved = save(zone);
    delete zone.epoch;
    installReady(zone);
    return function restore() { put(zone, saved); };
}

function ready(S) {
    var zone = S.core.zone;
    var saved = save(zone);
    installReady(zone);
    return function restore() { put(zone, saved); };
}

function provider(S, game, opts) {
    opts = opts || {};
    var zone = S.core.zone;
    var saved = save(zone);
    var T = S.kernel.TIMEOUTS;
    var addedSettle = false;
    if (typeof T.HOME_SETTLE_MS !== 'number') {
        if (typeof opts.settleMs !== 'number') throw new Error('zonegen.provider: settleMs required without HOME_SETTLE_MS');
        T.HOME_SETTLE_MS = opts.settleMs;
        addedSettle = true;
    }

    var count = 0;
    var lastZone = game.gi.mCurrentPlayerZone || null;
    var arrivedAt = lastZone ? S.kernel.now() : null;

    function epoch() {
        S.kernel.read.get('zone.view');
        var cur = game.gi.mCurrentPlayerZone || null;
        if (cur !== lastZone) {
            count++;
            lastZone = cur;
            arrivedAt = cur ? S.kernel.now() : null;
        }
        return count;
    }

    function bump() {
        count++;
        arrivedAt = S.kernel.now();
        return count;
    }

    function homeHold(hopts) {
        epoch();
        if (!game.gi.mCurrentPlayerZone) return 'zone loading';
        if (typeof game.gi.isOnHomzone === 'function' && !game.gi.isOnHomzone()) return 'not on the home island';
        if (hopts && hopts.settled === false) return null;
        if (arrivedAt === null || S.kernel.now() - arrivedAt < S.kernel.TIMEOUTS.HOME_SETTLE_MS) return 'home settling';
        return null;
    }

    zone.epoch = epoch;
    zone.homeHold = homeHold;
    zone.isHomeReady = function () { return homeHold() === null; };

    return {
        epoch: epoch,
        bump: bump,
        restore: function () {
            put(zone, saved);
            if (addedSettle) delete T.HOME_SETTLE_MS;
        }
    };
}

module.exports = { degraded: degraded, ready: ready, provider: provider };
