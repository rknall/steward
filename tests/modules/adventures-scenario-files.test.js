'use strict';

// The checked-in scenarios/*.json: each one parses through the runtime parser
// with no broken entry, has a valid id and full buff names, and the build
// chunk of the repo folder hands the same ids to the bundle.

var fsys = require('fs');
var path = require('path');
var vm = require('vm');
var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var embed = require('../../scripts/scenarios');

var assert = t.assert;

var ROOT = path.join(__dirname, '..', '..');
var DIR = path.join(ROOT, 'scenarios');

// Full buff names of adventure items start with one of these; the Easter
// names carry '_Buff' inside instead.
var PREFIXES = ['BattleBuffHurt_', 'ChangeSkin_', 'EmptyEffectBuff_'];

// A plain copy: arrays made in another context are not deep-equal to ours.
function plain(v) { return JSON.parse(JSON.stringify(v)); }

function boot() {
    var fs = airfs.make();
    var H = harness.boot({ host: { air: fs.air, showGameAlert: function () {} } });
    return H.Steward;
}

function files() {
    return fsys.readdirSync(DIR).filter(function (n) { return /\.json$/i.test(n); }).sort();
}

function fullName(b) {
    return PREFIXES.some(function (p) { return b.indexOf(p) === 0; }) || b.indexOf('_Buff') >= 0;
}

t.test('the repo has checked-in scenario files', function () {
    assert.ok(files().length >= 1, 'scenarios/*.json');
});

// Windows git ignores case-only renames, and CI checks out on a case-sensitive
// file system. Keeping every id lowercase stops the two platforms from
// disagreeing on the id a file embeds under.
t.test('every checked-in scenario file name is lowercase', function () {
    files().forEach(function (name) {
        assert.strictEqual(name, name.toLowerCase(), name + ': file name must be lowercase');
    });
});

// Every trip list of a record: a scenario's trips, or each block's trips of a
// venture file.
function tripLists(rec) {
    if (rec.kind === 'venture') return rec.blocks.map(function (b) { return b.trips; });
    return [rec.trips];
}

// Pairs a trip with a readable position for the messages.
function allTrips(rec) {
    var out = [];
    if (rec.kind === 'venture') {
        rec.blocks.forEach(function (b) {
            b.trips.forEach(function (trip, i) { out.push({ where: 'block ' + b.id + ' trip ' + (i + 1), trip: trip }); });
        });
    } else {
        rec.trips.forEach(function (trip, i) { out.push({ where: 'trip ' + (i + 1), trip: trip }); });
    }
    return out;
}

// Buff names over every trip of a record of either kind.
function buffsOfRec(sc, rec) {
    var names = [];
    tripLists(rec).forEach(function (trips) {
        sc.buffsOf({ trips: trips }).forEach(function (b) {
            if (names.indexOf(b) === -1) names.push(b);
        });
    });
    return names;
}

t.test('every checked-in scenario parses with a valid id and full buff names', function () {
    var S = boot();
    var sc = S.modules.adventures.scenarios;
    var tp = S.modules.adventures.templates;
    files().forEach(function (name) {
        var id = name.replace(/\.json$/i, '');
        var text = fsys.readFileSync(path.join(DIR, name), 'utf8');
        var rec = sc.fromText(id, 'built-in', text, 'builtin');
        assert.ok(!rec.error, name + ': ' + rec.error);
        assert.strictEqual(tp.validId(id), true, name + ': id');
        if (rec.kind === 'venture') {
            assert.ok(rec.blocks.length >= 1, name + ': blocks');
            rec.blocks.forEach(function (b) {
                assert.strictEqual(tp.validId(b.id), true, name + ': block id ' + b.id);
                assert.ok(b.trips.length >= 1, name + ': block ' + b.id + ' trips');
            });
        } else {
            assert.ok(rec.trips.length >= 1, name + ': trips');
        }
        buffsOfRec(sc, rec).forEach(function (b) {
            assert.ok(fullName(b), name + ': buff ' + b + ' is not a full buff name');
        });
    });
});

// A buff may repeat on one grid within a trip only as a split: every such
// entry carries its own amount, so the entries sum to what production orders.
t.test('a buff repeated on one grid within a trip is allowed only when every such entry has an amount', function () {
    var S = boot();
    var sc = S.modules.adventures.scenarios;
    var problems = [];
    files().forEach(function (name) {
        var id = name.replace(/\.json$/i, '');
        var text = fsys.readFileSync(path.join(DIR, name), 'utf8');
        var rec = sc.fromText(id, 'built-in', text, 'builtin');
        allTrips(rec).forEach(function (entry) {
            var seen = {};
            entry.trip.items.forEach(function (item) {
                item.grids.forEach(function (g) {
                    var key = item.buff + '@' + g;
                    if (!seen[key]) seen[key] = [];
                    seen[key].push(item);
                });
            });
            Object.keys(seen).forEach(function (key) {
                if (seen[key].length < 2) return;
                var bare = seen[key].some(function (it) { return typeof it.amount !== 'number'; });
                if (bare) problems.push(name + ': ' + entry.where + ' repeats ' + key + ' without an amount on every entry');
            });
        });
    });
    assert.deepStrictEqual(problems, []);
});

// The parsed venture files of the repo folder: id, file text and record.
function ventureFiles(sc) {
    var out = [];
    files().forEach(function (name) {
        var id = name.replace(/\.json$/i, '');
        var text = fsys.readFileSync(path.join(DIR, name), 'utf8');
        var rec = sc.fromText(id, 'built-in', text, 'builtin');
        if (rec.kind === 'venture') out.push({ id: id, text: text, rec: rec });
    });
    return out;
}

t.test('every venture file is on a map of its own, every item bound to a quest', function () {
    var S = boot();
    var sc = S.modules.adventures.scenarios;
    var found = ventureFiles(sc);
    assert.ok(found.length >= 1, 'venture files');
    var maps = [];
    var table = {};
    found.forEach(function (f) {
        var id = f.id;
        assert.ok(!f.rec.error, id + ': ' + f.rec.error);
        assert.ok(f.rec.adventure, id + ': adventure');
        assert.strictEqual(maps.indexOf(f.rec.adventure), -1, id + ': map ' + f.rec.adventure + ' has a second file');
        maps.push(f.rec.adventure);
        table[id] = f.text;
        f.rec.blocks.forEach(function (b) {
            assert.ok(b.trips.some(function (trip) { return trip.items.length > 0; }), id + ': block ' + b.id + ' items');
        });
        allTrips(f.rec).forEach(function (entry) {
            entry.trip.items.forEach(function (item, i) {
                assert.ok(typeof item.quest === 'string' && item.quest !== '', id + ': ' + entry.where + ' item ' + (i + 1) + ' has a quest');
            });
        });
    });

    S.modules.adventures.builtinScenarios = table;
    assert.deepStrictEqual(plain(sc.listScenarios()), []);
    assert.deepStrictEqual(plain(sc.ventureMaps().sort()), plain(maps.sort()));
});

// The items of these files are made from pick-ups, which the empty first trip
// collects.
t.test('the files that make items from pick-ups start every block with an empty trip', function () {
    var S = boot();
    var sc = S.modules.adventures.scenarios;
    ['evil_queen_fisherman', 'evil_queen_hansel_gretel'].forEach(function (id) {
        var text = fsys.readFileSync(path.join(DIR, id + '.json'), 'utf8');
        var rec = sc.fromText(id, 'built-in', text, 'builtin');
        rec.blocks.forEach(function (b) {
            var where = id + ': block ' + b.id;
            assert.ok(b.trips.length >= 2, where + ' trips');
            assert.strictEqual(b.trips[0].items.length, 0, where + ' first trip is empty');
            assert.ok(b.trips.slice(1).some(function (trip) { return trip.items.length > 0; }), where + ' items');
        });
    });
});

// Saved templates hold these refs, so the ids must not change.
t.test('hansel and gretel has a block for Sub1 and one for Sub3, each with its own trips in a run', function () {
    var S = boot();
    var sc = S.modules.adventures.scenarios;
    var id = 'evil_queen_hansel_gretel';
    var table = {};
    table[id] = fsys.readFileSync(path.join(DIR, id + '.json'), 'utf8');
    S.modules.adventures.builtinScenarios = table;
    var refs = [id + '/white_stones', id + '/sleeping_powder'];
    var views = sc.blocksFor(sc.getVenture(id).adventure);
    assert.deepStrictEqual(plain(views.map(function (v) { return v.ref; })), refs);
    assert.deepStrictEqual(plain(views[1].trips), [
        { items: [] },
        { items: [{ buff: 'BattleBuffHurt_BuffAd_WitchSleeper', grids: [2687], amount: null,
            quest: 'BuffAdv_Evil_Queen_Hansel_Gretel_Sub3' }] }
    ]);
    var plan = sc.legPlan([{ step: 'venture', block: refs[0] }, 'wave.json', { step: 'venture', block: refs[1] }]);
    assert.deepStrictEqual(plain(plan.blocks.map(function (b) { return [b.at, b.ref, b.from, b.to]; })),
        [[0, refs[0], 0, 2], [2, refs[1], 2, 4]]);
    assert.deepStrictEqual(plain(sc.tripNeeds(plan.trips[3], function () { return true; })),
        { BattleBuffHurt_BuffAd_WitchSleeper: 1 });
});

// Saved templates hold these refs, so the ids must not change.
t.test('pied piper has one block that takes both flutes to the rat caves in one trip', function () {
    var S = boot();
    var sc = S.modules.adventures.scenarios;
    var id = 'evil_queen_pied_piper';
    var table = {};
    table[id] = fsys.readFileSync(path.join(DIR, id + '.json'), 'utf8');
    S.modules.adventures.builtinScenarios = table;
    var ref = id + '/rat_cave_flutes';
    var views = sc.blocksFor(sc.getVenture(id).adventure);
    assert.deepStrictEqual(plain(views.map(function (v) { return v.ref; })), [ref]);
    assert.strictEqual(views[0].trips.length, 1);
    var platinum = 'BattleBuffHurt_BuffAd_NormalRatCaves';
    var mahogany = 'BattleBuffHurt_BuffAd_OversizedRatCaves';
    var items = views[0].trips[0].items;
    assert.deepStrictEqual(plain(items.map(function (it) { return [it.buff, it.grids, it.amount]; })), [
        [platinum, [3200], 2],
        [platinum, [4850, 5327], null],
        [platinum, [601, 1560, 1604, 1844], 6],
        [mahogany, [426, 856, 1563, 2962], null],
        [mahogany, [1517], 2]
    ]);
    var plan = sc.legPlan([{ step: 'venture', block: ref }]);
    assert.strictEqual(plan.trips.length, 1);
    var needs = {};
    needs[platinum] = 10;
    needs[mahogany] = 6;
    assert.deepStrictEqual(plain(sc.tripNeeds(plan.trips[0], function () { return true; })), needs);
    var grids = [];
    items.forEach(function (it) { grids = grids.concat(it.grids); });
    assert.strictEqual(grids.length, 12);
    grids.forEach(function (g, i) { assert.strictEqual(grids.indexOf(g), i, 'grid ' + g + ' repeats'); });
});

t.test('riches of the mountain splits water splash on the last trip', function () {
    var S = boot();
    var sc = S.modules.adventures.scenarios;
    var text = fsys.readFileSync(path.join(DIR, 'riches_of_the_mountain.json'), 'utf8');
    var rec = sc.fromText('riches_of_the_mountain', 'built-in', text, 'builtin');
    var trip = rec.trips[rec.trips.length - 1];
    assert.deepStrictEqual(plain(trip.items.map(function (it) { return it.buff; })), [
        'BattleBuffHurt_BuffAd_Glue', 'BattleBuffHurt_BuffAd_WaterSplash',
        'BattleBuffHurt_BuffAd_Explosive', 'BattleBuffHurt_BuffAd_Specialist', 'BattleBuffHurt_BuffAd_WaterSplash'
    ]);
    assert.deepStrictEqual(plain(trip.items.map(function (it) { return it.amount === undefined ? null : it.amount; })),
        [null, 1, null, null, 9]);
    assert.deepStrictEqual(plain(sc.tripNeeds(trip, function () { return true; })), {
        BattleBuffHurt_BuffAd_Glue: 1,
        BattleBuffHurt_BuffAd_WaterSplash: 10,
        BattleBuffHurt_BuffAd_Explosive: 1,
        BattleBuffHurt_BuffAd_Specialist: 1
    });
});

t.test('the build chunk of the repo folder gives the same ids, and the store lists none broken', function () {
    var list = embed.collect(ROOT);
    var ids = files().map(function (n) { return n.replace(/\.json$/i, ''); });
    var ctx = { Steward: { modules: {} } };
    vm.runInNewContext(embed.chunk(list), ctx);
    var table = ctx.Steward.modules.adventures.builtinScenarios;
    assert.deepStrictEqual(plain(Object.keys(table).sort()), ids.slice(0).sort());

    var S = boot();
    S.modules.adventures.builtinScenarios = table;
    var all = S.modules.adventures.scenarios.list();
    var broken = all.filter(function (e) { return e.error; });
    assert.deepStrictEqual(plain(broken.map(function (e) { return e.id + ': ' + e.error; })), []);
    assert.deepStrictEqual(plain(all.map(function (e) { return e.id; }).sort()), ids.slice(0).sort());
});
