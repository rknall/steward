'use strict';

// Host members of zone, events, mail, pickups and adventures are read once per
// use: the AIR bridge can show a member as a function and then as undefined on
// the next read, so a check and a call that each read the member can disagree.
// Each group checks (a) the good path reads the member exactly once, (b) a
// member gone from the first read gives the old fallback without a throw or a
// warning, and (c) a member that vanishes right after a good read still gives
// the good value.

var t = require('../runner');
var harness = require('../harness');
var specStubs = require('../stubs/specialists');

var assert = t.assert;

function boot() {
    var H = harness.boot({ sections: ['kernel', 'core'] });
    return { H: H, S: H.Steward, game: H.host.game };
}

function warnings(H) {
    return H.logs().filter(function (l) { return l.level === 'warn' || l.level === 'error'; });
}

// ---- GetPlayerId chain -------------------------------------------------------

t.test('playerId reads game.player.GetPlayerId once on the good path', function () {
    var s = boot();
    s.game.player = { GetPlayerId: function () { return 5; } };
    var flip = specStubs.flipAfter(s.game.player, 'GetPlayerId', 100);
    assert.strictEqual(s.S.core.zone.playerId(), 5);
    assert.strictEqual(flip.reads(), 1);
});

t.test('playerId falls back to the home player when GetPlayerId is gone', function () {
    var s = boot();
    s.game.player = { GetPlayerId: function () { return 5; } };
    specStubs.flipAfter(s.game.player, 'GetPlayerId', 0);
    s.game.gi.mHomePlayer = { GetPlayerId: function () { return 9; } };
    assert.strictEqual(s.S.core.zone.playerId(), 9);
    assert.strictEqual(warnings(s.H).length, 0);
});

t.test('playerId keeps the good value when GetPlayerId vanishes after the first read', function () {
    var s = boot();
    s.game.player = { GetPlayerId: function () { return 5; } };
    specStubs.flipAfter(s.game.player, 'GetPlayerId', 1);
    assert.strictEqual(s.S.core.zone.playerId(), 5);
});

// ---- visitZone ---------------------------------------------------------------

t.test('visit reads visitZone once on the good path', function () {
    var s = boot();
    var calls = [];
    s.game.gi.visitZone = function (id) { calls.push(id); };
    var flip = specStubs.flipAfter(s.game.gi, 'visitZone', 100);
    assert.strictEqual(s.S.core.zone.visit(9), true);
    assert.strictEqual(flip.reads(), 1);
    assert.deepStrictEqual(calls, [9]);
});

t.test('visit does not call or journal when visitZone is gone', function () {
    var s = boot();
    s.game.gi.visitZone = function () {};
    specStubs.flipAfter(s.game.gi, 'visitZone', 0);
    assert.strictEqual(s.S.core.zone.visit(9), false);
    assert.strictEqual(s.S.core.packets.journalEntries().length, 0);
});

t.test('visit still goes when visitZone vanishes after the first read', function () {
    var s = boot();
    var calls = 0;
    s.game.gi.visitZone = function () { calls++; };
    specStubs.flipAfter(s.game.gi, 'visitZone', 1);
    assert.strictEqual(s.S.core.zone.visit(9), true);
    assert.strictEqual(calls, 1);
});

// ---- IsVisible / IsOpen chain ------------------------------------------------

function mailWindow(w) {
    var s = boot();
    s.H.host.globalFlash.gui = s.H.host.globalFlash.gui || {};
    s.H.host.globalFlash.gui.mMailWindow = w;
    return s;
}

t.test('windowOpen reads IsVisible once on the good path', function () {
    var w = { IsVisible: function () { return true; }, IsOpen: function () { return false; } };
    var flip = specStubs.flipAfter(w, 'IsVisible', 100);
    var s = mailWindow(w);
    assert.strictEqual(s.S.core.mail.windowOpen().value, true);
    assert.strictEqual(flip.reads(), 1);
});

t.test('windowOpen uses IsOpen when IsVisible is gone', function () {
    var w = { IsVisible: function () { return false; }, IsOpen: function () { return true; } };
    specStubs.flipAfter(w, 'IsVisible', 0);
    var s = mailWindow(w);
    assert.strictEqual(s.S.core.mail.windowOpen().value, true);
    assert.strictEqual(warnings(s.H).length, 0);
});

t.test('windowOpen keeps the IsVisible answer when it vanishes after the first read', function () {
    var w = { IsVisible: function () { return true; } };
    specStubs.flipAfter(w, 'IsVisible', 1);
    var s = mailWindow(w);
    assert.strictEqual(s.S.core.mail.windowOpen().value, true);
});

// ---- GetPlayerLevel (events) -------------------------------------------------

t.test('levelMultiplier reads GetPlayerLevel once and falls back to level 0 when gone', function () {
    var s = boot();
    var ev = s.S.core.events.data.events;
    var code = null;
    Object.keys(ev).forEach(function (k) {
        if (code === null && typeof ev[k].lowLevelMultiplier === 'number') code = k;
    });
    if (code === null) return;
    s.game.gi.mHomePlayer = { GetPlayerLevel: function () { return 1000; } };
    var flip = specStubs.flipAfter(s.game.gi.mHomePlayer, 'GetPlayerLevel', 100);
    assert.strictEqual(s.S.core.events.levelMultiplier(code), 1);
    assert.strictEqual(flip.reads(), 1);
    s.game.gi.mHomePlayer = { GetPlayerLevel: function () { return 1000; } };
    specStubs.flipAfter(s.game.gi.mHomePlayer, 'GetPlayerLevel', 0);
    assert.strictEqual(s.S.core.events.levelMultiplier(code), ev[code].lowLevelMultiplier);
    assert.strictEqual(warnings(s.H).length, 0);
});

t.test('levelMultiplier treats a throwing mHomePlayer read as level 0, the low-level case', function () {
    var s = boot();
    var ev = s.S.core.events.data.events.Anniversary;
    Object.defineProperty(s.game.gi, 'mHomePlayer', {
        configurable: true,
        get: function () { throw new Error('bridge read failed'); }
    });
    assert.strictEqual(s.S.core.events.levelMultiplier('Anniversary'), ev.lowLevelMultiplier);
});

// ---- removeAdventure ---------------------------------------------------------

function closeDef(mgr) {
    var s = boot();
    var prev = s.game.def;
    s.game.def = function (name) {
        if (name === 'com.bluebyte.tso.adventure.logic::AdventureManager') {
            return { getInstance: function () { return mgr; } };
        }
        return prev(name);
    };
    return { s: s, def: s.S.core.adventures.close('AdvA') };
}

function manager(removed) {
    return {
        getAdventures: function () { return [{ adventureName: 'AdvA', zoneID: 11 }]; },
        isMyAdventure: function () { return true; },
        removeAdventure: function (id) { removed.push(id); }
    };
}

t.test('close send reads removeAdventure once and calls it', function () {
    var removed = [];
    var mgr = manager(removed);
    var c = closeDef(mgr);
    var flip = specStubs.flipAfter(mgr, 'removeAdventure', 100);
    assert.strictEqual(c.def.send({ zoneId: 11 }), true);
    assert.strictEqual(flip.reads(), 1);
    assert.deepStrictEqual(removed, [11]);
});

t.test('close send does not send when removeAdventure is gone', function () {
    var removed = [];
    var mgr = manager(removed);
    var c = closeDef(mgr);
    specStubs.flipAfter(mgr, 'removeAdventure', 0);
    assert.strictEqual(c.def.send({ zoneId: 11 }), false);
    assert.deepStrictEqual(removed, []);
    assert.strictEqual(warnings(c.s.H).length, 0);
});

t.test('close send still removes when removeAdventure vanishes after the first read', function () {
    var removed = [];
    var mgr = manager(removed);
    var c = closeDef(mgr);
    specStubs.flipAfter(mgr, 'removeAdventure', 1);
    assert.strictEqual(c.def.send({ zoneId: 11 }), true);
    assert.deepStrictEqual(removed, [11]);
});
