/*
 * Dashboard surface for the geologists module.
 *
 * Renders the Geologists tab in the split layout: the settings column
 * (`side`) holds the module switch, the send delay and the per-deposit
 * table (search on/off, how many are on the map, the Max to keep), the
 * main column (`render`) the live geologist list with filter chips. Next
 * to each Search toggle a `default` / `override` word opens the kind
 * override editor of that deposit: a row of chips, one per geologist kind,
 * ticking the kinds that alone may search it. The per-geologist name
 * override map is still hand-edited in settings.json. The "Show ranking in
 * log" link dumps a per-deposit ranking plus idle/busy/wanted state at
 * once, filtered the way the dispatcher filters, so users can preview
 * routing before they switch the module on.
 *
 * The Template card holds the Mode (Auto or Template), the ignore-max
 * switch and the imported client template. Import reads a geologist
 * template file and puts the new `template` object into the dashboard
 * buffer, so the dashboard's Save stores it and Discard drops it; until
 * the tab redraws, the preview lists every row of that file, skipped ones
 * with their reason. Otherwise it lists the shown entries and marks those
 * whose geologist is no longer owned. In the live list a geologist the
 * template plans shows its template deposit with a `template` badge,
 * using the stored settings the dispatcher plans with.
 *
 * Shown values are the buffer laid over readSettings() by h.shown;
 * readSettings() merges the defaults because the stored settings may lack
 * a deposit row the module still searches with its default.
 */

(function (S) {
    'use strict';

    if (!S.modules.geologists) S.modules.geologists = {};

    // The deposits map merges per row, so a partial user edit does not wipe
    // the defaults of deposit types the user has not touched. A stored row
    // replaces its default row whole: a partial stored row must not pick up
    // the default `max`.
    function readSettings() {
        return S.kernel.settings.merged('geologists',
            S.modules.geologists.defaultSettings, { rows: { deposits: 'replace' } });
    }

    function writeSettings(s) {
        S.kernel.settings.write('geologists', s);
    }

    function fmtFactor(n) {
        if (typeof n !== 'number' || !isFinite(n)) return '?';
        return (Math.round(n * 100) / 100).toFixed(2);
    }

    // The geologists as a Result: a list that could not be read stays apart
    // from one that is empty. Partial lists keep their rows.
    function readGeologists() {
        return S.core.specialists.byTypeRead(S.SpecialistType.Geologist);
    }

    // The wording of an unsettled read lives in the helpers, so every view
    // and log line says it the same way.
    function readingWord() { return S.kernel.ui.helpers.READING; }

    // 'idle', 'busy' or 'unknown': a status that could not be read is
    // neither idle nor busy.
    function stateOf(c, spec) {
        var st;
        try { st = c.status(spec); }
        catch (e) { return 'unknown'; }
        if (st === S.SpecialistStatus.Unknown) return 'unknown';
        return st === S.SpecialistStatus.Idle ? 'idle' : 'busy';
    }

    // The approved muted look for a value whose read is not settled.
    function unknownCell(h, title) {
        return { $: h.unknown(title) };
    }

    // ---------------------------------------------------------------
    // Geologist kinds (host GetType numbers).
    // ---------------------------------------------------------------

    // One read of the geologists per deposits draw; `ok` is false when the
    // list could not be read.
    function kindIndex() {
        var c = S.core.specialists;
        var geos;
        try { geos = (c && c.geologists) ? (c.geologists() || []) : []; }
        catch (e) {
            S.kernel.warn('geologists', 'could not list geologists:', e);
            return { ok: false, order: [], byKind: {} };
        }
        return c.indexKinds(geos);
    }

    // The label of a kind everywhere it is shown (shared core helper).
    function kindName(index, k) {
        return S.core.specialists.indexedKindName(index, k);
    }

    function kindNames(index, ks) {
        var names = [];
        for (var i = 0; i < ks.length; i++) names.push(kindName(index, ks[i]));
        return names.join(', ');
    }

    function kindsText(index, row) {
        var ks = S.modules.geologists.rowKinds(row);
        return ks.length ? 'only ' + kindNames(index, ks) : 'default';
    }

    // ---------------------------------------------------------------
    // Mode and template.
    // ---------------------------------------------------------------

    var MODE_OPTIONS = [
        { label: 'Auto',     value: S.SpecialistMode.Auto },
        { label: 'Template', value: S.SpecialistMode.Template }
    ];

    // A stored mode that is not a SpecialistMode reads as Auto, as the
    // dispatcher reads it.
    function modeOf(v) {
        return S.kernel.enumHas(S.SpecialistMode, v) ? v : S.SpecialistMode.Auto;
    }

    function modeLabel(v) {
        var m = modeOf(v);
        for (var i = 0; i < MODE_OPTIONS.length; i++) {
            if (MODE_OPTIONS[i].value === m) return MODE_OPTIONS[i].label;
        }
        return String(m);
    }

    function templateEntries(tpl) {
        return (tpl && tpl.entries && typeof tpl.entries === 'object') ? tpl.entries : {};
    }

    // '<file> · N entries · imported <date>', or 'none imported'.
    function templateText(tpl) {
        if (!tpl || typeof tpl !== 'object') return 'none imported';
        var n = Object.keys(templateEntries(tpl)).length;
        var parts = [tpl.file ? String(tpl.file) : 'template', S.kernel.text.plural(n, 'entry', 'entries')];
        if (typeof tpl.at === 'number' && isFinite(tpl.at) && tpl.at > 0) {
            parts.push('imported ' + S.kernel.text.date(new Date(tpl.at)));
        }
        return parts.join(' · ');
    }

    // The template entry the dispatcher plans `spec` with, or null. A
    // non-empty by-name override wins over the template, so such a
    // geologist is routed by its override and shows no template deposit.
    function templateFor(c, s, spec) {
        var te = S.modules.geologists.templateEntry(s, c.uniqueIdKey(spec));
        if (!te) return null;
        var ov = c.namedOverride((s && s.overrides) || {}, c.name(spec));
        return (ov && ov.length) ? null : te;
    }


    // Live state link: dump per-deposit ranking + state. Helps users
    // tune `deposits.*.max` and overrides before flipping `enabled`.
    function showRanking() {
        var s = readSettings();
        var c = S.core.specialists;
        var d = S.core.deposits;
        S.kernel.log('geologists', '--- geologist state ---');
        S.kernel.log('geologists', 'enabled:', !!s.enabled,
                     '  dispatchDelay:', s.dispatchDelay, 'ms');
        S.kernel.log('geologists', 'mode:', modeLabel(s.mode),
                     '  ignoreMax:', !!s.ignoreMax,
                     '  template:', templateText(s.template));

        var gr = readGeologists();
        if (!S.kernel.read.has(gr)) {
            S.kernel.error('geologists', 'failed to list geologists:', gr.why);
            return S.kernel.ui.notify('Could not list geologists — see log.');
        }
        var allGeos = gr.value;
        var idle = 0, busy = 0, unknown = 0;
        for (var i = 0; i < allGeos.length; i++) {
            var gs = stateOf(c, allGeos[i]);
            if (gs === 'idle') idle++;
            else if (gs === 'busy') busy++;
            else unknown++;
        }
        S.kernel.log('geologists', 'geologists — total:', allGeos.length,
                     '  idle:', idle, '  busy:', busy,
                     unknown ? '  ' + unknown + ' ' + readingWord() : '',
                     gr.state === S.kernel.read.PARTIAL ? '  (partial list)' : '');

        if (!d || !d.types) {
            S.kernel.warn('geologists', 'core.deposits.types unavailable');
            return S.kernel.ui.notify('Geologist state dumped — core.deposits not ready.');
        }

        var types = d.types();
        // The dispatcher's own rule, so the log ranks only geologists the
        // dispatcher could send to each type.
        var rule = S.modules.geologists.kindRule(s.deposits || {}, types);
        var index = S.core.specialists.indexKinds(allGeos);

        // Template geologists never join the auto pool, so the auto ranking
        // leaves them out; the idle ones are listed under their deposit.
        var autoGeos = [];
        var tmplIdle = {};   // deposit name → names of idle template geologists
        for (var a = 0; a < allGeos.length; a++) {
            var te = templateFor(c, s, allGeos[a]);
            if (!te) { autoGeos.push(allGeos[a]); continue; }
            if (stateOf(c, allGeos[a]) !== 'idle') continue;
            if (!Object.prototype.hasOwnProperty.call(tmplIdle, te.deposit)) tmplIdle[te.deposit] = [];
            tmplIdle[te.deposit].push(c.name(allGeos[a]) || '?');
        }

        S.kernel.log('geologists', '--- per-deposit ranking (capacity / time) ---');
        for (var t = 0; t < types.length; t++) {
            var info = types[t];
            var cfg = (s.deposits || {})[info.name] || {};
            var enabled = !!cfg.enabled;
            var max = (typeof cfg.max === 'number') ? cfg.max : 0;

            var onMap = onMapCount(info.name);
            var onMapText = onMap === null ? readingWord() : onMap;
            if (onMap === null) onMap = 0;

            // Count busy geos on this deposit.
            var onTask = S.modules.geologists.busyOnDeposit(allGeos, info.index);
            var wanted = enabled ? Math.max(0, max - onMap - onTask) : 0;

            S.kernel.log('geologists',
                '  ' + info.name +
                '  cfg: enabled=' + enabled + ' max=' + max +
                '  on map=' + onMapText + '  on task=' + onTask +
                '  wanted=' + wanted);
            S.kernel.log('geologists', '  kinds: ' + kindsText(index, cfg));
            if (Object.prototype.hasOwnProperty.call(tmplIdle, info.name)) {
                S.kernel.log('geologists', '  template, idle: ' + tmplIdle[info.name].join(', '));
            }

            if (!c.rankGeologistsForDeposit) continue;
            var ranked = c.rankGeologistsForDeposit(info.name, {
                from:     S.modules.geologists.eligibleForDeposit(autoGeos, info.name, s.overrides || {}, rule),
                idleOnly: false
            });
            var topN = Math.min(5, ranked.length);
            for (var r = 0; r < topN; r++) {
                var row = ranked[r];
                if (row.capacityFactor <= 1 && row.timeFactor >= 1) break;  // out of "interesting" picks
                var nm = c.name(row.geo) || '?';
                var rs = stateOf(c, row.geo);
                var stTag = rs === 'idle' ? '[idle]' : (rs === 'busy' ? '[busy]' : '[' + readingWord() + ']');
                S.kernel.log('geologists',
                    '    ' + stTag +
                    ' cap×' + fmtFactor(row.capacityFactor) +
                    '  time×' + fmtFactor(row.timeFactor) +
                    '  ' + nm);
            }
        }
        S.kernel.ui.notify('Geologist ranking dumped to log.');
    }

    // ---------------------------------------------------------------
    // Shown values: buffer first, merged defaults second.
    // ---------------------------------------------------------------

    // The settings this view draws: the buffer laid over the merged
    // settings, a buffered deposit row replacing its row whole as the
    // reader does.
    function shownSettings(h) {
        return h.shown('geologists', readSettings(), { deposits: 'replace' });
    }

    // The shown value at `path`. Callers pass top-level keys: the buffer
    // is laid over the merged settings per top key and per deposit row.
    function shown(h, path) {
        var o = shownSettings(h);
        var keys = String(path).split('.');
        for (var i = 0; i < keys.length; i++) {
            if (o === null || typeof o !== 'object') return undefined;
            o = o[keys[i]];
        }
        return o;
    }

    function delayOf(h) {
        var d = shown(h, 'dispatchDelay');
        return (typeof d === 'number') ? d : S.modules.geologists.defaultSettings.dispatchDelay;
    }

    // The row the dispatcher would use for a deposit: the buffered one,
    // else the merged-defaults one, else an empty row.
    function depositRow(h, depositName) {
        var row = (shownSettings(h).deposits || {})[depositName];
        return (row && typeof row === 'object') ? row : { enabled: false, max: 0 };
    }

    function rowMax(row) {
        return (typeof row.max === 'number') ? row.max : 0;
    }

    // Live count on the home zone; null when it cannot be read, so an
    // unknown count is never shown or counted as zero.
    function onMapCount(depositName) {
        var r = S.core.deposits.byTypeRead(depositName);
        return S.kernel.read.isOk(r) ? r.value.length : null;
    }

    // Merge a partial change into settings.deposits[name]. h.update does a
    // shallow merge at the top level, so it gets the full `deposits` object.
    // Earlier buffered rows are kept, so edits before Save layer on each
    // other. A row the buffer lacks starts from the one the dispatcher uses
    // now (stored or default), so switching Search never stores max 0 and
    // the row is always stored whole, and an existing kind list is kept
    // through enabled and max edits.
    function updateDeposit(h, depositName, partial) {
        var s = h.settings('geologists');
        var deposits = {};
        var k;
        for (k in (s.deposits || {})) deposits[k] = s.deposits[k];
        var current = depositRow(h, depositName);
        var next = {};
        for (k in current) next[k] = current[k];
        if (typeof next.enabled === 'undefined') next.enabled = false;
        if (typeof next.max === 'undefined') next.max = 0;
        if (typeof partial.enabled !== 'undefined') next.enabled = partial.enabled;
        if (typeof partial.max !== 'undefined')     next.max = partial.max;
        if (Object.prototype.hasOwnProperty.call(partial, 'kinds')) {
            // The buffer counts only the leaves it holds, so a cleared list
            // whose saved row has one stays as [] to be saved; without a
            // saved list the key goes, and tick then untick is no change.
            var ks = S.modules.geologists.rowKinds({ kinds: partial.kinds });
            var saved = (readSettings().deposits || {})[depositName];
            var savedHasKinds = !!saved && Object.prototype.hasOwnProperty.call(saved, 'kinds');
            if (ks.length) next.kinds = ks;
            else if (savedHasKinds) next.kinds = [];
            else delete next.kinds;
        }
        deposits[depositName] = next;
        h.update('geologists', { deposits: deposits });
    }

    // ---------------------------------------------------------------
    // Settings column.
    // ---------------------------------------------------------------
    function side($side, h) {
        h.baseline('geologists', readSettings());

        var $card = h.card({ icon: '⛏', title: 'Geologists', meta: 'settings' });
        $card.append(h.field('Send geologists', 'Module on or off', h.toggle({
            ns:      'geologists',
            path:    'enabled',
            checked: !!shown(h, 'enabled'),
            label:   'Send geologists'
        })));
        $card.append(h.field('Remove depleted deposits', 'Frees the grid for new searches', h.toggle({
            ns:      'geologists',
            path:    'removeDepleted',
            checked: !!shown(h, 'removeDepleted'),
            label:   'Remove depleted deposits'
        })));
        $card.append(h.field('Delay between sends', null, h.number({
            ns:    'geologists',
            path:  'dispatchDelay',
            value: delayOf(h),
            unit:  'ms',
            label: 'Delay between sends'
        })));
        $side.append($card);

        // An import redraws only the template card, inside its own holder.
        // A fresh draw of the tab forgets the import's preview; its entries
        // stay in the buffer until Save or Discard.
        pendingImport = null;
        var $tplHolder = $('<div>');
        $side.append($tplHolder);
        var tplDrawn = false;
        function redrawTemplate() {
            $tplHolder.empty().append(templateCard(h, redrawTemplate));
            if (tplDrawn) h.fit();
            tplDrawn = true;
        }
        redrawTemplate();

        // An editor pick redraws only the deposits card, inside its own
        // holder so the first card stays. The dashboard sizes the fill
        // after the first draw, h.fit() after each later one.
        editing = null;
        var $holder = $('<div>');
        $side.append($holder);
        var drawn = false;
        function redraw() {
            $holder.empty().append(depositsCard(h, redraw));
            if (drawn) h.fit();
            drawn = true;
        }
        redraw();
    }

    // The deposit whose kind override editor is open, or null. One at a
    // time; a fresh draw of the tab starts with none open.
    var editing = null;

    // The last import's full read result (kept and skipped rows) while its
    // entries wait in the buffer, or null. Kept only until the tab redraws.
    var pendingImport = null;

    function importTemplate(h, redraw) {
        S.core.specialists.templates.importFile(S.SpecialistType.Geologist, 'geologists', function (r) {
            if (!r || !r.ok) {
                S.kernel.ui.notify('Template not imported: ' + ((r && r.why) || 'unknown error'));
                return;
            }
            // Written whole: a template is never merged with an older one.
            h.set('geologists', 'template', { file: r.file, at: r.at, entries: r.entries });
            pendingImport = r;
            S.kernel.ui.notify(r.kept + ' entries ready, ' + r.skipped + ' skipped - Save to keep');
            redraw();
        });
    }

    // Preview rows of the pending import: every row of the file in file
    // order, a skipped one with its reason.
    function importRows(r) {
        var t = S.core.specialists.templates;
        var rows = [];
        for (var i = 0; i < r.rows.length; i++) {
            var row = r.rows[i];
            rows.push([
                row.name ? { text: row.name, title: row.name + ' (' + row.key + ')' }
                         : { text: row.key, cls: 'steward-muted' },
                row.skip === null ? { text: row.label, title: row.deposit }
                                  : { text: '—', cls: 'steward-muted' },
                row.skip === null ? { text: 'kept' }
                                  : { text: t.skipText(row.skip), cls: 'steward-muted' }
            ]);
        }
        return rows;
    }

    // Preview rows of the shown template's entries. A geologist that is no
    // longer owned is marked; when the list could not be fully read an
    // entry not found reads as unsettled, never as not owned.
    function entryRows(h, tpl) {
        var c = S.core.specialists;
        var entries = templateEntries(tpl);
        var keys = Object.keys(entries);
        if (!keys.length) return [];
        var owned = {};
        var gr = readGeologists();
        var complete = S.kernel.read.isOk(gr);
        if (S.kernel.read.has(gr)) {
            for (var g = 0; g < gr.value.length; g++) {
                var k = c.uniqueIdKey(gr.value[g]);
                if (k !== null) owned[k] = true;
            }
        }
        var rows = [];
        for (var i = 0; i < keys.length; i++) {
            var e = entries[keys[i]] || {};
            var name = c.knownName(keys[i]) || e.name || e.key || keys[i];
            var state;
            if (owned[keys[i]] === true) state = { text: 'owned' };
            else if (complete) state = { text: 'not owned', cls: 'steward-muted' };
            else state = unknownCell(h, 'The geologists could not be read');
            rows.push([
                { text: name, title: name + (e.key ? ' (' + e.key + ')' : '') },
                typeof e.deposit === 'string' ? { text: S.core.locale.res(e.deposit), title: e.deposit }
                                              : { text: '—', cls: 'steward-muted' },
                state
            ]);
        }
        return rows;
    }

    // Mode, ignore-max and the imported template. The preview table only
    // appears when there are rows to show, and scrolls on its own so a long
    // template does not push the deposits table out of the column.
    function templateCard(h, redraw) {
        var $card = h.card({ title: 'Template', meta: 'per geologist' });
        $card.append(h.field('Mode', 'Template sends listed geologists to their deposit', h.dropdown(MODE_OPTIONS, {
            ns:       'geologists',
            path:     'mode',
            selected: modeOf(shown(h, 'mode')),
            label:    'Mode'
        })));
        $card.append(h.field('Ignore max for template geologists',
            'Template geologists search their deposit whenever idle', h.toggle({
                ns:      'geologists',
                path:    'ignoreMax',
                checked: !!shown(h, 'ignoreMax'),
                label:   'Ignore max for template geologists'
            })));

        var tpl = shown(h, 'template');
        var $import = h.button('Import…', {
            size:    'sm',
            title:   'Read a geologist template file saved by the client',
            onClick: function () { importTemplate(h, redraw); }
        });
        var $tplField = h.field('Template', templateText(tpl), $import);
        if (h.isChanged('geologists', 'template')) $tplField.children('.steward-field-lbl').children('.steward-field-help').addClass('steward-dirty');
        $card.append($tplField);

        var rows = pendingImport ? importRows(pendingImport) : entryRows(h, tpl);
        if (rows.length) {
            $card.append($('<div>').css({ maxHeight: '150px', overflowY: 'auto' }).append(h.table({
                cols: [
                    { label: 'Geologist', width: '42%' },
                    { label: 'Deposit',   width: '30%' },
                    { label: 'State',     width: '28%' }
                ],
                rows: rows
            })));
        }
        return $card;
    }

    function depositsCard(h, redraw) {
        var index = kindIndex();
        // A card without a head: the sub head names it.
        var $deps = $('<div>', { 'class': 'steward-card' });
        $deps.append(h.subHead('DEPOSITS TO SEARCH', 'keep up to Max on the map'));
        $deps.append(h.table({
            cols: [
                { label: 'Deposit', width: '26%' },
                { label: 'Search',  width: '34%' },
                { label: 'On map',  width: '20%', cls: 'steward-num' },
                { label: 'Max',     width: '20%', cls: 'steward-num' }
            ],
            rows:      depositRows(h, index, redraw),
            fill:      true,
            emptyText: 'Deposit types are not available yet.'
        }));
        return $deps;
    }

    function depositRows(h, index, redraw) {
        var types = S.core.deposits.types();
        var rows = [];
        for (var i = 0; i < types.length; i++) {
            var name = types[i].name;
            rows.push(depositTableRow(h, name, index, redraw));
            if (editing === name) rows.push({ span: editorPanel(h, name, index, redraw) });
        }
        return rows;
    }

    // `default` or `override` after the Search toggle; a click opens or
    // closes the editor of this deposit and closes any other.
    function overrideWord(h, depositName, row, index, redraw) {
        var ks = S.modules.geologists.rowKinds(row);
        function onClick() {
            editing = (editing === depositName) ? null : depositName;
            redraw();
        }
        var $a;
        if (ks.length) {
            $a = h.link('override', onClick, {
                title: 'override: only ' + kindNames(index, ks) + ' may search ' + S.core.locale.res(depositName)
            });
        } else {
            $a = h.link('default', onClick);
            $a.addClass('steward-muted');
        }
        if (h.isChanged('geologists', 'deposits.' + depositName + '.kinds')) $a.addClass('steward-dirty');
        return $a;
    }

    // Chips of the owned kinds with their counts, then each listed kind
    // nobody owns as ×0, so it can still be unticked.
    function kindItems(index, ks) {
        var listed = {};
        var i;
        for (i = 0; i < ks.length; i++) listed[String(ks[i])] = true;
        var items = [];
        for (i = 0; i < index.order.length; i++) {
            var k = index.order[i];
            items.push({
                id:     k,
                label:  kindName(index, k) + ' ×' + index.byKind[String(k)].count,
                active: listed[String(k)] === true
            });
        }
        for (i = 0; i < ks.length; i++) {
            if (index.byKind[String(ks[i])]) continue;
            items.push({ id: ks[i], label: kindName(index, ks[i]) + ' ×0', active: true });
        }
        return items;
    }

    function countsText(index, ks, depositName) {
        if (!ks.length) return 'No kind ticked: ' + S.core.locale.res(depositName) + ' searches as default.';
        var m = 0;
        for (var i = 0; i < ks.length; i++) {
            var e = index.byKind[String(ks[i])];
            if (e) m += e.count;
        }
        return S.kernel.text.plural(ks.length, 'kind') + ' ticked · ' +
            S.kernel.text.plural(m, 'geologist') +
            '. A kind covers every geologist of that kind, now and later.';
    }

    // Adds the kind when it is not listed, removes it when it is.
    function flipKind(ks, k) {
        var next = [];
        var had = false;
        for (var i = 0; i < ks.length; i++) {
            if (ks[i] === k) had = true;
            else next.push(ks[i]);
        }
        if (!had) next.push(k);
        return next;
    }

    // The full-width editor row under a deposit. Picks go to the buffer and
    // apply on Save, like the other controls of this column.
    function editorPanel(h, depositName, index, redraw) {
        var ks = S.modules.geologists.rowKinds(depositRow(h, depositName));
        var $p = $('<div>');
        $p.append(h.subHead('OVERRIDE: ONLY THESE SEARCH ' + S.core.locale.res(depositName).toUpperCase(),
            h.link('Back to default', function () {
                updateDeposit(h, depositName, { kinds: [] });
                editing = null;
                redraw();
            })));
        var $note = $('<div>', { 'class': 'steward-note' });
        if (!index.ok) {
            $note.append($('<span>', { 'class': 'steward-muted' }).text('Geologists could not be read.'));
        } else {
            $note.append(h.chips(kindItems(index, ks), null, function (k) {
                updateDeposit(h, depositName, { kinds: flipKind(ks, k) });
                redraw();
            }));
            $note.append($('<span>', { 'class': 'steward-muted' }).text(countsText(index, ks, depositName)));
        }
        $p.append($note);
        return $p;
    }

    function markUnder($n, onMap, max) {
        var under = (onMap !== null && onMap < max);
        $n.toggleClass('steward-under', under);
        if (under) $n.attr('title', 'below max: a geologist will be sent');
        else       $n.removeAttr('title');
    }

    function depositTableRow(h, depositName, index, redraw) {
        var row = depositRow(h, depositName);
        var label = S.core.locale.res(depositName);
        var onMap = onMapCount(depositName);
        var base = 'deposits.' + depositName + '.';

        var $onMap = onMap === null ? h.unknown('The deposits could not be read')
                                    : $('<span>').text(String(onMap));
        markUnder($onMap, onMap, rowMax(row));

        var $search = h.toggle({
            ns:      'geologists',
            path:    base + 'enabled',
            checked: !!row.enabled,
            label:   'Search ' + label,
            write:   function (next) { updateDeposit(h, depositName, { enabled: next }); }
        });
        var $max = h.number({
            ns:       'geologists',
            path:     base + 'max',
            value:    rowMax(row),
            width:    '50px',
            label:    label + ' max',
            write:    function (next) { updateDeposit(h, depositName, { max: next }); },
            onChange: function (next) { markUnder($onMap, onMap, next); }
        });

        var $searchCell = $('<span>').append($search).append(' ')
            .append(overrideWord(h, depositName, row, index, redraw));

        return [
            { text: label, title: depositName },
            $searchCell,
            { $: $onMap },
            $max
        ];
    }

    // ---------------------------------------------------------------
    // Live state.
    // ---------------------------------------------------------------

    // Filter of the live list, kept for the session.
    var filter = 'all';

    var EMPTY_TEXT = {
        all:   'No geologists on this island.',
        busy:  'No geologist is busy right now.',
        idle:  'No geologist is idle right now.',
        trait: 'No geologist has a trait.',
        template: 'No geologist follows the template.'
    };

    function typeByIndex(types, index) {
        for (var i = 0; i < types.length; i++) {
            if (types[i].index === index) return types[i];
        }
        return null;
    }

    // Best deposit by capacity factor (time factor breaks ties); `trait`
    // is false for a geologist no deposit gives a bonus.
    function bestDeposit(c, spec, types) {
        var best = { name: null, cap: 1, time: 1 };
        if (typeof c.geologistScoreFor !== 'function') return best;
        for (var t = 0; t < types.length; t++) {
            var score = null;
            try { score = c.geologistScoreFor(spec, types[t].name); }
            catch (e) { score = null; }
            if (!score) continue;
            if (score.capacityFactor > best.cap ||
                (score.capacityFactor === best.cap && score.timeFactor < best.time)) {
                best.cap  = score.capacityFactor;
                best.time = score.timeFactor;
                best.name = types[t].name;
            }
        }
        best.trait = !!best.name && (best.cap > 1 || best.time < 1);
        return best;
    }

    // Deposit a busy geologist is searching, as a deposit name, or null.
    function searching(spec, types) {
        var sub = S.core.specialists.searchingIndex(spec);
        if (sub === null) return null;
        var info = typeByIndex(types, sub);
        return info ? info.name : String(sub);
    }

    // Reads every geologist once per draw; `ok` is false when the list
    // could not be read, `partial` when only part of it was. A geologist
    // whose status could not be read counts in `unknown`, neither idle nor busy.
    function snapshot() {
        var c = S.core.specialists;
        var out = { ok: true, partial: false, list: [], busy: 0, idle: 0, unknown: 0, trait: 0, template: 0 };
        var r = readGeologists();
        if (!S.kernel.read.has(r)) {
            S.kernel.warn('geologists', 'could not list geologists:', r.why);
            out.ok = false;
            return out;
        }
        out.partial = r.state === S.kernel.read.PARTIAL;
        var types = S.core.deposits.types();
        // The stored settings, the ones the dispatcher plans with: an
        // import shows here once it is saved.
        var s = readSettings();
        var geos = r.value.slice();
        geos.sort(c.compareByName);
        for (var i = 0; i < geos.length; i++) {
            var spec = geos[i];
            var state = stateOf(c, spec);
            var best = bestDeposit(c, spec, types);
            var g = {
                spec:  spec,
                name:  c.name(spec) || '?',
                state: state,
                best:  best,
                tmpl:  templateFor(c, s, spec),
                task:  state === 'busy' ? searching(spec, types) : null
            };
            out[state]++;
            if (best.trait) out.trait++;
            if (g.tmpl) out.template++;
            out.list.push(g);
        }
        return out;
    }

    function shows(g) {
        if (filter === 'busy')  return g.state === 'busy';
        if (filter === 'idle')  return g.state === 'idle';
        if (filter === 'trait') return g.best.trait;
        if (filter === 'template') return !!g.tmpl;
        return true;
    }

    function bestCell(h, g) {
        if (g.tmpl) {
            var dep = S.core.locale.res(g.tmpl.deposit);
            var $t = $('<span>').text(dep).append(' ').append(h.badge('tag', 'template'));
            return { $: $t, title: dep + ' · from the template' };
        }
        if (!g.best.trait) return { text: 'no trait', cls: 'steward-muted' };
        var label = S.core.locale.res(g.best.name);
        var detail = ' · amount ×' + fmtFactor(g.best.cap) + ' · time ×' + fmtFactor(g.best.time);
        var $c = $('<span>').text(label)
            .append($('<span>', { 'class': 'steward-muted' }).text(detail));
        return { $: $c, title: label + detail };
    }

    // The count line of the live card (brief) and of the Overview tile
    // (full): one formula so the two cannot drift apart.
    function countLine(snap, brief) {
        var n = snap.list.length;
        var head = S.kernel.text.plural(n, 'geologist');
        if (snap.unknown) {
            return head + ' · ' + snap.busy + ' busy · ' + snap.idle + ' idle · ' + snap.unknown + ' ' + readingWord();
        }
        if (!snap.busy) return head + ' · all idle';
        return head + ' · ' + snap.busy + ' busy' + (brief ? '' : ' · ' + snap.idle + ' idle');
    }

    function liveMeta(snap) {
        return countLine(snap, true) + (snap.partial ? ' · partial' : '');
    }

    function liveCard(h, redraw, pass) {
        var snap = snapshot();
        var $tools = $('<span>')
            .append(h.now())
            .append(' ')
            .append(h.link('Show ranking in log', showRanking, {
                title: 'Runs at once, no Save needed'
            }));
        var $card = h.card({
            title:  'Live state',
            meta:   snap.ok ? liveMeta(snap) : h.READING,
            $tools: $tools
        });
        if (!snap.ok) {
            $card.append(h.reading());
            return $card;
        }

        var chipItems = [
            { id: 'all',   label: 'All ' + snap.list.length },
            { id: 'busy',  label: 'Busy ' + snap.busy },
            { id: 'idle',  label: 'Idle ' + snap.idle },
            { id: 'trait', label: 'With a trait ' + snap.trait }
        ];
        // Shown while the template plans someone, or while it is the
        // picked filter so the pick can be seen and undone.
        if (snap.template > 0 || filter === 'template') {
            chipItems.push({ id: 'template', label: 'Template ' + snap.template });
        }
        $card.append(h.chips(chipItems, filter, function (id) {
            filter = id;
            redraw();
        }));

        var rows = [];
        for (var i = 0; i < snap.list.length; i++) {
            var g = snap.list[i];
            if (!shows(g)) continue;
            rows.push([
                {
                    html:  S.core.specialists.portraitTag(g.spec, null, pass) + '<span>' + h.escape(g.name) + '</span>',
                    title: g.name,
                    cls:   'steward-who'
                },
                g.state === 'unknown' ? unknownCell(h, 'The status could not be read')
                    : h.statusBadge(g.state === 'idle', g.state === 'idle' ? null : S.core.specialists.orders.remaining(g.spec)),
                bestCell(h, g),
                g.task ? { text: S.core.locale.res(g.task), title: g.task } : { text: '—', cls: 'steward-muted' }
            ]);
        }
        $card.append(h.table({
            cols: [
                { label: 'Geologist',    width: '36%' },
                { label: 'Status',       width: '15%' },
                { label: 'Best deposit', width: '34%' },
                { label: 'Searching',    width: '15%' }
            ],
            rows:      rows,
            fill:      true,
            emptyText: EMPTY_TEXT[filter] || EMPTY_TEXT.all
        }));
        return $card;
    }

    function render($main, h) {
        // A chip pick redraws only this card, inside its own holder so the
        // rest of the column stays. The dashboard sizes the fill after the
        // first draw, h.fit() after each later one.
        var $holder = $('<div>');
        $main.append($holder);
        var drawn = false;
        function redraw() {
            // A portrait the host had not decoded yet is asked for once more a second later.
            var pass = {};
            $holder.empty().append(liveCard(h, redraw, pass));
            if (drawn) h.fit();
            drawn = true;
            if (pass.portraitMissed) h.redrawOnce($holder, redraw, S.kernel.TIMEOUTS.PORTRAIT_RETRY_MS);
        }
        redraw();
    }

    // ---------------------------------------------------------------
    // Compact strip and Overview tile.
    // ---------------------------------------------------------------

    // Deposit rows the dispatcher searches, and how many of them have
    // fewer on the map than their Max.
    function depositCounts(h) {
        var types = S.core.deposits.types();
        var out = { searched: 0, below: 0 };
        for (var i = 0; i < types.length; i++) {
            var row = depositRow(h, types[i].name);
            if (!row.enabled) continue;
            out.searched++;
            var onMap = onMapCount(types[i].name);
            if (onMap !== null && onMap < rowMax(row)) out.below++;
        }
        return out;
    }

    function summary(h) {
        var n = depositCounts(h).searched;
        return delayOf(h) + ' ms · ' + S.kernel.text.plural(n, 'deposit type');
    }

    function tiles(h) {
        var snap = snapshot();
        var first;
        if (!snap.ok) {
            first = h.READING;
        } else {
            first = countLine(snap, false);
        }
        var dc = depositCounts(h);
        return [{
            title: 'Geologists',
            icon:  '⛏',
            lines: [
                first,
                S.kernel.text.plural(dc.searched, 'deposit type') +
                    ' searched, ' + dc.below + ' below max'
            ]
        }];
    }

    S.modules.geologists.readSettings  = readSettings;
    S.modules.geologists.writeSettings = writeSettings;
    S.modules.geologists.updateDeposit = updateDeposit;
    S.modules.geologists.side          = side;
    S.modules.geologists.render        = render;
    S.modules.geologists.summary       = summary;
    S.modules.geologists.tiles         = tiles;
    S.modules.geologists.showRanking   = showRanking;

}(Steward));
