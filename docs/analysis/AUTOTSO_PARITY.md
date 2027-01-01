# autoTSO ↔ Steward Feature Parity

> Status: refreshed against the current `src/`. Most open gaps
> link to their issue under the master issue #16 (autoTSO parity).
> Source: `autoTSO/user_auto.js` (8174 lines, single file).
>
> Purpose: catalog every autoTSO subsystem, so that we do not ship Steward v1.0
> without knowing that we left out a daily-use feature. This is a
> living document. Update it with each Steward release.

## Dashboard scope (current)

Steward's dashboard has an Overview and tabs for the modules. `TAB_ORDER` in
`src/kernel/92_ui_dashboard.js` is the list of the tabs.

- **Overview** — Steward-only. It shows the master pause, the queue depth and
  the tiles of the modules. autoTSO has no equivalent.
- **Module tabs** — each module names its tab in its `ui` spec. A tab shows
  only if a module uses it. The production module has its tab in a second
  window, the Economy Advisor.
- **Settings** — a separate dialog, not a tab. It holds the settings of the
  kernel and the `misc` sections.
- **Mail** — its own tab. The Mail module (#6) renders its card there. Trade is
  won't do (see aTrade).

## Reading the table

- **Status**:
  - `✓` — implemented in Steward and verified live
  - `~` — partially implemented (foundations there, surface incomplete)
  - `✗` — not yet started. The issue link names where it is tracked
  - `n/a` — autoTSO has it, but we deliberately will not add it (security risk, replaced by host integration, won't do, etc.)
- **Tier**: rough priority for the v0.5–v1.0 roadmap.
  - **must** — daily-use feature most autoTSO users actually run
  - **should** — common, but not blocking
  - **nice** — power-user / rare workflows
  - **drop** — explicitly de-scoped

## Top-level toggles (autoTSO `aSession.isOn.*`)

These are the master on/off switches that autoTSO shows in the menu (`aUI.menu.featureLabel` /
`toggleFeature`).

| autoTSO flag | Subsystem | Steward equivalent | Status | Tier |
|---|---|---|---|---|
| `Adventure` | aAdventure (auto-run an adventure) | `modules/adventures` (templates and scenarios, executor, runs) | ✓ | must |
| `Explorers` | aSpecialists.manageExplorers (treasure searches) | `modules/explorers` | ✓ | must |
| `Quests` | aQuests.manage (auto-complete daily/letter/event quests) | `modules/quests` runs letter and mini quests on the home island; `modules/adventures` claims quests inside adventure runs. Open gaps: see aQuests | ~ | must |
| `Deposits` | aBuildings.deposits.manage (geologists + mine build/upgrade) | `modules/geologists` + `modules/mining`; the removal of depleted deposits (`removeDepleted`) is not confirmed in the client | ~ | must |
| `Buildings` | aBuildings.manage (auto-toggle production) | `modules/production` | ✓ | must |
| `Mail` | aMail.manage (loot mail + pending trades + invites) | `modules/mail` (loot and gift mail, battle report deletion; invites #7) | ~ | must |
| `OpenMysteryBoxs` | aBuffs.openLootables (open inventory mystery boxes) | — (#19) | ✗ | should |
| `FromStarToStore` | aResources.transferFromStarToStore (move buffed resources to warehouse) | — (#20) | ✗ | should |
| `CollectPickups` | aBuildings.collectibles.manage | `modules/collect` | ✓ | must |

## Subsystems

### aQueue — Action Queue
| Surface | autoTSO | Steward | Status |
|---|---|---|---|
| FIFO queue | `aQueue.queue` | `Steward.kernel.queue` | ✓ |
| Per-action delay | yes | yes | ✓ |
| Pause / restart | manual | `Steward.kernel.ui.pause/resume` | ✓ |
| Retry on stuck operation | watchdog | send guard and breaker (`core/specialists/sendguard`, `core/breaker`); adventure retries on map start failure | ✓ |
| Modal-aware gating | no | yes (`runOne` defers when `div[role="dialog"]:visible`) | ✓ Steward improvement |
| Per-module cancel | no | `cancelByModule(id)` | ✓ Steward improvement |
| Module busy contract | no (modules manage themselves) | yes (`isModuleBusy` skips plan) | ✓ Steward improvement |

### aSettings — Settings Store
| autoTSO | Steward | Status |
|---|---|---|
| Single JSON file under `auto/settings.json` | Delegates to host's `settings` global at `'steward.<id>'` | ✓ |
| Deep `extend` merge with defaults | `settings.merged`: top level, and row by row for the maps that a module names | ~ |
| Per-config nickname (`--clientconfig`) | per-profile via host's `settingsFile` | ✓ via host |
| Migration helpers | no shared helper; `modules/mining` and `modules/production` convert their older settings at boot | ~ |

### aDebug + aConsoleLogger — Logging
| autoTSO | Steward | Status |
|---|---|---|
| Category filter (adventure/combat/geologists/explorers) | `Steward.kernel.log.isEnabled(category)` plus per-category map | ✓ |
| File rotation | `applicationDirectory/auto/logs/console.log.{N}` | `<client>/steward/logs/console.log.{N}` | ✓ |
| DEBUG-level gating | implicit (single level) | explicit `Steward.kernel.debug` with `debugEnabled` master | ✓ Steward improvement |
| Console + file dual sink | yes | yes | ✓ |

### aUI — In-game UI
| autoTSO | Steward | Status | Notes |
|---|---|---|---|
| Top-level "Automation" menu | "Steward" menu | ✓ | grouped/flat layout aware |
| Modal-based settings dialogs | uses host `Modal` class | ✓ — per-module dialogs and a Settings dialog | |
| Feature label "Start/Stop X Auto" | per-feature toggle | ~ — toggle exists, label scheme not enforced | |
| Status bar (top of menu) | yes | yes | ✓ |
| Adventure monitor modal | extensive | ~ — run dialog and `~Steward~ > Adventures` menu (`modules/adventures/dialog.js`, `runmenu.js`) | |
| Settings modal (giant tabbed) | ~500 lines | ✓ — Settings dialog and per-module settings (`93_ui_settings.js`) | |
| Excelsior modal (resource finder) | yes | ✗ — not filed; tracked by #16 | nice |
| Trade dialogs (with friends, saved trades) | yes | n/a — trade is won't do (#21) | |
| Lootables / mystery box dialog | yes | ✗ — #19 | |

### aEvents — Event Awareness
| autoTSO | Steward | Status |
|---|---|---|
| Hard-coded treasure values for 6 events | mirrored in `core/events/data.js` | ✓ |
| `getActiveEvent(type)` (substring match against host event names) | `core/events.active()` + `liveEventNames()` | ✓ |
| `isEventWithDepos()` | `core/events/refill.js` `depositEvent()`: the live event whose `depositInfo` (in `core/events/data.js`) names workyard buildings | ✓ |
| `calculateDailyItems` (per-explorer skill-aware items/hour estimate) | `core/specialists.estimateEventItems()`: best task per explorer, summed, shown in the Events tab. Loot-count traits on the event tables are modelled (autoTSO does not); each explorer is counted on the task the dispatch chooser would send | ✓ |
| `calculateDeposits` (Valentine flowers / HW pumpkins for the rest of event) | `core/events/refill.js` `rows()` / `compute()`: one row per placed field. The `eventcalc` module shows each row in the Events tab with its deposit, production per 12 h and production until the shop closes (buffed value in parentheses while a production buff is active), and the refill with the current deposit subtracted | ✓ |

### aBuffs — Buffs System
| autoTSO | Steward | Status |
|---|---|---|
| List buffs / lootables / building buffs | `core/buffs.inventory`, `entry`, `buildingBuffs`, `speedBuffs` | ✓ |
| `getBuffAmount(name)` | `core/buffs.amount`, `stock` | ✓ |
| `getBuffTargets(name, amount)` | `core/buffs.targetsOf` | ✓ |
| `applyBuff(type, grid, amount, responder)` (server packet 61) | `core/buffs.building` (single-building production buffs, verified on `productionBuff`) | ✓ |
| `openLootables` (mystery boxes) | — (#19) | ✗ |
| `getProduceableBuffs`, `getDefinition`, `fullName` | `core/buffs.definedNames`, `effectText`, `buildingBuffCandidates` | ✓ |
| `lootables()` (filter `Loottable_*` buffs) | — (#19) | ✗ |
| `applyOnFriend(buff, amount, friendId)` | — (#22) | ✗ |

**Steward gap**: opening lootables (#19) and friend-island buffs (#22). `core/buffs.js` is the shared code for buffs. To find the modules that use it, search `src/modules/` for `core.buffs`.

### aResources — Resource Management
| autoTSO | Steward | Status |
|---|---|---|
| `getResourcesInfo` (list player resources, filter event-only) | `core.resources.list`, `eventName`, `uncategorized` | ✓ |
| `runProduction(resource, total)` (start production runs) | `core.production.orderIn` orders into the queue of a production type; `modules/production` keeps the queues busy. Open: one-off orders #36, queue cancel #37 | ~ |
| `productionBuildings(resource)` | partial via `core/buildings` predicates and `core.production.queueIdFor` | ~ |
| `getResourceFormStar` (transfer from star menu) | — (#20) | ✗ |
| `transferFromStarToStore` | — (#20) | ✗ |
| `gather.byTrade(friendId)` (inter-player trade gathering) | n/a — trade is won't do (#21) | n/a |
| `Has(name, amount)` | `core.resources.amount` | ✓ |
| `remainingCapacity(name)` | — (#20) | ✗ |

### aSpecialists — Specialists
| autoTSO | Steward | Status |
|---|---|---|
| `getSpecialists(type)` | `core.specialists.byType` | ✓ |
| `manageExplorers` (auto-dispatch) | `modules/explorers` | ✓ |
| `sendGeologists(geos, count, depoIndex, depoName)` | `modules/geologists` over `core.specialists.send` and the send guard (`core/specialists/sendguard`) | ✓ |
| Templates (per-explorer task) | `explorers.overrides` | ✓ |
| Templates UI (dropdown per spec) | explorers and geologists tabs with per-specialist overrides | ✓ |
| Event optimisation (skill-aware items/hour) | `core/specialists.estimateEventItems` | ✓ |
| `pickTask` precedence (per-spec → event → host default → baseline) | yes | ✓ |
| Carrier/Admiral classification | `SpecialistType.{Carrier,Admiral,AdmiralCarrier}` | ✓ Steward improvement |

### aBuildings — Production / Mines / Collectibles
| autoTSO | Steward | Status |
|---|---|---|
| Buildings list / search / by-grid / by-name | `core.buildings.*` | ✓ |
| Production toggle (`SetProductionActiveCommand` / `SendServerAction(107)`) | `core.production.setActive` (action 107, verified on `IsProductionActive`; mining uses it) | ✓ |
| `aBuildings.production.{order, info, inProgress, affordable}` | `orderIn`, `itemsOf` / `itemInfo`, `queuedIn`, `jointShortfalls` (all with a production type) | ✓ |
| `manage()` periodic auto-production | `modules/production`: automatic queues (one order while the queue is idle). A row's buff goes on the highest-level building of a name. It is sent after an automatic-queue order of that row is verified, or when the producer still works on the item of the row. For a row without an item, it is sent while the producer works on anything, and steward orders nothing. The switch "Buff rows set to (none)" in the Settings tab turns this off. It is sent only while the building shows no running buff. Bookbinder auto-complete follows the Bookbinder row and has a switch in the Settings tab. A Bookbinder automatic queue goes beyond autoTSO, which never orders books | ✓ |
| `collectibles.{check, collect, lootables, buildings, manage}` | `modules/collect` (refined: pure-collectible focus, event-aware patterns) | ✓ |
| `deposits.{removeDepleted, manage}` (geo dispatch + mine build/upgrade) | `modules/geologists` + `modules/mining` (build, upgrade, pause, buff); `removeDepleted` is a setting of `modules/geologists`, not confirmed in the client | ~ |
| `production.getBook` (Bookbinder / skill book special handling) | `core.production.bookInfo`; completion (message 141) confirmed live for the Bookbinder and the Mayor's House. A Mayor's House row starts one collection at a time (message 91), not yet confirmed live | ~ |
| Timed production viewer (host `6-timed.js`) | "Steward production" window: Production Manager, Queues and Settings tabs | ✓ |
| Buff application during production | `modules/mining` `tryBuff` + `core/buffs.building` (mines and masons, per deposit type) | ✓ |

Steward does not apply production buffs to continuous (non-queue) production buildings, such as sawmills and farms, except the mines and masons of `modules/mining`. The production module buffs only the producer of a queue that has entries. Adventures' Produce and Retrain steps are not yet on the planner and the demand ledger. Adventures only holds troops while a run is active.

### aMail — Mail Automation
| autoTSO | Steward | Status |
|---|---|---|
| `getHeaders` | `core/mail.js` `refresh`, `headers` (base API only) | ~ |
| `handleHeaders` | `core/mail.js` `kindOf`, `match`; `modules/mail` picks the openable kinds | ✓ |
| `acceptLootMails` | `dismiss` in `core/mail.js`, driven by `modules/mail` (message 1201 awaits first live use) | ~ |
| Pending trade tracking (`aSession.mail.pendingTrades`) | won't do (#21) | n/a |
| Pending invite tracking | base `acceptInvite` in `core/mail.js`; invite automation still open (#7) | ✗ |
| `getMailBody`, `setMonitor`, `manage` periodic check | `requestBody`, `body`, `subscribe`/`news` in `core/mail.js`; the periodic check is `modules/mail` (60 s, home island only) | ✓ |
| Trade-log saved trades modal | won't do (#21) | n/a |

### aTrade — Trade Automation
| autoTSO | Steward | Status |
|---|---|---|
| `send(tradeSpec)` | won't do (#21) | n/a |
| `complete(tradeId)` | won't do (#21) | n/a |
| Trade office (incoming) | won't do (#21) | n/a |
| Outbox check / response (`SendMessagetoServer 1176`) | won't do (#21) | n/a |
| Friends list integration (`aUtils.friends.getRandom`) | won't do (#21) | n/a |
| Saved trades / templates UI | won't do (#21) | n/a |
| Trade-with-friends dialog | won't do (#21) | n/a |

**Won't do**: the trade subsystem (#21) was closed on purpose. No trade module is planned.

### aQuests — Quest Automation
| autoTSO | Steward | Status |
|---|---|---|
| Quest list (`getQuests(regex)`) | `core.quests.list`, `read`, `definition` | ✓ |
| Letter quests (SharpClaw, StrangeIdols, Annoholics, SilkCat, Vigilante) | `modules/quests` (#282, #283), not confirmed in the client. The player does the steps to sell goods, buff a friend or send an explorer. `modules/geologists` does the deposit searches | ~ |
| Letter quests (Miranda, BartTheBarter, SettlersBandits, LostCompass, AThreat) | — (#282, #283) | ✗ |
| Mini quests (LittlePanda, MysteriousCoin, WeddingInvitation, ANewStone, SaveTheDeers, WolfPuppy) | `modules/quests` (#281). Full runs were seen in the client for WeddingInvitation and LittlePanda. A full run of the other four is not confirmed | ~ |
| Other (Daily, DailyGuild, Weekly, Ghost, PathFinder, Starfall) | — (#282, without PathFinder) | ✗ |
| Order-execution engine (buffapplied, resourceproduced, soldgoods, …) | `modules/quests` makes and applies quest items, makes some ordinary buffs, trains units, pays costs and runs a picked template or scenario. `modules/geologists` does the deposit searches. Steward waits for the other step types or leaves them to the player. Adventure quests use `core.quests.itemWant`, click/destroy names | ~ |
| `payQuest` (pays the step costs of a quest) | `core.quests.pay` (resources, Coins and units, never Gems or buff items) | ✓ |
| `completeQuest` action | `core.quests.claim` (verified action; used by adventures and quests) | ✓ |
| `finishAdventureQuests` (auto-claim mid-adventure) | `modules/adventures` (`watcher.js`, and `away.js` for the last quest) claims quests during runs | ✓ |

**Note**: aQuests is the largest subsystem (~2000 lines) and depends on aBuffs, aResources, aTrade, and aMail. Home-island automation is tracked in #281.

### aAdventure — Adventures
| autoTSO | Steward | Status |
|---|---|---|
| Adventure templates (per-step plan) | `modules/adventures` run templates (one JSON file per template, dialog) | ✓ |
| Speed buff selection | per template, starts at the first in stock by name (`core/buffs`) | ✓ |
| Import autoTSO run templates (`auto/templates/*.json` + `auto/settings.json` labels) | — (#23) | ✗ |
| Black Vortex toggle | `startBuffs` of a run template (Black Vortex, Doggy Bag): applied at home before the map start, when in stock. The Doggy Bag was tested in the client (#141). The Black Vortex is not confirmed | ~ |
| Step-by-step execution | `modules/adventures/executor.js`, `steps.js`, `trips.js` | ✓ |
| Camp elimination tracking | waves and kill-all steps, buff kill (see docs/WAVES.md) | ✓ |
| Unit training / retraining | `core.production.order`, `core.army.raise` and `unload`; used by the executor and home loadout | ✓ |
| Lost-army recovery | `modules/adventures/resolve.js`: a zone refresh while a busy general holds a wave gate; at a stuck step one zone refresh, then a home trip. The same refresh by hand cleared busy generals (#180). The effect of the refresh that steward sends is not confirmed in the client | ~ |
| Adventure monitor UI | run dialog and run menu (`dialog.js`, `runmenu.js`) | ✓ |
| `completeQuest` mid-adventure | `core.quests.claim` from the quest watcher (`watcher.js`) | ✓ |
| `auto.start` / repeat counter | menu start with run count and End repetition, executed by the run engine (`run.js`, `state.js`) | ✓ |
| Scenario adventures (produce/apply items, visit, collect pickups, return home) | `modules/adventures` scenario runs, one JSON file per scenario (see docs/SCENARIOS.md) | ✓ |
| Template menu with map counts | `~Steward~ > Adventures` lists templates and scenarios in category folders with star-menu map counts | ✓ |
| Extra template actions | home loadout, send generals, visit with quest claim, wait for departure, speed buff, produce/apply items, waves with kill-all, collect pickups, return home (#10, closed) | ✓ |
| Ventures | — (#4) | ✗ |
| Coop adventures (hosted and invited) | — (#3); sending generals between them (#11) | ✗ |
| Queue different adventures in sequence | `modules/adventures/queues.js` (see docs/QUEUES.md). The change to the next entry was seen in the client (#134) | ✓ |
| Auto-accept adventure invites | — (#7) | ✗ |

**Note**: `aAdventure` is autoTSO's flagship feature (~1700 lines). Steward covers templates and scenarios; the open gaps are listed above.

### aUtils — Utilities
| autoTSO | Steward | Status |
|---|---|---|
| `aUtils.file.{Read, Write, Path, validatePath}` | `S.kernel.files` (read, safe write, list, delete, browse) | ✓ |
| `aUtils.format.num` | not yet | ~ |
| `aUtils.friends.getRandom` | n/a — only trade and friend buffs used it (#21, #22) | n/a |
| `aUtils.game.{restart, sendSpecialistPacket, uID, …}` | partially in `core/packets`, `core/specialists.dispatch` | ~ |
| `aUtils.create.{Select, SettingsImg, …}` (UI builders) | `91_ui_helpers.js` | ✓ |
| `aUtils.responders.{buffOnFriend, openBox, checkOutbox, checkInbox, sendOfficeTrades}` | — (#22, #19, #6; trade responders won't do, #21) | ✗ |

### Auto-update / Distribution
| autoTSO | Steward | Status |
|---|---|---|
| In-game "check for update" via GitHub Releases API | `modules/updater` (`check.js`, `releases.js`) | ✓ |
| Background auto-check on boot | `modules/updater` | ✓ |
| Backup before applying update | `modules/updater/backups.js` | ✓ |
| Restore from backup | `modules/updater/backups.js` | ✓ |
| Changelog modal | `modules/updater/ui.js` | ✓ |
| **Plus security caveats**: autoTSO's update is base64-encoded URL with no signature verification | n/a — Steward verifies downloads (`19_sha256.js`) | n/a |

**Steward decision**: auto-update ships as `modules/updater`. The automatic install is opt-in.

### Native process execution / restart
| autoTSO | Steward | Status |
|---|---|---|
| `aUtils.game.restart()` (spawn `tso-portable.exe`, exit) | — | n/a — security risk, see non-goals |
| RAM-based auto-restart (`Auto.RestartRAM`) | — | n/a — see non-goals |

## Notable improvements Steward already has over autoTSO

| Improvement | Where |
|---|---|
| Modal-aware queue (collect does not close user windows) | `60_queue.js:visibleDialogs` |
| Module busy contract (no planning while the previous cycle drains) | `50_scheduler.js` |
| Per-module queue cancellation | `60_queue.js:cancelByModule` |
| Master pause toggle persisted across restart | `90_ui_shell.js` |
| DEBUG-level logging gating (off by default) | `20_logger.js` |
| Carrier/Admiral classification (autoTSO collapses to "general") | `core/specialists.classify` |
| Auto-derived event collectible patterns (no per-event maintenance) | `core/pickups.js:patterns` |
| Diagnostics module (read-only inspector for debugging) | `modules/diagnostics/*` |
| Single-bundle delivery with deterministic load order | `scripts/build.js` |
| AIR-32 ESLint enforcement at lint-staged + CI | `.eslintrc.json` |
| GPLv3 + open source (autoTSO is "private project — All rights reserved") | `LICENSE` |

## Tier-grouped roadmap implication (historical, written at v0.5.1; the open gaps are in the tables above)

If we want Steward at "daily-use parity" with autoTSO, this is the rough sequence:

**v0.5 — daily-use foundations**
- `core/buffs.js` (consumed by everything below)
- `core/resources.js` (production helpers, transfer-from-star)
- `modules/auto_buildings` (production toggle — small, no SelectBuilding)
- `modules/auto_mystery_boxes` (uses buffs.openLootables)
- `modules/auto_transfer_to_store`

**v0.6 — geologists + mail**
- `modules/templates_geologists` (depends on `core/buffs` for mine buffs)
- `modules/auto_mail` (loot mail + invite acceptance)
- `core/army.js` (preparation for adventures)

**v0.7 — quests**
- `modules/auto_quests` (letter, mini, daily/weekly)

**v0.8 — adventures**
- `modules/auto_adventures` (the big one)
- Adventure templates UI

**v0.9 — trade / friends / Excelsior / Pathfinder integration**

**v1.0 — UI overhaul, polish, auto-update mechanism**

## Explicit non-goals

- **Trade** — closed on purpose (#21).
- **Native process restart** — security risk. Users can restart their client themselves.
- **Pathfinder integration** — autoTSO requires a separate userscript. The integration is deferred.
- **Per-feature start/stop labels** — Steward's pause toggle covers the common case.
