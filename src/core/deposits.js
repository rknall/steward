/*
 * Deposit search and listing.
 *
 * The only source is mStreetDataMap.getDeposits_vectorByType(name), read
 * once per deposit type. The street-data deposit container (a
 * NotifyingIndexedContainer in the AIR client) neither indexes nor
 * enumerates, so walking it always yields nothing; there is deliberately no
 * container fallback, because an empty fallback reads as "no deposits".
 *
 * The AIR bridge sometimes throws a transient "[undefined] is not a
 * function" from inside getDeposits_vectorByType. byType retries the call
 * once, synchronously (no Promise or deferral in AIR), and logs a recovery.
 *
 * Contract: byType, list and byGrid return what the host reports, or THROW
 * when the host read failed or cannot be done (no zone, no street-data map,
 * method missing, or two failed calls). They never return [] to mean
 * "unknown", so callers can tell an unknown count from zero. Callers own
 * the warning: byType itself does not warn, so one failure is one line.
 *
 * byTypeRead is the Result form: memoized per read pass and zone and stamped
 * with the zone epoch like every zone source.
 */

(function (S) {

    function currentZone(zoneOverride) {
        if (zoneOverride) return zoneOverride;
        return S.core.zone.current();
    }

    // A falsy vector means the host answered and reported nothing, so it is
    // an empty result, not a failure.
    function readTypeVector(sdm, typeName) {
        var arr = S.kernel.hostRead.list(sdm.getDeposits_vectorByType(typeName)) || [];
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            if (arr[i]) out.push(arr[i]);
        }
        return out;
    }

    function name(d) {
        if (!d) return '';
        try { return typeof d.GetName_string === 'function' ? d.GetName_string() : ''; }
        catch (e) { return ''; }
    }

    function grid(d) {
        if (!d) return null;
        try { return typeof d.GetGrid === 'function' ? d.GetGrid() : null; }
        catch (e) { return null; }
    }

    function amount(d) {
        if (!d) return 0;
        try { return typeof d.GetAmount === 'function' ? d.GetAmount() : 0; }
        catch (e) { return 0; }
    }

    function byType(typeName, opts) {
        opts = opts || {};
        var zone = currentZone(opts.zone);
        var sdm = zone ? zone.mStreetDataMap : null;
        if (!sdm || typeof sdm.getDeposits_vectorByType !== 'function') {
            throw new Error('deposits.byType: host deposit lookup unavailable');
        }
        var firstErr;
        try {
            return readTypeVector(sdm, typeName);
        } catch (e1) {
            firstErr = e1;
        }
        var result;
        try {
            result = readTypeVector(sdm, typeName);
        } catch (e2) {
            throw new Error('deposits.byType failed twice for ' + typeName + ': ' +
                (e2 && e2.message ? e2.message : e2));
        }
        S.kernel.log('deposits', 'byType recovered on retry for', typeName, ':', firstErr);
        return result;
    }

    // Zone-scope source behind byTypeRead: memoized per read pass and zone and
    // stamped with the zone epoch like every other map-dependent read.
    S.kernel.read.source('deposits.byType', {
        scope: 'zone',
        read: function (arg, ctx) {
            var R = S.kernel.read;
            var z = ctx.zone || currentZone();
            if (!z) return R.notReady('no zone', ctx.zoneId);
            try {
                return R.ok(byType(arg, { zone: z }), ctx.zoneId);
            } catch (e) {
                return R.unreadable(R.message(e), ctx.zoneId);
            }
        }
    });

    // Result form of byType for callers that must tell "no deposits" (ok,
    // empty) from "could not look" (unreadable, why = the error text). byType
    // keeps throwing for the callers that rely on it.
    function byTypeRead(typeName, opts) {
        return S.kernel.read.get('deposits.byType', typeName, opts);
    }

    // Result form: a map from grid to { amount, max } for one deposit type.
    // GetMaxAmount is the deposit's maximum, and the amount can exceed it when
    // the player refilled the deposit. A value the host does not give is null,
    // so "unknown" never reads as zero.
    function amountsRead(typeName, opts) {
        // A missing or throwing getter reads as unknown, not as zero.
        function finiteOrNull(d, method) {
            var v;
            try { v = S.kernel.hostRead.call(d, method); } catch (e) { v = undefined; }
            return S.kernel.is.finite(v) ? v : null;
        }
        var R = S.kernel.read;
        var r = byTypeRead(typeName, opts);
        if (!R.isOk(r)) return r;
        var map = {};
        for (var i = 0; i < r.value.length; i++) {
            var g = grid(r.value[i]);
            if (g === null) continue;
            map[g] = { amount: finiteOrNull(r.value[i], 'GetAmount'), max: finiteOrNull(r.value[i], 'GetMaxAmount') };
        }
        return R.ok(map, r.zoneId);
    }

    // Built from byType over the deposit-type enum, so a failed read of any
    // type propagates instead of shrinking the list.
    function list(opts) {
        opts = opts || {};
        var rows = S.core.deposits.types();
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            out = out.concat(byType(rows[i].name, opts));
        }
        return out;
    }

    function byGrid(targetGrid, opts) {
        var src = list(opts);
        for (var i = 0; i < src.length; i++) {
            if (grid(src[i]) === targetGrid) return src[i];
        }
        return null;
    }

    // Depleted deposits surface as buildings whose name starts with "Depleted".
    function isDepletedName(bn) {
        return typeof bn === 'string' && bn.indexOf('Depleted') === 0;
    }

    function depleted(opts) {
        opts = opts || {};
        if (!S.core.buildings) return [];
        return S.core.buildings.byPredicate(function (b) {
            return isDepletedName(S.core.buildings.name(b));
        }, opts);
    }

    // True for a "Depleted*" building whose name carries a managed deposit
    // type name (for example DepletedIronOre). Anything else is never one.
    function isManagedDepleted(b) {
        if (!S.core.buildings) return false;
        var bn = S.core.buildings.name(b);
        if (!isDepletedName(bn)) return false;
        var rows = S.core.deposits.types();
        for (var i = 0; i < rows.length; i++) {
            if (bn.indexOf(rows[i].name) > 0) return true;
        }
        return false;
    }

    function depletedManaged(opts) {
        var all = depleted(opts);
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (isManagedDepleted(all[i])) out.push(all[i]);
        }
        return out;
    }

    // Result form of depletedManaged: the building list's own state is
    // carried over, so a list that is loading or unreadable is never read as
    // "nothing depleted".
    function depletedManagedRead() {
        var R = S.kernel.read;
        if (!S.core.buildings) return R.ok([]);
        var r = S.core.buildings.listRead();
        if (!R.has(r)) return r;
        var out = [];
        for (var i = 0; i < r.value.length; i++) {
            if (isManagedDepleted(r.value[i])) out.push(r.value[i]);
        }
        if (r.state === R.PARTIAL) return R.partial(out, r.lost, r.why, r.zoneId);
        return R.ok(out, r.zoneId);
    }

    // Sends the destruct command for one depleted deposit on the home zone.
    // The building is re-read from the zone by grid first and must still be a
    // managed depleted deposit, so a stale reference never destroys something
    // else. Returns true when the command was sent, false when it was refused;
    // a host throw propagates. Whether the building went away is for the
    // caller to verify on a later read. The send is recorded in the packet
    // stamps first, since it bypasses the packets wrapper.
    function removeDepleted(b, opts) {
        opts = opts || {};
        if (S.core.zone.homeRefusal() !== null) return false;
        var zone = currentZone(opts.zone);
        if (!zone || typeof zone.GetBuildingFromGridPosition !== 'function' ||
            typeof zone.SendDestructBuildingCommand !== 'function') return false;
        var g = S.core.buildings.grid(b);
        if (g === null || typeof g === 'undefined') return false;
        var live = zone.GetBuildingFromGridPosition(g);
        if (!live || !isManagedDepleted(live)) return false;
        if (S.core.packets && typeof S.core.packets.noteSend === 'function') S.core.packets.noteSend();
        zone.SendDestructBuildingCommand(live, 'minimalInfoPanel');
        return true;
    }

    // Property-by-property assignment so helpers attached by sibling
    // files in core/deposits/ (which load before this file by filename
    // sort) survive — same pattern specialists.js uses.
    if (!S.core.deposits) S.core.deposits = {};
    S.core.deposits.list     = list;
    S.core.deposits.byType   = byType;
    S.core.deposits.byTypeRead = byTypeRead;
    S.core.deposits.depletedManagedRead = depletedManagedRead;
    S.core.deposits.amountsRead = amountsRead;
    S.core.deposits.byGrid   = byGrid;
    S.core.deposits.depleted = depleted;
    S.core.deposits.isManagedDepleted = isManagedDepleted;
    S.core.deposits.depletedManaged   = depletedManaged;
    S.core.deposits.removeDepleted    = removeDepleted;
    S.core.deposits.name     = name;
    S.core.deposits.grid     = grid;
    S.core.deposits.amount   = amount;

}(Steward));
