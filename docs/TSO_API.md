# TSO Client API

The host TSO client exposes a number of globals to userscripts. This document is a working reference for the surface that steward depends on. It is _descriptive_. The client is the source of truth, and these names may shift between client builds.

## Globals

| Global       | Source                                | What it is                                          |
|--------------|---------------------------------------|-----------------------------------------------------|
| `air`        | Adobe AIR runtime                     | File system, events, native windows.                |
| `game`       | TSO client                            | Main game controller (`gi`, `quests`, `auto`, …).  |
| `swmmo`      | TSO client                            | ActionScript bridge / app entrypoint.               |
| `loca`       | TSO client                            | Localization.                                       |
| `assets`     | TSO client                            | Bitmap / icon registry.                             |
| `globalFlash`| TSO client                            | Bridge to Flash UI (`gui.mMailWindow`, `gui.mQuestBook`). |
| `$`          | jQuery (loaded by client)             | Used for DOM and iteration helpers.                |
| `debug`      | TSO client                            | Original logging hook used by tso_client itself.    |

Steward modules **must not rely on globals introduced by other userscripts** (for example autoTSO's `aSettings`). Use only the host client globals listed above.

## Adobe AIR — file system

```js
air.File.applicationDirectory                       // client install dir (writes need the round trip below)
air.File.applicationStorageDirectory                // per-user app storage (AppData), writable
air.File.documentsDirectory                         // user docs
air.File.userDirectory
```

Steward keeps its files under `<client install>/steward/` (for example `steward/logs/console.log`). Every path goes through `Steward.kernel.files`, which tries these locations in order:

1. `applicationDirectory`, reached by the round trip: `air.File.applicationDirectory.resolvePath(rel).nativePath`, then `new air.File(thatPath)`.
2. `applicationStorageDirectory`, when the install folder refuses the directory.
3. `documentsDirectory`, as the last resort.

`Steward.kernel.files.writableDir(rel)` returns `{ dir, where }`, or `null` when none works. `where` is a `Steward.FileLocation` value (`Steward.FileLocation.Application`, `.Storage` or `.Documents`). `stewardDir(sub)` is the same under `steward/`. `stewardPath(sub)` returns that path as text, `steward/<sub>`, for display and for building names. It does not touch the file system. Modules do not build `air.File` or `air.FileStream` objects themselves. They use the file API:

| Call | Purpose |
|------|---------|
| `readText(path)` | `{ ok, text }`, or `{ ok: false, error, message }` with an `S.FileError` code. Strips a leading UTF-8 byte order mark. |
| `writeText(path, text)` | Writes `<path>.tmp`, then moves it over the target, so a failed write leaves the old file in place. |
| `list(dir, suffix)` | Files in `dir` whose name ends with `suffix`, sorted by name. `x.json.tmp` never matches `.json`. |
| `remove(path)` | Deletes a file; `true` when it was removed. |
| `info(path)` | `exists`, `isDirectory`, `size`, `modified`, `name`, `parent`, `nativePath`. |
| `browse(opts, onPick)` | Native open dialog with `air.FileFilter`; `air.FileListEvent.SELECT_MULTIPLE` when `multiple` is set. `opts.filters` is a list of `{ label, pattern }` (default: one "All files" filter); battle files pass `Steward.core.battles.BROWSE_FILTERS`. `onPick(paths)` runs on selection, nothing on cancel. |

`air.File.createDirectory()` does not create parents, so the file API walks the path and creates each missing folder in turn.

### Reading and writing

```js
var dir = Steward.kernel.files.stewardDir('adventures/templates');   // { dir, where } or null
if (dir) {
    var path = dir.dir.resolvePath('t1.json').nativePath;
    Steward.kernel.files.writeText(path, JSON.stringify(data, null, 2));
    var back = Steward.kernel.files.readText(path);
    if (back.ok) data = JSON.parse(back.text);
}
```

### Important: writability

A File obtained from `applicationDirectory.resolvePath(...)` is marked as read-only application content. An attempt to write to it, or to create a directory through it, throws `SecurityError: fileWriteResource`. Constructing a new `air.File` from its `nativePath` clears the mark. `Steward.kernel.files.appFile` does that round trip, the same one autoTSO uses (see [LOGGING.md](LOGGING.md#why-not-alongside-autotso)). The fallbacks above cover a client that refuses the round trip anyway.

## `game`

The main game controller. It is large, and only the parts that steward uses are listed here.

### Identity / current state

```js
game.gi                                  // game interface
game.gi.mCurrentPlayer                   // player object for the currently viewed zone
game.gi.mCurrentPlayerZone               // zone object for the currently viewed zone
game.gi.mHomePlayer                      // home player
game.gi.mCurrentViewedZoneID             // zone ID
game.gi.mConnectionLost                  // true while the client has lost the server connection
game.gi.isOnHomzone()                    // true on home island
game.zone                                // shorthand for current zone
game.player                              // shorthand for current player
```

Steward's home rule is `S.kernel.home`. It combines `isOnHomzone()`, a current player id equal to the home player id, and a viewed zone id equal to the home zone id. Every home reader calls it. Nothing else compares these members.

### Navigation

```js
game.gi.visitZone(zoneId);
game.zone.ScrollToGrid(grid);
game.gi.SelectBuilding(building);
```

### Server actions

```js
game.gi.SendServerAction(actionId, p1, p2, p3, data);
game.gi.mClientMessages.SendMessagetoServer(messageId, zoneId, payload, responder);
```

This table lists host calls behind the core write actions. `Steward.core.packets` or the owning core wraps each of them, so modules do not call them:

| Call | Used by |
|------|---------|
| `SendMessagetoServer(1031, dRaiseArmyVO)` with `armyHolderSpecialistVO` and one `dResourceVO` per unit | `army.raise` (the general must stand on a map grid. At the star, `GetGarrison()` is null and the server refuses the raise) |
| `cMilitaryUtil.SendRaiseArmyToServer(game.gi, spec, null)` | `army.unload` |
| `SendMessagetoServer(91, dTimedProductionVO)`, one per stack shape, with `type` the queue id and `buildingGrid` the producing building; see Timed production. A Mayor's House collection uses this message with `amount` 1 and `stacks` 1 (a start by steward is not yet confirmed) | `production.order`, `production.orderIn` |
| `SendMessagetoServer(141, type)`, `data` = the production type. Finishes a queue whose head entry waits for completion (the Bookbinder and the Mayor's House). Verified by the entry leaving the queue or the item stock rising. Confirmed live for the Bookbinder (2026-12-25) and the Mayor's House (type 4, 2027-01-01) | `production.complete` |
| `SendServerAction(107, 1 or 0, grid, 0, null)`. Sets an absolute state (1 resume, 0 pause), so a retry is safe. Verified by `IsProductionActive()` on the building | `production.setActive` |
| `quest.SetQuestMode(1)`, then `SendMessagetoServer(100, dServerAction, responder)`. Here `type = 1`, `data` is a fresh `dUniqueID` built from the parts of `quest.GetUniqueId()` (see Unique ids below) and `responder = game.createResponder(onResult, onFault)` (`ServerState::ResponderSimple`). The claim is verified by the server's result callback for the current send, or by the quest leaving the zone's pool (a claimed quest stays in the pool for a while). A fault, a stale callback or `isFinished` turning false is never a success | `quests.claim` |
| `quest.SetQuestMode(3)`, then `SendMessagetoServer(100, dServerAction, responder)`. Here `type = 0` (`SERVER_STACK_QUEST_BUTTON_OK`) and `data` is a fresh `dUniqueID` built from the parts of `quest.GetUniqueId()` (see Unique ids below). This is what the client's `QuestOkButtonPressedFromGui` sends when the player opens a quest in mode 2 ("New Quest", unread). The read is verified by the server's result callback for the current send, or by new quests entering the zone's pool. Mode 3 alone is never proof | `quests.read` |
| `quest.SetQuestMode(10)`, then `SendMessagetoServer(100, ...)` with `type = 5` (`SERVER_STACK_PAY_FOR_QUEST_FINISH`). This is what the client's own "Pay" button sends. One message pays every open pay step. The payment is never retried. It is verified by the quest reading finished outside mode 10, or by all paid steps reading closed. Seen in the client | `quests.pay` |
| `SendServerAction(61, 0, 8825, 0, <entry uid>)` with a `QuestStart_` item. This starts the quest. The send is never retried. It is verified by the stock of the item going down. Seen in the client | `buffs.questStart` |
| `SendServerAction(61, 0, <building grid>, 0, <entry uid>)` with an item of buff type 2 (acts at once). The send is never retried. It is verified by the stock of the item going down. Seen in the client | `effectbuffs.apply` |
| `SendServerAction(61, 0, <deposit grid>, <units>, <entry uid>)` with a `FillDeposit` entry of the star menu. This puts the units on the deposit. The send is never retried. It is verified by the amount of the deposit going up or the stock going down. Seen live on 2026-12-23 with Meat | `deposits.refill.apply` |
| `AdventureManager.removeAdventure(zoneId)` | `adventures.close` |
| `game.getResources().GetResourceAmount(name)` and `.GetFree()` | `resources.amount`, `resources.freePopulation` |
| `game.getResources().GetPlayerResources_vector('')`, entries with `name_string` and `amount` (not yet confirmed in steward logs beyond the April 2026 storehouse dump) | `resources.list`, `events.heldResources` |
| `game.def('ServerState::gEconomics').GetResourcesDefaultDefinition(name).requiredEventName_string`, non-empty for an event resource (not yet confirmed in steward logs beyond the April 2026 storehouse dump) | `resources.eventName`, `events.heldResources` |
| `unitBase.GetCosts_vector()` | `production.costs` |
| `SendServerAction(95, code, grid, 0, dStartSpecialistTaskVO)` after `mCurrentCursor.mCurrentSpecialist = general`; codes 4 move, 5 attack, 7 travel to zone, 12 to star menu (not yet confirmed in steward logs); code 6 is not an order. The client sets it while a general recovers after a lost battle (seen in steward logs), and steward only reads it | `specialists.orders.move`, `.attack`, `.star` (via `sendTask`) |
| `game.zone.mStreetDataMap.mLandingFields_vector[i].GetGrid()`; `lf.mId` is the landing zone id of the field; steward keeps the fields whose `mId` equals `game.gi.FindPlayerFromId(game.gi.mCurrentPlayer.GetPlayerId()).mLandingZoneID` (read from client.swf, the client's star placement rule; not yet confirmed in steward logs); when that id cannot be read, steward lists all fields and warns once | `zone.landingGrids` (returns an array of grid numbers of the player's own landing zone only, empty when unreadable or while the zone view is not ok) |
| `game.zone.mMapWidth` (cells per row of the zone grid, so grid = row * width + column; the garrison overlap geometry derives rows and columns from it); `general.GetGarrison().GetGOContainer().mBlocking_vector` (the cells a garrison blocks, each with `x`, `y` and type; read for the log only; null for a general at the star). Not yet confirmed in steward logs | `zone.mapWidth`, `zone.latticeOf`, `zone.garrisonsOverlap` (reach `zone.GARRISON_REACH`), `army.garrisonBlocking` |
| `ServiceManager.getInstance().specialist.sendToZone(general, zoneId)`, home to an adventure and back home from one (the client's battle window uses the same call for Return home) | `specialists.orders.sendToZone` |
| `game.player.GetHomeZoneId()`, else `game.gi.mCurrentPlayer.GetHomeZoneId()` | `S.kernel.home.homeZoneId` (returns a number or null; `zone.homeId` delegates to it) |
| `game.gi.mCurrentPlayer.GetPlayerId()` (not yet confirmed in steward logs; if missing, every home-only module holds as 'home check unreadable') | `S.kernel.home` current player id (home check) |
| `game.gi.mHomePlayer.GetPlayerId()` (not yet confirmed in steward logs; if missing, the mining hold file has no partition and nothing is sent) | `S.kernel.home.homePlayerId` (home check, mining hold file partition) |
| `game.gi.mConnectionLost` | `zone.connectionLost` (returns `true` only for a real `true`; a missing or unreadable field reads as connected) |
| `mMouseCursor.CheckIfGarrisonIsPlacableInGame(grid, true)` in cursor edit mode 86; `mPathFinder.CalculatePath` | `orders.placeCode` (the raw code), `orders.isPlaceable` (code 0 is placeable), `orders.hasPath` (prechecks), `orders.placeCodeName` and `orders.placeCodeText` (decoded name for logs). Codes: 0 OK, 1 BUILDING_PLACED_BUILDING_IS_ALREADY_THERE (also the client's answer for any error it does not name), 2 BUILDING_PLACED_BLOCKED_BY_BLOCKING, 4 SECTOR_DOES_NOT_BELONG_TO_PLAYER, 5 MINE_PLACED_NO_DEPOSIT_HERE, 6 MINE_PLACED_OVER_BUILDING_BUT_IT_IS_NOT_A_DEPLETED_DEPOSIT, 7 GARISSON_SECTOR_IS_OWNED_BY_BANDITS, 16 PLACE_IS_COVERED_WITH_FOG (returned before the other checks), 31 BUILDING_PLACED_PLACE_IS_COVERED_WITH_FOG, 34 PLACE_IS_NOT_REACHABLE_BY_PATH_FINDING, 36 BUILDING_PLACED_TRY_TO_PLACE_NORMAL_BUILDING_OVER_DEPOSIT, 47 BUILDING_PLACED_BUILDING_IS_IN_LIST_SNH (names and values read from client.swf CURSOR_VALID; 7 confirmed in steward logs, the others not yet). On an adventure a general with no garrison (at the star) is placeable only on a free landing field of the player's own landing zone; a general with a garrison goes through the normal rules. |
| `general.GetTask().GetOriginalType()` (4, 5, 6 recovering, 7, 12), `.GetNewGarrisonGridIdx()` | `orders.rawTaskType`, `.taskKind`, `.newGrid` (verification) |
| `general.GetTask().GetRemainingTime()`: only TravelToZone (7) counts down; Move (4) and Attack (5) return a negative number that starts near -999 and grows more negative from the order, reset by the game's Update (unit assumed to be ms, not yet confirmed in steward logs) | `specialists.orders.remaining` (returns a number >= 0 or null, so only a countdown reads as a time), `specialists.orders.rawRemainingTime` (the value as returned; logged only, nothing decides on its sign) |
| `general.GetGeneralState()` (codes not mapped yet; read for the log of a busy wait, to see whether a game Update changes the state of a general still shown busy after his battle) | `specialists.orders.rawGeneralState` (the value as returned, or null; logged only) |
| `SendMessagetoServer(1175, zone, value, responder)` to the home zone: the inbox headers request (a read; the answer comes through the responder, or passively from `mMailService.operations['GetHeaders'].lastResult`, read without sending anything). Confirmed in steward logs. The client also handles each answer in its own mail window (`cMailWindow.setMailHeaderResponse`). That handler reads the panel of the window without a check. The client builds the panel only when the window first opens, and an answer before that froze the client (seen live). Because of this, steward calls `gui.mMailWindow.ensureViewIsAvailable()` before each request. The call builds the panel hidden, or does nothing if the panel exists. Steward sends the request when `mMailWindow.mailTypeHeader` is set | `mail.refresh` |
| `SendMessagetoServer(1177, ...)` with the mail id: one mail body. Not yet confirmed in steward logs | `mail.requestBody` |
| `SendMessagetoServer(1201, ...)` with `dDismissMailsRequestVO` (ids in an `mx.collections::ArrayCollection`, `claim = !toStar`, which by default follows the host route setting, so the storehouse unless `mailRouteStorage === false`). Verified by a header snapshot requested after the send that lacks the id. Raw type 0 reads as `MailKindPlayer` (seen live as a guild member's mail), and dismiss refuses it. Not yet confirmed in steward logs | `mail.dismiss` |
| `SendMessagetoServer(1050, ...)` accept and `1053` reject a trade mail, sent to the player's zone, verified by the current send's answer. Not yet confirmed in steward logs | `mail.trade` |
| `SendMessagetoServer(1054, ...)` collects the player's own trade. Not yet confirmed in steward logs | `mail.completeTrade` |
| `SendMessagetoServer(93, ...)` accepts an invite, sent to the invite's zone, only after its body was read. Not yet confirmed in steward logs | `mail.acceptInvite` |
| `MailUtils.CanCollectMail(raw)`: true when a mail may be collected; a missing or throwing check refuses the action. `gui.mMailWindow` is a `GUI.GAME::cMailWindow` (sealed, no `visible` or `stage`); its `IsVisible()` (declared by `GUI::cGuiBaseElement`) is confirmed live as true while the window is open and false once closed, and is read first. `IsOpen()`, then `isOpen`, then `visible` with `stage` remain fallbacks. A window that cannot be read, or whose `IsVisible()` throws, holds every write. The diagnostics "Dump mail" probe records the window's class and declared members through `window.runtime.flash.utils.describeType`, because for-in over a sealed AS3 instance lists nothing. Message 1184 is never sent | `mail.dismiss`, `mail.collectCheckAvailable` (probe), `mail.windowOpen` |
| `window.runtime.flash.utils.getQualifiedClassName(obj)` and `.describeType(obj)` (XML text with accessor, variable, constant and method nodes), read-only; `kernel.reflect` reads them for class names and declared members (diagnostics, the specialists class-name lookup, the uid probe) | `kernel.reflect` |
| `new air.Sound(new air.URLRequest('images/drop.mp3')).play()`; if `air.Sound` is missing or throws, `game.def('Sound::cSoundManager').getInstance().playEffect('QuestComplete')` (a missing file reports through `IOErrorEvent.IO_ERROR`, not a throw; not yet confirmed in steward logs) | `sound.alert` |

### Class lookup

```js
game.def(className)                                  // resolve an ActionScript class
game.def('Communication.VO::dIntegerVO', true)       // create a new instance
swmmo.getDefinitionByName(className)
```

### Utilities

```js
game.chatMessage(text, channel);
game.showAlert(text);
game.getTracker(name, callback);                     // observe a property
game.quests.getQuest(name);
game.quests.GetQuestPool().GetQuest_vector();
game.gi.mClientMessages.GetClientTime();             // can be missing, check before the call
swmmo.application.mGameInterface.GetClientTime();
```

## Zones and buildings

```js
var zone = game.gi.mCurrentPlayerZone;
zone.mStreetDataMap.GetBuildings_vector();                   // all buildings on this zone
zone.mStreetDataMap.getBuildingsByName_vector('ProvisionHouse');
zone.mStreetDataMap.getBuildingByName('FlyingHouse');
zone.GetBuildingFromGridPosition(grid);
zone.UpgradeBuildingOnGridPosition(grid);   // steward reads a return of false as "returned without sending"
// (not sent). Any other return, including undefined from a host that returns
// nothing, counts as sent. The return type has not been seen live.
zone.SendDestructBuildingCommand(building, source);

// Specialists
zone.GetSpecialists_vector();

// Deposits
// mDepositContainer is a NotifyingIndexedContainer in the AIR client. It does not
// index or enumerate, so do not walk it. Read deposits per type instead.
zone.mStreetDataMap.getDeposits_vectorByType('IronOre');
// The AIR bridge can throw a transient "[undefined] is not a function" from this
// call. Wrap it and retry once before treating the count as unknown.
// Specialist entries are real cSpecialist objects, but in observed logs several
// members can read undefined on the JS side at once. Only GetType has been seen
// still working, and nothing ties these episodes to a list read. Treat a missing
// member as unknown, not absent. The episodes recurred about every 120 s in the
// logs; the cause (host garbage collection) is not established.
// A member can read as a function and then as undefined on the next read, so a
// typeof guard does not make the call safe; it can still throw "is not a function".
// Read the member once into a local, as Steward.kernel.hostRead.call(o, 'Member') does.
```

### Unique ids

A `dUniqueID` read from the host (`GetUniqueId()` of a star-menu entry or a quest,
`GetUniqueID()` of a specialist) is never forwarded into a packet. The read value
can be junk, such as the string `'object'`, and a junk id reaching the server drops
the connection. A second read and call of the same `GetUniqueId` has returned the real id.
Steward reads `uniqueID1` and `uniqueID2` once, as integers, and sends
`game.def('Communication.VO::dUniqueID').Create(id1, id2)`, as the client's own
scripts build one (`Steward.core.packets.uidOk` and `freshUid`).

### Building accessors

```js
b.GetBuildingName_string();
b.GetGrid();
b.GetUpgradeLevel();
b.GetGOContainer();           // .mIsAttackable, .mIsLeaderCamp, .ui ('enemy'|'friend'|'workyard'|...)
b.getPlayerID();              // -1 = neutral/enemy, 0 = home
b.GetArmy();                  // null or army; .HasUnits()
b.mIsSelectable;              // true while the object can still be clicked
b.IsUpgradeAllowed(true);
b.IsUpgradeInProgress();
b.IsUpgradeInitiated();       // optional, not seen live
b.IsWaitForCommand();         // optional, not seen live
b.productionQueue;            // .mTimedProductions_vector, .mProductionType
```

### Build queue and licences

```js
p = game.gi.mCurrentPlayer;
p.mBuildQueue.GetTotalAvailableSlots();
p.mBuildQueue.GetQueue_vector();     // .length = used slots
p.GetMaxBuildingCount();
p.mCurrentBuildingsCountAll;
game.def('global').buildingGroup.GetSpriteLibContainer(name).mConstructionDuration;
```

Steward reads the first four only through `Steward.core.construction.capacity()`.
The last line is the construction duration of a building type. Steward reads it only
through `Steward.core.construction.buildDuration(name)` (not yet confirmed in steward
logs, and the unit is unverified).

### Quest accessors

```js
q.IsQuestActive();
q.IsActive();                 // the client's gate for the read: a quest not active is never read
q.mQuestMode;                 // 0 failed, 1 claim pending, 2 waits for "New Quest" (unread),
                              // 3 running, 4-12 reward and housekeeping (10 payment sent,
                              // 11 deactivated, 12 collected)
q.GetQuestDefinition().questTriggers_vector[k];   // .triggerIdx, .type, .condition, .name_string
// type 1 with condition 9 = click on a named map object
q.mQuestTriggersFinished_vector[triggerIdx].status; // 0 = open
```

When the preselected quest is in mode 2, `cQuestBook.Show()` sends the read for it (through
`DisplayQuest` and `QuestOkButtonPressedFromGui`). `Hide()` sends nothing.

### Tribute buildings

Christmas Tree (`GiftChristmasTree`), Balloon Market (`BalloonMarket_mini`), Flying House
(`FlyingHouse`), Ghost Ship (`GiftGhostShip`) and Smokehouse Mini (`SmokeHouse_Mini`) hand out
a tribute on the home island.
To collect the tribute, select the placed building with `game.gi.SelectBuilding(building)`.
This is the same click as a pickup. The cooldown is a pool quest named `BuiBonus_<key>_Timer_Loop`
or `BuiBonus_<key>_Timer`. `<key>` is the building name, except that it is `GhostLantern` for
the Ghost Ship and `Smokehouse_Mini` (small `h`) for the Smokehouse Mini.
A placed building with neither quest has a tribute waiting, and the timer quest
appears after the server answers the click. Quest dumps show the `_Timer_Loop` name for all five
buildings. The `_Timer` name comes from the autoTSO rule and is not yet confirmed. The pool also
holds start and first-reward quests, for example `BuiBonus_Smokehouse_MiniStart` and
`BuiBonus_Smokehouse_Mini_FirstReward`. These are not timers. The diagnostics "Dump tributes" probe logs the real pool
entries (category `diag:tribute`). `game.quests.getQuest(name)` is the lookup, and it is read
through `Steward.core.quests.named()`. Steward reads `Steward.core.tributes.list()` and takes a
tribute with `tributes.click`.

### Specialist accessors

```js
s.getName(false);
s.GetType();                  // 0 general/carrier, 1 explorer, 2 geologist
s.GetTask();                  // .GetSubType(), .GetType()
s.getPlayerID();
```

## Localization (`loca`)

```js
loca.GetText(category, key);
```

Common categories:

| Category | Meaning              |
|----------|----------------------|
| `LAB`    | Labels / UI text     |
| `BUI`    | Building names       |
| `RES`    | Resource names       |
| `MEL`    | Mail messages        |
| `ALT`    | Alerts               |
| `QUL`    | Quest titles         |
| `ADN`    | Adventure names      |
| `SHG`    | Shop / guild text    |
| `ACL`    | Action labels        |
| `SHI`    | Shop items           |
| `QTG`    | Quest tags           |
| `HIL`    | Help / info labels   |

`Steward.core.locale` wraps these and adds shorthands (`.bui()`, `.res()`, `.lab()`, `.adn()`, `.qul()`).

## UI helpers (provided by host client)

```js
createModalWindow(id, title, removeOnHide);
$('#myModal').modal({ backdrop: 'static' });
$('#myModal').modal('hide');

new Modal(id, title, removeOnHide);
modal.create(); modal.show(); modal.hide();
modal.Body(); modal.Title(); modal.Footer(); modal.Data();

prompt(text, default);   // string, or null on cancel; blocks the JS thread while open
confirm(text);           // boolean; blocks the JS thread while open

createTableRow([[4, 'Col1'], [4, 'Col2'], [4, 'Col3']], false);
createSwitch('id', true, function () { /* on change */ });

getImageTag('Coin', '24px');
assets.GetResourceIcon('Coin');
```

The host answers synchronously, with no load event. It returns a grey `<span>` placeholder when the bitmap is not decoded yet and a Base64 `<img>` otherwise. Steward caches only the `<img>` and redraws a table view once, a second later, when it got a placeholder.

### Modal show and hide: the stage swap

The host keeps the game and the HTML layer on one stage and swaps them with
`stage.swapChildrenAt(0, 1)`. The swap is bound to `show.bs.modal` and `hide.bs.modal` on every
`Modal.create()` (`0-common.js:604-607`). The HTML layer is on top only while the number of those
events is odd. The rules that follow from this:

- Bootstrap 3.4.1 fires `hide.bs.modal` (and `show.bs.modal`) before it checks `isShown`. A hide
  on a modal that is already hiding therefore swaps again, and the count goes even.
- A `fade` dialog stays `:visible` for about 300 ms after it hides. Host `Modal.show()` runs
  `.modal('hide')` on every other `div[role='dialog']:visible`, a fading one included. So a
  dialog that was just closed is hidden a second time.
- An even count leaves the HTML layer behind the game. It survives a script reload, so a client
  restart is needed to clear it. While it lasts, the queue's modal guard sees a dialog that is not
  on screen and defers every action.

Steward rule: open a steward dialog with `S.kernel.ui.showModal(modal)`. Close it with
`S.kernel.ui.hideModal(modal)`. Never call `modal.hide()` before you show another window.
`hideModal` hides only a modal the Bootstrap instance reports as shown. `showModal` first takes
any other dialog that is still fading out off the screen, so the host's show does not hide it a
second time. A window that
replaces the dashboard calls `S.kernel.ui.releaseDashboard()` first. This call drops the
dashboard state without a hide, because the host's show hides the dashboard with its own single
event.

Known host hazard, not preventable from steward: clicking the header X or a `.btnClose` twice
during a fade. The host binds the swap before steward code runs, so a second host hide still
swaps the stage. Host menus that open a window also hide every visible dialog first, so opening
one within the fade after a steward Close has the same effect.

## Star menu and adventures

The star menu stock is `game.gi.mCurrentPlayer.getAvailableBuffs_vector()`. Each entry has `GetType()`, `GetResourceName_string()` and `amount`. Adventure maps have type `Adventure` and the adventure name as resource.

The player's open adventures come from the AdventureManager:

```js
var mgr = game.def('com.bluebyte.tso.adventure.logic::AdventureManager').getInstance();
var advs = mgr.getAdventures();   // AS3 vector; adv.adventureName
mgr.isMyAdventure(adv);           // true for the player's own
```

Steward code reads it through `Steward.core.adventures.manager()`, which returns the instance or null and stays silent.

## Time

```js
swmmo.application.mGameInterface.GetClientTime();   // game time base, not epoch
new window.runtime.Date(timestamp);                 // game's Date constructor
```

`GetClientTime()` is the same time base as a buff appliance's `GetStartTime()` and
`mBuildingCreationTime`. It is not epoch milliseconds, so only differences between two
values from this base are meaningful.

## Building production buffs

Read from the client bytecode of one client build. Re-check after a client update.

```js
b.GetResourceOutputFactor();   // pumpkins etc. delivered per cycle, buffs included
b.GetExactOutputFactor();      // upgrade-level base only (Number), no buffs
b.mBuffs_vector;               // BuffAppliance list of the building
b.productionBuff;              // single appliance, used by host scripts
```

- `GetResourceOutputFactor()` is `ceil(base + base*(timed/100 - 1) + base*(zone - 1))`.
  `base` is the upgrade bonus percent / 100 truncated to an integer. `timed` multiplies
  `percent/100 * buffMultiplier` over every timed or zone appliance. `zone` sums the zone
  buffs. Delivery multiplies the definition's `amountRemoved` by this factor. An output buff
  does not change the deposit consumption.
- `buffMultiplier` is a game-wide server effect that scales productivity buffs on
  workyards. It can start or end independently of a buff, so never hard-code it. Read
  the factor from the host.
- Appliance members: `GetBuffDefinition()` (`getProductivityOutputPercent()`,
  `getDuration(mode)`), `GetStartTime()`, `GetApplicanceMode()` (host spelling).
- Remaining time, as the in-game label computes it:
  `getDuration(GetApplicanceMode()) - (GetClientTime() - GetStartTime())`, milliseconds.

### Applying a building buff

Checked live on 2026-11-09 with the steward "Dump mine buffs" diagnostic
(`minebuffs-<zone>-<epoch>.json`) unless a line says otherwise.

- Offered buffs are definitions with `GetBuffType() === 0`, the single-building production
  buffs. Confirmed live. Types 8 (zone) and 4 (skin) also appear as candidates and are not
  offered, and so does type 9 (the permanent default skin). Type 1 (military) is excluded by
  the same rule and was not seen live.
- Targets come from `GetTargetDescription_string()`: a comma list of building names, or the
  token `Workyard` (workyards in general, industrial mines included; see the next item for the exceptions). Confirmed live: `Workyard` reaches all nine
  deposit types, and named targets match by name. `GetTargetGroup_string()` is empty for these
  buffs. When it is not empty, `BuffSystem.cBuffDefinition` `targetGroups.groupContains`
  decides. Target groups: not seen live.
- For the token `Workyard`, the client method `cBuff.IsApplyable` needs three conditions:
  `isWorkyard()`, `IsBuffable()` and not `IsProductionLevelTooLow()`. Read from the client code,
  not yet confirmed live. `IsBuffable()` returns the `buffable` attribute of the building
  definition (default true). `IsProductionLevelTooLow()` compares the upgrade level with
  `minProductionLevel`. A buff that names the building does not use this rule.
  `S.core.buildings.takesWorkyardBuff` applies the last two conditions. It also rules out
  `StarfallStarExtractor` (the S.C.R.A.P.P.E.R.), because the game refused general buffs on it.
- Eligibility of a building: `GetResourceCreation().GetProductionState()` is 0 when it is
  working. Confirmed live: all working mines and masons read 0. Paused (5) and the other
  values come from an older client and were not seen live.
- Queue buildings (`productionQueue`) answer `GetResourceCreation()` with null. Seen live on
  every queue building in the production dump except the StarfallAirship (state 0). For them
  steward reads "producing" from the type queue: the head entry is unfinished and the queue's
  `productionBuilding.GetGrid()` equals the building's grid.
- Upgrading, under construction and being destroyed are read from `IsUpgradeInProgress()`,
  `IsInConstructionMode()` and `IsInDestruction()`. All three are present live on every
  building, and all read false. A value of true was not seen. An absent method is skipped. A
  throwing one blocks the building.
- Before an upgrade, steward also treats `IsUpgradeInitiated()` and `IsWaitForCommand()`
  reading true as busy (`S.core.buildings.upgradeBusy`). Both are optional. An absent method
  is skipped, and a throwing one makes steward wait rather than send. Neither is a buff
  blocker. Their values have not been seen live.
- Depleted-deposit removal (`removeDepleted`) reads `IsInDestruction()` before sending the
  destruct command. A true value is reported as `S.RemoveResult.Destroying`, and a throwing
  read as `Unreadable`. In either case, nothing is sent.
- Before the send, the building must read the asked grid and the exact name of a managed
  shell. Steward checks both after the lookup and again directly before the send. If a check
  fails, steward sends nothing.
- A depleted deposit is a separate building named `MineDepletedDeposit<Type>`. The client
  treats each name that starts with `MineDepleted` as a shell. The shells for Stone, Marble,
  BronzeOre, IronOre, TitaniumOre, Salpeter and Water were seen on a live home island. Those
  for GoldOre, Coal and Granite were not seen live. Water is not a managed type.
- Apply is server action 61 with the building grid and the buff entry uid:
  `sendAction(61, 0, <building grid>, 0, <entry uid>)`. Confirmed by verified applies. It is
  sent once and never retried, because a second send could spend a second buff when the first
  applied unseen.
- Applied means `productionBuff` is non-null within 15 s. Confirmed by verified applies: each
  one was seen inside the window after a single send. `mBuffs_vector` has length 1 on a buffed
  building. It is recorded in the dump only. A stock drop alone is not treated as success.
- One zone buff is offered on a production row: `ProvisionerBuffArtificerStudy1` (Engineering
  Manual, type 8, target `SiegeWorkshop`, seen in a mine buff dump). Steward sends it to grid 0,
  as the star menu does for zone buffs. Applied means `mZoneBuffManager.isBuffRunning(name)` is
  true within 15 s. One apply by steward was seen live.
- The zone buff manager keeps running zone buffs in its own list, not in `productionBuff`. When a
  zone buff starts, the manager removes the running ones with the same `GetExclusivityGroup()`.
  The star menu asks the player first. Steward asks `getBuffInExclusivityGroup_vector(group)` and
  waits while it is not empty. Read from the client bytecode.

## Timed production

Read from the client bytecode and the host scripts of one client build. Re-check after a client update.

- Queues are per production type, not per building: `zone.GetProductionQueue(type)`. An order is a `dTimedProductionVO` whose `buildingGrid` picks the building. Of several buildings with one name, the highest-level one produces. So steward orders into and buffs that one only (level descending, then grid).
- The type id has a name in the host enum `Enums::TIMED_PRODUCTION_TYPE`. A profile is derived from the id and that name, never from a list of building names.
- A VO's `amount` is items per stack and `stacks` is the stack count. The host's order panel bounds the amount by `defines.MAX_PRODUCTION_AMOUNT` (25) for every type. The Bookbinder sends one book per order. `Steward.core.production.maxProductionAmount()` reads the constant. A queue has no known capacity.
- Entry fields read: `GetAmount()`, `GetProducedItems()`, `GetProductionTime()`, `GetCollectedTime()`, the time bonus, and the VO's `producedItems`. Time left for one entry is `((amount - produced) * productionTime - collectedTime) / timeBonus` in ms. In-progress counts sum `GetAmount()` without subtracting `GetProducedItems()`.
- Live entries give their item only through `GetType()`. They have no `GetType_string` (seen in a dump of the elite queue). Each stack of an order is its own entry. If the type of one entry cannot be read, steward reads the queue a second time. If that read also fails, the count is unreadable and steward sends no order.
- A finished entry can leave `mTimedProductions_vector` before its items show in `getAvailableBuffs_vector()`. The gap was seen to last minutes (#109). `orderIn` also verifies a buff ordered into an idle queue through the star-menu stock rise. Adventure Produce keeps an order on its way until the queue or the stock shows it. When the first read of the stock before the send fails, the stock is read a second time. It is never taken as 0, and such an order is not retried while its stock is unreadable.
- A run of a timed item or buff yields `GetProductionAmount()` items. Units and books yield 1. For a timed definition it is the `amount` of the first effect (`effects_vector[0]`) only.
- A timed definition (`global.timedProductions_vector[type][i]`) names its delivery in `effects_vector`. The members are `type_string`, `item_string`, `name_string` (null for none) and `amount`. Only the type `Buff` puts a plain star entry: `item_string` is its type and `name_string` its resource. The client ignores the case of the type. In the live client, all timed items have the type `Buff`. Culture buildings have an empty type (seen in a production dump).
- The star menu collapses names (`cPlayerData.addBuff`). A type that starts with `AddResource` becomes `AddResource`, and one that starts with `FillDeposit` becomes `FillDeposit`. The resource stays.
- If the order name contains `AddResource_` and `isAllowInstantApplyOnProduce()` of its buff definition is true, the client books the product into the storehouse. Only the overflow goes to the star menu. This applies to the timed queues and the default buff queue (type 1). The buff queues 6 and 11 always book into the storehouse, whatever the flag is. In the live client, the flag is true for four items of the Rarity Provision House: `AddResource_EasterResourceToToken`, `AddResource_HalloweenResourceToToken`, `AddResource_XmasResourceToToken` and `AddResource_SoccerResourceToToken`. Steward has not read the flags of the items in type 1. A timed item without a buff definition goes to the star menu.
- A buff queue delivers the buff of the item's own name. For an `AddResource` or `FillDeposit` name, the buff definition names the resource. A book is a resource in the mayor's house.

| Kind | Queue ids | Items from | Order shape | Entries at most |
|------|-----------|------------|-------------|-----------------|
| Units | 0 barracks, 8 elite barracks (confirmed live) | `cMilitaryUnitDescription.GetAllUnitDescriptions(true)` split by elite flag; item = `GetProductionName_string()`, kept when `army.unitBase` resolves | full stacks plus a remainder | no limit known |
| Units | 7 (tier 3, not confirmed live) | `cMilitaryUnitData.GetAllUnitDataByTier(true, 3)`, same item name | one message, `stacks 1` | 1 |
| Buffs | 1, 6, 11 (confirmed live) | produceable buffs of the queue's group | full stacks plus a remainder | no limit known |
| Books | 2 (the Bookbinder, orders not confirmed live, completion confirmed live) | `skillPoints_vector` ids | one book per order, no stack setting | 1 |
| Collections | 4 (the Mayor's House, completion confirmed live, start by steward not yet confirmed) | `CollectionsManager.getInstance().getAllCollections()`; item = `getName()` | one run per order, `stacks 1` | 1 |
| Cooldown | enum name `culturebuilding` | none | not orderable | 0 |
| Timed | any other type with a `productionQueue` | `global.timedProductions_vector[type]` | one message, `stacks 1` | 1 until a limit is known |

- Availability, read for the item drop-down and the planner (`itemsOf`, `isProducible`). Each check that cannot be read gives null and never hides an item. For queue 4, null also stops the order. A collection has three checks: event (`getIsActive`), level (`getRequiredPlayerLevel`) and recipe lock. The table shows the other checks:

| Check | Host read |
|-------|-----------|
| event and quest | `Utils::RequirementsHelper.checkRequirements(gi, event, quest)` with the def's `requiresEvent` and `requiresQuest` |
| level window | `requiresUpgradeLevelMin` and `requiresUpgradeLevelMax` against the producer's level |
| adventure buff | `BuffSystem::BuffAdventureController.isActiveBuffAdventureBuffOrNormalBuff(name)` |
| recipe lock | `gi.mRequirements.timedProductionRequirements_vector[key].isFulfilledForSkillList(gi.mCurrentPlayer.getSkills())` |
| page | the def's `GetGroup()` (timed defs also `GetType()`); the title is the loca key `BuffGroup<g>` for buffs and `<TIMED_PRODUCTION_TYPE.toString(type)>Group<g>` for timed types |

- A recipe-locked item is greyed in the client and cannot be ordered. The buff list from `GetProduceableBuffDefinitions` is already filtered by event and quest.
- A quest's own item is a timed definition whose `requiresQuest` names the quest (one text, names separated by commas). The timed list of type 5 (the Rarity Provision House) holds such definitions, and also most produceable buffs. Because of this, the list does not tell where an item is made. Steward takes the queue from the buff group, as for every buff (see Scenario items), so a quest item goes to queue 1. An order for a quest item in the Provision House was seen in the client.
- The items of the letter quests name `BuffQuest<Key>Main` in `requiresQuest` (seen in quest dumps for `SharpClaw`, `StrangeIdols`, `Annoholics`, `SilkCat` and `Vigilante`). Steward uses this text as the quest name in the pool. A start of these quests is not yet confirmed. All their items have buff type 2 and the target `Mayorhouse`.
- A quest step `buffproduced` that names `FillDeposit_Hunter` or `FillDeposit_Fishfood` counts deposit units, not items. One run of these buffs yields 100 (`GetProductionAmount()`), so a step of 16000 needs 160 runs. Seen live: 160 runs of `FillDeposit_Hunter` counted exactly 16000 units. Steward orders these refills in queue 1. In the star menu they are not under their item names. There is one entry of type `FillDeposit` for each resource, and its amount is in units (seen in a star menu dump). `GetResourceName_string()` of the item definition gives the resource.
- A quest step can ask to put refills on a deposit in two forms. The end condition `buffapplied` has the item `FillDeposit` and the deposit name in `typeString`. The trigger type 32 with condition 14 has the deposit name in `name_string`, and `deltaStart` counts up (seen in a quest dump). The amount less `deltaStart` is what is left, by the client code. `deltaStart` counts units. Seen live on 2026-12-23: a refill of 100 units raised it from 0 to 100, and the step closed after exactly 16000 units. Steward reads both forms for one deposit name. A deposit takes a refill if `IsRefillable()` is true and no building on it takes nothing from it. The client code shows no maximum.
- A quest step `buffproduced` that names `ProductivityBuffLvl3` (Aunt Irma's Gift Basket) asks for 25 (seen in a quest dump of `BuffQuestNewStone_Sub2`). One run yields 1, so the step needs 25 runs. Steward orders them in queue 1 and does not apply them for this step. Seen live: 25 baskets counted.
- A quest step `buffproduced` can name any item of the Provision House. Steward orders it only if its buff group is `0` (Buffs), `1` (Resources) or `2` (Deposits) and its queue is 1. Type 5 (the Rarity Provision House) also has the pages 0, 1 and 2, with other items (seen in a production dump). For the page `1`, the count follows the yield in finished steps: `AddResource_ConvertBreadToPopulationLvl2` yields 5 and shows 5 of 5, and `AddResource_ConvertBreadToPopulationLvl3` yields 25 and shows 25 of 25. An order by steward for this page is not yet confirmed.
- A quest trigger of type 7 asks for units. Condition 3 asks to have the units. `GetRemainingValuesForQuestTrigger(game.player, quest, idx)` then gives the amount less the owned units, and this is below 0 when there are more owned units than that amount (seen in quest dumps). Steward reads condition 15 as units to train, with a count in `deltaStart`. This reading follows the triggers 2/15 and 8/15. Such a trigger for units was never seen in the client. The next item shows the form that was seen. Steward reads every other condition as unknown. It orders missing units in queue 0 or 8, by `GetIsElite()`. Seen live on 2026-12-23: steward ordered 100 Bowmen for a quest step.
- A quest step `buffapplied` counts the buffs that the player applies (seen live). Steward applies an ordinary production buff for such a step. If the Provision House does not offer the item, steward makes it in type 5, from page `0` or `2`. There the order name can differ from the buff name: the buff `ProductivityBuffLvl23` (Grilled Steak) is ordered as `RarityProductivityBuffLvl23` (seen in a production dump). Steward takes the definition with the item name, or else the one definition with the same item text. An order under this name has not yet been seen to arrive.
- The end condition `produceditemlist` asks to make items. `item_string` has one name or a comma list, and `amount` has the number, with `min` 0. `deltaStart` counts up to the number: finished steps show 200 of 200 and 500 of 500 (seen in quest dumps). An open step of `BuffQuestNewStone_Sub3` names only `Recruit` with `amount` 200. If the one name is a unit, steward reads the step as units to train. Steward does not order the items of any other `produceditemlist`.
- A quest step can ask for specialist tasks in two forms (seen in quest dumps, only in closed quests). The end condition `specialisttaskfinished` has the task name in `item_string` and the number of tasks in `amount`, with `min` 0. Its `deltaStart` counts finished tasks. The trigger type 34 with condition 29 has the task name in `name_string`. But its count is not a number of tasks: one quest asks for 60 and 100 of the same search and shows 75 and 750. Because of this, steward sends one geologist at a time for this form. Steward takes `FindDeposit` and the deposit name as the name of a geologist task, as in the skill effects (`S.core.deposits.types()`). These names were not yet seen in a quest. For titanium ore, the client names its own text `FindDepositAlloyOre`, so the name of the titanium ore task is the least certain.
- A book's price is the level whose `amountProduced` the player's lifetime `producedAmount` of that book has reached. A finished head entry (VO `producedItems` 1) needs message 141.
- A finished collection in queue 4 also needs message 141. The profile of queue 4 has `needsComplete`. It is also `strict`: an order starts only if the collection reads as available, and again at the send. It takes no production buff. What a collection makes is a star menu item, so the name of the entry can be no resource.
- The Mayor's House collections are not in `timedProductions_vector`. Their definitions come from `game.def('Collections::CollectionsManager').getInstance()`. Read from the client bytecode; steward has not seen a read of the members from script in the live client.
  - `getAllCollections()` has every collection. `getIsActive(gi)` says whether the game offers one now.
  - `getName()` is the order name and the name of the queue entry. The shown text is `loca.GetText('COL', name)`, not group `RES`.
  - `getRequiredPlayerLevel()` is the least player level. A recipe lock can apply under the name (`timedProductionRequirements_vector`).
  - `GetCosts_vector()` has the cost lines (`name_string`, `amount`) of one run. It is empty, not missing, while the game has no resource list. Steward takes an empty list as unreadable.
  - `isCollectibleResource(name)` on the manager is true for a collectible. Steward starts no collection with a cost that is not a collectible, or that is gems.
  - `GetProductionAmount()` is the yield. `getOutputBuffName()` is the star item that the collection makes. Its name can differ from the name of the collection.
  - `GetTimeBonus()` is a constant 1, so a production buff has no effect.
  - The open panel alone fills `getIsAvailable`, `getHasNeededResources`, `getHasNeededPlayerLevel`, `getPlayerAmount` and `getHardCurrency`. Steward never reads them.
- `culturebuilding` has a cooldown, `productionBuilding.getRemainingCooldown()`, not a queue. When the enum name cannot be read, a queue whose building has that method is treated the same way.
- Profiles marked not confirmed order with no retry and at most one entry in the queue, so a wrong assumption costs one order.
- autoTSO never orders books. A Bookbinder order in steward is new behaviour.

## Scenario items

```js
game.def('BuffSystem::cBuff').GetProduceableBuffDefinitions(game.gi);
// defs: GetName_string(), GetGroup_string(), GetCosts_vector(), GetProductionAmount()
```

- Queue by group: `'5'` -> queue 6, `'11'` -> queue 11, any other group -> queue 1
  (provision house).
- `GetProductionAmount()` is the yield of one production run.
- Applying an item to an adventure grid is server action 61 with the grid and the amount.
- Quest `endConditions` carry `action_string`, `item_string` and `triggerIdx`.
  Quest mode 2 is unread.

## Where to look in autoTSO for working examples

| Concern                | autoTSO file              |
|------------------------|---------------------------|
| File I/O               | `user_auto.js` `aUtils.file.*` |
| Settings persistence   | `user_auto.js:1046` `aSettings` |
| Server packets         | `user_auto.js` `aUtils.game.*`, `aQueue.actions.*` |
| Building search        | `user_auto.js:5021` `aBuildings` |
| Specialist dispatch    | `user_auto.js` `aSpecialists`, `aUtils.game.sendSpecialistPacket` |
| Modal UI               | `user_auto.js:1971` `aUI` |
| Logger                 | `user_auto.js:358` `aDebug` + `aConsoleLogger` |
