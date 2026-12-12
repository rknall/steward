/*
 * Other scripts in this client: autoTSO detection and the one gate.
 *
 * autoTSO (user_auto.js) is another userscript that can run in the same AIR
 * page. While it runs it starts maps, builds and tears down deposits on its
 * own, so steward doing the same at the same time doubles sends and fights
 * over the map. This file notices it in-process and offers one gate that the
 * map start, building and deposit removal sends ask before they go out.
 *
 * Signals. Every read is a plain property read under a typeof guard, each in
 * its own try/catch, and nothing of autoTSO's state is ever written, so the
 * check has no side effect on either script:
 *   loaded   the aQueue global with a queue array; game.auto (autoTSO's load
 *            sets it once); or its native menu item 'aStatus'. The menu item
 *            is the fallback for an engine where autoTSO's top-level const
 *            globals are not reachable by bare name.
 *   active   aQueue.last (set on every action autoTSO executes) and the
 *            [hh:mm:ss] time at the start of the 'aStatus' label (rewritten
 *            every second while it idles between cycles). The label time is
 *            local and has no date: it is put on today, or on yesterday when
 *            that would lie in the future (midnight). A time further in the
 *            future than FUTURE_SKEW_MS is not believed.
 *
 * Running rule: the latest active time seen is remembered across checks, and
 * autoTSO counts as running while it is younger than FOREIGN_RUNNING_MS (its
 * idle countdown plus its longest action delay, with margin). Error rule: a
 * read that throws only drops its own sign, it never clears the remembered
 * time, so one failed read cannot lift a detection; the detection ends only
 * when the time ages out. autoTSO has no teardown, so it stays loaded until
 * the client restarts.
 *
 * There is no timer. current() checks again once the last check is older than
 * FOREIGN_RECHECK_MS; the menu status refresh and every gate call reach it, and
 * lifecycle boot checks once. A change of state writes one line (a WARN and
 * one game alert when it starts running) and nothing while it stays. The
 * state is memory only, so a script reload derives it again.
 *
 * held() is the gate: HELD while autoTSO runs and Settings > General does not
 * allow running alongside it, else null. Callers compare a refusal reason with
 * HELD and never retype the text.
 *
 * Bundle slot: kernel, after 37_read.js and before 40_registry.js. It needs
 * now, is, text, the logger and settings at run time; ui.notify, game and
 * window are looked up when a check runs.
 */

/* global aQueue, aSession, auto */

(function (S) {
    'use strict';

    var NS = 'foreign';
    var DEFAULTS = { allowAutoTSO: false };
    var HELD = 'held while autoTSO runs';

    // How far ahead of our clock an active time may lie and still be taken:
    // the two clocks are the same machine's, so more means a misread.
    var FUTURE_SKEW_MS = 60000;
    var LABEL_TIME = /^\[(\d\d):(\d\d):(\d\d)\]/;

    var snap = {
        state: S.ForeignState.Absent,
        version: null,
        features: [],
        lastActiveAt: null,
        checkedAt: null
    };

    function copySnap() {
        return {
            state: snap.state,
            version: snap.version,
            features: snap.features.slice(),
            lastActiveAt: snap.lastActiveAt,
            checkedAt: snap.checkedAt
        };
    }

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

    function agoText(now) {
        if (snap.lastActiveAt === null) return '?';
        return String(S.kernel.text.seconds(Math.max(0, now - snap.lastActiveAt)));
    }

    function allowed() {
        try {
            return S.kernel.settings.merged(NS, DEFAULTS).allowAutoTSO === true;
        } catch (e) {
            return false;
        }
    }

    function notify(text) {
        try {
            if (S.kernel.ui && typeof S.kernel.ui.notify === 'function') S.kernel.ui.notify(text);
        } catch (e) { /* best effort */ }
    }

    function announce(prev, now) {
        var next = snap.state;
        if (prev === next) return;
        var Running = S.ForeignState.Running;
        if (next === Running) {
            var feats = snap.features.length ? snap.features.join(', ') : 'none';
            var ok = allowed();
            S.kernel.warn('foreign', 'autoTSO detected: running ' + verText(snap.version) +
                ', features ' + feats + '; ' + (ok
                    ? 'allowed by Settings > General'
                    : 'map starts, building and deposit removal held'));
            notify(ok
                ? 'autoTSO is running in this client; both are allowed in Settings > General.'
                : 'autoTSO is running in this client: map starts, building and deposit removal wait. ' +
                  'Settings > General can allow both.');
        } else if (prev === Running) {
            S.kernel.log('foreign', 'autoTSO no longer running (last action ' + agoText(now) +
                ' s ago); holds lifted');
        } else if (prev === S.ForeignState.Absent && next === S.ForeignState.Loaded) {
            S.kernel.log('foreign', 'autoTSO ' + verText(snap.version) + ' loaded, not running yet');
        }
    }

    function check() {
        var now = S.kernel.now();
        var loaded = false;
        var latest = snap.lastActiveAt;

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

        var prev = snap.state;
        snap.lastActiveAt = latest;
        snap.version = readVersion();
        snap.features = readFeatures();
        snap.checkedAt = now;
        if (latest !== null && now - latest < S.kernel.TIMEOUTS.FOREIGN_RUNNING_MS) {
            snap.state = S.ForeignState.Running;
        } else if (loaded) {
            snap.state = S.ForeignState.Loaded;
        } else {
            snap.state = S.ForeignState.Absent;
        }
        announce(prev, now);
        return copySnap();
    }

    function current() {
        var now = S.kernel.now();
        var at = snap.checkedAt;
        if (at === null || now < at || now - at >= S.kernel.TIMEOUTS.FOREIGN_RECHECK_MS) return check();
        return copySnap();
    }

    // A throw here would be a steward fault, not autoTSO; the detection itself
    // already outlives failed reads, so failing open does not drop a real one.
    function held() {
        try {
            return current().state === S.ForeignState.Running && !allowed() ? HELD : null;
        } catch (e) {
            return null;
        }
    }

    function statusText() {
        try {
            if (current().state !== S.ForeignState.Running) return '';
            return allowed()
                ? 'autoTSO running (allowed in Settings)'
                : 'autoTSO running: map starts and building held';
        } catch (e) {
            return '';
        }
    }

    function describe() {
        var s = current();
        if (s.state === S.ForeignState.Running) {
            return 'autoTSO ' + verText(s.version) + ' running, last action ' +
                agoText(S.kernel.now()) + ' s ago';
        }
        if (s.state === S.ForeignState.Loaded) return 'autoTSO ' + verText(s.version) + ' loaded, not running';
        return 'not detected';
    }

    S.kernel.foreign = {
        HELD:       HELD,
        NS:         NS,
        DEFAULTS:   DEFAULTS,
        check:      check,
        current:    current,
        allowed:    allowed,
        held:       held,
        statusText: statusText,
        describe:   describe
    };

}(Steward));
