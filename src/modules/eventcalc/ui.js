/*
 * Dashboard surface for the eventcalc module.
 *
 * Renders inside the Events tab, top to bottom:
 *   - Explorer event items (only while an event is live): the core estimate
 *     as items per day and until the item-drop phase ends. Each explorer is
 *     counted on the task the explorers module would send it on: the card
 *     passes S.modules.explorers.pick to the estimate, a read-only call at
 *     call time (without that module core's own chooser is used).
 *     While the explorer list or an explorer's rating data is not fully
 *     read, the card shows a reading state or lower-bound figures and reads
 *     again by itself: a few quick tries, then a slower pace for as long as
 *     the card stays in the document. Only the card's own slot is redrawn,
 *     so an input in the refill card keeps its focus.
 *   - Refill calculator: one row per event field with the amount it holds,
 *     its production per 12 h, the buffed rate in its own column while some
 *     field is buffed, and the refills still needed until the event shop
 *     closes, plus a total row.
 *   - Event resources held (held.js): the live event's by default, every
 *     event's when its toggle is off.
 *
 * The card has no controls: the time left is the shop close the event
 * reports, and route seconds and units per item are the saved settings.
 * Fields read from the island show their amount as text; template rows
 * (fields not readable here) take it as an input. Those edits and the field
 * snapshot live in a module-level session that every dashboard draw of the
 * tab clears (opening the dashboard, switching to the tab, an Overview
 * link), so they last only across the card's own redraws.
 *
 * All game reads go through S.core.*; nothing here touches `game`.
 */

(function (S) {

    if (!S.modules.eventcalc) S.modules.eventcalc = {};

    var session = { overrides: {}, snapshot: null };

    function resetSession() {
        session = { overrides: {}, snapshot: null };
    }

    function isNum(n) { return S.kernel.is.num(n); }

    function formatDate(ms) {
        if (!isNum(ms)) return '—';
        return S.kernel.text.dateTime(new Date(ms), { invalid: '' });
    }

    function textOrDash(v) {
        return (v === null || typeof v === 'undefined') ? '—' : String(v);
    }

    // Which phase an event is in. Items drop in the treasure phase; with
    // only the shop variant live the event is cooling down.
    function eventPhase(ev) {
        var cats = ev && ev.categories;
        var inTreasure = !!(cats && cats.treasure);
        var inCooldown = !!(cats && cats.shop && !inTreasure);
        if (inTreasure) return { kind: 'phase', label: 'Treasure phase' };
        if (inCooldown) return { kind: 'busy', label: 'Cooldown phase' };
        var list = (ev && ev.categoryList) || [];
        return { kind: 'off', label: list.length ? list.join(', ') : 'Live' };
    }

    function liveEvents() {
        try { return S.core.events.active() || []; }
        catch (e) { S.kernel.warn('eventcalc', 'events.active threw:', e); }
        return [];
    }

    function liveEvent(code) {
        var list = liveEvents();
        for (var i = 0; i < list.length; i++) {
            if (list[i].code === code) return list[i];
        }
        return null;
    }

    // The amount of the event currency held, or null when it is unknown.
    function heldAmount(code) {
        try {
            if (S.core.events.eventResourceAmount) {
                var n = S.core.events.eventResourceAmount(code);
                return isNum(n) ? n : null;
            }
        } catch (e) { /* unreadable: no figure */ }
        return null;
    }

    function eventResource(code) {
        try {
            if (S.core.events.eventResource) return S.core.events.eventResource(code) || null;
        } catch (e) { /* unreadable: no figure */ }
        return null;
    }

    // The values the view draws: the defaults with the unsaved buffer laid
    // over them. The view only reads, so the buffer is never written here.
    function shownSettings(h) {
        return h.shown('eventcalc', S.modules.eventcalc.defaultSettings);
    }

    // The explorers module's pick as the estimate's chooser, so an explorer
    // is counted on the task dispatch would really send it on (override,
    // template, kind set, Short fallback). Read-only; null without the module.
    function explorersPick() {
        var mod = S.modules.explorers;
        if (!mod || typeof mod.pick !== 'function') return null;
        return function (spec, ctx) {
            var p = mod.pick(spec, ctx);
            return (p && !p.idle) ? p.task : null;
        };
    }

    function safeEstimate() {
        try {
            if (S.core.specialists && S.core.specialists.estimateEventItems) {
                var pick = explorersPick();
                return S.core.specialists.estimateEventItems(null, pick ? { pick: pick } : {});
            }
        } catch (e) {
            S.kernel.warn('eventcalc', 'estimateEventItems threw:', e);
        }
        return null;
    }

    // No explorer list to count from yet: there are no figures at all.
    function estimateUnreadable(est) {
        var R = S.kernel.read;
        return est.read === R.UNREADABLE || est.read === R.NOT_READY;
    }

    // Figures from a list or a rating that is not fully read are lower
    // bounds, not the settled total.
    function estimateIncomplete(est) {
        return est.complete === false || estimateUnreadable(est);
    }

    function refillApi() {
        return (S.core.events && S.core.events.refill) || null;
    }

    // ---------------------------------------------------------------
    // Estimate card
    // ---------------------------------------------------------------

    function noteLine(text) {
        return $('<div>', { 'class': 'steward-muted steward-note' }).text(text);
    }

    // Draws the estimate card. `slow` marks a card past its quick re-reads.
    // Returns the card and whether its figure is settled (no re-read needed).
    function estimateCard(h, slow) {
        var est = safeEstimate();
        if (!est) {
            return {
                $card: h.card({ title: 'Explorer event items' })
                    .append(h.empty('No event with explorer items is live.')),
                settled: true
            };
        }
        var res = S.core.locale.res(est.resource);
        var held = heldAmount(est.code);
        var meta = (held === null ? '' : res + ' ' + held + ' held · ') +
                   'items stop ' + formatDate(est.endTime);
        var ev = liveEvent(est.code);
        var phase = ev ? eventPhase(ev) : null;
        var unreadable = estimateUnreadable(est);
        var incomplete = estimateIncomplete(est);
        // The meta floats right, so a badge placed after it in the markup is
        // still laid out next to the title.
        var $tools = phase
            ? h.badge(phase.kind, phase.label).addClass('steward-card-badge')
            : null;
        if (incomplete && !unreadable) {
            var $busy = h.badge('busy', slow ? 'Still reading…' : 'Reading…')
                .addClass('steward-card-badge');
            $tools = $tools ? $('<span>').append($tools).append($busy) : $busy;
        }
        var $card = h.card({ icon: '⚑', title: est.name, meta: meta, $tools: $tools });
        if (unreadable) {
            $card.append(h.reading('Reading the explorer list…'));
            return { $card: $card, settled: false };
        }

        // A partial read counts only the entries it got, so the totals are
        // lower bounds and the count is out of the explorers read.
        var lb = incomplete ? '≥ ' : '';
        var until = textOrDash(est.untilEnd);
        $card.append(h.stats([
            { k: 'Explorers counted', v: est.counted,
              small: 'of ' + est.explorers + (incomplete ? ' read' : '') },
            { k: 'Explorers bring per day', v: lb + Math.round(est.perDay), small: res },
            { k: 'Until items stop', v: until === '—' ? until : lb + until,
              small: est.untilEnd === null ? '' : res }
        ]));

        var notCounted = (est.elsewhere || 0) + (est.idle || 0);
        if (notCounted > 0) {
            $card.append(noteLine(S.kernel.text.plural(notCounted, 'explorer is', 'explorers are') +
                ' not on a treasure search (override, host default or nothing to run).'));
        }
        $card.append(noteLine('Each explorer is counted on the search Steward would send it on: ' +
            'overrides, templates outside events, kind sets and Treasure during events are applied. ' +
            'Extra event loot rolls and loot-count traits that reach the event’s present table are ' +
            'included. Explorers sent elsewhere are not counted.'));

        if (incomplete) {
            var parts = [];
            if (est.lost > 0) parts.push(S.kernel.text.plural(est.lost, 'specialist entry', 'specialist entries') +
                    ' could not be read yet');
            if (est.unrated > 0) {
                parts.push(S.kernel.text.plural(est.unrated, 'explorer') + ' rated on fallback data');
            }
            $card.append(noteLine((parts.length ? parts.join(' and ') + '. ' : '') +
                'Figures update by themselves.'));
        }
        return { $card: $card, settled: !incomplete };
    }

    // ---------------------------------------------------------------
    // Refill card
    // ---------------------------------------------------------------

    // Counted to the shop close the event reports; the card has no time
    // control, so every draw uses the host's figure.
    function remainingOf(ev) {
        return isNum(ev.remainingSec) ? ev.remainingSec : 0;
    }

    function parseNonNegInt(val) {
        var n = parseInt(val, 10);
        return (isNaN(n) || n < 0) ? null : n;
    }

    function rowsWithOverrides(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var src = list[i];
            var copy = {};
            for (var k in src) {
                if (Object.prototype.hasOwnProperty.call(src, k)) copy[k] = src[k];
            }
            if (Object.prototype.hasOwnProperty.call(session.overrides, src.key)) {
                copy.deposit = session.overrides[src.key];
            }
            out.push(copy);
        }
        return out;
    }

    function fieldLabel(row) {
        var label = S.core.locale.bui(row.building);
        if (row.grid !== null && typeof row.grid !== 'undefined') {
            label += ' (grid ' + row.grid + ')';
        } else {
            var hash = String(row.key).lastIndexOf('#');
            if (hash !== -1) label += ' #' + String(row.key).substring(hash + 1);
        }
        return label;
    }

    // A figure as text, or a muted dash when there is none.
    function numOrDash(v) {
        if (v === null || typeof v === 'undefined') {
            return { $: $('<span>', { 'class': 'steward-muted' }).text('—') };
        }
        return String(v);
    }

    // A field read from the island shows its amount as text. Template rows
    // (fields not readable here) take the amount as an input instead, so the
    // calculator still works away from home.
    function amountCell(h, row, redraw) {
        if (row.source === 'game') return numOrDash(row.deposit);
        var overridden = Object.prototype.hasOwnProperty.call(session.overrides, row.key);
        var $cell = $('<span>');
        $cell.append(h.input({
            type:     'number',
            value:    isNum(row.deposit) ? row.deposit : 0,
            width:    '54px',
            title:    'Amount',
            onChange: function (val) {
                var n = parseNonNegInt(val);
                if (n === null) return;
                session.overrides[row.key] = n;
                redraw();
            }
        }));
        $cell.append($('<span>', { 'class': 'steward-muted' })
            .text(overridden ? ' edited' : ' manual'));
        return { $: $cell };
    }

    function refillCard(h, redraw) {
        var api = refillApi();
        var ev = null;
        try { ev = api ? api.depositEvent() : null; }
        catch (e) { S.kernel.warn('eventcalc', 'depositEvent threw:', e); }

        var $card = h.card({ title: 'Refill calculator' });
        if (!ev) {
            return $card.append(h.empty('No event with refillable fields is live.'));
        }

        if (!session.snapshot) session.snapshot = api.rows(ev.code);
        var snap = session.snapshot || { source: 'manual', rows: [] };
        var s = shownSettings(h);

        if (snap.source === 'manual') {
            $card.append($('<div>', { 'class': 'steward-muted steward-note' })
                .text('Field data not readable here (home island only); values are editable.'));
        }

        var result = api.compute(rowsWithOverrides(snap.rows || []),
            remainingOf(ev), s.routeSeconds, s.unitsPerItem);
        // The buffed column exists only while some field is buffed; compute
        // leaves the buffed total null otherwise.
        var buffed = isNum(result.totalRate12hBuffed);

        var w = buffed ? '15%' : '18%';
        var cols = [{ label: 'Field', width: buffed ? '40%' : '46%' }];
        cols.push({ label: 'Amount',   width: w, cls: 'steward-num' });
        cols.push({ label: 'Per 12 h', width: w, cls: 'steward-num' });
        if (buffed) cols.push({ label: 'Buffed 12 h', width: w, cls: 'steward-num' });
        cols.push({ label: 'Refills needed', width: w, cls: 'steward-num' });

        // Refills needed is what is still missing at the shop close: the
        // cycles the field runs until then less the deposit it holds now.
        var rows = [];
        for (var i = 0; i < result.rows.length; i++) {
            var row = result.rows[i];
            var label = fieldLabel(row);
            var cells = [
                { text: label, title: label },
                amountCell(h, row, redraw),
                numOrDash(row.rate12h)
            ];
            if (buffed) cells.push(numOrDash(row.rate12hBuffed));
            cells.push(numOrDash(row.units));
            rows.push(cells);
        }
        var foot = ['Total', String(result.totalDeposit), String(result.totalRate12h)];
        if (buffed) foot.push(String(result.totalRate12hBuffed));
        foot.push(String(result.totalUnits));

        $card.append(h.table({ cols: cols, rows: rows, foot: foot }));
        return $card;
    }

    // A short window makes the panel itself scroll. Otherwise the panel has a
    // fixed height, so the tab's cards go into one scrolling area and the
    // cards below the calculator stay reachable.
    function panelScrolls() {
        try {
            var sc = S.kernel.ui.screen;
            return !!(sc && typeof sc.compact === 'function' && sc.compact());
        } catch (e) { return false; }
    }

    function renderSection($panel, h) {
        var $wrap = $('<div>', { 'class': 'steward-stack' });
        if (panelScrolls()) {
            $panel.append($wrap);
        } else {
            $panel.append($('<div>', { 'class': 'steward-fill' }).append($wrap));
        }

        // The estimate card's own slot and re-read loop. They live here and
        // not in `session`, which every dashboard draw resets: a dashboard
        // redraw builds a new section and the old slot leaves the document,
        // which ends the old loop.
        var $est = null;
        var estTimer = null;
        var estTries = 0;

        function drawEstimate() {
            var out = estimateCard(h, estTries >= S.kernel.LIMITS.ESTIMATE_RETRIES);
            $est.empty().append(out.$card);
            return out.settled;
        }

        // An unsettled figure is read again: quickly at first, then at a
        // slow pace for as long as the card is shown. One timer per slot.
        function scheduleEstimate(settled) {
            if (estTimer !== null) {
                clearTimeout(estTimer);
                estTimer = null;
            }
            if (settled) return;
            var gap = estTries < S.kernel.LIMITS.ESTIMATE_RETRIES
                ? S.kernel.TIMEOUTS.READ_RETRY_MS
                : S.kernel.TIMEOUTS.ESTIMATE_SLOW_RETRY_MS;
            var $slot = $est;
            estTimer = setTimeout(function () {
                estTimer = null;
                try {
                    if ($slot !== $est || $slot.closest('html').length === 0) return;
                    estTries++;
                    var again = true;
                    // One pass per re-read, as a dashboard draw has, so the
                    // estimate's reads share one memo.
                    S.kernel.hostRead.pass(function () { again = !drawEstimate(); });
                    h.fit();
                    scheduleEstimate(!again);
                } catch (e) {
                    S.kernel.error('eventcalc', 'estimate re-read threw:', e);
                }
            }, gap);
        }

        function draw() {
            // Without a live event there is nothing to estimate, so the tab
            // shows the calculator's empty state and the held resources.
            if (liveEvents().length) {
                $est = $('<div>');
                $wrap.append($est);
                scheduleEstimate(drawEstimate());
            } else {
                $est = null;
                scheduleEstimate(true);
            }
            $wrap.append(refillCard(h, redraw));
            if (S.modules.eventcalc.heldCard) {
                try { $wrap.append(S.modules.eventcalc.heldCard(h, redraw)); }
                catch (e) { S.kernel.warn('eventcalc', 'heldCard threw:', e); }
            }
        }
        function redraw() {
            $wrap.empty();
            draw();
            h.fit();
        }
        draw();
    }

    // One Overview tile per live event, plus the held-resources tile when
    // that hook has one to show.
    function tiles() {
        var out = [];
        var list = liveEvents();
        var est = list.length ? safeEstimate() : null;
        for (var i = 0; i < list.length; i++) {
            var ev = list[i];
            var held = heldAmount(ev.code);
            var res = S.core.locale.res(eventResource(ev.code));
            var lines = [eventPhase(ev).label +
                (held === null ? '' : ' · ' + (res ? res + ' ' : '') + held + ' held')];
            if (est && est.code === ev.code) {
                // The dashboard's own bounded redraw refreshes an unsettled
                // line, so the tile only says how settled it is.
                if (estimateUnreadable(est)) {
                    lines.push('Explorer list not readable yet');
                } else if (estimateIncomplete(est)) {
                    lines.push('Explorers bring at least ' + Math.round(est.perDay) +
                        ' a day (still reading)');
                } else {
                    lines.push('Explorers bring about ' + Math.round(est.perDay) + ' a day until ' +
                        formatDate(est.endTime));
                }
            }
            out.push({
                title: ev.name,
                icon:  '⚑',
                lines: lines,
                badge: { kind: 'ok', text: 'Live' },
                links: [{ label: 'Calculator', tab: 'events' }]
            });
        }
        if (S.modules.eventcalc.heldTile) {
            var tile = null;
            try { tile = S.modules.eventcalc.heldTile(); }
            catch (e) { S.kernel.warn('eventcalc', 'heldTile threw:', e); }
            if (tile) out.push(tile);
        }
        return out;
    }

    // ---------------------------------------------------------------
    // Native-menu alert
    // ---------------------------------------------------------------

    // Shown at once with whatever the read gives; an unsettled read says so
    // and points to the card, which keeps reading.
    function estimateText() {
        var est = safeEstimate();
        if (!est) return 'no event with explorer items is live';
        var res = S.core.locale.res(est.resource);
        if (estimateUnreadable(est)) {
            return est.name + ': explorer list not readable yet, try again in a moment';
        }
        if (estimateIncomplete(est)) {
            var why = est.counted + ' counted';
            if (est.lost > 0) why += ', ' + S.kernel.text.plural(est.lost, 'entry', 'entries') + ' unreadable';
            if (est.unrated > 0) why += ', ' + est.unrated + ' rated on fallback data';
            return est.name + ': ≈ at least ' + Math.round(est.perDay) + ' ' + res +
                '/day (explorer list incomplete: ' + why +
                '; open the calculator for the settled figure)';
        }
        var text = est.name + ': ≈ ' + Math.round(est.perDay) + ' ' + res + '/day';
        if (est.untilEnd !== null && typeof est.untilEnd !== 'undefined') {
            text += ', ≈ ' + est.untilEnd + ' until ' + formatDate(est.endTime);
        }
        text += ' (best allowed task per explorer, ' + est.counted + ' of ' + est.explorers + ' counted)';
        return text;
    }

    function showEstimateAlert() {
        S.kernel.ui.notify(estimateText());
    }

    S.modules.eventcalc.resetSession      = resetSession;
    S.modules.eventcalc.renderSection     = renderSection;
    S.modules.eventcalc.tiles             = tiles;
    S.modules.eventcalc.eventPhase        = eventPhase;
    S.modules.eventcalc.showEstimateAlert = showEstimateAlert;

}(Steward));
