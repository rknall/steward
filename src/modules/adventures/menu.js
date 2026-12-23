/*
 * Adventures submenu of the native ~Steward~ menu.
 *
 * Layout: "Run templates…", the run status line, "Pause run", "Resume
 * run", "End repetition", "Skip entry", "Stop run", then the templates in category
 * folders (Missions, Mini-missions, Co-op missions, Ventures, Events,
 * Other), a separator and one Scenarios folder, then one Queues folder
 * after it. An adventure with a host
 * campaign gets a sub-folder named after it inside its folder, listed above
 * the loose entries. A folder exists only when it holds an entry. Choosing a
 * template or scenario starts a run of it. Every row only changes run state;
 * the scheduler's plan() does the work.
 *
 * Each queue is a submenu. Its head reads "<label> (<i> of <K>)" followed by
 * runs/maps pairs for at most four entries ("+n" for the rest), where i is the
 * entry Start would begin with (the first entry, or with the queue's no-map
 * skip the first entry that has a map), or, with the run menu's now mark, the
 * entry the running queue is at. Inside, "Start queue ×N" starts the queue
 * and, like a scenario row, is greyed when that Start entry has no map; then
 * one disabled row per entry shows its runs and maps, and for the running
 * queue the done and now marks and the current entry's run count. Both kinds
 * of entry are read once, when the menu is built, so a status pass reads no
 * file. While the star menu or the own adventures cannot be read the labels
 * say "(reading...)" instead of a count, and the Start row keeps its last
 * readable state.
 *
 * Where an adventure belongs comes from S.core.adventures.folderPath (host
 * type, campaign and requiresEvent, with an Other fallback that names the
 * raw host type), so the menu restates no rule. Those values come from the
 * game's adventure definitions, which are empty while the game is still
 * loading at menu build. Until they are readable the menu shows one greyed
 * "Templates (loading…)" row and, after a separator, one greyed "Scenarios
 * (loading…)" row instead of folders that would move after load; a Queues
 * (loading…) row stands in for the Queues folder the same way.
 *
 * Every template and scenario row is labelled with the maps available for
 * its adventure and is greyed when there is none. A pass where the star menu
 * cannot be read (the label says reading, as a queue row's does) keeps the
 * row's last readable state, so rows do not flicker grey; a row never read yet is greyed. A click on a row that is
 * still enabled from an older reading ends in run.js's own notice. A
 * disabled row per broken scenario file sits last in Scenarios so the user
 * sees why it is missing.
 *
 * Rebuilding the submenu leaks native objects in AIR, so sync() rebuilds it
 * only when the set of templates or scenarios, or their folders, changed,
 * and user actions (saving or deleting a template, opening the dialog) call
 * it. The one rebuild not caused by a user action happens when a loading row
 * first finds the definitions readable: a single leak, guarded once per
 * bundle instance, never periodic, and deferred out of the status refresh
 * that is iterating the rows the rebuild replaces. Every call into the other
 * adventures parts and into S.core.adventures is late-bound because a script
 * reload may replace them.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    // Signature of the templates and scenarios the last items() call listed.
    var lastSignature = null;

    // Set once the menu has been built with folders or a loading row has
    // asked for the rebuild into them; never reset, so this bundle instance
    // rebuilds by itself at most once.
    var regrouped = false;

    function records() {
        var all = S.modules.adventures.templates.list();
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (all[i].error === undefined) out.push(all[i]);
        }
        return out;
    }

    // Every scenario entry, broken ones included; empty when the store is not
    // loaded. Venture files are not scenarios, so they stay out of this menu:
    // listScenarios drops them, and the full list is only a fallback.
    function scenarioEntries() {
        var sc = S.modules.adventures.scenarios;
        if (!sc) return [];
        if (sc.listScenarios) return sc.listScenarios();
        return sc.list ? sc.list() : [];
    }

    // The game's adventure definitions, read quietly because the loading
    // rows probe them on every status tick before the game has loaded.
    function readDefinitions() {
        var core = S.core.adventures;
        return core && core.definitions ? core.definitions(true) : [];
    }

    // The definitions by name, or null while none are readable.
    function readIndex() {
        var defs = readDefinitions();
        return defs.length > 0 ? S.core.adventures.byName(defs) : null;
    }

    function defOf(index, adventure) {
        return index.hasOwnProperty(adventure) ? index[adventure] : null;
    }

    // Folder path of one adventure, '?' while the definitions are not
    // readable (index null), so the signature changes once they are.
    function pathKey(index, adventure, scenario) {
        if (!index) return '?';
        return S.core.adventures.folderPath(defOf(index, adventure), scenario).join('/');
    }

    // The saved queues, broken ones included; empty when the store is not
    // loaded.
    function queueEntries() {
        var q = S.modules.adventures.queues;
        return q && q.list ? q.list() : [];
    }

    // What a queue entry runs and how often: the signature and the running
    // copy's match against the saved file compare the same parts.
    function entryKey(e) {
        return e.kind + ':' + e.id + ':' + e.count;
    }

    // recs: the readable templates; scens: the scenario entries, whose parts
    // are prefixed so a scenario never matches a template of the same id;
    // index: the definitions by name, or null while they are not readable;
    // qs: the queue entries, prefixed likewise, with what each lists and how
    // many runs, so a changed entry list or run count rebuilds the submenu.
    function signature(recs, scens, index, qs) {
        var parts = [];
        var i;
        index = index || null;
        for (i = 0; i < recs.length; i++) {
            parts.push(recs[i].id + '\t' + recs[i].label + '\t' + recs[i].adventure + '\t'
                + pathKey(index, recs[i].adventure, false));
        }
        scens = scens || [];
        for (i = 0; i < scens.length; i++) {
            parts.push('s:' + scens[i].id + '\t' + (scens[i].error !== undefined ? '!'
                : scens[i].label + '\t' + scens[i].adventure + '\t'
                    + pathKey(index, scens[i].adventure, true)));
        }
        qs = qs || [];
        for (i = 0; i < qs.length; i++) {
            parts.push('q:' + qs[i].id + '\t' + (qs[i].error !== undefined ? '!' : qs[i].label + '\t' + qs[i].noMap
                + '\t' + qs[i].entries.map(entryKey).join(',')));
        }
        return parts.join('\n');
    }

    function mapsOf(adventure, pass) {
        var run = S.modules.adventures.run;
        return run ? run.available(adventure, pass) : 0;
    }

    // A template or scenario row. Label and enabled read the same pass, so
    // one pass costs one star-menu read. `on` is the last readable state:
    // an unreadable pass leaves it, and a row never read yet stays greyed.
    // A function, so each row captures its own state (ES5 has no block scope).
    function mapRow(text, adventure, onSelect) {
        return countRow(text, function (pass) { return mapsOf(adventure, pass); }, onSelect);
    }

    // The same row for a count that countOf(pass) works out. While the count
    // cannot be read the label shows the reading wording, never a count.
    function countRow(text, countOf, onSelect) {
        var on = false;
        return {
            label: function (pass) {
                var n = countOf(pass);
                if (n === null) return text + ' ' + readingText();
                return text + ' ×' + n;
            },
            enabled: function (pass) {
                var n = countOf(pass);
                if (n !== null) on = n > 0;
                return on;
            },
            onSelect: onSelect
        };
    }

    function templateItem(rec) {
        return mapRow(rec.label, rec.adventure, function () {
            var run = S.modules.adventures.run;
            if (run) run.start(rec.id);
        });
    }

    // A broken scenario file is listed disabled, so the user sees it is there.
    function scenarioItem(rec) {
        if (rec.error !== undefined) return { label: rec.id + ': broken scenario file', enabled: false };
        return mapRow(rec.label, rec.adventure, function () {
            var run = S.modules.adventures.run;
            if (run) run.startScenario(rec.id);
        });
    }

    // The shared wording of an unsettled read, for any row whose map count is
    // not known yet; read at label time, since the helpers are not there
    // while the menu file loads. '×?' only without them.
    function readingText() {
        var h = S.kernel.ui && S.kernel.ui.helpers;
        return h && h.READING ? '(' + h.READING + ')' : '×?';
    }

    // The maps of entry i. advs: the adventure of each entry, null where its
    // record cannot be read, which counts as no map; null while unreadable.
    function entryMapsAt(advs, i, pass) {
        return advs[i] ? mapsOf(advs[i], pass) : 0;
    }

    // The maps of entry a queue's Start begins with (queues.startIndex).
    // null while the star menu or the own adventures cannot be read before
    // that entry is found, 0 when none has a map.
    function queueMaps(rec, advs, pass) {
        var countOf = function (i) { return entryMapsAt(advs, i, pass); };
        var r = S.modules.adventures.queues.startIndex(rec.noMap, advs.length, countOf);
        if (!r) return null;
        if (r.index < 0) return 0;
        return r.count !== undefined ? r.count : countOf(r.index);
    }

    // The maps of every entry, or null as soon as one cannot be read, so the
    // head never shows a mix of counts and guesses. All reads share the pass,
    // so any number of entries costs one star-menu read.
    function entryMaps(advs, pass) {
        var out = [];
        for (var i = 0; i < advs.length; i++) {
            var n = entryMapsAt(advs, i, pass);
            if (n === null) return null;
            out.push(n);
        }
        return out;
    }

    // Pairs shown on a queue head; the rest is counted, so the head stays
    // short for any queue and the full list is in its submenu.
    var INLINE_MAX = 4;

    // A glyph of the run menu's table, so both menus mark a running entry
    // alike. Late-bound, and '' while the run menu is not loaded.
    function mark(key) {
        var rm = S.modules.adventures.runmenu;
        return rm && rm.MARK && rm.MARK[key] !== undefined ? rm.MARK[key] : '';
    }

    // Where the running queue stands, when it is this queue and still runs:
    // { index, finished, count } of the current entry, else null. A queue
    // edited while it runs keeps its old copy until the next start, so a copy
    // that no longer matches the saved entries counts as not running rather
    // than showing progress against the wrong list.
    function progressOf(rec, entries) {
        var st = S.modules.adventures.state;
        if (!st || !st.current) return null;
        var cur = st.current();
        var q = cur.request ? cur.request.queue : null;
        if (!q || q.id !== rec.id) return null;
        if (cur.run && cur.run.status === S.RunStatus.Done) return null;
        if (!q.entries || q.entries.length !== entries.length) return null;
        if (!(q.index >= 0 && q.index < entries.length)) return null;
        for (var i = 0; i < entries.length; i++) {
            if (entryKey(q.entries[i]) !== entryKey(entries[i])) return null;
        }
        return { index: q.index, finished: st.finishedRuns(), count: st.requestedRuns() };
    }

    // The head of a queue's submenu. The marker sits where the entry count
    // used to and says "i of K" because a slash would read as one more
    // runs/maps pair; idle it names the entry Start would pick, running it
    // adds only the now mark so the text does not jump.
    function headLabel(rec, entries, advs, pass) {
        var plural = S.kernel.text.plural;
        var n = entries.length;
        var list = entryMaps(advs, pass);
        var prog = progressOf(rec, entries);
        var marker;
        if (prog) {
            marker = '(' + mark('now') + ' ' + (prog.index + 1) + ' of ' + n + ')';
        } else if (list) {
            var s = S.modules.adventures.queues.startIndex(rec.noMap, n, function (i) { return list[i]; });
            marker = s.index >= 0 ? '(' + (s.index + 1) + ' of ' + n + ')' : '(none of ' + n + ')';
        } else {
            marker = '(' + plural(n, 'entry', 'entries') + ')';
        }
        if (!list) return rec.label + ' ' + marker + ' ' + readingText();
        var pairs = [];
        for (var i = 0; i < n && i < INLINE_MAX; i++) pairs.push(entries[i].count + '/' + list[i]);
        return rec.label + ' ' + marker + '  ' + pairs.join(' ') + (n > INLINE_MAX ? ' +' + (n - INLINE_MAX) : '');
    }

    // One entry row of a queue's submenu. Idle rows carry the todo mark too,
    // so the text does not shift when the queue starts. The current entry
    // shows its run count instead of maps; earlier entries are only marked
    // done because no per-entry history is kept.
    function entryLabel(rec, entries, advs, i, pass) {
        var plural = S.kernel.text.plural;
        var e = entries[i];
        var prog = progressOf(rec, entries);
        var m = 'todo';
        if (prog && i < prog.index) m = 'done';
        else if (prog && i === prog.index) m = 'now';
        var text = mark(m) + '  ' + (i + 1) + '. ' + e.label + '  ' + plural(e.count, 'run', 'runs') + ', ';
        if (m === 'now') return text + 'run ' + (prog.finished + 1) + '/' + prog.count;
        var maps = entryMapsAt(advs, i, pass);
        if (maps === null) return text + readingText();
        return text + plural(maps, 'map', 'maps') + (maps === 0 ? '  (no map)' : '');
    }

    // A factory, so each row captures its own index (ES5 has no block scope).
    function entryRow(rec, entries, advs, i) {
        return {
            label: function (pass) { return entryLabel(rec, entries, advs, i, pass); },
            enabled: false
        };
    }

    // A queue's submenu: the Start row, then one row per entry. The entries
    // are read here, once per build, so no label function reads a file.
    function queueItem(rec) {
        if (rec.error !== undefined) {
            return { label: rec.id + S.modules.adventures.templates.EXT + ' (unreadable)', enabled: false };
        }
        var entries = S.modules.adventures.queues.toRun(rec).entries;
        var advs = [];
        var i;
        for (i = 0; i < entries.length; i++) advs.push(entries[i].adventure || null);
        var rows = [
            countRow('Start queue', function (pass) {
                return queueMaps(rec, advs, pass);
            }, function () {
                var run = S.modules.adventures.run;
                if (run) run.startQueue(rec.id);
            }),
            { separator: true }
        ];
        for (i = 0; i < entries.length; i++) rows.push(entryRow(rec, entries, advs, i));
        return {
            label: function (pass) { return headLabel(rec, entries, advs, pass); },
            items: rows
        };
    }

    // One flat Queues folder; broken files last. Nothing without a queue.
    function queueItems(qs, index) {
        if (!qs.length) return [];
        if (!index) return [loadingRow('Queues (loading…)')];
        var rows = [];
        var i;
        for (i = 0; i < qs.length; i++) {
            if (qs[i].error === undefined) rows.push(queueItem(qs[i]));
        }
        for (i = 0; i < qs.length; i++) {
            if (qs[i].error !== undefined) rows.push(queueItem(qs[i]));
        }
        return [{ label: 'Queues', items: rows }];
    }

    // Turns [{ path, item }] into menu items. Nodes are made only on insert,
    // so no folder is ever empty. A node lists its sub-folders first, then
    // its entries in insertion order.
    function tree(rows) {
        var root = { label: '', folders: [], entries: [] };
        for (var i = 0; i < rows.length; i++) {
            var node = root;
            var path = rows[i].path;
            for (var p = 0; p < path.length; p++) node = childOf(node, path[p]);
            node.entries.push(rows[i].item);
        }
        return emit(root, 0);
    }

    function childOf(node, label) {
        for (var i = 0; i < node.folders.length; i++) {
            if (node.folders[i].label === label) return node.folders[i];
        }
        var child = { label: label, folders: [], entries: [] };
        node.folders.push(child);
        return child;
    }

    // Top-level folders keep the core's fixed order (labels it does not
    // know after them, by label); deeper folders sort by label.
    function emit(node, depth) {
        var order = depth === 0 ? S.core.adventures.folderOrder() : [];
        var folders = node.folders.slice();
        folders.sort(function (a, b) {
            var ia = order.indexOf(a.label);
            var ib = order.indexOf(b.label);
            if (ia === -1) ia = order.length;
            if (ib === -1) ib = order.length;
            if (ia !== ib) return ia - ib;
            return String(a.label).localeCompare(String(b.label));
        });
        var out = [];
        for (var i = 0; i < folders.length; i++) {
            out.push({ label: folders[i].label, items: emit(folders[i], depth + 1) });
        }
        for (var n = 0; n < node.entries.length; n++) out.push(node.entries[n]);
        return out;
    }

    // A greyed placeholder shown while the definitions are not readable. Its
    // label never changes, so the status tick writes nothing to it; the label
    // function only lets it watch for the definitions.
    function loadingRow(text) {
        return {
            label: function (pass) {
                watchLoad(pass);
                return text;
            },
            enabled: false
        };
    }

    // Probes the definitions once per pass (both loading rows share it) and,
    // the first time they are readable, asks for the rebuild into folders.
    function watchLoad(pass) {
        if (regrouped) return;
        pass = pass || {};
        if (pass.loadProbed) return;
        pass.loadProbed = true;
        if (readDefinitions().length === 0) return;
        regrouped = true;
        setTimeout(regroup, 0);
    }

    // Late-bound, so after a script reload the current menu decides by its
    // own signature whether the rebuild is still needed.
    function regroup() {
        var menu = S.modules.adventures.menu;
        if (menu && menu.sync && menu.sync()) {
            S.kernel.log('adventures', 'menu sorted into folders: adventure list readable');
        }
    }

    // A row that calls one run command, looked up when chosen so a reloaded
    // run.js is the one called.
    function command(label, name) {
        return {
            label: label,
            onSelect: function () {
                var run = S.modules.adventures.run;
                if (run) run[name]();
            }
        };
    }

    // The run commands, in menu order. The one place their labels and run.js
    // names are written; the Adventures bar menu reads the same table.
    var COMMANDS = [
        { label: 'Pause run',      name: 'pause' },
        { label: 'Resume run',     name: 'resume' },
        { label: 'End repetition', name: 'endRepetition' },
        { label: 'Skip entry',     name: 'skipEntry' },
        { label: 'Stop run',       name: 'stop' }
    ];

    function commandItems() {
        var out = [];
        for (var i = 0; i < COMMANDS.length; i++) out.push(command(COMMANDS[i].label, COMMANDS[i].name));
        return out;
    }

    function templateItems(recs, index) {
        if (recs.length === 0) return [{ label: 'No templates yet', enabled: false }];
        if (!index) return [loadingRow('Templates (loading…)')];
        var rows = [];
        for (var i = 0; i < recs.length; i++) {
            rows.push({
                path: S.core.adventures.folderPath(defOf(index, recs[i].adventure), false),
                item: templateItem(recs[i])
            });
        }
        return tree(rows);
    }

    // Broken files go in after the readable scenarios, so they sit last.
    function scenarioItems(scens, index) {
        if (!index) return [loadingRow('Scenarios (loading…)')];
        var core = S.core.adventures;
        var rows = [];
        var i;
        for (i = 0; i < scens.length; i++) {
            if (scens[i].error !== undefined) continue;
            rows.push({
                path: core.folderPath(defOf(index, scens[i].adventure), true),
                item: scenarioItem(scens[i])
            });
        }
        for (i = 0; i < scens.length; i++) {
            if (scens[i].error === undefined) continue;
            rows.push({ path: core.folderPath(null, true), item: scenarioItem(scens[i]) });
        }
        return tree(rows);
    }

    function items() {
        var recs = records();
        var scens = scenarioEntries();
        var index = readIndex();
        var qs = queueEntries();
        lastSignature = signature(recs, scens, index, qs);
        if (index) regrouped = true;

        var list = [
            {
                label: 'Run templates…',
                onSelect: function () {
                    if (S.modules.adventures.dialog) S.modules.adventures.dialog.open();
                }
            },
            { separator: true },
            {
                label: function () {
                    var state = S.modules.adventures.state;
                    return state ? state.status() : '';
                },
                enabled: false
            },
            { separator: true }
        ];
        // After the status line (index 2), before the closing separator.
        list.splice.apply(list, [3, 0].concat(commandItems()));

        list = list.concat(templateItems(recs, index));
        if (scens.length) {
            list.push({ separator: true });
            list = list.concat(scenarioItems(scens, index));
        }
        // After Scenarios; a queue alone gets its own separator from the templates.
        if (qs.length && !scens.length) list.push({ separator: true });
        list = list.concat(queueItems(qs, index));
        return list;
    }

    // Rebuilds the submenu when the template or scenario set, or a folder,
    // differs from the last build.
    function sync() {
        if (signature(records(), scenarioEntries(), readIndex(), queueEntries()) === lastSignature) return false;
        var ui = S.kernel.ui;
        return ui && ui.refreshModuleMenu ? ui.refreshModuleMenu('adventures') : false;
    }

    S.modules.adventures.menu = {
        items:     items,
        sync:      sync,
        signature: signature,
        command:   command,
        COMMANDS:  COMMANDS
    };

}(Steward));
