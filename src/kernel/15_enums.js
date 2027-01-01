/*
 * Shared enums.
 *
 * Access path is short and namespaced (Steward.Priority.Normal); the literal
 * value is prefixed (e.g. 'PriorityNormal') so it's unambiguous if it ever
 * appears alone in logs or settings JSON.
 *
 * This file declares the slots. Per-domain enums (Steward.Building,
 * Steward.SpecialistType, …) are populated by their respective core files.
 */

(function (S) {

    S.Priority = {
        Critical: 'PriorityCritical',
        Normal:   'PriorityNormal',
        Idle:     'PriorityIdle'
    };

    // Ordered priority list for scheduler walks (highest first).
    S.kernel.PRIORITY_ORDER = [
        S.Priority.Critical,
        S.Priority.Normal,
        S.Priority.Idle
    ];

    S.kernel.PRIORITY_VALID = {};
    for (var i = 0; i < S.kernel.PRIORITY_ORDER.length; i++) {
        S.kernel.PRIORITY_VALID[S.kernel.PRIORITY_ORDER[i]] = true;
    }

    // Enums are filled by core and module files after this one, so both helpers
    // take the enum as an argument and read it at call time.
    S.kernel.enumKey = function (E, v) {
        if (!E) return null;
        for (var k in E) {
            if (S.kernel.is.has(E, k) && E[k] === v) return k;
        }
        return null;
    };

    S.kernel.enumHas = function (E, v) {
        return S.kernel.enumKey(E, v) !== null;
    };

    // Dashboard windows a module's ui section can appear on. General is the
    // Steward dashboard, Economy the Economy Advisor window. Declared by the
    // module as ui.dashboard.
    S.Dashboard = {
        General: 'DashboardGeneral',
        Economy: 'DashboardEconomy'
    };

    // Window order in the native menu. General comes first: it is the default.
    S.kernel.DASHBOARD_ORDER = [
        S.Dashboard.General,
        S.Dashboard.Economy
    ];

    // Slots for domain enums populated by core files.
    if (!S.Building)            S.Building            = {};
    if (!S.SpecialistType)      S.SpecialistType      = {};
    if (!S.SpecialistStatus)    S.SpecialistStatus    = {};
    if (!S.SkillModifier)       S.SkillModifier       = {};
    if (!S.ExplorerTask)        S.ExplorerTask        = {};
    if (!S.GeologistTask)       S.GeologistTask       = {};
    if (!S.Deposit)             S.Deposit             = {};
    if (!S.TroopClass)          S.TroopClass          = {};    // filled by core/army.js
    if (!S.BattleLine)          S.BattleLine          = {};    // filled by core/battles.js
    if (!S.BattleProblem)       S.BattleProblem       = {};    // filled by core/battles.js
    if (!S.ActionResult)        S.ActionResult        = {};    // filled by core/actions.js
    if (!S.GeneralTask)         S.GeneralTask         = {};    // filled by core/specialists/orders.js
    if (!S.WaveStep)            S.WaveStep            = {};    // filled by modules/adventures/state.js
    if (!S.RunStatus)           S.RunStatus           = {};    // filled by modules/adventures/state.js
    if (!S.RunPause)            S.RunPause            = {};    // filled by modules/adventures/state.js
    if (!S.RunStep)             S.RunStep             = {};    // filled by modules/adventures/state.js
    if (!S.TemplateStep)        S.TemplateStep        = {};    // filled by modules/adventures/steps.js
    if (!S.MailKind)            S.MailKind            = {};    // filled by core/mail.js
    if (!S.TributeState)        S.TributeState        = {};    // filled by core/tributes.js

    // Failure kinds of the kernel file API (kernel/17_files.js).
    S.FileError = {
        Missing:     'FileMissing',
        Unreadable:  'FileUnreadable',
        Unwritable:  'FileUnwritable',
        Unavailable: 'FileUnavailable'
    };

    // Where kernel/17_files.js writableDir found a usable folder: the client
    // install directory, the per-app storage directory or the user's documents.
    S.FileLocation = {
        Application: 'FileLocationApplication',
        Storage:     'FileLocationStorage',
        Documents:   'FileLocationDocuments'
    };

    // Kinds of packet steward hands to the host, recorded by core/packets.js
    // in the send journal. The journal logs the key name, so a send can be
    // read back without knowing the host call behind it.
    S.SendKind = {
        Action:    'SendKindAction',
        Message:   'SendKindMessage',
        Upgrade:   'SendKindUpgrade',
        Destruct:  'SendKindDestruct',
        RaiseArmy: 'SendKindRaiseArmy',
        ToZone:    'SendKindToZone',
        Visit:     'SendKindVisit',
        Select:    'SendKindSelect'
    };

    // Log levels, shared by the logger and the low-level notes of
    // kernel/17_files.js. The values are unprefixed on purpose: each one is
    // printed as the [LEVEL] tag of a log line, so prefixing them would change
    // the log format that people and tools read.
    S.LogLevel = {
        Debug: 'DEBUG',
        Log:   'LOG',
        Warn:  'WARN',
        Error: 'ERROR'
    };

    // Per-template speed-buff choices besides a concrete buff name; used by the
    // adventures module. Kernel-level because they carry no TSO knowledge.
    // Default marks a template that takes the first speed buff in stock at use
    // (kept for older template files); None means no horseshoe.
    S.SpeedBuffChoice = {
        Default: 'SpeedBuffDefault',
        None:    'SpeedBuffNone'
    };

    // Kinds of version strings, owned by kernel/18_semver.js. Release is a plain
    // x.y.z, Prerelease carries a suffix such as alpha2, Dev is a build ahead of
    // a tag (-n-g<sha>) or dirty, Unknown is the unversioned 0.0.0 with or
    // without a suffix (the 0.0.0-git placeholder).
    S.VersionKind = {
        Release:    'VersionRelease',
        Prerelease: 'VersionPrerelease',
        Dev:        'VersionDev',
        Unknown:    'VersionUnknown'
    };

    // States of the updater module's check (modules/updater/check.js).
    S.UpdateState = {
        Idle:       'UpdateIdle',
        Checking:   'UpdateChecking',
        Current:    'UpdateCurrent',
        Available:  'UpdateAvailable',
        Installing: 'UpdateInstalling',
        Failed:     'UpdateFailed'
    };

    // Why a check or an install ended, shared by modules/updater/*.js. Busy
    // means a check or install is already running, OpenEdits means Settings
    // has unsaved edits, AutoBlocked means an automatic install was asked for
    // a version pair that semver.autoInstallable rejects.
    S.UpdateFailure = {
        Unsupported:     'UpdateUnsupported',
        Network:         'UpdateNetwork',
        RateLimited:     'UpdateRateLimited',
        BadResponse:     'UpdateBadResponse',
        ForeignUrl:      'UpdateForeignUrl',
        NoAsset:         'UpdateNoAsset',
        SizeMismatch:    'UpdateSizeMismatch',
        DigestMismatch:  'UpdateDigestMismatch',
        VersionMismatch: 'UpdateVersionMismatch',
        NoDigest:        'UpdateNoDigest',
        Busy:            'UpdateBusy',
        OpenEdits:       'UpdateOpenEdits',
        AutoBlocked:     'UpdateAutoBlocked',
        BundleMissing:   'UpdateBundleMissing',
        BackupFailed:    'UpdateBackupFailed',
        WriteFailed:     'UpdateWriteFailed',
        RestoreFailed:   'UpdateRestoreFailed'
    };

    // Steps of an install, in order (modules/updater/install.js).
    S.InstallStep = {
        Download: 'InstallDownload',
        Verify:   'InstallVerify',
        Backup:   'InstallBackup',
        Write:    'InstallWrite',
        Reload:   'InstallReload'
    };

    // Production demand priorities. The numbers are an order, not a protocol:
    // the planner sorts demands by them, and a lower number is more urgent.
    // Users: core/production.js (planner), modules/production (standing orders).
    S.ProductionPriority = {
        RunNow:   1,
        RunAhead: 2,
        Quest:    3,
        Standing: 4
    };

    // Kinds of production the core readers distinguish. Each names one queue
    // model. Users: core/production.js (readers), modules/production (UI).
    S.ProductionKind = {
        Units:       'ProductionUnits',
        Buffs:       'ProductionBuffs',
        Books:       'ProductionBooks',
        Timed:       'ProductionTimed',
        Collections: 'ProductionCollections',
        Cooldown:    'ProductionCooldown'
    };

    // Outcome of matching one production demand against the live queue.
    // Users: core/production.js (planner), modules/production (demand views).
    S.DemandStatus = {
        Covered:      'DemandCovered',
        Waiting:      'DemandWaiting',
        Order:        'DemandOrder',
        Deferred:     'DemandDeferred',
        Short:        'DemandShort',
        Held:         'DemandHeld',
        QueueFull:    'DemandQueueFull',
        NotOrderable: 'DemandNotOrderable',
        Unreadable:   'DemandUnreadable'
    };

    // What a standing demand keeps stocked. Queue keeps N items queued (in
    // progress or waiting); Stock wants N in stock, counting what is queued.
    // Users: core/production/demand.js, core/production/plan.js, modules/production.
    S.DemandBasis = {
        Queue: 'DemandBasisQueue',
        Stock: 'DemandBasisStock'
    };

    // Verdict of the shared buff engine's eligible() check. Ok buffs now, Skip
    // tries the next building, Stop ends the pass (breaker open, no probe due).
    // Users: core/buffing.js, modules/mining, modules/production, modules/quests.
    S.BuffVerdict = {
        Ok:   'BuffOk',
        Skip: 'BuffSkip',
        Stop: 'BuffStop'
    };

    // Which kind of mine a building is for a deposit type. Regular is the
    // type's plain mine (IronMine), Special is any event or industrial variant
    // of it (EpicIronMine, ArcticIronMine, ...).
    // Users: core/deposits/types.js, modules/mining.
    S.MineKind = {
        Regular: 'MineRegular',
        Special: 'MineSpecial'
    };

    // Outcome of core deposits removeDepleted. Sent: destruct command went out.
    // Destroying: the building is already coming down, nothing sent. Unreadable:
    // its destruction state could not be read, nothing sent. Refused: not home,
    // no host method, or not a managed depleted deposit. Held: autoTSO runs in
    // this client and is not allowed alongside, nothing sent.
    // Users: core/deposits.js, modules/geologists.
    S.RemoveResult = {
        Sent:       'RemoveSent',
        Destroying: 'RemoveDestroying',
        Unreadable: 'RemoveUnreadable',
        Refused:    'RemoveRefused',
        Held:       'RemoveHeld'
    };

    // Whether another known script (autoTSO, drunkenMiner) is in this client.
    // Absent: no sign of it. Loaded: its script is in the page but idle.
    // Running: it is busy (autoTSO acted within its running window,
    // drunkenMiner has work in flight), so the foreign gate holds what that
    // script covers.
    // Users: kernel/38_foreign.js and its callers.
    S.ForeignState = {
        Absent:  'ForeignAbsent',
        Loaded:  'ForeignLoaded',
        Running: 'ForeignRunning'
    };

    // What a send asks the foreign gate about. Each known script holds only
    // the scopes it does itself (autoTSO: map start, building, deposit
    // removal, quests; drunkenMiner: building, production switches). A value
    // that is not one of these means every scope.
    // Users: kernel/38_foreign.js, core/actions.js and the sends it gates.
    S.ForeignHold = {
        MapStart:       'HoldMapStart',
        Building:       'HoldBuilding',
        DepositRemoval: 'HoldDepositRemoval',
        Production:     'HoldProduction',
        Quests:         'HoldQuests'
    };

    // How the explorers and geologists modules pick tasks. Auto: the module's
    // own rules. Template: an imported client template decides for the
    // specialists it lists, the module's rules for the rest.
    // Users: modules/explorers, modules/geologists.
    S.SpecialistMode = {
        Auto:     'ModeAuto',
        Template: 'ModeTemplate'
    };

    // Why an imported template entry is not kept. NoTask: the client's "no
    // task" option (value "0"). Malformed: the key is not <digits>_<digits> or
    // the value is not a "task,subtask" pair. NotOwned: no owned specialist has
    // that uid. WrongType: the specialist or the task belongs to the other
    // module. CannotRun: a level, skill or deposit gate blocks the task.
    // Users: core/specialists/templates.js, modules/explorers, modules/geologists.
    S.TemplateSkip = {
        NoTask:    'SkipNoTask',
        Malformed: 'SkipMalformed',
        NotOwned:  'SkipNotOwned',
        WrongType: 'SkipWrongType',
        CannotRun: 'SkipCannotRun'
    };

    // Where a planned specialist task came from. Override: a by-name override.
    // Template: an imported template entry. Auto: the module's own choice.
    // Users: modules/explorers, modules/geologists.
    S.TaskSource = {
        Override: 'SourceOverride',
        Template: 'SourceTemplate',
        Auto:     'SourceAuto'
    };

    // What one quest step asks for. Paid is a payment step where what is paid
    // (units, resources, buffs) cannot be told. Unknown is a step that matches
    // no known shape, so nothing acts on it.
    // Users: core/quests.js (step reader), modules/quests.
    S.QuestStep = {
        ResourceGathered:  'QuestStepResourceGathered',
        ResourceProduced:  'QuestStepResourceProduced',
        GoodsBought:       'QuestStepGoodsBought',
        GoodsSold:         'QuestStepGoodsSold',
        ResourceOwned:     'QuestStepResourceOwned',
        BuildingOwned:     'QuestStepBuildingOwned',
        UnitOwned:         'QuestStepUnitOwned',
        UnitProduced:      'QuestStepUnitProduced',
        UnitPaid:          'QuestStepUnitPaid',
        ResourcePaid:      'QuestStepResourcePaid',
        BuffApplied:       'QuestStepBuffApplied',
        BuffProduced:      'QuestStepBuffProduced',
        BuffOwned:         'QuestStepBuffOwned',
        BuffPaid:          'QuestStepBuffPaid',
        ItemsProduced:     'QuestStepItemsProduced',
        FriendBuffed:      'QuestStepFriendBuffed',
        SpecialistTask:    'QuestStepSpecialistTask',
        AdventureCompleted: 'QuestStepAdventureCompleted',
        BuildingDestroyed: 'QuestStepBuildingDestroyed',
        SubQuest:          'QuestStepSubQuest',
        ClickObject:       'QuestStepClickObject',
        Paid:              'QuestStepPaid',
        Unknown:           'QuestStepUnknown'
    };

    // Where one listed quest stands. Unread: in the quest pool but not yet
    // read in the game, so its steps do not count. Starting: the start item
    // was used and the quest has not been seen yet. Unknown: the pool could
    // not be read, which must never pass for NotStarted.
    // Users: modules/quests.
    S.QuestState = {
        NotStarted:  'QuestStateNotStarted',
        NoStartItem: 'QuestStateNoStartItem',
        Starting:    'QuestStateStarting',
        Unread:      'QuestStateUnread',
        Running:     'QuestStateRunning',
        Blocked:     'QuestStateBlocked',
        Finished:    'QuestStateFinished',
        Unknown:     'QuestStateUnknown'
    };

    // What steward does about one open quest step. ToApply and ToPay: its next
    // action. Ordered: the item is queued or on its way to the star menu, or the unit
    // is in training.
    // WaitQueue: the item is ordered once its queue is free. Short: a resource
    // the item costs is missing. NotOrderable: the game does not offer the item
    // now. Counting: the item was used and the game has not counted it yet.
    // Waiting: nothing to do but wait for the player or the island.
    // AfterRun: units are due to be paid, but none are paid while an adventure run
    // has its troops away.
    // The Run values are for a step that asks to finish an adventure. RunDue: a
    // run starts next. RunWaits: it cannot start yet. RunNoMap: the star menu has
    // no map for it. RunGoing: the run goes. RunCounting: it is over and the game
    // has not counted it yet.
    // Users: modules/quests (work.js and runs.js write it, ui.js names it).
    S.QuestWork = {
        ToApply:      'QuestWorkToApply',
        ToPay:        'QuestWorkToPay',
        Ordered:      'QuestWorkOrdered',
        WaitQueue:    'QuestWorkWaitQueue',
        Short:        'QuestWorkShort',
        NotOrderable: 'QuestWorkNotOrderable',
        Counting:     'QuestWorkCounting',
        Waiting:      'QuestWorkWaiting',
        AfterRun:     'QuestWorkAfterRun',
        RunDue:       'QuestWorkRunDue',
        RunWaits:     'QuestWorkRunWaits',
        RunNoMap:     'QuestWorkRunNoMap',
        RunGoing:     'QuestWorkRunGoing',
        RunCounting:  'QuestWorkRunCounting'
    };

    // Where the adventure run started for one quest step stands. Finished: the
    // map is over and the client is home again; the game may not have counted
    // it yet. Stopped: the series ended with a reason and starts no more runs.
    // Users: modules/adventures (run.js questRun answers it), modules/quests.
    S.QuestRun = {
        Running:  'QuestRunRunning',
        Paused:   'QuestRunPaused',
        Finished: 'QuestRunFinished',
        Stopped:  'QuestRunStopped'
    };

    // How a listed quest is grouped. The values are the plain group names the
    // list has always used, so stored or dumped entries keep their meaning.
    // Users: modules/quests (list, and the view that groups its rows).
    S.QuestGroup = {
        Letter:     'letter',
        Mini:       'mini',
        Repeatable: 'repeatable'
    };

}(Steward));
