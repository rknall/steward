/*
 * Player resource reads (read-only).
 *
 * The current amount of a named resource and the free population, taken from
 * the host's resource object. A number is a real reading. null means the host,
 * the method or the value is missing, or the call threw. Callers that verify
 * an effect must treat null as "not observed", never as zero: a failed read
 * must not look like an empty stock. This is the failure contract of the
 * action runner in core/actions.js.
 *
 * capacity() is the warehouse capacity, the cap every storehouse resource
 * shares, read the same way (a number or null).
 *
 * It also names the population resource, which unit costs and the population
 * star buff both refer to.
 *
 * Enumeration: list() returns every resource the player holds, and
 * eventName(name) reads the host's own event flag of one resource (a
 * non-empty string for an event resource), so callers never keep a list of
 * event resources themselves. categoryOf(name) reads the storehouse category
 * of one resource ('' for none). All three answer null when the host cannot
 * be read.
 * uncategorized() lists the held resources the storehouse does not show: the
 * ones whose economy default definition names no category. These are what
 * the mayor's house holds (collectibles such as Barrel or Grain Sacks, star
 * coins, manuscripts). The split is the game's own category, not a list kept
 * here.
 *
 * Storehouse tabs: groupOf(name) reads the definition's group_string ('' when
 * absent, null when unreadable), tabOfGroup(group) maps a group to its
 * warehouse tab key through the host's own ResourceGroupToWarehouseTab ('' is
 * the collectibles tab by the host's rule; null for DEF_MODE, an unknown group
 * or a missing global), tabOf(name) chains the two, and tabs() lists the tab
 * keys in display order with their loca labels. The tab is the group, not the
 * category: a category-less resource is still in the storehouse, so
 * uncategorized() is the mayor's house card and not "outside the storehouse".
 *
 * Bundle slot: core, after packets.js and before specialists.js (core files
 * load in name order). Nothing here calls another core at load time; the top
 * level only assigns S.core.resources.
 */

/* global ResourceGroupToWarehouseTab */

(function (S) {

    // The host's resource name for population. It is the only copy: unit costs
    // and the population star buff read it from here at call time.
    var POPULATION = 'Population';

    // The host's resource name for gems. It is the only copy: the gem pit card
    // reads the stock through it at call time.
    var GEMS = 'HardCurrency';

    // The UI status updater reads resource amounts on every refresh, so a
    // persistent host throw would flood the log. The first throw per load is
    // logged; a reload re-runs this file and resets the flag.
    var warnedThrow = false;

    function read(method, arg) {
        try {
            if (typeof game === 'undefined' || !game || typeof game.getResources !== 'function') return null;
            var resources = game.getResources();
            if (!resources || typeof resources[method] !== 'function') return null;
            // A method called without an argument gets none: the AS3 bridge throws
            // on an extra argument, even undefined, when the host method takes none.
            var n = arguments.length > 1 ? resources[method](arg) : resources[method]();
            return (typeof n === 'number' && !isNaN(n)) ? n : null;
        } catch (e) {
            if (!warnedThrow) {
                warnedThrow = true;
                S.kernel.warn('resources', method + ' threw:', e);
            }
            return null;
        }
    }

    // Amount of one resource by its host name, e.g. 'StripedEggs'.
    function amount(resName) {
        if (typeof resName !== 'string' || !resName) return null;
        return read('GetResourceAmount', resName);
    }

    // Warehouse capacity: the host's GetWareHouseCapacity() value, the one cap
    // every storehouse resource shares. The host method takes no parameter,
    // so it is read with no argument (see read).
    function capacity() {
        return read('GetWareHouseCapacity');
    }

    // Free population: the host's GetFree() value. The host method takes no
    // parameter, so it is read with no argument at all (see read).
    function freePopulation() {
        return read('GetFree');
    }

    // One read of the player's resources: ok with [{ name, amount }] when every
    // item is readable, partial when some item has no name (lost counts them,
    // so a missing resource is not proof the player lacks it), unreadable when
    // the host, the method or the vector is missing or the call threw. An
    // amount the host does not give as a number is null, never 0.
    function readList() {
        try {
            if (typeof game === 'undefined' || !game || typeof game.getResources !== 'function') {
                return S.kernel.read.unreadable('no resources host');
            }
            var resources = game.getResources();
            if (!resources) return S.kernel.read.unreadable('no resources');
            var fn = resources.GetPlayerResources_vector;
            if (typeof fn !== 'function') return S.kernel.read.unreadable('no resource list method');
            var vec = S.kernel.hostRead.list(fn.call(resources, ''));
            if (!vec) return S.kernel.read.unreadable('no resource list');
            var out = [];
            var lost = 0;
            for (var i = 0; i < vec.length; i++) {
                var item = vec[i];
                if (!item) { lost++; continue; }
                var name = item.name_string;
                if (typeof name !== 'string' || !name) { lost++; continue; }
                var amt = item.amount;
                out.push({ name: name, amount: (typeof amt === 'number' && !isNaN(amt)) ? amt : null });
            }
            return lost ? S.kernel.read.partial(out, lost, 'unnamed resource') : S.kernel.read.ok(out);
        } catch (e) {
            if (!warnedThrow) {
                warnedThrow = true;
                S.kernel.warn('resources', 'GetPlayerResources_vector threw:', e);
            }
            return S.kernel.read.unreadable('threw: ' + S.kernel.read.message(e));
        }
    }

    S.kernel.read.source('resources.list', { read: readList, scope: 'pass' });

    // The list read as a Result; opts as for S.kernel.read.get.
    function listRead(opts) {
        return S.kernel.read.get('resources.list', undefined, opts);
    }

    // Every resource the player holds, as [{ name, amount }]: the readable
    // entries, also when some were lost. null when the list cannot be read.
    function list() {
        var r = listRead();
        return S.kernel.read.has(r) ? r.value : null;
    }

    // The economy default definition of one resource, or null when it cannot
    // be read. The one host read behind eventName and categoryOf.
    function defaultDefinition(resName) {
        if (typeof resName !== 'string' || !resName) return null;
        try {
            if (typeof game === 'undefined' || !game || typeof game.def !== 'function') return null;
            var econ = game.def('ServerState::gEconomics');
            if (!econ) return null;
            var fn = econ.GetResourcesDefaultDefinition;
            if (typeof fn !== 'function') return null;
            return fn.call(econ, resName) || null;
        } catch (e) {
            if (!warnedThrow) {
                warnedThrow = true;
                S.kernel.warn('resources', 'GetResourcesDefaultDefinition threw:', e);
            }
            return null;
        }
    }

    // The event a resource belongs to, from the host's economy definition:
    // a non-empty string for an event resource, '' for a plain one, null when
    // the definition cannot be read.
    function eventName(resName) {
        var def = defaultDefinition(resName);
        if (!def) return null;
        try {
            var ev = def.requiredEventName_string;
            return typeof ev === 'string' ? ev : null;
        } catch (e) {
            return null;
        }
    }

    // The storehouse category of a resource: '' for none, null when the
    // definition cannot be read.
    function categoryOf(resName) {
        var def = defaultDefinition(resName);
        if (!def) return null;
        try {
            var c = def.category_string;
            return typeof c === 'string' ? c : '';
        } catch (e) {
            return null;
        }
    }

    // Held resources without a storehouse category, as
    // [{ name, label, amount }] sorted by label. Only amounts above zero; a
    // resource whose definition cannot be read is left out. null when the
    // resource list or every held resource's definition cannot be read, so
    // a host hiccup does not look like an empty mayor's house.
    function uncategorized() {
        var held = list();
        if (!held) return null;
        var out = [];
        var readable = false;
        for (var i = 0; i < held.length; i++) {
            var cat = categoryOf(held[i].name);
            if (cat === null) continue;
            readable = true;
            var n = held[i].amount;
            if (cat !== '' || n === null || n <= 0) continue;
            out.push({ name: held[i].name, label: S.core.locale.res(held[i].name), amount: n });
        }
        out.sort(function (a, b) {
            var x = a.label.toLowerCase();
            var y = b.label.toLowerCase();
            return x < y ? -1 : (x > y ? 1 : 0);
        });
        return (readable || !held.length) ? out : null;
    }

    // The storehouse tab keys in display order: the trader userscript's order
    // (a display choice, the host defines none). The only ordered tab list.
    var TAB_ORDER = ['WarehouseTab1', 'WarehouseTab2', 'WarehouseTab3', 'WarehouseTab4',
                     'WarehouseTab8', 'WarehouseTab6', 'WarehouseTab7'];

    // The definition's storehouse group: '' when it has none, null when the
    // definition cannot be read.
    function groupOf(resName) {
        var def = defaultDefinition(resName);
        if (!def) return null;
        try {
            var g = def.group_string;
            return typeof g === 'string' ? g : '';
        } catch (e) {
            return null;
        }
    }

    // The tab key of a group. The mapping is the host's global, never a table
    // here; an empty group is the collectibles tab by the host's rule, which
    // the global has no key for.
    function tabOfGroup(group) {
        if (group === '') return 'WarehouseTab7';
        if (typeof group !== 'string') return null;
        try {
            if (typeof ResourceGroupToWarehouseTab === 'undefined' || !ResourceGroupToWarehouseTab) return null;
            var tab = ResourceGroupToWarehouseTab[group];
            return typeof tab === 'string' ? tab : null;
        } catch (e) {
            if (!warnedThrow) {
                warnedThrow = true;
                S.kernel.warn('resources', 'ResourceGroupToWarehouseTab threw:', e);
            }
            return null;
        }
    }

    // The storehouse tab key of a resource, null when unreadable or not a tab.
    function tabOf(resName) {
        var g = groupOf(resName);
        return g === null ? null : tabOfGroup(g);
    }

    // The tabs in display order as [{ key, label }].
    function tabs() {
        var out = [];
        for (var i = 0; i < TAB_ORDER.length; i++) {
            out.push({ key: TAB_ORDER[i], label: S.core.locale.lab(TAB_ORDER[i]) });
        }
        return out;
    }

    if (!S.core.resources) S.core.resources = {};

    S.core.resources.amount         = amount;
    S.core.resources.freePopulation = freePopulation;
    S.core.resources.POPULATION     = POPULATION;
    S.core.resources.GEMS           = GEMS;
    S.core.resources.list           = list;
    S.core.resources.listRead       = listRead;
    S.core.resources.eventName      = eventName;
    S.core.resources.categoryOf     = categoryOf;
    S.core.resources.capacity       = capacity;
    S.core.resources.uncategorized  = uncategorized;
    S.core.resources.groupOf        = groupOf;
    S.core.resources.tabOfGroup     = tabOfGroup;
    S.core.resources.tabOf          = tabOf;
    S.core.resources.tabs           = tabs;

}(Steward));
