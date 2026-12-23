/*
 * Live quest objects for the home quest tests, and the quest chains of the
 * Wedding Invitation and The Little Panda as the game shows them.
 *
 *   var QC = require('../stubs/quest-chain');
 *   var pool = QC.unread();              // plain entries, fresh on every call
 *   GetQuest_vector: function () { return pool.map(QC.live); }
 *
 * An entry is { key, name, mode, finished, triggers, ends, statuses }. A test
 * changes the entry; the next pool read shows it.
 */

'use strict';

var hostStubs = require('./host');

var READ_MODE = 3;
var PAY_MODE = 10;

// The live object of one pool entry. isFinished is also true in the mode a
// payment sets, as in the client, and reads the mode at call time.
function live(q) {
    return {
        GetUniqueId:          function () { return hostStubs.uid(q.key); },
        getQuestName_string:  function () { return q.name; },
        isFinished:           function () { return q.finished === true || q.mode === PAY_MODE; },
        IsActive:             function () { return true; },
        IsQuestActive:        function () { return true; },
        SetQuestMode:         function (m) { q.mode = m; },
        mQuestMode:           q.mode === undefined ? READ_MODE : q.mode,
        mQuestTriggersFinished_vector: q.statuses || [],
        mQuestDefinition: q.noDef ? null : {
            specialType_string: '', questTriggers_vector: q.triggers || [], endConditions_vector: q.ends || []
        }
    };
}

// A quest whose steps are [kind, item, amount or target, closed, delta]. pay is
// a payment trigger; every other kind is the action of an end condition.
function entry(key, name, mode, steps) {
    var q = { key: key, name: name, mode: mode, finished: mode === 5, triggers: [], ends: [], statuses: [] };
    steps.forEach(function (s, i) {
        var pays = s[0] === 'pay';
        q.triggers.push({
            triggerIdx: i, type: pays ? 18 : 45, condition: 0,
            name_string: pays ? s[1] : '', amount: pays ? s[2] : 0
        });
        if (!pays) {
            q.ends.push({
                triggerIdx: i, action_string: s[0], item_string: s[1], name_string: '',
                amount: 0, min: 1, target_string: s[2] || ''
            });
        }
        q.statuses.push({ status: s[3] ? 1 : 0, deltaStart: s[4] || 0 });
    });
    return q;
}

function panda(mode, cubDone, cageDone) {
    return entry('panda', 'BuffQuestTheLittlePanda', mode, [
        ['questcomplete', 'BuffQuestThePandaCub', '', cubDone],
        ['questcomplete', 'BuffQuestTravelCage', '', cageDone]
    ]);
}

function cub(mode, paid) {
    return entry('cub', 'BuffQuestThePandaCub', mode, [['pay', 'Bread', 500, paid], ['pay', 'Water', 1000, paid]]);
}

function wedding(mode) {
    return entry('wedding', 'BuffQuestWeddingInvitation', mode, [['questcomplete', 'BuffQuestWeddingCake', '', false]]);
}

function cake(mode, applied) {
    return entry('cake', 'BuffQuestWeddingCake', mode, [
        ['buffowned', 'EffectBuffWeddingCake', '', true],
        ['buffapplied', 'EffectBuffWeddingCake', 'mayorhouse', applied, applied ? 1 : 0]
    ]);
}

// Both quests started, nothing read.
function unread() {
    return [panda(2, false, false), cub(2, false), wedding(2), cake(2, false)];
}

// The first sub-quest of each is finished and not claimed yet.
function firstPartsDone() {
    return [panda(3, false, false), cub(5, true), wedding(2), cake(5, true)];
}

// Panda's first sub-quest was claimed, which put the second into the pool.
function cageOpen() {
    return [panda(3, true, false), entry('cage', 'BuffQuestTravelCage', 2, [
        ['buffowned', 'EffectBuffPandaCage', '', true],
        ['buffapplied', 'EffectBuffPandaCage', 'mayorhouse', false],
        ['pay', 'Coin', 50, false]
    ])];
}

// Every sub-quest was claimed; the main quest waits for its own claim.
function mainDone() {
    return [panda(5, true, true)];
}

module.exports = {
    live:           live,
    unread:         unread,
    firstPartsDone: firstPartsDone,
    cageOpen:       cageOpen,
    mainDone:       mainDone
};
