'use strict';

// The Retrain sub-switches in Settings: the resources reader and the row
// that edits it, greyed out in place with the retrain switch. The rows are
// rendered through the real helpers over the jq fake.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');

var assert = t.assert;

var RETRAIN = 'Retrain lost troops';
var SETTLERS = 'Only with enough settlers';
var RESOURCES = 'Only with enough resources';

function setup(stored) {
    var H = harness.boot();
    var $ = jq.install(H);
    if (stored !== undefined) H.Steward.kernel.settings.write('adventures', stored);
    return { H: H, $: $, S: H.Steward };
}

function render(s) {
    var $main = s.$('<div>');
    s.S.modules.adventures.renderSettings($main, s.S.kernel.ui.helpers);
    return $main;
}

function row($main, s, label) {
    var hit = null;
    $main.find('.steward-field').each(function () {
        var $f = s.$(this);
        if (!hit && $f.find('.steward-field-name').text() === label) hit = $f;
    });
    assert.ok(hit, 'the "' + label + '" row exists');
    return hit;
}

function help($r) {
    return $r.find('.steward-field-help').text();
}

function buffered(s) {
    return s.S.kernel.ui.bufferedSettings('adventures');
}

t.test('the reader is true only for the stored boolean true', function () {
    var cases = [[undefined, false], [true, true], [false, false], ['true', false], [1, false], [null, false]];
    cases.forEach(function (c) {
        var s = setup(c[0] === undefined ? {} : { retrainResourcesOnly: c[0] });
        assert.strictEqual(s.S.modules.adventures.retrainResourcesOnly(), c[1], 'stored ' + String(c[0]));
    });
    assert.strictEqual(setup().S.modules.adventures.defaultSettings.retrainResourcesOnly, false);
});

t.test('the resources row is a sub row right after the settlers row', function () {
    var s = setup();
    var $main = render(s);
    var $res = row($main, s, RESOURCES);
    assert.ok($res.hasClass('steward-sub'));
    var $set = row($main, s, SETTLERS);
    var kids = $set.parent()[0].children;
    assert.strictEqual(kids.indexOf($res[0]), kids.indexOf($set[0]) + 1, 'the resources row follows the settlers row');
});

t.test('retrain off: both sub rows are greyed out, point at the retrain switch and keep the stored value', function () {
    var s = setup({ retrain: false, retrainResourcesOnly: true });
    var $main = render(s);
    [SETTLERS, RESOURCES].forEach(function (label) {
        var $r = row($main, s, label);
        assert.ok($r.hasClass('steward-dis'), label);
        assert.strictEqual($r.find('input').prop('disabled'), true, label);
        assert.strictEqual(help($r), 'Needs ' + RETRAIN, label);
    });
    assert.strictEqual(row($main, s, RESOURCES).find('input').prop('checked'), true);
});

t.test('the retrain switch enables and disables both sub rows in place', function () {
    var s = setup({ retrain: false });
    var $main = render(s);
    var $in = row($main, s, RETRAIN).find('input');
    $in.prop('checked', true).trigger('change');
    [SETTLERS, RESOURCES].forEach(function (label) {
        var $r = row($main, s, label);
        assert.ok(!$r.hasClass('steward-dis'), label + ' enabled');
        assert.strictEqual($r.find('input').prop('disabled'), false, label);
        assert.notStrictEqual(help($r), 'Needs ' + RETRAIN, label);
    });
    assert.ok(/resources/.test(help(row($main, s, RESOURCES))), help(row($main, s, RESOURCES)));
    $in.prop('checked', false).trigger('change');
    [SETTLERS, RESOURCES].forEach(function (label) {
        var $r = row($main, s, label);
        assert.ok($r.hasClass('steward-dis'), label + ' disabled again');
        assert.strictEqual($r.find('input').prop('disabled'), true, label);
        assert.strictEqual(help($r), 'Needs ' + RETRAIN, label);
    });
});

t.test('checking the resources switch writes only its own key to the buffer', function () {
    var s = setup({ retrain: true });
    var $main = render(s);
    row($main, s, RESOURCES).find('input').prop('checked', true).trigger('change');
    assert.strictEqual(buffered(s).retrainResourcesOnly, true);
    assert.strictEqual(buffered(s).retrainSettlersOnly, undefined);
});
