/*
 * Probe recorder.
 *
 * Steward.kernel.probe.record(site, value, opts) captures an odd host value
 * that a guard refused (a unique id that is not the host object, say) so the
 * shape can be read later from a dump instead of guessed. Each site writes at
 * most one dump per TIMEOUTS.PROBE_DUMP_MS and at most LIMITS.PROBE_DUMPS_MAX
 * dumps per session (both in kernel/10_constants.js, read at call time), and
 * one WARN line names each dump. The window is kept by log.gate, so the stamp
 * and the held count live in one place.
 *
 * A probe only observes: it never sends, never blocks and never throws. When a
 * dump is not due nothing is built (no snapshot, no context, no line), so a
 * site may call record on every read. The context function of a site runs
 * only for a due dump.
 *
 * Sits after 20_logger.js and before 30_settings.js; needs only the namespace
 * at load. The logger, files, reflect, text and clock are read at call time.
 */

(function (S) {

    var TEXT_MAX = 120;     // characters of String(value) kept in a snapshot
    var KEYS_MAX = 40;      // for-in key names kept in a snapshot

    // Per-site state, keyed by site: { gate, dumps }.
    var sites = {};
    var errorNoted = false;

    function isObject(v) {
        return v !== null && typeof v === 'object';
    }

    // A plain, JSON-safe description of any value. Every read sits in its own
    // try, so one hostile member still leaves the rest of the picture.
    function snapshot(v) {
        try {
            var type = typeof v;
            var out = {
                type: type,
                isNull: v === null,
                text: null,
                className: null,
                toKeyStringType: null,
                keys: null,
                reflect: null
            };
            try {
                var text = String(v);
                out.text = text.length > TEXT_MAX ? text.substring(0, TEXT_MAX) : text;
            } catch (e1) { out.text = null; }
            try { out.className = S.kernel.reflect.className(v); } catch (e2) { out.className = null; }
            if (isObject(v)) {
                try { out.toKeyStringType = typeof v.toKeyString; } catch (e3) { out.toKeyStringType = 'threw'; }
                try {
                    var keys = [];
                    for (var k in v) {
                        if (keys.length >= KEYS_MAX) break;
                        keys.push(String(k));
                    }
                    out.keys = keys;
                } catch (e4) { out.keys = null; }
            }
            if (isObject(v) || type === 'function') {
                try {
                    out.reflect = S.kernel.reflect.summary(S.kernel.reflect.describe(v));
                } catch (e5) { out.reflect = { error: String(e5) }; }
            }
            return out;
        } catch (e) {
            return { error: String(e) };
        }
    }

    function siteState(site) {
        var key = String(site);
        if (!Object.prototype.hasOwnProperty.call(sites, key)) {
            sites[key] = {
                gate: S.kernel.log.gate(function () { return S.kernel.TIMEOUTS.PROBE_DUMP_MS; }),
                dumps: 0
            };
        }
        return sites[key];
    }

    function write(file, doc) {
        try {
            var r = S.kernel.files.writeDump(file, JSON.stringify(doc, null, 2));
            return {
                ok: !!(r && r.ok),
                path: (r && r.path) || null,
                message: (r && r.message) || 'unknown error'
            };
        } catch (e) {
            return { ok: false, path: null, message: String(e) };
        }
    }

    // opts: { category, label, prefix, zone, context }. Returns { due: false }
    // when no dump was due, else { due: true, ok, path }.
    function record(site, value, opts) {
        try {
            opts = opts || {};
            var st = siteState(site);
            var max = S.kernel.LIMITS.PROBE_DUMPS_MAX;
            if (st.dumps >= max) return { due: false };
            var held = st.gate();
            if (held < 0) return { due: false };

            var at = S.kernel.now();
            var context = null;
            if (typeof opts.context === 'function') {
                try { context = opts.context(); } catch (ce) { context = { error: String(ce) }; }
            }
            var snap = snapshot(value);
            var doc = {
                kind: 'probe',
                site: String(site),
                at: at,
                clock: S.kernel.text.clock(new Date(at), { seconds: true, ms: true }),
                label: opts.label || String(site),
                value: snap,
                context: context,
                heldSinceLast: held,
                dumpNo: st.dumps + 1,
                dumpsMax: max
            };

            var file = S.kernel.files.dumpFileName(opts.prefix || String(site), opts.zone);
            var w = write(file, doc);
            st.dumps++;

            var line = doc.label + ': odd host value ' + snap.type +
                (snap.className ? ' ' + snap.className : '') +
                (held > 0 ? ' (' + held + ' more since the last dump)' : '') +
                (w.ok
                    ? '; probe dump written: ' + S.kernel.files.stewardPath('dumps') + '/' + file
                    : '; probe dump not written: ' + w.message) +
                (st.dumps >= max ? '; last probe dump this session' : '');
            S.kernel.warn(opts.category || 'probe', line);
            return { due: true, ok: w.ok, path: w.path };
        } catch (e) {
            if (!errorNoted) {
                errorNoted = true;
                try { S.kernel.error('probe', 'probe at ' + site + ' failed: ' + e); } catch (e2) { /* never propagate */ }
            }
            return { due: false };
        }
    }

    // Forgets every site's window and count. For tests; a script reload re-runs
    // this file and starts fresh anyway.
    function reset() {
        sites = {};
        errorNoted = false;
    }

    S.kernel.probe = {
        snapshot: snapshot,
        record: record,
        reset: reset
    };

}(Steward));
