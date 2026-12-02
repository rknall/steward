'use strict';

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');

// opts.noResponder leaves the host without game.createResponder.
function boot(opts) {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    H.host.game.gi.mCurrentViewedZoneID = 5;
    if (!(opts && opts.noResponder)) {
        H.host.game.createResponder = function (onResult, onFault) {
            return { onResult: onResult, onFault: onFault };
        };
    }
    var sent = AC.wire(H);
    return { H: H, P: H.Steward.core.packets, sent: sent };
}

t.test('sendTo passes the given zone and payload', function () {
    var b = boot();
    var vo = { value: 1 };
    var resp = { tag: 'r' };
    t.assert.strictEqual(b.P.sendTo(1050, 77, vo, resp), true);
    t.assert.strictEqual(b.sent.messages.length, 1);
    t.assert.strictEqual(b.sent.messages[0].id, 1050);
    t.assert.strictEqual(b.sent.messages[0].zone, 77);
    t.assert.strictEqual(b.sent.messages[0].data, vo);
    t.assert.strictEqual(b.sent.messages[0].responder, resp);
});

t.test('sendTo refuses a non-number zone without a host call', function () {
    var b = boot();
    t.assert.strictEqual(b.P.sendTo(1, undefined, {}), false);
    t.assert.strictEqual(b.P.sendTo(1, '5', {}), false);
    t.assert.strictEqual(b.P.sendTo(1, NaN, {}), false);
    t.assert.strictEqual(b.P.sendTo(1, Infinity, {}), false);
    t.assert.strictEqual(b.sent.messages.length, 0);
});

t.test('sendTo returns false when the host call throws', function () {
    var b = boot();
    b.H.host.game.gi.mClientMessages.SendMessagetoServer = function () { throw new Error('boom'); };
    t.assert.strictEqual(b.P.sendTo(1, 5, {}), false);
});

t.test('sendMessage still uses the viewed zone', function () {
    var b = boot();
    t.assert.strictEqual(b.P.sendMessage(1175, { value: 5000 }), true);
    t.assert.strictEqual(b.sent.messages[0].zone, 5);
    t.assert.strictEqual(b.sent.messages[0].id, 1175);
    b.H.host.game.gi.mCurrentViewedZoneID = 9;
    b.P.sendMessage(1177, null);
    t.assert.strictEqual(b.sent.messages[1].zone, 9);
});

t.test('hostResponder is null without game.createResponder', function () {
    var b = boot({ noResponder: true });
    t.assert.strictEqual(b.P.hostResponder('x', function () {}, function () {}), null);
});

t.test('hostResponder returns the host responder', function () {
    var b = boot();
    var r = b.P.hostResponder('x', function () {}, function () {});
    t.assert.strictEqual(typeof r.onResult, 'function');
    t.assert.strictEqual(typeof r.onFault, 'function');
});

t.test('hostResponder is null when createResponder throws', function () {
    var b = boot();
    b.H.host.game.createResponder = function () { throw new Error('boom'); };
    t.assert.strictEqual(b.P.hostResponder('x', function () {}, function () {}), null);
});

t.test('sendState starts unsent and unanswered', function () {
    var b = boot();
    var ss = b.P.sendState();
    t.assert.strictEqual(ss.sent, false);
    t.assert.strictEqual(ss.seq, 0);
    t.assert.strictEqual(ss.ack, 0);
    t.assert.strictEqual(b.P.answered(ss), false);
});

t.test('trackedResponder bumps seq and acks only the latest send', function () {
    var b = boot();
    var ss = b.P.sendState();
    var r1 = b.P.trackedResponder(ss, 'x', 'first');
    t.assert.strictEqual(ss.sent, true);
    t.assert.strictEqual(ss.seq, 1);
    var r2 = b.P.trackedResponder(ss, 'x', 'second');
    t.assert.strictEqual(ss.seq, 2);

    r1.onResult({});
    t.assert.strictEqual(ss.ack, 0);
    t.assert.strictEqual(b.P.answered(ss), false);

    r2.onResult({});
    t.assert.strictEqual(ss.ack, 2);
    t.assert.strictEqual(b.P.answered(ss), true);

    b.P.trackedResponder(ss, 'x', 'third');
    t.assert.strictEqual(b.P.answered(ss), false);
});

t.test('trackedResponder passes the result arguments to onData for the latest send only', function () {
    var b = boot();
    var ss = b.P.sendState();
    var got = [];
    var r1 = b.P.trackedResponder(ss, 'x', 'first', function (e, d) { got.push(['1', e, d]); });
    var r2 = b.P.trackedResponder(ss, 'x', 'second', function (e, d) { got.push(['2', e, d]); });
    r1.onResult('e1', 'd1');
    t.assert.strictEqual(got.length, 0);
    r2.onResult('e2', 'd2');
    t.assert.strictEqual(got.length, 1);
    t.assert.strictEqual(got[0][0], '2');
    t.assert.strictEqual(got[0][1], 'e2');
    t.assert.strictEqual(got[0][2], 'd2');
});

t.test('trackedResponder does not let a throwing onData escape', function () {
    var b = boot();
    var ss = b.P.sendState();
    var r = b.P.trackedResponder(ss, 'x', 'send', function () { throw new Error('boom'); });
    r.onResult({}, {});
    t.assert.strictEqual(b.P.answered(ss), true);
});

t.test('trackedResponder fault does not ack or call onData', function () {
    var b = boot();
    var ss = b.P.sendState();
    var called = false;
    var r = b.P.trackedResponder(ss, 'x', 'send', function () { called = true; });
    r.onFault({ fault: true });
    t.assert.strictEqual(ss.ack, 0);
    t.assert.strictEqual(called, false);
    t.assert.strictEqual(b.P.answered(ss), false);
});

t.test('trackedResponder without a host responder still counts the send', function () {
    var b = boot({ noResponder: true });
    var ss = b.P.sendState();
    t.assert.strictEqual(b.P.trackedResponder(ss, 'x', 'send'), null);
    t.assert.strictEqual(ss.sent, true);
    t.assert.strictEqual(ss.seq, 1);
    t.assert.strictEqual(b.P.answered(ss), false);
});

// Send stamps. The bundle clock is set per test so a stamp reads back exactly.
function stampBoot(clock) {
    var H = harness.boot({ sections: ['kernel', 'core'], now: function () { return clock.T; } });
    H.host.game.gi.mCurrentViewedZoneID = 5;
    var sent = AC.wire(H);
    return { H: H, K: H.Steward.kernel, P: H.Steward.core.packets, sent: sent };
}

t.test('lastSent is null before any send', function () {
    var b = stampBoot({ T: 100 });
    t.assert.strictEqual(b.P.lastSent(null), null);
    t.assert.strictEqual(b.P.lastSent('adventures'), null);
});

t.test('a send under a module is reported to others and hidden from that module', function () {
    var clock = { T: 500 };
    var b = stampBoot(clock);
    b.K._currentModule = 'mining';
    t.assert.strictEqual(b.P.sendAction(7, 1, 2, 3, null), true);
    b.K._currentModule = null;
    var got = b.P.lastSent('adventures');
    t.assert.strictEqual(got.at, 500);
    t.assert.strictEqual(got.moduleId, 'mining');
    t.assert.strictEqual(b.P.lastSent('mining'), null);
});

t.test('an untagged send reports moduleId null', function () {
    var b = stampBoot({ T: 42 });
    b.P.sendMessage(1175, { value: 1 });
    var got = b.P.lastSent('adventures');
    t.assert.strictEqual(got.at, 42);
    t.assert.strictEqual(got.moduleId, null);
});

t.test('lastSent reports the latest send among the other modules', function () {
    var clock = { T: 10 };
    var b = stampBoot(clock);
    b.K._currentModule = 'mining';
    b.P.sendAction(1);
    clock.T = 20;
    b.K._currentModule = 'geologists';
    b.P.sendAction(1);
    b.K._currentModule = null;
    t.assert.strictEqual(b.P.lastSent('adventures').moduleId, 'geologists');
    t.assert.strictEqual(b.P.lastSent('geologists').moduleId, 'mining');
});

t.test('a throwing host call is still stamped', function () {
    var b = stampBoot({ T: 9 });
    b.H.host.game.gi.mClientMessages.SendMessagetoServer = function () { throw new Error('boom'); };
    t.assert.strictEqual(b.P.sendTo(1, 5, {}), false);
    t.assert.strictEqual(b.P.lastSent(null).at, 9);
});

t.test('a refused or impossible send is not stamped', function () {
    var b = stampBoot({ T: 9 });
    t.assert.strictEqual(b.P.sendTo(1, NaN, {}), false);
    t.assert.strictEqual(b.P.sendTo(1, undefined, {}), false);
    delete b.H.host.game.gi.SendServerAction;
    t.assert.strictEqual(b.P.sendAction(7), false);
    delete b.H.host.game.gi.mClientMessages.SendMessagetoServer;
    t.assert.strictEqual(b.P.sendMessage(1, {}), false);
    t.assert.strictEqual(b.P.lastSent(null), null);
});

t.test('a send made while the queue runs a tagged entry is tagged through runningModule', function () {
    var b = stampBoot({ T: 77 });
    b.K.queue.runningModule = function () { return 'quests'; };
    b.P.sendAction(7);
    t.assert.strictEqual(b.P.lastSent('adventures').moduleId, 'quests');
});

t.test('noteSend stamps a direct host send under the current module', function () {
    var b = stampBoot({ T: 31 });
    b.K._currentModule = 'geologists';
    b.P.noteSend();
    b.K._currentModule = null;
    var got = b.P.lastSent('adventures');
    t.assert.strictEqual(got.at, 31);
    t.assert.strictEqual(got.moduleId, 'geologists');
    t.assert.strictEqual(b.sent.actions.length, 0);
});
