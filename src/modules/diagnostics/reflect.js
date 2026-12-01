/*
 * Reflection helper for the diagnostics probes.
 *
 * Reads a host object's class name and declared members through the AIR
 * runtime's flash.utils (getQualifiedClassName, describeType). A for-in over
 * a sealed AS3 instance lists nothing, so this is the only way to see what a
 * game object declares. describeType answers as XML; it is parsed here from
 * its text with regular expressions, which works the same in the host and in
 * Node (no DOMParser in the host).
 *
 * Read-only: nothing here calls a method of the described object or reads a
 * member value. Every host access sits in a try and a failure becomes null or
 * an { error } value, never a throw.
 *
 * Loads after production.js and before storehouse.js (files load by name);
 * the probes that use it read it at call time.
 */

(function (S) {

    if (!S.modules.diagnostics) S.modules.diagnostics = {};

    // Declared types whose values are safe to read (plain numbers and flags).
    var SCALAR_TYPES = ['Boolean', 'int', 'uint', 'Number'];

    // Declaring classes of the runtime and UI framework; their members are
    // summarised by count since they are the same for every window.
    var FRAMEWORK_PREFIXES = ['flash.', 'mx.', 'spark.', 'air.'];

    // The flash.utils namespace of the AIR runtime, or null when it is absent.
    function utils() {
        try {
            if (typeof window === 'undefined' || !window || !window.runtime || !window.runtime.flash) return null;
            var u = window.runtime.flash.utils;
            return u || null;
        } catch (e) {
            return null;
        }
    }

    function isNil(x) {
        return x === null || x === undefined;
    }

    function className(obj) {
        if (isNil(obj)) return null;
        var u = utils();
        if (!u || typeof u.getQualifiedClassName !== 'function') return null;
        try {
            return String(u.getQualifiedClassName(obj));
        } catch (e) {
            return null;
        }
    }

    function xmlText(x) {
        if (isNil(x)) return null;
        return typeof x.toXMLString === 'function' ? String(x.toXMLString()) : String(x);
    }

    // &amp; last so an escaped ampersand is not decoded twice.
    function decode(s) {
        return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    }

    // The name="value" pairs of one opening tag.
    function attrs(tagText) {
        var out = {};
        var re = /([A-Za-z_:][\w:.-]*)="([^"]*)"/g;
        var m;
        while ((m = re.exec(tagText)) !== null) out[m[1]] = decode(m[2]);
        return out;
    }

    function byName(a, b) {
        if (a.name < b.name) return -1;
        if (a.name > b.name) return 1;
        return 0;
    }

    // Parses describeType text. Pure; null when there is no text.
    function parse(text) {
        if (typeof text !== 'string' || text === '') return null;
        var root = /<type\b([^>]*)>/.exec(text);
        var ra = root ? attrs(root[1]) : {};
        var out = {
            name: ra.name === undefined ? null : ra.name,
            base: ra.base === undefined ? null : ra.base,
            isDynamic: ra.isDynamic === 'true',
            superClasses: [],
            accessors: [],
            variables: [],
            constants: [],
            methods: []
        };
        var m;
        var a;
        var re = /<extendsClass\b([^>]*)>/g;
        while ((m = re.exec(text)) !== null) {
            a = attrs(m[1]);
            if (a.type !== undefined) out.superClasses.push(a.type);
        }
        re = /<accessor\b([^>]*)\/?>/g;
        while ((m = re.exec(text)) !== null) {
            a = attrs(m[1]);
            out.accessors.push({ name: a.name, type: a.type, access: a.access, declaredBy: a.declaredBy });
        }
        re = /<variable\b([^>]*)\/?>/g;
        while ((m = re.exec(text)) !== null) {
            a = attrs(m[1]);
            out.variables.push({ name: a.name, type: a.type });
        }
        re = /<constant\b([^>]*)\/?>/g;
        while ((m = re.exec(text)) !== null) {
            a = attrs(m[1]);
            out.constants.push({ name: a.name, type: a.type });
        }
        re = /<method\b([^>]*?)(?:\/>|>([\s\S]*?)<\/method>)/g;
        while ((m = re.exec(text)) !== null) {
            a = attrs(m[1]);
            var params = 0;
            var required = 0;
            if (m[2]) {
                var pre = /<parameter\b([^>]*)>/g;
                var p;
                while ((p = pre.exec(m[2])) !== null) {
                    params += 1;
                    if (attrs(p[1]).optional === 'false') required += 1;
                }
            }
            out.methods.push({
                name: a.name, returnType: a.returnType, declaredBy: a.declaredBy,
                params: params, required: required
            });
        }
        out.accessors.sort(byName);
        out.variables.sort(byName);
        out.constants.sort(byName);
        out.methods.sort(byName);
        return out;
    }

    // Parsed description of a host object; null when it cannot be asked.
    function describe(obj) {
        if (isNil(obj)) return null;
        var u = utils();
        if (!u || typeof u.describeType !== 'function') return null;
        try {
            return parse(xmlText(u.describeType(obj)));
        } catch (e) {
            return { error: String(e) };
        }
    }

    function isFramework(qname) {
        if (typeof qname !== 'string') return false;
        for (var i = 0; i < FRAMEWORK_PREFIXES.length; i++) {
            if (qname.indexOf(FRAMEWORK_PREFIXES[i]) === 0) return true;
        }
        return false;
    }

    // Own members in full, framework members as a count per declaring class.
    function summary(desc) {
        if (desc === null || desc === undefined) return null;
        if (desc.error !== undefined) return { error: desc.error };
        var own = { accessors: [], variables: desc.variables, constants: desc.constants, methods: [] };
        var byClass = {};
        var count = 0;
        function split(list, into) {
            for (var i = 0; i < list.length; i++) {
                var m = list[i];
                if (isFramework(m.declaredBy)) {
                    count += 1;
                    byClass[m.declaredBy] = (byClass[m.declaredBy] || 0) + 1;
                } else {
                    into.push(m);
                }
            }
        }
        split(desc.accessors, own.accessors);
        split(desc.methods, own.methods);
        return {
            className: desc.name,
            base: desc.base,
            isDynamic: desc.isDynamic,
            superClasses: desc.superClasses,
            own: own,
            framework: { count: count, byClass: byClass }
        };
    }

    S.modules.diagnostics.reflect = {
        utils: utils,
        className: className,
        parse: parse,
        byName: byName,
        describe: describe,
        isFramework: isFramework,
        summary: summary,
        SCALAR_TYPES: SCALAR_TYPES
    };

}(Steward));
