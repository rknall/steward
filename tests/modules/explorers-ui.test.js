'use strict';

// The Explorers tab: the live table and the overview tile over one list read,
// and what they show while that read is not settled.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');
var hostStubs = require('../stubs/host');

function boot() {
    var H = harness.boot();
    jq.install(H);
    // The core classifies entries through the specialist class; without it
    // every entry is unclassified and the list is only partial.
    var cls = H.specs.kindClass({});
    H.host.game.def = function (n) { return n === 'Specialists::cSpecialist' ? cls : null; };
    return H;
}

function mount(H, list) {
    var z = H.zone.zone()
        .specialists(list)
        .mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
}

function explorer(H, name, uid) {
    // Game type 1 is the explorer base type, as in explorers.test.js.
    return H.specs.spec({ type: 1, name: name, uid: uid });
}

// An explorer whose status read throws, so its status is Unknown.
function unknownExplorer(H, name, uid) {
    var e = explorer(H, name, uid);
    e.GetTask = function () { throw new Error('bridge'); };
    return e;
}

function render(H) {
    var $el = H.ctx.$('<div>');
    H.Steward.modules.explorers.render($el, H.Steward.kernel.ui.helpers);
    return $el;
}

function tile(H) {
    var tiles = H.Steward.modules.explorers.tiles(H.Steward.kernel.ui.helpers);
    return tiles[0].lines[0];
}

function rowTexts($el) {
    var $rows = $el.find('tbody tr');
    var out = [];
    for (var i = 0; i < $rows.length; i++) out.push($rows.eq(i).find('td').eq(1).text());
    return out;
}

function unreadable(H) {
    var S = H.Steward;
    S.core.specialists.byTypeRead = function () { return S.kernel.read.unreadable('list unreadable'); };
}

t.test('an unreadable list renders the unknown state', function () {
    var H = boot();
    mount(H, [explorer(H, 'Alma', 'e1')]);
    unreadable(H);
    var $el = render(H);
    t.assert.strictEqual($el.find('.steward-empty-title').text(), 'reading...');
    t.assert.ok($el.find('.steward-empty-title').hasClass('steward-muted'));
    t.assert.strictEqual($el.find('tbody tr').length, 0);
    t.assert.ok($el.text().indexOf('No explorers found') < 0, 'not shown as none');
    t.assert.strictEqual(tile(H).text(), 'reading...');
});

t.test('an Unknown explorer renders as approved and is counted in neither idle nor busy', function () {
    var H = boot();
    mount(H, [explorer(H, 'Alma', 'e1'), unknownExplorer(H, 'Bruno', 'e2')]);
    var $el = render(H);
    var texts = rowTexts($el);
    t.assert.strictEqual(texts.length, 2);
    t.assert.strictEqual(texts[1], 'reading...');
    var chips = $el.find('.steward-chip');
    var labels = [];
    for (var i = 0; i < chips.length; i++) labels.push(chips.eq(i).text());
    t.assert.deepStrictEqual(labels, ['All 2', 'Busy 0', 'Idle 1', 'Overrides 0']);
    t.assert.strictEqual(tile(H).text(), '2 explorers \u00b7 0 busy \u00b7 1 idle \u00b7 1 reading...');
});

t.test('one list read per draw', function () {
    var H = boot();
    mount(H, [explorer(H, 'Alma', 'e1'), explorer(H, 'Bruno', 'e2')]);
    var c = H.Steward.core.specialists;
    var real = c.byTypeRead;
    var calls = 0;
    c.byTypeRead = function () { calls++; return real.apply(c, arguments); };
    render(H);
    t.assert.strictEqual(calls, 1);
    calls = 0;
    tile(H);
    t.assert.strictEqual(calls, 1);
});

t.test('the Default task picker offers Auto and the unskilled tasks in order', function () {
    var H = boot();
    var S = H.Steward;
    var h = S.kernel.ui.helpers;
    var realDropdown = h.dropdown;
    var captured = null;
    h.dropdown = function (options, opts) {
        if (opts && opts.path === 'defaultTask') captured = options;
        return realDropdown.apply(h, arguments);
    };
    try {
        S.modules.explorers.side(H.ctx.$('<div>'), h);
    } finally {
        h.dropdown = realDropdown;
    }
    var E = S.ExplorerTask;
    t.assert.ok(captured, 'the Default task dropdown was rendered');
    var values = [];
    for (var i = 0; i < captured.length; i++) values.push(captured[i].value);
    t.assert.deepStrictEqual(values, ['', E.Short, E.Medium, E.Long, E.EvenLonger, E.Prolonged,
        E.AdventureZoneShort, E.AdventureZoneMedium, E.AdventureZoneLong, E.AdventureZoneVeryLong]);
    t.assert.strictEqual(captured[0].label, 'Auto (Prolonged baseline)');
});

// ---------------------------------------------------------------------------
// Searches per kind: the settings-column table, its editor, and the live
// table / summary / tile that read the same sets.
// ---------------------------------------------------------------------------

var KIND = 77;
var SUBTASKS = [
    { subTaskID: 0, duration:  7200000, taskType_string: 'Short' },
    { subTaskID: 1, duration:  7200000, taskType_string: 'Medium' },
    { subTaskID: 2, duration: 14400000, taskType_string: 'Long' },
    { subTaskID: 3, duration: 28800000, taskType_string: 'EvenLonger' },
    { subTaskID: 6, duration: 57600000, taskType_string: 'Prolonged' }
];

// One explorer of host kind 77 ("Dorina"), player level `level` (default 60).
// `bootOpts` go to harness.boot.
function bootKinds(level, bootOpts) {
    var H = harness.boot(bootOpts);
    jq.install(H);
    var cls = H.specs.kindClass({ 77: 'Dorina' }, 1);
    H.host.game.def = function (name) {
        if (name === 'Specialists::cSpecialist') return cls;
        if (name === 'global') {
            return { specialistTaskDefinitions_vector: [null, { subtasks_vector: SUBTASKS }] };
        }
        return null;
    };
    H.host.game.player = { GetPlayerLevel: function () { return level || 60; } };
    mount(H, [H.specs.spec({ type: 1, kind: KIND, name: 'Anna', uid: 'k1' })]);
    return H;
}

function helpers(H) { return H.Steward.kernel.ui.helpers; }

function drawSide(H) {
    var $el = H.ctx.$('<div>');
    H.Steward.modules.explorers.side($el, helpers(H));
    return $el;
}

function kindRow(H, $el) {
    var out = null;
    $el.find('tbody tr').each(function () {
        if (H.ctx.$(this).find('td').eq(0).attr('title') === 'Anna') out = H.ctx.$(this);
    });
    return out;
}

// The editor chip of an ExplorerTask name ('Long', 'Prolonged'); a task that
// needs a skill carries a suffix, so both spellings match.
function chipByLabel(H, $el, name) {
    var label = H.Steward.core.specialists.taskLabel(H.Steward.ExplorerTask[name]);
    var hit = null;
    $el.find('.steward-chip').each(function () {
        var txt = H.ctx.$(this).text();
        if (txt === label || txt === label + ' (needs skill)') hit = H.ctx.$(this);
    });
    return hit;
}

// The last checkbox of the draw is the editor's event season switch.
function lastSwitch($el) {
    var $all = $el.find('input');
    return $all.eq($all.length - 1);
}

function linkByText(H, $el, text) {
    var hit = null;
    $el.find('a').each(function () {
        if (H.ctx.$(this).text() === text) hit = H.ctx.$(this);
    });
    return hit;
}

function openEditor(H) {
    var $el = drawSide(H);
    kindRow(H, $el).find('a').eq(0).click();
    return $el;
}

function buffered(H) { return helpers(H).get('explorers', 'kinds'); }

function plain(v) { return JSON.parse(JSON.stringify(v)); }

t.test('a kind row shows auto, opens one editor on click and closes on a second click', function () {
    var H = bootKinds();
    var $el = drawSide(H);
    var $row = kindRow(H, $el);
    t.assert.ok($row, 'the kind row exists');
    t.assert.strictEqual($row.find('td').eq(1).text(), '1');
    t.assert.strictEqual($row.find('td').eq(2).text(), 'auto');
    t.assert.strictEqual(chipByLabel(H, $el, 'Long'), null, 'no editor yet');
    $row.find('a').eq(0).click();
    t.assert.ok(chipByLabel(H, $el, 'Long'), 'the editor lists the searches');
    t.assert.ok($el.text().indexOf('Allowed searches') >= 0);
    kindRow(H, $el).find('a').eq(0).click();
    t.assert.strictEqual(chipByLabel(H, $el, 'Long'), null, 'closed again');
});

t.test('flipping chips writes the whole normalised kinds map to the buffer', function () {
    var H = bootKinds();
    var E = H.Steward.ExplorerTask;
    var $el = openEditor(H);
    chipByLabel(H, $el, 'Prolonged').click();
    chipByLabel(H, $el, 'Long').click();
    var k = plain(buffered(H));
    t.assert.deepStrictEqual(Object.keys(k), ['77']);
    t.assert.strictEqual(k['77'].events, false);
    t.assert.strictEqual(k['77'].tasks.length, 2);
    t.assert.ok(k['77'].tasks.indexOf(E.Long) >= 0);
    t.assert.ok(k['77'].tasks.indexOf(E.Prolonged) >= 0);
    t.assert.strictEqual(kindRow(H, $el).find('td').eq(2).text(), '2 searches ▾');
    t.assert.ok(chipByLabel(H, $el, 'Long').hasClass('active'));
    chipByLabel(H, $el, 'Long').click();
    t.assert.strictEqual(buffered(H)['77'].tasks.length, 1, 'a second click removes it');
});

t.test('ticking then unticking a kind with nothing stored leaves no key', function () {
    var H = bootKinds();
    var $el = openEditor(H);
    chipByLabel(H, $el, 'Long').click();
    chipByLabel(H, $el, 'Long').click();
    t.assert.deepStrictEqual(Object.keys(plain(buffered(H))), []);
});

t.test('the event season switch is off for an empty set and writes events once a set exists', function () {
    var H = bootKinds();
    var $el = openEditor(H);
    t.assert.ok(lastSwitch($el).attr('disabled'), 'disabled with no set');
    chipByLabel(H, $el, 'Long').click();
    var $in = lastSwitch($el);
    $in.prop('checked', true);
    $in.trigger('change');
    t.assert.strictEqual(buffered(H)['77'].events, true);
});

t.test('Back to auto on a saved row writes an explicit empty set and closes the editor', function () {
    var H = bootKinds();
    var L = H.Steward.ExplorerTask.Long;
    H.settings.write('explorers', { enabled: true, dispatchDelay: 0,
        kinds: { 77: { tasks: [L], events: true } } });
    var $el = openEditor(H);
    t.assert.strictEqual(kindRow(H, $el).find('td').eq(2).text(), '1 search ▾');
    var $back = linkByText(H, $el, 'Back to auto');
    t.assert.ok($back, 'the link exists');
    $back.click();
    t.assert.deepStrictEqual(plain(buffered(H)['77']), { tasks: [], events: false });
    t.assert.strictEqual(chipByLabel(H, $el, 'Long'), null, 'editor closed');
    t.assert.strictEqual(kindRow(H, $el).find('td').eq(2).text(), 'auto');
});

t.test('a changed kind row carries the dirty class', function () {
    var H = bootKinds();
    var h = helpers(H);
    var real = h.isChanged;
    h.isChanged = function (ns, path) { return ns === 'explorers' && path === 'kinds.77'; };
    try {
        var $el = drawSide(H);
        t.assert.ok(kindRow(H, $el).find('a').eq(0).hasClass('steward-dirty'));
    } finally {
        h.isChanged = real;
    }
});

t.test('the live table tags a restricted explorer and offers the Restricted filter', function () {
    var H = bootKinds();
    var E = H.Steward.ExplorerTask;
    H.settings.write('explorers', { enabled: true, dispatchDelay: 0,
        kinds: { 77: { tasks: [E.Long], events: false } } });
    var $el = render(H);
    var next = $el.find('tbody tr').eq(0).text();
    t.assert.ok(next.indexOf('restricted') >= 0, 'badge in: ' + next);
    var labels = [];
    $el.find('.steward-chip').each(function () { labels.push(H.ctx.$(this).text()); });
    t.assert.strictEqual(labels[labels.length - 1], 'Restricted 1');
});

t.test('the live table shows the search the player level allows', function () {
    var H = bootKinds(45);
    var c = H.Steward.core.specialists;
    var E = H.Steward.ExplorerTask;
    // bootKinds mounts "Anna" alone, so the only row is hers.
    var $rows = render(H).find('tbody tr');
    var row = $rows.eq(0).text();
    t.assert.strictEqual($rows.length, 1);
    t.assert.ok(row.indexOf(c.taskLabel(E.EvenLonger)) >= 0, 'EvenLonger in: ' + row);
    t.assert.ok(row.indexOf(c.taskLabel(E.Prolonged)) < 0, 'no Prolonged in: ' + row);
});

t.test('an explorer whose allowed set cannot be sent shows the idle text', function () {
    var H = bootKinds(1);
    var E = H.Steward.ExplorerTask;
    H.settings.write('explorers', { enabled: true, dispatchDelay: 0,
        kinds: { 77: { tasks: [E.Prolonged], events: false } } });
    var $el = render(H);
    t.assert.ok($el.text().indexOf('no allowed search can be sent') >= 0);
});

t.test('summary and tile say how many kinds are restricted', function () {
    var H = bootKinds();
    var E = H.Steward.ExplorerTask;
    var h = helpers(H);
    // The shipped hint is always listed, so count stored sets alone.
    var hints = H.Steward.core.specialists.KIND_HINTS;
    var saved = hints.slice();
    hints.length = 0;
    try {
        t.assert.ok(H.Steward.modules.explorers.summary(h).indexOf('restricted') < 0);
        H.settings.write('explorers', { enabled: true, dispatchDelay: 0,
            kinds: { 77: { tasks: [E.Long], events: true } } });
        t.assert.ok(H.Steward.modules.explorers.summary(h).indexOf('1 kind restricted (1 also during events)') >= 0);
        var lines = H.Steward.modules.explorers.tiles(h)[0].lines;
        t.assert.strictEqual(lines[lines.length - 1], '1 kind restricted');
    } finally {
        for (var i = 0; i < saved.length; i++) hints.push(saved[i]);
    }
});

t.test('the shipped hint counts as one restricted kind', function () {
    var H = bootKinds();
    var E = H.Steward.ExplorerTask;
    var h = helpers(H);
    t.assert.ok(H.Steward.modules.explorers.summary(h).indexOf('1 kind restricted (1 also during events)') >= 0);
    H.settings.write('explorers', { enabled: true, dispatchDelay: 0,
        kinds: { 77: { tasks: [E.Long], events: true } } });
    t.assert.ok(H.Steward.modules.explorers.summary(h).indexOf('2 kinds restricted (2 also during events)') >= 0);
    var lines = H.Steward.modules.explorers.tiles(h)[0].lines;
    t.assert.strictEqual(lines[lines.length - 1], '2 kinds restricted');
});

// ---------------------------------------------------------------------------
// Mode and imported template: the Mode dropdown, the Import preview, the
// live table's template badge and chip, and Save as template.
// ---------------------------------------------------------------------------

var airfs = require('../stubs/airfs');

// A harness with the in-memory file system, one owned explorer "Alpha"
// (uid 1402_0, game uid e1) and the host player at level 60.
function bootTpl() {
    var fs = airfs.make();
    var H = harness.boot({ host: { air: fs.air } });
    jq.install(H);
    H.fs = fs;
    var cls = H.specs.kindClass({}, 1);
    H.host.game.def = function (n) { return n === 'Specialists::cSpecialist' ? cls : null; };
    H.host.game.player = { GetPlayerLevel: function () { return 60; } };
    mount(H, [H.specs.spec({ type: 1, name: 'Alpha', uid: 'e1', uid1: 1402, uid2: 0 })]);
    H.notes = [];
    H.Steward.kernel.ui.notify = function (text) { H.notes.push(text); };
    return H;
}

function buttonByText(H, $el, text) {
    var hit = null;
    $el.find('button').each(function () {
        if (H.ctx.$(this).text() === text) hit = H.ctx.$(this);
    });
    return hit;
}

function selectWith(H, $el, value) {
    var hit = null;
    $el.find('select').each(function () {
        var $s = H.ctx.$(this);
        $s.find('option').each(function () {
            if (H.ctx.$(this).attr('value') === String(value)) hit = $s;
        });
    });
    return hit;
}

t.test('the Mode dropdown writes the mode to the buffer', function () {
    var H = bootTpl();
    var M = H.Steward.SpecialistMode;
    var $el = drawSide(H);
    var $sel = selectWith(H, $el, M.Template);
    t.assert.ok($sel, 'the Mode dropdown exists');
    var labels = [];
    $sel.find('option').each(function () { labels.push(H.ctx.$(this).text()); });
    t.assert.deepStrictEqual(labels, ['Auto', 'Template']);
    $sel.val(M.Template).trigger('change');
    t.assert.strictEqual(helpers(H).get('explorers', 'mode'), M.Template);
});

t.test('Import puts the template in the buffer and previews kept and skipped rows', function () {
    var H = bootTpl();
    var $el = drawSide(H);
    H.fs.disk['C:/docs/t.txt'] = '{"1402_0":"1,6","1999_0":"1,1"}';
    buttonByText(H, $el, 'Import…').click();
    var b = H.fs.browses[0];
    t.assert.ok(b, 'the picker opened');
    H.fs.fire(b.file, 'select', { target: H.fs.file('C:/docs/t.txt') });
    var tpl = plain(helpers(H).get('explorers', 'template'));
    t.assert.strictEqual(tpl.file, 't.txt');
    t.assert.deepStrictEqual(Object.keys(tpl.entries), ['e1']);
    t.assert.strictEqual(tpl.entries.e1.task, H.Steward.ExplorerTask.Prolonged);
    t.assert.deepStrictEqual(H.notes, ['1 entries ready, 1 skipped - Save to keep']);
    var text = $el.text();
    t.assert.ok(text.indexOf('t.txt') >= 0, 'the file name is shown: ' + text);
    t.assert.ok(text.indexOf('kept') >= 0, 'the kept row is listed');
    t.assert.ok(text.indexOf(H.Steward.core.specialists.templates.skipText(H.Steward.TemplateSkip.NotOwned)) >= 0,
        'the skipped row is listed with its reason');
});

t.test('a failed Import tells why and leaves the buffer alone', function () {
    var H = bootTpl();
    var $el = drawSide(H);
    buttonByText(H, $el, 'Import…').click();
    H.fs.fire(H.fs.browses[0].file, 'select', { target: H.fs.file('C:/docs/none.txt') });
    t.assert.strictEqual(H.notes.length, 1);
    t.assert.ok(H.notes[0].indexOf('Template not imported: ') === 0, H.notes[0]);
    t.assert.ok(!helpers(H).get('explorers', 'template'));
});

t.test('the live table shows the template badge and chip in mode Template', function () {
    var H = bootTpl();
    var E = H.Steward.ExplorerTask;
    var base = { enabled: true, dispatchDelay: 0,
        template: { file: 't.txt', entries: { e1: { key: '1402_0', task: E.Long, name: 'Alpha' } } } };
    base.mode = H.Steward.SpecialistMode.Template;
    H.settings.write('explorers', base);
    var $el = render(H);
    t.assert.ok($el.find('tbody tr').eq(0).text().indexOf('template') >= 0, 'badge in the row');
    var labels = [];
    $el.find('.steward-chip').each(function () { labels.push(H.ctx.$(this).text()); });
    t.assert.ok(labels.indexOf('Template 1') >= 0, labels.join('|'));
    var lines = H.Steward.modules.explorers.tiles(helpers(H))[0].lines;
    t.assert.ok(lines.join('|').indexOf('Mode: Template (1 entry)') >= 0, lines.join('|'));

    base.mode = H.Steward.SpecialistMode.Auto;
    H.settings.write('explorers', base);
    $el = render(H);
    t.assert.ok($el.find('tbody tr').eq(0).text().indexOf('template') < 0, 'no badge in Auto');
});

t.test('Save as template writes the host format through the save picker', function () {
    var H = bootTpl();
    var E = H.Steward.ExplorerTask;
    H.settings.write('explorers', { enabled: true, dispatchDelay: 0, overrides: { Alpha: E.Prolonged } });
    var $el = drawSide(H);
    buttonByText(H, $el, 'Save as template').click();
    var b = H.fs.browses[0];
    t.assert.strictEqual(b.save, true);
    H.fs.fire(b.file, 'select', { target: H.fs.file('C:/docs/out.txt') });
    t.assert.deepStrictEqual(JSON.parse(H.fs.disk['C:/docs/out.txt']), { '1402_0': '1,6' });
    t.assert.strictEqual(H.notes.length, 1);
    t.assert.ok(H.notes[0].indexOf('out.txt: 1 explorer written') === 0, H.notes[0]);
});

t.test('Save as template with no owned override opens no dialog and says why', function () {
    var H = bootTpl();
    var $el = drawSide(H);
    buttonByText(H, $el, 'Save as template').click();
    t.assert.strictEqual(H.fs.browses.length, 0);
    t.assert.ok(H.notes[0].indexOf('Template not saved: ') === 0, H.notes[0]);
});

// A stored entry whose explorer is absent from the list: "not owned" only
// when the whole list was read, otherwise the muted reading cell.
function absentEntryText(H, withGhost) {
    var E = H.Steward.ExplorerTask;
    var list = [H.specs.spec({ type: 1, name: 'Alpha', uid: 'e1', uid1: 1402, uid2: 0 })];
    if (withGhost) {
        var ghost = H.specs.spec({ type: 1, name: 'Lost', uid: 'e9', uid1: 1500, uid2: 0 });
        H.specs.ghost(ghost);
        list.push(ghost);
    }
    mount(H, list);
    H.settings.write('explorers', { enabled: true, dispatchDelay: 0,
        mode: H.Steward.SpecialistMode.Template,
        template: { file: 't.txt', entries: { zz: { key: '9999_0', task: E.Long, name: 'Gone' } } } });
    var $el = drawSide(H);
    var cell = null;
    $el.find('tbody tr').each(function () {
        var $r = H.ctx.$(this);
        if ($r.text().indexOf('Gone') >= 0) cell = $r.find('td').last();
    });
    t.assert.ok(cell, 'the stored row is listed');
    return { text: cell.text(), muted: cell.find('.steward-muted').length > 0 || cell.hasClass('steward-muted') };
}

t.test('a stored entry absent from a partial explorer read shows reading, not "not owned"', function () {
    var H = bootTpl();
    var r = absentEntryText(H, true);
    t.assert.strictEqual(r.text, H.Steward.kernel.ui.helpers.READING);
    t.assert.ok(r.muted, 'the cell is muted');
});

t.test('a stored entry absent from a complete explorer read shows "not owned"', function () {
    var H = bootTpl();
    var r = absentEntryText(H, false);
    t.assert.strictEqual(r.text, 'not owned');
});

// The settings field of the given name: its switch and the field itself.
function fieldByName(H, $el, name) {
    var hit = null;
    $el.find('.steward-field').each(function () {
        var $f = H.ctx.$(this);
        if ($f.find('.steward-field-name').eq(0).text() === name) hit = $f;
    });
    return hit;
}

t.test('Event searches over game defaults is a sub toggle, on by default, written to the buffer', function () {
    var H = bootKinds();
    var $el = drawSide(H);
    var $f = fieldByName(H, $el, 'Event searches over game defaults');
    t.assert.ok($f, 'the toggle is rendered');
    t.assert.ok($f.hasClass('steward-sub'));
    var $in = $f.find('input').eq(0);
    t.assert.ok($in.attr('checked'), 'checked by default');
    t.assert.ok(!$in.attr('disabled'), 'enabled with Treasure during events on');
    $in.prop('checked', false);
    $in.trigger('change');
    t.assert.strictEqual(helpers(H).get('explorers', 'eventBeatsHostDefault'), false);
});

t.test('Event searches over game defaults is disabled while the saved Treasure during events is off', function () {
    var H = bootKinds();
    H.settings.write('explorers', { forceTreasureOnEvents: false });
    var $f = fieldByName(H, drawSide(H), 'Event searches over game defaults');
    t.assert.ok($f.hasClass('steward-dis'));
    t.assert.ok($f.find('input').eq(0).attr('disabled'), 'switch disabled');
    t.assert.ok($f.find('input').eq(0).attr('checked'), 'the saved value still shows');
});

// ---------------------------------------------------------------------------
// Save over the client's merging settings store: a cleared row and a replaced
// template must reach the store, not be merged into the old value.
// ---------------------------------------------------------------------------

function mergeOpts() {
    return { realSettings: true, host: { settings: hostStubs.makeSettingsHost({ merge: true }) } };
}

t.test('clearing a saved kind row and saving stores an explicit empty set', function () {
    var H = bootKinds(60, mergeOpts());
    var L = H.Steward.ExplorerTask.Long;
    H.host.settings.settings['steward.explorers'] = { enabled: true, dispatchDelay: 0,
        kinds: { 77: { tasks: [L], events: true } } };
    var $el = openEditor(H);
    chipByLabel(H, $el, 'Long').click();
    t.assert.ok(helpers(H).isChanged('explorers', 'kinds.77'));
    t.assert.ok(H.Steward.kernel.ui.canSave());
    H.Steward.kernel.ui.closeDashboard(true);
    var row = plain(H.settings.read('explorers').kinds['77']);
    t.assert.deepStrictEqual(row.tasks, []);
    t.assert.strictEqual(row.events, false);
});

t.test('a template set over a stored one keeps only the new entries', function () {
    var H = bootKinds(60, mergeOpts());
    H.host.settings.settings['steward.explorers'] = { enabled: true, dispatchDelay: 0,
        template: { file: 'old.txt', entries: { e1: { key: '1_0', task: 1, name: 'Old' } } } };
    helpers(H).set('explorers', 'template',
        { file: 'new.txt', entries: { e2: { key: '2_0', task: 2, name: 'New' } } });
    H.Steward.kernel.ui.closeDashboard(true);
    var tpl = plain(H.settings.read('explorers').template);
    t.assert.strictEqual(tpl.file, 'new.txt');
    t.assert.deepStrictEqual(Object.keys(tpl.entries), ['e2']);
});
