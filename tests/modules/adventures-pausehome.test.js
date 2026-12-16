'use strict';

// The trip home after a problem pause (setting pauseHome). With the setting
// on, a run that pauses on a problem while the adventure island is viewed
// sends the client home once: a visit at once, one more after away's JUMP_MS
// and a give-up JUMP_RETRY_MS after it began. The run stays Paused with its
// reason and message; Resume clears the record and does not travel back. The
// record lives on the run, so a reload carries on within the same bound.

var t = require('../runner');
var AC = require('../stubs/actions');
var W = require('../stubs/adventures');

var assert = t.assert;

var HOME = W.HOME;
var ZONE = W.ZONE;
var LOADOUT = W.LOADOUT;
var WAVE = 'C:/b/w1.txt';
var KEYS = { '1.1': true, '1.2': true };
var PASS_MS = 10000;
var MIN = 60000;

var plain = W.plain;
var writeJson = W.writeJson;
var tick = W.tick;

function gen(uid, name, grid) {
    return AC.general({ uid: uid, name: name, grid: grid, army: {} });
}

function countVisits(w) {
    var visit = w.gi.visitZone;
    w.visits = [];
    w.gi.visitZone = function (id) {
        w.visits.push({ id: id, t: w.t });
        return visit.apply(this, arguments);
    };
}

// The run on the adventure island, the island viewed, the setting on unless
// o.setting says otherwise (a stored value, or undefined for none).
function world(o) {
    o = o || {};
    var g1 = gen('1.1', 'Anna', 10);
    var w = W.world({ home: true, generals: [g1], free: { Rifle: 20 } });
    w.g1 = g1;
    writeJson(w.fs, LOADOUT, { '1.1': { grid: 10, army: { Rifle: 5 } } });
    writeJson(w.fs, WAVE, { '1.1': { grid: 10, target: 100, army: { Rifle: 5 }, order: 1, name: 'Anna' } });
    w.gi = w.H.host.game.gi;
    countVisits(w);
    if (o.fs) w.fs = o.fs;
    var setting = o.setting === undefined && !('setting' in o) ? true : o.setting;
    var cfg = { lastDir: '' };
    if (setting !== undefined) cfg.pauseHome = setting;
    w.S.kernel.settings.write('adventures', cfg);
    var r = w.st.newRun({
        id: 42, templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', zoneId: ZONE,
        paths: [WAVE], loadoutPath: LOADOUT, loadoutKeys: KEYS, waveIndex: 0, speedBuff: '',
        step: w.S.RunStep.Muster
    });
    w.st.begin({
        templateId: 't1', label: 'Black Knights', adventure: 'BlackKnights', count: 1, ended: false,
        requested: w.t, finished: 0
    }, r);
    if (o.home !== true) {
        w.adventures = [{ adventureName: 'BlackKnights', zoneID: ZONE }];
        w.lists[HOME].length = 0;
        w.place(g1, ZONE);
        w.frees[ZONE] = {};
        w.gi.visitZone(ZONE);
    }
    w.visits.length = 0;
    return w;
}

function homeVisits(w) {
    return w.visits.filter(function (v) { return v.id === HOME; }).length;
}

function logCount(w, re) {
    return w.H.logs().filter(function (l) { return l.category === 'adventures' && re.test(l.args.join(' ')); }).length;
}

function ticks(w, ms) {
    var end = w.t + ms;
    while (w.t < end) {
        w.t += PASS_MS;
        tick(w);
    }
}

t.test('pause home: a pack failure on the island goes home once, the run stays paused', function () {
    var w = world();
    w.st.pause(w.S.RunPause.PackFailed, 'troops left behind');
    var rec = w.st.run().pauseHome;
    assert.strictEqual(rec.reason, w.S.RunPause.PackFailed);
    assert.strictEqual(rec.visits, 0);
    assert.strictEqual(homeVisits(w), 0, 'pausing sends nothing');
    w.t += PASS_MS;
    tick(w);
    assert.strictEqual(homeVisits(w), 1);
    assert.strictEqual(logCount(w, /returning home \(PackFailed\), visiting zone/), 1);
    w.t += PASS_MS;
    tick(w);
    var r = w.st.run();
    assert.strictEqual(r.pauseHome, null);
    assert.strictEqual(logCount(w, /home loaded; home modules resume/), 1);
    assert.strictEqual(r.status, w.S.RunStatus.Paused);
    assert.strictEqual(r.pause.reason, w.S.RunPause.PackFailed);
    assert.strictEqual(r.pause.message, 'troops left behind');
    assert.strictEqual(homeVisits(w), 1);
});

t.test('pause home: any problem reason travels', function () {
    var w = world();
    w.st.pause(w.S.RunPause.AttackRefused, 'refused');
    ticks(w, 2 * PASS_MS);
    assert.strictEqual(homeVisits(w), 1);
    assert.strictEqual(w.st.run().pauseHome, null);
});

t.test('pause home: off only for a stored false', function () {
    var w = world({ setting: false });
    w.st.pause(w.S.RunPause.PackFailed, 'x');
    assert.strictEqual(w.st.run().pauseHome, null);
    ticks(w, 5 * MIN);
    assert.strictEqual(homeVisits(w), 0);
});

t.test('pause home: on by default and for a stored value that is not false', function () {
    [undefined, true, 'false', 0, null].forEach(function (v) {
        var w = world({ setting: v });
        w.st.pause(w.S.RunPause.PackFailed, 'x');
        assert.notStrictEqual(w.st.run().pauseHome, null, String(v));
    });
});

t.test('pause home: the user pause and a planned pause stay put', function () {
    [undefined, 'planned'].forEach(function (k) {
        var w = world();
        var reason = k === 'planned' ? w.S.RunPause.Planned : w.S.RunPause.User;
        w.st.pause(reason, 'x');
        assert.strictEqual(w.st.run().pauseHome, null);
        ticks(w, 5 * MIN);
        assert.strictEqual(homeVisits(w), 0);
    });
});

t.test('pause home: a pause while home is viewed needs no trip', function () {
    var w = world({ home: true });
    w.gi.visitZone(HOME);
    w.visits.length = 0;
    w.st.pause(w.S.RunPause.PackFailed, 'x');
    assert.strictEqual(w.st.run().pauseHome, null);
    ticks(w, 5 * MIN);
    assert.strictEqual(homeVisits(w), 0);
});

t.test('pause home: home never loads, two visits, one give-up, nothing after', function () {
    var w = world();
    w.auto.visit = false;
    var A = w.S.modules.adventures.away;
    w.st.pause(w.S.RunPause.PackFailed, 'x');
    ticks(w, A.JUMP_RETRY_MS + 2 * PASS_MS);
    assert.strictEqual(homeVisits(w), 2);
    assert.strictEqual(w.visits[1].t - w.visits[0].t >= A.JUMP_MS, true);
    assert.strictEqual(logCount(w, /home not loaded within/), 1);
    assert.strictEqual(w.st.run().pauseHome, null);
    assert.strictEqual(w.st.run().status, w.S.RunStatus.Paused);
    ticks(w, 30 * MIN);
    assert.strictEqual(homeVisits(w), 2);
    assert.strictEqual(logCount(w, /home not loaded within/), 1);
});

t.test('pause home: pause on an already paused run does not re-arm a finished attempt', function () {
    var w = world();
    w.st.pause(w.S.RunPause.PackFailed, 'x');
    ticks(w, 2 * PASS_MS);
    assert.strictEqual(w.st.run().pauseHome, null);
    w.st.pause(w.S.RunPause.AttackRefused, 'y');
    assert.strictEqual(w.st.run().pauseHome, null);
    w.gi.visitZone(ZONE);
    w.visits.length = 0;
    ticks(w, 5 * MIN);
    assert.strictEqual(homeVisits(w), 0);
});

t.test('pause home: pause on an already paused run keeps a running attempt', function () {
    var w = world();
    w.auto.visit = false;
    w.st.pause(w.S.RunPause.PackFailed, 'x');
    ticks(w, 2 * PASS_MS);
    var rec = plain(w.st.run().pauseHome);
    w.st.pause(w.S.RunPause.AttackRefused, 'y');
    assert.deepStrictEqual(plain(w.st.run().pauseHome), rec);
});

t.test('pause home: Resume clears the record, a new problem pause travels again', function () {
    var w = world();
    w.auto.visit = false;
    w.st.pause(w.S.RunPause.PackFailed, 'x');
    ticks(w, 2 * PASS_MS);
    assert.notStrictEqual(w.st.run().pauseHome, null);
    w.st.resume();
    assert.strictEqual(w.st.run().pauseHome, null);
    w.auto.visit = true;
    w.gi.visitZone(ZONE);
    w.visits.length = 0;
    w.st.pause(w.S.RunPause.AttackRefused, 'again');
    assert.notStrictEqual(w.st.run().pauseHome, null);
    ticks(w, 2 * PASS_MS);
    assert.strictEqual(homeVisits(w), 1);
});

t.test('pause home: reload keeps the record and the bound, drops it off a paused run', function () {
    var w = world();
    w.auto.visit = false;
    w.st.pause(w.S.RunPause.PackFailed, 'x');
    ticks(w, 2 * PASS_MS);
    var since = w.st.run().pauseHome.since;

    var w2 = W.world({ home: true, fs: w.fs });
    w2.st.load();
    assert.strictEqual(w2.st.run().pauseHome.since, since);
    assert.strictEqual(w2.st.run().pauseHome.reason, w.S.RunPause.PackFailed);

    var A = w.S.modules.adventures.away;
    var data = JSON.parse(w.fs.disk[W.RUN_FILE]);
    data.run.pauseHome.since = w.t - A.JUMP_RETRY_MS - 1;
    w.fs.disk[W.RUN_FILE] = JSON.stringify(data);
    var w3 = W.world({ home: true, fs: w.fs });
    w3.st.load();
    w3.gi = w3.H.host.game.gi;
    countVisits(w3);
    w3.gi.visitZone(ZONE);
    w3.visits.length = 0;
    w3.t = w.t;
    tick(w3);
    assert.strictEqual(homeVisits(w3), 0, 'past the bound: no visit');
    assert.strictEqual(w3.st.run().pauseHome, null);
    assert.strictEqual(logCount(w3, /home not loaded within/), 1);

    data = JSON.parse(w.fs.disk[W.RUN_FILE]);
    data.run.status = w.S.RunStatus.Running;
    data.run.pause = null;
    w.fs.disk[W.RUN_FILE] = JSON.stringify(data);
    var w4 = W.world({ home: true, fs: w.fs });
    w4.st.load();
    assert.strictEqual(w4.st.run().pauseHome, null, 'a running run has no trip');

    delete data.run.pauseHome;
    w.fs.disk[W.RUN_FILE] = JSON.stringify(data);
    var w5 = W.world({ home: true, fs: w.fs });
    w5.st.load();
    assert.strictEqual(w5.st.run().pauseHome, null, 'an older file loads null');
});

t.test('pause home: the reader turns off only for a stored false and the summary names it', function () {
    var w = world({ setting: undefined });
    var a = w.S.modules.adventures;
    assert.strictEqual(a.pauseHomeOn(), true);
    ['true', 1, 0, 'false', null].forEach(function (v) {
        w.S.kernel.settings.write('adventures', { lastDir: '', pauseHome: v });
        assert.strictEqual(a.pauseHomeOn(), true, String(v));
    });
    var on = a.settingsSummary();
    assert.ok(/home on pause/.test(on));
    w.S.kernel.settings.write('adventures', { lastDir: '', pauseHome: false });
    assert.strictEqual(a.pauseHomeOn(), false);
    assert.strictEqual(a.settingsSummary(), on.replace(', home on pause', ''));
});
