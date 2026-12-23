/*
 * Runs an adventure for a quest step that asks to finish one.
 *
 * Steward starts an adventure only with the template the user picked for that
 * step; without one the step is left to the user, and the game counts a map he
 * plays himself. The run belongs to the adventures module, which starts exactly
 * one map without a question and never replaces another run or takes over an open
 * adventure. work.js hands the steps of this kind to this file.
 *
 * Every step has one key, keyOf(): list id, name of the quest the step belongs to
 * and trigger index. The pick is stored under it in the module's settings
 * ('picks'), the run carries it as its tag, and the note below stands under it.
 *
 * A run costs a map and troops, so it is noted before it starts, in the module's
 * stored state (STATE_NS, 'runs'): { pick, delta, at, over }. delta is the game's
 * count at the start, over the time the run was first seen finished; it is
 * stored, as the adventures module forgets a finished run at a client restart.
 * While the note stands no run starts for the step, whatever became of the one
 * before. It ends when
 *   - nothing was started,
 *   - the step reads closed, or its count is above delta,
 *   - the user picked another template, or forget() drops it: the quest's own
 *     switch is off, or its main quest is surely gone.
 * The last two wait while the run still goes, and until the game had its time to
 * count a finished one. Otherwise switching a quest off and on during a run would
 * send a second map and army out before the first one was counted.
 * A step that cannot be read ends nothing. A step that asks for several
 * adventures gets one run after the other, each after the count of the last one.
 *
 * What could not be read never fits: such a template is not offered, a picked one
 * is not started, and the next pass reads again. Scenarios and ventures are
 * played differently from other adventures, so they fit only a step that names
 * the adventure or its type.
 *
 * canDo() and choices() change nothing, as the card asks both. How a step stands
 * is worked out once per read pass and shared by canDo, sync and plan.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it this file loads after
 * dashboard.js, list.js, module.js and rare.js, and before settings.js, ui.js and
 * work.js. Every name from another module file is read at call time.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    // The map of the module's stored state the notes are in.
    var STORE = 'runs';
    var KEY_SEP = '|';

    // Why a step is not worked on; the only copy of these texts.
    var REASON = {
        UserRuns:   'User runs the map',
        NotCounted: 'Adventure finished, but not counted',
        Stopped:    'Run stopped',
        Paused:     'Run paused',
        Template:   'Template problem',
        Missing:    'template is missing or unreadable',
        NoFit:      'does not count for this step',
        Unreadable: 'adventure level or type not readable'
    };

    // Step key -> { pick, until, message }: a start refused for a reason that
    // needs the user, and until when it is not tried again. Memory only.
    var refusals = {};

    function has(o, k) { return S.kernel.is.has(o, k); }

    function queues() { return S.modules.adventures.queues; }

    function runner() { return S.modules.adventures.run; }

    // ---- Keys, picks and notes -------------------------------------------------

    // The settings path splits at dots.
    function keyPart(v) {
        return String(v).replace(/\./g, '_');
    }

    function keyOf(id, quest, idx) {
        return [id, quest, idx].map(keyPart).join(KEY_SEP);
    }

    // The stored pick text of a step, '' when nothing is picked.
    function pickFor(key) {
        var picks = S.modules.quests.readSettings().picks;
        return S.kernel.is.plainObject(picks) && has(picks, key) && typeof picks[key] === 'string' ? picks[key] : '';
    }

    function noteOf(key) {
        var notes = S.modules.quests.storedState(STORE);
        return has(notes, key) && S.kernel.is.plainObject(notes[key]) ? notes[key] : null;
    }

    function store(key, note) {
        return S.modules.quests.storeState(STORE, key, note);
    }

    // The game's count of a step, null when unreadable.
    function countOf(step) {
        return step.left === null || step.amount === null ? null : step.amount - step.left;
    }

    function isOver(note, run) {
        return note.over !== null || (run !== null && run.state === S.QuestRun.Finished);
    }

    // True while the game may still count a finished run.
    function isCounting(note) {
        return note.over === null || S.kernel.now() - note.over < S.modules.quests.work.COUNT_MS;
    }

    // True while the run of a note goes, or is over and may still be counted.
    function isPending(key, note) {
        var run = runner().questRun(key);
        if (run !== null && (run.state === S.QuestRun.Running || run.state === S.QuestRun.Paused)) return true;
        return isOver(note, run) && isCounting(note);
    }

    // True when the step, as read now, ends its note.
    function isEnded(key, note, step) {
        if (step.open === false) return true;
        if (step.open !== true) return false;
        var n = countOf(step);
        if (n !== null && n > note.delta) return true;
        return pickFor(key) !== note.pick && !isPending(key, note);
    }

    // ---- Which templates fit ---------------------------------------------------

    function definition(name) {
        return S.kernel.hostRead.cached('quests.adventure|' + name, function () {
            return S.core.adventures.definition(name);
        });
    }

    // Whether a run of the item ({ kind, id }) counts for the step the rule is
    // from: true, false, or null when that cannot be told. def is the described
    // definition of its adventure.
    function fits(rule, item, def) {
        if (!rule || !def) return null;
        var A = S.core.adventures;
        var special = item.kind === queues().KIND.Scenario || A.isSpecial(def);
        if (special && !A.asksFor(rule, def)) return false;
        return A.counts(rule, def);
    }

    // ---- How a step stands -----------------------------------------------------

    function blocked(text) {
        return { blocked: text, work: null, pick: null };
    }

    function doing(state, detail) {
        return { blocked: null, work: { state: state, detail: detail || null }, pick: null };
    }

    function withDetail(text, detail) {
        return detail ? text + ': ' + detail : text;
    }

    function problem(detail) {
        return blocked(withDetail(REASON.Template, detail));
    }

    function judgeNote(key, note) {
        var R = S.QuestRun;
        var run = runner().questRun(key);
        if (run !== null && run.state === R.Running) return doing(S.QuestWork.RunGoing, run.text);
        if (run !== null && run.state === R.Paused) return blocked(withDetail(REASON.Paused, run.text));
        // Before Stopped: a series can still end with a reason after its map was
        // finished, while the troops are retrained.
        if (isOver(note, run)) return isCounting(note) ? doing(S.QuestWork.RunCounting) : blocked(REASON.NotCounted);
        return blocked(withDetail(REASON.Stopped, run === null ? '' : run.text));
    }

    function judgePick(key, step) {
        var rule = S.core.quests.adventureRule(step);
        var text = pickFor(key);
        if (rule === null || text === '') return blocked(REASON.UserRuns);
        var pick = queues().parsePick(text);
        var rec = queues().entryRecord(pick);
        if (!rec) return problem(REASON.Missing);
        var fit = fits(rule, pick, definition(rec.adventure));
        if (fit !== true) return problem(fit === false ? REASON.NoFit : REASON.Unreadable);
        if (countOf(step) === null) return blocked(S.modules.quests.REASON.StepUnreadable);
        // Enough is done; the game closes the step.
        if (step.left <= 0) return doing(S.QuestWork.RunCounting);
        var last = has(refusals, key) ? refusals[key] : null;
        if (last && last.pick === text && last.until > S.kernel.now()) return problem(last.message);
        var no = runner().canStart(pick);
        if (no) {
            if (no.noMap) return doing(S.QuestWork.RunNoMap);
            return no.wait ? doing(S.QuestWork.RunWaits, no.message) : problem(no.message);
        }
        var due = doing(S.QuestWork.RunDue);
        due.pick = pick;
        return due;
    }

    // { blocked, work, pick } of an open step: blocked the reason it needs the
    // user, else null and work its note; pick is set only when a run is due.
    function judge(entry, s, step) {
        var key = keyOf(entry.id, s.name, step.idx);
        return S.kernel.hostRead.cached('quests.run|' + key, function () {
            var note = noteOf(key);
            return note && !isEnded(key, note, step) ? judgeNote(key, note) : judgePick(key, step);
        });
    }

    // True when steward runs the adventure of this step or waits for it, else a
    // text that says why not.
    function canDo(step, s, entry) {
        var at = judge(entry, s, step);
        return at.blocked === null ? true : at.blocked;
    }

    // ---- Every pass ------------------------------------------------------------

    // Ends the notes the steps of one quest settle. All steps, not only the open
    // ones: a step closes together with its quest.
    function settle(entry, s) {
        for (var i = 0; s.steps && i < s.steps.length; i++) {
            if (s.steps[i].kind !== S.QuestStep.AdventureCompleted) continue;
            var key = keyOf(entry.id, s.name, s.steps[i].idx);
            var note = noteOf(key);
            if (note && isEnded(key, note, s.steps[i])) store(key, false);
        }
    }

    // Dates the end of every noted run that is over.
    function dateEnds() {
        var notes = S.modules.quests.storedState(STORE);
        for (var key in notes) {
            var note = has(notes, key) ? noteOf(key) : null;
            if (!note || note.over !== null || !isOver(note, runner().questRun(key))) continue;
            store(key, { pick: note.pick, delta: note.delta, at: note.at, over: S.kernel.now() });
        }
    }

    // Brings the notes in line with the quests and the runs, and writes what the
    // row steps show.
    function sync(looks) {
        var i, j;
        for (i = 0; i < looks.length; i++) {
            var look = looks[i];
            settle(look.entry, look.s);
            for (j = 0; j < look.subs.length; j++) settle(look.entry, look.subs[j].s);
            for (j = 0; j < look.items.length; j++) {
                var it = look.items[j];
                if (it.step.kind !== S.QuestStep.AdventureCompleted || it.row.blocked !== null) continue;
                it.row.work = judge(look.entry, it.s, it.step).work;
            }
        }
        dateEnds();
    }

    // ---- The start -------------------------------------------------------------

    // Starts the run of one due step; true when it started. The note comes first,
    // and only an answer that nothing was started takes it back.
    function start(entry, s, step, pick) {
        var key = keyOf(entry.id, s.name, step.idx);
        var text = queues().pickText(pick.kind, pick.id);
        var name = 'quest ' + S.modules.quests.nameOf(entry) + ', step ' + key;
        if (noteOf(key)) return false;
        if (!store(key, { pick: text, delta: countOf(step), at: S.kernel.now(), over: null })) return false;
        var got = runner().startOne(pick, key);
        if (got.ok) {
            delete refusals[key];
            S.kernel.log('quests', name + ': adventure run started (' + text + ')');
            return true;
        }
        store(key, false);
        if (got.wait) {
            S.kernel.debug('quests', name + ': adventure run waits (' + got.message + ')');
            return false;
        }
        var ms = S.modules.quests.RETRY_MS;
        refusals[key] = { pick: text, until: S.kernel.now() + ms, message: got.message };
        S.kernel.warn('quests', name + ': adventure run not started (' + got.message + '), next look in ' +
            (ms / 1000) + ' s');
        return false;
    }

    // Starts at most one run, over all quests in list order.
    function plan(looks) {
        for (var i = 0; i < looks.length; i++) {
            for (var j = 0; j < looks[i].items.length; j++) {
                var it = looks[i].items[j];
                if (it.step.kind !== S.QuestStep.AdventureCompleted || it.row.blocked !== null) continue;
                var pick = judge(looks[i].entry, it.s, it.step).pick;
                if (pick && start(looks[i].entry, it.s, it.step, pick)) return true;
            }
        }
        return false;
    }

    // Allows another run for the quest with this list id. A note whose run may
    // still count stays.
    function forget(id) {
        var prefix = keyPart(id) + KEY_SEP;
        var notes = S.modules.quests.storedState(STORE);
        var key;
        for (key in notes) {
            if (!has(notes, key) || key.indexOf(prefix) !== 0) continue;
            var note = noteOf(key);
            if (note && !isPending(key, note)) store(key, false);
        }
        for (key in refusals) {
            if (has(refusals, key) && key.indexOf(prefix) === 0) delete refusals[key];
        }
    }

    // ---- The card --------------------------------------------------------------

    function mapsText(maps, name) {
        if (!maps) return '';
        return ' (' + S.kernel.text.plural(has(maps, name) ? maps[name] : 0, 'map') + ')';
    }

    // What the user can pick for an adventure step of the row: { key, options:
    // [{ value, label, group }], picked, unread }. value and picked are pick
    // texts, picked '' when nothing is. group is the label of the option's kind;
    // the options of one kind stand together. A stored pick that does not fit
    // stays last in its kind, so the select shows it; one of no known kind goes
    // last of all, with group null. unread: what the step accepts, or an
    // adventure, could not be read, so a template may be missing here.
    function choices(entry, rowStep) {
        var cached = S.kernel.hostRead.cached;
        var key = keyOf(entry.id, rowStep.part || entry.quest, rowStep.idx);
        var out = { key: key, options: [], picked: pickFor(key), unread: rowStep.rule === null };
        var groups = cached('quests.options', function () { return queues().options(); });
        var maps = cached('quests.maps', function () { return S.core.buffs.mapCounts(); });
        var parsed = queues().parsePick(out.picked);
        var lost = out.picked === '' ? null : (parsed ? parsed.id : out.picked);

        function addLost(group) {
            out.options.push({ value: out.picked, label: lost + ' (does not fit)', group: group });
            lost = null;
        }

        for (var g = 0; g < groups.length; g++) {
            for (var i = 0; i < groups[g].items.length; i++) {
                var item = groups[g].items[i];
                var value = queues().pickText(item.kind, item.id);
                var fit = fits(rowStep.rule, item, definition(item.adventure));
                if (fit === true) {
                    out.options.push({
                        value: value,
                        label: item.label + ' - ' + S.kernel.text.plain(S.core.adventures.label(item.adventure)) +
                            mapsText(maps, item.adventure),
                        group: groups[g].label
                    });
                    if (value === out.picked) lost = null;
                } else {
                    if (fit === null) out.unread = true;
                    if (value === out.picked) lost = item.label;
                }
            }
            if (lost !== null && parsed && parsed.kind === groups[g].kind) addLost(groups[g].label);
        }
        if (lost !== null) addLost(null);
        return out;
    }

    S.modules.quests.runs = {
        REASON:  REASON,
        keyOf:   keyOf,
        canDo:   canDo,
        sync:    sync,
        plan:    plan,
        forget:  forget,
        choices: choices
    };

}(Steward));
