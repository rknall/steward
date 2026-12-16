'use strict';

// The step registry, its list helpers and sequence check, and the template
// store's handling of mixed lists (battle files and step entries).

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var fs = require('fs');
var path = require('path');

var assert = t.assert;

var CONTRACT = ['kind', 'label', 'addLabel', 'help', 'inventory', 'longWait',
    'parse', 'validate', 'done', 'next', 'input', 'sendsHome', 'text', 'subject'];

function setup() {
    var afs = airfs.make();
    var H = harness.boot({ host: { air: afs.air } });
    var S = H.Steward;
    return { H: H, S: S, steps: S.modules.adventures.steps, tpl: S.modules.adventures.templates };
}

function same(a, b) {
    assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
}

function fileName(p) {
    return p.substring(p.lastIndexOf('/') + 1);
}

t.test('S.TemplateStep equals the step kinds and every row has the contract', function () {
    var s = setup();
    var kinds = s.steps.kinds();
    var fromEnum = [];
    var k;
    for (k in s.S.TemplateStep) {
        if (Object.prototype.hasOwnProperty.call(s.S.TemplateStep, k)) fromEnum.push(s.S.TemplateStep[k]);
    }
    var fromKinds = kinds.map(function (x) { return x.kind; });
    same(fromEnum.slice().sort(), fromKinds.slice().sort());
    assert.strictEqual(fromKinds.length, 5);
    for (var i = 0; i < fromKinds.length; i++) {
        var def = s.steps.byKind(fromKinds[i]);
        for (var j = 0; j < CONTRACT.length; j++) {
            assert.notStrictEqual(def[CONTRACT[j]], undefined, fromKinds[i] + ' lacks ' + CONTRACT[j]);
        }
        assert.strictEqual(typeof def.parse, 'function');
        assert.strictEqual(typeof def.validate, 'function');
        assert.strictEqual(typeof def.done, 'function');
        assert.strictEqual(typeof def.next, 'function');
    }
});

t.test('normItem parses each kind, drops duplicates, rejects unknown kinds', function () {
    var s = setup();
    same(s.steps.normItem({ step: 'unload', generals: ['1.1', '1.2', '1.1', '', 5] }),
        { step: 'unload', generals: ['1.1', '1.2'] });
    same(s.steps.normItem({ step: 'home', generals: ['2.1', '2.1'] }), { step: 'home', generals: ['2.1'] });
    same(s.steps.normItem({ step: 'pause', message: '  look  ' }), { step: 'pause', message: 'look' });
    same(s.steps.normItem({ step: 'pause' }), { step: 'pause', message: '' });
    same(s.steps.normItem({ step: 'wait', minutes: 5 }), { step: 'wait', minutes: 5 });
    assert.strictEqual(s.steps.normItem({ step: 'nope' }), null);
    assert.strictEqual(s.steps.normItem('C:/a.txt'), null);
    assert.strictEqual(s.steps.normItem(null), null);
    assert.strictEqual(s.steps.isItem({ step: 'wait' }), true);
    assert.strictEqual(s.steps.isItem({ step: 'nope' }), false);
});

t.test('itemProblems: no generals and bad minutes', function () {
    var s = setup();
    assert.strictEqual(s.steps.itemProblems({ step: 'unload', generals: [] }).length, 1);
    assert.strictEqual(s.steps.itemProblems({ step: 'home', generals: [] }).length, 1);
    assert.strictEqual(s.steps.itemProblems({ step: 'unload', generals: ['1.1'] }).length, 0);
    var minutes = [0, 121, 2.5, null];
    for (var i = 0; i < minutes.length; i++) {
        assert.strictEqual(s.steps.itemProblems({ step: 'wait', minutes: minutes[i] }).length, 1,
            'minutes ' + minutes[i]);
    }
    assert.strictEqual(s.steps.itemProblems({ step: 'wait', minutes: 1 }).length, 0);
    assert.strictEqual(s.steps.itemProblems({ step: 'wait', minutes: 120 }).length, 0);
    assert.strictEqual(s.steps.itemProblems({ step: 'pause', message: '' }).length, 0);
    same(s.steps.itemProblems({ step: 'nope' }), ['unknown step']);
});

t.test('list helpers on a mixed list', function () {
    var s = setup();
    var st = s.steps;
    var item = { step: 'pause', message: '' };
    var home = { step: 'home', generals: ['1.1'] };
    var wait = { step: 'wait', minutes: 5 };
    var list = [item, 'w1', home, 'w2', wait];
    assert.strictEqual(st.waveCount(list), 2);
    assert.strictEqual(st.waveNumber(list, 0), 0);
    assert.strictEqual(st.waveNumber(list, 1), 1);
    assert.strictEqual(st.waveNumber(list, 2), 1);
    assert.strictEqual(st.waveNumber(list, 3), 2);
    assert.strictEqual(st.indexOfWave(list, 1), 1);
    assert.strictEqual(st.indexOfWave(list, 2), 3);
    assert.strictEqual(st.indexOfWave(list, 3), -1);
    assert.strictEqual(st.startIndex([item, 'w1', item, 'w2'], 1), 0);
    assert.strictEqual(st.startIndex([item, 'w1', item, 'w2'], 2), 3);
    assert.strictEqual(st.rowLabel(list, 0), 'Pause before wave 1');
    assert.strictEqual(st.rowLabel(list, 1), 'wave 1');
    assert.strictEqual(st.rowLabel(list, 2), 'Send home after wave 1');
    assert.strictEqual(st.rowLabel(list, 4), 'Pause 5 min after wave 2');
    assert.strictEqual(st.nextText(list, 0), 'wave 1');
    assert.strictEqual(st.nextText(list, 1), 'Send home');
    assert.strictEqual(st.nextText(list, 3), 'Pause 5 min');
    assert.strictEqual(st.nextText(list, 4), 'the end of the map');
});

t.test('list helpers on a list of strings read as before', function () {
    var s = setup();
    var st = s.steps;
    var list = ['a', 'b', 'c'];
    assert.strictEqual(st.waveCount(list), 3);
    for (var i = 0; i < 3; i++) {
        assert.strictEqual(st.waveNumber(list, i), i + 1);
        assert.strictEqual(st.indexOfWave(list, i + 1), i);
        assert.strictEqual(st.rowLabel(list, i), 'wave ' + (i + 1));
        assert.strictEqual(st.startIndex(list, i + 1), i);
    }
    assert.strictEqual(st.nextText(list, 0), 'wave 2');
    assert.strictEqual(st.nextText(list, 2), 'the end of the map');
});

function check(list, loadout) {
    var s = setup();
    var keys = {};
    for (var i = 0; i < loadout.length; i++) keys[loadout[i]] = true;
    var waveKeys = {
        'C:/b/w1.txt': { '1.1': true },
        'C:/b/w2.txt': { '1.2': true }
    };
    return s.steps.checkSequence(list, {
        loadoutKeys: keys,
        names: { '1.1': 'Anna', '1.2': 'Bert' },
        waveKeys: function (i) { return waveKeys[list[i]] || null; },
        fileName: fileName
    });
}

t.test('checkSequence: a general missing from the loadout', function () {
    var out = check(['C:/b/w1.txt', { step: 'unload', generals: ['1.1', '9.9'] }], ['1.1']);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].index, 1);
    assert.strictEqual(out[0].key, '9.9');
    assert.strictEqual(out[0].fatal, true);
    assert.ok(/not in the loadout/.test(out[0].message));
});

t.test('checkSequence: the not-in-loadout message prints the general through the resolver', function () {
    var s = setup();
    var ctx = function (names) {
        return { loadoutKeys: { '1.1': true }, names: names, waveKeys: function () { return null; }, fileName: fileName };
    };
    var named = s.steps.checkSequence(['C:/b/w1.txt', { step: 'unload', generals: ['9.9'] }], ctx({ '9.9': 'Hans' }));
    assert.strictEqual(named[0].message, 'Hans (9.9) is not in the loadout');
    var bare = s.steps.checkSequence(['C:/b/w1.txt', { step: 'unload', generals: ['9.9'] }], ctx({}));
    assert.strictEqual(bare[0].message, '9.9 is not in the loadout');
});

t.test('checkSequence: unload after send home names the row', function () {
    var out = check(['C:/b/w1.txt', { step: 'home', generals: ['1.1'] }, { step: 'unload', generals: ['1.1'] }],
        ['1.1']);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].index, 2);
    assert.strictEqual(out[0].key, '1.1');
    assert.strictEqual(out[0].fatal, true);
    assert.ok(/Anna was sent home at row 2/.test(out[0].message), out[0].message);
});

t.test('checkSequence: a later wave naming a sent-home general', function () {
    var out = check(['C:/b/w1.txt', { step: 'home', generals: ['1.2'] }, 'C:/b/w2.txt'], ['1.1', '1.2']);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].index, 1);
    assert.strictEqual(out[0].key, '1.2');
    assert.strictEqual(out[0].fatal, true);
    assert.ok(/w2\.txt/.test(out[0].message) && /Bert/.test(out[0].message), out[0].message);
    // The first wave does not use him after the step, so a step after it is clean.
    assert.strictEqual(check(['C:/b/w2.txt', { step: 'home', generals: ['1.2'] }, 'C:/b/w1.txt'],
        ['1.1', '1.2']).length, 0);
});

t.test('checkSequence: unknown object and item problems carry fatal and a null key', function () {
    var out = check([{ step: 'nope' }, { step: 'unload', generals: [] }, { step: 'wait', minutes: 500 }],
        ['1.1']);
    assert.strictEqual(out.length, 3);
    for (var i = 0; i < out.length; i++) {
        assert.strictEqual(out[i].fatal, true);
        assert.strictEqual(out[i].key, null);
        assert.strictEqual(out[i].index, i);
    }
    assert.strictEqual(out[0].message, 'unknown step');
});

t.test('checkSequence: a clean list has no entries', function () {
    var out = check(['C:/b/w1.txt', { step: 'unload', generals: ['1.1'] }, { step: 'pause', message: 'x' },
        { step: 'wait', minutes: 3 }, 'C:/b/w2.txt'], ['1.1', '1.2']);
    assert.strictEqual(out.length, 0);
});

t.test('templates: normalize keeps items and drops unknown kinds', function () {
    var s = setup();
    var rec = s.tpl.normalize({ waves: ['a.txt', { step: 'nope' }, { step: 'wait', minutes: 4 }, 7, null] });
    same(rec.waves, ['a.txt', { step: 'wait', minutes: 4 }]);
    assert.strictEqual(rec.starAll, true);
});

t.test('templates: toFile and fromFile round trip items and starAll false', function () {
    var s = setup();
    var rec = s.tpl.normalize({
        label: 'L', adventure: 'adv', loadout: 'C:/b/l.txt', starAll: false,
        waves: ['C:/b/w1.txt', { step: 'unload', generals: ['1.1'] }, { step: 'pause', message: 'hi' },
            'C:/b/w2.txt', { step: 'wait', minutes: 2 }, { step: 'home', generals: ['1.1', '1.2'] }]
    });
    var back = s.tpl.fromFile('t1', 'p', s.tpl.toFile(rec));
    same(back.waves, rec.waves);
    assert.strictEqual(back.starAll, false);
    assert.strictEqual(back.id, 't1');
});

t.test('templates: startBuffs round trip, dedupe and reject unknown names', function () {
    var s = setup();
    var rec = s.tpl.normalize({ label: 'L', adventure: 'adv', loadout: 'l', waves: ['w.txt'],
        startBuffs: ['PropagationBuff_AdventureZoneTravelBoost_BlackTree', 'PropagationBuff_AdventureZoneTravelBoost_BlackTree', '', 4] });
    same(rec.startBuffs, ['PropagationBuff_AdventureZoneTravelBoost_BlackTree']);
    same(s.tpl.fromFile('t1', 'p', s.tpl.toFile(rec)).startBuffs, ['PropagationBuff_AdventureZoneTravelBoost_BlackTree']);
    same(s.tpl.normalize({}).startBuffs, []);
    function bad() {
        return s.tpl.validate(rec).filter(function (p) { return p.field === 'startBuffs'; });
    }
    assert.strictEqual(bad().length, 0);
    rec.startBuffs = ['nope'];
    assert.strictEqual(bad().length, 1);
});

t.test('templates: a file without starAll reads true, unknown kinds are dropped', function () {
    var s = setup();
    var text = JSON.stringify({ version: 1, label: 'L', adventure: 'a', loadout: 'l',
        waves: ['w.txt', { step: 'bogus' }, { step: 'wait', minutes: 1 }] });
    var rec = s.tpl.fromFile('t2', 'p', text);
    assert.strictEqual(rec.starAll, true);
    same(rec.waves, ['w.txt', { step: 'wait', minutes: 1 }]);
});

t.test('templates: a file without starCarriers reads false', function () {
    var s = setup();
    var text = JSON.stringify({ version: 1, label: 'L', adventure: 'a', loadout: 'l', waves: ['w.txt'] });
    var rec = s.tpl.fromFile('t3', 'p', text);
    assert.strictEqual(rec.starCarriers, false);
    assert.strictEqual(rec.starAll, true);
});

t.test('templates: starCarriers true round trips through toFile and fromFile', function () {
    var s = setup();
    var rec = s.tpl.normalize({ label: 'L', adventure: 'adv', loadout: 'l', waves: ['w.txt'], starCarriers: true });
    assert.strictEqual(rec.starCarriers, true);
    var back = s.tpl.fromFile('t1', 'p', s.tpl.toFile(rec));
    assert.strictEqual(back.starCarriers, true);
    assert.strictEqual(back.starAll, true);
});

t.test('templates: a non-boolean starCarriers reads false', function () {
    var s = setup();
    var text = JSON.stringify({ version: 1, label: 'L', adventure: 'a', loadout: 'l', waves: ['w.txt'],
        starCarriers: 'yes' });
    assert.strictEqual(s.tpl.fromFile('t4', 'p', text).starCarriers, false);
    assert.strictEqual(s.tpl.normalize({ starCarriers: 1 }).starCarriers, false);
});

t.test('templates: starAll false with starCarriers true round trips both', function () {
    var s = setup();
    var rec = s.tpl.normalize({ label: 'L', adventure: 'adv', loadout: 'l', waves: ['w.txt'],
        starAll: false, starCarriers: true });
    var back = s.tpl.fromFile('t1', 'p', s.tpl.toFile(rec));
    assert.strictEqual(back.starAll, false);
    assert.strictEqual(back.starCarriers, true);
});

t.test('templates: validate files steps under their own field', function () {
    var s = setup();
    var base = { label: 'L', adventure: 'a', loadout: 'l', speedBuff: s.S.SpeedBuffChoice.Default };
    function rec(waves) {
        var r = s.tpl.normalize(base);
        r.waves = waves;
        return r;
    }
    var onlyItems = s.tpl.validate(rec([{ step: 'wait', minutes: 3 }]));
    assert.ok(onlyItems.some(function (p) { return p.field === 'waves' && p.message === 'No wave files'; }));
    var bad = s.tpl.validate(rec(['w.txt', { step: 'unload', generals: [] }]));
    var steps = bad.filter(function (p) { return p.field === 'steps'; });
    assert.strictEqual(steps.length, 1);
    assert.strictEqual(steps[0].index, 1);
    assert.ok(/^Row 2 \(Unload\)/.test(steps[0].message), steps[0].message);
    assert.strictEqual(s.tpl.validate(rec(['w.txt', { step: 'wait', minutes: 3 }])).length, 0);
});

t.test('the built contract of the per-general kinds carries the whole row', function () {
    var s = setup();
    var whats = { unload: 'unload', home: 'send home' };
    for (var k in whats) {
        var row = s.steps.byKind(k);
        var def = s.steps.defOf({ step: k, generals: ['g1'] });
        for (var key in row) {
            if (!Object.prototype.hasOwnProperty.call(row, key) || key === 'build') continue;
            assert.notStrictEqual(def[key], undefined, k + ' built contract lacks ' + key);
        }
        assert.strictEqual(def.fail.what, whats[k]);
    }
});

t.test('sentBefore: the earliest send-home row per general, unload adds nothing', function () {
    var s = setup();
    var list = ['w1', { step: 'home', generals: ['g1'] }, { step: 'unload', generals: ['g2'] },
        { step: 'home', generals: ['g1', 'g2'] }, 'w2'];
    same(s.steps.sentBefore(list, 5), { g1: 1, g2: 3 });
    same(s.steps.sentBefore(list, 1), {});
    same(s.steps.sentBefore(list, 2), { g1: 1 });
    same(s.steps.sentBefore(list, 3), { g1: 1 });
});

t.test('titleOf, subject and itemText come from the rows', function () {
    var s = setup();
    var st = s.steps;
    assert.strictEqual(st.titleOf({ step: 'wait', minutes: 5 }), 'Pause 5 min');
    assert.strictEqual(st.titleOf({ step: 'wait', minutes: null }), 'Pause x min');
    assert.strictEqual(st.titleOf({ step: 'unload', generals: ['g1'] }), 'Unload');
    assert.strictEqual(st.titleOf({ step: 'home', generals: ['g1'] }), 'Send home');
    var home = { step: 'home', generals: ['g1'] };
    assert.strictEqual(st.subject(home, { g1: 'Alpha' }), 'Alpha');
    assert.strictEqual(st.subject(home, {}), 'g1');
    assert.strictEqual(st.subject({ step: 'pause', message: 'Heal up' }, {}), 'Heal up');
    assert.strictEqual(st.subject({ step: 'wait', minutes: 5 }, {}), '');
    same(st.itemText({ step: 'unload', generals: ['g1'] }, { g1: 'Alpha' }),
        { name: 'Unload Alpha', small: 'Troops back to the pool; he stays on his grid' });
    same(st.itemText(home, { g1: 'Alpha' }),
        { name: 'Send home Alpha', small: 'Travels home now; later rows cannot use him' });
    same(st.itemText({ step: 'pause', message: 'Heal up' }, {}),
        { name: 'Pause \u00b7 plays the pause sound', small: '"Heal up" \u00b7 Resume run goes on' });
    same(st.itemText({ step: 'pause', message: '' }, {}),
        { name: 'Pause \u00b7 plays the pause sound', small: 'Resume run goes on' });
    same(st.itemText({ step: 'wait', minutes: 5 }, {}),
        { name: 'Pause 5 min', small: 'Waits, then goes on by itself' });
});

t.test('templates: validate names the row by its title', function () {
    var s = setup();
    var base = { label: 'L', adventure: 'a', loadout: 'l', speedBuff: s.S.SpeedBuffChoice.Default };
    var r = s.tpl.normalize(base);
    r.waves = ['w1.txt', { step: 'wait', minutes: 121 }];
    var steps = s.tpl.validate(r).filter(function (p) { return p.field === 'steps'; });
    assert.strictEqual(steps.length, 1);
    assert.strictEqual(steps[0].message,
        'Row 2 (Pause 121 min): minutes must be a whole number from 1 to 120');
});

t.test('no per-kind code outside the step rows', function () {
    var s = setup();
    var dir = path.join(__dirname, '../../src/modules/adventures/');
    function code(name) {
        return fs.readFileSync(dir + name, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/(^|[\s;{}()])\/\/.*$/gm, '$1');
    }
    var steps = code('steps.js');
    assert.ok(!/case\s+'/.test(steps), 'steps.js switches on a kind');
    assert.ok(!/\.step\s*[!=]==\s*'/.test(steps), 'steps.js compares a kind');
    var values = [];
    for (var k in s.S.TemplateStep) {
        if (Object.prototype.hasOwnProperty.call(s.S.TemplateStep, k)) values.push(s.S.TemplateStep[k]);
    }
    assert.strictEqual(values.length, 5);
    ['dialog.js', 'templates.js', 'runmenu.js'].forEach(function (f) {
        var text = code(f);
        assert.ok(!/TemplateStep/.test(text), f + ' names TemplateStep');
        values.forEach(function (v) {
            assert.ok(!new RegExp('[\'"]' + v + '[\'"]').test(text), f + ' holds the kind ' + v);
        });
    });
});

// ---- wave entries flagged optional --------------------------------------------

var FLAGGED = { file: 'C:/b/w2.txt', optional: true };

t.test('wave entry helpers: a path, a flagged object, an unflagged object, a step and junk', function () {
    var st = setup().steps;
    assert.strictEqual(st.isWave('a.txt'), true);
    assert.strictEqual(st.fileOf('a.txt'), 'a.txt');
    assert.strictEqual(st.isOptional('a.txt'), false);
    assert.strictEqual(st.normWave('a.txt'), 'a.txt');

    assert.strictEqual(st.isWave(FLAGGED), true);
    assert.strictEqual(st.fileOf(FLAGGED), 'C:/b/w2.txt');
    assert.strictEqual(st.isOptional(FLAGGED), true);
    same(st.normWave(FLAGGED), FLAGGED);

    var off = { file: 'a.txt', optional: false };
    assert.strictEqual(st.isWave(off), true);
    assert.strictEqual(st.isOptional(off), false);
    assert.strictEqual(st.normWave(off), 'a.txt', 'an unflagged object is the plain path');
    assert.strictEqual(st.normWave({ file: 'a.txt', optional: 'yes' }), 'a.txt', 'only true flags');

    var item = { step: 'wait', minutes: 3 };
    assert.strictEqual(st.isWave(item), false);
    assert.strictEqual(st.fileOf(item), null);
    assert.strictEqual(st.isOptional(item), false);
    assert.strictEqual(st.normWave(item), null);
    assert.strictEqual(st.isWave({ step: 'wait', file: 'a.txt' }), false, 'a step key is never a wave');

    [{}, { file: 3 }, null, 7, undefined, []].forEach(function (junk) {
        assert.strictEqual(st.isWave(junk), false);
        assert.strictEqual(st.fileOf(junk), null);
        assert.strictEqual(st.isOptional(junk), false);
        assert.strictEqual(st.normWave(junk), null);
    });
});

t.test('withOptional sets and clears the flag and leaves a non-wave alone', function () {
    var st = setup().steps;
    same(st.withOptional('a.txt', true), { file: 'a.txt', optional: true });
    assert.strictEqual(st.withOptional('a.txt', false), 'a.txt');
    assert.strictEqual(st.withOptional(FLAGGED, false), 'C:/b/w2.txt');
    same(st.withOptional(FLAGGED, true), FLAGGED);
    var item = { step: 'wait', minutes: 3 };
    assert.strictEqual(st.withOptional(item, true), item);
});

t.test('list helpers count a flagged wave like a plain one', function () {
    var st = setup().steps;
    var item = { step: 'wait', minutes: 5 };
    var plainList = ['C:/b/w1.txt', item, 'C:/b/w2.txt', 'C:/b/w3.txt'];
    var flagged = ['C:/b/w1.txt', item, FLAGGED, { file: 'C:/b/w3.txt', optional: true }];
    assert.strictEqual(st.waveCount(flagged), st.waveCount(plainList));
    for (var i = 0; i < plainList.length; i++) {
        assert.strictEqual(st.waveNumber(flagged, i), st.waveNumber(plainList, i), 'waveNumber ' + i);
        assert.strictEqual(st.rowLabel(flagged, i), st.rowLabel(plainList, i), 'rowLabel ' + i);
        assert.strictEqual(st.nextText(flagged, i), st.nextText(plainList, i), 'nextText ' + i);
    }
    for (var n = 1; n <= 4; n++) {
        assert.strictEqual(st.indexOfWave(flagged, n), st.indexOfWave(plainList, n), 'indexOfWave ' + n);
        assert.strictEqual(st.startIndex(flagged, n), st.startIndex(plainList, n), 'startIndex ' + n);
    }
});

t.test('checkSequence: a flagged wave after Send home still names the general it uses', function () {
    var s = setup();
    var list = [{ step: 'home', generals: ['1.2'] }, FLAGGED];
    var out = s.steps.checkSequence(list, {
        loadoutKeys: { '1.1': true, '1.2': true },
        names: { '1.1': 'Anna', '1.2': 'Bert' },
        waveKeys: function (i) { return i === 1 ? { '1.2': true } : null; },
        fileName: fileName
    });
    var hits = out.filter(function (p) { return /uses Bert after this step/.test(p.message); });
    assert.strictEqual(hits.length, 1, JSON.stringify(out));
    assert.ok(/wave 1 \(w2\.txt\)/.test(hits[0].message), hits[0].message);
});

t.test('templates: a flagged wave survives normalize, toFile and fromFile and optional:false reads plain', function () {
    var s = setup();
    var rec = s.tpl.normalize({
        label: 'L', adventure: 'adv', loadout: 'C:/b/l.txt',
        waves: ['C:/b/w1.txt', FLAGGED, { step: 'wait', minutes: 2 }, { file: 'C:/b/w3.txt', optional: false }]
    });
    same(rec.waves, ['C:/b/w1.txt', FLAGGED, { step: 'wait', minutes: 2 }, 'C:/b/w3.txt']);
    var text = s.tpl.toFile(rec);
    var back = s.tpl.fromFile('t1', 'p', text);
    same(back.waves, rec.waves);
    same(s.tpl.fromFile('t1', 'p', s.tpl.toFile(back)).waves, rec.waves);
    var written = JSON.parse(text).waves;
    same(written[1], FLAGGED);
    assert.strictEqual(written[3], 'C:/b/w3.txt', 'an unflagged wave is written as a plain path');
});

t.test('templates: validate sees a flagged wave as a wave, not a step, and files an empty file', function () {
    var s = setup();
    var rec = s.tpl.normalize({ label: 'L', adventure: 'a', loadout: 'l', waves: [FLAGGED] });
    var problems = s.tpl.validate(rec);
    assert.strictEqual(problems.filter(function (p) { return p.field === 'steps'; }).length, 0, JSON.stringify(problems));
    assert.strictEqual(problems.filter(function (p) { return p.field === 'waves'; }).length, 0, JSON.stringify(problems));
    rec.waves = [{ file: '', optional: true }];
    var empty = s.tpl.validate(rec).filter(function (p) { return p.field === 'waves'; });
    assert.strictEqual(empty.length, 1);
    assert.ok(/has no file/.test(empty[0].message), empty[0].message);
});

// ---- venture row -------------------------------------------------------------

var VENTURE = {
    version: 1, kind: 'venture', label: 'Evil Queen', adventure: 'BuffAdventures_Evil_Queen_Fisherman',
    blocks: [{
        id: 'fish_curse', label: 'Fish curse lifter',
        trips: [{ items: [{ buff: 'BattleBuffHurt_BuffAd_FishCurseLifter', grids: [1030], quest: 'Q_Sub3' }] }]
    }]
};

function ventureSetup(known) {
    var s = setup();
    s.S.modules.adventures.builtinScenarios = { eq: JSON.stringify(VENTURE) };
    s.S.core.production.isProduceable = function () { return known === undefined ? true : known; };
    return s;
}

t.test('venture: parse keeps the ref and reports an empty or malformed one', function () {
    var s = ventureSetup();
    var ok = s.steps.normItem({ step: 'venture', block: ' eq/fish_curse ' });
    same(ok, { step: 'venture', block: 'eq/fish_curse' });
    same(s.steps.itemProblems(ok), []);
    var empty = s.steps.byKind('venture').parse({ step: 'venture' });
    assert.strictEqual(empty.ok, true);
    same(empty.item, { step: 'venture', block: '' });
    same(empty.problems, ['choose a block']);
    var bad = s.steps.itemProblems({ step: 'venture', block: 'nosplit' });
    assert.strictEqual(bad.length, 1);
    assert.ok(/bad venture block nosplit/.test(bad[0]), bad[0]);
    assert.strictEqual(s.steps.itemProblems({ step: 'venture', block: 'a/b/c' }).length, 1);
});

t.test('venture: the registry lists the kind and it needs no place', function () {
    var s = ventureSetup();
    assert.strictEqual(s.S.TemplateStep.Venture, 'venture');
    var def = s.steps.byKind('venture');
    assert.strictEqual(def.place, false);
    assert.strictEqual(def.inventory, true);
    var listed = s.steps.kinds().filter(function (k) { return k.kind === 'venture'; });
    assert.strictEqual(listed.length, 1);
    assert.strictEqual(listed[0].addLabel, 'Venture block');
    // The other kinds keep their Place field.
    assert.notStrictEqual(s.steps.byKind('wait').place, false);
});

t.test('venture: validate carries every blockProblems message into the problem list', function () {
    var s = ventureSetup();
    var list = ['C:/b/w1.txt', { step: 'venture', block: 'eq/fish_curse' }];
    function run(adv, l) {
        return s.steps.checkSequence(l || list, { adventure: adv });
    }
    same(run('BuffAdventures_Evil_Queen_Fisherman'), []);
    var wrongMap = run('BlackKnights');
    assert.strictEqual(wrongMap.length, 1);
    assert.strictEqual(wrongMap[0].index, 1);
    assert.strictEqual(wrongMap[0].fatal, true);
    assert.ok(/is for .*, not this map/.test(wrongMap[0].message), wrongMap[0].message);
    // No map: the map check is skipped.
    same(run(''), []);
    var missing = run('', ['w', { step: 'venture', block: 'gone/x' }]);
    assert.ok(/venture gone is missing/.test(missing[0].message), missing[0].message);
    var noBlock = run('', ['w', { step: 'venture', block: 'eq/nope' }]);
    assert.ok(/has no block nope/.test(noBlock[0].message), noBlock[0].message);
    s.S.core.production.isProduceable = function () { return false; };
    var unknown = run('');
    assert.ok(/unknown item BattleBuffHurt_BuffAd_FishCurseLifter/.test(unknown[0].message), unknown[0].message);
    s.S.core.production.isProduceable = function () { return null; };
    assert.ok(/cannot be read right now/.test(run('')[0].message));
    // A bad ref is reported once, by the parse.
    assert.strictEqual(run('', ['w', { step: 'venture', block: 'bad' }]).length, 1);
    assert.strictEqual(run('', ['w', { step: 'venture', block: '' }]).length, 1);
});

t.test('venture: text and subject with and without a run', function () {
    var s = ventureSetup();
    var item = { step: 'venture', block: 'eq/fish_curse' };
    var txt = s.steps.itemText(item, {});
    assert.strictEqual(txt.name, 'Venture block · Fish curse lifter');
    assert.ok(/produce 1 item/.test(txt.small), txt.small);
    assert.strictEqual(s.steps.subject(item, {}), 'Fish curse lifter');
    var gone = s.steps.itemText({ step: 'venture', block: 'eq/nope' }, {});
    assert.strictEqual(gone.name, 'Venture block · eq/nope');
    assert.strictEqual(gone.small, 'block not found');
    assert.strictEqual(s.steps.subject({ step: 'venture', block: 'eq/nope' }, {}), 'eq/nope');
    // A run's copied label wins over the file's, even when the file changed.
    var r = { blocks: [{ at: 1, ref: 'eq/fish_curse', label: 'Copied label', from: 0, to: 1 }] };
    assert.strictEqual(s.steps.subject(item, {}, r), 'Copied label');
    assert.strictEqual(s.steps.subject({ step: 'venture', block: 'eq/other' }, {}, r), 'eq/other');
    assert.strictEqual(s.steps.subject(item, {}, { blocks: null }), 'eq/fish_curse');
});

t.test('venture: done needs the leg over; blocked gives the wave-finish result, else the leg', function () {
    var s = ventureSetup();
    var def = s.steps.byKind('venture');
    var item = { step: 'venture', block: 'eq/fish_curse' };
    var blocks = [{ at: 1, ref: 'eq/fish_curse', label: 'Fish curse lifter', from: 0, to: 1 }];
    assert.strictEqual(def.done({ waveIndex: 1, blocks: blocks, trip: 0, leg: null }), false);
    assert.strictEqual(def.done({ waveIndex: 1, blocks: blocks, trip: 1, leg: null }), true);
    assert.strictEqual(def.done({ waveIndex: 1, blocks: blocks, trip: 1, leg: 1 }), false, 'a leg in progress');
    assert.strictEqual(def.done({ waveIndex: 2, blocks: blocks, trip: 1, leg: null }), false, 'no block at the row');
    var ld = s.S.modules.adventures.loader;
    var held = { key: null, text: 'a battle still runs' };
    ld.wavesDone = function () { return held; };
    assert.strictEqual(def.blocked({ waveIndex: 1, blocks: blocks }, item, null), held);
    ld.wavesDone = function () { return null; };
    var res = def.blocked({ waveIndex: 1, blocks: blocks }, item, null);
    assert.ok(res && typeof res.leg === 'string', JSON.stringify(res));
    assert.ok(/Fish curse lifter/.test(res.leg), res.leg);
});

t.test('venture: a template with a venture row round-trips through the template store', function () {
    var s = ventureSetup();
    var rec = s.tpl.normalize({
        label: 'L', adventure: 'BuffAdventures_Evil_Queen_Fisherman', loadout: 'C:/b/l.txt',
        waves: ['C:/b/w1.txt', { step: 'venture', block: 'eq/fish_curse' }, 'C:/b/w2.txt']
    });
    same(rec.waves, ['C:/b/w1.txt', { step: 'venture', block: 'eq/fish_curse' }, 'C:/b/w2.txt']);
    var back = s.tpl.fromFile('t1', 'p', s.tpl.toFile(rec));
    same(back.waves, rec.waves);
    assert.strictEqual(s.steps.waveCount(back.waves), 2);
    assert.strictEqual(s.steps.rowLabel(back.waves, 1), 'Venture block after wave 1');
});
