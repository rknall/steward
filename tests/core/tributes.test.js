'use strict';

var t = require('../runner');
var harness = require('../harness');
var AC = require('../stubs/actions');
var specStubs = require('../stubs/specialists');

var ZONE = 7;

// A pool entry with the given quest name.
function quest(name) {
    return {
        GetUniqueId:         function () { return { toKeyString: function () { return name; } }; },
        getQuestName_string: function () { return name; },
        isFinished:          function () { return false; }
    };
}

// A pool entry whose key cannot be read: the pool turns partial.
function lostQuest() {
    return {
        GetUniqueId:         function () { return null; },
        getQuestName_string: function () { return 'lost'; },
        isFinished:          function () { return false; }
    };
}

// opts.buildings: names placed on the home island (a rock always keeps the
// list non-empty), opts.quests: the pool entries, opts.home (default true).
function boot(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel', 'core'] });
    var gi = H.host.game.gi;
    var z = H.zone.zone();
    var made = [];
    var names = ['Rock'].concat(opts.buildings || []);
    names.forEach(function (n, i) {
        var b = H.zone.building({ name: n, grid: 10 + i, selectable: true });
        made.push(b);
        z.building(b);
    });
    gi.mCurrentPlayer = {};
    gi.mCurrentPlayerZone = z.zone;
    z.mountOnPlayer(gi.mCurrentPlayer);
    gi.mCurrentViewedZoneID = ZONE;
    var home = { on: opts.home !== false };
    gi.isOnHomzone = function () { return home.on; };
    var pool = { list: (opts.quests || []).slice() };
    H.host.game.quests = {
        GetQuestPool: function () {
            return { GetQuest_vector: function () { return pool.list; } };
        }
    };
    var sent = AC.wire(H);
    var selected = [];
    gi.SelectBuilding = function (b) { selected.push(b); };
    H.Steward.core.buildings.invalidate();
    return {
        H: H, S: H.Steward, T: H.Steward.core.tributes, gi: gi, home: home,
        pool: pool, made: made, buildings: z.zone.mStreetDataMap.mBuildingContainer,
        sent: sent, selected: selected
    };
}

function rowOf(rows, building) {
    for (var i = 0; i < rows.length; i++) {
        if (rows[i].building === building) return rows[i];
    }
    return null;
}

function run(b, def, onStep) {
    var result = null;
    b.S.core.actions.attempt(def, function (r) { result = r; });
    AC.drive(b.H, { onStep: onStep });
    return result;
}

// The def of the Balloon Market row, from a fresh building read.
function balloonDef(b) {
    b.S.core.buildings.invalidate();
    return b.T.click(rowOf(b.T.list(), 'BalloonMarket_mini'));
}

// ---- kinds and timer names -----------------------------------------------------

t.test('kinds lists the five tribute buildings in display order', function () {
    var b = boot();
    var ks = b.T.kinds();
    t.assert.strictEqual(ks.map(function (k) { return k.building; }).join(','),
        'GiftChristmasTree,BalloonMarket_mini,FlyingHouse,GiftGhostShip,SmokeHouse_Mini');
});

t.test('kinds keys the timer by building name except for the Ghost Ship and the Smokehouse', function () {
    var b = boot();
    var ks = b.T.kinds();
    t.assert.strictEqual(ks[0].timer, 'GiftChristmasTree');
    t.assert.strictEqual(ks[1].timer, 'BalloonMarket_mini');
    t.assert.strictEqual(ks[2].timer, 'FlyingHouse');
    t.assert.strictEqual(ks[3].building, 'GiftGhostShip');
    t.assert.strictEqual(ks[3].timer, 'GhostLantern');
    t.assert.strictEqual(ks[4].building, 'SmokeHouse_Mini');
    t.assert.strictEqual(ks[4].timer, 'Smokehouse_Mini');
});

t.test('timerNames gives the loop and the plain timer quest', function () {
    var b = boot();
    t.assert.strictEqual(b.T.timerNames({ building: 'GiftGhostShip', timer: 'GhostLantern' }).join(','),
        'BuiBonus_GhostLantern_Timer_Loop,BuiBonus_GhostLantern_Timer');
});

// ---- list ----------------------------------------------------------------------

t.test('list is null off the home island', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'], home: false });
    t.assert.strictEqual(b.T.list(), null);
});

t.test('list is null when the zone id is not a number', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    b.gi.mCurrentViewedZoneID = undefined;
    t.assert.strictEqual(b.T.list(), null);
});

t.test('list is null when the building list cannot be read', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    b.buildings.length = 0;
    b.S.core.buildings.invalidate();
    t.assert.strictEqual(b.T.list(), null);
});

t.test('list has one row per kind with grid, zone and placed', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var rows = b.T.list();
    t.assert.strictEqual(rows.length, 5);
    var r = rowOf(rows, 'BalloonMarket_mini');
    t.assert.strictEqual(r.name, 'BalloonMarket_mini');
    t.assert.strictEqual(r.timer, 'BalloonMarket_mini');
    t.assert.strictEqual(r.grid, 11);
    t.assert.strictEqual(r.zoneId, ZONE);
    t.assert.strictEqual(r.placed, true);
    var c = rowOf(rows, 'GiftChristmasTree');
    t.assert.strictEqual(c.placed, false);
    t.assert.strictEqual(c.grid, null);
});

t.test('list marks an unplaced kind absent and a placed one without a timer ready', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var rows = b.T.list();
    t.assert.strictEqual(rowOf(rows, 'GiftGhostShip').state, b.S.TributeState.Absent);
    t.assert.strictEqual(rowOf(rows, 'BalloonMarket_mini').state, b.S.TributeState.Ready);
});

t.test('list marks a kind cooling for the loop quest and for the plain timer quest', function () {
    var b = boot({
        buildings: ['BalloonMarket_mini', 'GiftGhostShip', 'FlyingHouse'],
        quests: [quest('BuiBonus_BalloonMarket_mini_Timer_Loop'), quest('BuiBonus_GhostLantern_Timer')]
    });
    var rows = b.T.list();
    t.assert.strictEqual(rowOf(rows, 'BalloonMarket_mini').state, b.S.TributeState.Cooling);
    t.assert.strictEqual(rowOf(rows, 'GiftGhostShip').state, b.S.TributeState.Cooling);
    t.assert.strictEqual(rowOf(rows, 'FlyingHouse').state, b.S.TributeState.Ready);
});

// Smokehouse Mini: the building is spelled SmokeHouse, its quests Smokehouse.
// The loop quest is the timer. The start and reward quests share the prefix but
// are not timers, so they must not read as Cooling.
t.test('list marks the Smokehouse Mini cooling for its timer loop quest', function () {
    var b = boot({
        buildings: ['SmokeHouse_Mini'],
        quests: [quest('BuiBonus_Smokehouse_Mini_Timer_Loop')]
    });
    t.assert.strictEqual(rowOf(b.T.list(), 'SmokeHouse_Mini').state, b.S.TributeState.Cooling);
});

t.test('list marks the Smokehouse Mini ready when only its start and reward quests exist', function () {
    var b = boot({
        buildings: ['SmokeHouse_Mini'],
        quests: [quest('BuiBonus_Smokehouse_MiniStart'), quest('BuiBonus_Smokehouse_Mini_FirstReward')]
    });
    t.assert.strictEqual(rowOf(b.T.list(), 'SmokeHouse_Mini').state, b.S.TributeState.Ready);
});

t.test('list marks a placed kind unknown when the quest pool is partial without a hit', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'], quests: [quest('Other'), lostQuest()] });
    var rows = b.T.list();
    t.assert.strictEqual(rowOf(rows, 'BalloonMarket_mini').state, b.S.TributeState.Unknown);
});

t.test('state is unknown when the quest pool cannot be read', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    b.H.host.game.quests = undefined;
    t.assert.strictEqual(b.T.state(b.T.kinds()[1]), b.S.TributeState.Unknown);
});

t.test('S.TributeState holds exactly the four prefixed row states', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var TS = b.S.TributeState;
    t.assert.strictEqual(JSON.stringify(Object.keys(TS).sort()), '["Absent","Cooling","Ready","Unknown"]');
    t.assert.strictEqual(TS.Absent, 'TributeAbsent');
    t.assert.strictEqual(TS.Ready, 'TributeReady');
    t.assert.strictEqual(TS.Cooling, 'TributeCooling');
    t.assert.strictEqual(TS.Unknown, 'TributeUnknown');
});

// ---- click ---------------------------------------------------------------------

t.test('click names the building, the grid and the tributes category', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    t.assert.strictEqual(d.label, 'take tribute BalloonMarket_mini at 11');
    t.assert.strictEqual(d.category, 'tributes');
    t.assert.strictEqual(d.timeoutMs, b.T.TIMEOUT_MS);
    t.assert.strictEqual(d.retries, 0);
});

t.test('click refuses while a timer quest exists', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    b.pool.list.push(quest('BuiBonus_BalloonMarket_mini_Timer'));
    var r = run(b, d);
    t.assert.strictEqual(r.status, b.S.ActionResult.Refused);
    t.assert.strictEqual(r.reason, 'cooling');
    t.assert.strictEqual(b.selected.length, 0);
});

t.test('click refuses while the quests cannot be read', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    b.H.host.game.quests = undefined;
    var r = run(b, d);
    t.assert.strictEqual(r.status, b.S.ActionResult.Refused);
    t.assert.strictEqual(r.reason, 'quests unreadable');
    t.assert.strictEqual(b.selected.length, 0);
});

t.test('click refuses off the home island', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    b.home.on = false;
    var r = run(b, d);
    t.assert.strictEqual(r.status, b.S.ActionResult.Refused);
    t.assert.strictEqual(r.reason, 'not home');
    t.assert.strictEqual(b.selected.length, 0);
});

t.test('click refuses a building that is gone', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    b.buildings.splice(b.buildings.indexOf(b.made[1]), 1);
    b.S.core.buildings.invalidate();
    var r = run(b, d);
    t.assert.strictEqual(r.status, b.S.ActionResult.Refused);
    t.assert.strictEqual(r.reason, 'gone');
});

t.test('click refuses when the zone changed', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    b.gi.mCurrentViewedZoneID = ZONE + 1;
    var r = run(b, d);
    t.assert.strictEqual(r.status, b.S.ActionResult.Refused);
    t.assert.strictEqual(r.reason, 'zone changed');
});

t.test('click selects the building and is verified once a timer quest appears', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var r = run(b, balloonDef(b), function () {
        if (b.selected.length > 0 && b.pool.list.length === 0) {
            b.pool.list.push(quest('BuiBonus_BalloonMarket_mini_Timer_Loop'));
        }
    });
    t.assert.strictEqual(r.status, b.S.ActionResult.Verified);
    t.assert.strictEqual(b.selected.length, 1);
    t.assert.strictEqual(b.selected[0], b.made[1]);
});

t.test('click is not verified while no timer quest appears', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var r = run(b, balloonDef(b));
    t.assert.strictEqual(r.status, b.S.ActionResult.Failed);
    t.assert.strictEqual(b.selected.length, 1);
});

t.test('click is not verified when the zone changes although a timer quest appears', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var r = run(b, balloonDef(b), function () {
        b.gi.mCurrentViewedZoneID = ZONE + 1;
        b.pool.list.push(quest('BuiBonus_BalloonMarket_mini_Timer_Loop'));
    });
    t.assert.strictEqual(r.status, b.S.ActionResult.Failed);
});

// The bridge can show isFinished as a function and then as undefined. Each
// quest read reads it once, so a quest that passes as a quest is never lost
// to a second read, and the tribute is not refused as "quests unreadable".
t.test('click is not refused as quests unreadable when isFinished vanishes after its first read', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    var q = quest('Other');
    specStubs.flipAfter(q, 'isFinished', 1);
    b.pool.list.push(q);
    var r = run(b, d);
    t.assert.notStrictEqual(r.reason, 'quests unreadable');
    t.assert.strictEqual(b.selected.length, 1);
});

t.test('click is not refused as quests unreadable when isFinished is gone from the start', function () {
    var b = boot({ buildings: ['BalloonMarket_mini'] });
    var d = balloonDef(b);
    var q = quest('Other');
    specStubs.flipAfter(q, 'isFinished', 0);
    b.pool.list.push(q);
    var r = run(b, d);
    t.assert.notStrictEqual(r.reason, 'quests unreadable');
    t.assert.strictEqual(b.selected.length, 1);
});
