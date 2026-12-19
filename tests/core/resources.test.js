'use strict';

var t = require('../runner');
var harness = require('../harness');

function withResources(H, methods) {
    H.host.game.getResources = function () { return methods; };
}

function warnsFor(H, category) {
    return H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === category;
    });
}

t.test('amount and freePopulation read the host', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var seen = [];
    withResources(H, {
        GetResourceAmount: function (name) { seen.push(name); return 42; },
        // The host method takes no parameter and the bridge throws on any.
        GetFree:           function () { if (arguments.length) throw new Error('#1063'); return 7; }
    });

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount('StripedEggs'), 42);
    t.assert.strictEqual(R.freePopulation(), 7);
    t.assert.deepStrictEqual(seen, ['StripedEggs']);
});

t.test('GetFree is called with no argument', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, {
        GetFree: function () { if (arguments.length) throw new Error('#1063'); return 7; }
    });

    t.assert.strictEqual(H.Steward.core.resources.freePopulation(), 7);
    t.assert.strictEqual(warnsFor(H, 'resources').length, 0);
});

t.test('zero is a real reading, not a failure', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, {
        GetResourceAmount: function () { return 0; },
        GetFree:           function () { return 0; }
    });

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount('Gold'), 0);
    t.assert.strictEqual(R.freePopulation(), 0);
});

t.test('missing host returns null and is silent', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    H.host.game.getResources = undefined;

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount('Gold'), null);
    t.assert.strictEqual(R.freePopulation(), null);
    t.assert.strictEqual(warnsFor(H, 'resources').length, 0);
});

t.test('missing method returns null', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, { GetFree: function () { return 3; } });

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount('Gold'), null);
    t.assert.strictEqual(R.freePopulation(), 3);
});

t.test('a non-number result returns null', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, {
        GetResourceAmount: function () { return undefined; },
        GetFree:           function () { return NaN; }
    });

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount('Gold'), null);
    t.assert.strictEqual(R.freePopulation(), null);
});

t.test('amount refuses a missing resource name without reading the host', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var calls = 0;
    withResources(H, { GetResourceAmount: function () { calls++; return 1; } });

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount(''), null);
    t.assert.strictEqual(R.amount(undefined), null);
    t.assert.strictEqual(calls, 0);
});

t.test('a throwing getter returns null and warns once', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, {
        GetResourceAmount: function () { throw new Error('boom'); },
        GetFree:           function () { throw new Error('boom'); }
    });

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount('Gold'), null);
    t.assert.strictEqual(R.amount('Gold'), null);
    t.assert.strictEqual(R.freePopulation(), null);
    t.assert.strictEqual(warnsFor(H, 'resources').length, 1);
});

t.test('a quiet read that throws returns null, logs at debug and keeps the warning for a real throw', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, { GetResourceAmount: function () { throw new Error('boom'); } });

    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.amount('AddResource_X', { quiet: true }), null);
    t.assert.strictEqual(warnsFor(H, 'resources').length, 0);
    var debugs = H.logs().filter(function (l) {
        return l.level === 'debug' && l.category === 'resources' && /AddResource_X/.test(l.args.join(' '));
    });
    t.assert.strictEqual(debugs.length, 1);
    t.assert.strictEqual(R.amount('Gold'), null);
    t.assert.strictEqual(warnsFor(H, 'resources').length, 1);
});

t.test('a reload resets the throw warning', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, { GetResourceAmount: function () { throw new Error('boom'); } });
    H.Steward.core.resources.amount('Gold');
    t.assert.strictEqual(warnsFor(H, 'resources').length, 1);

    var H2 = harness.reload(H);
    H2.host.game.getResources = function () {
        return { GetResourceAmount: function () { throw new Error('boom'); } };
    };
    var before = warnsFor(H2, 'resources').length;
    H2.Steward.core.resources.amount('Gold');
    H2.Steward.core.resources.amount('Gold');
    t.assert.strictEqual(warnsFor(H2, 'resources').length - before, 1);
});

t.test('POPULATION names the host population resource', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    t.assert.strictEqual(H.Steward.core.resources.POPULATION, 'Population');
});

t.test('events.eventResourceAmount reuses the resource reader', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, { GetResourceAmount: function (name) { return name === 'ChristmasResource' ? 5 : null; } });

    var E = H.Steward.core.events;
    t.assert.strictEqual(E.eventResourceAmount('XMAS'), 5);
    t.assert.strictEqual(E.eventResourceAmount('NoSuchEvent'), null);
});

// ---- uncategorized: the mayor's house items ----------------------------------

// list: [name, amount, category]; a category of undefined has no definition.
function withInventory(H, list) {
    var cats = {};
    var vec = [];
    for (var i = 0; i < list.length; i++) {
        vec.push({ name_string: list[i][0], amount: list[i][1] });
        cats[list[i][0]] = list[i][2];
    }
    withResources(H, { GetPlayerResources_vector: function () { return vec; } });
    H.host.game.def = function (name) {
        if (name !== 'ServerState::gEconomics') return null;
        return {
            GetResourcesDefaultDefinition: function (n) {
                return typeof cats[n] === 'string' ? { category_string: cats[n] } : null;
            }
        };
    };
}

t.test('uncategorized lists held resources without a storehouse category', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withInventory(H, [
        ['CollectibleWineBarrel', 7515, ''],
        ['Wood', 448126, 'Intermediates'],
        ['CollectibleGrainSacks', 150, ''],
        ['CollectibleKettle', 0, ''],
        ['Mystery', 4, undefined]
    ]);
    var names = { CollectibleWineBarrel: 'Barrel', CollectibleGrainSacks: 'Grain Sacks' };
    H.host.loca.GetText = function (cat, key) {
        return cat === 'RES' ? names[key] : '';
    };

    var list = H.Steward.core.resources.uncategorized();
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(list)), [
        { name: 'CollectibleWineBarrel', label: 'Barrel', amount: 7515 },
        { name: 'CollectibleGrainSacks', label: 'Grain Sacks', amount: 150 }
    ]);
});

t.test('uncategorized is null when the host lists cannot be read', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.uncategorized(), null);

    withInventory(H, [['CollectibleWineBarrel', 1, '']]);
    H.host.game.getResources = function () { return {}; };
    t.assert.strictEqual(R.uncategorized(), null);

    withInventory(H, [['CollectibleWineBarrel', 1, '']]);
    H.host.game.def = function () { throw new Error('boom'); };
    t.assert.strictEqual(R.uncategorized(), null);
});

t.test('listRead is partial when an item has no name', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, {
        GetPlayerResources_vector: function () {
            return [{ name_string: 'Wood', amount: 5 }, { amount: 1 }, null];
        }
    });

    var r = H.Steward.core.resources.listRead();
    t.assert.strictEqual(r.state, 'partial');
    t.assert.strictEqual(r.lost, 2);
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(r.value)), [{ name: 'Wood', amount: 5 }]);
});

t.test('list keeps the readable entries', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, {
        GetPlayerResources_vector: function () {
            return [{ name_string: 'Wood', amount: 5 }, { name_string: '', amount: 1 }, { name_string: 'Gold', amount: 'x' }];
        }
    });

    var R = H.Steward.core.resources;
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(R.list())), [
        { name: 'Wood', amount: 5 },
        { name: 'Gold', amount: null }
    ]);
    t.assert.strictEqual(R.listRead().state, 'partial');
});

t.test('listRead is ok when every item is readable and unreadable without the host list', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var R = H.Steward.core.resources;
    t.assert.strictEqual(R.listRead().state, 'unreadable');
    t.assert.strictEqual(R.list(), null);

    withResources(H, { GetPlayerResources_vector: function () { return []; } });
    t.assert.strictEqual(R.listRead().state, 'ok');
    t.assert.strictEqual(JSON.stringify(R.list()), '[]');
});

t.test('listRead is unreadable when the resource vector is not array-like', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withResources(H, { GetPlayerResources_vector: function () { return {}; } });

    var R = H.Steward.core.resources;
    var r = R.listRead();
    t.assert.strictEqual(r.state, 'unreadable');
    t.assert.strictEqual(r.why, 'no resource list');
    t.assert.strictEqual(R.list(), null);
});

// The bridge can report a member as a function while its own call and apply
// read undefined; own properties shadow Function.prototype the same way.
function bridged(impl) {
    Object.defineProperty(impl, 'call', { value: undefined });
    Object.defineProperty(impl, 'apply', { value: undefined });
    return impl;
}

t.test('list reads a resource vector whose call and apply are undefined', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var method = bridged(function () {
        return [{ name_string: 'Wood', amount: 5 }];
    });
    t.assert.strictEqual(method.call, undefined);
    t.assert.strictEqual(method.apply, undefined);
    withResources(H, { GetPlayerResources_vector: method });

    var R = H.Steward.core.resources;
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(R.list())), [{ name: 'Wood', amount: 5 }]);
    t.assert.strictEqual(R.listRead().state, 'ok');
    t.assert.strictEqual(warnsFor(H, 'resources').length, 0);
});

t.test('uncategorized reads a default definition whose call and apply are undefined', function () {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    withInventory(H, [
        ['CollectibleWineBarrel', 7515, ''],
        ['Wood', 448126, 'Intermediates']
    ]);
    var def = H.host.game.def('ServerState::gEconomics').GetResourcesDefaultDefinition;
    var econ = { GetResourcesDefaultDefinition: bridged(def) };
    H.host.game.def = function (name) {
        return name === 'ServerState::gEconomics' ? econ : null;
    };
    H.host.loca.GetText = function () { return ''; };

    var list = H.Steward.core.resources.uncategorized();
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(list)), [
        { name: 'CollectibleWineBarrel', label: 'CollectibleWineBarrel', amount: 7515 }
    ]);
    t.assert.strictEqual(warnsFor(H, 'resources').length, 0);
});
