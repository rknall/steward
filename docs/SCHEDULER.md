# Scheduler

The scheduler decides which module runs when. It uses three priority tiers and round-robins within each tier so no module can starve another.

> **Status:** This document specifies the scheduler contract. The implementation is in `src/kernel/50_scheduler.js` and `src/kernel/60_queue.js`. Module authors code against this surface.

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
        for tier in [Critical, Normal, Idle]:   # no tier runs while the connection is lost
            try:
                modules = registry.byTier(tier)     # array of module specs
                cursor  = scheduler.cursors[tier]   # 0..modules.length-1
                for offset in 0..modules.length:
                    m = modules[(cursor + offset) % modules.length]
                    if busy(m) or held(m): continue   # see the sections below
                    if not safeIsReady(m, ctx): continue
                    safePlan(m, ctx)                # may enqueue tasks
                scheduler.cursors[tier] = (cursor + 1) % modules.length
            catch: log (rate-limited)               # later tiers still run
        queue.drain()
    finally:
        schedule(tick, tickInterval)
```

The tick always reschedules. If a tier throws, the scheduler logs it (rate-limited). The later tiers and the drain still run. The scheduler writes a heartbeat line from the tick itself every `HEARTBEAT_MS`, so a missing heartbeat means that the timer or AIR stopped. For example, a pause stops the tick and its heartbeat. A tick later than `TICK_GAP_FACTOR` intervals logs one gap WARN.

The cursor advance happens **once per tier per tick**, regardless of how many modules in that tier had work. This is the round-robin guarantee. If module A and module B are both `Normal`, they alternate first-look across ticks.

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

- **Cheap.** Called on every tick and every wake of the module, unless the module is busy or held (see the sections below). If your readiness check needs an expensive game query, cache the result.
- **Pure boolean return.** Returning `null`/`undefined` is treated as `false`.
- **Throws are swallowed.** A throw is treated as `false` and logged at WARN.
- Receives `ctx`:
  - `ctx.now` — `Steward.kernel.now()` at tick start (wall clock, ms).
  - `ctx.tick` — monotonically incrementing integer.
  - `ctx.zone` — `{ id, state, isHome, isAdventure, isFriend, homeReady, homeHold }` snapshot. `state` is the zone view's Result state (`ok`, `partial`, `unreadable`, `notReady`). `isHome` and `isAdventure` are true only when `state` is `ok`. `isFriend` is always `false`, because nothing sets it. `homeReady` is true only when the home gate is open (see Home-only modules). `homeHold` is `null` when the gate is open. Otherwise, it is the reason why the gate is shut.
  - `ctx.session` — module-shared session flags (read-only). `connectionLost` is `true` while the client reports a lost server connection (see Connection hold).

### `plan(ctx)` contract

- **Side-effects allowed.** Called only when `isReady` returned true.
- **Runs in a read pass.** The scheduler wraps each `plan` call in one host read pass, so the memoizing reads of that call agree. It does not wrap `isReady`. Queued actions run later, outside the pass.
- **No return value expected.** Modules enqueue work via `Steward.kernel.queue.add(...)`. The kernel does not read what `plan` returns.
- **Throws are swallowed.** Logged at ERROR. The module's next tick is unaffected.
- **Don't block.** `plan` should return quickly. The queue handles paced execution.

## Action queue

Modules enqueue actions:

```js
Steward.kernel.queue.add(name, params, delay);
```

| Argument | Type     | Meaning                                                           |
|----------|----------|-------------------------------------------------------------------|
| `name`   | string   | A registered action (e.g. `'collect'`, `'sendSpecialist'`).      |
| `params` | array    | Positional arguments passed to the action handler.               |
| `delay`  | number   | Optional. Milliseconds that the queue waits after this action, before it runs the next one. Default: 1500. |

Actions are registered once at boot:

```js
Steward.kernel.queue.action('collect', function (params) {
    var grid = params[0];
    Steward.core.packets.sendAction(/* ... */);
});
```

The queue drains FIFO. The `delay` of an action sets the gap after that action, 1500 ms by default. The next entry runs at the earliest when that gap has passed. The queue is drained at the end of each tick and of each module wake (see Module wake), not only on the tick.

### Module tagging and cancellation

Every action enqueued from inside a module's `plan()` or `boot()` is automatically tagged with that module's `id`. The kernel sets a "current module" pointer around the call, so that `queue.add` can read it.

This makes per-module cancellation safe and cheap:

```js
Steward.kernel.queue.cancelByModule('collect');   // drops every pending entry tagged 'collect'
Steward.kernel.queue.depthByModule('collect');    // diagnostic
```

The kernel does this when the user turns a module off. The user can do this with the quick toggle, with Save, or in the **Production** submenu. The pending actions disappear in milliseconds instead of draining for ~45 s. Steward does not undo a packet that it already sent. The queue drops the waiting verify step of that packet.

The kernel cancels first. If the module registers a function as `S.kernel.lifecycle.applySettings.<id>`, the kernel then calls it. The kernel also calls this function after each Save that changes the settings of the module, and after each change in the **Production** submenu. It calls the function after a quick toggle to off, but not after a quick toggle to on.

If a Save leaves the module on, the kernel cancels nothing. A module calls `cancelByModule` in this function only when a sub-switch needs it. The mail and quests modules do this.

An entry added while a tagged action is running inherits that action's module tag. An action that enqueues itself again, such as the verify loop of `S.core.actions.attempt`, therefore keeps its module busy and cancellable until the action finishes.

### Modal-aware execution

Before each action fires, the queue checks for a visible host modal (`60_queue.js:visibleDialogs()`). If any element matching `S.kernel.HOST_DIALOG_SELECTOR` (`div[role="dialog"]`) is visible on the page when the queue tries to run the next entry, the entry is **deferred** (not dropped). The queue polls again every `QUEUE_MODAL_RECHECK_MS` (2 s) and continues the moment the user closes their window. This prevents steward from closing a window that the user just opened.

A deferral writes a few `queue` lines and nothing per 2 s poll:

- On the first poll: `deferring <depth> action(s): dialog visible: <list>` (L1a).
- At most once per `LOG_REPEAT_MS`: `still deferring ...` (L1b).
- At `QUEUE_MODAL_STALE_MS`: a one-time WARN (L1c).
- When the deferral ends: `resumed after <s> s` (L1d), `deferral ended after <s> s: queue empty` (L1e) or `reset while deferring ...` (L1f).

The full text is in [LOGGING.md](LOGGING.md#kernel-health-lines).

#### A dialog the user cannot see

A steward modal survives a script reload, and a wedged stage can leave one shown behind the game. Only a client restart then clears that hidden modal. The guard does not expire on its own, because a false resume would close a window the user is editing. Instead, after `QUEUE_MODAL_STALE_MS` (10 min) it warns once and the native-menu status shows `queue held <m> min`.

## Module busy contract

**A module is "busy" while it has any pending or in-flight queue work. The scheduler does not call `plan()` on a busy module.**

This means that each `plan()` call is *transactional*. The module declares its intent for the current cycle, and that intent is allowed to complete before the module is asked again. Concretely:

- A module's `plan()` enqueues N actions tagged with its id.
- The scheduler skips that module on subsequent ticks until `queue.depthByModule(id) === 0` AND the action that is currently in-flight is not from that module.
- When the queue drains (or `cancelByModule(id)` is called), the module becomes available again. On the next tick or wake, the scheduler checks `isReady` again, then `plan()` runs.

Why this matters:

- **Modal pause + busy contract**: user opens a window → drainage pauses → module stays busy → no new `plan()` calls accumulate on top of the pending work. Queue size is bounded by the module's *per-cycle* count.
- **Long-running operations** (an adventure, a production order placed): the queue does not represent them once the *kick-off action* fires. The module's own `isReady` returns false while the operation is in flight (in autoTSO terms, for example, it checks `aSession.adventure.name`). The busy contract handles the queue side. Module logic handles the game-state side.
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

This contract supersedes any "auto-cancel-before-plan" idea. The contract gets the same result more cleanly, because the scheduler does not call `plan()` until the previous cycle is done.

## Module wake

If a module knows that its next step is due before the next tick, it can ask for one extra `plan()`:

```js
Steward.kernel.scheduler.wake(id, delayMs);   // true when a new wake was armed
```

- **Floor.** The delay is raised to `TIMEOUTS.WAKE_MIN_MS` (250 ms).
- **One per module, earliest due time wins.** While a wake is pending, a request for a later wake returns `false`. A request for a sooner wake replaces the pending one.
- **Busy modules wait.** A wake on a busy module neither reads the game nor calls `isReady` or `plan()`. It checks again after `TIMEOUTS.WAKE_BUSY_RECHECK_MS` (500 ms).
- **No effect on the others.** A wake touches no tier cursor, no `tickCount` and no tick timer, so the other modules keep their turns.
- **Not persistent.** `scheduler.stop()` clears pending wakes. Kernel Pause and script reload both reach `scheduler.stop()`, so no wake survives them.
- **Chains end by themselves.** If the module of a wake reports `isReady` false, the chain stops there. The next tick restarts the chain. A `plan()` may call `wake` again to continue a chain.
- **Unknown module or stopped scheduler:** `wake` returns `false` and arms nothing. Throws are swallowed as in a tick.

## Home-only modules

A module registered with `homeOnly: true` acts only on the home island, and only once the home map has stayed loaded for a settle window. The flag is set in the `register` spec. `S.kernel.scheduler.homeHeld(id)` reports the live reason why such a module is held. It returns `null` when the module may act, or when the module is not `homeOnly`.

- **The rule.** `S.core.zone.homeHold()` returns `null` when all of these conditions are true:
  - The home island is viewed and fully loaded.
  - Its specialist and building lists have been readable once since the last restart of the settle. They are not checked again before the next restart.
  - `TIMEOUTS.HOME_SETTLE_MS` (20 s) has passed since that check, and the home island has stayed viewed and loaded.

  Otherwise it returns a short reason, for example `connection lost`, `zone loading` or `home settling`. `homeHold()` in `src/core/zone.js` has all of them. A map jump, a reload or a lost connection starts the settle again. After a lost connection, the settle restarts after the reconnect, because the lists may refill while the game reconnects.
- **The gate.** A held `homeOnly` module gets neither `isReady` nor `plan()` on a tick. A wake on such a module returns without planning and without re-arming. Once the gate opens, the next tick picks the module up, as for any ended chain.
- **Queued work.** The queue checks a module's pending entries before it fires the head one. When the module is held, the queue drops all entries of that module (`cancelByModule`) and moves on at once. Other modules keep their FIFO order and delays, so adventures are not starved. A dropped `core.attempt` entry ends that attempt without its `onDone`, the same as after a reload. The module derives its state again when it is planned again at home. A module whose send must not repeat sets its hold before the send, so a drop leaves the hold in place. Mining builds persist the hold, and production orders keep it in memory. The send guard ignores Idle readings of sends made before the map changed, so a search that finished while the player was away is not counted as a miss.
- **Non-home modules are unaffected.** Modules without `homeOnly` (adventures, scenarios, diagnostics) keep acting on other maps. A module that mixes both, such as `collect`, stays ungated and reads `ctx.zone.homeReady` in its own `isReady`.
- **Logs.** The scheduler logs the gate only when at least one registered module is `homeOnly`. It then logs once on the first context and again on each change of the gate: `home-only modules held: <reason>` and `home ready: home-only modules run`. The queue logs `dropping pending action(s) of <id>: <reason>` for each drop. See [LOGGING.md](LOGGING.md) for the lines.

## Connection hold

While the client reports that it has lost the server connection (`game.gi.mConnectionLost === true`, read through `S.core.zone.connectionLost()`), steward holds all work. Once the flag reads anything else, steward continues by itself. Every send fails while the connection is down, so planning and firing would only count misses and open breakers.

- **The rule.** Only a real `true` counts as lost. A missing `game.gi`, a missing field, a non-boolean value or a throwing read counts as connected (fail-open). A client build without the field must never freeze steward. Unlike the home gate, which fails closed, this check fails open for that reason.
- **The gate.** While held, a tick skips every tier, so no module gets `isReady` or `plan()` and the round-robin cursors do not advance. The tick still drains the queue and writes its heartbeat. A wake returns without planning and without re-arming. Read-only modules are held too.
- **The queue.** While held, the queue fires no entry of any module, and no untagged entry. The queue returns its poll interval without consuming the head entry, so the order is kept and no entry is dropped. The connection check runs before the modal guard, so the client's own disconnect dialog does not start a dialog deferral. Once the flag clears, the modal guard applies as usual. Module busy state is kept, so modules do not re-plan into the hold. Attempt verify windows count only polls that ran, so a hold does not use one up.
- **Home re-settle.** The home gate returns `connection lost` while the flag is set and restarts its settle. Home-only modules therefore wait the full `HOME_SETTLE_MS` again after a reconnect, even when the client keeps the same zone object.
- **Logs.** One WARN when the hold begins and one INFO line with its length when it ends. The heartbeat carries `connection lost <s> s` while held. See [LOGGING.md](LOGGING.md).
- **Known limits.** Module timers keep running during a hold (adventure gate and settle windows, breaker cooldowns) and may expire right after it. Misses counted before the flag flips can still open a breaker. Whether the client reconnects in the same session varies. A script reload starts a fresh hold record and drops the queued entries. The new instance holds again while the flag is still set.

## Module hold

A module can hold every other module for a short, bounded step with `Steward.kernel.scheduler.hold(ownerId, reason, maxMs)`. Adventures uses it from the map start until the adventure map has loaded, so that other modules plan no new work while the start verifies.

- **API.** `hold(ownerId, reason, maxMs)` takes the hold, or renews it, and returns `true` when the owner holds. The call is refused, and returns `false`, in any of these cases:
  - The owner is not registered.
  - `maxMs` is not a finite number above zero.
  - Another owner holds.
  - The owner's expired hold has not been acknowledged yet.
  - It is a new hold, and the settings of the owner give `enabled === false`.

  `release(ownerId, why)` ends the owner's hold and returns `true`. For any other caller, it returns `false`. `heldBy()` returns `{ owner, reason, since, deadline }`, or `null` when no hold is active. `holdExpired(ownerId)` is `true` while that owner's expired hold is unacknowledged.
- **The gate.** While a hold is active, every other module gets neither `isReady` nor `plan()`, from a tick or from a wake. The owner itself is not held.
- **The queue.** Queued work is not touched. Entries already queued, including an in-flight attempt and the polls it re-enqueues, keep draining in their order, so nothing is dropped or left without an owner.
- **The deadline.** Each hold has a deadline of `since + maxMs`, set when the hold is taken. Renewal never moves it. Past the deadline the scheduler releases the hold with a WARN and marks the owner as expired. From then on the owner's `hold()` is refused until the owner calls `release()`. That call is the acknowledgement, and it logs nothing. Without the acknowledgement, an owner could take a fresh hold silently after a timeout.
- **Owner gone or disabled.** The scheduler checks the hold at the start of every tick and every wake. A hold whose owner is no longer registered, or whose settings read gives `enabled === false`, is released at once.
- **Renewal.** The owner must call `hold()` again on every visit in which the scheduler calls its `isReady`. A visit that does not renew releases the hold after it, with the reason `not renewed by its owner`. A busy owner is not visited, so its hold stands while its work runs. The rule counts visits, not time, so a gap between ticks cannot lapse the hold.
- **Stop.** `scheduler.stop()`, which kernel Pause and a script reload both reach, releases the hold and clears any expired mark. A resume takes a fresh hold with a fresh deadline.
- **Memory only.** The hold is not persisted. A script reload starts with no hold.
- **Log lines.** See [LOGGING.md](LOGGING.md#kernel-health-lines), ids L9a to L9c.
- **Adventures.** The only user today. The hold runs from the map start until the run reaches Arrive. If the foreign gate (`S.kernel.foreign`) holds map starts because of autoTSO while the run is at the map start step, adventures releases the module hold, because the start cannot go out. When the gate is open again, adventures takes a fresh module hold. If the adventure map has not loaded within 15 min of the hold, while the client is still on the home map, the adventure run is stopped and the other modules resume. Stop and Pause in the adventures menu release the hold at once.

## Starvation, fairness, and back-pressure

- **Starvation:** prevented by the per-tier round-robin cursor and the module busy contract. A misbehaving `Normal` module that enqueues 50 actions in one `plan()` gets no new `plan()` until they are done. The other `Normal` modules keep their turns, but the actions that they add later wait in the same FIFO queue.
- **Tier inversion:** a `Critical` module always runs before any `Normal` module in the same tick. There is no preemption within a tick (cooperative model).
- **Back-pressure:** if the queue is not empty when a tick fires, draining continues. The `plan()` calls of modules that are not busy append to the queue. There is no enforced ceiling on queue depth. Modules are expected to gate themselves with `isReady`.

## Tick interval

```js
Steward.kernel.settings.read('scheduler').tickInterval     // default: 10000 (ms)
```

The Settings screen edits it in seconds, with a 10 s minimum. The new value applies at the next tick.

With faster ticks, steward responds sooner but calls the game API more often. 10 seconds matches autoTSO's `aQueue.interval` and is a known-safe default.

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
