'use strict';

// The geologists module with an imported client template: ignore-max, the
// wait of a template geologist, the count against auto's wanted slots, the
// bypass of kind lists and the by-name override.

var t = require('../runner');
var harness = require('../harness');

var NAMES = ['Stone', 'BronzeOre', 'Marble', 'IronOre', 'GoldOre',
             'Coal', 'Granite', 'TitaniumOre', 'Salpeter'];

// Kind 76 is a geologist kind of its own (base type 2).
function boot() {
    var H = harness.boot();
    var cls = H.specs.kindClass({ 76: 'Gingerbread Geologist' });
    H.host.game.def = function (n) { return n === 'Specialists::cSpecialist' ? cls : null; };
    return H;
}

// rows: { Name: { enabled, max, kinds } }; every other row is off.
// entries: { uid: depositName }. extra: ignoreMax, overrides, mode.
// onMap: { Name: count }. Returns 'uid>Deposit:Source' strings, sorted.
function planWith(H, geos, rows, entries, extra, onMap) {
    var z = H.zone.zone();
    var deposits = {};
    for (var i = 0; i < NAMES.length; i++) {
        deposits[NAMES[i]] = rows[NAMES[i]] || { enabled: false, max: 0 };
        var list = [];
        var n = (onMap && onMap[NAMES[i]]) || 0;
        for (var j = 0; j < n; j++) list.push(H.zone.deposit({ name: NAMES[i], grid: 10 + j }));
        z.deposits(NAMES[i], list);
    }
    z.specialists(geos).mountOnPlayer((H.host.game.gi.mCurrentPlayer = {}));
    H.host.game.gi.mCurrentPlayerZone = z.zone;

    var map = {};
    for (var uid in entries) {
        if (Object.prototype.hasOwnProperty.call(entries, uid)) {
            map[uid] = { key: uid, deposit: entries[uid], name: uid };
        }
    }
    var s = extra || {};
    s.enabled = true;
    s.dispatchDelay = 0;
    s.deposits = deposits;
    if (!s.mode) s.mode = H.Steward.SpecialistMode.Template;
    s.template = { file: 'geologists.json', entries: map };
    H.settings.write('geologists', s);

    H.module('geologists').plan({ zone: { isHome: true } });
    var S = H.Steward.TaskSource;
    return H.queued().map(function (q) {
        var src = q.params[3] === S.Template ? 'Template' : (q.params[3] === S.Auto ? 'Auto' : '?');
        return q.params[0] + '>' + q.params[2] + ':' + src;
    }).sort();
}

function geo(H, uid, extra) {
    var o = extra || {};
    o.uid = uid;
    o.name = o.name || ('geo ' + uid);
    return H.specs.geologist(o);
}

t.test('ignoreMax sends a template geologist past the max', function () {
    var H = boot();
    var sent = planWith(H, [geo(H, 'g1')], { IronOre: { enabled: true, max: 1 } },
                        { g1: 'IronOre' }, { ignoreMax: true }, { IronOre: 1 });
    t.assert.deepStrictEqual(sent, ['g1>IronOre:Template']);
});

t.test('ignoreMax sends a template geologist for a type whose Search is off', function () {
    var H = boot();
    var sent = planWith(H, [geo(H, 'g1')], { Stone: { enabled: true, max: 2 } },
                        { g1: 'Coal' }, { ignoreMax: true });
    t.assert.deepStrictEqual(sent, ['g1>Coal:Template']);
});

t.test('ignoreMax off fills the wanted slots with the template geologist first', function () {
    var H = boot();
    var sent = planWith(H, [geo(H, 'g1'), geo(H, 'g2')],
                        { IronOre: { enabled: true, max: 1 } },
                        { g2: 'IronOre' }, { ignoreMax: false });
    t.assert.deepStrictEqual(sent, ['g2>IronOre:Template']);
});

t.test('ignoreMax off waits when the deposit has no wanted slot', function () {
    var H = boot();
    var rows = { IronOre: { enabled: true, max: 1 } };
    t.assert.deepStrictEqual(planWith(H, [geo(H, 'g1')], rows, { g1: 'IronOre' },
                                      { ignoreMax: false }, { IronOre: 1 }), []);
});

t.test('ignoreMax off waits when the type has max 0 or Search off', function () {
    var H = boot();
    t.assert.deepStrictEqual(planWith(H, [geo(H, 'g1')], { IronOre: { enabled: true, max: 0 } },
                                      { g1: 'IronOre' }, { ignoreMax: false }), []);
    var H2 = boot();
    t.assert.deepStrictEqual(planWith(H2, [geo(H2, 'g1')], { IronOre: { enabled: false, max: 3 } },
                                      { g1: 'IronOre' }, { ignoreMax: false }), []);
});

t.test('a waiting template geologist is not sent to another deposit by auto', function () {
    var H = boot();
    var sent = planWith(H, [geo(H, 'g1')], { Stone: { enabled: true, max: 2 } },
                        { g1: 'Coal' }, { ignoreMax: false });
    t.assert.deepStrictEqual(sent, []);
});

t.test('template sends count against the wanted slots of auto', function () {
    var H = boot();
    var rows = { IronOre: { enabled: true, max: 1 } };
    var off = planWith(H, [geo(H, 'g1'), geo(H, 'g2')], rows, { g1: 'IronOre' }, { ignoreMax: false });
    t.assert.deepStrictEqual(off, ['g1>IronOre:Template']);
    var H2 = boot();
    var on = planWith(H2, [geo(H2, 'g1'), geo(H2, 'g2')], rows, { g1: 'IronOre' }, { ignoreMax: true });
    t.assert.deepStrictEqual(on, ['g1>IronOre:Template']);
});

t.test('auto fills what the template geologists leave of the max', function () {
    var H = boot();
    var sent = planWith(H, [geo(H, 'g1'), geo(H, 'g2')],
                        { IronOre: { enabled: true, max: 2 } },
                        { g1: 'IronOre' }, { ignoreMax: false });
    t.assert.deepStrictEqual(sent, ['g1>IronOre:Template', 'g2>IronOre:Auto']);
});

t.test('a row kind list does not block a template geologist', function () {
    var H = boot();
    var rows = { IronOre: { enabled: true, max: 1, kinds: [76] } };
    var sent = planWith(H, [geo(H, 'g1')], rows, { g1: 'IronOre' }, { ignoreMax: false });
    t.assert.deepStrictEqual(sent, ['g1>IronOre:Template']);
    var H2 = boot();
    var sent2 = planWith(H2, [geo(H2, 'g1')], rows, { g1: 'IronOre' }, { ignoreMax: true });
    t.assert.deepStrictEqual(sent2, ['g1>IronOre:Template']);
});

t.test('a by-name override wins over the template', function () {
    var H = boot();
    var sent = planWith(H, [geo(H, 'g1', { name: 'Ginger A' })],
                        { Stone: { enabled: true, max: 1 }, IronOre: { enabled: true, max: 1 } },
                        { g1: 'IronOre' },
                        { overrides: { 'Ginger A': ['Stone'] } });
    t.assert.deepStrictEqual(sent, ['g1>Stone:Auto']);
});

t.test('mode Auto ignores the template', function () {
    var H = boot();
    var sent = planWith(H, [geo(H, 'g1')],
                        { Stone: { enabled: true, max: 1 } },
                        { g1: 'IronOre' },
                        { mode: H.Steward.SpecialistMode.Auto, ignoreMax: true });
    t.assert.deepStrictEqual(sent, ['g1>Stone:Auto']);
});

// ---- templateFor -----------------------------------------------------------

function templateFor(H, s, spec) { return H.Steward.modules.geologists.templateFor(s, spec); }

function tplSettings(H, extra) {
    var s = extra || {};
    if (!s.mode) s.mode = H.Steward.SpecialistMode.Template;
    s.template = { file: 'geologists.json', entries: { g1: { key: 'g1', deposit: 'IronOre', name: 'g1' } } };
    return s;
}

t.test('templateFor returns the entry in mode Template', function () {
    var H = boot();
    var e = templateFor(H, tplSettings(H), geo(H, 'g1'));
    t.assert.strictEqual(e.deposit, 'IronOre');
    t.assert.strictEqual(templateFor(H, tplSettings(H), geo(H, 'g2')), null);
});

t.test('templateFor is null with a non-empty by-name override', function () {
    var H = boot();
    var s = tplSettings(H, { overrides: { 'Ginger A': ['Stone'] } });
    t.assert.strictEqual(templateFor(H, s, geo(H, 'g1', { name: 'Ginger A' })), null);
    var empty = tplSettings(H, { overrides: { 'Ginger A': [] } });
    t.assert.strictEqual(templateFor(H, empty, geo(H, 'g1', { name: 'Ginger A' })).deposit, 'IronOre');
});

t.test('templateFor is null in mode Auto', function () {
    var H = boot();
    var s = tplSettings(H, { mode: H.Steward.SpecialistMode.Auto });
    t.assert.strictEqual(templateFor(H, s, geo(H, 'g1')), null);
});
