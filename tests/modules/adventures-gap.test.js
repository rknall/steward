'use strict';

// The map gap setting: the reader every consumer calls and the Settings row
// that edits it. The row is rendered through the real helpers over the jq
// fake, and the typed text goes in the way a user types it.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');

var assert = t.assert;

var LABEL = 'Wait between maps';

function setup(stored) {
    var H = harness.boot();
    var $ = jq.install(H);
    if (stored !== undefined) H.Steward.kernel.settings.write('adventures', stored);
    return { H: H, $: $, S: H.Steward };
}

// ---- reader ---------------------------------------------------------------------

t.test('the reader returns the stored gap inside 30..600 and 180 for anything else', function () {
    var cases = [
        [undefined, 180], [30, 30], [600, 600], [45, 45],
        [29, 180], [601, 180], [-5, 180], [NaN, 180], ['60', 180], [null, 180], [true, 180]
    ];
    cases.forEach(function (c) {
        var s = setup(c[0] === undefined ? {} : { mapGapSeconds: c[0] });
        assert.strictEqual(s.S.modules.adventures.mapGapSeconds(), c[1], 'stored ' + String(c[0]));
    });
});

t.test('with nothing stored the reader gives 180 and the default settings carry it', function () {
    var s = setup();
    assert.strictEqual(s.S.modules.adventures.mapGapSeconds(), 180);
    assert.strictEqual(s.S.modules.adventures.defaultSettings.mapGapSeconds, 180);
});

t.test('the reader follows a settings write at once', function () {
    var s = setup({ mapGapSeconds: 60 });
    assert.strictEqual(s.S.modules.adventures.mapGapSeconds(), 60);
    s.S.kernel.settings.write('adventures', { mapGapSeconds: 90 });
    assert.strictEqual(s.S.modules.adventures.mapGapSeconds(), 90);
});

// ---- Settings row ---------------------------------------------------------------

function row(s) {
    var $main = s.$('<div>');
    s.S.modules.adventures.renderSettings($main, s.S.kernel.ui.helpers);
    var hit = null;
    $main.find('.steward-field').each(function () {
        var $f = s.$(this);
        if (!hit && $f.find('.steward-field-name').text() === LABEL) hit = $f;
    });
    assert.ok(hit, 'the "' + LABEL + '" row exists');
    return hit;
}

function buffered(s) {
    return s.S.kernel.ui.bufferedSettings('adventures').mapGapSeconds;
}

t.test('the row shows 180 and the unit s when nothing is stored', function () {
    var s = setup();
    var $r = row(s);
    assert.strictEqual($r.find('input').val(), '180');
    assert.strictEqual($r.find('.steward-unit').text(), 's');
    assert.ok(!$r.find('input').hasClass('steward-dirty'));
});

t.test('a whole-second entry is stored without its fraction', function () {
    var s = setup();
    var $in = row(s).find('input');
    $in.val('45.7').trigger('input').trigger('change');
    assert.ok(!$in.hasClass('steward-invalid'));
    assert.strictEqual(buffered(s), 45);
    assert.strictEqual($in.val(), '45');
});

t.test('entries outside 30..600 or not a number are flagged and revert on change', function () {
    ['29', '601', '', 'abc', '-1'].forEach(function (text) {
        var s = setup();
        var $in = row(s).find('input');
        $in.val(text).trigger('input');
        assert.ok($in.hasClass('steward-invalid'), 'flagged: "' + text + '"');
        $in.trigger('change');
        assert.strictEqual($in.val(), '180', 'reverted: "' + text + '"');
        assert.ok(!$in.hasClass('steward-invalid'), 'flag cleared: "' + text + '"');
        assert.strictEqual(buffered(s), undefined, 'buffer untouched: "' + text + '"');
    });
});

t.test('the bounds 30 and 600 are accepted', function () {
    [['30', 30], ['600', 600]].forEach(function (c) {
        var s = setup();
        var $in = row(s).find('input');
        $in.val(c[0]).trigger('input');
        assert.ok(!$in.hasClass('steward-invalid'), c[0]);
        $in.trigger('change');
        assert.strictEqual(buffered(s), c[1]);
    });
});

t.test('a stored value out of range shows as 180 and is not marked changed', function () {
    var s = setup({ mapGapSeconds: 601 });
    var $in = row(s).find('input');
    assert.strictEqual($in.val(), '180');
    assert.ok(!$in.hasClass('steward-dirty'));
});
