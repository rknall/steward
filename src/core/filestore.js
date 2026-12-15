/*
 * File store: one JSON state file under the steward folder, read once and
 * written whole.
 *
 * A guard that outlives the session (a send ledger, a set of build holds)
 * needs the same file handling every time: resolve the path, read it once,
 * treat a missing file as empty, retry a read error later instead of failing
 * open, notice a folder that cannot be written, start empty on content that
 * makes no sense, and rewrite the file when the read had to repair it. This
 * file keeps that handling in one place; the owner keeps its own data and
 * says only how to clear, read and write it.
 *
 * S.core.fileStore.create(spec) returns a store. spec:
 *
 *   subdir     folder under the steward folder, e.g. 'state'
 *   file       file name in it, e.g. 'ledger.json'
 *   category   log category of every warning
 *   what       how warnings name the file, e.g. 'send ledger'
 *   noDirText  the warning when the folder cannot be written (once)
 *   waitText   what waits while the file cannot be read, appended to the
 *              read warning
 *   clock      optional ms clock; S.kernel.now when absent
 *   reset()    clears the owner's data
 *   parse(data, now)
 *              fills the owner's data from the parsed JSON; returns null when
 *              the shape is invalid, else { changed: bool }, where changed
 *              means the file should be rewritten (entries dropped or fixed)
 *   emit()     the object to write
 *
 * store:
 *
 *   load()     idempotent. True when the store may be used: read, missing, or
 *              known to be unavailable (persist false). False while the file
 *              cannot be read; the read is retried after UNREAD_RETRY_MS.
 *   write()    writes emit() whole; false when nothing could be written
 *   usable()   load() and persist
 *   persist()  false once a load found no writable folder
 *   loaded()   true once a load has finished; never starts one, so a write
 *              hook can ask without triggering a read
 *   where()    the file's path for log lines
 *
 * Storage: <steward folder>/<subdir>/<file>, written with
 * S.kernel.files.writeText (temp file, then move), as
 * JSON.stringify(emit(), null, 2).
 *
 * Bundle slot: core, after events.js and core/events/ and before ledger.js
 * (name order); the top level only assigns S.core.fileStore; kernel files and
 * the logger are used at call time.
 */

(function (S) {

    // A file that could not be read is tried again after this long, so a
    // passing read error neither blocks its owner for good nor floods the log.
    var UNREAD_RETRY_MS = 10000;

    function create(spec) {
        var loaded       = false;
        var persist      = true;    // false: no writable folder
        var unread       = false;   // the last read failed; retried at retryAt
        var retryAt      = 0;
        var warnedNoDir  = false;
        var warnedUnread = false;

        // Read at call time, so a test that replaces S.kernel.now moves this
        // store too.
        function now() {
            return spec.clock ? spec.clock() : S.kernel.now();
        }

        function warn() {
            var args = [spec.category];
            for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
            S.kernel.warn.apply(null, args);
        }

        function filePath() {
            var d = S.kernel.files.stewardDir(spec.subdir);
            if (!d || !d.dir) return null;
            try {
                return d.dir.resolvePath(spec.file).nativePath;
            } catch (e) {
                warn('cannot resolve the ' + spec.what + ' path:', e);
                return null;
            }
        }

        function write() {
            var path = filePath();
            if (!path) return false;
            var w;
            try {
                w = S.kernel.files.writeText(path, JSON.stringify(spec.emit(), null, 2));
            } catch (e) {
                warn(spec.what + ' not written:', e);
                return false;
            }
            if (!w || !w.ok) {
                warn(spec.what + ' not written: ' + (w ? (w.message || w.error) : 'no result'));
                return false;
            }
            return true;
        }

        function load() {
            if (loaded) return true;
            var t = now();
            if (unread && t < retryAt) return false;

            var path = filePath();
            if (!path) {
                persist = false;
                loaded = true;
                if (!warnedNoDir) {
                    warnedNoDir = true;
                    warn(spec.noDirText);
                }
                return true;
            }

            var r;
            try {
                r = S.kernel.files.readText(path);
            } catch (e) {
                r = { ok: false, error: S.FileError.Unreadable, message: String(e) };
            }
            if (!r.ok && r.error === S.FileError.Missing) {
                spec.reset();
                loaded = true;
                unread = false;
                warnedUnread = false;
                return true;
            }
            if (!r.ok) {
                unread = true;
                retryAt = t + UNREAD_RETRY_MS;
                if (!warnedUnread) {
                    warnedUnread = true;
                    warn(spec.what + ' not read: ' + r.message + '; ' + spec.waitText);
                }
                return false;
            }

            var data = null;
            var parsed = true;
            try {
                data = JSON.parse(r.text);
            } catch (e) {
                parsed = false;
            }
            // Loaded before parse and the rewrite below, so an owner's emit or
            // write hook running from here sees a loaded store and never
            // re-enters load().
            loaded = true;
            unread = false;
            warnedUnread = false;
            spec.reset();
            var res = parsed ? spec.parse(data, t) : null;
            if (!res) {
                // parse may have filled part of the data before it gave up.
                // The next write replaces the file.
                spec.reset();
                warn(spec.what + ' is invalid, starting empty');
                return true;
            }
            if (res.changed) write();
            return true;
        }

        return {
            load:    load,
            write:   write,
            usable:  function () { return load() && persist; },
            persist: function () { return persist; },
            loaded:  function () { return loaded; },
            where:   function () {
                return S.kernel.files.stewardPath(spec.subdir) + '/' + spec.file;
            }
        };
    }

    S.core.fileStore = {
        create:          create,
        UNREAD_RETRY_MS: UNREAD_RETRY_MS
    };

}(Steward));
