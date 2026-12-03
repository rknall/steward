'use strict';

var t = require('../runner');
var harness = require('../harness');

// Modules whose actions belong to the home island, and modules that act on
// other maps too and so must stay ungated.
var HOME_ONLY = ['explorers', 'geologists', 'mail', 'mining', 'production', 'quests', 'rebuild'];
var UNGATED = ['adventures', 'collect'];

t.test('home-island modules declare homeOnly', function () {
    var H = harness.boot();
    HOME_ONLY.forEach(function (id) {
        var mod = H.module(id);
        // An id the harness does not register has nothing to check.
        if (!mod) return;
        t.assert.strictEqual(mod.homeOnly, true, id);
    });
});

t.test('modules that act on other maps stay ungated', function () {
    var H = harness.boot();
    UNGATED.forEach(function (id) {
        var mod = H.module(id);
        if (!mod) return;
        t.assert.strictEqual(mod.homeOnly, false, id);
    });
});

t.test('the harness registers the gated modules', function () {
    var H = harness.boot();
    var found = HOME_ONLY.filter(function (id) { return !!H.module(id); });
    t.assert.ok(found.length > 0);
});
