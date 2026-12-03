# Scheduler

The scheduler decides which module runs when. It uses three priority tiers and round-robins within each tier so no module can starve another.

> **Status:** This document specifies the scheduler contract. Implementation lands in P1 (`src/kernel/50_scheduler.js`). Module authors should code against this surface from day one.

## Priority tiers

```js
Steward.Priority.Critical    // === 'PriorityCritical'
Steward.Priority.Normal      // === 'PriorityNormal'
Steward.Priority.Idle        // === 'PriorityIdle'
```

| Tier       | Use for                                                                     |
|------------|-----------------------------------------------------------------------------|
| `Critical` | Time-sensitive responses — accepting a mid-flight trade, mail-driven actions. |
| `Normal`   | Standard automation — production, collection, dispatch.                      |
| `Idle`     | Cleanup, observability, drift correction.                                   |

A higher tier always runs before a lower one in a given tick. Within a tier, modules round-robin so they get fair access.

## Tick model

```
tick(now):
    try:
        ctx = buildContext()                    # zone, now, session flags
        for tier in [Critical, Normal, Idle]:
            try:
                modules = registry.byTier(tier)     # array of module specs
                cursor  = scheduler.cursors[tier]   # 0..modules.length-1
                for offset in 0..modules.length:
                    m = modules[(cursor + offset) % modules.length]
                    if not safeIsReady(m, ctx): continue
                    safePlan(m, ctx)                # may enqueue tasks
                scheduler.cursors[tier] = (cursor + 1) % modules.length
            catch: log (rate-limited)               # later tiers still run
        queue.drain()
    finally:
        schedule(tick, tickInterval)
```

The tick always reschedules. A throwing tier is logged (rate-limited) and the later tiers and the drain still run. The scheduler writes a heartbeat line from the tick itself every `HEARTBEAT_MS`, so a missing heartbeat means the timer or AIR stopped, for example while paused: a pause stops the tick and its heartbeat. A tick later than `TICK_GAP_FACTOR` intervals logs one gap WARN.

The cursor advance happens **once per tier per tick**, regardless of how many modules in that tier had work. That's the round-robin guarantee: if module A and module B are both `Normal`, they alternate first-look across ticks.

## Module registration

```js
Steward.kernel.register({
    id:       'collect',
    priority: Steward.Priority.Normal,
    isReady:  function (ctx) {
        return ctx.zone.isHome && ctx.now > state.cooldownUntil;
    },
    plan:     function (ctx) {
        // Inspect game state via Steward.core.*
        // Enqueue work via Steward.kernel.queue.add(name, params, delay)
    }
});
```

### `isReady(ctx)` contract

- **Cheap.** Called every tick for every module. If your readiness check needs an expensive game query, cache the result.
- **Pure boolean return.** Returning `null`/`undefined` is treated as `false`.
- **Throws are swallowed.** A throw is treated as `false` and logged at WARN.
- Receives `ctx`:
  - `ctx.now` — `Steward.kernel.now()` at tick start (wall clock, ms).
  - `ctx.tick` — monotonically incrementing integer.
  - `ctx.zone` — `{ id, state, isHome, isAdventure, isFriend, homeReady, homeHold }` snapshot. `state` is the zone view's Result state (`ok`, `partial`, `unreadable`, `notReady`); `isHome` and `isAdventure` are true only when it is `ok`. `homeReady` is true only when the home gate is open (see Home-only modules); `homeHold` is `null` then, else the reason it is shut.
  - `ctx.session` — module-shared session flags (read-only). `connectionLost` is `true` while the client reports a lost server connection (see Connection hold).

### `plan(ctx)` contract

- **Side-effects allowed.** Called only when `isReady` returned true.
- **Runs in a read pass.** Each `plan` call is wrapped in one host read pass, so its memoizing reads agree; `isReady` is not. Queued actions run later, outside it.
- **No return value expected.** Modules enqueue work via `Steward.kernel.queue.add(...)`; the kernel doesn't read what `plan` returns.
- **Throws are swallowed.** Logged at ERROR. The module's next tick is unaffected.
- **Don't block.** `plan` should return quickly; the queue handles paced execution.

## Action queue

Modules enqueue actions:

```js
Steward.kernel.queue.add(name, params, delay);
```

| Argument | Type     | Meaning                                                           |
|----------|----------|-------------------------------------------------------------------|
| `name`   | string   | A registered action (e.g. `'collect'`, `'sendSpecialist'`).      |
| `params` | array    | Positional arguments passed to the action handler.               |
| `delay`  | number   | Optional. Milliseconds to wait before running this action.        |

Actions are registered once at boot:

```js
Steward.kernel.queue.action('collect', function (params) {
    var grid = params[0];
    Steward.core.packets.sendAction(/* ... */);
});
```

The queue drains FIFO with a default 1500 ms inter-action gap (overridable per action via `delay`). The gap runs from the previous action, so an entry runs as soon as its delay has passed. The queue is drained at the end of each tick and of each module wake (see Module wake), not only on the tick.

### Module tagging and cancellation

Every action enqueued from inside a module's `plan()` or `boot()` is automatically tagged with that module's `id` (the kernel sets a "current module" pointer around the call so `queue.add` can read it).

This makes per-module cancellation safe and cheap:

```js
Steward.kernel.queue.cancelByModule('collect');   // drops every pending entry tagged 'collect'
Steward.kernel.queue.depthByModule('collect');    // diagnostic
```

The `collect` module uses this when the user toggles its master switch off — pending actions disappear in milliseconds instead of draining for ~45 s. Modules should mirror the pattern when they have an "off" switch with pending side effects.

An entry added while a tagged action is running inherits that action's module tag. A self re-enqueuing action, such as the verify loop of `S.core.actions.attempt`, therefore keeps its module busy and cancellable until it finishes.

### Modal-aware execution

Each action is gated by a host-modal check before it fires (`60_queue.js:visibleDialogs()`). If any element matching `S.kernel.HOST_DIALOG_SELECTOR` (`div[role="dialog"]`) is visible on the page when the queue tries to run the next entry, the entry is **deferred** (not dropped) — the queue re-polls every `QUEUE_MODAL_RECHECK_MS` (2 s) and resumes the moment the user closes their window. This prevents Steward from yanking a window the user just opened.

A deferral writes a few `queue` lines and nothing per 2 s poll: `deferring <depth> action(s): dialog visible: <list>` on the first poll (L1a), `still deferring ...` at most once per `LOG_REPEAT_MS` (L1b), a one-time WARN at `QUEUE_MODAL_STALE_MS` (L1c), and `resumed after <s> s` (L1d), `deferral ended after <s> s: queue empty` (L1e) or `reset while deferring ...` (L1f) when it ends. The full text is in [LOGGING.md](LOGGING.md#kernel-health-lines).

#### A dialog the user cannot see

A steward modal survives a script reload, and a wedged stage can leave one shown behind the game, so only a client restart clears it. The guard does not expire on its own, because a false resume would close a window the user is editing. Instead, after `QUEUE_MODAL_STALE_MS` (10 min) it warns once and the native-menu status shows `queue held <m> min`.

## Module busy contract

**A module is "busy" while it has any pending or in-flight queue work. The scheduler does not call `plan()` on a busy module.**

This means each `plan()` call is *transactional*: the module declares its intent for the current cycle, and that intent is allowed to complete before the module is asked again. Concretely:

- A module's `plan()` enqueues N actions tagged with its id.
- The scheduler skips that module on subsequent ticks until `queue.depthByModule(id) === 0` AND the action that's currently in-flight is not from that module.
- When the queue drains (or `cancelByModule(id)` is called), the module becomes available again. Next tick or wake, `isReady` is re-checked, then `plan()` runs.

Why this matters:

- **Modal pause + busy contract**: user opens a window → drainage pauses → module stays busy → no new `plan()` calls accumulate on top of the pending work. Queue size is bounded by the module's *per-cycle* count.
- **Long-running operations** (an adventure, a production order placed): not represented in the queue once the *kick-off action* fires. The module's own `isReady` returns false while the operation is in flight (e.g. checking `aSession.adventure.name` in autoTSO terms). The busy contract handles the queue side; module logic handles the game-state side.
- **Cancellation is clean**: `queue.cancelByModule(id)` empties the module's pending entries → busy=false → next tick, `isReady` decides whether to start fresh.

Implementation:

```js
// 60_queue.js
S.kernel.queue.isModuleBusy(id);    // pending OR in-flight
S.kernel.queue.depthByModule(id);   // pending count only
S.kernel.queue.runningModule();     // moduleId of currently-executing action, or null

// 50_scheduler.js walkTier
if (S.kernel.queue.isModuleBusy(mod.id)) continue;

// 50_scheduler.js, read-only; the heartbeat's busy list comes from it
S.kernel.scheduler.busyModules(exceptId); // ids with pending or in-flight work, null if unknown
```

This contract supersedes any "auto-cancel-before-plan" idea — the same outcome is achieved more cleanly by simply not calling `plan()` until the previous cycle is done.

## Module wake

A module that knows its next step is due before the next tick can ask for one extra `plan()`:

```js
Steward.kernel.scheduler.wake(id, delayMs);   // true when a new wake was armed
```

- **Floor.** The delay is raised to `TIMEOUTS.WAKE_MIN_MS` (250 ms).
- **One per module, earliest due time wins.** A later wake while one is pending returns `false`; a sooner one replaces it.
- **Busy modules wait.** A wake on a busy module neither reads the game nor calls `isReady` or `plan()`. It re-checks after `TIMEOUTS.WAKE_BUSY_RECHECK_MS` (500 ms).
- **No effect on the others.** A wake touches no tier cursor, no `tickCount` and no tick timer, so the other modules keep their turns.
- **Not persistent.** `scheduler.stop()` clears pending wakes. Kernel Pause and script reload both reach it, so no wake survives them.
- **Chains end by themselves.** A wake whose module reports `isReady` false stops there; the next tick restarts it. A `plan()` may call `wake` again to continue a chain.
- **Unknown module or stopped scheduler:** `wake` returns `false` and arms nothing. Throws are swallowed as in a tick.

## Home-only modules

A module registered with `homeOnly: true` acts only on the home island, and only once the home map has stayed loaded for a settle window. The flag is set in the `register` spec; `S.kernel.scheduler.homeHeld(id)` reports the live reason for such a module (`null` when it may act, or when it is not `homeOnly`).

- **The rule.** `S.core.zone.homeHold()` returns `null` when the home island is viewed, fully loaded, has its specialist and building lists readable, and has stayed that way for `TIMEOUTS.HOME_SETTLE_MS` (20 s) since it was first seen in the current zone epoch. Otherwise it returns a reason: `connection lost`, `zone loading`, `zone unreadable`, `not on the home island`, `home still loading` or `home settling`. A map jump, or a reload, starts the settle again, and so does a lost connection: the settle restarts after the reconnect, because the lists may refill while the game reconnects.
- **The gate.** A held `homeOnly` module gets neither `isReady` nor `plan()` on a tick. A wake on it returns without planning and without re-arming; the next tick picks the module up once the gate opens, as for any ended chain.
- **Queued work.** The queue checks a module's pending entries before it fires the head one. When the module is held, its entries are dropped (`cancelByModule`) and the queue moves on at once. Other modules keep their FIFO order and delays, so adventures are not starved. A dropped `core.attempt` entry ends that attempt without its `onDone`, the same as after a reload; the module re-derives its state when it is planned again at home. A module whose send must not repeat sets its hold before the send, so a drop leaves the hold in place: mining builds persist it, production orders keep it in memory. The send guard ignores Idle readings of sends made before the map changed, so a search that finished while the player was away is not counted as a miss.
- **Registered modules.** `explorers`, `geologists`, `mining`, `production` and `rebuild` are `homeOnly`. A queued `rebuild.place` is dropped on a map jump and rebuild acts only after the settle.
- **Non-home modules are unaffected.** Modules without `homeOnly` (adventures, scenarios, diagnostics) keep acting on other maps. Their sends that belong to the home island (the adventure home steps, a map start, a building buff, a mail write) are not gated by the scheduler but ask `S.core.zone.homeRefusal` themselves, so they also wait the settle after a jump or a reload. A module that mixes both, such as `collect`, stays ungated and reads `ctx.zone.homeReady` in its own `isReady`.
- **Logs.** Only when at least one registered module is `homeOnly`, the scheduler logs once on the first context and then on each change of the gate: `home-only modules held: <reason>` and `home ready: home-only modules run`. The queue logs `dropping pending action(s) of <id>: <reason>` for each drop. See [LOGGING.md](LOGGING.md) for the lines.

## Connection hold

While the client reports that it has lost the server connection (`game.gi.mConnectionLost === true`, read through `S.core.zone.connectionLost()`), steward holds all work and resumes by itself once the flag reads anything else. Every send fails while the connection is down, so planning and firing would only count misses and open breakers.

- **The rule.** Only a real `true` counts as lost. A missing `game.gi`, a missing field, a non-boolean value or a throwing read counts as connected (fail-open). A client build without the field must never freeze steward. Unlike the home gate, which fails closed, this check fails open for that reason.
- **The gate.** While held, a tick skips every tier, so no module gets `isReady` or `plan()` and the round-robin cursors do not advance. The tick still drains the queue and writes its heartbeat. A wake returns without planning and without re-arming. Read-only modules are held too.
- **The queue.** While held, the queue fires nothing, whatever the entry's module, including untagged entries. It returns its poll interval without consuming the head entry, so the order is kept and no entry is dropped. The check runs before the modal guard, so the client's own disconnect dialog does not start a dialog deferral; once the flag clears, the modal guard applies as usual. Module busy state is kept, so modules do not re-plan into the hold. Attempt verify windows count only polls that ran, so a hold does not use one up.
- **Home re-settle.** The home gate returns `connection lost` while the flag is set and restarts its settle, so home-only modules wait the full `HOME_SETTLE_MS` again after a reconnect, even when the client keeps the same zone object.
- **Logs.** One WARN when the hold begins and one INFO line with its length when it ends. The heartbeat carries `connection lost <s> s` while held. See [LOGGING.md](LOGGING.md).
- **Known limits.** Module timers keep running during a hold (adventure gate and settle windows, breaker cooldowns) and may expire right after it. Misses counted before the flag flips can still open a breaker. Whether the client reconnects in the same session varies; a script reload starts a fresh hold record and drops the queued entries, and the new instance holds again while the flag is still set.

## Module hold

A module can hold every other module for a short, bounded step with `Steward.kernel.scheduler.hold(ownerId, reason, maxMs)`. Adventures uses it from the map start until the adventure map has loaded, so that other modules do not plan or send while the start verifies.

- **API.** `hold(ownerId, reason, maxMs)` takes the hold, or renews it, and returns `true` when the owner holds. It is refused, and returns `false`, when the owner is not registered, when `maxMs` is not a finite number above zero, when another owner holds, or when the owner's expired hold has not been acknowledged yet. `release(ownerId, why)` ends the owner's hold and returns `true`; it returns `false` for any other caller. `heldBy()` returns `{ owner, reason, since, deadline }`, or `null` when no hold is active. `holdExpired(ownerId)` is `true` while that owner's expired hold is unacknowledged.
- **The gate.** While a hold is active, every other module gets neither `isReady` nor `plan()`, from a tick or from a wake. The owner itself is not held.
- **The queue.** Queued work is not touched. Entries already queued, including an in-flight attempt and the polls it re-enqueues, keep draining in their order, so nothing is dropped or left without an owner.
- **The deadline.** Each hold has a deadline of `since + maxMs`, set when the hold is taken. Renewal never moves it. Past the deadline the scheduler releases the hold with a WARN and marks the owner as expired. From then on the owner's `hold()` is refused until the owner calls `release()`. That call is the acknowledgement, and it logs nothing. Without it an owner could take a fresh hold silently after a timeout.
- **Owner gone or disabled.** The scheduler checks the hold at the start of every tick and every wake. A hold whose owner is no longer registered, or whose settings read gives `enabled === false`, is released at once.
- **Renewal.** The owner must call `hold()` again on every visit in which the scheduler calls its `isReady`. A visit that does not renew releases the hold after it, with the reason `not renewed by its owner`. A busy owner is not visited, so its hold stands while its work runs. The rule counts visits, not time, so a gap between ticks cannot lapse the hold.
- **Stop.** `scheduler.stop()`, which kernel Pause and a script reload both reach, releases the hold and clears any expired mark. A resume takes a fresh hold with a fresh deadline.
- **Memory only.** The hold is not persisted. A script reload starts with no hold.
- **Log lines.** See [LOGGING.md](LOGGING.md#kernel-health-lines), ids L9a to L9c.
- **Adventures.** The only user today. The hold runs from the map start until the run reaches Arrive. If the adventure map has not loaded within 15 min of the hold, while the client is still on the home map, the adventure run is stopped and the other modules resume. Stop and Pause in the adventures menu release the hold at once.

## Starvation, fairness, and back-pressure

- **Starvation:** prevented by the per-tier round-robin cursor. A misbehaving `Normal` module enqueueing 50 actions per tick still does not starve other `Normal` modules — they get first-look on the next tick.
- **Tier inversion:** a `Critical` module always runs before any `Normal` module in the same tick. There is no preemption within a tick (cooperative model).
- **Back-pressure:** if the queue is non-empty when a tick fires, draining continues; new `plan` calls just append. There is no enforced ceiling on queue depth in v0.1 — modules are expected to gate themselves with `isReady`.

## Tick interval

```js
Steward.kernel.settings.read('scheduler').tickInterval     // default: 10000 (ms)
```

The Settings screen edits it in seconds, with a 10 s minimum. The new value applies at the next tick.

Faster ticks mean tighter responsiveness at the cost of more game-API churn. 10 seconds matches autoTSO's `aQueue.interval` and is a known-safe default.

## Example: a Normal-tier module

```js
(function (S) {
    var state = { cooldownUntil: 0 };

    S.kernel.register({
        id:       'example',
        priority: S.Priority.Normal,
        isReady:  function (ctx) {
            return S.core.zone.isHome() && ctx.now > state.cooldownUntil;
        },
        plan:     function (ctx) {
            var ready = S.core.buildings.list({ type: S.Building.FlyingHouse });
            for (var i = 0; i < ready.length; i++) {
                S.kernel.queue.add('collect', [S.core.buildings.grid(ready[i])]);
            }
            state.cooldownUntil = ctx.now + 30000;
        }
    });
})(Steward);
```

## What this replaces

autoTSO's `aQueue` + ad-hoc `aSession.isOn.*` flags. Reference: `autoTSO/user_auto.js:585`.
