/*
 * The collections of the Mayor's House: the one reader of their definitions.
 *
 * A collection is a recipe that turns items collected on the island into one
 * star menu item. Its definition is not in global.timedProductions_vector like
 * that of other workshops, so the production readers take it from here.
 *
 * Host facts, kept here only:
 *   - Collections::CollectionsManager.getInstance() holds the definitions;
 *     getAllCollections() has every one, also those of an event that is not
 *     running. The game's own panel offers the ones whose getIsActive(gi) is
 *     true, so active() is that same test
 *   - a collection is named by getName(), and an order and its queue entry
 *     carry that name. Its text is in the group COL, not RES
 *   - GetCosts_vector() has the cost lines of one run. It is empty, not
 *     missing, while the game has no resource list, so an empty list is no
 *     proof of a free collection
 *   - every cost is a resource for which the manager's isCollectibleResource
 *     is true
 *   - it makes GetProductionAmount() of the star item getOutputBuffName()
 *   - it needs player level getRequiredPlayerLevel()
 *   - getIsAvailable, getHasNeededResources, getHasNeededPlayerLevel,
 *     getPlayerAmount and getHardCurrency are filled only by the open panel.
 *     They hold stale or empty values at any other time and are never read
 *   - GetTimeBonus() is a constant 1, so a production buff has no effect here
 *
 * Failure contract: null means "not readable" and is never mixed up with a
 * no. A started collection uses up items that are slow to replace, so costs()
 * answers only when each line is beyond doubt. No function here throws, logs
 * or sends.
 *
 * Bundle slot: core, under core/production/ before production.js (core files
 * load in name order). Other cores are used at call time only.
 */

(function (S) {

    if (!S.core.production) S.core.production = {};

    var TEXT_GROUP = 'COL';

    // The host's collection manager, or null. Throws when the bridge does.
    function manager() {
        return S.kernel.hostRead.call(game.def('Collections::CollectionsManager'), 'getInstance') || null;
    }

    // One getter of a definition; undefined when it is missing or throws.
    function read(vo, member, args) {
        try {
            return S.kernel.hostRead.call(vo, member, args);
        } catch (e) {
            return undefined;
        }
    }

    function textOf(vo, member) {
        return S.kernel.is.str(read(vo, member)) || null;
    }

    // Every collection definition, or null when the list cannot be read. The
    // array is shared within a read pass: do not change it.
    function all() {
        return S.kernel.hostRead.cached('production.collections', function () {
            try {
                return S.kernel.hostRead.list(S.kernel.hostRead.call(manager(), 'getAllCollections'));
            } catch (e) {
                return null;
            }
        });
    }

    function nameOf(vo) {
        return textOf(vo, 'getName');
    }

    // The definition of a name. false only when the whole list was read and
    // does not have it; null when it may be there unread.
    function byName(name) {
        var list = all();
        if (!list) return null;
        var unread = false;
        for (var i = 0; i < list.length; i++) {
            var n = nameOf(list[i]);
            if (n === null) unread = true;
            else if (n === name) return list[i];
        }
        return unread ? null : false;
    }

    function label(name) {
        return S.core.locale.text(TEXT_GROUP, name);
    }

    function named(name) {
        return S.core.locale.named(TEXT_GROUP, name);
    }

    // Whether the game offers the collection now (no event, or a running one),
    // or null when unreadable.
    function active(vo) {
        try {
            var v = read(vo, 'getIsActive', [game.gi]);
            return typeof v === 'boolean' ? v : null;
        } catch (e) {
            return null;
        }
    }

    // Whether the player has the level the collection needs, or null when
    // either level is unreadable.
    function levelOk(vo) {
        var need = read(vo, 'getRequiredPlayerLevel');
        var have = S.core.events.playerLevel();
        if (have === null || !S.kernel.is.finite(need) || need < 0) return null;
        return have >= need;
    }

    // Cost lines [{ name, amount }] of one run, or null. null also for what
    // reads but cannot be right: no line at all, an amount that is not above
    // 0, or a line that is not an item collected on the island. Gems are
    // refused by name, whatever the game says about them, because a start must
    // never spend them.
    function costs(vo) {
        try {
            var lines = S.core.production.costLines(vo);
            if (!lines || !lines.length) return null;
            var mgr = manager();
            for (var i = 0; i < lines.length; i++) {
                var line = lines[i];
                if (!S.kernel.is.finite(line.amount) || line.amount <= 0) return null;
                if (line.name === S.core.resources.GEMS) return null;
                if (S.kernel.hostRead.call(mgr, 'isCollectibleResource', [line.name]) !== true) return null;
            }
            return lines;
        } catch (e) {
            return null;
        }
    }

    // Star items one run makes, or null.
    function yieldOf(vo) {
        var n = read(vo, 'GetProductionAmount');
        return S.kernel.is.finite(n) && n >= 1 ? n : null;
    }

    // Name of the star item it makes, or null.
    function output(vo) {
        return textOf(vo, 'getOutputBuffName');
    }

    S.core.production.collections = {
        all:     all,
        nameOf:  nameOf,
        byName:  byName,
        label:   label,
        named:   named,
        active:  active,
        levelOk: levelOk,
        costs:   costs,
        yieldOf: yieldOf,
        output:  output
    };

}(Steward));
