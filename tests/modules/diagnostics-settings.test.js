'use strict';

var t = require('../runner');
var harness = require('../harness');

function setup() {
    var H = harness.boot();
    return { H: H, cfg: H.Steward.modules.diagnostics.settings };
}

function span(s) {
    var sp = s.cfg.sampleSpan();
    return { minutes: sp.minutes, seconds: sp.seconds };
}

t.test('defaultSettings holds 3 minutes and 5 seconds', function () {
    var d = setup().H.Steward.modules.diagnostics.defaultSettings;
    t.assert.strictEqual(d.sampleMinutes, 3);
    t.assert.strictEqual(d.sampleSeconds, 5);
});

t.test('parseMinutes accepts whole minutes 1-60 only', function () {
    var c = setup().cfg;
    t.assert.strictEqual(c.parseMinutes('0'), null);
    t.assert.strictEqual(c.parseMinutes('1'), 1);
    t.assert.strictEqual(c.parseMinutes('60'), 60);
    t.assert.strictEqual(c.parseMinutes('61'), null);
    t.assert.strictEqual(c.parseMinutes('abc'), null);
    t.assert.strictEqual(c.parseMinutes(''), null);
});

t.test('parseSeconds accepts whole seconds 2-60 only', function () {
    var c = setup().cfg;
    t.assert.strictEqual(c.parseSeconds('1'), null);
    t.assert.strictEqual(c.parseSeconds('2'), 2);
    t.assert.strictEqual(c.parseSeconds('60'), 60);
    t.assert.strictEqual(c.parseSeconds('61'), null);
    t.assert.strictEqual(c.parseSeconds('abc'), null);
    t.assert.strictEqual(c.parseSeconds(''), null);
});

t.test('sampleSpan is 3 min / 5 s with nothing stored', function () {
    t.assert.deepStrictEqual(span(setup()), { minutes: 3, seconds: 5 });
});

t.test('sampleSpan reads valid stored values', function () {
    var s = setup();
    s.H.settings.write('diagnostics', { sampleMinutes: 10, sampleSeconds: 7 });
    t.assert.deepStrictEqual(span(s), { minutes: 10, seconds: 7 });
});

t.test('out-of-range stored values read as the defaults', function () {
    var s = setup();
    s.H.settings.write('diagnostics', { sampleMinutes: 0, sampleSeconds: 999 });
    t.assert.deepStrictEqual(span(s), { minutes: 3, seconds: 5 });
    s.H.settings.write('diagnostics', { sampleMinutes: 61, sampleSeconds: 1 });
    t.assert.deepStrictEqual(span(s), { minutes: 3, seconds: 5 });
    s.H.settings.write('diagnostics', { sampleMinutes: 2.5, sampleSeconds: 2.5 });
    t.assert.deepStrictEqual(span(s), { minutes: 3, seconds: 5 });
});

t.test('wrong-type stored values read as the defaults', function () {
    var s = setup();
    s.H.settings.write('diagnostics', { sampleMinutes: '5', sampleSeconds: '10' });
    t.assert.deepStrictEqual(span(s), { minutes: 3, seconds: 5 });
});
