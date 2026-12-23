'use strict';

// Mining build and upgrade sends: per-grid holds in the send ledger written
// before the send, their copy in holds.json, verification on the grid, the
// build breaker and the queue actions that start them
// (src/modules/mining/builds.js, module.js).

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

// Values from the vm context have their own prototypes.
function plain(v) { return JSON.parse(JSON.stringify(v)); }

function settings(opts) {
    opts = opts || {};
    var deposits = {};
    for (var i = 0; i < NAMES.length; i++) {
        var on = NAMES[i] === 'IronOre';
        deposits[NAMES[i]] = {
            enabled: on, build: on && !!opts.build, upgrade: on && !!opts.upgrade,
            targetLevel: typeof opts.target === 'number' ? opts.target : 2,
            pause: false, buff: '', refill: ''
        };
    }
    return { enabled: true, actionDelay: 0, deposits: deposits };
}

// A booted harness with the given disk (none: no file API), a packet
// recorder, a fake ledger clock (holds, guards and the breaker), the IronOre deposits on the
// given grids, one unrelated building (so the building list reads) and the
// captured mining queue handlers.
function setup(opts) {
    opts = opts || {};
    var fs = opts.noFs ? null : (opts.fs || airfs.make());
    var H = fs ? harness.boot({ host: { air: fs.air } }) : harness.boot();
    // Mining logic tests, not the home gate: no zone-helper provider (epoch
    // null, no home hold), so a build waits on two empty reads on two ticks.
    // Each boot is a fresh Steward; restoreZone puts the helpers back.
    var restoreZone = ZG.degraded(H.Steward);
    var sent = AC.wire(H);
    var grids = opts.grids || [12];
    var depos = [];
    for (var i = 0; i < grids.length; i++) depos.push(Z.deposit({ name: 'IronOre', grid: grids[i] }));
    var z = H.zone.zone().deposits('IronOre', depos).buildQueue(0, 10);
    if (!opts.noOther) z.building(Z.building({ name: 'Woodcutter', grid: 99 }));
    var extra = opts.buildings || [];
    for (var j = 0; j < extra.length; j++) z.building(extra[j]);
    H.installZone(z);
    // Build and upgrade read the zone view, which needs a numeric viewed zone id.
    H.host.game.gi.mCurrentViewedZoneID = 1;
    H.settings.write('mining', settings(opts));
    // Runs before the module boots, e.g. to make the home player unreadable.
    if (opts.prep) opts.prep(H);

    var clock = { now: typeof opts.now === 'number' ? opts.now : T0 };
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

    var s = { H: H, fs: fs, z: z, sent: sent, clock: clock, builds: builds, handlers: handlers,
             tick: 0, restoreZone: restoreZone };
    s.path = fs ? holdPath(H) : null;
    s.ledgerPath = fs ? ledgerPath(H) : null;
    s.K = builds.buildKey(12);
    s.UK = builds.upgradeKey(12, 2);
    return s;
}

function ledgerPath(H) {
    var d = H.Steward.kernel.files.stewardDir('state');
    return d.dir.resolvePath('ledger.json').nativePath;
}

function holdPath(H) {
    var d = H.Steward.kernel.files.stewardDir('mining');
    return d.dir.resolvePath('holds.json').nativePath;
}

// The hold file on disk, parsed, or null when there is none.
function holdFile(s) {
    var keys = Object.keys(s.fs.disk).filter(function (k) { return /\/mining\/holds\.json$/.test(k); });
    if (keys.length === 0) return null;
    return JSON.parse(s.fs.disk[keys[0]]);
}

// The stub's home player id (tests/stubs/host.js fills GetPlayerId with it).
var PID = '1';

// One player's partition of the hold file; a player with no hold and no
// guard is left out of the file and reads as empty here.
function filePart(f, pid) {
    var p = f && f.players ? f.players[pid || PID] : null;
    return p || { holds: {}, built: {} };
}

// The copy of one player's holds in holds.json, by the older key.
function copyHolds(s, pid) {
    return filePart(holdFile(s), pid).holds;
}

function fileBuilt(s, pid) {
    return filePart(holdFile(s), pid).built;
}

// Switches the signed-in and home player to id: the next accessor call
// moves the hold store to that player's partition.
function switchPlayer(s, id) {
    var gi = s.H.host.game.gi;
    gi.mHomePlayer.GetPlayerId = function () { return id; };
    gi.mCurrentPlayer.GetPlayerId = function () { return id; };
}

// The mining holds in the send ledger on disk, as { until, sent, name } by
// ledger key.
function fileHolds(s) {
    var keys = Object.keys(s.fs.disk).filter(function (k) { return /\/state\/ledger\.json$/.test(k); });
    if (keys.length === 0) return {};
    var entries = JSON.parse(s.fs.disk[keys[0]]).entries;
    var out = {};
    Object.keys(entries).forEach(function (k) {
        var e = entries[k];
        if (e.owner !== 'mining') return;
        out[k] = { until: e.sentAt + e.holdMs, sent: e.sentAt, name: e.name };
    });
    return out;
}

// Runs one plan pass on the next scheduler tick and returns the mining queue
// entries it added.
function plan(s) {
    s.H.clearQueued();
    s.H.module('mining').plan({ zone: { isHome: true }, tick: ++s.tick });
    var out = s.H.queued().filter(function (e) { return /^mining\./.test(e.name); });
    s.H.clearQueued();
    return out;
}

// Two passes on two ticks: an empty grid is built on the second, once its
// vacancy chain confirms. Returns the second pass's entries.
function confirmPlan(s) {
    plan(s);
    return plan(s);
}

function named(entries, name) {
    return entries.filter(function (e) { return e.name === name; });
}

function logged(s, level, re) {
    return s.H.logs().filter(function (l) {
        return l.level === level && l.category === 'mining' && re.test(l.args.join(' '));
    });
}

function builds50(s) {
    return s.sent.actions.filter(function (a) { return a.id === 50; });
}

// Plans and runs the build of grid 12, then drives the attempt to its end.
function buildOnce(s, driveOpts) {
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1, 'one build queued');
    s.handlers['mining.buildMine'](b[0].params);
    return AC.drive(s.H, driveOpts);
}

function addMine(s, grid, extra) {
    var o = { name: 'IronMine', grid: grid };
    for (var k in extra) o[k] = extra[k];
    s.z.building(Z.building(o));
}

t.test('build: one action 50 whose hold is on disk before the host call', function () {
    var s = setup({ build: true });
    var gi = s.H.host.game.gi;
    var base = gi.SendServerAction;
    var atSend = null;
    var copyAtSend = null;
    gi.SendServerAction = function (id) {
        if (id === 50) {
            atSend = fileHolds(s);
            copyAtSend = holdFile(s);
        }
        return base.apply(this, arguments);
    };
    buildOnce(s, { onStep: function (n) { if (n === 2) addMine(s, 12); } });
    assert.deepStrictEqual(plain(builds50(s)),
        [{ id: 50, p1: 50, p2: 12, p3: 0, data: null }]);
    assert.strictEqual(s.K, 'build|home:1|12');
    assert.ok(atSend[s.K], 'hold written to the ledger before the send');
    assert.strictEqual(atSend[s.K].until, T0 + s.builds.HOLD_MS);
    assert.strictEqual(atSend[s.K].name, 'IronMine');
    assert.ok(copyAtSend && filePart(copyAtSend).holds['build|12'], 'its copy in holds.json before the send too');
    assert.strictEqual(filePart(copyAtSend).holds['build|12'].until, T0 + s.builds.HOLD_MS);
    assert.strictEqual(logged(s, 'log', /^placed IronMine on grid 12 \(IronOre\)$/).length, 1);
});

t.test('build: a verified build writes a v3 file with the guard; an unseen one writes none', function () {
    var s = setup({ build: true });
    buildOnce(s, { onStep: function (n) { if (n === 3) addMine(s, 12); } });
    var raw = holdFile(s);
    assert.strictEqual(raw.version, 3);
    assert.deepStrictEqual(Object.keys(raw.players), [PID], 'one partition, the home player');
    var f = filePart(raw);
    assert.deepStrictEqual(plain(f.holds), {}, 'hold cleared on verification');
    assert.deepStrictEqual(Object.keys(f.built), ['12']);
    assert.strictEqual(f.built['12'].name, 'IronMine');
    assert.strictEqual(f.built['12'].seen, T0);
    assert.strictEqual(s.builds.guarded(12), true);
    assert.strictEqual(s.builds.guardName(12), 'IronMine');
    assert.strictEqual(logged(s, 'log', /^grid 12: build guard set for IronMine$/).length, 1);

    var u = setup({ build: true });
    buildOnce(u);
    assert.deepStrictEqual(plain(fileBuilt(u)), {}, 'an unseen build sets no guard');
    assert.strictEqual(u.builds.guarded(12), false);
});

t.test('build: the send refuses while its grid is guarded', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    s.builds.markBuilt(12, 'IronMine');
    // The queue handler lifts a confirmed grid's guard; the send itself must
    // refuse while the guard stands.
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3]);
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 0, 'nothing sent');
    assert.ok(!fileHolds(s)[s.K], 'no hold kept');
    assert.strictEqual(logged(s, 'log', /^grid 12 holds a guarded building, nothing sent$/).length, 1);
});

t.test('build: the send lifts the guard it was queued against and sends', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    s.builds.markBuilt(12, 'IronMine');
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3], { name: 'IronMine', why: 'read empty' });
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 1, 'build sent');
    assert.strictEqual(logged(s, 'log', /^grid 12 build guard \(IronMine\) lifted: read empty$/).length, 1);
    assert.strictEqual(s.builds.guarded(12), false, 'guard lifted');
});

t.test('build: a send that returns false puts the lifted guard back', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    s.builds.markBuilt(12, 'IronMine');
    s.H.host.game.gi.SendServerAction = null;
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3], { name: 'IronMine', why: 'read empty' });
    AC.drive(s.H);
    assert.strictEqual(logged(s, 'log', /^grid 12 build guard \(IronMine\) lifted: read empty$/).length, 1);
    assert.strictEqual(logged(s, 'log', /^grid 12 build guard \(IronMine\) restored, send not confirmed$/).length, 1);
    assert.strictEqual(s.builds.guarded(12), true, 'guard back');
    assert.strictEqual(fileBuilt(s)['12'].name, 'IronMine', 'guard back on disk');
    assert.ok(fileHolds(s)[s.K], 'hold kept');
    assert.strictEqual(builds50(s).length, 0, 'no packet');
});

t.test('build: a send whose host call throws puts the lifted guard back', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    s.builds.markBuilt(12, 'IronMine');
    var tries = 0;
    s.H.host.game.gi.SendServerAction = function () {
        tries++;
        throw new Error('host down');
    };
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3], { name: 'IronMine', why: 'read empty' });
    AC.drive(s.H);
    assert.strictEqual(tries, 1);
    assert.strictEqual(logged(s, 'log', /^grid 12 build guard \(IronMine\) restored, send not confirmed$/).length, 1);
    assert.strictEqual(s.builds.guarded(12), true, 'guard back');
    assert.strictEqual(fileBuilt(s)['12'].name, 'IronMine', 'guard back on disk');
    assert.ok(fileHolds(s)[s.K], 'hold kept');
});

t.test('build: a guard that differs from the queued one refuses the send and stays', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    s.builds.markBuilt(12, 'IronMine');
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3], { name: 'OtherMine', why: 'read empty' });
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 0, 'nothing sent');
    assert.strictEqual(s.builds.guarded(12), true, 'guard kept');
    assert.strictEqual(logged(s, 'log', /^grid 12 holds a guarded building, nothing sent$/).length, 1);
});

t.test('build: a reload reads the guard back; a lift removes it from the file', function () {
    var s = setup({ build: true });
    s.builds.markBuilt(12, 'IronMine');
    var s2 = setup({ build: true, fs: s.fs });
    assert.strictEqual(s2.builds.guarded(12), true, 'guard read back');
    assert.strictEqual(logged(s2, 'log', /^read back 1 build guard\(s\), 1 player\(s\)$/).length, 1);
    assert.strictEqual(s2.builds.lift(12, 'test'), true);
    assert.deepStrictEqual(plain(fileBuilt(s2)), {});
    assert.strictEqual(s2.builds.guarded(12), false);
});

t.test('build: a hold that cannot be written sends nothing and keeps no hold', function () {
    var s = setup({ build: true });
    s.fs.fail.move[s.ledgerPath] = true;
    buildOnce(s);
    assert.strictEqual(builds50(s).length, 0);
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    assert.strictEqual(holdFile(s), null);
    assert.strictEqual(logged(s, 'warn', /could not write the send ledger for build\|home:1\|12, nothing sent/).length, 1);
});

t.test('build: an unseen build keeps its hold, counts a miss and is not queued again', function () {
    var s = setup({ build: true });
    buildOnce(s);
    assert.strictEqual(builds50(s).length, 1, 'retries 0: one send only');
    assert.ok(fileHolds(s)[s.K], 'hold stays on disk');
    assert.strictEqual(s.builds.breaker.snapshot().run, 1);
    assert.strictEqual(logged(s, 'warn', /IronMine on grid 12 was not seen after the build/).length, 1);
    s.clock.now += 29 * 60000;
    assert.strictEqual(named(confirmPlan(s), 'mining.buildMine').length, 0);
    assert.strictEqual(builds50(s).length, 1);
});

t.test('build: a reload reads the hold back and queues nothing for the grid', function () {
    var s = setup({ build: true });
    buildOnce(s);
    var s2 = setup({ build: true, fs: s.fs, now: T0 + 10 * 60000 });
    assert.ok(s2.builds.entries()[s2.K], 'hold read back');
    assert.strictEqual(s2.H.logs().filter(function (l) {
        return l.level === 'log' && l.category === 'ledger' &&
            /^read back 1 send ledger entry from .*state\/ledger\.json$/.test(l.args.join(' '));
    }).length, 1);
    assert.strictEqual(named(plan(s2), 'mining.buildMine').length, 0);
    assert.strictEqual(builds50(s2).length, 0);
});

t.test('build: a far-future hold is capped and an expired one pruned on load', function () {
    var probe = setup({ build: true });
    var fs = probe.fs;
    var now = T0 + 3600000;
    fs.disk[probe.path] = JSON.stringify({
        version: 1,
        holds: {
            'build|12': { until: now + 10 * 3600000, sent: now - 1000, name: 'IronMine' },
            'build|13': { until: now - 1, sent: now - 1800001, name: 'IronMine' }
        }
    });
    var s = setup({ build: true, fs: fs, now: now });
    assert.strictEqual(holdFile(s).version, 1, 'not rewritten before a player adopts it');
    var e = s.builds.entries();
    var k13 = s.builds.buildKey(13);
    assert.strictEqual(e[s.K].until, now + s.builds.HOLD_MS, 'capped to one hold from now');
    assert.ok(!e[k13], 'expired entry not kept');
    var onDisk = fileHolds(s);
    assert.strictEqual(onDisk[s.K].until, now + s.builds.HOLD_MS);
    assert.ok(!onDisk[k13], 'expired entry not moved to the ledger');
    assert.strictEqual(copyHolds(s)['build|12'].until, now + s.builds.HOLD_MS, 'the copy keeps it');
    assert.ok(!copyHolds(s)['build|13'], 'expired entry pruned from the file');
    assert.strictEqual(holdFile(s).version, 3, 'a version 1 file is rewritten as version 3');
    assert.deepStrictEqual(plain(fileBuilt(s)), {});
});

t.test('build: after 30 min an empty, readable grid gets exactly one new send and hold', function () {
    var s = setup({ build: true });
    buildOnce(s);
    s.clock.now += s.builds.HOLD_MS + 1000;
    buildOnce(s);
    assert.strictEqual(builds50(s).length, 2, 'one new send after expiry');
    assert.strictEqual(fileHolds(s)[s.K].until, s.clock.now + s.builds.HOLD_MS);
    assert.strictEqual(logged(s, 'log', /build hold build\|home:1\|12 \(IronMine\) expired after 30 min/).length, 1);
});

t.test('build: after 30 min an unreadable building list sends nothing', function () {
    var s = setup({ build: true });
    buildOnce(s);
    s.clock.now += s.builds.HOLD_MS + 1000;
    var list = s.z.zone.mStreetDataMap.mBuildingContainer;
    list.splice(0, list.length);
    assert.strictEqual(named(plan(s), 'mining.buildMine').length, 0, 'the plan waits on the list');
    assert.strictEqual(builds50(s).length, 1, 'no send while the list is unreadable');
    var held = s.builds.entries()[s.K];
    assert.ok(!held || held.until <= s.clock.now, 'no unexpired hold');
});

t.test('build: after 30 min a mine on the grid drops the hold and queues nothing', function () {
    var s = setup({ build: true });
    buildOnce(s);
    s.clock.now += s.builds.HOLD_MS + 1000;
    addMine(s, 12);
    assert.strictEqual(plan(s).length, 0);
    assert.ok(!fileHolds(s)[s.K], 'hold dropped from the file');
    assert.strictEqual(s.builds.breaker.snapshot().run, 0, 'the late sighting closes the run');
    assert.strictEqual(builds50(s).length, 1);
});

t.test('build: the mine seen within the window verifies and clears the hold', function () {
    var s = setup({ build: true });
    s.builds.breaker.miss();
    buildOnce(s, { onStep: function (n) { if (n === 3) addMine(s, 12); } });
    assert.ok(!fileHolds(s)[s.K], 'hold removed from the file');
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    var b = s.builds.breaker.snapshot();
    assert.strictEqual(b.open, false);
    assert.strictEqual(b.run, 0);
    assert.strictEqual(logged(s, 'log', /^IronMine on grid 12 seen, build hold cleared$/).length, 1);
});

// The upgrade fixture: IronMine level 1 on grid 12, target level 2, and a
// recording UpgradeBuildingOnGridPosition stub.
function upgradeSetup() {
    var mine = { name: 'IronMine', grid: 12, level: 1, upgradable: true, upgrading: false };
    var s = setup({ upgrade: true, buildings: [Z.building(mine)] });
    s.mine = mine;
    s.calls = [];
    s.H.host.game.zone.UpgradeBuildingOnGridPosition = function (g) {
        s.calls.push({ grid: g, file: holdFile(s) });
    };
    return s;
}

function upgradeOnce(s, driveOpts) {
    var u = named(plan(s), 'mining.upgradeMine');
    assert.strictEqual(u.length, 1, 'one upgrade queued');
    assert.deepStrictEqual(plain(u[0].params).slice(0, 3), [12, 'IronMine', 2]);
    // The plan pass guards every standing mine; what the upgrade adds on top
    // is compared against this.
    s.guardsBefore = plain(s.builds.builtEntries());
    s.handlers['mining.upgradeMine'](u[0].params);
    return AC.drive(s.H, driveOpts);
}

t.test('upgrade: one host call with the hold on disk first, verified on upgrading', function () {
    var s = upgradeSetup();
    upgradeOnce(s, { onStep: function (n) { if (n === 2) s.mine.upgrading = true; } });
    assert.strictEqual(s.calls.length, 1);
    assert.strictEqual(s.calls[0].grid, 12);
    assert.ok(s.calls[0].file && filePart(s.calls[0].file).holds['upgrade|12|2'], 'hold written before the call');
    assert.strictEqual(logged(s, 'log', /^upgrading IronMine on grid 12 to level 2$/).length, 1);
    assert.ok(!fileHolds(s)[s.UK], 'verified: hold cleared');
    assert.strictEqual(logged(s, 'log', /upgrade to level 2 seen, hold cleared/).length, 1);
    assert.deepStrictEqual(plain(s.builds.builtEntries()), s.guardsBefore, 'an upgrade writes no guard');
});

t.test('upgrade: a second handler call 2 s after the first sends nothing', function () {
    var s = upgradeSetup();
    var u = named(plan(s), 'mining.upgradeMine');
    s.handlers['mining.upgradeMine'](u[0].params);
    AC.drive(s.H, { max: 1 });
    s.clock.now += 2000;
    s.handlers['mining.upgradeMine'](u[0].params);
    AC.drive(s.H);
    assert.strictEqual(s.calls.length, 1, 'the observed double is gone');
    assert.strictEqual(logged(s, 'debug', /refused: pending: /).length, 1, 'the ledger refuses the second');
    assert.ok(fileHolds(s)[s.UK], 'the refused second call keeps the hold');
});

t.test('upgrade: unseen keeps the hold; after 30 min one new call, or none when unreadable or reached', function () {
    var s = upgradeSetup();
    upgradeOnce(s);
    assert.strictEqual(s.calls.length, 1);
    assert.ok(fileHolds(s)[s.UK], 'hold stays');
    assert.strictEqual(s.builds.breaker.snapshot().run, 1);
    assert.strictEqual(logged(s, 'warn', /upgrade to level 2 was not seen/).length, 1);
    s.clock.now += 10 * 60000;
    assert.strictEqual(named(plan(s), 'mining.upgradeMine').length, 0, 'held within 30 min');

    s.clock.now += s.builds.HOLD_MS;
    upgradeOnce(s);
    assert.strictEqual(s.calls.length, 2, 'one new call after expiry');
    assert.strictEqual(fileHolds(s)[s.UK].until, s.clock.now + s.builds.HOLD_MS);

    // Expired again, but the upgrade state cannot be read: nothing goes out.
    s.clock.now += s.builds.HOLD_MS + 1000;
    var b = s.z.zone.GetBuildingFromGridPosition(12);
    delete b.IsUpgradeInProgress;
    assert.strictEqual(named(plan(s), 'mining.upgradeMine').length, 0, 'the plan skips an unread upgrade state');
    assert.strictEqual(s.calls.length, 2, 'unreadable upgrade state sends nothing');

    // The level arrives: the plan drops any hold for it and queues nothing.
    s.mine.level = 2;
    assert.strictEqual(plan(s).length, 0);
    assert.ok(!fileHolds(s)[s.UK]);
});

t.test('upgrade: a held grid that reads upgrading drops its hold', function () {
    var s = upgradeSetup();
    upgradeOnce(s);
    assert.ok(fileHolds(s)[s.UK]);
    s.mine.upgrading = true;
    s.clock.now += 60000;
    assert.strictEqual(plan(s).length, 0);
    assert.ok(!fileHolds(s)[s.UK], 'upgrade in progress is the effect');
    assert.strictEqual(s.builds.breaker.snapshot().run, 0);
});

t.test('upgrade: a host that returns false sends nothing, drops the hold and counts no miss', function () {
    var s = upgradeSetup();
    s.H.host.game.zone.UpgradeBuildingOnGridPosition = function (g) {
        s.calls.push({ grid: g });
        return false;
    };
    upgradeOnce(s);
    assert.strictEqual(s.calls.length, 1);
    assert.ok(!fileHolds(s)[s.UK], 'a refused send holds nothing');
    assert.strictEqual(s.builds.breaker.snapshot().run, 0, 'no miss for a send that never left');
    assert.strictEqual(logged(s, 'warn', /holding the grid for 30 min|was not seen/).length, 0);
    assert.strictEqual(named(plan(s), 'mining.upgradeMine').length, 1, 'queued again, no hold');
});

t.test('upgrade: a held grid that waits for a command keeps its hold', function () {
    var s = upgradeSetup();
    s.mine.waitForCommand = false;
    s.z.zone.GetBuildingFromGridPosition(12).IsWaitForCommand = function () {
        return s.mine.waitForCommand;
    };
    upgradeOnce(s);
    assert.ok(fileHolds(s)[s.UK], 'unseen send holds the grid');
    var run = s.builds.breaker.snapshot().run;
    s.mine.waitForCommand = true;
    s.clock.now += 60000;
    assert.strictEqual(plan(s).length, 0);
    assert.ok(fileHolds(s)[s.UK], 'a waiting flag is no proof the upgrade runs');
    assert.strictEqual(s.builds.breaker.snapshot().run, run);
});

t.test('build: a throwing send fails, keeps the hold, counts no miss and is not resent', function () {
    var s = setup({ build: true });
    var tries = 0;
    s.H.host.game.gi.SendServerAction = function () {
        tries++;
        throw new Error('host down');
    };
    buildOnce(s);
    assert.strictEqual(tries, 1);
    assert.ok(fileHolds(s)[s.K], 'hold stays');
    assert.strictEqual(s.builds.breaker.snapshot().run, 0, 'no miss for a failed send');
    assert.strictEqual(logged(s, 'warn', /build IronMine 12 failed: send failed/).length, 1);
    s.clock.now += 60000;
    assert.strictEqual(named(plan(s), 'mining.buildMine').length, 0);
    assert.strictEqual(tries, 1);
});

t.test('breaker: 5 unseen builds open it; plan waits for the probe; buff breaker untouched', function () {
    var s = setup({ build: true, grids: [12, 13, 14, 15, 16] });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 5);
    for (var i = 0; i < b.length; i++) s.handlers['mining.buildMine'](b[i].params);
    AC.drive(s.H, { max: 200 });
    assert.strictEqual(builds50(s).length, 5);
    assert.strictEqual(s.builds.breaker.snapshot().open, true);
    assert.strictEqual(logged(s, 'warn', /^build breaker open: 5 /).length, 1);

    // Fresh work: two empty deposits and a mine to upgrade.
    var depos = [];
    var grids = [12, 13, 14, 15, 16, 17, 18, 20];
    for (var j = 0; j < grids.length; j++) depos.push(Z.deposit({ name: 'IronOre', grid: grids[j] }));
    s.z.deposits('IronOre', depos);
    addMine(s, 20, { level: 1, upgradable: true, upgrading: false });
    s.H.settings.write('mining', settings({ build: true, upgrade: true }));

    s.clock.now += 60000;
    assert.strictEqual(plan(s).length, 0, 'open breaker: no build or upgrade');

    s.clock.now += 5 * 60000;
    var probe = plan(s);
    assert.strictEqual(probe.length, 1, 'one probe after the cooldown');
    assert.strictEqual(probe[0].name, 'mining.buildMine');
    assert.strictEqual(plan(s).length, 0, 'the probe is spent');

    var buff = s.H.Steward.modules.mining.buffBreaker.snapshot();
    assert.strictEqual(buff.open, false);
    assert.strictEqual(buff.run, 0);
});

t.test('breaker: an unreadable zone, list or deposit read spends no probe', function () {
    var s = setup({ build: true, grids: [12, 13, 14, 15, 16] });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 5);
    for (var i = 0; i < b.length; i++) s.handlers['mining.buildMine'](b[i].params);
    AC.drive(s.H, { max: 200 });
    assert.strictEqual(s.builds.breaker.snapshot().open, true);

    // Fresh deposits the probe could build on, past the probe cooldown.
    var depos = [];
    var grids = [12, 13, 14, 15, 16, 17, 18];
    for (var j = 0; j < grids.length; j++) depos.push(Z.deposit({ name: 'IronOre', grid: grids[j] }));
    s.z.deposits('IronOre', depos);
    s.clock.now += 6 * 60000;

    var gi = s.H.host.game.gi;
    gi.mCurrentViewedZoneID = null;
    assert.strictEqual(plan(s).length, 0, 'unreadable zone view');
    gi.mCurrentViewedZoneID = 1;

    var sdm = s.z.zone.mStreetDataMap;
    var listFn = sdm.GetBuildings_vector;
    sdm.GetBuildings_vector = function () { throw new Error('gone'); };
    assert.strictEqual(plan(s).length, 0, 'unreadable building list');
    sdm.GetBuildings_vector = listFn;

    var byType = sdm.getDeposits_vectorByType;
    sdm.getDeposits_vectorByType = function () { throw new Error('gone'); };
    assert.strictEqual(plan(s).length, 0, 'unreadable deposits');
    sdm.getDeposits_vectorByType = byType;

    // The unreadable passes broke every vacancy chain, so the probe needs
    // its two empty reads again.
    var probe = confirmPlan(s);
    assert.strictEqual(probe.length, 1, 'the probe is still there');
    assert.strictEqual(probe[0].name, 'mining.buildMine');
    assert.strictEqual(plan(s).length, 0, 'and spent now');
});

t.test('no file API: plan still queues, the handler sends nothing', function () {
    var s = setup({ build: true, noFs: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    s.handlers['mining.buildMine'](b[0].params);
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 0);
    assert.deepStrictEqual(plain(s.builds.entries()), {});
});

// autoTSO running in this client: a fresh aQueue.last holds the gate.
function holdGate(s) {
    s.H.ctx.aQueue = { queue: [], last: s.H.Steward.kernel.now() };
    // The detector caches its answer (the plan pass already asked), so it is
    // told to look again.
    s.H.Steward.kernel.foreign.check();
}

// drunkenMiner publishes its runtime on window and is busy with a build run.
function holdDrunkenMiner(s) {
    s.H.ctx.window = { TSO_DrunkenMiner: {
        apiVersion: 2,
        runs: { build: { active: true, grids: [12] }, upgrade: { active: false } },
        sender: { items: [] }, stopWatch: {}, receipts: { build: {}, upgrade: {}, stop: {} }
    } };
    s.H.Steward.kernel.foreign.check();
}

t.test('build and upgrade wait while another script runs: nothing queued, held, or written', function () {
    var s = setup({ build: true, upgrade: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    holdGate(s);
    assert.strictEqual(s.H.Steward.kernel.foreign.held() !== null, true, 'gate is held');
    var p = b[0].params;
    assert.strictEqual(s.builds.build(p[0], p[1], p[2], p[3]), true);
    assert.strictEqual(s.builds.upgrade(12, 'IronMine', 2), true);
    AC.drive(s.H);
    assert.strictEqual(s.sent.actions.length, 0, 'no packet');
    assert.strictEqual(holdFile(s), null, 'no hold file written');
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    assert.strictEqual(logged(s, 'log', /^mine builds and upgrades wait: autoTSO is running$/).length, 1,
        'one line for both calls');
});

t.test('build goes out again once the gate is open', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    holdGate(s);
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3]);
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 0);
    // The override opens the gate while the script keeps running.
    s.H.settings.write('foreign', { allowAutoTSO: true });
    assert.strictEqual(s.H.Steward.kernel.foreign.held(), null);
    s.builds.build(p[0], p[1], p[2], p[3]);
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 1);
});

t.test('build and upgrade wait while drunkenMiner is busy: nothing queued, held, or written', function () {
    var s = setup({ build: true, upgrade: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    holdDrunkenMiner(s);
    var p = b[0].params;
    assert.strictEqual(s.builds.build(p[0], p[1], p[2], p[3]), true);
    assert.strictEqual(s.builds.upgrade(12, 'IronMine', 2), true);
    AC.drive(s.H);
    assert.strictEqual(s.sent.actions.length, 0, 'no packet');
    assert.strictEqual(holdFile(s), null, 'no hold file written');
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    assert.strictEqual(logged(s, 'log', /^mine builds and upgrades wait: drunkenMiner is running$/).length, 1,
        'one line for both calls');
});

t.test('the drunkenMiner override opens the build gate', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    holdDrunkenMiner(s);
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3]);
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 0);
    s.H.settings.write('foreign', { allowDrunkenMiner: true });
    assert.strictEqual(s.H.Steward.kernel.foreign.held(s.H.Steward.ForeignHold.Building), null);
    s.builds.build(p[0], p[1], p[2], p[3]);
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 1);
});

// A hold file on the disk of a fresh setup, then a second boot on that disk.
function withFile(body, opts) {
    var probe = setup({ build: true });
    probe.fs.disk[probe.path] = JSON.stringify(body);
    opts = opts || {};
    opts.build = true;
    opts.fs = probe.fs;
    return setup(opts);
}

function unreadablePlayer(H) {
    H.host.game.gi.mHomePlayer = { GetPlayerId: undefined };
}

var V2_BODY = {
    version: 2,
    holds: { 'build|12': { until: T0 + 10 * 60000, sent: T0 - 1000, name: 'IronMine' } },
    built: { '13': { name: 'IronMine', seen: T0 - 5000 } }
};

t.test('mining-builds: a version 2 file is read and adopted by the first readable player, rewritten as version 3', function () {
    var s = withFile(V2_BODY);
    assert.strictEqual(holdFile(s).version, 2, 'not rewritten on load');
    assert.ok(s.builds.entries()[s.K], 'hold adopted');
    assert.strictEqual(s.builds.guarded(13), true, 'guard adopted');
    var f = holdFile(s);
    assert.strictEqual(f.version, 3);
    assert.deepStrictEqual(Object.keys(f.players), [PID]);
    assert.strictEqual(f.players[PID].holds['build|12'].name, 'IronMine');
    assert.deepStrictEqual(plain(f.players[PID].built), { '13': { name: 'IronMine', seen: T0 - 5000 } });
    assert.strictEqual(logged(s, 'log', /^build holds and guards of the version 2 file adopted for player 1$/).length, 1);
    assert.strictEqual(logged(s, 'log', /^read back 1 build guard\(s\), version 2 file$/).length, 1);
});

t.test('mining-builds: a version 1 file is adopted as well', function () {
    var s = withFile({
        version: 1,
        holds: { 'upgrade|12|2': { until: T0 + 60000, sent: T0 - 1000, name: 'IronMine' } }
    });
    assert.ok(s.builds.held(s.UK), 'hold adopted');
    assert.ok(s.builds.entries()[s.UK], 'into the send ledger');
    assert.strictEqual(s.builds.guarded(12), false, 'a version 1 file has no guards');
    var f = holdFile(s);
    assert.strictEqual(f.version, 3);
    assert.ok(f.players[PID].holds['upgrade|12|2']);
    assert.deepStrictEqual(plain(f.players[PID].built), {});
    assert.strictEqual(logged(s, 'log', /^build holds and guards of the version 1 file adopted for player 1$/).length, 1);
});

t.test('mining-builds: holds and guards of player A are invisible to player B and kept in the file', function () {
    var s = setup({ build: true });
    buildOnce(s);                                   // unseen: A keeps the hold
    s.builds.markBuilt(14, 'IronMine');
    switchPlayer(s, 2);
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    assert.deepStrictEqual(plain(s.builds.builtEntries()), {});
    assert.strictEqual(s.builds.held(s.builds.buildKey(12)), false);
    assert.strictEqual(s.builds.guarded(14), false);
    assert.strictEqual(s.builds.guardName(14), null);
    assert.strictEqual(s.builds.seen(s.builds.buildKey(12), 'x'), false, 'B cannot clear A\'s hold');
    assert.strictEqual(s.builds.lift(14, 'test'), false, 'B cannot lift A\'s guard');
    s.builds.markBuilt(15, 'IronMine');
    var f = holdFile(s);
    assert.ok(f.players['1'].holds['build|12'], 'A\'s hold kept');
    assert.strictEqual(f.players['1'].built['14'].name, 'IronMine', 'A\'s guard kept');
    assert.ok(!f.players['1'].built['15']);
    assert.deepStrictEqual(Object.keys(f.players['2'].built), ['15']);
    assert.deepStrictEqual(plain(f.players['2'].holds), {});
    switchPlayer(s, 1);
    assert.strictEqual(s.builds.held(s.builds.buildKey(12)), true);
    assert.strictEqual(s.builds.guarded(14), true);
    assert.strictEqual(s.builds.guarded(15), false);
});

t.test('mining-builds: no readable home player id sends nothing and guards every grid', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    unreadablePlayer(s.H);
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3]);
    AC.drive(s.H);
    assert.strictEqual(builds50(s).length, 0, 'nothing sent');
    assert.strictEqual(holdFile(s), null, 'nothing written');
    assert.strictEqual(s.builds.guarded(12), true);
    assert.strictEqual(s.builds.guarded(4242), true, 'every grid');
    assert.strictEqual(s.builds.held(s.builds.buildKey(12)), true);
    assert.strictEqual(s.builds.markBuilt(12, 'IronMine'), false);
    assert.strictEqual(s.builds.guardName(12), null);
    assert.strictEqual(s.builds.lift(12, 'test'), false);
    assert.strictEqual(s.builds.seen(s.builds.buildKey(12), 'x'), false);
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    assert.deepStrictEqual(plain(s.builds.builtEntries()), {});
});

t.test('mining-builds: a player change without reload switches the partition', function () {
    var s = setup({ build: true });
    s.builds.markBuilt(12, 'IronMine');
    switchPlayer(s, 2);
    assert.strictEqual(s.builds.guarded(12), false, 'B has no guard on 12');
    s.builds.markBuilt(13, 'IronMine');
    switchPlayer(s, 1);
    assert.strictEqual(s.builds.guarded(12), true);
    assert.strictEqual(s.builds.guarded(13), false);

    // A reload reads both partitions back.
    var s2 = setup({ build: true, fs: s.fs });
    assert.strictEqual(s2.builds.guarded(12), true);
    assert.strictEqual(logged(s2, 'log', /^read back 2 build guard\(s\), 2 player\(s\)$/).length, 1);
    switchPlayer(s2, 2);
    assert.strictEqual(s2.builds.guarded(12), false);
    assert.strictEqual(s2.builds.guarded(13), true);
});

t.test('mining-builds: the legacy body is not lost while no player id is readable', function () {
    var s = withFile(V2_BODY, { prep: unreadablePlayer });
    var before = s.fs.disk[s.path];
    assert.deepStrictEqual(plain(s.builds.entries()), {});
    assert.strictEqual(s.builds.guarded(12), true);
    assert.strictEqual(s.builds.held(s.builds.buildKey(12)), true);
    assert.strictEqual(s.builds.markBuilt(14, 'IronMine'), false);
    plan(s);
    assert.strictEqual(s.fs.disk[s.path], before, 'file unchanged on disk');

    s.H.host.game.gi.mHomePlayer = {};               // the stub fills id 1
    assert.ok(s.builds.entries()[s.builds.buildKey(12)], 'adopted once the id reads');
    assert.strictEqual(holdFile(s).version, 3);
    assert.strictEqual(filePart(holdFile(s)).built['13'].name, 'IronMine');
});

t.test('mining-builds: a verify after a player switch drops the hold in the sending player\'s partition', function () {
    // B already holds grid 12 and guards grid 40 on its own island.
    var s = withFile({
        version: 3,
        players: { '2': {
            holds: { 'build|12': { until: T0 + 10 * 60000, sent: T0 - 1000, name: 'IronMine' } },
            built: { '40': { name: 'StoneMine', seen: T0 - 1000 } }
        } }
    });
    buildOnce(s, { onStep: function (n) {
        if (n === 2) {
            switchPlayer(s, 2);
            s.builds.entries();                     // moves the store to B
        }
        if (n === 3) addMine(s, 12);
    } });
    assert.strictEqual(builds50(s).length, 1, 'sent as A');
    var f = holdFile(s);
    assert.deepStrictEqual(plain(f.players['1'].holds), {}, 'A\'s hold dropped');
    assert.strictEqual(f.players['1'].built['12'].name, 'IronMine', 'A\'s guard set');
    assert.ok(f.players['2'].holds['build|12'], 'B\'s hold untouched');
    assert.deepStrictEqual(Object.keys(f.players['2'].built), ['40'], 'B gets no guard');
    assert.strictEqual(s.builds.guarded(12), false, 'B is current');
    switchPlayer(s, 1);
    assert.strictEqual(s.builds.guarded(12), true);
});

t.test('mining-builds: a failed send after a player switch restores the guard into the sending partition', function () {
    var s = setup({ build: true });
    var b = named(confirmPlan(s), 'mining.buildMine');
    assert.strictEqual(b.length, 1);
    s.builds.markBuilt(12, 'IronMine');
    s.H.host.game.gi.SendServerAction = function () {
        switchPlayer(s, 2);
        s.builds.guarded(12);                       // moves the store to B
        throw new Error('host down');
    };
    var p = b[0].params;
    s.builds.build(p[0], p[1], p[2], p[3], { name: 'IronMine', why: 'read empty' });
    AC.drive(s.H);
    assert.strictEqual(logged(s, 'log', /^grid 12 build guard \(IronMine\) restored, send not confirmed$/).length, 1);
    assert.strictEqual(s.builds.guarded(12), false, 'not restored into B');
    assert.deepStrictEqual(plain(fileBuilt(s, '2')), {});
    assert.strictEqual(fileBuilt(s, '1')['12'].name, 'IronMine', 'restored into A on disk');
    assert.ok(copyHolds(s, '1')['build|12'], 'A keeps the hold');
    assert.ok(fileHolds(s)[s.builds.buildKey(12, '1')], 'in the send ledger');
    switchPlayer(s, 1);
    assert.strictEqual(s.builds.guarded(12), true);
});

var GUARD_LINE = /^grid 12: build guard set for /;

t.test('mining-builds: an unreadable name leaves a standing guard alone', function () {
    var s = setup();
    s.builds.markBuilt(12, 'IronMine');
    var before = plain(s.builds.builtEntries());
    s.clock.now += 60000;
    delete s.fs.disk[s.path];                        // any rewrite would show
    assert.strictEqual(s.builds.markBuilt(12, ''), true);
    assert.strictEqual(s.builds.markBuilt(12, null), true);
    assert.deepStrictEqual(plain(s.builds.builtEntries()), before, 'name and seen unchanged');
    assert.strictEqual(logged(s, 'log', GUARD_LINE).length, 1);
    assert.strictEqual(holdFile(s), null, 'nothing written');
});

t.test('mining-builds: an unreadable name guards a new grid with the placeholder', function () {
    var s = setup();
    assert.strictEqual(s.builds.markBuilt(12, ''), true);
    assert.strictEqual(s.builds.guardName(12), 'unnamed building');
    assert.strictEqual(fileBuilt(s)['12'].name, 'unnamed building');
    assert.strictEqual(logged(s, 'log', GUARD_LINE).length, 1);
    delete s.fs.disk[s.path];
    assert.strictEqual(s.builds.markBuilt(12, ''), true);
    assert.strictEqual(logged(s, 'log', GUARD_LINE).length, 1, 'no second line');
    assert.strictEqual(holdFile(s), null, 'no second write');
});

t.test('mining-builds: a stored placeholder is renamed once by the next readable name', function () {
    var s = withFile({
        version: 3,
        players: { '1': {
            holds: {},
            built: { '12': { name: 'unnamed building', seen: T0 - 1000 } }
        } }
    });
    s.builds.markBuilt(12, '');
    assert.strictEqual(s.builds.guardName(12), 'unnamed building');
    assert.strictEqual(logged(s, 'log', GUARD_LINE).length, 0);
    s.builds.markBuilt(12, 'IronMine');
    assert.strictEqual(s.builds.guardName(12), 'IronMine');
    assert.strictEqual(fileBuilt(s)['12'].name, 'IronMine');
    assert.strictEqual(logged(s, 'log', GUARD_LINE).length, 1);
    s.builds.markBuilt(12, '');
    assert.strictEqual(s.builds.guardName(12), 'IronMine');
    assert.strictEqual(logged(s, 'log', GUARD_LINE).length, 1);
});
