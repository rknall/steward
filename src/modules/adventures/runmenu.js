/*
 * The ~Adventures~ bar menu of the adventures module.
 *
 * A read-only view of the run plus the run controls. The top level is fixed
 * whatever the wave count: the run title, one status line, the four commands
 * enabled by what applies now, and one submenu per stage group as the steps
 * table in state.js folds them. The stage rows live in their group's submenu,
 * which keeps the menu short. The marks are written here and nowhere else.
 *
 * The entry stays built and joins or leaves the bar: it is in the bar only
 * while the run is Running or Paused. Moving it creates no native object, so
 * a run that ends inside plan() can hide it.
 *
 * Labels and enabled flags refresh when the menu opens, not on the status
 * tick: a run changes this text far too often for a label write per tick,
 * and AIR grows objects on those writes. The row set is fixed between
 * rebuilds because a submenu row cannot be hidden, so the status line is
 * always present during a run and a rebuild happens only when the wave count
 * changes; a series keeps its count and rebuilds nothing. Labels read memory
 * only, never files.
 *
 * A scenario run uses the same table: its general rows show the skip mark,
 * the waves row is one skipped row instead of a row per wave, and its
 * Produce, Apply and Trip rows carry the run. Its row set never changes, so
 * it has one fixed signature.
 *
 * A template run with venture blocks lists the scenario rows too. While a
 * block's leg runs, only the row covering the leg's step is current and the
 * waves row marks the block's row as current, so the list shows the leg and
 * the wave it belongs to together.
 *
 * A queue run keeps one signature for the whole queue, whatever the kind of
 * the entry running: the entry hand-over happens inside plan(), where a rebuild
 * is not allowed. The waves group is therefore padded with skip rows (or cut)
 * to the queue's width, the largest wave count of its adventure entries, and
 * every other group already has one row per step for both kinds.
 *
 * Bundle slot: module file, in name order after run.js and before settings.js
 * and state.js; top level only assigns S.modules.adventures.runmenu; all else
 * runs at call time. Every call into the other adventures parts is late-bound
 * because a script reload may replace them.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    // The one glyph table. If the client's menu font cannot draw the done or
    // now mark, use x and > here. The todo mark is two no-break spaces because
    // leading spaces may be trimmed, and written as escapes because a literal
    // one is invisible in review and an editor can turn it into plain spaces.
    var MARK = { done: '✓', now: '▶', paused: '!', skip: '–', todo: '\u00A0\u00A0' };

    var IDLE = 'idle';

    // Signature of the row set the last items() call built.
    var lastSignature = null;

    function st() {
        return S.modules.adventures.state;
    }

    function templates() {
        return S.modules.adventures.templates;
    }

    function keyCount(obj) {
        var n = 0;
        for (var k in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, k)) n++;
        }
        return n;
    }

    // ---- Details ------------------------------------------------------------

    // The action round of the run's current wave. Matched without the step:
    // the round stays keyed by the load step while the run is already at
    // Verify.
    function roundOf(rs, r) {
        var round = rs.round;
        return round && round.runId === r.id && round.waveIndex === r.waveIndex ? round : null;
    }

    function roundText(rs, r) {
        var round = roundOf(rs, r);
        var expected = round ? keyCount(round.expected) : 0;
        return expected ? keyCount(round.results) + '/' + expected : '';
    }

    // Who the current step waits for and how long, or ''. The record is memory
    // only and may be absent after a script reload.
    function busyText(r) {
        var b = st().busyOf(r);
        if (!b) return '';
        var n = S.kernel.text.minutes(st().now() - b.since, { round: 'floor' });
        return b.text + (n >= 1 ? ', ' + n + ' min' : '');
    }

    // The battle file of a wave entry, a plain path or a { file, optional }.
    function fileOfEntry(v) {
        var sp = stepsPart();
        return sp && typeof sp.fileOf === 'function' ? sp.fileOf(v) : v;
    }

    function attackText(rs, r) {
        var c = rs.cache;
        if (r.step !== S.WaveStep.Attack && r.step !== S.WaveStep.Confirm) return '';
        if (!c || c.runId !== r.id || c.waveIndex !== r.waveIndex || c.path !== fileOfEntry(r.paths[r.waveIndex])) return '';
        var n = S.modules.adventures.executor.attackCount(r, c.lines);
        return n.total > 0 ? n.sent + '/' + n.total : '';
    }

    // The inner step of the current wave. Load moves to Verify in the same
    // pass that starts its round, so an open round at Verify is still loading.
    function innerText(rs, r) {
        var round = roundOf(rs, r);
        var name = st().stepName(r.step);
        if (r.step === S.WaveStep.Verify && round && !S.modules.adventures.loader.complete(round)) name = 'Load';
        var busy = busyText(r);
        if (busy) return name + ', ' + busy;
        var count = attackText(rs, r) || roundText(rs, r);
        return name + (count ? ' ' + count : '');
    }

    // The game may not be loaded when the menu opens.
    function safeBuffs() {
        try { return S.core.buffs.speedBuffs(); }
        catch (e) { return []; }
    }

    function buffText(r) {
        var buffs = safeBuffs();
        var name = templates().resolveSpeedBuff({ speedBuff: r.speedBuff }, buffs);
        return name === null ? '' : templates().buffLabel(buffs, name);
    }

    // ---- Rows ---------------------------------------------------------------

    function isCurrent(mark) {
        return mark === 'now' || mark === 'paused';
    }

    function stageMark(r, row, pos) {
        // A series that was stopped keeps its step like a paused run, so the
        // list shows where it stopped; a series that finished shows all done.
        if ((r.status === S.RunStatus.Done && !r.stopReason) || pos > row.last) return 'done';
        if (pos < row.first) return 'todo';
        return r.status === S.RunStatus.Paused || r.status === S.RunStatus.Done ? 'paused' : 'now';
    }

    function waveMark(r, row, pos, i) {
        var mark = stageMark(r, row, pos);
        if (!isCurrent(mark)) return mark;
        if (i < r.waveIndex) return 'done';
        return i > r.waveIndex ? 'todo' : mark;
    }

    // During a leg the run walks the scenario rows, so only the row covering
    // the leg's step is current; every other stage row is placed where the
    // waves sit, which makes the rows before them done and those after todo.
    function legPos(r, row, pos) {
        if (!st().inLeg(r) || (pos >= row.first && pos <= row.last)) return pos;
        return st().position(S.WaveStep.Gate);
    }

    // A row only a scenario run or a venture leg walks. state.js owns that
    // rule; the plain kind check would take a stub run and say "off" for
    // every template run, including the legs of a venture block.
    function isLegRow(row) {
        return st().scenarioOnly(row.option);
    }

    function stageRow(rs, r, row, pos) {
        var state = st();
        if (state.menuOff(r, row.option)) return { label: row.label, file: '', mark: 'skip', detail: 'not used' };
        var mark = stageMark(r, row, legPos(r, row, pos));
        var detail = '';
        // Found by its step, so the row's name stays in the one steps table.
        if (row.first === state.position(S.RunStep.Horseshoe)) detail = buffText(r);
        else if (isCurrent(mark)) detail = busyText(r) || roundText(rs, r);
        else if (!state.inLeg(r) && !state.isScenario(r) && isLegRow(row)) detail = 'for venture blocks';
        return { label: row.label, file: '', mark: mark, detail: detail };
    }

    function stepsPart() {
        return S.modules.adventures.steps || null;
    }

    // A template step sits between the waves: its label says which wave it
    // follows, its file part is the step's subject (the generals or the pause
    // message) as its row names it. The detail reads the run clock itself.
    function itemRow(rs, r, i, mark) {
        var sp = stepsPart();
        var detail = sp.detail(r, i) || '';
        if (isCurrent(mark)) detail = busyText(r) || detail;
        return {
            label:  sp.rowLabel(r.paths, i),
            file:   sp.subject(r.paths[i], st().nameMap(r), r),
            mark:   mark,
            detail: detail
        };
    }

    // The wave rows of a queue run, held at exactly the queue's width so the
    // row set stays the one the menu was built with.
    function fitWidth(list, width, label) {
        var out = list.slice(0, width);
        while (out.length < width) out.push({ label: label, file: '', mark: 'skip', detail: 'not used' });
        return out;
    }

    function waveRows(rs, r, row, pos) {
        var out = [];
        var sp = stepsPart();
        for (var i = 0; i < r.paths.length; i++) {
            var mark = waveMark(r, row, pos, i);
            if (sp && sp.isItem(r.paths[i])) {
                out.push(itemRow(rs, r, i, mark));
                continue;
            }
            out.push({
                label:  'Wave ' + (sp ? sp.waveNumber(r.paths, i) : i + 1),
                file:   templates().fileName(fileOfEntry(r.paths[i])) +
                        (sp && sp.isOptional(r.paths[i]) ? ' (optional)' : ''),
                mark:   mark,
                detail: isCurrent(mark) ? innerText(rs, r) : ''
            });
        }
        return out;
    }

    // Groups of rows: [{ label, rows: [{ label, file, mark, detail }] }], empty
    // with no run. mark is a key of MARK.
    function rows() {
        var rs = st().current();
        var r = rs.run;
        var groups = [];
        if (!r) return groups;
        var queue = rs.request && rs.request.queue ? rs.request.queue : null;
        var steps = st().stepRows();
        var pos = st().position(r.step);
        var group = null;
        for (var i = 0; i < steps.length; i++) {
            var row = steps[i];
            if (!group || group.label !== row.group) {
                group = { label: row.group, rows: [] };
                groups.push(group);
            }
            if (row.waves) {
                var part = st().menuOff(r, row.option)
                    ? [{ label: row.group, file: '', mark: 'skip', detail: 'not used' }]
                    : waveRows(rs, r, row, st().inLeg(r) ? row.first : pos);
                group.rows = group.rows.concat(queue ? fitWidth(part, queue.width, row.group) : part);
            } else group.rows.push(stageRow(rs, r, row, pos));
        }
        return groups;
    }

    // The single read of a menu pass, shared by all its label and enabled
    // functions.
    function view(pass) {
        pass.view = pass.view || { groups: rows(), can: S.modules.adventures.run.can() };
        return pass.view;
    }

    function currentRow(groups) {
        for (var g = 0; g < groups.length; g++) {
            for (var n = 0; n < groups[g].rows.length; n++) {
                if (isCurrent(groups[g].rows[n].mark)) return groups[g].rows[n];
            }
        }
        return null;
    }

    function rowText(row) {
        return MARK[row.mark] + '  ' + row.label + (row.file ? '  ' + row.file : '') +
            (row.detail ? '   ' + row.detail : '');
    }

    function statusLine(pass) {
        var r = st().run();
        if (!r) return '';
        if (r.status === S.RunStatus.Paused) return r.pause ? r.pause.message : '';
        if (r.status === S.RunStatus.Done) {
            return r.stopReason ? 'Stopped: ' + r.stopReason + '; use Stop run to clear'
                : 'Series done; use Stop run to clear';
        }
        var row = currentRow(view(pass).groups);
        var line = row ? 'Now: ' + row.label + (row.detail ? ', ' + row.detail : '') : '';
        // A wrong zone stops the passes, so nothing else can say why the run
        // stands.
        var hint = line ? st().viewHint(r) : '';
        return hint ? line + ', ' + hint : line;
    }

    // ---- Items --------------------------------------------------------------

    // The Adventures submenu's row, so both menus run one command and this
    // one only adds when it applies.
    function control(cmd) {
        var name = cmd.name;
        var item = S.modules.adventures.menu.command(cmd.label, name);
        item.enabled = function (pass) {
            return view(pass).can[name] === true;
        };
        return item;
    }

    // A function, so each item captures its own indices (ES5 has no block
    // scope). Rows are read by index because the item set outlives the run it
    // was built for: a series keeps it.
    function rowItem(g, n) {
        return {
            label: function (pass) {
                var group = view(pass).groups[g];
                var row = group ? group.rows[n] : null;
                return row ? rowText(row) : '';
            },
            enabled: false
        };
    }

    // What a group shows as one glyph, from its row marks alone: the current
    // row's, else todo while anything is left, else done, else every row is not
    // used.
    function groupMark(groupRows) {
        var todo = false;
        var done = false;
        for (var i = 0; i < groupRows.length; i++) {
            var mark = groupRows[i].mark;
            if (isCurrent(mark)) return mark;
            if (mark === 'todo') todo = true;
            else if (mark === 'done') done = true;
        }
        if (todo) return 'todo';
        return done ? 'done' : 'skip';
    }

    function groupText(group) {
        return MARK[groupMark(group.rows)] + '  ' + group.label;
    }

    // A submenu entry holding the rows of group g. Built per index like
    // rowItem; the entry's label is the group head, so the group names stay in
    // the steps table.
    function groupItem(g, count) {
        var children = [];
        for (var n = 0; n < count; n++) children.push(rowItem(g, n));
        return {
            label: function (pass) {
                var group = view(pass).groups[g];
                return group ? groupText(group) : '';
            },
            items: children
        };
    }

    function signature() {
        var r = st().run();
        if (!r) return IDLE;
        var req = st().current().request;
        if (req && req.queue) return 'queue:' + req.queue.width;
        return st().isScenario(r) ? 'scenario' : 'waves:' + r.paths.length;
    }

    function items() {
        lastSignature = signature();

        var list = [{
            label: function () { return st().title(); },
            enabled: false
        }];
        if (lastSignature !== IDLE) list.push({ label: statusLine, enabled: false });
        list.push({ separator: true });
        var commands = S.modules.adventures.menu.COMMANDS;
        for (var c = 0; c < commands.length; c++) list.push(control(commands[c]));

        var groups = rows();
        if (groups.length) list.push({ separator: true });
        for (var g = 0; g < groups.length; g++) list.push(groupItem(g, groups[g].rows.length));
        return list;
    }

    // Whether the bar shows the menu now.
    function visible() {
        var r = st().run();
        return !!r && (r.status === S.RunStatus.Running || r.status === S.RunStatus.Paused);
    }

    // Brings the entry in line with the run; true when it rebuilt the rows.
    function sync() {
        var ui = S.kernel.ui;
        var show = visible();
        var rebuilt = false;
        // Built before it shows; a hidden menu is not rebuilt. lastSignature keeps
        // the last build, which is what the hidden entry still holds.
        if (show && signature() !== lastSignature && ui && ui.refreshBarMenu) {
            rebuilt = ui.refreshBarMenu('adventures');
        }
        if (ui && ui.showBarMenu) ui.showBarMenu('adventures', show);
        return rebuilt;
    }

    S.modules.adventures.runmenu = {
        items:     items,
        sync:      sync,
        visible:   visible,
        rows:      rows,
        signature: signature,
        MARK:      MARK
    };

}(Steward));
