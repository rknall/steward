/*
 * Applies an item that acts at once to a building of the home island.
 *
 * Such an item (S.core.buffs.INSTANT_BUFF_TYPE) does not stay on the building,
 * so unlike a production buff (core/buffs building()) it needs no free or
 * working building, and nothing on the building shows afterwards that it
 * landed: the stock of the item is the only evidence.
 *
 * Which building it goes to comes from the item's own definition
 * (S.core.buffs.reaches). A definition or building list that cannot be read is
 * reported as null, never as "no building", and nothing is sent on it.
 *
 * targets() also serves the ordinary production buffs a quest step names: with
 * opts.workyards it lists the workyards such a buff may go to; a building the
 * buff reaches only through its Workyard target must also take such buffs
 * (S.core.buildings.takesWorkyardBuff). They are applied with
 * S.core.buffs.building, not with apply here.
 *
 * apply gives an action def for S.core.actions.attempt. It spends the item, so
 * it is never sent twice.
 */

(function (S) {

    // Precheck refusals that only mean a definition could not be read: nothing
    // went out, and a later look may read.
    var TYPE_UNREADABLE = S.kernel.read.readRefusal('item type unreadable');
    var TARGET_UNREADABLE = S.kernel.read.readRefusal('item target unreadable');

    // The buildings of the viewed island this item may go to, as
    // [{ name, grid }] with the lowest grid first. [] means every building was
    // read and none is a target; null means that is not known. An empty list is
    // not known either, since an island still loading reads as empty. One pass,
    // so the definition is read once however many buildings stand.
    // opts.workyards: only workyards count, and the item's Workyard target
    // matches them as well. A workyard reached only through that target must
    // also take such buffs; one the item names is not asked.
    function targets(item, opts) {
        var workyards = !!opts && opts.workyards === true;
        return S.kernel.hostRead.pass(function () { return targetsNow(item, workyards); });
    }

    function targetsNow(item, workyards) {
        var buildings = S.core.buildings;
        var lr = buildings.nonEmptyListRead();
        if (!S.kernel.read.isOk(lr)) return null;
        var judged = {};
        var byToken = {};
        var yards = {};
        var out = [];
        var unknown = false;
        for (var i = 0; i < lr.value.length; i++) {
            var name = buildings.name(lr.value[i]);
            // Prefixed, so no building name can meet an inherited key.
            var key = 'n:' + name;
            if (judged[key] === undefined) {
                var hit = S.core.buffs.reaches(item, name, false);
                byToken[key] = false;
                if (hit !== true && workyards) {
                    // An unreadable group leaves a token match as by token
                    // only, so the stricter rule applies.
                    hit = S.core.buffs.reaches(item, name, true);
                    byToken[key] = hit === true;
                }
                judged[key] = hit;
            }
            if (judged[key] === null) unknown = true;
            if (judged[key] !== true) continue;
            if (workyards) {
                // Same name, same kind: read again only while no building of
                // the name gave an answer.
                if (typeof yards[key] !== 'boolean') yards[key] = buildings.isWorkyard(lr.value[i]);
                if (yards[key] === null) unknown = true;
                if (yards[key] !== true) continue;
            }
            if (byToken[key]) {
                // Asked per building: the production level differs within a name.
                var takes = buildings.takesWorkyardBuff(lr.value[i]);
                if (takes === null) unknown = true;
                if (takes !== true) continue;
            }
            var grid = buildings.grid(lr.value[i]);
            if (S.kernel.is.num(grid) && grid > 0) out.push({ name: name, grid: grid });
            else unknown = true;
        }
        if (!out.length && unknown) return null;
        out.sort(function (a, b) { return a.grid - b.grid; });
        return out;
    }

    function stockOf(item) {
        return S.core.buffs.stock(item, '');
    }

    // One item on the building at the grid, only while buildingName still
    // stands there and the item's definition still reaches it. The amount on
    // the wire is 0, as the client sends for an item of this type; one send
    // uses one item. Verified by the stock falling below a readable baseline.
    // The baseline and the send use what the precheck read
    // (S.core.buffs.itemRead), so a stock or id unreadable right after it
    // neither stops the item nor leaves a used one unverified.
    // heldByForeign: autoTSO works quests on its own.
    function apply(item, grid, buildingName) {
        var found = null;
        return {
            label:     'item ' + S.core.locale.resNamed(item) + ' -> ' +
                       S.core.locale.buiNamed(buildingName) + ' ' + grid,
            category:  'buffs',
            timeoutMs: S.core.buffs.BUFF_TIMEOUT_MS,
            retries:   0,
            heldByForeign: S.ForeignHold.Quests,
            precheck: function () {
                found = null;
                var off = S.core.zone.homeRefusal();
                if (off) return off;
                if (!S.kernel.is.num(grid) || !(grid > 0)) return 'no target grid';
                var type = S.core.buffs.buffTypeOf(item);
                if (type === null) return TYPE_UNREADABLE;
                if (type !== S.core.buffs.INSTANT_BUFF_TYPE) return 'item does not act at once';
                var r = S.core.buffs.itemRead(item);
                if (r.refusal) return r.refusal;
                if (!(r.stock > 0)) return 'no item in stock';
                S.core.buildings.invalidate();
                if (S.core.buildings.name(S.core.buildings.byGrid(grid)) !== buildingName) return 'building changed';
                var hit = S.core.buffs.reaches(item, buildingName);
                if (hit === null) return TARGET_UNREADABLE;
                if (!hit) return 'item does not target ' + buildingName;
                found = r;
                return null;
            },
            baseline: function () { return { stock: found ? found.stock : null }; },
            send: function () {
                var r = found;
                found = null;
                return S.core.buffs.sendItem(r, grid);
            },
            check: function (base) {
                var n = stockOf(item);
                return !!base && S.kernel.is.num(base.stock) && S.kernel.is.num(n) && n < base.stock;
            },
            describe: function (base) {
                var n = stockOf(item);
                return 'stock ' + (base && S.kernel.is.num(base.stock) ? base.stock : '?') + ' -> ' +
                    (S.kernel.is.num(n) ? n : '?');
            }
        };
    }

    S.core.effectbuffs = {
        TYPE_UNREADABLE: TYPE_UNREADABLE,
        TARGET_UNREADABLE: TARGET_UNREADABLE,
        targets: targets,
        apply:   apply
    };

}(Steward));
