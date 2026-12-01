'use strict';

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var AC = require('../stubs/actions');
var MS = require('../stubs/mail');

var assert = t.assert;

// A booted setup with an in-memory disk, the mail host fakes on the home
// island and a controllable clock (the dump file name carries the epoch ms).
// The caller restores the clock.
function setup(list) {
    var RealDate = Date;
    var clock = { now: 2000000 };
    function FakeDate(a) {
        if (arguments.length) return new RealDate(a);
        return new RealDate(clock.now);
    }
    FakeDate.prototype = RealDate.prototype;
    FakeDate.now = function () { return clock.now; };
    global.Date = FakeDate;

    var fs = airfs.make();
    var H = harness.boot({ host: { air: fs.air } });
    var sent = AC.wire(H);
    var M = MS.install(H);
    H.host.game.gi.channels = { MailChannel: {}, ChatChannel: {} };
    if (list) M.prime(list);
    return {
        H: H, M: M, fs: fs, clock: clock, sent: sent,
        mail: H.Steward.modules.diagnostics.mail,
        restore: function () { global.Date = RealDate; }
    };
}

function withSetup(list, fn) {
    var s = setup(list);
    try { fn(s); } finally { s.restore(); }
}

function files(s) {
    return Object.keys(s.fs.disk).filter(function (k) {
        return /\/steward\/dumps\/mail-[A-Za-z0-9_-]+-\d+\.json$/.test(k);
    });
}

function headerCount(s) {
    return s.M.sentOf(MS.MSG_HEADERS).length;
}

t.test('dump writes mail-<zone>-<ms>.json with every part', function () {
    withSetup([MS.mail(1, 6), MS.mail(2, 6), MS.mail(3, 7)], function (s) {
        s.mail.dump();
        var found = files(s);
        assert.strictEqual(found.length, 1);
        assert.ok(/mail-77-2000000\.json$/.test(found[0]));
        var doc = JSON.parse(s.fs.disk[found[0]]);
        ['window', 'service', 'channels', 'snapshot', 'types'].forEach(function (k) {
            assert.ok(doc[k] !== undefined, k + ' is in the document');
        });
        assert.strictEqual(doc.window.open.state, 'ok');
        assert.strictEqual(doc.window.open.value, false);
        assert.strictEqual(doc.window.present, true);
        assert.deepStrictEqual(doc.channels, ['ChatChannel', 'MailChannel']);
        assert.strictEqual(doc.snapshot.state, 'ok');
        assert.strictEqual(doc.snapshot.count, 3);
        assert.strictEqual(doc.types['6'].count, 2);
        assert.strictEqual(doc.types['7'].count, 1);
        assert.strictEqual(doc.types['6'].type, 6);
    });
});

t.test('two dumps do not overwrite each other', function () {
    withSetup([MS.mail(1, 6)], function (s) {
        s.mail.dump();
        s.clock.now += 5;
        s.mail.dump();
        assert.strictEqual(files(s).length, 2);
    });
});

t.test('dump asks for the headers exactly once and sends nothing else', function () {
    withSetup(null, function (s) {
        var before = headerCount(s);
        s.mail.dump();
        s.M.drive();
        assert.strictEqual(headerCount(s) - before, 1);
        assert.strictEqual(s.sent.actions.length, 0);
        assert.strictEqual(s.M.messages.length, before + 1);
        var doc = JSON.parse(s.fs.disk[files(s)[0]]);
        assert.ok(doc.refresh !== undefined);
    });
});

t.test('dump logs the document in chunks when no folder is writable', function () {
    withSetup([MS.mail(1, 6)], function (s) {
        s.H.Steward.kernel.files.stewardDir = function () { return null; };
        s.H.clearLogs();
        s.mail.dump();
        assert.strictEqual(files(s).length, 0);
        var logs = s.H.logs().filter(function (l) { return l.category === 'diag:mail'; });
        assert.ok(logs.some(function (l) { return /^window 1\/\d+: /.test(String(l.args[0])); }));
        assert.ok(logs.some(function (l) { return /^types 1\/\d+: /.test(String(l.args[0])); }));
    });
});

t.test('a throwing host part becomes an error value, not an abort', function () {
    withSetup([MS.mail(1, 6)], function (s) {
        Object.defineProperty(s.H.host.game.gi, 'channels', {
            get: function () { throw new Error('no channels'); },
            configurable: true
        });
        s.mail.dump();
        var found = files(s);
        assert.strictEqual(found.length, 1);
        var doc = JSON.parse(s.fs.disk[found[0]]);
        assert.ok(/no channels/.test(doc.channels.error));
        assert.strictEqual(doc.snapshot.state, 'ok');
        assert.strictEqual(doc.types['6'].count, 1);
    });
});

t.test('a missing mail window is recorded, not fatal', function () {
    withSetup([MS.mail(1, 6)], function (s) {
        s.M.setWindow(null);
        s.mail.dump();
        var doc = JSON.parse(s.fs.disk[files(s)[0]]);
        assert.strictEqual(doc.window.present, false);
        assert.strictEqual(doc.window.types, null);
        assert.strictEqual(doc.types['6'].count, 1);
    });
});

t.test('no body text, subject or sender name appears in the document', function () {
    withSetup([MS.mail(1, 6, { body_string: 'SECRETBODY' }), MS.mail(2, 7)], function (s) {
        s.M.setPassive([MS.mail(1, 6, { body_string: 'SECRETBODY' })]);
        s.mail.dump();
        var text = s.fs.disk[files(s)[0]];
        assert.ok(text.indexOf('SECRETBODY') < 0);
        assert.ok(text.indexOf('Subject 1') < 0);
        assert.ok(text.indexOf('Sender 1') < 0);
        var doc = JSON.parse(text);
        assert.ok(doc.firstRaw.enumerable.indexOf('body_string') >= 0, 'member names only');
    });
});

// Arrays built inside the host context are of another realm; compare as JSON.
function same(actual, expected) {
    assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected));
}

var WINDOW_XML =
    '<type name="Game.UI::MailWindow" base="mx.core::UIComponent" isDynamic="false">' +
    '<extendsClass type="mx.core::UIComponent"/>' +
    '<variable name="mTab" type="int"/>' +
    '<accessor name="mIsShown" type="Boolean" access="readonly" declaredBy="Game.UI::MailWindow"/>' +
    '<accessor name="caption" type="String" access="readonly" declaredBy="Game.UI::MailWindow"/>' +
    '<accessor name="mPanel" type="mx.containers::Panel" access="readonly" declaredBy="Game.UI::MailWindow"/>' +
    '<accessor name="alpha" type="Number" access="readwrite" declaredBy="mx.core::UIComponent"/>' +
    '<accessor name="enabled" type="Boolean" access="readwrite" declaredBy="mx.core::UIComponent"/>' +
    '<accessor name="width" type="Number" access="readwrite" declaredBy="mx.core::UIComponent"/>' +
    '<method name="IsVisibleNow" declaredBy="Game.UI::MailWindow" returnType="Boolean"/>' +
    '<method name="IsForId" declaredBy="Game.UI::MailWindow" returnType="Boolean">' +
    '<parameter index="1" type="int" optional="false"/>' +
    '</method>' +
    '<method name="isDone" declaredBy="Game.UI::MailWindow" returnType="int"/>' +
    '</type>';

var APP_XML =
    '<type name="Game::Application" base="Object" isDynamic="false">' +
    '<accessor name="mailPanel" type="Game.UI::MailPanel" access="readonly" declaredBy="Game::Application"/>' +
    '<accessor name="zoom" type="Number" access="readonly" declaredBy="Game::Application"/>' +
    '<constant name="GAMESTATE_ID_MAIL" type="String"/>' +
    '</type>';

// Installs the fake mail window and a fake flash.utils that describes it,
// its panel and (when given) the application by object identity.
function reflectFixture(s, app) {
    var spies = { IsVisibleNow: 0, IsForId: 0, isDone: 0 };
    var panel = { visible: true, stage: {}, parent: null, numChildren: 3 };
    var w = {
        mIsShown: true,
        mTab: 2,
        caption: 'SECRETCAPTION',
        mPanel: panel,
        alpha: 1,
        enabled: true,
        width: 400,
        IsVisibleNow: function () { spies.IsVisibleNow++; return true; },
        IsForId: function () { spies.IsForId++; return true; },
        isDone: function () { spies.isDone++; return 1; }
    };
    s.M.setWindow(w);
    s.H.ctx.window = { runtime: { flash: { utils: {
        describeType: function (o) {
            if (o === w) return WINDOW_XML;
            if (app && o === app) return APP_XML;
            return '<type name="Object" base="Object" isDynamic="true"/>';
        },
        getQualifiedClassName: function (o) {
            if (o === w) return 'Game.UI::MailWindow';
            if (o === panel) return 'mx.containers::Panel';
            if (app && o === app) return 'Game::Application';
            return 'Object';
        }
    } } } };
    return { w: w, panel: panel, spies: spies };
}

function docOf(s) {
    return JSON.parse(s.fs.disk[files(s)[0]]);
}

t.test('window part records class, own members and summarised framework members', function () {
    withSetup(null, function (s) {
        reflectFixture(s);
        s.mail.dump();
        var win = docOf(s).window;
        assert.strictEqual(win.className, 'Game.UI::MailWindow');
        same(win.reflect.own.accessors.map(function (a) { return a.name; }),
            ['caption', 'mIsShown', 'mPanel']);
        assert.strictEqual(win.reflect.framework.count, 3);
        assert.strictEqual(win.reflect.framework.byClass['mx.core::UIComponent'], 3);
        win.reflect.own.accessors.forEach(function (a) {
            assert.ok(['alpha', 'enabled', 'width'].indexOf(a.name) < 0, a.name + ' is not own');
        });
    });
});

t.test('window part records Boolean and number values and never a String value', function () {
    withSetup(null, function (s) {
        reflectFixture(s);
        s.mail.dump();
        var text = s.fs.disk[files(s)[0]];
        var win = JSON.parse(text).window;
        assert.strictEqual(win.values.mIsShown, true);
        assert.strictEqual(win.values.mTab, 2);
        assert.strictEqual(win.values.width, 400);
        assert.ok(!Object.prototype.hasOwnProperty.call(win.values, 'caption'));
        assert.ok(text.indexOf('SECRETCAPTION') < 0);
    });
});

t.test('only zero-argument is/has Boolean methods are called', function () {
    withSetup(null, function (s) {
        var f = reflectFixture(s);
        s.mail.dump();
        var win = docOf(s).window;
        assert.strictEqual(win.calls.IsVisibleNow, true);
        assert.strictEqual(f.spies.IsVisibleNow, 1);
        assert.strictEqual(f.spies.IsForId, 0);
        assert.strictEqual(f.spies.isDone, 0);
        same(Object.keys(win.calls), ['IsVisibleNow']);
    });
});

t.test('class-typed children get class name and display fields', function () {
    withSetup(null, function (s) {
        reflectFixture(s);
        s.mail.dump();
        var win = docOf(s).window;
        same(Object.keys(win.children), ['mPanel']);
        var p = win.children.mPanel;
        assert.strictEqual(p.type, 'mx.containers::Panel');
        assert.strictEqual(p.className, 'mx.containers::Panel');
        assert.strictEqual(p.display.visible, true);
        assert.strictEqual(p.display.stage, '(object)');
        assert.strictEqual(p.display.parent, null);
        assert.strictEqual(p.display.numChildren, 3);
    });
});

t.test('application members named mail are recorded', function () {
    withSetup(null, function (s) {
        var app = {
            mailPanel: { visible: false, stage: null, parent: {}, numChildren: 0 },
            zoom: 1,
            GAMESTATE_ID_MAIL: 'MAILSTATEVALUE'
        };
        reflectFixture(s, app);
        s.H.ctx.swmmo = { application: app, getDefinitionByName: function () { return null; } };
        s.mail.dump();
        var text = s.fs.disk[files(s)[0]];
        var doc = JSON.parse(text);
        assert.strictEqual(doc.app.present, true);
        assert.strictEqual(doc.app.className, 'Game::Application');
        same(Object.keys(doc.app.members), ['GAMESTATE_ID_MAIL', 'mailPanel']);
        assert.strictEqual(doc.app.members.GAMESTATE_ID_MAIL.type, 'String');
        assert.ok(!Object.prototype.hasOwnProperty.call(doc.app.members.GAMESTATE_ID_MAIL, 'value'));
        assert.ok(text.indexOf('MAILSTATEVALUE') < 0);
        assert.strictEqual(doc.app.members.mailPanel.display.stage, null);
        assert.strictEqual(doc.app.members.mailPanel.display.visible, false);
    });
});

t.test('a throwing describeType or no runtime leaves the rest intact', function () {
    withSetup([MS.mail(1, 6)], function (s) {
        reflectFixture(s);
        s.H.ctx.window.runtime.flash.utils.describeType = function () { throw new Error('no describe'); };
        s.mail.dump();
        var doc = docOf(s);
        assert.ok(/no describe/.test(doc.window.reflect.error));
        assert.strictEqual(doc.window.values, null);
        assert.strictEqual(doc.window.calls, null);
        assert.strictEqual(doc.window.children, null);
        assert.strictEqual(doc.window.className, 'Game.UI::MailWindow');
        assert.strictEqual(doc.snapshot.state, 'ok');
    });
    withSetup([MS.mail(1, 6)], function (s) {
        s.mail.dump();
        var found = files(s);
        assert.strictEqual(found.length, 1);
        var doc = JSON.parse(s.fs.disk[found[0]]);
        assert.strictEqual(doc.window.present, true);
        assert.strictEqual(doc.window.reflect, null);
        assert.strictEqual(doc.window.className, null);
        assert.strictEqual(doc.window.values, null);
        assert.strictEqual(doc.app.present, false);
        assert.strictEqual(doc.hostTypes.present, false);
        assert.strictEqual(doc.types['6'].count, 1);
    });
});

t.test('hostTypes names a type when a guessed enum exists', function () {
    withSetup([MS.mail(1, 6), MS.mail(2, 0)], function (s) {
        s.H.ctx.swmmo = {
            application: null,
            getDefinitionByName: function (name) {
                if (name === 'Enums::MAIL_TYPE') return { toString: function (t) { return 'T' + t; } };
                return null;
            }
        };
        s.mail.dump();
        var doc = docOf(s);
        assert.strictEqual(doc.hostTypes['Enums::MAIL_TYPE'].found, true);
        assert.strictEqual(doc.hostTypes['Enums::MAIL_TYPE'].names['0'], 'T0');
        assert.strictEqual(doc.hostTypes['Enums::MAIL_TYPE'].names['6'], 'T6');
        assert.strictEqual(doc.hostTypes['Enums::MAILTYPE'].found, false);
        assert.strictEqual(doc.app.present, false);
    });
});

t.test('service part reads the passive answer through the core', function () {
    withSetup(null, function (s) {
        s.M.setPassive([MS.mail(1, 6), MS.mail(2, 7)]);
        s.mail.dump();
        var doc = JSON.parse(s.fs.disk[files(s)[0]]);
        assert.strictEqual(doc.service.hasLastResult, true);
        assert.strictEqual(doc.service.hasCollection, true);
        assert.strictEqual(doc.service.length, 2);
        assert.ok(doc.service.operations.indexOf('GetHeaders') >= 0);
    });
});

t.test('mailUtils availability agrees with the core lookup', function () {
    withSetup(null, function (s) {
        s.mail.dump();
        var doc = JSON.parse(s.fs.disk[files(s)[0]]);
        assert.strictEqual(doc.mailUtils.available, true);
    });
    withSetup(null, function (s) {
        s.M.missing['com.bluebyte.tso.util::MailUtils'] = true;
        s.mail.dump();
        var doc = JSON.parse(s.fs.disk[files(s)[0]]);
        assert.strictEqual(doc.mailUtils.available, false);
    });
});
