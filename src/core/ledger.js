/*
 * Send ledger: one persisted guard per paid or one-shot send.
 *
 * A send the client accepts may not be visible until the server answers,
 * which can take minutes under load. A plan that re-derives its work from
 * the game would send it again every tick, after a script reload or after a
 * client restart. The ledger writes an entry for the send's key to disk
 * BEFORE the host call and keeps that key blocked until a positive reading
 * settles it. Any core or module can own entries; each owner registers once
 * and gets its own breaker, so one owner that keeps missing pauses only
 * itself.
 *
 * Keys are '<kind>|<zone>|<target>', built with key(); targetOf() reads the
 * target back. States:
 *
 *   (none)  --attempt send-->        sent     written before the host call
 *   sent    --check true-->          (gone)   observed; the breaker verifies
 *   sent    --window over-->         unseen   persisted; one breaker miss
 *   sent    --send false or threw--> unseen   it may have gone out; no miss
 *   sent    --NOT_SENT-->            (gone)   nothing went out, key free
 *   unseen  --reread, check true-->  (gone)   observed late; breaker verifies
 *   unseen  --reread, age >= resolveAfterMs and a failure proof-->
 *                                    (gone)   failed; the key is free for
 *                                             one new send
 *   unseen  --reread, age >= expireMs, no proof-->
 *                                    stale    warned once, stays blocked
 *   stale   --resolve(key, by)-->    (gone)   logged with who resolved it
 *   any     --seen(key, what)-->     (gone)   observed by the owner; breaker
 *                                             verifies
 *   holdMs entry, not in flight, age >= holdMs:
 *           --blocked or reread-->   (gone)   expired; the key is free for
 *                                             one new send
 *
 * FAILED needs a positive proof: the def's failedProof(base) returns a
 * non-empty string only when readable state shows the effect did not
 * happen. A failed or empty read never frees a key, because a send that
 * landed unseen and a second one would be paid twice. Observed and failed
 * are terminal and leave no entry. The miss is counted when the window runs
 * out (unseen), so the breaker reacts within one window; failed and stale
 * do not count again.
 *
 * An entry with holdMs (an intent option) is a time hold instead: it never
 * goes stale and no proof frees it; it blocks its key until it is seen or
 * observed, or until holdMs has passed since the send. That suits an owner
 * whose sends cannot be proven failed but are safe to repeat after a while.
 *
 * In memory the ledger also marks the keys whose attempt runs in this
 * session; reread() leaves those to their attempt. A 'sent' entry read back
 * from the file has no attempt any more and is treated as unseen.
 *
 * adopt(items) imports entries an owner kept elsewhere before (one write; a
 * key already present keeps the later expiry). Owners may pass texts at
 * register: holdText names an entry in the expiry and seen lines, ownLines
 * moves the ledger's own outcome lines to debug for an owner that logs its
 * own, and onWrite is called after each written change to that owner's
 * entries, for an owner that keeps a copy of them elsewhere.
 *
 * Without a writable folder, or while the file cannot be read, nothing that
 * goes through attempt() is sent and blocked() reports 'unread': an
 * unguarded send is what this file exists to prevent.
 *
 * Storage: <steward folder>/state/ledger.json through S.core.fileStore,
 * which reads it once and writes it whole. File format: JSON.stringify of
 * { version, entries }, indented, where entries maps a key to { owner,
 * label, name, state, sentAt, base, resolveAfterMs, expireMs, holdMs? };
 * the ms values are wall clock from S.kernel.now, because entries outlive
 * the session.
 *
 * Bundle slot: core, after events.js, core/events/ and filestore.js and
 * before locale.js (name order); the top level only assigns S.core.ledger;
 * the file store, files, breaker, actions and text are used at call time.
 */

(function (S) {

    var SUBDIR       = 'state';
    var FILE_NAME    = 'ledger.json';
    var FILE_VERSION = 1;

    // An unseen send is not judged failed before this much time, even with a
    // proof: a late server answer can still turn a proof stale.
    var RESOLVE_MIN_MS = 60000;

    // An unseen send with no proof either way blocks its key and is reported
    // stale after this long, so a user can see it and resolve it.
    var EXPIRE_MS = 21600000;

    // Persisted states; observed and failed leave no entry.
    var STATES = { sent: true, unseen: true, stale: true };

    var CATEGORY = 'ledger';

    // The scope of keys that named no player, and the prefix of those that do.
    var HOME_SCOPE = 'home';

    var HOLD_TEXT = 'send ledger entry';

    var entries   = {};      // key -> entry, see the header
    var flight    = {};      // key -> token of the attempt running in this session
    var owners    = {};      // owner -> { category, breaker, holdText, ownLines, onWrite }
    var dirty     = {};      // owner -> true: its entries changed since the last write
    var rewrite   = false;   // the read repaired entries; the file is written after it
    var fileStore = null;    // created on first use, see store()

    var api = {};

    // The kernel clock, so one test clock moves every guard. Tests may also
    // replace it through S.core.ledger.clock.
    api.clock = function () { return S.kernel.now(); };

    function has(obj, key) { return S.kernel.is.has(obj, key); }

    function positive(v) {
        return typeof v === 'number' && v > 0;
    }

    function key(kind, zone, target) {
        var parts = [kind, zone, target];
        var out = [];
        for (var i = 0; i < parts.length; i++) {
            if (parts[i] === null || parts[i] === undefined) return null;
            var s = String(parts[i]);
            if (s === '' || s.indexOf('|') !== -1) return null;
            out.push(s);
        }
        return out.join('|');
    }

    // The scope of the keys of home player pid: 'home:<pid>', so one steward
    // folder shared by several players never lets one's entry guard another's
    // grid. Null while no player id is known; key() then builds no key.
    function playerScope(pid) {
        return typeof pid === 'string' && pid !== '' ? HOME_SCOPE + ':' + pid : null;
    }

    // The scope part of a key built with key(); null for anything else.
    function scopeOf(k) {
        if (typeof k !== 'string') return null;
        var parts = k.split('|');
        return parts.length === 3 ? parts[1] : null;
    }

    // The player id of a key built with playerScope(); null for an unscoped
    // or foreign key.
    function playerOf(k) {
        var s = scopeOf(k);
        var pre = HOME_SCOPE + ':';
        return (s !== null && s.indexOf(pre) === 0) ? s.substring(pre.length) : null;
    }

    // The target part of a key built with key(); null for anything else.
    function targetOf(k) {
        if (typeof k !== 'string') return null;
        var parts = k.split('|');
        return parts.length === 3 && parts[2] !== '' ? parts[2] : null;
    }

    function categoryOf(owner) {
        return has(owners, owner) ? owners[owner].category : CATEGORY;
    }

    function holdTextOf(owner) {
        return has(owners, owner) ? owners[owner].holdText : HOLD_TEXT;
    }

    // The ledger's own outcome lines; at debug for an owner that logs its own.
    function say(owner, level, msg) {
        var lv = has(owners, owner) && owners[owner].ownLines ? 'debug' : level;
        S.kernel[lv](categoryOf(owner), msg);
    }

    function touch(owner) {
        dirty[owner] = true;
    }

    function live(k, e, now) {
        return !positive(e.holdMs) || has(flight, k) || now - e.sentAt < e.holdMs;
    }

    function reset() {
        entries = {};
    }

    // Fills entries from the parsed file. Repaired or dropped entries make
    // the file be rewritten once the read is over.
    function parse(data, now) {
        if (!S.kernel.is.plainObject(data) || data.version !== FILE_VERSION || !S.kernel.is.plainObject(data.entries)) {
            return null;
        }
        var count = 0;
        var k, e1;
        for (k in data.entries) {
            if (!has(data.entries, k)) continue;
            e1 = data.entries[k];
            if (!S.kernel.is.plainObject(e1) || typeof e1.state !== 'string' || !has(STATES, e1.state) ||
                typeof e1.sentAt !== 'number') {
                if (S.kernel.is.plainObject(e1) && typeof e1.owner === 'string') touch(e1.owner);
                rewrite = true;
                continue;
            }
            var owner = String(e1.owner);
            var name = S.kernel.is.str(e1.name);
            var sentAt = e1.sentAt;
            // The clock moved back since the file was written: an entry never
            // counts as older than it can be.
            if (sentAt > now) {
                sentAt = now;
                touch(owner);
                rewrite = true;
            }
            var holdMs = positive(e1.holdMs) ? e1.holdMs : 0;
            if (holdMs && now - sentAt >= holdMs) {
                S.kernel.log(categoryOf(owner), holdTextOf(owner) + ' ' + k + ' (' + name + ') expired');
                touch(owner);
                rewrite = true;
                continue;
            }
            entries[k] = {
                owner:          owner,
                label:          typeof e1.label === 'string' ? e1.label : k,
                name:           name,
                state:          e1.state,
                sentAt:         sentAt,
                base:           e1.base,
                resolveAfterMs: positive(e1.resolveAfterMs) ? e1.resolveAfterMs : RESOLVE_MIN_MS,
                expireMs:       positive(e1.expireMs) ? e1.expireMs : EXPIRE_MS
            };
            if (holdMs) entries[k].holdMs = holdMs;
            count++;
        }
        if (count > 0) {
            S.kernel.log(CATEGORY, 'read back ' + S.kernel.text.plural(count, 'send ledger entry', 'send ledger entries') +
                ' from ' + store().where());
        }
        // The store does not rewrite: the ledger writes itself after the read,
        // so the owners' write hooks run only after a write that worked.
        return { changed: false };
    }

    // A time hold that ran out on disk is left out, unless its attempt still
    // runs; the memory copy goes at the next blocked() or reread().
    function emit() {
        var out = {};
        var now = api.clock();
        for (var k in entries) {
            if (!has(entries, k)) continue;
            if (live(k, entries[k], now)) out[k] = entries[k];
        }
        return { version: FILE_VERSION, entries: out };
    }

    // Created on first use so the top level stays free of side effects.
    function store() {
        if (!fileStore) {
            fileStore = S.core.fileStore.create({
                subdir:    SUBDIR,
                file:      FILE_NAME,
                category:  CATEGORY,
                what:      'send ledger',
                noDirText: 'no writable steward/state folder: sends that need the send ledger are not made',
                waitText:  'guarded sends wait',
                clock:     function () { return api.clock(); },
                reset:     reset,
                parse:     parse,
                emit:      emit
            });
        }
        return fileStore;
    }

    // Each owner whose entries changed hears of it once per write that
    // worked. A failed write keeps them marked for the next one.
    function callHooks() {
        var list = [];
        var o;
        for (o in dirty) {
            if (has(dirty, o)) list.push(o);
        }
        dirty = {};
        for (var i = 0; i < list.length; i++) {
            o = list[i];
            if (!has(owners, o) || typeof owners[o].onWrite !== 'function') continue;
            try {
                owners[o].onWrite();
            } catch (e) {
                S.kernel.warn(CATEGORY, o + ' write hook failed:', e);
            }
        }
    }

    // Writes every entry. False when nothing could be written.
    function write() {
        if (!store().write()) return false;
        callHooks();
        return true;
    }

    // Idempotent. True when the ledger may be used: read, missing, or known
    // to be unavailable (no writable folder). False while the file could not
    // be read; the read is retried after S.core.fileStore.UNREAD_RETRY_MS.
    function load() {
        var st = store();
        if (st.loaded()) return true;
        rewrite = false;
        if (!st.load()) return false;
        if (rewrite) {
            rewrite = false;
            write();
        }
        return true;
    }

    function usable() {
        return load() && store().persist();
    }

    // Removes the entry in memory and on disk. A failed write keeps the old
    // file, which only blocks the key again after a reload.
    function drop(k) {
        if (!has(entries, k)) return false;
        touch(entries[k].owner);
        delete entries[k];
        write();
        return true;
    }

    function setState(k, state) {
        if (!has(entries, k)) return false;
        entries[k].state = state;
        touch(entries[k].owner);
        write();
        return true;
    }

    function ageOf(e) {
        var a = api.clock() - e.sentAt;
        return a > 0 ? a : 0;
    }

    // Drops a time hold whose holdMs has passed, unless its attempt still
    // runs. True when it dropped one.
    function expired(k) {
        if (!has(entries, k)) return false;
        var e = entries[k];
        if (live(k, e, api.clock())) return false;
        S.kernel.log(categoryOf(e.owner), holdTextOf(e.owner) + ' ' + k + ' (' + e.name + ') expired after ' +
            S.kernel.text.minText(e.holdMs) + '; one new send may go out once the grid reads ready');
        drop(k);
        return true;
    }

    // null when key may be sent; else why not. An unread ledger blocks every
    // key, since null there would fail open.
    function blocked(k) {
        if (!load()) return 'unread';
        expired(k);
        if (!has(entries, k)) return null;
        return entries[k].state;
    }

    // opts: { category, breaker: { label, missText, pausedText, resumeText },
    // holdText, ownLines, onWrite }. A second call for the same owner keeps
    // the first.
    function register(owner, opts) {
        if (typeof owner !== 'string' || !owner) {
            S.kernel.error(CATEGORY, 'register: owner must be a non-empty string');
            return false;
        }
        if (has(owners, owner)) return true;
        var o = opts || {};
        var b = o.breaker || {};
        var category = S.kernel.is.str(o.category) || CATEGORY;
        owners[owner] = {
            category: category,
            holdText: S.kernel.is.str(o.holdText) || HOLD_TEXT,
            ownLines: o.ownLines === true,
            onWrite:  typeof o.onWrite === 'function' ? o.onWrite : null,
            breaker:  S.core.breaker.create({
                category:   category,
                label:      b.label || owner + ' breaker',
                missText:   b.missText || 'sends in a row were not seen',
                pausedText: b.pausedText || owner + ' sends are paused',
                resumeText: b.resumeText || owner + ' sends resume',
                clock:      function () { return api.clock(); }
            })
        };
        return true;
    }

    function breakerOf(owner) {
        return has(owners, owner) ? owners[owner].breaker : null;
    }

    // Whether the owner's breaker lets one more send out now. Spends the
    // probe while it is open, so callers ask only right before queuing.
    function admit(owner) {
        var b = breakerOf(owner);
        return b ? b.admit(1) > 0 : false;
    }

    // A copy of base the file can hold, so memory and disk agree on what a
    // later reread() checks against. Undefined when it cannot be stored.
    function storable(intent, base) {
        try {
            var b = typeof intent.persistBase === 'function' ? intent.persistBase(base) : base;
            if (b === undefined) return { ok: true, value: undefined };
            return { ok: true, value: JSON.parse(JSON.stringify(b)) };
        } catch (e) {
            return { ok: false, error: e };
        }
    }

    // intent: { key, owner, name, resolveAfterMs?, expireMs?, holdMs?,
    // verifyText?, persistBase? }. Wraps def's precheck, send and the
    // attempt's onDone with the ledger and runs it through
    // S.core.actions.attempt.
    function attempt(def, intent, onDone) {
        var it = intent || {};
        var k = it.key;
        if (typeof k !== 'string' || !k) {
            S.kernel.error(CATEGORY, ((def && def.label) || 'action') + ': no send ledger key, nothing sent');
            return false;
        }
        if (!def || typeof def !== 'object' || typeof def.send !== 'function') {
            S.kernel.error(CATEGORY, k + ': attempt needs a def with send');
            return false;
        }
        var owner = it.owner;
        if (!has(owners, owner)) {
            S.kernel.error(CATEGORY, 'send ledger owner ' + owner + ' not registered');
            return false;
        }
        var category = owners[owner].category;
        var brk = owners[owner].breaker;
        var label = S.kernel.is.str(def.label) || k;
        var name = typeof it.name === 'string' ? it.name : label;
        var verifyText = typeof it.verifyText === 'string' ? it.verifyText : name;
        var resolveAfterMs = positive(it.resolveAfterMs) ? it.resolveAfterMs :
            Math.max(3 * (positive(def.timeoutMs) ? def.timeoutMs : 0), RESOLVE_MIN_MS);
        var expireMs = positive(it.expireMs) ? it.expireMs : EXPIRE_MS;
        var holdMs = positive(it.holdMs) ? it.holdMs : 0;

        // One token per attempt: a retry of an idempotent def finds its own
        // entry and must not refuse itself as pending.
        var token = {};
        var origPre = def.precheck;
        var origSend = def.send;

        def.category = category;
        if (def.idempotent !== true) def.retries = 0;

        function own() {
            return has(flight, k) && flight[k] === token;
        }

        def.precheck = function () {
            if (!usable()) return 'send ledger unavailable';
            var st = blocked(k);
            if (st !== null && !own()) return 'pending: ' + st;
            return typeof origPre === 'function' ? origPre.apply(def, arguments) : null;
        };

        // The entry goes to the file before the host call, so a reload right
        // after the send still finds it.
        def.send = function (base) {
            if (!usable()) {
                S.kernel.debug(category, label + ': send ledger unavailable, nothing sent');
                return S.core.actions.NOT_SENT;
            }
            var mine = own();
            var st = blocked(k);
            if (st !== null && !mine) {
                S.kernel.debug(category, label + ': ' + k + ' is ' + st + ', nothing sent');
                return S.core.actions.NOT_SENT;
            }
            var b = storable(it, base);
            if (!b.ok) {
                S.kernel.warn(category, label + ': base for ' + k + ' cannot be stored, nothing sent:', b.error);
                return S.core.actions.NOT_SENT;
            }
            var prev = has(entries, k) ? entries[k] : null;
            entries[k] = {
                owner:          owner,
                label:          label,
                name:           name,
                state:          'sent',
                sentAt:         api.clock(),
                base:           b.value,
                resolveAfterMs: resolveAfterMs,
                expireMs:       expireMs
            };
            if (holdMs) entries[k].holdMs = holdMs;
            touch(owner);
            if (!write()) {
                if (prev) entries[k] = prev;
                else delete entries[k];
                S.kernel.warn(category, 'could not write the send ledger for ' + k + ', nothing sent');
                return S.core.actions.NOT_SENT;
            }
            flight[k] = token;
            var res = origSend.call(def, base);
            if (res === S.core.actions.NOT_SENT) {
                if (mine && prev) {
                    // A retry that made no call: the earlier send of this
                    // attempt did go out, so its entry stays.
                    entries[k] = prev;
                    touch(owner);
                    write();
                } else {
                    drop(k);
                    delete flight[k];
                }
            } else if (res === true) {
                say(owner, 'log', label + ': sent');
            }
            return res;
        };

        function done(r) {
            if (own()) delete flight[k];
            var R = S.ActionResult;
            if (r.status === R.Verified && r.sends > 0) {
                drop(k);
                brk.verify(verifyText);
                say(owner, 'log', label + ': observed');
            } else if (r.status === R.Verified) {
                // Satisfied before any send: the effect is already there.
                if (!has(flight, k)) drop(k);
                S.kernel.debug(category, label + ' already done');
            } else if (r.status === R.Failed && r.unseen) {
                setState(k, 'unseen');
                brk.miss();
                say(owner, 'warn', label + ': unseen, ' + k + ' stays blocked');
            } else if (r.status === R.Failed && has(entries, k)) {
                // The send itself failed; it may still have gone out, so the
                // key stays blocked, but only an unseen send counts a miss.
                setState(k, 'unseen');
                say(owner, 'warn', label + ' failed: ' + r.reason + '; ' + k + ' stays blocked');
            }
            if (typeof onDone === 'function') {
                try {
                    onDone(r);
                } catch (e) {
                    S.kernel.error(category, label + ': onDone threw:', e);
                }
            }
        }

        return S.core.actions.attempt(def, done);
    }

    // Settles one entry at plan time from def's readers. Returns the state
    // after this check: null when there is no entry (or it was removed now),
    // 'unread', or the entry's state. A time hold is only ever observed or
    // expired here, never failed or stale.
    function reread(k, def) {
        if (!load()) return 'unread';
        if (expired(k)) return null;
        if (!has(entries, k)) return null;
        var e = entries[k];
        if (has(flight, k) || e.state === 'stale') return e.state;
        var d = def || {};

        if (e.state === 'sent') setState(k, 'unseen');

        if (typeof d.observable === 'function') {
            var obs = true;
            try {
                obs = d.observable();
            } catch (ex) {
                obs = true;
            }
            if (obs === false) return e.state;
        }

        var age = ageOf(e);
        var seenNow = false;
        try {
            seenNow = typeof d.check === 'function' && d.check(e.base) === true;
        } catch (ex2) {
            seenNow = false;
        }
        if (seenNow) {
            drop(k);
            var b = breakerOf(e.owner);
            if (b) b.verify(e.name);
            say(e.owner, 'log', e.label + ': observed after ' + S.kernel.text.minText(age));
            return null;
        }

        if (positive(e.holdMs)) return e.state;

        if (age >= e.resolveAfterMs && typeof d.failedProof === 'function') {
            var proof = '';
            try {
                proof = d.failedProof(e.base);
            } catch (ex3) {
                proof = '';
            }
            if (typeof proof === 'string' && proof) {
                drop(k);
                say(e.owner, 'warn', e.label + ': failed after ' + S.kernel.text.minText(age) +
                    ': ' + proof + '; ' + k + ' is free');
                return null;
            }
        }

        if (age >= e.expireMs) {
            setState(k, 'stale');
            S.kernel.warn(categoryOf(e.owner), e.label + ': stale after ' + S.kernel.text.minText(age) +
                ', blocking ' + k + ' until resolved');
        }
        return e.state;
    }

    // The owner saw the effect of k's send itself: the entry goes (even in
    // flight or past its holdMs; the attempt keeps its own flight mark) and
    // the owner's breaker closes. False when there was no entry.
    function seen(k, what) {
        if (!load() || !has(entries, k)) return false;
        var owner = entries[k].owner;
        drop(k);
        var b = breakerOf(owner);
        if (b) b.verify(what);
        S.kernel.log(categoryOf(owner), what + ' seen, ' + holdTextOf(owner) + ' cleared');
        return true;
    }

    // Imports entries an owner kept elsewhere, as unseen. items: [{ key,
    // owner, name, label, sentAt, holdMs }]. A key already present keeps the
    // later expiry, so an import never shortens a hold. One write for the
    // lot; when it fails memory goes back as it was and the answer is false.
    // False also when the ledger is not usable.
    function adopt(items) {
        if (!usable()) return false;
        var list = S.kernel.is.array(items) ? items : [];
        var now = api.clock();
        var added = [];
        var extended = [];
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!S.kernel.is.plainObject(it) || typeof it.key !== 'string' || !it.key ||
                typeof it.owner !== 'string' || !it.owner || typeof it.sentAt !== 'number') {
                continue;
            }
            var sentAt = it.sentAt > now ? now : it.sentAt;
            var holdMs = positive(it.holdMs) ? it.holdMs : 0;
            if (has(entries, it.key)) {
                var e = entries[it.key];
                if (holdMs && positive(e.holdMs) && sentAt + holdMs > e.sentAt + e.holdMs) {
                    extended.push({ key: it.key, sentAt: e.sentAt, holdMs: e.holdMs });
                    e.sentAt = sentAt;
                    e.holdMs = holdMs;
                    touch(e.owner);
                }
                continue;
            }
            // A hold that ran out already guards nothing.
            if (holdMs && now - sentAt >= holdMs) continue;
            var name = S.kernel.is.str(it.name);
            entries[it.key] = {
                owner:          it.owner,
                label:          typeof it.label === 'string' ? it.label : it.key,
                name:           name,
                state:          'unseen',
                sentAt:         sentAt,
                base:           undefined,
                resolveAfterMs: RESOLVE_MIN_MS,
                expireMs:       EXPIRE_MS
            };
            if (holdMs) entries[it.key].holdMs = holdMs;
            touch(it.owner);
            added.push(it.key);
        }
        if (added.length === 0 && extended.length === 0) return true;
        if (write()) return true;
        var j;
        for (j = 0; j < added.length; j++) delete entries[added[j]];
        for (j = 0; j < extended.length; j++) {
            entries[extended[j].key].sentAt = extended[j].sentAt;
            entries[extended[j].key].holdMs = extended[j].holdMs;
        }
        return false;
    }

    // Removes an entry that no attempt of this session runs for; by names
    // who resolved it in the log line.
    function resolve(k, by) {
        load();
        if (!has(entries, k) || has(flight, k)) return false;
        drop(k);
        S.kernel.log(CATEGORY, k + ' resolved by ' + (by || 'unknown'));
        return true;
    }

    // Copies of the entries for owner (every owner when omitted), sorted by
    // key; base stays out. Read only apart from the first load, so a write
    // hook may call it: it never expires, drops or writes.
    function snapshot(owner) {
        load();
        var keys = [];
        var k;
        for (k in entries) {
            if (!has(entries, k)) continue;
            if (owner !== undefined && entries[k].owner !== owner) continue;
            keys.push(k);
        }
        keys.sort();
        var out = [];
        for (var i = 0; i < keys.length; i++) {
            var e = entries[keys[i]];
            out.push({
                key: keys[i], owner: e.owner, label: e.label, name: e.name,
                state: e.state, sentAt: e.sentAt, ageMs: ageOf(e),
                holdMs: positive(e.holdMs) ? e.holdMs : null
            });
        }
        return out;
    }

    api.SUBDIR       = SUBDIR;
    api.FILE_NAME    = FILE_NAME;
    api.FILE_VERSION = FILE_VERSION;
    api.key          = key;
    api.targetOf     = targetOf;
    api.UNSCOPED     = HOME_SCOPE;
    api.playerScope  = playerScope;
    api.scopeOf      = scopeOf;
    api.playerOf     = playerOf;
    api.register     = register;
    api.load         = load;
    api.usable       = usable;
    api.blocked      = blocked;
    api.admit        = admit;
    api.attempt      = attempt;
    api.reread       = reread;
    api.seen         = seen;
    api.adopt        = adopt;
    api.resolve      = resolve;
    api.snapshot     = snapshot;
    api.breaker      = breakerOf;

    S.core.ledger = api;

}(Steward));
