'use strict';

var t = require('../runner');
var harness = require('../harness');
var A = require('../stubs/army');
var AC = require('../stubs/actions');

var assert = t.assert;

function plain(v) { return JSON.parse(JSON.stringify(v)); }

// ADN labels differ from the name by default; names listed in `unlabelled`
// come back unchanged like an unknown key (a label may equal its name).
function loca(unlabelled) {
    return function (cat, key) {
        if (unlabelled && unlabelled.indexOf(key) !== -1) return key;
        if (cat === 'ADN') return 'Label ' + key;
        if (cat === 'LAB') return 'Camp ' + key.replace('Campaign_', '');
        return key;
    };
}

function setup(o, unlabelled) {
    var H = harness.boot();
    H.host.loca.GetText = loca(unlabelled);
    A.install(H, o || {});
    return { H: H, S: H.Steward, adv: H.Steward.core.adventures };
}

function def(extra) {
    var d = { name: 'Adv', label: 'Label Adv', type: 'Attack', campaign: 'None', difficulty: 1, requiresEvent: false };
    for (var k in (extra || {})) d[k] = extra[k];
    return d;
}

function defs() {
    return [
        A.adventureDef({ name: 'AdvB', difficulty: 2 }),
        A.adventureDef({ name: 'AdvA', difficulty: 2 })
    ];
}

// ---- definitions ---------------------------------------------------------------

t.test('definitions: read through valueSet() returning an array', function () {
    var s = setup({ adventureDefs: defs(), adventureForm: 'array' });
    var list = s.adv.definitions();
    assert.deepStrictEqual(plain(list.map(function (d) { return d.name; })), ['AdvB', 'AdvA']);
    assert.strictEqual(list[0].label, 'Label AdvB');
    assert.strictEqual(list[0].type, 'Attack');
    assert.strictEqual(list[0].difficulty, 2);
});

t.test('definitions: read through valueSet() returning a keyed object', function () {
    var s = setup({ adventureDefs: defs(), adventureForm: 'object' });
    assert.deepStrictEqual(plain(s.adv.definitions().map(function (d) { return d.name; })).sort(), ['AdvA', 'AdvB']);
});

t.test('definitions: read by enumerating a map without valueSet()', function () {
    var s = setup({ adventureDefs: defs(), adventureForm: 'plain' });
    assert.deepStrictEqual(plain(s.adv.definitions().map(function (d) { return d.name; })).sort(), ['AdvA', 'AdvB']);
});

t.test('definitions: a failing map gives an empty list', function () {
    var s = setup();
    s.H.host.game.def = function () {
        var o = {};
        Object.defineProperty(o, 'map_AdventureName_AdventureDefinition', {
            get: function () { throw new Error('boom'); }
        });
        return o;
    };
    assert.deepStrictEqual(plain(s.adv.definitions()), []);
});

t.test('definitions: a missing definition class gives an empty list', function () {
    var s = setup();
    assert.deepStrictEqual(plain(s.adv.definitions()), []);
});

// ---- isSelectable ----------------------------------------------------------------

t.test('isSelectable: a plain attack adventure with a label is offered', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def()), true);
});

t.test('isSelectable: event-gated adventures are hidden', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def({ requiresEvent: true })), false);
});

t.test('isSelectable: expedition adventures are hidden', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def({ name: 'SomeExpeditionX' })), false);
});

t.test('isSelectable: an adventure without a real label is hidden', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def({ label: '' })), false);
    assert.strictEqual(s.adv.isSelectable(def({ label: 'x undefined y' })), false);
});

t.test('isSelectable: a label equal to the name is offered', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def({ name: 'Traitors', label: 'Traitors' })), true);
});

t.test('isSelectable: a def without a string name is hidden and does not throw', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def({ name: undefined })), false);
    assert.strictEqual(s.adv.isSelectable(def({ name: null })), false);
    assert.strictEqual(s.adv.isSelectable(def({ name: 5 })), false);
});

t.test('definitions: an entry without a name is skipped with one warning', function () {
    var s = setup({ adventureDefs: [A.adventureDef({ name: 'AdvA' })] });
    var good = s.H.host.game.def('AdventureSystem::cAdventureDefinition').map_AdventureName_AdventureDefinition.valueSet()[0];
    var prev = s.H.host.game.def;
    s.H.host.game.def = function (n) {
        if (n === 'AdventureSystem::cAdventureDefinition') {
            return { map_AdventureName_AdventureDefinition: { valueSet: function () { return [{ mName_string: undefined }, good]; } } };
        }
        return prev(n);
    };
    assert.deepStrictEqual(plain(s.adv.definitions().map(function (d) { return d.name; })), ['AdvA']);
    var warns = s.H.logs().filter(function (l) { return l.level === 'warn'; });
    assert.strictEqual(warns.length, 1);
});

t.test('isSelectable: Scenario and Coop without a campaign are hidden', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def({ type: 'Scenario' })), false);
    assert.strictEqual(s.adv.isSelectable(def({ type: 'Coop' })), false);
    assert.strictEqual(s.adv.isSelectable(def({ type: 'Scenario', campaign: 'None' })), false);
});

t.test('isSelectable: a Scenario-type definition inside a campaign is kept', function () {
    var s = setup();
    assert.strictEqual(s.adv.isSelectable(def({ type: 'Scenario', campaign: 'Foo' })), true);
});

// ---- selectable ------------------------------------------------------------------

t.test('selectable: one list sorted by label, ties by name', function () {
    var s = setup();
    var list = [
        def({ name: 'N3', label: 'B' }),
        def({ name: 'N2', label: 'a x' }),
        def({ name: 'N1', label: 'a x' }),
        def({ name: 'N4', label: 'C' })
    ];
    var out = plain(s.adv.selectable(list));
    assert.deepStrictEqual(out.map(function (d) { return d.name; }), ['N1', 'N2', 'N3', 'N4']);
});

t.test('selectable: unselectable definitions are left out', function () {
    var s = setup();
    var list = [
        def({ name: 'S1', label: 'L S1', type: 'Scenario' }),
        def({ name: 'C1', label: 'L C1', type: 'Coop' }),
        def({ name: 'E1', label: 'L E1', requiresEvent: true })
    ];
    assert.deepStrictEqual(plain(s.adv.selectable(list)), []);
});

t.test('label: resolves through the ADN locale category', function () {
    var s = setup();
    assert.strictEqual(s.adv.label('AdvA'), 'Label AdvA');
});

// ---- ownOpen ---------------------------------------------------------------------

function withManager(s, mgr) {
    var prev = s.H.host.game.def;
    s.H.host.game.def = function (name) {
        if (name === 'com.bluebyte.tso.adventure.logic::AdventureManager') {
            return mgr ? { getInstance: function () { return mgr; } } : null;
        }
        return prev(name);
    };
}

t.test('ownOpen lists only own adventures', function () {
    var s = setup();
    var advs = [
        { adventureName: 'AdvA', zoneID: 11, mine: true },
        { adventureName: 'AdvB', zoneID: 12, mine: false },
        { adventureName: 'AdvC', zoneID: 13, mine: true }
    ];
    withManager(s, {
        getAdventures: function () { return advs; },
        isMyAdventure: function (adv) { return adv.mine; }
    });
    assert.deepStrictEqual(plain(s.adv.ownOpen()), ['AdvA', 'AdvC']);
});

t.test('ownOpen is empty when the manager is missing', function () {
    var s = setup();
    withManager(s, null);
    assert.deepStrictEqual(plain(s.adv.ownOpen()), []);
});

t.test('own lists names with zone ids', function () {
    var s = setup();
    var advs = [
        { adventureName: 'AdvA', zoneID: 11, mine: true },
        { adventureName: 'AdvB', zoneID: 12, mine: false },
        { adventureName: 'AdvC', zoneID: 13, mine: true }
    ];
    withManager(s, {
        getAdventures: function () { return advs; },
        isMyAdventure: function (adv) { return adv.mine; }
    });
    assert.deepStrictEqual(plain(s.adv.own()), [{ name: 'AdvA', zoneId: 11 }, { name: 'AdvC', zoneId: 13 }]);
    assert.strictEqual(s.adv.zoneIdOf('AdvC'), 13);
    assert.strictEqual(s.adv.zoneIdOf('AdvB'), null);
});

t.test('own returns null when the manager cannot be read', function () {
    var s = setup();
    withManager(s, null);
    assert.strictEqual(s.adv.own(), null);
    withManager(s, { getAdventures: function () { throw new Error('boom'); } });
    assert.strictEqual(s.adv.own(), null);
    assert.strictEqual(s.adv.zoneIdOf('AdvA'), null);
    withManager(s, { getAdventures: function () { return []; }, isMyAdventure: function () { return true; } });
    assert.deepStrictEqual(plain(s.adv.own()), []);
});

t.test('ownOpen unchanged (empty on a failed read)', function () {
    var s = setup();
    withManager(s, { getAdventures: function () { throw new Error('boom'); } });
    assert.deepStrictEqual(plain(s.adv.ownOpen()), []);
});

// ---- close -----------------------------------------------------------------------

function closable(s) {
    var st = { advs: [{ adventureName: 'AdvA', zoneID: 11 }, { adventureName: 'AdvB', zoneID: 12 }], removed: [], broken: false };
    withManager(s, {
        getAdventures: function () { if (st.broken) throw new Error('boom'); return st.advs; },
        isMyAdventure: function () { return true; },
        removeAdventure: function (id) {
            st.removed.push(id);
            st.advs = st.advs.filter(function (a) { return a.zoneID !== id; });
        }
    });
    return st;
}

function run(s, def, onStep) {
    var res = null;
    s.S.core.actions.attempt(def, function (r) { res = r; });
    AC.drive(s.H, { onStep: onStep });
    return res;
}

t.test('close sends removeAdventure with the zone id and verifies when gone', function () {
    var s = setup();
    var st = closable(s);
    var res = run(s, s.adv.close('AdvA'));
    assert.strictEqual(res.status, s.S.ActionResult.Verified);
    assert.strictEqual(res.sends, 1);
    assert.deepStrictEqual(st.removed, [11]);
});

t.test('close refuses an adventure that is not open', function () {
    var s = setup();
    var st = closable(s);
    var res = run(s, s.adv.close('Nope'));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    assert.strictEqual(res.reason, 'adventure not open');
    assert.strictEqual(st.removed.length, 0);
});

t.test('close does not verify while the manager cannot be read', function () {
    var s = setup();
    var st = closable(s);
    var res = run(s, s.adv.close('AdvA'), function (n) { if (n === 1) st.broken = true; });
    assert.strictEqual(res.status, s.S.ActionResult.Failed);
});

t.test('close refuses when the zone id is unreadable and never verifies', function () {
    var s = setup();
    var st = closable(s);
    st.advs = [{ adventureName: 'AdvA' }];
    var res = run(s, s.adv.close('AdvA'));
    assert.strictEqual(res.status, s.S.ActionResult.Refused);
    // An entry without a zone id is lost, so the whole list is unreadable.
    assert.strictEqual(res.reason, 'adventures unreadable');
    assert.strictEqual(st.removed.length, 0);
});

t.test('close check is false without a numeric baseline zone id', function () {
    var s = setup();
    closable(s);
    var def = s.adv.close('AdvA');
    assert.strictEqual(def.check({ zoneId: null }), false);
    assert.strictEqual(def.check(null), false);
});

// ---- manager ---------------------------------------------------------------------

t.test('manager returns the host instance', function () {
    var s = setup();
    var mgr = { getAdventures: function () { return []; } };
    withManager(s, mgr);
    assert.strictEqual(s.adv.manager(), mgr);
});

t.test('manager is null when the class is missing', function () {
    var s = setup();
    withManager(s, null);
    assert.strictEqual(s.adv.manager(), null);
    assert.strictEqual(s.H.logs().length, 0);
});

// ---- own: a read that failed is null, never a shorter list ---------------------

t.test('own is null when an entry throws, so a bad read never hides an adventure', function () {
    var s = setup();
    var advs = [
        { adventureName: 'AdvA', zoneID: 11 },
        { adventureName: 'AdvB', zoneID: 12 }
    ];
    withManager(s, {
        getAdventures: function () { return advs; },
        isMyAdventure: function (adv) {
            if (adv.adventureName === 'AdvA') throw new Error('entry');
            return true;
        }
    });
    assert.strictEqual(s.adv.own(), null);
    assert.deepStrictEqual(plain(s.adv.ownOpen()), []);
    assert.strictEqual(s.adv.zoneIdOf('AdvB'), null);
});

t.test('own is null when the read has no length', function () {
    var s = setup();
    withManager(s, { getAdventures: function () { return {}; }, isMyAdventure: function () { return true; } });
    assert.strictEqual(s.adv.own(), null);
    assert.deepStrictEqual(plain(s.adv.ownOpen()), []);
    assert.strictEqual(s.adv.zoneIdOf('AdvA'), null);
    withManager(s, { getAdventures: function () { return null; }, isMyAdventure: function () { return true; } });
    assert.strictEqual(s.adv.own(), null);
});

t.test('own is an empty list for an empty vector', function () {
    var s = setup();
    withManager(s, { getAdventures: function () { return []; }, isMyAdventure: function () { return true; } });
    assert.deepStrictEqual(plain(s.adv.own()), []);
    assert.deepStrictEqual(plain(s.adv.ownOpen()), []);
});

// ---- ownRead: a lost entry makes the read partial ------------------------------

t.test('a non-string name makes own null and ownRead partial', function () {
    var s = setup();
    var advs = [
        { adventureName: 'AdvA', zoneID: 11 },
        { adventureName: undefined, zoneID: 12 },
        { adventureName: 'AdvC', zoneID: 13 }
    ];
    withManager(s, {
        getAdventures: function () { return advs; },
        isMyAdventure: function () { return true; }
    });
    var r = s.adv.ownRead();
    assert.strictEqual(r.state, 'partial');
    assert.strictEqual(r.lost, 1);
    assert.deepStrictEqual(plain(r.value), [{ name: 'AdvA', zoneId: 11 }, { name: 'AdvC', zoneId: 13 }]);
    assert.strictEqual(s.adv.own(), null);
    assert.deepStrictEqual(plain(s.adv.ownOpen()), []);
});

t.test('a non-numeric zone id makes ownRead partial and never names undefined', function () {
    var s = setup();
    withManager(s, {
        getAdventures: function () { return [{ adventureName: 'AdvA', zoneID: '11' }, { adventureName: '', zoneID: 12 }]; },
        isMyAdventure: function () { return true; }
    });
    var r = s.adv.ownRead();
    assert.strictEqual(r.state, 'partial');
    assert.strictEqual(r.lost, 2);
    assert.deepStrictEqual(plain(r.value), []);
});

t.test('ownRead is ok for a complete list and unreadable without a manager', function () {
    var s = setup();
    withManager(s, {
        getAdventures: function () { return [{ adventureName: 'AdvA', zoneID: 11 }]; },
        isMyAdventure: function () { return true; }
    });
    assert.strictEqual(s.adv.ownRead().state, 'ok');
    withManager(s, null);
    assert.strictEqual(s.adv.ownRead().state, 'unreadable');
    withManager(s, { getAdventures: function () { throw new Error('boom'); } });
    assert.strictEqual(s.adv.ownRead().state, 'unreadable');
});

t.test('a throwing manager is unreadable and not memoized in a pass', function () {
    var s = setup();
    var calls = 0;
    withManager(s, {
        getAdventures: function () {
            calls++;
            if (calls === 1) throw new Error('boom');
            return [{ adventureName: 'AdvA', zoneID: 11 }];
        },
        isMyAdventure: function () { return true; }
    });
    s.S.kernel.hostRead.pass(function () {
        var first = s.adv.ownRead();
        assert.strictEqual(first.state, 'unreadable');
        assert.strictEqual(first.why.indexOf('threw: '), 0);
        assert.strictEqual(s.adv.ownRead().state, 'ok');
    });
});

t.test('own is [] for an empty manager list', function () {
    var s = setup();
    withManager(s, { getAdventures: function () { return []; }, isMyAdventure: function () { return true; } });
    var r = s.adv.ownRead();
    assert.strictEqual(r.state, 'ok');
    assert.deepStrictEqual(plain(s.adv.own()), []);
});

t.test('close check is false on a partial list', function () {
    var s = setup();
    var st = closable(s);
    var def = s.adv.close('AdvA');
    // AdvA is gone, but one entry was lost: its absence proves nothing.
    st.advs = [{ adventureName: 'AdvB', zoneID: 12 }, { adventureName: null, zoneID: 13 }];
    assert.strictEqual(def.check({ zoneId: 11 }), false);
    st.advs = [{ adventureName: 'AdvB', zoneID: 12 }];
    assert.strictEqual(def.check({ zoneId: 11 }), true);
});

t.test('close check reads live inside a read pass', function () {
    var s = setup();
    var st = closable(s);
    var def = s.adv.close('AdvA');
    s.S.kernel.hostRead.pass(function () {
        assert.strictEqual(s.adv.own().length, 2);
        st.advs = [{ adventureName: 'AdvB', zoneID: 12 }];
        // The pass memo still holds the old list; check must not use it.
        assert.strictEqual(s.adv.own().length, 2);
        assert.strictEqual(def.check({ zoneId: 11 }), true);
    });
});

// ---- folders --------------------------------------------------------------------

t.test('isVenture matches every Ventures folder spelling and nothing else', function () {
    var a = setup().adv;
    assert.strictEqual(a.VENTURES_FOLDER, 'Ventures');
    ['Venture', 'Ventures', 'venture'].forEach(function (ty) {
        assert.strictEqual(a.isVenture(def({ type: ty })), true, ty);
    });
    assert.strictEqual(a.isVenture(def({ type: 'Mission' })), false);
    assert.strictEqual(a.isVenture(def({ type: '' })), false);
    assert.strictEqual(a.isVenture(null), false);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Venture' }), false)), ['Ventures']);
});

t.test('folderPath puts a typed adventure in its folder and a campaign in a sub-folder', function () {
    var s = setup();
    var a = s.adv;
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Mission' }), false)), ['Missions']);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Mission', campaign: 'ArabianNights' }), false)),
        ['Missions', a.campaignLabel('ArabianNights')]);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'MiniMission' }), false)), ['Mini-missions']);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Coop' }), false)), ['Co-op missions']);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Venture' }), false)), ['Ventures']);
});

t.test('folderPath reads the host type in any spelling, so Mini Missions sit next to Missions (#65)', function () {
    var s = setup();
    var a = s.adv;
    ['MiniMission', 'MiniMissions', 'Mini_Mission', 'Mini-missions', 'minimission', 'Mini Missions']
        .forEach(function (ty) {
            assert.deepStrictEqual(plain(a.folderPath(def({ type: ty }), false)), ['Mini-missions'], ty);
        });
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Missions' }), false)), ['Missions']);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'CoopMission' }), false)), ['Co-op missions']);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Ventures' }), false)), ['Ventures']);
    var order = plain(a.folderOrder());
    assert.strictEqual(order.indexOf('Mini-missions'), order.indexOf('Missions') + 1);
});

t.test('folderPath sends event adventures to Events and unknown types to Other under the raw value', function () {
    var s = setup();
    var a = s.adv;
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Mission', requiresEvent: true }), false)), ['Events']);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Weird' }), false)), ['Other', 'Weird']);
    assert.deepStrictEqual(plain(a.folderPath(def({ type: '' }), false)), ['Other', '(no type)']);
    assert.deepStrictEqual(plain(a.folderPath(null, false)), ['Other']);
});

t.test('folderPath for a scenario is the Scenarios folder with an optional campaign', function () {
    var s = setup();
    var a = s.adv;
    assert.deepStrictEqual(plain(a.folderPath(def({ type: 'Mission' }), true)), ['Scenarios']);
    assert.deepStrictEqual(plain(a.folderPath(def({ campaign: 'ArabianNights' }), true)),
        ['Scenarios', a.campaignLabel('ArabianNights')]);
    assert.deepStrictEqual(plain(a.folderPath(null, true)), ['Scenarios']);
});

t.test('campaignLabel uses the host label and falls back to the split raw value', function () {
    var s = setup();
    assert.strictEqual(s.adv.campaignLabel('ArabianNights'), 'Camp ArabianNights');
    var u = setup({}, ['Campaign_ArabianNights', 'Campaign_1001Nights']);
    assert.strictEqual(u.adv.campaignLabel('ArabianNights'), 'Arabian Nights');
    assert.strictEqual(u.adv.campaignLabel('1001Nights'), '1001 Nights');
});

t.test('folderOrder lists the type folders, then Events, Other and Scenarios', function () {
    var s = setup();
    assert.deepStrictEqual(plain(s.adv.folderOrder()),
        ['Missions', 'Mini-missions', 'Co-op missions', 'Ventures', 'Events', 'Other', 'Scenarios']);
});

t.test('definitions(true) is silent on a throwing or nameless host map', function () {
    var s = setup({ adventureDefs: [{ mName_string: '' }] });
    s.H.clearLogs();
    assert.deepStrictEqual(plain(s.adv.definitions(true)), []);
    var prev = s.H.host.game.def;
    s.H.host.game.def = function () { throw new Error('boom'); };
    assert.deepStrictEqual(plain(s.adv.definitions(true)), []);
    s.H.host.game.def = prev;
    var warns = s.H.logs().filter(function (l) { return l.level === 'warn'; });
    assert.strictEqual(warns.length, 0);
});

// ---- which adventures a quest step counts -----------------------------------------

function rule(extra) {
    var r = { names: [], types: [], modes: [], level: 0 };
    for (var k in (extra || {})) r[k] = extra[k];
    return r;
}

// A described definition as definition() gives it.
function full(extra) {
    var d = def({ type: 'Mission', theme: '', mode: 0, difficulty: 9 });
    for (var k in (extra || {})) d[k] = extra[k];
    return d;
}

function countsTable(rows) {
    var a = setup().adv;
    rows.forEach(function (row, i) {
        assert.strictEqual(a.counts(row[0], row[1]), row[2], 'row ' + i);
    });
}

t.test('definitions carry mode and theme, and unreadable numbers are null', function () {
    var bad = A.adventureDef({ name: 'Bad' });
    bad.GetDifficulty = function () { throw new Error('boom'); };
    bad.GetMode = function () { return NaN; };
    var s = setup({ adventureDefs: [A.adventureDef({ name: 'Good', difficulty: 6, mode: 2, theme: 'Fairytale' }), bad] });
    var list = plain(s.adv.definitions());
    assert.deepStrictEqual([list[0].difficulty, list[0].mode, list[0].theme], [6, 2, 'Fairytale']);
    assert.deepStrictEqual([list[1].difficulty, list[1].mode, list[1].theme], [null, null, '']);
});

t.test('definition: one described definition by name, null for a miss', function () {
    var s = setup({ adventureDefs: defs() });
    assert.deepStrictEqual(plain(s.adv.definition('AdvA')), plain(s.adv.byName(s.adv.definitions()).AdvA));
    assert.strictEqual(s.adv.definition('Nope'), null);
});

t.test('definition: null without the class, without the lookup and when it throws', function () {
    var s = setup();
    assert.strictEqual(s.adv.definition('AdvA'), null);
    s.H.host.game.def = function () { return {}; };
    assert.strictEqual(s.adv.definition('AdvA'), null);
    s.H.host.game.def = function () {
        return { FindAdventureDefinition: function () { throw new Error('boom'); } };
    };
    assert.strictEqual(s.adv.definition('AdvA'), null);
});

t.test('counts: names, parts and any', function () {
    countsTable([
        [rule({ names: ['Adv'] }), full(), true],
        [rule({ names: ['Other', 'Adv'] }), full(), true],
        [rule({ names: ['Other'] }), full(), false],
        [rule({ names: ['Ad'] }), full(), false],
        [rule({ names: ['%Ad'] }), full(), true],
        [rule({ names: ['%Zz'] }), full(), false],
        [rule(), full(), true]
    ]);
});

t.test('counts: types match type, theme or campaign, joined with names by or', function () {
    var types = rule({ types: ['X'] });
    countsTable([
        [types, full({ type: 'X' }), true],
        [types, full({ theme: 'X' }), true],
        [types, full({ campaign: 'X' }), true],
        [types, full(), false],
        [rule({ types: ['%iss'] }), full(), true],
        [rule({ names: ['Adv'], types: ['X'] }), full(), true],
        [rule({ names: ['Other'], types: ['Mission'] }), full(), true],
        [rule({ names: ['Other'], types: ['X'] }), full(), false],
        // An empty entry must not match a theme that could not be read.
        [rule({ types: ['X', ''] }), full(), false],
        [rule({ types: ['%'] }), full({ type: 'Mission' }), true]
    ]);
});

t.test('counts: every mode word stands for its number, unknown words match nothing', function () {
    ['classic', 'expedition', 'pve', 'pvp', 'buff', 'mixed'].forEach(function (word, i) {
        countsTable([
            [rule({ modes: [word] }), full({ mode: i }), true],
            [rule({ modes: [word] }), full({ mode: (i + 1) % 6 }), false]
        ]);
    });
    countsTable([
        [rule({ modes: ['foo', 'pve'] }), full({ mode: 2 }), true],
        [rule({ modes: ['foo'] }), full(), false],
        [rule({ modes: ['foo'] }), full({ mode: 6 }), false],
        [rule({ modes: ['pve'] }), full({ mode: null }), null],
        [rule(), full({ mode: null }), true]
    ]);
});

t.test('counts: the level gate compares with the difficulty', function () {
    var nine = rule({ level: 9 });
    countsTable([
        [nine, full({ difficulty: 8 }), false],
        [nine, full({ difficulty: 9 }), true],
        [nine, full({ difficulty: 12 }), true],
        [nine, full({ difficulty: null }), null],
        [rule(), full({ difficulty: null }), true]
    ]);
});

t.test('counts: a colony never counts, and one sure failure wins over an unread field', function () {
    countsTable([
        [rule(), full({ type: 'Expedition' }), false],
        [rule({ names: ['Adv'] }), full({ type: 'Expedition' }), false],
        [rule({ names: ['Other'], level: 9 }), full({ difficulty: null }), false],
        [rule({ modes: ['pve'], level: 9 }), full({ mode: null, difficulty: 8 }), false],
        [rule({ modes: ['pve'], level: 9 }), full({ mode: 0, difficulty: null }), false]
    ]);
});

t.test('counts: null without a rule, a definition or a readable type', function () {
    countsTable([
        [null, full(), null],
        [rule(), null, null],
        [rule(), full({ type: '' }), null],
        [rule({ names: ['Adv'] }), full({ type: null }), null]
    ]);
    var broken = A.adventureDef({ name: 'AdvV' });
    broken.GetType_string = function () { throw new Error('boom'); };
    var s = setup({ adventureDefs: [broken] });
    assert.strictEqual(s.adv.counts(rule(), s.adv.definition('AdvV')), null);
});

t.test('isSpecial: scenarios and ventures only', function () {
    var a = setup().adv;
    assert.strictEqual(a.isSpecial(full({ type: 'Scenario' })), true);
    assert.strictEqual(a.isSpecial(full({ type: 'Venture' })), true);
    ['Mission', 'Mini', 'Coop', ''].forEach(function (type) {
        assert.strictEqual(a.isSpecial(full({ type: type })), false, type);
    });
    assert.strictEqual(a.isSpecial(null), false);
});

t.test('asksFor: only the full name or the own type is an explicit request', function () {
    var a = setup().adv;
    ['Scenario', 'Venture', 'Mission'].forEach(function (type) {
        var d = full({ type: type, theme: 'Th', campaign: 'Ca' });
        assert.strictEqual(a.asksFor(rule({ names: ['Adv'] }), d), true, type);
        assert.strictEqual(a.asksFor(rule({ types: [type] }), d), true, type);
        assert.strictEqual(a.asksFor(rule({ names: ['%Ad'], types: ['%' + type, 'Th', 'Ca'], modes: ['classic'] }), d), false, type);
        assert.strictEqual(a.asksFor(rule(), d), false, type);
    });
    assert.strictEqual(a.asksFor(rule({ types: [''] }), full({ type: '' })), false);
    assert.strictEqual(a.asksFor(null, full()), false);
    assert.strictEqual(a.asksFor(rule(), null), false);
});

t.test('the client type Mini lands in Mini-missions, and typeText names one of a type', function () {
    var s = setup();
    var a = s.adv;
    assert.deepStrictEqual(plain(a.folderPath(def({ name: 'MiadArcticExplosion', type: 'Mini' }), false)), ['Mini-missions']);
    assert.deepStrictEqual(['Mission', 'Mini', 'Coop', 'Venture'].map(function (v) { return a.typeText(v); }),
        ['mission', 'mini mission', 'co-op mission', 'venture']);
    assert.strictEqual(a.typeText('Fairytale'), a.campaignLabel('Fairytale'));
});
