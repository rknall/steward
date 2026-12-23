# Adventure queues

A queue is an ordered list of entries, each an adventure template or a
scenario with its own run count. The adventures module runs them one after
another inside its normal run state machine (same run record, same pauses,
same restart handling). The whole queue can loop. Typical use: run a short map
while the generals of a long map travel home.

## File format

One JSON file per queue in `<steward>/adventures/queues/<id>.json`. The file
name is the id, with the same id and file rules as templates. A stored `id`
field is ignored. Any valid file that you put in the folder is a queue:

```json
{
  "version": 1,
  "label": "Short then long",
  "entries": [
    { "kind": "template", "id": "<template id>", "count": 3 },
    { "kind": "scenario", "id": "<scenario id>", "count": 1 }
  ],
  "loop": true,
  "passes": 0,
  "early": false,
  "retrain": "settings",
  "noMap": "pause",
  "saved": 0
}
```

- `kind`: `template` or `scenario`. An entry holds only its kind, id and
  count. Its label and adventure come from the template or scenario record, so
  renaming one needs no queue edit. When the file loads, a kind that this build
  does not know (a later `venture`) is kept. Because of this, an older build never
  rewrites a newer file. The entry shows as broken, and the queue cannot start
  until the entry is removed.
- `count`: runs of that entry, at least 1.
- `loop`, `passes`: `loop` repeats the whole queue. `passes` limits the
  repetitions (0 = until End repetition or Stop).
- `early`: start the next entry while the finished entry's generals travel
  home (default off).
- `retrain`: `settings` (follow Settings > Adventures, default), `on` or `off`
  for every entry. A scenario entry retrains nothing either way.
- `noMap`: `pause` (default) or `skip`, see below.
- A file that cannot be read is listed as a broken entry so it can be deleted.

A queue that fails validation (empty label, missing template or scenario,
unknown kind, no entries) does not start. A label used by another queue is
refused at Save only. Start does not check it.

## Edit and start

You edit queues in the **Queues** view of the Run templates window (switch
Templates | Queues). Add entry is one select grouped Adventures / Scenarios.

You start queues from the **Queues** folder at the end of
`~Steward~ > Adventures`, after the Scenarios folder. Each queue is a submenu.
Its head reads `<label> (<i> of <K>)` followed by `<runs>/<maps>` pairs, one
per entry for the first four (`+n` for the rest). `i` is the entry that Start
would begin with. With `noMap` `skip`, this is the first entry that has a map,
or the head reads `(none of <K>)` when no entry has one. While the queue runs,
`i` is the entry that the queue is at, marked with the now mark of the run menu.

The submenu opens with `Start queue ×N`, where N is the map count of the entry
that Start would begin with. When that count is 0, the row is greyed. Below a
separator, each entry has one disabled row with its position, label, runs and
maps. A running queue marks its finished entries as done, the current one as now
(with its run count, `run <n>/<count>`) and the rest as to do. The row of an
entry with no maps ends with `(no map)`. Broken files are disabled rows last.

While the star menu or the own adventures cannot be read, the labels read
`(reading...)` instead of counts, and the Start row keeps its last enabled
state. While adventure definitions load, the folder is one greyed
`Queues (loading...)` row.

Start begins at one entry only: the first, or with `noMap` `skip` the first that
has a map. It uses the prompts for the kind of that entry (start wave for an open
template map, start trip for an open scenario map) and no count prompt.

A started queue runs a copy of the file. Edits that you save while it runs apply
at the next start. The edit view of a running queue warns about this and names
the entry that runs now.

## Hand-over between entries

When the last run of an entry is done, the run state machine hands over at Next:

- **Wait.** If the next entry's generals are not home yet, it waits in queue
  order (the Muster gather).
- **Early.** This applies with `early` on, when a template entry finishes and the
  next entry uses a different template (or is a scenario). The finished entry
  then skips its retrain and does not move its generals back to their home grids.
  The next entry starts while the generals travel home. Before its map start,
  the next entry still waits for the map gap
  (`mapGapSeconds`, 180 s by default) after the last map.
- **Map gap.** The first run of every entry goes through the same Muster and
  StartMap checks as a repeat. The run waits for the map gap after the last map (kept
  across entries, Stop and restart). It starts no map while the own adventures
  cannot be read.
- **Retrain.** The `retrain` option decides for the whole queue. With
  `settings`, the module setting decides.
- **No map left.** With `noMap` `pause`, a missing map pauses at StartMap as
  for a single run (Skip entry moves on). With `skip`, an entry whose map count
  is 0 (none in the star menu and none open) is skipped at hand-over with a log
  line and a notice. Also
  with `skip`, if an entry runs out of maps, its remaining runs are dropped with a
  note. If every entry has no map while the queue loops, the queue pauses with "no map for
  any queue entry", unless it reaches its pass limit first. With `skip`, a queue
  that does not loop ends after the current entry when no later entry has a map.

  At Start, `skip` begins at the first entry with a map and names the skipped
  entries. With `pause`, Start refuses as for a single run. A star menu or own
  adventures list that cannot be read is never taken for 0 maps. The hand-over
  waits for it, and Start refuses with a notice that names the read.
- **Broken entry.** An entry that cannot start at hand-over (record missing,
  unknown kind, start check failed) pauses the queue at Next. Resume repeats
  the hand-over. Skip entry skips the entry. If the definitions, the specialist
  list or the own adventures are not readable yet, the hand-over waits instead.

Any pause pauses the queue. Resume continues the entry. A stop-type end stops
the queue. End repetition ends the queue after the current run.

## Skip entry

The command Skip entry is in `~Steward~ > Adventures`. It is enabled only in a
queue, when the run is paused and at home:

- Before the entry's map is out: the entry's remaining runs are dropped
  uncounted, and the next entry begins. All these conditions must be true:
  - Another entry or pass follows, and End repetition was not used.
  - The run is at a step up to StartMap.
  - The own adventures are read completely and the map is not among them.
  - No map start was sent (seen or not), and there is no not-observed pause.

  A scenario run paused at Produce also qualifies if these conditions are true.
- At Next with a broken-entry pause: that entry is skipped and the run
  resumes by itself, so no separate Resume is needed.

While the own adventures cannot be read, Skip entry is greyed and a click
says so. The entry stays. In the first case, the next entry must be able to
begin. If it cannot (record not readable, start check failed), a notice says why
and the run stays paused.

## Status

The status text and title read `<queue label> <k>/<K>[, pass p/P]: ` before
the run text. The pass part appears only for a looping queue and reads `p/∞`
without a pass limit. A queue with an entry or pass still to come is never
settled. Because of this, its run file is kept (a restart resumes it), and a new
start asks before replacing it. The run menu keeps one fixed row set for the
whole queue (wave rows padded to the widest template entry).

## Restart

The running copy is saved with the run. Because of this, a client restart
mid-queue resumes on the entry (template or scenario) it was on. An old run file
without a queue loads as a single run.

## Known limits

- The running copy never re-reads its file. Edits apply at the next start.
- Ventures are not queueable yet. `kind` is the extension point. The Add entry
  select does not offer ventures.
- The "Next step" command (#80) is not implemented. Its place follows Skip entry.
