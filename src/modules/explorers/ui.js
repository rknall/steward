/*
 * Dashboard surface for the explorers module.
 *
 * Renders inside the Explorers tab: a settings column (`side`) beside a live
 * table of every explorer (`render`). The settings column also holds the
 * "Searches per kind" table: one row per explorer kind (host GetType) with
 * its allowed searches, edited in one open row at a time and saved with the
 * dashboard's Save. The Mode dropdown switches between Auto and Template,
 * and the Template field imports a client explorer template into the
 * buffer (previewed row by row, stored with Save). The per-explorer
 * override map is still hand-edited in settings.json; "Save as template"
 * writes it back out in the client's template format, and the "Show in
 * log" button dumps the current state (mode, template, kind sets,
 * overrides, idle/busy counts, the task each explorer would get) to the
 * log so users can see what dispatches will look like before turning the
 * module on. The live table, the log dump and the dispatcher all take the
 * task from the module's own pick, so what is shown is what is sent.
 */

(function (S) {
    'use strict';

    if (!S.modules.explorers) S.modules.explorers = {};

    // Row filter of the live table, kept while the dashboard stays loaded.
    var filter = 'all';

    function readSettings() {
        return S.kernel.settings.merged('explorers', S.modules.explorers.defaultSettings);
    }

    function writeSettings(s) {
        S.kernel.settings.write('explorers', s);
    }

    // Runs-now button: dump explorer state + per-explorer pickTask results
    // to the log. Helps users tune overrides before flipping `enabled`.
    function showOverrides() {
        var s = readSettings();
        // A stored 0 is a real delay, so test the type rather than truthiness.
        var delay = (typeof s.dispatchDelay === 'number') ? s.dispatchDelay : S.modules.explorers.defaultSettings.dispatchDelay;
        S.kernel.log('explorers', '--- explorer state ---');
        S.kernel.log('explorers', 'enabled:', !!s.enabled,
                     '  dispatchDelay:', delay, 'ms');

        try {
            var liveRaw = S.core.events.liveEventNames();
            S.kernel.log('explorers', 'host events (raw):',
                         liveRaw.length ? liveRaw.join(', ') : '(none)');
            var matched = S.core.events.active();
            if (matched.length === 0) {
                S.kernel.log('explorers',
                    'matched events: (none — pickTask falls back to host explDefTask)');
            } else {
                for (var m = 0; m < matched.length; m++) {
                    var ev = matched[m];
                    var values = S.core.events.treasureValues(ev.code);
                    S.kernel.log('explorers', '  matched:', ev.code,
                                 '— categories:', (ev.categoryList || []).join(',') || '(none)',
                                 '— treasureValues:',
                                 (values && values.length) ? values.join(',') : '(none)');
                }
            }
        } catch (e) {
            S.kernel.error('explorers', 'event dump threw:', e);
        }
        S.kernel.log('explorers',
                     'host explDefTask:', S.kernel.host.explDefTaskGlobal(),
                     ' explDefTaskByType keys:',
                     Object.keys((typeof mainSettings !== 'undefined' && mainSettings &&
                                  mainSettings.explDefTaskByType) || {}).length);

        var tpl = templateInfo(s.template);
        S.kernel.log('explorers', 'mode:', modeLabel(s.mode),
                     '  template:', tpl ? tpl.file + ' (' + S.kernel.text.plural(tpl.count, 'entry', 'entries') + ')'
                                        : 'none imported');

        var c = S.core.specialists;
        var read = listExplorers();
        if (!read.has) {
            S.kernel.log('explorers', 'explorers not readable yet:', S.kernel.read.show(read.r));
            return S.kernel.ui.notify('Explorers are still being read — try again in a moment.');
        }
        var explorers = read.list;

        var counts = tally(explorers);
        S.kernel.log('explorers', 'explorers — total:', explorers.length,
                     '  idle:', counts.idle, '  busy:', counts.busy,
                     '  unknown:', counts.unknown);

        // Kind sets in effect (stored or suggested), as the dispatcher reads them.
        var index = c.indexKinds(explorers);
        var keys = kindKeys(index, s.kinds);
        for (var k = 0; k < keys.length; k++) {
            var row = c.kindSetting(Number(keys[k]));
            if (!row) continue;
            S.kernel.log('explorers', 'kind ' + keys[k] + ' (' + c.indexedKindName(index, Number(keys[k])) + '): ' +
                taskLabels(row.tasks) + ' | event season: ' + (row.events ? 'yes' : 'no') + ' | ' + row.source);
        }

        // Per explorer: the task the module would send next, from the
        // module's own pick against one event read for the whole dump.
        var ctx = c.activeEventContext();
        for (var j = 0; j < explorers.length; j++) {
            var spec = explorers[j];
            var name = c.name(spec) || '?';
            var picked = S.modules.explorers.pick(spec, ctx);
            var what;
            if (picked.idle) what = 'idle (no allowed search can be sent)';
            else what = (picked.task ? (c.taskLabel(picked.task) || picked.task) : '?') +
                (picked.choice && picked.choice.restricted ? ' (restricted)' : '');
            var why = '';
            if (picked.source === S.TaskSource.Override) why = '(override: ' + picked.task + ')';
            else if (picked.source === S.TaskSource.Template) why = '(template)';
            S.kernel.log('explorers',
                '  [' + statusWord(c.status(spec)) + ']',
                name, '->', what, why);
        }
        S.kernel.ui.notify('Explorer state dumped to log.');
    }

    // ---------------------------------------------------------------
    // Searches per kind.
    // ---------------------------------------------------------------

    function hasOwn(o, k) {
        return !!o && typeof o === 'object' && S.kernel.is.has(o, k);
    }

    function taskLabels(tasks) {
        var c = S.core.specialists;
        var out = [];
        for (var i = 0; i < tasks.length; i++) out.push(c.taskLabel(tasks[i]) || tasks[i]);
        return out.join(', ');
    }

    // Kind keys (GetType strings) the table lists: owned kinds in name
    // order, then kinds with a stored row nobody owns, then kinds a hint
    // names, so a stored or suggested set can always be seen and undone.
    function kindKeys(index, kinds) {
        var out = [];
        var seen = {};
        function add(key) {
            if (seen[key]) return;
            seen[key] = true;
            out.push(key);
        }
        var i;
        for (i = 0; i < index.order.length; i++) add(String(index.order[i]));
        var stored = [];
        for (var key in (kinds && typeof kinds === 'object' ? kinds : {})) {
            if (hasOwn(kinds, key) && isFinite(Number(key)) && key !== '') stored.push(key);
        }
        stored.sort(function (a, b) { return Number(a) - Number(b); });
        for (i = 0; i < stored.length; i++) add(stored[i]);
        var hints = S.core.specialists.KIND_HINTS || [];
        for (i = 0; i < hints.length; i++) {
            if (hints[i] && S.kernel.is.finite(hints[i].kind)) add(String(hints[i].kind));
        }
        return out;
    }

    // What a kind row shows from the given kinds map: { state: 'auto' |
    // 'suggested' | 'set', tasks, events, note }. Maps core kindSettingFrom
    // over the unsaved buffer to the row's state word, so the editor shows
    // what Save would make the dispatcher do.
    function kindRow(kinds, key) {
        var s = S.core.specialists.kindSettingFrom(kinds, Number(key));
        if (!s) return { state: 'auto', tasks: [], events: false, note: '' };
        return { state: s.source === 'user' ? 'set' : 'suggested',
                 tasks: s.tasks, events: s.events, note: s.note };
    }

    function shownKinds(h) {
        var k = h.shown('explorers', readSettings()).kinds;
        return (k && typeof k === 'object') ? k : {};
    }

    // Writes one kind's row into a copy of the whole `kinds` map, since a
    // saved top-level key replaces its default whole. An empty set is kept
    // as an explicit auto when it changes something (a saved row or a hint
    // to silence); otherwise the key goes, so tick then untick is no change.
    function writeKind(h, key, tasks, events) {
        var c = S.core.specialists;
        var cur = shownKinds(h);
        var next = {};
        for (var k in cur) {
            if (hasOwn(cur, k)) next[k] = cur[k];
        }
        var clean = c.normalizeKindTasks(tasks);
        var saved = readSettings().kinds;
        if (!clean.length && !hasOwn(saved, key) && !c.kindHint(Number(key))) delete next[key];
        else next[key] = { tasks: clean, events: clean.length ? events === true : false };
        h.set('explorers', 'kinds', next);
    }

    // The kind whose editor row is open, or null. One at a time; a fresh
    // draw of the tab starts with none open.
    var editing = null;

    function stateWord(row) {
        if (row.state === 'set') return S.kernel.text.plural(row.tasks.length, 'search', 'searches');
        return row.state;
    }

    // Kinds whose shown row restricts searches, and how many of them also
    // bind during event season.
    function restrictedCount(index, kinds) {
        var keys = kindKeys(index, kinds);
        var out = { kinds: 0, events: 0 };
        for (var i = 0; i < keys.length; i++) {
            var row = kindRow(kinds, keys[i]);
            if (row.state === 'auto') continue;
            out.kinds++;
            if (row.events) out.events++;
        }
        return out;
    }

    function restrictedText(rc) {
        if (!rc.kinds) return 'No kind restricted';
        return S.kernel.text.plural(rc.kinds, 'kind') + ' restricted' +
            (rc.events ? ' (' + rc.events + ' also during events)' : '');
    }

    function addRemove(list, item) {
        var next = [];
        var had = false;
        for (var i = 0; i < list.length; i++) {
            if (list[i] === item) had = true;
            else next.push(list[i]);
        }
        if (!had) next.push(item);
        return next;
    }

    // Tasks of the set no owned explorer of the kind can run (player level
    // or skill), and whether any task of the set can be run at all.
    function runnable(explorers, kind, tasks) {
        var c = S.core.specialists;
        var can = {};
        var owned = 0;
        for (var i = 0; i < explorers.length; i++) {
            var k = null;
            try { k = c.kind(explorers[i]); } catch (e) { k = null; }
            if (k !== kind) continue;
            owned++;
            var avail = [];
            try { avail = c.availableTasks(explorers[i]) || []; } catch (e2) { avail = []; }
            for (var a = 0; a < avail.length; a++) can[avail[a]] = true;
        }
        var blocked = [];
        for (var t = 0; t < tasks.length; t++) {
            if (!can[tasks[t]]) blocked.push(tasks[t]);
        }
        return { owned: owned, blocked: blocked, none: owned > 0 && blocked.length === tasks.length };
    }

    // The full-width editor row under a kind. Picks go to the buffer and
    // apply on Save, like the other controls of this column.
    function kindEditor(h, key, index, explorers, redraw) {
        var c = S.core.specialists;
        var row = kindRow(shownKinds(h), key);
        var name = c.indexedKindName(index, Number(key));
        var $p = $('<div>', { 'class': 'steward-card' });

        var $meta = $('<span>').text(name);
        if (row.state === 'suggested') $meta.append(' ').append(h.badge('tag', 'suggested'));
        $p.append(h.subHead('Allowed searches', $meta));

        // Every task in the core order; a task outside the unskilled list
        // needs an explorer skill, so the chip says so.
        var unskilled = c.unskilledTasks();
        var all = c.explorerTasks();
        var items = [];
        for (var i = 0; i < all.length; i++) {
            var label = c.taskLabel(all[i]) || all[i];
            var skilled = true;
            for (var u = 0; u < unskilled.length; u++) {
                if (unskilled[u] === all[i]) { skilled = false; break; }
            }
            var on = false;
            for (var r = 0; r < row.tasks.length; r++) {
                if (row.tasks[r] === all[i]) { on = true; break; }
            }
            items.push({ id: all[i], label: skilled ? label + ' (needs skill)' : label, active: on });
        }
        $p.append(h.chips(items, null, function (task) {
            writeKind(h, key, addRemove(row.tasks, task), row.events);
            redraw();
        }));
        $p.append($('<div>', { 'class': 'steward-note steward-muted' })
            .text('Pick one or more. Steward chooses one per explorer from this set.'));

        $p.append(h.field('Also during event season',
            'On: the set also binds while treasure items drop. Off: events route as today.',
            h.toggle({
                checked:  row.events,
                disabled: !row.tasks.length,
                label:    'Also during event season',
                write:    function (val) {
                    writeKind(h, key, row.tasks, val);
                    redraw();
                }
            })));

        if (!row.tasks.length) {
            $p.append($('<div>', { 'class': 'steward-note steward-warn' })
                .text('Auto: steward picks the task as before.'));
        } else {
            if (row.note) $p.append($('<div>', { 'class': 'steward-note steward-warn' }).text(row.note));
            var run = runnable(explorers, Number(key), row.tasks);
            if (run.none) {
                $p.append($('<div>', { 'class': 'steward-note steward-warn' })
                    .text(taskLabels(row.tasks) + ' cannot be sent now (player level or skill). ' +
                          'These explorers are left idle until one can be sent.'));
            } else if (run.owned && run.blocked.length) {
                $p.append($('<div>', { 'class': 'steward-note steward-warn' })
                    .text(taskLabels(run.blocked) + ' cannot be sent now (player level or skill).'));
            }
        }

        var owned = index.byKind[key] ? index.byKind[key].count : 0;
        var $foot = $('<div>', { 'class': 'steward-card-foot' });
        $foot.append(h.link('Back to auto', function () {
            writeKind(h, key, [], false);
            editing = null;
            redraw();
        }));
        $foot.append(' ').append($('<span>', { 'class': 'steward-muted' }).css('float', 'right')
            .text('Applies to ' + S.kernel.text.plural(owned, 'explorer') + ' of this kind, now and later'));
        $p.append($foot);
        return $p;
    }

    // The "Searches per kind" block of the settings column.
    function kindsBlock(h, redraw) {
        var c = S.core.specialists;
        var read = listExplorers();
        var index = c.indexKinds(read.list);
        var kinds = shownKinds(h);
        var keys = kindKeys(index, kinds);
        var $b = $('<div>');
        $b.append(h.subHead('Searches per kind', restrictedText(restrictedCount(index, kinds))));

        if (!keys.length) {
            $b.append(read.has
                ? h.empty('No explorers owned',
                          'Kinds appear here once you own an explorer, or when a kind has a stored set.')
                : h.reading());
            return $b;
        }

        var rows = [];
        for (var i = 0; i < keys.length; i++) {
            (function (key) {
                var row = kindRow(kinds, key);
                var name = c.indexedKindName(index, Number(key));
                var owned = index.byKind[key] ? index.byKind[key].count : 0;
                var $a = h.link(stateWord(row), function () {
                    editing = (editing === key) ? null : key;
                    redraw();
                }, { title: row.tasks.length ? taskLabels(row.tasks) : 'steward picks the task as before' });
                if (row.state === 'auto') $a.addClass('steward-muted');
                if (h.isChanged('explorers', 'kinds.' + key)) $a.addClass('steward-dirty');
                var $cell = $('<span>').append($a);
                if (editing === key) $cell.append(' ').append($('<span>', { 'class': 'steward-muted' }).text('▾'));
                rows.push([{ text: name, title: name }, String(owned), $cell]);
                if (editing === key) rows.push({ span: kindEditor(h, key, index, read.list, redraw) });
            }(keys[i]));
        }
        $b.append(h.table({
            cols: [
                { label: 'Kind',     width: '52%' },
                { label: 'Owned',    width: '16%', cls: 'steward-num' },
                { label: 'Searches', width: '32%' }
            ],
            rows: rows
        }));
        return $b;
    }

    // Build dropdown options for the "Default task" picker. Values are
    // ExplorerTask enum strings (matching `core/specialists.taskLabel`).
    // Empty value = "use Steward's longest-available baseline (Prolonged)".
    // Skill-locked variants (Erudite/BeanACollada) are intentionally
    // omitted — they only apply to explorers who learned the skill, and
    // pickTask routes those automatically. The list is core's unskilled
    // tasks, so the core requirement table decides which rows appear.
    function defaultTaskOptions() {
        var opts = [
            { value: '', label: 'Auto (Prolonged baseline)' }
        ];
        var c = S.core.specialists;
        var enums = c.unskilledTasks();
        for (var i = 0; i < enums.length; i++) {
            var label = (c && c.taskLabel) ? c.taskLabel(enums[i]) : enums[i];
            opts.push({ value: enums[i], label: label });
        }
        return opts;
    }

    // Label of a stored default task, taken from the same options the picker shows.
    function taskLabelFor(value) {
        var opts = defaultTaskOptions();
        for (var i = 0; i < opts.length; i++) {
            if (opts[i].value === (value || '')) return opts[i].label;
        }
        return String(value);
    }

    function summary(h) {
        var s = h.settings('explorers');
        var delay = (typeof s.dispatchDelay === 'number') ? s.dispatchDelay : S.modules.explorers.defaultSettings.dispatchDelay;
        var rc = restrictedCount(S.core.specialists.indexKinds(listExplorers().list), shownKinds(h));
        return delay + ' ms · ' +
            (s.forceTreasureOnEvents !== false ? 'treasure in events' : 'adventures in events') +
            ' · ' + taskLabelFor(s.defaultTask) +
            (rc.kinds ? ' · ' + restrictedText(rc) : '');
    }

    // Log word of a status. Unknown is its own word: a status the game call
    // failed on is neither idle nor busy.
    function statusWord(status) {
        if (status === S.SpecialistStatus.Idle) return 'idle';
        if (status === S.SpecialistStatus.Unknown) return 'unknown';
        return 'busy';
    }

    // Idle, busy and unknown explorers of a list; the three sum to its length.
    function tally(list) {
        var out = { idle: 0, busy: 0, unknown: 0 };
        for (var i = 0; i < list.length; i++) {
            out[statusWord(S.core.specialists.status(list[i]))]++;
        }
        return out;
    }

    // One read of the explorer list per call, memoized by the dashboard pass.
    // { r, has, list }: `has` is false while the list is unreadable or not
    // ready, which is not the same as having no explorers; a partial list
    // keeps its rows (`r.state`) and the caller notes the gap. `list` is a
    // copy sorted by display name (stable across renders), so the memoized
    // value is never reordered.
    function listExplorers() {
        var c = S.core.specialists;
        var r = c.byTypeRead(S.SpecialistType.Explorer);
        var has = S.kernel.read.has(r);
        var list = has ? r.value.slice() : [];
        list.sort(c.compareByName);
        return { r: r, has: has, list: list };
    }

    function overrideCount(s) {
        return Object.keys((s && s.overrides) || {}).length;
    }

    // ---------------------------------------------------------------
    // Mode and imported template.
    // ---------------------------------------------------------------

    // A stored mode that is not a SpecialistMode value reads as Auto, as the
    // dispatcher reads it.
    function modeOf(value) {
        return S.kernel.enumHas(S.SpecialistMode, value) ? value : S.SpecialistMode.Auto;
    }

    // Dropdown options straight from the enum, labelled with its key names.
    function modeOptions() {
        var out = [];
        for (var key in S.SpecialistMode) {
            if (S.kernel.is.has(S.SpecialistMode, key)) out.push({ value: S.SpecialistMode[key], label: key });
        }
        return out;
    }

    function modeLabel(value) {
        var mode = modeOf(value);
        var opts = modeOptions();
        for (var i = 0; i < opts.length; i++) {
            if (opts[i].value === mode) return opts[i].label;
        }
        return String(mode);
    }

    // { file, at, count, entries } of a stored or buffered template, or null
    // when none is imported.
    function templateInfo(tpl) {
        if (!tpl || typeof tpl !== 'object') return null;
        var entries = (tpl.entries && typeof tpl.entries === 'object') ? tpl.entries : {};
        return {
            file: (typeof tpl.file === 'string' && tpl.file) ? tpl.file : '?',
            at: S.kernel.is.finite(tpl.at) ? tpl.at : null,
            count: Object.keys(entries).length,
            entries: entries
        };
    }

    function templateText(info) {
        if (!info) return 'none imported';
        return info.file + ' · ' + S.kernel.text.plural(info.count, 'entry', 'entries') +
            (info.at !== null ? ' · imported ' + S.kernel.text.dateTime(new Date(info.at)) : '');
    }

    // The last import of this tab draw, with every row it read (kept and
    // skipped). The buffer only holds the kept entries, so this is what lets
    // the preview list the skipped rows until Save, Discard or a redraw.
    var pendingImport = null;

    // The pending import, while the buffer still holds the template it put
    // there; a Discard or a later edit of `template` ends the preview.
    function livePending(h) {
        if (!pendingImport) return null;
        return h.get('explorers', 'template') === pendingImport.template ? pendingImport : null;
    }

    // Preview rows of a pending import: every row of the file, in file order.
    function pendingRows(p) {
        var tt = S.core.specialists.templates;
        var rows = [];
        for (var i = 0; i < p.result.rows.length; i++) {
            var r = p.result.rows[i];
            var who = r.name || r.key;
            rows.push([
                { text: who, title: r.key },
                r.label ? r.label : { text: '—', cls: 'steward-muted' },
                r.skip === null ? 'kept' : { text: tt.skipText(r.skip), cls: 'steward-warn' }
            ]);
        }
        return rows;
    }

    // Rows of the stored (or buffered) template. An entry whose explorer is
    // no longer owned is marked so; the dispatcher never reaches it.
    function storedRows(h, info, read) {
        var c = S.core.specialists;
        var owned = {};
        for (var i = 0; i < read.list.length; i++) {
            var k = c.uniqueIdKey(read.list[i]);
            if (k !== null) owned[k] = read.list[i];
        }
        var rows = [];
        var keys = Object.keys(info.entries);
        for (var j = 0; j < keys.length; j++) {
            var e = info.entries[keys[j]] || {};
            var spec = S.kernel.is.has(owned, keys[j]) ? owned[keys[j]] : null;
            var who = (spec && c.name(spec)) || e.name || e.key || keys[j];
            var state;
            if (!read.has) state = { text: h.READING, cls: 'steward-muted' };
            else if (!spec) state = { text: 'not owned', cls: 'steward-warn' };
            else if (!c.knownTask(e.task)) state = { text: 'unknown task', cls: 'steward-warn' };
            else state = 'owned';
            rows.push([
                { text: who, title: e.key || keys[j] },
                c.knownTask(e.task) ? (c.taskLabel(e.task) || e.task) : { text: '—', cls: 'steward-muted' },
                state
            ]);
        }
        return rows;
    }

    // The Template field and its preview table, redrawn in its own holder.
    function templateBlock(h, redraw) {
        var tt = S.core.specialists.templates;
        var pending = livePending(h);
        var info = templateInfo(h.shown('explorers', readSettings()).template);
        var $b = $('<div>');

        var $import = h.button('Import…', {
            size: 'sm',
            title: 'Read a client explorer template (F3 file); Save keeps it',
            onClick: function () {
                tt.importFile(S.SpecialistType.Explorer, 'explorers', function (r) {
                    if (!r || !r.ok) {
                        S.kernel.ui.notify('Template not imported: ' + ((r && r.why) || 'unknown error'));
                        return;
                    }
                    var tpl = { file: r.file, at: r.at, entries: r.entries };
                    h.set('explorers', 'template', tpl);
                    pendingImport = { template: tpl, result: r };
                    S.kernel.ui.notify(r.kept + ' entries ready, ' + r.skipped + ' skipped - Save to keep');
                    redraw();
                });
            }
        });
        var $txt = $('<span>').text(templateText(info));
        if (h.isChanged('explorers', 'template')) $txt.addClass('steward-dirty');
        $b.append(h.field('Template', 'Used in mode Template, after per-explorer overrides',
            $('<span>').append($txt).append(' ').append($import), { wide: true, wrap: true }));

        var rows;
        if (pending) rows = pendingRows(pending);
        else if (info) rows = storedRows(h, info, listExplorers());
        else return $b;

        $b.append(h.table({
            cols: [
                { label: 'Explorer', width: '40%' },
                { label: 'Task',     width: '35%' },
                { label: 'State',    width: '25%' }
            ],
            rows: rows,
            emptyText: 'The template has no entries.'
        }));
        return $b;
    }

    // Writes the by-name overrides as a client template file.
    function saveTemplate() {
        S.core.specialists.templates.saveExplorers(readSettings().overrides, 'explorers', function (r) {
            if (!r || !r.ok) {
                S.kernel.ui.notify('Template not saved: ' + ((r && r.why) || 'unknown error'));
                return;
            }
            S.kernel.ui.notify(r.file + ': ' + S.kernel.text.plural(r.written.length, 'explorer') +
                ' written' + (r.skipped.length ? ', ' + r.skipped.length + ' skipped (see log)' : ''));
        });
    }

    function side($side, h) {
        // The buffer starts from the stored settings so edits count as changes.
        h.baseline('explorers', readSettings());
        var s = h.settings('explorers');

        var $card = h.card({ icon: '⌖', title: 'Explorers', meta: 'settings' });
        $card.append(h.field('Send explorers', 'Module on or off',
            h.toggle({ ns: 'explorers', path: 'enabled', label: 'Send explorers' })));
        $card.append(h.field('Delay between sends', null,
            h.number({ ns: 'explorers', path: 'dispatchDelay', unit: 'ms',
                       label: 'Delay between sends' })));
        // forceTreasureOnEvents: when ON, every explorer goes on a treasure
        // dispatch during a treasure event's content phase (cooldown or
        // shop-only does not trigger this, see core/specialists
        // activeEventContext). When OFF, adventure-biased explorers stay on
        // adventures even during events.
        $card.append(h.field('Treasure during events',
            'No event items drop on adventures. Keep on unless you farm adventure scrolls.',
            h.toggle({ ns: 'explorers', path: 'forceTreasureOnEvents',
                       checked: s.forceTreasureOnEvents !== false,
                       label: 'Treasure during events' })));
        // Applies to vanilla explorers and to inactive-trait cases; pickTask
        // consults it before the host's own default task.
        $card.append(h.field('Default task', 'For explorers without a trait recommendation',
            h.dropdown(defaultTaskOptions(), {
                ns: 'explorers', path: 'defaultTask',
                selected: s.defaultTask || '',
                write: function (val) { h.set('explorers', 'defaultTask', val || null); }
            }), { wrap: true }));
        // Template sends each explorer its imported template task (after a
        // by-name override, paused while a treasure event drops items);
        // Auto ignores the template.
        $card.append(h.field('Mode', 'Template: explorers with a template entry get its task',
            h.dropdown(modeOptions(), {
                ns: 'explorers', path: 'mode',
                selected: modeOf(s.mode)
            })));
        // A fresh draw of the tab ends an import preview; the buffer still
        // holds the imported template until Save or Discard.
        pendingImport = null;
        var $tpl = $('<div>');
        $card.append($tpl);
        function redrawTemplate() {
            $tpl.empty().append(templateBlock(h, redrawTemplate));
            h.fit();
        }
        $tpl.append(templateBlock(h, redrawTemplate));
        // An editor pick redraws only the kinds block, inside its own
        // holder so the rest of the card stays. The dashboard sizes the
        // fill after the first draw, h.fit() after each later one.
        editing = null;
        var $kinds = $('<div>');
        $card.append($kinds);
        var drawn = false;
        function redrawKinds() {
            $kinds.empty().append(kindsBlock(h, redrawKinds));
            if (drawn) h.fit();
            drawn = true;
        }
        redrawKinds();
        $card.append(h.field('Per-explorer overrides',
            overrideCount(s) + ' have a fixed task (edited in settings.json)',
            $('<span>').append(h.now()).append(' ').append(
                h.button('Show in log', { size: 'sm', onClick: showOverrides })).append(' ').append(
                h.button('Save as template', {
                    size: 'sm',
                    title: 'Write the saved overrides of owned explorers as a client template file',
                    onClick: saveTemplate
                })),
            { wide: true, wrap: true }));
        $side.append($card);
    }

    function render($main, h) {
        var c = S.core.specialists;
        var $slot = $('<div>');
        $main.append($slot);

        // Rebuilds only the live card, so a chip click keeps the rest of the tab.
        function draw() {
            // A portrait the host had not decoded yet is asked for once more a second later.
            var pass = {};
            var read = listExplorers();
            var explorers = read.list;
            // One event read per draw, so every row is judged against the
            // same event state, as one dispatch pass is.
            var ctx = c.activeEventContext();
            var rows = [];
            var busy = 0, idle = 0, ov = 0, rs = 0, tp = 0;

            for (var i = 0; i < explorers.length; i++) {
                var spec = explorers[i];
                var name = c.name(spec) || '?';
                var st = c.status(spec);
                var isIdle = (st === S.SpecialistStatus.Idle);
                var isUnknown = (st === S.SpecialistStatus.Unknown);
                // The module's own pick (override, then template, then the
                // kind-aware choice), so this column shows the task that
                // would be sent.
                var picked = S.modules.explorers.pick(spec, ctx);
                var hasOv = picked.source === S.TaskSource.Override;
                var isTp = picked.source === S.TaskSource.Template;
                var choice = picked.choice;
                var isRs = !!(choice && choice.restricted);
                if (isIdle) idle++;
                else if (!isUnknown) busy++;
                if (hasOv) ov++;
                if (isTp) tp++;
                if (isRs) rs++;
                if (filter === 'busy' && (isIdle || isUnknown)) continue;
                if (filter === 'idle' && !isIdle) continue;
                if (filter === 'ov' && !hasOv) continue;
                if (filter === 'tpl' && !isTp) continue;
                if (filter === 'rs' && !isRs) continue;

                var portrait = c.portraitTag(spec, null, pass);
                if (portrait) portrait += ' ';

                var $status = isUnknown ? h.unknown('status not readable')
                    : h.statusBadge(isIdle, isIdle ? null : c.orders.remaining(spec));

                var current = null;
                if (!isIdle && !isUnknown && c.currentTask) {
                    var ct = c.currentTask(spec);
                    if (ct) current = c.taskLabel(ct);
                }
                var $next;
                if (picked.idle) {
                    $next = $('<span>', { 'class': 'steward-muted' }).text('no allowed search can be sent')
                        .attr('title', 'allowed: ' + taskLabels(choice.set) + ' (player level or skill)');
                } else {
                    var nt = picked.task;
                    var next = nt ? (c.taskLabel(nt) || String(nt)) : '?';
                    $next = $('<span>').text(next).attr('title', next);
                    if (hasOv) $next.append(' ').append(h.badge('tag', 'override'));
                    else if (isTp) $next.append(' ').append(h.badge('tag', 'template'));
                    else if (isRs) $next.append(' ').append(h.badge('tag', 'restricted'));
                }

                rows.push([
                    { html: portrait + '<span>' + h.escape(name) + '</span>', title: name, cls: 'steward-who' },
                    $status,
                    current ? current : { text: '—', cls: 'steward-muted' },
                    $next
                ]);
            }

            if (!read.has) {
                // Neither "none" nor a count: the list is not readable now and a
                // redraw fills it in once it is.
                var $card0 = h.card({ title: 'Live state', meta: 'updated ' + h.clock() });
                var $e = h.reading();
                $slot.empty().append($card0.append($e));
                h.fit();
                return;
            }
            var $card = h.card({
                title: 'Live state',
                meta: explorers.length + ' explorers' +
                      (read.r.state === S.kernel.read.PARTIAL ? ' (partial)' : '') +
                      ' · updated ' + h.clock()
            });
            var chipItems = [
                { id: 'all',  label: 'All ' + explorers.length },
                { id: 'busy', label: 'Busy ' + busy },
                { id: 'idle', label: 'Idle ' + idle },
                { id: 'ov',   label: 'Overrides ' + ov }
            ];
            // The Template and Restricted chips are shown while any explorer
            // counts, and while one is the picked filter so the pick can
            // still be seen and left.
            if (tp || filter === 'tpl') chipItems.push({ id: 'tpl', label: 'Template ' + tp });
            if (rs || filter === 'rs') chipItems.push({ id: 'rs', label: 'Restricted ' + rs });
            $card.append(h.chips(chipItems, filter, function (id) { filter = id; draw(); }));
            $card.append(h.table({
                fill: true,
                cols: [
                    { label: 'Explorer',     width: '25%' },
                    { label: 'Status',       width: '18%' },
                    { label: 'Current task', width: '29%' },
                    { label: 'Next task',    width: '29%' }
                ],
                rows: rows,
                emptyText: explorers.length ? 'No explorers match this filter.' : 'No explorers found.'
            }));
            $slot.empty().append($card);
            h.fit();
            if (pass.portraitMissed) h.redrawOnce($slot, draw, S.kernel.TIMEOUTS.PORTRAIT_RETRY_MS);
        }

        draw();
    }

    function tiles(h) {
        var read = listExplorers();
        var s = h.settings('explorers');
        var $line;
        if (!read.has) {
            $line = h.unknown('explorers not readable');
        } else {
            var counts = tally(read.list);
            $line = $('<span>').text(read.list.length + ' explorers · ')
                .append($('<span>', { 'class': 'steward-warn' }).text(counts.busy + ' busy'))
                .append(' · ' + counts.idle + ' idle');
            if (counts.unknown) {
                $line.append(' · ').append(h.unknown('status not readable').text(counts.unknown + ' ' + h.READING));
            }
        }
        var lines = [$line, 'Default task: ' + taskLabelFor(s.defaultTask)];
        var rc = restrictedCount(S.core.specialists.indexKinds(read.list), shownKinds(h));
        if (rc.kinds) lines.push(S.kernel.text.plural(rc.kinds, 'kind') + ' restricted');
        if (modeOf(s.mode) === S.SpecialistMode.Template) {
            var tpl = templateInfo(s.template);
            lines.push('Mode: ' + modeLabel(s.mode) + ' (' +
                S.kernel.text.plural(tpl ? tpl.count : 0, 'entry', 'entries') + ')');
        }
        return [{
            title: 'Explorers',
            icon: '⌖',
            lines: lines
        }];
    }

    S.modules.explorers.readSettings   = readSettings;
    S.modules.explorers.writeSettings  = writeSettings;
    S.modules.explorers.side           = side;
    S.modules.explorers.render         = render;
    S.modules.explorers.summary        = summary;
    S.modules.explorers.tiles          = tiles;
    S.modules.explorers.showOverrides  = showOverrides;

}(Steward));
