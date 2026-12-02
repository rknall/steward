'use strict';

var t = require('../runner');
var harness = require('../harness');
var airfs = require('../stubs/airfs');
var hostStubs = require('../stubs/host');
var jq = require('../stubs/jq');

var assert = t.assert;

var DASH = 'StewardDashboard';

// The jq fake keys handlers by the first dotted part of the event name, so
// show.bs.tooltip and show.bs.modal share a key; the decision and sweep logic
// is therefore tested through ui.tips.allowed and ui.tips.sweep, and the
// window wiring through trigger('mouseover') and trigger('hide.bs.modal').
function setup(withPlugin) {
    var fs = airfs.make();
    fs.dirs['C:/client/steward'] = true;
    fs.dirs['C:/client/steward/logs'] = true;
    var H = harness.boot({ sections: ['kernel'], host: { air: fs.air } });
    var $ = jq.install(H);
    var rig = hostStubs.installModal(H, { host: true });
    H.Steward.kernel.ui.ensureStyle = function () {};
    var calls = [];
    if (withPlugin !== false) {
        $.fn.tooltip = function (opts) {
            calls.push({ node: this[0], opts: opts });
            return this;
        };
    }
    return { H: H, $: $, rig: rig, ui: H.Steward.kernel.ui, S: H.Steward, calls: calls };
}

function errors(s) {
    return s.H.logs().filter(function (l) { return l.level === 'error'; })
        .map(function (l) { return l.args.join(' '); });
}

// A host modal that is created, then shown through the kernel.
function shown(s, id, closable) {
    var m = new s.H.ctx.Modal(id, id, closable);
    m.create();
    s.ui.showModal(m);
    return m;
}

function tip(s, id) {
    return s.$('<div>', { id: id, 'class': 'tooltip steward-tip' });
}

function tipIds(el) {
    var out = [];
    el.children('.steward-tip').each(function (i, n) { out.push(n.attrs.id); });
    return out;
}

t.test('showModal installs one delegated tooltip on the window element', function () {
    var s = setup();
    shown(s, 'Probe', true);
    assert.strictEqual(s.calls.length, 1);
    var node = s.rig.element('Probe')[0];
    var o = s.calls[0].opts;
    assert.strictEqual(s.calls[0].node, node);
    assert.notStrictEqual(s.calls[0].node, s.$('body')[0]);
    assert.strictEqual(o.selector, '[title]');
    assert.strictEqual(o.container, node);
    assert.strictEqual(o.placement, 'auto top');
    assert.strictEqual(o.trigger, 'hover');
    assert.strictEqual(o.delay.show, s.S.kernel.TIMEOUTS.TIP_SHOW_MS);
    assert.notStrictEqual(o.html, true);
    assert.ok(o.template.indexOf('steward-tip') >= 0);
    assert.strictEqual(s.$('body').data('stewardTips'), undefined);
    assert.deepStrictEqual(errors(s), []);
});

t.test('two shows of one persistent element install once', function () {
    var s = setup();
    var m = shown(s, 'Keep', false);
    s.ui.hideModal(m);
    s.rig.flushFades();
    s.ui.showModal(m);
    assert.strictEqual(s.calls.length, 1);
});

t.test('a closable window reopened gets a fresh install', function () {
    var s = setup();
    s.ui.openDashboard();
    s.rig.element(DASH).find('.steward-foot-right').trigger('click');
    s.rig.flushFades();
    s.ui.openDashboard();
    assert.strictEqual(s.calls.length, 2);
    assert.notStrictEqual(s.calls[0].node, s.calls[1].node);
});

t.test('without the Bootstrap plugin showModal still opens and logs one debug line', function () {
    var s = setup(false);
    var a = shown(s, 'A', true);
    var b = shown(s, 'B', true);
    assert.strictEqual(s.ui.isModalShown(a) || s.ui.isModalShown(b), true);
    var btn = s.ui.helpers.button('Go', { title: 'Start the run' });
    assert.strictEqual(btn.attr('title'), 'Start the run');
    assert.deepStrictEqual(errors(s), []);
    var lines = s.H.logs().filter(function (l) {
        return l.level === 'debug' && /^no Bootstrap tooltip plugin/.test(l.args.join(' '));
    });
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(s.rig.element('A') === null || s.rig.element('A').data('stewardTips') === undefined, true);
});

t.test('allowed re-reads a title set in place', function () {
    var s = setup();
    var $s = s.$('<span>', { title: 'new', 'data-original-title': 'old' });
    assert.strictEqual(s.ui.tips.allowed($s[0]), true);
    assert.strictEqual($s.attr('data-original-title'), 'new');
    assert.strictEqual($s.attr('title'), '');
});

t.test('allowed cancels when the title was removed', function () {
    var s = setup();
    var $s = s.$('<span>', { 'data-original-title': 'x' });
    assert.strictEqual(s.ui.tips.allowed($s[0]), false);
    assert.strictEqual($s.attr('data-original-title'), undefined);
});

t.test('an echo title shows only when its cell is truncated', function () {
    var s = setup();
    var $span = s.$('<span>', { title: 'Long name' }).text('Long name');
    var $td = s.$('<td>').append($span);
    $td[0].scrollWidth = 50;
    $td[0].clientWidth = 80;
    assert.strictEqual(s.ui.tips.allowed($span[0]), false);
    $td[0].scrollWidth = 120;
    $td[0].clientWidth = 80;
    // Bootstrap emptied title on the first show; the stored text still decides.
    assert.strictEqual(s.ui.tips.allowed($span[0]), true);
});

t.test('an explicit title always shows', function () {
    var s = setup();
    var $btn = s.ui.helpers.button('Go', { title: 'Start the run' });
    var $td = s.$('<td>').append($btn);
    $td[0].scrollWidth = 10;
    $td[0].clientWidth = 80;
    assert.strictEqual(s.ui.tips.allowed($btn[0]), true);
});

t.test('sweep removes a tip whose owner is gone and keeps a live one', function () {
    var s = setup();
    shown(s, 'Probe', true);
    var $el = s.rig.element('Probe');
    $el.append(tip(s, 't1')).append(tip(s, 't2'));
    // Bootstrap leaves an empty title on an initialised element.
    $el.append(s.$('<span>', { title: '', 'aria-describedby': 't2' }));
    assert.deepStrictEqual(tipIds($el), ['t1', 't2']);
    $el.trigger('mouseover');
    assert.deepStrictEqual(tipIds($el), ['t2']);
});

t.test('sweep removes a tip whose owner lost its title', function () {
    var s = setup();
    shown(s, 'Probe', true);
    var $el = s.rig.element('Probe');
    $el.append(tip(s, 't1'));
    $el.append(s.$('<span>', { 'aria-describedby': 't1' }));
    $el.trigger('mouseover');
    assert.deepStrictEqual(tipIds($el), []);
});

t.test('hiding a persistent window removes its tips', function () {
    var s = setup();
    var m = shown(s, 'Keep', false);
    var $el = s.rig.element('Keep');
    $el.append(tip(s, 't1'));
    s.ui.hideModal(m);
    assert.deepStrictEqual(tipIds($el), []);
});

t.test('dispose removes every steward tip', function () {
    var s = setup();
    var $body = s.$('body');
    $body.append(tip(s, 't1'));
    $body.append(s.$('<div>', { id: 'host-tip', 'class': 'tooltip' }));
    s.ui.dispose();
    assert.strictEqual(s.$('.steward-tip').length, 0);
    assert.strictEqual(s.$('#host-tip').length, 1);
});
