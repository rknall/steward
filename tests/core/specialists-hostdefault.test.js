'use strict';

// The host's explorer defaults: parsing of the '<taskId>,<subTaskId>' values,
// the per-type key (GetType) and how pickTask ranks them against trait logic
// and steward's own default.

var t = require('../runner');
var harness = require('../harness');

function boot(mainSettings) {
    return harness.boot({ sections: ['kernel', 'core'], host: { mainSettings: mainSettings } });
}

function vanilla(H, kind, opts) {
    opts = opts || {};
    opts.kind = kind;
    return H.specs.explorer(opts);
}

// A FindTreasure search-time skill gives the treasure family; without it the
// family is null whatever the kind.
function trait(H, kind) {
    return H.specs.explorer({
        kind: kind,
        skills: [{
            id: 500,
            level: 1,
            levelVector: [[{ modifier_string: 'searchtime', multiplier: 0.5, type_string: 'FindTreasure' }]]
        }]
    });
}

function grantErudite(S, spec) {
    spec.getSkillTree = function () {
        return {
            getItems_vector: function () {
                return [{
                    getId:    function () { return S.ExplorerSkill.TravellingErudite; },
                    getLevel: function () { return 1; }
                }];
            }
        };
    };
}

function pick(H, spec) {
    return H.Steward.core.specialists.pickTask(spec);
}

t.test('explDefTaskByType parses the pair for its own kind only', function () {
    var host = boot({ explDefTaskByType: { '42': '1,2' } }).Steward.kernel.host;
    t.assert.deepStrictEqual(Array.prototype.slice.call(host.explDefTaskByType(42)), [1, 2]);
    t.assert.strictEqual(host.explDefTaskByType(43), null);
    t.assert.strictEqual(host.explDefTaskByType('42'), null);
    t.assert.strictEqual(host.explDefTaskByType(null), null);
});

t.test('explDefTaskGlobal treats the untouched default and malformed values as none', function () {
    var bad = [0, '0', '', undefined, 'x', '1', '1,2,3'];
    for (var i = 0; i < bad.length; i++) {
        var host = boot({ explDefTask: bad[i] }).Steward.kernel.host;
        t.assert.strictEqual(host.explDefTaskGlobal(), null, 'value ' + String(bad[i]));
    }
    var ok = boot({ explDefTask: '1,1' }).Steward.kernel.host.explDefTaskGlobal();
    t.assert.deepStrictEqual(Array.prototype.slice.call(ok), [1, 1]);
});

t.test('per-type default is read by GetType and decodes the family', function () {
    var H = boot({ explDefTaskByType: { '42': '1,2' } });
    t.assert.strictEqual(pick(H, vanilla(H, 42)), H.Steward.ExplorerTask.Long);
    t.assert.strictEqual(pick(H, vanilla(H, 43)), H.Steward.ExplorerTask.Prolonged);
    H = boot({ explDefTaskByType: { '42': '2,3' } });
    t.assert.strictEqual(pick(H, vanilla(H, 42)), H.Steward.ExplorerTask.AdventureZoneVeryLong);
});

t.test('per-type default beats the trait logic', function () {
    var H = boot({ explDefTaskByType: { '44': '1,1' } });
    var spec = trait(H, 44);
    t.assert.strictEqual(H.Steward.core.specialists.familyFromBias(spec), 'treasure');
    t.assert.strictEqual(pick(H, spec), H.Steward.ExplorerTask.Medium);
});

t.test('a map keyed by the display name no longer matches', function () {
    var H = boot({ explDefTaskByType: { 'Explorer': '1,2' } });
    t.assert.strictEqual(pick(H, vanilla(H, 42, { name: 'Explorer' })), H.Steward.ExplorerTask.Prolonged);
});

t.test('a host default the explorer cannot run is skipped', function () {
    var H = boot({ explDefTaskByType: { '42': '1,4' } });
    t.assert.strictEqual(pick(H, vanilla(H, 42)), H.Steward.ExplorerTask.Prolonged);
    var spec = vanilla(H, 42);
    grantErudite(H.Steward, spec);
    t.assert.strictEqual(pick(H, spec), H.Steward.ExplorerTask.TravellingErudite);
    H = boot({ explDefTaskByType: { '42': '9,9' } });
    t.assert.strictEqual(pick(H, vanilla(H, 42)), H.Steward.ExplorerTask.Prolonged);
});

t.test('global default: none-values fall to Prolonged, a real pair is used', function () {
    var none = [0, '0', undefined, '', 'x', '1', '9,9'];
    for (var i = 0; i < none.length; i++) {
        var H = boot({ explDefTask: none[i] });
        t.assert.strictEqual(pick(H, vanilla(H, 42)), H.Steward.ExplorerTask.Prolonged, 'value ' + String(none[i]));
    }
    var M = boot({ explDefTask: '1,1' });
    t.assert.strictEqual(pick(M, vanilla(M, 42)), M.Steward.ExplorerTask.Medium);
    var S = boot({ explDefTask: '1,0' });
    t.assert.strictEqual(pick(S, vanilla(S, 42)), S.Steward.ExplorerTask.Short);
});

t.test('global default is not used for a trait explorer', function () {
    var H = boot({ explDefTask: '1,1' });
    t.assert.strictEqual(pick(H, trait(H, 44)), H.Steward.ExplorerTask.Prolonged);
});

t.test('steward own default beats the host global', function () {
    var H = boot({ explDefTask: '1,1' });
    H.settings.write('explorers', { defaultTask: H.Steward.ExplorerTask.Long });
    t.assert.strictEqual(pick(H, vanilla(H, 42)), H.Steward.ExplorerTask.Long);
});

t.test('an explorer without a kind skips the per-type step', function () {
    var H = boot({ explDefTaskByType: { '42': '1,2' } });
    var spec = vanilla(H, 42);
    spec.GetType = function () { return undefined; };
    t.assert.strictEqual(pick(H, spec), H.Steward.ExplorerTask.Prolonged);
});

function geoSpec(H, kind) {
    return H.specs.spec({ type: 2, kind: kind, name: 'Geo' });
}

t.test('geoDefTaskByType parses the pair for its own kind only', function () {
    var host = boot({ geoDefTaskByType: { '5': '0,3' } }).Steward.kernel.host;
    t.assert.deepStrictEqual(Array.prototype.slice.call(host.geoDefTaskByType(5)), [0, 3]);
    t.assert.strictEqual(host.geoDefTaskByType(6), null);
    t.assert.strictEqual(host.geoDefTaskByType('5'), null);
    t.assert.strictEqual(host.geoDefTaskByType(null), null);
});

t.test('geoDefTaskGlobal treats the untouched default and malformed values as none', function () {
    var bad = [0, '0', '', undefined, 'x', '1', '0,1,2'];
    for (var i = 0; i < bad.length; i++) {
        var host = boot({ geoDefTask: bad[i] }).Steward.kernel.host;
        t.assert.strictEqual(host.geoDefTaskGlobal(), null, 'value ' + String(bad[i]));
    }
    var ok = boot({ geoDefTask: '0,3' }).Steward.kernel.host.geoDefTaskGlobal();
    t.assert.deepStrictEqual(Array.prototype.slice.call(ok), [0, 3]);
});

t.test('pickDeposits uses the per-kind host default, wrapped as one deposit', function () {
    var H = boot({ geoDefTaskByType: { '5': '0,3' } });
    var pd = H.Steward.core.specialists.pickDeposits;
    t.assert.deepStrictEqual(Array.prototype.slice.call(pd(geoSpec(H, 5))), ['IronOre']);
    t.assert.deepStrictEqual(Array.prototype.slice.call(pd(geoSpec(H, 6))), []);
});

t.test('pickDeposits uses the global host default when the kind has none', function () {
    var H = boot({ geoDefTask: '0,3' });
    t.assert.deepStrictEqual(
        Array.prototype.slice.call(H.Steward.core.specialists.pickDeposits(geoSpec(H, 5))), ['IronOre']);
});

t.test('pickDeposits gives nothing for the untouched default 0', function () {
    var H = boot({ geoDefTask: 0 });
    t.assert.deepStrictEqual(
        Array.prototype.slice.call(H.Steward.core.specialists.pickDeposits(geoSpec(H, 5))), []);
});

t.test('pickDeposits ignores a pair that is no deposit search or an unknown deposit index', function () {
    var H = boot({ geoDefTaskByType: { '5': '1,3' }, geoDefTask: '0,99' });
    t.assert.deepStrictEqual(
        Array.prototype.slice.call(H.Steward.core.specialists.pickDeposits(geoSpec(H, 5))), []);
});

t.test('pickDeposits: a bare geologist name no longer keys the host default', function () {
    var H = boot({ geoDefTaskByType: { 'Geo': '0,3' } });
    t.assert.deepStrictEqual(
        Array.prototype.slice.call(H.Steward.core.specialists.pickDeposits(geoSpec(H, 5))), []);
});
