# Steward Architecture

Steward is a userscript for the Adobe AIR–based TSO client. It has three concentric layers:

```
┌────────────────────────────────────────────────────────────┐
│  modules/   ← opt-in automation (collect, mining, …)       │
│      ▲                                                      │
│      │ depends on                                           │
│      ▼                                                      │
│  core/      ← general TSO library (no policy)              │
│      ▲                                                      │
│      │ depends on                                           │
│      ▼                                                      │
│  kernel/    ← scheduler, queue, settings, logger, UI shell │
└────────────────────────────────────────────────────────────┘
```

The kernel knows nothing about TSO, with two run-time exceptions: `38_foreign.js` (autoTSO's globals) and `39_home.js` (the home island check). The core library knows TSO but does not decide *what* to automate. Modules decide that, and use the kernel and core to do the work.

## Single global namespace

Everything attaches to `Steward`:

```
Steward
├── kernel
│   ├── log, warn, error
│   ├── settings        ← read(module), write(module, obj) (deep merge), replace(module, obj) (assign one namespace whole, drops removed keys), replaceAll(map) (replace every steward namespace, drops absent ones), merged(module, defaults, opts) (stored over defaults, fresh copy), seed(module, defaults) (store missing default keys), copy(v) (JSON deep copy)
│   ├── files           ← file API: writableDir, readText, writeText, readBytes, writeBytes, list, remove, browse
│   ├── semver          ← parse, compare, running, isNewer, autoInstallable (version strings, VersionKind)
│   ├── sha256          ← binary, utf8, bytes, toBinary (digest of a string or an air.ByteArray)
│   ├── register({...}) ← module registration
│   ├── scheduler       ← internal — tick loop, cursors
│   ├── queue           ← internal — FIFO action queue
│   └── ui              ← in-game menu shell, dashboard and Settings screens
├── core
│   ├── zone
│   ├── buildings
│   ├── specialists     ← lookup, dispatch, picks, general orders (move, attack, star, send to zone), send guard
│   ├── deposits
│   ├── packets
│   ├── pickups        ← quest objects and collectibles, click action
│   ├── tributes       ← bonus-building tributes: state and collect click
│   ├── filestore       ← the one load/write layer for a persisted state file (ledger.json, mining's holds.json)
│   ├── ledger          ← persisted send-once ledger: sent, unseen, stale, time-boxed holds (`holdMs`); one breaker per owner (rebuild, mining)
│   ├── locale
│   ├── mail            ← inbox headers, bodies, subscribe/news, verified mail actions
│   ├── events
│   ├── actions         ← send / verify / retry runner for write actions
│   ├── adventures      ← adventure definitions, own adventures, close action
│   ├── army            ← troop pool, squads, supply plan, raise and unload actions
│   ├── battles         ← battle-file loader and validator
│   ├── breaker         ← run counter and probe cooldown; named instances (send guard, mining buffs, mining builds, production orders and buffs, rebuild)
│   ├── buffing         ← shared building-buff engine: verified apply, per-grid hold, breaker; one instance per owner (mining, production)
│   ├── buffs           ← buff stock and definitions; actions speed, camp, population, map, building
│   ├── construction    ← building placement, upgrade and rebuild action defs, verified on the grid
│   ├── mail            ← opens the chosen mail types on the home island (Mail card on the Mail tab, 60 s read, up to 10 mails per dismiss, holds while the mail window is open)
│   ├── production      ← queue profiles and entries per type, generic order, complete, on/off, planner, demand ledger
│   ├── quests          ← quest pool and claim action
│   ├── resources       ← resource amount and free population reads
│   ├── shells          ← depleted-shell reads: ready, changed, the rebuild diagnostic (the constructing test lives in buildings)
│   └── sound           ← pause alert sound
├── modules
│   ├── adventures      ← run templates and scenario runs (see [SCENARIOS.md](SCENARIOS.md) and [WAVES.md](WAVES.md)), the run series (home, travel, waves, end of map, return, retrain) and its executors; template steps (unload, send home, pause, timed wait) and Send to the star run on `loader.runStep`, the one step driver
│   ├── production      ← automatic queues (one order while a queue is idle), producer buffs, Bookbinder completion and the "Steward production" window (Production Manager, Queues, Settings)
│   ├── updater         ← release check, verified install, settings backups and restore (see RELEASING.md)
│   └── <id>            ← exposed only if the module chooses to publish state
└── (shared enums)
    ├── Priority
    ├── Building
    ├── SpecialistType
    ├── SpecialistStatus
    ├── SkillModifier
    ├── ExplorerTask
    ├── GeologistTask
    ├── TroopClass
    ├── BattleLine
    ├── BattleProblem
    ├── ActionResult
    ├── GeneralTask     ← declared in the kernel, filled by core/specialists/orders.js
    ├── SpeedBuffChoice
    ├── TemplateStep    ← filled by modules/adventures/steps.js
    ├── VersionKind     ← declared in the kernel, used by kernel/18_semver.js
    ├── UpdateState     ← declared in the kernel, used by modules/updater
    ├── UpdateFailure   ← declared in the kernel, used by modules/updater
    ├── InstallStep     ← declared in the kernel, used by modules/updater
    ├── MailKind        ← declared in the kernel, filled by core/mail.js
    ├── FileError
    ├── FileLocation
    └── LogLevel
```

## Module pattern

Every source file is an IIFE that takes the namespace and attaches to it:

```js
(function (S) {
    S.core.zone = {
        isHome: function () { /* ... */ }
    };
})(Steward);
```

This works because:

- The bundle is a single concatenated script, so there are no modules to import.
- Adobe AIR has no module system anyway.
- The IIFE keeps each file's locals scoped, while the assignment makes the public surface explicit.

## Bundle order

The build script (`scripts/build.js`) concatenates files in this order:

1. `src/kernel/<NN>_*.js` — sorted by filename. The numeric prefix sets the load order.
2. `src/core/**/*.js` — sorted by name within each directory. A folder loads before a file of the same name, so `core/production/*.js` runs before `core/production.js`. The folder files create `Steward.core.production` when it is missing and `production.js` extends it.
3. `src/modules/**/*.js` — sorted by directory then filename.
4. `src/vendor/**/*.js` — optional, last.
5. Generated scenarios chunk (`scenarios/*.json` as `Steward.modules.adventures.builtinScenarios`) — after the modules section.

The numeric prefixes inside `src/kernel/` matter: `00_namespace.js` runs before `40_registry.js` runs before `70_lifecycle.js`. Once the kernel is fully attached, core files can rely on `Steward.kernel.*` being there. By the time module files are concatenated, both kernel and core are available.

`05_reload.js` runs right after the namespace. When the host reloads userscripts into the same page and global, the new bundle finds the previous instance there. It then shuts that instance down before any later kernel file replaces its `Steward.kernel.*` slots. Every later kernel file must therefore come after it.

`18_semver.js` and `19_sha256.js` follow `17_files.js` and need only the namespace. The updater module calls them at run time.

`core/filestore.js` loads after `core/events.js` and `core/events/` and before `core/ledger.js`. At run time, the ledger builds its file layer from it. Mining's `holds.json` uses the same store.

`17_files.js` follows the same rule and sits before `20_logger.js`, because the logger resolves its own log file through the file API.

The kernel UI is five files that rely on that order. `89_ui_style.js` loads first. It creates `Steward.kernel.ui` and `ui.views`, and owns the colour tokens, the layout numbers, the generated stylesheet and `ensureStyle`. `90_ui_shell.js` owns the native menu, pause, the settings buffer with its change counting, the screen lifecycle (open, footer, Save, Close) and edit guards. `91_ui_helpers.js` holds the helper set modules draw with (`Steward.kernel.ui.helpers`) plus `settingsParse` and `settingsShow`. `92_ui_dashboard.js` registers the dashboard view, which serves one window per `Steward.Dashboard` category. The windows are the Steward dashboard (General) and the Economy Advisor window (Economy). The window table `Steward.kernel.ui.dashboards` in `90_ui_shell.js` names each one, and each module's `ui.dashboard` picks its window. `93_ui_settings.js` registers the Settings view. A view is looked up only when a screen opens, so no file needs a later one at load time. The dashboard's Overview tab is built by the dashboard itself from the registry (tiles, adventure state, build row). It is not a module tab.

`36_hostread.js` holds `Steward.kernel.hostRead`: the single member read (`call`), the host vector copy (`list`) and the read-pass memo (`pass`, `cached`, `inPass`). It sits after `35_host.js` and before `40_registry.js`. It needs only the namespace, and core readers call it at run time, so no later file is needed at load time.

`38_foreign.js` holds `Steward.kernel.foreign`: the detector for the other scripts that run in the same client, driven by one `SCRIPTS` list (autoTSO, which is `user_auto.js`, and drunkenMiner). It is also the one gate that core actions, `removeDepleted` and the module waits consult. Each send def names a hold scope from `S.ForeignHold` (MapStart, Building, DepositRemoval, Production, Quests). `heldBy(scope)` says whether a script that holds that scope is running and not allowed. `busyGrids` lists the grids that drunkenMiner works on. `list` and `describe` feed the status line and the Settings card. The detector reads autoTSO's globals and menu item and drunkenMiner's `window.TSO_DrunkenMiner` runtime (apiVersion 2) without writing. It rechecks lazily every `FOREIGN_RECHECK_MS` (no timer) and counts autoTSO as running for `FOREIGN_RUNNING_MS` after its last action. The settings `steward.foreign.allowAutoTSO` and `steward.foreign.allowDrunkenMiner` (Settings > General, off by default) override the detector per script. autoTSO holds map starts, building, deposit removal and quests. While autoTSO holds quests, the quests module does nothing. drunkenMiner holds mine building, upgrades and production switches. The file sits after `37_read.js` and before `40_registry.js`. `70_lifecycle.js` checks once at boot.

`39_home.js` holds `Steward.kernel.home`: the one home-island check. A zone is home only when `isOnHomzone()` is true, the signed-in player is the home player and the viewed zone is the home zone. Any member that cannot be read makes the check unreadable, never home. Every home reader in steward (zone, construction, buffs, mail, tributes, the mining hold file) derives from it, so the rule lives in one file. It sits after `38_foreign.js` and before `40_registry.js`. At load it needs the namespace, `is` (14), `hostRead` (36) and `read` (37). It reads `game` and the logger only when a check runs, like `38_foreign.js`.

`37_read.js` holds `Steward.kernel.read`: the Result type (`ok`, `partial`, `unreadable`, `notReady`), the source registry (`source`, `get`) and the bounded `wait`. Every non-static Result is stamped with the zone epoch. `epoch`, `inEpoch` and `fresh` let a consumer reject a result or stored stamp from before a map jump. It sits after `36_hostread.js` and before `40_registry.js`. At load it needs the namespace, `TIMEOUTS`, `LIMITS` and `hostRead`. The zone reader, the registry and the scheduler are called only at run time, so every core file can register its sources while it loads.

`core/mail.js` sorts among the other core files by name. At load it fills `Steward.MailKind` (declared in the kernel enums) and registers the read sources `mail.headers` and `mail.body` and the queue actions `core.mail.headers` and `core.mail.body`. It needs only the kernel (`kernel.read`, `kernel.hostRead`, `kernel.text`, `kernel.is`), so it sits after `locale.js` and before `packets.js`. `core.packets`, `core.zone`, `core.actions` and the host are read at call time.

`16_text.js` holds the host-string cleaner and the shared time, duration and count formatters (`pad2`, `date`, `clock`, `dateTime`, `seconds`, `minutes`, `minText`, `hoursMinutes`, `plural`, all under `Steward.kernel.text`). It has no kernel dependencies, so it sits before everything that reads names or writes log lines.

`12_clock.js` holds `Steward.kernel.now()`, the one wall clock (milliseconds, `Date.now()` semantics) that kernel timers and every core or module clock seam default to. It needs only the namespace and sits after `05_reload.js` and before every file that reads time (`20_logger.js`, `37_read.js`, `50_scheduler.js`, `60_queue.js`). A seam reads it at call time, so a test that replaces the slot moves every default at once, while a seam override still wins.

`13_reflect.js` holds `Steward.kernel.reflect`, the one read-only reflection helper over the runtime's `flash.utils`. Diagnostics, the specialists class-name lookup and the probe use it. It needs only the namespace at load and sits after `12_clock.js` and before `14_is.js`.

`21_probe.js` holds `Steward.kernel.probe` (`record`, `snapshot`), which writes a rate-limited dump of an odd host value a guard refused. The interval and the per-session cap come from `TIMEOUTS.PROBE_DUMP_MS` and `LIMITS.PROBE_DUMPS_MAX`. It sits after `20_logger.js` and before `30_settings.js`.

`14_is.js` holds `Steward.kernel.is` (`has`, `array`, `plainObject`, `str`, `trim`, `num`, `finite`, `uniqueId`, `hostMissing`, `hostObject`), the one home of the small value checks that core and modules share. `hostMissing` and `hostObject` are the one rule for host identity and multi-member checks: whether a value is a real host object and which of the given members it lacks. It needs only the namespace and loads before `15_enums.js`, whose `enumKey` and `enumHas` use it at call time. Those two take the enum as an argument, because domain enums are filled later by core and module files, so the kernel cannot read them at load time.

## Lifecycle

```
boot
  ├─ kernel attaches to global Steward
  ├─ kernel.settings.load()
  ├─ core attaches helpers to Steward.core.*
  ├─ each module's IIFE runs and calls Steward.kernel.register({...})
  ├─ ui shell renders the in-game "Steward" menu entry
  └─ scheduler.start()           ← begins the tick loop

tick (every <tickInterval> ms)
  ├─ build ctx (zone, time, session flags)
  ├─ for each priority tier (Critical → Normal → Idle)
  │   ├─ advance the per-tier round-robin cursor
  │   └─ for each module in tier order
  │       ├─ if isReady(ctx): plan(ctx) enqueues work
  │       └─ else skip
  ├─ drain queue (FIFO with per-task delay)
  └─ schedule next tick

shutdown (script reload: the next bundle calls it on the previous instance)
  ├─ scheduler.stop()
  ├─ queue.reset()
  ├─ ui.dispose()            ← stops the 5 s status interval
  └─ flush settings and log
```

The native menu writes a label only when its text changes. Label writes on native items are observed to grow the AIR client's object count, so an unchanged label is skipped on each tick. A module's own submenu is rebuilt only on a user action (`S.kernel.ui.refreshModuleMenu`), apart from the adventures submenu's single guarded rebuild when the game's adventure list first becomes readable. Everything else updates labels in place. A bar menu (`barMenu`, beside `~Steward~`) is not walked by the tick. It writes only when it opens, so the status interval never touches it. It can also leave the bar while its `visible` function is false. `showBarMenu` moves it without a rebuild. Submenu items nested inside a module or bar menu are built with their parent and refreshed with it, so they cost no extra rebuild.

The tick interval defaults to **10 seconds** (configurable via `Steward.kernel.settings.read('scheduler').tickInterval`).

Between ticks a module may ask for one extra `plan()` with `scheduler.wake(id, delayMs)`, floored at 250 ms. The wake moves no tier cursor and no other module, and `scheduler.stop()` clears it. See `SCHEDULER.md`, Module wake.

## Module contract

```js
Steward.kernel.register({
    id:       'collect',
    priority: Steward.Priority.Normal,
    isReady:  function (ctx) { /* return boolean */ },
    plan:     function (ctx) { /* enqueue 0..N tasks */ }
});
```

| Field      | Required | Notes                                                         |
|------------|----------|---------------------------------------------------------------|
| `id`       | yes      | Unique. Used as logger category and settings namespace.       |
| `priority` | yes      | One of `Steward.Priority.{Critical,Normal,Idle}`.             |
| `isReady`  | yes      | Cheap predicate. Called every tick. Errors → treated as `false`. |
| `plan`     | yes      | Called when `isReady` is true. Errors → swallowed and logged. |
| `boot`     | no       | Optional one-shot called once after registration completes.   |
| `settings` | no       | Default settings object; merged on first run only.            |

See [`MODULE_GUIDE.md`](MODULE_GUIDE.md) for a worked example.

## Why this shape

- **Kernel/core/module split** keeps each file's purpose obvious. Search/list operations live in core, and "what to do with a search result" lives in modules.
- **Single namespace + IIFE** maps cleanly to the runtime — no bundler magic required, the build is plain `cat`.
- **Cooperative scheduler** prevents one heavy module from monopolising tick time. See [`SCHEDULER.md`](SCHEDULER.md) for the round-robin cursor mechanics.
- **Shared enums** at `Steward.<Name>` mean that modules never mistype a string. The literal values are prefixed (`'StatusIdle'`, not `'IDLE'`) so they are self-explanatory if they ever appear in logs or settings JSON.

## What sits on top later (not v0.1)

- A diagnostics module exposing kernel/scheduler/core state through the in-game menu.
- A template-system family of modules (explorer/geologist/army loadouts) sharing a config UI surface.
- An auto-update mechanism (out-of-band; deferred indefinitely).
