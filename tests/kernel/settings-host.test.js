'use strict';

var t = require('../runner');
var harness = require('../harness');
var hostStubs = require('../stubs/host');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

// The harness swaps settings.read/write for its own store, so these tests
// observe the host through all() and replaceAll(), which still go to the host.
function boot(hs) {
    var H = harness.boot({ sections: ['kernel'], host: { settings: hs } });
    return H.Steward.kernel.settings;
}

// A host map holding one steward namespace, so a used host shows in all().
function seeded(hs) {
    hs.settings = { 'steward.m': { a: 1 } };
    hs.save = function () {};
    return hs;
}

function assertUnused(st) {
    assert.deepStrictEqual(plain(st.all()), {});
    assert.strictEqual(st.replaceAll({ m: { b: 2 } }), false);
}

t.test('host settings with read and store are used', function () {
    var hs = hostStubs.makeSettingsHost();
    hs.settings['steward.m'] = { a: 1 };
    var st = boot(hs);
    assert.deepStrictEqual(plain(st.all()), { m: { a: 1 } });
    assert.strictEqual(st.replaceAll({ m: { b: 2 } }), true);
    assert.deepStrictEqual(plain(hs.settings['steward.m']), { b: 2 });
});

t.test('host settings without store are not used', function () {
    assertUnused(boot(seeded({ read: function () { return null; } })));
});

t.test('host settings whose read is not a function are not used', function () {
    assertUnused(boot(seeded({ read: 'x', store: function () {} })));
});

t.test('a function-valued settings is not used', function () {
    var fn = function () {};
    fn.read = function () { return null; };
    fn.store = function () {};
    assertUnused(boot(seeded(fn)));
});

t.test('host settings whose read getter throws are not used and nothing throws', function () {
    var hs = seeded({ store: function () {} });
    Object.defineProperty(hs, 'read', { get: function () { throw new Error('bridge'); } });
    var st = boot(hs);
    assert.doesNotThrow(function () { assertUnused(st); });
});
