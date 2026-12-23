# Logging

Steward provides a single, category-based logger that emits to both the in-client JavaScript console and a rotating log file in writable storage.

## API

```js
Steward.kernel.debug(category, ...values)       // DEBUG-level (off by default)
Steward.kernel.log(category, ...values)         // INFO-level
Steward.kernel.warn(category, ...values)        // WARN-level
Steward.kernel.error(category, ...values)       // ERROR-level

Steward.kernel.log.isEnabled(category)          // gate expensive log construction
Steward.kernel.debug.isEnabled(category)        // also checks the debug master switch
```

`category` is an arbitrary string, by convention the module ID (`'collect'`, `'scheduler'`, `'buildings'`). The logger joins multiple values with single spaces.

### When to use which level

| Level   | Use for                                                             | Example                                          |
|---------|---------------------------------------------------------------------|--------------------------------------------------|
| `debug` | Per-tick / per-action chatter that is only useful while you diagnose.  | scheduler tick, ui menu rebuilds, per-action collect lines |
| `log`   | One-shot or rate-limited events meaningful at runtime.              | "module registered", "boot complete", "queued N actions"  |
| `warn`  | Recoverable surprises — game API quirks, malformed input.           | "buildings.list threw, returning empty"          |
| `error` | Things that broke; user action may be needed.                       | "settings.json read failed", "module plan threw" |

DEBUG is dropped silently when the master switch is off, even if the category is enabled.

### Why pass values varargly?

So callers can avoid building expensive strings when the category is disabled:

```js
if (Steward.kernel.log.isEnabled('buildings')) {
    Steward.kernel.log('buildings', 'list snapshot:', JSON.stringify(snapshot));
}
```

## Configuration

Settings live under `Steward.kernel.settings.read('logger')` (mapped to `'steward.logger'` in the host's settings file):

| Key            | Default | Meaning                                                         |
|----------------|---------|-----------------------------------------------------------------|
| `enabled`      | `true`  | Master switch. `false` turns off both console and file output.   |
| `debugEnabled` | `false` | When `true`, the logger writes DEBUG-level lines. Otherwise it drops them.  |
| `categories`   | `{}`    | Per-category enable map. A missing key defaults to `true`.      |
| `fileEnabled`  | `true`  | Whether to also write to disk.                                  |
| `maxFileSizeKB`| `5120`  | Rotate the file when it grows past this size. `0` = no size rotation. |
| `keepRotated`  | `7`     | Number of rotated files to retain. `0` keeps none.              |
| `rotateDaily`  | `true`  | Also rotate the file when its last write was on an earlier day. |

The Settings screen (Settings → Logging) edits these values.

To disable a noisy category at runtime:

```js
var s = Steward.kernel.settings.read('logger') || { categories: {} };
s.categories.buildings = false;
Steward.kernel.settings.write('logger', s);
```

## Log file location

Primary path:

```
<client install>/steward/logs/console.log
```

The client install folder holds the client binaries. On TSO-Portable (Windows) the file is `C:\Users\<user>\AppData\Local\tso_portable\steward\logs\console.log`. The logger asks `Steward.kernel.files.writableDir('steward/logs')` for the folder, so the log follows the same location policy as every other steward file (see [TSO_API.md](TSO_API.md#adobe-air--file-system)).

If that folder cannot be used, the logger falls back in this order:

```
<applicationStorageDirectory>/steward/logs/console.log
<documentsDirectory>/steward/logs/console.log
```

Either way, the rotation chain is `console.log.1`, `console.log.2`, … kept in the same directory.

When the logger boots, it writes one of these to the console sink so users can confirm the path:

```
[LOG]   [...] [logger] writing to /path/to/steward/logs/console.log
[WARN]  [...] [logger] applicationDirectory unavailable, using applicationStorageDirectory /path/to/steward/logs/console.log
[WARN]  [...] [logger] storage dir unavailable, using documents fallback ...
[ERROR] [...] [logger] no writable log location — file output disabled
```

The tags are the values of `Steward.LogLevel` (kernel/15_enums.js). The file API's low-level notes use the same strings, so a tag means the same thing wherever it is printed.

To find the absolute path in code, call this after boot. It returns `null` when no writable location exists:

```js
Steward.kernel.log.filePath()
```

Directory creation walks the parents, because `air.File.createDirectory()` is not recursive. So `steward/` is created before `steward/logs/`.

### Why not alongside autoTSO?

autoTSO writes to `applicationDirectory/auto/logs/console.log`. That works because it **bypasses AIR's application-content security check**. It does this with a round trip through `.nativePath`:

```js
// autoTSO pattern:
var path = air.File.applicationDirectory.resolvePath('auto/logs/console.log').nativePath;
var file = new air.File(path);   // ← new File from a path string, not a resolvePath result
```

`applicationDirectory.resolvePath(...)` returns a File object that AIR has marked as "application content", so a write to it throws `SecurityError: fileWriteResource`. A new `air.File(stringPath)` bypasses the marker, because AIR does not classify the new File object as application content. The path on disk is the same, but the AIR-internal flag is different.

Steward uses the same round trip, in `Steward.kernel.files.appFile`, so its logs sit under the install folder next to autoTSO's `auto/` folder. `applicationStorageDirectory` is the fallback when the install folder refuses the write.

The host's `settings` global still handles the settings. It uses its own per-profile path under `applicationDirectory`. The host also bypasses the security check, with the same `.nativePath` trick. The paths of the logs and the settings are not related.

### Rotation

Either trigger rotates the file: it grew past `maxFileSizeKB`, or (with `rotateDaily`) its last write was on an earlier day. The two triggers are independent. Either one can be off. Writes drive the rotation, so a quiet log rotates at its first line after midnight, not at midnight itself.

```
console.log              # current
console.log.1            # most recent rotation
console.log.2
...
console.log.<keepRotated>
```

The oldest is deleted before the chain shifts. With `keepRotated` at `0` no rotated file is kept. If you lower `keepRotated`, the excess files are deleted when the setting is saved.

If a rotation fails, history stays intact and the line that triggered the rotation is still written. The next attempt then happens after a minute. While a rotation is in flight the current file is moved aside to `console.log.rotating`. That file may exist briefly, or remain after a failure. It goes through the chain at the next rotation.

Disk use is bounded by `(keepRotated + 1) * maxFileSizeKB`, 40 MB with the defaults.

Stored settings apply when the bundle loads, before the first file write. Save on the Settings screen applies them again at once, with no reload. A direct `settings.write('logger', ...)` from elsewhere still needs a script reload or a call to `S.kernel.lifecycle.applySettings.logger()`.

## Log line format

```
[LEVEL] [YYYY-MM-DD HH:MM:SS] [category] message
```

Examples:

```
[LOG]   [2026-04-26 14:32:01] [collect] queued 3 collectibles, 1 lootable
[WARN]  [2026-04-26 14:32:11] [scheduler] tick took 6312ms (>5000ms threshold)
[ERROR] [2026-04-26 14:32:11] [packets] sendAction failed: TypeError: ...
```

## Kernel health lines

| Id | Where | Level, category | Text (values in `<>`) | When |
|---|---|---|---|---|
| L1a | queue | log `queue` | `deferring <depth> action(s): dialog visible: <list>` | the first poll of a deferral |
| L1b | queue | log `queue` | `still deferring <depth> action(s) after <s> s: dialog visible: <list>` | at most once per `LOG_REPEAT_MS` while deferred |
| L1c | queue | warn `queue` | `held <m> min by dialog <list>; if no steward window is on screen the game may be covering it: restart the client` | once per deferral, at `QUEUE_MODAL_STALE_MS` |
| L1d | queue | log `queue` | `resumed after <s> s` | the first poll with no visible dialog after a deferral |
| L1e | queue | log `queue` | `deferral ended after <s> s: queue empty` | the queue emptied while deferred (cancel) |
| L1f | queue | log `queue` | `reset while deferring after <s> s, <depth> action(s) dropped` | `reset()` while deferred |
| L2 | scheduler | log `scheduler` | `heartbeat: tick <n>, queue <depth> (<draining|idle>), deferring <no|<s> s by <list>>, busy <ids|none>[, connection lost <s> s][, held for <owner> <s> s]` | at most once per `HEARTBEAT_MS`, from `tick()`; the `connection lost` suffix only while the connection hold is on, the `held for` suffix only while a module hold is on |
| L3 | scheduler | warn `scheduler` | `tick gap <s> s (interval <i> s): the timer was held, e.g. by a locked or disconnected session` | a tick more than `TICK_GAP_FACTOR` intervals after the last one |
| L4a | scheduler | error `scheduler` | `tick threw[ (<n> more since the last line)]: <e>` | a throw in the tick body, rate-limited |
| L4b | queue | error `queue` | `runOne threw[ (<n> more since the last line)]: <e>` | a throw outside the action call, rate-limited |
| L5a | ui | log `ui` | `window shown: <rawId>` / `window show had no effect: <rawId> (still closing)` | after `modal.show()` in `showModal` |
| L5b | ui | log `ui` | `window hidden: <rawId>` | a `hide.bs.modal` event on a shown steward modal (steward, host X or the host's `Modal.show`) |
| L5c | ui | warn `ui` | `second hide of <rawId> while it closes: the game may now cover steward windows; restart the client if the game stops reacting` | a `hide.bs.modal` event on a steward modal that is not shown |
| L6a | lifecycle | log `lifecycle` | `boot complete — <buildLabel> — modules: <n> — state: <active|paused> — dialogs visible: <list>` | end of `boot()` |
| L6b | lifecycle | warn `lifecycle` | `<n> dialog(s) visible at boot: <list>; queued actions wait until they close` | at boot when the list is not empty |
| L7a | scheduler | log `scheduler` | `home-only modules held: <reason>` | the first context, and when the home gate shuts; only when a registered module is `homeOnly`. `<reason>` is `connection lost`, `zone loading`, `zone unreadable`, `not on the home island`, `home still loading`, `home settling` or `home check threw` |
| L7b | scheduler | log `scheduler` | `home ready: home-only modules run` | the first context with the gate open, and when it opens again |
| L7c | queue | log `queue` | `dropping pending action(s) of <id>: <reason>` | the queue drops the pending entries of a held `homeOnly` module before firing the head entry |
| L7d | production | log `production` | `<name> is held, nothing sent` | a production order reaches its send while the building is still held (30 min order hold); nothing goes out |
| L7e | sendguard | debug `<owner>` (`explorers` or `geologists`) | `send to <label> (uid <uid>) reads Idle after a map change - dropped unjudged` | a send noted before a map jump reads Idle once its verify window has passed; no miss, hold or breaker count. The earlier line `... carried over a map change - judged afresh` marks the first read after the jump |
| L7f | production | log `production` | `<label> seen late — releasing <name>` | an order that was not seen in time (WARN `was not seen in the queue — holding`) shows up in the queue while its 30 min hold stands; the hold is released, the order breaker verified and the rider buff, if any, queued |
| L7g | production | log `production` | `order <n> <item> (queue <type>): stock unreadable before the send, read again: <value>` | the star-menu stock of a buff order could not be read before the send; `<value>` is the second read, or `still unreadable` |
| L7h | ledger | log `ledger` | `read back <n> send ledger entries` | the send ledger loads its file at start. Later lines `<key> resolved by <how>`, `<key> (<name>) expired` and `<name> seen, <hold> cleared` mark the end of a hold. Mining build holds and rebuild sends live in this ledger. They log their expiry under their own category |
| L8a | scheduler | warn `scheduler` | `connection lost: holding all modules and the queue` | the first check (tick, wake or queue poll) that sees the client's connection flag set; once per hold |
| L8b | scheduler | log `scheduler` | `connection restored after <s> s: modules and queue resume` | the first check after the flag clears; `<s>` is the length of the hold |
| L8c | packets | warn `packets` | `send journal (connection lost): <n> send(s) in the <s> s before <clock>; connection flag <type>[=<value>]`, then one line per send (`<clock> -<age> ms (+<gap> ms) <module|untagged> <kind> id <id> zone <zone> [args] ["<action label>"]`), then `send journal written: <path>` | the first check of each connection loss, right after L8a. Holds the last `JOURNAL_MAX` (100) sends of the last `JOURNAL_WINDOW_MS` (5 min) and writes them to `dumps/sendjournal-<zone>-<ms>.json`. Arguments are numbers or type names only. "Dump kernel state" writes the same report at level log (`on request`) |
| L9a | scheduler | log `scheduler` | `holding other modules for <owner>: <reason>; their queued work still runs; deadline <m> min` | a module hold is taken; a renewal logs nothing |
| L9b | scheduler | log `scheduler` | `hold for <owner> released after <s> s: <why>` | a module hold ends. `<why>` is the owner's reason, or `not renewed by its owner`, `owner not registered`, `owner disabled` or `scheduler stopped` |
| L9c | scheduler | warn `scheduler` | `hold for <owner> expired after <s> s: <reason>; other modules resume` | the hold's deadline passes; the owner must call `release()` before it can hold again |
| L10 | probe | warn `<caller category>` (`buffs` for the star-menu site) | `<label>: odd host value <type>[ <class>][ (<n> more since the last dump)]; probe dump written: <dir>/<file>` (or `probe dump not written: <message>`, plus `; last probe dump this session` on the final one) | the first read that returns a uidBad entry, then at most one per `TIMEOUTS.PROBE_DUMP_MS` and `LIMITS.PROBE_DUMPS_MAX` per session. File `dumps/uidprobe-<zone>-<ms>.json`; it also counts the session's reads, odd reads and recalls (a second `GetUniqueId` read when the first had no integer parts) |
| L11a | packets | warn `<caller category>` (`buffs`, `quests`, `specialists`) | `<label>: not sent, <field> is no unique id object (<value>)` | a unique id read from the host has no integer `uniqueID1`/`uniqueID2`; nothing is sent and the caller retries after a fresh read |
| L11b | packets | warn `<caller category>` | `<label>: not sent, could not build a fresh unique id[ <error>]` | `dUniqueID.Create` is missing or threw; the send is skipped (buffs retry later, a burst stops at that grid) |
| L11c | packets | debug `packets` | `fresh unique id built via dUniqueID.Create <id1>_<id2>` | the first fresh id built after the scripts load; later ones are silent |
| L12 | mining | warn `mining` | `<mine> on grid <N>: buff skipped — not a <type> mine or mason; found by <index\|list\|scan\|deposit-grid> as <name>` | the buff phase meets a building whose name, read when the building list was built, is no mine or mason of the deposit type, or a building-list hit whose grid now hosts another building (issue #237); it is skipped, once per grid and text |
| L12a | mining | debug `mining` | `<type>: <name> found by <index\|list\|scan\|deposit-grid> has no readable grid — not buffed (<n> more since the last line)` | the buff phase meets a building whose grid cannot be read; it is dropped without a WARN, at most one line per `LOG_REPEAT_MS` (the count is added only when lines were held back) |

`<s>` is whole seconds, `<m>` whole minutes. No line is written per 2 s poll.

`tick threw` and `runOne threw` each use one `S.kernel.log.limited(ms)` limiter (kernel/20_logger.js). It writes at most one line per `LOG_REPEAT_MS`. When lines were held back, it adds `(<n> more since the last line)`. `S.kernel.log.gate(ms)` is the shared core of `limited` and keeps the stamp and the held count. It is for callers that must decide whether a line is due before they build it. Its pass returns -1 when the line is held back, else the number held since the last pass. The deferral repeat keeps its own stamp, because it repeats a state line.

Examples:

```
[LOG]   [2026-04-26 14:30:00] [lifecycle] boot complete — v0.11.0 — modules: 9 — state: active — dialogs visible: none
[LOG]   [2026-04-26 14:32:01] [queue] deferring 3 action(s): dialog visible: #steward-production
```

To read a stall, use these signs. No heartbeat for more than 15 min means the timer stopped. A `deferring` line with no `resumed` means a dialog holds the queue. A `second hide` WARN marks the moment the stage may have been wedged.

## Mail lines

The mail module and the mail core log under `mail`. `<label>` is the def's action label: `mail dismiss`, `mail trade accept`, `mail trade reject`, `mail trade collect` or `mail invite accept`.

| Level | Text (values in `<>`) | When |
|---|---|---|
| log | `headers: <n> mail(s), <ok\|partial>[ (<why>)]` | the header count changed (the same text at debug when unchanged) |
| log | `mail dismiss <ids>: ActionVerified after <n> send(s); <detail>` | a verified mail def (any def label) |
| log | `collected\|deleted mail <id>: <Kind> (type <n>), sender <senderId>` | each mail after a verified dismiss (module) |
| log | `<label>: not observable, holding the check` | the verify wait |
| warn | `<label>: <status> after <n> send(s) (<reason>)` | a def that did not verify |
| warn | `could not open <n> mail(s) (<reason>), retry in 600 s` | module, status Failed (debug for other non-hold results) |
| warn | `headers: no answer within 30000 ms`, `body <id>: no answer within 30000 ms`, `<label>: server fault[ for send <seq>]`, `headers: answer is not a list` | read or send failures |
| warn | `CanCollectMail threw`, `<label>: building the request threw`, `mail filter threw`, `subscribe: bad filter for <owner>` | host or caller surprises |
| error | `<label>: result\|fault callback threw`, `<label>: onDone threw`, `dismiss of <ids> threw` | broken code paths |
| debug | `held (<why>), next try in 30 s`, `mail <id> (<Kind> type <n>) skipped: <why>, retry in 600 s`, `body <id>: read`, the server result per send | diagnosis |

A hold (mail window open or unreadable) is caught before a def starts and logs only the debug `held` line.

## Output sinks

The logger writes to (in order):

1. **In-client JS console** via `air.Introspector.Console` when present (host-provided debug console). Falls back to `debug()` if available.
2. **Log file** at the path above, when `fileEnabled` is `true`.

Sinks fail safely. If the file write throws, the console write still happens. The kernel never raises a logger failure to module code.

## Conventions

- Use the module ID as the category. Do not reuse another module's category. The production module and the production core (queue readers, planner, demand ledger, complete and on/off actions) log under `production`. The diagnostics dump of the production queues logs under `diag:production`. The mail module and the mail core (headers, bodies, the dismiss, trade and invite defs and their action-log lines) log under `mail`. See Mail lines.
- Reserve `kernel:*` prefixes for internal kernel logging (`scheduler`, `queue`, `lifecycle`).
- Do not put `try/catch` around `Steward.kernel.log`, because the logger swallows its own failures.
- Do not log at INFO level inside hot loops. The scheduler tick writes no INFO line per cycle. Its only INFO line is the rate-limited heartbeat.
- Log a condition that can repeat every tick through `S.kernel.log.limited`. When the caller must decide before it builds the line, use `S.kernel.log.gate` instead. Never use a hand-kept stamp and counter for this.
- Errors caught from game APIs should be logged at ERROR with category context, and then handled. Never re-throw them into the kernel tick.

## What this replaces

autoTSO had two parallel systems: `aDebug` (category-based) and `aConsoleLogger` (rotating file). Steward unifies both behind `Steward.kernel.log` and lets configuration distinguish them. These are the references for the autoTSO patterns that Steward merges:

- `autoTSO/user_auto.js:358` — `aDebug`
- `autoTSO/docs/LOGGING.md` — original logging design
