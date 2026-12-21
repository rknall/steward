/*
 * Specialist library.
 *
 * Steward classifies generals vs carriers itself — the host engine collapses
 * them to raw type 0 and a Carrier "looks like" a General until you check
 * whether it can attack. The classify() implementation is provisional:
 * capability-flag first, capacity-threshold (>330) fallback. P2 SPIKE: this
 * needs validation against the live client; document the chosen mechanism in
 * docs/CORE_USAGE.md once confirmed.
 *
 * Modules consult these helpers and never compare against bare strings —
 * always use Steward.SpecialistType.* / Steward.SpecialistStatus.* enums.
 *
 * Two kinds of list reader live here. The legacy ones (all, byType, explorers,
 * geologists, fighterList, listReadable, listComplete, lookup) read the host
 * live on every call and keep their old contracts, so a caller's dropped()
 * before/after check still sees its own read. The Result readers (listRead,
 * byTypeRead) go through Steward.kernel.read: memoized per read pass and zone,
 * and they say whether the list was complete, partial (entries dropped or not
 * classifiable), unreadable or not ready, so "absent" is never read from a
 * lossy list. status() is Unknown, not Idle, when the task or in-use flag
 * cannot be read, and troopCapacityOf() is null when a getter throws.
 *
 * label(key, hint) is the one way to print a specialist in logs and texts:
 * 'Name (key)' once learn() has read the name live, the bare key until then.
 */

(function (S) {

    var R = S.kernel.read;
    // Host members are read once into a local before the call: the AIR bridge
    // can show a member as a function and then as undefined on the next read.
    var HR = S.kernel.hostRead;

    // --- Enums populated here so they're available the moment this file runs.
    S.SpecialistType.General        = 'SpecialistGeneral';
    S.SpecialistType.Carrier        = 'SpecialistCarrier';
    S.SpecialistType.Admiral        = 'SpecialistAdmiral';
    S.SpecialistType.AdmiralCarrier = 'SpecialistAdmiralCarrier';
    S.SpecialistType.Explorer       = 'SpecialistExplorer';
    S.SpecialistType.Geologist      = 'SpecialistGeologist';

    S.SpecialistStatus.Idle        = 'StatusIdle';
    S.SpecialistStatus.Working     = 'StatusWorking';
    S.SpecialistStatus.Traveling   = 'StatusTraveling';
    S.SpecialistStatus.Returning   = 'StatusReturning';
    S.SpecialistStatus.Unavailable = 'StatusUnavailable';
    // The task or in-use flag could not be read: neither idle nor busy, so
    // no caller sends it and no caller counts it as working.
    S.SpecialistStatus.Unknown     = 'StatusUnknown';

    S.SkillModifier.SearchTime = 'ModifierSearchTime';
    S.SkillModifier.LootRolls  = 'ModifierLootRolls';
    S.SkillModifier.LootAmount = 'ModifierLootAmount';
    S.SkillModifier.Other      = 'ModifierOther';

    // Explorer tasks come in two families. Treasure searches (taskId=1)
    // include five "standard" durations + two skill-locked variants. Adventure
    // zone searches (taskId=2) are a separate family for finding adventure
    // zones (the activity that DROPS adventures, not adventure-zone-internal
    // explorer tasks). Source: tso_client/.../4-specialists.js:21-33.
    //
    // The previous shape merged 1,4 / 1,5 with the adventure family, which
    // was wrong: 1,4 (FindTreasureTravellingErudite) and 1,5
    // (FindTreasureBeanACollada) are skill-locked TREASURE searches.
    //
    // The (taskId, subTaskId) pair of each task is in EXPLORER_TASK_PACKET below.
    S.ExplorerTask.Short                 = 'TaskExplorerShort';
    S.ExplorerTask.Medium                = 'TaskExplorerMedium';
    S.ExplorerTask.Long                  = 'TaskExplorerLong';
    S.ExplorerTask.EvenLonger            = 'TaskExplorerEvenLonger';
    S.ExplorerTask.TravellingErudite     = 'TaskExplorerTravellingErudite';    // skill 39
    S.ExplorerTask.BeanACollada          = 'TaskExplorerBeanACollada';         // skill 40
    S.ExplorerTask.Prolonged             = 'TaskExplorerProlonged';
    S.ExplorerTask.AdventureZoneShort    = 'TaskExplorerAdvZoneShort';
    S.ExplorerTask.AdventureZoneMedium   = 'TaskExplorerAdvZoneMedium';
    S.ExplorerTask.AdventureZoneLong     = 'TaskExplorerAdvZoneLong';
    S.ExplorerTask.AdventureZoneVeryLong = 'TaskExplorerAdvZoneVeryLong';

    S.GeologistTask.Search = 'TaskGeologistSearch';                 // raw 0

    // Map enum → { taskId, subTaskId } for the dispatch packet.
    //
    // The host's SendServerAction(95, taskId, 0, 0, dStartSpecialistTaskVO)
    // expects taskId to identify the *task family* and the dVO's subTaskID
    // to pick the variant. Live-spike confirmed working explorer tasks return
    // GetTask().GetType()={1,2} and GetSubType()={0..6}.
    //
    //   - Explorer treasure searches:        taskId=1
    //   - Explorer adventure-zone searches:  taskId=2
    //   - Geologist deposit search:          taskId=0
    //
    // autoTSO/user_auto.js:743-750 confirms: sendExplorer passes taskId
    // (via finalTask[0]); sendGeologist passes taskId=0 (literal).
    var EXPLORER_TASK_PACKET = {};
    EXPLORER_TASK_PACKET[S.ExplorerTask.Short]                 = { taskId: 1, subTaskId: 0 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.Medium]                = { taskId: 1, subTaskId: 1 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.Long]                  = { taskId: 1, subTaskId: 2 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.EvenLonger]            = { taskId: 1, subTaskId: 3 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.TravellingErudite]     = { taskId: 1, subTaskId: 4 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.BeanACollada]          = { taskId: 1, subTaskId: 5 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.Prolonged]             = { taskId: 1, subTaskId: 6 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.AdventureZoneShort]    = { taskId: 2, subTaskId: 0 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.AdventureZoneMedium]   = { taskId: 2, subTaskId: 1 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.AdventureZoneLong]     = { taskId: 2, subTaskId: 2 };
    EXPLORER_TASK_PACKET[S.ExplorerTask.AdventureZoneVeryLong] = { taskId: 2, subTaskId: 3 };

    // Inverse: (taskId, subTaskId) → ExplorerTask enum. Used by currentTask
    // to decode a busy explorer's GetTask().GetType()/.GetSubType() pair, and
    // by callers that read host settings (which hold the full pair, parsed
    // by S.kernel.host). Built from EXPLORER_TASK_PACKET above, so it is that table
    // inverted and cannot drift from it.
    var RAW_TO_EXPLORER_TASK = {};
    for (var packetKey in EXPLORER_TASK_PACKET) {
        if (!Object.prototype.hasOwnProperty.call(EXPLORER_TASK_PACKET, packetKey)) continue;
        var packet = EXPLORER_TASK_PACKET[packetKey];
        if (!RAW_TO_EXPLORER_TASK[packet.taskId]) RAW_TO_EXPLORER_TASK[packet.taskId] = {};
        RAW_TO_EXPLORER_TASK[packet.taskId][packet.subTaskId] = packetKey;
    }

    var GEOLOGIST_TASK_PACKET = {};
    // Geologists: taskId=0, subTaskId is the deposit-type index supplied
    // by the caller (since one geologist enum represents many deposits).
    GEOLOGIST_TASK_PACKET[S.GeologistTask.Search] = { taskId: 0, subTaskId: 0 };

    // Skill IDs the host uses for explorer task gating. Sourced from the
    // `req` arrays in tso_client/.../4-specialists.js:21-27 and the host's
    // skill check in createExplorerDropdown (line 311). Skill 39 unlocks
    // FindTreasureTravellingErudite (1,4); skill 40 unlocks
    // FindTreasureBeanACollada (1,5).
    if (!S.ExplorerSkill) S.ExplorerSkill = {};
    S.ExplorerSkill.TravellingErudite = 39;
    S.ExplorerSkill.BeanACollada      = 40;

    // Per-task capability descriptor — mirrors the host's `req` arrays so
    // the dashboard / pickTask filter mirrors what the host's dropdown
    // shows. [enum, needsErudite, needsBeanACollada, requiredPlayerLevel].
    // Source: tso_client/.../4-specialists.js:19-35.
    var TASK_REQUIREMENTS = [
        [S.ExplorerTask.Short,                 false, false,  8],
        [S.ExplorerTask.Medium,                false, false, 20],
        [S.ExplorerTask.Long,                  false, false, 32],
        [S.ExplorerTask.EvenLonger,            false, false, 40],
        [S.ExplorerTask.Prolonged,             false, false, 54],
        [S.ExplorerTask.TravellingErudite,     true,  false,  0],
        [S.ExplorerTask.BeanACollada,          false, true,   0],
        [S.ExplorerTask.AdventureZoneShort,    false, false, 26],
        [S.ExplorerTask.AdventureZoneMedium,   false, false, 36],
        [S.ExplorerTask.AdventureZoneLong,     false, false, 42],
        [S.ExplorerTask.AdventureZoneVeryLong, false, false, 56]
    ];

    // Specialist type taxonomy.
    //
    // The host's GetType() returns many integers — beyond {0=General,
    // 1=Explorer, 2=Geologist} there are specials like Marshal (18),
    // Courageous Explorer (32), Admiral, etc. The instance method
    // GetBaseType() partially normalizes (Courageous Explorer → 1) but not
    // for all variants (Marshal → 18, NOT 0).
    //
    // Canonical normalization: ask the *type definition* for its base type:
    //   game.def('Specialists::cSpecialist').GetSpecialistDescriptionForType(typeNum).getBaseType()
    //
    // Confirmed mechanism via tso_client/.../4-specialists.js:73-77 and
    // 8-shortcuts.js:228 (`armySPECIALIST_TYPE.IsGeneral(item.GetType())`).
    //
    // Carrier detection: a Carrier is a General whose specialist description
    // returns isTransportGeneral() === true. Confirmed via
    // autoTSO/user_auto.js:6688 (`a.GetSpecialistDescription().isTransportGeneral()`).

    var BASE_GENERAL   = 0;
    var BASE_EXPLORER  = 1;
    var BASE_GEOLOGIST = 2;

    // Host definitions never change once read, so a found one is kept for the
    // session. A missing or throwing read is kept only for the read pass: the
    // definitions are not there early in boot, and a miss then must not stick.
    function definition(def) {
        return def ? R.ok(def) : R.unreadable('no definition');
    }

    R.source('specialists.typeEnum', {
        scope: 'static',
        read: function () {
            if (typeof swmmo !== 'undefined' && swmmo && typeof swmmo.getDefinitionByName === 'function') {
                return definition(swmmo.getDefinitionByName('Enums::SPECIALIST_TYPE'));
            }
            if (typeof game !== 'undefined' && game && typeof game.def === 'function') {
                return definition(game.def('Enums::SPECIALIST_TYPE'));
            }
            return R.unreadable('no host');
        }
    });

    R.source('specialists.cSpecialist', {
        scope: 'static',
        read: function () {
            if (typeof game !== 'undefined' && game && typeof game.def === 'function') {
                return definition(game.def('Specialists::cSpecialist'));
            }
            return R.unreadable('no host');
        }
    });

    // The host enum (Enums::SPECIALIST_TYPE), or null while it cannot be read.
    function getArmySpecTypeEnum() {
        return R.get('specialists.typeEnum').value;
    }

    // The host class (Specialists::cSpecialist), or null while it cannot be read.
    function getCSpecialist() {
        return R.get('specialists.cSpecialist').value;
    }

    function rawType(spec) {
        if (!spec) return null;
        try {
            return HR.call(spec, 'GetType', null, null);
        } catch (e) { /* fall through */ }
        return null;
    }

    // Marks a fact that a host getter threw on, so it can be told from a
    // getter that simply does not exist on this specialist type.
    var THREW = {};

    // Description object for a type id from the static class; null when the
    // class or member is missing; a throw reaches the caller.
    function descForType(typeNum) {
        return HR.call(getCSpecialist(), 'GetSpecialistDescriptionForType', [typeNum], null);
    }

    // The specialist's description; null when there is none; THREW when the
    // instance getter threw and the static class had no description either.
    function descriptionRead(spec) {
        if (!spec) return null;
        var threw = false;
        try {
            var getDesc = HR.fn(spec, 'GetSpecialistDescription');
            if (getDesc) return getDesc.call(spec);
        } catch (e) { threw = true; }
        // Fallback: look up via the static class given the type id.
        try {
            var rt = rawType(spec);
            var d = rt !== null ? descForType(rt) : null;
            if (d || !threw) return d;
        } catch (e2) { /* fall through */ }
        return threw ? THREW : null;
    }

    function baseTypeOf(typeNum) {
        if (typeof typeNum !== 'number') return null;
        // Fast path: the standard three already match their base.
        if (typeNum === BASE_GENERAL)   return BASE_GENERAL;
        if (typeNum === BASE_EXPLORER)  return BASE_EXPLORER;
        if (typeNum === BASE_GEOLOGIST) return BASE_GEOLOGIST;
        // Static lookup for everything else.
        try {
            return HR.call(descForType(typeNum), 'getBaseType', null, null);
        } catch (e) { /* fall through */ }
        return null;
    }

    // true/false from the description's isTransportGeneral(). false when the
    // type has no description or no such member, as for every non-combat type.
    // null only when a getter threw, so the flag is unknown for this read.
    function carrierFlag(spec) {
        var desc = descriptionRead(spec);
        if (desc === THREW) return null;
        if (!desc) return false;
        try {
            var isTransport = HR.fn(desc, 'isTransportGeneral');
            if (!isTransport) return false;
            return !!isTransport.call(desc);
        } catch (e) {
            return null;
        }
    }

    function isCarrierByDescription(spec) {
        return carrierFlag(spec) === true;
    }

    // The host exposes two related predicates we rely on:
    //   IsGeneral(rt)            — base General family (type 0 and friends)
    //   IsGeneralOrAdmiral(rt)   — also includes Admiral types (18, 19, …)
    //
    // The Admiral class is TSO's expedition-only combat class. Like
    // Generals, it splits into two flavours via isTransportGeneral():
    //   - attacker (e.g. Marshal,            type 18)
    //   - transport (e.g. Expedition Supplier, type 19)
    //
    // Helpers:
    //   isInGeneralFamily(spec)  → true for plain Generals (and Carriers built atop them)
    //   isInAdmiralFamily(spec)  → true for Admirals (and AdmiralCarriers built atop them)
    //   isFighterOrTransport(spec) → either family — useful as the umbrella check.

    function isInGeneralFamily(spec) {
        var rt = rawType(spec);
        if (rt === null) return false;
        var enum_ = getArmySpecTypeEnum();
        var isGeneralFn = HR.fn(enum_, 'IsGeneral');
        if (isGeneralFn) {
            try { return !!isGeneralFn.call(enum_, rt); }
            catch (e) { /* fall through to base-type heuristic */ }
        }
        return baseTypeOf(rt) === BASE_GENERAL;
    }

    function isInAdmiralFamily(spec) {
        var rt = rawType(spec);
        if (rt === null) return false;
        // Admiral = "GeneralOrAdmiral" minus "General". Best signal we have
        // without a dedicated IsAdmiral predicate (which the host doesn't
        // expose under that name).
        var enum_ = getArmySpecTypeEnum();
        var isGoA = HR.fn(enum_, 'IsGeneralOrAdmiral');
        if (isGoA) {
            try { if (!isGoA.call(enum_, rt)) return false; }
            catch (e) { return false; }
        } else {
            return false;
        }
        return !isInGeneralFamily(spec);
    }

    function isFighterOrTransport(spec) {
        return isInGeneralFamily(spec) || isInAdmiralFamily(spec);
    }

    function canAttack(spec) {
        // Generals and Admirals attack; their carrier-flavour cousins don't.
        if (!isFighterOrTransport(spec)) return false;
        return !isCarrierByDescription(spec);
    }

    // A getter's answer as a capacity: a number stays, anything else is 0.
    function capacityValue(v) {
        return (typeof v === 'number' && isFinite(v)) ? v : 0;
    }

    // Troop capacity, or null when a getter threw and nothing else answered,
    // so a caller can tell "cannot carry troops" from "could not look". A type
    // that simply lacks every getter is 0, as before, and never null.
    function troopCapacityOf(spec) {
        // The instance getter GetMaxMilitaryUnits() is what autoTSO reads for
        // a general's troop limit, so it comes first. The description
        // getters stay as fallbacks for specialist types that lack it.
        if (!spec) return 0;
        var threw = false;
        try {
            var max = HR.call(spec, 'GetMaxMilitaryUnits');
            if (typeof max === 'number' && max > 0) return max;
        } catch (e0) { threw = true; }
        var desc = descriptionRead(spec);
        if (desc === THREW) return null;
        if (desc) {
            try {
                // The first getter that exists answers, even with a non-number.
                var getMax = HR.fn(desc, 'getMaxTroopCount');
                if (getMax) return capacityValue(getMax.call(desc));
                getMax = HR.fn(desc, 'GetMaxTroopCount');
                if (getMax) return capacityValue(getMax.call(desc));
                if (typeof desc.maxTroops_int    === 'number')   return capacityValue(desc.maxTroops_int);
            } catch (e) {
                return null;
            }
        }
        return threw ? null : 0;
    }

    function troopCapacity(spec) {
        return troopCapacityOf(spec) || 0;
    }

    // Why classifyEntry could not name a type, beside the plain null of a type
    // that is really none of ours: FACT_LOST when the entry's own type or
    // carrier flag threw, DEFS_LOST when the host definitions that name an
    // unusual type number could not be read.
    var FACT_LOST = {};
    var DEFS_LOST = {};

    function classifyEntry(spec) {
        var rt = rawType(spec);
        if (rt === null) return FACT_LOST;

        var base = baseTypeOf(rt);
        if (base === BASE_EXPLORER)  return S.SpecialistType.Explorer;
        if (base === BASE_GEOLOGIST) return S.SpecialistType.Geologist;

        // Two combat-class families, each with attacker / carrier flavour. A
        // carrier flag that threw names neither flavour: calling it a General
        // could send a carrier into battle.
        var transport;
        if (isInGeneralFamily(spec)) {
            transport = carrierFlag(spec);
            if (transport === null) return FACT_LOST;
            return transport ? S.SpecialistType.Carrier : S.SpecialistType.General;
        }
        if (isInAdmiralFamily(spec)) {
            transport = carrierFlag(spec);
            if (transport === null) return FACT_LOST;
            return transport ? S.SpecialistType.AdmiralCarrier : S.SpecialistType.Admiral;
        }
        if (rt !== BASE_GENERAL && rt !== BASE_EXPLORER && rt !== BASE_GEOLOGIST &&
                (getCSpecialist() === null || getArmySpecTypeEnum() === null)) {
            return DEFS_LOST;
        }
        return null;
    }

    function classify(spec) {
        var c = classifyEntry(spec);
        return (c === FACT_LOST || c === DEFS_LOST) ? null : c;
    }

    function isGeneral(spec)        { return classify(spec) === S.SpecialistType.General; }
    function isCarrier(spec)        { return classify(spec) === S.SpecialistType.Carrier; }
    function isAdmiral(spec)        { return classify(spec) === S.SpecialistType.Admiral; }
    function isAdmiralCarrier(spec) { return classify(spec) === S.SpecialistType.AdmiralCarrier; }
    function isExplorer(spec)       { return classify(spec) === S.SpecialistType.Explorer; }
    function isGeologist(spec)      { return classify(spec) === S.SpecialistType.Geologist; }

    // The host returns names as HTML display strings.
    function cleanName(raw) { return (typeof raw === 'string') ? S.kernel.text.plain(raw) : raw; }

    // Localized, cleaned name of a specialist description: the description's
    // getName_string() is a loca key, looked up when the locale is ready. ''
    // when the description or the key is missing or a call throws. With strict
    // set, only a real translation counts: a locale that is not ready hands
    // back the raw key, which is no name and must not be remembered as one.
    function descName(desc, strict) {
        try {
            var key = HR.call(desc, 'getName_string');
            if (key) {
                if (strict) {
                    var t = (S.core.locale && S.core.locale.known) ? S.core.locale.known('SPE', key) : null;
                    return t ? cleanName(t) : '';
                }
                return cleanName((S.core.locale && S.core.locale.spe) ? S.core.locale.spe(key) : key);
            }
        } catch (e) { /* fall through */ }
        return '';
    }

    // A specialist's kind is the host GetType() number: locale independent and
    // stable, unlike the label. null for a ghost or any non-number.
    function specKind(spec) {
        var rt = rawType(spec);
        return (typeof rt === 'number' && isFinite(rt)) ? rt : null;
    }

    // Localized label of a kind, read from the static type definition, so it
    // works for a kind nobody owns. '' when unreadable.
    function kindLabel(type) {
        if (typeof type !== 'number' || !isFinite(type)) return '';
        try {
            return descName(descForType(type));
        } catch (e) { /* fall through */ }
        return '';
    }

    function specName(spec) {
        return readName(spec, false);
    }

    // The cleaned name from spec's getter m, read once and called with no
    // arguments, then with false; '' when the getter is missing, throws or
    // gives nothing in both shapes.
    function nameBy(spec, m) {
        var f;
        try { f = HR.fn(spec, m); } catch (e) { return ''; }
        if (!f) return '';
        var n = '';
        try { n = cleanName(f.call(spec)); } catch (e1) { n = ''; }
        if (n) return n;
        try { n = cleanName(f.call(spec, false)); } catch (e2) { n = ''; }
        return n || '';
    }

    // The name read from the host right now; strict as in descName.
    function readName(spec, strict) {
        if (!spec) return '';
        // ArgumentError #1063 (wrong number of arguments) varies by
        // specialist subtype: some take getName(), others getName(false).
        // Try both, in order of "no args" first since that's the more common
        // shape per the live spike output.
        var n = nameBy(spec, 'getName') || nameBy(spec, 'GetName');
        if (n) return n;

        // Geologists return '' from getName()/GetName(). Fall back to the
        // description's getName_string() loca key — autoTSO uses the same
        // path at user_auto.js:3498. Loca lookup gives a localized display
        // name; raw key returned if loca isn't ready.
        try {
            var getDesc = HR.fn(spec, 'GetSpecialistDescription');
            if (getDesc) return descName(getDesc.call(spec), strict);
        } catch (e) { /* fall through */ }
        return '';
    }

    // Last name read live and successfully, per uid key. Filled only by
    // learn(), never from '' or a caller's hint, so a fallback is never kept
    // and the first good read names every later print. In memory only: a
    // script reload starts empty and the next live read fills it again.
    var knownNames = {};

    // Reads the specialist's name now and remembers it for its uid key.
    // key defaults to the spec's own uid key. Returns the name read, '' when
    // none could be read (then nothing is stored). Never throws.
    function learn(spec, key) {
        var name = '';
        try {
            var k = key || uniqueIdKey(spec);
            name = readName(spec, true);
            if (typeof k === 'string' && k && typeof name === 'string' && name) {
                knownNames[k] = name;
            }
        } catch (e) { name = ''; }
        return (typeof name === 'string') ? name : '';
    }

    // The remembered name for a uid key, '' when none was read yet.
    function knownName(key) {
        if (key === null || key === undefined) return '';
        var k = String(key);
        return Object.prototype.hasOwnProperty.call(knownNames, k) ? knownNames[k] : '';
    }

    // How a specialist is printed: 'Name (key)' once a name is known, the bare
    // key otherwise. A remembered live name wins over hint, a name the caller
    // already holds (inventory entry, battle line, run file); the hint is used
    // for this print only and never stored.
    function label(key, hint) {
        var k = (key === null || key === undefined) ? '' : String(key);
        var n = knownName(k) || ((typeof hint === 'string' && hint) ? hint : '');
        return n ? n + ' (' + k + ')' : k;
    }

    // Portrait <img> markup per icon id and size. Only real images are kept, so
    // a placeholder handed out before the host decoded the bitmap is asked for
    // again on the next call; a script reload starts with an empty cache.
    var portraitCache = {};

    // Portrait <img> markup for table views, '' when it cannot be built.
    // getImageTag is a host global that does not exist early in boot, and the
    // icon getter can throw on a half-initialised specialist, so every read is
    // guarded and a miss simply means "no portrait". When the host returns a
    // placeholder instead of an image, the placeholder is still returned and
    // pass.portraitMissed is set so the caller can redraw once the bitmap exists.
    function portraitTag(spec, size, pass) {
        try {
            if (typeof getImageTag !== 'function') return '';
            var icon = HR.call(spec, 'getIconID');
            if (!icon) return '';
            var key = icon + '|' + (size || '20px');
            if (portraitCache[key]) return portraitCache[key];
            var tag = getImageTag(icon, size || '20px');
            if (String(tag).indexOf('<img') === 0) {
                portraitCache[key] = tag;
                return tag;
            }
            if (pass && typeof pass === 'object') pass.portraitMissed = true;
            return tag || '';
        } catch (e) { return ''; }
    }

    // Array.sort comparator: case-insensitive by display name; an unreadable
    // name counts as '' and so sorts first.
    function compareByName(a, b) {
        var an = (specName(a) || '').toLowerCase();
        var bn = (specName(b) || '').toLowerCase();
        return an < bn ? -1 : (an > bn ? 1 : 0);
    }

    // Groups a specialist list by kind for the per-kind settings editors:
    // { ok: true, order: [kind numbers, first seen in name order], byKind:
    // { '<kind>': { label: first owned name, count } } }. A specialist
    // without a readable kind is skipped.
    function indexKinds(list) {
        var out = { ok: true, order: [], byKind: {} };
        var sorted = (list || []).slice();
        sorted.sort(compareByName);
        for (var i = 0; i < sorted.length; i++) {
            var k = null, nm = '';
            try { k = specKind(sorted[i]); nm = specName(sorted[i]) || ''; }
            catch (e) { k = null; }
            if (k === null) continue;
            var key = String(k);
            if (!out.byKind[key]) {
                out.byKind[key] = { label: nm, count: 0 };
                out.order.push(k);
            }
            out.byKind[key].count++;
        }
        return out;
    }

    // The label of a kind everywhere it is shown: an owned specialist's
    // name from an indexKinds result, else the host's label of the kind,
    // else its number.
    function indexedKindName(index, k) {
        var e = index && index.byKind ? index.byKind[String(k)] : null;
        if (e && e.label) return e.label;
        var lbl = '';
        try { lbl = kindLabel(k); }
        catch (err) { lbl = ''; }
        return lbl || ('Kind ' + k);
    }

    // Looks up a hand-edited settings map keyed by specialist name. The exact
    // key wins. Otherwise keys are cleaned the way name() is, which also
    // accepts keys saved with entities or the host's raw markup.
    function namedOverride(map, name) {
        if (!map || !name) return undefined;
        var has = Object.prototype.hasOwnProperty;
        if (has.call(map, name)) return map[name];
        for (var key in map) {
            if (has.call(map, key) && S.kernel.text.plain(key) === name) return map[key];
        }
        return undefined;
    }

    // The dUniqueID object of a specialist, GetUniqueID read once. Returns
    // null when the member is missing; only a throw propagates, and the
    // caller keeps its own fallback.
    function specUid(spec) {
        return HR.call(spec, 'GetUniqueID', null, null);
    }

    // Stable per-instance string key derived from the dUniqueID. Use this
    // for queue payloads, exclude maps, and any "re-find this exact
    // specialist later" need — display names can collide across multiple
    // specimens of the same GetType. Returns null when the host doesn't
    // expose a uniqueID. core.specialists.dispatch.uniqueId returns the
    // dUniqueID *object* as read (a send builds a fresh one from its
    // parts); this helper returns
    // the .toKeyString() form (for use as a JS map key).
    function uniqueIdKey(spec) {
        if (!spec) return null;
        try {
            var uid = specUid(spec);
            var k = S.core.packets.uidKey(uid);
            return k || null;
        } catch (e) { /* fall through */ }
        return null;
    }

    // The key the client's per-specialist template files use:
    // "<uniqueID1>_<uniqueID2>" read off the live dUniqueID, the same way the
    // host builds it. Null when either part is missing or not an integer.
    // Each part is read once.
    function templateKey(spec) {
        if (!spec) return null;
        try {
            var uid = specUid(spec);
            var p = S.core.packets.uidParts(uid);
            return p ? p.id1 + '_' + p.id2 : null;
        } catch (e) { /* fall through */ }
        return null;
    }

    // The task object, null when idle, or THREW when GetTask cannot be read
    // right now (gone on the bridge or throwing): an unread task is not idle.
    // The member is read once, so the check and the call see the same value.
    function taskRead(spec) {
        try {
            var getTask = HR.fn(spec, 'GetTask');
            if (!getTask) return THREW;
            return getTask.call(spec) || null;
        } catch (e) {
            return THREW;
        }
    }

    // The task, or null when idle, missing or unreadable.
    function specTask(spec) {
        if (!spec) return null;
        var t = taskRead(spec);
        return t === THREW ? null : t;
    }

    // true/false from IsInUse(); false when the type has no IsInUse, as
    // before; THREW when reading it throws.
    function inUseRead(spec) {
        try {
            var isInUse = HR.fn(spec, 'IsInUse');
            if (!isInUse) return false;
            return !!isInUse.call(spec);
        } catch (e) {
            return THREW;
        }
    }

    function status(spec) {
        if (!spec) return S.SpecialistStatus.Unavailable;
        // The spike showed Working specs all collapse to one bucket from
        // these getters — GetTask().GetType / GetSubType give activity
        // shape but not Working/Traveling/Returning distinctions reliably.
        // Refine when we have a returning specialist to inspect.
        var task = taskRead(spec);
        if (task && task !== THREW) return S.SpecialistStatus.Working;
        var inUse = inUseRead(spec);
        if (inUse === true) return S.SpecialistStatus.Working;
        // Idle needs both reads to say so; a throw in either is Unknown.
        if (task === THREW || inUse === THREW) return S.SpecialistStatus.Unknown;
        return S.SpecialistStatus.Idle;
    }

    // Map ExplorerTask enum → host loca key. Sourced from
    // tso_client/.../4-specialists.js:21-33. The host's loca lookup gives
    // the in-game label (e.g. "Treasure Search Short" vs the ambiguous bare
    // "Short") with translation. Two families:
    //   - FindTreasure* — the seven treasure-search variants
    //   - FindAdventureZone* — the four adventure-zone-search variants
    var TASK_LOCA_KEYS = {};
    TASK_LOCA_KEYS[S.ExplorerTask.Short]                 = 'FindTreasureShort';
    TASK_LOCA_KEYS[S.ExplorerTask.Medium]                = 'FindTreasureMedium';
    TASK_LOCA_KEYS[S.ExplorerTask.Long]                  = 'FindTreasureLong';
    TASK_LOCA_KEYS[S.ExplorerTask.EvenLonger]            = 'FindTreasureEvenLonger';
    TASK_LOCA_KEYS[S.ExplorerTask.Prolonged]             = 'FindTreasureLongest';
    TASK_LOCA_KEYS[S.ExplorerTask.TravellingErudite]     = 'FindTreasureTravellingErudite';
    TASK_LOCA_KEYS[S.ExplorerTask.BeanACollada]          = 'FindTreasureBeanACollada';
    TASK_LOCA_KEYS[S.ExplorerTask.AdventureZoneShort]    = 'FindAdventureZoneShort';
    TASK_LOCA_KEYS[S.ExplorerTask.AdventureZoneMedium]   = 'FindAdventureZoneMedium';
    TASK_LOCA_KEYS[S.ExplorerTask.AdventureZoneLong]     = 'FindAdventureZoneLong';
    TASK_LOCA_KEYS[S.ExplorerTask.AdventureZoneVeryLong] = 'FindAdventureZoneVeryLong';

    // Localised in-game label for an explorer task. Falls back gracefully
    // when loca isn't ready or the enum is unknown.
    function taskLabel(taskEnum) {
        if (!taskEnum) return '';
        var key = TASK_LOCA_KEYS[taskEnum];
        if (!key) return String(taskEnum);
        return S.core.locale.lab(key);
    }

    // Decode the explorer's *current* task by reading both
    // GetTask().GetType() (task family) and GetSubType() (variant) and
    // mapping the pair back through RAW_TO_EXPLORER_TASK. Returns the
    // ExplorerTask enum or null when idle / on an unknown task.
    function currentTask(spec) {
        var task = specTask(spec);
        if (!task) return null;
        try {
            var type = HR.call(task, 'GetType', null, null);
            var sub  = HR.call(task, 'GetSubType', null, null);
            if (typeof type !== 'number' || typeof sub !== 'number') return null;
            return rawToExplorerTask(type, sub);
        } catch (e) { /* ignore */ }
        return null;
    }

    // The task's raw sub type as a number, or null (idle, unreadable, not a
    // number). For a geologist this is the index of the deposit it searches.
    function searchingIndex(spec) {
        var task = specTask(spec);
        if (!task) return null;
        try {
            var sub = HR.call(task, 'GetSubType', null, null);
            return typeof sub === 'number' ? sub : null;
        } catch (e) { return null; }
    }

    function isAttacking(spec)   {
        // Both Generals and Admirals attack. We collapse the two for this query
        // since modules generally don't care about the family — only the role.
        var c = classify(spec);
        if (c !== S.SpecialistType.General && c !== S.SpecialistType.Admiral) return false;
        return status(spec) === S.SpecialistStatus.Working;
    }
    function isHauling(spec)     {
        var c = classify(spec);
        if (c !== S.SpecialistType.Carrier && c !== S.SpecialistType.AdmiralCarrier) return false;
        return status(spec) === S.SpecialistStatus.Working;
    }
    function isExploring(spec)   { return isExplorer(spec)  && status(spec) === S.SpecialistStatus.Working; }
    function isProspecting(spec) { return isGeologist(spec) && status(spec) === S.SpecialistStatus.Working; }

    // Registered as a read refusal: a send refused with it only means the list
    // could not be read, and nothing went out.
    var UNREADABLE = R.readRefusal('specialist unreadable');

    // The precheck refusal for a general who is busy. A plain refusal, not a
    // read refusal: nothing was sent, and each caller decides whether to retry.
    var NOT_IDLE = 'not idle';

    // Every one of these is declared on cSpecialist itself, so a live object
    // has them. An entry that reads one as undefined is a passing fault of the
    // AS3 bridge, not a different kind of object.
    var REQUIRED_MEMBERS = ['GetType', 'GetUniqueID', 'getPlayerID', 'GetTask'];
    var DROP_LOG_MS = 60000;
    // A clean read that misses a key is read again, because the bridge
    // sometimes hides an entry for one read without marking the read as lossy.
    var LOOKUP_CLEAN_MISSES = 5;
    var droppedTotal = 0;
    var dropLoggedAt = null;
    var foundLoggedAt = null;

    // true when spec's member name does not read as a function right now (or spec
    // is missing, or reading the member throws). A live cSpecialist's members can
    // read undefined on the JS side of the AIR bridge for a moment, also between a
    // typeof guard and the call. A caller whose guarded call threw asks this to tell
    // that passing fault (unknown, no warning) from a real throw inside the client.
    // The check itself is the kernel's host-object rule, which already treats a
    // missing object, a non-function member and a throwing read as gone.
    function memberGone(spec, name) {
        return !S.kernel.is.hostObject(spec, [name]);
    }

    // Returns null when the entry is usable, else the name of the member that
    // failed ('uid' when the members exist but the key reads null or empty). A throw
    // counts as unusable.
    function unusableMember(spec) {
        try {
            var missing = S.kernel.is.hostMissing(spec, REQUIRED_MEMBERS);
            if (missing !== null) return missing;
            if (!uniqueIdKey(spec)) return 'uid';
        } catch (e) {
            return 'threw';
        }
        return null;
    }

    function noteDropped(n, total, counts, sample) {
        var now = Date.now();
        if (dropLoggedAt !== null && now - dropLoggedAt < DROP_LOG_MS) return;
        dropLoggedAt = now;
        var parts = [];
        for (var name in counts) {
            if (Object.prototype.hasOwnProperty.call(counts, name)) parts.push(name + ' x' + counts[name]);
        }
        var line = 'dropped ' + n + ' of ' + total + '; missing ' + parts.join(', ');
        if (sample) {
            var rawType = '?';
            var cls = '?';
            try { rawType = String(sample.GetType()); } catch (e1) { /* keep ? */ }
            var named = S.kernel.reflect.className(sample);
            if (named !== null) cls = named;
            line += '; sample GetType ' + rawType + ' class ' + cls;
        }
        S.kernel.log('specialists', line);
    }

    // Ghosts: the vector sometimes holds a real cSpecialist whose members read
    // undefined on the JS side of the AIR bridge for a moment (GetType still
    // works). Such an entry cannot be classified, owned or re-found, and its
    // status would read Idle. The reader leaves it out and counts it in
    // dropped(), so a caller can tell a read that lost entries from a clean one.
    // An empty (falsy) slot counts as dropped too, since it may hold the entry
    // a caller is looking for. There is no retry here: the next tick is the retry.
    //
    // Returns { list, lost } (lost = entries left out of list), or null when
    // the list could not be read (no zone, no getter, falsy vector, or a throw).
    function readCounted(zone) {
        if (!zone) return null;
        try {
            var v = HR.call(zone, 'GetSpecialists_vector', null, null);
            if (!v) return null;
            var out = [];
            var arr = HR.list(v) || [];
            var len = arr.length;
            var lost = 0;
            var counts = {};
            var sample = null;
            for (var i = 0; i < len; i++) {
                var spec = arr[i];
                if (!spec) {
                    lost++;
                    counts.empty = (counts.empty || 0) + 1;
                    continue;
                }
                var bad = unusableMember(spec);
                if (bad === null) {
                    out.push(spec);
                } else {
                    lost++;
                    counts[bad] = (counts[bad] || 0) + 1;
                    if (sample === null) sample = spec;
                }
            }
            if (lost > 0) {
                droppedTotal += lost;
                noteDropped(lost, len, counts, sample);
            }
            return { list: out, lost: lost };
        } catch (e) {
            S.kernel.warn('specialists', 'readVector threw:', e);
            return null;
        }
    }

    // The specialist array of readCounted, or null when unreadable. Callers
    // that must tell "empty" from "unreadable" use this; readVector flattens
    // null to [].
    function readSpecialists(zone) {
        var r = readCounted(zone);
        return r === null ? null : r.list;
    }

    // One read of the viewed zone's list per read pass and zone id (or of
    // opts.zone, live). Partial when the reader left entries out, since the
    // one a caller looks for may be among them.
    R.source('specialists.list', {
        scope: 'zone',
        read: function (arg, ctx) {
            var zone = ctx.zone || S.core.zone.current();
            if (!zone) return R.notReady('no zone', ctx.zoneId);
            var r = readCounted(zone);
            if (r === null) return R.unreadable('list unreadable', ctx.zoneId);
            if (r.lost > 0) return R.partial(r.list, r.lost, 'dropped ' + r.lost, ctx.zoneId);
            return R.ok(r.list, ctx.zoneId);
        }
    });

    // Result of the specialist list; opts.zone reads that zone live and
    // opts.live skips the pass memo.
    function listRead(opts) {
        return R.get('specialists.list', undefined, opts);
    }

    // Result of the specialists of one SpecialistType. Same state as listRead,
    // except that an ok list with an entry that could not be classified (its
    // type or carrier flag threw, or the definitions were unreadable) is
    // partial: that entry may be of the type asked for.
    function byTypeRead(type, opts) {
        var r = listRead(opts);
        if (!R.has(r)) return r;
        var out = [];
        var unsure = 0;
        for (var i = 0; i < r.value.length; i++) {
            var c = classifyEntry(r.value[i]);
            if (c === type) out.push(r.value[i]);
            else if (c === FACT_LOST || c === DEFS_LOST) unsure++;
        }
        if (r.state === R.PARTIAL) return R.partial(out, r.lost + unsure, r.why, r.zoneId);
        if (unsure > 0) return R.partial(out, unsure, 'unclassified ' + unsure, r.zoneId);
        return R.ok(out, r.zoneId);
    }

    // Monotonic count of entries the reader has left out. A caller compares it
    // before and after a read to learn whether that read was complete.
    function dropped() { return droppedTotal; }

    function readVector(zone) {
        return readSpecialists(zone) || [];
    }

    // true when the list of opts.zone (default: the viewed zone) is readable,
    // so an empty list can be told from an unreadable one. A read that dropped
    // ghost entries still counts as readable: the away recall reads false as
    // "left the island", which a passing fault must not suggest.
    function listReadable(opts) {
        return readSpecialists((opts && opts.zone) || S.core.zone.current()) !== null;
    }

    // true only when the list of opts.zone (default: the viewed zone) reads and
    // that read dropped nothing.
    function listComplete(opts) {
        var before = droppedTotal;
        var list = readSpecialists((opts && opts.zone) || S.core.zone.current());
        return list !== null && droppedTotal === before;
    }

    function all(opts) {
        opts = opts || {};
        var zone = opts.zone || S.core.zone.current();
        return readVector(zone);
    }

    function noteFound(key, n) {
        var now = Date.now();
        if (foundLoggedAt !== null && now - foundLoggedAt < DROP_LOG_MS) return;
        foundLoggedAt = now;
        S.kernel.log('specialists', 'lookup ' + key + ' found on read ' + n + ' of ' + LOOKUP_CLEAN_MISSES);
    }

    // Re-finds one specialist by its uid key. Action defs treat ok:false as
    // "not observed" (the list could not be read, or the read lost entries and
    // the key may have been one of them) and spec:null with ok:true as "not
    // listed". A clean read can still hide an entry for one read, so "not
    // listed" takes LOOKUP_CLEAN_MISSES clean misses in a row, read back to back
    // in this call; a hit costs one read, a lossy or null read ends the call at
    // once with ok:false.
    //
    // Inside a read pass a hit in the pass's list read is taken at once: a
    // planner that already read the list pays no further vector read. A miss
    // there proves nothing, so it still takes the live clean reads below.
    function lookup(key, opts) {
        opts = opts || {};
        if (HR.inPass() && !opts.zone && typeof key === 'string' && key) {
            var memo = listRead();
            if (R.has(memo)) {
                for (var m = 0; m < memo.value.length; m++) {
                    if (uniqueIdKey(memo.value[m]) === key) return { ok: true, spec: memo.value[m] };
                }
            }
        }
        var zone = opts.zone || S.core.zone.current();
        for (var n = 1; n <= LOOKUP_CLEAN_MISSES; n++) {
            var before = droppedTotal;
            var list = readSpecialists(zone);
            if (list === null) return { ok: false, spec: null };
            if (n === 1 && (typeof key !== 'string' || !key)) return { ok: true, spec: null };
            var sawNullKey = false;
            for (var i = 0; i < list.length; i++) {
                var k = uniqueIdKey(list[i]);
                if (k === key) {
                    if (n > 1) noteFound(key, n);
                    return { ok: true, spec: list[i] };
                }
                // An entry that passed the reader but reads null or empty here flipped
                // between the two reads; it may be the one searched for.
                if (!k) sawNullKey = true;
            }
            if (droppedTotal !== before || sawNullKey) return { ok: false, spec: null };
        }
        return { ok: true, spec: null };
    }

    // The one place that turns a lookup into the refusal reason every action
    // def reports. An unreadable list and an absent specialist are different
    // refusals, so the caller can tell a host problem from a stale key.
    function refind(key, opts) {
        var r = lookup(key, opts);
        if (!r.ok) return { spec: null, reason: UNREADABLE };
        if (!r.spec) return { spec: null, reason: 'specialist not found' };
        return { spec: r.spec, reason: null };
    }

    function byType(type, opts) {
        var src = all(opts);
        var out = [];
        for (var i = 0; i < src.length; i++) {
            if (classify(src[i]) === type) out.push(src[i]);
        }
        return out;
    }

    // Generals and carriers of one read of the list, so a fault between two reads
    // cannot lose one class and leave the other. complete is false when the list
    // could not be read, the read dropped an entry, or an entry's type could not
    // be read. classify is also null for a real unknown type, which is no loss.
    function fighterList(opts) {
        opts = opts || {};
        var before = droppedTotal;
        var src = readSpecialists(opts.zone || S.core.zone.current());
        var out = [];
        var complete = src !== null;
        src = src || [];
        for (var i = 0; i < src.length; i++) {
            var c = classifyEntry(src[i]);
            if (c === S.SpecialistType.General || c === S.SpecialistType.Carrier) {
                out.push(src[i]);
            } else if (c === FACT_LOST) {
                // Its type or carrier flag threw: it may be a general or a carrier.
                complete = false;
            }
        }
        return { list: out, complete: complete && droppedTotal === before };
    }

    function byName(targetName, opts) {
        var src = all(opts);
        var wanted = S.kernel.text.plain(targetName);
        for (var i = 0; i < src.length; i++) {
            var n = specName(src[i]);
            if (n && (n === targetName || n === wanted)) return src[i];
        }
        return null;
    }

    function generals(opts)         { return byType(S.SpecialistType.General,        opts); }
    function carriers(opts)         { return byType(S.SpecialistType.Carrier,        opts); }
    function admirals(opts)         { return byType(S.SpecialistType.Admiral,        opts); }
    function admiralCarriers(opts)  { return byType(S.SpecialistType.AdmiralCarrier, opts); }
    function explorers(opts)        { return byType(S.SpecialistType.Explorer,       opts); }
    function geologists(opts)       { return byType(S.SpecialistType.Geologist,      opts); }

    function available(type, opts) {
        var src = byType(type, opts);
        var out = [];
        for (var i = 0; i < src.length; i++) {
            if (status(src[i]) === S.SpecialistStatus.Idle) out.push(src[i]);
        }
        return out;
    }

    function busy(type, opts) {
        var src = byType(type, opts);
        var out = [];
        // Unknown is neither idle nor busy: its task could not be read.
        for (var i = 0; i < src.length; i++) {
            var st = status(src[i]);
            if (st !== S.SpecialistStatus.Idle && st !== S.SpecialistStatus.Unknown) out.push(src[i]);
        }
        return out;
    }

    // The army, read once; null when there is none or it cannot be read.
    function armyOf(spec) {
        if (!spec) return null;
        try { return HR.call(spec, 'GetArmy', null, null) || null; }
        catch (e) { return null; }
    }

    function hasArmy(spec) {
        var a = armyOf(spec);
        if (!a) return false;
        try { return !!HR.call(a, 'HasUnits'); }
        catch (e) { return false; }
    }

    function hasExpertTroops(spec) {
        var a = armyOf(spec);
        if (!a) return false;
        try {
            if (!HR.call(a, 'HasUnits')) return false;
            var getUnits = HR.fn(a, 'GetUnits_vector');
            if (!getUnits) return false;
            // Own walk, not hostRead.list: returns on the first elite match, so
            // a later entry that fails to read is never touched.
            var units = getUnits.call(a);
            var len = (typeof units.length === 'number') ? units.length : 0;
            for (var i = 0; i < len; i++) {
                if (HR.call(units[i], 'GetIsElite')) return true;
            }
        } catch (e) { /* fall through */ }
        return false;
    }

    // --- Skills (normalized) ---

    function modifierEnum(rawString) {
        if (!rawString || typeof rawString !== 'string') return S.SkillModifier.Other;
        var s = rawString.toLowerCase();
        if (s === 'searchtime')           return S.SkillModifier.SearchTime;
        if (s === 'changeloottablerolls') return S.SkillModifier.LootRolls;
        if (s === 'lootamount')           return S.SkillModifier.LootAmount;
        return S.SkillModifier.Other;
    }

    function skills(spec) {
        var out = [];
        if (!spec) return out;
        try {
            var getSkills = HR.fn(spec, 'GetSkills_vector');
            var v = getSkills ? getSkills.call(spec) : (spec.mSkills_vector || null);
            if (!v) return out;
            // Own walk, not hostRead.list: an entry that throws on read keeps
            // the skills already collected instead of dropping the whole list.
            var len = (typeof v.length === 'number') ? v.length : 0;
            for (var i = 0; i < len; i++) {
                var sk = v[i];
                if (!sk) continue;
                var getDef = HR.fn(sk, 'GetDefinition');
                var def = getDef ? getDef.call(sk) : sk;
                if (!def) continue;
                out.push({
                    modifier:   modifierEnum(def.modifier_string || ''),
                    raw:        def.modifier_string || '',
                    multiplier: typeof def.multiplier === 'number' ? def.multiplier : 1,
                    adder:      typeof def.adder === 'number' ? def.adder : 0,
                    value:      typeof def.value === 'number' ? def.value : 0
                });
            }
        } catch (e) {
            S.kernel.warn('specialists', 'skills() threw:', e);
        }
        return out;
    }

    // --- Recommendations ---

    // (taskId, subTaskId) → ExplorerTask enum. Both args required. The
    // host's `explDefTask` / `explDefTaskByType` settings hold the full
    // pair; S.kernel.host parses them into [taskId, subTaskId].
    function rawToExplorerTask(taskId, subTaskId) {
        if (typeof taskId !== 'number' || typeof subTaskId !== 'number') return null;
        var byTask = RAW_TO_EXPLORER_TASK[taskId];
        if (!byTask) return null;
        return byTask[subTaskId] || null;
    }

    // True when `taskEnum` is a recognised ExplorerTask (treasure OR
    // adventure-zone). Used by the modules that accept user-configured
    // task overrides — both families are valid choices since an explorer
    // might be configured for adventure-zone searches based on skills.
    function knownTask(taskEnum) {
        return !!EXPLORER_TASK_PACKET[taskEnum];
    }

    // ExplorerTask enum -> [taskId, subTaskId], the inverse of
    // rawToExplorerTask, for writing the client's template format. Null for an
    // unknown task.
    function explorerTaskPair(task) {
        var pkt = Object.prototype.hasOwnProperty.call(EXPLORER_TASK_PACKET, task) ?
            EXPLORER_TASK_PACKET[task] : null;
        return pkt ? [pkt.taskId, pkt.subTaskId] : null;
    }

    // The taskId a geologist search carries; its subTaskId is the deposit
    // index (see core/deposits/types.js).
    function geologistSearchTaskId() {
        return GEOLOGIST_TASK_PACKET[S.GeologistTask.Search].taskId;
    }

    // Read `spec.getSkillTree().getItems_vector()` into a {skillId: level}
    // map. Skill tree only — these are the "permanent" skills that gate
    // task availability (matches the host's own filter at
    // tso_client/.../4-specialists.js:188-191). Returns {} on any failure
    // (host APIs not ready, foreign spec type, etc.).
    function skillTreeMap(spec) {
        var out = {};
        if (!spec) return out;
        try {
            var tree = HR.call(spec, 'getSkillTree', null, null);
            var getItems = HR.fn(tree, 'getItems_vector');
            if (!getItems) return out;
            var v = getItems.call(tree);
            // Own walk, not hostRead.list: an entry that throws on read keeps
            // the map built so far instead of returning {}.
            var len = (typeof v.length === 'number') ? v.length : 0;
            for (var i = 0; i < len; i++) {
                var sk = v[i];
                if (!sk) continue;
                var id = HR.call(sk, 'getId', null, null);
                var lvl = HR.call(sk, 'getLevel', null, 0);
                if (typeof id === 'number') out[id] = lvl || 0;
            }
        } catch (e) { /* ignore */ }
        return out;
    }

    function hasSkill(spec, skillId) {
        var m = skillTreeMap(spec);
        return (m[skillId] || 0) > 0;
    }

    // Player level — used for the level-gated tasks. 0 fallback when the
    // host isn't ready.
    function playerLevel() {
        try {
            if (typeof game !== 'undefined' && game) {
                return HR.call(game.player, 'GetPlayerLevel', null, 0) || 0;
            }
        } catch (e) { /* ignore */ }
        return 0;
    }

    // The tasks that need no explorer skill, in the host dropdown order (the
    // order of TASK_REQUIREMENTS); the settings picker lists these.
    function unskilledTasks() {
        var out = [];
        for (var i = 0; i < TASK_REQUIREMENTS.length; i++) {
            var r = TASK_REQUIREMENTS[i];
            if (!r[1] && !r[2]) out.push(r[0]);
        }
        return out;
    }

    // Every explorer task, skill-gated ones included, in the host dropdown
    // order. Pickers list them in this order and kind task sets are sorted
    // by it, so "longest last within a family" holds everywhere.
    function explorerTasks() {
        var out = [];
        for (var i = 0; i < TASK_REQUIREMENTS.length; i++) out.push(TASK_REQUIREMENTS[i][0]);
        return out;
    }

    // List of ExplorerTask enums this explorer is eligible for, mirroring
    // the host's createExplorerDropdown filter exactly. A task qualifies if:
    //   - it requires Erudite and the explorer has Erudite, OR
    //   - it requires BeanACollada and the explorer has BeanACollada, OR
    //   - it has no skill requirement and the player's level meets the gate.
    function availableTasks(spec) {
        if (!spec) return [];
        var hasE = hasSkill(spec, S.ExplorerSkill.TravellingErudite);
        var hasB = hasSkill(spec, S.ExplorerSkill.BeanACollada);
        var lvl = playerLevel();
        var out = [];
        for (var i = 0; i < TASK_REQUIREMENTS.length; i++) {
            var r = TASK_REQUIREMENTS[i];
            var enumVal = r[0], needsE = r[1], needsB = r[2], reqLvl = r[3];
            if (needsE && hasE) { out.push(enumVal); continue; }
            if (needsB && hasB) { out.push(enumVal); continue; }
            if (!needsE && !needsB && lvl >= reqLvl) { out.push(enumVal); continue; }
        }
        return out;
    }

    // Per-family routing helpers live alongside this file:
    //   - core/specialists/explorers.js  — biasFromTrait, pickTask, the
    //     event-aware items/hour optimiser, taskFamilyOf
    //   - core/specialists/geologists.js — pickDeposits (capacity-primary
    //     ranking lands here when the geologists module ships)
    //
    // EXPLORER_TASK_PACKET, GEOLOGIST_TASK_PACKET, RAW_TO_EXPLORER_TASK and
    // rawToExplorerTask stay in this file because they're dispatch-level
    // enum↔packet mappings consumed by send() and currentTask().
    // RAW_TO_EXPLORER_TASK is derived from EXPLORER_TASK_PACKET at load, so
    // the packet table is the only place a pair is written down.
    // rawToExplorerTask is exposed on the public namespace so the per-
    // family files can reach it.

    // --- Dispatch (low-level passthrough to dispatch.js) ---
    //
    // Server packet: SendServerAction(95, taskId, 0, 0, dStartSpecialistTaskVO)
    //   - taskId    = "task category" int. For explorers 1 = treasure
    //                 search, 2 = adventure-zone search; for geologists
    //                 0 = deposit search. The host's explorer settings
    //                 (mainSettings.explDefTask / explDefTaskByType) hold
    //                 the full '<taskId>,<subTaskId>' pair.
    //   - subTaskId = variant within the category. For explorers: short=0,
    //                 medium=1, long=2, evenLonger=3, prolonged=6. For
    //                 geologists: deposit-type index.
    //
    // Modules pass either Steward.{ExplorerTask,GeologistTask} enum values
    // (mapped through EXPLORER_TASK_PACKET / GEOLOGIST_TASK_PACKET to their
    // full (taskId, subTaskId) pair) or
    // explicit (taskId, subTaskId) integers.

    function send(spec, taskOrEnum, subTaskIdOpt, responder) {
        if (typeof taskOrEnum === 'string') {
            // Enum value — translate via the per-family packet map.
            var explPkt = EXPLORER_TASK_PACKET[taskOrEnum];
            if (explPkt) {
                return S.core.specialists.dispatch.send(spec, explPkt.taskId, explPkt.subTaskId, responder);
            }
            var geoPkt = GEOLOGIST_TASK_PACKET[taskOrEnum];
            if (geoPkt) {
                // For geologist enums, subTaskIdOpt overrides the default
                // subTaskId — that's how the caller specifies the deposit-
                // type index they want the geologist to search for.
                var subTaskId = (typeof subTaskIdOpt === 'number') ? subTaskIdOpt : geoPkt.subTaskId;
                return S.core.specialists.dispatch.send(spec, geoPkt.taskId, subTaskId, responder);
            }
            S.kernel.warn('specialists', 'send: unknown enum', taskOrEnum);
            return false;
        }
        if (typeof taskOrEnum === 'number') {
            // Caller passed taskId directly; subTaskId from the second arg.
            var sub = (typeof subTaskIdOpt === 'number') ? subTaskIdOpt : 0;
            return S.core.specialists.dispatch.send(spec, taskOrEnum, sub, responder);
        }
        S.kernel.warn('specialists', 'send: taskOrEnum must be Steward.{Explorer,Geologist}Task or a number');
        return false;
    }

    function recall(spec, responder) {
        return S.core.specialists.dispatch.recall(spec, responder);
    }

    // --- Public surface ---

    S.core.specialists.all              = all;
    S.core.specialists.listReadable     = listReadable;
    S.core.specialists.listComplete     = listComplete;
    S.core.specialists.listRead         = listRead;
    S.core.specialists.byTypeRead       = byTypeRead;
    S.core.specialists.dropped          = dropped;
    S.core.specialists.UNREADABLE       = UNREADABLE;
    S.core.specialists.NOT_IDLE         = NOT_IDLE;
    S.core.specialists.memberGone       = memberGone;
    S.core.specialists.specTask         = specTask;
    S.core.specialists.specUid          = specUid;
    S.core.specialists.LOOKUP_CLEAN_MISSES = LOOKUP_CLEAN_MISSES;
    S.core.specialists.lookup           = lookup;
    S.core.specialists.refind           = refind;
    S.core.specialists.byType           = byType;
    S.core.specialists.fighterList      = fighterList;
    S.core.specialists.byName           = byName;
    S.core.specialists.generals         = generals;
    S.core.specialists.carriers         = carriers;
    S.core.specialists.admirals         = admirals;
    S.core.specialists.admiralCarriers  = admiralCarriers;
    S.core.specialists.explorers        = explorers;
    S.core.specialists.geologists       = geologists;

    S.core.specialists.classify         = classify;
    S.core.specialists.canAttack        = canAttack;
    S.core.specialists.troopCapacity    = troopCapacity;
    S.core.specialists.troopCapacityOf  = troopCapacityOf;
    S.core.specialists.isGeneral        = isGeneral;
    S.core.specialists.isCarrier        = isCarrier;
    S.core.specialists.isAdmiral        = isAdmiral;
    S.core.specialists.isAdmiralCarrier = isAdmiralCarrier;
    S.core.specialists.isExplorer       = isExplorer;
    S.core.specialists.isGeologist      = isGeologist;
    S.core.specialists.hasArmy          = hasArmy;
    S.core.specialists.hasExpertTroops  = hasExpertTroops;

    S.core.specialists.status           = status;
    S.core.specialists.isAttacking      = isAttacking;
    S.core.specialists.isHauling        = isHauling;
    S.core.specialists.isExploring      = isExploring;
    S.core.specialists.isProspecting    = isProspecting;
    S.core.specialists.available        = available;
    S.core.specialists.busy             = busy;

    S.core.specialists.skills           = skills;
    S.core.specialists.skillTreeMap     = skillTreeMap;
    S.core.specialists.hasSkill         = hasSkill;
    S.core.specialists.currentTask      = currentTask;
    S.core.specialists.searchingIndex   = searchingIndex;
    S.core.specialists.taskLabel        = taskLabel;
    S.core.specialists.knownTask        = knownTask;
    S.core.specialists.rawToExplorerTask = rawToExplorerTask;
    S.core.specialists.explorerTaskPair = explorerTaskPair;
    S.core.specialists.geologistSearchTaskId = geologistSearchTaskId;
    S.core.specialists.playerLevel      = playerLevel;
    S.core.specialists.templateKey      = templateKey;
    S.core.specialists.availableTasks   = availableTasks;
    S.core.specialists.unskilledTasks   = unskilledTasks;
    S.core.specialists.explorerTasks    = explorerTasks;
    // pickTask / biasFromTrait / familyFromBias / bestTaskForEvent /
    // taskFamilyOf are exported from core/specialists/explorers.js.
    // pickDeposits is exported from core/specialists/geologists.js.

    S.core.specialists.send             = send;
    S.core.specialists.recall           = recall;

    S.core.specialists.name             = specName;
    S.core.specialists.kind             = specKind;
    S.core.specialists.kindLabel        = kindLabel;
    S.core.specialists.portraitTag      = portraitTag;
    S.core.specialists.compareByName    = compareByName;
    S.core.specialists.indexKinds       = indexKinds;
    S.core.specialists.indexedKindName  = indexedKindName;
    S.core.specialists.namedOverride    = namedOverride;
    S.core.specialists.uniqueIdKey      = uniqueIdKey;
    S.core.specialists.learn            = learn;
    S.core.specialists.knownName        = knownName;
    S.core.specialists.label            = label;

}(Steward));
