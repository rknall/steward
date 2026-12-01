'use strict';

// The Explorers tab: the live table and the overview tile over one list read,
// and what they show while that read is not settled.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');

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
function bootKinds(level) {
    var H = harness.boot();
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
    t.assert.ok(H.Steward.modules.explorers.summary(h).indexOf('restricted') < 0);
    H.settings.write('explorers', { enabled: true, dispatchDelay: 0,
        kinds: { 77: { tasks: [E.Long], events: true } } });
    t.assert.ok(H.Steward.modules.explorers.summary(h).indexOf('1 kind restricted (1 also during events)') >= 0);
    var lines = H.Steward.modules.explorers.tiles(h)[0].lines;
    t.assert.strictEqual(lines[lines.length - 1], '1 kind restricted');
});
