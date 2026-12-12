'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

var MIN = 60000;
var T0 = new Date(2030, 0, 15, 12, 0, 0).getTime();

// Kernel only, on a settable clock, with writeDump replaced by a recorder
// (Node has no dumps folder).
function setup(opts) {
    opts = opts || {};
    var clock = { nowMs: T0 };
    var H = harness.boot({ sections: ['kernel'], now: function () { return clock.nowMs; } });
    var K = H.Steward.kernel;
    var writes = [];
    if (!opts.realWriteDump) {
        K.files.writeDump = function (file, text) {
            writes.push({ file: file, text: text });
            return { path: 'C:/client/steward/dumps/' + file, ok: true, message: null };
        };
    }
    return {
        H: H,
        K: K,
        clock: clock,
        writes: writes,
        advance: function (ms) { clock.nowMs += ms; },
        warns: function () {
            return H.logs().filter(function (l) { return l.level === 'warn'; });
        },
        errors: function () {
            return H.logs().filter(function (l) { return l.level === 'error'; });
        }
    };
}

function warnText(entry) {
    return entry.args.join(' ');
}

function json(x) {
    return JSON.parse(JSON.stringify(x));
}

t.test('probe: the first record dumps and warns once with label, type and path', function () {
    var s = setup();
    var r = s.K.probe.record('buffs.star-uid', 'abc', { category: 'buffs', label: 'star-menu uid probe', prefix: 'uidprobe', zone: 7 });
    assert.strictEqual(r.due, true);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(s.writes.length, 1);
    assert.ok(/^uidprobe-7-\d+\.json$/.test(s.writes[0].file), s.writes[0].file);
    assert.strictEqual(r.path, 'C:/client/steward/dumps/' + s.writes[0].file);
    var w = s.warns();
    assert.strictEqual(w.length, 1);
    assert.strictEqual(w[0].category, 'buffs');
    var line = warnText(w[0]);
    assert.ok(line.indexOf('star-menu uid probe: odd host value string') === 0, line);
    assert.ok(line.indexOf('probe dump written: steward/dumps/' + s.writes[0].file) >= 0, line);
    assert.ok(line.indexOf('more since') < 0, line);
    var doc = JSON.parse(s.writes[0].text);
    assert.strictEqual(doc.kind, 'probe');
    assert.strictEqual(doc.site, 'buffs.star-uid');
    assert.strictEqual(doc.at, T0);
    assert.strictEqual(typeof doc.clock, 'string');
    assert.strictEqual(doc.value.type, 'string');
    assert.strictEqual(doc.value.text, 'abc');
    assert.strictEqual(doc.heldSinceLast, 0);
    assert.strictEqual(doc.dumpNo, 1);
    assert.strictEqual(doc.dumpsMax, 3);
    assert.strictEqual(doc.context, null);
});

t.test('probe: category defaults to probe and prefix to the site', function () {
    var s = setup();
    s.K.probe.record('x.site', 1);
    assert.strictEqual(s.warns()[0].category, 'probe');
    assert.ok(s.writes[0].file.indexOf('x.site-unknown-') === 0, s.writes[0].file);
});

t.test('probe: a second record within the window builds nothing', function () {
    var s = setup();
    var ctxCalls = 0;
    function ctx() { ctxCalls++; return { a: 1 }; }
    s.K.probe.record('a', 'v', { context: ctx });
    assert.strictEqual(ctxCalls, 1);
    s.advance(9 * MIN);
    var r = s.K.probe.record('a', 'v', { context: ctx });
    assert.strictEqual(JSON.stringify(r), JSON.stringify({ due: false }));
    assert.strictEqual(ctxCalls, 1);
    assert.strictEqual(s.writes.length, 1);
    assert.strictEqual(s.warns().length, 1);
});

t.test('probe: rate, held count and per-session cap', function () {
    var s = setup();
    s.K.probe.record('a', 'v');
    s.advance(MIN);
    s.K.probe.record('a', 'v');
    s.advance(10 * MIN);
    var r2 = s.K.probe.record('a', 'v');
    assert.strictEqual(r2.due, true);
    var w = s.warns();
    assert.strictEqual(w.length, 2);
    assert.ok(warnText(w[1]).indexOf('(1 more since the last dump)') >= 0, warnText(w[1]));
    assert.ok(warnText(w[1]).indexOf('last probe dump this session') < 0);
    assert.strictEqual(JSON.parse(s.writes[1].text).heldSinceLast, 1);
    s.advance(10 * MIN);
    s.K.probe.record('a', 'v');
    w = s.warns();
    assert.strictEqual(w.length, 3);
    assert.ok(/; last probe dump this session$/.test(warnText(w[2])), warnText(w[2]));
    assert.strictEqual(JSON.parse(s.writes[2].text).dumpNo, 3);
    s.advance(10 * MIN);
    var r4 = s.K.probe.record('a', 'v');
    assert.strictEqual(r4.due, false);
    assert.strictEqual(s.writes.length, 3);
    assert.strictEqual(s.warns().length, 3);
});

t.test('probe: the constants are read at call time', function () {
    var s = setup();
    s.K.TIMEOUTS.PROBE_DUMP_MS = 0;
    s.K.LIMITS.PROBE_DUMPS_MAX = 1;
    s.K.probe.record('a', 'v');
    assert.ok(/last probe dump this session$/.test(warnText(s.warns()[0])));
    assert.strictEqual(s.K.probe.record('a', 'v').due, false);
});

t.test('probe: separate sites have separate limits', function () {
    var s = setup();
    assert.strictEqual(s.K.probe.record('a', 'v').due, true);
    assert.strictEqual(s.K.probe.record('b', 'v').due, true);
    assert.strictEqual(s.K.probe.record('a', 'v').due, false);
    assert.strictEqual(s.K.probe.record('b', 'v').due, false);
    assert.strictEqual(s.writes.length, 2);
});

t.test('probe: a throwing context gives context.error and still dumps', function () {
    var s = setup();
    var r = s.K.probe.record('a', 'v', { context: function () { throw new Error('ctx boom'); } });
    assert.strictEqual(r.due, true);
    var doc = JSON.parse(s.writes[0].text);
    assert.ok(doc.context && doc.context.error.indexOf('ctx boom') >= 0, JSON.stringify(doc.context));
});

t.test('probe: a throwing writeDump does not throw and reports not written', function () {
    var s = setup();
    s.K.files.writeDump = function () { throw new Error('disk boom'); };
    var r = s.K.probe.record('a', 'v');
    assert.strictEqual(r.due, true);
    assert.strictEqual(r.ok, false);
    assert.ok(warnText(s.warns()[0]).indexOf('probe dump not written: Error: disk boom') >= 0, warnText(s.warns()[0]));
});

t.test('probe: a throwing snapshot part does not throw out of record', function () {
    var s = setup();
    s.K.reflect.className = function () { throw new Error('cls'); };
    s.K.reflect.describe = function () { throw new Error('desc'); };
    var r = s.K.probe.record('a', { x: 1 });
    assert.strictEqual(r.due, true);
    var doc = JSON.parse(s.writes[0].text);
    assert.strictEqual(doc.value.className, null);
    assert.ok(doc.value.reflect.error.indexOf('desc') >= 0);
});

t.test('probe: a throw inside record is reported once and returns due false', function () {
    var s = setup();
    s.K.files.dumpFileName = function () { throw new Error('name boom'); };
    assert.strictEqual(s.K.probe.record('a', 'v').due, false);
    s.advance(20 * MIN);
    assert.strictEqual(s.K.probe.record('a', 'v').due, false);
    assert.strictEqual(s.errors().length, 1);
    assert.strictEqual(s.errors()[0].category, 'probe');
});

t.test('probe: writeDump ok false gives the not written line', function () {
    var s = setup({ realWriteDump: true });
    var r = s.K.probe.record('a', 'v', { label: 'L' });
    assert.strictEqual(r.due, true);
    assert.strictEqual(r.ok, false);
    var line = warnText(s.warns()[0]);
    assert.ok(/^L: odd host value string; probe dump not written: \S/.test(line), line);
});

t.test('probe: snapshot of a string, null and plain objects', function () {
    var s = setup();
    var p = s.K.probe;
    var a = json(p.snapshot('hello'));
    assert.strictEqual(a.type, 'string');
    assert.strictEqual(a.isNull, false);
    assert.strictEqual(a.text, 'hello');
    assert.strictEqual(a.keys, null);
    assert.strictEqual(a.reflect, null);
    assert.strictEqual(a.toKeyStringType, null);

    var long = new Array(300).join('x');
    assert.strictEqual(p.snapshot(long).text.length, 120);

    var n = json(p.snapshot(null));
    assert.strictEqual(n.type, 'object');
    assert.strictEqual(n.isNull, true);
    assert.strictEqual(n.text, 'null');
    assert.strictEqual(n.keys, null);

    var e = json(p.snapshot({}));
    assert.strictEqual(e.type, 'object');
    assert.strictEqual(e.toKeyStringType, 'undefined');
    assert.strictEqual(JSON.stringify(e.keys), '[]');
    assert.strictEqual(e.reflect, null);    // no flash.utils in Node

    var k = json(p.snapshot({ toKeyString: 'x' }));
    assert.strictEqual(k.toKeyStringType, 'string');
    assert.strictEqual(JSON.stringify(k.keys), '["toKeyString"]');

    var big = {};
    for (var i = 0; i < 60; i++) big['k' + i] = i;
    assert.strictEqual(p.snapshot(big).keys.length, 40);
});

t.test('probe: snapshot of an object with a throwing getter', function () {
    var s = setup();
    var v = {};
    Object.defineProperty(v, 'toKeyString', { enumerable: true, get: function () { throw new Error('get'); } });
    v.toString = function () { throw new Error('str'); };
    var snap = json(s.K.probe.snapshot(v));
    assert.strictEqual(snap.toKeyStringType, 'threw');
    assert.strictEqual(snap.text, null);
    assert.ok(snap.keys.indexOf('toKeyString') >= 0);
});

t.test('probe: no WARN text contains "no unique id"', function () {
    var s = setup();
    s.K.TIMEOUTS.PROBE_DUMP_MS = 0;
    s.K.probe.record('a', null);
    s.K.probe.record('a', { id: 'x' });
    s.K.probe.record('a', 'x');
    s.K.probe.record('b', 1, { label: 'star-menu uid probe' });
    var w = s.warns();
    assert.strictEqual(w.length, 4);
    w.forEach(function (l) {
        assert.ok(warnText(l).indexOf('no unique id') < 0, warnText(l));
    });
});

t.test('probe: reset restores a first-dump state', function () {
    var s = setup();
    s.K.probe.record('a', 'v');
    s.advance(MIN);
    s.K.probe.record('a', 'v');
    s.K.probe.reset();
    var r = s.K.probe.record('a', 'v');
    assert.strictEqual(r.due, true);
    var doc = JSON.parse(s.writes[1].text);
    assert.strictEqual(doc.dumpNo, 1);
    assert.strictEqual(doc.heldSinceLast, 0);
});
