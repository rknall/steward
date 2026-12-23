'use strict';

// The chunked log the JSON dumps fall back to when no file can be written.

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

// A booted bundle that records what it logs under each category.
function setup() {
    var H = harness.boot();
    var lines = [];
    var kernel = H.Steward.kernel;
    var real = kernel.log;
    kernel.log = function (cat) {
        lines.push({ cat: cat, text: Array.prototype.slice.call(arguments, 1).join(' ') });
        return real.apply(kernel, arguments);
    };
    return {
        H: H,
        inspect: H.Steward.modules.diagnostics.inspect,
        of: function (cat) {
            return lines.filter(function (l) { return l.cat === cat; })
                        .map(function (l) { return l.text; });
        }
    };
}

t.test('a short value is one numbered line', function () {
    var s = setup();
    s.inspect.logChunks('diag:test', [['head', { a: 1 }]]);
    assert.deepStrictEqual(s.of('diag:test'), ['head 1/1: {"a":1}']);
});

t.test('a long value is split into numbered pieces that join back', function () {
    var s = setup();
    var value = { text: new Array(4001).join('x') };
    s.inspect.logChunks('diag:test', [['big', value]]);
    var got = s.of('diag:test');
    var json = JSON.stringify(value);
    assert.strictEqual(got.length, 3);
    var joined = got.map(function (line, i) {
        var head = 'big ' + (i + 1) + '/3: ';
        assert.strictEqual(line.indexOf(head), 0);
        assert.ok(line.length - head.length <= 1500);
        return line.substring(head.length);
    }).join('');
    assert.strictEqual(joined, json);
});

t.test('a cyclic and an undefined value each give one line', function () {
    var s = setup();
    var loop = {};
    loop.self = loop;
    s.inspect.logChunks('diag:test', [['loop', loop], ['none', undefined]]);
    assert.deepStrictEqual(s.of('diag:test'),
        ['loop 1/1: [unprintable]', 'none 1/1: undefined']);
});

t.test('sectionsOf gives one part per own key in key order', function () {
    var s = setup();
    var doc = Object.create({ inherited: 1 });
    doc.b = 2;
    doc.a = 1;
    var parts = s.inspect.sectionsOf(doc);
    assert.strictEqual(parts.length, 2);
    assert.strictEqual(parts[0][0], 'b');
    assert.strictEqual(parts[0][1], 2);
    assert.strictEqual(parts[1][0], 'a');
});

t.test('the quest dump logs its sections when no folder is writable', function () {
    var s = setup();
    var files = s.H.Steward.kernel.files;
    files.writeDump = function () { return { ok: false }; };
    s.H.Steward.modules.diagnostics.quests.dump();
    assert.ok(s.of('diag:questdump').some(function (line) {
        return line.indexOf('pool 1/') === 0;
    }));
});
