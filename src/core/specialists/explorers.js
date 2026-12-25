/*
 * Explorer-specific helpers.
 *
 * Companion to `core/specialists.js` for behaviour that only applies to
 * the explorer family. Mirrors the layout of `core/specialists/geologists.js`.
 *
 * What lives here:
 *   - treasureTaskTable / applySkills / allSpecSkills — task durations,
 *     present rolls and loot counts on the live event's tables and trait
 *     bonus rolls
 *   - pickEventRateIndex — the event pick: best items/hour, or a task
 *     within EVENT_BONUS_BAND of it with more trait bonus rolls
 *   - biasFromTrait + classifyEffect / classifyEntry / familyForEffect —
 *     trait-skill scoring documented in docs/traits/EXPLORER.md
 *   - timeBonusOf / eventTaskRates — per-variant event items/hour, shared
 *     by bestTaskForEvent and estimateEventItems; an optional diag object
 *     records the reads that fell back
 *   - estimateEventItems(nowMs, opts) — event items per hour, per day and
 *     until the item-drop phase ends, each explorer counted on the task
 *     the dispatch chooser gives it (opts.pick, default chooseTask), loot
 *     count traits on the event's tables included; an incomplete explorer
 *     read is reported, not hidden
 *   - familyFromBias / pickAdventureSubtask / bestTaskForEvent /
 *     activeEventContext / forceTreasureOnEventsEnabled /
 *     eventBeatsHostDefaultEnabled / userDefaultTask
 *   - runnableTasks / longestIn — the searches the player's level and the
 *     explorer's skills allow, and the longest of them in a family
 *   - isEventTreasureTask / eventTreasureAllowed / eventRoutingOn /
 *     eventTreasurePick — the event routing: while a treasure event drops
 *     items, an explorer without a user override is sent only on an event
 *     treasure search it can run
 *   - pickTask — the trait-aware explorer routing (precedence chain
 *     described inline)
 *   - KIND_HINTS / kindHint / normalizeKindTasks / kindSettingFrom /
 *     kindSetting / restrictionFor / chooseTask / taskAllowed — the
 *     per-kind allowed
 *     searches (settings `explorers.kinds`) layered over pickTask; every
 *     caller that shows or sends a task goes through chooseTask so the
 *     task shown is the task sent
 *   - taskFamilyOf(taskEnum) — explorer enum → 'treasure' | 'adventure'
 *
 * What stays in `core/specialists.js`:
 *   - generic listing / classification / status (explorers() listing
 *     sugar, isExplorer(), isExploring(), currentTask())
 *   - EXPLORER_TASK_PACKET + RAW_TO_EXPLORER_TASK + rawToExplorerTask —
 *     dispatch-level enum↔packet mappings consumed by the unified send().
 *     rawToExplorerTask is also exposed on the public namespace so
 *     this file can call it.
 */

(function (S) {

    if (!S.core.specialists) S.core.specialists = {};

    var LOOT_MODIFIERS = {
        changeloottablerolls: true,
        changelootcount:      true,
        changelootchance:     true
    };

    // Token for Lovely-trait private variants (`FindTreasure_Lovely_Short`,
    // `FindTreasure_Lovely_Prolonged_Easter`, …). The runtime gate is the
    // event suffix when one is present, otherwise the trait owner. See
    // docs/traits/EXPLORER.md "Trait-private drop tables".
    var LOVELY_TOKEN = '_Lovely';

    // Trait bonus rolls (buffs, books) cannot be priced in presents, and a
    // plain explorer's presents/hour differs by under 2% between Medium and
    // Prolonged, so during an event a task within this fraction of the best
    // rate that adds bonus rolls wins.
    var EVENT_BONUS_BAND = 0.10;

    // Build the live treasure-task table. taskId=1 family. Keeps only the
    // event treasure searches (isEventTreasureTask): the skill-locked
    // searches (4=Erudite, 5=BeanACollada) have no event table, so the
    // event-aware optimiser leaves them out — autoTSO matches this
    // exclusion at user_auto.js:4439.
    function treasureTaskTable() {
        var out = [];
        // Own walk, not hostRead.list: a throw midway must keep the rows already pushed.
        try {
            if (typeof game === 'undefined' || !game || typeof game.def !== 'function') return out;
            var globalDef = game.def('global');
            if (!globalDef) return out;
            var family = globalDef.specialistTaskDefinitions_vector &&
                         globalDef.specialistTaskDefinitions_vector[1];
            if (!family) return out;
            var subs = family.subtasks_vector;
            if (!subs) return out;
            var len = (typeof subs.length === 'number') ? subs.length : 0;
            for (var i = 0; i < len; i++) {
                var t = subs[i];
                if (!t) continue;
                var enumVal = S.core.specialists.rawToExplorerTask(1, t.subTaskID);
                if (!enumVal || !isEventTreasureTask(enumVal)) continue;
                out.push({
                    enumVal:          enumVal,
                    subTaskID:        t.subTaskID,
                    duration:         t.duration,
                    taskType_string:  t.taskType_string || ''
                });
            }
        } catch (e) {
            S.kernel.warn('specialists', 'treasureTaskTable threw:', e);
        }
        return out;
    }

    // Apply an explorer's skills to a task: { duration, rolls, bonusRolls }.
    // Follows autoTSO calculateDailyItems (user_auto.js:4441-4461) for the
    // duration. A skill entry's level_vector[level-1] holds an array of
    // skillDef effects; each effect targets either ALL tasks (empty
    // type_string) or a specific 'FindTreasure<TaskType>' task. Modifiers
    // we honour:
    //   - 'searchtime' → either replaces duration (value !== 0) or applies
    //     duration = duration * multiplier + adder
    //   - 'changeloottablerolls' (typed effects only; an empty type_string
    //     adds no rolls) →
    //       rolls: present rolls on `eventCode`'s tables. The largest
    //       multiplier of the effects that reach the event's standard
    //       table (default 1) plus their adders × chance, floored at 0,
    //       plus the adders × chance on the event's Lovely table, floored
    //       at 0. Lovely is kept apart because her standard event table
    //       carries add=-1 while her Lovely event table carries +1/+2, and
    //       each table rolls on its own. Without `eventCode` rolls is 1.
    //       bonusRolls: adders × chance on trait-private tables (buffs,
    //       books, not presents). They cannot be priced in presents and
    //       only steer the event pick (pickEventRateIndex).
    //   - 'changelootcount' → how many items each roll on the table
    //     drops. An effect that reaches the event's standard or Lovely
    //     table (eventTableHit) scales that table by
    //     1 + (multiplier - 1) × chance, a non-finite or non-positive
    //     multiplier counting as 1. Several hits on one table multiply
    //     (×1.09 and ×2 give ×2.18). It is an expected value, with no
    //     floor per roll. lootCount is the standard table's factor.
    // itemFactor = rolls on each event table × that table's loot count,
    // the multiplier of the task's event value; 1 without `eventCode`.
    //
    // Each skill's members are read once into a local, because the AIR
    // bridge can report a member and then lose it on the next read. With
    // `diag`, a read that failed this time sets diag.skill: getLevel
    // missing or not a finite number, getDefinition missing or empty, or
    // the skill threw. A learned skill whose definition has no entry for
    // its level, and a level of 0 (not learned), are the host's real
    // answer and set nothing. diag never changes the return value.
    function applySkills(task, allSkills, eventCode, diag) {
        var duration = task.duration;
        var mult = 1, addStd = 0, addLovely = 0, bonus = 0;
        var countStd = 1, countLovely = 1;
        if (!allSkills) return { duration: duration, rolls: 1, bonusRolls: 0, itemFactor: 1, lootCount: 1 };
        for (var i = 0; i < allSkills.length; i++) {
            var skill = allSkills[i];
            try {
                var gl = S.kernel.hostRead.fn(skill, 'getLevel');
                if (!gl) {
                    if (diag) diag.skill = true;
                    continue;
                }
                var raw = gl.call(skill);
                if (diag && !S.kernel.is.finite(raw)) diag.skill = true;
                var lvl = raw - 1;
                if (lvl < 0) continue;
                var def = S.kernel.hostRead.call(skill, 'getDefinition', null, null);
                if (!def) {
                    if (diag) diag.skill = true;
                    continue;
                }
                if (!def.level_vector || !def.level_vector[lvl]) continue;
                var effects = def.level_vector[lvl];
                // Own walk, not hostRead.list: a throw midway keeps the effects already applied.
                var elen = (typeof effects.length === 'number') ? effects.length : 0;
                for (var e = 0; e < elen; e++) {
                    var eff = effects[e];
                    if (!eff) continue;
                    var typeStr = eff.type_string || '';
                    var matches = (typeStr.length === 0) ||
                                  (typeStr === ('FindTreasure' + task.taskType_string));
                    if (!matches) continue;
                    var modStr = (eff.modifier_string || '').toLowerCase();
                    if (modStr === 'searchtime') {
                        if (eff.value !== 0) duration = eff.value;
                        else                 duration = (duration * (eff.multiplier || 1)) + (eff.adder || 0);
                    } else if (modStr === 'changeloottablerolls' && typeStr.length > 0) {
                        var adder = S.kernel.is.finite(eff.adder) ? eff.adder : 0;
                        var weighted = adder * effectChance(eff);
                        if (eventCode) {
                            var hit = eventTableHit(eff, eventCode);
                            if (hit === 'standard') {
                                if (S.kernel.is.finite(eff.multiplier) && eff.multiplier > mult) mult = eff.multiplier;
                                addStd += weighted;
                            } else if (hit === 'lovely') {
                                addLovely += weighted;
                            }
                        }
                        if (adder > 0 && isBonusRollEffect(eff)) bonus += weighted;
                    } else if (modStr === 'changelootcount' && eventCode) {
                        var countHit = eventTableHit(eff, eventCode);
                        if (countHit === 'standard' || countHit === 'lovely') {
                            var cm = (S.kernel.is.finite(eff.multiplier) && eff.multiplier > 0) ? eff.multiplier : 1;
                            var factor = 1 + (cm - 1) * effectChance(eff);
                            if (countHit === 'standard') countStd *= factor;
                            else                         countLovely *= factor;
                        }
                    }
                }
            } catch (err) {
                // Skip this skill; the read can succeed next time.
                if (diag) diag.skill = true;
            }
        }
        var stdRolls = Math.max(0, mult + addStd);
        var lovelyRolls = Math.max(0, addLovely);
        var rolls = eventCode ? stdRolls + lovelyRolls : 1;
        var itemFactor = eventCode ? stdRolls * countStd + lovelyRolls * countLovely : 1;
        return { duration: duration, rolls: rolls, bonusRolls: bonus,
                 itemFactor: itemFactor, lootCount: countStd };
    }

    // Concat skill tree + dynamic (equipment / buff) skills into one list,
    // matching autoTSO at user_auto.js:4443. Each member is read once into
    // a local. With `diag`, a throw in the walk sets diag.skills (a read
    // that can succeed next time); a spec without a skill tree, a tree or
    // skill list without getItems_vector, or no items set nothing.
    function allSpecSkills(spec, diag) {
        var out = [];
        if (!spec) return out;
        // Own walk, not hostRead.list: a null v1 must throw so the catch skips v2 too.
        try {
            var tree = S.kernel.hostRead.call(spec, 'getSkillTree', null, null);
            var g1 = S.kernel.hostRead.fn(tree, 'getItems_vector');
            if (g1) {
                var v1 = g1.call(tree);
                var l1 = (typeof v1.length === 'number') ? v1.length : 0;
                for (var i = 0; i < l1; i++) if (v1[i]) out.push(v1[i]);
            }
            var dyn = spec.skills;
            var g2 = S.kernel.hostRead.fn(dyn, 'getItems_vector');
            if (g2) {
                var v2 = g2.call(dyn);
                var l2 = (typeof v2.length === 'number') ? v2.length : 0;
                for (var j = 0; j < l2; j++) if (v2[j]) out.push(v2[j]);
            }
        } catch (e) {
            if (diag) diag.skills = true;
        }
        return out;
    }

    // ---------------------------------------------------------------
    // biasFromTrait — score an explorer's trait-skill effects into
    // {treasure, adventure, deposit, other} buckets so callers can pick
    // the best dispatch family. Mirrors the algorithm documented in
    // docs/traits/EXPLORER.md and exercised by docs/analysis/parse-specialists-dump.js.
    //
    // Per-effect rules:
    //   - Loot modifiers (changeloottablerolls / changelootcount /
    //     changelootchance): weight = max(adder, multiplier-1) * chance,
    //     positive only.
    //   - searchTime: weight = (1 - multiplier) * chance, signed.
    //     <1 multiplier = faster (bonus); >1 = slower (penalty).
    //     Captures Nora the Explorer's "treasure actively discouraged"
    //     signal (×1.5 searchTime on every treasure variant).
    //   - Other modifiers (modifierEffect, unlockTask, …): skipped.
    //
    // Family dispatch: type_string prefix → family. IntrepidLoot is
    // grouped with FindAdventureZone* per `wildDetermination`'s effect
    // list (resolved open question 5 in docs/traits/EXPLORER.md).
    //
    // Seasonal gating: an effect whose name_string lists ONLY event-
    // suffixed loot-table identifiers (no plain entry) only contributes
    // when one of its events is currently live. opts.activeEvents is
    // the Set of live event codes; pass null to treat every event as
    // live (used by the off-event vs on-event audit).
    //
    // opts.eventBoost: when > 0 AND any event is live, add this constant
    // to the treasure score. Implements the "no adventure during events"
    // rule purely additively — never mutates the host's trait/skill
    // objects. pickTask no longer passes it: its event routing sends
    // every explorer on an event treasure search before scoring runs.
    // ---------------------------------------------------------------

    function familyForEffect(eff) {
        var typeStr = eff.type_string || '';
        var nameFirst = '';
        var ns = eff.name_string || '';
        if (ns) {
            var commaIdx = ns.indexOf(',');
            nameFirst = (commaIdx === -1 ? ns : ns.substring(0, commaIdx));
        }
        var tag = typeStr || nameFirst;
        if (tag.indexOf('FindTreasure') === 0)         return 'treasure';
        if (tag.indexOf('FindAdventureZone') === 0)    return 'adventure';
        if (tag.indexOf('FindAdventure_') === 0)       return 'adventure';
        if (tag.indexOf('IntrepidLoot') === 0)         return 'adventure';
        if (tag.indexOf('FindDeposit') === 0)          return 'deposit';
        return 'other';
    }

    // Classify one comma-separated name_string entry. Returns
    // 'plain' | 'lovely' | 'trait-private' | 'event:<code>' | 'other'.
    function classifyEntry(entry, typeTag) {
        if (!entry) return 'other';
        if (entry === typeTag) return 'plain';
        // Event suffix wins over the _Lovely token: a table like
        // 'FindTreasure_Lovely_Short_Easter' only exists when Easter is
        // live, so the runtime gate is the event. Vocabulary lives in
        // core/events.js (suffixToCode) so it stays in sync with the
        // event-data table.
        var eventCode = S.core.events.suffixToCode(entry);
        if (eventCode) return 'event:' + eventCode;
        if (entry.indexOf(LOVELY_TOKEN) > -1) return 'lovely';
        if (entry.indexOf('FindTreasure_') === 0)  return 'trait-private';
        if (entry.indexOf('FindAdventure_') === 0) return 'trait-private';
        if (entry === 'IntrepidLoot')              return 'trait-private';
        return 'other';
    }

    // An effect's name_string as a list of trimmed, non-empty entries, and
    // whether the host cut the list short (it ends long lists with '…').
    // The marker is stripped; callers decide what a hidden tail means.
    function nameEntries(eff) {
        var raw = (eff && eff.name_string) || '';
        var truncated = raw.indexOf('…') > -1;
        if (truncated) raw = raw.split('…').join('');
        raw = raw.replace(/^\s+|\s+$/g, '').replace(/,$/, '');
        var parts = raw.length ? raw.split(',') : [];
        var entries = [];
        for (var i = 0; i < parts.length; i++) {
            var e = parts[i].replace(/^\s+|\s+$/g, '');
            if (e) entries.push(e);
        }
        return { entries: entries, truncated: truncated };
    }

    // An effect's chance to fire: a missing or zero chance means always.
    function effectChance(eff) {
        return (typeof eff.chance === 'number' && eff.chance) ? eff.chance : 1;
    }

    // Which of `eventCode`'s loot tables a loot effect reaches: 'standard',
    // 'lovely' or null. An empty name_string matches by type_string alone,
    // so it reaches the standard table.
    function eventTableHit(eff, eventCode) {
        var n = nameEntries(eff);
        if (!n.entries.length) return 'standard';
        var i;
        for (i = 0; i < n.entries.length; i++) {
            if (S.core.events.suffixToCode(n.entries[i]) === eventCode) {
                return n.entries[i].indexOf(LOVELY_TOKEN) > -1 ? 'lovely' : 'standard';
            }
        }
        // The host lists every event once it lists several, and cuts long
        // lists with '…': a cut list that names another event's table is
        // taken to reach the live event's matching table too.
        if (n.truncated) {
            for (i = 0; i < n.entries.length; i++) {
                if (S.core.events.suffixToCode(n.entries[i]) !== null) {
                    return n.entries[i].indexOf(LOVELY_TOKEN) > -1 ? 'lovely' : 'standard';
                }
            }
        }
        return null;
    }

    // Whether a loot effect rolls only on trait-private tables (buff and
    // book tables that never drop presents).
    function isBonusRollEffect(eff) {
        var entries = nameEntries(eff).entries;
        if (!entries.length) return false;
        var typeTag = eff.type_string || '';
        for (var i = 0; i < entries.length; i++) {
            if (classifyEntry(entries[i], typeTag) !== 'trait-private') return false;
        }
        return true;
    }

    function classifyEffect(eff) {
        var typeTag = eff.type_string || '';
        // A truncated list is classified on its visible entries; a hidden
        // plain entry would only shift the result from event-gated to
        // mixed (more permissive).
        var entries = nameEntries(eff).entries;
        if (entries.length === 0) {
            return { mode: 'year-round', events: [] };
        }
        var hasPlain = false, hasLovely = false, hasPrivate = false;
        var events = {};
        for (var i = 0; i < entries.length; i++) {
            var c = classifyEntry(entries[i], typeTag);
            if      (c === 'plain')         hasPlain = true;
            else if (c === 'lovely')        hasLovely = true;
            else if (c === 'trait-private') hasPrivate = true;
            else if (c.indexOf('event:') === 0) events[c.substring(6)] = true;
        }
        var alwaysOn = hasPlain || hasLovely || hasPrivate;
        var eventList = [];
        for (var k in events) if (Object.prototype.hasOwnProperty.call(events, k)) eventList.push(k);
        var mode;
        if (alwaysOn && eventList.length) mode = 'mixed';
        else if (alwaysOn)                mode = 'year-round';
        else if (eventList.length)        mode = 'event-gated';
        else                              mode = 'unknown';
        return { mode: mode, events: eventList };
    }

    function biasFromTrait(spec, opts) {
        opts = opts || {};
        var activeEvents = opts.activeEvents;            // Set / object map / null
        var eventBoost   = opts.eventBoost || 0;
        var scores = { treasure: 0, adventure: 0, deposit: 0, other: 0 };
        // The skill collection and each trait's members are read once into
        // a local: the AIR bridge can report a member and lose it on the
        // next read.
        var dyn = spec ? spec.skills : null;
        var gi = S.kernel.hostRead.fn(dyn, 'getItems_vector');
        if (!gi) return scores;
        // Walk the trait-skill collection (spec.skills); the universal
        // skill tree is excluded — biasFromTrait is about per-type traits,
        // not invested skill levels. Skip the universal premium buff.
        // Own walk, not hostRead.list: a null traits vector throws to the caller.
        var traits = gi.call(dyn);
        var tlen = (typeof traits.length === 'number') ? traits.length : 0;
        for (var i = 0; i < tlen; i++) {
            var trait = traits[i];
            if (!trait) continue;
            var sid = -1;
            try { sid = S.kernel.hostRead.call(trait, 'getId', null, -1); }
            catch (e) { sid = -1; }
            if (sid === 301) continue;  // friendpremiumbuff1 — universal premium buff

            var lvl = -1;
            try { lvl = S.kernel.hostRead.call(trait, 'getLevel', null, -1); }
            catch (e) { lvl = -1; }
            if (lvl <= 0) continue;

            var def = null;
            try { def = S.kernel.hostRead.call(trait, 'getDefinition', null, null); }
            catch (e) { /* skip */ }
            if (!def || !def.level_vector || !def.level_vector[lvl - 1]) continue;
            var effs = S.kernel.hostRead.list(def.level_vector[lvl - 1]) || [];
            for (var e = 0; e < effs.length; e++) {
                var eff = effs[e];
                if (!eff) continue;
                var mod = (eff.modifier_string || '').toLowerCase();
                var chance = effectChance(eff);
                var weight = 0;
                if (LOOT_MODIFIERS[mod]) {
                    var loot = Math.max(eff.adder || 0, (eff.multiplier || 1) - 1) * chance;
                    if (loot <= 0) continue;
                    weight = loot;
                } else if (mod === 'searchtime') {
                    weight = (1 - (eff.multiplier || 1)) * chance;
                } else {
                    continue;
                }

                // Seasonal gating — event-gated effects only fire when
                // one of their events is in activeEvents. Pass
                // activeEvents=null (or 'ANY') to count every event as
                // live (audit / always-on score).
                var cls = classifyEffect(eff);
                if (cls.mode === 'event-gated' && activeEvents && activeEvents !== 'ANY') {
                    var matched = false;
                    for (var ec = 0; ec < cls.events.length; ec++) {
                        if (activeEvents[cls.events[ec]]) { matched = true; break; }
                    }
                    if (!matched) continue;
                }

                scores[familyForEffect(eff)] += weight;
            }
        }

        // "No adventure during events" boost — purely additive to OUR
        // scoring, no host mutation. Only applied when a caller passes
        // opts.eventBoost.
        var hasEvent = (activeEvents === 'ANY') ||
                       (!!activeEvents && objectHasAnyKey(activeEvents));
        if (eventBoost > 0 && hasEvent) {
            scores.treasure += eventBoost;
        }

        return scores;
    }

    function objectHasAnyKey(obj) {
        if (!obj) return false;
        for (var k in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, k)) return true;
        }
        return false;
    }

    // Convenience: highest-scoring family from biasFromTrait, or null
    // when no family scores positive (caller should fall back to the
    // user default).
    function familyFromBias(spec, opts) {
        var s = biasFromTrait(spec, opts);
        var best = null, bestScore = 0;
        var keys = ['treasure', 'adventure', 'deposit', 'other'];
        for (var i = 0; i < keys.length; i++) {
            if (s[keys[i]] > bestScore) {
                best = keys[i];
                bestScore = s[keys[i]];
            }
        }
        return best;
    }

    // Explorer speed bonus from the specialist description, in percent
    // (100 = normal speed, 200/250/300 for faster explorer types, see the
    // table in docs/traits/EXPLORER.md). Falls back to 100 when the host
    // object or the value is missing so a rate is still computable.
    // Each member is read once into a local. With `diag`, the fallback is
    // told apart: a description that is missing, null or throws, or a time
    // bonus that throws or is not a positive number, is a read that can
    // succeed next time (diag.timeBonus); a readable description without
    // GetTimeBonus cannot change on a re-read (diag.speedDefault). diag
    // never changes the return value.
    function timeBonusOf(spec, diag) {
        try {
            var desc = S.kernel.hostRead.call(spec, 'GetSpecialistDescription', null, null);
            if (desc && typeof desc === 'object') {
                var gt = S.kernel.hostRead.fn(desc, 'GetTimeBonus');
                if (!gt) {
                    if (diag) diag.speedDefault = true;
                    return 100;
                }
                var b = gt.call(desc);
                if (typeof b === 'number' && b > 0) return b;
            }
        } catch (e) { /* fall back to 100 below */ }
        if (diag) diag.timeBonus = true;
        return 100;
    }

    // Event items per hour for each treasure-search variant this explorer
    // can run during `eventCode`. One entry per task that has a matching
    // event treasure value: { enumVal, duration, timeBonus, hours, rolls,
    // bonusRolls, items, perHour }. `duration` is the skill-adjusted subtask
    // duration in ms before the time bonus; `hours` divides by the percent
    // time bonus (ms / (bonus / 100) / 3600000 = ms / bonus / 36000), as
    // autoTSO calculateDailyItems does. `rolls`, `bonusRolls` and
    // `lootCount` (the standard table's loot count) come from applySkills;
    // `items` is the task's event value × applySkills' itemFactor (rolls
    // on each event table × its loot count) × the event's level
    // multiplier. bestTaskForEvent and the event-item
    // estimate both read this list so the dispatch choice and the displayed
    // estimate cannot diverge. Returns [] when host data isn't reachable or
    // the event has no treasure value table.
    //
    // `allowed` (optional array of ExplorerTask values) drops every variant
    // not in it, so a kind restricted to some searches is rated only on
    // those. Without it every variant is rated.
    //
    // `diag` (optional object) collects the reads that fell back:
    // diag.skills (allSpecSkills), diag.skill (applySkills), diag.timeBonus
    // and diag.speedDefault (timeBonusOf). diag.fallback is set when any of
    // the first three is: the rate stood on data that a re-read may change.
    // speedDefault alone does not set it. The entries are the same with or
    // without diag, so dispatch callers pass none.
    function eventTaskRates(spec, eventCode, allowed, diag) {
        var out = [];
        if (!spec || !eventCode) return out;
        var values = (S.core.events && S.core.events.treasureValues)
            ? S.core.events.treasureValues(eventCode) : [];
        if (!values || !values.length) return out;
        var levelMult = (S.core.events && typeof S.core.events.levelMultiplier === 'function')
            ? S.core.events.levelMultiplier(eventCode) : 1;

        var tasks = treasureTaskTable();
        if (!tasks.length) return out;

        var skillList = allSpecSkills(spec, diag);
        var timeBonus = timeBonusOf(spec, diag);

        for (var i = 0; i < tasks.length && i < values.length; i++) {
            var t = tasks[i];
            if (allowed && indexOfValue(allowed, t.enumVal) === -1) continue;
            var applied = applySkills(t, skillList, eventCode, diag);
            var hours = applied.duration / timeBonus / 36000;
            if (!(hours > 0)) continue;
            var items = values[i] * applied.itemFactor * levelMult;
            out.push({
                enumVal:    t.enumVal,
                duration:   applied.duration,
                timeBonus:  timeBonus,
                hours:      hours,
                rolls:      applied.rolls,
                bonusRolls: applied.bonusRolls,
                lootCount:  applied.lootCount,
                items:      items,
                perHour:    items / hours
            });
        }
        if (diag && (diag.skills || diag.skill || diag.timeBonus)) diag.fallback = true;
        return out;
    }

    // Position of `value` in `list` (strict equality), -1 when absent or
    // when `list` is not an array-like.
    function indexOfValue(list, value) {
        if (!list || typeof list.length !== 'number') return -1;
        for (var i = 0; i < list.length; i++) if (list[i] === value) return i;
        return -1;
    }

    // Index of the highest-perHour entry in an eventTaskRates list, or -1
    // when empty. First maximum wins so ties keep the shorter variant.
    function bestRateIndex(rates) {
        var best = -1;
        var bestRate = -1;
        for (var i = 0; i < rates.length; i++) {
            if (rates[i].perHour > bestRate) { bestRate = rates[i].perHour; best = i; }
        }
        return best;
    }

    // Index of the task to send during an event: among the entries within
    // EVENT_BONUS_BAND of the best perHour, the one with the most trait
    // bonus rolls, then the higher perHour; on a full tie the earlier task
    // stays. Without bonus rolls this is bestRateIndex's answer. -1 when
    // empty.
    function pickEventRateIndex(rates) {
        var top = bestRateIndex(rates);
        if (top === -1) return -1;
        var floor = rates[top].perHour * (1 - EVENT_BONUS_BAND);
        var best = top;
        for (var i = 0; i < rates.length; i++) {
            if (rates[i].perHour < floor) continue;
            var b = rates[i].bonusRolls || 0;
            var bb = rates[best].bonusRolls || 0;
            if (b > bb || (b === bb && rates[i].perHour > rates[best].perHour)) best = i;
        }
        return best;
    }

    // Best treasure-search variant for this explorer during a treasure-
    // event-active context: the enumVal pickEventRateIndex chooses from
    // eventTaskRates (best items/hour, or a task within EVENT_BONUS_BAND of
    // it with more trait bonus rolls), limited to `allowed` when given.
    // Returns null when no rate is computable.
    function bestTaskForEvent(spec, eventCode, allowed) {
        var rates = eventTaskRates(spec, eventCode, allowed);
        var idx = pickEventRateIndex(rates);
        return idx === -1 ? null : rates[idx].enumVal;
    }

    // Build the "active treasure-event" context: { events: { code: true },
    // anyTreasureEvent: bool, treasureEventCode: <one code> }. Treasure
    // events are those in their `_Content` phase (items still dropping);
    // cooldown / shop-only events don't count.
    function activeEventContext() {
        var ctx = { events: {}, anyTreasureEvent: false, treasureEventCode: null };
        try {
            var active = S.core.events.active();
            for (var i = 0; i < active.length; i++) {
                var ev = active[i];
                var inTreasure = !!(ev.categories && ev.categories.treasure);
                if (!inTreasure) continue;
                ctx.events[ev.code] = true;
                if (!ctx.treasureEventCode) ctx.treasureEventCode = ev.code;
                ctx.anyTreasureEvent = true;
            }
        } catch (e) { /* swallow — context just stays empty */ }
        return ctx;
    }

    // The task the dispatcher would send `spec` on, for the estimate when
    // the caller passes no chooser: chooseTask's task, or null when the
    // explorer is idle or no task is known. No Short fallback here; that
    // rule belongs to the explorers module, which passes its own chooser.
    function defaultPick(spec, ctx) {
        var p = chooseTask(spec, { ctx: ctx });
        return (p && !p.idle && p.task) ? p.task : null;
    }

    // Event items the player's explorers bring in while the treasure
    // event's item-drop phase (_Content) runs. Each explorer counts once,
    // on the task the dispatcher would send it on: opts.pick(spec, ctx)
    // when the caller passes one (the explorers module's full chooser with
    // overrides and templates), else chooseTask. An explorer sent on a
    // task that is not an event treasure search counts as `elsewhere`, one
    // without a task as `idle`; neither adds items. The rate comes from
    // eventTaskRates on that one task, so extra loot rolls and loot-count
    // traits that reach the event's tables are included.
    //
    // The explorer list is read with readiness (byTypeRead). An incomplete
    // read is reported, not hidden: `read` is the list's state and `lost`
    // the entries it could not read; `unrated` counts explorers whose kind
    // read null, whose chooser threw or whose rate stood on a fallback read
    // (see eventTaskRates' diag). `complete` is true only for an ok list
    // with nothing unrated; an incomplete estimate marks the open read pass
    // unsettled so a view redraws once the game has caught up.
    // `speedDefault` counts explorers rated at speed 100 because their
    // description has no time bonus; a re-read cannot change that, so it
    // does not make the estimate incomplete.
    //
    // Returns null when no treasure event is live, else { code, name,
    // resource, explorers, counted, elsewhere, idle, perHour, perDay,
    // endTime, hoursLeft, untilEnd, read, lost, unrated, speedDefault,
    // complete }. hoursLeft / untilEnd are null when the event's stop date
    // is unknown, and untilEnd also when the list was unreadable. nowMs
    // defaults to the current epoch time.
    function estimateEventItems(nowMs, opts) {
        opts = opts || {};
        var ctx = activeEventContext();
        if (!ctx.anyTreasureEvent) return null;
        var code = ctx.treasureEventCode;
        var now = (typeof nowMs === 'number') ? nowMs : new Date().getTime();
        var R = S.kernel.read;
        var c = S.core.specialists;

        var ev = null;
        try {
            var active = S.core.events.active();
            for (var a = 0; a < active.length; a++) {
                if (active[a] && active[a].code === code) { ev = active[a]; break; }
            }
        } catch (e) { /* ev stays null */ }
        // The item-drop phase can end before the shop phase; prefer it.
        var end = ev ? ((ev.endTimes && ev.endTimes.treasure) || ev.endTime) : null;
        if (typeof end !== 'number') end = null;

        var r;
        try { r = c.byTypeRead(S.SpecialistType.Explorer); }
        catch (e) {
            S.kernel.warn('specialists', 'estimateEventItems: listing explorers threw:', e);
            r = R.unreadable(R.message(e));
        }
        var readable = R.has(r);
        var list = (readable && r.value) ? r.value : [];

        var counted = 0, elsewhere = 0, idle = 0, unrated = 0, speedDefault = 0;
        var perHour = 0;
        var cause = null;
        var logged = false;
        for (var i = 0; i < list.length; i++) {
            var spec = list[i];
            // A null kind on a listed explorer means its type read flipped
            // since the list was read: still counted, as dispatch would
            // send it this pass, but the figure is not settled.
            var why = (c.kind(spec) === null) ? 'kind' : null;
            var task = null;
            var picked = true;
            try {
                task = opts.pick ? opts.pick(spec, ctx) : defaultPick(spec, ctx);
            } catch (e) {
                picked = false;
                if (!why) why = 'pick';
            }
            if (picked) {
                if (!task) {
                    idle++;
                } else if (!isEventTreasureTask(task)) {
                    elsewhere++;
                } else {
                    var d = {};
                    var rates;
                    try { rates = eventTaskRates(spec, code, [task], d); }
                    catch (e) {
                        rates = [];
                        if (!why) why = 'rates';
                    }
                    if (!rates.length) {
                        elsewhere++;
                    } else {
                        counted++;
                        perHour += rates[0].perHour;
                        if (!logged) {
                            // Raw host values for a manual unit check (duration
                            // in ms, time bonus in percent).
                            S.kernel.debug('specialists', 'estimateEventItems: first explorer picked task',
                                rates[0].enumVal, 'duration', rates[0].duration,
                                'timeBonus', rates[0].timeBonus, 'lootCount', rates[0].lootCount);
                            logged = true;
                        }
                    }
                    if (d.fallback && !why) {
                        why = d.skills ? 'skills' : (d.skill ? 'skill' : 'timeBonus');
                    }
                    if (d.speedDefault) speedDefault++;
                }
            }
            if (why) {
                unrated++;
                if (!cause) cause = why;
            }
        }

        var hoursLeft = null;
        var untilEnd = null;
        if (end !== null) {
            hoursLeft = Math.max(0, (end - now) / 3600000);
            if (readable) untilEnd = Math.floor(perHour * hoursLeft);
        }

        var resource = null;
        try {
            if (typeof S.core.events.eventResource === 'function') {
                resource = S.core.events.eventResource(code);
            }
        } catch (e) { /* resource stays null */ }

        var complete = (r.state === R.OK && unrated === 0);
        if (!complete) {
            // byTypeRead's unclassified partial carries no mark of its own,
            // so every incomplete estimate marks the pass here.
            S.kernel.hostRead.markUnsettled();
            S.kernel.debug('specialists', 'estimateEventItems: incomplete', 'read', r.state,
                'lost', r.lost, 'unrated', unrated, 'cause', cause);
        }
        if (speedDefault > 0) {
            S.kernel.debug('specialists', 'estimateEventItems: ' + speedDefault +
                ' explorers at default speed 100, description has no GetTimeBonus');
        }

        return {
            code:         code,
            name:         (ev && ev.name) || code,
            resource:     resource,
            explorers:    list.length,
            counted:      counted,
            elsewhere:    elsewhere,
            idle:         idle,
            perHour:      perHour,
            perDay:       perHour * 24,
            endTime:      end,
            hoursLeft:    hoursLeft,
            untilEnd:     untilEnd,
            read:         r.state,
            lost:         r.lost,
            unrated:      unrated,
            speedDefault: speedDefault,
            complete:     complete
        };
    }

    // Read the explorers.forceTreasureOnEvents setting (Treasure during
    // events). When true (the default), a treasure event that drops
    // items turns on the event routing (eventRoutingOn): every explorer,
    // adventure-biased ones included, goes on an event treasure search
    // instead of its trait or default task. A host default still wins
    // when eventBeatsHostDefault is off.
    function forceTreasureOnEventsEnabled() {
        try {
            var s = S.kernel.settings.read('explorers') || {};
            // Default ON when the setting hasn't been written yet.
            return s.forceTreasureOnEvents !== false;
        } catch (e) { return true; }
    }

    // Read the explorers.eventBeatsHostDefault setting. When true (the
    // default) and the event routing is on (eventRoutingOn), the host's
    // per-type default task (mainSettings.explDefTaskByType) no longer
    // pulls an explorer off the event treasure searches; when false, a
    // per-type default the explorer can run still wins, as off-event.
    function eventBeatsHostDefaultEnabled() {
        try {
            var s = S.kernel.settings.read('explorers') || {};
            // Default ON when the setting hasn't been written yet.
            return s.eventBeatsHostDefault !== false;
        } catch (e) { return true; }
    }

    // Read the explorers.defaultTask setting — the user's
    // chosen fallback for vanilla explorers and inactive-trait cases
    // (off-event Fluffy Butte). Returns the ExplorerTask enum value or
    // null if unset.
    function userDefaultTask() {
        try {
            var s = S.kernel.settings.read('explorers') || {};
            if (typeof s.defaultTask === 'string' && s.defaultTask) {
                return s.defaultTask;
            }
        } catch (e) { /* fall through */ }
        return null;
    }

    // The last entry of `tasks` that passes `test`, else null. The core task
    // order has the longest search last within a family, so on such a list
    // this is the longest search that passes.
    function longestIn(tasks, test) {
        for (var i = tasks.length - 1; i >= 0; i--) {
            if (test(tasks[i])) return tasks[i];
        }
        return null;
    }

    // Pick the best subtask within the adventure family: the longest
    // adventure search in `runnable` (runnableTasks) — "rule of thumb:
    // longer is better" off-event (every adventure trait we've audited
    // boosts every FindAdventureZone* variant equally). Null when the
    // player's level allows no adventure search. Per-explorer refinements
    // (e.g. Nora's `+1` on Long/VeryLong specifically) plug in here
    // when worth the complexity.
    function pickAdventureSubtask(runnable) {
        return longestIn(runnable, function (t) { return taskFamilyOf(t) === 'adventure'; });
    }

    // Map an ExplorerTask enum value to its family ('treasure' /
    // 'adventure'). The enum value strings encode the family directly
    // ('TaskExplorerAdvZone…' = adventure), so this is a pure string
    // check — no dependency on the EXPLORER_TASK_PACKET table.
    function taskFamilyOf(taskEnum) {
        if (typeof taskEnum !== 'string') return null;
        if (taskEnum.indexOf('AdvZone') !== -1) return 'adventure';
        if (taskEnum.indexOf('TaskExplorer') === 0) return 'treasure';
        return null;
    }

    // True for a treasure search that drops event items: a treasure-family
    // task that needs no explorer skill (Short .. Prolonged). The
    // skill-locked searches (Erudite, BeanACollada) have no event table and
    // adventure-zone searches find no treasure. Derived from the core task
    // requirements (unskilledTasks), so there is no second task list.
    function isEventTreasureTask(task) {
        if (taskFamilyOf(task) !== 'treasure') return false;
        var c = S.core.specialists;
        if (!c || typeof c.unskilledTasks !== 'function') return false;
        return indexOfValue(c.unskilledTasks(), task) !== -1;
    }

    // The searches a pick for `spec` may choose, in the core task order
    // (longest last within a family). The player's level gates them
    // (availableTasks). When that leaves no search that needs no skill, as
    // when the level is unreadable and reads 0, every search is listed and
    // the host refuses a gated one, so an unreadable level never stops the
    // sends. The test is on the unskilled searches, not on an empty list: a
    // learned skill search has no level gate and is listed at level 0 too.
    function runnableTasks(spec) {
        var c = S.core.specialists;
        var avail = [];
        var unskilled = [];
        try { avail = c.availableTasks(spec) || []; }
        catch (e) { avail = []; }
        try { unskilled = c.unskilledTasks() || []; }
        catch (e) { unskilled = []; }
        for (var i = 0; i < avail.length; i++) {
            if (indexOfValue(unskilled, avail[i]) !== -1) return avail;
        }
        try { return c.explorerTasks() || []; }
        catch (e) { return []; }
    }

    // The event treasure searches `spec` can run now, in the core task
    // order (longest last): those among runnableTasks, so an unreadable
    // level lists every one of them. The pick (eventTreasurePick, pickTask's
    // treasure-trait branch) and the estimate (estimateEventItems) rate this
    // list, so they agree.
    function eventTreasureAllowed(spec) {
        var tasks = runnableTasks(spec);
        var out = [];
        for (var i = 0; i < tasks.length; i++) {
            if (isEventTreasureTask(tasks[i])) out.push(tasks[i]);
        }
        return out;
    }

    // Whether the event routing applies: a treasure event drops items and
    // Treasure during events (forceTreasureOnEvents) is on. The one gate
    // for pickTask and restrictionFor.
    function eventRoutingOn(ctx) {
        return !!(ctx && ctx.anyTreasureEvent) && forceTreasureOnEventsEnabled();
    }

    // The event treasure search to send `spec` on during a treasure event:
    // bestTaskForEvent over eventTreasureAllowed, or the longest allowed
    // search when no rate is computable (or the rating threw). Null only
    // when no event treasure search is known; the caller then uses its own
    // fallback. Never returns a skill-locked or adventure search.
    function eventTreasurePick(spec, ctx) {
        var allowed = eventTreasureAllowed(spec);
        if (!allowed.length) return null;
        var best = null;
        try {
            best = bestTaskForEvent(spec, ctx && ctx.treasureEventCode, allowed);
        } catch (e) {
            S.kernel.warn('specialists', 'eventTreasurePick: event eval threw:', e);
            best = null;
        }
        if (best && indexOfValue(allowed, best) !== -1) return best;
        return allowed[allowed.length - 1];
    }

    function pickTask(explorer, ctx) {
        // Callers go through chooseTask, which applies the kind's allowed
        // searches (settings `explorers.kinds`) on top of this result.
        // `ctx` is an activeEventContext(), built here when omitted, so a
        // caller's pass reads the event state once.
        //
        // Precedence — algorithm wins over host global default for any
        // trait-bearing explorer. Host global only applies to vanilla
        // explorers (no per-type trait, biasFromTrait returns null).
        //
        //   0. During a treasure event with Treasure during events on
        //      (eventRoutingOn): the host per-type default (step 1) only
        //      when explorers.eventBeatsHostDefault is off, else the
        //      event treasure search with the best rate
        //      (eventTreasurePick); never a skill search or an adventure.
        //      Trait family, Erudite/Bean, defaultTask and the host global
        //      are not overrides during an event and are skipped.
        //   1. mainSettings.explDefTaskByType[<GetType>] — per-type host
        //      override (user explicitly chose, respected whenever the
        //      explorer can run it; a task it cannot run is skipped).
        //   2. Trait-aware family selection via biasFromTrait:
        //        - adventure family → the longest adventure search the
        //          player's level allows, else the baseline of step 3
        //        - treasure family + treasure-event live → bestTaskForEvent
        //          (best items/hour, or a task within EVENT_BONUS_BAND of
        //          it with more trait bonus rolls, among the searches the
        //          level allows)
        //        - treasure family off-event → Erudite/BeanACollada
        //          when learned, else explorers.defaultTask when it is a
        //          treasure search the explorer can run, else the baseline
        //   3. Vanilla / null-family fallback chain:
        //        - explorers.defaultTask — steward's own default, when
        //          the explorer can run it
        //        - mainSettings.explDefTask — host's global default, when
        //          the explorer can run it
        //        - baseline — the longest unskilled treasure search the
        //          player's level allows
        //
        // "Can run" in the explorers.defaultTask lines and "allows" mean
        // runnableTasks, which lists every search when the level is
        // unreadable.
        //
        // Cooldown ("_Shop only, no _Content") is treated as no event
        // by activeEventContext — anyTreasureEvent stays false, the
        // event routing stays off, and bestTaskForEvent never runs.
        // Adventure-biased traits stay on adventures.
        var c = S.core.specialists;
        if (!explorer) return S.ExplorerTask.Prolonged;
        if (!ctx) ctx = activeEventContext();
        var eventRouting = eventRoutingOn(ctx);

        // 1. Per-type host override. The host stores the full
        //    (taskId, subTaskId) pair, so it can name a treasure or an
        //    adventure-zone search. A task this explorer cannot run (skill
        //    or level gate) would be refused, so it falls through instead.
        //    During the event routing it yields to step 0 unless the user
        //    turned eventBeatsHostDefault off.
        if (S.kernel.host && !(eventRouting && eventBeatsHostDefaultEnabled())) {
            var hostPair = S.kernel.host.explDefTaskByType(c.kind(explorer));
            var fromHostByType = hostPair ? c.rawToExplorerTask(hostPair[0], hostPair[1]) : null;
            if (fromHostByType && c.availableTasks(explorer).indexOf(fromHostByType) !== -1) {
                return fromHostByType;
            }
        }

        // 0. Event routing: an event treasure search only.
        if (eventRouting) return eventTreasurePick(explorer, ctx);

        // Steps 2 and 3 choose from the searches the explorer can run.
        // Prolonged stands in only when the core task list is unavailable.
        var runnable = runnableTasks(explorer);
        var baseline = longestIn(runnable, isEventTreasureTask) || S.ExplorerTask.Prolonged;

        // 2. Trait-aware selection. The live events go to biasFromTrait
        //    (event-gated effects) and to bestTaskForEvent (the items/hour
        //    pick). No treasure boost: with the event routing on, step 0
        //    has already returned.
        var family = familyFromBias(explorer, {
            activeEvents: ctx.events
        });

        if (family === 'adventure') {
            // The adventure searches start at a higher level than the
            // treasure ones; below it a treasure search still earns loot.
            return pickAdventureSubtask(runnable) || baseline;
        }

        if (family === 'treasure') {
            // On-event: best items/hour, or a task within
            // EVENT_BONUS_BAND of it with more trait bonus rolls. Plain
            // explorers land on Short/Medium most of the time (event
            // treasure values don't scale linearly with duration). Only the
            // searches the player's level allows are rated.
            if (ctx.anyTreasureEvent) {
                try {
                    var bestForEvent = bestTaskForEvent(explorer, ctx.treasureEventCode,
                        eventTreasureAllowed(explorer));
                    if (bestForEvent) return bestForEvent;
                } catch (e) {
                    S.kernel.warn('specialists', 'pickTask event eval threw:', e);
                }
            }
            // Off-event: skill-locked variants are strict upgrades for
            // explorers who learned them (Erudite gates 1,4; BeanACollada
            // gates 1,5 — see ExplorerTask.TravellingErudite / BeanACollada).
            try {
                if (c.hasSkill(explorer, S.ExplorerSkill.TravellingErudite)) {
                    return S.ExplorerTask.TravellingErudite;
                }
                if (c.hasSkill(explorer, S.ExplorerSkill.BeanACollada)) {
                    return S.ExplorerTask.BeanACollada;
                }
            } catch (e) { /* ignore */ }
            // Treasure-family fallback when no event is live. Honour
            // the user's configured default task if they've chosen one
            // (explorers.defaultTask) and the explorer can run it,
            // otherwise return the longest treasure variant the player's
            // level allows, per the "rule of thumb: longer is better
            // off-event" decision in docs/traits/EXPLORER.md. The
            // host global default is intentionally NOT consulted here:
            // a trait explorer's pick comes from the algorithm, and the
            // global applies only to explorers with no trait family.
            var userTreasure = userDefaultTask();
            if (userTreasure && taskFamilyOf(userTreasure) === 'treasure' &&
                indexOfValue(runnable, userTreasure) !== -1) {
                return userTreasure;
            }
            return baseline;
        }

        // 3. Vanilla / null-family fallback. No trait → no algorithmic
        //    preference; honour the user's default first, then host
        //    global (each only when the explorer can run it), then the
        //    longest treasure search the player's level allows.
        var userDefault = userDefaultTask();
        if (userDefault && indexOfValue(runnable, userDefault) !== -1) return userDefault;
        if (S.kernel.host) {
            var globalPair = S.kernel.host.explDefTaskGlobal();
            var fromHostGlobal = globalPair ? c.rawToExplorerTask(globalPair[0], globalPair[1]) : null;
            if (fromHostGlobal && c.availableTasks(explorer).indexOf(fromHostGlobal) !== -1) {
                return fromHostGlobal;
            }
        }
        return baseline;
    }

    // ---------------------------------------------------------------
    // Per-kind allowed searches.
    //
    // Settings `explorers.kinds` maps a kind (host GetType, as a string) to
    // { tasks: [ExplorerTask...], events: bool }. A non-empty set limits
    // every explorer of that kind to those searches; `events` says whether
    // the limit also holds while a treasure event drops items (otherwise
    // the event routing runs as without a set). `tasks: []` is an explicit
    // "auto" and also silences a hint. An absent key falls back to the
    // kind's hint, if any.
    // ---------------------------------------------------------------

    // Suggested allowed searches per kind, used while the user has stored
    // nothing for that kind. An entry whose kind is not a number never
    // matches, so it changes nothing until its GetType is filled in.
    // `tasks` names ExplorerTask keys rather than values: this file loads
    // before src/core/specialists.js fills S.ExplorerTask, so the values
    // are looked up when kindHint runs. An entry may also hold values.
    var KIND_HINTS = [
        // Dorina the Elderly Explorer (Christmas 2026), host GetType 100,
        // GetTimeBonus 25 (4x slower). Her trait adds loot rolls for books,
        // adventure tales and buffs on Long, EvenLonger and Prolonged treasure
        // searches only.
        { kind: 100,
          tasks: ['Long', 'EvenLonger', 'Prolonged'],
          events: true,
          note: 'Books, adventure tales and a chance of buffs (20/40/60%) drop only on Long, Very Long and Prolonged treasure searches.' }
    ];

    // An ExplorerTask value from a hint's task entry: a key name resolves
    // through S.ExplorerTask now; anything else (a value) passes through,
    // and normalizeKindTasks drops what is not a known task.
    function hintTaskValue(t) {
        return (typeof t === 'string' && S.kernel.is.has(S.ExplorerTask, t)) ? S.ExplorerTask[t] : t;
    }

    // A copy of the KIND_HINTS entry for `kind`, or null, with its tasks
    // resolved to ExplorerTask values. Reads the table at call time so an
    // entry added later is seen.
    function kindHint(kind) {
        if (!S.kernel.is.finite(kind)) return null;
        for (var i = 0; i < KIND_HINTS.length; i++) {
            var h = KIND_HINTS[i];
            if (!h || typeof h.kind !== 'number' || h.kind !== kind) continue;
            var tasks = [];
            if (h.tasks && typeof h.tasks.length === 'number') {
                for (var j = 0; j < h.tasks.length; j++) tasks.push(hintTaskValue(h.tasks[j]));
            }
            return {
                kind:   h.kind,
                tasks:  tasks,
                events: h.events === true,
                note:   h.note || ''
            };
        }
        return null;
    }

    function isArray(v) { return S.kernel.is.array(v); }

    // Clean a stored task list: known ExplorerTask values only, each once,
    // in the core task order (longest last within a family). A non-array
    // gives [].
    function normalizeKindTasks(list) {
        var out = [];
        if (!isArray(list)) return out;
        var c = S.core.specialists;
        var order = c.explorerTasks();
        for (var i = 0; i < order.length; i++) {
            if (indexOfValue(list, order[i]) !== -1 && c.knownTask(order[i])) out.push(order[i]);
        }
        return out;
    }

    // The kind's allowed-search row from a given `kinds` map (the saved
    // settings or the dashboard's unsaved buffer), so the dispatcher and the
    // editor share one rule. Same shape and nulls as kindSetting.
    function kindSettingFrom(kinds, kind) {
        if (!S.kernel.is.finite(kind)) return null;
        var key = String(kind);
        var row = (kinds && typeof kinds === 'object' &&
                   S.kernel.is.has(kinds, key)) ? kinds[key] : null;
        if (row && typeof row === 'object' && isArray(row.tasks)) {
            var tasks = normalizeKindTasks(row.tasks);
            if (!tasks.length) return null;
            return { tasks: tasks, events: row.events === true, source: 'user', note: '' };
        }
        var hint = kindHint(kind);
        if (!hint) return null;
        var hinted = normalizeKindTasks(hint.tasks);
        if (!hinted.length) return null;
        return { tasks: hinted, events: hint.events, source: 'hint', note: hint.note };
    }

    // The kind's allowed-search row: { tasks, events, source: 'user' |
    // 'hint', note }, or null when the kind runs on the plain routing (no
    // stored set and no hint, or a stored explicit auto). Reads the saved
    // settings; see kindSettingFrom.
    function kindSetting(kind) {
        var kinds = null;
        try {
            var s = S.kernel.settings.read('explorers') || {};
            kinds = s.kinds;
        } catch (e) { kinds = null; }
        return kindSettingFrom(kinds, kind);
    }

    // Whether the kind restriction applies to `spec` now. Returns { active,
    // source, kind, set, events, tasks }: `set` is the kind's allowed list,
    // `tasks` the part of it this explorer can run (level and skills), in
    // set order. Inactive for an unknown kind, a kind without a row, or a
    // treasure event when the row does not ask to bind during events.
    // During a treasure event with Treasure during events on
    // (eventRoutingOn), a suggested ('hint') row is not a user override:
    // it keeps only its event treasure searches and is inactive when it
    // has none, so the explorer takes the event pick. `set` still holds
    // the full row for display; `tasks` only the runnable event searches.
    // A user row is never filtered. `ctx` is an activeEventContext(),
    // built here when omitted. Never throws.
    function restrictionFor(spec, ctx) {
        var out = { active: false, source: null, kind: null, set: [], events: false, tasks: [] };
        try {
            var c = S.core.specialists;
            var kind = c.kind(spec);
            out.kind = kind;
            if (kind === null) return out;
            var row = kindSetting(kind);
            if (!row) return out;
            out.source = row.source;
            out.set = row.tasks.slice();
            out.events = row.events;
            if (!ctx) ctx = activeEventContext();
            if (ctx.anyTreasureEvent && row.events !== true) return out;
            var set = out.set;
            if (row.source === 'hint' && eventRoutingOn(ctx)) {
                set = [];
                for (var k = 0; k < out.set.length; k++) {
                    if (isEventTreasureTask(out.set[k])) set.push(out.set[k]);
                }
                if (!set.length) return out;
            }
            out.active = true;
            var avail = [];
            try { avail = c.availableTasks(spec) || []; }
            catch (e) { avail = []; }
            for (var i = 0; i < set.length; i++) {
                if (indexOfValue(avail, set[i]) !== -1) out.tasks.push(set[i]);
            }
        } catch (e) {
            S.kernel.warn('specialists', 'restrictionFor threw:', e);
        }
        return out;
    }

    // The task to send `spec` on, with the kind's allowed searches applied.
    // Returns { task, idle, restricted, source, set, events, tasks, kind,
    // why }. Unrestricted: task = pickTask(spec), or null when that fails
    // (the caller supplies its own fallback). Restricted: the best allowed
    // task, or idle with task null when the explorer can run none of them
    // (`why` 'none') or the choice threw (`why` 'error'). Never throws.
    // opts.ctx: one activeEventContext() shared by a caller's whole pass;
    // pickTask gets the same one. A suggested row's event filter lives in
    // restrictionFor, so the send-time check and the estimate see it too.
    //
    // Restricted order: during a treasure event, the allowed event treasure
    // search with the best items/hour, or one within EVENT_BONUS_BAND of it
    // with more trait bonus rolls; else pickTask's choice when allowed (keeps
    // the trait family, Erudite/Bean preference and the default task); else
    // the longest allowed task of pickTask's family; else the longest
    // allowed task.
    function chooseTask(spec, opts) {
        opts = opts || {};
        var out = { task: null, idle: false, restricted: false, source: null,
                    set: [], events: false, tasks: [], kind: null, why: null };
        var ctx = opts.ctx || activeEventContext();
        var r = restrictionFor(spec, ctx);
        out.kind = r.kind;
        if (!r.active) {
            try { out.task = pickTask(spec, ctx) || null; }
            catch (e) {
                S.kernel.warn('specialists', 'chooseTask: pickTask threw:', e);
                out.task = null;
            }
            return out;
        }
        out.restricted = true;
        out.source = r.source;
        out.set = r.set;
        out.events = r.events;
        out.tasks = r.tasks;
        try {
            var tasks = r.tasks;
            if (!tasks.length) {
                out.idle = true;
                out.why = 'none';
                return out;
            }
            if (ctx.anyTreasureEvent) {
                var treasure = [];
                for (var i = 0; i < tasks.length; i++) {
                    if (isEventTreasureTask(tasks[i])) treasure.push(tasks[i]);
                }
                if (treasure.length) {
                    var best = bestTaskForEvent(spec, ctx.treasureEventCode, treasure);
                    if (best) { out.task = best; return out; }
                }
            }
            var p = null;
            try { p = pickTask(spec, ctx) || null; }
            catch (e) { p = null; }
            if (p && indexOfValue(tasks, p) !== -1) { out.task = p; return out; }
            var fam = p ? taskFamilyOf(p) : null;
            if (fam) {
                for (var j = tasks.length - 1; j >= 0; j--) {
                    if (taskFamilyOf(tasks[j]) === fam) { out.task = tasks[j]; return out; }
                }
            }
            out.task = tasks[tasks.length - 1];
        } catch (e) {
            S.kernel.warn('specialists', 'chooseTask threw:', e);
            out.task = null;
            out.idle = true;
            out.why = 'error';
        }
        return out;
    }

    // Send-time check: true when `task` may still be sent to `spec`, i.e.
    // the kind restriction is inactive or the task is one this explorer can
    // run from its allowed set. A Save between plan and send can remove it.
    function taskAllowed(spec, task, ctx) {
        var r = restrictionFor(spec, ctx);
        if (!r.active) return true;
        return indexOfValue(r.tasks, task) !== -1;
    }

    S.core.specialists.pickTask         = pickTask;
    S.core.specialists.biasFromTrait    = biasFromTrait;
    S.core.specialists.familyFromBias   = familyFromBias;
    S.core.specialists.bestTaskForEvent = bestTaskForEvent;
    S.core.specialists.eventTaskRates   = eventTaskRates;
    S.core.specialists.estimateEventItems = estimateEventItems;
    S.core.specialists.taskFamilyOf     = taskFamilyOf;
    S.core.specialists.isEventTreasureTask  = isEventTreasureTask;
    S.core.specialists.eventTreasureAllowed = eventTreasureAllowed;
    S.core.specialists.eventTreasurePick    = eventTreasurePick;
    S.core.specialists.activeEventContext   = activeEventContext;
    S.core.specialists.KIND_HINTS       = KIND_HINTS;
    S.core.specialists.kindHint         = kindHint;
    S.core.specialists.normalizeKindTasks = normalizeKindTasks;
    S.core.specialists.kindSettingFrom  = kindSettingFrom;
    S.core.specialists.kindSetting      = kindSetting;
    S.core.specialists.restrictionFor   = restrictionFor;
    S.core.specialists.chooseTask       = chooseTask;
    S.core.specialists.taskAllowed      = taskAllowed;

}(Steward));
