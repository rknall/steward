'use strict';

// The ~Steward~ > Adventures submenu: category folders, greyed rows at no
// maps, and the placeholder rows shown until the game's adventure list is
// readable. Rows are walked through their label/enabled functions, one pass
// object per menu read like the kernel does.

var fsys = require('fs');
var path = require('path');
var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var A = require('../stubs/army');

var assert = t.assert;

var SCEN_DIR = 'C:/client/steward/adventures/scenarios';
var ROOT = path.join(__dirname, '..', '..');
var FIXED = 9; // command rows and their separator before the template part

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function def(name, type, campaign, requiresEvent) {
    return A.adventureDef({ name: name, type: type, campaign: campaign, requiresEvent: requiresEvent });
}

// An adventure manager with no open adventures: an own list that cannot be read
// keeps the map count unknown (reading), so rows need a readable, empty one.
function emptyOwn(H) {
    var prev = H.host.game.def;
    H.host.game.def = function (name) {
        if (name === 'com.bluebyte.tso.adventure.logic::AdventureManager') {
            return { getInstance: function () { return {
                getAdventures: function () { return []; },
                isMyAdventure: function () { return true; }
            }; } };
        }
        return prev(name);
    };
}

// o.defs: adventure definitions (omit for "not readable yet"), o.maps: map
// name -> amount, o.scenarios: id -> file text (the built-in scenarios).
function setup(o) {
    o = o || {};
    var timers = [];
    var fs = airfs.make();
    var H = harness.boot({
        host: { air: fs.air },
        timers: { setTimeout: function (fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; } }
    });
    var S = H.Steward;
    S.modules.adventures.builtinScenarios = o.scenarios || {};
    var s = { H: H, S: S, fs: fs, timers: timers, maps: o.maps || {}, reads: 0, rebuilds: 0 };
    A.install(H, { buffs: [], adventureDefs: o.defs });
    emptyOwn(H);
    s.counts = function () { s.reads++; return plain(s.maps); };
    S.core.buffs.mapCounts = s.counts;
    S.kernel.ui = S.kernel.ui || {};
    S.kernel.ui.refreshModuleMenu = function () { s.rebuilds++; return true; };
    s.menu = S.modules.adventures.menu;
    s.tpl = S.modules.adventures.templates;
    H.clearQueued();
    return s;
}

// Makes the host adventure list readable after the menu was built.
function makeReadable(s, defs) {
    A.install(s.H, { buffs: [], adventureDefs: defs });
    emptyOwn(s.H);
    s.S.core.buffs.mapCounts = s.counts;
}

function save(s, label, adventure) {
    s.tpl.save({
        label: label, adventure: adventure, loadout: 'C:/b/l.json',
        waves: ['C:/b/w1.json'], speedBuff: 'SpeedBuffDefault'
    }, 1000);
}

function labelOf(item, pass) {
    if (item.separator) return '---';
    return typeof item.label === 'function' ? item.label(pass) : item.label;
}

function enabledOf(item, pass) {
    return typeof item.enabled === 'function' ? item.enabled(pass) : item.enabled !== false;
}

// Items -> nested labels; a folder is { 'Name': [children] }.
function labels(items, pass) {
    pass = pass || {};
    var out = [];
    for (var i = 0; i < items.length; i++) {
        if (items[i].items) {
            var folder = {};
            folder[labelOf(items[i], pass)] = labels(items[i].items, pass);
            out.push(folder);
        } else {
            out.push(labelOf(items[i], pass));
        }
    }
    return out;
}

function tail(s) { return plain(labels(s.menu.items()).slice(FIXED)); }

function builtin(id) { return fsys.readFileSync(path.join(ROOT, 'scenarios', id + '.json'), 'utf8'); }

function twinsAdventure() { return JSON.parse(builtin('twins')).adventure; }

// ---- before load ---------------------------------------------------------------

t.test('before load the menu shows greyed loading rows for templates and scenarios', function () {
    var s = setup({ scenarios: { twins: builtin('twins') } });
    save(s, 'Alpha', 'AdvA');
    var items = s.menu.items();
    assert.deepStrictEqual(plain(labels(items).slice(FIXED)), ['Templates (loading…)', '---', 'Scenarios (loading…)']);
    assert.strictEqual(enabledOf(items[FIXED], {}), false);
    assert.strictEqual(enabledOf(items[FIXED + 2], {}), false);
});

t.test('before load with no templates the menu still says No templates yet', function () {
    var s = setup();
    assert.deepStrictEqual(tail(s), ['No templates yet']);
    makeReadable(s, [def('AdvA', 'Mission')]);
    assert.strictEqual(s.menu.sync(), false);
});

// ---- after load ----------------------------------------------------------------

t.test('after load templates sit in type folders with campaign sub-folders above loose entries', function () {
    var s = setup({ defs: [
        def('AdvB', 'Mission'), def('AdvA', 'Mission'), def('AdvC', 'Mission', 'ArabianNights'),
        def('AdvM', 'MiniMission'), def('AdvV', 'Venture')
    ] });
    save(s, 'Zeta', 'AdvB');
    save(s, 'Alpha', 'AdvA');
    save(s, 'Campy', 'AdvC');
    save(s, 'Mini', 'AdvM');
    save(s, 'Vent', 'AdvV');
    save(s, 'Lost', 'NotInDefinitions');
    var camp = s.S.core.adventures.campaignLabel('ArabianNights');
    var top = tail(s);
    var names = top.map(function (e) { return Object.keys(e)[0]; });
    assert.deepStrictEqual(names, ['Missions', 'Mini-missions', 'Ventures', 'Other']);
    var sub = {};
    sub[camp] = ['Campy ×0'];
    assert.deepStrictEqual(top[0].Missions, [sub, 'Alpha ×0', 'Zeta ×0']);
    assert.deepStrictEqual(top[3].Other, ['Lost ×0']);
});

t.test('after load scenarios sit in one Scenarios folder with campaign sub-folders and broken files last', function () {
    var rec = JSON.parse(builtin('twins'));
    var s = setup({ scenarios: { twins: builtin('twins') }, defs: [def(rec.adventure, 'Mission', 'ArabianNights')] });
    s.fs.disk[SCEN_DIR + '/zz_bad.json'] = '{ not json';
    var camp = s.S.core.adventures.campaignLabel('ArabianNights');
    var top = tail(s);
    assert.strictEqual(top[0], 'No templates yet');
    assert.strictEqual(top[1], '---');
    var sub = {};
    sub[camp] = ['Twins ×0'];
    assert.deepStrictEqual(top[2].Scenarios, [sub, 'zz_bad: broken scenario file']);
});

t.test('every built-in scenario is listed under its real name', function () {
    var files = fsys.readdirSync(path.join(ROOT, 'scenarios')).filter(function (f) { return /\.json$/.test(f); });
    var text = {};
    var defs = [];
    var expected = [];
    files.forEach(function (f) {
        var id = f.replace(/\.json$/, '');
        text[id] = builtin(id);
        var rec = JSON.parse(text[id]);
        // A venture file is no scenario: the menu never lists it.
        if (rec.kind === 'venture') return;
        defs.push(def(rec.adventure, 'Mission'));
        expected.push(rec.label + ' ×0');
    });
    var s = setup({ scenarios: text, defs: defs });
    var folder = tail(s)[2].Scenarios;
    assert.strictEqual(folder.length, 11);
    assert.deepStrictEqual(folder.slice().sort(), expected.sort());
    assert.ok(folder.indexOf('A New Experience ×0') !== -1);
    assert.ok(folder.indexOf('Where Do Easter Eggs Come From? ×0') !== -1);
});

t.test('Scenarios menu lists no venture file, readable or broken', function () {
    var rec = JSON.parse(builtin('twins'));
    var venture = JSON.stringify({ version: 1, kind: 'venture', label: 'Queen blocks', adventure: rec.adventure,
        blocks: [{ id: 'a', label: 'A', trips: [{ items: [] }] }] });
    var s = setup({ scenarios: { twins: builtin('twins'), vq: venture },
        defs: [def(rec.adventure, 'Mission', 'ArabianNights')] });
    s.fs.disk[SCEN_DIR + '/zz_vbad.json'] = JSON.stringify({ version: 1, kind: 'venture', label: 'Bad', adventure: rec.adventure, blocks: [] });
    var camp = s.S.core.adventures.campaignLabel('ArabianNights');
    var sub = {};
    sub[camp] = ['Twins \u00d70'];
    var folder = tail(s)[2].Scenarios;
    assert.deepStrictEqual(folder, [sub]);
});

// ---- maps ----------------------------------------------------------------------

t.test('a row at ×0 is greyed and at ×1 is enabled', function () {
    var adv = twinsAdventure();
    var s = setup({ scenarios: { twins: builtin('twins') }, maps: { AdvA: 0 },
        defs: [def('AdvA', 'Mission'), def(adv, 'Mission')] });
    save(s, 'Alpha', 'AdvA');
    var items = s.menu.items();
    var tplRow = items[FIXED].items[0];
    var scnRow = items[FIXED + 2].items[0];
    assert.strictEqual(labelOf(tplRow, {}), 'Alpha ×0');
    assert.strictEqual(enabledOf(tplRow, {}), false);
    assert.strictEqual(enabledOf(scnRow, {}), false);
    s.maps.AdvA = 1;
    s.maps[adv] = 1;
    assert.strictEqual(enabledOf(tplRow, {}), true);
    assert.strictEqual(enabledOf(scnRow, {}), true);
    assert.strictEqual(labelOf(tplRow, {}), 'Alpha ×1');
});

t.test('an unreadable pass keeps the last readable enabled state and a never-read row is greyed', function () {
    var s = setup({ maps: { AdvA: 2 }, defs: [def('AdvA', 'Mission')] });
    save(s, 'Alpha', 'AdvA');
    var row = s.menu.items()[FIXED].items[0];
    var unreadable = function () { return null; };
    assert.strictEqual(enabledOf(row, {}), true);
    s.S.core.buffs.mapCounts = unreadable;
    assert.strictEqual(enabledOf(row, {}), true);
    assert.strictEqual(labelOf(row, {}), 'Alpha (reading...)');
    s.maps.AdvA = 0;
    s.S.core.buffs.mapCounts = s.counts;
    assert.strictEqual(enabledOf(row, {}), false);
    s.S.core.buffs.mapCounts = unreadable;
    assert.strictEqual(enabledOf(row, {}), false);
    var fresh = s.menu.items()[FIXED].items[0];
    assert.strictEqual(enabledOf(fresh, {}), false);
    assert.strictEqual(labelOf(fresh, {}), 'Alpha (reading...)');
});

t.test('label and enabled share one star-menu read per pass', function () {
    var adv = twinsAdventure();
    var s = setup({ scenarios: { twins: builtin('twins') }, maps: { AdvA: 1 },
        defs: [def('AdvA', 'Mission'), def(adv, 'Mission')] });
    save(s, 'Alpha', 'AdvA');
    save(s, 'Beta', 'AdvA');
    var items = s.menu.items();
    s.reads = 0;
    var pass = {};
    var rows = [items[FIXED].items[0], items[FIXED].items[1], items[FIXED + 2].items[0]];
    for (var i = 0; i < rows.length; i++) {
        labelOf(rows[i], pass);
        enabledOf(rows[i], pass);
    }
    assert.strictEqual(s.reads, 1);
});

// ---- the one automatic rebuild ---------------------------------------------------

t.test('the loading row asks for exactly one rebuild once definitions become readable', function () {
    var s = setup();
    save(s, 'Alpha', 'AdvA');
    var row = s.menu.items()[FIXED];
    var base = s.timers.length;
    for (var i = 0; i < 5; i++) assert.strictEqual(labelOf(row, {}), 'Templates (loading…)');
    assert.strictEqual(s.timers.length, base);
    makeReadable(s, [def('AdvA', 'Mission')]);
    labelOf(row, {});
    assert.strictEqual(s.timers.length, base + 1);
    assert.strictEqual(s.timers[base].ms, 0);
    labelOf(row, {});
    labelOf(row, {});
    assert.strictEqual(s.timers.length, base + 1);
    assert.strictEqual(s.rebuilds, 0);
    s.timers[base].fn();
    assert.strictEqual(s.rebuilds, 1);
    s.menu.items();
    assert.strictEqual(s.menu.sync(), false);
    labelOf(row, {});
    assert.strictEqual(s.timers.length, base + 1);
    assert.strictEqual(s.rebuilds, 1);
});

t.test('two loading rows probe the definitions once per pass', function () {
    var s = setup({ scenarios: { twins: builtin('twins') } });
    save(s, 'Alpha', 'AdvA');
    var items = s.menu.items();
    var probes = 0;
    var adv = s.S.core.adventures;
    var orig = adv.definitions;
    adv.definitions = function () { probes++; return orig.apply(adv, arguments); };
    var pass = {};
    labelOf(items[FIXED], pass);
    labelOf(items[FIXED + 2], pass);
    assert.strictEqual(probes, 1);
    labelOf(items[FIXED], {});
    assert.strictEqual(probes, 2);
});

t.test('a build with readable definitions shows folders at once and needs no automatic rebuild', function () {
    var s = setup({ defs: [def('AdvA', 'Mission')] });
    save(s, 'Alpha', 'AdvA');
    var base = s.timers.length;
    var items = s.menu.items();
    assert.deepStrictEqual(plain(labels(items).slice(FIXED)), [{ Missions: ['Alpha ×0'] }]);
    for (var i = 0; i < 3; i++) labels(items);
    assert.strictEqual(s.timers.length, base);
    assert.strictEqual(s.menu.sync(), false);
    assert.strictEqual(s.rebuilds, 0);
});

t.test('sync after load rebuilds once on a user action and then not again', function () {
    var s = setup({ defs: [def('AdvA', 'Mission'), def('AdvB', 'Mission')] });
    save(s, 'Alpha', 'AdvA');
    s.menu.items();
    assert.strictEqual(s.menu.sync(), false);
    save(s, 'Beta', 'AdvB');
    assert.strictEqual(s.menu.sync(), true);
    assert.strictEqual(s.rebuilds, 1);
    s.menu.items();
    assert.strictEqual(s.menu.sync(), false);
    assert.strictEqual(s.rebuilds, 1);
});

// ---- Queues folder ----------------------------------------------------------

// Saves a queue of template entries under `label`; an entry is an id or
// [id, runs] (runs default 1). Returns its id.
function saveQueue(s, label, entries, extra) {
    var rec = s.S.modules.adventures.queues.normalize({
        label: label,
        entries: entries.map(function (e) {
            return { kind: 'template', id: Array.isArray(e) ? e[0] : e, count: Array.isArray(e) ? e[1] : 1 };
        }),
        noMap: extra && extra.noMap
    });
    var r = s.S.modules.adventures.queues.save(rec, 5000);
    assert.ok(r.ok, JSON.stringify(r));
    return r.id;
}

function saveTpl(s, label, adventure) {
    return s.tpl.save({
        label: label, adventure: adventure, loadout: 'C:/b/l.json',
        waves: ['C:/b/w1.json'], speedBuff: 'SpeedBuffDefault'
    }, 1000).id;
}

function queuesFolder(items) {
    for (var i = 0; i < items.length; i++) if (items[i].label === 'Queues') return { at: i, item: items[i] };
    return null;
}

t.test('no Queues folder without a queue', function () {
    var s = setup({ defs: [def('AdvA', 'Mission')] });
    save(s, 'Alpha', 'AdvA');
    assert.strictEqual(queuesFolder(s.menu.items()), null);
});

t.test('the Skip entry command sits after End repetition', function () {
    var s = setup({ defs: [def('AdvA', 'Mission')] });
    var names = s.menu.COMMANDS.map(function (c) { return c.name; });
    assert.deepStrictEqual(plain(names), ['pause', 'resume', 'endRepetition', 'skipEntry', 'stop']);
    assert.strictEqual(plain(labels(s.menu.items()))[6], 'Skip entry');
});

// A queue's submenu in the Queues folder, found by the label its head starts with.
function queueMenu(s, label) {
    var q = queuesFolder(s.menu.items());
    assert.ok(q, 'folder');
    for (var i = 0; i < q.item.items.length; i++) {
        var it = q.item.items[i];
        if (it.items && labelOf(it, {}).indexOf(label + ' ') === 0) return it;
    }
    throw new Error('no queue ' + label);
}

function entryRows(sub, pass) {
    return plain(sub.items.slice(2).map(function (it) { return labelOf(it, pass || {}); }));
}

var EVENT = [
    ['Chain', 'AdvChain', 10, 10], ['Island of the Pirates', 'AdvIsland', 5, 0],
    ['The Black Knights', 'AdvKnights', 10, 4], ['Victor the Vicious', 'AdvVictor', 2, 6],
    ['Sons of the Veld', 'AdvSons', 1, 1], ['Horseback', 'AdvHorse', 4, 9],
    ['Dark Priests', 'AdvPriests', 3, 3]
];

// A world with the Event loop queue of seven entries: [label, adventure, runs, maps].
function eventWorld() {
    var maps = {};
    var defs = [];
    EVENT.forEach(function (e) { maps[e[1]] = e[3]; defs.push(def(e[1], 'Mission')); });
    var s = setup({ maps: maps, defs: defs });
    var entries = EVENT.map(function (e) { return [saveTpl(s, e[0], e[1]), e[2]]; });
    s.id = saveQueue(s, 'Event loop', entries);
    s.mark = s.S.modules.adventures.runmenu.MARK;
    return s;
}

// The state of a run of the saved queue, as the run starts it: a copy of the
// queue at entry `index`, `finished` of `count` runs of it done.
function runQueue(s, index, finished, count, change) {
    var qs = s.S.modules.adventures.queues;
    var q = JSON.parse(JSON.stringify(qs.toRun(qs.get(s.id))));
    q.index = index;
    if (change) change(q);
    var st = s.S.modules.adventures.state;
    st.current().request = { templateId: '', label: 'Event loop', count: count, finished: finished, queue: q };
    st.current().run = null;
}

t.test('the Queues folder follows Scenarios and each queue is a submenu', function () {
    var s = setup({
        scenarios: { twins: builtin('twins') }, maps: { AdvA: 2, AdvB: 0 },
        defs: [def('AdvA', 'Mission'), def('AdvB', 'Mission')]
    });
    var a = saveTpl(s, 'Alpha', 'AdvA');
    var b = saveTpl(s, 'Beta', 'AdvB');
    saveQueue(s, 'Long', [a, b]);
    saveQueue(s, 'Dry', [b, a]);
    var items = s.menu.items();
    var q = queuesFolder(items);
    assert.ok(q, 'folder');
    assert.strictEqual(labelOf(items[q.at - 1], {}), 'Scenarios');
    assert.deepStrictEqual(plain(q.item.items.map(function (it) { return labelOf(it, {}); })),
        ['Dry (1 of 2)  1/0 1/2', 'Long (1 of 2)  1/2 1/0']);
});

t.test('a queue head has items and no onSelect, and its Start row starts the queue', function () {
    var s = setup({ maps: { AdvA: 1 }, defs: [def('AdvA', 'Mission')] });
    var a = saveTpl(s, 'Alpha', 'AdvA');
    var id = saveQueue(s, 'Solo', [a]);
    var head = queueMenu(s, 'Solo');
    assert.ok(head.items.length > 0);
    assert.strictEqual(head.onSelect, undefined);
    var called = [];
    s.S.modules.adventures.run.startQueue = function (x) { called.push(x); };
    head.items[0].onSelect();
    assert.deepStrictEqual(called, [id]);
    assert.strictEqual(head.items[1].separator, true);
});

t.test('one entry: head, Start row and entry row texts', function () {
    var s = setup({ maps: { AdvChain: 5 }, defs: [def('AdvChain', 'Mission')] });
    var a = saveTpl(s, 'Chain', 'AdvChain');
    saveQueue(s, 'Solo', [[a, 3]]);
    var head = queueMenu(s, 'Solo');
    var todo = s.S.modules.adventures.runmenu.MARK.todo;
    assert.strictEqual(labelOf(head, {}), 'Solo (1 of 1)  3/5');
    assert.strictEqual(labelOf(head.items[0], {}), 'Start queue ×5');
    assert.deepStrictEqual(entryRows(head), [todo + '  1. Chain  3 runs, 5 maps']);
    assert.strictEqual(enabledOf(head.items[2], {}), false);
});

t.test('two entries: both pairs, Start row and entry rows', function () {
    var s = setup({ maps: { AdvK: 10, AdvS: 2 }, defs: [def('AdvK', 'Mission'), def('AdvS', 'Mission')] });
    var k = saveTpl(s, 'The Black Knights', 'AdvK');
    var v = saveTpl(s, 'Sons of the Veld', 'AdvS');
    saveQueue(s, 'Two step', [[k, 10], [v, 5]]);
    var head = queueMenu(s, 'Two step');
    var todo = s.S.modules.adventures.runmenu.MARK.todo;
    assert.strictEqual(labelOf(head, {}), 'Two step (1 of 2)  10/10 5/2');
    assert.strictEqual(labelOf(head.items[0], {}), 'Start queue ×10');
    assert.deepStrictEqual(entryRows(head), [
        todo + '  1. The Black Knights  10 runs, 10 maps',
        todo + '  2. Sons of the Veld  5 runs, 2 maps'
    ]);
    assert.deepStrictEqual(plain(head.items.slice(2).map(function (it) { return enabledOf(it, {}); })), [false, false]);
});

t.test('seven entries: the head cuts after four pairs, the rows list all', function () {
    var s = eventWorld();
    var head = queueMenu(s, 'Event loop');
    var todo = s.mark.todo;
    assert.strictEqual(labelOf(head, {}), 'Event loop (1 of 7)  10/10 5/0 10/4 2/6 +3');
    assert.strictEqual(labelOf(head.items[0], {}), 'Start queue ×10');
    assert.deepStrictEqual(entryRows(head), [
        todo + '  1. Chain  10 runs, 10 maps',
        todo + '  2. Island of the Pirates  5 runs, 0 maps  (no map)',
        todo + '  3. The Black Knights  10 runs, 4 maps',
        todo + '  4. Victor the Vicious  2 runs, 6 maps',
        todo + '  5. Sons of the Veld  1 run, 1 map',
        todo + '  6. Horseback  4 runs, 9 maps',
        todo + '  7. Dark Priests  3 runs, 3 maps'
    ]);
    head.items.slice(2).forEach(function (it) { assert.strictEqual(enabledOf(it, {}), false); });
});

t.test('the Start row is greyed when the Start entry has no map', function () {
    var s = setup({
        maps: { AdvA: 2, AdvB: 0 }, defs: [def('AdvA', 'Mission'), def('AdvB', 'Mission')]
    });
    var a = saveTpl(s, 'Alpha', 'AdvA');
    var b = saveTpl(s, 'Beta', 'AdvB');
    saveQueue(s, 'Long', [a, b]);
    saveQueue(s, 'Dry', [b, a]);
    var long = queueMenu(s, 'Long');
    var dry = queueMenu(s, 'Dry');
    assert.strictEqual(labelOf(long.items[0], {}), 'Start queue ×2');
    assert.strictEqual(enabledOf(long.items[0], {}), true);
    assert.strictEqual(labelOf(dry.items[0], {}), 'Start queue ×0');
    assert.strictEqual(enabledOf(dry.items[0], {}), false);
});

t.test('a queue with no-map skip starts at the first entry that has a map', function () {
    var s = setup({
        maps: { AdvA: 3, AdvB: 0, AdvC: 0 },
        defs: [def('AdvA', 'Mission'), def('AdvB', 'Mission'), def('AdvC', 'Mission')]
    });
    var a = saveTpl(s, 'Alpha', 'AdvA');
    var b = saveTpl(s, 'Beta', 'AdvB');
    var c = saveTpl(s, 'Gamma', 'AdvC');
    saveQueue(s, 'Skipper', [b, a], { noMap: 'skip' });
    saveQueue(s, 'Empty', [b, c], { noMap: 'skip' });
    var sk = queueMenu(s, 'Skipper');
    assert.strictEqual(labelOf(sk, {}), 'Skipper (2 of 2)  1/0 1/3');
    assert.strictEqual(labelOf(sk.items[0], {}), 'Start queue ×3');
    assert.strictEqual(enabledOf(sk.items[0], {}), true);
    var em = queueMenu(s, 'Empty');
    assert.strictEqual(labelOf(em, {}), 'Empty (none of 2)  1/0 1/0');
    assert.strictEqual(labelOf(em.items[0], {}), 'Start queue ×0');
    assert.strictEqual(enabledOf(em.items[0], {}), false);
});


// An adventure manager whose list cannot be read: the own list is unreadable.
function unreadableOwn(H) {
    var prev = H.host.game.def;
    H.host.game.def = function (name) {
        if (name === 'com.bluebyte.tso.adventure.logic::AdventureManager') {
            return { getInstance: function () { return {
                getAdventures: function () { return null; },
                isMyAdventure: function () { return true; }
            }; } };
        }
        return prev(name);
    };
}

t.test('queue texts say reading while the star menu or the own list cannot be read', function () {
    var s = setup({ maps: { AdvA: 2 }, defs: [def('AdvA', 'Mission')] });
    var a = saveTpl(s, 'Alpha', 'AdvA');
    saveQueue(s, 'Solo', [[a, 3]]);
    var head = queueMenu(s, 'Solo');
    var todo = s.S.modules.adventures.runmenu.MARK.todo;
    var start = head.items[0];
    assert.strictEqual(enabledOf(start, {}), true);
    s.S.core.buffs.mapCounts = function () { return null; };
    assert.strictEqual(labelOf(head, {}), 'Solo (1 entry) (reading...)', 'never a count or ?');
    assert.strictEqual(labelOf(start, {}), 'Start queue (reading...)');
    assert.strictEqual(entryRows(head)[0], todo + '  1. Alpha  3 runs, (reading...)');
    assert.strictEqual(enabledOf(start, {}), true, 'the last readable state stays');
    s.S.core.buffs.mapCounts = s.counts;
    unreadableOwn(s.H);
    assert.strictEqual(labelOf(head, {}), 'Solo (1 entry) (reading...)', 'an unreadable own list is no 0 maps');
    assert.strictEqual(labelOf(start, {}), 'Start queue (reading...)');
    assert.strictEqual(enabledOf(start, {}), true);
    emptyOwn(s.H);
    assert.strictEqual(labelOf(head, {}), 'Solo (1 of 1)  3/2');
    assert.strictEqual(labelOf(start, {}), 'Start queue ×2');
    assert.strictEqual(entryRows(head)[0], todo + '  1. Alpha  3 runs, 2 maps');
});

t.test('a running queue marks done, current and todo entries in the head and rows', function () {
    var s = eventWorld();
    var head = queueMenu(s, 'Event loop');
    var M = s.mark;
    var S = s.S;
    [null, { status: S.RunStatus.Running }].forEach(function (run) {
        runQueue(s, 2, 1, 10);
        S.modules.adventures.state.current().run = run;
        assert.strictEqual(labelOf(head, {}), 'Event loop (' + M.now + ' 3 of 7)  10/10 5/0 10/4 2/6 +3');
        var rows = entryRows(head);
        assert.strictEqual(rows[0], M.done + '  1. Chain  10 runs, 10 maps');
        assert.strictEqual(rows[1], M.done + '  2. Island of the Pirates  5 runs, 0 maps  (no map)');
        assert.strictEqual(rows[2], M.now + '  3. The Black Knights  10 runs, run 2/10');
        assert.strictEqual(rows[3], M.todo + '  4. Victor the Vicious  2 runs, 6 maps');
        assert.strictEqual(rows[6], M.todo + '  7. Dark Priests  3 runs, 3 maps');
    });
});

t.test('a finished run, another queue or an edited queue show the idle texts', function () {
    var s = eventWorld();
    var head = queueMenu(s, 'Event loop');
    var S = s.S;
    var idle = 'Event loop (1 of 7)  10/10 5/0 10/4 2/6 +3';
    runQueue(s, 2, 1, 10);
    S.modules.adventures.state.current().run = { status: S.RunStatus.Done };
    assert.strictEqual(labelOf(head, {}), idle);
    assert.strictEqual(entryRows(head)[0], s.mark.todo + '  1. Chain  10 runs, 10 maps');
    runQueue(s, 2, 1, 10, function (q) { q.id = 'other'; });
    assert.strictEqual(labelOf(head, {}), idle);
    runQueue(s, 2, 1, 10, function (q) { q.entries[3].count = 7; });
    assert.strictEqual(labelOf(head, {}), idle);
    assert.strictEqual(entryRows(head)[2], s.mark.todo + '  3. The Black Knights  10 runs, 4 maps');
});

t.test('the running head keeps the reading wording while the maps are unread', function () {
    var s = eventWorld();
    var head = queueMenu(s, 'Event loop');
    runQueue(s, 2, 1, 10);
    s.S.core.buffs.mapCounts = function () { return null; };
    assert.strictEqual(labelOf(head, {}), 'Event loop (' + s.mark.now + ' 3 of 7) (reading...)');
});

t.test('a broken file is a disabled row last in the Queues folder', function () {
    var s = setup({ maps: { AdvA: 1 }, defs: [def('AdvA', 'Mission')] });
    var a = saveTpl(s, 'Alpha', 'AdvA');
    saveQueue(s, 'Solo', [a]);
    var qs = s.S.modules.adventures.queues;
    s.S.kernel.files.writeText(qs.pathOf('aaa-bad'), '{ nope');
    var q = queuesFolder(s.menu.items());
    assert.deepStrictEqual(plain(labels(q.item.items)), [
        { 'Solo (1 of 1)  1/1': ['Start queue ×1', '---', s.S.modules.adventures.runmenu.MARK.todo + '  1. Alpha  1 run, 1 map'] },
        'aaa-bad.json (unreadable)'
    ]);
    assert.strictEqual(enabledOf(q.item.items[1], {}), false);
});

t.test('one pass reads the star menu once for the head, Start row and all entry rows', function () {
    var s = eventWorld();
    var head = queueMenu(s, 'Event loop');
    var pass = {};
    s.reads = 0;
    labelOf(head, pass);
    head.items.forEach(function (it) { if (!it.separator) { labelOf(it, pass); enabledOf(it, pass); } });
    assert.strictEqual(s.reads, 1);
});

t.test('a changed run count rebuilds the menu, a status pass does not', function () {
    var s = eventWorld();
    s.menu.items();
    assert.strictEqual(s.menu.sync(), false);
    var qs = s.S.modules.adventures.queues;
    var rec = qs.get(s.id);
    rec.entries[3].count = 7;
    assert.ok(qs.save(rec, 6000).ok);
    assert.strictEqual(s.menu.sync(), true);
    var items = s.menu.items();
    runQueue(s, 2, 1, 10);
    for (var i = 0; i < 3; i++) labels(items);
    assert.strictEqual(s.menu.sync(), false);
});


t.test('queues show one greyed loading row until the definitions are readable', function () {
    var s = setup({});
    save(s, 'Alpha', 'AdvA');
    var a = s.tpl.list()[0].id;
    saveQueue(s, 'Solo', [a]);
    var items = s.menu.items();
    var q = queuesFolder(items);
    assert.strictEqual(q, null);
    var last = items[items.length - 1];
    assert.strictEqual(labelOf(last, {}), 'Queues (loading…)');
    assert.strictEqual(enabledOf(last, {}), false);
});

t.test('saving or removing a queue changes the signature, a status read does not rebuild', function () {
    var s = setup({ maps: { AdvA: 1 }, defs: [def('AdvA', 'Mission')] });
    var a = saveTpl(s, 'Alpha', 'AdvA');
    s.menu.items();
    assert.strictEqual(s.menu.sync(), false);
    var id = saveQueue(s, 'Solo', [a]);
    assert.strictEqual(s.menu.sync(), true);
    var items = s.menu.items();
    for (var i = 0; i < 3; i++) labels(items);
    assert.strictEqual(s.menu.sync(), false);
    assert.strictEqual(s.rebuilds, 1);
    s.S.modules.adventures.queues.remove(id);
    assert.strictEqual(s.menu.sync(), true);
});
