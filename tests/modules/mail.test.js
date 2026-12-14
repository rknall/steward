'use strict';

// The mail module opens the inbox types the user switched on through
// S.core.mail. Each test boots the full bundle with the mail host fakes on
// the home island, primes one header snapshot and calls plan() the way the
// scheduler would, then plays the queued attempts and header requests with
// M.drive. The module clock is the stub clock, so a test moves time with
// M.advance.

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var MS = require('../stubs/mail');

var assert = t.assert;

var DISMISS = 1201;
var HOME = { zone: { isHome: true, homeReady: true } };
var AWAY = { zone: { isHome: false } };

// opts.inbox: headers to prime, opts.settings: stored module settings.
function boot(opts) {
    opts = opts || {};
    var H = harness.boot();
    AC.wire(H);
    var M = MS.install(H);
    var S = H.Steward;
    S.modules.mail.now = function () { return M.t; };
    if (opts.settings) H.settings.write('mail', opts.settings);
    if (opts.inbox) M.prime(opts.inbox);
    H.clearLogs();
    H.clearQueued();
    return { H: H, S: S, M: M, mod: H.module('mail'), api: S.core.mail };
}

// Arrays built inside the vm context are not reference-equal to ours.
function plain(v) {
    return JSON.parse(JSON.stringify(v));
}

function on() {
    var kinds = {};
    for (var i = 0; i < arguments.length; i++) kinds[arguments[i]] = true;
    return { enabled: true, kinds: kinds };
}

function sentIds(b) {
    return b.M.sentOf(DISMISS).map(function (m) { return m.data.mailsIDs_collection.items.join(','); });
}

// The inbox the host would answer with once the given ids are gone.
function without(list, gone) {
    return function () {
        return list.filter(function (h) { return gone.indexOf(h.id) < 0; });
    };
}

function lines(b, level) {
    return b.H.logs().filter(function (l) {
        return l.category === 'mail' && (!level || l.level === level);
    }).map(function (l) { return l.args.join(' '); });
}

function warnedOpen(b) {
    return lines(b, 'warn').filter(function (x) { return x.indexOf('could not open') >= 0; });
}

function mixedInbox(b) {
    return [
        b.M.mail(1, 6),
        b.M.mail(2, 8),
        b.M.mail(3, 0),
        b.M.mail(4, 1),
        b.M.mail(5, 99)
    ];
}

t.test('defaults: enabled on, every type off, module idle', function () {
    var b = boot({ inbox: [MS.mail(1, 6), MS.mail(2, 8), MS.mail(3, 9)] });
    var s = b.mod && b.S.modules.mail.readSettings();
    assert.ok(b.mod, 'the module is registered');
    assert.strictEqual(s.enabled, true);
    assert.deepEqual(JSON.parse(JSON.stringify(s.kinds)), {});
    assert.deepEqual(plain(b.S.modules.mail.kindsOn()), []);
    assert.deepEqual(plain(b.S.modules.mail.picked()), []);
    assert.strictEqual(b.mod.isReady(HOME), false);
    b.mod.plan();
    b.M.drive();
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);
    assert.strictEqual(b.H.queued().length, 0, 'an idle module does not even ask for headers');
});

t.test('boot stores the defaults so the tile switch exists', function () {
    var b = boot();
    assert.strictEqual(b.H.settings.read('mail'), null);
    b.mod.boot();
    var stored = b.H.settings.read('mail');
    assert.strictEqual(stored.enabled, true);
    assert.deepEqual(JSON.parse(JSON.stringify(stored.kinds)), {});

    // A stored value always wins over the default.
    b = boot({ settings: { enabled: false, kinds: { MailKindLoot: true } } });
    b.mod.boot();
    assert.strictEqual(b.H.settings.read('mail').enabled, false);
    assert.strictEqual(b.H.settings.read('mail').kinds.MailKindLoot, true);
});

t.test('the enabled switch off stops the module', function () {
    var b = boot({ inbox: [MS.mail(1, 6)], settings: { enabled: false, kinds: { MailKindLoot: true } } });
    assert.deepEqual(plain(b.S.modules.mail.kindsOn()), []);
    assert.deepEqual(plain(b.S.modules.mail.picked()), ['MailKindLoot'], 'the type choice is kept');
    assert.strictEqual(b.mod.isReady(HOME), false);
    b.mod.plan();
    b.M.drive();
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);
});

t.test('off the home island it is not ready', function () {
    var b = boot({ inbox: [MS.mail(1, 6)], settings: on('MailKindLoot') });
    assert.strictEqual(b.mod.isReady(HOME), true);
    assert.strictEqual(b.mod.isReady(AWAY), false);
    assert.strictEqual(b.mod.isReady({}), false);
    assert.strictEqual(b.mod.homeOnly, true);
});

t.test('one type on dismisses only that type', function () {
    var b = boot({ settings: on('MailKindLoot') });
    var inbox = mixedInbox(b);
    b.M.prime(inbox);
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, [1]) });
    assert.deepEqual(sentIds(b), ['1']);
});

t.test('adventure shipments have their own switch', function () {
    var b = boot({ settings: on('MailKindAdventureLoot') });
    var inbox = [b.M.mail(1, 46)];
    b.M.prime(inbox);
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive();
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);

    b = boot({ settings: on('MailKindAdventureShipment') });
    inbox = [b.M.mail(1, 46)];
    b.M.prime(inbox);
    b.H.clearLogs();
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, [1]) });
    assert.deepEqual(sentIds(b), ['1']);
    var info = lines(b, 'log').join(' | ');
    assert.ok(info.indexOf('collected mail 1: AdventureShipment (type 46)') >= 0, info);
});

t.test('a verified mail logs type, raw type and sender id only', function () {
    var b = boot({ settings: on('MailKindLoot') });
    var inbox = mixedInbox(b);
    b.M.prime(inbox);
    b.H.clearLogs();
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, [1]) });
    var info = lines(b, 'log');
    assert.ok(info.indexOf('collected mail 1: Loot (type 6), sender 901') >= 0, info.join(' | '));
    b.H.logs().forEach(function (l) {
        var text = l.args.join(' ');
        assert.ok(text.indexOf('Sender 1') < 0, 'no sender name: ' + text);
        assert.ok(text.indexOf('Subject 1') < 0, 'no subject: ' + text);
    });
});

t.test('battle reports on deletes them even when the collect check refuses', function () {
    var b = boot({ settings: on('MailKindAdventureMessage') });
    var inbox = [b.M.mail(2, 8), b.M.mail(3, 29), b.M.mail(4, 6)];
    b.M.notCollectable[2] = true;
    b.M.notCollectable[3] = true;
    b.M.prime(inbox);
    b.H.clearLogs();
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, [2, 3]) });
    assert.deepEqual(sentIds(b), ['2,3']);
    var info = lines(b, 'log');
    assert.ok(info.indexOf('deleted mail 2: AdventureMessage (type 8), sender 902') >= 0, info.join(' | '));
    assert.ok(info.indexOf('deleted mail 3: AdventureMessage (type 29), sender 903') >= 0, info.join(' | '));
});

t.test('gifts on collects a gift', function () {
    var b = boot({ settings: on('MailKindGift') });
    var inbox = [b.M.mail(1, 9), b.M.mail(2, 6)];
    b.M.prime(inbox);
    b.H.clearLogs();
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, [1]) });
    assert.deepEqual(sentIds(b), ['1']);
    assert.ok(lines(b, 'log').indexOf('collected mail 1: Gift (type 9), sender 901') >= 0);
});

t.test('stored switches for trades, invites or player mails are ignored', function () {
    var b = boot({
        settings: on('MailKindTrade', 'MailKindTradeResult', 'MailKindInvite', 'MailKindPlayer', 'MailKindUnknown')
    });
    assert.deepEqual(plain(b.S.modules.mail.picked()), []);
    assert.deepEqual(plain(b.S.modules.mail.kindsOn()), []);
    var inbox = [b.M.mail(1, 1), b.M.mail(2, 4), b.M.mail(3, 23), b.M.mail(4, 0), b.M.mail(5, 99)];
    b.M.prime(inbox);
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, []) });
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);

    // With Loot on as well, only the loot goes.
    var s = on('MailKindTrade', 'MailKindPlayer', 'MailKindLoot');
    b.H.settings.write('mail', s);
    inbox.push(b.M.mail(6, 6));
    b.M.advance(70000);
    b.M.prime(inbox);
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, [6]) });
    assert.deepEqual(sentIds(b), ['6']);
});

t.test('nothing is sent on a notReady, unreadable or partial read', function () {
    // notReady: no header answer yet, so plan only asks for one.
    var b = boot({ settings: on('MailKindLoot') });
    assert.strictEqual(b.api.headers().state, 'notReady');
    b.mod.plan();
    assert.strictEqual(b.H.queued().length, 1);
    assert.strictEqual(b.H.queued()[0].name, b.api.STEP_HEADERS);
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);

    // unreadable: the header request faulted.
    b.M.drive({ max: 1 });
    b.M.fault();
    assert.strictEqual(b.api.headers().state, 'unreadable');
    b.H.clearQueued();
    b.M.advance(20000);
    b.mod.plan();
    b.M.drive({ max: 1 });
    b.M.fault();
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);

    // partial: one header lost its id, so a mail may hide in the gap.
    b = boot({ settings: on('MailKindLoot') });
    b.M.prime([b.M.mail(1, 6), { type: 6 }]);
    assert.strictEqual(b.api.headers().state, 'partial');
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive();
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);
});

t.test('a stale snapshot asks for a header read first', function () {
    var b = boot({ inbox: [MS.mail(1, 6)], settings: on('MailKindLoot') });
    b.M.advance(b.S.modules.mail.POLL_MS + 5000);
    b.mod.plan();
    var q = b.H.queued();
    assert.strictEqual(q.length, 1);
    assert.strictEqual(q[0].name, b.api.STEP_HEADERS);
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);

    // Once the fresh answer is in, the next plan dismisses.
    b.M.drive({ inbox: function () { return [b.M.mail(1, 6)]; } });
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: function () { return []; } });
    assert.deepEqual(sentIds(b), ['1']);
});

t.test('the mail window open holds the module without a warning', function () {
    var b = boot({ inbox: [MS.mail(1, 6)], settings: on('MailKindLoot') });
    b.M.setWindow({ visible: true });
    b.mod.plan();
    b.M.drive({ inbox: function () { return [b.M.mail(1, 6)]; } });
    assert.strictEqual(b.M.sentOf(DISMISS).length, 0);
    assert.strictEqual(b.mod.isReady(HOME), false);
    assert.strictEqual(b.S.modules.mail.status().hold, b.api.HELD);
    assert.strictEqual(lines(b, 'warn').length, 0, lines(b, 'warn').join(' | '));

    b.M.setWindow({ visible: false });
    b.M.advance(b.S.modules.mail.HOLD_MS - 1);
    assert.strictEqual(b.mod.isReady(HOME), false, 'still held just before the hold ends');
    b.M.advance(1);
    assert.strictEqual(b.mod.isReady(HOME), true);
    assert.strictEqual(b.S.modules.mail.status().hold, null);
});

t.test('a retry refused for a hold is a hold, not a warning', function () {
    var b = boot({ inbox: [MS.mail(1, 6)], settings: on('MailKindLoot') });
    b.mod.plan();
    // The mail stays listed, so the def retries; the player opens the mail
    // window after the first send, and the retry's precheck refuses.
    b.M.drive({
        inbox: function () { return [b.M.mail(1, 6)]; },
        onStep: function () {
            if (b.M.sentOf(DISMISS).length >= 1) b.M.window.visible = true;
        }
    });
    assert.strictEqual(b.M.sentOf(DISMISS).length, 1);
    // Core actions log their own one-off warns for a window opened between
    // send and retry; only the module's warning would mean it parked the mail.
    assert.strictEqual(warnedOpen(b).length, 0, lines(b, 'warn').join(' | '));
    assert.strictEqual(b.S.modules.mail.status().hold, b.api.HELD);
    assert.strictEqual(b.mod.isReady(HOME), false);
});

t.test('an uncollectable mail is parked and does not block the others', function () {
    var b = boot({ settings: on('MailKindLoot') });
    var inbox = [b.M.mail(1, 6), b.M.mail(2, 6), b.M.mail(3, 6)];
    b.M.notCollectable[1] = true;
    b.M.prime(inbox);
    b.H.clearLogs();
    b.H.clearQueued();
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, [2, 3]) });
    assert.deepEqual(sentIds(b), ['2,3']);
    var skipped = function () {
        return lines(b, 'debug').filter(function (x) { return x.indexOf('mail 1 (Loot type 6) skipped') === 0; });
    };
    assert.strictEqual(skipped().length, 1);

    // Within RETRY_MS the parked id is not checked again.
    var rest = function () { return [b.M.mail(1, 6)]; };
    b.M.advance(b.S.modules.mail.POLL_MS + 5000);
    b.mod.plan();
    b.M.drive({ inbox: rest });
    b.mod.plan();
    b.M.drive({ inbox: rest });
    assert.strictEqual(skipped().length, 1);
    assert.strictEqual(b.M.sentOf(DISMISS).length, 1);

    // After RETRY_MS it is looked at again, and parked once more.
    b.M.advance(b.S.modules.mail.RETRY_MS);
    b.mod.plan();
    b.M.drive({ inbox: rest });
    b.mod.plan();
    b.M.drive({ inbox: rest });
    assert.strictEqual(skipped().length, 2);
    assert.strictEqual(b.M.sentOf(DISMISS).length, 1);
});

t.test('a batch holds at most BATCH_MAX ids', function () {
    var b = boot({ settings: on('MailKindLoot') });
    var inbox = [];
    var all = [];
    for (var i = 1; i <= 12; i++) {
        inbox.push(b.M.mail(i, 6));
        all.push(i);
    }
    b.M.prime(inbox);
    b.H.clearQueued();
    b.mod.plan();
    var first = all.slice(0, b.S.modules.mail.BATCH_MAX);
    b.M.drive({ inbox: without(inbox, first) });
    assert.strictEqual(b.S.modules.mail.BATCH_MAX, 10);
    assert.deepEqual(sentIds(b), [first.join(',')]);

    // The rest goes with the next plan.
    b.mod.plan();
    b.M.drive({ inbox: without(inbox, all) });
    assert.deepEqual(sentIds(b), [first.join(','), '11,12']);
});

t.test('a mail that stays in the inbox is parked with a warning', function () {
    var b = boot({ inbox: [MS.mail(1, 6)], settings: on('MailKindLoot') });
    var stays = function () { return [b.M.mail(1, 6)]; };
    b.mod.plan();
    b.M.drive({ inbox: stays });
    assert.strictEqual(warnedOpen(b).length, 1, lines(b).join(' | '));
    assert.ok(warnedOpen(b)[0].indexOf('retry in 600 s') >= 0);
    var sends = b.M.sentOf(DISMISS).length;
    assert.ok(sends >= 1);
    assert.strictEqual(b.S.modules.mail.status().hold, null);

    b.M.advance(b.S.modules.mail.POLL_MS + 5000);
    b.mod.plan();
    b.M.drive({ inbox: stays });
    b.mod.plan();
    b.M.drive({ inbox: stays });
    assert.strictEqual(b.M.sentOf(DISMISS).length, sends, 'parked, not sent again');
});

t.test('every settings apply cancels queued work', function () {
    var b = boot({ settings: on('MailKindAdventureMessage') });
    var cancelled = [];
    b.S.kernel.queue.cancelByModule = function (id) { cancelled.push(id); };
    assert.strictEqual(typeof b.S.kernel.lifecycle.applySettings.mail, 'function');

    // A delete queued while the type was on must not run after the switch
    // went off.
    b.H.settings.write('mail', { enabled: true, kinds: {} });
    b.S.kernel.lifecycle.applySettings.mail();
    assert.deepEqual(cancelled, ['mail']);

    // Also with types still on.
    b.H.settings.write('mail', on('MailKindLoot'));
    b.S.modules.mail.applySettings();
    assert.deepEqual(cancelled, ['mail', 'mail']);
});
