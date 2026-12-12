/*
 * Host integration snapshot.
 *
 * Reads selected fields from the host TSO client's `mainSettings` global so
 * Steward modules can cooperate with host-level user preferences without
 * touching them directly. Defined alongside settings (30) so the rest of the
 * kernel (registry/scheduler/lifecycle) can consult it.
 *
 * The snapshot is read on-demand — `mainSettings` is populated by the host's
 * 0-common.js before any userscript loads, but Steward calls are deferred
 * (boot() fires via setTimeout) so by the time anyone reads from here, the
 * data is fresh.
 *
 * See docs/analysis/HOST_INTEGRATION.md for the full list of fields and why
 * we honour them.
 */

(function (S) {

    function hostMainSettings() {
        try {
            if (typeof mainSettings !== 'undefined' && mainSettings) return mainSettings;
        } catch (e) { /* fall through */ }
        return null;
    }

    function snapshot() {
        var ms = hostMainSettings();
        if (!ms) return {};
        // Copy the fields Steward currently consults. Add to this list when a
        // new field becomes load-bearing somewhere in core/ or modules/.
        var keys = [
            'menuStyle',
            'experimental',
            'explDefTask', 'explDefTaskByType',
            'geoDefTask',  'geoDefTaskByType',
            'specDefTimeType',
            'sortOrder',
            'forcegc',
            'lruCacheSize',
            'highlight'
        ];
        var out = {};
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (typeof ms[k] !== 'undefined') out[k] = ms[k];
        }
        return out;
    }

    function experimental() {
        var ms = hostMainSettings();
        if (!ms) return false;
        return ms.experimental === true;
    }

    function menuStyle() {
        var ms = hostMainSettings();
        if (!ms) return 'grouped';
        return ms.menuStyle || 'grouped';
    }

    // The per-type / global split is deliberate so callers (pickTask /
    // pickDeposits) can apply precedence: per-spec → event-aware → global default.
    // Each function returns null when the host hasn't set a value, so callers
    // can chain falsy checks cleanly.
    //
    // Specialist defaults: the host keys explDefTaskByType and
    // geoDefTaskByType by the kind's GetType() number and stores each value,
    // like explDefTask and geoDefTask, in its select's option format
    // '<taskId>,<subTaskId>'. All four accessors return [taskId, subTaskId]
    // or null.

    // Parse the host's '<taskId>,<subTaskId>' option value. '0' is the host's
    // "no default" option and an untouched setting is the number 0; both, and
    // anything malformed, give null. Mapping the pair to a task is core's job.
    function parseTaskPair(value) {
        if (typeof value !== 'string') return null;
        var parts = value.split(',');
        if (parts.length !== 2) return null;
        if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) return null;
        return [parseInt(parts[0], 10), parseInt(parts[1], 10)];
    }

    // A kind without its own key falls back to the global in the host, so a
    // missing key returns null and the caller chains on.
    function explDefTaskByType(kind) {
        var ms = hostMainSettings();
        if (!ms || typeof kind !== 'number' || !isFinite(kind)) return null;
        var map = ms.explDefTaskByType;
        if (!map || typeof map !== 'object') return null;
        var key = String(kind);
        if (!Object.prototype.hasOwnProperty.call(map, key)) return null;
        return parseTaskPair(map[key]);
    }

    function explDefTaskGlobal() {
        var ms = hostMainSettings();
        return ms ? parseTaskPair(ms.explDefTask) : null;
    }

    // Geologists mirror the explorer readers: keyed by the kind's GetType()
    // number, valued '<taskId>,<subTaskId>'.
    function geoDefTaskByType(kind) {
        var ms = hostMainSettings();
        if (!ms || typeof kind !== 'number' || !isFinite(kind)) return null;
        var map = ms.geoDefTaskByType;
        if (!map || typeof map !== 'object') return null;
        var key = String(kind);
        if (!Object.prototype.hasOwnProperty.call(map, key)) return null;
        return parseTaskPair(map[key]);
    }

    function geoDefTaskGlobal() {
        var ms = hostMainSettings();
        return ms ? parseTaskPair(ms.geoDefTask) : null;
    }

    // Folder the host's own template dialog of a module opens in. Mirrors
    // SaveLoadTemplate.getLastDir + getRealPath (host 0-common.js) for the
    // module ('battle', 'expl', 'geo'), without its final documentsDirectory
    // fallback: the caller picks its own default. Returns a path string or
    // null, and null for a module that is not a non-empty string.
    function templateDir(module) {
        if (typeof module !== 'string' || module === '') return null;
        var settingName = module + 'lastDir';
        var lastDir = null;
        try {
            if (typeof settings !== 'undefined' && settings && typeof settings.read === 'function') {
                lastDir = settings.read(settingName);
            }
        } catch (e) {
            S.kernel.warn('host', 'settings.read(' + settingName + ') threw: ' + e);
            lastDir = null;
        }
        var ms = hostMainSettings();
        var shortcuts = ms && typeof ms.shortcutsDir === 'string' && ms.shortcutsDir !== ''
            ? ms.shortcutsDir : null;

        // The host treats any stored value other than null as set; its read()
        // already turns missing and empty values into null.
        if (typeof lastDir === 'string' && lastDir !== '') {
            if (ms && ms.shortAsGlobalRelative && shortcuts) return shortcuts + lastDir;
            return lastDir;
        }
        return shortcuts;
    }

    function isAvailable() {
        return hostMainSettings() !== null;
    }

    S.kernel.host = {
        snapshot:           snapshot,
        experimental:       experimental,
        menuStyle:          menuStyle,
        explDefTaskByType:  explDefTaskByType,
        explDefTaskGlobal:  explDefTaskGlobal,
        geoDefTaskByType:   geoDefTaskByType,
        geoDefTaskGlobal:   geoDefTaskGlobal,
        parseTaskPair:      parseTaskPair,
        isAvailable:        isAvailable,
        templateDir:        templateDir
    };

}(Steward));
