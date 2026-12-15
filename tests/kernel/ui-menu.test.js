'use strict';

var t = require('../runner');
var harness = require('../harness');
var hostStubs = require('../stubs/host');
var specStubs = require('../stubs/specialists');

// Native menu stubs with construction counters, so a test can tell an
// in-place label update from a rebuild (which constructs new menus/items),
// and label/enabled write counters (AIR leaks native objects on writes).
function installMenuStubs(H) {
    var air = H.ctx.air;
    var counts = { menus: 0, items: 0, labelWrites: 0, enabledWrites: 0 };

    function NativeMenu() {
        counts.menus++;
        this.items = [];
        this.listeners = {};
    }
    NativeMenu.prototype.addEventListener = function (type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    };
    NativeMenu.prototype.fire = function (type) {
        var list = this.listeners[type] || [];
        for (var i = 0; i < list.length; i++) list[i]();
    };
    NativeMenu.prototype.addItem = function (item) { this.items.push(item); return item; };
    NativeMenu.prototype.addItemAt = function (item, index) { this.items.splice(index, 0, item); return item; };
    NativeMenu.prototype.getItemIndex = function (item) { return this.items.indexOf(item); };
    NativeMenu.prototype.removeItem = function (item) {
        var i = this.items.indexOf(item);
        if (i >= 0) this.items.splice(i, 1);
        return item;
    };
    NativeMenu.prototype.getItemByName = function (name) {
        for (var i = 0; i < this.items.length; i++) {
            if (this.items[i].name === name) return this.items[i];
        }
        return null;
    };

    function NativeMenuItem(label, isSep) {
        counts.items++;
        this._label = label; // direct: construction is not a label write
        this.isSeparator = !!isSep;
        this.name = '';
        this._enabled = true; // direct, like the label
        this.submenu = null;
        this.onSelect = null;
    }
    Object.defineProperty(NativeMenuItem.prototype, 'label', {
        get: function () { return this._label; },
        set: function (v) { this._label = v; counts.labelWrites++; }
    });
    Object.defineProperty(NativeMenuItem.prototype, 'enabled', {
        get: function () { return this._enabled; },
        set: function (v) { this._enabled = v; counts.enabledWrites++; }
    });
    NativeMenuItem.prototype.addEventListener = function (type, fn) {
        if (type === 'select') this.onSelect = fn;
    };

    air.NativeMenu = NativeMenu;
    air.NativeMenuItem = NativeMenuItem;
    air.Event = { SELECT: 'select', DISPLAYING: 'displaying', PREPARING: 'preparing' };

    var rootMenu = new NativeMenu();
    H.ctx.window = { nativeWindow: { menu: rootMenu } };
    counts.menus = 0;
    counts.items = 0;
    return { counts: counts, rootMenu: rootMenu };
}

function setup(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel'], timers: opts.timers });
    var M = installMenuStubs(H);
    H.Steward.kernel.register({
        id:       'alpha',
        priority: 'PriorityNormal',
        isReady:  function () { return true; },
        plan:     function () {},
        ui: {
            tab: 'misc',
            section: { id: 'alpha', title: 'Alpha', render: function () {} }
        }
    });
    H.settings.write('alpha', { enabled: true });
    H.Steward.kernel.ui.init();
    return { H: H, counts: M.counts, rootMenu: M.rootMenu };
}

function toggleItem(rootMenu) {
    var root = rootMenu.getItemByName('StewardRoot');
    return root ? root.submenu.getItemByName('StewardModuleToggle_alpha') : null;
}

function snapshot(c) { return { menus: c.menus, items: c.items }; }

t.test('init builds the menu once with the module toggle', function () {
    var s = setup();
    var root = s.rootMenu.getItemByName('StewardRoot');
    t.assert.ok(root);
    var item = toggleItem(s.rootMenu);
    t.assert.ok(item);
    t.assert.strictEqual(item.label, '✓ Alpha');
});

t.test('status refresh never rebuilds the menu', function () {
    var s = setup();
    var root = s.rootMenu.getItemByName('StewardRoot');
    var before = snapshot(s.counts);
    for (var i = 0; i < 10; i++) s.H.Steward.kernel.ui.status.refresh();
    t.assert.deepStrictEqual(snapshot(s.counts), before);
    t.assert.strictEqual(s.rootMenu.getItemByName('StewardRoot'), root);
});

t.test('external enabled flip updates the label in place', function () {
    var s = setup();
    var item = toggleItem(s.rootMenu);
    var before = snapshot(s.counts);
    s.H.settings.write('alpha', { enabled: false });
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(toggleItem(s.rootMenu), item);
    t.assert.strictEqual(item.label, '✕ Alpha');
    t.assert.deepStrictEqual(snapshot(s.counts), before);
});

t.test('quick-toggle click updates the label without a rebuild', function () {
    var s = setup();
    var item = toggleItem(s.rootMenu);
    var before = snapshot(s.counts);
    item.onSelect();
    t.assert.strictEqual(s.H.settings.read('alpha').enabled, false);
    t.assert.strictEqual(item.label, '✕ Alpha');
    t.assert.deepStrictEqual(snapshot(s.counts), before);
});

t.test('pause toggle updates its label in place', function () {
    var s = setup();
    var root = s.rootMenu.getItemByName('StewardRoot');
    var before = snapshot(s.counts);
    s.H.Steward.kernel.ui.toggle();
    t.assert.strictEqual(root.submenu.getItemByName('StewardPause').label, 'Steward: ✕ Paused');
    t.assert.deepStrictEqual(snapshot(s.counts), before);
});

// Brings the label cache to the steady state of an idle tick.
function settle(s) {
    s.H.Steward.kernel.ui.status.refresh();
    s.counts.labelWrites = 0;
}

t.test('idle refresh writes no labels after the first tick', function () {
    var s = setup();
    s.H.Steward.kernel.ui.status.refresh();
    s.counts.labelWrites = 0;
    for (var i = 0; i < 10; i++) s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 0);
});

t.test('pause toggle writes only changed labels', function () {
    var s = setup();
    settle(s);
    s.H.Steward.kernel.ui.toggle();
    t.assert.strictEqual(s.counts.labelWrites, 2);
    s.counts.labelWrites = 0;
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 0);
});

t.test('external enabled flip writes only that toggle', function () {
    var s = setup();
    settle(s);
    s.H.settings.write('alpha', { enabled: false });
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(toggleItem(s.rootMenu).label, '✕ Alpha');
});

t.test('quick-toggle click writes one label', function () {
    var s = setup();
    settle(s);
    toggleItem(s.rootMenu).onSelect();
    t.assert.strictEqual(s.counts.labelWrites, 1);
});

t.test('rebuild reseeds the cache', function () {
    var s = setup();
    settle(s);
    s.H.Steward.kernel.ui.init();
    s.counts.labelWrites = 0;
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 0);
});

t.test('dispose stops the status interval and blocks init', function () {
    var live = {};
    var next = 1;
    var s = setup({ timers: {
        setInterval:   function (fn) { var id = next++; live[id] = fn; return id; },
        clearInterval: function (id) { delete live[id]; }
    } });
    t.assert.strictEqual(Object.keys(live).length, 1);
    s.H.Steward.kernel.ui.dispose();
    t.assert.strictEqual(Object.keys(live).length, 0);
    var before = snapshot(s.counts);
    s.H.Steward.kernel.ui.init();
    t.assert.deepStrictEqual(snapshot(s.counts), before);
});

// A module with a dynamic menu: `items` is a counting function, and the label
// functions read mutable state so a test can change their text and see which
// pass object each one received.
function setupBeta() {
    var H = harness.boot({ sections: ['kernel'] });
    var M = installMenuStubs(H);
    var beta = { itemsCalls: 0, text: 'one', other: 'fixed', passes: [], otherPasses: [], selected: 0 };
    H.Steward.kernel.register({
        id:       'beta',
        priority: 'PriorityNormal',
        isReady:  function () { return true; },
        plan:     function () {},
        menu: {
            title: 'Beta',
            items: function () {
                beta.itemsCalls++;
                return [
                    { label: 'Open', onSelect: function () { beta.selected++; } },
                    { separator: true },
                    { label: function (pass) { beta.passes.push(pass); return beta.text; }, enabled: false },
                    { label: function (pass) { beta.otherPasses.push(pass); return beta.other; },
                      onSelect: function () {} }
                ];
            }
        }
    });
    H.settings.write('beta', { enabled: true });
    H.Steward.kernel.ui.init();
    return { H: H, counts: M.counts, rootMenu: M.rootMenu, beta: beta };
}

function betaEntry(rootMenu) {
    var root = rootMenu.getItemByName('StewardRoot');
    return root.submenu.getItemByName('StewardModuleMenu_beta');
}

t.test('dynamic module items are built once at init', function () {
    var s = setupBeta();
    t.assert.strictEqual(s.beta.itemsCalls, 1);
    var inner = betaEntry(s.rootMenu).submenu;
    t.assert.strictEqual(inner.items.length, 4);
    t.assert.strictEqual(inner.items[0].label, 'Open');
    t.assert.strictEqual(inner.items[1].isSeparator, true);
    t.assert.strictEqual(inner.items[2].label, 'one');
    t.assert.strictEqual(inner.items[2].enabled, false);
    t.assert.strictEqual(inner.items[3].label, 'fixed');
    t.assert.strictEqual(inner.items[3].enabled, true);
    inner.items[0].onSelect();
    t.assert.strictEqual(s.beta.selected, 1);
});

t.test('status refresh with unchanged label functions writes no label and builds nothing', function () {
    var s = setupBeta();
    settle(s);
    var before = snapshot(s.counts);
    for (var i = 0; i < 10; i++) s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 0);
    t.assert.deepStrictEqual(snapshot(s.counts), before);
    t.assert.strictEqual(s.beta.itemsCalls, 1);
});

t.test('a changed label function rewrites only that item', function () {
    var s = setupBeta();
    settle(s);
    var inner = betaEntry(s.rootMenu).submenu;
    var item = inner.items[2];
    s.beta.text = 'two';
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(inner.items[2], item);
    t.assert.strictEqual(item.label, 'two');
    t.assert.strictEqual(inner.items[3].label, 'fixed');
});

t.test('label functions share one pass object per refresh', function () {
    var s = setupBeta();
    s.beta.passes.length = 0;
    s.beta.otherPasses.length = 0;
    s.H.Steward.kernel.ui.status.refresh();
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.beta.passes.length, 2);
    t.assert.strictEqual(s.beta.passes[0], s.beta.otherPasses[0]);
    t.assert.strictEqual(s.beta.passes[1], s.beta.otherPasses[1]);
    t.assert.notStrictEqual(s.beta.passes[0], s.beta.passes[1]);
});

t.test('refreshModuleMenu rebuilds only that module submenu', function () {
    var s = setupBeta();
    settle(s);
    var root = s.rootMenu.getItemByName('StewardRoot');
    var toggle = root.submenu.getItemByName('StewardModuleToggle_beta');
    var entry = betaEntry(s.rootMenu);
    var oldInner = entry.submenu;
    var before = snapshot(s.counts);
    t.assert.strictEqual(s.H.Steward.kernel.ui.refreshModuleMenu('beta'), true);
    t.assert.strictEqual(s.counts.menus, before.menus + 1);
    t.assert.strictEqual(s.counts.items, before.items + 4);
    t.assert.strictEqual(s.rootMenu.getItemByName('StewardRoot'), root);
    t.assert.strictEqual(root.submenu.getItemByName('StewardModuleToggle_beta'), toggle);
    t.assert.strictEqual(betaEntry(s.rootMenu), entry);
    t.assert.notStrictEqual(entry.submenu, oldInner);
    t.assert.strictEqual(s.beta.itemsCalls, 2);
    s.counts.labelWrites = 0;
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 0);
});

t.test('refreshModuleMenu returns false before init and for an unknown id', function () {
    var H = harness.boot({ sections: ['kernel'] });
    installMenuStubs(H);
    t.assert.strictEqual(H.Steward.kernel.ui.refreshModuleMenu('beta'), false);
    var s = setupBeta();
    t.assert.strictEqual(s.H.Steward.kernel.ui.refreshModuleMenu('nope'), false);
});

t.test('a throwing label function does not break the status tick', function () {
    var s = setupBeta();
    s.beta.passes.push = function () { throw new Error('boom'); };
    s.H.clearLogs();
    s.H.Steward.kernel.ui.toggle();
    var pause = s.rootMenu.getItemByName('StewardRoot').submenu.getItemByName('StewardPause');
    t.assert.strictEqual(pause.label, 'Steward: ✕ Paused');
    var errors = s.H.logs().filter(function (l) { return l.level === 'error'; });
    t.assert.ok(errors.length >= 1);
});

// A module with a bar menu (its own root item beside ~Steward~) and a normal
// submenu. All items read mutable state, so a test can change the text or the
// flag and count which writes follow.
function setupGamma(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel'] });
    var M = installMenuStubs(H);
    var g = { text: 'one', on: true, sub: true, boom: !!opts.boom, selected: 0,
              itemsCalls: 0, passes: [], enabledPasses: [] };
    if (opts.failTitle) {
        var Real = H.ctx.air.NativeMenuItem;
        H.ctx.air.NativeMenuItem = function (label, isSep) {
            if (label === opts.failTitle) throw new Error('cannot build');
            return new Real(label, isSep);
        };
    }
    function register(Hx) {
        Hx.Steward.kernel.register({
            id:       'gamma',
            priority: 'PriorityNormal',
            isReady:  function () { return true; },
            plan:     function () {},
            menu: {
                title: 'Gamma',
                items: [{
                    label: 'Act',
                    enabled: function () { return g.sub; },
                    onSelect: function () {}
                }]
            },
            barMenu: {
                title: '~Gamma~',
                items: function () {
                    g.itemsCalls++;
                    return [
                        { label: function (pass) { g.passes.push(pass); return g.text; }, enabled: false },
                        { label: 'Go',
                          enabled: function (pass) {
                              g.enabledPasses.push(pass);
                              if (g.boom) throw new Error('boom');
                              return g.on;
                          },
                          onSelect: function () { g.selected++; } },
                        { separator: true },
                        { label: 'Head', enabled: false }
                    ];
                }
            }
        });
        Hx.settings.write('gamma', { enabled: true });
    }
    if (opts.failTitle) {
        H.Steward.kernel.register({
            id:       'bad',
            priority: 'PriorityNormal',
            isReady:  function () { return true; },
            plan:     function () {},
            barMenu:  { title: opts.failTitle, items: [{ label: 'x', onSelect: function () {} }] }
        });
    }
    register(H);
    H.Steward.kernel.ui.init();
    return { H: H, counts: M.counts, rootMenu: M.rootMenu, g: g, register: register };
}

function barEntry(rootMenu) { return rootMenu.getItemByName('StewardBarMenu_gamma'); }

function countNamed(rootMenu, name) {
    return rootMenu.items.filter(function (i) { return i.name === name; }).length;
}

// Idle state after the build: the writes of construction are not counted.
function settleBar(s) {
    s.H.Steward.kernel.ui.status.refresh();
    s.counts.labelWrites = 0;
    s.counts.enabledWrites = 0;
}

function errorLogs(s) {
    return s.H.logs().filter(function (l) { return l.level === 'error'; });
}

t.test('bar menu is built right after the Steward root', function () {
    var s = setupGamma();
    var items = s.rootMenu.items;
    var root = s.rootMenu.getItemByName('StewardRoot');
    var bar = barEntry(s.rootMenu);
    t.assert.ok(bar);
    t.assert.strictEqual(bar.label, '~Gamma~');
    t.assert.strictEqual(items.indexOf(bar), items.indexOf(root) + 1);
    var inner = bar.submenu;
    t.assert.strictEqual(inner.items.length, 4);
    t.assert.strictEqual(inner.items[0].label, 'one');
    t.assert.strictEqual(inner.items[0].enabled, false);
    t.assert.strictEqual(inner.items[1].label, 'Go');
    t.assert.strictEqual(inner.items[1].enabled, true);
    t.assert.strictEqual(inner.items[2].isSeparator, true);
    t.assert.strictEqual(inner.items[3].enabled, false);
    inner.items[1].onSelect();
    t.assert.strictEqual(s.g.selected, 1);
});

t.test('bar menu appears once after a rebuild', function () {
    var s = setupGamma();
    s.H.Steward.kernel.ui.init();
    t.assert.strictEqual(countNamed(s.rootMenu, 'StewardBarMenu_gamma'), 1);
    t.assert.strictEqual(countNamed(s.rootMenu, 'StewardRoot'), 1);
    var H2 = harness.reload(s.H);
    s.register(H2);
    H2.Steward.kernel.ui.init();
    t.assert.strictEqual(countNamed(s.rootMenu, 'StewardBarMenu_gamma'), 1);
    t.assert.strictEqual(countNamed(s.rootMenu, 'StewardRoot'), 1);
});

t.test('status refresh writes no bar label and no enabled flag', function () {
    var s = setupGamma();
    settleBar(s);
    s.g.text = 'two';
    s.g.on = false;
    for (var i = 0; i < 5; i++) s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 0);
    t.assert.strictEqual(s.counts.enabledWrites, 0);
    var inner = barEntry(s.rootMenu).submenu;
    t.assert.strictEqual(inner.items[0].label, 'one');
    t.assert.strictEqual(inner.items[1].enabled, true);
});

t.test('opening writes only the changed label', function () {
    var s = setupGamma();
    settleBar(s);
    var inner = barEntry(s.rootMenu).submenu;
    s.g.text = 'two';
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(s.counts.enabledWrites, 0);
    t.assert.strictEqual(inner.items[0].label, 'two');
    inner.fire('displaying');
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(s.counts.enabledWrites, 0);
});

t.test('opening writes the enabled flag only on change', function () {
    var s = setupGamma();
    settleBar(s);
    var inner = barEntry(s.rootMenu).submenu;
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.enabledWrites, 0);
    s.g.on = false;
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.enabledWrites, 1);
    t.assert.strictEqual(inner.items[1].enabled, false);
    inner.fire('displaying');
    t.assert.strictEqual(s.counts.enabledWrites, 1);
    t.assert.strictEqual(s.counts.labelWrites, 0);
});

t.test('bar label functions share one pass per open', function () {
    var s = setupGamma();
    var inner = barEntry(s.rootMenu).submenu;
    s.g.passes.length = 0;
    s.g.enabledPasses.length = 0;
    inner.fire('preparing');
    inner.fire('displaying');
    t.assert.strictEqual(s.g.passes.length, 2);
    t.assert.strictEqual(s.g.enabledPasses.length, 2);
    t.assert.strictEqual(s.g.passes[0], s.g.enabledPasses[0]);
    t.assert.strictEqual(s.g.passes[1], s.g.enabledPasses[1]);
    t.assert.notStrictEqual(s.g.passes[0], s.g.passes[1]);
});

t.test('a throwing enabled function gives a disabled item and an error log', function () {
    var s = setupGamma({ boom: true });
    var inner = barEntry(s.rootMenu).submenu;
    t.assert.strictEqual(inner.items[1].enabled, false);
    t.assert.ok(errorLogs(s).length >= 1);
    s.H.clearLogs();
    inner.fire('preparing');
    t.assert.strictEqual(inner.items[1].enabled, false);
    t.assert.ok(errorLogs(s).length >= 1);
});

t.test('refreshBarMenu rebuilds only the bar submenu', function () {
    var s = setupGamma();
    settleBar(s);
    var root = s.rootMenu.getItemByName('StewardRoot');
    var entry = barEntry(s.rootMenu);
    var oldInner = entry.submenu;
    var sub = root.submenu.getItemByName('StewardModuleMenu_gamma');
    var subInner = sub.submenu;
    var before = snapshot(s.counts);
    t.assert.strictEqual(s.H.Steward.kernel.ui.refreshBarMenu('gamma'), true);
    t.assert.strictEqual(s.counts.menus, before.menus + 1);
    t.assert.strictEqual(s.counts.items, before.items + 4);
    t.assert.strictEqual(s.rootMenu.getItemByName('StewardRoot'), root);
    t.assert.strictEqual(barEntry(s.rootMenu), entry);
    t.assert.notStrictEqual(entry.submenu, oldInner);
    t.assert.strictEqual(sub.submenu, subInner);
    t.assert.strictEqual(s.g.itemsCalls, 2);
});

t.test('the rebuilt menu refreshes on open', function () {
    var s = setupGamma();
    s.H.Steward.kernel.ui.refreshBarMenu('gamma');
    settleBar(s);
    var inner = barEntry(s.rootMenu).submenu;
    s.g.text = 'three';
    s.g.on = false;
    inner.fire('preparing');
    t.assert.strictEqual(inner.items[0].label, 'three');
    t.assert.strictEqual(inner.items[1].enabled, false);
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(s.counts.enabledWrites, 1);
});

t.test('refreshBarMenu returns false before init and for a module without a bar menu', function () {
    var H = harness.boot({ sections: ['kernel'] });
    installMenuStubs(H);
    t.assert.strictEqual(H.Steward.kernel.ui.refreshBarMenu('gamma'), false);
    var s = setupGamma();
    t.assert.strictEqual(s.H.Steward.kernel.ui.refreshBarMenu('nope'), false);
    var b = setupBeta();
    t.assert.strictEqual(b.H.Steward.kernel.ui.refreshBarMenu('beta'), false);
});

t.test('a bar menu that fails to build leaves the Steward root in place', function () {
    var s = setupGamma({ failTitle: '~Bad~' });
    t.assert.ok(s.rootMenu.getItemByName('StewardRoot'));
    t.assert.strictEqual(s.rootMenu.getItemByName('StewardBarMenu_bad'), null);
    t.assert.ok(barEntry(s.rootMenu));
    t.assert.ok(errorLogs(s).length >= 1);
});

t.test('open refresh is a no-op after dispose', function () {
    var s = setupGamma();
    settleBar(s);
    var inner = barEntry(s.rootMenu).submenu;
    s.H.Steward.kernel.ui.dispose();
    s.g.text = 'late';
    s.g.on = false;
    s.g.passes.length = 0;
    inner.fire('preparing');
    inner.fire('displaying');
    t.assert.strictEqual(s.g.passes.length, 0);
    t.assert.strictEqual(s.counts.labelWrites, 0);
    t.assert.strictEqual(s.counts.enabledWrites, 0);
});

t.test('enabled function on a submenu item refreshes on the tick', function () {
    var s = setupGamma();
    settleBar(s);
    var root = s.rootMenu.getItemByName('StewardRoot');
    var item = root.submenu.getItemByName('StewardModuleMenu_gamma').submenu.items[0];
    t.assert.strictEqual(item.enabled, true);
    s.g.sub = false;
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(item.enabled, false);
    t.assert.strictEqual(s.counts.enabledWrites, 1);
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.enabledWrites, 1);
});

// A module with nested submenus: the bar menu holds a display line and one
// submenu with a function label, a function-label display child and a static
// action child; the ~Steward~ submenu holds one submenu with a function-label
// child. Every bar function records the pass it received.
function setupDelta() {
    var H = harness.boot({ sections: ['kernel'] });
    var M = installMenuStubs(H);
    var d = { top: 'top', group: 'group', child: 'child', modChild: 'mod',
              itemsCalls: 0, selected: 0, topPasses: [], groupPasses: [], childPasses: [] };
    H.Steward.kernel.register({
        id:       'delta',
        priority: 'PriorityNormal',
        isReady:  function () { return true; },
        plan:     function () {},
        menu: {
            title: 'Delta',
            items: [{
                label: 'Nested',
                items: [{ label: function () { return d.modChild; }, enabled: false }]
            }]
        },
        barMenu: {
            title: '~Delta~',
            items: function () {
                d.itemsCalls++;
                return [
                    { label: function (pass) { d.topPasses.push(pass); return d.top; }, enabled: false },
                    {
                        label: function (pass) { d.groupPasses.push(pass); return d.group; },
                        items: [
                            { label: function (pass) { d.childPasses.push(pass); return d.child; },
                              enabled: false },
                            { label: 'Static', onSelect: function () { d.selected++; } }
                        ]
                    }
                ];
            }
        }
    });
    H.settings.write('delta', { enabled: true });
    H.Steward.kernel.ui.init();
    return { H: H, counts: M.counts, rootMenu: M.rootMenu, d: d };
}

function deltaBar(rootMenu) { return rootMenu.getItemByName('StewardBarMenu_delta'); }

function deltaModuleInner(rootMenu) {
    var root = rootMenu.getItemByName('StewardRoot');
    return root.submenu.getItemByName('StewardModuleMenu_delta').submenu;
}

t.test('a submenu item gets a built inner menu', function () {
    var s = setupDelta();
    t.assert.strictEqual(s.d.itemsCalls, 1);
    var inner = deltaBar(s.rootMenu).submenu;
    t.assert.strictEqual(inner.items.length, 2);
    t.assert.strictEqual(inner.items[0].label, 'top');
    var entry = inner.items[1];
    t.assert.strictEqual(entry.label, 'group');
    t.assert.strictEqual(entry.enabled, true);
    t.assert.strictEqual(entry.onSelect, null);
    t.assert.ok(entry.submenu instanceof s.H.ctx.air.NativeMenu);
    t.assert.strictEqual(entry.submenu.items.length, 2);
    t.assert.strictEqual(entry.submenu.items[0].label, 'child');
    t.assert.strictEqual(entry.submenu.items[0].enabled, false);
    t.assert.strictEqual(entry.submenu.items[1].label, 'Static');
    t.assert.strictEqual(entry.submenu.items[1].enabled, true);
    entry.submenu.items[1].onSelect();
    t.assert.strictEqual(s.d.selected, 1);
    var mod = deltaModuleInner(s.rootMenu);
    t.assert.strictEqual(mod.items.length, 1);
    t.assert.strictEqual(mod.items[0].label, 'Nested');
    t.assert.strictEqual(mod.items[0].enabled, true);
    t.assert.strictEqual(mod.items[0].submenu.items[0].label, 'mod');
    t.assert.strictEqual(mod.items[0].submenu.items[0].enabled, false);
    // A rebuild constructs the top and the nested menu and their four items.
    var before = snapshot(s.counts);
    t.assert.strictEqual(s.H.Steward.kernel.ui.refreshBarMenu('delta'), true);
    t.assert.strictEqual(s.counts.menus, before.menus + 2);
    t.assert.strictEqual(s.counts.items, before.items + 4);
    t.assert.strictEqual(s.d.itemsCalls, 2);
});

t.test('opening the bar writes only a changed nested label', function () {
    var s = setupDelta();
    settleBar(s);
    var inner = deltaBar(s.rootMenu).submenu;
    var child = inner.items[1].submenu.items[0];
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.labelWrites, 0);
    s.d.child = 'changed';
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(s.counts.enabledWrites, 0);
    t.assert.strictEqual(inner.items[1].submenu.items[0], child);
    t.assert.strictEqual(child.label, 'changed');
    inner.fire('displaying');
    t.assert.strictEqual(s.counts.labelWrites, 1);
});

t.test('a changed submenu entry label is written on open', function () {
    var s = setupDelta();
    settleBar(s);
    var inner = deltaBar(s.rootMenu).submenu;
    var entry = inner.items[1];
    var sub = entry.submenu;
    s.d.group = 'group 2';
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(inner.items[1], entry);
    t.assert.strictEqual(entry.label, 'group 2');
    t.assert.strictEqual(entry.submenu, sub);
});

t.test('status refresh writes no nested bar label', function () {
    var s = setupDelta();
    settleBar(s);
    s.d.group = 'g2';
    s.d.child = 'c2';
    for (var i = 0; i < 5; i++) s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 0);
    var entry = deltaBar(s.rootMenu).submenu.items[1];
    t.assert.strictEqual(entry.label, 'group');
    t.assert.strictEqual(entry.submenu.items[0].label, 'child');
});

t.test('a nested module menu label refreshes on the tick', function () {
    var s = setupDelta();
    settleBar(s);
    var item = deltaModuleInner(s.rootMenu).items[0].submenu.items[0];
    s.d.modChild = 'mod 2';
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(item.label, 'mod 2');
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(s.counts.labelWrites, 1);
});

t.test('nested and top labels share one pass', function () {
    var s = setupDelta();
    t.assert.strictEqual(s.d.topPasses[0], s.d.groupPasses[0]);
    t.assert.strictEqual(s.d.topPasses[0], s.d.childPasses[0]);
    var inner = deltaBar(s.rootMenu).submenu;
    s.d.topPasses.length = 0;
    s.d.groupPasses.length = 0;
    s.d.childPasses.length = 0;
    inner.fire('preparing');
    inner.fire('displaying');
    t.assert.strictEqual(s.d.childPasses.length, 2);
    t.assert.strictEqual(s.d.topPasses[0], s.d.groupPasses[0]);
    t.assert.strictEqual(s.d.topPasses[0], s.d.childPasses[0]);
    t.assert.strictEqual(s.d.topPasses[1], s.d.childPasses[1]);
    t.assert.notStrictEqual(s.d.childPasses[0], s.d.childPasses[1]);
});

t.test('refreshBarMenu reseeds nested slots', function () {
    var s = setupDelta();
    settleBar(s);
    var inner = deltaBar(s.rootMenu).submenu;
    // Leave 'two' in the cache of the nested slot, then rebuild with 'one'.
    s.d.child = 'two';
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.labelWrites, 1);
    s.d.child = 'one';
    s.H.Steward.kernel.ui.refreshBarMenu('delta');
    inner = deltaBar(s.rootMenu).submenu;
    var child = inner.items[1].submenu.items[0];
    t.assert.strictEqual(child.label, 'one');
    s.counts.labelWrites = 0;
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.labelWrites, 0);
    // A stale 'two' left in the cache would suppress this write.
    s.d.child = 'two';
    inner.fire('preparing');
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.strictEqual(child.label, 'two');
});

// A module whose bar entry follows a `visible` function. state.visible is what
// the function answers at build; state.boom makes it throw.
function setupVis(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel'] });
    var M = installMenuStubs(H);
    var st = { visible: opts.visible !== false, boom: !!opts.boom };
    var spec = {
        id:       'vis',
        priority: 'PriorityNormal',
        isReady:  function () { return true; },
        plan:     function () {},
        barMenu:  { title: '~Vis~', items: [{ label: 'Go', onSelect: function () {} }] }
    };
    if (!opts.noVisible) {
        spec.barMenu.visible = function () {
            if (st.boom) throw new Error('boom');
            return st.visible;
        };
    }
    H.Steward.kernel.register(spec);
    H.settings.write('vis', { enabled: true });
    if (opts.noAddItemAt) delete M.rootMenu.addItemAt;
    if (opts.throwAddItemAt) M.rootMenu.addItemAt = function () { throw new Error('no addItemAt'); };
    H.Steward.kernel.ui.init();
    return { H: H, counts: M.counts, rootMenu: M.rootMenu, st: st, K: H.Steward.kernel };
}

function visEntry(rootMenu) { return rootMenu.getItemByName('StewardBarMenu_vis'); }

t.test('a visible false entry is built but not in the bar', function () {
    var s = setupVis({ visible: false });
    t.assert.strictEqual(visEntry(s.rootMenu), null);
    t.assert.ok(s.rootMenu.getItemByName('StewardRoot'));
    t.assert.strictEqual(s.counts.menus >= 2, true);
});

t.test('show puts the entry directly after the root even with a foreign item after it', function () {
    var s = setupVis({ visible: false });
    var NMI = s.H.ctx.air.NativeMenuItem;
    s.rootMenu.addItem(new NMI('Foreign'));
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', true), true);
    var items = s.rootMenu.items;
    var root = s.rootMenu.getItemByName('StewardRoot');
    t.assert.strictEqual(items.indexOf(visEntry(s.rootMenu)), items.indexOf(root) + 1);
    t.assert.strictEqual(items[items.length - 1].label, 'Foreign');
});

t.test('hide removes the entry; show and hide build no native objects', function () {
    var s = setupVis({ visible: true });
    t.assert.ok(visEntry(s.rootMenu));
    var before = snapshot(s.counts);
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', false), true);
    t.assert.strictEqual(visEntry(s.rootMenu), null);
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', true), true);
    t.assert.ok(visEntry(s.rootMenu));
    t.assert.deepStrictEqual(snapshot(s.counts), before);
});

t.test('a second call with the same state returns false and changes nothing', function () {
    var s = setupVis({ visible: true });
    var n = s.rootMenu.items.length;
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', true), false);
    t.assert.strictEqual(s.rootMenu.items.length, n);
    s.K.ui.showBarMenu('vis', false);
    n = s.rootMenu.items.length;
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', false), false);
    t.assert.strictEqual(s.rootMenu.items.length, n);
});

t.test('showBarMenu is false before init, after dispose and for an unknown id', function () {
    var H = harness.boot({ sections: ['kernel'] });
    installMenuStubs(H);
    t.assert.strictEqual(H.Steward.kernel.ui.showBarMenu('vis', true), false);

    var s = setupVis({ visible: true });
    t.assert.strictEqual(s.K.ui.showBarMenu('nope', false), false);
    s.K.ui.dispose();
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', false), false);
    t.assert.ok(visEntry(s.rootMenu));
});

t.test('a throwing visible logs and shows the entry', function () {
    var s = setupVis({ boom: true });
    t.assert.ok(visEntry(s.rootMenu));
    t.assert.ok(errorLogs(s).length >= 1);
});

t.test('without addItemAt on the host the entry is appended', function () {
    var s = setupVis({ visible: false, noAddItemAt: true });
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', true), true);
    var items = s.rootMenu.items;
    t.assert.strictEqual(items[items.length - 1], visEntry(s.rootMenu));
});

t.test('a throwing addItemAt falls back to addItem', function () {
    var s = setupVis({ visible: false, throwAddItemAt: true });
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', true), true);
    var items = s.rootMenu.items;
    t.assert.strictEqual(items[items.length - 1], visEntry(s.rootMenu));
});

t.test('a throwing removeItem returns false and a later call tries again', function () {
    var s = setupVis({ visible: true });
    var realRemove = s.rootMenu.removeItem;
    var fail = true;
    s.rootMenu.removeItem = function (item) {
        if (fail) throw new Error('cannot remove');
        return realRemove.call(s.rootMenu, item);
    };
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', false), false);
    t.assert.ok(visEntry(s.rootMenu));
    fail = false;
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', false), true);
    t.assert.strictEqual(visEntry(s.rootMenu), null);
});

t.test('a rebuild with a hidden entry leaves at most one entry', function () {
    var s = setupVis({ visible: true });
    s.K.ui.showBarMenu('vis', false);
    s.st.visible = false;
    s.K.ui.init();
    t.assert.strictEqual(countNamed(s.rootMenu, 'StewardBarMenu_vis'), 0);
    s.st.visible = true;
    s.K.ui.init();
    t.assert.strictEqual(countNamed(s.rootMenu, 'StewardBarMenu_vis'), 1);
    s.K.ui.showBarMenu('vis', false);
    s.K.ui.init();
    t.assert.ok(countNamed(s.rootMenu, 'StewardBarMenu_vis') <= 1);
});

t.test('a bar menu without visible is always shown', function () {
    var s = setupVis({ noVisible: true });
    t.assert.ok(visEntry(s.rootMenu));
    t.assert.strictEqual(s.K.ui.showBarMenu('vis', true), false);
});

// ---- Settings item ----------------------------------------------------------

function settingsItem(rootMenu) {
    return rootMenu.getItemByName('StewardRoot').submenu.getItemByName('StewardOpenSettings');
}

t.test('Settings item is the last menu entry, after a separator', function () {
    var s = setup();
    var items = s.rootMenu.getItemByName('StewardRoot').submenu.items;
    var last = items[items.length - 1];
    t.assert.strictEqual(last.name, 'StewardOpenSettings');
    t.assert.strictEqual(last.label, 'Settings…');
    t.assert.strictEqual(items[items.length - 2].isSeparator, true);
});

t.test('Settings stays last in ~Steward~ with a bar menu beside it', function () {
    var s = setupGamma();
    var items = s.rootMenu.getItemByName('StewardRoot').submenu.items;
    t.assert.strictEqual(items[items.length - 1].name, 'StewardOpenSettings');
    t.assert.strictEqual(items.filter(function (it) { return it.name === 'StewardOpenSettings'; }).length, 1);
    t.assert.strictEqual(s.rootMenu.items.indexOf(barEntry(s.rootMenu)),
        s.rootMenu.items.indexOf(s.rootMenu.getItemByName('StewardRoot')) + 1);
    t.assert.strictEqual(barEntry(s.rootMenu).submenu.getItemByName('StewardOpenSettings'), null);
});

t.test('Settings item is built once and refreshes do not touch it', function () {
    var s = setup();
    settle(s);
    var item = settingsItem(s.rootMenu);
    var before = snapshot(s.counts);
    for (var i = 0; i < 5; i++) s.H.Steward.kernel.ui.status.refresh();
    s.H.Steward.kernel.ui.toggle();
    t.assert.strictEqual(settingsItem(s.rootMenu), item);
    t.assert.strictEqual(item.label, 'Settings…');
    t.assert.deepStrictEqual(snapshot(s.counts), before);
    t.assert.strictEqual(s.rootMenu.getItemByName('StewardRoot').submenu.items.filter(function (it) {
        return it.name === 'StewardOpenSettings';
    }).length, 1);
});

t.test('selecting Settings opens the settings modal', function () {
    var s = setup();
    var made = hostStubs.installModal(s.H).made;
    settingsItem(s.rootMenu).onSelect();
    t.assert.strictEqual(made.length, 1);
    t.assert.strictEqual(made[0].id, 'StewardSettings');
    t.assert.strictEqual(made[0].title, 'Steward settings');
});

t.test('opening Settings over the lengthless stub body logs no render error', function () {
    var s = setup();
    hostStubs.installModal(s.H);
    s.H.clearLogs();
    settingsItem(s.rootMenu).onSelect();
    var errors = s.H.logs().filter(function (l) {
        return l.level === 'error' && /render|threw/.test(l.args.join(' '));
    });
    t.assert.strictEqual(errors.length, 0);
});

t.test('selecting Settings without a host Modal logs an error and does not throw', function () {
    var s = setup();
    s.H.clearLogs();
    settingsItem(s.rootMenu).onSelect();
    var errors = s.H.logs().filter(function (l) {
        return l.level === 'error' && /Modal class unavailable/.test(l.args.join(' '));
    });
    t.assert.strictEqual(errors.length, 1);
});

t.test('the status names a queue held past the stale bound', function () {
    var s = setup();
    var K = s.H.Steward.kernel;
    var stale = K.TIMEOUTS.QUEUE_MODAL_STALE_MS;
    var info = null;
    K.queue.deferral = function () { return info; };
    K.ui.status.refresh();
    t.assert.strictEqual(K.ui.status.get(), 'Active — 1 module');
    info = { since: 0, ms: stale - 1, ids: ['X'], depth: 1 };
    K.ui.status.refresh();
    t.assert.strictEqual(K.ui.status.get(), 'Active — 1 module');
    info = { since: 0, ms: stale + 120000, ids: ['X'], depth: 1 };
    K.ui.status.refresh();
    t.assert.ok(/ — queue held 12 min$/.test(K.ui.status.get()), K.ui.status.get());
    t.assert.strictEqual(K.ui.status.get(), 'Active — 1 module — queue held 12 min');
    K.queue.deferral = function () { throw new Error('probe'); };
    K.ui.status.refresh();
    t.assert.strictEqual(K.ui.status.get(), 'Active — 1 module');
});

t.test('refreshRecords runs in one read pass', function () {
    var s = setupBeta();
    var hr = s.H.Steward.kernel.hostRead;
    var origPass = hr.pass;
    var passes = 0;
    hr.pass = function (fn) { passes++; return origPass(fn); };
    s.beta.passes.length = 0;
    s.H.Steward.kernel.ui.status.refresh();
    hr.pass = origPass;
    t.assert.strictEqual(passes >= 1, true);
    t.assert.strictEqual(s.beta.passes.length, 1);
    t.assert.strictEqual(hr.inPass(), false);
});

// ---- Dashboard entries ------------------------------------------------------

// Boots like setup() with an optional module on the Economy dashboard,
// registered before init like every module.
function setupWithEconomy(withEconomy) {
    var H = harness.boot({ sections: ['kernel'] });
    var M = installMenuStubs(H);
    var rig = hostStubs.installModal(H);
    H.Steward.kernel.ui.ensureStyle = function () {};
    if (withEconomy) {
        H.Steward.kernel.register({
            id:       'eco',
            priority: 'PriorityNormal',
            isReady:  function () { return true; },
            plan:     function () {},
            ui: {
                tab: 'production',
                dashboard: H.Steward.Dashboard.Economy,
                section: { id: 'eco', title: 'Eco', render: function () {} }
            }
        });
    }
    H.Steward.kernel.ui.init();
    return { H: H, rootMenu: M.rootMenu, rig: rig };
}

function dashboardItems(rootMenu) {
    var sub = rootMenu.getItemByName('StewardRoot').submenu;
    var names = [];
    for (var i = 0; i < sub.items.length; i++) names.push(sub.items[i].name);
    return { sub: sub, names: names };
}

t.test('the economy entry follows the dashboard entry, once', function () {
    var s = setupWithEconomy(true);
    var names = dashboardItems(s.rootMenu).names;
    var at = names.indexOf('StewardOpenDashboard');
    t.assert.ok(at >= 0);
    t.assert.strictEqual(names[at + 1], 'StewardOpenEconomy');
    t.assert.strictEqual(names.filter(function (n) { return n === 'StewardOpenEconomy'; }).length, 1);
});

t.test('the economy entry is disabled while no module is on that window', function () {
    var s = setupWithEconomy(false);
    var d = dashboardItems(s.rootMenu);
    t.assert.strictEqual(d.sub.getItemByName('StewardOpenEconomy').enabled, false);
    t.assert.strictEqual(d.sub.getItemByName('StewardOpenDashboard').enabled, true);
});

t.test('the economy entry is enabled with a module and opens the economy modal', function () {
    var s = setupWithEconomy(true);
    var item = dashboardItems(s.rootMenu).sub.getItemByName('StewardOpenEconomy');
    t.assert.strictEqual(item.enabled, true);
    item.onSelect();
    t.assert.strictEqual(s.rig.made[s.rig.made.length - 1].id, 'StewardEconomy');
});

t.test('the status names the autoTSO hold while it runs', function () {
    var s = setup();
    var K = s.H.Steward.kernel;
    K.ui.status.refresh();
    t.assert.strictEqual(K.ui.status.get(), 'Active — 1 module');
    s.H.ctx.aQueue = { queue: [], last: K.now() };
    K.foreign.check();
    K.ui.status.refresh();
    t.assert.strictEqual(K.ui.status.get(),
        'Active — 1 module — autoTSO running: map starts and building held');
    s.H.settings.write(K.foreign.NS, { allowAutoTSO: true });
    K.ui.status.refresh();
    t.assert.strictEqual(K.ui.status.get(), 'Active — 1 module — autoTSO running (allowed in Settings)');
    // A detection outlives autoTSO's last action by FOREIGN_RUNNING_MS.
    var later = K.now() + K.TIMEOUTS.FOREIGN_RUNNING_MS + 1000;
    K.now = function () { return later; };
    K.foreign.check();
    K.ui.status.refresh();
    t.assert.strictEqual(K.ui.status.get(), 'Active — 1 module');
});

t.test('a rebuild replaces the root once when the host flips getItemByName after one read', function () {
    var s = setup();
    var K = s.H.Steward.kernel;
    var oldRoot = s.rootMenu.getItemByName('StewardRoot');
    var flip = specStubs.flipAfter(s.rootMenu, 'getItemByName', 1);
    try {
        K.ui.init();
    } finally {
        flip.restore();
    }
    var roots = s.rootMenu.items.filter(function (it) { return it.name === 'StewardRoot'; });
    t.assert.strictEqual(roots.length, 1);
    t.assert.notStrictEqual(roots[0], oldRoot);
});

// A host module with a ~Steward~ submenu and a module whose quick toggle
// joins it through ui.toggleIn. `hostMenu: false` registers the host
// without a menu, so the join has nowhere to go.
function setupJoin(opts) {
    opts = opts || {};
    var H = harness.boot({ sections: ['kernel'] });
    var M = installMenuStubs(H);
    var host = {
        id:       'host',
        priority: 'PriorityNormal',
        isReady:  function () { return true; },
        plan:     function () {}
    };
    if (opts.hostMenu !== false) {
        host.menu = { title: 'Host', items: [{ label: 'Open host', onSelect: function () {} }] };
    }
    H.Steward.kernel.register(host);
    H.Steward.kernel.register({
        id:       'joiner',
        priority: 'PriorityNormal',
        isReady:  function () { return true; },
        plan:     function () {},
        ui: {
            tab: 'misc',
            toggleIn: 'host',
            section: { id: 'joiner', title: 'Joiner', render: function () {} }
        }
    });
    H.settings.write('joiner', { enabled: true });
    var cancelled = [];
    H.Steward.kernel.queue.cancelByModule = function (id) { cancelled.push(id); return 0; };
    H.Steward.kernel.ui.init();
    return { H: H, counts: M.counts, rootMenu: M.rootMenu, cancelled: cancelled };
}

function stewardSub(rootMenu) { return rootMenu.getItemByName('StewardRoot').submenu; }

function hostInner(rootMenu) { return stewardSub(rootMenu).getItemByName('StewardModuleMenu_host').submenu; }

function joinWarns(H) {
    return H.logs().filter(function (l) {
        return l.level === 'warn' && l.args.join(' ').indexOf('toggleIn names no module submenu') >= 0;
    });
}

t.test('a joined toggle is the last host submenu item, after a separator', function () {
    var s = setupJoin();
    var inner = hostInner(s.rootMenu);
    var n = inner.items.length;
    t.assert.strictEqual(inner.items[0].label, 'Open host');
    t.assert.strictEqual(inner.items[n - 2].isSeparator, true);
    t.assert.strictEqual(inner.items[n - 1].name, 'StewardModuleToggle_joiner');
    t.assert.strictEqual(inner.items[n - 1].label, '✓ Joiner');
    t.assert.strictEqual(stewardSub(s.rootMenu).getItemByName('StewardModuleToggle_joiner'), null);
    t.assert.strictEqual(joinWarns(s.H).length, 0);
});

t.test('selecting a joined toggle flips enabled, cancels and writes one label', function () {
    var s = setupJoin();
    var inner = hostInner(s.rootMenu);
    var item = inner.items[inner.items.length - 1];
    settle(s);
    var before = snapshot(s.counts);
    item.onSelect();
    t.assert.strictEqual(s.H.settings.read('joiner').enabled, false);
    t.assert.deepStrictEqual(s.cancelled, ['joiner']);
    t.assert.strictEqual(item.label, '✕ Joiner');
    t.assert.strictEqual(s.counts.labelWrites, 1);
    t.assert.deepStrictEqual(snapshot(s.counts), before);
    item.onSelect();
    t.assert.strictEqual(s.H.settings.read('joiner').enabled, true);
    t.assert.deepStrictEqual(s.cancelled, ['joiner']);
});

t.test('an external flip refreshes a joined toggle in place', function () {
    var s = setupJoin();
    var inner = hostInner(s.rootMenu);
    var item = inner.items[inner.items.length - 1];
    settle(s);
    s.H.settings.write('joiner', { enabled: false });
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(hostInner(s.rootMenu), inner);
    t.assert.strictEqual(item.label, '✕ Joiner');
    t.assert.strictEqual(s.counts.labelWrites, 1);
});

t.test('refreshModuleMenu rebuilds the host with one joined toggle that still refreshes', function () {
    var s = setupJoin();
    t.assert.strictEqual(s.H.Steward.kernel.ui.refreshModuleMenu('host'), true);
    var inner = hostInner(s.rootMenu);
    var joined = inner.items.filter(function (it) { return it.name === 'StewardModuleToggle_joiner'; });
    t.assert.strictEqual(joined.length, 1);
    t.assert.strictEqual(inner.items[inner.items.length - 1], joined[0]);
    t.assert.strictEqual(inner.items.filter(function (it) { return it.isSeparator; }).length, 1);
    settle(s);
    s.H.settings.write('joiner', { enabled: false });
    s.H.Steward.kernel.ui.status.refresh();
    t.assert.strictEqual(joined[0].label, '✕ Joiner');
});

t.test('a toggleIn naming a module without a submenu stays in the main list and warns once per build', function () {
    var s = setupJoin({ hostMenu: false });
    var item = stewardSub(s.rootMenu).getItemByName('StewardModuleToggle_joiner');
    t.assert.ok(item);
    t.assert.strictEqual(item.label, '✓ Joiner');
    t.assert.strictEqual(joinWarns(s.H).length, 1);
    s.H.Steward.kernel.ui.init();
    t.assert.strictEqual(joinWarns(s.H).length, 2);
});
