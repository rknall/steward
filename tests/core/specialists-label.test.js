'use strict';

var t = require('../runner');
var harness = require('../harness');

function boot() {
    return harness.boot({ sections: ['kernel', 'core'] });
}

// A specialist whose own name readers give '' and whose description holds a
// loca key, the way a geologist reads.
function geoSpec(H, uid, locKey) {
    var s = H.specs.spec({ name: 'x', uid: uid });
    s.getName = function () { return ''; };
    s.GetName = function () { return ''; };
    s.GetSpecialistDescription = function () {
        return { getName_string: function () { return locKey; } };
    };
    return s;
}

t.test('label is the bare key before any name was read', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    t.assert.strictEqual(c.label('1.1'), '1.1');
    t.assert.strictEqual(c.knownName('1.1'), '');
    t.assert.strictEqual(c.label(null), '');
    t.assert.strictEqual(c.label(undefined), '');
});

t.test('learn then label prints Name (key)', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    var s = H.specs.spec({ name: 'Hans', uid: '1.1' });
    t.assert.strictEqual(c.learn(s, '1.1'), 'Hans');
    t.assert.strictEqual(c.knownName('1.1'), 'Hans');
    t.assert.strictEqual(c.label('1.1'), 'Hans (1.1)');
});

t.test('a spec that reads empty is not remembered and a later good read names it', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    var s = H.specs.spec({ name: 'x', uid: '2.2' });
    s.getName = function () { return ''; };
    s.GetName = function () { return ''; };
    s.GetSpecialistDescription = function () { return null; };
    t.assert.strictEqual(c.learn(s, '2.2'), '');
    t.assert.strictEqual(c.knownName('2.2'), '');
    t.assert.strictEqual(c.label('2.2'), '2.2');
    t.assert.strictEqual(c.learn(H.specs.spec({ name: 'Anna', uid: '2.2' }), '2.2'), 'Anna');
    t.assert.strictEqual(c.label('2.2'), 'Anna (2.2)');
});

t.test('an untranslated description key is not learned, while name() still returns it', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    H.host.loca.GetText = function (cat, key) { return key; };
    var s = geoSpec(H, '3.3', 'GeoKey');
    t.assert.strictEqual(c.name(s), 'GeoKey');
    t.assert.strictEqual(c.learn(s, '3.3'), '');
    t.assert.strictEqual(c.knownName('3.3'), '');
    t.assert.strictEqual(c.label('3.3'), '3.3');
});

t.test('a translated description key is learned', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    H.host.loca.GetText = function (cat, key) { return 'Geo ' + key; };
    var s = geoSpec(H, '3.4', 'Kind');
    t.assert.strictEqual(c.learn(s, '3.4'), 'Geo Kind');
    t.assert.strictEqual(c.label('3.4'), 'Geo Kind (3.4)');
});

t.test('the hint names a print while nothing is learned and is ignored once learned', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    t.assert.strictEqual(c.label('4.4', 'Hint'), 'Hint (4.4)');
    t.assert.strictEqual(c.knownName('4.4'), '');
    t.assert.strictEqual(c.label('4.4'), '4.4');
    c.learn(H.specs.spec({ name: 'Live', uid: '4.4' }), '4.4');
    t.assert.strictEqual(c.label('4.4', 'Hint'), 'Live (4.4)');
    t.assert.strictEqual(c.label('4.4', ''), 'Live (4.4)');
});

t.test('an HTML name is cleaned', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    c.learn(H.specs.spec({ name: '<b>Ghost</b>', uid: '1.1' }), '1.1');
    t.assert.strictEqual(c.label('1.1'), 'Ghost (1.1)');
});

t.test('learn takes the spec uid key when none is given', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    var s = H.specs.spec({ name: 'Own', uid: '5.5' });
    c.learn(s);
    t.assert.strictEqual(c.knownName(c.uniqueIdKey(s)), 'Own');
});

t.test('learn of a null spec gives empty and never throws', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    t.assert.strictEqual(c.learn(null, '6.6'), '');
    t.assert.strictEqual(c.knownName('6.6'), '');
});

t.test('the key constructor reads empty and prints bare', function () {
    var H = boot();
    var c = H.Steward.core.specialists;
    t.assert.strictEqual(c.knownName('constructor'), '');
    t.assert.strictEqual(c.label('constructor'), 'constructor');
});
