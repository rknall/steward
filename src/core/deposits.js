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
 * function" from inside getDeposits_vectorByType. byType retries once,
 * synchronously (no Promise or deferral in AIR), and logs a recovery. The
 * retry re-reads getDeposits_vectorByType from the street-data map and calls
 * the fresh value, because the bridge can hand back a member that fails at the
 * call itself, so repeating the first value would repeat the failure.
 *
 * Contract: byType, list and byGrid return what the host reports, or THROW
 * when the host read failed or cannot be done (no zone, no street-data map,
 * method missing, or two failed calls). They never return [] to mean
 * "unknown", so callers can tell an unknown count from zero. Callers own
 * the warning: byType itself does not warn, so one failure is one line.
 *
 * amountOf gives a positive amount read (null = unreadable); amount maps every
 * unreadable or non-finite answer to 0.
 *
 * snapshot reads grid, name, amount, max and grid again as one Result for a
 * decision; snapshotMismatch says why it is not the expected deposit.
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
    function readTypeVector(sdm, read, typeName) {
        var arr = S.kernel.hostRead.list(read.call(sdm, typeName)) || [];
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            if (arr[i]) out.push(arr[i]);
        }
        return out;
    }

    function name(d) {
        if (!d) return '';
        try { return S.kernel.hostRead.call(d, 'GetName_string', null, ''); }
        catch (e) { return ''; }
    }

    function grid(d) {
        if (!d) return null;
        try { return S.kernel.hostRead.call(d, 'GetGrid', null, null); }
        catch (e) { return null; }
    }

    // The deposit's remaining amount, or null when it cannot be read: no
    // deposit, GetAmount missing or throwing, or an answer that is not a
    // finite number >= 0. A decision that acts on the amount (a pause) must
    // use this; 0 is a real answer, not "unknown".
    function amountOf(d) {
        if (!d) return null;
        var v;
        try { v = S.kernel.hostRead.call(d, 'GetAmount'); }
        catch (e) { return null; }
        return (S.kernel.is.finite(v) && v >= 0) ? v : null;
    }

    // Display form of amountOf for callers where 0 is an acceptable "unknown"
    // (event refill rows).
    function amount(d) {
        var v = amountOf(d);
        return v === null ? 0 : v;
    }

    // One read of a deposit for a decision: grid, name, amount, max amount and
    // the grid again, so a bridge that answers inconsistently between the reads
    // shows up as grid !== gridAfter. max is null when the host gives no
    // positive number (no bound, not a refusal).
    function snapshot(d) {
        var R = S.kernel.read;
        if (!d) return R.unreadable('no deposit');
        var g = grid(d);
        if (!S.kernel.is.finite(g) || g <= 0) return R.unreadable('grid unreadable');
        var nm = name(d);
        if (!nm) return R.unreadable('name unreadable');
        var amt = amountOf(d);
        if (amt === null) return R.unreadable('amount unreadable');
        var max = null;
        try {
            var m = S.kernel.hostRead.call(d, 'GetMaxAmount');
            if (S.kernel.is.finite(m) && m > 0) max = m;
        } catch (e) { max = null; }
        return R.ok({ grid: g, gridAfter: grid(d), name: nm, amount: amt, max: max });
    }

    // The kind of mismatch, or null when the snapshot can be the typeName
    // deposit on atGrid. The kind is stable while the numbers change, so a
    // caller can dedup a repeated refusal by kind.
    function snapshotMismatchKind(s, typeName, atGrid) {
        if (s.name !== typeName) return 'name';
        if (s.grid !== atGrid || s.gridAfter !== atGrid) return 'grid';
        if (s.max !== null && s.amount > s.max) return 'amount';
        return null;
    }

    // Why a snapshot value cannot be the typeName deposit on atGrid, or null
    // when it can.
    function snapshotMismatch(s, typeName, atGrid) {
        var kind = snapshotMismatchKind(s, typeName, atGrid);
        if (kind === 'name') return 'deposit reads ' + s.name + ', not ' + typeName;
        if (kind === 'grid') {
            return 'deposit grid read ' + s.grid + ' then ' + s.gridAfter + ', not ' + atGrid;
        }
        if (kind === 'amount') return 'deposit amount ' + s.amount + ' above its max ' + s.max;
        return null;
    }

    function byType(typeName, opts) {
        opts = opts || {};
        var zone = currentZone(opts.zone);
        var sdm = zone ? zone.mStreetDataMap : null;
        var member = 'getDeposits_vectorByType';
        var read = S.kernel.hostRead.fn(sdm, member);
        if (!read) {
            throw new Error('deposits.byType: host deposit lookup unavailable');
        }
        var firstErr;
        try {
            return readTypeVector(sdm, read, typeName);
        } catch (e1) {
            firstErr = e1;
        }
        var result;
        var again;
        try {
            // Read the member afresh: the bridge can hand back one that fails
            // at the call itself, and repeating that value repeats the failure.
            again = S.kernel.hostRead.fn(sdm, member);
            if (!again) throw new Error('host deposit lookup gone on retry');
            result = readTypeVector(sdm, again, typeName);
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

    // The deposit's maximum as a finite number, or null when it is missing or
    // throws.
    function maxOf(d) {
        if (!d) return null;
        var v;
        try { v = S.kernel.hostRead.call(d, 'GetMaxAmount'); }
        catch (e) { return null; }
        return S.kernel.is.finite(v) ? v : null;
    }

    // Result form: a map from grid to { amount, max } for one deposit type.
    // GetMaxAmount is the deposit's maximum, and the amount can exceed it when
    // the player refilled the deposit. A value the host does not give is null,
    // so "unknown" never reads as zero.
    function amountsRead(typeName, opts) {
        var R = S.kernel.read;
        var r = byTypeRead(typeName, opts);
        if (!R.isOk(r)) return r;
        var map = {};
        for (var i = 0; i < r.value.length; i++) {
            var g = grid(r.value[i]);
            if (g === null) continue;
            map[g] = { amount: amountOf(r.value[i]), max: maxOf(r.value[i]) };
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

    // The other-script gate's reason when it holds deposit removal, else null;
    // a missing kernel piece or a throw reads as not held (a steward fault,
    // not another script).
    function foreignHeld() {
        try {
            var f = S.kernel.foreign;
            return (f && typeof f.held === 'function') ?
                (f.held(S.ForeignHold.DepositRemoval) || null) : null;
        } catch (e) {
            return null;
        }
    }

    // Sends the destruct command for one depleted deposit on the home zone.
    // The building is re-read from the zone by grid first and must still be a
    // managed depleted deposit, so a stale reference never destroys something
    // else. Returns an S.RemoveResult. A building already being destroyed is
    // never sent a second destruct, since a script reload forgets which removals
    // the caller already sent; an unreadable destruction state is refused rather
    // than risk that, while a host without the method is removed as before. A
    // host throw from the send propagates. Whether the building went away is for
    // the caller to verify on a later read. Only a sent command is recorded in
    // the packet stamps, since it bypasses the packets wrapper. While a script
    // that removes deposits itself (autoTSO) runs in this client and Settings
    // does not allow running alongside it, nothing is sent and the result is
    // Held; it is not an actions def, so it asks the gate for that scope.
    function removeDepleted(b, opts) {
        opts = opts || {};
        var Res = S.RemoveResult;
        if (S.core.zone.homeRefusal() !== null) return Res.Refused;
        var zone = currentZone(opts.zone);
        if (!S.kernel.is.hostObject(zone, ['GetBuildingFromGridPosition',
            'SendDestructBuildingCommand'])) return Res.Refused;
        var g = S.core.buildings.grid(b);
        if (g === null || typeof g === 'undefined') return Res.Refused;
        var live = S.kernel.hostRead.call(zone, 'GetBuildingFromGridPosition', [g]);
        if (!live || !isManagedDepleted(live)) return Res.Refused;
        var d = S.core.buildings.inDestruction(live);
        if (d === true) return Res.Destroying;
        if (d === null) return Res.Unreadable;
        if (foreignHeld()) return Res.Held;
        var destruct = S.kernel.hostRead.fn(zone, 'SendDestructBuildingCommand');
        if (!destruct) return Res.Refused;
        if (S.core.packets && typeof S.core.packets.noteSend === 'function') {
            S.core.packets.noteSend({
                kind: S.SendKind.Destruct, zone: S.core.zone.id(), args: 'grid=' + g
            });
        }
        destruct.call(zone, live, 'minimalInfoPanel');
        return Res.Sent;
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
    S.core.deposits.amountOf = amountOf;
    S.core.deposits.snapshot = snapshot;
    S.core.deposits.snapshotMismatch = snapshotMismatch;
    S.core.deposits.snapshotMismatchKind = snapshotMismatchKind;

}(Steward));
