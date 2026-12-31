/*
 * Quest probe.
 *
 * Read-only dump of what a quest runner has to decide on and cannot yet
 * assume: every quest of the viewed zone's pool with its mode, the host's
 * state flags and its steps (core quests' reader, with the host's own
 * counts); the client's quest definitions, so quests that are not started
 * can be read; every defined quest start item with its stock and targets;
 * and every timed production item that a quest unlocks, with what the
 * production core says about it; and every workyard of the home island with
 * the raw flags and the verdict on general buffs. Written as JSON under
 * steward/dumps/ as
 * quests-<zone>-<epoch ms>.json.
 *
 * Calls no method of the client's quest manager: the definition map is a
 * plain member read, and IsQuestReadyForSubmit is left out because its side
 * effects are unknown.
 *
 * Never enqueues queue work. Never sends a packet.
 *
 * Loads after production.js; every helper is read at call time.
 */

(function (S) {

    if (!S.modules.diagnostics) S.modules.diagnostics = {};

    // A category of its own, so the JSON never mixes into the quest log lines.
    var CAT = 'diag:questdump';

    var MANAGER_CLASS = 'converted.bluebyte.tso.quests.logic::QuestManagerStatic';

    // Definition names to report; the map also holds adventure and daily quests.
    var QUEST_NAME = /BuffQuest/;

    var QUEST_FLAGS = ['IsActive', 'IsQuestActive', 'IsRunning', 'isFinished'];

    // One failed read becomes a value in the document, never an abort.
    function guard(fn) {
        return S.modules.diagnostics.inspect.guard(fn);
    }

    function list(vec) {
        return S.kernel.hostRead.list(vec) || [];
    }

    // A host value as a JSON value: primitives stay, a vector becomes an array
    // of such values, any other object becomes text.
    function plain(v) {
        if (v === null || v === undefined) return null;
        var tv = typeof v;
        if (tv === 'string' || tv === 'number' || tv === 'boolean') return v;
        if (tv === 'object' && typeof v.length === 'number') {
            var vec = list(v);
            var out = [];
            for (var i = 0; i < vec.length; i++) out.push(plain(vec[i]));
            return out;
        }
        return S.modules.diagnostics.inspect.shortValue(v);
    }

    function plainObject(o) {
        if (!o) return null;
        var out = {};
        for (var k in o) {
            if (S.kernel.is.has(o, k)) out[k] = plain(o[k]);
        }
        return out;
    }

    // The reader's answer with every host value made safe for JSON.
    function stepsRecord(q, opts) {
        var read = S.core.quests.stepsOf(q, opts);
        var out = [];
        for (var i = 0; i < read.steps.length; i++) {
            var step = plainObject(read.steps[i]);
            step.trigger = plainObject(read.steps[i].trigger);
            step.end = plainObject(read.steps[i].end);
            out.push(step);
        }
        return { steps: out, problem: read.problem };
    }

    function flag(q, name) {
        return guard(function () {
            var v = S.kernel.hostRead.call(q, name);
            return v === undefined ? 'absent' : plain(v);
        });
    }

    function questRecord(q) {
        var found = S.core.quests.definition(q);
        var rec = {
            name: guard(function () { return String(q.getQuestName_string()); }),
            key:  guard(function () { return S.core.packets.uidKey(q.GetUniqueId()); }),
            mode: guard(function () { return plain(q.mQuestMode); }),
            specialType: guard(function () { return found.def ? plain(found.def.specialType_string) : null; }),
            definition: found.source
        };
        for (var i = 0; i < QUEST_FLAGS.length; i++) rec[QUEST_FLAGS[i]] = flag(q, QUEST_FLAGS[i]);
        var steps = stepsRecord(q, { host: true });
        rec.steps = steps.steps;
        rec.problem = steps.problem;
        return rec;
    }

    function poolRecords() {
        var vec = list(game.quests.GetQuestPool().GetQuest_vector());
        var out = [];
        for (var i = 0; i < vec.length; i++) {
            var q = vec[i];
            out.push(guard(function () {
                // Half-loaded pool entries lack isFinished; they are no quests.
                if (!q || typeof q.isFinished !== 'function') return { skipped: 'not a quest (no isFinished)' };
                return questRecord(q);
            }));
        }
        return out;
    }

    // { count, quests } from the client's definition map, or 'absent' without
    // the class or the member. count is every key, so an empty quest list can
    // be told from a map that does not enumerate.
    function definitionRecords() {
        var map = null;
        try {
            var cls = game.def(MANAGER_CLASS);
            map = cls ? cls.mQuestContainer_map : null;
        } catch (e) {
            S.kernel.debug(CAT, 'quest definition map unavailable:', e);
        }
        if (!map) return 'absent';
        var count = 0;
        var out = [];
        for (var key in map) {
            count++;
            if (!QUEST_NAME.test(key)) continue;
            out.push(definitionRecord(map, key));
        }
        return { count: count, quests: out };
    }

    function definitionRecord(map, name) {
        var rec = { name: name };
        var steps = guard(function () {
            var entry = map[name];
            var def = entry && entry.questTriggers_vector ? entry : (entry ? entry.mQuestDefinition : null);
            if (!def) return { steps: null, problem: 'entry is not a definition' };
            return stepsRecord({ mQuestDefinition: def });
        });
        rec.steps = steps.steps;
        rec.problem = steps.problem || steps.error || null;
        return rec;
    }

    function startItems() {
        var B = S.core.buffs;
        var names = B.definedNames(B.QUEST_START_PREFIX);
        var out = [];
        for (var i = 0; i < names.length; i++) out.push(startItem(names[i]));
        return out;
    }

    function startItem(name) {
        var B = S.core.buffs;
        return {
            name:     name,
            stock:    guard(function () { return B.stack(name, ''); }),
            buffType: guard(function () { return B.buffTypeOf(name); }),
            targets:  guard(function () { return B.targetsOf(name); })
        };
    }

    // The home island's buildings, or null when the list cannot be read or the
    // viewed zone is not the home island.
    function homeList() {
        if (S.core.zone.isHome() !== true) return null;
        var r = S.core.buildings.listRead();
        return S.kernel.read.isOk(r) ? r.value : null;
    }

    // { building name: how many stand }, or null as homeList.
    function homeBuildings() {
        var all = homeList();
        if (!all) return null;
        var counts = {};
        for (var i = 0; i < all.length; i++) {
            var name = S.core.buildings.name(all[i]);
            if (!name) continue;
            counts[name] = (counts[name] || 0) + 1;
        }
        return counts;
    }

    // Every workyard of the home island and what decides whether it takes a
    // general buff; null as homeList.
    function workyards() {
        var all = homeList();
        if (!all) return null;
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (S.core.buildings.isWorkyard(all[i]) === true) out.push(workyardRecord(all[i]));
        }
        return out;
    }

    function workyardRecord(b) {
        var B = S.core.buildings;
        return {
            name:  B.name(b),
            grid:  B.grid(b),
            level: B.levelOf(b),
            flags: guard(function () { return B.workyardBuffFlags(b); }),
            takesWorkyardBuff: guard(function () { return B.takesWorkyardBuff(b); })
        };
    }

    function matchingBuildings(item, counts) {
        if (!counts) return null;
        var n = 0;
        for (var name in counts) {
            if (!S.kernel.is.has(counts, name)) continue;
            if (S.core.buffs.adventureTarget(item, name).via !== null) n += counts[name];
        }
        return n;
    }

    // type is the timed list the definition stands in. queue is where the item is
    // made, null while the game does not list it as produceable; the reads after
    // it are of that queue.
    function questItem(type, name, requiresQuest, counts) {
        var P = S.core.production;
        var B = S.core.buffs;
        var queue = guard(function () { return P.queueIdFor(name); });
        return {
            type:          type,
            name:          name,
            requiresQuest: requiresQuest,
            itemInfo:      guard(function () { return P.itemInfo(type, name); }),
            produceable:   guard(function () { return P.isProduceable(name); }),
            queue:         queue,
            isProducible:  guard(function () { return P.isProducible(queue, name); }),
            profile:       guard(function () { return P.profile(queue); }),
            entries:       guard(function () { return P.entries(queue); }),
            stockOf:       guard(function () { return P.stockOf(queue, name); }),
            buffStock:     guard(function () { return B.stock(name, ''); }),
            buffType:      guard(function () { return B.buffTypeOf(name); }),
            targets:       guard(function () { return B.targetsOf(name); }),
            targetGroup:   guard(function () { return B.adventureTarget(name, '').group; }),
            buildings:     guard(function () { return matchingBuildings(name, counts); })
        };
    }

    // Every timed definition that names a required quest, over the queue types
    // the home island has; null when those cannot be read.
    function questItems() {
        var types = S.core.production.queueTypes();
        if (types === null) return null;
        var counts = homeBuildings();
        var out = [];
        for (var i = 0; i < types.length; i++) addTypeItems(out, types[i].type, counts);
        return out;
    }

    function addTypeItems(out, type, counts) {
        var defs = guard(function () { return list(game.def('global').timedProductions_vector[type]); });
        if (defs.error) {
            out.push({ type: type, error: defs.error });
            return;
        }
        for (var i = 0; i < defs.length; i++) {
            var item = guard(function () {
                var requires = defs[i].requiresQuest;
                return requires ? { name: defs[i].name_string, requiresQuest: String(requires) } : null;
            });
            if (!item) continue;
            if (item.error) out.push({ type: type, error: item.error });
            else out.push(questItem(type, item.name, item.requiresQuest, counts));
        }
    }

    // The whole document, in one read pass so the star menu, the queues and
    // the buildings are read once. The building snapshot is dropped first
    // because the scheduler may be paused and the per-tick one stale.
    function record() {
        try { S.core.buildings.invalidate(); } catch (e) { /* the reads below report it */ }
        return S.kernel.hostRead.pass(function () {
            return {
                zoneId:      guard(function () { return S.core.zone.id(); }),
                home:        guard(function () { return S.core.zone.isHome(); }),
                pool:        guard(poolRecords),
                definitions: guard(definitionRecords),
                startItems:  guard(startItems),
                questItems:  guard(questItems),
                workyards:   guard(workyards)
            };
        });
    }

    function dump() {
        var doc = record();
        var text = null;
        try { text = JSON.stringify(doc, null, 2); }
        catch (e) { S.kernel.warn(CAT, 'quest document not printable:', e); }
        if (text === null) return;

        var w = S.kernel.files.writeDump(S.kernel.files.dumpFileName('quests', doc.zoneId), text);
        if (w.ok) {
            S.kernel.log(CAT, 'quests written to ' + w.path);
            S.kernel.ui.notify('Quests dumped to ' + w.path + '.');
        } else {
            S.kernel.warn(CAT, w.path ? 'write failed: ' + w.message
                                      : 'no writable dumps folder, logging the document');
            var inspect = S.modules.diagnostics.inspect;
            inspect.logChunks(CAT, inspect.sectionsOf(doc));
        }
    }

    S.modules.diagnostics.quests = { dump: dump, record: record };

}(Steward));
