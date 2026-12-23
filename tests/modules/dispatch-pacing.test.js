'use strict';

var fs   = require('fs');
var path = require('path');
var vm   = require('vm');

var t = require('../runner');
var harness = require('../harness');

var QUEUE_FILE = 'src/kernel/60_queue.js';
var QUEUE_SOURCE = fs.readFileSync(path.resolve(__dirname, '..', '..', QUEUE_FILE), 'utf8');
var DELAY = 1500;

// The harness replaces queue.add with a capture, which shows no timing. This
// rig re-runs the queue source over it and drives the paced polls with a fake
// clock. `events` holds what was sent and when, in ms from the drain.
function rig() {
    var START = 1000000;
    var clock = START;
    var timers = [];
    var events = [];
    var H = harness.boot({
        now: function () { return clock; },
        timers: { setTimeout: function (fn, ms) { timers.push({ fn: fn, at: clock + ms }); return timers.length; } }
    });
    vm.runInContext(QUEUE_SOURCE, H.ctx, { filename: QUEUE_FILE });
    timers.length = 0;   // boot timers of the scheduler and lifecycle
    H.host.game.gi.mCurrentViewedZoneID = 1;

    function note(what) { events.push(what + '@' + (clock - START)); }

    H.Steward.core.specialists.send = function () { note('send'); return true; };
    return {
        H: H,
        note: note,
        mount: function (z, specialists) {
            z.specialists(specialists).mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
            H.host.game.gi.mCurrentPlayerZone = z.zone;
        },
        // boot() registers the module's actions on the re-run queue.
        plan: function (id, settings) {
            H.settings.write(id, settings);
            H.module(id).boot();
            H.module(id).plan({ zone: { isHome: true } });
        },
        drain: function () {
            H.Steward.kernel.queue.drain();
            for (var n = 0; timers.length && n < 100; n++) {
                timers.sort(function (a, b) { return a.at - b.at; });
                var next = timers.shift();
                clock = next.at;
                next.fn();
            }
            return events;
        }
    };
}

// The classifier takes base type 1 for an explorer.
function explorers(H, n) {
    var list = [];
    for (var i = 1; i <= n; i++) list.push(H.specs.spec({ type: 1, name: 'x' + i, uid: 'e' + i }));
    return list;
}

function geologists(H, n) {
    var list = [];
    for (var i = 1; i <= n; i++) list.push(H.specs.geologist({ name: 'g' + i, uid: 'g' + i }));
    return list;
}

function explorerSettings(delay) {
    return { enabled: true, dispatchDelay: delay };
}

function geologistSettings(delay, max) {
    return { enabled: true, dispatchDelay: delay, deposits: { IronOre: { enabled: true, max: max } } };
}

t.test('explorers: every send of a check is one delay after the one before it', function () {
    var R = rig();
    R.mount(R.H.zone.zone(), explorers(R.H, 3));
    R.plan('explorers', explorerSettings(DELAY));
    t.assert.deepStrictEqual(R.drain(), ['send@0', 'send@1500', 'send@3000']);
});

t.test('geologists: every send of a check is one delay after the one before it', function () {
    var R = rig();
    R.mount(R.H.zone.zone().deposits('IronOre', []), geologists(R.H, 3));
    R.plan('geologists', geologistSettings(DELAY, 3));
    t.assert.deepStrictEqual(R.drain(), ['send@0', 'send@1500', 'send@3000']);
});

t.test('geologists: a removal and the sends after it are all one delay apart', function () {
    var R = rig();
    var H = R.H;
    var z = H.zone.zone();
    z.building(H.zone.building({ name: 'DepletedIronOre', grid: 7 }));
    z.deposits('IronOre', []);
    R.mount(z, geologists(H, 2));
    H.host.game.gi.isOnHomzone = function () { return true; };
    z.zone.SendDestructBuildingCommand = function () { R.note('remove'); };
    H.Steward.core.construction.homeRead = function () { return H.Steward.kernel.read.ok({ home: true }, 1); };
    var s = geologistSettings(DELAY, 2);
    s.removeDepleted = true;
    R.plan('geologists', s);
    t.assert.deepStrictEqual(R.drain(), ['remove@0', 'send@1500', 'send@3000']);
});

t.test('a single explorer send still holds the next module\'s send for one delay', function () {
    var R = rig();
    R.mount(R.H.zone.zone().deposits('IronOre', []), explorers(R.H, 1).concat(geologists(R.H, 1)));
    R.plan('explorers', explorerSettings(DELAY));
    R.plan('geologists', geologistSettings(DELAY, 1));
    t.assert.deepStrictEqual(R.drain(), ['send@0', 'send@1500']);
});

t.test('a delay setting of 0 still sends without a pause', function () {
    var R = rig();
    R.mount(R.H.zone.zone(), explorers(R.H, 3));
    R.plan('explorers', explorerSettings(0));
    t.assert.deepStrictEqual(R.drain(), ['send@0', 'send@0', 'send@0']);
});
