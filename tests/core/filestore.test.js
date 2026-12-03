'use strict';

// File store: missing, valid, invalid and repaired files, the unread retry,
// the no-folder path, write failures and loaded() (src/core/filestore.js).

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');

var assert = t.assert;

var T0 = 1700000000000;

// A booted harness on the given disk (noFs: no file API) and a store for
// state/test.json whose data is { items } with a version 1 check.
function setup(opts) {
    opts = opts || {};
    var fs = opts.noFs ? null : (opts.fs || airfs.make());
    var H = fs ? harness.boot({ host: { air: fs.air } }) : harness.boot();
    var clock = { now: T0 };
    H.Steward.kernel.now = function () { return clock.now; };
    var s = { H: H, S: H.Steward, fs: fs, clock: clock, data: { items: {} }, calls: { reset: 0, parse: 0, emit: 0 } };
    s.spec = {
        subdir:    'state',
        file:      'test.json',
        category:  'testcat',
        what:      'test file',
        noDirText: 'no writable steward/state folder: tests wait',
        waitText:  'tests wait',
        reset:     function () { s.calls.reset++; s.data.items = {}; },
        parse:     function (data, now) {
            s.calls.parse++;
            s.parseNow = now;
            if (!data || data.version !== 1 || typeof data.items !== 'object') return null;
            var changed = false;
            var k;
            for (k in data.items) {
                if (typeof data.items[k] !== 'number') { changed = true; continue; }
                s.data.items[k] = data.items[k];
            }
            if (opts.parsePartial) {
                s.data.items.partial = 1;
                return null;
            }
            return { changed: changed };
        },
        emit:      function () {
            s.calls.emit++;
            s.emitSawLoaded = s.store ? s.store.loaded() : null;
            return { version: 1, items: s.data.items };
        }
    };
    if (opts.clock) s.spec.clock = opts.clock;
    s.store = s.S.core.fileStore.create(s.spec);
    H.clearLogs();
    s.path = fs ? filePath(H) : null;
    return s;
}

function filePath(H) {
    var d = H.Steward.kernel.files.stewardDir('state');
    return d.dir.resolvePath('test.json').nativePath;
}

function onDisk(s) {
    return s.fs.disk[s.path] === undefined ? null : JSON.parse(s.fs.disk[s.path]);
}

function warns(s, re) {
    return s.H.logs().filter(function (l) {
        return l.level === 'warn' && l.category === 'testcat' && re.test(l.args.join(' '));
    });
}

function plain(v) { return JSON.parse(JSON.stringify(v)); }

t.test('missing file: loads empty, usable, nothing written', function () {
    var s = setup();
    assert.strictEqual(s.store.load(), true);
    assert.strictEqual(s.store.usable(), true);
    assert.strictEqual(s.store.persist(), true);
    assert.strictEqual(s.calls.reset, 1);
    assert.strictEqual(s.calls.parse, 0);
    assert.strictEqual(onDisk(s), null);
    assert.strictEqual(s.H.logs().filter(function (l) { return l.level === 'warn'; }).length, 0);
});

t.test('valid file: parse fills the data with the clock, no rewrite', function () {
    var probe = setup();
    probe.fs.disk[probe.path] = JSON.stringify({ version: 1, items: { a: 1, b: 2 } });
    var s = setup({ fs: probe.fs });
    var opens = s.fs.stats.opens;
    assert.strictEqual(s.store.load(), true);
    assert.deepStrictEqual(plain(s.data.items), { a: 1, b: 2 });
    assert.strictEqual(s.parseNow, T0);
    assert.strictEqual(s.calls.emit, 0, 'unchanged file is not rewritten');
    var after = s.fs.stats.opens;
    assert.ok(after > opens, 'the file was read');
    assert.strictEqual(s.store.load(), true);
    assert.strictEqual(s.fs.stats.opens, after, 'load is idempotent');
    assert.strictEqual(s.calls.parse, 1);
});

t.test('clock: the spec clock wins over S.kernel.now', function () {
    var probe = setup();
    probe.fs.disk[probe.path] = JSON.stringify({ version: 1, items: {} });
    var s = setup({ fs: probe.fs, clock: function () { return 42; } });
    s.store.load();
    assert.strictEqual(s.parseNow, 42);
});

t.test('invalid JSON: starts empty with one warning, parse not called', function () {
    var probe = setup();
    probe.fs.disk[probe.path] = '{ not json';
    var s = setup({ fs: probe.fs });
    assert.strictEqual(s.store.load(), true);
    assert.strictEqual(s.store.usable(), true);
    assert.strictEqual(s.calls.parse, 0);
    assert.deepStrictEqual(plain(s.data.items), {});
    assert.strictEqual(warns(s, /^test file is invalid, starting empty$/).length, 1);
});

t.test('parse null: data reset again, one warning, file left until the next write', function () {
    var probe = setup();
    var text = JSON.stringify({ version: 1, items: { a: 1 } });
    probe.fs.disk[probe.path] = text;
    var s = setup({ fs: probe.fs, parsePartial: true });
    assert.strictEqual(s.store.load(), true);
    assert.deepStrictEqual(plain(s.data.items), {}, 'partial parse cleared');
    assert.strictEqual(warns(s, /^test file is invalid, starting empty$/).length, 1);
    assert.strictEqual(s.fs.disk[s.path], text);
    assert.strictEqual(s.store.loaded(), true);
});

t.test('changed: the file is rewritten and emit sees a loaded store', function () {
    var probe = setup();
    probe.fs.disk[probe.path] = JSON.stringify({ version: 1, items: { a: 1, bad: 'x' } });
    var s = setup({ fs: probe.fs });
    assert.strictEqual(s.store.load(), true);
    assert.strictEqual(s.calls.emit, 1);
    assert.strictEqual(s.emitSawLoaded, true);
    assert.deepStrictEqual(onDisk(s), { version: 1, items: { a: 1 } });
    assert.strictEqual(s.fs.disk[s.path], JSON.stringify({ version: 1, items: { a: 1 } }, null, 2));
});

t.test('unreadable file: warned once, retried only after 10 s', function () {
    var probe = setup();
    probe.fs.disk[probe.path] = JSON.stringify({ version: 1, items: { a: 1 } });
    probe.fs.fail.read[probe.path] = true;
    var s = setup({ fs: probe.fs });
    assert.strictEqual(s.store.load(), false);
    assert.strictEqual(s.store.usable(), false);
    assert.strictEqual(s.store.loaded(), false);
    s.clock.now += 10001;
    assert.strictEqual(s.store.load(), false, 'still failing');
    assert.strictEqual(warns(s, /^test file not read: .*; tests wait$/).length, 1, 'one warning');

    delete s.fs.fail.read[s.path];
    s.clock.now += 5000;
    assert.strictEqual(s.store.load(), false, 'retried only after 10 s');
    s.clock.now += 5001;
    assert.strictEqual(s.store.load(), true);
    assert.deepStrictEqual(plain(s.data.items), { a: 1 });
});

t.test('no file API: persist false, loaded, no-folder text warned once', function () {
    var s = setup({ noFs: true });
    assert.strictEqual(s.store.load(), true);
    assert.strictEqual(s.store.persist(), false);
    assert.strictEqual(s.store.usable(), false);
    assert.strictEqual(s.store.loaded(), true);
    assert.strictEqual(s.store.write(), false);
    assert.strictEqual(s.store.usable(), false);
    assert.strictEqual(warns(s, /^no writable steward\/state folder: tests wait$/).length, 1);
});

t.test('write: whole file on success, false and a warning on failure', function () {
    var s = setup();
    s.store.load();
    s.data.items.x = 5;
    assert.strictEqual(s.store.write(), true);
    assert.deepStrictEqual(onDisk(s), { version: 1, items: { x: 5 } });

    s.fs.fail.move[s.path] = true;
    s.fs.fail.write[s.path] = true;
    s.data.items.y = 6;
    assert.strictEqual(s.store.write(), false);
    assert.ok(warns(s, /^test file not written/).length >= 1);
    assert.deepStrictEqual(onDisk(s), { version: 1, items: { x: 5 } }, 'old file kept');
});

t.test('loaded: false before a load and asking never reads', function () {
    var probe = setup();
    probe.fs.disk[probe.path] = JSON.stringify({ version: 1, items: { a: 1 } });
    var s = setup({ fs: probe.fs });
    var opens = s.fs.stats.opens;
    assert.strictEqual(s.store.loaded(), false);
    assert.strictEqual(s.store.loaded(), false);
    assert.strictEqual(s.fs.stats.opens, opens, 'no read started');
    assert.strictEqual(s.calls.parse, 0);
    s.store.load();
    assert.strictEqual(s.store.loaded(), true);
});

t.test('where: steward path of the subdir plus the file name', function () {
    var s = setup();
    assert.strictEqual(s.store.where(), s.S.kernel.files.stewardPath('state') + '/test.json');
});
