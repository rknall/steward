'use strict';

var t = require('../runner');
var harness = require('../harness');

// A booted harness with the engine's call-time cores replaced: buildings are
// plain objects { grid, block }, buffs.building returns a marker def and
// actions.attempt records the call so the test finishes it by hand.
function setup() {
    var H = harness.boot();
    var S = H.Steward;
    var env = { H: H, S: S, T: 1000000, attempts: [], startOk: true };
    S.core.buildings.grid = function (b) { return b.grid; };
    S.core.buildings.buffBlock = function (b) { return b.block || null; };
    S.core.buffs.building = function (name, grid, bName, workyard) {
        return { buff: name, grid: grid, bName: bName, workyard: workyard };
    };
    S.core.actions.attempt = function (def, onDone) {
        if (!env.startOk) return false;
        env.attempts.push({ def: def, onDone: onDone });
        return true;
    };
    env.e = S.core.buffing.create({
        category:   'testcat',
        label:      'test buff breaker',
        missText:   'applies were not seen',
        pausedText: 'test buffing is paused',
        resumeText: 'test buffing resumes'
    });
    env.e.breaker.clock = function () { return env.T; };
    H.clearLogs();
    return env;
}

function R(env) { return env.S.ActionResult; }

function lines(env, level) {
    return env.H.logs().filter(function (l) {
        return l.level === level && l.category === 'testcat';
    });
}

// Applies on grid and finishes the attempt with result r.
function applyAndFinish(env, grid, r, onResult) {
    t.assert.strictEqual(env.e.apply(grid, 'Bakery', 'Fish', false, onResult), true);
    env.attempts[env.attempts.length - 1].onDone(r);
}

function unseen(env) {
    return { status: R(env).Failed, unseen: true, sends: 1, reason: 'not seen' };
}

t.test('defaults: hold 30 min, live holds map, breaker instance', function () {
    var env = setup();
    t.assert.strictEqual(env.S.core.buffing.HOLD_MS, 1800000);
    t.assert.strictEqual(env.e.HOLD_MS, 1800000);
    t.assert.strictEqual(env.e.holds(), env.e.holds());
    t.assert.strictEqual(typeof env.e.breaker.admit, 'function');
    var custom = env.S.core.buffing.create({ category: 'c', holdMs: 60000 });
    t.assert.strictEqual(custom.HOLD_MS, 60000);
});

t.test('eligible checks grid, assigned, hold and block before the breaker', function () {
    var env = setup();
    var e = env.e;
    var admits = 0;
    var realAdmit = e.breaker.admit;
    e.breaker.admit = function (n) { admits++; return realAdmit(n); };
    t.assert.strictEqual(e.eligible({ grid: null }, {}), env.S.BuffVerdict.Skip);
    t.assert.strictEqual(e.eligible({}, {}), env.S.BuffVerdict.Skip);
    t.assert.strictEqual(e.eligible({ grid: 5 }, { 5: true }), env.S.BuffVerdict.Skip);
    e.holds()[6] = env.T + 1;
    t.assert.strictEqual(e.eligible({ grid: 6 }, {}), env.S.BuffVerdict.Skip);
    t.assert.strictEqual(e.eligible({ grid: 7, block: 'buffed' }, {}), env.S.BuffVerdict.Skip);
    t.assert.strictEqual(admits, 0, 'no skip spends the breaker');
    e.holds()[8] = env.T;                                   // expired hold
    t.assert.strictEqual(e.eligible({ grid: 8 }, {}), env.S.BuffVerdict.Ok);
    t.assert.strictEqual(e.eligible({ grid: 9 }), env.S.BuffVerdict.Ok);
    t.assert.strictEqual(admits, 2);
});

t.test('eligible uses a known grid instead of reading it', function () {
    var env = setup();
    var reads = 0;
    env.S.core.buildings.grid = function (b) { reads++; return b.grid; };
    t.assert.strictEqual(env.e.eligible({ grid: 5 }, { 6: true }, 6), env.S.BuffVerdict.Skip);
    t.assert.strictEqual(env.e.eligible({ grid: null }, {}, 8), env.S.BuffVerdict.Ok);
    t.assert.strictEqual(reads, 0, 'a known grid is never read from the building');
});

t.test('verified apply clears the hold, closes the breaker and logs buffed', function () {
    var env = setup();
    env.e.holds()[4] = env.T - 1;
    applyAndFinish(env, 4, { status: R(env).Verified, sends: 1 });
    var a = env.attempts[0].def;
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(a)),
        { buff: 'Fish', grid: 4, bName: 'Bakery', workyard: false });
    t.assert.strictEqual(Object.prototype.hasOwnProperty.call(env.e.holds(), 4), false);
    var l = lines(env, 'log');
    t.assert.strictEqual(l.length, 1);
    t.assert.deepStrictEqual(l[0].args.slice(0, 6),
        ['buffed', 'Bakery', 'on grid', 4, 'with', 'Fish']);
});

t.test('an unseen apply holds the grid, counts a miss and warns', function () {
    var env = setup();
    applyAndFinish(env, 3, unseen(env));
    t.assert.strictEqual(env.e.holds()[3], env.T + 1800000);
    t.assert.strictEqual(env.e.breaker.snapshot().run, 1);
    var w = lines(env, 'warn');
    t.assert.strictEqual(w.length, 1);
    t.assert.ok(w[0].args.join(' ').indexOf('was not seen to apply') >= 0);
    t.assert.strictEqual(env.e.eligible({ grid: 3 }, {}), env.S.BuffVerdict.Skip);
    env.T += 1800000;
    t.assert.strictEqual(env.e.eligible({ grid: 3 }, {}), env.S.BuffVerdict.Ok);
});

t.test('a failed send holds without a miss; refused only logs debug', function () {
    var env = setup();
    applyAndFinish(env, 2, { status: R(env).Failed, sends: 0, reason: 'threw' });
    t.assert.strictEqual(env.e.holds()[2], env.T + 1800000);
    t.assert.strictEqual(env.e.breaker.snapshot().run, 0);
    t.assert.strictEqual(lines(env, 'warn').length, 1);
    applyAndFinish(env, 1, { status: R(env).Refused, sends: 0, reason: 'blocked' });
    t.assert.strictEqual(Object.prototype.hasOwnProperty.call(env.e.holds(), 1), false);
    t.assert.strictEqual(lines(env, 'debug').length, 1);
});

t.test('5 unseen applies open the breaker, stop while open, one probe after cooldown', function () {
    var env = setup();
    for (var g = 10; g < 15; g++) applyAndFinish(env, g, unseen(env));
    t.assert.strictEqual(env.e.breaker.isOpen(), true);
    t.assert.strictEqual(env.e.eligible({ grid: 20 }, {}), env.S.BuffVerdict.Stop);
    t.assert.strictEqual(env.e.eligible({ grid: 10 }, {}), env.S.BuffVerdict.Skip, 'held grid still skips');
    env.T += env.e.breaker.COOLDOWN_MS;
    t.assert.strictEqual(env.e.eligible({ grid: 20 }, {}), env.S.BuffVerdict.Ok, 'probe');
    t.assert.strictEqual(env.e.eligible({ grid: 21 }, {}), env.S.BuffVerdict.Stop);
    applyAndFinish(env, 20, { status: R(env).Verified, sends: 1 });
    t.assert.strictEqual(env.e.breaker.isOpen(), false);
    t.assert.strictEqual(env.e.eligible({ grid: 21 }, {}), env.S.BuffVerdict.Ok);
});

t.test('onResult is called with the result after the engine judged it', function () {
    var env = setup();
    var seen = [];
    applyAndFinish(env, 3, unseen(env), function (r) {
        seen.push({ status: r.status, held: env.e.holds()[3] > 0 });
    });
    t.assert.deepStrictEqual(seen, [{ status: R(env).Failed, held: true }]);
    applyAndFinish(env, 4, { status: R(env).Verified, sends: 1 });  // without onResult
});

t.test('apply returns false and logs an error when attempt does not start', function () {
    var env = setup();
    env.startOk = false;
    t.assert.strictEqual(env.e.apply(3, 'Bakery', 'Fish', false), false);
    t.assert.strictEqual(lines(env, 'error').length, 1);
});

t.test('a verified apply logs the host names with their keys', function () {
    var env = setup();
    env.H.host.loca.GetText = function (c, k) { return 'T:' + k; };
    applyAndFinish(env, 4, { status: R(env).Verified, sends: 1 });
    t.assert.deepStrictEqual(env.attempts[0].def.bName, 'Bakery');
    t.assert.deepStrictEqual(env.attempts[0].def.buff, 'Fish');
    var l = lines(env, 'log');
    t.assert.deepStrictEqual(l[0].args.slice(0, 6),
        ['buffed', 'T:Bakery (Bakery)', 'on grid', 4, 'with', 'T:Fish (Fish)']);
});

t.test('judge uses the texts of the caller in every line, and the names without them', function () {
    function said(texts) {
        var env = setup();
        env.H.host.loca.GetText = function (c, k) { return 'T:' + k; };
        [{ status: R(env).Verified, sends: 1 }, unseen(env), { status: R(env).Failed, sends: 0, reason: 'threw' },
            { status: R(env).Refused, sends: 0, reason: 'blocked' }].forEach(function (r) {
            env.e.judge(4, 'Meat', 'Fish', texts)(r);
        });
        return ['log', 'warn', 'debug'].map(function (level) {
            return lines(env, level).map(function (l) { return l.args.join(' '); });
        }).reduce(function (a, b) { return a.concat(b); });
    }
    t.assert.deepStrictEqual(said({ target: 'Meat deposit', buff: 'refill of 9 units', done: 'refilled it' }), [
        'refilled it',
        'refill of 9 units on Meat deposit grid 4 was not seen to apply — holding the grid',
        'refill of 9 units on Meat deposit grid 4 failed: threw — holding the grid',
        'refill of 9 units on Meat deposit grid 4 refused: blocked'
    ]);
    t.assert.deepStrictEqual(said(undefined), [
        'buffed T:Meat (Meat) on grid 4 with T:Fish (Fish)',
        'T:Fish (Fish) on T:Meat (Meat) grid 4 was not seen to apply — holding the grid',
        'T:Fish (Fish) on T:Meat (Meat) grid 4 failed: threw — holding the grid',
        'T:Fish (Fish) on T:Meat (Meat) grid 4 refused: blocked'
    ]);
});

// ---- claims between engines -------------------------------------------------

// setup() plus a second engine and one clock for the breakers and the claims.
function setupTwo() {
    var env = setup();
    env.other = env.S.core.buffing.create({ category: 'othercat', label: 'other breaker' });
    env.other.breaker.clock = function () { return env.T; };
    env.S.kernel.now = function () { return env.T; };
    env.CLAIM_MS = env.S.core.buffing.CLAIM_MS;
    return env;
}

// Engine b's verdict on a free building at the grid.
function ask(b, grid) { return b.eligible({ grid: grid }, {}); }

t.test('a grid one engine said Ok to is skipped by the other, never by itself', function () {
    var env = setupTwo();
    var V = env.S.BuffVerdict;
    t.assert.strictEqual(ask(env.e, 5), V.Ok);
    t.assert.strictEqual(ask(env.other, 5), V.Skip);
    t.assert.strictEqual(ask(env.other, 6), V.Ok);
    t.assert.strictEqual(ask(env.e, 5), V.Ok);
    t.assert.strictEqual(ask(env.e, 6), V.Skip);
    t.assert.strictEqual(env.other.claim(5), false);
    t.assert.strictEqual(env.e.claim(5), true);
});

t.test('a verdict other than Ok claims nothing', function () {
    var env = setupTwo();
    var V = env.S.BuffVerdict;
    t.assert.strictEqual(env.e.eligible({ grid: 5, block: 'buffed' }, {}), V.Skip);
    t.assert.strictEqual(ask(env.other, 5), V.Ok);
    for (var g = 10; g < 15; g++) applyAndFinish(env, g, unseen(env));
    t.assert.strictEqual(ask(env.e, 7), V.Stop);
    t.assert.strictEqual(ask(env.other, 7), V.Ok);
});

t.test('a verified or refused apply releases the claim', function () {
    var env = setupTwo();
    var V = env.S.BuffVerdict;
    ['Verified', 'Refused'].forEach(function (name, i) {
        var grid = 5 + i;
        t.assert.strictEqual(ask(env.e, grid), V.Ok);
        t.assert.strictEqual(env.e.apply(grid, 'Bakery', 'Fish', false), true);
        t.assert.strictEqual(ask(env.other, grid), V.Skip, name + ': still in flight');
        env.attempts[i].onDone({ status: R(env)[name], sends: 1, reason: '' });
        t.assert.strictEqual(ask(env.other, grid), V.Ok, name);
    });
});

t.test('a failed apply keeps the other engine off the grid for the hold', function () {
    var env = setupTwo();
    var V = env.S.BuffVerdict;
    applyAndFinish(env, 5, unseen(env));
    env.T += env.S.core.buffing.HOLD_MS - 1;
    t.assert.strictEqual(ask(env.other, 5), V.Skip);
    env.T += 1;
    t.assert.strictEqual(ask(env.other, 5), V.Ok);
});

t.test('a claim without an attempt ends after CLAIM_MS', function () {
    var env = setupTwo();
    var V = env.S.BuffVerdict;
    ask(env.e, 5);
    env.T += env.CLAIM_MS - 1;
    t.assert.strictEqual(ask(env.other, 5), V.Skip);
    env.T += 1;
    t.assert.strictEqual(ask(env.other, 5), V.Ok);
});

t.test('a skip through a claim spends no breaker probe', function () {
    var env = setupTwo();
    var V = env.S.BuffVerdict;
    for (var g = 10; g < 15; g++) applyAndFinish(env, g, unseen(env));
    env.T += env.e.breaker.COOLDOWN_MS;
    ask(env.other, 5);
    t.assert.strictEqual(ask(env.e, 5), V.Skip);
    t.assert.strictEqual(ask(env.e, 6), V.Ok, 'the probe is still there');
    t.assert.strictEqual(ask(env.e, 7), V.Stop);
});

t.test('an old queue entry never takes over the claim of another engine', function () {
    var env = setupTwo();
    var V = env.S.BuffVerdict;
    var results = 0;
    ask(env.e, 5);
    env.T += env.CLAIM_MS + 1;
    t.assert.strictEqual(ask(env.other, 5), V.Ok);
    env.H.clearLogs();
    t.assert.strictEqual(env.e.apply(5, 'Bakery', 'Fish', false, function () { results++; }), false);
    t.assert.strictEqual(env.attempts.length, 0);
    t.assert.strictEqual(results, 0);
    t.assert.strictEqual(lines(env, 'error').length, 0);
    var l = lines(env, 'log');
    t.assert.strictEqual(l.length, 1);
    t.assert.ok(l[0].args.join(' ').indexOf('another buff is on its way there') >= 0);
    t.assert.deepStrictEqual(Object.keys(env.e.holds()), []);
    t.assert.strictEqual(env.e.breaker.snapshot().run, 0);
    t.assert.strictEqual(env.e.claim(5), false, 'the other claim stands');

    t.assert.strictEqual(env.other.apply(5, 'Bakery', 'Fish', false), true);
    env.attempts[0].onDone({ status: R(env).Verified, sends: 1 });
    t.assert.strictEqual(env.e.apply(5, 'Bakery', 'Fish', false), true);
});

t.test('an old queue entry starts when no other engine wants the grid', function () {
    var env = setupTwo();
    ask(env.e, 5);
    env.T += env.CLAIM_MS + 1;
    t.assert.strictEqual(env.e.apply(5, 'Bakery', 'Fish', false), true);
    t.assert.strictEqual(ask(env.other, 5), env.S.BuffVerdict.Skip, 'the apply claimed it again');
});

t.test('a late result leaves the claim of another engine alone', function () {
    var env = setupTwo();
    env.e.apply(5, 'Bakery', 'Fish', false);
    env.e.apply(6, 'Bakery', 'Fish', false);
    env.T += env.CLAIM_MS + 1;
    ask(env.other, 5);
    ask(env.other, 6);
    env.attempts[0].onDone(unseen(env));
    env.attempts[1].onDone({ status: R(env).Verified, sends: 1 });
    t.assert.strictEqual(env.e.claim(5), false);
    t.assert.strictEqual(env.e.claim(6), false);
    env.T += env.CLAIM_MS;
    t.assert.strictEqual(env.e.claim(5), true, 'not stretched to the hold');
});

t.test('an attempt that does not start releases the claim', function () {
    var env = setupTwo();
    env.startOk = false;
    ask(env.e, 5);
    t.assert.strictEqual(env.e.apply(5, 'Bakery', 'Fish', false), false);
    t.assert.strictEqual(ask(env.other, 5), env.S.BuffVerdict.Ok);
});

t.test('judge alone gives the holds, misses and log lines of apply', function () {
    function outcome(byJudge) {
        var env = setupTwo();
        var A = R(env);
        [{ status: A.Verified, sends: 1 }, unseen(env),
         { status: A.Failed, sends: 0, reason: 'threw' },
         { status: A.Refused, sends: 0, reason: 'blocked' }].forEach(function (r, i) {
            if (byJudge) env.e.judge(i + 1, 'Bakery', 'Fish')(r);
            else applyAndFinish(env, i + 1, r);
        });
        return JSON.parse(JSON.stringify({
            holds: env.e.holds(), breaker: env.e.breaker.snapshot(),
            logs: ['log', 'warn', 'debug', 'error'].map(function (level) {
                return lines(env, level).map(function (l) { return l.args; });
            }),
            other: [1, 2, 3, 4].map(function (g) { return ask(env.other, g); })
        }));
    }
    t.assert.deepStrictEqual(outcome(true), outcome(false));
});

t.test('foreignClaims lists the grids of another script, empty on a failed read', function () {
    var env = setup();
    env.S.kernel.foreign.busyGrids = function () { return [7, 9]; };
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(env.S.core.buffing.foreignClaims())), { 7: true, 9: true });
    env.S.kernel.foreign.busyGrids = function () { throw new Error('boom'); };
    t.assert.deepStrictEqual(JSON.parse(JSON.stringify(env.S.core.buffing.foreignClaims())), {});
});

t.test('eligibleAt asks no building: Ok claims, a hold or foreign claim skips, an open breaker stops', function () {
    var env = setup();
    var V = env.S.BuffVerdict;
    env.S.core.buildings.grid = env.S.core.buildings.buffBlock = function () { throw new Error('asked a building'); };
    var other = env.S.core.buffing.create({ category: 'other' });
    t.assert.strictEqual(env.e.eligibleAt(5, {}, null), V.Ok);
    t.assert.strictEqual(other.eligibleAt(5), V.Skip, 'claimed by the first engine');
    t.assert.strictEqual(env.e.eligibleAt(null, {}), V.Skip);
    t.assert.strictEqual(env.e.eligibleAt(6, { 6: true }), V.Skip);
    t.assert.strictEqual(env.e.eligibleAt(7, {}, function () { return 'why'; }), V.Skip);
    t.assert.strictEqual(env.e.eligibleAt(7, {}, function () { return null; }), V.Ok);
    env.e.holds()[8] = env.T + 1;
    t.assert.strictEqual(env.e.eligibleAt(8, {}), V.Skip);
    env.e.breaker.admit = function () { return 0; };
    t.assert.strictEqual(env.e.eligibleAt(9, {}), V.Stop);
    t.assert.strictEqual(other.eligibleAt(9), V.Ok, 'a stop claims nothing');
});

t.test('apply sends the def of the owner when it passes one', function () {
    var env = setup();
    var own = { label: 'own def' };
    t.assert.strictEqual(env.e.apply(3, 'Bakery', 'Fish', false, null, own), true);
    t.assert.strictEqual(env.attempts[0].def, own);
    env.attempts[0].onDone(unseen(env));
    t.assert.ok(env.e.holds()[3] > env.T, 'judged like every apply');
});
