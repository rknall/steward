'use strict';

// Mining across a map jump: a BronzeMine placed and verified on grid 6775
// must not be placed again when the home zone comes back from an adventure
// with a building list that is still filling (issue #149). Covers the build
// guard, the per-grid vacancy evidence and the epoch skip of a queued build
// (src/modules/mining/module.js, builds.js, vacancy.js), in both zone modes:
// without the zone helpers (degraded, epoch null) and with them (provider).

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var AC = require('../stubs/actions');
var Z = require('../stubs/zone');
var ZG = require('../stubs/zonegen');

var assert = t.assert;

var NAMES = ['Stone', 'BronzeOre', 'Marble', 'IronOre', 'GoldOre',
             'Coal', 'Granite', 'TitaniumOre', 'Salpeter'];

var T0 = 1700000000000;
var GRID = 6775;
var TICK_MS = 10000;
// Used only when the zone constants do not define the settle time yet.
var SETTLE_FALLBACK_MS = 20000;

// Values from the vm context have their own prototypes.
function plain(v) { return JSON.parse(JSON.stringify(v)); }

function settings() {
    var deposits = {};
    for (var i = 0; i < NAMES.length; i++) {
        var on = NAMES[i] === 'BronzeOre';
        deposits[NAMES[i]] = {
            enabled: on, build: on, upgrade: false, targetLevel: 2,
            pause: false, buff: '', refill: ''
        };
    }
    return { enabled: true, actionDelay: 0, deposits: deposits };
}

// Turns the BronzeOre type on or off; its build flag stays on, so only the
// type switch keeps a build from being queued.
function bronzeOn(s, on) {
    var v = settings();
    v.deposits.BronzeOre.enabled = on;
    s.H.settings.write('mining', v);
}

// Turns the whole Mining module on or off.
function miningOn(s, on) {
    var v = settings();
    v.enabled = on;
    s.H.settings.write('mining', v);
}

// A home zone with the BronzeOre deposit on GRID and one Woodcutter, so the
// building list reads non-empty. opts.mine adds the BronzeMine on GRID.
function homeZone(opts) {
    opts = opts || {};
    var z = Z.zone()
        .deposits('BronzeOre', [Z.deposit({ name: 'BronzeOre', grid: GRID })])
        .buildQueue(0, 10)
        .building(Z.building({ name: 'Woodcutter', grid: 99 }));
    if (opts.mine) z.building(Z.building({ name: 'BronzeMine', grid: GRID }));
    return z;
}

// A booted harness on one fake clock (kernel now, the send ledger and so the
// build holds), with
// a disk, a packet recorder, the home zone and the captured mining queue
// handlers. No zone mode is installed here; every test picks its own.
function setup(opts) {
    opts = opts || {};
    var clock = { now: typeof opts.now === 'number' ? opts.now : T0 };
    var fs = opts.fs || airfs.make();
    var H = harness.boot({ host: { air: fs.air }, now: function () { return clock.now; } });
    var sent = AC.wire(H);
    var z = homeZone();
    H.installZone(z);
    H.host.game.gi.mCurrentViewedZoneID = 1;
    H.settings.write('mining', settings());

    var builds = H.Steward.modules.mining.builds;
    H.Steward.core.ledger.clock = function () { return clock.now; };

    var q = H.Steward.kernel.queue;
    var orig = q.action;
    var handlers = {};
    q.action = function (name, f) {
        handlers[name] = f;
        return orig.apply(q, arguments);
    };
    H.module('mining').boot();
    q.action = orig;
    H.clearQueued();

    var s = {
        H: H, S: H.Steward, fs: fs, z: z, sent: sent, clock: clock,
        builds: builds, handlers: handlers, tick: 0
    };
    s.path = holdPath(H);
    s.ledgerPath = ledgerPath(H);
    s.K = builds.buildKey(GRID);
    return s;
}

function ledgerPath(H) {
    var d = H.Steward.kernel.files.stewardDir('state');
    return d.dir.resolvePath('ledger.json').nativePath;
}

// The send ledger on disk, parsed, or null when there is none.
function ledgerFile(s) {
    var keys = Object.keys(s.fs.disk).filter(function (k) { return /\/state\/ledger\.json$/.test(k); });
    if (keys.length === 0) return null;
    return JSON.parse(s.fs.disk[keys[0]]);
}

function holdPath(H) {
    var d = H.Steward.kernel.files.stewardDir('mining');
    return d.dir.resolvePath('holds.json').nativePath;
}

function holdFile(s) {
    var keys = Object.keys(s.fs.disk).filter(function (k) { return /\/mining\/holds\.json$/.test(k); });
    if (keys.length === 0) return null;
    return JSON.parse(s.fs.disk[keys[0]]);
}

// The home player's partition of a version 3 hold file (the stub's home
// player id is 1); a player with no hold and no guard is left out of the
// file and reads as empty here.
function filePart(f) {
    var p = f && f.players ? f.players['1'] : null;
    return p || { holds: {}, built: {} };
}

function provider(s) {
    return ZG.provider(s.S, s.H.host.game, { settleMs: SETTLE_FALLBACK_MS });
}

function settleMs(s) {
    return s.S.kernel.TIMEOUTS.HOME_SETTLE_MS;
}

// Sets the clock, runs one scheduler-style plan on the given tick and
// returns the mining queue entries it added.
function planAt(s, at, tick) {
    s.clock.now = at;
    s.H.clearQueued();
    s.H.module('mining').plan({ tick: tick, zone: { isHome: true } });
    var out = s.H.queued().filter(function (e) { return /^mining\./.test(e.name); });
    s.H.clearQueued();
    return out;
}

// The next tick, TICK_MS after the last one.
function next(s) {
    s.tick++;
    return planAt(s, s.clock.now + TICK_MS, s.tick);
}

function buildsOf(entries) {
    return entries.filter(function (e) { return e.name === 'mining.buildMine'; });
}

function places(s) {
    return s.sent.actions.filter(function (a) { return a.id === 50; });
}

function logged(s, level, re) {
    return s.H.logs().filter(function (l) {
        return l.level === level && l.category === 'mining' && re.test(l.args.join(' '));
    });
}

function vacancy(s) { return s.S.modules.mining.vacancy; }

function addMine(z) {
    z.building(Z.building({ name: 'BronzeMine', grid: GRID }));
}

// Runs a queued buildMine and drives its attempt. opts.land adds the mine to
// the current zone as soon as a place packet went out, so the build verifies.
function runBuild(s, entry, opts) {
    opts = opts || {};
    var before = places(s).length;
    var landed = false;
    s.handlers['mining.buildMine'](entry.params);
    AC.drive(s.H, {
        onStep: function () {
            if (opts.land && !landed && places(s).length > before) {
                landed = true;
                addMine(opts.zone || s.z);
            }
        }
    });
}

// Plans tick by tick until a buildMine is queued (at most maxTicks) and
// returns it, or null.
function planUntilBuild(s, maxTicks) {
    for (var i = 0; i < maxTicks; i++) {
        var b = buildsOf(next(s));
        if (b.length) return b[0];
    }
    return null;
}

// First build on GRID, verified: the mine lands right after the place packet.
function placeAndVerify(s) {
    var b = planUntilBuild(s, 10);
    assert.ok(b, 'a buildMine is queued for the empty deposit');
    runBuild(s, b, { land: true });
    assert.strictEqual(places(s).length, 1, 'one place packet');
    assert.ok(!s.builds.entries()[s.K], 'verified: build hold cleared');
    // A few plans at home with the mine standing.
    for (var i = 0; i < 3; i++) assert.strictEqual(buildsOf(next(s)).length, 0);
}

// The adventure: the player zone is gone and the client is not on home.
function goAway(s, plans) {
    var gi = s.H.host.game.gi;
    gi.mCurrentPlayerZone = null;
    gi.isOnHomzone = function () { return false; };
    for (var i = 0; i < plans; i++) assert.strictEqual(buildsOf(next(s)).length, 0, 'nothing built away');
}

// Back home: same viewed id, a new zone object whose list holds the
// Woodcutter but not yet the mine; the grid lookup answers from it (null).
function comeBack(s) {
    var gi = s.H.host.game.gi;
    var z2 = homeZone();
    s.H.installZone(z2);
    gi.mCurrentViewedZoneID = 1;
    gi.isOnHomzone = function () { return true; };
    return z2;
}

// Plans for ms of ticks after the return, running every queued buildMine.
// Returns the number of buildMine entries queued.
function planAfterReturn(s, ms, perTick) {
    var queued = 0;
    var end = s.clock.now + ms;
    while (s.clock.now < end) {
        var b = buildsOf(next(s));
        if (perTick) perTick(b);
        queued += b.length;
        for (var i = 0; i < b.length; i++) runBuild(s, b[i]);
    }
    return queued;
}

t.test('#149 repro, degraded: no second BronzeMine after an adventure round trip', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        placeAndVerify(s);
        goAway(s, 6);
        comeBack(s);
        var queued = planAfterReturn(s, 15 * 60000);
        assert.strictEqual(places(s).length, 1, 'exactly one place packet in total');
        assert.strictEqual(queued, 0, 'no buildMine queued after the return');
    } finally { restore(); }
});

t.test('degraded: the guard is set at verify and stands once the list fills', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        placeAndVerify(s);
        assert.strictEqual(s.builds.guarded(GRID), true, 'guard set at verify');
        goAway(s, 6);
        var z2 = comeBack(s);
        assert.strictEqual(planAfterReturn(s, 2 * 60000), 0);
        addMine(z2);
        assert.strictEqual(planAfterReturn(s, 5 * 60000), 0);
        assert.strictEqual(places(s).length, 1);
        assert.strictEqual(s.builds.guarded(GRID), true, 'guard stays');
        assert.strictEqual(s.builds.guardName(GRID), 'BronzeMine');
    } finally { restore(); }
});

t.test('provider: the round trip builds nothing, and nothing is queued while home is held', function () {
    var s = setup();
    var p = provider(s);
    try {
        placeAndVerify(s);
        goAway(s, 6);
        var z2 = comeBack(s);
        p.epoch();                              // the zone helpers see the new zone now
        var back = s.clock.now;
        var whileHeld = 0;
        var held = 0;
        var filled = false;
        var queued = planAfterReturn(s, 15 * 60000, function (b) {
            if (!filled && s.clock.now - back >= settleMs(s)) {
                filled = true;
                addMine(z2);
            }
            if (s.S.core.zone.homeHold() !== null) {
                held++;
                whileHeld += b.length;
            }
        });
        assert.ok(held > 0, 'home was held after the return');
        assert.strictEqual(whileHeld, 0, 'nothing queued while home is held');
        assert.strictEqual(queued, 0, 'no buildMine after the return');
        assert.strictEqual(places(s).length, 1);
        assert.strictEqual(s.builds.guarded(GRID), true);
    } finally { p.restore(); }
});

t.test('provider: a buildMine planned before a map jump sends nothing', function () {
    var s = setup();
    var p = provider(s);
    try {
        var b = planUntilBuild(s, 10);
        assert.ok(b, 'queued after settle');
        assert.strictEqual(b.params[4], p.epoch(), 'the plan-time epoch rides along');
        p.bump();
        runBuild(s, b);
        assert.strictEqual(places(s).length, 0);
        assert.strictEqual(logged(s, 'log',
            /^grid 6775: map changed since the plan - skipping BronzeMine$/).length, 1);
    } finally { p.restore(); }
});

t.test('legit rebuild, provider: a guarded grid that stays empty is built once after the 2 min confirm window', function () {
    var s = setup();
    var p = provider(s);
    try {
        s.builds.markBuilt(GRID, 'BronzeMine');
        var vacancy = s.S.modules.mining.vacancy;
        assert.strictEqual(vacancy.BUILT_CONFIRM_MS, 120000, 'the guarded window is 2 min');
        var settledAt = T0 + settleMs(s);
        var found = null;
        var total = 0;
        var end = settledAt + vacancy.BUILT_CONFIRM_MS + 5 * 60000;
        while (s.clock.now < end) {
            var b = buildsOf(next(s));
            total += b.length;
            if (b.length && !found) {
                found = { at: s.clock.now, entry: b[0] };
                runBuild(s, b[0], { land: true });
            }
        }
        assert.ok(found, 'built in the end');
        assert.strictEqual(total, 1, 'exactly one buildMine');
        // Measured from the settled moment: the first sighting can lag it by
        // up to a tick, and confirmation lands on the next tick boundary.
        assert.ok(found.at - settledAt >= 120000, 'not before the 2 min window');
        assert.ok(found.at - settledAt <= 120000 + 2 * TICK_MS, 'right after it');
        var wait = 'grid 6775 (BronzeMine stood here) reads empty; no build before ' +
            s.S.kernel.text.minText(vacancy.BUILT_CONFIRM_MS);
        assert.strictEqual(s.H.logs().filter(function (l) {
            return l.level === 'log' && l.category === 'mining' && l.args.join(' ').indexOf(wait) === 0;
        }).length, 1, 'the wait is logged once with the window length');
        assert.strictEqual(logged(s, 'log', /^grid 6775 build guard \(BronzeMine\) lifted: /).length, 1);
        assert.strictEqual(places(s).length, 1, 'one place packet');
        assert.strictEqual(s.builds.guarded(GRID), true, 'the new mine guards the grid again');
    } finally { p.restore(); }
});

t.test('legit rebuild, degraded: a guarded empty grid is not built for 30 min, logged once', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        s.builds.markBuilt(GRID, 'BronzeMine');
        assert.strictEqual(planAfterReturn(s, 30 * 60000), 0);
        assert.strictEqual(places(s).length, 0);
        assert.strictEqual(logged(s, 'log',
            /^grid 6775 reads empty but held a BronzeMine; guard kept until the zone helpers can tell a fresh map$/).length, 1);
        assert.strictEqual(s.builds.guarded(GRID), true);
    } finally { restore(); }
});

t.test('list and grid lookup disagree on an unguarded grid: no build for 5 min', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        var ghost = Z.building({ name: 'BronzeMine', grid: GRID });
        var gz = s.H.host.game.zone;
        var base = gz.GetBuildingFromGridPosition;
        gz.GetBuildingFromGridPosition = function (g) { return g === GRID ? ghost : base(g); };
        assert.strictEqual(planAfterReturn(s, 5 * 60000), 0);
        assert.strictEqual(places(s).length, 0);
        assert.deepStrictEqual(plain(s.S.modules.mining.vacancy.entries()), {}, 'no chain on a disagreeing read');
    } finally { restore(); }
});

t.test('vacancy: ticks, epochs, the clock and the guarded window', function () {
    var s = setup();
    var v = s.S.modules.mining.vacancy;
    var restore = ZG.degraded(s.S);
    try {
        // Two sightings in one tick count once.
        assert.strictEqual(v.sight(1, 5, false).started, true);
        assert.strictEqual(v.sight(1, 5, false).confirmed, false);
        assert.strictEqual(v.sight(1, 6, false).confirmed, true);
        // A clock that moved back restarts the chain.
        v.sight(2, 1, false);
        s.clock.now -= 1000;
        assert.strictEqual(v.sight(2, 2, false).started, true);
        // A guarded chain with a null epoch never confirms.
        v.sight(3, 1, true);
        for (var i = 2; i < 200; i++) {
            s.clock.now += 60000;
            assert.strictEqual(v.sight(3, i, true).confirmed, false);
        }
    } finally { restore(); }

    v.resetAll();
    var p = provider(s);
    try {
        // An epoch change restarts the chain.
        v.sight(4, 1, false);
        p.bump();
        assert.strictEqual(v.sight(4, 2, false).started, true);
        assert.strictEqual(v.sight(4, 3, false).confirmed, true);
        // A guarded chain in one numeric epoch confirms after the window.
        var at = s.clock.now;
        v.sight(5, 1, true);
        s.clock.now = at + v.BUILT_CONFIRM_MS - 1;
        assert.strictEqual(v.sight(5, 2, true).confirmed, false);
        s.clock.now = at + v.BUILT_CONFIRM_MS;
        assert.strictEqual(v.sight(5, 3, true).confirmed, true);
        assert.strictEqual(v.entries()['5'].epoch, p.epoch());
    } finally { p.restore(); }
});

t.test('vacancy through the plan: an occupied read resets the grid, a failed gate resets all', function () {
    var s = setup();
    var v = s.S.modules.mining.vacancy;
    var restore = ZG.degraded(s.S);
    try {
        assert.strictEqual(buildsOf(next(s)).length, 0);
        assert.ok(v.entries()[String(GRID)], 'first empty read starts a chain');
        addMine(s.z);
        assert.strictEqual(buildsOf(next(s)).length, 0);
        assert.ok(!v.entries()[String(GRID)], 'occupied read resets the grid');

        var s2 = setup();
        var v2 = s2.S.modules.mining.vacancy;
        var restore2 = ZG.degraded(s2.S);
        try {
            next(s2);
            v2.sight(42, s2.tick, false);
            assert.strictEqual(Object.keys(v2.entries()).length, 2);
            s2.H.host.game.gi.mCurrentViewedZoneID = null;   // home view unreadable
            assert.strictEqual(buildsOf(next(s2)).length, 0);
            assert.deepStrictEqual(plain(v2.entries()), {}, 'a failed readiness check resets every chain');
        } finally { restore2(); }
    } finally { restore(); }
});

t.test('unguarded new deposit: queued on the second tick (degraded) or second settled tick (provider)', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        assert.strictEqual(buildsOf(next(s)).length, 0, 'tick 1: first sighting');
        assert.strictEqual(buildsOf(next(s)).length, 1, 'tick 2: queued');
    } finally { restore(); }

    var s2 = setup();
    var p = provider(s2);
    try {
        var settled = 0;
        var queuedAt = null;
        for (var i = 0; i < 20 && queuedAt === null; i++) {
            var b = buildsOf(next(s2));
            var ready = s2.S.core.zone.homeHold() === null;
            if (!ready) assert.strictEqual(b.length, 0, 'nothing while home is held');
            if (ready) settled++;
            if (b.length) queuedAt = settled;
        }
        assert.strictEqual(queuedAt, 2, 'queued on the second settled tick');
        assert.ok(s2.clock.now - T0 < settleMs(s2) + 3 * TICK_MS, 'no long wait after settle');
    } finally { p.restore(); }
});

t.test('persistence: a re-boot reads the guard back; a v1 file is rewritten as v3', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        placeAndVerify(s);
    } finally { restore(); }
    var f = holdFile(s);
    assert.strictEqual(f.version, 3);
    assert.strictEqual(filePart(f).built[String(GRID)].name, 'BronzeMine');

    var s2 = setup({ fs: s.fs, now: s.clock.now + 60000 });
    assert.strictEqual(s2.builds.guarded(GRID), true, 'guard read back');
    assert.strictEqual(logged(s2, 'log', /^read back 1 build guard\(s\), 1 player\(s\)$/).length, 1);

    var probe = setup();
    var fs = probe.fs;
    fs.disk[probe.path] = JSON.stringify({
        version: 1,
        holds: { 'build|6775': { until: T0 + 10 * 60000, sent: T0 - 1000, name: 'BronzeMine' } }
    });
    var s3 = setup({ fs: fs });
    assert.ok(s3.builds.entries()[s3.K], 'v1 hold moved to the send ledger');
    var f3 = holdFile(s3);
    assert.strictEqual(f3.version, 3, 'rewritten as v3');
    assert.deepStrictEqual(filePart(f3).built, {});
    assert.ok(filePart(f3).holds['build|6775'], 'the hold survives the rewrite, as the copy');
    assert.strictEqual(f3.ledgerExport, true);
});

// Seeds both files on a fresh disk and returns it, with the two paths.
function seeded(holds, ledger) {
    var probe = setup();
    var fs = probe.fs;
    if (holds) fs.disk[probe.path] = JSON.stringify(holds);
    if (ledger) fs.disk[probe.ledgerPath] = JSON.stringify(ledger);
    return fs;
}

function ledgerHold(sentAt, name) {
    return {
        owner: 'mining', label: 'build|' + GRID, name: name || 'BronzeMine', state: 'unseen',
        sentAt: sentAt, holdMs: 1800000
    };
}

function movedLines(s) {
    return logged(s, 'log', /^moved \d+ build\/upgrade hold\(s\) from .*mining\/holds\.json to the send ledger$/);
}

t.test('import: live holds of an older file move to the ledger once, guards stay', function () {
    var fs = seeded({
        version: 2,
        holds: {
            'build|6775':     { until: T0 + 10 * 60000, sent: T0 - 20 * 60000, name: 'BronzeMine' },
            'upgrade|4242|2': { until: T0 + 5 * 60000, sent: T0 - 25 * 60000, name: 'IronMine' },
            'build|13':       { until: T0 - 1, sent: T0 - 1800001, name: 'BronzeMine' }
        },
        built: { 4242: { name: 'IronMine', seen: T0 - 5000 } }
    });
    var s = setup({ fs: fs });
    var HOLD = s.builds.HOLD_MS;
    var uk = s.builds.upgradeKey(4242, 2);
    assert.strictEqual(uk, 'upgrade2|home:1|4242');
    assert.strictEqual(movedLines(s).length, 0, 'the file waits for its player');
    s.builds.entries();

    var led = ledgerFile(s).entries;
    assert.deepStrictEqual(Object.keys(led).sort(), [s.K, uk]);
    assert.strictEqual(led[s.K].owner, 'mining');
    assert.strictEqual(led[s.K].sentAt + led[s.K].holdMs, T0 + 10 * 60000, 'expires at its old until');
    assert.strictEqual(led[uk].sentAt + led[uk].holdMs, T0 + 5 * 60000);
    assert.strictEqual(led[s.K].holdMs, HOLD);
    assert.strictEqual(movedLines(s).length, 1);
    assert.strictEqual(logged(s, 'log', /^build hold build\|13 \(BronzeMine\) expired$/).length, 1);

    var f = holdFile(s);
    assert.strictEqual(f.version, 3);
    assert.strictEqual(f.ledgerExport, true);
    assert.deepStrictEqual(plain(filePart(f).built), { 4242: { name: 'IronMine', seen: T0 - 5000 } });
    assert.deepStrictEqual(plain(filePart(f).holds), {
        'build|6775':     { until: T0 + 10 * 60000, sent: T0 + 10 * 60000 - HOLD, name: 'BronzeMine' },
        'upgrade|4242|2': { until: T0 + 5 * 60000, sent: T0 + 5 * 60000 - HOLD, name: 'IronMine' }
    });
    assert.strictEqual(s.builds.held(s.K), true);
    assert.strictEqual(s.builds.guarded(4242), true);

    var s2 = setup({ fs: fs, now: T0 + 60000 });
    assert.strictEqual(movedLines(s2).length, 0, 'the marker: nothing imported again');
    assert.strictEqual(s2.builds.held(s2.K), true, 'the hold comes from the ledger');
    assert.strictEqual(s2.builds.entries()[s2.K].until, T0 + 10 * 60000);
});

t.test('export: holds.json carries each live mining hold, before the send and until it goes', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        var gi = s.H.host.game.gi;
        var base = gi.SendServerAction;
        var atSend = null;
        gi.SendServerAction = function (id) {
            if (id === 50) atSend = holdFile(s);
            return base.apply(this, arguments);
        };
        var b = planUntilBuild(s, 10);
        assert.ok(b, 'a build is queued');
        var sentAt = s.clock.now;
        runBuild(s, b);
        assert.strictEqual(places(s).length, 1);
        assert.ok(atSend, 'holds.json written before the send');
        assert.strictEqual(atSend.ledgerExport, true);
        assert.deepStrictEqual(plain(filePart(atSend).holds['build|' + GRID]),
            { until: sentAt + s.builds.HOLD_MS, sent: sentAt, name: 'BronzeMine' });

        // Unseen: the hold and its copy stay; seen clears both.
        assert.ok(filePart(holdFile(s)).holds['build|' + GRID], 'unseen: the copy stays');
        assert.strictEqual(s.builds.seen(s.K, 'BronzeMine grid ' + GRID), true);
        assert.ok(!filePart(holdFile(s)).holds['build|' + GRID], 'seen: gone from the copy');
        assert.ok(!ledgerFile(s).entries[s.K], 'and from the ledger');
    } finally { restore(); }

    var u = setup();
    var restoreU = ZG.degraded(u.S);
    try {
        runBuild(u, planUntilBuild(u, 10));
        assert.ok(filePart(holdFile(u)).holds['build|' + GRID]);
        u.clock.now += u.builds.HOLD_MS + 1000;
        assert.strictEqual(u.builds.held(u.K), false, 'expired after 30 min');
        assert.ok(!filePart(holdFile(u)).holds['build|' + GRID], 'expired: gone from the copy');
    } finally { restoreU(); }
});

t.test('downgrade round trip: a later hold written by an older version extends the ledger entry', function () {
    var ledger = { version: 1, entries: {} };
    ledger.entries['build|home|' + GRID] = ledgerHold(T0 - 20 * 60000);
    var later = seeded({
        version: 2,
        holds: { 'build|6775': { until: T0 + 25 * 60000, sent: T0 - 5 * 60000, name: 'BronzeMine' } },
        built: {}
    }, ledger);
    var s = setup({ fs: later });
    assert.strictEqual(s.builds.entries()[s.K].until, T0 + 25 * 60000, 'the later until wins');
    assert.strictEqual(filePart(holdFile(s)).holds['build|6775'].until, T0 + 25 * 60000);
    assert.strictEqual(holdFile(s).ledgerExport, true);
    assert.ok(!ledgerFile(s).entries['build|home|' + GRID], 'the hold without a player moved to player 1');

    var earlier = seeded({
        version: 2,
        holds: { 'build|6775': { until: T0 + 5 * 60000, sent: T0 - 25 * 60000, name: 'BronzeMine' } },
        built: {}
    }, ledger);
    var s2 = setup({ fs: earlier });
    assert.strictEqual(s2.builds.entries()[s2.K].until, T0 + 10 * 60000, 'the ledger entry is kept');
});

t.test('own export: holds in a marked holds.json are never read back', function () {
    var fs = seeded({
        version: 2,
        ledgerExport: true,
        holds: { 'build|6775': { until: T0 + 10 * 60000, sent: T0 - 20 * 60000, name: 'BronzeMine' } },
        built: {}
    }, { version: 1, entries: {} });
    var s = setup({ fs: fs });
    assert.strictEqual(s.builds.held(s.K), false, 'nothing held for the grid');
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    assert.strictEqual(movedLines(s).length, 0);
});

t.test('export: a holds.json that cannot be written warns; the send still goes out once', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        s.fs.fail.move[s.path] = true;
        var b = planUntilBuild(s, 10);
        assert.ok(b, 'a build is queued');
        runBuild(s, b);
        assert.strictEqual(places(s).length, 1, 'one place packet');
        assert.ok(logged(s, 'warn', /^build hold file not written/).length >= 1, 'the copy warns');
        assert.ok(ledgerFile(s).entries[s.K], 'the ledger holds the grid');
        assert.strictEqual(buildsOf(next(s)).length, 0, 'not queued again');
        assert.strictEqual(places(s).length, 1);
    } finally { restore(); }
});

// A mine that stood before the round trip and was never placed by this
// script: built by hand, by an older version, or seen only on passes where
// no slot or licence was left. Whatever kept the plan from queuing, the
// grid must be guarded while the mine is seen, so the half-loaded list
// after the return cannot rebuild it. prepare(s) sets the pre-trip state;
// the optional afterReturn(s) runs once home is back, before any plan.
function existingMineTrip(mode, prepare, afterReturn) {
    var s = setup();
    var p = null;
    var restore = null;
    if (mode === 'provider') p = provider(s);
    else restore = ZG.degraded(s.S);
    try {
        addMine(s.z);
        prepare(s);
        // In provider mode the first plans fall inside the settle time.
        for (var i = 0; i < 8; i++) assert.strictEqual(buildsOf(next(s)).length, 0, 'nothing built at home');
        assert.strictEqual(s.builds.guarded(GRID), true, 'guarded while the mine stands');
        goAway(s, 6);
        var z2 = comeBack(s);   // free queue and licences, mine missing from list and lookup
        if (afterReturn) afterReturn(s);
        var back = s.clock.now;
        var filled = false;
        var perTick = null;
        if (p) {
            p.epoch();
            // The mine shows up half the guarded window after the settle
            // time: long enough for the unguarded two-tick rule to have
            // queued a build, short of the guarded window.
            var showAt = settleMs(s) + Math.floor(vacancy(s).BUILT_CONFIRM_MS / 2);
            assert.ok(vacancy(s).BUILT_CONFIRM_MS / 2 >= 3 * TICK_MS, 'half the window spans the two-tick rule');
            perTick = function () {
                if (!filled && s.clock.now - back >= showAt) {
                    filled = true;
                    addMine(z2);
                }
            };
        }
        var queued = planAfterReturn(s, 15 * 60000, perTick);
        assert.strictEqual(queued, 0, 'no buildMine queued after the return');
        assert.strictEqual(places(s).length, 0, 'no place packet');
        assert.strictEqual(s.builds.guarded(GRID), true, 'guard stays');
    } finally {
        if (p) p.restore();
        else restore();
    }
}

function queueFull(s) { s.z.buildQueue(10, 10); }

function licencesFull(s) {
    var player = s.H.host.game.gi.mCurrentPlayer;
    player.mCurrentBuildingsCountAll = player.GetMaxBuildingCount();
}

function asFound() {}

t.test('existing mine seen only while the build queue was full, degraded: round trip builds nothing', function () {
    existingMineTrip('degraded', queueFull);
});

t.test('existing mine seen only while the build queue was full, provider: round trip builds nothing', function () {
    existingMineTrip('provider', queueFull);
});

t.test('existing mine seen only while the licences were full, degraded: round trip builds nothing', function () {
    existingMineTrip('degraded', licencesFull);
});

t.test('existing mine seen only while the licences were full, provider: round trip builds nothing', function () {
    existingMineTrip('provider', licencesFull);
});

t.test('hand-built mine never placed by steward, degraded: round trip builds nothing', function () {
    existingMineTrip('degraded', asFound);
});

t.test('hand-built mine never placed by steward, provider: round trip builds nothing', function () {
    existingMineTrip('provider', asFound);
});

// A grid queued on the unguarded two-tick rule that gets a guard before the
// action fires: the plan never confirmed a guarded chain, so the action
// must not lift the guard on its single live read.
function guardBeforeFire(s) {
    var b = planUntilBuild(s, 20);
    assert.ok(b, 'queued on the unguarded rule');
    s.builds.markBuilt(GRID, 'BronzeMine');
    runBuild(s, b);
    assert.strictEqual(places(s).length, 0, 'no place packet');
    assert.strictEqual(s.builds.guarded(GRID), true, 'guard stays');
    assert.strictEqual(s.builds.guardName(GRID), 'BronzeMine');
    assert.strictEqual(logged(s, 'log', /build guard \(BronzeMine\) lifted/).length, 0, 'never lifted');
}

t.test('degraded: a guard set between queue and fire skips the build and stays', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try { guardBeforeFire(s); } finally { restore(); }
});

t.test('provider: a guard set between queue and fire skips the build and stays', function () {
    var s = setup();
    var p = provider(s);
    try { guardBeforeFire(s); } finally { p.restore(); }
});

t.test('provider: a confirmed guarded rebuild whose send is refused keeps the guard', function () {
    var s = setup();
    var p = provider(s);
    var zone = s.S.core.zone;
    try {
        s.builds.markBuilt(GRID, 'BronzeMine');
        var vacancy = s.S.modules.mining.vacancy;
        var b = planUntilBuild(s, Math.ceil((settleMs(s) + vacancy.BUILT_CONFIRM_MS) / TICK_MS) + 10);
        assert.ok(b, 'queued after the guarded window');
        // The home map stops being settled between the action's own checks
        // and the send: the place precheck refuses.
        var hold = zone.homeHold;
        zone.homeHold = function () { return 'home settling'; };
        try { runBuild(s, b); } finally { zone.homeHold = hold; }
        assert.strictEqual(places(s).length, 0, 'nothing sent');
        assert.ok(s.H.logs().filter(function (l) {
            return l.category === 'mining' && /refused/.test(l.args.join(' '));
        }).length > 0, 'the send was refused, not skipped earlier');
        assert.strictEqual(s.builds.guarded(GRID), true, 'guard stays after the refusal');
        assert.strictEqual(logged(s, 'log', /build guard \(BronzeMine\) lifted/).length, 0, 'never lifted');
    } finally { p.restore(); }
});

t.test('type off, Mining on: a standing mine on its deposit is guarded and nothing is queued', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        bronzeOn(s, false);
        addMine(s.z);
        for (var i = 0; i < 3; i++) assert.strictEqual(buildsOf(next(s)).length, 0, 'nothing queued');
        assert.strictEqual(s.builds.guarded(GRID), true, 'the mine of a type that is off is guarded');
        assert.strictEqual(logged(s, 'log', /^grid 6775: build guard set for BronzeMine$/).length, 1, 'set once');
    } finally { restore(); }
});

// The guard is set while the type is off; the type is turned on right after
// the return, while the list still lacks the mine.
function offThenOnTrip(mode) {
    existingMineTrip(mode, function (s) {
        bronzeOn(s, false);
    }, function (s) {
        bronzeOn(s, true);
    });
}

t.test('type off, turned on after a round trip with a half-loaded list, degraded: nothing is built', function () {
    offThenOnTrip('degraded');
});

t.test('type off, turned on after a round trip with a half-loaded list, provider: nothing is built', function () {
    offThenOnTrip('provider');
});

t.test('type off: an empty deposit grid gathers no evidence', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        bronzeOn(s, false);
        for (var i = 0; i < 5; i++) {
            assert.strictEqual(buildsOf(next(s)).length, 0, 'nothing queued while off');
            assert.ok(!vacancy(s).entries()[String(GRID)], 'no chain while off');
        }
        bronzeOn(s, true);
        assert.strictEqual(buildsOf(next(s)).length, 0, 'first plan after turning on: first sighting');
        assert.strictEqual(buildsOf(next(s)).length, 1, 'second plan: queued');
    } finally { restore(); }
});

t.test('type off: an unreadable deposit read logs no warn', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    var deps = s.S.core.deposits;
    var orig = deps.byTypeRead;
    try {
        bronzeOn(s, false);
        deps.byTypeRead = function () { return s.S.kernel.read.unreadable('x'); };
        assert.strictEqual(planAfterReturn(s, 30 * 60000), 0);
        assert.strictEqual(s.H.logs().filter(function (l) {
            return l.level === 'warn' && /deposits still not readable/.test(l.args.join(' '));
        }).length, 0, 'no deposit warn for a type that is off');
    } finally {
        deps.byTypeRead = orig;
        restore();
    }
});

t.test('Mining off: no guard written, chains dropped, stored guards stay', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    var mod = s.H.module('mining');
    try {
        assert.strictEqual(buildsOf(next(s)).length, 0);
        assert.ok(vacancy(s).entries()[String(GRID)], 'a chain on the empty grid');
        s.builds.markBuilt(4242, 'IronMine');
        miningOn(s, false);
        assert.strictEqual(mod.isReady({ zone: { isHome: true } }), false, 'not ready while off');
        assert.deepStrictEqual(plain(vacancy(s).entries()), {}, 'every chain dropped');
        addMine(s.z);
        assert.strictEqual(buildsOf(next(s)).length, 0);
        assert.strictEqual(s.builds.guarded(GRID), false, 'no guard written while off');
        assert.strictEqual(s.builds.guarded(4242), true, 'a stored guard stays');
        miningOn(s, true);
        assert.strictEqual(mod.isReady({ zone: { isHome: true } }), true);
        assert.strictEqual(buildsOf(next(s)).length, 0);
        assert.strictEqual(s.builds.guarded(GRID), true, 'the first ready plan guards the mine');
    } finally { restore(); }
});

t.test('away drops every chain (degraded)', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        assert.strictEqual(buildsOf(next(s)).length, 0);
        assert.ok(vacancy(s).entries()[String(GRID)], 'one empty sighting');
        assert.strictEqual(s.H.module('mining').isReady({ zone: { isHome: false } }), false);
        assert.deepStrictEqual(plain(vacancy(s).entries()), {}, 'chains dropped away');
    } finally { restore(); }
});

// A BronzeMine on GRID whose name can be made unreadable; nameIs sets what
// the host answers from then on.
function namedMine(s) {
    var mine = Z.building({ name: 'BronzeMine', grid: GRID });
    s.z.building(mine);
    return {
        nameIs: function (name) {
            mine.GetBuildingName_string = function () { return name; };
        }
    };
}

// One plan that must queue no build and leave the guard with the given name.
function guardedPlan(s, name) {
    assert.strictEqual(buildsOf(next(s)).length, 0, 'no buildMine queued');
    assert.strictEqual(s.builds.guardName(GRID), name);
}

t.test('degraded: unreadable names between readable plans keep the guard name', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        var mine = namedMine(s);
        guardedPlan(s, 'BronzeMine');
        mine.nameIs('');
        for (var i = 0; i < 3; i++) guardedPlan(s, 'BronzeMine');
        mine.nameIs('BronzeMine');
        guardedPlan(s, 'BronzeMine');
        assert.strictEqual(logged(s, 'log', /^grid 6775: build guard set for BronzeMine$/).length, 1);
        assert.strictEqual(logged(s, 'log', /^grid 6775: build guard set for unnamed building$/).length, 0);
    } finally { restore(); }
});

t.test('degraded: a building unreadable from the start is named once it reads', function () {
    var s = setup();
    var restore = ZG.degraded(s.S);
    try {
        var mine = namedMine(s);
        mine.nameIs('');
        for (var i = 0; i < 3; i++) guardedPlan(s, 'unnamed building');
        mine.nameIs('BronzeMine');
        guardedPlan(s, 'BronzeMine');
        mine.nameIs('');
        guardedPlan(s, 'BronzeMine');
        assert.strictEqual(logged(s, 'log', /^grid 6775: build guard set for unnamed building$/).length, 1);
        assert.strictEqual(logged(s, 'log', /^grid 6775: build guard set for BronzeMine$/).length, 1);
    } finally { restore(); }
});
