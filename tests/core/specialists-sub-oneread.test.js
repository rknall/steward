'use strict';

// Each host member of the explorer, geologist and recall readers is read once, so
// a member the AIR bridge shows as a function and then as undefined cannot throw.

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

// Objects built inside the harness context have another prototype.
function same(a, b) {
    assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
}

function warnsSince(H, from) {
    return H.logs().slice(from).filter(function (l) { return l.level === 'warn'; });
}

function traitSpec(H, getLevelValue) {
    var spec = H.specs.spec({ name: 'E', uid: 'e1', skills: [{ id: 5, level: 2, levelVector: [[], []] }] });
    var trait = spec.skills.getItems_vector()[0];
    trait.getLevel = function () { return getLevelValue; };
    return { spec: spec, trait: trait };
}

// ---- explorers: trait skill members --------------------------------------------

t.test('biasFromTrait reads each trait member once on the good path', function () {
    var H = harness.boot();
    var x = traitSpec(H, 2);
    var fa = H.specs.flipAfter(x.trait, 'getId', 5);
    var fb = H.specs.flipAfter(x.trait, 'getLevel', 5);
    var fc = H.specs.flipAfter(x.trait, 'getDefinition', 5);
    H.Steward.core.specialists.biasFromTrait(x.spec, {});
    assert.strictEqual(fa.reads(), 1);
    assert.strictEqual(fb.reads(), 1);
    assert.strictEqual(fc.reads(), 1);
});

t.test('biasFromTrait keeps its fallback with no throw or warning when a member is gone', function () {
    ['getId', 'getLevel', 'getDefinition'].forEach(function (m) {
        var H = harness.boot();
        var x = traitSpec(H, 2);
        H.specs.flipAfter(x.trait, m, 0);
        var before = H.logs().length;
        var r = H.Steward.core.specialists.biasFromTrait(x.spec, {});
        same(r, { treasure: 0, adventure: 0, deposit: 0, other: 0 });
        assert.strictEqual(warnsSince(H, before).length, 0);
    });
});

t.test('biasFromTrait with the skill collection member gone returns the empty score', function () {
    var H = harness.boot();
    var x = traitSpec(H, 2);
    H.specs.flipAfter(x.spec.skills, 'getItems_vector', 0);
    var r = H.Steward.core.specialists.biasFromTrait(x.spec, {});
    same(r, { treasure: 0, adventure: 0, deposit: 0, other: 0 });
});

t.test('biasFromTrait uses the first good read of the collection member', function () {
    var H = harness.boot();
    var x = traitSpec(H, 2);
    var f = H.specs.flipAfter(x.spec.skills, 'getItems_vector', 1);
    H.Steward.core.specialists.biasFromTrait(x.spec, {});
    assert.strictEqual(f.reads(), 1);
});

// ---- geologists: trait skill members -------------------------------------------

t.test('geologistScoreFor reads each trait member once and survives a vanished one', function () {
    var H = harness.boot();
    var geo = H.specs.geologist({ name: 'G', uid: 'g1', skills: [{ id: 5, level: 2, levelVector: [[], []] }] });
    var trait = geo.skills.getItems_vector()[0];
    var fa = H.specs.flipAfter(trait, 'getId', 5);
    var fb = H.specs.flipAfter(trait, 'getLevel', 5);
    var fc = H.specs.flipAfter(trait, 'getDefinition', 5);
    var good = H.Steward.core.specialists.geologistScoreFor(geo, 'Stone');
    assert.strictEqual(fa.reads(), 1);
    assert.strictEqual(fb.reads(), 1);
    assert.strictEqual(fc.reads(), 1);
    ['getId', 'getLevel', 'getDefinition'].forEach(function (m) {
        var G = harness.boot();
        var g = G.specs.geologist({ name: 'G', uid: 'g1', skills: [{ id: 5, level: 2, levelVector: [[], []] }] });
        G.specs.flipAfter(g.skills.getItems_vector()[0], m, 0);
        var before = G.logs().length;
        same(G.Steward.core.specialists.geologistScoreFor(g, 'Stone'), good);
        assert.strictEqual(warnsSince(G, before).length, 0);
    });
});

t.test('geologistScoreFor with the collection member gone returns the neutral score', function () {
    var H = harness.boot();
    var geo = H.specs.geologist({ name: 'G', uid: 'g1' });
    H.specs.flipAfter(geo.skills, 'getItems_vector', 0);
    same(H.Steward.core.specialists.geologistScoreFor(geo, 'Stone'),
        { capacityFactor: 1, timeFactor: 1 });
});

t.test('geologistScoreFor reads the collection member once and uses the good read', function () {
    var H = harness.boot();
    var geo = H.specs.geologist({ name: 'G', uid: 'g1' });
    var f = H.specs.flipAfter(geo.skills, 'getItems_vector', 1);
    H.Steward.core.specialists.geologistScoreFor(geo, 'Stone');
    assert.strictEqual(f.reads(), 1);
});

// ---- dispatch.recall -----------------------------------------------------------

function recallSpec(H, retreat) {
    var task = { Retreat: retreat };
    var spec = H.specs.spec({ name: 'G', uid: 'g1' });
    spec.GetTask = function () { return task; };
    return { spec: spec, task: task };
}

t.test('recall reads GetTask and Retreat once and retreats', function () {
    var H = harness.boot();
    var calls = 0;
    var x = recallSpec(H, function () { calls++; });
    var fa = H.specs.flipAfter(x.spec, 'GetTask', 5);
    var fb = H.specs.flipAfter(x.task, 'Retreat', 5);
    assert.strictEqual(H.Steward.core.specialists.dispatch.recall(x.spec), true);
    assert.strictEqual(fa.reads(), 1);
    assert.strictEqual(fb.reads(), 1);
    assert.strictEqual(calls, 1);
});

t.test('recall with Retreat gone warns, returns false and never calls', function () {
    var H = harness.boot();
    var calls = 0;
    var x = recallSpec(H, function () { calls++; });
    H.specs.flipAfter(x.task, 'Retreat', 0);
    var before = H.logs().length;
    assert.strictEqual(H.Steward.core.specialists.dispatch.recall(x.spec), false);
    assert.strictEqual(calls, 0);
    assert.strictEqual(warnsSince(H, before).length, 1);
});

t.test('recall with GetTask gone warns about no current task and returns false', function () {
    var H = harness.boot();
    var x = recallSpec(H, function () {});
    H.specs.flipAfter(x.spec, 'GetTask', 0);
    var before = H.logs().length;
    assert.strictEqual(H.Steward.core.specialists.dispatch.recall(x.spec), false);
    assert.strictEqual(warnsSince(H, before).length, 1);
});

t.test('recall with a throwing GetTask warns about no current task and never retreats', function () {
    var H = harness.boot();
    var calls = 0;
    var x = recallSpec(H, function () { calls++; });
    x.spec.GetTask = function () { throw new Error('boom'); };
    var before = H.logs().length;
    assert.strictEqual(H.Steward.core.specialists.dispatch.recall(x.spec), false);
    assert.strictEqual(calls, 0);
    var errs = H.logs().slice(before).filter(function (l) { return l.level === 'error'; });
    assert.strictEqual(errs.length, 0);
    var w = warnsSince(H, before);
    assert.strictEqual(w.length, 1);
    assert.ok(/no current task/.test(JSON.stringify(w[0])));
});

// ---- one GetUniqueID reader -------------------------------------------------------

t.test('uniqueIdKey, templateKey and dispatch.uniqueId read GetUniqueID once each', function () {
    var H = harness.boot();
    var S = H.Steward.core.specialists;
    var uid = { uniqueID1: 3, uniqueID2: 4, toKeyString: function () { return 'u1'; } };
    function fresh() {
        var spec = H.specs.spec({ name: 'U', uid: 'u1' });
        spec.GetUniqueID = function () { return uid; };
        return { spec: spec, flip: H.specs.flipAfter(spec, 'GetUniqueID', 1) };
    }
    var a = fresh();
    assert.strictEqual(S.uniqueIdKey(a.spec), 'u1');
    assert.strictEqual(a.flip.reads(), 1);
    var b = fresh();
    assert.strictEqual(S.templateKey(b.spec), '3_4');
    assert.strictEqual(b.flip.reads(), 1);
    var c = fresh();
    assert.strictEqual(S.dispatch.uniqueId(c.spec), uid);
    assert.strictEqual(c.flip.reads(), 1);
});

t.test('the GetUniqueID readers keep their fallback when the member is gone', function () {
    var H = harness.boot();
    var spec = H.specs.spec({ name: 'U', uid: 'u1' });
    H.specs.flipAfter(spec, 'GetUniqueID', 0);
    var S = H.Steward.core.specialists;
    var before = H.logs().length;
    assert.strictEqual(S.uniqueIdKey(spec), null);
    assert.strictEqual(S.templateKey(spec), null);
    assert.strictEqual(S.dispatch.uniqueId(spec), null);
    assert.strictEqual(warnsSince(H, before).length, 0);
});
