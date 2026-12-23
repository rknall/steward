'use strict';

// The chain of a quest and the sub-quests its steps name, and where a quest
// stands while a payment is out.

var t = require('../runner');
var harness = require('../harness');
var QC = require('../stubs/quest-chain');

var PANDA = 'BuffQuestTheLittlePanda';
var WEDDING = 'BuffQuestWeddingInvitation';

function boot(pool) {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var b = { H: H, S: H.Steward, Q: H.Steward.core.quests, pool: pool, asked: [] };
    H.host.game.gi.mCurrentViewedZoneID = 5;
    H.host.game.quests = {
        GetQuestPool: function () {
            if (b.broken) throw new Error('pool failed');
            return { GetQuest_vector: function () {
                return b.pool.map(function (q) { return q === null ? null : QC.live(q); });
            } };
        }
    };
    var state = b.Q.state;
    b.Q.state = function (name) {
        b.asked.push(name);
        return state(name);
    };
    return b;
}

function sub(name, of, idx) {
    return {
        trigger: { triggerIdx: idx, type: 45, condition: 0, amount: 0 },
        end: { triggerIdx: idx, action_string: 'questcomplete', item_string: name, amount: 0, min: 1 }
    };
}

function quest(name, subs) {
    var steps = subs.map(function (s, i) { return sub(s, name, i); });
    return {
        key: name, name: name, mode: 3,
        triggers: steps.map(function (s) { return s.trigger; }), ends: steps.map(function (s) { return s.end; }),
        statuses: steps.map(function () { return { status: 0, deltaStart: 0 }; })
    };
}

function line(c) {
    return c.subs.map(function (s) {
        return s.of + '#' + s.idx + '>' + s.quest + (s.waits ? ' waits' : '') + ' ' + s.s.present;
    }).join('; ');
}

t.test('both unread chains show their sub-quests, the later one waits', function () {
    var b = boot(QC.unread());
    var c = b.Q.chain(PANDA);
    t.assert.strictEqual(c.main.key, 'panda');
    t.assert.strictEqual(c.main.unread, true);
    t.assert.strictEqual(line(c), PANDA + '#0>BuffQuestThePandaCub true; ' + PANDA + '#1>BuffQuestTravelCage waits false');
    t.assert.strictEqual(c.subs[0].s.unread, true);
    t.assert.strictEqual(c.subs[0].s.steps.length, 2);
    c = b.Q.chain(WEDDING);
    t.assert.strictEqual(line(c), WEDDING + '#0>BuffQuestWeddingCake true');
});

t.test('finished first parts are finished, their main quests are not', function () {
    var b = boot(QC.firstPartsDone());
    [PANDA, WEDDING].forEach(function (name) {
        var c = b.Q.chain(name);
        t.assert.strictEqual(c.main.finished, false);
        t.assert.strictEqual(c.subs[0].s.finished, true);
        t.assert.strictEqual(c.subs[0].waits, false);
    });
});

t.test('a closed step does not look up its sub-quest and lets the next one go', function () {
    var b = boot(QC.cageOpen());
    var c = b.Q.chain(PANDA);
    t.assert.strictEqual(line(c), PANDA + '#1>BuffQuestTravelCage true');
    t.assert.strictEqual(b.asked.join(), PANDA + ',BuffQuestTravelCage');
});

t.test('a finished main quest has no open sub-quests', function () {
    var c = boot(QC.mainDone()).Q.chain(PANDA);
    t.assert.strictEqual(c.main.finished, true);
    t.assert.strictEqual(c.subs.length, 0);
});

t.test('sub-quests are walked depth first and a loop ends', function () {
    var b = boot([quest('A', ['B', 'D']), quest('B', ['C', 'A']), quest('C', ['B', 'C']), quest('D', ['C'])]);
    t.assert.strictEqual(line(b.Q.chain('A')), 'A#0>B true; B#0>C true; A#1>D waits true');
    t.assert.strictEqual(b.asked.join(), 'A,B,C,D');
});

t.test('a step that cannot be told open is walked and holds the next one', function () {
    var q = quest('A', ['B', 'C']);
    q.statuses = [{}, { status: 0 }];
    t.assert.strictEqual(line(boot([q, quest('B', [])]).Q.chain('A')), 'A#0>B true; A#1>C waits false');
});

t.test('an unreadable pool gives no sub-quests, a partial one an unknown sub-quest', function () {
    var b = boot(QC.unread());
    b.broken = true;
    var c = b.Q.chain(PANDA);
    t.assert.strictEqual(c.main.present, null);
    t.assert.ok(c.main.problem);
    t.assert.strictEqual(c.subs.length, 0);
    b = boot([null, QC.unread()[0]]);
    c = b.Q.chain(PANDA);
    t.assert.strictEqual(c.subs[0].s.present, null);
});

t.test('of two entries of one name the one still in play counts', function () {
    var b = boot([
        { key: 'old', name: 'Q', mode: 12, finished: false },
        { key: 'off', name: 'Q', mode: 11, finished: false },
        { key: 'now', name: 'Q', mode: 3 },
        { key: 'later', name: 'Q', mode: 2 }
    ]);
    t.assert.strictEqual(b.Q.state('Q').key, 'now');
    b.pool = b.pool.slice(0, 2);
    t.assert.strictEqual(b.Q.state('Q').key, 'old');
    b.pool = b.pool.slice(1);
    t.assert.strictEqual(b.Q.state('Q').key, 'off');
});

t.test('a quest whose payment is out is paying and not finished', function () {
    var q = { key: 'a', name: 'Q', mode: 10 };
    var b = boot([q]);
    function seen() {
        var s = b.Q.state('Q');
        return JSON.stringify([s.finished, s.paying, s.running]);
    }
    t.assert.strictEqual(seen(), '[false,true,false]');
    t.assert.strictEqual(b.Q.list()[0].finished, true);
    t.assert.strictEqual(b.Q.finished().length, 1);
    q.mode = 5;
    q.finished = true;
    t.assert.strictEqual(seen(), '[true,false,false]');
    q.mode = null;
    t.assert.strictEqual(seen(), '[null,null,false]');
    q.finished = false;
    t.assert.strictEqual(seen(), '[false,null,false]');
});
