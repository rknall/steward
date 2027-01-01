/*
 * Default settings for the production module.
 *
 * Stored under steward.production. Shape:
 *
 *   {
 *     enabled:          false,
 *     actionDelay:      QUEUE_ACTION_GAP_MS (1500),
 *     ordersPerPass:    2,
 *     buffsPerPass:     2,
 *     standing:         true,
 *     buffs:            true,
 *     buffsWithoutItem: true,
 *     bookComplete:     true,
 *     settingsVersion:  2,
 *     buildings: {
 *       <BuildingName>: { item, items, limit, buff, enabled }
 *     }
 *   }
 *
 * `enabled` is the module switch. `standing` gates the automatic-queue
 * orders, `buffs` gates the buff sent with the orders and the reapply on
 * running queues (which also needs `standing` on), and `bookComplete`
 * gates collecting finished books and collections. `buffsWithoutItem`
 * gates the reapply for rows whose `item` is '' and needs `buffs` and
 * `standing` on as well; rows with an item do not read it. Each gate is
 * still checked per row, so a row that is off never acts even when its
 * gate is on.
 *
 * `buildings` is keyed by building name, like autoTSO's production
 * settings, because the host queue runs at the highest-level building of
 * a name. A missing name means nothing is configured for it.
 *
 *   item     the item to order into an idle queue; '' orders nothing. In a
 *            Mayor's House row it is a collection, and '' is pick-up only.
 *   items    how many runs go into one order message. The module clamps it
 *            to what the queue type allows, so a stored value is never
 *            trusted as is.
 *   limit    the row orders only while fewer pieces of its item than this
 *            are in the star (books: in the mayor's house). It counts
 *            pieces, not runs; 0 is no limit. It gates the orders only, not
 *            the buff and not the book collection. The key is not `amount`,
 *            because old rows still hold a value of another meaning there.
 *   buff     the production buff sent with each automatic-queue order of
 *            the row, and reapplied while the building produces the row's
 *            own item (the queue's current entry), or, when `item` is '' and
 *            while `buffsWithoutItem` is on, whatever the building produces.
 *            In all cases it is applied only with no production buff of any
 *            kind running; '' is off. A zone buff (Siege Workshop) waits only
 *            for itself and its exclusivity group. The reapply needs
 *            `standing` on as well as `buffs`. A Mayor's House row takes no
 *            buff, and a stored one is never sent.
 *   enabled  the row's switch. It gates the order, the buff and, for the
 *            Bookbinder and Mayor's House rows, the pick-up. A new row starts off.
 *
 * Off is always false, '' or 0, never a deleted key: settings writes
 * deep-merge, so a key once stored is never removed, and a deleted key would
 * read back as its last stored value. For the same reason the old `amount`
 * and `stack` keys stay on disk. Nothing reads them any more.
 *
 * `settingsVersion` marks the shape above. A stored object without this
 * version (or with an older one) is migrated once at boot. A deep merge
 * alone would keep the old keys and never show the new defaults. A new key
 * with a default needs no new version, because a missing key reads as its
 * default.
 *
 * `bookComplete` is on by default. Collection follows the own switch of the
 * building's row, so the row decides whether anything is collected.
 */

(function (S) {

    if (!S.modules.production) S.modules.production = {};

    S.modules.production.defaultSettings = {
        enabled:          false,
        actionDelay:      S.kernel.TIMEOUTS.QUEUE_ACTION_GAP_MS,
        ordersPerPass:    2,
        buffsPerPass:     2,
        standing:         true,
        buffs:            true,
        buffsWithoutItem: true,
        bookComplete:     true,
        settingsVersion:  2,
        buildings:        {}
    };

    // The shape of one buildings entry with everything off.
    S.modules.production.defaultBuilding = { item: '', items: 1, limit: 0, buff: '', enabled: false };

}(Steward));
