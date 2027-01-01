# Scenario runs

A scenario run plays a TSO scenario adventure (the BuffAdventures_* maps and
the five Birthday 2013 adventures) from one JSON file per scenario. It is an
adventures-module run without generals. It has the same run record, step table,
persistence, run menu, pause and resume, zone trip, watcher and
end-of-map steps. Three series steps are only for scenario runs: produce items at home,
apply items on the island, and the end of a trip. The run repeats trips on one map,
then repeats maps like a template series.

## Files

- Repo `scenarios/<id>.json` (id = file base name). The build embeds every file
  into the bundle as a built-in scenario.
- Naming: the id is the lowercase English adventure name with `_` and no mode
  suffix (`twins`, `storm_recovery`). The menu text is the file's `label`.
- Since 0.10.7 the built-in ids are renamed: Birthday2013Adventure1 ->
  a_new_experience, Birthday2013Adventure2 -> hero_wanted, Birthday2013Adventure3 ->
  the_jesters_map, Birthday2013Adventure4 -> retro_style, Birthday2013Adventure5 ->
  nothing_special, Easter_Event_2015 -> where_do_easter_eggs_come_from,
  heartOfTheWood_medium -> heart_of_the_wood, safeTheTowns_easy -> save_the_towns,
  twins_easy -> twins, Riches_of_the_Mountain -> riches_of_the_mountain,
  Storm_Recovery -> storm_recovery. A user override saved under an old id (for
  example `twins_easy.json`) does not replace the built-in and shows as a
  separate menu entry. Rename the file to the new id. A saved run that started
  under an old id still resumes.
- Override folder `<steward>/adventures/scenarios/<id>.json`. A user file with
  the id of a built-in replaces it. The folder is read when the menu is
  rebuilt, so a corrected file needs no new build.
- Scenarios are listed in `~Steward~ > Adventures > Scenarios`, in a sub-folder
  per host campaign when the adventure has one. A row with no map in the star
  menu and none already open (x0) is greyed. A pass that cannot read the star menu or
  your open adventures shows `(reading...)` and keeps the row's last state. Until the
  game's adventure list is readable, the folder is one greyed `Scenarios (loading...)` row.
- A text that cannot be parsed is listed as a broken entry with its error, and a
  broken user file replaces the built-in of its id.
- The autoTSO converter that produced the first files was a one-off and is not
  shipped.

## Format (version 1)

```json
{ "version": 1, "label": "Storm Recovery", "adventure": "BuffAdventures_Storm_Recovery",
  "trips": [ { "items": [ { "buff": "BuffAdventure...", "grids": [1, 2, 3],
                            "amount": 10, "quest": "Buff_Adv_..." } ] },
             {} ] }
```

- A trip is the set of items applied during one visit to the map. A trip
  without `items` (or `{}`) is a visit only: the run goes there, handles quests
  and returns.
- `buff` is the full game name. `grids` are positive integers. Unknown keys are
  ignored.
- `amount` is the item's total need over its grids for the trip (default: one
  per grid), for example Storm small dynamite 10 for four boulder groups. Each
  grid is a group that takes only what it needs. Production makes that total at
  home in one go. For an item with an amount, each grid of a burst is offered the
  remaining trip total and takes only what it needs. Such an item is done after
  one burst. Without an amount, each grid is offered 1. What a grid does not
  take stays in stock.
  A return trip when stock runs out is only a fallback.
- A buff may appear more than once in a trip. Each entry has its own amount,
  grids and progress. The entries go in file order: a later entry of a buff
  waits on a grid while an earlier one still has it open. Production makes the
  sum of the entries in one order. Riches of the Mountain trip 4 lists WaterSplash twice: 1 after
  Glue, and 9 after Explosive and Specialist, because the sabotage building takes
  only 1 before those.
- `quest` is an optional full quest name. When it is set, only that quest can
  make the item wanted for Apply. The quest must be running, and where the
  client has `IsRunning()` it must also report true. Production ignores this key.
  Use the key when an item shares a grid with items of an earlier quest that asks
  for the building by name. For example, the Storm Recovery kits share the ruins
  with the dynamite quest. A value that is not a non-empty string makes the file a
  broken entry ("has a bad quest").
- The start check refuses a scenario whose buff is not a produceable buff
  definition and stores nothing.

## Venture files (kind "venture")

A venture file holds the predefined blocks of one venture map (the Evil Queen
adventures). It uses the scenario file format, with `"kind": "venture"`, a
`blocks` list instead of `trips`, and the host map in `adventure`:

```json
{ "version": 1, "kind": "venture", "label": "Evil Queen - Fisherman and wife",
  "adventure": "BuffAdventures_Evil_Queen_Fisherman",
  "blocks": [ { "id": "fish_curse", "label": "Fish curse lifter (Sub3)",
                "trips": [ {},
                           { "items": [ { "buff": "BattleBuffHurt_BuffAd_FishCurseLifter",
                                          "grids": [1030],
                                          "quest": "BuffAdv_Evil_Queen_Fisherman_Sub3" } ] } ] } ] }
```

- `kind` is absent or `"scenario"` for a scenario, and `"venture"` for a venture
  file. Any other value is a broken entry ("needs a newer steward"). One table
  (`scenarios.KIND`) holds the values.
- A block has an `id`, a `label` and `trips`. The `id` follows the rule of a file
  id and is unique inside its file. The `trips` use the v1 trip shape above
  (items, `grids`, `amount`, `quest`).
- A venture file with `trips`, or a scenario file with `blocks`, is a broken
  entry. A venture file with no usable block is also broken.
- If the items of a block are made from quest pick-ups, start its `trips` with an
  empty trip `{}`. The run then collects the pick-ups before it goes home. Your
  own venture file needs this trip too.
- `clicks` is reserved for map clicks in a later format. On a block or on a trip,
  it makes the file broken ("map clicks need a newer steward"). Because of this,
  a later format never runs only in part.
- Venture files use the same store as scenarios. The build embeds the repo file
  `scenarios/<id>.json`, and `<steward>/adventures/scenarios/<id>.json` overrides
  it. A user file replaces the whole venture file of its id. Built-in blocks that
  the user file does not copy are gone.
- The Scenarios menu and the queue editor do not show venture files. You cannot
  start a venture file as a scenario run.
- A template refers to a block with a `{ "step": "venture", "block":
  "<venture id>/<block id>" }` row. The editor offers only the blocks of the
  template's map. Steward does not save a template for a venture map without a
  block row.
- At run start, steward copies the trips of every venture row into the run
  (`trips`, `blocks`, `leg`). Older run files load with defaults. A later edit of
  the file does not change a run that is under way. If a hand-edited leg names a
  missing block, the run pauses.
- Block run: the row first waits until every earlier wave is finished. Each
  loadout general on the island must be idle or recovering, and no attack can be
  running. This must stay true for a continuous read window. A busy read restarts
  the window.
- Then the leg runs each trip of the block in turn: jump home, Produce, start-map
  view, jump back, Apply, Trip. The next wave follows. The map is never closed in
  a leg.
- An empty first trip changes the order to Apply (visit only), Trip, jump home
  and Produce. The Trip waits for the quests and the pick-ups. The item trip then
  follows.
- If the star menu already holds every item of a trip, the run skips the home
  trip (log: `items in the star menu; home trip skipped`). It also skips the
  empty trips before that trip.
- If pick-ups stay on the island and the star menu lacks items of the next trip,
  Trip re-visits the island as in a scenario. After TRIP_REVISITS (2) re-visits,
  it pauses. If Produce can make the items at home, the run does not pause.
- Apply and the Trip wait follow the scenario rules below. Collect uses the gate
  of a template run, not the strict scenario gate. It must be on for adventure
  maps, or Trip does not wait for pick-ups.
- Shipped: `evil_queen_fisherman` (block `fish_curse`, grid 1030),
  `evil_queen_hansel_gretel` (block `white_stones`, seven white stone detector
  grids, and block `sleeping_powder`, grid 2687) and `evil_queen_pied_piper`
  (block `rat_cave_flutes`: 10 Platinum Flutes on seven rat caves and 6 Mahogany
  Flutes on five). The grids of the first two files were confirmed in the client
  on 2026-12-23. The grids of `evil_queen_pied_piper` were confirmed on
  2027-01-01.
- In a Hansel and Gretel template, put the `sleeping_powder` row after the wave
  that finishes Sub2. Sub3 opens after Sub1 and Sub2 are finished and claimed. Add
  the row by hand to a template that you saved without it.

## Rules

- Production overlap: while the run is at home for trip i, it orders the needs of
  trip i (the item total, or one per open grid) plus trip i+1 (all grids), minus
  the stock, the queued items and the items on their way. It leaves home only
  when all of these conditions are true:
  - No item of trip i or i+1 is in a production queue (any queued entry of that
    buff counts).
  - No order of the run for these items is on its way: ordered, but its items show
    neither in the queue nor in the star menu yet. After 10 minutes (MAKE_LOST_MS) the
    run plans such an order again.
  - The star menu holds the full amount that trip i needs of each item
    (stock at least the needed amount, not merely some).
  - The three conditions above are still true on a second read about 10 s later.

  Stock left from an earlier run never counts while that item is still queued. The
  wait has no limit and is logged once a minute as `waiting for production: ...`.
- Apply burst: all open wanted grids of one item go out together, back to back, from one
  star-menu stack, as autoTSO does. For an item with an amount, every grid is offered the
  remaining trip total (`amount - taken over the trip`). Each grid takes only what it needs
  and the rest stays in stock. The burst needs one stack holding that total. If the total
  stock is lower, the run sends nothing of this item and handles it as out of stock (see
  Stock-out). If the stock is split so that no stack holds the total, the run pauses
  BuffFailed (`no single stack of N`) before any packet.

  An item without an amount offers 1 per grid. Its burst is cut to the largest stack, so the
  stack cannot run out in the middle of the burst. The other grids go in the next burst.

  After the burst, the run waits 15 s (BURST_GAP_MS) before it reads the stock to verify. The
  next burst goes out no sooner than 15 s after the last packet. Stock is logged before and
  after the burst. One verified burst closes the item's grids of that burst.
- Burst checks: before the first packet, the run reads the building at every grid
  of the burst again. If any building differs from the one the target was chosen on (a ruin became a
  site, a building was removed or finished its destruction), nothing is sent for the whole
  burst. The log says `not sent, the building at the grid changed since the target was chosen:
  <grid> (was X, now Y)`. The run decides the grids again about 10 s later on a fresh read.
  If a grid changes on every try, the run pauses BuffFailed after three tries
  ("nothing sent after 3 tries"). Every item send also logs one line per grid
  (`item <buff> -> <grid>: entries ...`). See In-game checks.
- Quest gating (strict): on the run's island, an item is applied and a map
  object is picked up only while a running quest asks for it explicitly. A map
  pick-up is either a click-trigger object or a host collectible that a quest's
  `buildingdestroyed` end condition names (buckets, ore, fire wood). The second
  kind needs the host collectible flag, so building sites and rubble are never
  clicked. Both kinds follow this same gate.

  A quest is running when it is in the pool (visible in the quest log), it is not
  finished, IsQuestActive() is true and its mode is 3 (READ_MODE, set once the
  player or the run has read it). Mode 2 (unread) and every other mode never count. The
  main quest is skipped. A pick-up or item spent on a quest that does not take
  it is lost, so the scenario could run short.

  An item named only by a type-1 trigger never counts, because such a quest may
  ask to produce it rather than apply it (Storm Recovery's Stinky Potion and
  Decomposer). Only an applied, `onmap` or `buildingdestroyed` end condition on
  the item, or the building rules below, make the item wanted.

  An item also counts as asked for when a running quest's open type-1 trigger
  (not a click trigger) names the building at the item's grid (e.g. Riches
  `buffad_sabotage`). The same is true when an open `onmap` or
  `buildingdestroyed` end condition of a running quest names that building (e.g.
  Storm Recovery `buffad_boulder_01` and `buffad_boulder_02`, which the dynamite
  clears).

  A binding (`quest`, see Format) narrows these rules to that quest. A bound
  quest that names neither the item nor the grid's building still counts while
  it runs, because some conditions cannot be read. The item is held while that
  quest waits in the pool and is done once the quest is finished. While the
  bound quest is missing, the item
  waits ("waiting for quest <name> for <buff>").
- Settle: Apply decides nothing within QUEST_SETTLE_MS (20 s) of the last quest
  the run read or claimed on the island. The next quest has then appeared before
  any item is sent or any grid is closed.
- While a scenario run (running or paused) has its island viewed, collect
  clicks only the quest objects and the collectibles that running quests count
  there, and no pattern collectibles. It starts up to five pick-ups per check.
  A batch never takes more collectibles of one name than a running quest still
  needs. The clicks already started stay counted while the client has not yet
  counted them. A name whose need is zero or unreadable, and each click-trigger
  name, gets one click per check. When something waits only on its quest,
  Apply and Trip log once "waiting for quest <name> to be running, mode N". The
  run's unread-quest reader keeps reading unread quests so that they start. Trip and
  Clear count objects that wait only on their quest as left, so the run picks
  them up before it goes home.

  Trip settles READ_LAG_MS from its entry and QUEST_SETTLE_MS (20 s) from the last
  quest that the run read or claimed on the island. It also waits while a running
  quest's open buildingdestroyed pick-up is not on the map yet (its objects show
  some seconds after the read). Trip leaves once all of that has read clear for
  READ_LAG_MS.

  Otherwise, Trip leaves after TRIP_MAX_MS (5 min quiet) whatever
  is left, unless pick-ups are left and Produce found that the next trip's items
  wait for resources. In that case, the run re-visits the island (jump home and
  back, which reloads the zone and its objects). The re-visit starts after
  TRIP_REVISIT_MS (2 min) while a pick-up is not on the map yet, or after
  TRIP_MAX_MS otherwise. The run does this up to TRIP_REVISITS (2) times per trip
  and then pauses on the island ("collect them, then Resume").

  Outside scenario runs, collect and template runs keep the looser gate (any
  started, active quest that is not unread).
- Stock-out (fallback, since trips are produced in full): when an item runs out with
  grids still open, Apply first sends the other items that a running quest wants
  and that are in stock. It skips the grids that the out-of-stock item still owes,
  so the file order on a shared grid stays correct. The run takes a return trip
  home (production is home-only) only when nothing else can go (only owed grids or
  waiting items are left). It orders the rest there and comes back to the same
  trip. There is no pause. A Trip re-visit (see the collect bullet)
  takes the same return trip, so it reloads the island too.
- Start trip: the count prompt accepts a trip number, so a run can begin on a
  map that is already open at a later trip.

## Steps

Scenario chain: Wait between maps, Produce items, Start map, Jump to the map,
Apply items, Quests and pick-ups, then more trips (jump home, produce, back) or
Clear, last quest, Close, Return home, Next map.

"Wait between maps" waits the map gap (setting `mapGapSeconds`, 180 s by default,
30-600 s) after the last map seen closed. The run checks the gap again right before
the map start. The time survives Stop, a new start and a client restart.

Skipped for a scenario run: check and load generals, start buffs, send
generals, wait for generals, pick up items, send to the star, horseshoe, waves, place
carriers, pack leftover troops, return the generals to their home grids, count lost troops,
retrain.
The step list is the one run table. The run menu greys rows that do not apply.

## In-game checks

Diagnostics > Quests dump shows per-grid needs (end conditions with action and
item strings, trigger index and status) and the last-quest marker. If the
marker is missing, Clear pauses with "last quest not listed" and the dump shows
why.

Every item send logs one line before it goes out:
`item <buff> -> <grid>: entries <stacks>; building <name|none>[ (first seen
<name>)] grid <grid of the building>, buffs <n>, in destruction <t|f|?>; targets
<list|none> group <group|none> via <name|group|no|->`. `entries` lists each
star-menu stack as `<amount>[<unique id>]` (`?` for an unreadable entry). When a
send was refused, read this line first. It shows what the send saw.

Each burst also logs one core line (category `buffs`):
`item <buff> burst x<amount> -> <n> grid(s): <g>@+<ms>, ... (stack <amount>[<id>], stock <n>,
need <need>, first at <time>)`. It gives the ms offset of each packet from the first one.
When a packet failed, the line also has `; <g> failed; not sent <g,...>`.

The verified or failed line ends with `stock <before> -> <now>; buffs <g>:<n>,...`. The
last part is the buff count of every grid. If the stock fell, the server took the burst. If
the buff counts grew with the stock unchanged, the client is only late in reading the stock.
If both are unchanged, the server refused the burst. Read the entries line first, then the
burst line, then the verified or failed line.

## Known limits

- Burst take: the item's trip total is the sum of the burst takes. A verified burst
  closes every grid it covered, whatever it took, and nothing is sent to those grids
  again. If a grid with a booked take is still open, the run closes it when its building
  is gone or being destroyed.
- The need is not reduced by what grids already took. Because of this, after a return
  trip home for a stock-out (the fallback), the run may order again up to the count
  already taken.
- A burst that took less than it offered closes all its grids, with a normal log line and
  no top-up send. The takes of the single grids are not known, only their sum. The
  sum is booked on the burst's first grid. If the grids still owe something, the
  item's quest then stays open until Clear pauses. When the game takes an item in parts
  between other items, the file lists it as separate entries (see Format).
- A run and its repeats keep the trips that were read at the start. To use a changed
  file, start the scenario again. In a queue, each entry reads its scenario file when it
  begins.
- A burst that fails part-way (a packet that cannot be sent) pauses BuffFailed and names
  every grid of the burst. The burst line in the log shows which grids went out.
  Resume sends again to every grid without a seen mark,
  also to the ones that already went out, so check the star menu stock first.
- The run checks the quests for each grid. An end condition that names the
  item, or a building in the target list of the item, counts for every grid of the item.
  Any other condition or trigger that names a building counts only for the grids with that
  building. The grid order in the file decides which grid goes first (same as
  autoTSO). A grid whose building's condition is met is
  skipped while the item's other grids still go. After a client reload in the
  middle of a trip, the building of a blasted grid is no longer known, so that
  grid waits like an item that no quest wants.
- On every adventure, collect does not click the quest objects of an unread
  quest until the quest is read.
- Clear (after the last trip) still counts quest objects with the looser gate.
  An object of a quest in a mode other than 2 or 3 is not clicked on a scenario
  island, so Clear waits for it and pauses after its pick-up limit.
- The 'production' log line "queue entry <in-game name> (<key>): GetAmount n, yield y" shows
  whether the queue counts runs or items. Compare it with the ordered runs on
  the first scenario run.
- A stuckMinutes setting below 10 lets the stuck zone trip fire during the
  Apply and Trip waits. This costs travel time only.
- The client data does not say which resource a pick-up gives, so any next-trip
  shortfall with pick-ups left causes a re-visit of the
  island, not only a shortfall that a pick-up covers.
- An item send that made no host call (its star-menu entry has no unique id)
  is tried again, 10 s apart, up to 3 times per grid. The run then pauses
  BuffFailed. A real packet failure still pauses at once.
- A map opened and closed by hand with no steward read in between is not seen, so
  it does not start the map gap.
- The first map start after an update, a fresh install or an unreadable run file
  waits the map gap from the first look.
- A map start that was sent but never seen is never sent again. Resume waits or
  pauses, and Stop and a new start send after the map gap.
- Start refuses while the own adventures cannot be read.
- A run file that cannot be read is left as it is until Start or Stop writes it.
  The map times of that session are then kept in memory only.

## Scenarios in queues

A scenario can be an entry of an adventure queue, mixed with templates. See
[QUEUES.md](QUEUES.md).
