'use strict';

var t = require('../runner');
var harness = require('../harness');

var assert = t.assert;

// Arrays built inside the host context are of another realm; compare as JSON.
function same(actual, expected) {
    assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected));
}

var XML =
    '<type name="Game.UI::MailWin" base="mx.core::UIComponent" isDynamic="false" isFinal="false" isStatic="false">' +
    '<extendsClass type="mx.core::UIComponent"/>' +
    '<extendsClass type="Object"/>' +
    '<variable name="mTab" type="int"/>' +
    '<variable name="mList" type="__AS3__.vec::Vector.&lt;int&gt;"/>' +
    '<constant name="MAX" type="uint"/>' +
    '<accessor name="zShown" type="Boolean" access="readwrite" declaredBy="Game.UI::MailWin"/>' +
    '<accessor name="alpha" type="Number" access="readwrite" declaredBy="mx.core::UIComponent"/>' +
    '<accessor name="width" type="Number" access="readwrite" declaredBy="mx.core::UIComponent"/>' +
    '<accessor name="caption" type="String" access="readonly" declaredBy="Game.UI::MailWin"/>' +
    '<method name="open" declaredBy="Game.UI::MailWin" returnType="void">' +
    '<parameter index="1" type="int" optional="false"/>' +
    '<parameter index="2" type="String" optional="true"/>' +
    '</method>' +
    '<method name="IsShown" declaredBy="Game.UI::MailWin" returnType="Boolean"/>' +
    '<method name="move" declaredBy="mx.core::UIComponent" returnType="void"/>' +
    '</type>';

function boot() {
    return harness.boot({ sections: ['kernel'] });
}

function reflectOf(H) {
    return H.Steward.kernel.reflect;
}

function fakeUtils(H, utils) {
    H.ctx.window = { runtime: { flash: { utils: utils } } };
}

t.test('parse reads root, superClasses, members sorted, entities decoded', function () {
    var R = reflectOf(boot());
    var d = R.parse(XML);
    assert.strictEqual(d.name, 'Game.UI::MailWin');
    assert.strictEqual(d.base, 'mx.core::UIComponent');
    assert.strictEqual(d.isDynamic, false);
    same(d.superClasses, ['mx.core::UIComponent', 'Object']);
    same(d.accessors.map(function (a) { return a.name; }),
        ['alpha', 'caption', 'width', 'zShown']);
    same(d.variables.map(function (a) { return a.name; }), ['mList', 'mTab']);
    assert.strictEqual(d.variables[0].type, '__AS3__.vec::Vector.<int>');
    assert.strictEqual(d.constants[0].name, 'MAX');
    assert.strictEqual(d.accessors[3].declaredBy, 'Game.UI::MailWin');
    assert.strictEqual(d.accessors[3].access, 'readwrite');
});

t.test('parse counts method parameters and required ones', function () {
    var R = reflectOf(boot());
    var d = R.parse(XML);
    var byName = {};
    d.methods.forEach(function (m) { byName[m.name] = m; });
    assert.strictEqual(byName.open.params, 2);
    assert.strictEqual(byName.open.required, 1);
    assert.strictEqual(byName.IsShown.params, 0);
    assert.strictEqual(byName.IsShown.required, 0);
    assert.strictEqual(byName.IsShown.returnType, 'Boolean');
    same(d.methods.map(function (m) { return m.name; }), ['IsShown', 'move', 'open']);
});

t.test('parse gives null without text', function () {
    var R = reflectOf(boot());
    assert.strictEqual(R.parse(''), null);
    assert.strictEqual(R.parse(null), null);
    assert.strictEqual(R.parse(undefined), null);
    assert.strictEqual(R.parse(5), null);
});

t.test('summary splits own from framework members and counts per class', function () {
    var R = reflectOf(boot());
    var s = R.summary(R.parse(XML));
    assert.strictEqual(s.className, 'Game.UI::MailWin');
    same(s.own.accessors.map(function (a) { return a.name; }), ['caption', 'zShown']);
    same(s.own.methods.map(function (a) { return a.name; }), ['IsShown', 'open']);
    assert.strictEqual(s.own.variables.length, 2);
    assert.strictEqual(s.own.constants.length, 1);
    assert.strictEqual(s.framework.count, 3);
    same(JSON.parse(JSON.stringify(s.framework.byClass)), { 'mx.core::UIComponent': 3 });
    assert.strictEqual(R.summary(null), null);
    same(JSON.parse(JSON.stringify(R.summary({ error: 'x' }))), { error: 'x' });
});

t.test('describe parses an XML object and a plain string', function () {
    var H = boot();
    var R = reflectOf(H);
    fakeUtils(H, { describeType: function () { return { toXMLString: function () { return XML; } }; } });
    assert.strictEqual(R.describe({}).name, 'Game.UI::MailWin');
    fakeUtils(H, { describeType: function () { return XML; } });
    assert.strictEqual(R.describe({}).name, 'Game.UI::MailWin');
});

t.test('describe turns a throw into an error value', function () {
    var H = boot();
    var R = reflectOf(H);
    fakeUtils(H, { describeType: function () { throw new Error('sealed'); } });
    var d = R.describe({});
    assert.ok(/sealed/.test(d.error));
});

t.test('without the runtime everything is null', function () {
    var H = boot();
    var R = reflectOf(H);
    assert.strictEqual(R.utils(), null);
    assert.strictEqual(R.describe({}), null);
    assert.strictEqual(R.className({}), null);
    H.ctx.window = { runtime: {} };
    assert.strictEqual(R.utils(), null);
});

t.test('className stringifies and tolerates null and throws', function () {
    var H = boot();
    var R = reflectOf(H);
    fakeUtils(H, { getQualifiedClassName: function () { return { toString: function () { return 'a::B'; } }; } });
    assert.strictEqual(R.className({}), 'a::B');
    assert.strictEqual(R.className(null), null);
    fakeUtils(H, { getQualifiedClassName: function () { throw new Error('x'); } });
    assert.strictEqual(R.className({}), null);
});

t.test('isFramework matches the runtime and UI framework prefixes', function () {
    var R = reflectOf(boot());
    ['flash.display::Sprite', 'mx.core::UIComponent', 'spark.components::Group', 'air.net::X']
        .forEach(function (q) { assert.strictEqual(R.isFramework(q), true, q); });
    assert.strictEqual(R.isFramework('Game.UI::MailWin'), false);
    assert.strictEqual(R.isFramework(undefined), false);
});
