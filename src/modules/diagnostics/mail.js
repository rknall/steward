/*
 * Mail probe.
 *
 * Dump of what the mail API decides on: the game's mail window (its class,
 * declared members, Boolean and number values, the answers of its own
 * zero-argument is/has methods, and its class-typed children with their
 * display fields), the members of the application whose name mentions mail,
 * the mail service's operations and last header answer, the channel names,
 * the steward header snapshot, how many mails of each raw type the inbox
 * holds (so a type the API does not know shows up), the host's names for
 * those types when one of the guessed enums exists, the class and declared
 * members of one raw header and the status of the request this dump made.
 * Written as JSON under steward/dumps/ as mail-<zone>-<epoch ms>.json.
 *
 * Read-only except that it asks for the inbox headers once through the core
 * mail refresh. That request is asynchronous, so the answer is in a second
 * dump taken about 10 s later. Never reads or logs mail bodies: only member
 * names, counts and types are recorded. Of member values only Boolean and
 * number ones are read (a String member may hold mail text), and the only
 * methods called are is/has methods that take no argument and return a
 * Boolean.
 *
 * Loads after inspect.js and before minebuffs.js; every helper, reflect.js
 * included, is read at call time.
 */

(function (S) {

    if (!S.modules.diagnostics) S.modules.diagnostics = {};

    // Longest log line when the dump cannot be written to a file.
    var CHUNK_LEN = 1500;

    // One failed read becomes a value in the document, never an abort.
    function guard(fn) {
        return S.modules.diagnostics.inspect.guard(fn);
    }

    // Enumerable member names of a host object, sorted so two dumps diff.
    function names(obj) {
        var out = [];
        if (obj === null || obj === undefined) return out;
        for (var k in obj) out.push(k);
        out.sort();
        return out;
    }

    // The reflection helper (describeType and class names).
    function R() {
        return S.modules.diagnostics.reflect;
    }

    // Declared types that are not a display or game class, so a member of
    // one is not followed as a child.
    var NON_OBJECT_TYPES = ['String', 'Object', 'Array', 'Function', '*', 'void', 'Class',
                            'XML', 'XMLList', 'Date', 'RegExp'];

    // Caps so a very large class cannot blow up the document.
    var MAX_VALUES = 300;
    var MAX_CALLS = 20;
    var MAX_CHILDREN = 40;
    var MAX_APP = 20;

    // Methods that by their name answer a question about the window.
    var CALL_NAME = /^(?:is|Is|has|Has)[A-Z_]/;
    var MAIL_NAME = /mail/i;

    // Guessed host enum names for the mail types; the probe tries each and
    // records which exists. Not a type table: the API keeps its own.
    var TYPE_ENUMS = ['Enums::MAIL_TYPE', 'Enums::MAILTYPE', 'Enums::MAIL_TYPES', 'Enums::MAILTYPES'];

    // A flag or number as itself; anything else only by its JS type, so no
    // text ever lands in the document.
    function scalar(v) {
        if (typeof v === 'boolean' || typeof v === 'number') return v;
        if (v === null) return null;
        return '(' + typeof v + ')';
    }

    function refOf(v) {
        return v === null ? null : '(' + typeof v + ')';
    }

    // What tells whether a display object is shown.
    function displayFields(o) {
        return {
            visible:     guard(function () { return scalar(o.visible); }),
            stage:       guard(function () { return refOf(o.stage); }),
            parent:      guard(function () { return refOf(o.parent); }),
            numChildren: guard(function () { return scalar(o.numChildren); })
        };
    }

    function isScalarType(t) {
        return R().SCALAR_TYPES.indexOf(t) >= 0;
    }

    function isObjectType(t) {
        return typeof t === 'string' && !isScalarType(t) &&
               NON_OBJECT_TYPES.indexOf(t) < 0 && t.indexOf('__AS3__.vec::Vector') !== 0;
    }

    function byName(a, b) {
        if (a.name < b.name) return -1;
        if (a.name > b.name) return 1;
        return 0;
    }

    // Members whose value can be read: accessors that are not write-only and
    // every variable.
    function readable(desc) {
        var out = [];
        var i;
        for (i = 0; i < desc.accessors.length; i++) {
            var a = desc.accessors[i];
            if (a.access !== 'writeonly') out.push({ name: a.name, type: a.type, declaredBy: a.declaredBy });
        }
        for (i = 0; i < desc.variables.length; i++) {
            var v = desc.variables[i];
            out.push({ name: v.name, type: v.type, declaredBy: v.declaredBy });
        }
        out.sort(byName);
        return out;
    }

    // A variable carries no declaring class, so it counts as the object's own.
    function isOwn(m) {
        return m.declaredBy === undefined || m.declaredBy === null || !R().isFramework(m.declaredBy);
    }

    function isParsed(desc) {
        return desc !== null && desc !== undefined && desc.error === undefined;
    }

    // One member by its declared type: a flag or number by value, a String
    // never read, a class-typed one by class name and display fields, any
    // other type by its JS type only.
    function memberRecord(owner, m) {
        var rec = { type: m.type };
        if (isScalarType(m.type)) {
            rec.value = readScalar(owner, m.name);
            return rec;
        }
        if (m.type === 'String') return rec;
        if (!isObjectType(m.type)) {
            rec.jsType = guard(function () { return typeof owner[m.name]; });
            return rec;
        }
        var v;
        try {
            v = owner[m.name];
        } catch (e) {
            rec.error = String(e);
            return rec;
        }
        if (v === null) rec.value = null;
        else if (v === undefined) rec.value = '(undefined)';
        else {
            rec.className = guard(function () { return R().className(v); });
            rec.display = displayFields(v);
        }
        return rec;
    }

    function readScalar(obj, name) {
        return guard(function () { return scalar(obj[name]); });
    }

    // Flags and numbers of every readable member, own and framework.
    function values(obj, desc) {
        var out = {};
        var list = readable(desc);
        var n = 0;
        for (var i = 0; i < list.length; i++) {
            if (!isScalarType(list[i].type)) continue;
            if (n >= MAX_VALUES) { out.truncated = true; break; }
            out[list[i].name] = readScalar(obj, list[i].name);
            n++;
        }
        return out;
    }

    function callBool(obj, name) {
        return guard(function () { return scalar(obj[name]()); });
    }

    // The window's own is/has questions. Only Boolean methods without a
    // required argument, so a call needs no input it could misuse.
    function calls(obj, desc) {
        var out = {};
        var n = 0;
        for (var i = 0; i < desc.methods.length; i++) {
            var m = desc.methods[i];
            if (!isOwn(m) || m.required !== 0 || m.returnType !== 'Boolean' || !CALL_NAME.test(m.name)) continue;
            if (n >= MAX_CALLS) { out.truncated = true; break; }
            out[m.name] = callBool(obj, m.name);
            n++;
        }
        return out;
    }

    // Own class-typed members, one level deep.
    function children(obj, desc) {
        var out = {};
        var list = readable(desc);
        var n = 0;
        for (var i = 0; i < list.length; i++) {
            var m = list[i];
            if (!isOwn(m) || !isObjectType(m.type)) continue;
            if (n >= MAX_CHILDREN) { out.truncated = true; break; }
            out[m.name] = memberRecord(obj, m);
            n++;
        }
        return out;
    }

    function windowRecord() {
        var w = globalFlash.gui.mMailWindow;
        var present = w !== null && w !== undefined;
        var out = {
            open:    S.core.mail.windowOpen(),
            present: present,
            members: names(w),
            types:   !present ? null : {
                visible: typeof w.visible,
                stage:   w.stage === null ? 'null' : typeof w.stage,
                IsOpen:  typeof w.IsOpen,
                isOpen:  typeof w.isOpen
            }
        };
        if (!present) return out;
        // A for-in over a sealed AS3 instance lists nothing, so the declared
        // members come from describeType, asked once and reused.
        out.className = guard(function () { return R().className(w); });
        out.display = guard(function () { return displayFields(w); });
        var desc = guard(function () { return R().describe(w); });
        out.reflect = guard(function () { return R().summary(desc); });
        var ok = isParsed(desc);
        out.values = ok ? guard(function () { return values(w, desc); }) : null;
        out.calls = ok ? guard(function () { return calls(w, desc); }) : null;
        out.children = ok ? guard(function () { return children(w, desc); }) : null;
        return out;
    }

    // Members of the application whose name mentions mail, where the game
    // may keep the window or its state.
    function appRecord() {
        if (typeof swmmo === 'undefined' || !swmmo) return { present: false };
        var app = swmmo.application;
        if (app === null || app === undefined) return { present: false };
        var out = { present: true, className: guard(function () { return R().className(app); }) };
        var desc = R().describe(app);
        if (!isParsed(desc)) {
            out.reflect = desc;
            return out;
        }
        var list = readable(desc);
        for (var c = 0; c < desc.constants.length; c++) {
            list.push({ name: desc.constants[c].name, type: desc.constants[c].type });
        }
        list.sort(byName);
        var members = {};
        var n = 0;
        for (var i = 0; i < list.length; i++) {
            if (!MAIL_NAME.test(list[i].name)) continue;
            if (n >= MAX_APP) { out.truncated = true; break; }
            members[list[i].name] = memberRecord(app, list[i]);
            n++;
        }
        out.members = members;
        return out;
    }

    function serviceRecord() {
        var p = S.core.mail.passive();
        var items = p.collection ? S.kernel.hostRead.list(p.collection) : null;
        return {
            operations:    names(p.operations),
            hasLastResult: p.lastResult !== null,
            hasCollection: p.collection !== null,
            length:        items ? items.length : null
        };
    }

    function snapshotRecord() {
        var h = S.core.mail.headers();
        return {
            state: h.state,
            count: h.value ? h.value.length : null,
            lost:  h.lost,
            why:   h.why,
            stamp: S.core.mail.stamp()
        };
    }

    // Count per raw type, with the kind the API gives it, so a type it does
    // not know reads as Unknown.
    function typesRecord() {
        var h = S.core.mail.headers();
        if (!h.value) return { state: h.state, why: h.why, types: null };
        var out = {};
        for (var i = 0; i < h.value.length; i++) {
            var type = h.value[i].type;
            var key = String(type);
            if (!out[key]) out[key] = { type: type, kind: S.core.mail.kindOf(type), count: 0 };
            out[key].count++;
        }
        return out;
    }

    // The API keeps raw headers private, so the first one comes from the
    // core's passive view of the collection. Class and member names only,
    // never values.
    function firstRawRecord() {
        var c = S.core.mail.passive().collection;
        if (c === null) return null;
        var items = S.kernel.hostRead.list(c);
        if (!items || items.length === 0) return null;
        var raw = items[0];
        var out = {
            className:  guard(function () { return R().className(raw); }),
            enumerable: names(raw),
            members:    null,
            framework:  null
        };
        var sum = guard(function () { return R().summary(R().describe(raw)); });
        if (sum === null || sum === undefined) return out;
        if (sum.error !== undefined) {
            out.reflect = sum;
            return out;
        }
        var members = [];
        var i;
        for (i = 0; i < sum.own.accessors.length; i++) {
            var a = sum.own.accessors[i];
            if (a.access !== 'writeonly') members.push({ name: a.name, type: a.type });
        }
        for (i = 0; i < sum.own.variables.length; i++) {
            members.push({ name: sum.own.variables[i].name, type: sum.own.variables[i].type });
        }
        members.sort(byName);
        out.members = members;
        out.framework = sum.framework.count;
        return out;
    }

    // The host's names for the raw types this inbox holds, from whichever
    // guessed enum exists. Enum labels only, never mail content.
    function hostTypesRecord() {
        if (typeof swmmo === 'undefined' || !swmmo || typeof swmmo.getDefinitionByName !== 'function') {
            return { present: false };
        }
        var seen = typesRecord();
        // Without headers typesRecord answers { state, why, types: null }
        // instead of a map keyed by type.
        if (!seen || seen.types === null) return null;
        var keys = [];
        for (var k in seen) keys.push(k);
        if (keys.length === 0) return null;
        keys.sort();
        var out = {};
        for (var i = 0; i < TYPE_ENUMS.length; i++) {
            out[TYPE_ENUMS[i]] = enumNames(TYPE_ENUMS[i], keys, seen);
        }
        return out;
    }

    function enumNames(enumName, keys, seen) {
        var got = guard(function () { return { en: swmmo.getDefinitionByName(enumName) }; });
        if (got.error !== undefined) return { found: false, error: got.error };
        var en = got.en;
        if (en === null || en === undefined) return { found: false };
        if (typeof en.toString !== 'function') return { found: true, names: null };
        var out = {};
        for (var i = 0; i < keys.length; i++) out[keys[i]] = enumLabel(en, seen[keys[i]].type);
        return { found: true, names: out };
    }

    function enumLabel(en, type) {
        return guard(function () { return String(en.toString(type)); });
    }

    function mailUtilsRecord() {
        return { available: S.core.mail.collectCheckAvailable() };
    }

    // The whole document. The refresh runs last so every other part shows
    // the state from before this dump's own request.
    function record() {
        var doc = {
            zoneId:    guard(function () { return S.core.zone.id(); }),
            window:    guard(windowRecord),
            app:       guard(appRecord),
            service:   guard(serviceRecord),
            channels:  guard(function () { return names(game.gi.channels); }),
            snapshot:  guard(snapshotRecord),
            types:     guard(typesRecord),
            hostTypes: guard(hostTypesRecord),
            firstRaw:  guard(firstRawRecord),
            mailUtils: guard(mailUtilsRecord)
        };
        doc.refresh = guard(function () { return S.core.mail.refresh({ force: true }); });
        return doc;
    }

    // Logs the document one part at a time, for a dump that has no file to
    // go to.
    function logChunks(cat, doc) {
        for (var key in doc) {
            var text;
            try { text = JSON.stringify(doc[key]); }
            catch (e) { text = '[unprintable]'; }
            if (text === undefined) text = 'undefined';
            var n = Math.max(1, Math.ceil(text.length / CHUNK_LEN));
            for (var c = 0; c < n; c++) {
                S.kernel.log(cat, key + ' ' + (c + 1) + '/' + n + ': ' +
                                  text.substr(c * CHUNK_LEN, CHUNK_LEN));
            }
        }
    }

    function dump() {
        var cat = 'diag:mail';
        S.kernel.log(cat, '--- mail ---');
        var doc = record();
        var text = null;
        try { text = JSON.stringify(doc, null, 2); }
        catch (e) { text = null; }

        var army = S.modules.diagnostics.army;
        var w = (text !== null)
            ? army.writeDump(army.dumpFileName('mail', doc.zoneId), text) : null;
        var tail = ' Headers were requested; dump again after about 10 s to see the answer.';
        if (w && w.ok) {
            S.kernel.log(cat, 'mail written to ' + w.path);
            S.kernel.ui.notify('Mail dumped to ' + w.path + '.' + tail);
        } else {
            S.kernel.warn(cat, w && w.path ? 'write failed: ' + w.message
                                           : 'no writable dumps folder, logging the document');
            logChunks(cat, doc);
            S.kernel.ui.notify('Mail dumped to log (category ' + cat + ').' + tail);
        }
        S.kernel.log(cat, '--- end mail ---');
    }

    S.modules.diagnostics.mail = { dump: dump, record: record };

}(Steward));
