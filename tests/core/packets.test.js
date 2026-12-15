'use strict';

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var airfs = require('../stubs/airfs');
var specStubs = require('../stubs/specialists');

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

// ---- send journal ----------------------------------------------------------

// A booted bundle with the clock the test moves and an in-memory disk, for
// the journal report and its dump file.
function journalBoot(clock) {
    var fs = airfs.make();
    var H = harness.boot({
        sections: ['kernel', 'core'],
        host: { air: fs.air },
        now: function () { return clock.T; }
    });
    H.host.game.gi.mCurrentViewedZoneID = 5;
    var sent = AC.wire(H);
    return { H: H, K: H.Steward.kernel, S: H.Steward, P: H.Steward.core.packets, sent: sent, fs: fs };
}

function packetLogs(b) {
    return b.H.logs().filter(function (l) { return l.category === 'packets'; });
}

function sendJournalFiles(b) {
    return Object.keys(b.fs.disk).filter(function (k) {
        return /\/steward\/dumps\/sendjournal-[A-Za-z0-9_-]+-\d+\.json$/.test(k);
    });
}

t.test('sendAction, sendMessage, sendTo and noteSend each add one journal entry', function () {
    var clock = { T: 1000 };
    var b = journalBoot(clock);
    var K = b.S.SendKind;
    b.K._currentModule = 'mining';
    b.P.sendAction(7, 1, 2, 3, null);
    clock.T = 1100;
    b.P.sendMessage(1175, 42);
    clock.T = 1200;
    b.P.sendTo(1050, 77, null);
    clock.T = 1300;
    b.P.noteSend({ kind: K.Upgrade, zone: 9, args: 'grid=12' });
    b.K._currentModule = null;
    var j = b.P.journalEntries();
    t.assert.strictEqual(j.length, 4);
    t.assert.deepStrictEqual(
        [j[0].at, j[0].module, j[0].kind, j[0].id, j[0].zone, j[0].args],
        [1000, 'mining', K.Action, 7, 5, 'p=1,2,3 data=none']);
    t.assert.deepStrictEqual(
        [j[1].at, j[1].module, j[1].kind, j[1].id, j[1].zone, j[1].args],
        [1100, 'mining', K.Message, 1175, 5, 'data=42']);
    t.assert.deepStrictEqual(
        [j[2].at, j[2].kind, j[2].id, j[2].zone, j[2].args],
        [1200, K.Message, 1050, 77, 'data=none']);
    t.assert.deepStrictEqual(
        [j[3].at, j[3].kind, j[3].id, j[3].zone, j[3].args],
        [1300, K.Upgrade, null, 9, 'grid=12']);
    t.assert.strictEqual(b.P.lastSent(null).at, 1300);
});

t.test('the journal module equals the lastSent key and is null for an untagged send', function () {
    var b = journalBoot({ T: 50 });
    b.K._currentModule = 'geologists';
    b.P.sendAction(1);
    b.K._currentModule = null;
    b.P.sendAction(2);
    var j = b.P.journalEntries();
    t.assert.strictEqual(j[0].module, 'geologists');
    t.assert.strictEqual(j[1].module, null);
    t.assert.strictEqual(b.P.lastSent('geologists').moduleId, null);
});

t.test('an unavailable host or a refused sendTo adds no journal entry', function () {
    var b = journalBoot({ T: 9 });
    t.assert.strictEqual(b.P.sendTo(1, NaN, {}), false);
    t.assert.strictEqual(b.P.sendTo(1, undefined, {}), false);
    delete b.H.host.game.gi.SendServerAction;
    t.assert.strictEqual(b.P.sendAction(7), false);
    delete b.H.host.game.gi.mClientMessages.SendMessagetoServer;
    t.assert.strictEqual(b.P.sendMessage(1, {}), false);
    t.assert.strictEqual(b.P.journalEntries().length, 0);
});

t.test('VO data shows as its type, never its fields', function () {
    var b = journalBoot({ T: 9 });
    b.P.sendMessage(1175, { value: 5000, secret: 'text' });
    b.P.sendAction(7, 0, 0, 0, { name: 'mail body' });
    t.assert.strictEqual(b.P.sendMessage(1176, 'plain text'), false);
    var j = b.P.journalEntries();
    t.assert.strictEqual(j.length, 2);
    t.assert.strictEqual(j[0].args, 'data=object');
    t.assert.strictEqual(j[1].args, 'p=0,0,0 data=object');
    t.assert.ok(JSON.stringify(j).indexOf('mail body') === -1);
    t.assert.ok(JSON.stringify(j).indexOf('5000') === -1);
});

function packetWarns(b) {
    return b.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'packets'; });
}

t.test('sendAction refuses string data, NaN and string params without a host call or journal entry', function () {
    var b = journalBoot({ T: 9 });
    t.assert.strictEqual(b.P.sendAction(61, 0, 5, 1, 'abc'), false);
    t.assert.strictEqual(b.P.sendAction(61, NaN, 5, 1, null), false);
    t.assert.strictEqual(b.P.sendAction(61, 0, '5', 1, null), false);
    t.assert.strictEqual(b.P.sendAction(NaN, 0, 5, 1, null), false);
    t.assert.strictEqual(b.sent.actions.length, 0);
    t.assert.strictEqual(b.P.journalEntries().length, 0);
    t.assert.strictEqual(b.P.lastSent(), null);
    t.assert.strictEqual(packetWarns(b).length, 4);
});

t.test('sendMessage and sendTo refuse string or boolean data', function () {
    var b = journalBoot({ T: 9 });
    t.assert.strictEqual(b.P.sendMessage(1176, 'text'), false);
    t.assert.strictEqual(b.P.sendMessage(1176, true), false);
    t.assert.strictEqual(b.P.sendTo(1176, 5, 'text'), false);
    t.assert.strictEqual(b.P.sendTo(1176, 5, false), false);
    t.assert.strictEqual(b.sent.messages.length, 0);
    t.assert.strictEqual(b.P.journalEntries().length, 0);
});

t.test('null, object and finite-number data still send', function () {
    var b = journalBoot({ T: 9 });
    var vo = { value: 1 };
    t.assert.strictEqual(b.P.sendAction(7, 1, 2, 3, vo), true);
    t.assert.strictEqual(b.P.sendAction(7), true);
    t.assert.strictEqual(b.P.sendMessage(1, null), true);
    t.assert.strictEqual(b.P.sendMessage(1, 42), true);
    t.assert.strictEqual(b.P.sendTo(1, 5, vo), true);
    t.assert.strictEqual(b.sent.actions.length, 2);
    t.assert.strictEqual(b.sent.messages.length, 3);
});

t.test('uidOk warns with field, typeof and a capped string sample', function () {
    var b = journalBoot({ T: 9 });
    var long = 'abcdefghijklmnopqrstuvwxyz0123456789ABCD';
    t.assert.deepStrictEqual(plainOf(b.P.uidOk('buffs', 'buff x', 'star-menu uid', { uniqueID1: 3, uniqueID2: 4 })),
        { id1: 3, id2: 4 });
    t.assert.strictEqual(b.P.uidOk('buffs', 'buff x', 'star-menu uid', long), null);
    t.assert.strictEqual(b.P.uidOk('buffs', 'buff x', 'star-menu uid', null), null);
    t.assert.strictEqual(b.P.uidOk('buffs', 'buff x', 'star-menu uid', 7), null);
    var w = b.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'buffs'; });
    t.assert.strictEqual(w.length, 3);
    var text = w[0].args.join(' ');
    t.assert.ok(text.indexOf('buff x: not sent, star-menu uid is no unique id object') !== -1);
    t.assert.ok(text.indexOf('string "abcdefghijklmnopqrstuvwx...') !== -1);
    t.assert.ok(text.indexOf('yz') === -1);
    t.assert.ok(w[1].args.join(' ').indexOf('(null)') !== -1);
    t.assert.ok(w[2].args.join(' ').indexOf('number 7') !== -1);
});

// ---- unique id parts and fresh ids -------------------------------------------

// A copy made in this realm, so deepStrictEqual compares plain objects.
function plainOf(v) {
    return v === null ? null : JSON.parse(JSON.stringify(v));
}

// An object whose uniqueID1/uniqueID2 getters count their reads.
function countedUid(id1, id2) {
    var reads = { id1: 0, id2: 0 };
    var o = {};
    Object.defineProperty(o, 'uniqueID1', { get: function () { reads.id1++; return id1; } });
    Object.defineProperty(o, 'uniqueID2', { get: function () { reads.id2++; return id2; } });
    return { uid: o, reads: reads };
}

t.test('uidParts accepts integer parts and rejects junk, reading each part once', function () {
    var b = journalBoot({ T: 9 });
    var c = countedUid(1402, 0);
    t.assert.deepStrictEqual(plainOf(b.P.uidParts(c.uid)), { id1: 1402, id2: 0 });
    t.assert.strictEqual(c.reads.id1, 1);
    t.assert.strictEqual(c.reads.id2, 1);
    t.assert.strictEqual(b.P.uidParts('object'), null);
    t.assert.strictEqual(b.P.uidParts(null), null);
    t.assert.strictEqual(b.P.uidParts(undefined), null);
    t.assert.strictEqual(b.P.uidParts({ toKeyString: function () { return 'k'; } }), null);
    t.assert.strictEqual(b.P.uidParts({ uniqueID1: 1.5, uniqueID2: 0 }), null);
    t.assert.strictEqual(b.P.uidParts({ uniqueID1: NaN, uniqueID2: 0 }), null);
    t.assert.strictEqual(b.P.uidParts({ uniqueID1: '1', uniqueID2: 0 }), null);
    t.assert.strictEqual(b.P.uidParts({ uniqueID1: 1, uniqueID2: Infinity }), null);
    var thrower = {};
    Object.defineProperty(thrower, 'uniqueID1', { get: function () { throw new Error('gone'); } });
    thrower.uniqueID2 = 0;
    t.assert.strictEqual(b.P.uidParts(thrower), null);
    // Silent: callers decide what a miss means.
    t.assert.strictEqual(b.H.logs().filter(function (l) { return l.level === 'warn'; }).length, 0);
});

t.test('uidKey reads toKeyString once and is null without a usable key', function () {
    var b = journalBoot({ T: 9 });
    var n = 0;
    t.assert.strictEqual(b.P.uidKey({ toKeyString: function () { n++; return 'k1'; } }), 'k1');
    t.assert.strictEqual(n, 1);
    t.assert.strictEqual(b.P.uidKey({ toKeyString: function () { return 7; } }), '7');
    t.assert.strictEqual(b.P.uidKey({ toKeyString: function () { return ''; } }), null);
    t.assert.strictEqual(b.P.uidKey({ toKeyString: function () { return null; } }), null);
    t.assert.strictEqual(b.P.uidKey({ toKeyString: function () { return undefined; } }), null);
    t.assert.strictEqual(b.P.uidKey({}), null);
    t.assert.strictEqual(b.P.uidKey('k1'), null);
    t.assert.strictEqual(b.P.uidKey(null), null);
    t.assert.throws(function () {
        b.P.uidKey({ toKeyString: function () { throw new Error('boom'); } });
    });
});

t.test('freshUid builds a new id with the same parts and logs the first build once', function () {
    var b = journalBoot({ T: 9 });
    var dbg = [];
    b.K.debug = function () { dbg.push(Array.prototype.slice.call(arguments).join(' ')); };
    var created = [];
    var cls = {
        Create: function (a, c) {
            created.push([a, c]);
            return { uniqueID1: a, uniqueID2: c };
        }
    };
    b.H.host.game.def = function (name) { return name === 'Communication.VO::dUniqueID' ? cls : null; };
    var read = { uniqueID1: 7, uniqueID2: 12 };
    var u = b.P.freshUid('buffs', 'buff x', b.P.uidParts(read));
    t.assert.ok(u && u !== read);
    t.assert.strictEqual(u.uniqueID1, 7);
    t.assert.strictEqual(u.uniqueID2, 12);
    t.assert.deepStrictEqual(created, [[7, 12]]);
    b.P.freshUid('buffs', 'buff x', { id1: 8, id2: 1 });
    var lines = dbg.filter(function (l) { return l.indexOf('fresh unique id built via dUniqueID.Create') !== -1; });
    t.assert.strictEqual(lines.length, 1);
    t.assert.ok(lines[0].indexOf('7_12') !== -1);
});

t.test('freshUid is null with a warning when the id cannot be built', function () {
    var cases = [
        function () { return null; },
        function () { return {}; },
        function () { return { Create: function () { return 'object'; } }; },
        function () { return { Create: function (a, c) { return { uniqueID1: a + 1, uniqueID2: c }; } }; },
        function () { return { Create: function () { throw new Error('boom'); } }; },
        function () { throw new Error('no def'); }
    ];
    cases.forEach(function (defOf, i) {
        var b = journalBoot({ T: 9 });
        b.H.host.game.def = function () { return defOf(); };
        t.assert.strictEqual(b.P.freshUid('quests', 'claim q', { id1: 1, id2: 2 }), null, 'case ' + i);
        var w = b.H.logs().filter(function (l) { return l.level === 'warn' && l.category === 'quests'; });
        t.assert.strictEqual(w.length, 1, 'case ' + i);
        t.assert.ok(w[0].args.join(' ').indexOf('claim q: not sent, could not build a fresh unique id') !== -1);
    });
});

t.test('send data is journaled by its one typeof: object, number, none; a string is refused', function () {
    var b = journalBoot({ T: 9 });
    t.assert.strictEqual(b.P.sendAction(61, 0, 5, 1, { uniqueID1: 1, uniqueID2: 2 }), true);
    t.assert.strictEqual(b.P.sendAction(61, 0, 5, 1, 42), true);
    t.assert.strictEqual(b.P.sendAction(61, 0, 5, 1, null), true);
    t.assert.strictEqual(b.P.sendAction(61, 0, 5, 1, 'object'), false);
    t.assert.strictEqual(b.P.sendMessage(100, { type: 1 }), true);
    t.assert.strictEqual(b.P.sendMessage(100, 'object'), false);
    var j = b.P.journalEntries().map(function (e) { return e.args; });
    t.assert.deepStrictEqual(plainOf(j), ['p=0,5,1 data=object', 'p=0,5,1 data=42', 'p=0,5,1 data=none', 'data=object']);
    t.assert.strictEqual(b.sent.actions.length, 3);
    t.assert.strictEqual(b.sent.messages.length, 1);
});

t.test('a missing send member warns, returns false and journals nothing', function () {
    var b = journalBoot({ T: 9 });
    specStubs.flipAfter(b.H.host.game.gi, 'SendServerAction', 0);
    t.assert.strictEqual(b.P.sendAction(61, 0, 5, 1, null), false);
    specStubs.flipAfter(b.H.host.game.gi.mClientMessages, 'SendMessagetoServer', 0);
    t.assert.strictEqual(b.P.sendMessage(100, null), false);
    t.assert.strictEqual(b.P.journalEntries().length, 0);
    var w = packetWarns(b).map(function (l) { return l.args.join(' '); });
    t.assert.ok(w[0].indexOf('SendServerAction unavailable') !== -1);
    t.assert.ok(w[1].indexOf('SendMessagetoServer unavailable') !== -1);
});

t.test('each send guard reads its member once and still sends when it vanishes after', function () {
    var b = journalBoot({ T: 9 });
    var fa = specStubs.flipAfter(b.H.host.game.gi, 'SendServerAction', 1);
    t.assert.strictEqual(b.P.sendAction(61, 0, 5, 1, null), true);
    t.assert.strictEqual(fa.reads(), 1);
    var fm = specStubs.flipAfter(b.H.host.game.gi.mClientMessages, 'SendMessagetoServer', 1);
    t.assert.strictEqual(b.P.sendMessage(100, null), true);
    t.assert.strictEqual(fm.reads(), 1);
    t.assert.strictEqual(b.sent.actions.length, 1);
    t.assert.strictEqual(b.sent.messages.length, 1);
});

t.test('a no-arg noteSend stamps and adds a kind-null entry', function () {
    var b = journalBoot({ T: 31 });
    b.K._currentModule = 'geologists';
    b.P.noteSend();
    b.K._currentModule = null;
    var j = b.P.journalEntries();
    t.assert.strictEqual(j.length, 1);
    t.assert.deepStrictEqual(
        [j[0].at, j[0].module, j[0].kind, j[0].id, j[0].zone, j[0].args, j[0].label],
        [31, 'geologists', null, null, null, '', null]);
    t.assert.strictEqual(b.P.lastSent('adventures').at, 31);
});

t.test('a journalOnly entry is journaled but not stamped', function () {
    var b = journalBoot({ T: 31 });
    b.P.noteSend({ kind: b.S.SendKind.Visit, zone: 9, journalOnly: true });
    t.assert.strictEqual(b.P.journalEntries().length, 1);
    t.assert.strictEqual(b.P.lastSent(null), null);
});

t.test('the journal holds at most JOURNAL_MAX entries, newest kept', function () {
    var clock = { T: 1000 };
    var b = journalBoot(clock);
    var max = b.P.JOURNAL_MAX;
    for (var i = 0; i < max + 25; i++) b.P.sendAction(i);
    var j = b.P.journalEntries();
    t.assert.strictEqual(j.length, max);
    t.assert.strictEqual(j[0].id, 25);
    t.assert.strictEqual(j[max - 1].id, max + 24);
});

t.test('entries older than JOURNAL_WINDOW_MS are dropped', function () {
    var clock = { T: 1000 };
    var b = journalBoot(clock);
    b.P.sendAction(1);
    clock.T = 1000 + b.P.JOURNAL_WINDOW_MS;
    t.assert.strictEqual(b.P.journalEntries().length, 1);
    clock.T += 1;
    t.assert.strictEqual(b.P.journalEntries().length, 0);
    b.P.sendAction(2);
    t.assert.strictEqual(b.P.journalEntries().map(function (e) { return e.id; }).join(','), '2');
});

t.test('journalEntries returns a copy', function () {
    var b = journalBoot({ T: 5 });
    b.P.sendAction(1);
    b.P.journalEntries().length = 0;
    t.assert.strictEqual(b.P.journalEntries().length, 1);
});

t.test('the label of the running action send is recorded and cleared afterwards', function () {
    var b = journalBoot({ T: 5 });
    var A = b.S.core.actions;
    var ok = A.attempt({
        label: 'my act', category: 'testcat', timeoutMs: 1,
        send: function () { return b.P.sendAction(7, 1, 0, 0, null); },
        check: function () { return true; }
    }, function () {});
    t.assert.strictEqual(ok, true);
    AC.drive(b.H, { max: 5 });
    b.P.sendAction(8);
    var j = b.P.journalEntries();
    t.assert.strictEqual(j[0].id, 7);
    t.assert.strictEqual(j[0].label, 'my act');
    t.assert.strictEqual(j[1].label, null);
    t.assert.strictEqual(A.sendingLabel(), null);
});

t.test('a throwing clock during noteSend still lets the host call happen', function () {
    var b = journalBoot({ T: 5 });
    b.K.now = function () { throw new Error('clock'); };
    t.assert.strictEqual(b.P.sendAction(7, 1, 2, 3, null), true);
    t.assert.strictEqual(b.P.sendMessage(1175, null), true);
    t.assert.strictEqual(b.sent.actions.length, 1);
    t.assert.strictEqual(b.sent.messages.length, 1);
});

t.test('reportJournal writes a header, one line per send, a footer and the dump', function () {
    var clock = { T: 1000000 };
    var b = journalBoot(clock);
    b.K._currentModule = 'mining';
    b.P.sendAction(7, 1, 2, 3, null);
    b.K._currentModule = null;
    clock.T += 250;
    b.P.sendMessage(1175, { value: 1 });
    clock.T += 250;
    b.H.clearLogs();
    var res = b.P.reportJournal('test');
    var logs = packetLogs(b);
    t.assert.strictEqual(logs.length, 4);
    logs.forEach(function (l) { t.assert.strictEqual(l.level, 'warn'); });
    var text = logs.map(function (l) { return l.args.join(' '); });
    t.assert.ok(/^send journal \(test\): 2 send\(s\) in the 300 s before \d\d:\d\d:\d\d\.\d{3}; connection flag \w+/.test(text[0]), text[0]);
    t.assert.ok(/^ {2}\d\d:\d\d:\d\d\.\d{3} -500 ms \(\+0 ms\) mining \S*Action id 7 zone 5 p=1,2,3 data=none$/.test(text[1]), text[1]);
    t.assert.ok(/^ {2}\d\d:\d\d:\d\d\.\d{3} -250 ms \(\+250 ms\) untagged \S*Message id 1175 zone 5 data=object$/.test(text[2]), text[2]);
    t.assert.ok(/^send journal written: .*steward\/dumps\/sendjournal-5-1000500\.json$/.test(text[3]), text[3]);

    var found = sendJournalFiles(b);
    t.assert.strictEqual(found.length, 1);
    t.assert.strictEqual(res.count, 2);
    t.assert.strictEqual(res.ok, true);
    t.assert.strictEqual(res.path, found[0]);
    var doc = JSON.parse(b.fs.disk[found[0]]);
    t.assert.strictEqual(doc.kind, 'sendjournal');
    t.assert.strictEqual(doc.reason, 'test');
    t.assert.strictEqual(doc.at, 1000500);
    t.assert.strictEqual(doc.windowMs, b.P.JOURNAL_WINDOW_MS);
    t.assert.strictEqual(doc.max, b.P.JOURNAL_MAX);
    t.assert.strictEqual(doc.entries.length, 2);
    t.assert.strictEqual(doc.entries[0].at, 1000000);
    t.assert.strictEqual(doc.entries[0].ageMs, 500);
    t.assert.strictEqual(doc.entries[0].gapMs, 0);
    t.assert.strictEqual(doc.entries[0].module, 'mining');
    t.assert.strictEqual(doc.entries[0].id, 7);
    t.assert.strictEqual(doc.entries[0].args, 'p=1,2,3 data=none');
    t.assert.strictEqual(doc.entries[1].gapMs, 250);
    t.assert.strictEqual(doc.entries[1].module, null);
    t.assert.strictEqual(doc.entries[1].args, 'data=object');
});

t.test('reportJournal at an earlier time and the log level are honoured', function () {
    var clock = { T: 1000 };
    var b = journalBoot(clock);
    b.P.sendAction(7);
    clock.T = 5000;
    b.H.clearLogs();
    b.P.reportJournal('on request', { level: 'log', at: 1400 });
    var logs = packetLogs(b);
    t.assert.ok(logs.length >= 2);
    logs.forEach(function (l) { t.assert.strictEqual(l.level, 'log'); });
    t.assert.ok(/ -400 ms /.test(logs[1].args.join(' ')), logs[1].args.join(' '));
});

t.test('an empty journal emits one line and writes no file', function () {
    var b = journalBoot({ T: 1000000 });
    b.H.clearLogs();
    var res = b.P.reportJournal('connection lost');
    var logs = packetLogs(b);
    t.assert.strictEqual(logs.length, 1);
    t.assert.ok(/^send journal \(connection lost\): no sends in the 300 s before \d\d:\d\d:\d\d\.\d{3}$/.test(logs[0].args.join(' ')), logs[0].args.join(' '));
    t.assert.strictEqual(sendJournalFiles(b).length, 0);
    t.assert.strictEqual(res.count, 0);
    t.assert.strictEqual(res.path, null);
});

t.test('reportJournal logs the failure when the dump cannot be written', function () {
    var b = journalBoot({ T: 1000 });
    b.P.sendAction(7);
    b.K.files.stewardDir = function () { return null; };
    b.H.clearLogs();
    var res = b.P.reportJournal('test');
    var logs = packetLogs(b).map(function (l) { return l.args.join(' '); });
    t.assert.ok(/^send journal not written: /.test(logs[logs.length - 1]), logs[logs.length - 1]);
    t.assert.strictEqual(res.count, 1);
    t.assert.strictEqual(res.ok, false);
    t.assert.strictEqual(res.path, null);
    t.assert.strictEqual(b.sent.actions.length, 1);
});

t.test('reportJournal records a lost connection flag in the header and the dump', function () {
    var b = journalBoot({ T: 1000 });
    b.P.sendAction(7);
    b.H.host.game.gi.mConnectionLost = true;
    b.H.clearLogs();
    b.P.reportJournal('test');
    var header = packetLogs(b)[0].args.join(' ');
    t.assert.ok(/connection flag boolean=true$/.test(header), header);
    var found = sendJournalFiles(b);
    t.assert.strictEqual(found.length, 1);
    t.assert.deepStrictEqual(JSON.parse(b.fs.disk[found[0]]).connectionFlag, { type: 'boolean', value: true });
});

t.test('reportJournal reads the connection flag through S.core.zone', function () {
    var b = journalBoot({ T: 1000 });
    var Z = b.S.core.zone;
    var orig = Z.connectionFlag;
    Z.connectionFlag = function () { return { type: 'string', value: null }; };
    try {
        b.P.sendAction(7);
        b.H.clearLogs();
        b.P.reportJournal('test');
        var header = packetLogs(b)[0].args.join(' ');
        t.assert.ok(/connection flag string$/.test(header), header);
    } finally {
        Z.connectionFlag = orig;
    }
});

t.test('sendAction journals the viewed zone from S.core.zone.id', function () {
    var b = journalBoot({ T: 1000 });
    var Z = b.S.core.zone;
    var orig = Z.id;
    Z.id = function () { return 42; };
    try {
        b.P.sendAction(7);
        t.assert.strictEqual(b.P.journalEntries()[0].zone, 42);
    } finally {
        Z.id = orig;
    }
});
