# Authoring a Steward Module

A module is a small piece of automation that the kernel runs on its tick. This guide walks through writing one from scratch.

## File layout

Every module lives under `src/modules/<id>/`. By convention:

```
src/modules/<id>/
├── module.js     # The IIFE that calls Steward.kernel.register({...})
├── settings.js   # Default settings schema
├── ui.js         # Settings panel (optional)
└── guide/
    ├── page.html # The module's user-guide page (required)
    └── img/      # Screenshots for that page (optional)
```

If the module grows, you can split it into more files. The build picks them up alphabetically per directory. Just make sure `module.js` is concatenated last so its `register` call sees the rest of the module's helpers.

## The minimum viable module

```js
// src/modules/hello/module.js
(function (S) {
    S.kernel.register({
        id:       'hello',
        priority: S.Priority.Idle,
        isReady:  function () { return true; },
        plan:     function (ctx) {
            S.kernel.log('hello', 'tick', ctx.tick, 'now', ctx.now);
        }
    });
})(Steward);
```

That is a complete module. After `npm run build`, the module is part of the `user_steward.js` bundle, and the kernel will call its `plan` once per tick.

## Anatomy of a real module: `collect`

```js
// src/modules/collect/settings.js
(function (S) {
    S.modules.collect = S.modules.collect || {};
    S.modules.collect.defaultSettings = {
        enabled:   true,
        pickups:   true,
        lootBoxes: true
    };
})(Steward);
```

```js
// src/modules/collect/module.js
(function (S) {
    var state = {
        lastRun:       0,
        cooldownUntil: 0
    };

    function settings() {
        return S.kernel.settings.merged('collect', S.modules.collect.defaultSettings);
    }

    S.kernel.register({
        id:       'collect',
        priority: S.Priority.Normal,
        boot:     function () {
            // Store each default key that is missing
            S.kernel.settings.seed('collect', S.modules.collect.defaultSettings);
        },
        isReady:  function (ctx) {
            var s = settings();
            if (!s.enabled) return false;
            if (!ctx.zone.isHome) return false;
            if (ctx.now < state.cooldownUntil) return false;
            return true;
        },
        plan:     function (ctx) {
            var s = settings();
            var enqueued = 0;

            if (s.pickups) {
                var pickups = S.core.buildings.list({ /* predicate from core */ });
                for (var i = 0; i < pickups.length; i++) {
                    S.kernel.queue.add('collect', [S.core.buildings.grid(pickups[i])]);
                    enqueued++;
                }
            }

            if (s.lootBoxes) {
                // similar
            }

            S.kernel.log('collect', 'queued', enqueued, 'actions');
            state.lastRun = ctx.now;
            state.cooldownUntil = ctx.now + 30000;
        }
    });
})(Steward);
```

## The `register` spec

| Field      | Required | Type      | Notes                                                            |
|------------|----------|-----------|------------------------------------------------------------------|
| `id`       | yes      | string    | Unique. Used as logger category, settings namespace, UI label.   |
| `priority` | yes      | enum      | `Steward.Priority.{Critical,Normal,Idle}`.                       |
| `isReady`  | yes      | `(ctx)→bool` | Cheap. Errors are treated as `false`.                         |
| `plan`     | yes      | `(ctx)→void` | Called when `isReady` returns true. Errors are swallowed and logged. |
| `boot`     | no       | `()→void` | One-shot, called after registration completes.                   |
| `ui`       | no       | object    | Dashboard section: `{ tab, section: { id, title, icon, render, ... }, dashboard }`. `dashboard` picks the window (`Steward.Dashboard.General` by default, or `Economy`). See [UI](#ui). |
| `menu`     | no       | object    | Native `~Steward~` submenu: `{ title, items }`; `items` is an array or a function returning one. See [UI](#ui). |
| `homeOnly` | no       | boolean   | `true` for a module whose actions belong to the home island. It then acts only while the home map is loaded and settled, and its queued actions are dropped while it is held. The home-only modules are explorers, geologists, mail, mining, production, quests and rebuild. A non-`homeOnly` module that sends something to the home island asks `S.core.zone.homeRefusal` before the send. It keeps no home check of its own. See [SCHEDULER.md](SCHEDULER.md#home-only-modules). Default `false`. |

See [`SCHEDULER.md`](SCHEDULER.md) for the contract details.

## Settings

Modules own their settings schema. Read and write through the kernel. The module id is the namespace:

```js
var s = Steward.kernel.settings.read('collect');     // returns object or null
Steward.kernel.settings.write('collect', { enabled: true, pickups: false });
```

The kernel persists settings to a single JSON file on disk. Do not write outside the namespace of your module.

### Defaulting

Two patterns are common:

**Lazy:** `read()` returns `null` until the first write. On each call, the module uses the kernel merge to lay its stored values over the defaults.

```js
function settings() {
    return Steward.kernel.settings.merged('collect', Steward.modules.collect.defaultSettings);
}
```

`merged(id, defaults, opts)` returns a fresh deep copy, so the caller may change it freely. `Steward.kernel.settings.copy(v)` is the same JSON copy. With no options, defaults come first and every stored key wins, whatever its type. Options:

- `only: true`: keep only keys that the defaults declare. A stored extra key is dropped.
- `typed: true` (with `only`): a stored value wins only when its type equals the default's type.
- `rows: { <key>: mode }`: the named key holds a map of rows, and the merge works row by row. `'replace'`: a stored row replaces the default row whole. `'fields'`: the merge lays a stored object row over the default row field by field. A stored-only row passes through raw. `{ template: T }`: each row is `T`, then the default row, then the stored row.

Keep exactly one reader per module, in the file that owns it. Other files call that export at call time (`S.modules.<id>.readSettings()`). They never repeat the merge or fall back to the raw defaults. Delay defaults (`dispatchDelay`, `actionDelay`) derive from `Steward.kernel.TIMEOUTS.QUEUE_ACTION_GAP_MS` (1500) instead of a literal.

**Eager:** seed defaults in the `boot` hook, so later reads always return populated data.

```js
boot: function () {
    Steward.kernel.settings.seed('collect', Steward.modules.collect.defaultSettings);
}
```

`seed` writes only if nothing usable is stored or a default key is missing. A stored value always wins.

Eager is friendlier for debugging, because you can inspect `settings.json` and see what every module expects. Prefer it.

`write` deep-merges into the stored object. If a later `write` leaves out a key or array entry that was stored once, the stored one is not removed. Records that a module creates and deletes (for example adventure run templates, one JSON file per record) do not belong in settings. Keep them in files under `Steward.kernel.files.stewardDir('<module>/<folder>')`, which returns `{ dir, where }` or `null`. Write each one with `Steward.kernel.files.writeText`. Run state that must survive a client restart is the same case (the adventures run file, `run.json`). It goes in a steward file written with `writeText`, not in settings. A small record can use its own settings namespace (quests uses `questsState`). Publish the name as `STATE_NS` on the module's `S.modules` entry. Then the settings backups do not include the namespace, and a restore keeps it.

## Enqueueing actions

`plan` should not perform side effects directly. It should enqueue actions:

```js
Steward.kernel.queue.add('collect', [grid]);
```

Actions are registered separately:

```js
Steward.kernel.queue.action('collect', function (params) {
    var grid = params[0];
    // perform the actual game-API call
});
```

The kernel paces action execution. One `plan` call can enqueue dozens of actions. The queue drains FIFO.

### Cancelling on disable

When your module exposes an "off" switch, drop pending queued actions immediately. Then users do not see your work continue for tens of seconds after they disable you:

```js
S.kernel.queue.cancelByModule('your-module-id');
```

The kernel automatically tags actions enqueued from inside your `plan()` or `boot()` with the id of your module. You do not pass it explicitly. See `SCHEDULER.md` for the full contract.

### Plan is transactional — write it that way

`plan()` runs once per cycle. Once it returns, the kernel will **not** call it again until every action it enqueued has completed (or been cancelled). Implications:

- **Don't worry about re-entry.** You can safely scan game state and enqueue everything you found. The busy contract guarantees that no second invocation races with the first.
- **Long-running game operations** that the queue does not fully represent (an adventure mid-flight, a production order placed) need additional gating in `isReady`. Return `false` while the operation is in progress; return `true` when it completes or is cancelled.
- **Don't enqueue a "watcher" that re-enqueues itself forever.** The natural cycle is: scan → enqueue → drain → become idle → next tick re-evaluates `isReady`. If you need periodic checks during a long operation, that is the job of `isReady`, not of the queue.

See `SCHEDULER.md` "Module busy contract" for the full mechanism.

## Logging

```js
Steward.kernel.log('collect', 'queued', n, 'pickups');
Steward.kernel.warn('collect', 'unexpected building shape:', JSON.stringify(b));
Steward.kernel.error('collect', 'failed to read game state:', e);
```

Use the `id` of your module as the category. Do not log inside hot loops.

## UI

A module shows things in the native menu and the dashboard through two optional fields of its register spec.

- `ui` adds a section to one dashboard tab. `tab` is one of `specialists`, `geologists`, `mining`, `buildings`, `mail`, `events`, `production`, `quests`, `rebuild` or `misc`. The Overview is built by the dashboard and is not a tab a module can target. `misc` renders on the Settings screen. It is for tools and module settings that need no dashboard tab (the diagnostics probes, the adventures stuck-step limit). `section.id` only has to be unique. It is not the settings buffer key. The buffer namespace is the module `id` (`collect` registers section `collect_pickups` and its buffer is `collect`). `render($main, h)` runs when the screen draws the section; `h` is `S.kernel.ui.helpers` (see below).
- Section fields: `title` is the native quick-toggle label, so never change it for a module with an `enabled` flag. `heading` is the optional card, tile, nav and footer name (default `title`). `icon` is one Unicode glyph. `summary(h)` returns the compact strip text and reads the buffer through `h`. `side($side, h)` fills an optional settings column (split layout), with `wide: true` for the wider column. `render($main, h)` is required. It fills the right column when `side` exists, else the whole panel. `tiles(h)` returns Overview tiles `{ title, icon, lines, badge, links, toggle }`. `runsNow: true` (misc only) lists the section under "Runs at once" and sets the footer note. There is no per-section action button. A module draws its own runs-now buttons with `h.button` and marks them with `h.now()`.
- `ui.dashboard` picks the window that shows the section and the module's Overview tiles: `Steward.Dashboard.General` (the Steward dashboard, and the default when the key is missing) or `Steward.Dashboard.Economy` (the Economy Advisor window, opened from its own `~Steward~` menu entry). Values come from the enum in `src/kernel/15_enums.js`. The kernel logs an unknown value, treats it as General and keeps the section. The module declares `ui.dashboard` once at registration. It is fixed then, and the user cannot configure it. Misc tiles follow the same rule. A tab that both windows use shows on each with only the sections of that window. The menu entry of a window with no module is greyed out.
- `ui.toggleIn` is a module id such as `production`, not a tab id. It draws the quick toggle of this module at the end of the ~Steward~ submenu of the named module, after a separator. The toggle is then not in the main list (rebuild joins the submenu of production). If the named module is unknown or has no `menu`, the toggle stays in the main list and the kernel logs a warning. Thus the switch never disappears.
- Use `title` for the native label. Use `heading` when the card needs a different name. The footer names the unsaved changes of a module by `heading`.
- Hover hints: every steward window shows the `title` of an element as a Bootstrap tooltip (AIR draws no native one). A module only sets `title` on the element or the helper option that sets it. No `data-toggle` or per-element tooltip call is needed, and the tooltip also covers elements drawn after a redraw. If a `title` repeats the start of a table cell's own text, it shows only when the cell truncates that text. The mechanism is `S.kernel.ui.tips` in `src/kernel/90_ui_shell.js`. Never bind a tooltip to `body`.
- Helpers. Layout: `card`, `subHead`, `field`, `grid`, `toolRow`, `banner`, `empty`. Controls: `toggle`, `input`, `number`, `dropdown`, `button`, `link`, `chips` (items may carry `active: true` for multi-select). Data: `table` (a row may be `{ span }` for one full-width cell), `stats`, `badge`, `statusBadge`, `now`, `duration`, `clock`. Buffer: `settings`, `update`, `set`, `get`, `shown`, `escape`, `isChanged`, `baseline`, `fit`.
- `h.clock` and `h.duration` delegate to `Steward.kernel.text`. A module builds any other time, minute or plural text with those helpers (`Steward.kernel.text.clock`, `minText`, `plural` and so on). It does not keep a local copy.
- Bound controls take `ns` (the module id) and `path` (dotted). On a change they write the value to the buffer through `h.set` (or `opts.write(value)`). They mark themselves `steward-dirty` when the value differs from the stored value. Then they call `opts.onChange`. A reverted value counts as no change.
- `baseline(ns, shown)` tells the buffer what the screen shows when that differs from the stored value. The values differ when the module's own reader merges in defaults. Call it once in `render` before drawing, so showing a default never counts as an unsaved change. `h.shown(ns, readSettings(), rows)` returns the values that a view draws: the buffer laid over the merged settings. The result is a copy, and the buffer is never written. `rows` takes `'fields'` or `'replace'` per key, like the merge.
- Escaping: every string that you pass to a helper goes in as text. Only table cells written `{ html: '...' }` take markup, and the caller must have run `h.escape` on every user string in them.

```js
// shape only
section: {
    id: 'mining', title: 'Mining', heading: 'Mining', icon: '⛏',
    summary: function (h) { return h.settings('mining').enabled ? 'On' : 'Off'; },
    render: function ($main, h) {
        h.baseline('mining', readSettings());
        $main.append(h.card({ title: 'Mining' }).append(
            h.field('Enabled', 'Run mining orders', h.toggle({ ns: 'mining', path: 'enabled' }))));
    }
}
```
- `menu` adds a submenu to the native `~Steward~` menu. Use it for read-only tools, such as opening a tab or showing an alert.

```js
// src/modules/eventcalc/module.js (trimmed)
S.kernel.register({
    id: 'eventcalc',
    // priority, isReady, plan and boot as above
    ui: {
        tab: 'events',
        section: {
            id:    'eventcalc',
            title: 'Event calculator',
            icon:  '⚑',
            render: function ($body, h) {
                // ui.js loads after module.js, so look the renderer up at call time
                return S.modules.eventcalc.renderSection($body, h);
            }
        }
    },
    menu: {
        title: 'Events',
        items: [
            { label: 'Event calculator…', onSelect: function () {
                S.kernel.ui.openDashboard('events');
            } }
        ]
    }
});
```

`S.kernel.ui.openDashboard(tab[, dashboard])` opens a dashboard window on `tab`. With `dashboard` (a `Steward.Dashboard` value), it opens that window. Without `dashboard`, it opens the general window when a general module is on the tab. Otherwise, it opens the first window that has a module on the tab, and the general window when no window has one. The `{ tab }` link of a tile uses the same call when the tab is shown on the other window.

Menu items come in four shapes: an action `{ label, onSelect }`, a separator `{ separator: true }`, a display-only line `{ label, enabled: false }` (no `onSelect`) and a submenu `{ label, items: [...] }`. The children of a submenu use the same four shapes, and the kernel normalizes them the same way. The submenu itself has no `onSelect` and is always enabled. The kernel drops it with a warning when it has no valid children. The kernel builds the submenu with its parent and refreshes it with the parent. An action may also set `enabled` to a function `enabled(pass)`, beside `onSelect`. The kernel evaluates it with the labels and writes the flag only when it changes. Without a function, actionable items stay enabled. An item that depends on game state then reports that itself when selected, as the estimate alert of the event calculator does.

A module may declare `barMenu: { title, items }` to add a root item beside `~Steward~`. The kernel validates it like the submenus of the module. The kernel refreshes it when the bar opens and never on the tick, so its labels and enabled flags are current at each open. Rebuild its items with `S.kernel.ui.refreshBarMenu(id)` only on a user action, never from the tick. In linear menu style it lands in Tools with `~Steward~`. A `barMenu` may also declare `visible: function ()`. While it returns false, the entry stays built but out of the bar, and the module moves it in and out with `S.kernel.ui.showBarMenu(id, on)`. Moving an entry creates no native object, so this may run from `plan()`. A rebuild does not run from `plan()`, and stays on a user action. `src/modules/adventures/runmenu.js` is the example. It groups its stage rows into submenus this way.

`label` may be a function `label(pass)` that returns the text. The kernel re-evaluates label functions on the 5 s status tick and writes only text that changed, in place. `pass` is one plain object shared by all label functions of the module within a single pass. So you can cache an expensive read on it (`pass.maps = ...`) and not repeat the read per item.

`items` may be a function. The kernel evaluates it when it builds the submenu of the module (at init and on `S.kernel.ui.refreshModuleMenu(id)`), never at registration. When the set of items changes (for example a user saved a template), call `S.kernel.ui.refreshModuleMenu(id)` from the user action that caused the change. The call rebuilds only the submenu of that module. Never call it on a timer: every rebuild leaks native objects in the AIR client. The one exception is a single guarded rebuild per bundle instance, when data that the layout needs first becomes readable. This rebuild is deferred out of the status refresh. The adventures submenu does this when the adventure list of the game first becomes readable, so it can show its category folders. `S.kernel.ui.notify(text)` shows a game alert with the `Steward:` prefix. Empty text shows nothing. The adventures module (`src/modules/adventures/menu.js`) is the example.

Dashboard settings go through a buffer. `h.settings(id)` returns it, and `h.update(id, patch)` merges changes into it. The Save button in the footer writes only the namespaces that changed to the settings of the module. Keep state that describes the current moment out of the buffer. A session-only value is cleared when the menu entry reopens the dashboard.

If a dashboard tab does not fit, a module can also own a dialog of its own, opened from its `menu` items (the template dialog of the adventures module is the example). Settings is a dialog of the same kind, with its own id. Such a module registers only a `menu` (plus, if it has settings, a `misc` section), so it gets no dashboard section and no quick toggle. Its dialog uses its own `Modal` id. It calls `S.kernel.ui.ensureStyle(id)` before it is first shown, so it shares the dashboard stylesheet. It passes every user string through `h.escape` before the string reaches the page. The dialog opens with `S.kernel.ui.showModal(modal)` and closes with `S.kernel.ui.hideModal(modal)`, never `modal.hide()`, because a second hide during the fade unbalances the host stage swap (see TSO_API.md, UI helpers). The host hides the dashboard when the dialog shows. If the Save of a dialog writes settings that the dashboard buffers, the dialog calls `S.kernel.ui.releaseDashboard()` right before it shows, as the production window does. A zone load closes host modals and drops unsaved edits.

The host provides the UI primitives. See [`TSO_API.md`](TSO_API.md).

## Error handling

The kernel guards both `isReady` and `plan` with try/catch. If your code throws:

- `isReady` throw → treated as `false`. Logged at WARN.
- `plan` throw → swallowed. Logged at ERROR. The module is unaffected on the next tick.

Do not rely on this as your only error handling. Wrap risky game-API calls in try/catch yourself, so you can decide what to do (skip, defer, disable). Failing silently to the kernel makes diagnosis harder.

## Module lifecycle

```
build:   src/modules/<id>/*.js → bundled into user_steward.js
load:    client loads bundle → IIFE runs → register() called
boot:    kernel runs your boot() hook (if provided)
tick N:  isReady(ctx) → plan(ctx) → kernel drains queue
…
```

There is no module unload. When the host reloads scripts, the new bundle shuts down the scheduler, queue and status interval of the previous instance. The old module closures are then orphaned. Do not start timers of your own (`setInterval`, `setTimeout` loops), because a reload does not stop them. They would keep running beside the new instance. Plan work through `plan(ctx)`, so the kernel owns the timing. To run sooner than the next tick, call `S.kernel.scheduler.wake(id, delayMs)` (see `SCHEDULER.md`, Module wake) instead of a timer. If you need to disable a module at runtime, gate everything behind `settings.enabled` in `isReady`.

One exception exists: a diagnostic chain that is bounded, read-only and stops itself on reload. It captures `S.kernel.lifecycle` when it starts. When `S.kernel.lifecycle` is a different object, each tick returns without work or re-arming. This works because every bundle load assigns a new one. The diagnostics generals sampler (`src/modules/diagnostics/army.js`) is the example. Anything that acts on the game still plans through `plan(ctx)`.

## Naming and discoverability

- Module `id` is lowercase, no spaces, dash-separated if multi-word: `'collect'`, `'auto-mail'`, `'templates-explorers'`.
- Reserve `Steward.modules.<id>` for any state your module wants to publish (helpers, render functions, public read-only data).
- Internal state goes in IIFE-scoped `var`s, not on the namespace.

## Declaring production demand

A module that needs items or troops produced does not order them itself. It tells the production ledger. The planner then prices the request against the requests of all others, in priority order:

```js
Steward.core.production.demand.put('mymodule', 'trip-3', {
    label: 'Trip 3', type: 0, item: 'Rifleman', items: 40,
    basis: Steward.DemandBasis.Stock, priority: Steward.ProductionPriority.RunNow
});
```

- Re-`put` on every pass. A need not renewed within 2 minutes is dropped, so a stopped module never reserves anything.
- To keep other owners away from a kind or item, `hold` it, or register a provider with `provide(owner, fn)` that returns `{ needs, holds }` and is read each time the ledger is read. `src/modules/adventures/demand.js` is the example. It holds troops while a template run is active.
- No timers. A provider is a pure read of state that the module already keeps, and the `plan()` of the module does the re-`put`. Do not start an interval or a delayed call to keep an entry alive.
- Only the `actFor` owner orders. Pass your own id to `production.plan` and send what it returns with `production.orderIn`.

See [CORE_USAGE.md](CORE_USAGE.md), Rule 6.5.

## Where to look for examples

- `src/modules/collect/` (v0.1) — the canonical reference module once it lands in P3.
- autoTSO's `aBuildings.collectibles` (`autoTSO/user_auto.js:5021`) — proven game-side logic to mirror.

## User guide page

Every module directory needs `guide/page.html`, or `npm run guide` and CI fail. The
file is an HTML fragment. The build adds the crumb, the sidebar and the page title.
The title is the `ui.section.title` of the module, so the page has no `<h1>`. It is
not bundled or linted, and the ES5 rule does not apply to it.

The page has this structure:

- A lead, `<p class="ug-lead">`: one sentence that says what the module is for.
- `<h2>What you can do</h2>` with one `ug-story` per use case. Each story says
  where to find the control (dashboard tab, Settings group, menu entry). It quotes
  on-screen labels verbatim:

  ```html
  <div class="ug-story">
    <p class="ug-want">You want to ...</p>
    <dl><dt>Steps</dt><dd><ol><li>...</li></ol></dd>
        <dt>Result</dt><dd>...</dd></dl>
  </div>
  ```

- `<h2>Settings</h2>` with one intro sentence and one `ug-set` per settings key:

  ```html
  <div class="ug-set">
    <h3><code>key</code></h3>
    <p class="ug-def">Default: ...</p>
    <p>Meaning.</p>
    <p><em>Change it when</em> ...</p>
  </div>
  ```

- `<h2>Notes</h2>`: optional, and the last `h2` when present.

Name screenshots `<id>-<what>.png` and keep them in `guide/img/`.

`node scripts/userguide.js --check src/modules/<id>/guide/page.html` checks one page
against these rules. `node scripts/userguide.js --out <dir>` builds a preview of the
whole guide into `<dir>`.

Follow [STYLE.md](STYLE.md) for the wording of the page.

## Testing

Steward has a small custom test runner at `tests/runner.js`. Tests load source files into a fresh `vm` context per test, with stubbed host globals. So you can exercise pure logic and planner decisions without an AIR client.

```bash
npm test                                    # all tests
node tests/runner.js tests/core/foo.test.js # single file
```

The test API is flat: `var t = require('../runner'); t.test(name, fn);` plus `t.assert` (the built-in `assert.strict` of Node). There is no describe/it nesting and no global `expect`.

The harness gives each test a fresh Steward, capturable kernel logs and queue, and an in-memory settings store:

```js
var t = require('../runner');
var harness = require('../harness');

t.test('plan enqueues nothing when disabled', function () {
    var H = harness.boot();
    H.settings.write('mymodule', { enabled: false });
    H.module('mymodule').plan({ zone: { isHome: true } });
    t.assert.strictEqual(H.queued().length, 0);
});
```

Stubs live under `tests/stubs/`:

- `host.js` — `game`, `loca`, `air`, `$`, `settings`, `globalFlash`. Defaults are no-ops or null sentinels, so an accidental host call surfaces as a loud failure rather than a silent zero.
- `zone.js` — fluent fake-zone builder: `zone().deposits('IronOre', [...]).building({...}).specialists([...]).buildQueue(used, max).mountOnPlayer(player)`.
- `specialists.js` — factories for `geologist({...})`, `explorer({...})`, `task(typeId, subTypeId)`.
- `kernel.js` — wraps `kernel.log/queue.add/settings.read/write` after source load with capturing versions. The harness wires this for you.

Canonical example: `tests/modules/geologists.test.js`. It builds a zone with a single idle geologist, writes settings, calls `plan()` and asserts the resulting `queue.add` payload. This is an end-to-end planner test in ~25 lines.

What the runner does **not** cover: `SendServerAction` payloads (host-side state), UI rendering against the dashboard DOM, anything that depends on AIR-only globals. The live-host smoke test in the plan of each module still validates those.

When you add a module, write planner tests alongside the implementation. Lint already ignores `tests/`, so test files use modern JS freely. Only `src/` is held to the AIR-32 ES5 subset.
