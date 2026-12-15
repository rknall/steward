/*
 * Server-message wrappers.
 *
 * Modules call sendAction / sendMessage instead of touching game.gi directly.
 * Failures are logged with category context and never propagate.
 *
 * Wrong-typed ids, params and data are refused before the host call: the send
 * returns false with a warning and leaves no journal entry. The type of data
 * is read once per send, because a bridged value can answer typeof
 * differently on a second read, and the check and the journal must agree.
 *
 * A unique id read from the host is never forwarded as it is: the read value
 * can be junk that passes a first look and reaches the server as text, which
 * drops the connection. Sites read its integer parts once through uidOk and
 * send only an id built from them by freshUid (dUniqueID.Create, as the
 * client's own scripts build one). uidKey is the toKeyString text of a read id.
 *
 * The responder() helper builds a callback object the host server-message
 * machinery accepts. Modules pass it as the last arg of sendAction/sendMessage
 * to receive the response when one comes back. That shape is unverified.
 *
 * hostResponder / trackedResponder build the responder through the host's own
 * game.createResponder, the shape verified live by quests. Prefer them, with
 * sendState / answered to tell whether the latest send was answered. sendTo is
 * sendMessage for an explicit zone.
 *
 * Every send stamps the time under the id of the module making it, so
 * lastSent can tell another module when the latest foreign packet left. The
 * direct host sends of the core stamp through noteSend too: the deposits
 * demolish, the construction upgrade, the army unload and the general's
 * send-to-zone. Zone travel and the pick-up select are passed as
 * journal-only, since whether the host sends a packet for them is not
 * documented and they must not start another module's quiet window.
 *
 * noteSend also appends each send to a bounded in-memory journal (time in
 * ms, module, kind, id, zone, numeric arguments and the running action's
 * label). reportJournal writes it to the log and to a JSON file in
 * steward/dumps, so a server lockout can be read against what steward sent
 * just before it. Arguments are recorded as numbers or type names only, so
 * no message content reaches the journal.
 */

(function (S) {

    // Time of the latest send per module id ('' for an untagged send).
    var sentBy = {};

    // Bounds of the send journal. A lockout is read from the last few minutes
    // before it, and a fixed bound keeps memory flat over a long session.
    var JOURNAL_MAX = 100;
    var JOURNAL_WINDOW_MS = 300000;

    // Sends handed to the host, oldest first.
    var journal = [];

    // Drops entries beyond JOURNAL_MAX and entries older than the window
    // before now. A now that is not a number keeps the window as it is.
    function prune(now) {
        while (journal.length > JOURNAL_MAX) journal.shift();
        if (!S.kernel.is.finite(now)) return;
        while (journal.length > 0 && now - journal[0].at > JOURNAL_WINDOW_MS) journal.shift();
    }

    // Label of the action whose send is running, or null. Actions loads
    // before packets, but it is read at call time like every other core.
    function runningLabel() {
        try {
            if (S.core.actions && typeof S.core.actions.sendingLabel === 'function') {
                return S.core.actions.sendingLabel();
            }
        } catch (e) { /* no label */ }
        return null;
    }

    // Packet data judged and described from one typeof: ok when absent, a
    // finite number (a quest completion sends one) or an object (a VO or unique
    // id); text, booleans and NaN are never what the server reads here. summary
    // is what the journal may hold: the number when finite, 'none' when absent,
    // else only the type name, so a VO or a text is never copied.
    function dataRead(v) {
        if (v === null || v === undefined) return { ok: true, summary: 'none' };
        var t = typeof v;
        if (t === 'number') return isFinite(v) ? { ok: true, summary: v } : { ok: false, summary: t };
        return { ok: t === 'object', summary: t };
    }

    function dataSummary(d) {
        return dataRead(d).summary;
    }

    // An action parameter: the host gets 0 for a missing one, so the journal
    // shows 0 too.
    function paramSummary(v) {
        return v ? dataSummary(v) : 0;
    }

    // Records a send under the module that is making it, by the same rule the
    // queue uses to tag an entry, and appends it to the journal. Core sends
    // that call the host directly use it too, so lastSent still sees them.
    // desc is optional: { kind (S.SendKind), id, zone, args (text),
    // journalOnly }. A journalOnly entry is journaled but not stamped, for a
    // host call that may not send a packet at all. It never stops a send.
    function noteSend(desc) {
        try {
            var key = S.kernel._currentModule ||
                (S.kernel.queue && typeof S.kernel.queue.runningModule === 'function' &&
                    S.kernel.queue.runningModule()) || '';
            var now = S.kernel.now();
            var d = desc || {};
            if (d.journalOnly !== true) sentBy[key] = now;
            journal.push({
                at:     now,
                module: key === '' ? null : key,
                kind:   d.kind === undefined ? null : d.kind,
                id:     d.id === undefined ? null : d.id,
                zone:   d.zone === undefined ? null : d.zone,
                args:   typeof d.args === 'string' ? d.args : '',
                label:  runningLabel()
            });
            prune(now);
        } catch (e) { /* a stamp must never block a send */ }
    }

    // The journal, pruned to now, as a new array (entries oldest first).
    function journalEntries() {
        var now = null;
        try { now = S.kernel.now(); } catch (e) { now = null; }
        prune(now);
        return journal.slice(0);
    }

    // The host's connection-lost flag as { type, value }, read through
    // S.core.zone (value only when it is a boolean). The reason for a
    // disconnect is not exposed by the host, so nothing more is recorded.
    // zone.js loads after this file, so the lookup happens at call time.
    function connectionFlag() {
        try {
            if (S.core.zone && typeof S.core.zone.connectionFlag === 'function') {
                return S.core.zone.connectionFlag();
            }
        } catch (e) { /* unknown */ }
        return { type: 'undefined', value: null };
    }

    function clockOf(ms) {
        return S.kernel.text.clock(new Date(ms), { seconds: true, ms: true });
    }

    // The viewed zone through S.core.zone, null when unknown (an unset host
    // field reads as undefined, which the journal shows as '-' like null).
    function viewedZoneId() {
        try {
            if (S.core.zone && typeof S.core.zone.id === 'function') {
                var z = S.core.zone.id();
                return z === undefined ? null : z;
            }
        } catch (e) { /* unknown */ }
        return null;
    }

    // Logs the journal of the window before opts.at (default now) and writes
    // it to steward/dumps when it holds any send. opts.level 'log' is for an
    // on-demand report; the default 'warn' is for a connection loss. It only
    // logs and writes a file, never sends. Returns { count, path, ok }.
    function reportJournal(reason, opts) {
        try {
            opts = opts || {};
            var at = S.kernel.is.finite(opts.at) ? opts.at : S.kernel.now();
            var emit = opts.level === 'log' ? S.kernel.log : S.kernel.warn;
            var windowS = S.kernel.text.seconds(JOURNAL_WINDOW_MS);
            prune(at);
            var list = journal.slice(0);
            if (list.length === 0) {
                emit('packets', 'send journal (' + reason + '): no sends in the ' + windowS +
                    ' s before ' + clockOf(at));
                return { count: 0, path: null, ok: true };
            }
            var flag = connectionFlag();
            emit('packets', 'send journal (' + reason + '): ' + list.length + ' send(s) in the ' +
                windowS + ' s before ' + clockOf(at) + '; connection flag ' + flag.type +
                (flag.value === null ? '' : '=' + flag.value));
            var entries = [];
            for (var i = 0; i < list.length; i++) {
                var e = list[i];
                var gap = i === 0 ? 0 : e.at - list[i - 1].at;
                var kindKey = e.kind === null ? null : S.kernel.enumKey(S.SendKind, e.kind);
                var parts = [
                    '  ' + clockOf(e.at),
                    '-' + (at - e.at) + ' ms',
                    '(+' + gap + ' ms)',
                    e.module === null ? 'untagged' : e.module,
                    kindKey === null ? '?' : kindKey,
                    'id ' + (e.id === null ? '-' : e.id),
                    'zone ' + (e.zone === null ? '-' : e.zone)
                ];
                if (e.args) parts.push(e.args);
                if (e.label !== null) parts.push('"' + e.label + '"');
                emit('packets', parts.join(' '));
                entries.push({
                    at: e.at, clock: clockOf(e.at), ageMs: at - e.at, gapMs: gap,
                    module: e.module, kind: e.kind, kindKey: kindKey, id: e.id, zone: e.zone,
                    args: e.args, label: e.label
                });
            }
            var doc = {
                kind: 'sendjournal', reason: reason, at: at, clock: clockOf(at),
                windowMs: JOURNAL_WINDOW_MS, max: JOURNAL_MAX, connectionFlag: flag,
                entries: entries
            };
            var file = S.kernel.files.dumpFileName('sendjournal', viewedZoneId());
            var w = S.kernel.files.writeDump(file, JSON.stringify(doc, null, 2));
            if (w && w.ok) {
                emit('packets', 'send journal written: ' + S.kernel.files.stewardPath('dumps') + '/' + file);
            } else {
                emit('packets', 'send journal not written: ' + ((w && w.message) || 'write failed'));
            }
            return { count: list.length, path: (w && w.ok) ? w.path : null, ok: !!(w && w.ok) };
        } catch (err) {
            S.kernel.error('packets', 'send journal report threw:', err);
            return { count: 0, path: null, ok: false };
        }
    }

    // The latest send by any module other than exceptId, as { at, moduleId }
    // (moduleId null for an untagged send), or null when there is none.
    function lastSent(exceptId) {
        var best = null;
        for (var key in sentBy) {
            if (!Object.prototype.hasOwnProperty.call(sentBy, key)) continue;
            if (exceptId && key === exceptId) continue;
            if (best === null || sentBy[key] > best.at) {
                best = { at: sentBy[key], moduleId: key === '' ? null : key };
            }
        }
        return best;
    }

    function gameInterface() {
        try {
            if (typeof game !== 'undefined' && game && game.gi) return game.gi;
        } catch (e) { /* fall through */ }
        return null;
    }

    // A value described for a refusal warning only; the journal stays
    // type-only. Strings are capped so a long text never floods the log.
    function valueText(v) {
        if (v === null) return 'null';
        if (v === undefined) return 'undefined';
        if (typeof v === 'number') return 'number ' + String(v);
        if (typeof v === 'string') {
            return 'string "' + v.slice(0, 24) + (v.length > 24 ? '...' : '') + '"';
        }
        return typeof v;
    }

    // Logs a wrong-typed field and returns false. A refused send made no host
    // call, so it leaves no journal entry and no sentBy stamp: a stamp would
    // start another module's quiet window for a packet that never left.
    function refuse(who, id, field, v) {
        S.kernel.warn('packets', who + ' ' + id + ': not sent, ' + field + ' is wrong-typed (' + valueText(v) + ')');
        return false;
    }

    function isInt(x) {
        return S.kernel.is.finite(x) && Math.floor(x) === x;
    }

    // The integer parts of a unique id read as { id1, id2 }, or null when v
    // is not an object with two integer parts. Each part is read once, inside
    // one try, because a bridged read can throw or change between reads.
    // Silent: callers decide what a miss means.
    function uidParts(v) {
        if (v === null || typeof v !== 'object') return null;
        var a, b;
        try {
            a = v.uniqueID1;
            b = v.uniqueID2;
        } catch (e) {
            return null;
        }
        return isInt(a) && isInt(b) ? { id1: a, id2: b } : null;
    }

    // The parts of a unique id read, when it has them. Otherwise warns in
    // category with the site's label and returns null, so the caller sends
    // nothing and tries again after a fresh read.
    function uidOk(category, label, field, v) {
        var p = uidParts(v);
        if (p) return p;
        S.kernel.warn(category, label + ': not sent, ' + field + ' is no unique id object (' + valueText(v) + ')');
        return null;
    }

    // The toKeyString text of a unique id read, or null when it has none or
    // it answers null, undefined or ''. toKeyString is read once. Never
    // catches: callers keep their own try.
    function uidKey(v) {
        if (v === null || typeof v !== 'object') return null;
        var f = S.kernel.hostRead.fn(v, 'toKeyString');
        if (!f) return null;
        var k = f.call(v);
        if (k === null || k === undefined) return null;
        k = String(k);
        return k === '' ? null : k;
    }

    // Whether a fresh id was built once in this script load; the first build
    // is logged so a live run shows that the host's Create path works.
    var freshLogged = false;

    // A unique id built by the host from parts read through uidOk, or null.
    // Only an id whose own parts match is accepted; anything else warns in
    // category and the caller sends nothing.
    function freshUid(category, label, parts) {
        var uid = null;
        var err = null;
        try {
            if (parts && typeof game !== 'undefined' && game) {
                var cls = S.kernel.hostRead.call(game, 'def', ['Communication.VO::dUniqueID'], null);
                uid = S.kernel.hostRead.call(cls, 'Create', [parts.id1, parts.id2], null);
            }
        } catch (e) {
            uid = null;
            err = e;
        }
        var got = uidParts(uid);
        if (!got || !parts || got.id1 !== parts.id1 || got.id2 !== parts.id2) {
            if (err !== null) {
                S.kernel.warn(category, label + ': not sent, could not build a fresh unique id', err);
            } else {
                S.kernel.warn(category, label + ': not sent, could not build a fresh unique id');
            }
            return null;
        }
        if (!freshLogged) {
            freshLogged = true;
            S.kernel.debug('packets', 'fresh unique id built via dUniqueID.Create', got.id1 + '_' + got.id2);
        }
        return uid;
    }

    // An action parameter: absent (sent as 0) or a finite number.
    function paramOk(v) {
        return v === undefined || v === null || S.kernel.is.finite(v);
    }

    // The send member is read once, so the check and the call see the same
    // function and a vanished member never throws past the warning.
    function sendAction(actionId, p1, p2, p3, data) {
        var gi = gameInterface();
        var f = S.kernel.hostRead.fn(gi, 'SendServerAction');
        if (!f) {
            S.kernel.warn('packets', 'sendAction: game.gi.SendServerAction unavailable');
            return false;
        }
        if (!S.kernel.is.finite(actionId)) return refuse('sendAction', actionId, 'action id', actionId);
        if (!paramOk(p1)) return refuse('sendAction', actionId, 'p1', p1);
        if (!paramOk(p2)) return refuse('sendAction', actionId, 'p2', p2);
        if (!paramOk(p3)) return refuse('sendAction', actionId, 'p3', p3);
        var dr = dataRead(data);
        if (!dr.ok) return refuse('sendAction', actionId, 'data', data);
        noteSend({
            kind: S.SendKind.Action, id: actionId, zone: viewedZoneId(),
            args: 'p=' + paramSummary(p1) + ',' + paramSummary(p2) + ',' + paramSummary(p3) +
                ' data=' + dr.summary
        });
        try {
            f.call(gi, actionId, p1 || 0, p2 || 0, p3 || 0, data || null);
            return true;
        } catch (e) {
            S.kernel.error('packets', 'sendAction', actionId, 'threw:', e);
            return false;
        }
    }

    // Issues the host call with the zone it is given. No zone check here, so
    // sendMessage keeps passing the viewed zone through exactly as before.
    function send(who, messageId, zoneId, data, responder) {
        var gi = gameInterface();
        var mc = gi ? gi.mClientMessages : null;
        var f = S.kernel.hostRead.fn(mc, 'SendMessagetoServer');
        if (!f) {
            S.kernel.warn('packets', who + ': mClientMessages.SendMessagetoServer unavailable');
            return false;
        }
        if (!S.kernel.is.finite(messageId)) return refuse(who, messageId, 'message id', messageId);
        var dr = dataRead(data);
        if (!dr.ok) return refuse(who, messageId, 'data', data);
        noteSend({ kind: S.SendKind.Message, id: messageId, zone: zoneId, args: 'data=' + dr.summary });
        try {
            f.call(mc, messageId, zoneId, data || null, responder || null);
            return true;
        } catch (e) {
            S.kernel.error('packets', who, messageId, 'threw:', e);
            return false;
        }
    }

    function sendMessage(messageId, data, responder) {
        var gi = gameInterface();
        return send('sendMessage', messageId, gi ? gi.mCurrentViewedZoneID : undefined, data, responder);
    }

    // Like sendMessage but for an explicit zone, since some messages address a
    // zone other than the viewed one. A non-numeric zone is refused before the
    // host is called.
    function sendTo(messageId, zoneId, data, responder) {
        if (!S.kernel.is.finite(zoneId)) {
            S.kernel.warn('packets', 'sendTo: zone id is not a finite number:', zoneId);
            return false;
        }
        return send('sendTo', messageId, zoneId, data, responder);
    }

    // The host responder for a send, or null when the host has none. Called as
    // a method on game because createResponder reads its own this.
    function hostResponder(category, onResult, onFault) {
        try {
            if (typeof game === 'undefined' || !game || typeof game.createResponder !== 'function') return null;
            return game.createResponder(onResult, onFault) || null;
        } catch (e) {
            S.kernel.warn(category, 'createResponder threw:', e);
            return null;
        }
    }

    // Send state of one caller: whether it has sent at all, and a per-send
    // token. trackedResponder numbers each send, and a result callback records
    // its own number only while that send is still the latest one, so a late
    // answer to an earlier send never verifies a later one.
    function sendState() {
        return { sent: false, seq: 0, ack: 0 };
    }

    // A host responder that records the server's answer in ss. onData, when a
    // function, gets the result arguments of the latest send only. Both
    // callbacks run inside the host's dispatch loop, so nothing may escape
    // them. Null when the host has no responder; the caller then verifies by
    // absence only.
    function trackedResponder(ss, category, label, onData) {
        ss.sent = true;
        ss.seq++;
        var seq = ss.seq;
        var r = hostResponder(category,
            function () {
                try {
                    var current = seq === ss.seq;
                    if (current) ss.ack = seq;
                    S.kernel.debug(category, label + ': server result for send ' + seq +
                        (current ? '' : ' (stale, ignored)'));
                    if (current && typeof onData === 'function') onData(arguments[0], arguments[1]);
                } catch (e) {
                    S.kernel.error(category, label + ': result callback threw:', e);
                }
            },
            function (f) {
                try {
                    S.kernel.warn(category, label + ': server fault for send ' + seq, f);
                } catch (e) {
                    S.kernel.error(category, label + ': fault callback threw:', e);
                }
            }
        );
        if (!r) S.kernel.debug(category, label + ': no host responder, verifying by absence only');
        return r;
    }

    // True when the server answered the latest send.
    function answered(ss) {
        return ss.seq > 0 && ss.ack === ss.seq;
    }

    function responder(spec) {
        // The host expects an object with .onResponse / .onError methods (or a
        // similar shape). Modules pass plain functions; we wrap them here so
        // the on-the-wire shape is consistent and exceptions in user code
        // don't leak into the message-dispatch loop.
        spec = spec || {};
        return {
            onResponse: function (response) {
                if (typeof spec.onResponse !== 'function') return;
                try { spec.onResponse(response); }
                catch (e) { S.kernel.error('packets', 'responder.onResponse threw:', e); }
            },
            onError: function (err) {
                if (typeof spec.onError !== 'function') return;
                try { spec.onError(err); }
                catch (e) { S.kernel.error('packets', 'responder.onError threw:', e); }
            }
        };
    }

    S.core.packets = {
        sendAction:  sendAction,
        sendMessage: sendMessage,
        sendTo:      sendTo,
        uidOk:       uidOk,
        uidParts:    uidParts,
        uidKey:      uidKey,
        freshUid:    freshUid,
        responder:   responder,
        hostResponder:    hostResponder,
        sendState:        sendState,
        trackedResponder: trackedResponder,
        answered:         answered,
        noteSend:         noteSend,   // for core sends that call the host directly
        lastSent:         lastSent,
        journalEntries:   journalEntries,
        reportJournal:    reportJournal,
        JOURNAL_MAX:       JOURNAL_MAX,
        JOURNAL_WINDOW_MS: JOURNAL_WINDOW_MS
    };

}(Steward));
