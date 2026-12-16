/*
 * Run state store for the adventures module.
 *
 * Holds the run request (the series: template, count, runs finished) and the
 * current run, from muster at home through the waves and the end of the map
 * back home, and is the only writer of the run's step and status. The home
 * and away steps, the wave executor, the quest watcher and the user commands
 * all change the run through the functions below, so every transition is
 * logged and persisted in one place.
 *
 * run.step holds either a wave step (S.WaveStep, run by the executor) or a
 * series step (S.RunStep). RUN_STEPS below is the one table of the series
 * steps: S.RunStep is filled from it, and which part runs a step, on which
 * zone it may run (partOf, readyOn), how the steps fold into the rows of the
 * run menu (stepRows) and which steps wait long (waitsLong) are read from it,
 * so no second list of steps exists to drift from it. Wave steps always run on
 * the run's island.
 *
 * Two run kinds share the table. A template run sends generals through the
 * waves; a scenario run (run.scenarioId set) sends none and instead produces
 * items at home, applies them on the island and repeats trips on one map.
 * Each row names the option that switches it off, and go() skips forward over
 * the rows the run kind switches off (kindOff), so both kinds walk the one
 * table and no second chain of steps exists. A scenario run persists its
 * scenarioId, its normalised trips (copied at start) and the index of the
 * current trip.
 *
 * A template run may carry venture blocks (run.blocks, copied at start with
 * their trips in run.trips). When the run reaches a block's row it walks a
 * leg: home for the block's items and back to apply them. While a leg runs
 * (run.leg set, enterLeg/endLeg the only writers) kindOff takes the scenario
 * answer, so the leg walks the scenario rows of the one table; the run menu
 * lists the rows of the whole run instead (menuOff). blocks and leg are
 * persisted; older files load without them, so the version stays the same.
 *
 * A template's wave list may hold template step entries (unload, send home,
 * pause, timed wait) between its battle files; the run keeps them in
 * run.paths in run order and runs each under the wave steps. The step
 * registry (steps.js, read at call time) normalises them on load, names them
 * in the labels and says whether one waits long. Every pause the run raises,
 * except the user's own, plays the pause sound (S.core.sound).
 *
 * A request may carry a queue (request.queue; null for a single run): the
 * running copy of a saved queue, taken at start, with each entry's
 * templateId, label, adventure and count already filled in, its position
 * (index, pass), the loop options, skip (the entries a Skip entry at the
 * hand-over steps over) and tried (the entry a paused hand-over could not
 * begin). The request's templateId, label, adventure, count,
 * finished and ended always describe the current entry, so the run
 * counters and the series test work unchanged inside a queue. enterEntry()
 * copies an entry's fields into the request as they are; a scenario entry
 * carries templateId '' like a single scenario request, so nothing here tells
 * the entry kinds apart, and the kinds and option values have their one home
 * in the queue store. A queue with an entry still to come is never settled.
 *
 * A request may also carry a quest tag (request.quest; null for every other
 * run): the quest step the run was started for. It is kept in the file, so
 * the quest finds its run again after a client restart. This file only keeps
 * it; run.js sets and reads it.
 *
 * Storage: one file, <steward folder>/adventures/run.json, written whole
 * with S.kernel.files.writeText (temp file, then move). The file replaces
 * the previous one, so a field that is dropped from the run never lingers;
 * the host settings store is a deep merge and would keep it. File format:
 * JSON.stringify of { version, request, run, maps }, indented. request.queue
 * is optional, so a file written before queues existed loads with no queue
 * and the version stays the same; request.quest likewise.
 * The run's loadout generals are one list, run.generals ({ key, name,
 * homeGrid } each, see newRun). A run written before the list kept them as
 * three maps keyed by loadout key (loadoutKeys, loadoutNames, homeGrids);
 * such a file is converted on load, and such a run kept in memory across a
 * script reload at bundle load, so the version stays the same here too. An
 * older build reading a file with the list finds no loadout keys and pauses
 * the run until the user stops and starts it again.
 * A settled series (settled(): done, or its last run back on the home map)
 * is written as no request and no run, so a client restart resumes nothing
 * and a new start does not ask to replace it; it keeps maps.
 *
 * maps is the map record: { open, closedAt, sentAt }. open lists the own
 * adventures ({ name, zoneId }) at the last good read (null: no history),
 * closedAt is when an own map was last seen gone (the Close step, or the
 * first read that lacked it, so a map closed by hand is dated too), and
 * sentAt is the latest map start of a run that is gone, carried over when
 * Stop or a new start replaces the run. The game locks out a map start
 * within 180 s of the last map, and that holds across steward's runs, so
 * the record belongs to no run: Stop, a new start and a settled series keep
 * it, and the file carries it over a client restart. An unknown history (a
 * fresh install, a file from before the record, a file that could not be
 * read) counts from the first look, because the time of an earlier close is
 * then unknown. seeOwn() is the one place that dates closes from a read.
 *
 * The working copy is S.modules.adventures.runState. The module namespace
 * survives a script reload, so load() reads the file only on a fresh client
 * (runState.loaded is unset); after a reload the memory copy already equals
 * the file. A run that survives a client restart therefore resumes from the
 * file, and the executor re-observes the game before it sends anything.
 *
 * Memory-only parts of runState, never written: loaded, round (the action
 * round in flight), cache (parsed wave lines), questRetry (quest key ->
 * time a failed claim may be retried), homeNote (the last wait the home
 * steps logged, so a repeated wait is logged once), othersSeen ({ tag, at }
 * of the last pass of a home step that saw another module with queue work,
 * so the map start keeps a quiet time after it), quiet (the quiet clock of
 * this step: { since, last, ms }), missing (general key -> { since, last } of
 * the reads that lacked it), unread (run id, step since and, per round key,
 * the tries and first time of first-step refusals that sent nothing), busy
 * (the busy wait of this run and step: { runId, step, key, text, since, noted,
 * read }, read marking a wait kept alive by a bad read), busySeen (whether this pass kept that wait going), stuckClock (the
 * watched-wait clock of the zone trip, in the shape of quiet),
 * gateRefreshClock (the clock of the busy gate refresh, in the shape of
 * quiet, set back to 0 at each refresh), pickupClock
 * (the clock of the wait for map objects, in the shape of quiet plus count,
 * the number of objects last seen, so a pick-up restarts it), zoneWait
 * (whether the "waiting for zone" line was logged), questAt (zone id and time
 * of the last verified quest read or claim, which the trip end settles from),
 * tripSeenAt (when the trip end last saw a quest or object left, so the map
 * must stay clear for a settle time before it leaves) and deployProbe (run id
 * and key of the star-menu probe lines already logged), placeNote (tag of the
 * last place-refusal detail line logged, so it logs once per blocker). They
 * describe callbacks and reads of this client session, which do not
 * exist after a restart.
 * resetMemory() is the one place that resets them for a new or loaded run.
 * fileUnread is memory-only too, but describes the file, not the run, so
 * resetMemory() leaves it: the file could not be read this session, so the
 * map record is not saved before a user-driven write (Start or Stop) takes
 * over the file. A paused run the file may still hold is not overwritten by
 * a status read.
 * The round alone is also dropped at bundle load and by dropRound(), because a reload or a
 * cancelled queue removes its queued attempts while the run stays as it was.
 * What this instance of the script itself knows (whether it took over a run
 * from an earlier instance, and when its first pass ran) lives in this
 * file's closure, not in runState: runState outlives the reload, so it
 * cannot tell the instances apart (takeoverAge()).
 *
 * newRun() is the one literal of the run's shape; starting a run and loading
 * the file both build on it, so a field added there is persisted and loaded
 * without a second list to keep in step.
 *
 * A run file that cannot be trusted is never guessed at: an unknown step
 * restarts the wave at Gate, an unknown status pauses the run, and a run
 * without its generals (neither the list nor the older loadout keys) pauses
 * until the user stops and starts it again. An empty list is a run that
 * sends no general (a scenario run) and loads as it is.
 * A file written before the series fields existed loads with their newRun
 * defaults (no snapshot, no marks, no runs finished). A retrain key in a
 * run file is ignored: whether a run retrains is the module setting, read
 * when the run reaches the steps that count and order troops.
 *
 * Resume re-enters the paused step with fresh rounds and a fresh start time,
 * after the user has looked at the game. A wave step restarts its wave at
 * Gate instead, which re-reads the wave file. Unseen send markers (wave
 * lines and series marks) are cleared, so an order that never showed in the
 * game may be sent again, except the map start, which is never sent twice:
 * a second start within 180 s of the first is punished with a lockout, and
 * an unseen start may well have opened the map.
 *
 * A step on the island whose wait does not end may take a zone trip: home
 * and back, after which the step is entered again. run.resolve holds the
 * trip in progress and run.stuck the trips taken at one stuck position; both
 * are persisted, so a trip goes on after a client restart. A step change ends
 * the trip, and Resume clears both, because the user has looked.
 *
 * now() is the one clock of the run; callers read it through the namespace
 * at call time, so tests can replace it.
 *
 * Bundle slot: module file; top level fills S.WaveStep, S.RunStep,
 * S.RunStatus, S.RunPause, drops runState.round, converts a run kept in
 * memory to the general list and assigns
 * S.modules.adventures.state; all else at call time.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    S.WaveStep.Gate     = 'WaveGate';
    S.WaveStep.Position = 'WavePosition';
    S.WaveStep.Supply   = 'WaveSupply';
    S.WaveStep.Unload   = 'WaveUnload';
    S.WaveStep.Load     = 'WaveLoad';
    S.WaveStep.Verify   = 'WaveVerify';
    S.WaveStep.Reach    = 'WaveReach';
    S.WaveStep.Settle   = 'WaveSettle';
    S.WaveStep.Attack   = 'WaveAttack';
    S.WaveStep.Confirm  = 'WaveConfirm';

    // Where a series step may run. File-local and never persisted: the
    // file stores only the step value.
    var HOME = 1;       // the home island is viewed
    var ADVENTURE = 2;  // the run's adventure island is viewed
    var ANY = 3;        // any zone; the step itself handles where it is

    // The options that switch a row off, as named in the table below. A
    // template switches off the horseshoe, retraining and sending to the
    // star on arrival (its starAll switch decides whether the star is used at
    // all; starCarriers only decides who goes); with no startBuffs the start buffs
    // row is off too. The run kind switches off the
    // rest: a scenario run sends no generals, so it skips the OPT_GENERALS
    // rows (and the horseshoe, the star and retraining, which need generals),
    // and a template run skips the OPT_SCENARIO rows.
    var OPT_HORSESHOE = 'horseshoe';
    var OPT_RETRAIN = 'retrain';
    var OPT_STARALL = 'starAll';
    var OPT_STARTBUFFS = 'startBuffs';
    var OPT_GENERALS = 'generals';
    var OPT_SCENARIO = 'scenario';

    // The waves are no series steps: they run between this row and the next
    // one and show as one group of their own.
    var WAVES_GROUP = 'Waves';
    var WAVES_AFTER = 'Horseshoe';

    // The series steps in run order: [key, value, where, group, row, option,
    // long]. The one table: S.RunStep, partOf(), readyOn(), the menu rows of
    // stepRows() and waitsLong() are all read from it. Steps next to each other
    // with the same group, row and option fold into one menu row; option names
    // what switches the row off. long marks a step that waits minutes for the
    // game, where the 10 s tick looks often enough and a faster pass only adds
    // reads.
    //
    // Both run kinds walk this one table. go() skips forward over the rows the
    // run kind switches off (kindOff), so every step hands over to its table
    // successor and each kind still takes its own chain: Muster goes on to
    // Produce, which a template run skips for Validate, and StartMap goes on
    // to Depart, which a scenario run skips for Jump. The order of the rows
    // therefore decides the next step of both kinds.
    // Regroup shares ArriveHome's group, row and option, so both show as the
    // one "Return home" row.
    var RUN_STEPS = [
        ['Muster',     'RunMuster',     HOME,      'Home',       'Wait between maps',          '',            true],
        ['Produce',    'RunProduce',    HOME,      'Home',       'Produce items',              OPT_SCENARIO,  true],
        ['Validate',   'RunValidate',   HOME,      'Home',       'Check generals and files',   OPT_GENERALS],
        ['Deploy',     'RunDeploy',     HOME,      'Home',       'Load generals',              OPT_GENERALS],
        ['Snapshot',   'RunSnapshot',   HOME,      'Home',       'Load generals',              OPT_GENERALS],
        ['Supply',     'RunSupply',     HOME,      'Home',       'Load generals',              OPT_GENERALS],
        ['Unload',     'RunUnload',     HOME,      'Home',       'Load generals',              OPT_GENERALS],
        ['Load',       'RunLoad',       HOME,      'Home',       'Load generals',              OPT_GENERALS],
        ['Verify',     'RunVerify',     HOME,      'Home',       'Load generals',              OPT_GENERALS],
        ['StartBuffs', 'RunStartBuffs', HOME,      'Home',       'Start buffs',                OPT_STARTBUFFS],
        ['StartMap',   'RunStartMap',   HOME,      'Home',       'Start map',                  ''],
        ['Depart',     'RunDepart',     HOME,      'Home',       'Send generals',              OPT_GENERALS],
        ['Jump',       'RunJump',       ANY,       'Travel',     'Jump to the map',            ''],
        ['Arrive',     'RunArrive',     ADVENTURE, 'Travel',     'Wait for all generals',      OPT_GENERALS,  true],
        ['Apply',      'RunApply',      ADVENTURE, 'Travel',     'Apply items',                OPT_SCENARIO],
        ['Pickups',    'RunPickups',    ADVENTURE, 'Travel',     'Pick up items',              OPT_GENERALS],
        ['StarAll',    'RunStarAll',    ADVENTURE, 'Travel',     'Send to the star',           OPT_STARALL],
        ['Trip',       'RunTrip',       ADVENTURE, 'Travel',     'Quests and pick-ups',        OPT_SCENARIO],
        ['Horseshoe',  'RunHorseshoe',  ADVENTURE, 'Travel',     'Horseshoe',                  OPT_HORSESHOE],
        ['PackStar',   'RunPackStar',   ADVENTURE, 'End of map', 'Place carriers',             OPT_GENERALS],
        ['Pack',       'RunPack',       ADVENTURE, 'End of map', 'Pack leftover troops',       OPT_GENERALS],
        ['Clear',      'RunClear',      ADVENTURE, 'End of map', 'Wait for last quest',        '',            true],
        ['LastQuest',  'RunLastQuest',  ANY,       'End of map', 'Claim last quest and close', ''],
        ['Close',      'RunClose',      ANY,       'End of map', 'Claim last quest and close', ''],
        ['JumpHome',   'RunJumpHome',   ANY,       'Back home',  'Return home',                ''],
        ['ArriveHome', 'RunArriveHome', HOME,      'Back home',  'Return home',                '',            true],
        ['Regroup',    'RunRegroup',    HOME,      'Back home',  'Return home',                ''],
        ['Account',    'RunAccount',    HOME,      'Back home',  'Count lost troops',          OPT_RETRAIN],
        ['Population', 'RunPopulation', HOME,      'Back home',  'Retrain',                    OPT_RETRAIN],
        ['Retrain',    'RunRetrain',    HOME,      'Back home',  'Retrain',                    OPT_RETRAIN],
        ['Next',       'RunNext',       HOME,      'Back home',  'Next map',                   '']
    ];

    (function () {
        for (var i = 0; i < RUN_STEPS.length; i++) S.RunStep[RUN_STEPS[i][0]] = RUN_STEPS[i][1];
    }());

    // Series step values an older run file may hold that the table no longer
    // has, each with the S.RunStep key a loaded run takes instead. Recall sent
    // the generals home after Close; closing the map returns them itself, so a
    // run saved there goes on at JumpHome.
    var RETIRED_STEPS = { RunRecall: 'JumpHome' };

    S.RunStatus.Running = 'RunRunning';
    S.RunStatus.Paused  = 'RunPaused';
    S.RunStatus.Done    = 'RunDone';

    S.RunPause.User              = 'PauseUser';
    S.RunPause.WaveFile          = 'PauseWaveFile';
    S.RunPause.GeneralMissing    = 'PauseGeneralMissing';
    S.RunPause.PositionFailed    = 'PausePositionFailed';
    S.RunPause.NotPlaceable      = 'PauseNotPlaceable';
    S.RunPause.TroopsShort       = 'PauseTroopsShort';
    S.RunPause.UnloadFailed      = 'PauseUnloadFailed';
    S.RunPause.LoadMismatch      = 'PauseLoadMismatch';
    S.RunPause.Unreachable       = 'PauseUnreachable';
    S.RunPause.SettleTimeout     = 'PauseSettleTimeout';
    S.RunPause.AttackRefused     = 'PauseAttackRefused';
    S.RunPause.AttackNotSeen     = 'PauseAttackNotSeen';
    S.RunPause.AttackUnconfirmed = 'PauseAttackUnconfirmed';
    S.RunPause.BuffFailed        = 'PauseBuffFailed';
    S.RunPause.NotObserved       = 'PauseNotObserved';
    S.RunPause.MapFailed         = 'PauseMapFailed';
    S.RunPause.DepartFailed      = 'PauseDepartFailed';
    S.RunPause.JumpFailed        = 'PauseJumpFailed';
    S.RunPause.StarFailed        = 'PauseStarFailed';
    S.RunPause.PackFailed        = 'PausePackFailed';
    S.RunPause.QuestFailed       = 'PauseQuestFailed';
    S.RunPause.CloseFailed       = 'PauseCloseFailed';
    S.RunPause.ClearTimeout      = 'PauseClearTimeout';
    S.RunPause.RetrainShort      = 'PauseRetrainShort';
    S.RunPause.RetrainFailed     = 'PauseRetrainFailed';
    S.RunPause.ItemShort         = 'PauseItemShort';
    S.RunPause.Stuck             = 'PauseStuck';
    S.RunPause.Planned           = 'PausePlanned';
    S.RunPause.QueueEntry        = 'PauseQueueEntry';

    // The phases of the zone trip, persisted in run.json as run.resolve.phase.
    var ResolvePhase = { Home: 'home', Wait: 'wait', Back: 'back' };

    var FILE_VERSION = 1;
    var SUBDIR = 'adventures';
    // The send marker and round key of the map start. The map start is the
    // one series order Resume never sends again (resume()).
    var MAP_MARK = 'map';
    var FILE_NAME = 'run.json';

    // A busy general usually ends soon, so the first minute of a wait polls;
    // after that the tick looks often enough.
    var BUSY_FAST_MS = 60000;

    // Each problem is reported once per script load; a store that cannot
    // write would otherwise warn on every transition.
    var warnedNoDir = false;
    var warnedWrite = false;
    // The map record kept in memory because the file could not be read is
    // reported once per client session.
    var warnedUnread = false;
    // Whether the last written file was a settled series (no run), so the
    // clearing is logged once.
    var savedSettled = false;

    // Whether this instance took over a run from an earlier instance of the
    // script, and when its first step pass ran. An order the earlier instance
    // sent in its last seconds shows in the game only when the server answers,
    // so the game cannot tell it apart from no order; only this memory can.
    // A fresh client has no run in memory when this file runs (load() comes
    // later, at boot) and needs no hold: it loads the game state from the
    // server. Read once here, before the boot of this instance touches it.
    var tookOver = !!(S.modules.adventures && S.modules.adventures.runState &&
        S.modules.adventures.runState.run);
    var firstPass = null;

    function isArray(v) { return S.kernel.is.array(v); }

    function isPlainObject(v) { return S.kernel.is.plainObject(v); }

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function str(v) { return S.kernel.is.str(v); }

    // The non-empty strings of a list ([] for anything else).
    function strList(v) {
        var out = [];
        if (!isArray(v)) return out;
        for (var i = 0; i < v.length; i++) {
            if (typeof v[i] === 'string' && v[i] !== '' && out.indexOf(v[i]) === -1) out.push(v[i]);
        }
        return out;
    }

    function num(v) { return S.kernel.is.finite(v) ? v : null; }

    function count(v) {
        return typeof v === 'number' && isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    }

    // The template step registry, read at call time: steps.js loads after
    // this file, and a bundle without it still runs string-only wave lists.
    function stepsOf() {
        return S.modules.adventures.steps || null;
    }

    // The template step entry the run is on, or null. Only a wave step runs
    // an entry of r.paths; a series step leaves waveIndex where it is.
    function itemOf(r) {
        var st = stepsOf();
        if (!r || !isWaveStep(r.step) || !st || !st.itemAt) return null;
        return st.itemAt(r);
    }

    function isValue(enumObj, value) { return S.kernel.enumHas(enumObj, value); }

    // Display name of an enum value: its key, so no label table can drift
    // from the enum.
    function nameOf(enumObj, value) {
        var k = S.kernel.enumKey(enumObj, value);
        if (k !== null) return k;
        return value === null || value === undefined ? '' : String(value);
    }

    // ---- Steps --------------------------------------------------------------

    function isWaveStep(v) {
        return isValue(S.WaveStep, v);
    }

    function isStep(v) {
        return isWaveStep(v) || isValue(S.RunStep, v);
    }

    // The live step for a stored step value: a retired value maps to its
    // successor, anything else is returned as it is.
    function liveStep(v) {
        return typeof v === 'string' && has(RETIRED_STEPS, v) ? S.RunStep[RETIRED_STEPS[v]] : v;
    }

    // The table index of a series step, or -1 for anything else.
    function stepIndex(step) {
        for (var i = 0; i < RUN_STEPS.length; i++) {
            if (RUN_STEPS[i][1] === step) return i;
        }
        return -1;
    }

    // The where of a series step, or 0 for anything else.
    function whereOf(step) {
        var i = stepIndex(step);
        return i < 0 ? 0 : RUN_STEPS[i][2];
    }

    // Whether the step is flagged long in RUN_STEPS (its long column).
    function isLongStep(step) {
        var i = stepIndex(step);
        return i >= 0 && RUN_STEPS[i][6] === true;
    }

    // The busy record of the run's current step, or null: a record left by
    // another run or step is no wait of this one.
    function busyOf(r) {
        var b = current().busy;
        return b && r && b.runId === r.id && b.step === r.step ? b : null;
    }

    // Whether the run waits for something that takes minutes, so the tick is
    // enough to see it end. A blocker covers Settle and the wait for production
    // at home, which are no long steps by themselves, and so does a busy
    // general once his wait has outlasted BUSY_FAST_MS on any step. The busy
    // record may be absent after a script reload. A template step entry
    // answers by its own longWait column: a minutes wait is long, the others
    // wait for the game as briefly as any wave step.
    function waitsLong(r) {
        if (r.blocker) return true;
        var b = busyOf(r);
        if (b && clock() - b.since >= BUSY_FAST_MS) return true;
        var st = stepsOf();
        var d = itemOf(r) && st.defAt ? st.defAt(r) : null;
        if (d) return d.longWait === true;
        return isLongStep(r.step);
    }

    // The property of S.modules.adventures whose plan() runs the step, or
    // null for a value that is no step.
    function partOf(step) {
        if (isWaveStep(step)) return 'executor';
        var w = whereOf(step);
        if (w === HOME) return 'home';
        if (w === ADVENTURE || w === ANY) return 'away';
        return null;
    }

    // Whether the step may take a zone trip when its wait does not end: the
    // wave steps and the short island steps. The long steps wait for the game
    // on purpose (the travel to the map, the last quest), so a long watched
    // wait is no sign of a stale read there; home and any-zone steps are not
    // on the island.
    function tripAllowed(step) {
        if (isWaveStep(step)) return true;
        return whereOf(step) === ADVENTURE && !isLongStep(step);
    }

    // Whether the trip count in r.stuck belongs to the stuck position of step:
    // the same wave, and the same series step (every wave step shares one
    // position, so a wave that loops Gate -> Supply keeps its count).
    function sameStuck(r, step) {
        return !!(r && r.stuck) && r.stuck.wave === r.waveIndex &&
            position(r.stuck.step) === position(step);
    }

    // The viewed zone in the shape of the scheduler context, or null while
    // the game cannot be read (not loaded yet).
    function viewedZone() {
        try {
            return { id: S.core.zone.id(), isHome: S.core.zone.isHome(), isAdventure: S.core.zone.isAdventure() };
        } catch (e) {
            return null;
        }
    }

    // Whether the run's step may run on the zone the scheduler saw
    // ({ id, isHome, isAdventure }); a null zone reads the core. A wave step
    // runs on the run's island like an ADVENTURE step, which needs the island
    // loaded as an adventure too: the id alone is set before the island is
    // there. An unknown step runs nowhere.
    function readyOn(r, zone) {
        if (!r) return false;
        // The zone trip travels on purpose, and the step's part is not called
        // while it lasts, so every zone is right for it.
        if (r.resolve) return true;
        var z = zone === null || zone === undefined ? viewedZone() : zone;
        if (!z) return false;
        var w = isWaveStep(r.step) ? ADVENTURE : whereOf(r.step);
        if (w === ANY) return true;
        if (w === HOME) {
            if (typeof z.isHome === 'boolean') return z.isHome;
            var h = viewedZone();
            return !!(h && h.isHome === true);
        }
        if (w === ADVENTURE) {
            if (typeof r.zoneId !== 'number' || z.id !== r.zoneId) return false;
            if (typeof z.isAdventure === 'boolean') return z.isAdventure;
            var v = viewedZone();
            return !!(v && v.isAdventure === true);
        }
        return false;
    }

    // What the user must do so a Running run gets its passes again, or '' when
    // the viewed zone is the right one. Passes stop on a wrong zone, so no step
    // can say this itself. A wave step runs on the island, like an ADVENTURE
    // step. The game may not be loaded when the menu opens.
    function viewHint(r) {
        if (!r || r.status !== S.RunStatus.Running) return '';
        var zone = viewedZone();
        if (!zone || readyOn(r, zone)) return '';
        return !isWaveStep(r.step) && whereOf(r.step) === HOME ? 'go home' : 'view the island';
    }

    function stepName(step) {
        return nameOf(isWaveStep(step) ? S.WaveStep : S.RunStep, step);
    }

    // Where a step lies in run order, comparable across both step kinds: the
    // table index, and for every wave step the point just after WAVES_AFTER.
    // -1 for a value that is no step.
    function position(step) {
        if (isWaveStep(step)) return stepIndex(S.RunStep[WAVES_AFTER]) + 0.5;
        return stepIndex(step);
    }

    // The menu rows in run order: { group, label, option, first, last, waves },
    // where first and last are the positions the row covers. waves marks the
    // one row that stands for all wave steps; the waves need generals, so that
    // row carries OPT_GENERALS. Only steps with the same option fold, so a row
    // is used or skipped as a whole.
    function stepRows() {
        var rows = [];
        for (var i = 0; i < RUN_STEPS.length; i++) {
            var step = RUN_STEPS[i];
            var prev = rows.length ? rows[rows.length - 1] : null;
            if (prev && prev.group === step[3] && prev.label === step[4] && prev.option === step[5]) {
                prev.last = i;
            } else {
                rows.push({ group: step[3], label: step[4], option: step[5], first: i, last: i, waves: false });
            }
            if (step[0] === WAVES_AFTER) {
                var p = position(S.WaveStep.Gate);
                rows.push({ group: WAVES_GROUP, label: '', option: OPT_GENERALS, first: p, last: p, waves: true });
            }
        }
        return rows;
    }

    // ---- Run kinds ----------------------------------------------------------

    // A scenario run carries the id of its scenario file; a template run has
    // none.
    function isScenario(r) {
        return !!r && typeof r.scenarioId === 'string' && r.scenarioId !== '';
    }

    // Whether a template run is inside the leg of a venture block: its home
    // trip for the block's items, walked on the scenario rows. r.leg holds the
    // wave index of the block's row (null: no leg).
    function inLeg(r) {
        return !!r && typeof r.leg === 'number';
    }

    // The venture block of the run whose row sits at this wave index, or null.
    function blockAt(r, index) {
        var list = r && isArray(r.blocks) ? r.blocks : [];
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].at === index) return list[i];
        }
        return null;
    }

    // The block of the leg in progress, or null.
    function legOf(r) {
        return inLeg(r) ? blockAt(r, r.leg) : null;
    }

    // The leg's trip count for labels: { k, n }, k 1-based and held on the
    // last trip once the run has passed it, like tripLabel. null outside a
    // leg or when its block is gone.
    function legTrip(r) {
        var b = legOf(r);
        return b ? blockTrip(b, r.trip) : null;
    }

    // A block's trip count for labels: { k, n }, k 1-based and held on the
    // block's last trip for an index past it, like tripLabel. It takes the
    // block, not the run, so a caller can word a leg before the leg starts.
    function blockTrip(b, t) {
        return { k: Math.min(t, b.to - 1) - b.from + 1, n: b.to - b.from };
    }

    // Whether a row option belongs only to runs that produce and apply
    // items: a scenario run, or a template run's venture block leg.
    function scenarioOnly(option) {
        return option === OPT_SCENARIO;
    }

    // Whether the run kind switches off a row option. A scenario run sends no
    // generals, so the general rows, the horseshoe, the star and retraining
    // are off; a template run has no items to produce or apply. A template
    // run inside a venture block leg walks the scenario rows for that trip
    // home, so it takes the scenario answer until the leg ends.
    function kindOff(r, option) {
        if (!r) return false;
        if (isScenario(r) || inLeg(r)) {
            return option === OPT_GENERALS || option === OPT_STARALL ||
                option === OPT_HORSESHOE || option === OPT_RETRAIN || option === OPT_STARTBUFFS;
        }
        return scenarioOnly(option);
    }

    // Whether this run skips the stage of an option: first the run kind, then
    // the template's choices (choiceOff).
    function optionOff(r, option) {
        if (kindOff(r, option)) return true;
        return choiceOff(r, option);
    }

    // The run menu's answer. It lists the rows of the whole run, not of the
    // stage in progress, so a template run answers as outside a leg, and one
    // that carries venture blocks uses the scenario rows as well.
    function menuOff(r, option) {
        if (!r) return false;
        if (isScenario(r)) return optionOff(r, option);
        if (scenarioOnly(option)) return !(isArray(r.blocks) && r.blocks.length > 0);
        return choiceOff(r, option);
    }

    // The template's choices. StarAll is off when the template's switch is
    // off; a run without the field sends to the star. starCarriers only
    // narrows who goes, so it never switches the row off. Retraining follows the module setting, read now
    // so a change shows at once; a bundle without the settings reader reads as
    // off. A run started on an open map took no snapshot once it is past that
    // step, so it retrains nothing; a venture leg is past that step even while
    // it walks the home rows before it, so the answer holds through the leg.
    function choiceOff(r, option) {
        if (option === OPT_HORSESHOE) return r.speedBuff === S.SpeedBuffChoice.None;
        if (option === OPT_STARALL) return r.starAll === false;
        if (option === OPT_STARTBUFFS) return !r.startBuffs || !r.startBuffs.length;
        if (option === OPT_RETRAIN) {
            var a = S.modules.adventures;
            return !(a.retrainOn && a.retrainOn()) ||
                (!r.snapshot && (inLeg(r) || position(r.step) > position(S.RunStep.Snapshot)));
        }
        return false;
    }

    function now() {
        return S.kernel.now();
    }

    // Read through the namespace so a test clock replaces every use.
    function clock() {
        return S.modules.adventures.state.now();
    }

    // The working copy. run.js loads first in name order and may have created
    // it without a run slot.
    function current() {
        var a = S.modules.adventures;
        if (!a.runState) a.runState = { request: null, run: null };
        if (a.runState.run === undefined) a.runState.run = null;
        if (a.runState.request === undefined) a.runState.request = null;
        if (!isPlainObject(a.runState.maps)) a.runState.maps = emptyMaps();
        return a.runState;
    }

    function run() {
        return current().run;
    }

    // Rewrites the menu status line in place; no menu rebuild.
    function refresh() {
        if (S.kernel.ui && S.kernel.ui.status && S.kernel.ui.status.refresh) S.kernel.ui.status.refresh();
    }

    // The run menu's row set follows the run. Late-bound: state.js is the
    // store and the menu view sits on top of it.
    function syncMenu() {
        var m = S.modules.adventures.runmenu;
        if (m && m.sync) m.sync();
    }

    // ---- Labels -----------------------------------------------------------

    // Waves count the battle files of the list only, so the template step
    // entries between them do not shift the wave numbers. Without the step
    // registry every entry is a battle file.
    function waveLabel() {
        var r = run();
        if (!r) return '';
        var st = stepsOf();
        if (st && st.waveNumber && st.waveCount && isArray(r.paths)) {
            return 'wave ' + st.waveNumber(r.paths, r.waveIndex) + '/' + st.waveCount(r.paths);
        }
        var n = r.paths ? r.paths.length : 0;
        return 'wave ' + Math.min(r.waveIndex + 1, n) + '/' + n;
    }

    // What the run is doing: on a template step entry its row label with the
    // wave count ('Pause after wave 4/7'), else the step name. The entry runs
    // under the wave Gate, which would otherwise show as "WaveGate".
    function stepText(r) {
        var st = stepsOf();
        if (itemOf(r) && st.rowLabel && st.waveCount) {
            return st.rowLabel(r.paths, r.waveIndex) + '/' + st.waveCount(r.paths);
        }
        return r ? stepName(r.step) : '';
    }

    // Where the run is, for log, pause and notify texts: the wave during the
    // waves (or the template step entry being run), else the series step.
    function labelOf(step) {
        if (!isWaveStep(step)) return stepName(step);
        var r = run();
        return itemOf(r) ? stepText(r) : waveLabel();
    }

    // The place named in pause texts: a template step entry by its row label
    // alone, any other step by its label and step name.
    function pausePlace(r) {
        return itemOf(r) ? stepText(r) : label() + ' (' + stepName(r.step) + ')';
    }

    function label() {
        var r = run();
        return r ? labelOf(r.step) : '';
    }

    // Runs finished and runs requested; a run without a request counts as a
    // series of one.
    function finishedRuns() {
        var q = current().request;
        return q ? count(q.finished) : 0;
    }

    function requestedRuns() {
        var q = current().request;
        return q && num(q.count) !== null && q.count >= 1 ? Math.floor(q.count) : 1;
    }

    // ---- Queue --------------------------------------------------------------

    // The position after `from` ({ index, pass }): the next entry of the
    // pass, else entry 0 of the next pass while the queue loops and passes
    // are left (passes 0: no limit), else null. Null without a queue.
    function queueAt(req, from) {
        var q = req ? req.queue : null;
        if (!q || !isArray(q.entries) || !from) return null;
        var index = count(from.index);
        var pass = count(from.pass);
        if (index + 1 < q.entries.length) return { index: index + 1, pass: pass };
        if (q.loop === true && (count(q.passes) === 0 || pass + 1 < count(q.passes))) {
            return { index: 0, pass: pass + 1 };
        }
        return null;
    }

    // The entry that follows the current one, or null when the queue is over,
    // was ended by End repetition or there is no queue.
    function queueNext(req) {
        if (!req || req.ended === true || !req.queue) return null;
        return queueAt(req, { index: req.queue.index, pass: req.queue.pass });
    }

    // The entry the hand-over goes to: the next one, stepped over the
    // entries Skip entry passed (queue.skip). { at, stepped }: at is null
    // when the queue ends on the way; stepped counts the step-overs tried.
    function queueTarget(req) {
        var at = queueNext(req);
        var skip = at ? count(req.queue.skip) : 0;
        var stepped = 0;
        for (; at && stepped < skip; stepped++) at = queueAt(req, at);
        return { at: at, stepped: stepped };
    }

    // The entry a paused hand-over tried: queue.tried, which the hand-over
    // sets when the entry it reached cannot begin, else queueTarget's. The
    // two differ when entries with no map were stepped over on the way.
    function queueTried(req) {
        var q = req ? req.queue : null;
        if (q && q.tried && isArray(q.entries) && q.entries[q.tried.index]) return q.tried;
        return queueTarget(req).at;
    }

    // The queue.skip that makes the hand-over land past `at`: the step-overs
    // from the next entry to `at`, plus one. Null when `at` is not on the
    // way. The walk is bounded, since an endless queue never runs out.
    function queueSkipPast(req, at) {
        var pos = queueNext(req);
        if (!pos || !at) return null;
        var limit = count(req.queue.skip) + req.queue.entries.length + 1;
        for (var n = 0; pos && n <= limit; n++) {
            if (pos.index === at.index && pos.pass === at.pass) return n + 1;
            pos = queueAt(req, pos);
        }
        return null;
    }

    // Makes the entry at `at` the current one: the queue moves there, any
    // pending skip is used up, and the entry's fields become the request's,
    // with no run of it finished yet. The gap after the last map lives in
    // the map record, which belongs to no request, so it holds for the next
    // entry as it does for any other start.
    function enterEntry(req, at) {
        var q = req ? req.queue : null;
        if (!q || !at || !isArray(q.entries)) return false;
        var index = count(at.index);
        var e = q.entries[index];
        if (!e) return false;
        q.index = index;
        q.pass = count(at.pass);
        q.skip = 0;
        q.tried = null;
        req.templateId = e.templateId;
        req.label = e.label;
        req.adventure = e.adventure;
        req.count = e.count;
        req.finished = 0;
        return true;
    }

    function queueOf() {
        var q = current().request;
        return q && q.queue ? q.queue : null;
    }

    // The queue's place, 'Long and short 1/3' and, while it loops,
    // ', pass 2/3' (2/infinity sign without a pass limit), ending in ': '.
    function queuePart(q) {
        var head = q.label + ' ' + (q.index + 1) + '/' + q.entries.length;
        if (q.loop === true) head += ', pass ' + (q.pass + 1) + '/' + (q.passes > 0 ? q.passes : '\u221e');
        return head + ': ';
    }

    // The trip of a scenario run ('trip 2/3'), or '' for a template run.
    // r.trip reaches trips.length once the last trip is over, so the label
    // then stays on the last trip.
    function tripLabel() {
        var r = run();
        if (!isScenario(r)) return '';
        var n = isArray(r.trips) ? r.trips.length : 0;
        return 'trip ' + Math.min(r.trip + 1, n) + '/' + n;
    }

    // The run and its place in the series, shared by both status texts and
    // the run menu; a scenario run adds its trip and a queue puts its place
    // in front.
    function runPart(r) {
        var q = queueOf();
        return (q ? queuePart(q) : '') + r.label + ', run ' + (finishedRuns() + 1) + '/' + requestedRuns() +
            (isScenario(r) ? ', ' + tripLabel() : '') + legPart(r);
    }

    // The venture block leg in progress and its trip, or ''.
    function legPart(r) {
        var b = legOf(r);
        var t = legTrip(r);
        return b && t ? ', block ' + b.label + ', trip ' + t.k + '/' + t.n : '';
    }

    function status() {
        var rs = current();
        var r = rs.run;
        if (!r) {
            if (!rs.request) return 'No run requested';
            var runCmd = S.modules.adventures.run;
            if (runCmd && runCmd.statusText) return runCmd.statusText(rs.request);
            return 'Requested: ' + rs.request.label;
        }
        if (r.status === S.RunStatus.Done) {
            var q = queueOf();
            // A stopped queue names the entry it stopped in; a done one ran
            // all of its entries, so it names the queue alone.
            if (q && r.stopReason) {
                return 'Stopped: ' + queuePart(q) + r.label + ', ' + finishedRuns() + ' run(s): ' + r.stopReason;
            }
            if (q) {
                return 'Done: ' + q.label + ', ' + S.kernel.text.plural(q.entries.length, 'entry', 'entries') +
                    (q.loop === true ? ', ' + S.kernel.text.plural(q.pass + 1, 'pass', 'passes') : '');
            }
            if (r.stopReason) return 'Stopped: ' + r.label + ', ' + finishedRuns() + ' run(s): ' + r.stopReason;
            return 'Done: ' + r.label + ', ' + finishedRuns() + ' run(s)';
        }
        var where = runPart(r) + ', ' + (itemOf(r) ? stepText(r) :
            (isWaveStep(r.step) ? waveLabel() + ', ' : '') + stepName(r.step));
        if (r.status === S.RunStatus.Paused) {
            return 'Paused: ' + where + ': ' + (r.pause ? r.pause.message : '');
        }
        return 'Running: ' + where + (r.resolve ? ' (zone trip: ' + r.resolve.phase + ')' : '');
    }

    // The short head of the run menu: the rows below it carry the step and
    // the status line the pause reason.
    function title() {
        var rs = current();
        var r = rs.run;
        if (!r && !rs.request) return 'No run';
        if (!r || r.status === S.RunStatus.Done) return status();
        return (r.status === S.RunStatus.Paused ? 'Paused: ' : 'Running: ') + runPart(r);
    }

    // ---- File -------------------------------------------------------------

    function filePath() {
        var d = S.kernel.files.stewardDir(SUBDIR);
        if (!d || !d.dir) {
            if (!warnedNoDir) {
                warnedNoDir = true;
                S.kernel.warn('adventures', 'no writable steward folder: the run state is kept in memory only');
            }
            return null;
        }
        try {
            return d.dir.resolvePath(FILE_NAME).nativePath;
        } catch (e) {
            S.kernel.warn('adventures', 'cannot resolve the run state path:', e);
            return null;
        }
    }

    // Pure. Whether the series has nothing left a restart could resume: it
    // ended Done without a stop reason, or its last run (for a scenario, after
    // its last trip) has reached the home map, ArriveHome or later. Generals
    // still travelling and the retrain of that last run do not count, so a
    // restart or a new start does not ask about a run that is over. A stopped
    // series keeps its reason, and an earlier run of the series goes on. A
    // queue with an entry or a pass still to come goes on as well; Done is
    // only reached once the queue has ended, so it is tested first.
    function settled(rs) {
        var r = rs ? rs.run : null;
        if (!r) return false;
        if (r.status === S.RunStatus.Done) return !r.stopReason;
        var q = rs.request;
        if (queueNext(q)) return false;
        var total = q && num(q.count) !== null && q.count >= 1 ? Math.floor(q.count) : 1;
        if ((q ? count(q.finished) : 0) + 1 < total) return false;
        // A venture block leg goes back to the waves, so the run is not over.
        if (inLeg(r)) return false;
        if (isScenario(r) && !(isArray(r.trips) && r.trip >= r.trips.length)) return false;
        return isStep(r.step) && !isWaveStep(r.step) && position(r.step) >= position(S.RunStep.ArriveHome);
    }

    // Pure. Only the persisted part; the memory-only parts are left out. A
    // settled series is written as no run, so a client restart starts empty.
    function toFile(rs) {
        var gone = settled(rs);
        return JSON.stringify({
            version: FILE_VERSION,
            request: gone ? null : rs.request,
            run:     gone ? null : rs.run,
            // Always written: the gap before the next map outlives the series.
            maps:    rs.maps
        }, null, 2);
    }

    function save() {
        var path = filePath();
        if (!path) return false;
        var rs = current();
        var gone = settled(rs);
        var w = S.kernel.files.writeText(path, toFile(rs));
        if (w.ok && gone && !savedSettled) {
            S.kernel.log('adventures', 'run state file cleared: ' + rs.run.label + ' is home after its last run');
        }
        if (w.ok) {
            savedSettled = gone;
            // The file now holds this session's state, so nothing on disk
            // is left to protect.
            rs.fileUnread = false;
        }
        if (!w.ok) {
            if (!warnedWrite) {
                warnedWrite = true;
                S.kernel.warn('adventures', 'run state not saved:', w.message);
            }
            return false;
        }
        warnedWrite = false;
        return true;
    }

    // ---- Run shape ----------------------------------------------------------

    // A troop count per unit: own keys with finite counts >= 0 are kept.
    // null (not a map) means "no snapshot", which skips retraining.
    function normArmy(v) {
        if (!isPlainObject(v)) return null;
        var out = {};
        for (var k in v) {
            if (has(v, k) && typeof v[k] === 'number' && isFinite(v[k]) && v[k] >= 0) out[k] = v[k];
        }
        return out;
    }

    // A home grid is a finite number > 0, so a grid that was never a placed
    // one cannot be sent as a target; anything else is none (null).
    function gridOf(v) {
        return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
    }

    // The default string order of the keys, the order every pass has always
    // treated the generals in.
    function byKey(a, b) {
        return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
    }

    function general(key, name, grid) {
        return { key: key, name: typeof name === 'string' ? name : '', homeGrid: gridOf(grid) };
    }

    // The general list from the maps keyed by loadout key, the vocabulary of
    // the start check and of run files written before the list. Every own key
    // of keys is a general, whatever its value; names and grids only add to
    // those keys and may be null (a check without names, a start without
    // grids). Fresh entries, so two runs never share one.
    function generalsFrom(keys, names, grids) {
        var out = [];
        if (!isPlainObject(keys)) return out;
        var n = isPlainObject(names) ? names : {};
        var g = isPlainObject(grids) ? grids : {};
        for (var k in keys) {
            if (!has(keys, k)) continue;
            out.push(general(k, has(n, k) ? n[k] : '', has(g, k) ? g[k] : null));
        }
        out.sort(byKey);
        return out;
    }

    // A general list as stored: entries without a non-empty string key are
    // dropped, the first entry of a key wins, a bad name is '' and a bad grid
    // null. null when v is no list, which the file load treats as missing.
    function normGenerals(v) {
        if (!isArray(v)) return null;
        var out = [];
        var seen = {};
        for (var i = 0; i < v.length; i++) {
            var e = v[i];
            if (!isPlainObject(e) || typeof e.key !== 'string' || e.key === '' || has(seen, e.key)) continue;
            seen[e.key] = true;
            out.push(general(e.key, e.name, e.homeGrid));
        }
        out.sort(byKey);
        return out;
    }

    // The list of a run; a run without one has no generals.
    function generalsOf(r) {
        return r && isArray(r.generals) ? r.generals : [];
    }

    // The loadout keys of a run, in list order (a new array).
    function generalKeys(r) {
        var list = generalsOf(r);
        var out = [];
        for (var i = 0; i < list.length; i++) out.push(list[i].key);
        return out;
    }

    // The entry of one general, or null when the run has no such general.
    function generalOf(r, key) {
        var list = generalsOf(r);
        for (var i = 0; i < list.length; i++) {
            if (list[i].key === key) return list[i];
        }
        return null;
    }

    // The keys as a set ({ key: true }), the shape the core battle helpers
    // take.
    function keySet(r) {
        var list = generalsOf(r);
        var out = {};
        for (var i = 0; i < list.length; i++) out[list[i].key] = true;
        return out;
    }

    // The known plain names ({ key: name }), for labels only; a general
    // without a name is left out, so the label falls back to the key.
    function nameMap(r) {
        var list = generalsOf(r);
        var out = {};
        for (var i = 0; i < list.length; i++) {
            if (list[i].name !== '') out[list[i].key] = list[i].name;
        }
        return out;
    }

    // The grid a general stood on at home before departure, or null.
    function homeGrid(r, key) {
        var e = generalOf(r, key);
        return e ? gridOf(e.homeGrid) : null;
    }

    // Records a general's home grid; a general not in the run or a grid that
    // is no placed one is refused. Returns whether it was set.
    function setHomeGrid(r, key, grid) {
        var e = generalOf(r, key);
        if (!e || gridOf(grid) === null) return false;
        e.homeGrid = grid;
        return true;
    }

    // The travelling troops: entries with a run id, an end time and a troop
    // map are kept; anything else cannot be counted and is dropped.
    function normTransit(v) {
        var out = [];
        if (!isArray(v)) return out;
        for (var i = 0; i < v.length; i++) {
            var e = v[i];
            if (!isPlainObject(e) || num(e.from) === null || num(e.until) === null) continue;
            var army = normArmy(e.army);
            if (army === null) continue;
            out.push({ from: e.from, army: army, until: e.until });
        }
        return out;
    }

    // round, cache, questRetry and the read windows belong to the run they
    // were built for; a new request, a new run or a loaded file starts
    // without them.
    function resetMemory(rs) {
        rs.round = null;
        rs.cache = null;
        rs.questRetry = {};
        rs.homeNote = null;
        rs.othersSeen = null;
        rs.quiet = null;
        rs.missing = {};
        rs.unread = null;
        rs.busy = null;
        rs.busySeen = false;
        rs.stuckClock = null;
        rs.gateRefreshClock = null;
        rs.pickupClock = null;
        rs.zoneWait = false;
        rs.questAt = null;
        rs.tripSeenAt = null;
        rs.deployProbe = {};
        rs.placeNote = null;
    }

    // The only literal of the run object. start holds the facts fixed at
    // start: { id, templateId, label, adventure, zoneId, paths, loadoutPath,
    // generals, waveIndex, speedBuff, startBuffs, starAll, starCarriers } and
    // optionally the first step (Gate when it is no step); every progress
    // field takes its start value. start may be omitted for the default shape.
    //
    // paths is the template's wave list in run order: battle file paths and
    // template step entries (plain objects, see steps.js) mixed, and
    // waveIndex indexes that mixed list. speedBuff is the template's choice
    // as written and is resolved when it is used. startBuffs is the template's
    // list of zone buffs to apply at home before the map starts, when in stock
    // and not running ([]: none). starAll is the template's switch for sending all generals to the star on arrival; only an explicit
    // false turns it off, so a template or run file without it keeps the old
    // behaviour, and every later run of the series copies it on.
    // starCarriers narrows who goes once starAll is on: only an explicit true
    // sends the carriers alone while the others unload on the map; without
    // it every general goes. It means nothing while starAll is off, and every
    // later run of the series copies it on as well.
    //
    // generals is the run's loadout generals, one { key, name, homeGrid } per
    // general, sorted by key. key is the loadout key the run sends by; name is
    // the general's plain name, for display only ('' when unknown); homeGrid
    // is the grid he stood on at home before departure (null: none known),
    // written at Muster and Snapshot, not on return, and read by Deploy to
    // place him back from the star menu and by Regroup as his move target.
    // start may give generals as a list, or as the loadoutKeys, loadoutNames
    // and homeGrids maps of the start check and of older run files, which are
    // turned into the list here. Either way the entries are new objects, so a
    // later run of the series built from this one shares none of them.
    //
    // snapshot is the army counted at home before loading (null:
    // none). marks are the send markers of the series steps, in the shape of
    // lines. waitUntil is the deadline of the step that is waiting. popBase
    // is the free population read before the last population buff, so the
    // next pass can tell whether the buff took effect. retrainSkip lists
    // the unit types the population limit left out of this run's retrain
    // (null: no limit seen), so Retrain orders only the rest and a reload
    // keeps the choice. settledAt is when the
    // island was first seen quiet in an unbroken row of passes while Settle
    // holds (null: not quiet). resolve is the zone trip in progress ({ phase,
    // at }, at being when home was loaded; null: none). stuck counts the zone
    // trips taken at one stuck position ({ step, wave, trips }; null: none).
    // pauseHome is the one trip home after a problem pause ({ reason, since,
    // sentAt, visits }; null: none), armed only when a running run pauses.
    // transit is the free troops left on earlier islands that travel home by
    // themselves, { from, army, until } each (from: the id of the run that
    // left them), counted as owned until until or until they are seen
    // landing. transitBase is the home count (free pool, generals and queue)
    // per travelling unit at the last read where only a landing could raise
    // it (null: no valid read). stopReason is the reason the series was
    // stopped (null: not stopped).
    //
    // scenarioId names the scenario file of a scenario run ('' for a template
    // run, which is what tells the kinds apart). trips is a copy of the
    // scenario's normalised trips taken at start, so the run stays bound to
    // the trips validated at start, like paths. trip is the 0-based index of
    // the current trip; it equals trips.length once the last trip is over.
    //
    // blocks lists the venture blocks of a template run, { at, ref, label,
    // from, to } each: at is the wave index of the block's row, ref and label
    // name the block, and from..to (to exclusive) are the block's trips in
    // trips, which then holds the trips of every block in row order. Each
    // entry is copied at start for the reason trips is: the run stays bound
    // to the blocks it was started with. leg is the wave index of the block
    // whose leg is in progress (null: none); see inLeg.
    function newRun(start) {
        var s = isPlainObject(start) ? start : {};
        var t = clock();
        return {
            id:          num(s.id) !== null ? s.id : t,
            templateId:  str(s.templateId),
            label:       str(s.label),
            adventure:   str(s.adventure),
            zoneId:      num(s.zoneId),
            // A copy: the run stays bound to the waves validated at start.
            paths:       isArray(s.paths) ? s.paths.slice(0) : [],
            loadoutPath: str(s.loadoutPath),
            generals:    isArray(s.generals) ? normGenerals(s.generals) :
                generalsFrom(s.loadoutKeys, s.loadoutNames, s.homeGrids),
            waveIndex:   count(s.waveIndex),
            speedBuff:   str(s.speedBuff),
            startBuffs:  strList(s.startBuffs),
            starAll:     s.starAll !== false,
            starCarriers: s.starCarriers === true,
            scenarioId:  str(s.scenarioId),
            trips:       isArray(s.trips) ? s.trips.slice(0) : [],
            trip:        count(s.trip),
            blocks:      normBlockList(s.blocks),
            leg:         num(s.leg),
            step:        isStep(s.step) ? s.step : S.WaveStep.Gate,
            status:      S.RunStatus.Running,
            since:       t,
            rounds:      0,
            cycles:      0,
            settleFrom:  null,
            settledAt:   null,
            blocker:     null,
            donors:      [],
            lines:       {},
            snapshot:    null,
            marks:       {},
            waitUntil:   null,
            popBase:     null,
            retrainSkip: null,
            resolve:     null,
            stuck:       null,
            pauseHome:   null,
            transit:     normTransit(s.transit),
            transitBase: isPlainObject(s.transitBase) ? normArmy(s.transitBase) : null,
            stopReason:  null,
            pause:       null
        };
    }

    // A new object per block entry; [] for anything but a list.
    function normBlockList(v) {
        var out = [];
        if (!isArray(v)) return out;
        for (var i = 0; i < v.length; i++) {
            var b = isPlainObject(v[i]) ? v[i] : {};
            out.push({ at: b.at, ref: b.ref, label: b.label, from: b.from, to: b.to });
        }
        return out;
    }

    // ---- Map record ---------------------------------------------------------

    // The record of no history: open null, so the first read dates a close.
    function emptyMaps() {
        return { open: null, closedAt: null, sentAt: null };
    }

    // The open entries of a loaded record: plain objects with a string name;
    // zoneId is a number or null.
    function openOf(v) {
        var out = [];
        for (var i = 0; i < v.length; i++) {
            var e = v[i];
            if (!isPlainObject(e) || typeof e.name !== 'string') continue;
            out.push({ name: e.name, zoneId: num(e.zoneId) });
        }
        return out;
    }

    // A record that is no plain object, or an open that is no list, is an
    // unknown history and waits from the first look, which is never less safe.
    function normMaps(v) {
        if (!isPlainObject(v)) return emptyMaps();
        return {
            open:     isArray(v.open) ? openOf(v.open) : null,
            closedAt: num(v.closedAt),
            sentAt:   num(v.sentAt)
        };
    }

    function maps() {
        return current().maps;
    }

    // A map time later than now (a clock set back, a hand-edited file) would
    // hold map starts until that time plus the gap. It is moved back to now
    // and saved, so the next start waits the full gap from here and never
    // longer. Saves only on a change, and never over a file that could not
    // be read.
    function clampMaps() {
        var rs = current();
        var m = rs.maps;
        var t = clock();
        var fixed = false;
        if (num(m.closedAt) !== null && m.closedAt > t) {
            m.closedAt = t;
            fixed = true;
        }
        if (num(m.sentAt) !== null && m.sentAt > t) {
            m.sentAt = t;
            fixed = true;
        }
        if (!fixed) return m;
        S.kernel.warn('adventures', 'map record held a time after now; the next map start waits ' +
            gapSeconds() + ' s from now');
        if (rs.fileUnread !== true) save();
        return m;
    }

    // The later of two times; a missing one gives way to the other.
    function later(a, b) {
        if (num(a) === null) return num(b);
        if (num(b) === null) return a;
        return a > b ? a : b;
    }

    // The zone id identifies a map; the name stands in when no id was read.
    function listHolds(list, e) {
        for (var i = 0; i < list.length; i++) {
            if (!list[i]) continue;
            if (e.zoneId !== null) {
                if (list[i].zoneId === e.zoneId) return true;
            } else if (String(list[i].name) === e.name) {
                return true;
            }
        }
        return false;
    }

    // The open set as one string, sorted, so a reorder is no change.
    function openKeys(open) {
        var out = [];
        if (!open) return null;
        for (var i = 0; i < open.length; i++) out.push(open[i].zoneId + '|' + open[i].name);
        out.sort();
        return out.join('\n');
    }

    // The log text reads the user's gap setting at call time, so a change
    // shows in the next line written.
    function gapSeconds() {
        return Math.round(S.modules.adventures.mapGapSeconds());
    }

    // Observes a successful read of the own adventures. A map the record had
    // open that the list no longer holds was closed, by a step or by hand,
    // and is dated now: the first read that lacks it is the earliest proof.
    // A read that wrongly lacks a still-open map dates a close too early,
    // which costs one more wait and never a send; the next read that lists
    // it puts it back. With no history the time of an earlier close is
    // unknown, so the first look counts as one. Saves only on a change, so a
    // status read costs no write, and never over a file that could not be
    // read, which may still hold a paused run.
    function seeOwn(list) {
        if (!isArray(list)) return false;
        var rs = current();
        var m = rs.maps;
        var t = clock();
        var before = m.closedAt;
        var oldKeys = openKeys(m.open);
        if (m.open === null) {
            m.closedAt = later(m.closedAt, t);
            S.kernel.log('adventures', 'no record of earlier maps; the next map start waits ' +
                gapSeconds() + ' s from now');
        } else {
            for (var i = 0; i < m.open.length; i++) {
                var e = m.open[i];
                if (listHolds(list, e)) continue;
                m.closedAt = t;
                S.kernel.log('adventures', 'map ' + e.name + ' (zone ' + e.zoneId +
                    ') no longer open; next map start waits ' + gapSeconds() + ' s');
            }
        }
        var open = [];
        for (var j = 0; j < list.length; j++) {
            if (!list[j]) continue;
            open.push({ name: String(list[j].name), zoneId: num(list[j].zoneId) });
        }
        m.open = open;
        if (m.closedAt === before && openKeys(open) === oldKeys) return false;
        if (rs.fileUnread === true) {
            if (!warnedUnread) {
                warnedUnread = true;
                S.kernel.warn('adventures', 'map record kept in memory: the run state file could not be read, ' +
                    'so it is not overwritten before Start or Stop');
            }
            return false;
        }
        save();
        return true;
    }

    // The one read of the own adventures for the module: it also feeds the
    // map record. null (unreadable) leaves the record as it is.
    function ownRead() {
        var list = S.core.adventures.own();
        if (list) seeOwn(list);
        return list;
    }

    // The Close step proved the run's map left the list, even when the
    // record never saw it open.
    function mapClosed() {
        current().maps.closedAt = clock();
        save();
    }

    // A map start that may not have settled is kept when its run goes: the
    // mark is its record while the run lives, the map record after. Seen or
    // not, the next start waits for the gap from it; for a seen and listed
    // map the later close counts anyway.
    function carryStart(rs) {
        var r = rs.run;
        var mk = r && isPlainObject(r.marks) ? r.marks[MAP_MARK] : null;
        if (!isPlainObject(mk) || num(mk.sentAt) === null) return;
        rs.maps.sentAt = later(rs.maps.sentAt, mk.sentAt);
    }

    // ---- Normalising a loaded file ------------------------------------------

    function normRequest(q) {
        if (!isPlainObject(q)) return null;
        var n = num(q.count);
        return {
            templateId: str(q.templateId),
            label:      str(q.label),
            adventure:  str(q.adventure),
            count:      n !== null && n >= 1 ? Math.floor(n) : 1,
            ended:      q.ended === true,
            requested:  num(q.requested),
            finished:   count(q.finished),
            queue:      normQueue(q.queue),
            quest:      typeof q.quest === 'string' && q.quest ? q.quest : null
        };
    }

    // The running copy of a queue. Entries that are no objects are dropped,
    // and a queue left without entries is no queue: the request then goes on
    // as the single series of its current entry. retrain and noMap stay the
    // strings they were; the queue store owns their values and its readers
    // fall back on its defaults.
    // The position a paused hand-over tried, or null when it names no entry.
    function normTried(v, length) {
        if (!isPlainObject(v)) return null;
        var index = count(v.index);
        return index < length ? { index: index, pass: count(v.pass) } : null;
    }

    function normQueue(v) {
        if (!isPlainObject(v)) return null;
        var entries = [];
        var list = isArray(v.entries) ? v.entries : [];
        for (var i = 0; i < list.length; i++) {
            var e = list[i];
            if (!isPlainObject(e)) continue;
            var c = num(e.count);
            entries.push({
                kind:       str(e.kind),
                id:         str(e.id),
                templateId: str(e.templateId),
                label:      str(e.label),
                adventure:  str(e.adventure),
                count:      c !== null && c >= 1 ? Math.floor(c) : 1
            });
        }
        if (!entries.length) return null;
        var w = num(v.width);
        return {
            id:      str(v.id),
            label:   str(v.label),
            entries: entries,
            index:   Math.min(count(v.index), entries.length - 1),
            loop:    v.loop === true,
            passes:  count(v.passes),
            pass:    count(v.pass),
            early:   v.early === true,
            retrain: str(v.retrain),
            noMap:   str(v.noMap),
            width:   w !== null && w >= 1 ? Math.floor(w) : 1,
            skip:    count(v.skip),
            tried:   normTried(v.tried, entries.length)
        };
    }

    function strings(v) {
        var out = [];
        if (!isArray(v)) return out;
        for (var i = 0; i < v.length; i++) {
            if (typeof v[i] === 'string') out.push(v[i]);
        }
        return out;
    }

    // The wave list of a run file: battle files (a plain path, or one flagged
    // optional) kept in their canonical form, every other entry through the
    // step registry's normaliser. An entry it refuses, or any object when the
    // bundle has no registry (a flagged wave included), cannot be run; it is
    // left out and bad is set, so the run pauses instead of running a list
    // whose indexes no longer match the one validated at start.
    function normPaths(v) {
        var out = [];
        var bad = false;
        if (!isArray(v)) return { paths: out, bad: false };
        var st = stepsOf();
        for (var i = 0; i < v.length; i++) {
            var wave = st && st.normWave ? st.normWave(v[i]) :
                (typeof v[i] === 'string' ? v[i] : null);
            if (wave !== null) {
                out.push(wave);
                continue;
            }
            var item = st && st.normItem ? st.normItem(v[i]) : null;
            if (item) out.push(item);
            else bad = true;
        }
        return { paths: out, bad: bad };
    }

    // The loadout set of a run file written before the general list: only
    // true values count, null when there is no set at all.
    function normKeys(v) {
        if (!isPlainObject(v)) return null;
        var out = {};
        for (var k in v) {
            if (has(v, k) && v[k] === true) out[k] = true;
        }
        return out;
    }

    // Some marks carry one more field: a "part:" mark `taken`, what its grid has
    // taken of the item so far; an apply mark `notSent` and `notSentAt`, the sends
    // that made no host call and when the last one was; a "revisit:" mark `count`;
    // a "short:" mark `text`; the map mark `stock`, the map stock read before its
    // send, which tells a started map from a lost packet after a restart; a make:
    // mark `count`, `stock` and `queued`: the items its orders still owe and the
    // star-menu stock and queued items read for the plan before its send, so a
    // reload still counts an order on its way. Each is kept only when of its
    // type, so every other line keeps its shape.
    function normLines(v) {
        var out = {};
        if (!isPlainObject(v)) return out;
        for (var k in v) {
            if (!has(v, k) || !isPlainObject(v[k])) continue;
            out[k] = {
                sentAt:   num(v[k].sentAt),
                seen:     v[k].seen === true,
                sentOnce: v[k].sentOnce === true
            };
            var tk = num(v[k].taken);
            if (tk !== null) out[k].taken = tk;
            var ns = num(v[k].notSent);
            if (ns !== null) out[k].notSent = ns;
            var nsa = num(v[k].notSentAt);
            if (nsa !== null) out[k].notSentAt = nsa;
            var ct = num(v[k].count);
            if (ct !== null) out[k].count = ct;
            var sk = num(v[k].stock);
            if (sk !== null) out[k].stock = sk;
            var qd = num(v[k].queued);
            if (qd !== null) out[k].queued = qd;
            if (typeof v[k].text === 'string') out[k].text = v[k].text;
        }
        return out;
    }

    // Grid targets are numbers and generals are names; either may be absent.
    function scalar(v) {
        return typeof v === 'string' || num(v) !== null ? v : null;
    }

    function normBlocker(b) {
        if (!isPlainObject(b)) return null;
        return { key: str(b.key), general: scalar(b.general), target: scalar(b.target), reason: str(b.reason) };
    }

    function normPause(p) {
        if (!isPlainObject(p)) return null;
        var step = liveStep(p.step);
        return {
            reason:  isValue(S.RunPause, p.reason) ? p.reason : S.RunPause.NotObserved,
            message: str(p.message),
            step:    isStep(step) ? step : null,
            wave:    num(p.wave),
            general: scalar(p.general),
            target:  scalar(p.target),
            at:      num(p.at)
        };
    }

    // A zone trip with a phase the code does not know cannot be continued, so
    // it is dropped and the step simply runs again.
    function normResolve(v) {
        if (!isPlainObject(v) || !isValue(ResolvePhase, v.phase)) return null;
        return { phase: v.phase, at: num(v.at) };
    }

    // A trip home without its start time cannot be bounded, so it is dropped.
    function normPauseHome(v) {
        if (!isPlainObject(v) || num(v.since) === null) return null;
        return {
            reason: isValue(S.RunPause, v.reason) ? v.reason : S.RunPause.NotObserved,
            since:  v.since,
            sentAt: num(v.sentAt),
            visits: count(v.visits)
        };
    }

    function normStuck(v) {
        if (!isPlainObject(v) || !isStep(v.step)) return null;
        return { step: v.step, wave: count(v.wave), trips: count(v.trips), refreshed: v.refreshed === true };
    }

    // A pause raised on load never travels home, so any trip read from the
    // file goes with it.
    function filePause(r, reason, message) {
        r.status = S.RunStatus.Paused;
        r.pauseHome = null;
        r.pause = {
            reason:  reason,
            message: message,
            step:    r.step,
            wave:    r.waveIndex + 1,
            general: null,
            target:  null,
            at:      clock()
        };
    }

    function isIndex(v) {
        return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0;
    }

    // Pure. The venture blocks of a run file, checked against the run's trip
    // and wave counts: rows in ascending order, each with its own trip range
    // after the one before. The ref is not resolved: the run keeps the trips
    // it was started with. Returns the copy, or null for any bad entry.
    function normBlocks(v, tripCount, pathCount) {
        if (!isArray(v)) return null;
        var out = [];
        for (var i = 0; i < v.length; i++) {
            var b = v[i];
            if (!isPlainObject(b) || !isIndex(b.at) || b.at >= pathCount) return null;
            if (typeof b.ref !== 'string' || b.ref === '' || typeof b.label !== 'string') return null;
            if (!isIndex(b.from) || !isIndex(b.to) || b.from >= b.to || b.to > tripCount) return null;
            var prev = out.length ? out[out.length - 1] : null;
            if (prev && (b.at <= prev.at || b.from < prev.to)) return null;
            out.push({ at: b.at, ref: b.ref, label: b.label, from: b.from, to: b.to });
        }
        return out;
    }

    // Returns { run, repaired }. repaired lists what was changed, for the log.
    // The run is built on newRun(), every field the file has is copied over,
    // and then each known field is normalised; a field without a normaliser
    // still round-trips. A file without its generals loads with none, and the
    // repair below turns that into a WaveFile pause.
    //
    // The trips of a scenario run go through the scenario file's own
    // normaliser, read at call time. Trips it refuses (or a bundle without it)
    // cannot be run, so the run pauses until the user starts it again. The
    // template step entries of paths go through the step registry the same
    // way (normPaths).
    //
    // A template run with venture blocks carries the blocks' trips, so they
    // take the same normaliser; its blocks are checked by normBlocks. Bad
    // blocks, bad trips under them or a leg that names no block cannot be
    // walked safely, so the run drops its blocks and pauses until the user
    // starts it again.
    function normRun(v) {
        if (!isPlainObject(v)) return { run: null, repaired: [] };
        var repaired = [];
        var scenarioId = str(v.scenarioId);
        var wantBlocks = isArray(v.blocks) && v.blocks.length > 0;
        var trips = [];
        var badTrips = false;
        if (scenarioId !== '' || wantBlocks) {
            var sc = S.modules.adventures.scenarios;
            var norm = sc && sc.normTrips ? sc.normTrips(v.trips) : null;
            if (isArray(norm)) trips = norm;
            else badTrips = true;
        }
        var paths = normPaths(v.paths);
        var blocks = [];
        var badBlocks = false;
        if (wantBlocks) {
            var nb = badTrips ? null : normBlocks(v.blocks, trips.length, paths.paths.length);
            if (nb) blocks = nb;
            else badBlocks = true;
            // Trips that only served the dropped blocks are not the scenario's.
            if (scenarioId === '') badTrips = false;
        }
        var leg = null;
        if (v.leg !== undefined && v.leg !== null && !badBlocks) {
            for (var bi = 0; bi < blocks.length; bi++) {
                if (blocks[bi].at === v.leg) leg = v.leg;
            }
            if (leg === null) badBlocks = true;
            if (badBlocks) blocks = [];
        }
        // A file from before the general list holds the loadout maps instead;
        // their keys and values become the list, and the next save writes
        // only the list. A file with neither has lost its generals.
        var generals = normGenerals(v.generals);
        if (generals === null) {
            var legacyKeys = normKeys(v.loadoutKeys);
            if (legacyKeys !== null) generals = generalsFrom(legacyKeys, v.loadoutNames, v.homeGrids);
        }
        var noGenerals = generals === null;
        if (noGenerals) generals = [];
        var facts = {
            id:          num(v.id) !== null ? v.id : 0,
            templateId:  str(v.templateId),
            label:       str(v.label),
            adventure:   str(v.adventure),
            zoneId:      num(v.zoneId),
            paths:       paths.paths,
            loadoutPath: str(v.loadoutPath),
            generals:    generals,
            waveIndex:   count(v.waveIndex),
            speedBuff:   str(v.speedBuff),
            startBuffs:  strList(v.startBuffs),
            starAll:     v.starAll !== false,
            starCarriers: v.starCarriers === true,
            scenarioId:  scenarioId,
            trips:       trips,
            trip:        count(v.trip),
            blocks:      blocks,
            leg:         leg
        };
        var r = newRun(facts);
        var k;
        for (k in r) {
            if (has(r, k) && has(v, k)) r[k] = v[k];
        }
        var since = num(v.since);
        r.step       = v.step;
        r.status     = v.status;
        r.since      = since !== null ? since : clock();
        r.rounds     = count(v.rounds);
        r.cycles     = count(v.cycles);
        r.settleFrom = v.settleFrom === S.WaveStep.Position || v.settleFrom === S.WaveStep.Reach ? v.settleFrom : null;
        r.settledAt  = num(v.settledAt);
        r.blocker    = normBlocker(v.blocker);
        r.donors     = strings(v.donors);
        r.lines      = normLines(v.lines);
        r.snapshot   = normArmy(v.snapshot);
        r.marks      = normLines(v.marks);
        r.waitUntil  = num(v.waitUntil);
        r.popBase    = num(v.popBase);
        r.retrainSkip = isArray(v.retrainSkip) ? strList(v.retrainSkip) : null;
        r.resolve    = normResolve(v.resolve);
        r.stuck      = normStuck(v.stuck);
        r.pauseHome  = normPauseHome(v.pauseHome);
        r.transit    = normTransit(v.transit);
        r.transitBase = isPlainObject(v.transitBase) ? normArmy(v.transitBase) : null;
        r.stopReason = typeof v.stopReason === 'string' && v.stopReason ? v.stopReason : null;
        r.pause      = normPause(v.pause);
        for (k in facts) {
            if (has(facts, k)) r[k] = facts[k];
        }
        if (liveStep(r.step) !== r.step) {
            repaired.push('retired step ' + r.step + ' -> ' + RETIRED_STEPS[r.step]);
            r.step = liveStep(r.step);
        }
        if (!isStep(r.step)) {
            repaired.push('unknown step ' + String(r.step) + ' -> Gate');
            r.step = S.WaveStep.Gate;
        }
        // A finished run takes no trip; only a running or paused one goes on.
        if (r.resolve && r.status !== S.RunStatus.Running && r.status !== S.RunStatus.Paused) r.resolve = null;
        if (!isValue(S.RunStatus, r.status)) {
            repaired.push('unknown status ' + String(r.status) + ' -> Paused');
            filePause(r, S.RunPause.NotObserved, 'state file had an unknown status');
        }
        if (noGenerals) {
            repaired.push('no loadout keys -> Paused');
            filePause(r, S.RunPause.WaveFile, 'state file has no loadout keys; Stop and start the run again');
        }
        if (badTrips) {
            repaired.push('bad scenario trips -> Paused');
            filePause(r, S.RunPause.WaveFile, 'state file has no valid scenario trips; Stop and start the run again');
        }
        if (badBlocks) {
            repaired.push('bad venture blocks -> Paused');
            filePause(r, S.RunPause.WaveFile, 'state file has bad venture blocks; Stop and start the run again');
        }
        if (paths.bad) {
            repaired.push('bad template steps -> Paused');
            filePause(r, S.RunPause.WaveFile,
                'state file has a template step this build cannot run; Stop and start the run again');
        }
        if (r.status === S.RunStatus.Paused && !r.pause) {
            repaired.push('paused without a reason');
            filePause(r, S.RunPause.NotObserved, 'state file had no pause reason');
        }
        // The trip home belongs to a pause still in place; a run that is no
        // longer paused has none.
        if (r.pauseHome && (r.status !== S.RunStatus.Paused || !r.pause)) r.pauseHome = null;
        return { run: r, repaired: repaired };
    }

    // Reads the file once per client session. Missing file: nothing stored.
    // Unreadable, unparsable or another version: warn and start empty. Such a
    // file is left as it is until Start or Stop writes it (fileUnread): it may
    // hold a paused run that a transient read error, a hand edit or a newer
    // build kept from this session, and an automatic write would destroy it.
    // A file without maps (or with a bad one) loads as an unknown history.
    function load() {
        var rs = current();
        if (rs.loaded === true) return false;
        rs.loaded = true;
        var path = filePath();
        if (!path) return false;
        var r = S.kernel.files.readText(path);
        if (!r.ok) {
            rs.fileUnread = r.error !== S.FileError.Missing;
            if (rs.fileUnread) S.kernel.warn('adventures', 'run state not read:', r.message);
            return false;
        }
        var data;
        try {
            data = JSON.parse(r.text);
        } catch (e) {
            rs.fileUnread = true;
            S.kernel.warn('adventures', 'run state file is not valid JSON, starting empty:', e);
            return false;
        }
        if (!isPlainObject(data) || data.version !== FILE_VERSION) {
            rs.fileUnread = true;
            S.kernel.warn('adventures', 'run state file has version', isPlainObject(data) ? data.version : '?',
                ', expected', FILE_VERSION, '; starting empty');
            return false;
        }
        rs.fileUnread = false;
        var n = normRun(data.run);
        rs.request = normRequest(data.request);
        rs.run = n.run;
        rs.maps = normMaps(data.maps);
        resetMemory(rs);
        if (n.repaired.length) {
            S.kernel.warn('adventures', 'run state repaired on load:', n.repaired.join('; '));
            save();
        }
        if (rs.run) S.kernel.log('adventures', 'run state loaded:', status());
        refresh();
        return true;
    }

    // ---- Transitions ------------------------------------------------------

    // The only writer of run.step. A new step starts with no action round
    // unless opts.keepRounds carries the round over (Load -> Verify, and
    // Attack -> Confirm, which reads the round's results). Going to the same
    // step re-enters it with fresh rounds and a fresh start time. Every step
    // change drops the waiting deadline and the busy wait; a waiting step sets
    // its own. A step change also ends any zone trip, while the trip count
    // lasts as long as the run stays at the same wave or series step.
    //
    // A series step the run kind switches off gives way to the next row of the
    // table, as often as needed; the log line names the skipped steps and all
    // else applies to the step the run lands on. The last row is used by both
    // kinds, so the skip always ends on a step. Wave steps are not in the
    // table and are never skipped.
    function go(step, why, opts) {
        var rs = current();
        var r = rs.run;
        if (!r) return false;
        if (!isStep(step)) {
            S.kernel.warn('adventures', 'not a run step:', step);
            return false;
        }
        var skipped = [];
        var i = stepIndex(step);
        while (i >= 0 && i + 1 < RUN_STEPS.length && kindOff(r, RUN_STEPS[i][5])) {
            skipped.push(RUN_STEPS[i][0]);
            i++;
        }
        if (skipped.length) step = RUN_STEPS[i][1];
        var note = why ? String(why) : '';
        if (skipped.length) note += (note ? '; ' : '') + 'skipped ' + skipped.join(', ');
        var from = r.step;
        // Leaving a wave keeps the wave in the log line (wave 3/3: Confirm ->
        // PackStar); otherwise the line names where the run now is.
        var where = isWaveStep(from) ? labelOf(from) : labelOf(step);
        r.step = step;
        r.resolve = null;
        if (r.stuck && !sameStuck(r, step)) r.stuck = null;
        r.since = clock();
        r.waitUntil = null;
        rs.busy = null;
        if (!(opts && opts.keepRounds)) {
            r.rounds = 0;
            rs.round = null;
        }
        r.settledAt = null;
        // Gate re-reads the wave file, so an edit made during a pause is seen.
        if (step === S.WaveStep.Gate) rs.cache = null;
        S.kernel.log('adventures', where + ': ' + stepName(from) + ' -> ' +
            stepName(step) + (note ? ' (' + note + ')' : ''));
        save();
        refresh();
        return true;
    }

    // Starts the leg of the venture block whose row the run is on: the run
    // walks the scenario rows from step for the block's trips. A trip index
    // outside the block (a fresh leg) starts at its first trip; one inside
    // (a leg re-entered after a restart) is kept. A row without its block in
    // this run cannot be walked and pauses the run.
    function enterLeg(r, step, why) {
        var b = blockAt(r, r.waveIndex);
        if (!b) {
            pause(S.RunPause.WaveFile,
                stepText(r) + ': its venture block is not in this run; Stop and start the run again');
            return false;
        }
        r.leg = r.waveIndex;
        if (r.trip < b.from || r.trip >= b.to) r.trip = b.from;
        return go(step, why);
    }

    // Ends the leg: its trips count as done, and the run re-enters the
    // block's row at Gate, where the row sees itself done and moves on.
    function endLeg(r, why) {
        var b = legOf(r);
        if (b) r.trip = b.to;
        r.leg = null;
        return go(S.WaveStep.Gate, why);
    }

    // Plays the pause sound. The sound core is read at call time and may be
    // missing from a bundle; a sound is a nicety, so nothing it throws may
    // stop the pause itself.
    function playSound() {
        var snd = S.core.sound;
        if (!snd || !snd.alert) return;
        try {
            snd.alert();
        } catch (e) {
            S.kernel.log('adventures', 'pause sound failed:', e);
        }
    }

    // The trip home for a new pause, or null. Read at call time: pausehome.js
    // loads after this file. A fault here must never break the pause itself.
    function armHome(reason) {
        try {
            var ph = S.modules.adventures.pauseHome;
            return ph && ph.arm ? ph.arm(reason) : null;
        } catch (e) {
            S.kernel.error('adventures', 'pause home arm threw:', e);
            return null;
        }
    }

    // info: { general, target }, both optional. Dropping the round makes any
    // callback still in flight a no-op.
    //
    // Every pause the run raises, a problem or a planned Pause step, plays
    // the pause sound, so the user hears that the run needs him. The user's
    // own Pause plays none: he is at the screen. A paused run loaded from the
    // file or repaired on load does not come through here and stays silent.
    //
    // pause.wave holds the entry index + 1. It equals the wave number only
    // for a list without template step entries; nothing reads it, and it
    // stays in the file format as it was.
    //
    // A running run that pauses on a problem away from home may arm one trip
    // home (pausehome.js, when the setting is on). A pause on a run that is
    // already paused arms nothing, so each pause gets one attempt.
    function pause(reason, message, info) {
        var rs = current();
        var r = rs.run;
        if (!r) return false;
        info = info || {};
        var wasPaused = r.status === S.RunStatus.Paused;
        r.status = S.RunStatus.Paused;
        r.pause = {
            reason:  reason,
            message: str(message),
            step:    r.step,
            wave:    r.waveIndex + 1,
            general: scalar(info.general),
            target:  scalar(info.target),
            at:      clock()
        };
        if (!wasPaused) r.pauseHome = armHome(reason);
        rs.round = null;
        rs.busy = null;
        var who = '';
        if (r.pause.general !== null) who += ' general ' + r.pause.general;
        if (r.pause.target !== null) who += ' target ' + r.pause.target;
        S.kernel.warn('adventures', 'run paused at ' + pausePlace(r) + ': ' +
            nameOf(S.RunPause, reason) + ': ' + r.pause.message + who);
        save();
        S.kernel.ui.notify('Adventure run paused at ' + pausePlace(r) + ': ' + r.pause.message);
        if (reason !== S.RunPause.User) playSound();
        refresh();
        return true;
    }

    // Clears sentAt of every unseen record of a lines or marks map and
    // returns their names. sentOnce stays: it records that a packet went out
    // at some time, so a camp that is gone after the resume can be counted as
    // beaten by that attack instead of unreachable. keep optionally names
    // records that are never cleared.
    function clearUnseen(recs, keep) {
        var cleared = [];
        if (!isPlainObject(recs)) return cleared;
        for (var k in recs) {
            if (!has(recs, k) || !isPlainObject(recs[k])) continue;
            if (keep && keep.indexOf(k) >= 0) continue;
            if (!recs[k].seen && recs[k].sentAt !== null && recs[k].sentAt !== undefined) {
                recs[k].sentAt = null;
                cleared.push(k);
            }
        }
        return cleared;
    }

    // Enters the current step again: a wave step restarts its wave at Gate, a
    // series step starts over with fresh rounds. The Settle blocker and the
    // settle cycle count belong to the left attempt, so they go too; otherwise
    // a stale blocker keeps every later short wait on the fast poll.
    function reenter(why) {
        var r = current().run;
        if (!r) return false;
        r.blocker = null;
        r.settleFrom = null;
        r.cycles = 0;
        return go(isWaveStep(r.step) ? S.WaveStep.Gate : r.step, why);
    }

    // The user has looked at the game: a line or order that was sent but
    // never seen may be sent again. The step itself is entered again through
    // reenter(); resume adds the reset of the unseen send markers.
    function resume() {
        var rs = current();
        var r = rs.run;
        if (!r || r.status !== S.RunStatus.Paused) return false;
        var lines = clearUnseen(r.lines);
        // A second map start within the game's gap is punished, and an unseen
        // start may have opened the map, so its mark stays and the map step
        // decides from the game alone.
        var marks = clearUnseen(r.marks, [MAP_MARK]);
        var mm = isPlainObject(r.marks) ? r.marks[MAP_MARK] : null;
        if (isPlainObject(mm) && !mm.seen && num(mm.sentAt) !== null) {
            S.kernel.log('adventures', 'resume: map start marker kept; a map start is never sent twice');
        }
        if (lines.length) {
            S.kernel.log('adventures', 'resume: sent marker cleared for unseen lines', lines.join(', '));
        }
        if (marks.length) {
            S.kernel.log('adventures', 'resume: sent marker cleared for unseen orders', marks.join(', '));
        }
        r.pause = null;
        // The user looked, so a trip in progress and the trips counted so far
        // are no longer needed: the step starts over as if new. The trip home
        // of the pause ends too; a later problem pause arms a fresh one.
        r.resolve = null;
        r.pauseHome = null;
        r.stuck = null;
        r.status = S.RunStatus.Running;
        return reenter('resumed');
    }

    function clear() {
        var rs = current();
        carryStart(rs);
        rs.request = null;
        rs.run = null;
        resetMemory(rs);
        save();
        refresh();
        syncMenu();
        return true;
    }

    // Stores a new request and run (run may be null for a request only) and
    // persists both.
    function begin(request, r) {
        var rs = current();
        carryStart(rs);
        rs.request = request;
        rs.run = r;
        resetMemory(rs);
        save();
        refresh();
        syncMenu();
        return true;
    }

    // The queue was dropped without a run change (a script reload resets the
    // queue; a cancelled replace cancels the queued entries). A round whose
    // attempt was in the queue would then wait for a result that never comes,
    // so the next step starts a fresh round from the observed game.
    function dropRound(why) {
        var rs = current();
        if (rs.round === null || rs.round === undefined) {
            rs.round = null;
            return false;
        }
        rs.round = null;
        S.kernel.log('adventures', 'action round dropped' + (why ? ' (' + why + ')' : ''));
        return true;
    }

    // module.js brackets each step pass with these two: a pass that did not
    // keep the busy wait going ended it, whatever the reason.
    function passBegins() {
        if (firstPass === null) firstPass = clock();
        current().busySeen = false;
    }

    function passEnds() {
        var rs = current();
        if (!rs.busySeen) rs.busy = null;
    }

    // How long ago the first step pass of this instance ran, when it took
    // over a run from an earlier instance; null otherwise (a fresh client, or
    // no pass yet). Steps that place generals hold on it until orders the
    // earlier instance sent can show.
    function takeoverAge() {
        return tookOver && firstPass !== null ? clock() - firstPass : null;
    }

    // Ends the series: the run stays as Done, so Resume refuses it and Stop
    // run clears it.
    function finish(r, rs) {
        r.status = S.RunStatus.Done;
        r.pause = null;
        rs.round = null;
        rs.cache = null;
        save();
        refresh();
        // This runs inside plan(), which may not rebuild a menu. A hide only moves
        // the item out of the bar, so no rebuild comes from the tick.
        syncMenu();
    }

    // The series is done: every requested run has finished.
    function done() {
        var rs = current();
        var r = rs.run;
        if (!r) return false;
        S.kernel.log('adventures', 'series done: ' + r.label + ' (' + finishedRuns() + ' run(s))');
        finish(r, rs);
        S.kernel.ui.notify('Adventure series done: ' + r.label + '.');
        return true;
    }

    // The series cannot go on: a later run would start short of troops. It
    // ends as Done with the reason kept, so the menu and the status line say
    // why and what to change before the next start. The step is named before
    // the run ends, while it still says where the run stood.
    function stop(message) {
        var rs = current();
        var r = rs.run;
        if (!r) return false;
        var lbl = label();
        var why = str(message);
        r.stopReason = why;
        finish(r, rs);
        S.kernel.warn('adventures', 'series stopped at ' + lbl + ' after ' + finishedRuns() + ' run(s): ' + why);
        S.kernel.ui.notify('Adventure series stopped: ' + why);
        return true;
    }

    // ---- Travelling troops --------------------------------------------------

    // The live entries still on the way: not past their end time and not
    // empty, on the clock of the run.
    function pendingEntries(r) {
        var out = [];
        var list = r && isArray(r.transit) ? r.transit : [];
        var t = clock();
        for (var i = 0; i < list.length; i++) {
            var e = list[i];
            if (e && e.until > t && S.core.army.total(e.army) > 0) out.push(e);
        }
        return out;
    }

    // The troops on the way home: { army, entries }, with copies of the
    // pending entries and their sum, so a caller cannot change the record.
    function transit(r) {
        var live = pendingEntries(r);
        var entries = [];
        var army = {};
        for (var i = 0; i < live.length; i++) {
            entries.push({ from: live[i].from, army: S.core.army.add(live[i].army), until: live[i].until });
            army = S.core.army.add(army, live[i].army);
        }
        return { army: army, entries: entries };
    }

    // Records what one run left on its island. A repeated exit of the same
    // run replaces its entry, so the same troops are never counted twice.
    // No save: the caller's step change saves.
    function noteTransit(r, army, until) {
        if (!r) return false;
        var kept = [];
        var list = isArray(r.transit) ? r.transit : [];
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].from !== r.id) kept.push(list[i]);
        }
        if (S.core.army.total(army) > 0) kept.push({ from: r.id, army: S.core.army.add(army), until: until });
        r.transit = kept;
        return true;
    }

    function byUntil(a, b) {
        return a.until - b.until;
    }

    // Retires travelling troops seen at home. owned is the home count
    // ({ unit: n }: free pool, generals and queue) of each travelling unit.
    // A rise against transitBase, the count of the last read where only a
    // landing could raise it, is taken as landed troops, up to what is
    // pending, and comes off the entries that end first. The base rises by
    // the same amount, so a second call with the same count lands nothing,
    // and a reload between the change and its save stays consistent because
    // entries and base are written together. The live entries are changed,
    // not the copies transit() hands out. Returns the landed map ({}: none).
    // No save: the caller's step change saves.
    function landTransit(r, owned) {
        var landed = {};
        if (!r) return landed;
        var have = isPlainObject(owned) ? owned : {};
        var pend = transit(r).army;
        var units = [];
        var u;
        for (u in pend) {
            if (has(pend, u)) units.push(u);
        }
        if (!units.length) {
            r.transitBase = null;
            return landed;
        }
        units.sort();
        var i;
        if (!isPlainObject(r.transitBase)) {
            var first = {};
            for (i = 0; i < units.length; i++) {
                if (num(have[units[i]]) !== null) first[units[i]] = have[units[i]];
            }
            r.transitBase = first;
            return landed;
        }
        var base = r.transitBase;
        var live = pendingEntries(r).sort(byUntil);
        for (i = 0; i < units.length; i++) {
            u = units[i];
            if (num(have[u]) === null) continue;
            if (num(base[u]) === null) {
                base[u] = have[u];
                continue;
            }
            var rise = have[u] - base[u];
            if (rise <= 0) continue;
            var land = Math.min(rise, pend[u]);
            var left = land;
            for (var j = 0; j < live.length && left > 0; j++) {
                var n = live[j].army[u];
                if (!(n > 0)) continue;
                var take = Math.min(left, n);
                if (n - take > 0) live[j].army[u] = n - take;
                else delete live[j].army[u];
                left -= take;
            }
            base[u] += land;
            landed[u] = land;
        }
        var kept = [];
        for (i = 0; i < r.transit.length; i++) {
            if (S.core.army.total(r.transit[i].army) > 0) kept.push(r.transit[i]);
        }
        r.transit = kept;
        return landed;
    }

    // A script reload always resets the queue, while the module namespace and
    // its runState survive; the round of the old bundle refers to attempts
    // that no longer exist.
    current().round = null;

    // The run of the old bundle survives a script reload with runState, so a
    // run started before the general list carries the loadout maps instead.
    // It is converted once here, so the accessors only ever see the list; the
    // next save writes the new shape.
    function upgradeMemory(rs) {
        var r = rs.run;
        if (!isPlainObject(r) || isArray(r.generals)) return;
        r.generals = generalsFrom(r.loadoutKeys, r.loadoutNames, r.homeGrids);
        delete r.loadoutKeys;
        delete r.loadoutNames;
        delete r.homeGrids;
        S.kernel.log('adventures', 'run state: general list built from the run kept in memory');
    }

    upgradeMemory(current());

    S.modules.adventures.state = {
        FILE_VERSION:  FILE_VERSION,
        BUSY_FAST_MS:  BUSY_FAST_MS,
        MAP_MARK:      MAP_MARK,
        maps:          maps,
        clampMaps:     clampMaps,
        seeOwn:        seeOwn,
        ownRead:       ownRead,
        mapClosed:     mapClosed,
        current:       current,
        run:           run,
        load:          load,
        newRun:        newRun,
        generalsFrom:  generalsFrom,
        generalKeys:   generalKeys,
        generalOf:     generalOf,
        keySet:        keySet,
        nameMap:       nameMap,
        homeGrid:      homeGrid,
        setHomeGrid:   setHomeGrid,
        begin:         begin,
        save:          save,
        go:            go,
        pause:         pause,
        resume:        resume,
        reenter:       reenter,
        ResolvePhase:  ResolvePhase,
        tripAllowed:   tripAllowed,
        sameStuck:     sameStuck,
        clear:         clear,
        dropRound:     dropRound,
        passBegins:    passBegins,
        passEnds:      passEnds,
        takeoverAge:   takeoverAge,
        done:          done,
        stop:          stop,
        transit:       transit,
        noteTransit:   noteTransit,
        landTransit:   landTransit,
        now:           now,
        nameOf:        nameOf,
        status:        status,
        title:         title,
        finishedRuns:  finishedRuns,
        requestedRuns: requestedRuns,
        waveLabel:     waveLabel,
        label:         label,
        stepName:      stepName,
        stepText:      stepText,
        position:      position,
        stepRows:      stepRows,
        optionOff:     optionOff,
        menuOff:       menuOff,
        isScenario:    isScenario,
        kindOff:       kindOff,
        scenarioOnly:  scenarioOnly,
        inLeg:         inLeg,
        legOf:         legOf,
        blockAt:       blockAt,
        legTrip:       legTrip,
        blockTrip:     blockTrip,
        enterLeg:      enterLeg,
        endLeg:        endLeg,
        tripLabel:     tripLabel,
        isStep:        isStep,
        settled:       settled,
        queueAt:       queueAt,
        queueNext:     queueNext,
        queueTarget:   queueTarget,
        queueTried:    queueTried,
        queueSkipPast: queueSkipPast,
        enterEntry:    enterEntry,
        isWaveStep:    isWaveStep,
        partOf:        partOf,
        readyOn:       readyOn,
        viewHint:      viewHint,
        waitsLong:     waitsLong,
        busyOf:        busyOf
    };

}(Steward));
