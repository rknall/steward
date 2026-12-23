/*
 * Adventure definitions, open adventures and closing.
 *
 * Reads the adventure definition map, the AdventureManager and the player's
 * own open adventures (with their zone ids), and builds the action def that
 * closes one. Starting a map lives in core/buffs.js. The list offers attack
 * adventures only, sorted by label, matching autoTSO's template maker.
 * The folder rules (type, event, campaign, Other fallback) live here too, so
 * the menu and the diagnostics dump share one answer to where an adventure
 * belongs.
 *
 * counts() answers whether finishing an adventure counts for a quest step, the
 * way the client itself decides it. The split: which fields of a step carry
 * the filters belongs to core/quests.js, whose adventureRule() gives them as a
 * plain rule; comparing that rule with a definition belongs here.
 *
 * isVenture() tells the venture adventures apart through the same type match
 * the folders use, so it takes every spelling the Ventures folder takes.
 */

(function (S) {

    // autoTSO skips these groups in its template maker. A group is the type
    // when the adventure has no campaign.
    var HIDDEN_TYPES = ['Scenario', 'Coop'];

    // The host class whose singleton lists the open adventures.
    var ADVENTURE_MANAGER = 'com.bluebyte.tso.adventure.logic::AdventureManager';

    // Adventures with their own way of playing. A step that accepts any
    // adventure does not ask for one of these.
    var SPECIAL_TYPES = ['Scenario', 'Venture'];

    // Colonies. The client never counts them for a completed-adventure step.
    var COLONY_TYPE = 'Expedition';

    // The client's words for GetMode() 0 to 5, in that order.
    var MODES = ['classic', 'expedition', 'pve', 'pvp', 'buff', 'mixed'];

    // A list entry that starts with this matches as a part of a value.
    var PART_MARK = '%';

    function str(fn) {
        try { return fn(); } catch (e) { return ''; }
    }

    // The number fn gives, or null when it throws or gives anything else.
    function num(fn) {
        try {
            var v = fn();
            return S.kernel.is.finite(v) ? v : null;
        } catch (e) {
            return null;
        }
    }

    // difficulty and mode are null when unreadable: 0 is a real value of both,
    // and an unread level must not pass for a low one.
    function describe(d) {
        var name = str(function () { return d.mName_string; });
        // A definition without a name cannot be started or labelled.
        if (typeof name !== 'string' || name === '') return null;
        var req = false;
        try { req = !!d.GetRequiresEvent(); } catch (e) { /* default */ }
        return {
            name:          name,
            label:         S.core.locale.adn(name),
            type:          str(function () { return d.GetType_string(); }),
            campaign:      str(function () { return d.GetCampaign_string(); }),
            theme:         str(function () { return d.GetTheme_string(); }),
            mode:          num(function () { return d.GetMode(); }),
            difficulty:    num(function () { return d.GetDifficulty(); }),
            requiresEvent: req
        };
    }

    // Host type value -> menu folder label, in menu order, and one: the same
    // for a single adventure inside a sentence. The client's GetType_string
    // values are Coop, Expedition, Mini, Mission, Scenario and Venture; the
    // other spellings are the wiki's. Keyed by host enum string, never by
    // adventure.
    var VENTURES_FOLDER = 'Ventures';
    var TYPE_FOLDERS = [
        { label: 'Missions',      one: 'mission',       types: ['Mission'] },
        { label: 'Mini-missions', one: 'mini mission',  types: ['Mini', 'MiniMission'] },
        { label: 'Co-op missions', one: 'co-op mission', types: ['Coop', 'CoopMission'] },
        { label: VENTURES_FOLDER, one: 'venture',       types: ['Venture'] }
    ];
    var EVENTS_FOLDER = 'Events';
    var OTHER_FOLDER = 'Other';
    var SCENARIOS_FOLDER = 'Scenarios';

    // Top-level folder order, derived so it is never written twice.
    function folderOrder() {
        var out = [];
        for (var i = 0; i < TYPE_FOLDERS.length; i++) out.push(TYPE_FOLDERS[i].label);
        out.push(EVENTS_FOLDER, OTHER_FOLDER, SCENARIOS_FOLDER);
        return out;
    }

    // A host type or folder label reduced to lower-case letters and digits,
    // without a plural s: 'MiniMission', 'Mini_Missions' and 'Mini-missions'
    // all read 'minimission'. A folder takes every spelling of its types and of
    // its own label, and only a type matching none falls to Other.
    function typeKey(v) {
        return String(v).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
    }

    // The TYPE_FOLDERS row of a host type, or null.
    function typeRow(type) {
        if (type === null || type === undefined || type === '') return null;
        var key = typeKey(type);
        for (var i = 0; i < TYPE_FOLDERS.length; i++) {
            var f = TYPE_FOLDERS[i];
            if (typeKey(f.label) === key) return f;
            for (var j = 0; j < f.types.length; j++) {
                if (typeKey(f.types[j]) === key) return f;
            }
        }
        return null;
    }

    function typeFolder(type) {
        var row = typeRow(type);
        return row ? row.label : null;
    }

    // True for a venture adventure: the same type match the menu folders use.
    function isVenture(def) {
        return !!def && typeFolder(def.type) === VENTURES_FOLDER;
    }

    // The host's localised campaign name; an unknown key gives null, so the
    // raw value is split at case changes and digits instead.
    function campaignLabel(raw) {
        var text = S.core.locale.known('LAB', 'Campaign_' + raw);
        if (text) return text;
        return String(raw)
            .replace(/_/g, ' ')
            .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
            .replace(/([0-9])([A-Za-z])/g, '$1 $2');
    }

    // Text for one entry of a rule's types, which can be an adventure's type,
    // its theme or its campaign.
    function typeText(value) {
        var row = typeRow(value);
        return row ? row.one : campaignLabel(value);
    }

    // Folder labels from the top down for one adventure. A def of null is an
    // adventure missing from the definitions.
    function folderPath(def, scenario) {
        var tail = (def && hasCampaign(def)) ? [campaignLabel(def.campaign)] : [];
        if (scenario === true) return [SCENARIOS_FOLDER].concat(tail);
        if (!def) return [OTHER_FOLDER];
        if (def.requiresEvent) return [EVENTS_FOLDER].concat(tail);
        var label = typeFolder(def.type);
        if (label) return [label].concat(tail);
        return [OTHER_FOLDER, def.type ? String(def.type) : '(no type)'].concat(tail);
    }

    function byName(defs) {
        var out = {};
        if (!defs) return out;
        for (var i = 0; i < defs.length; i++) {
            if (defs[i] && typeof defs[i].name === 'string') out[defs[i].name] = defs[i];
        }
        return out;
    }

    // quiet skips the warnings, for callers that probe on a periodic tick.
    function definitions(quiet) {
        var out = [];
        var skipped = 0;
        try {
            var map = game.def('AdventureSystem::cAdventureDefinition').map_AdventureName_AdventureDefinition;
            var raw = [];
            var i;
            var valueSet = S.kernel.hostRead.fn(map, 'valueSet');
            if (valueSet) {
                var vs = valueSet.call(map);
                var vsList = S.kernel.hostRead.list(vs);
                if (vsList) {
                    raw = vsList;
                } else if (vs) {
                    for (var k in vs) raw.push(vs[k]);
                }
            } else if (map) {
                for (var key in map) raw.push(map[key]);
            }
            for (i = 0; i < raw.length; i++) {
                if (!raw[i]) continue;
                var d = describe(raw[i]);
                if (d) out.push(d);
                else skipped++;
            }
            if (skipped > 0 && quiet !== true) S.kernel.warn('adventures', 'skipped ' + skipped + ' adventure definition(s) without a name');
        } catch (e) {
            if (quiet !== true) S.kernel.warn('adventures', 'definitions() threw:', e);
            return [];
        }
        return out;
    }

    // The described definition of one adventure through the client's own lookup,
    // so nobody walks the whole map for one name. null when the name is unknown
    // or cannot be read.
    function definition(name) {
        try {
            var cls = game.def('AdventureSystem::cAdventureDefinition');
            var find = S.kernel.hostRead.fn(cls, 'FindAdventureDefinition');
            var d = find ? find.call(cls, name) : null;
            return d ? describe(d) : null;
        } catch (e) {
            return null;
        }
    }

    // Whether one entry of a rule's list matches one of the values. A text that
    // could not be read is '' here, so an empty value never matches.
    function listHits(entries, values) {
        for (var i = 0; i < entries.length; i++) {
            var part = entries[i].charAt(0) === PART_MARK;
            var text = part ? entries[i].substring(1) : entries[i];
            for (var j = 0; j < values.length; j++) {
                if (!values[j]) continue;
                if (part ? String(values[j]).indexOf(text) !== -1 : values[j] === text) return true;
            }
        }
        return false;
    }

    function modeFits(modes, mode) {
        if (modes.length === 0) return true;
        if (mode === null) return null;
        return modes.indexOf(MODES[mode]) !== -1;
    }

    function levelFits(level, difficulty) {
        if (level <= 0) return true;
        return difficulty === null ? null : difficulty >= level;
    }

    // Whether finishing the adventure counts for the step the rule is from
    // (S.core.quests.adventureRule): true, false, or null when that cannot be
    // told, which never means yes. Names and types are joined by "or", both
    // empty accept any; mode and level apply on top. level is compared with the
    // adventure's difficulty, not with its difficulty tier or the player's level.
    // Without a type a colony, scenario or venture could pass for a plain
    // adventure, so an unread type leaves the answer open.
    function counts(rule, def) {
        if (!rule || !def) return null;
        if (typeof def.type !== 'string' || def.type === '') return null;
        if (typeKey(def.type) === typeKey(COLONY_TYPE)) return false;
        var any = rule.names.length === 0 && rule.types.length === 0;
        if (!any && !listHits(rule.names, [def.name]) &&
            !listHits(rule.types, [def.type, def.theme, def.campaign])) return false;
        var mode = modeFits(rule.modes, def.mode);
        var level = levelFits(rule.level, def.difficulty);
        if (mode === false || level === false) return false;
        return (mode === null || level === null) ? null : true;
    }

    function isSpecial(def) {
        if (!def) return false;
        for (var i = 0; i < SPECIAL_TYPES.length; i++) {
            if (typeKey(SPECIAL_TYPES[i]) === typeKey(def.type)) return true;
        }
        return false;
    }

    // True when the rule names this adventure, or its type, itself. A match by
    // part, theme, campaign or mode is no explicit request.
    function asksFor(rule, def) {
        if (!rule || !def) return false;
        return rule.names.indexOf(def.name) !== -1 ||
            (!!def.type && rule.types.indexOf(def.type) !== -1);
    }

    function hasCampaign(def) {
        return !!(def.campaign && def.campaign !== 'None');
    }

    function isSelectable(def) {
        if (!def || typeof def.name !== 'string' || !def.name) return false;
        if (def.requiresEvent) return false;
        if (def.name.indexOf('Expedition') !== -1) return false;
        if (typeof def.label !== 'string' || !def.label || def.label.indexOf('undefined') !== -1) return false;
        if (!hasCampaign(def) && HIDDEN_TYPES.indexOf(def.type) !== -1) return false;
        return true;
    }

    // One flat list of the attack adventures, sorted by the label the player
    // reads (ties by name) so the order matches what the dropdown shows.
    function selectable(defs) {
        var list = [];
        var i;
        for (i = 0; i < defs.length; i++) {
            if (isSelectable(defs[i])) list.push(defs[i]);
        }
        list.sort(function (a, b) {
            var c = String(a.label).localeCompare(String(b.label));
            if (c !== 0) return c;
            return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
        });
        return list;
    }

    function label(name) {
        return S.core.locale.adn(name);
    }

    // Returns the host AdventureManager instance, or null. Silent because it
    // runs on the menu tick; callers decide whether a missing manager is worth logging.
    function manager() {
        try {
            var cls = game.def(ADVENTURE_MANAGER);
            return (cls && cls.getInstance()) || null;
        } catch (e) {
            return null;
        }
    }

    // The player's own open adventures as a Result of [{ name, zoneId }].
    // ok with [] means the manager read fine and none is open; a missing
    // manager, a list with no length or a throw is unreadable. This assumes
    // the manager gives an empty vector when nothing is open, so a list with
    // no length is a failed read. An own entry without a non-empty name or a
    // numeric zone id is lost rather than kept under a made-up name, which
    // makes the read partial: the lost entry could be the very adventure a
    // caller looks for. Runs on the menu's status tick, so it never logs.
    function readOwn() {
        var R = S.kernel.read;
        var out = [];
        var lost = 0;
        var mgr = manager();
        if (!mgr) return R.unreadable('no adventure manager');
        var advs = S.kernel.hostRead.list(mgr.getAdventures());
        if (!advs) return R.unreadable('no adventure list');
        for (var i = 0; i < advs.length; i++) {
            var adv = advs[i];
            if (!mgr.isMyAdventure(adv)) continue;
            var name = adv.adventureName;
            var zoneId = adv.zoneID;
            if (typeof name !== 'string' || name === '' || typeof zoneId !== 'number') {
                lost++;
                continue;
            }
            out.push({ name: name, zoneId: zoneId });
        }
        return lost ? R.partial(out, lost, 'own adventure without name or zone id') : R.ok(out);
    }

    // Pass scope: one manager read per pass, whichever island is viewed.
    S.kernel.read.source('adventures.own', { read: readOwn, scope: 'pass' });

    // The own list read as a Result; opts as for S.kernel.read.get.
    function ownRead(opts) {
        return S.kernel.read.get('adventures.own', undefined, opts);
    }

    // The own list only when it was read completely, else null, so callers
    // never mistake an unreadable manager or a lost entry for "not open".
    function own() {
        var r = ownRead();
        return S.kernel.read.isOk(r) ? r.value : null;
    }

    // Names of the own open adventures; an unreadable manager means "none".
    function ownOpen() {
        var list = own();
        var out = [];
        if (!list) return out;
        for (var i = 0; i < list.length; i++) out.push(list[i].name);
        return out;
    }

    function entryOf(list, name) {
        for (var i = 0; i < list.length; i++) {
            if (list[i].name === name) return list[i];
        }
        return null;
    }

    // Zone id of an open own adventure; null when unreadable or not open.
    function zoneIdOf(name) {
        var list = own();
        var e = list ? entryOf(list, name) : null;
        return (e && typeof e.zoneId === 'number') ? e.zoneId : null;
    }

    // Action def that closes an own open adventure. No "already satisfied": a
    // name that is not open is a refusal, since success must be seen as the
    // adventure leaving a list that was read successfully. The caller visits
    // the home island itself.
    function close(name) {
        return {
            label:     'close ' + name,
            category:  'adventures',
            timeoutMs: 30000,
            precheck: function () {
                var list = own();
                if (!list) return 'adventures unreadable';
                if (!entryOf(list, name)) return 'adventure not open';
                if (zoneIdOf(name) === null) return 'adventure zone id unreadable';
                var mgr = manager();
                if (!S.kernel.hostRead.fn(mgr, 'removeAdventure')) return 'removeAdventure missing';
                return null;
            },
            baseline: function () {
                return { zoneId: zoneIdOf(name) };
            },
            send: function (base) {
                var mgr = manager();
                var remove = S.kernel.hostRead.fn(mgr, 'removeAdventure');
                if (!remove || !base || typeof base.zoneId !== 'number') return false;
                remove.call(mgr, base.zoneId);
                return true;
            },
            check: function (base) {
                // Live and complete only: a partial list may have lost the
                // adventure, and its absence would prove nothing.
                var r = ownRead({ live: true });
                var list = S.kernel.read.isOk(r) ? r.value : null;
                // Without a numeric baseline zone id nothing was sent and
                // absence proves nothing.
                if (!list || !base || typeof base.zoneId !== 'number') return false;
                for (var i = 0; i < list.length; i++) {
                    if (list[i].zoneId === base.zoneId) return false;
                }
                return true;
            }
        };
    }

    S.core.adventures = {
        HIDDEN_TYPES: HIDDEN_TYPES,
        TYPE_FOLDERS: TYPE_FOLDERS,
        VENTURES_FOLDER: VENTURES_FOLDER,
        EVENTS_FOLDER: EVENTS_FOLDER,
        OTHER_FOLDER: OTHER_FOLDER,
        SCENARIOS_FOLDER: SCENARIOS_FOLDER,
        folderOrder:  folderOrder,
        campaignLabel: campaignLabel,
        typeText:     typeText,
        folderPath:   folderPath,
        isVenture:    isVenture,
        byName:       byName,
        hasCampaign:  hasCampaign,
        definitions:  definitions,
        definition:   definition,
        counts:       counts,
        isSpecial:    isSpecial,
        asksFor:      asksFor,
        isSelectable: isSelectable,
        selectable:   selectable,
        label:        label,
        manager:      manager,
        own:          own,
        ownRead:      ownRead,
        ownOpen:      ownOpen,
        entryOf:      entryOf,
        zoneIdOf:     zoneIdOf,
        close:        close
    };

}(Steward));
