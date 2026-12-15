/*
 * Other scripts in this client: detection of the known ones and the one gate.
 *
 * Two other userscripts can run in the same AIR page and do part of steward's
 * work on their own. autoTSO (user_auto.js) starts maps, builds and tears down
 * deposits; drunkenMiner builds and upgrades mines and switches their
 * production off. Steward doing the same at the same time doubles sends and
 * fights over the island, so this file notices each in-process and offers one
 * gate that the affected sends ask before they go out. SCRIPTS below is the
 * one list of known scripts: each entry carries its setting key, the scopes
 * (S.ForeignHold) it holds, its reader and its texts.
 *
 * Signals. Every read is a plain property read under a typeof guard, each in
 * its own try/catch, and nothing of either script's state is ever written, so
 * the check has no side effect on them.
 *   autoTSO
 *     loaded   the aQueue global with a queue array; game.auto (autoTSO's load
 *              sets it once); or its native menu item 'aStatus'. The menu item
 *              is the fallback for an engine where autoTSO's top-level const
 *              globals are not reachable by bare name.
 *     active   aQueue.last (set on every action autoTSO executes) and the
 *              [hh:mm:ss] time at the start of the 'aStatus' label (rewritten
 *              every second while it idles between cycles). The label time is
 *              local and has no date: it is put on today, or on yesterday when
 *              that would lie in the future (midnight). A time further in the
 *              future than FUTURE_SKEW_MS is not believed.
 *     Running rule: the latest active time seen is remembered across checks,
 *     and autoTSO counts as running while it is younger than
 *     FOREIGN_RUNNING_MS (its idle countdown plus its longest action delay,
 *     with margin). A read that throws only drops its own sign and never
 *     clears the remembered time, so one failed read cannot lift a detection.
 *     autoTSO has no teardown, so it stays loaded until the client restarts.
 *   drunkenMiner
 *     loaded   window.TSO_DrunkenMiner is an object with apiVersion 2. An
 *              older drunkenMiner publishes no runtime and is not seen.
 *     busy     an active build or upgrade run, a queued send, a stop watch, or
 *              a build or upgrade receipt still awaiting its confirmation. The
 *              grids those name are the mines it works on (busyGrids()).
 *     Its runtime is its own truth, so there is no linger window: it is busy
 *     exactly while one of the signs is there. A malformed level drops only
 *     that sign.
 *
 * There is no timer. current() checks again once the last check is older than
 * FOREIGN_RECHECK_MS; the menu status refresh and every gate call reach it, and
 * lifecycle boot checks once. A change of a script's state writes one line
 * (a WARN when it starts running, plus one game alert for autoTSO; drunkenMiner
 * turns busy at every run, so an alert each time would nag) and nothing while
 * it stays. The state is memory only, so a script reload derives it again.
 *
 * held(scope) is the gate: HELD while a script that covers scope runs and
 * Settings > General does not allow running alongside it, else null. A scope
 * that is not an S.ForeignHold value (true, undefined) means every scope, the
 * safe side for a send gate. Callers compare a refusal reason with HELD and
 * never retype the text; heldBy(scope) names the script that holds.
 *
 * Bundle slot: kernel, after 37_read.js and before 40_registry.js. It needs
 * now, is, text, the logger, enums and settings at run time; ui.notify, game
 * and window are looked up when a check runs.
 */

/* global aQueue, aSession, auto */

(function (S) {
    'use strict';

    var NS = 'foreign';
    var HELD = 'held while another script runs';

    // How far ahead of our clock an active time may lie and still be taken:
    // the two clocks are the same machine's, so more means a misread.
    var FUTURE_SKEW_MS = 60000;
    var LABEL_TIME = /^\[(\d\d):(\d\d):(\d\d)\]/;
    var DM_API_VERSION = 2;

    // ---- autoTSO -----------------------------------------------------------

    function queueGlobal() {
        try {
            if (typeof aQueue !== 'undefined' && aQueue) return aQueue;
        } catch (e) { /* sign absent */ }
        return null;
    }

    function statusItem() {
        try {
            if (typeof window === 'undefined' || !window || !window.nativeWindow) return null;
            var menu = window.nativeWindow.menu;
            if (!menu || typeof menu.getItemByName !== 'function') return null;
            return menu.getItemByName('aStatus') || null;
        } catch (e) {
            return null;
        }
    }

    // The label time on today's date, or yesterday's when today's would lie
    // in the future: the label written just before midnight is read after it.
    function labelTime(label, now) {
        var m = LABEL_TIME.exec(S.kernel.is.str(label));
        if (!m) return null;
        var d = new Date(now);
        d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
        if (d.getTime() > now + FUTURE_SKEW_MS) d.setDate(d.getDate() - 1);
        return d.getTime();
    }

    function readVersion() {
        try {
            if (typeof auto !== 'undefined' && auto && typeof auto.version === 'string') {
                return auto.version;
            }
        } catch (e) { /* sign absent */ }
        return null;
    }

    // Feature switches that are on; they only describe autoTSO in the log,
    // the gate holds while it runs whatever it has switched on.
    function readFeatures() {
        var out = [];
        try {
            if (typeof aSession === 'undefined' || !aSession) return out;
            var on = aSession.isOn;
            if (!on || typeof on !== 'object') return out;
            for (var k in on) {
                if (S.kernel.is.has(on, k) && on[k] === true) out.push(k);
            }
        } catch (e) { /* sign absent */ }
        return out;
    }

    function verText(v) {
        return 'v' + (v || '?');
    }

    function agoText(s, now) {
        if (s.lastActiveAt === null) return '?';
        return String(S.kernel.text.seconds(Math.max(0, now - s.lastActiveAt)));
    }

    function readAutoTSO(prev, now) {
        var loaded = false;
        var latest = prev.lastActiveAt;

        function seen(t) {
            if (!S.kernel.is.finite(t) || t > now + FUTURE_SKEW_MS) return;
            if (latest === null || t > latest) latest = t;
        }

        var q = queueGlobal();
        if (q) {
            try { if (S.kernel.is.array(q.queue)) loaded = true; } catch (e) { /* sign absent */ }
            try { seen(q.last); } catch (e) { /* sign absent */ }
        }
        try {
            if (typeof game !== 'undefined' && game && S.kernel.is.has(game, 'auto')) loaded = true;
        } catch (e) { /* sign absent */ }
        var item = statusItem();
        if (item) {
            loaded = true;
            try { seen(labelTime(item.label, now)); } catch (e) { /* sign absent */ }
        }

        var state = S.ForeignState.Absent;
        if (latest !== null && now - latest < S.kernel.TIMEOUTS.FOREIGN_RUNNING_MS) {
            state = S.ForeignState.Running;
        } else if (loaded) {
            state = S.ForeignState.Loaded;
        }
        return {
            state: state,
            version: readVersion(),
            features: readFeatures(),
            lastActiveAt: latest
        };
    }

    // ---- drunkenMiner ------------------------------------------------------

    function obj(x) {
        return typeof x === 'object' && x !== null && !S.kernel.is.array(x);
    }

    // A grid is a number or a non-empty numeric string; null, '' and true
    // coerce to 0 or 1 and would claim a mine nobody named.
    function gridOf(g) {
        var n = null;
        if (typeof g === 'number') n = g;
        else if (typeof g === 'string' && S.kernel.is.trim(g) !== '') n = Number(g);
        return S.kernel.is.finite(n) ? n : null;
    }

    function plural(n, one, many) {
        return n + ' ' + (n === 1 ? one : many);
    }

    function readDrunkenMiner() {
        var out = { state: S.ForeignState.Absent, signs: [], grids: [] };
        var rt = null;
        try {
            if (typeof window === 'undefined' || !window) return out;
            rt = window.TSO_DrunkenMiner;
            if (!obj(rt) || rt.apiVersion !== DM_API_VERSION) return out;
        } catch (e) {
            return out;
        }
        out.state = S.ForeignState.Loaded;

        var seenGrid = {};
        function grid(g) {
            var n = gridOf(g);
            if (n === null || S.kernel.is.has(seenGrid, String(n))) return;
            seenGrid[String(n)] = true;
            out.grids.push(n);
        }
        function gridList(list) {
            if (!S.kernel.is.array(list)) return;
            for (var i = 0; i < list.length; i++) grid(list[i]);
        }
        function ownKeys(o) {
            var keys = [];
            for (var k in o) {
                if (S.kernel.is.has(o, k)) keys.push(k);
            }
            return keys;
        }

        // Active build and upgrade runs; each names the grids it works on.
        function run(type, label) {
            try {
                var runs = rt.runs;
                if (!obj(runs)) return;
                var r = runs[type];
                if (!obj(r) || r.active !== true) return;
                out.signs.push(label);
                gridList(r.grids);
            } catch (e) { /* sign absent */ }
        }
        run('build', 'build run');
        run('upgrade', 'upgrade run');

        try {
            var sender = rt.sender;
            if (obj(sender) && S.kernel.is.array(sender.items) && sender.items.length > 0) {
                out.signs.push(plural(sender.items.length, 'queued send', 'queued sends'));
                for (var i = 0; i < sender.items.length; i++) {
                    try { if (obj(sender.items[i])) grid(sender.items[i].grid); } catch (e) { /* item skipped */ }
                }
            }
        } catch (e) { /* sign absent */ }

        try {
            var watch = rt.stopWatch;
            if (obj(watch)) {
                var wk = ownKeys(watch);
                if (wk.length > 0) {
                    out.signs.push(plural(wk.length, 'stop watch', 'stop watches'));
                    for (var j = 0; j < wk.length; j++) {
                        try { if (obj(watch[wk[j]])) grid(watch[wk[j]].grid); } catch (e) { /* entry skipped */ }
                    }
                }
            }
        } catch (e) { /* sign absent */ }

        // Sent commands awaiting their confirmation, keyed by grid.
        function receipts(type, one, many) {
            try {
                var rc = rt.receipts;
                if (!obj(rc)) return;
                var r = rc[type];
                if (!obj(r)) return;
                var keys = ownKeys(r);
                if (keys.length === 0) return;
                out.signs.push(plural(keys.length, one, many));
                for (var k = 0; k < keys.length; k++) grid(keys[k]);
            } catch (e) { /* sign absent */ }
        }
        receipts('build', 'build receipt', 'build receipts');
        receipts('upgrade', 'upgrade receipt', 'upgrade receipts');

        if (out.signs.length > 0) out.state = S.ForeignState.Running;
        return out;
    }

    // ---- the list of known scripts ------------------------------------------

    var SCRIPTS = [
        {
            id: 'autoTSO',
            name: 'autoTSO',
            key: 'allowAutoTSO',
            holds: [S.ForeignHold.MapStart, S.ForeignHold.Building, S.ForeignHold.DepositRemoval],
            runWord: 'running',
            heldText: 'map starts, building and deposit removal held',
            statusHeld: 'map starts and building held',
            hint: 'Off: while autoTSO runs in this client, steward holds map starts, building and deposit removal',
            empty: function () {
                return { state: S.ForeignState.Absent, version: null, features: [], lastActiveAt: null };
            },
            copy: function (s) {
                return { state: s.state, version: s.version, features: s.features.slice(), lastActiveAt: s.lastActiveAt };
            },
            read: readAutoTSO,
            grids: function () { return []; },
            detail: function (s) {
                return 'running ' + verText(s.version) + ', features ' +
                    (s.features.length ? s.features.join(', ') : 'none');
            },
            alert: function (ok) {
                return ok
                    ? 'autoTSO is running in this client; both are allowed in Settings > General.'
                    : 'autoTSO is running in this client: map starts, building and deposit removal wait. ' +
                      'Settings > General can allow both.';
            },
            stopped: function (s, now) {
                return 'autoTSO no longer running (last action ' + agoText(s, now) + ' s ago); holds lifted';
            },
            loaded: function (s) {
                return 'autoTSO ' + verText(s.version) + ' loaded, not running yet';
            },
            line: function (s, now) {
                if (s.state === S.ForeignState.Running) {
                    return 'autoTSO ' + verText(s.version) + ' running, last action ' + agoText(s, now) + ' s ago';
                }
                if (s.state === S.ForeignState.Loaded) return 'autoTSO ' + verText(s.version) + ' loaded, not running';
                return 'not detected';
            }
        },
        {
            id: 'drunkenMiner',
            name: 'drunkenMiner',
            key: 'allowDrunkenMiner',
            holds: [S.ForeignHold.Building, S.ForeignHold.Production],
            runWord: 'busy',
            heldText: 'mine building, upgrades and production switches held',
            statusHeld: 'mine building and pauses held',
            hint: 'Off: while drunkenMiner is busy in this client, steward holds mine building, ' +
                'upgrades and pauses and does not buff the mines it works on',
            empty: function () {
                return { state: S.ForeignState.Absent, signs: [], grids: [] };
            },
            copy: function (s) {
                return { state: s.state, signs: s.signs.slice(), grids: s.grids.slice() };
            },
            read: readDrunkenMiner,
            grids: function (s) { return s.grids; },
            detail: function (s) {
                return 'busy (' + s.signs.join(', ') + ')';
            },
            alert: null,
            stopped: function () {
                return 'drunkenMiner no longer busy; holds lifted';
            },
            loaded: function () {
                return 'drunkenMiner loaded, idle';
            },
            line: function (s) {
                if (s.state === S.ForeignState.Running) return 'drunkenMiner busy (' + s.signs.join(', ') + ')';
                if (s.state === S.ForeignState.Loaded) return 'drunkenMiner loaded, idle';
                return 'not detected';
            }
        }
    ];

    // Every switch starts off: steward holds unless the user allows both.
    var DEFAULTS = {};
    var snaps = {};
    for (var si = 0; si < SCRIPTS.length; si++) {
        DEFAULTS[SCRIPTS[si].key] = false;
        snaps[SCRIPTS[si].id] = SCRIPTS[si].empty();
    }
    var checkedAt = null;

    function entryOf(id) {
        for (var i = 0; i < SCRIPTS.length; i++) {
            if (SCRIPTS[i].id === id) return SCRIPTS[i];
        }
        return null;
    }

    function copyAll() {
        var out = {};
        for (var i = 0; i < SCRIPTS.length; i++) {
            var e = SCRIPTS[i];
            out[e.id] = e.copy(snaps[e.id]);
            out[e.id].checkedAt = checkedAt;
        }
        return out;
    }

    function allowedEntry(e) {
        try {
            return S.kernel.settings.merged(NS, DEFAULTS)[e.key] === true;
        } catch (err) {
            return false;
        }
    }

    function allowed(id) {
        var e = entryOf(id);
        return e ? allowedEntry(e) : false;
    }

    function covers(e, scope) {
        if (!S.kernel.enumHas(S.ForeignHold, scope)) return true;
        for (var i = 0; i < e.holds.length; i++) {
            if (e.holds[i] === scope) return true;
        }
        return false;
    }

    function notify(text) {
        try {
            if (S.kernel.ui && typeof S.kernel.ui.notify === 'function') S.kernel.ui.notify(text);
        } catch (e) { /* best effort */ }
    }

    function announce(e, prev, s, now) {
        var next = s.state;
        if (prev === next) return;
        var Running = S.ForeignState.Running;
        if (next === Running) {
            var ok = allowedEntry(e);
            S.kernel.warn('foreign', e.name + ' detected: ' + e.detail(s) + '; ' +
                (ok ? 'allowed by Settings > General' : e.heldText));
            if (e.alert) notify(e.alert(ok));
        } else if (prev === Running) {
            S.kernel.log('foreign', e.stopped(s, now));
        } else if (prev === S.ForeignState.Absent && next === S.ForeignState.Loaded) {
            S.kernel.log('foreign', e.loaded(s));
        } else if (next === S.ForeignState.Absent) {
            S.kernel.log('foreign', e.name + ' no longer detected');
        }
    }

    function check() {
        var now = S.kernel.now();
        checkedAt = now;
        for (var i = 0; i < SCRIPTS.length; i++) {
            var e = SCRIPTS[i];
            var prev = snaps[e.id];
            var s = e.read(prev, now);
            snaps[e.id] = s;
            announce(e, prev.state, s, now);
        }
        return copyAll();
    }

    function current() {
        var now = S.kernel.now();
        if (checkedAt === null || now < checkedAt ||
            now - checkedAt >= S.kernel.TIMEOUTS.FOREIGN_RECHECK_MS) return check();
        return copyAll();
    }

    // A throw here would be a steward fault, not the other script's; the
    // detection itself outlives failed reads, so failing open does not drop a
    // real one.
    function heldBy(scope) {
        try {
            var all = current();
            for (var i = 0; i < SCRIPTS.length; i++) {
                var e = SCRIPTS[i];
                if (all[e.id].state === S.ForeignState.Running && covers(e, scope) && !allowedEntry(e)) {
                    return e.name;
                }
            }
            return null;
        } catch (err) {
            return null;
        }
    }

    function held(scope) {
        try {
            return heldBy(scope) ? HELD : null;
        } catch (err) {
            return null;
        }
    }

    // The grids a running, not allowed script is working on, so a planner
    // can leave those buildings alone.
    function busyGrids() {
        try {
            var all = current();
            var out = [];
            var seen = {};
            for (var i = 0; i < SCRIPTS.length; i++) {
                var e = SCRIPTS[i];
                var s = all[e.id];
                if (s.state !== S.ForeignState.Running || allowedEntry(e)) continue;
                var g = e.grids(s);
                for (var j = 0; j < g.length; j++) {
                    if (S.kernel.is.has(seen, String(g[j]))) continue;
                    seen[String(g[j])] = true;
                    out.push(g[j]);
                }
            }
            return out;
        } catch (err) {
            return [];
        }
    }

    function list() {
        var out = [];
        for (var i = 0; i < SCRIPTS.length; i++) {
            var e = SCRIPTS[i];
            out.push({ id: e.id, name: e.name, key: e.key, hint: e.hint });
        }
        return out;
    }

    function statusText() {
        try {
            var all = current();
            var parts = [];
            for (var i = 0; i < SCRIPTS.length; i++) {
                var e = SCRIPTS[i];
                if (all[e.id].state !== S.ForeignState.Running) continue;
                parts.push(allowedEntry(e)
                    ? e.name + ' ' + e.runWord + ' (allowed in Settings)'
                    : e.name + ' ' + e.runWord + ': ' + e.statusHeld);
            }
            return parts.join('; ');
        } catch (err) {
            return '';
        }
    }

    // One script's line, or every detected script's lines joined.
    function describe(id) {
        var all = current();
        var now = S.kernel.now();
        if (id !== undefined) {
            var one = entryOf(id);
            return one ? one.line(all[one.id], now) : 'not detected';
        }
        var parts = [];
        for (var i = 0; i < SCRIPTS.length; i++) {
            var e = SCRIPTS[i];
            if (all[e.id].state !== S.ForeignState.Absent) parts.push(e.line(all[e.id], now));
        }
        return parts.length ? parts.join('; ') : 'not detected';
    }

    S.kernel.foreign = {
        HELD:       HELD,
        NS:         NS,
        DEFAULTS:   DEFAULTS,
        check:      check,
        current:    current,
        allowed:    allowed,
        held:       held,
        heldBy:     heldBy,
        busyGrids:  busyGrids,
        list:       list,
        statusText: statusText,
        describe:   describe
    };

}(Steward));
