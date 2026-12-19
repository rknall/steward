'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

function setup(getText) {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    if (getText) H.host.loca.GetText = getText;
    return { H: H, locale: H.Steward.core.locale };
}

t.test('known: translated key returns the host text', function () {
    var s = setup(function (cat, key) { return 'Text of ' + key; });
    assert.strictEqual(s.locale.known('RES', 'Wood'), 'Text of Wood');
});

t.test('known: text equal to the key returns null', function () {
    var s = setup(function (cat, key) { return key; });
    assert.strictEqual(s.locale.known('RES', 'Wood'), null);
});

t.test('known: empty key returns null', function () {
    var s = setup(function () { return 'anything'; });
    assert.strictEqual(s.locale.known('RES', ''), null);
});

t.test('known: GetText returning empty or non-string returns null', function () {
    var s = setup(function () { return ''; });
    assert.strictEqual(s.locale.known('RES', 'Wood'), null);
    s.H.host.loca.GetText = function () { return 7; };
    assert.strictEqual(s.locale.known('RES', 'Wood'), null);
});

t.test('known: GetText throwing returns null', function () {
    var s = setup(function () { throw new Error('boom'); });
    assert.strictEqual(s.locale.known('RES', 'Wood'), null);
});

t.test('res: untranslated key returns the key', function () {
    var s = setup(function (cat, key) { return key; });
    assert.strictEqual(s.locale.res('Wood'), 'Wood');
});

t.test('named: translated key prints Text (key)', function () {
    var s = setup(function (cat, key) { return 'Text of ' + key; });
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Text of Wood (Wood)');
});

t.test('named: untranslated key prints the bare key', function () {
    var s = setup(function (cat, key) { return key; });
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Wood');
});

t.test('named: empty, non-string or throwing host text prints the bare key', function () {
    var s = setup(function () { return ''; });
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Wood');
    s.H.host.loca.GetText = function () { return 7; };
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Wood');
    s.H.host.loca.GetText = function () { throw new Error('boom'); };
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Wood');
});

t.test('named: markup is cleaned, and markup-only text falls back to the key', function () {
    var s = setup(function () { return '<b>Iron&amp;Co</b>'; });
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Iron&Co (Wood)');
    s.H.host.loca.GetText = function () { return '<b></b>'; };
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Wood');
});

t.test('named: empty, null or undefined key prints an empty string', function () {
    var s = setup(function () { return 'anything'; });
    assert.strictEqual(s.locale.named('RES', ''), '');
    assert.strictEqual(s.locale.named('RES', null), '');
    assert.strictEqual(s.locale.named('RES', undefined), '');
});

t.test('named: a text that becomes ready later shows on the next print', function () {
    var s = setup(function (cat, key) { return key; });
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Wood');
    s.H.host.loca.GetText = function (cat, key) { return 'Holz ' + key; };
    assert.strictEqual(s.locale.named('RES', 'Wood'), 'Holz Wood (Wood)');
});

t.test('resNamed and buiNamed pass their category to GetText', function () {
    var seen = [];
    var s = setup(function (cat, key) { seen.push(cat); return 'T:' + key; });
    assert.strictEqual(s.locale.resNamed('Wood'), 'T:Wood (Wood)');
    assert.strictEqual(s.locale.buiNamed('Sawmill'), 'T:Sawmill (Sawmill)');
    assert.strictEqual(seen[0], 'RES');
    assert.strictEqual(seen[1], 'BUI');
});
