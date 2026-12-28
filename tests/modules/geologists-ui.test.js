'use strict';

// The Geologists tab when a read is not settled: an unreadable list shows
// the muted "reading..." state instead of "none", a geologist whose status
// could not be read is counted as neither idle nor busy, and an unreadable
// deposit count never shows as a number.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');
var airfs = require('../stubs/airfs');

function mount(H, list) {
    var z = H.zone.zone()
        .deposits('IronOre', [])
        .specialists(list)
        .mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
}

function unknownGeo(H, uid) {
    var g = H.specs.geologist({ name: 'unk', uid: uid });
    g.GetTask = function () { throw new Error('bridge'); };
    return g;
}

function draw(H, which) {
    jq.install(H);
    var $el = H.ctx.$('<div>');
    H.Steward.modules.geologists[which]($el, H.Steward.kernel.ui.helpers);
    return $el;
}

t.test('an unreadable list renders the unknown state', function () {
    var H = harness.boot();
    mount(H, []);
    H.Steward.core.specialists.byTypeRead = function () {
        return H.Steward.kernel.read.unreadable('bridge');
    };
    var $el = draw(H, 'render');
    t.assert.strictEqual($el.find('.steward-empty-title').text(), 'reading...');
    t.assert.ok($el.find('.steward-empty-title').hasClass('steward-muted'));
    t.assert.strictEqual($el.find('tbody tr').length, 0);
    t.assert.ok(H.Steward.modules.geologists.tiles(H.Steward.kernel.ui.helpers)[0].lines[0] === 'reading...');
});

t.test('an Unknown geologist renders as unknown and is counted in neither idle nor busy', function () {
    var H = harness.boot();
    mount(H, [H.specs.geologist({ name: 'irongut', uid: 'g1' }), unknownGeo(H, 'g2')]);
    var $el = draw(H, 'render');
    t.assert.strictEqual($el.find('tbody tr').length, 2);
    var $unk = $el.find('td .steward-muted');
    var found = false;
    for (var i = 0; i < $unk.length; i++) if ($unk.eq(i).text() === 'reading...') found = true;
    t.assert.ok(found, 'the status cell reads reading...');
    var line = H.Steward.modules.geologists.tiles(H.Steward.kernel.ui.helpers)[0].lines[0];
    t.assert.strictEqual(line, '2 geologists · 0 busy · 1 idle · 1 reading...');
});

t.test('an unreadable deposit count renders as unknown, not a number', function () {
    var H = harness.boot();
    mount(H, []);
    H.settings.write('geologists', { enabled: true, dispatchDelay: 0,
        deposits: { IronOre: { enabled: true, max: 2 } }, overrides: {} });
    H.Steward.core.deposits.byTypeRead = function () {
        return H.Steward.kernel.read.unreadable('bridge');
    };
    var $el = draw(H, 'side');
    var $rows = $el.find('tbody tr');
    var cell = null;
    for (var i = 0; i < $rows.length; i++) {
        if ($rows.eq(i).find('td').eq(0).attr('title') === 'IronOre') cell = $rows.eq(i).find('td').eq(2);
    }
    t.assert.ok(cell, 'the IronOre row exists');
    t.assert.strictEqual(cell.text(), 'reading...');
});

t.test('one list read feeds the whole draw', function () {
    var H = harness.boot();
    mount(H, [H.specs.geologist({ name: 'irongut', uid: 'g1' })]);
    var sp = H.Steward.core.specialists;
    var orig = sp.byTypeRead;
    var reads = 0;
    sp.byTypeRead = function () { reads++; return orig.apply(sp, arguments); };
    draw(H, 'render');
    t.assert.strictEqual(reads, 1);
});

// ---------------------------------------------------------------------------
// Mode, ignore-max and the imported template.
// ---------------------------------------------------------------------------

// One owned geologist "irongut" (uid g1, key 1402_0), an IronOre deposit
// type and the host player at level 60.
function bootTpl() {
    var fs = airfs.make();
    var H = harness.boot({ host: { air: fs.air } });
    jq.install(H);
    H.fs = fs;
    H.host.game.player = { GetPlayerLevel: function () { return 60; } };
    mount(H, [H.specs.geologist({ name: 'irongut', uid: 'g1', uid1: 1402, uid2: 0 })]);
    H.notes = [];
    H.Steward.kernel.ui.notify = function (text) { H.notes.push(text); };
    return H;
}

function helpers(H) { return H.Steward.kernel.ui.helpers; }

function drawSide(H) {
    var $el = H.ctx.$('<div>');
    H.Steward.modules.geologists.side($el, helpers(H));
    return $el;
}

function buttonByText(H, $el, text) {
    var hit = null;
    $el.find('button').each(function () {
        if (H.ctx.$(this).text() === text) hit = H.ctx.$(this);
    });
    return hit;
}

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function stored(H, mode) {
    H.settings.write('geologists', { enabled: true, dispatchDelay: 0, mode: mode,
        deposits: { IronOre: { enabled: true, max: 2 } }, overrides: {},
        template: { file: 'g.txt', entries: { g1: { key: '1402_0', deposit: 'IronOre', name: 'irongut' } } } });
}

t.test('the Mode dropdown writes the mode to the buffer', function () {
    var H = bootTpl();
    var M = H.Steward.SpecialistMode;
    var $el = drawSide(H);
    var $sel = $el.find('select').eq(0);
    var labels = [];
    $sel.find('option').each(function () { labels.push(H.ctx.$(this).text()); });
    t.assert.deepStrictEqual(labels, ['Auto', 'Template']);
    $sel.val(M.Template).trigger('change');
    t.assert.strictEqual(helpers(H).get('geologists', 'mode'), M.Template);
});

t.test('the ignore-max toggle writes ignoreMax to the buffer', function () {
    var H = bootTpl();
    var $el = drawSide(H);
    var $in = null;
    $el.find('label').each(function () {
        if (H.ctx.$(this).attr('title') === 'Ignore max for template geologists') $in = H.ctx.$(this).find('input');
    });
    t.assert.ok($in, 'the toggle exists');
    $in.prop('checked', true);
    $in.trigger('change');
    t.assert.strictEqual(helpers(H).get('geologists', 'ignoreMax'), true);
});

t.test('Import puts the template in the buffer and previews kept and skipped rows', function () {
    var H = bootTpl();
    var $el = drawSide(H);
    H.fs.disk['C:/docs/g.txt'] = '{"1402_0":"0,3","1999_0":"0,3"}';
    buttonByText(H, $el, 'Import…').click();
    var b = H.fs.browses[0];
    t.assert.ok(b, 'the picker opened');
    H.fs.fire(b.file, 'select', { target: H.fs.file('C:/docs/g.txt') });
    var tpl = plain(helpers(H).get('geologists', 'template'));
    t.assert.strictEqual(tpl.file, 'g.txt');
    t.assert.deepStrictEqual(Object.keys(tpl.entries), ['g1']);
    t.assert.strictEqual(tpl.entries.g1.deposit, 'IronOre');
    t.assert.deepStrictEqual(H.notes, ['1 entries ready, 1 skipped - Save to keep']);
    var text = $el.text();
    t.assert.ok(text.indexOf('g.txt') >= 0, 'the file name is shown: ' + text);
    t.assert.ok(text.indexOf('kept') >= 0, 'the kept row is listed');
    t.assert.ok(text.indexOf(H.Steward.core.specialists.templates.skipText(H.Steward.TemplateSkip.NotOwned)) >= 0,
        'the skipped row is listed with its reason');
});

t.test('the deposit cells of the template rows and of the import preview show the game name', function () {
    var H = bootTpl();
    H.Steward.core.locale.res = function (name) { return 'Res ' + name; };
    function assertDepositCell($el, what) {
        var $cells = $el.find('td');
        var hits = [];
        for (var i = 0; i < $cells.length; i++) {
            // The deposits table names the type too; only the template
            // tables put the geologist in the row's first cell.
            var $first = $cells.eq(i).parent().find('td').eq(0);
            if ($cells.eq(i).text() === 'Res IronOre' && $first.text() === 'irongut') hits.push($cells.eq(i));
        }
        t.assert.strictEqual(hits.length, 1, what);
        t.assert.strictEqual(hits[0].attr('title'), 'Res IronOre', what);
    }

    stored(H, H.Steward.SpecialistMode.Template);
    assertDepositCell(drawSide(H), 'stored template row');

    H = bootTpl();
    H.Steward.core.locale.res = function (name) { return 'Res ' + name; };
    var $el = drawSide(H);
    H.fs.disk['C:/docs/g.txt'] = '{"1402_0":"0,3"}';
    buttonByText(H, $el, 'Import…').click();
    H.fs.fire(H.fs.browses[0].file, 'select', { target: H.fs.file('C:/docs/g.txt') });
    assertDepositCell($el, 'import preview row');
});

t.test('a failed Import tells why and leaves the buffer alone', function () {
    var H = bootTpl();
    var $el = drawSide(H);
    buttonByText(H, $el, 'Import…').click();
    H.fs.fire(H.fs.browses[0].file, 'select', { target: H.fs.file('C:/docs/none.txt') });
    t.assert.strictEqual(H.notes.length, 1);
    t.assert.ok(H.notes[0].indexOf('Template not imported: ') === 0, H.notes[0]);
    t.assert.ok(!helpers(H).get('geologists', 'template'));
});

t.test('the live table shows the template deposit with a badge and the Template chip', function () {
    var H = bootTpl();
    stored(H, H.Steward.SpecialistMode.Template);
    var $el = draw(H, 'render');
    var $badge = $el.find('tbody tr').eq(0).find('.steward-b-tag');
    t.assert.strictEqual($badge.length, 1);
    t.assert.strictEqual($badge.text(), 'template');
    var labels = [];
    $el.find('.steward-chip').each(function () { labels.push(H.ctx.$(this).text()); });
    t.assert.ok(labels.indexOf('Template 1') >= 0, labels.join('|'));

    stored(H, H.Steward.SpecialistMode.Auto);
    $el = draw(H, 'render');
    t.assert.strictEqual($el.find('tbody tr').eq(0).find('.steward-b-tag').length, 0, 'no badge in Auto');
});

t.test('the Template field shows the shared summary and the Mode dropdown offers every mode', function () {
    var H = bootTpl();
    var S = H.Steward;
    var tt = S.core.specialists.templates;
    var tpl = { file: 'g.txt', at: 1700000000000,
        entries: { g1: { key: '1402_0', deposit: 'IronOre', name: 'irongut' } } };
    H.settings.write('geologists', { enabled: true, dispatchDelay: 0, mode: S.SpecialistMode.Template,
        deposits: { IronOre: { enabled: true, max: 2 } }, overrides: {}, template: tpl });
    var $el = drawSide(H);
    t.assert.ok($el.text().indexOf(tt.summary(tpl)) >= 0, 'summary text: ' + $el.text());
    var values = [];
    $el.find('select').eq(0).find('option').each(function () { values.push(H.ctx.$(this).attr('value')); });
    var modes = Object.keys(S.SpecialistMode).map(function (k) { return String(S.SpecialistMode[k]); });
    t.assert.deepStrictEqual(values.slice().sort(), modes.slice().sort());
});
