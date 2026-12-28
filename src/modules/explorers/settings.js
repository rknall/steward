/*
 * Default settings for the explorers module.
 *
 * Stores per-explorer task assignments under steward.explorers.
 * The shape is:
 *
 *   {
 *     enabled:       true,
 *     overrides:     { '<explorer name>': 'TaskExplorerShort', ... },
 *     kinds:         { '<GetType>': { tasks: ['TaskExplorerLong', ...],
 *                                     events: true|false }, ... },
 *     dispatchDelay: QUEUE_ACTION_GAP_MS (1500), // ms between queued sends
 *     mode:          'ModeAuto' | 'ModeTemplate',  // S.SpecialistMode
 *     template:      null | { file: 'explTemplate.txt', at: <epoch ms>,
 *                             entries: { '<uidKey>': { key: '1402_0',
 *                                                      task: 'TaskExplorer...',
 *                                                      name: '<name at import>' } } }
 *   }
 *
 * `kinds` restricts every explorer of one kind (host GetType, as a string
 * key) to an allowed set of searches; core/specialists.chooseTask picks
 * one of them per explorer. `tasks: []` is an explicit Auto (also turns a
 * suggested set off); a missing key means no setting. `events: false`
 * leaves the kind on the normal routing while a treasure event drops
 * items. A by-name override still wins over its kind's set.
 *
 * `template` is a client explorer template (the F3 per-explorer file),
 * imported once and stored keyed by the explorer's uniqueID key, with the
 * task as an ExplorerTask enum value rather than the client's "t,s"
 * string. Its entries are used only in mode Template, after a by-name
 * override and before the kind sets, and pause while a treasure event
 * drops items. `file` is the base name only, never a user path.
 *
 * Naming the override map by explorer NAME (not by GetType) is intentional:
 *   - The host's mainSettings.explDefTaskByType uses GetType keys, but
 *     names are friendlier for users editing settings.json by hand.
 *   - core/specialists.pickTask already consults the host's by-type map
 *     as the first precedence step (off-event always; during a treasure
 *     event only with eventBeatsHostDefault off). This module's by-name
 *     overrides are applied AFTER pickTask returns, before dispatch. So a user can
 *     either set defaults globally via the host's UI or override
 *     per-explorer here.
 */

(function (S) {

    if (!S.modules.explorers) S.modules.explorers = {};

    S.modules.explorers.defaultSettings = {
        enabled:       false,        // off by default — must be explicitly turned on
        overrides:     {},           // { 'Snowy Explorer': 'TaskExplorerShort', ... }
        // Allowed searches per explorer kind, keyed by GetType string:
        // { '<GetType>': { tasks: [ExplorerTask, ...], events: bool } }.
        // tasks: [] = explicit Auto. Always written as a whole map, since a
        // saved top-level key replaces the default whole.
        kinds:         {},
        // Delay between dispatch actions. Match the kernel's default queue
        // gap so a roster of 300 explorers takes ~7-8 minutes rather than
        // 25. The kernel still pace-protects against server flooding.
        dispatchDelay: S.kernel.TIMEOUTS.QUEUE_ACTION_GAP_MS,
        // When a treasure event is in its `_Content` phase, force every
        // owned explorer onto a treasure dispatch — including ones whose
        // trait would otherwise lean toward adventure (Royal, Love Struck,
        // Keener, Nora). Implementation in core/specialists.biasFromTrait
        // adds a large constant to the treasure score; nothing about the
        // host's trait/skill objects is mutated. Off → trait bias picks
        // the family even during events.
        forceTreasureOnEvents: true,
        // While the force above is active, event treasure searches also win
        // over the host's per-type default task (mainSettings.explDefTaskByType).
        // On by default; off lets that host default win during events, as
        // before. Has no effect while forceTreasureOnEvents is off.
        eventBeatsHostDefault: true,
        // Default dispatch task for explorers that don't have a per-type
        // trait recommending something specific (vanilla Explorer,
        // Experienced Explorer, off-event Fluffy Butte). Outside events, a
        // treasure search here also applies to treasure-trait explorers that
        // have learned no skill search. Stored as an
        // ExplorerTask enum value (see kernel/15_enums.js). Null falls
        // back to the longest treasure search the player level allows (the
        // "rule of thumb: longer is better off-event" baseline). A stored
        // task above the player level is ignored. Honours all subtask choices —
        // treasure or adventure — so users can route vanilla explorers
        // to adventures if they prefer.
        defaultTask: null,
        // Auto picks every task; Template first sends each explorer the
        // task its imported template entry names. A stored value that is
        // not a SpecialistMode reads as Auto.
        mode:          S.SpecialistMode.Auto,
        // Always written whole, like `kinds`, so a re-import never keeps
        // entries of the previous file.
        template:      null
    };

}(Steward));
