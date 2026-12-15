'use strict';

// The client's per-specialist template files: parsing, the classification of
// each row against the owned specialists, the explorer export and the two
// picker round trips.

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

function boot(opts) {
    opts = opts || {};
    var fs = airfs.make();
    var H = harness.boot({ host: { air: fs.air } });
    H.fs = fs;
    H.host.game.player = { GetPlayerLevel: function () { return opts.level || 60; } };
    return H;
}

// The classifier takes base type 1 for an explorer and 2 for a geologist.
function expl(H, uid1, uid2, extra) {
    var o = extra || {};
    o.type = 1;
    o.uid = o.uid || ('e' + uid1 + '_' + uid2);
    o.uid1 = uid1;
    o.uid2 = uid2;
    return H.specs.spec(o);
}

function geo(H, uid1, uid2, extra) {
    var o = extra || {};
    o.type = 2;
    o.uid = o.uid || ('g' + uid1 + '_' + uid2);
    o.uid1 = uid1;
    o.uid2 = uid2;
    return H.specs.spec(o);
}

function mount(H, list) {
    var z = H.zone.zone()
        .specialists(list)
        .mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;
    return z;
}

function tpl(H) { return H.Steward.core.specialists.templates; }

function erudite(H, spec) {
    spec.getSkillTree = function () {
        return {
            getItems_vector: function () {
                return [{
                    getId:    function () { return H.Steward.ExplorerSkill.TravellingErudite; },
                    getLevel: function () { return 1; }
                }];
            }
        };
    };
}

function skips(r) {
    return plain(r.rows.map(function (row) { return row.skip; }));
}

// ---- parse ------------------------------------------------------------------

t.test('parse: bad JSON and a non-object root fail, an object gives ordered rows', function () {
    var H = boot();
    var p = tpl(H).parse;
    assert.strictEqual(p('{nope').ok, false);
    assert.strictEqual(p('[1,2]').ok, false);
    assert.strictEqual(p('"x"').ok, false);
    assert.strictEqual(p('null').ok, false);
    var ok = p('{"1_0":"1,1","2_0":"0","3_0":7}');
    assert.strictEqual(ok.ok, true);
    assert.deepStrictEqual(plain(ok.pairs), [
        { key: '1_0', value: '1,1' }, { key: '2_0', value: '0' }, { key: '3_0', value: 7 }
    ]);
});

// ---- read: explorers ----------------------------------------------------------

t.test('read explorers: keeps owned runnable rows and skips each other case with its reason', function () {
    var H = boot();
    var S = H.Steward;
    var plainOne = expl(H, 1402, 0, { name: 'Alpha' });
    var noSkill  = expl(H, 1403, 0);
    var skilled  = expl(H, 1404, 0);
    erudite(H, skilled);
    var other    = expl(H, 1405, 0);
    mount(H, [plainOne, noSkill, skilled, other, geo(H, 2001, 0), geo(H, 2002, 0)]);

    var text = JSON.stringify({
        '1402_0': '1,6',      // kept: Prolonged
        '1405_0': '0',        // no task
        'bad-key': '1,1',     // malformed key
        '1403_0 ': '1,1',     // malformed key (trailing space)
        '1406_0': 'x,y',      // malformed value
        '1407_0': '1,1',      // not owned
        '2001_0': '1,1',      // a geologist under an explorer file
        '2002_0': '0,3',      // a deposit pair under an explorer file
        '1403_1': '1,1',      // not owned (uid2 differs)
        '1403_0': '1,4',      // Erudite without the skill
        '1404_0': '1,4'       // Erudite with the skill
    });
    var r = tpl(H).read(text, S.SpecialistType.Explorer);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(skips(r), [
        null,
        S.TemplateSkip.NoTask,
        S.TemplateSkip.Malformed,
        S.TemplateSkip.Malformed,
        S.TemplateSkip.Malformed,
        S.TemplateSkip.NotOwned,
        S.TemplateSkip.WrongType,
        S.TemplateSkip.WrongType,
        S.TemplateSkip.NotOwned,
        S.TemplateSkip.CannotRun,
        null
    ]);
    assert.strictEqual(r.kept, 2);
    assert.strictEqual(r.skipped, 9);
    assert.deepStrictEqual(Object.keys(r.entries).sort(), ['e1402_0', 'e1404_0']);
    var e = r.entries.e1402_0;
    assert.strictEqual(e.key, '1402_0');
    assert.strictEqual(e.task, S.ExplorerTask.Prolonged);
    assert.strictEqual(e.name, 'Alpha');
    assert.strictEqual(r.entries.e1404_0.task, S.ExplorerTask.TravellingErudite);
    assert.strictEqual(r.rows[0].uidKey, 'e1402_0');
    assert.strictEqual(typeof r.rows[0].label, 'string');
});

t.test('read explorers: a task above the player level cannot run', function () {
    var H = boot({ level: 30 });
    mount(H, [expl(H, 1402, 0), expl(H, 1403, 0)]);
    var r = tpl(H).read('{"1402_0":"1,6","1403_0":"1,1"}', H.Steward.SpecialistType.Explorer);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(skips(r), [H.Steward.TemplateSkip.CannotRun, null]);
    assert.deepStrictEqual(Object.keys(r.entries), ['e1403_0']);
});

t.test('read: a partial specialist list or an unreadable player level is a failure', function () {
    var H = boot();
    var ghost = expl(H, 1402, 0);
    H.specs.ghost(ghost);
    mount(H, [ghost, expl(H, 1403, 0)]);
    var r = tpl(H).read('{"1403_0":"1,1"}', H.Steward.SpecialistType.Explorer);
    assert.strictEqual(r.ok, false);
    assert.ok(r.why);

    var L = boot({ level: 0 });
    L.host.game.player = { GetPlayerLevel: function () { return 0; } };
    mount(L, [expl(L, 1403, 0)]);
    var lr = tpl(L).read('{"1403_0":"1,1"}', L.Steward.SpecialistType.Explorer);
    assert.strictEqual(lr.ok, false);
});

t.test('read: bad JSON fails with the parse reason', function () {
    var H = boot();
    mount(H, [expl(H, 1402, 0)]);
    var r = tpl(H).read('oops', H.Steward.SpecialistType.Explorer);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.why, 'not valid JSON');
});

// ---- read: geologists ---------------------------------------------------------

t.test('read geologists: keeps the deposit name and skips the other cases', function () {
    var H = boot({ level: 30 });
    var S = H.Steward;
    var ix = S.core.deposits.indexOf;
    mount(H, [geo(H, 2001, 0, { name: 'Gamma' }), geo(H, 2002, 0), geo(H, 2003, 0), expl(H, 1402, 0)]);
    var r = tpl(H).read(JSON.stringify({
        '2001_0': '0,' + ix('IronOre'),   // kept
        '2002_0': '0,' + ix('Granite'),   // Granite needs level 60
        '2003_0': '1,6',                  // an explorer pair
        '1402_0': '0,' + ix('IronOre'),   // an explorer under a geologist file
        '2004_0': '0,' + ix('IronOre'),   // not owned
        '2003_1': '0,99'                  // not owned
    }), S.SpecialistType.Geologist);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(skips(r), [
        null, S.TemplateSkip.CannotRun, S.TemplateSkip.WrongType, S.TemplateSkip.WrongType,
        S.TemplateSkip.NotOwned, S.TemplateSkip.NotOwned
    ]);
    assert.deepStrictEqual(Object.keys(r.entries), ['g2001_0']);
    assert.strictEqual(r.entries.g2001_0.deposit, 'IronOre');
    assert.strictEqual(r.entries.g2001_0.name, 'Gamma');
    assert.strictEqual(r.entries.g2001_0.key, '2001_0');
});

t.test('read geologists: an unknown deposit index is a wrong-type row', function () {
    var H = boot();
    mount(H, [geo(H, 2001, 0)]);
    var r = tpl(H).read('{"2001_0":"0,99"}', H.Steward.SpecialistType.Geologist);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(skips(r), [H.Steward.TemplateSkip.WrongType]);
});

// ---- skipText -------------------------------------------------------------------

t.test('skipText gives a short word per reason', function () {
    var H = boot();
    var S = H.Steward;
    var s = tpl(H).skipText;
    assert.strictEqual(s(S.TemplateSkip.NoTask), 'no task');
    assert.strictEqual(s(S.TemplateSkip.NotOwned), 'not owned');
    assert.strictEqual(s(S.TemplateSkip.CannotRun), 'cannot run');
    assert.strictEqual(s('whatever'), 'whatever');
});

// ---- exportExplorers --------------------------------------------------------------

t.test('exportExplorers writes owned runnable overrides in the client format', function () {
    var H = boot();
    var S = H.Steward;
    var skilled = expl(H, 1404, 0, { name: 'Skilled' });
    erudite(H, skilled);
    mount(H, [
        expl(H, 1402, 0, { name: 'Twin' }), expl(H, 1403, 5, { name: 'Twin' }),
        expl(H, 1410, 0, { name: 'Plain' }), skilled, expl(H, 1411, 0, { name: 'NoSkill' }),
        geo(H, 2001, 0, { name: 'Geo' })
    ]);
    var r = tpl(H).exportExplorers({
        Twin: S.ExplorerTask.Prolonged,
        Skilled: S.ExplorerTask.TravellingErudite,
        NoSkill: S.ExplorerTask.TravellingErudite,
        Ghostly: S.ExplorerTask.Short,
        Geo: S.ExplorerTask.Short,
        Plain: ''
    });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(plain(JSON.parse(r.text)), {
        '1402_0': '1,6', '1403_5': '1,6', '1404_0': '1,4'
    });
    assert.deepStrictEqual(plain(r.written.map(function (w) { return w.key; })), ['1402_0', '1403_5', '1404_0']);
    var why = {};
    r.skipped.forEach(function (x) { why[x.name] = x.why; });
    assert.ok(/cannot run/.test(why.NoSkill));
    assert.strictEqual(why.Ghostly, 'not owned');
    assert.strictEqual(why.Geo, 'not owned');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(why, 'Plain'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(why, 'Twin'), false);
});

t.test('exportExplorers skips an unknown task and an explorer without a template key', function () {
    var H = boot();
    mount(H, [expl(H, 1402, 0, { name: 'One' }), H.specs.spec({ type: 1, name: 'NoKey', uid: 'nk', uidParts: false })]);
    var r = tpl(H).exportExplorers({ One: 'NotATask', NoKey: H.Steward.ExplorerTask.Short });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.text, '{}');
    assert.deepStrictEqual(plain(r.skipped), [
        { name: 'One', why: 'unknown task' }, { name: 'NoKey', why: 'no unique id' }
    ]);
});

// ---- templateKey and explorerTaskPair -----------------------------------------------

t.test('templateKey joins both unique id parts and is null without them', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    assert.strictEqual(c.templateKey(expl(H, 1402, 0)), '1402_0');
    assert.strictEqual(c.templateKey(expl(H, 7, 12)), '7_12');
    assert.strictEqual(c.templateKey(H.specs.spec({ type: 1, uidParts: false })), null);
    assert.strictEqual(c.templateKey(expl(H, 1402, undefined)), null);
    assert.strictEqual(c.templateKey(expl(H, 'a', 0)), null);
    assert.strictEqual(c.templateKey(expl(H, NaN, 0)), null);
    assert.strictEqual(c.templateKey(null), null);
    assert.strictEqual(c.templateKey({ GetUniqueID: function () { throw new Error('gone'); } }), null);
    // The key comes from the integer parts alone; toKeyString is not needed.
    assert.strictEqual(c.templateKey({ GetUniqueID: function () { return { uniqueID1: 1, uniqueID2: 2 }; } }), '1_2');
    assert.strictEqual(c.templateKey({ GetUniqueID: function () { return { uniqueID1: 1.5, uniqueID2: 2 }; } }), null);
});

t.test('explorerTaskPair is the inverse of rawToExplorerTask', function () {
    var H = boot();
    var S = H.Steward;
    var c = S.core.specialists;
    assert.deepStrictEqual(plain(c.explorerTaskPair(S.ExplorerTask.Prolonged)), [1, 6]);
    assert.deepStrictEqual(plain(c.explorerTaskPair(S.ExplorerTask.Short)), [1, 0]);
    assert.strictEqual(c.explorerTaskPair('nope'), null);
    var tasks = c.explorerTasks();
    for (var i = 0; i < tasks.length; i++) {
        var pair = c.explorerTaskPair(tasks[i]);
        assert.strictEqual(c.rawToExplorerTask(pair[0], pair[1]), tasks[i]);
    }
    assert.strictEqual(c.geologistSearchTaskId(), 0);
});

// ---- importFile / saveExplorers --------------------------------------------------------

t.test('importFile reads the picked file and reports kept and skipped rows', function () {
    var H = boot();
    mount(H, [expl(H, 1402, 0, { name: 'Alpha' })]);
    H.fs.disk['C:/docs/t.txt'] = '{"1402_0":"1,6","1999_0":"1,1"}';
    var got = null;
    var ok = tpl(H).importFile(H.Steward.SpecialistType.Explorer, 'explorers', function (r) { got = r; });
    assert.strictEqual(ok, true);
    var b = H.fs.browses[0];
    assert.strictEqual(b.multiple, false);
    H.fs.fire(b.file, 'select', { target: H.fs.file('C:/docs/t.txt') });
    assert.strictEqual(got.ok, true);
    assert.strictEqual(got.file, 't.txt');
    assert.strictEqual(got.kept, 1);
    assert.strictEqual(got.skipped, 1);
    assert.strictEqual(typeof got.at, 'number');
    assert.deepStrictEqual(Object.keys(got.entries), ['e1402_0']);
});

t.test('importFile reports a missing file and an unavailable dialog', function () {
    var H = boot();
    mount(H, [expl(H, 1402, 0)]);
    var got = null;
    tpl(H).importFile(H.Steward.SpecialistType.Explorer, 'explorers', function (r) { got = r; });
    H.fs.fire(H.fs.browses[0].file, 'select', { target: H.fs.file('C:/docs/none.txt') });
    assert.strictEqual(got.ok, false);

    var N = harness.boot({ host: { air: { Introspector: { Console: {} } } } });
    var res = null;
    var opened = N.Steward.core.specialists.templates.importFile(
        N.Steward.SpecialistType.Explorer, 'explorers', function (r) { res = r; });
    assert.strictEqual(opened, false);
    assert.strictEqual(res.ok, false);
});

t.test('saveExplorers writes the host format through the save picker', function () {
    var H = boot();
    var S = H.Steward;
    mount(H, [expl(H, 1402, 0, { name: 'Alpha' })]);
    var got = null;
    var ok = tpl(H).saveExplorers({ Alpha: S.ExplorerTask.Prolonged }, 'explorers', function (r) { got = r; });
    assert.strictEqual(ok, true);
    var b = H.fs.browses[0];
    assert.strictEqual(b.save, true);
    H.fs.fire(b.file, 'select', { target: H.fs.file('C:/docs/out.txt') });
    assert.strictEqual(got.ok, true);
    assert.strictEqual(got.file, 'out.txt');
    assert.deepStrictEqual(plain(JSON.parse(H.fs.disk['C:/docs/out.txt'])), { '1402_0': '1,6' });
});

t.test('saveExplorers opens no dialog when no owned explorer has an override', function () {
    var H = boot();
    mount(H, [expl(H, 1402, 0, { name: 'Alpha' })]);
    var got = null;
    var ok = tpl(H).saveExplorers({ Other: H.Steward.ExplorerTask.Short }, 'explorers', function (r) { got = r; });
    assert.strictEqual(ok, false);
    assert.strictEqual(got.ok, false);
    assert.strictEqual(H.fs.browses.length, 0);
});

// ---- depositOfPair --------------------------------------------------------------------

t.test('depositOfPair names a search pair and rejects other families and unknown indexes', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    var ix = H.Steward.core.deposits.indexOf;
    assert.strictEqual(c.depositOfPair([0, ix('IronOre')]), 'IronOre');
    assert.strictEqual(c.depositOfPair([1, 1]), null);
    assert.strictEqual(c.depositOfPair([0, 99]), null);
    assert.strictEqual(c.depositOfPair([0, -1]), null);
});

// ---- mode helpers ------------------------------------------------------------------------

t.test('mode keeps a known value and falls back to Auto', function () {
    var H = boot();
    var S = H.Steward;
    var m = tpl(H).mode;
    assert.strictEqual(m(S.SpecialistMode.Template), S.SpecialistMode.Template);
    assert.strictEqual(m(S.SpecialistMode.Auto), S.SpecialistMode.Auto);
    assert.strictEqual(m('x'), S.SpecialistMode.Auto);
    assert.strictEqual(m(undefined), S.SpecialistMode.Auto);
});

t.test('modeOptions has one option per SpecialistMode key and modeLabel names the mode', function () {
    var H = boot();
    var S = H.Steward;
    var opts = plain(tpl(H).modeOptions());
    var keys = Object.keys(S.SpecialistMode);
    assert.strictEqual(opts.length, keys.length);
    for (var i = 0; i < keys.length; i++) {
        assert.deepStrictEqual(opts[i], { value: S.SpecialistMode[keys[i]], label: keys[i] });
    }
    assert.strictEqual(tpl(H).modeLabel(S.SpecialistMode.Template), 'Template');
    assert.strictEqual(tpl(H).modeLabel('x'), 'Auto');
});

// ---- entries / summary --------------------------------------------------------------------

t.test('entries gives the stored object or an empty one', function () {
    var H = boot();
    var e = tpl(H).entries;
    var stored = { a: { key: '1_0' } };
    assert.strictEqual(e({ entries: stored }), stored);
    assert.deepStrictEqual(plain(e(null)), {});
    assert.deepStrictEqual(plain(e({})), {});
    assert.deepStrictEqual(plain(e({ entries: 'x' })), {});
});

t.test('summary says none imported, or the file and entry count, with the time only for a finite at', function () {
    var H = boot();
    var s = tpl(H).summary;
    var text = H.Steward.kernel.text;
    assert.strictEqual(s(null), 'none imported');
    assert.strictEqual(s(undefined), 'none imported');
    assert.strictEqual(s({ file: 'a.json', entries: { x: {} } }),
        'a.json · ' + text.plural(1, 'entry', 'entries'));
    assert.strictEqual(s({ entries: { x: {}, y: {} } }),
        'template · ' + text.plural(2, 'entry', 'entries'));
    assert.strictEqual(s({ file: 'a.json', entries: {}, at: NaN }),
        'a.json · ' + text.plural(0, 'entry', 'entries'));
    var at = 1700000000000;
    assert.strictEqual(s({ file: 'a.json', entries: {}, at: at }),
        'a.json · ' + text.plural(0, 'entry', 'entries') + ' · imported ' + text.dateTime(new Date(at)));
});

// ---- entryOwner -------------------------------------------------------------------------------

t.test('entryOwner: a complete read settles owned and not owned', function () {
    var H = boot();
    var S = H.Steward;
    var a = expl(H, 1402, 0);
    var key = S.core.specialists.uniqueIdKey(a);
    var r = S.kernel.read.ok([a, expl(H, 1403, 0)]);
    var owned = tpl(H).entryOwner(r, key);
    assert.strictEqual(owned.spec, a);
    assert.strictEqual(owned.settled, true);
    var missing = tpl(H).entryOwner(r, 'nobody');
    assert.strictEqual(missing.spec, null);
    assert.strictEqual(missing.settled, true);
});

t.test('entryOwner: a partial read finds a present entry but never proves an absent one', function () {
    var H = boot();
    var S = H.Steward;
    var a = expl(H, 1402, 0);
    var r = S.kernel.read.partial([a], 1, 'one lost');
    var found = tpl(H).entryOwner(r, S.core.specialists.uniqueIdKey(a));
    assert.strictEqual(found.spec, a);
    assert.strictEqual(found.settled, true);
    var gone = tpl(H).entryOwner(r, 'nobody');
    assert.strictEqual(gone.spec, null);
    assert.strictEqual(gone.settled, false);
});

t.test('entryOwner: an unreadable read is never settled', function () {
    var H = boot();
    var o = tpl(H).entryOwner(H.Steward.kernel.read.unreadable('no list'), 'e1402_0');
    assert.strictEqual(o.spec, null);
    assert.strictEqual(o.settled, false);
});
