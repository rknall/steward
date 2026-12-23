'use strict';

// The Quests card and its Overview tile.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');
var AC = require('../stubs/actions');

var assert = t.assert;

var WEDDING = 'WeddingInvitation';
var PANDA = 'TheLittlePanda';

function step(kind, open, blocked, item, amount) {
    return { kind: kind, item: item || null, amount: amount || null, open: open, blocked: blocked };
}

function row(id, state, extra) {
    var out = { id: id, state: state, startStock: 3, steps: [], reason: null };
    for (var k in extra) out[k] = extra[k];
    return out;
}

function boot(opts) {
    opts = opts || {};
    var H = harness.boot();
    jq.install(H);
    var sent = AC.wire(H);
    var S = H.Steward;
    // The card with stub rows; what works on the steps has its own tests.
    delete S.modules.quests.work;
    var b = { H: H, S: S, api: S.modules.quests, sent: sent, rows: [], hold: null, home: true, stock: 5 };
    S.core.zone.isHome = function () { return b.home; };
    S.core.buffs.stock = function () { return b.stock; };
    S.core.quests.state = function () { return { present: false, problem: null }; };
    b.api.status = function () { return { hold: b.hold, rows: b.rows }; };
    var buf = S.kernel.ui.bufferedSettings('quests');
    buf.enabled = true;
    buf.quests = {};
    (opts.on || []).forEach(function (id) { buf.quests[id] = true; });
    return b;
}

function render(b) {
    var $el = b.H.ctx.$('<div>');
    b.api.render($el, b.S.kernel.ui.helpers);
    return $el;
}

// Cell texts of the table's row for the quest name.
function cells($el, name) {
    var $rows = $el.find('tbody tr');
    for (var i = 0; i < $rows.length; i++) {
        var $tds = $rows.eq(i).find('td');
        if ($tds.length > 1 && $tds.eq(1).text() === name) return $tds;
    }
    return null;
}

function texts($tds) {
    var out = [];
    for (var i = 2; i < $tds.length; i++) out.push($tds.eq(i).text());
    return out.join('|');
}

function noteTexts($el) {
    var $n = $el.find('.steward-note');
    var out = [];
    for (var i = 0; i < $n.length; i++) out.push($n.eq(i).text());
    return out;
}

t.test('every quest is listed, and one not ready has a disabled switch', function () {
    var b = boot();
    var $el = render(b);
    b.api.LIST.forEach(function (e) {
        var $tds = cells($el, b.api.nameOf(e));
        assert.ok($tds, e.id);
        assert.strictEqual($tds.eq(0).find('input').attr('disabled') === 'disabled', !e.ready, e.id);
    });
    assert.strictEqual(texts(cells($el, 'Sharp Claw')), '—|Not available yet|—');
});

t.test('every state, step kind and group has a label', function () {
    var b = boot();
    Object.keys(b.S.QuestState).forEach(function (k) {
        assert.ok(b.api.stateLabel(b.S.QuestState[k]).indexOf('QuestState') < 0, k);
        assert.notStrictEqual(b.api.stateLabel(b.S.QuestState[k]), k === 'NotStarted' ? k : '');
    });
    Object.keys(b.S.QuestStep).forEach(function (k) {
        var text = b.api.stepLabel(step(b.S.QuestStep[k], true, null, 'Water', 2));
        assert.ok(text.indexOf('{0}') < 0, k);
        if (k !== 'Unknown') assert.notStrictEqual(text, 'Unreadable trigger (2)', k);
    });
    var heads = render(b).find('.steward-subhead');
    assert.strictEqual(heads.length, Object.keys(b.S.QuestGroup).length);
});

t.test('a switched-on quest shows the state of each row', function () {
    var b = boot({ on: [WEDDING] });
    Object.keys(b.S.QuestState).forEach(function (k) {
        b.rows = [row(WEDDING, b.S.QuestState[k])];
        var $tds = cells(render(b), 'Wedding Invitation');
        assert.strictEqual(texts($tds), '3|' + b.api.stateLabel(b.S.QuestState[k]) + '|—', k);
    });
});

t.test('open steps show why they are blocked, without repeating the row reason', function () {
    var b = boot({ on: [PANDA] });
    b.rows = [row(PANDA, b.S.QuestState.Blocked, {
        reason: 'Not supported yet',
        steps: [
            step(b.S.QuestStep.BuildingDestroyed, true, 'Not supported yet'),
            step(b.S.QuestStep.BuffProduced, false, null, 'Cake', 1)
        ]
    })];
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'The Little Panda')), '3|Blocked|1 of 2');
    assert.strictEqual(JSON.stringify(noteTexts($el)),
        JSON.stringify(['Destroy a building Not supported yet']));
});

t.test('a row reason without a step is its own line', function () {
    var b = boot({ on: [WEDDING] });
    b.rows = [row(WEDDING, b.S.QuestState.Blocked, { reason: 'Start sent, quest not seen' })];
    assert.strictEqual(noteTexts(render(b)).join(), 'Start sent, quest not seen Blocked');
    b.rows = [row(WEDDING, b.S.QuestState.Unknown, { reason: b.S.core.quests.UNREADABLE })];
    assert.strictEqual(noteTexts(render(b)).join(), 'Quest book not readable yet');
});

t.test('an unreadable start stock is a dash, not 0', function () {
    var b = boot({ on: [WEDDING] });
    b.rows = [row(WEDDING, b.S.QuestState.Unknown, { startStock: null })];
    b.stock = null;
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '—|Unknown|—');
    assert.strictEqual(texts(cells($el, 'The Little Panda')), '—|Not started|—');
});

t.test('a quest that is off is read here', function () {
    var b = boot();
    assert.strictEqual(texts(cells(render(b), 'Wedding Invitation')), '5|Not started|—');
    b.stock = 0;
    assert.strictEqual(texts(cells(render(b), 'Wedding Invitation')), '0|No start item|—');
});

t.test('away from home the states and counts are dashes and a note says why', function () {
    var b = boot({ on: [WEDDING] });
    b.rows = [row(WEDDING, b.S.QuestState.Running)];
    b.home = false;
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '—|Unknown|—');
    assert.ok($el.text().indexOf('Away from home') >= 0);
});

t.test('a hold is named above the card', function () {
    var b = boot({ on: [WEDDING] });
    b.hold = 'held while another script runs';
    assert.strictEqual(render(b).find('.steward-banner').text(), 'Quests wait: held while another script runs.');
});

t.test('switching a quest off stores false', function () {
    var b = boot({ on: [WEDDING] });
    var $input = cells(render(b), 'Wedding Invitation').eq(0).find('input');
    $input.prop('checked', false);
    $input.trigger('change');
    assert.strictEqual(b.S.kernel.ui.bufferedSettings('quests').quests.WeddingInvitation, false);
    assert.strictEqual(b.sent.actions.length + b.sent.messages.length, 0);
});

t.test('the item switches are drawn only when the module can work steps', function () {
    var b = boot();
    assert.ok(render(b).text().indexOf('Make quest items') < 0);
    b.api.work = { canDo: function () { return false; }, plan: function () {} };
    assert.ok(render(b).text().indexOf('Make quest items') >= 0);
});

t.test('the tile counts the switched-on quests by state', function () {
    var b = boot({ on: [WEDDING, PANDA] });
    var h = b.S.kernel.ui.helpers;
    b.rows = [row(PANDA, b.S.QuestState.Starting), row(WEDDING, b.S.QuestState.Running)];
    assert.strictEqual(b.api.tiles(h)[0].lines.join('; '), '2 quests on; 1 running, 1 starting');
    b.home = false;
    assert.strictEqual(b.api.tiles(h)[0].lines[1], 'Away from home');
    b.S.kernel.ui.bufferedSettings('quests').enabled = false;
    assert.strictEqual(b.api.tiles(h)[0].lines[0], 'Off');
});

t.test('with the module off a switched-on quest shows what the module holds, an off one only its state', function () {
    var b = boot({ on: [WEDDING] });
    var buf = b.S.kernel.ui.bufferedSettings('quests');
    buf.enabled = false;
    b.api.readRow = function (entry) {
        return row(entry.id, b.S.QuestState.Blocked, {
            reason: 'Quest gone, end not seen', steps: [step(b.S.QuestStep.BuffProduced, false, null, 'Cake', 1)]
        });
    };
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '3|Blocked|0 of 1');
    assert.strictEqual(texts(cells($el, 'The Little Panda')), '3|Blocked|—');
    assert.strictEqual(noteTexts($el).join('; '), 'Quest gone, end not seen Blocked');
    buf.quests[WEDDING] = false;
    $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '3|Blocked|—');
    assert.strictEqual(noteTexts($el).length, 0);
});

t.test('a quest with a planned row is not read again', function () {
    var b = boot({ on: [WEDDING] });
    var asked = [];
    b.api.readRow = function (entry) {
        asked.push(entry.id);
        return row(entry.id, b.S.QuestState.NotStarted);
    };
    b.rows = [row(WEDDING, b.S.QuestState.Running)];
    assert.strictEqual(texts(cells(render(b), 'Wedding Invitation')), '3|Running|—');
    assert.strictEqual(asked.join(','), PANDA);
});
