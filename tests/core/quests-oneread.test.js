'use strict';

// Each quest host member is read once per use: a member that reads as a
// function and then as undefined (the AIR bridge does this) gives the good
// value when the first read was good, and the old fallback when it is gone
// from the start, never a throw.

var t = require('../runner');
var harness = require('../harness');
var hostStubs = require('../stubs/host');
var specStubs = require('../stubs/specialists');

var flipAfter = specStubs.flipAfter;

// A persistent quest object, so a test can wrap its members. opts: key,
// name, finished, mode, noIsActive, triggers (click triggers by name).
function quest(opts) {
    var def = { specialType_string: '', questTriggers_vector: [] };
    (opts.triggers || []).forEach(function (n, i) {
        def.questTriggers_vector.push({ triggerIdx: i, type: 1, condition: 9, name_string: n });
    });
    var q = {
        GetUniqueId:         function () { return hostStubs.uid(opts.key); },
        getQuestName_string: function () { return opts.name || opts.key; },
        isFinished:          function () { return opts.finished === true; },
        IsQuestActive:       function () { return true; },
        GetQuestDefinition:  function () { return def; },
        mQuestTriggersFinished_vector: []
    };
    if (opts.mode !== undefined) q.mQuestMode = opts.mode;
    if (opts.noIsActive !== true) q.IsActive = function () { return true; };
    q.def = def;
    return q;
}

function boot(list) {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    H.host.game.gi.mCurrentViewedZoneID = 5;
    H.host.game.quests = {
        GetQuestPool: function () {
            return { GetQuest_vector: function () { return list; } };
        }
    };
    return { H: H, S: H.Steward, Q: H.Steward.core.quests };
}

function keys(l) {
    return l.map(function (e) { return e.key; }).join(',');
}

function warns(b) {
    return b.H.logs().filter(function (e) { return e.level === 'warn'; }).length;
}

function poolOk(b) {
    return b.S.kernel.read.isOk(b.S.kernel.read.get('quests.pool'));
}

// ---- isFinished in the pool read ------------------------------------------------

t.test('list reads isFinished once per entry', function () {
    var q = quest({ key: 'a', finished: true });
    var f = flipAfter(q, 'isFinished', 99);
    var b = boot([q]);
    var l = b.Q.list();
    t.assert.strictEqual(keys(l), 'a');
    t.assert.strictEqual(l[0].finished, true);
    t.assert.strictEqual(f.reads(), 1);
});

t.test('list skips an entry whose isFinished is gone, as not a quest, without a warning', function () {
    var q = quest({ key: 'a', finished: true });
    flipAfter(q, 'isFinished', 0);
    var b = boot([q, quest({ key: 'b' })]);
    t.assert.strictEqual(keys(b.Q.list()), 'b');
    t.assert.strictEqual(poolOk(b), true);
    t.assert.strictEqual(warns(b), 0);
});

t.test('list keeps the first good isFinished read when the member vanishes after it', function () {
    var q = quest({ key: 'a', finished: true });
    flipAfter(q, 'isFinished', 1);
    var b = boot([q]);
    var l = b.Q.list();
    t.assert.strictEqual(keys(l), 'a');
    t.assert.strictEqual(l[0].finished, true);
    t.assert.strictEqual(warns(b), 0);
});

// ---- IsActive / IsQuestActive chain -----------------------------------------------

t.test('unread reads IsActive once and does not touch IsQuestActive', function () {
    var q = quest({ key: 'a', mode: 2 });
    var fa = flipAfter(q, 'IsActive', 99);
    var fq = flipAfter(q, 'IsQuestActive', 99);
    var b = boot([q]);
    t.assert.strictEqual(keys(b.Q.unread()), 'a');
    t.assert.strictEqual(fa.reads(), 1);
    t.assert.strictEqual(fq.reads(), 0);
});

t.test('unread falls back to IsQuestActive when IsActive is gone', function () {
    var q = quest({ key: 'a', mode: 2 });
    flipAfter(q, 'IsActive', 0);
    var fq = flipAfter(q, 'IsQuestActive', 99);
    var b = boot([q]);
    t.assert.strictEqual(keys(b.Q.unread()), 'a');
    t.assert.strictEqual(fq.reads(), 1);
    t.assert.strictEqual(warns(b), 0);
});

t.test('unread keeps the first good IsActive read when the member vanishes after it', function () {
    var q = quest({ key: 'a', mode: 2 });
    flipAfter(q, 'IsActive', 1);
    var b = boot([q]);
    t.assert.strictEqual(keys(b.Q.unread()), 'a');
});

t.test('unread does not count a quest with neither member', function () {
    var q = quest({ key: 'a', mode: 2, noIsActive: true });
    flipAfter(q, 'IsQuestActive', 0);
    var b = boot([q]);
    t.assert.strictEqual(b.Q.unread().length, 0);
    t.assert.strictEqual(warns(b), 0);
});

// ---- isFinished and IsQuestActive in the quest gate ----------------------------------

t.test('clickNames reads IsQuestActive once and counts the quest', function () {
    var q = quest({ key: 'a', mode: 3, triggers: ['Bucket'] });
    var fq = flipAfter(q, 'IsQuestActive', 99);
    var b = boot([q]);
    t.assert.strictEqual(Object.keys(b.Q.clickNames()).join(','), 'Bucket');
    t.assert.strictEqual(fq.reads(), 1);
});

t.test('clickNames skips a quest whose isFinished is gone, without a warning', function () {
    var q = quest({ key: 'a', mode: 3, triggers: ['Bucket'] });
    flipAfter(q, 'isFinished', 0);
    var b = boot([q]);
    t.assert.strictEqual(Object.keys(b.Q.clickNames()).length, 0);
    t.assert.strictEqual(warns(b), 0);
});

t.test('clickNames does not count a quest whose IsQuestActive is gone, without a warning', function () {
    var q = quest({ key: 'a', mode: 3, triggers: ['Bucket'] });
    flipAfter(q, 'IsQuestActive', 0);
    var b = boot([q]);
    t.assert.strictEqual(Object.keys(b.Q.clickNames()).length, 0);
    t.assert.strictEqual(warns(b), 0);
});

t.test('itemWant skips a quest whose isFinished is gone, without a warning', function () {
    var q = quest({ key: 'a', mode: 3 });
    q.def.endConditions_vector = [{ action_string: 'onmap', item_string: 'Dynamite', triggerIdx: 0 }];
    flipAfter(q, 'isFinished', 0);
    var b = boot([q]);
    t.assert.strictEqual(b.Q.itemWant('Dynamite'), 'none');
    t.assert.strictEqual(warns(b), 0);
});

t.test('itemWant reads a good quest as open', function () {
    var q = quest({ key: 'a', mode: 3 });
    q.def.endConditions_vector = [{ action_string: 'onmap', item_string: 'Dynamite', triggerIdx: 0 }];
    var b = boot([q]);
    t.assert.strictEqual(b.Q.itemWant('Dynamite'), 'open');
});

// ---- definition ------------------------------------------------------------------

t.test('definition reads the getter once', function () {
    var q = quest({ key: 'a' });
    var f = flipAfter(q, 'GetQuestDefinition', 99);
    var b = boot([q]);
    t.assert.strictEqual(b.Q.definition(q).source, 'getter');
    t.assert.strictEqual(f.reads(), 1);
});

t.test('definition falls back to the field when the getter is gone', function () {
    var q = quest({ key: 'a' });
    q.mQuestDefinition = q.def;
    flipAfter(q, 'GetQuestDefinition', 0);
    var b = boot([q]);
    var d = b.Q.definition(q);
    t.assert.strictEqual(d.source, 'field');
    t.assert.strictEqual(d.def, q.def);
});

t.test('definition keeps the first good getter read when it vanishes after it', function () {
    var q = quest({ key: 'a' });
    flipAfter(q, 'GetQuestDefinition', 1);
    var b = boot([q]);
    var d = b.Q.definition(q);
    t.assert.strictEqual(d.source, 'getter');
    t.assert.strictEqual(d.def, q.def);
});

// ---- named and getQuest -----------------------------------------------------------

t.test('named reads getQuest once for all names', function () {
    var b = boot([]);
    var gq = b.H.host.game.quests;
    gq.getQuest = function (n) { return n === 'Two' ? {} : null; };
    var f = flipAfter(gq, 'getQuest', 99);
    t.assert.strictEqual(b.Q.named(['One', 'Two']), true);
    t.assert.strictEqual(f.reads(), 1);
});

t.test('named falls back to the pool when getQuest is gone', function () {
    var b = boot([quest({ key: 'k', name: 'Two' })]);
    var gq = b.H.host.game.quests;
    gq.getQuest = function () { return null; };
    flipAfter(gq, 'getQuest', 0);
    t.assert.strictEqual(b.Q.named(['Two']), true);
    t.assert.strictEqual(b.Q.named(['Three']), false);
    t.assert.strictEqual(warns(b), 0);
});

t.test('named keeps the first good getQuest read when it vanishes after it', function () {
    var b = boot([]);
    var gq = b.H.host.game.quests;
    gq.getQuest = function (n) { return n === 'Two' ? {} : null; };
    flipAfter(gq, 'getQuest', 1);
    t.assert.strictEqual(b.Q.named(['One', 'Two']), true);
});

// ---- keys ------------------------------------------------------------------------

t.test('list reads the quest key through toKeyString once', function () {
    var q = quest({ key: 'a' });
    var u = hostStubs.uid('a');
    var f = flipAfter(u, 'toKeyString', 99);
    q.GetUniqueId = function () { return u; };
    var b = boot([q]);
    t.assert.strictEqual(keys(b.Q.list()), 'a');
    t.assert.strictEqual(f.reads(), 1);
});

t.test('list loses an entry whose toKeyString is gone and marks the pool partial', function () {
    var q = quest({ key: 'a' });
    var u = hostStubs.uid('a');
    flipAfter(u, 'toKeyString', 0);
    q.GetUniqueId = function () { return u; };
    var b = boot([q, quest({ key: 'b' })]);
    t.assert.strictEqual(keys(b.Q.list()), 'b');
    t.assert.strictEqual(poolOk(b), false);
});
