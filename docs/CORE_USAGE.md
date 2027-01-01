# Using the Core Library

`Steward.core.*` is the general TSO library. Every module uses it. Nothing else should use it. This document is the rulebook for module authors.

## What core gives you

| Namespace            | Purpose                                                      |
|----------------------|--------------------------------------------------------------|
| `Steward.core.zone`        | Current zone identity, navigation, predicates.         |
| `Steward.core.buildings`   | Find, list, classify buildings.                        |
| `Steward.core.specialists` | Find, list, classify, dispatch specialists.            |
| `Steward.core.deposits`    | Find, list deposits.                                  |
| `Steward.core.packets`     | `SendServerAction` and `SendMessagetoServer` wrappers. |
| `Steward.core.locale`      | `loca.GetText` shorthand + safe formatter.            |
| `Steward.core.events`      | Active events and their per-task modifiers.           |
| `Steward.core.adventures`  | Adventure definitions, grouped for the template maker, the player's own open adventures, and whether an adventure counts for a quest step. |
| `Steward.core.army`        | Free troop pool, squads, composition checks, supply plan. |
| `Steward.core.battles`     | Battle-file loader and validator against the army.    |
| `Steward.core.buffs`       | Star-menu buff stock (including adventure maps), buff definitions, building production buffs and the start of a quest from its start item. |
| `Steward.core.deposits.refill` | Deposit refills: which items fill which resource, the units in the star menu, the deposits that take a refill, and the apply action. |
| `Steward.core.effectbuffs` | Items that act at once on a building: which buildings an item can go to, and the apply action. With `opts.workyards`, `targets()` also lists the workyards that an ordinary production buff can go to. A workyard that the buff reaches only through `Workyard` must also pass `S.core.buildings.takesWorkyardBuff`. |
| `Steward.core.breaker`     | Run counter and probe cooldown; named instances for the send guard and mining buffs. |
| `Steward.core.actions`     | Runs write actions: send, verify by observation, retry once. |
| `Steward.core.quests`      | Quest pool reads, `named()` (does a quest of one of these names exist, null when unreadable), click-trigger and pick-up names, quest steps and chains, and the read, claim and payment actions. |
| `Steward.core.pickups`     | Clickable quest objects and collectibles of the viewed zone, and the click action. |
| `Steward.core.tributes`    | Tribute buildings of the home island (Christmas Tree, Balloon Market, Flying House, Ghost Ship, Smokehouse Mini), their ready / cooling / unknown state and the click that takes one. |
| `Steward.core.production`  | Queue profiles and entries per production type, item info, generic order and complete actions, the on/off action, the planner and the demand ledger. |
| `Steward.core.buffing`     | Shared building-buff engine: verified apply, per-grid hold after an unseen apply, claims between owners, one breaker per owner. |
| `Steward.core.construction` | Place and upgrade action defs for one grid, verified by observation, never retried, and `capacity()`, the Result of build-queue slots and building licences. |
| `Steward.core.resources`   | Resource amount and free population reads.            |
| `Steward.core.mail`        | Inbox headers and bodies as Results, shared single-flight refresh, subscribe/news, and verified mail actions: dismiss, trade, own-trade collect, invite; every write held while the game's mail window is open. |

Write actions are defs: plain objects with `precheck`, `send`, `check` and so on. The core that owns the action builds them, for example `S.core.army.raise`, `S.core.quests.claim`, `S.core.pickups.click`, `S.core.production.order`, `S.core.mail.dismiss` and `S.core.mail.trade`. They run through `S.core.actions.attempt(def, onDone)`, which verifies by positive observation: a failed read or a missing object never counts as success. Which action to run and when stays with the module. The cores stay policy-free. Readers that defs rely on report a failed read as `null`, never as zero or an empty list. A def may add `observable()`. While it returns false, no check runs and the wait does not use up the verify window, up to a fixed cap (`S.core.actions.HOLD_MAX_MS`).

For the detailed API, read the source files in `src/core/`. They are the canonical reference.

## Rule 1: don't reach past the helpers

Core returns **raw game objects**. That is intentional, because it keeps the layer cheap. But it also makes it tempting to chain into game internals from your module:

```js
// BAD — module reaches into the game API directly
if (b.GetGOContainer().mIsAttackable && !b.GetGOContainer().mIsLeaderCamp && b.GetGOContainer().ui !== 'enemy') {
    // ...
}

// GOOD — module asks core
if (Steward.core.buildings.isAttackable(b) && !Steward.core.buildings.isEnemy(b)) {
    // ...
}
```

If a helper that you need does not exist yet, **add it to core**. Three signs that you should:

1. You are about to write the same multi-step expression a second time.
2. The expression depends on game-internal field names (anything starting with `m`, `Get*`, `_`).
3. The expression encodes a meaningful concept (`isCollectible`, `isHome`, `hasArmy`).

Helpers are cheap to add. The cost of *not* adding them is high: duplicated logic, and decay when the game API changes.

## Rule 2: never compare against bare strings

Steward exposes shared enums for everything that has a fixed set of values:

```js
Steward.Building              // BuildingButchers, BuildingBakery, …
Steward.SpecialistType        // SpecialistGeneral, SpecialistCarrier, SpecialistExplorer, SpecialistGeologist
Steward.SpecialistStatus      // StatusIdle, StatusWorking, StatusTraveling, StatusReturning, StatusUnavailable
Steward.SkillModifier         // ModifierSearchTime, ModifierLootRolls, …
Steward.ExplorerTask          // TaskExplorerShort, …
Steward.GeologistTask         // TaskGeologistSearch, …
Steward.Priority              // PriorityCritical, PriorityNormal, PriorityIdle
```

Always use the enum reference at the call site:

```js
// BAD
if (Steward.core.specialists.classify(s) === 'SpecialistCarrier') { /* ... */ }
if (skill.modifier === 'searchtime') { /* ... */ }

// GOOD
if (Steward.core.specialists.classify(s) === Steward.SpecialistType.Carrier) { /* ... */ }
if (skill.modifier === Steward.SkillModifier.SearchTime) { /* ... */ }
```

The values are prefixed strings (`'SpecialistCarrier'`, not `'CARRIER'`) precisely so that they explain themselves if they ever leak into a log or settings file. Do not undo that by hard-coding them.

## Rule 2.5: settings live in the host's namespace

Steward delegates settings persistence to the host's `settings` object. Every read and write goes through `Steward.kernel.settings.{read,write}`. Modules never call `settings.store(...)` directly. Internally, the kernel puts the settings of each module in the namespace `'steward.<module>'`:

```js
Steward.kernel.settings.write('collect', { enabled: true });
// → host: settings.store({enabled: true}, 'steward.collect')
```

Why: per-profile separation (one settings file per game account, set in host index.html), free dropbox sync, single place to inspect.

## Rule 3: respect the cache contract

`Steward.core.buildings.list()` keeps no snapshot across ticks. Inside a read pass (Rule 3.7), later calls use the first read of that pass. Each `plan()` runs in one read pass. Outside a pass, for example in a queued action, every call reads the host. `Steward.core.buildings.invalidate()` drops the building reads of the open pass, so the next call reads the host again.

Without `opts.zone`, `byName` and `byGrid` ask the host first on every call. `byName` then adds the matches that only the building list has. Inside a pass, `byName` reads that list only once.

If your module **mutates the building set** (places a mine, destroys a depleted deposit, upgrades a building), call:

```js
Steward.core.buildings.invalidate();
```

Otherwise, later reads in the same read pass can return the buildings from before the change. Outside a pass, there is nothing to drop.

You do not need to invalidate after server packets that *trigger* an asynchronous mutation. Invalidation is for when you took an action and need to see its effect immediately. Most modules never need this.

## Rule 3.5: a specialist read can drop entries

The specialist list leaves out an entry whose members are unreadable for a moment (see the AIR bridge note in `TSO_API.md`). A dropped entry is unknown, not absent:

- `Steward.core.specialists.lookup(key)` returns `ok: false` when the key is missing from a read that dropped entries. `refind` reports the same case with the reason `Steward.core.specialists.UNREADABLE`. Treat both as "try again later".
- When a clean read misses the key, `lookup` reads again in the same call. It reports "not listed" (`ok: true, spec: null`) after `Steward.core.specialists.LOOKUP_CLEAN_MISSES` clean reads in a row without the key. A hit costs one read.
- An empty (falsy) slot in the vector counts as a dropped entry, so a read that has one is not complete.
- A member of a listed specialist can also vanish between a `typeof` check and the call. The army readers then answer unreadable without a warning (`readGeneralArmy`, `garrisonGrid` and `garrisonBlocking` return null, `isTravelling` returns false). The raise, attack and star prechecks then refuse with `Steward.core.specialists.UNREADABLE`. An unreadable free pool makes the raise precheck refuse with `Steward.core.army.FREE_POOL_UNREADABLE`, which is also a read refusal. A module that calls a member itself should, in its catch, ask `Steward.core.specialists.memberGone(spec, name)` and warn only when it returns false.
- Around a count that drives a decision, read `Steward.core.specialists.dropped()` before and after the read, or check `listComplete()`. A count from a read with drops can be too low.
- Do not pause, or record an entry as gone, on one read. The next tick is the retry.

```js
var before = Steward.core.specialists.dropped();
var list   = Steward.core.specialists.geologists();
if (Steward.core.specialists.dropped() !== before) return; // count is not reliable this tick
```

## Rule 3.6: specialist names are plain text

`Steward.core.specialists.name(spec)` returns plain text, so never strip it again. Escape it before it reaches `html()` (`h.escape`, as in `{ html }` table cells). Identify specialists by `uniqueIdKey` and not by name. Read name-keyed settings with `namedOverride(map, name)`, which also accepts keys saved with entities or markup. A specialist's kind is `kind(spec)` (the host GetType number, locale independent, null when unreadable). The localized label of a kind that nobody owns is `kindLabel(type)`. Settings use the number of the kind as the key, never the label. Table views take the portrait from `portraitTag(spec)` and sort with `compareByName`. They read a geologist's searched deposit index with `searchingIndex(spec)` and do not read `GetTask()` themselves. `portraitTag(spec)` takes an optional pass object as its third argument (`portraitTag(spec, size, pass)`). It caches real images per icon and size, and sets `pass.portraitMissed` for a placeholder. A table view answers that flag with one `h.redrawOnce($holder, redraw, S.kernel.TIMEOUTS.PORTRAIT_RETRY_MS)`.

## Rule 3.7: read the host once, inside a pass

A host member can read as a function and then as undefined. A view that walks many rows also reads the same host lists again and again. `Steward.kernel.hostRead` covers both problems:

- `hostRead.call(o, m)` reads the member into a local and invokes it on its owner through the native `Function.prototype.apply`. It does this because the bridge can fail the `.call`/`.apply` lookup on a host function that is still callable. Use `hostRead.call` instead of `o.M ? o.M() : x`. `hostRead.call(o, m, args, missing)` also passes the optional `args` array and returns `missing` (default undefined) when the member is not a function. It never catches, so keep your own try.
- `hostRead.fn(o, m)` reads the member once and returns a kernel wrapper around it, or null when it is not a function. The wrapper is not the host function (never compare it to one). It invokes the member on its own `this`, so call it with `f.call(o, ...)` or `f.apply(o, args)`. Those lookups hit the wrapper and are safe. Use `hostRead.fn` when the check and the call are apart, or when a send must not happen on a missing member.
- `hostRead.list(vec)` copies a host vector into a plain array. It uses `vec.toArray()` when the vector offers it, and otherwise walks the indexes. It returns null when the value is not array-like. Only a throwing `toArray` is caught, because the index walk still reads the vector. An index read that throws reaches the caller. Never write a local walk.
- `hostRead.pass(fn)` opens a read pass around a view model, a window render, a dashboard tab draw or a module's planning pass. Inside the pass, the memoizing readers answer from one memo. Outside a pass, they read fresh, exactly as before. A nested pass joins the open one. A module status that must agree across the parts of one draw memoizes it with `hostRead.cached`.
- Never wrap an action def, a send or `actions.attempt` in a pass. They run later from the kernel queue and their verification reads must stay live.
- A cached value is shared by every reader in the pass, so treat it as read-only.
- The memoizing readers are `production.queueTypes`, `queueOf`, `entries`, `itemsOf`, `queuedIn`, `buffTable`, `production.avail|<type>|<item>` (one item's availability) and `production.skills`, `buildings.byName` (the name index), the `buffs` entries, star menu, target table and group-contains reads, and the production model's status (`hostRead.cached('production.status')`).
- `buffs.buildingBuffCandidates` and `buffs.speedBuffs` read the star menu once per call even outside a pass, so the amounts of one call agree.
- A check followed by a call on the same member (`typeof o.M === 'function'` then `o.M()`) can throw "is not a function", because the member may vanish between the two reads. When the call follows at once, use `hostRead.call`. When the check and the call are apart, or when a send must not be stamped on a missing member, use `hostRead.fn`. A missing member keeps the site's old fallback. Only a throw from the member itself propagates.
- A host member that several callers read has one home reader in its core file (specialist type, task, unique id and army, production and building grids, the home player, the home flag, `mEventManager`). Call that reader, and never add a second copy. The zone's home flag has one private reader (true, false or null when unreadable) behind `zone.isHome()` and the zone view. Because of this, modules and diagnostics ask `Steward.core.zone.isHome()`, never `game.gi.isOnHomzone()`.
- `buffs.isRunning(name)` is `true`, `false` or null when the buff manager or `isBuffRunning` is unreadable. Test `=== true` for "running" and `!== null` for "known". An unreadable buff is not a stopped one.
- `buffs.amount`, a candidate's or speed buff's `amount`, `mapCounts` and `populationStock` are null when unreadable. A view shows `?`, never 0.
- `production.stockOf` passes a buff or resource stock's null on, and the planner marks the row `stockUnknown`. A need with the basis `Stock` on such a row orders nothing, but one with the basis `Queue` can still order. If the stock of the buff that would go with an order cannot be read, the buff is left out.

```js
var model = Steward.kernel.hostRead.pass(function () {
    return buildViewModel();   // many rows, one host read per list
});
```

## Rule 3.8: a read is a Result, not a bare value

`Steward.kernel.read` tells "nothing there" from "could not look". A source returns `{ state, value, lost, why, zoneId, epoch }`, never null. Its `state` is one of `ok`, `partial` (the value holds what was read, and `lost` counts what was not), `unreadable` (value null) or `notReady` (the zone is still loading, value null). Core readers expose these Results next to the old readers: `zone.view()`, `buildings.listRead()`, `specialists.listRead()`, `adventures.ownRead()`, `quests.pool()` and `resources.listRead()`. All take `opts` (`{ live: true }` or `{ zone }` bypass the memo).

- `has(r)` is true for `ok` and `partial`: present facts are usable.
- `isOk(r)` is true only for `ok`. `absent(r, test)` is true only for an `ok` list with no match, because a `partial` list may have lost the entry you look for. Never conclude "not there" from `has`.
- `num(r)` gives null and `show(r)` gives `?` for anything but `ok`.
- Scopes: `zone` and `pass` answers are memoized per read pass (a `zone` one also per viewed zone id). `static` definitions stay for the session once they are read ok. `live` answers are never memoized. Definitions that a later decision depends on are read live, even inside a pass.
- Never wrap an action def, a send or `actions.attempt` in a pass, so that their reads stay live.
- Every non-static Result also carries `epoch`: the zone epoch (`Steward.core.zone.epoch()`, bumped on each map jump) that it was read in. `epoch` is `null` when no epoch provider exists. Zone-scope memo keys include the epoch, so a read never answers across a jump. `read.fresh(r)` is true when the Result is from the current epoch. `read.inEpoch(ep)` checks an epoch stamp that you keep in your own cross-tick state (a pending send, a queued action). Reject, or re-judge, anything not fresh before it drives a send.
- Never conclude "this grid is free" from `buildings.byGrid` returning null: a map that is still filling can miss an existing building. `buildings.occupantRead(grid)` is the only proof. It is `ok` only when the building list is readable and non-empty and the host grid lookup agrees with it. `deposits.byTypeRead` goes through the read engine, so it is memoized and epoch-stamped like the others.
- A refusal that only means "a read failed" is registered with `readRefusal(reason)` (`Steward.core.zone.UNREADABLE`, `Steward.core.buffs.STOCK_UNREADABLE`, `Steward.core.army.FREE_POOL_UNREADABLE` (raise precheck, free pool unreadable), `Steward.core.buffs.UID_UNREADABLE`, `Steward.core.effectbuffs.TYPE_UNREADABLE` and `TARGET_UNREADABLE`, `Steward.core.deposits.refill.TARGET_UNREADABLE`, the specialist, quest and construction ones). Test `isReadRefusal(reason)`. A read refusal is not a real refusal, so wait and try again, and do not count a failure.
- `buildings.upgrading(b)`, `buildings.isUpgradable(b)` and `buildings.levelOf(b)` answer null for a failed read. Test `=== true` / `=== false` or `!== null`, never truthiness. `buildings.upgradeBlock(b)` answers `false` when the upgrade is allowed now, or null for a failed read. When the upgrade is not allowed, it answers a reason string (`UPGRADE_COST_REASON` when only the cost blocks, `UPGRADE_REFUSED_REASON` otherwise). Test `=== false`, a string, or `=== null`.
- `wait(owner, key, r, opts)` returns `'go'`, `'wait'` (the module is woken after `TIMEOUTS.READ_RETRY_MS`) or `'expired'` once per window, after `LIMITS.READ_WAIT_TRIES` tries and `TIMEOUTS.READ_MAX_MS`. On `'wait'`, skip your work. On `'expired'`, warn. When you no longer need the read, call `clearWait`.
- A specialist status that could not be read is `S.SpecialistStatus.Unknown`. Views show it as `reading...` (`h.unknown`), never as busy or idle, and redraw once the pass settles.
- The legacy readers (`buildings.list`, `zone.isHome`, ...) are kept for callers that can live with an empty answer. A caller that acts on the answer uses the Result reader.

```js
var r = Steward.core.zone.view();
if (!Steward.kernel.read.isOk(r)) return;   // loading or unreadable: retry later
```

## Rule 3.9: type guards and enum walks come from the kernel

Use `Steward.kernel.is.*` (`has`, `array`, `plainObject`, `str`, `trim`, `num`, `finite`, `uniqueId`) and `Steward.kernel.enumKey(E, v)` / `enumHas(E, v)` instead of a private copy. A file may keep a one-line local wrapper under its own name, as long as the body only delegates. Pick the member by its contract. `num` lets `Infinity` through, but `finite` does not. `str` gives `''` for a non-string. A contract that differs from these gets its own name in the kernel, never a widened shared one. A unique id that goes into a packet is checked with `Steward.core.packets.uidOk(category, label, field, uid)`. Packets refuse wrong-typed ids, params and data themselves.

## Rule 3.10: stamp caches with the map epoch, and gate home work on home readiness

`Steward.core.zone` keeps one signal for the map the client shows. Every view read feeds it, so it is current on every call.

- `zone.epoch()` is an integer that bumps on each map jump it sees: a loading to loaded change, a loaded to loading change, a different viewed zone id, or a different player-zone object. Stamp a cache with it and compare on use. A stale stamp means that the map changed. The epoch starts at 0, and `zone.epoch()` calls `view()` first.
- `zone.homeHold()` is `null` when the home island is viewed, loaded and has stayed loaded for `TIMEOUTS.HOME_SETTLE_MS`. Otherwise, it returns a short reason, for example `zone loading` or `home settling`. `homeHold()` in `src/core/zone.js` has all of them. `connection lost` is checked first and restarts the settle, so home work waits the full `HOME_SETTLE_MS` after a reconnect.
- `zone.connectionLost()` is `true` only while the client reports a lost server connection (`game.gi.mConnectionLost === true`). A missing field, a non-boolean value or a throw reads as `false`. This is fail-open, unlike the home check, so a client build without the field never freezes steward. The scheduler and queue already hold on it, so a module normally does not call it.
- `zone.isHomeReady()` is `homeHold() === null`.

Known residual: a round trip to the same home id between two reads is not seen when the client reuses the zone object. A module that needs that case must read live near the action. Home-only modules (see [SCHEDULER.md](SCHEDULER.md#home-only-modules)) rely on these helpers, so new home-island logic should use them rather than a private check.

## Rule 4: use the locale wrapper

```js
// BAD
loca.GetText('BUI', 'FlyingHouse');
loca.GetText('RES', 'Coin');

// GOOD
Steward.core.locale.bui('FlyingHouse');
Steward.core.locale.res('Coin');
```

The wrapper handles the fallback for a missing key in the same way everywhere. It also centralizes the categorical strings (`'BUI'`, `'RES'`), so a typo does not ship.

The wrapper never throws. When the host has no text for a key, it returns the key itself. For this reason, call `res` and `bui` directly, without local try/catch blocks and `|| name` fallbacks. When the caller must tell "untranslated" apart from a translated name, use `known`, which returns the host text or `null`:

```js
var shown = Steward.core.locale.known('RES', name);
var label = shown || builtInLabel;   // null means the host has no text for this key
```

Alerts go through `Steward.kernel.ui.notify(text)`, which adds the `Steward:` prefix and shows nothing for empty text. Modules never call `showGameAlert` themselves.

## Rule 4.5: quests

- To find where a quest stands, ask `S.core.quests.state(name)` or `chain(name)`. A payment can still be out when the client calls the quest finished. Because of this, ask `state()` before you claim.
- `stepsOf` gives the steps. `adventureRule(step)` gives what an adventure step accepts, and `S.core.adventures.counts(rule, definition)` compares the two. `tasksLeft(step)` gives the number of specialist tasks that a step surely still needs. An answer of null never means yes.
- `S.core.quests.read`, `claim` and `pay`, `S.core.buffs.questStart`, `S.core.effectbuffs.apply` and `S.core.deposits.refill.apply` are action defs. `pay`, `questStart` and both `apply` defs spend goods and are never sent twice.
- `S.core.deposits.refill.apply(resource, grid, units)` spends exactly `units` units from one stack. The caller sets `heldByForeign` and uses its own buff engine for holds, breaker and claims. Ask `stack(resource)` for the stock (`{ total, largest }`) and `targets(resource)` or `ranked(resource)` for the deposits. `ranked` gives the smallest amount first, and the first of the list for equal amounts. `resourceOf(item)` and `items(resource)` tie refill items to resources. These readers answer null when a read failed. Two owners that refill one resource at the same time share one stack, so the second owner must wait.
- For a step that asks to apply an ordinary production buff, get the buildings from `S.core.effectbuffs.targets(item, { workyards: true })`. The def is `S.core.buffs.building(item, grid, buildingName, true)`. It spends the buff and is never sent twice.
- `S.core.buffs.queueBuffCandidates`, `queueBuffMatch`, `queueBuffBlock` and `queueBuff` are for the buff of a production row. They also accept the Engineering Manual, a zone buff. Mining and quests use the `buildingBuff*` functions and `building`, which accept only production buffs of one building.
- If a precheck does not find the quest in a complete pool, it answers `S.core.quests.NOT_FOUND`. This answer is not a read refusal.
- The reason of a refused retry has a prefix. Before you compare a reason, pass it through `S.core.actions.refusalOf(reason)`.

## Rule 5: `pickTask` and `pickDeposits` are the source of truth

To choose what an explorer or geologist should do next, ask core:

```js
var task     = Steward.core.specialists.pickTask(explorer);
var deposits = Steward.core.specialists.pickDeposits(geologist);
```

No module calls `pickDeposits` now, because the geologists module ranks geologists for the deposits that it wants. That module does not use the host defaults for geologists.

These methods consult, in order:

1. **Host per-type overrides** — `mainSettings.explDefTaskByType[GetType()]` for explorers and `geoDefTaskByType[GetType()]` for geologists. Both maps are keyed by the kind's `GetType()` number and hold a `'<taskId>,<subTaskId>'` string. For a geologist the pair is `'0,<index>'`, where `<index>` is the deposit's position in `S.core.deposits.types()`. If the user has configured a preferred task for a kind of explorer in the host UI, Steward respects it, provided the explorer can actually run that task; otherwise the lookup falls through. During a treasure event, the event search of step 2 goes before the override for explorers, unless `eventBeatsHostDefault` or `forceTreasureOnEvents` is off in the settings of the explorers module.
2. **Event-aware optimization** — for treasure events, picks the task with the best items-per-hour rate, or a task within `EVENT_BONUS_BAND` of that rate that has more bonus rolls. While `forceTreasureOnEvents` is on (the default), this applies to every explorer. Otherwise, it applies only to explorers of the treasure family. It rates only the event treasure searches that the player level allows. If the level allows none (for example, it is unreadable and reads 0), it rates all of them. For deposit-affecting events, returns the prioritized deposit list.
3. **Trait family** (explorers only) — for the adventure family, the longest adventure search that the player level allows, else the baseline of step 5. For the treasure family, a treasure search that needs a skill, if the explorer has the skill. Without the skill, the treasure family gets steward's own `explorers.defaultTask` if that is a treasure search that the explorer can run, else the baseline of step 5.
4. **Host global default** — `mainSettings.explDefTask` / `geoDefTask`. For explorers, it applies only to explorers with no trait family, after steward's own `explorers.defaultTask`. Both apply only when the explorer can run them.
5. **Baseline** — for explorers, the longest treasure search without a skill that the player level allows. For geologists, an empty list.

In steps 3 to 5, the player level gates the searches through `availableTasks`. If that list has no search without a skill, every search counts as allowed. This is the case when the level is unreadable (it reads 0) or below 8.

For explorers, modules call `Steward.core.specialists.chooseTask(explorer)`, which wraps `pickTask` with the user's per-kind allowed searches (`steward.explorers.kinds`, keyed by GetType). The explorers module's full precedence is: its by-name override, then its template entry (only in Template mode and only while no treasure event is running), then the kind's allowed searches (`chooseTask`), then the `pickTask` steps above. A template entry is a client-imported explorer-to-task pair kept in steward settings. The module reads it directly, so `pickTask` never sees it. Geologists in Template mode follow their template entry's deposit in the same order, ahead of the auto pool, without using `pickDeposits`. An explorer that can run none of its kind's allowed searches (level or skill) is left idle and logged once per change. It is never sent on another task.

If you want to compute your own preferred task, first check whether the desired behavior is "the canonical answer plus a constraint". If it is, filter the result of `pickTask` and do not compute the task again. Modules add their own override at most as the *last* word, never bypassing host preferences entirely.

## Rule 6: dispatch composition is module concern

Core stays thin. The low-level send is in core:

```js
Steward.core.specialists.send(spec, taskType, params, responder);
```

The composed operation ("send geologists to find iron until we have 3 deposits queued") is **module concern**. Each module composes its own dispatch logic over `available` + `pickX` + `send`. We do not centralize these compositions, because different modules want different policies.

### Exception: the specialist send guard

`Steward.core.specialists.sendGuard` is shared by every module that sends explorers or geologists. It is safety, not dispatch policy. If the client stops applying search tasks, an idle specialist stays idle. Without the guard, that specialist would be sent again on every pass, without limit. What to send and when stays in the module. A new specialist module must use the guard:

- `note(owner, uid, label, tag)` after a send that really left (`send` returned true). Failed lookups, not-idle specialists and a false or thrown send record nothing. The entry is stamped with the zone epoch through `S.kernel.read.epoch()` (null, and always in epoch, without a provider).
- `settle(owner, list, complete)` once per `plan()`, with the list that `plan()` already read and whether that read was complete (see Rule 3.5). A specialist seen busy counts as verified. One that is still Idle after the verify window counts as a miss. An entry from an older epoch is not judged on the first read after a map jump, because that read may be half-loaded. The entry is restamped with the current epoch, and its verify window starts again. If the specialist then still reads Idle when the entry would be judged, the entry is dropped without a miss, hold or breaker count, because the search may have run and finished while the player was away. A busy reading still verifies.
- Skip uids for which `blocked(uid)` is true (send still pending, or held after a miss).
- `admit(n)` before queueing: it returns how many sends may go out. When several sends in a row changed nothing, the breaker opens. `admit` then lets only one probe through per cooldown.

The state is shared across modules and lives in memory only. A script reload resets it.

The breaker part of the guard is `Steward.core.breaker`: a factory that makes named instances
with their own run counter, open state and probe cooldown. The send guard holds one instance
for explorers and geologists. Mining buffs hold a separate instance, so a failing buff never
pauses specialist dispatch, and a specialist failure never pauses buffing. Each instance logs
its open and close transitions once. Production orders and production buffs hold two more instances, and quest buffs and quest refills hold one each. The buff side runs through `Steward.core.buffing.create()`, which mining and quests share. Because each owner has its own instance, it pauses only itself. `buffing.create().eligible(b, assigned)` answers one `Steward.BuffVerdict`: `Ok` to buff now, `Skip` to try the next building, `Stop` when the breaker is open and no probe is due. Mining build and upgrade sends hold their own breaker instance and a 30 min per-grid hold persisted in `steward/mining/holds.json`, so a reload does not resend a build that the grid has not shown yet. `holds.json` (version 3) keeps the data of each home player apart: the holds, and `built`, a per-grid build guard with no expiry. The guard is set when any building is seen on a deposit grid (also of a mine type that is off, while Mining is on) or our mine is verified there. It is lifted only inside the send, after about 2 min of consistent empty reads on a settled home map. Leaving home or turning Mining off drops that evidence. A send that does not confirm puts the lifted guard back. An older file names no player, so the first home player whose id can be read takes over its data. Production orders set their 30 min hold in memory right before the send and clear it on verify or refusal, so an attempt that the queue drops after the send still holds the building. An order not seen in time is watched while that hold stands: the module runs the def's own `check` each pass, and a late sighting counts as a verify (hold cleared, breaker closed, rider buff queued). Unlike the mining hold, that hold is not persisted, and a reload clears it.

The owners of buff engines plan apart but share the buildings, so the engines also share claims on grids:

- An `Ok` from `eligible()` claims the grid. Call it only immediately before you queue the apply.
- `eligible()` answers `Skip` for a grid that another engine claimed. A claim ends when the apply is verified or refused, or after `Steward.core.buffing.CLAIM_MS`. After a failed apply, the claim lasts as long as the hold.
- For a target that is not a building, such as a deposit, call `eligibleAt(grid, assigned, blockOf)`. It gives the same verdicts and claims as `eligible()`. `blockOf` is an optional function that answers a reason or null.
- `apply()` sends nothing and returns false when another engine has a live claim on the grid.
- An owner that starts the attempt itself calls `claim(grid)` immediately before the send. It gives the result to the function from `judge(grid, buildingName, buffName)`.
- Take the grids that other scripts in the client work on from `Steward.core.buffing.foreignClaims()`.

## Rule 6.5: the production demand ledger

Several owners order into the same host queues, so none of them spends the warehouse on its own. Each declares what it wants in `Steward.core.production.demand` and one planner prices all of it.

- Declare through `put(owner, key, need)` (items wanted), `hold(owner, key, {kind|item|type})` (other owners must not order that kind, item or production type), `release(owner, key)` (end one hold early) or `provide(owner, fn)` (a function pulled on every read, for state kept elsewhere, such as a paused run). The `type` of a hold is the number of one host queue.
- A need is `{ label, type, item, items, basis, priority }`. `items` is a positive integer. `basis` is `Steward.DemandBasis.Queue` (keep N queued) or `Steward.DemandBasis.Stock` (have N in stock), and a module never writes the string. `priority` is one value of `Steward.ProductionPriority`. Never write a number.
- During a run, adventures holds the kind `Units`. The quests module passes over this hold for the units that a quest asks for, through `opts.isHeld` of `plan`. All other owners must obey it.
- A `put` or `hold` lives 2 minutes. Declare it again on every pass. An owner that stops running stops reserving.
- `Steward.core.production.plan(needs, { actFor })` returns `{ rows, orders }`. Every need reserves its missing runs in priority order, but only the rows of the `actFor` owner produce orders. Another owner's needs reduce what is left to spend and nothing more. Feed it `demand.list()`.
- `plan` also takes `opts.orderRuns(need)`. For an own need, it returns the runs to order. The planner then orders exactly that many runs (capped by the type's per-order limit), only into an empty queue, and reads the need Covered while the queue holds any entry. One order per type is placed per call, so two names that share a queue never both order. Anything but a positive whole number takes the normal path. The per-order ceiling is `Steward.core.production.orderMax(type)` (the Bookbinder and the Mayor's House queue, type 4, 1, and every other type `maxProductionAmount()`).
- `Steward.core.production.itemsOf(type)` entries are `{ name, label, producible, why, page, pageLabel }`. `isProducible(type, item)` answers true, false or null for one item without building the whole list. null means that a check could not be read, and null never hides an item. A queue type whose profile is `strict` (the Mayor's House) is ordered only on true, so never read null as yes there.
- Send each order with `Steward.core.production.orderIn`. The planner sends nothing.
- Show the name of a queue item with `Steward.core.production.itemLabel(type, item)`, or `itemNamed(type, item)` for a log line. A collection has its text in another group than other items.
- `Steward.core.production.collections` is the only reader of the Mayor's House collection definitions. Its `costs(vo)` answers null unless every cost line is a collectible with an amount above 0.
- `Steward.core.production.isQuestItem(item, quest)` answers true if the item is the quest's own item, false if it is not, and null if that cannot be read. It does not tell where the item is made. `order` picks the queue, as for every buff.
- `Steward.core.production.provisionPage(item)` answers the page of an item in the Provision House as text (its buff group). It answers false if the Provision House does not offer the item, and null if the page cannot be read. Compare the page, never its title, because the title is a text in the language of the player.
- `Steward.core.production.madeAs(type, item)` answers `{ order, page }`: the name and page under which a timed queue makes a buff. The name in the queue can differ from the buff name. It takes the definition with the buff name, or else the one definition with the same text. `page` is null if the definition names no page. It answers false if no one definition of the type fits, and for a quest's own item. It answers null if a read failed or you are away from the home island.
- `Steward.core.production.arrivalOf(type, item)` says where the runs of an item in the queue of `type` arrive. It is the only map from a production item to a star amount, so do not derive a star name yourself. It answers `{ star: true, type, resource }` for a star entry and `{ star: false, type: null, resource }` for a book in the mayor's house. For a collection, it answers the star entry of the item that the collection makes. It answers false if there is no single amount to count: units, a cooldown queue, the storehouse, an effect that is not a buff, or mixed effects. It answers null if a read failed. The answer is shared, so do not change it.
- `Steward.core.production.madeStock(item, type)` answers the amount at that place. It answers null if `arrivalOf` answers false or null, or if the read failed. Never take null as 0.
- `Steward.core.production.madeStock(item)`, without a type, takes the name that the star menu gives the item and reads that stack. A deposit refill arrives as units of its resource, which all refills of that resource share. It answers null if a read failed.
- `Steward.core.production.orderIn` takes `opts.behind: true`. If the queue holds none of the item, the order then goes behind the entries of other items, also past the entry limit of the type. A `strict` type ignores this option. `Steward.core.production.QUEUE_RARE` is the queue of the Rarity Provision House.
- `Steward.core.production.onTheWay(rec, queued, stock)` counts ordered items that show in neither the queue nor the star menu. To decide that an order is lost, use it and `ORDER_LOST_MS`. Do not write a second formula.
- `Steward.core.production.producer(name)` is the building a name's queue runs at (highest level, then lowest grid). Order into and buff only that one.
- `Steward.core.production.isActive(b)` reads the on/off state and returns null when unknown.
- `Steward.core.production.producing(b)` says whether a queue building is producing: true (unfinished head, queue runs at this building), false (empty queue, finished head, or the queue runs at another building of the type), null when unreadable. It is for queue buildings only. `Steward.core.buildings.buffBlock(b)` uses it for a building with a `productionQueue` and no ResourceCreation. Never compare a queue building against `productionState`.
- `Steward.core.buildings.productionState(b)` and `Steward.core.buildings.MISSING_INPUT_STATE` read the production state. Compare against the constant, never a bare number.

## Rule 6.6: mail cadence and holds

`Steward.core.mail` reads the inbox and sends mail actions. It never decides when to look.

- The module owns the refresh cadence. It calls `mail.refresh()` (single-flight, floored by `MIN_REFRESH_GAP_MS`) and reads `mail.headers()`, a Result with `notReady`, `unreadable` and `partial` as for any other read (Rule 3.8).
- `mail.news()` and `subscribe` are a hint that something new arrived, never proof. Read the headers again before you act. When the owner stops, call `unsubscribe`.
- Bodies come from `requestBody(id)` and `body(id)`. `acceptInvite` refuses until the body was read. The item list of a trade mail's body comes from `parseItems`, which returns null for a malformed one.
- Every write (`dismiss`, `trade`, `completeTrade`, `acceptInvite`) is refused with `HELD` while the game's mail window is open, and with `WINDOW_UNREADABLE` when that cannot be told. `mail.isHold(reason)` is true for those reasons: try again later, and do not count a failure. `mail.windowRefusal()` answers the window part alone (`HELD`, `WINDOW_UNREADABLE` or null), so a module can wait before it starts a def.
- `dismiss` refuses `MailKindTrade`, `MailKindTradeResult`, `MailKindInvite` and `MailKindPlayer` with `WRONG_KIND`. Steward never deletes a mail that a player wrote.
- A one-shot mail def (a trade or an invite) is sent at most once per mail. After an unseen failure, the same mail is never rebuilt, and the refusal is `ALREADY_SENT`. Dismiss is repeatable, because the headers show whether the mail is gone.
- The inbox is read only at home. Elsewhere, the refusal is `NOT_HOME`.

## Rule 6.7: last-send and last-order records

Both records live in memory only and are forgotten on a script reload.

- `Steward.core.packets.lastSent(exceptId)` returns `{ at, moduleId }` for the latest send by any module other than `exceptId` (`moduleId` is null for an untagged send), or null when there is none.
- `Steward.core.packets.reportJournal(reason, opts)` writes the send journal to the log and to `dumps/sendjournal-<zone>-<ms>.json`. The journal has the last 100 sends of the last 5 minutes: time, module, kind from `S.SendKind`, id, zone, numeric arguments, action label. The scheduler calls this function on the first check of each connection loss. Every core send that reaches the host is journaled by `noteSend`. For a send that must not move the adventures quiet window, the entry is journal-only. A new core send must be journaled too. Record numbers and type names only, never a VO or text.
- `Steward.core.packets.noteSend()` stamps a send under the module that makes it. The packet wrappers call `noteSend` themselves. A core send that calls the host directly (the deposits demolish, the construction upgrade) must call it too, guarded by `typeof === 'function'`. `noteSend` never blocks a send.
- `Steward.core.construction.lastOrderAt()` is the time of the latest place or upgrade order, or null when there is none. Callers use it to let the server settle after a build. The cores set no policy on how long a caller gives it.

## Rule 7: wrap risky calls

Every game-API call can throw, because the API surface is large and not all of it is documented. Wrap calls in try/catch and log the failure:

```js
function name(b) {
    try {
        return b.GetBuildingName_string();
    } catch (e) {
        Steward.kernel.warn('buildings', 'name failed:', e);
        return null;
    }
}
```

Core helpers do this internally, so module code does not have to. When you must reach past a helper (rare), wrap the call yourself.

Do not wrap calls just to swallow their errors. autoTSO had 237 silent try/catch blocks, and the cost of that decision is exactly why steward exists. Always log the error with category context.

## Anti-patterns

| Anti-pattern                                   | Use instead                                              |
|-----------------------------------------------|----------------------------------------------------------|
| `building.GetGOContainer().mIsAttackable`     | `Steward.core.buildings.isAttackable(building)`          |
| `building.GetGOContainer().ui === 'workyard'` | `Steward.core.buildings.isWorkyard(building)`             |
| `loca.GetText('BUI', name)`                   | `Steward.core.locale.bui(name)`                          |
| `if (status === 'IDLE')`                      | `if (status === Steward.SpecialistStatus.Idle)`          |
| Reaching into another module's settings       | Do not, except a read-only settings read; see below.     |
| Holding onto a `list()` result across ticks   | Fetch the list again on every tick; see Rule 3.           |
| Hard-coding deposit type names                | Add an entry to `Steward.Building` and use the enum.     |
| Using `console.log`                           | Use `Steward.kernel.log('module-id', …)`.                |

The first exception to the settings row is a read-only
`Steward.kernel.settings.read('<other>')` whose absence errs toward doing
nothing. Apart from the exceptions in this section and the read-only dumps of the
diagnostics module, communication between modules goes through the kernel. Today
only adventures reads collect's `enabled`, `adventureZones` and `namePatterns`, to
decide whether its Pickups step waits for collect. If you rename or reshape any of
them, you must update that reader.

The second exception runs the other way: collect asks
`S.modules.adventures.trips.scenarioViewed()` at call time, read-only, to skip
collectibles on a scenario island. Absence means no scenario island, so collect
behaves as before. If you rename it, you must update collect.

The third runs from production to collect: `production/window.js` reads
`S.modules.collect.readyTributes()` at call time, read-only, for the tribute
count in its header line. Absence or a null answer shows no count. If you rename it
or change its null / empty-list meaning, you must update production/window.js.

The fourth runs from eventcalc to explorers: `eventcalc/ui.js` calls
`S.modules.explorers.pick(spec, ctx)` at call time, read-only, so the event
estimate counts each explorer on the task that dispatch would send. If the
explorers module is absent, eventcalc falls back to `chooseTask`. If you rename
`pick` or change its `{ task, idle }` result, you must update eventcalc.

The fifth runs from quests to adventures. Quests uses all of these at call time:

- `S.modules.adventures.queues`: `options()`, `pickText`, `parsePick`, `entryRecord` and `KIND`, for the picker of templates and scenarios.
- `S.modules.adventures.run`: `canStart(pick)` and `questRun(tag)` only read. `startOne(pick, tag)` acts: it starts one run for a quest step and asks no question.
- `S.modules.adventures.state`: `current()` and `transit(run)` only read. They tell whether a run may have troops away.
- `S.modules.adventures.dialog.open()`, from a button on the Quests card.

`startOne` refuses in each of these cases:

- The template or scenario is missing or cannot be used.
- The viewed zone is not the home island.
- There is another run or request. Only a finished run with no stop reason gives way.
- No run or request is loaded, but the file of the saved run could not be read.
- An adventure of your own is open, or the list of your own adventures cannot be read.
- The foreign gate holds map starts.
- The star menu has no map of the adventure, or the star menu cannot be read.
- The specialist list (for a template) or the item definitions (for a scenario) cannot be read.

A refusal is `{ ok: false, wait, noMap, message }`, and nothing is stored. If you rename one of the adventures names above or change its result, you must update quests.

The sixth runs both ways between geologists and quests, at call time and read-only:

- `S.modules.quests.work.openSearches(busyOn)` answers how many more geologists the open quest steps need for each deposit type. `busyOn(name)` gives who is out for a type as `{ searching, sent }`: the unique IDs of the geologists that search, and the number of sends that are not confirmed yet. The geologists module calls it once in each `plan()` and does all sends. Absence, a throw or `{}` means no quest search.
- `S.modules.geologists.searchState(name)` answers `{ enabled, searched, searching }` for the quest rows.

If you rename one of them or change its result, update the other module.

## When to extend core

Core grows as patterns become apparent. The flow:

1. You write a module and use the same multi-step game-API expression more than once.
2. Add a helper to the relevant `core/*.js` file.
3. Update this document if the helper deserves explicit mention.

Core changes ship with their consumers. We do not design helpers in advance for hypothetical modules.
