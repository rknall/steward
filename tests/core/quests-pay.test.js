'use strict';

// Paying for a quest: when it may go out, that it goes out once, and what
// counts as proof. The pool reads a quest in the payment mode as finished, as
// the client does.

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');
var ZG = require('../stubs/zonegen');
var QC = require('../stubs/quest-chain');

var PAY_TYPE = 5;
var PAY_MODE = 10;

// opts: stock ({ resource: amount or 'throw' }), free (units map, null for an
// unreadable pool), fighters, away.
function boot(pool, opts) {
    opts = opts || {};
    var H = harness.boot();
    A.install(H, {
        free: opts.free === undefined ? {} : opts.free, fighters: opts.fighters,
        units: A.unitCatalogue([], ['Recruit', 'Bowman'])
    });
    H.host.game.createResponder = function (ok, fault) { return { ok: ok, fault: fault }; };
    // The viewed zone is not the player's own, as on an adventure.
    if (opts.away) H.host.game.gi.mCurrentPlayer.GetHomeZoneId = function () { return 77; };
    var stock = opts.stock || {};
    H.host.game.getResources = function () {
        return { GetResourceAmount: function (name) {
            if (stock[name] === 'throw') throw new Error('no resource');
            return stock[name] || 0;
        } };
    };
    // Home is ready at once; the settle window is the zone's own test.
    ZG.ready(H.Steward);
    var b = { H: H, S: H.Steward, Q: H.Steward.core.quests, pool: pool, stock: stock, sent: AC.wire(H) };
    H.host.game.quests = {
        GetQuestPool: function () {
            return { GetQuest_vector: function () { return b.pool.map(QC.live); } };
        }
    };
    return b;
}

function cageQuest(applied) {
    var q = QC.cageOpen()[1];
    q.mode = 3;
    if (applied) q.statuses[1] = { status: 1, deltaStart: 1 };
    return q;
}

function cubQuest() {
    var q = QC.unread()[1];
    q.mode = 3;
    return q;
}

// A running quest whose steps pay [item, amount, action].
function payQuest(pays) {
    return {
        key: 'p', name: 'P', mode: 3,
        triggers: pays.map(function (p, i) {
            return { triggerIdx: i, type: 18, condition: 0, name_string: p[0], amount: p[1] };
        }),
        ends: pays.map(function (p, i) {
            return p[2] ? { triggerIdx: i, action_string: p[2], item_string: p[0], min: 0 } : null;
        }),
        statuses: pays.map(function () { return { status: 0, deltaStart: 0 }; })
    };
}

function payment(b, q) {
    return b.Q.payment(b.Q.stepsOf(QC.live(q)).steps);
}

function run(b, key, onStep) {
    var result = null;
    b.S.core.actions.attempt(b.Q.pay(key), function (r) { result = r; });
    AC.drive(b.H, { onStep: onStep });
    return result;
}

function refused(b, key) {
    var r = run(b, key);
    t.assert.strictEqual(r.status, b.S.ActionResult.Refused);
    t.assert.strictEqual(b.sent.messages.length, 0);
    return r.reason;
}

// ---- payment -------------------------------------------------------------------

t.test('the cage quest is ready to pay only after the cage was applied', function () {
    var b = boot([], { stock: { Coin: 50 } });
    var p = payment(b, cageQuest(false));
    t.assert.strictEqual(p.open, true);
    t.assert.strictEqual(p.ready, false);
    t.assert.ok(p.reason);
    p = payment(b, cageQuest(true));
    t.assert.strictEqual(p.ready, true);
    t.assert.strictEqual(p.reason, null);
    t.assert.strictEqual(p.missing.length, 0);
});

t.test('one short resource keeps the whole payment back', function () {
    var b = boot([], { stock: { Bread: 500, Water: 999 } });
    var p = payment(b, cubQuest());
    t.assert.strictEqual(p.ready, false);
    t.assert.strictEqual(JSON.stringify(p.missing), JSON.stringify([{ name: 'Water', need: 1000, have: 999 }]));
    t.assert.ok(p.reason.indexOf('Water') >= 0);
    b.stock.Water = 1000;
    t.assert.strictEqual(payment(b, cubQuest()).ready, true);
});

t.test('two steps of one resource need their sum', function () {
    var b = boot([], { stock: { Bread: 90 } });
    var p = payment(b, payQuest([['Bread', 50], ['Bread', 50, 'resourcepaid']]));
    t.assert.strictEqual(p.ready, false);
    t.assert.strictEqual(JSON.stringify(p.missing), JSON.stringify([{ name: 'Bread', need: 100, have: 90 }]));
    b.stock.Bread = 100;
    t.assert.strictEqual(payment(b, payQuest([['Bread', 50], ['Bread', 50]])).ready, true);
});

t.test('an unreadable step, amount or stock is never ready and a read refusal', function () {
    var b = boot([], { stock: { Bread: 'throw', Coin: 50 } });
    var cage = cageQuest(true);
    cage.statuses[1] = {};
    var paid = payQuest([['Coin', 1]]);
    paid.statuses = [{}];
    [cage, paid, payQuest([['Bread', 1]]), payQuest([['Coin', 0]]), payQuest([['', 5]])].forEach(function (q, i) {
        var p = payment(b, q);
        t.assert.strictEqual(p.ready, false, String(i));
        t.assert.strictEqual(b.S.kernel.read.isReadRefusal(p.reason), true, String(i));
    });
});

t.test('gems and buff items are never paid', function () {
    var b = boot([], { stock: { HardCurrency: 1000, Cake: 5, Coin: 5 } });
    [[['HardCurrency', 1]], [['HardCurrency', 1, 'resourcepaid']], [['Cake', 1, 'buffpaid']],
        [['Coin', 1], ['HardCurrency', 1]]].forEach(function (pays) {
        var p = payment(b, payQuest(pays));
        t.assert.strictEqual(p.ready, false);
        t.assert.strictEqual(b.S.kernel.read.isReadRefusal(p.reason), false);
    });
    var step = b.Q.stepsOf(QC.live(payQuest([['HardCurrency', 1]]))).steps[0];
    t.assert.strictEqual(b.Q.payable(step), 'gems are never paid');
    t.assert.strictEqual(b.Q.payable(b.Q.stepsOf(QC.live(cageQuest(true))).steps[0]), 'not a payment steward can make');
});

t.test('no steps or no open payment is nothing to pay', function () {
    var b = boot([]);
    [null, [], b.Q.stepsOf(QC.live(QC.firstPartsDone()[1])).steps].forEach(function (steps) {
        var p = b.Q.payment(steps);
        t.assert.strictEqual(p.open, false);
        t.assert.strictEqual(p.ready, false);
        t.assert.ok(p.reason);
    });
});

t.test('units and a resource of one quest are ready only together', function () {
    var pays = [['Recruit', 200], ['Beer', 3000]];
    t.assert.strictEqual(payment(boot([], { stock: { Beer: 3000 }, free: { Recruit: 200 } }), payQuest(pays)).ready, true);
    t.assert.strictEqual(payment(boot([], { stock: { Beer: 2999 }, free: { Recruit: 200 } }), payQuest(pays)).ready, false);
    var p = payment(boot([], { stock: { Beer: 3000 }, free: { Recruit: 199 } }), payQuest(pays));
    t.assert.strictEqual(p.ready, false);
    t.assert.strictEqual(JSON.stringify(p.missing), JSON.stringify([{ name: 'Recruit', need: 200, have: 199 }]));
});

t.test('units count only when free and readable, whatever the resource read says', function () {
    var stock = { Bowman: 500 };
    [['Bowman', 100], ['Bowman', 100, 'unitpaid']].forEach(function (pay) {
        var p = payment(boot([], { stock: stock, free: null }), payQuest([pay]));
        t.assert.strictEqual(p.ready, false);
        t.assert.strictEqual(p.missing.length, 0);
        var general = A.fighter({ uid: 'g1', army: { Bowman: 100 } });
        p = payment(boot([], { stock: stock, free: {}, fighters: [general] }), payQuest([pay]));
        t.assert.strictEqual(p.ready, false);
        t.assert.strictEqual(p.missing[0].have, 0);
    });
});

// ---- pay -----------------------------------------------------------------------

t.test('pay sends one message 100 of type 5 and is verified when the game finishes the quest', function () {
    var q = cageQuest(true);
    var b = boot([q], { stock: { Coin: 50 } });
    var r = run(b, 'cage', function (n) {
        if (n === 2) { q.mode = 5; q.finished = true; }
    });
    t.assert.strictEqual(r.status, b.S.ActionResult.Verified);
    t.assert.strictEqual(b.sent.messages.length, 1);
    var m = b.sent.messages[0];
    t.assert.strictEqual(m.id, 100);
    t.assert.strictEqual(m.data.type, PAY_TYPE);
    t.assert.strictEqual(m.data.data.toKeyString(), 'cage');
    t.assert.ok(b.H.logs().some(function (l) { return l.args.join(' ').indexOf('payment: 50 ') >= 0; }));
});

t.test('an unanswered payment is not verified, with or without the callback, and never sent again', function () {
    [false, true].forEach(function (answers) {
        var q = cageQuest(true);
        var b = boot([q], { stock: { Coin: 50 } });
        var r = run(b, 'cage', function (n) {
            if (answers && n === 1) b.sent.messages[0].responder.ok({});
        });
        t.assert.strictEqual(q.mode, PAY_MODE);
        t.assert.strictEqual(r.status, b.S.ActionResult.Failed);
        t.assert.strictEqual(r.unseen, true);
        r = run(b, 'cage');
        t.assert.strictEqual(r.status, b.S.ActionResult.Refused);
        t.assert.strictEqual(b.sent.messages.length, 1);
    });
});

t.test('a payment is verified when its steps close while the mode stays', function () {
    var q = cubQuest();
    var b = boot([q], { stock: { Bread: 500, Water: 1000 } });
    var steps = 0;
    var r = run(b, 'cub', function (n) {
        steps = n;
        // One closed step is not the whole payment.
        if (n === 1) q.statuses[0] = { status: 1, deltaStart: 0 };
        if (n === 4) q.statuses[1] = { status: 1, deltaStart: 0 };
    });
    t.assert.strictEqual(q.mode, PAY_MODE);
    t.assert.strictEqual(r.status, b.S.ActionResult.Verified);
    t.assert.strictEqual(steps, 5);
    t.assert.strictEqual(b.sent.messages.length, 1);
});

t.test('a quest that leaves the pool or a changed zone does not verify a payment', function () {
    var b = boot([cageQuest(true)], { stock: { Coin: 50 } });
    t.assert.strictEqual(run(b, 'cage', function () { b.pool = []; }).status, b.S.ActionResult.Failed);
    var q = cageQuest(true);
    b = boot([q], { stock: { Coin: 50 } });
    var r = run(b, 'cage', function () {
        b.H.host.game.gi.mCurrentViewedZoneID = 77;
        q.mode = 5;
        q.finished = true;
    });
    t.assert.strictEqual(r.status, b.S.ActionResult.Failed);
});

t.test('pay refuses a quest that is not running, finished, missing, unreadable or not ready', function () {
    var stock = { Coin: 50 };
    function refusedWith(change) {
        var q = cageQuest(true);
        change(q);
        return refused(boot([q], { stock: stock }), 'cage');
    }
    t.assert.strictEqual(refusedWith(function (q) { q.mode = 2; }), 'quest not running');
    t.assert.strictEqual(refusedWith(function (q) { q.mode = PAY_MODE; }), 'quest not running');
    t.assert.strictEqual(refusedWith(function (q) { q.finished = true; }), 'quest already finished');
    t.assert.strictEqual(refusedWith(function (q) { q.finished = true; q.mode = null; }), 'quests unreadable');
    t.assert.strictEqual(refusedWith(function (q) { q.noDef = true; }), 'quest steps unreadable');
    t.assert.strictEqual(refusedWith(function (q) { q.statuses[1] = { status: 0 }; }), 'other steps still open');
    t.assert.strictEqual(refusedWith(function (q) { q.triggers[2].amount = 51; }), 'short of Coin');
    t.assert.strictEqual(refused(boot([], { stock: stock }), 'cage'), 'quest not found');
    t.assert.strictEqual(refused(boot([cageQuest(true)], { stock: stock, away: true }), 'cage'), 'not on the home island');
});

t.test('pay waits while another quest script holds quests', function () {
    var b = boot([cageQuest(true)], { stock: { Coin: 50 } });
    b.S.kernel.foreign.held = function (scope) {
        return scope === b.S.ForeignHold.Quests ? b.S.kernel.foreign.HELD : null;
    };
    t.assert.strictEqual(refused(b, 'cage'), b.S.kernel.foreign.HELD);
});
