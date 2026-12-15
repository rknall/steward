'use strict';

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var Z = require('../stubs/zone');

var assert = t.assert;

function timerQuest(name) {
    return {
        getQuestName_string: function () { return name; },
        mQuestMode:          2,
        isFinished:          function () { return false; },
        IsQuestActive:       function () { return true; },
        GetQuestDefinition:  function () {
            return {
                endConditions_vector: [{
                    action_string: 'Wait', item_string: '', name_string: name,
                    amount: 1, time: 0, duration: 604800000
                }]
            };
        }
    };
}

// A booted home island holding a Balloon Market; quests is the list of
// timer quest names in the pool. home false puts the player away.
function setup(opts) {
    opts = opts || {};
    var H = harness.boot({});
    var sent = AC.wire(H);
    var z = H.zone.zone();
    if (opts.balloon !== false) z.building(Z.building({ name: 'BalloonMarket_mini', grid: 77, level: 1, playerId: 1 }));
    H.installZone(z);
    var pool = [];
    var names = opts.quests || [];
    for (var i = 0; i < names.length; i++) pool.push(timerQuest(names[i]));
    H.host.game.quests = {
        GetQuestPool: function () { return { GetQuest_vector: function () { return pool; } }; },
        getQuest:     function (n) {
            for (var j = 0; j < names.length; j++) if (names[j] === n) return timerQuest(n);
            return null;
        }
    };
    H.host.game.gi.isOnHomzone = function () { return opts.home !== false; };
    return {
        H: H, sent: sent,
        d: H.Steward.modules.diagnostics,
        lines: function () {
            return H.logs().filter(function (l) { return l.category === 'diag:tribute'; })
                .map(function (l) { return l.args.join(' '); });
        }
    };
}

t.test('the dump names each tribute kind and the timer quest, sends nothing', function () {
    var s = setup({ quests: ['BuiBonus_BalloonMarket_mini_Timer_Loop'] });
    s.d.tributes.dump();
    var text = s.lines().join('\n');
    assert.ok(text.indexOf('--- tributes ---') > -1);
    assert.ok(text.indexOf('--- end tributes ---') > -1);
    var kinds = s.H.Steward.core.tributes.kinds();
    for (var i = 0; i < kinds.length; i++) {
        assert.ok(text.indexOf('building ' + kinds[i].building + ' count=') > -1, kinds[i].building);
    }
    assert.ok(text.indexOf('building BalloonMarket_mini count=1') > -1);
    assert.ok(text.indexOf('grid=77') > -1);
    assert.ok(text.indexOf('quest BuiBonus_BalloonMarket_mini_Timer_Loop') > -1);
    assert.ok(text.indexOf('duration=604800000') > -1);
    assert.ok(text.indexOf('BuiBonus_GhostLantern_Timer_Loop=false') > -1);
    assert.ok(text.indexOf('state BalloonMarket_mini timer=BalloonMarket_mini ' + s.H.Steward.TributeState.Cooling) > -1);
    assert.strictEqual(s.sent.messages.length, 0);
});

t.test('the dump runs away from home without throwing', function () {
    var s = setup({ home: false, balloon: false });
    s.d.tributes.dump();
    var text = s.lines().join('\n');
    assert.ok(text.indexOf('building BalloonMarket_mini count=0') > -1);
    assert.ok(text.indexOf('--- end tributes ---') > -1);
    assert.strictEqual(s.sent.messages.length, 0);
});

t.test('diagnostics-tributes: dump reports home from the kernel check', function () {
    var s = setup({});
    s.d.tributes.dump();
    var text = s.lines().join('\n');
    assert.ok(text.indexOf('home=true') > -1);
    assert.ok(text.indexOf('homeCheck=ok') > -1);

    s.H.host.game.gi.mCurrentPlayer = { GetPlayerId: function () { return 2; } };
    assert.strictEqual(s.H.host.game.gi.isOnHomzone(), true);
    s.d.tributes.dump();
    text = s.lines().join('\n');
    assert.ok(text.indexOf('home=false') > -1);
    assert.ok(text.indexOf('homeCheck=ok another player') > -1);
});

t.test('a throwing host read is logged, not raised', function () {
    var s = setup({});
    s.H.Steward.core.tributes.kinds = function () { throw new Error('boom'); };
    s.d.tributes.dump();
    var errs = s.H.logs().filter(function (l) {
        return l.category === 'diag:tribute' && l.level === 'error';
    });
    assert.strictEqual(errs.length, 1);
    assert.ok(s.lines().join('\n').indexOf('--- end tributes ---') > -1);
});

t.test('the This zone card holds a Dump tributes row that runs the dump', function () {
    var s = setup({});
    var $ = require('../stubs/jq').install(s.H);
    var $main = $('<div>');
    s.d.renderSection($main, s.H.Steward.kernel.ui.helpers);
    var $row = null;
    $main.find('.steward-tool').each(function () {
        var $r = $(this);
        if ($r.text().indexOf('Dump tributes') > -1) $row = $r;
    });
    assert.ok($row, 'row rendered');
    $row.find('button').trigger('click');
    assert.ok(s.lines().join('\n').indexOf('--- tributes ---') > -1);
});
