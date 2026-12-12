/*
 * Template helpers for explorers and geologists.
 *
 * The TSO client saves per-specialist task templates as a JSON object
 * { "<uniqueID1>_<uniqueID2>": "<taskId>,<subTaskId>" }, one entry per
 * specialist, and "0" for a specialist left without a task. This file reads
 * such a file into the entries a module keeps in its settings, and writes the
 * explorer overrides back in the same format.
 *
 * The `specialists/` directory loads before `specialists.js`, after
 * `sendguard.js` and before the parent file, so nothing here may read the
 * parent namespace at load. Its top level reads only `S.TemplateSkip` (kernel).
 * S.core.deposits, S.kernel.files and S.kernel.host are only read at call
 * time, as is `depositOfPair` from `geologists.js` (which sorts first).
 *
 * Every function here is total: a failure comes back as { ok: false, why }.
 * Whether a template applies at send time stays in the modules; this file only
 * decides which rows of a file are worth keeping and why the others are not.
 *
 * What lives here:
 *   - parse(text)                   - file text to ordered { key, value } rows
 *   - read(text, type)              - rows classified against the owned
 *                                     specialists, with the kept entries
 *   - skipText(skip)                - short word for a TemplateSkip reason
 *   - importFile(type, cat, cb)     - picker + read for one module
 *   - exportExplorers(overrides)    - explorer overrides in the client format
 *   - saveExplorers(overrides, ...) - save picker + write of that text
 *   - mode(value)                   - a valid SpecialistMode, Auto otherwise
 *   - modeOptions()                 - dropdown options derived from the enum
 *   - modeLabel(value)              - label of mode(value)
 *   - entries(tpl)                  - the stored entries of a template, or {}
 *   - summary(tpl)                  - one-line text of a stored template
 *   - entryOwner(read, uidKey)      - owned / still unknown state of an entry
 */

(function (S) {

    if (!S.core.specialists) S.core.specialists = {};
    if (!S.core.specialists.templates) S.core.specialists.templates = {};

    var KEY_RE = /^\d+_\d+$/;

    var SKIP_TEXT = {};
    SKIP_TEXT[S.TemplateSkip.NoTask]    = 'no task';
    SKIP_TEXT[S.TemplateSkip.Malformed] = 'malformed';
    SKIP_TEXT[S.TemplateSkip.NotOwned]  = 'not owned';
    SKIP_TEXT[S.TemplateSkip.WrongType] = 'wrong type';
    SKIP_TEXT[S.TemplateSkip.CannotRun] = 'cannot run';

    function skipText(skip) {
        return Object.prototype.hasOwnProperty.call(SKIP_TEXT, skip) ? SKIP_TEXT[skip] : String(skip);
    }

    function fail(why) { return { ok: false, why: why }; }

    // Rows in file order. A value that is not a string stays a row: read()
    // reports it as malformed instead of failing the whole file.
    function parse(text) {
        var root;
        try { root = JSON.parse(String(text)); }
        catch (e) { return { ok: false, why: 'not valid JSON', pairs: [] }; }
        if (!S.kernel.is.plainObject(root)) {
            return { ok: false, why: 'not a template file (no object at the top)', pairs: [] };
        }
        var pairs = [];
        var keys = Object.keys(root);
        for (var i = 0; i < keys.length; i++) pairs.push({ key: keys[i], value: root[keys[i]] });
        return { ok: true, why: '', pairs: pairs };
    }

    // Owned specialists of the whole list by template key, or null when the
    // list is not completely readable (a partial list would call an owned
    // specialist "not owned").
    function ownedByTemplateKey() {
        var c = S.core.specialists;
        var lr = c.listRead();
        if (!S.kernel.read.isOk(lr)) return null;
        var map = {};
        for (var i = 0; i < lr.value.length; i++) {
            var k = c.templateKey(lr.value[i]);
            if (k !== null && !Object.prototype.hasOwnProperty.call(map, k)) map[k] = lr.value[i];
        }
        return map;
    }

    // The explorer task of a parsed pair, null when it is not an explorer pair.
    function explorerTaskOf(pair) {
        return S.core.specialists.rawToExplorerTask(pair[0], pair[1]);
    }

    function read(text, type) {
        var c = S.core.specialists;
        var isExpl = (type === S.SpecialistType.Explorer);
        var p = parse(text);
        if (!p.ok) return fail(p.why);
        var owned = ownedByTemplateKey();
        if (!owned) return fail('specialists are not fully readable - try again');
        var level = c.playerLevel();
        if (!(level > 0)) return fail('player level not readable - try again');

        var rows = [];
        var entries = {};
        var kept = 0;
        var skipped = 0;

        for (var i = 0; i < p.pairs.length; i++) {
            var key = p.pairs[i].key;
            var value = p.pairs[i].value;
            var row = { key: key, uidKey: null, name: '', task: null, deposit: null, label: '', skip: null };
            rows.push(row);

            var spec = null;
            var pair = null;
            if (value === '0') {
                row.skip = S.TemplateSkip.NoTask;
            } else if (!KEY_RE.test(key) || (pair = S.kernel.host.parseTaskPair(value)) === null) {
                row.skip = S.TemplateSkip.Malformed;
            } else if (!Object.prototype.hasOwnProperty.call(owned, key)) {
                row.skip = S.TemplateSkip.NotOwned;
            } else {
                spec = owned[key];
                row.uidKey = c.uniqueIdKey(spec);
                if (row.uidKey === null) row.skip = S.TemplateSkip.NotOwned;
            }

            if (row.skip === null && spec) {
                var task = isExpl ? explorerTaskOf(pair) : null;
                var deposit = isExpl ? null : c.depositOfPair(pair);
                if (c.classify(spec) !== type || (isExpl ? task === null : deposit === null)) {
                    row.skip = S.TemplateSkip.WrongType;
                } else if (isExpl ? c.availableTasks(spec).indexOf(task) < 0
                                  : S.core.deposits.minLevel(deposit) > level) {
                    row.skip = S.TemplateSkip.CannotRun;
                }
                row.name = c.learn(spec, row.uidKey);
                if (row.skip === null) {
                    if (isExpl) {
                        row.task = task;
                        row.label = c.taskLabel(task);
                        entries[row.uidKey] = { key: key, task: task, name: row.name };
                    } else {
                        row.deposit = deposit;
                        row.label = S.core.locale.res(deposit);
                        entries[row.uidKey] = { key: key, deposit: deposit, name: row.name };
                    }
                }
            }

            if (row.skip === null) kept++; else skipped++;
        }
        return { ok: true, rows: rows, entries: entries, kept: kept, skipped: skipped };
    }

    function baseName(path) {
        var inf = S.kernel.files.info(path);
        if (inf && typeof inf.name === 'string' && inf.name) return inf.name;
        var parts = String(path).split(/[\\\/]/);
        return parts[parts.length - 1];
    }

    // Opens the file picker in the client's own template folder for the type,
    // reads the chosen file and hands the result to onResult. The result is
    // read()'s plus file (base name only) and at (epoch ms).
    function importFile(type, category, onResult) {
        var isExpl = (type === S.SpecialistType.Explorer);
        function done(r) { if (typeof onResult === 'function') onResult(r); }

        var opened = S.kernel.files.browse({
            title: isExpl ? 'Import explorer template' : 'Import geologist template',
            multiple: false,
            filters: [{ label: 'Template files', pattern: '*.txt;*.json' }],
            startDir: S.kernel.host.templateDir(isExpl ? 'expl' : 'geo') || ''
        }, function (paths) {
            var path = paths && paths[0];
            if (!path) { done(fail('no file chosen')); return; }
            var rt = S.kernel.files.readText(path);
            if (!rt.ok) { done(fail('cannot read the file: ' + (rt.message || rt.error))); return; }
            var result = read(rt.text, type);
            if (!result.ok) { done(result); return; }
            result.file = baseName(path);
            result.at = S.kernel.now();
            S.kernel.log(category, result.file + ': ' + result.kept + ' entries kept, ' +
                result.skipped + ' skipped');
            for (var i = 0; i < result.rows.length; i++) {
                var row = result.rows[i];
                if (row.skip === null) continue;
                S.kernel.log(category, result.file + ': ' + row.key +
                    (row.name ? ' (' + row.name + ')' : '') + ' skipped: ' + skipText(row.skip));
            }
            done(result);
        });
        if (!opened) done(fail('file dialog unavailable'));
        return opened;
    }

    // The explorer overrides (name -> ExplorerTask) in the client's template
    // format. Every owned explorer of an overridden name is written, so two
    // explorers that share a name both get the task. An override that no owned
    // explorer carries, or whose task its explorer cannot run, is reported in
    // skipped instead.
    function exportExplorers(overrides) {
        var c = S.core.specialists;
        var lr = c.byTypeRead(S.SpecialistType.Explorer);
        if (!S.kernel.read.isOk(lr)) return fail('explorers are not fully readable - try again');

        var out = {};
        var written = [];
        var skipped = [];
        var seen = {};
        var list = lr.value;
        for (var i = 0; i < list.length; i++) {
            var spec = list[i];
            var name = c.name(spec);
            if (!name) continue;
            seen[name] = true;
            var task = c.namedOverride(overrides, name);
            if (task === undefined || task === null || task === '') continue;
            var pair = c.knownTask(task) ? c.explorerTaskPair(task) : null;
            var key = c.templateKey(spec);
            if (!pair) {
                skipped.push({ name: name, why: 'unknown task' });
            } else if (c.availableTasks(spec).indexOf(task) < 0) {
                skipped.push({ name: name, why: 'cannot run ' + c.taskLabel(task) });
            } else if (key === null) {
                skipped.push({ name: name, why: 'no unique id' });
            } else {
                out[key] = pair.join(',');
                written.push({ name: name, key: key, task: task });
            }
        }
        if (overrides && typeof overrides === 'object') {
            var names = Object.keys(overrides);
            for (var n = 0; n < names.length; n++) {
                var clean = S.kernel.text.plain(names[n]);
                if (!seen[names[n]] && !seen[clean]) skipped.push({ name: clean, why: 'not owned' });
            }
        }
        return {
            ok: true, why: '', text: JSON.stringify(out, null, ' '),
            written: written, skipped: skipped
        };
    }

    // Writes the explorer overrides as a template file the client can load.
    function saveExplorers(overrides, category, onDone) {
        function done(r) { if (typeof onDone === 'function') onDone(r); }
        var ex = exportExplorers(overrides);
        if (!ex.ok) { done(ex); return false; }
        if (!ex.written.length) { done(fail('no owned explorer has an override')); return false; }

        var opened = S.kernel.files.browseForSave({
            title: 'Save explorer template',
            defaultName: 'explTemplate.txt',
            startDir: S.kernel.host.templateDir('expl') || ''
        }, function (path) {
            var w = S.kernel.files.writeText(path, ex.text);
            if (!w.ok) { done(fail('cannot write the file: ' + (w.message || w.error))); return; }
            var file = baseName(path);
            S.kernel.log(category, file + ': ' + ex.written.length + ' overrides written, ' +
                ex.skipped.length + ' skipped');
            for (var i = 0; i < ex.skipped.length; i++) {
                S.kernel.log(category, file + ': ' + ex.skipped[i].name + ' skipped: ' + ex.skipped[i].why);
            }
            done({ ok: true, why: '', file: file, written: ex.written, skipped: ex.skipped });
        });
        if (!opened) done(fail('file dialog unavailable'));
        return opened;
    }

    // A stored mode value when it is a known SpecialistMode, else Auto.
    function mode(value) {
        return S.kernel.enumHas(S.SpecialistMode, value) ? value : S.SpecialistMode.Auto;
    }

    function modeOptions() {
        var out = [];
        for (var key in S.SpecialistMode) {
            if (S.kernel.is.has(S.SpecialistMode, key)) out.push({ value: S.SpecialistMode[key], label: key });
        }
        return out;
    }

    function modeLabel(value) {
        var m = mode(value);
        var opts = modeOptions();
        for (var i = 0; i < opts.length; i++) {
            if (opts[i].value === m) return opts[i].label;
        }
        return String(m);
    }

    // The stored entries (uidKey -> entry) of a template, {} when there are none.
    function entries(tpl) {
        return (tpl && typeof tpl === 'object' && tpl.entries && typeof tpl.entries === 'object')
            ? tpl.entries : {};
    }

    // One line for a stored template; the import time carries the date too,
    // since a template can be kept for days.
    function summary(tpl) {
        if (!tpl || typeof tpl !== 'object') return 'none imported';
        var file = (typeof tpl.file === 'string' && tpl.file) ? tpl.file : 'template';
        var n = Object.keys(entries(tpl)).length;
        return file + ' · ' + S.kernel.text.plural(n, 'entry', 'entries') +
            ((S.kernel.is.finite(tpl.at) && tpl.at > 0)
                ? ' · imported ' + S.kernel.text.dateTime(new Date(tpl.at)) : '');
    }

    // Whether the specialist behind a stored entry is owned. spec is that
    // specialist or null; settled is false while the list is still unread or
    // only partly read, so a missing specialist is not yet "not owned".
    function entryOwner(read, uidKey) {
        var c = S.core.specialists;
        var spec = null;
        if (S.kernel.read.has(read)) {
            for (var i = 0; i < read.value.length; i++) {
                if (c.uniqueIdKey(read.value[i]) === uidKey) { spec = read.value[i]; break; }
            }
        }
        return { spec: spec, settled: spec !== null || S.kernel.read.isOk(read) };
    }

    S.core.specialists.templates.parse           = parse;
    S.core.specialists.templates.read            = read;
    S.core.specialists.templates.skipText        = skipText;
    S.core.specialists.templates.importFile      = importFile;
    S.core.specialists.templates.exportExplorers = exportExplorers;
    S.core.specialists.templates.saveExplorers   = saveExplorers;
    S.core.specialists.templates.mode            = mode;
    S.core.specialists.templates.modeOptions     = modeOptions;
    S.core.specialists.templates.modeLabel       = modeLabel;
    S.core.specialists.templates.entries         = entries;
    S.core.specialists.templates.summary         = summary;
    S.core.specialists.templates.entryOwner      = entryOwner;

}(Steward));
