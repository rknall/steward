'use strict';

// The Mail card on the Mail tab and the Overview tile.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');
var AC = require('../stubs/actions');
var MS = require('../stubs/mail');

var assert = t.assert;

function boot() {
    var H = harness.boot();
    jq.install(H);
    var sent = AC.wire(H);
    var M = MS.install(H);
    return { H: H, S: H.Steward, M: M, sent: sent };
}

function h(b) { return b.S.kernel.ui.helpers; }

function render(b) {
    var $el = b.H.ctx.$('<div>');
    b.S.modules.mail.render($el, h(b));
    return $el;
}

function tile(b) {
    return b.S.modules.mail.tiles(h(b))[0];
}

// Arrays built in the harness context differ in realm, so compare as text.
function sameLines(actual, expected) {
    assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected));
}

function setKinds(b, kinds, enabled) {
    // The dashboard reads the settings buffer, which keeps its first snapshot,
    // so change the buffer the way a switch does.
    var buf = b.S.kernel.ui.bufferedSettings('mail');
    buf.enabled = enabled !== false;
    buf.kinds = kinds;
}

// Cell texts of the table's row for the label.
function rowOf($el, name) {
    var $rows = $el.find('tbody tr');
    for (var i = 0; i < $rows.length; i++) {
        var $tds = $rows.eq(i).find('td');
        if ($tds.eq(0).text().indexOf(name) === 0) return $tds;
    }
    return null;
}

// Type numbers: 6 loot, 32 geologist, 7 adventure loot, 46 adventure shipment, 9 gift, 8 battle,
// 1 trade, 23 invite, 0 player.
t.test('every openable kind has a hand-written label', function () {
    var b = boot();
    var mod = b.S.modules.mail;
    var list = b.S.core.mail.openable();
    assert.ok(list.length > 0);
    for (var i = 0; i < list.length; i++) {
        assert.ok(mod.label(list[i].kind) !== list[i].kind, 'label for ' + list[i].kind);
        assert.ok(mod.label(list[i].kind).indexOf('MailKind') < 0);
    }
    assert.strictEqual(mod.label('MailKindMadeUp'), 'MailKindMadeUp');
});

function tabIdsOf(b, tab) {
    return b.S.kernel.registry.byTab(tab).map(function (m) { return m.id; });
}

t.test('the card is on the Mail tab and not on the Collect tab', function () {
    var b = boot();
    assert.ok(tabIdsOf(b, 'mail').indexOf('mail') >= 0);
    assert.ok(tabIdsOf(b, 'buildings').indexOf('mail') < 0);
    var sec = b.S.kernel.registry.get('mail').ui.section;
    assert.ok(typeof sec.side !== 'function');
});

t.test('rows list the collect types first and battle reports last', function () {
    var b = boot();
    var order = b.S.modules.mail.rows().map(function (r) { return b.S.modules.mail.label(r.kind); });
    sameLines(order, [
        'Loot and treasure finds', 'Geologist finds', 'Adventure loot',
        'Adventure shipments', 'Gifts', 'Battle reports'
    ]);
});

t.test('the card has one switch per openable kind and none for trades, invites or player mails', function () {
    var b = boot();
    b.M.prime([b.M.mail(1, 6), b.M.mail(2, 1), b.M.mail(3, 23), b.M.mail(4, 0)]);
    var $el = render(b);
    assert.strictEqual($el.find('tbody tr').length, b.S.core.mail.openable().length);
    assert.ok($el.text().indexOf('Trade') < 0 || $el.text().indexOf('Trades, invites') >= 0);
    assert.strictEqual(rowOf($el, 'Trade'), null);
    assert.strictEqual(rowOf($el, 'Invite'), null);
    assert.strictEqual(rowOf($el, 'Player'), null);
});

t.test('every switch is off on a fresh install', function () {
    var b = boot();
    b.M.prime([b.M.mail(1, 6)]);
    var $el = render(b);
    var $boxes = $el.find('tbody input');
    assert.strictEqual($boxes.length, b.S.core.mail.openable().length);
    for (var i = 0; i < $boxes.length; i++) {
        assert.ok(!$boxes.eq(i).prop('checked'), 'switch ' + i + ' off');
    }
});

t.test('a stored choice shows as on and stays editable while the module is off', function () {
    var b = boot();
    var K = b.S.MailKind;
    var kinds = {};
    kinds[K.Gift] = true;
    setKinds(b, kinds, false);
    b.M.prime([]);
    var $el = render(b);
    var $gift = rowOf($el, 'Gifts').eq(2).find('input');
    assert.ok($gift.prop('checked'));
    assert.ok(!$gift.prop('disabled'));
});

t.test('an adventure shipment counts on its own row', function () {
    var b = boot();
    b.M.prime([b.M.mail(1, 46), b.M.mail(2, 7)]);
    var $el = render(b);
    assert.strictEqual(rowOf($el, 'Adventure shipments').eq(1).text(), '1');
    assert.strictEqual(rowOf($el, 'Adventure loot').eq(1).text(), '1');
});

t.test('battle reports carry the Delete badge', function () {
    var b = boot();
    b.M.prime([]);
    var $el = render(b);
    assert.ok(rowOf($el, 'Battle reports').eq(0).find('.steward-b-tag').text() === 'Delete');
    assert.strictEqual(rowOf($el, 'Gifts').eq(0).find('.steward-b-tag').length, 0);
});

t.test('the card counts waiting mails per type and the meta sums them', function () {
    var b = boot();
    b.M.prime([b.M.mail(1, 6), b.M.mail(2, 25), b.M.mail(3, 9), b.M.mail(4, 8),
               b.M.mail(5, 1), b.M.mail(6, 0)]);
    var $el = render(b);
    assert.strictEqual(rowOf($el, 'Loot').eq(1).text(), '2');
    assert.strictEqual(rowOf($el, 'Geologist').eq(1).text(), '0');
    assert.strictEqual(rowOf($el, 'Gifts').eq(1).text(), '1');
    assert.strictEqual(rowOf($el, 'Battle reports').eq(1).text(), '1');
    assert.ok($el.text().indexOf('4 mails') >= 0, 'meta sums the row counts');
});

t.test('away from home shows dashes and the away box', function () {
    var b = boot();
    b.M.prime([b.M.mail(1, 6)]);
    b.M.home = false;
    var $el = render(b);
    assert.strictEqual(rowOf($el, 'Loot').eq(1).text(), '—');
    assert.ok($el.text().indexOf('Away from home') >= 0);
    assert.ok($el.text().indexOf('Mails are opened on the home island only.') >= 0);
    assert.ok($el.text().indexOf('1 mail') < 0, 'no meta count');
});

t.test('an unread inbox shows dashes and the not read note', function () {
    var b = boot();
    var $el = render(b);
    assert.strictEqual(rowOf($el, 'Loot').eq(1).text(), '—');
    assert.ok($el.text().indexOf('Not read yet: the counts show once the inbox has been read.') >= 0);
    assert.ok($el.text().indexOf('Away from home') < 0);
});

t.test('the battle report note is always shown', function () {
    var b = boot();
    var note = 'Battle reports are deleted when their switch is on';
    assert.ok(render(b).text().indexOf(note) >= 0, 'unread');
    b.M.prime([]);
    assert.ok(render(b).text().indexOf(note) >= 0, 'read');
    b.M.home = false;
    assert.ok(render(b).text().indexOf(note) >= 0, 'away');
});

t.test('the tile follows enabled, the types on and the hold', function () {
    var b = boot();
    var K = b.S.MailKind;
    b.M.prime([b.M.mail(1, 6), b.M.mail(2, 9), b.M.mail(3, 8)]);

    setKinds(b, {}, false);
    sameLines(tile(b).lines, ['Off', '0 mails to open']);
    assert.strictEqual(tile(b).title, 'Mail');

    setKinds(b, {}, true);
    assert.strictEqual(tile(b).lines[0], 'No mail type on');

    var kinds = {};
    kinds[K.Loot] = true;
    setKinds(b, kinds, true);
    sameLines(tile(b).lines, ['Opens 1 mail type', '1 mail to open']);

    kinds[K.Gift] = true;
    kinds[K.Trade] = true;
    setKinds(b, kinds, true);
    sameLines(tile(b).lines, ['Opens 2 mail types', '2 mails to open']);

    b.S.modules.mail.status = function () { return { hold: b.S.core.mail.HELD }; };
    assert.strictEqual(tile(b).lines[1], 'Waiting for the mail window to close');

    b.S.modules.mail.status = function () { return { hold: 'mail headers unreadable' }; };
    assert.strictEqual(tile(b).lines[1], 'Waiting: mail headers unreadable');
});

t.test('the tile says away from home and inbox not read', function () {
    var b = boot();
    var kinds = {};
    kinds[b.S.MailKind.Loot] = true;
    setKinds(b, kinds, true);
    assert.strictEqual(tile(b).lines[1], 'Inbox not read yet');
    b.M.prime([b.M.mail(1, 6)]);
    b.M.home = false;
    assert.strictEqual(tile(b).lines[1], 'Away from home');
});

t.test('the tile counts mails to open while the module is off', function () {
    var b = boot();
    var kinds = {};
    kinds[b.S.MailKind.Loot] = true;
    b.M.prime([b.M.mail(1, 6), b.M.mail(2, 6)]);
    setKinds(b, kinds, false);
    sameLines(tile(b).lines, ['Off', '2 mails to open']);
});

t.test('rendering sends nothing', function () {
    var b = boot();
    b.M.prime([b.M.mail(1, 6)]);
    var kinds = {};
    kinds[b.S.MailKind.Loot] = true;
    setKinds(b, kinds, true);
    var sentBefore = b.M.messages.length;
    b.H.clearQueued();
    render(b);
    tile(b);
    assert.strictEqual(b.M.messages.length, sentBefore);
    assert.strictEqual(b.H.queued().length, 0);
});
