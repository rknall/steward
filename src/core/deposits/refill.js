/*
 * Deposit refills: puts units from the star menu on a deposit of the home island.
 *
 * The game keeps every refill item under one star-menu type (TYPE), bound to the
 * name of the deposit it fills, with the units as amount. An item such as
 * FillDeposit_Hunter never shows there under its own name: its definition names
 * the resource, and what a run of it makes joins the one stack of that resource.
 * This file holds that rule: resourceOf(item), items(resource), stack(resource).
 *
 * targets(resource) lists the deposits that take a refill, ranked(resource) gives
 * them in the order to fill. The client sets no upper limit, so a deposit above
 * its maximum still fits. An endless mine on the grid takes nothing from its
 * deposit, and the game refuses a refill there. Every reader answers null when it
 * could not look, never "none".
 *
 * apply(resource, grid, units) gives an action def for S.core.actions.attempt. It
 * spends exactly these units and is never sent twice: a send that was not seen
 * may still have landed. The caller sets heldByForeign, and decides who refills,
 * when and how much; holds, breaker and claims come from its own engine of
 * S.core.buffing.
 *
 * Two signs count as done, since each can be hidden: the deposit went up (the
 * buildings that draw on it only lower it), or the stock went down (a production
 * run that ends meanwhile raises it again). Two owners that refill the same
 * resource at the same time share one stack and could take each other's fall in
 * stock as proof. A second owner must therefore wait for the first one, or go by
 * the deposit only.
 *
 * core/events/refill.js is only a calculator for the event fields and sends
 * nothing.
 *
 * Bundle slot: core, under core/deposits/, so after buffs.js and before
 * core/deposits.js. The top level uses only S.kernel.read; every other core name
 * is read at call time.
 */

(function (S) {

    // Star-menu type of every refill stack and name prefix of every refill item.
    // The only copy of the literal; other files read it from here.
    var TYPE = 'FillDeposit';

    // Precheck refusal that only means the deposit or the building on it could not
    // be read: nothing went out, and a later look may read.
    var TARGET_UNREADABLE = S.kernel.read.readRefusal('refill deposit unreadable');
    var NO_REFILL = 'deposit does not take a refill';

    // 'n:' + item -> its resource. A definition does not change in a session.
    var resources = {};

    function isName(v) { return typeof v === 'string' && v !== ''; }

    function isGrid(v) { return S.kernel.is.finite(v) && v > 0; }

    // The deposit name a refill item is for ('' when its definition names none),
    // false when it is no refill item, null when that cannot be read.
    function resourceOf(item) {
        if (!isName(item) || item === TYPE || item.indexOf(TYPE) !== 0) return false;
        var key = 'n:' + item;
        if (resources[key] === undefined) {
            var res = S.core.buffs.definedResource(item);
            if (res === null) return null;
            resources[key] = res;
        }
        return resources[key];
    }

    // The names of the defined refill items for this resource, sorted. [] means
    // every definition was read and none is; null means that is not known. TYPE
    // itself is defined, so an empty list of names is a failed read.
    function items(resource) {
        if (!isName(resource)) return null;
        var names = S.core.buffs.definedNames(TYPE);
        var unknown = !names.length;
        var out = [];
        for (var i = 0; i < names.length; i++) {
            var res = resourceOf(names[i]);
            if (res === null) unknown = true;
            else if (res === resource) out.push(names[i]);
        }
        if (!out.length && unknown) return null;
        return out.sort();
    }

    // The refill units in the star menu: { total, largest }, or null when
    // unreadable. largest is the most one send can use.
    function stack(resource) {
        return isName(resource) ? S.core.buffs.stack(TYPE, resource) : null;
    }

    // The snapshot of a deposit when both its grid reads agree, else null. An
    // amount above the maximum is a real state, not a wrong read.
    function depositRead(d) {
        var r = S.core.deposits.snapshot(d);
        if (!S.kernel.read.isOk(r) || r.value.grid !== r.value.gridAfter) return null;
        return r.value;
    }

    // Whether this deposit takes a refill of the resource now: { fits, at }. fits
    // is true, false or null (unreadable); at is its snapshot when fits is true.
    // The one test behind the list and the send.
    function judge(d, resource) {
        var at = depositRead(d);
        if (!at) return { fits: null, at: null };
        if (at.name !== resource) return { fits: false, at: null };
        var refillable;
        try { refillable = S.kernel.hostRead.call(d, 'IsRefillable', null, null); }
        catch (e) { refillable = null; }
        if (refillable === false) return { fits: false, at: null };
        if (refillable !== true) return { fits: null, at: null };
        var on = S.core.buildings.occupantRead(at.grid);
        if (!S.kernel.read.isOk(on)) return { fits: null, at: null };
        var endless = on.value ? S.core.buildings.takesNothing(on.value) : false;
        if (endless !== false) return { fits: endless === null ? null : false, at: null };
        return { fits: true, at: at };
    }

    // The deposits that take a refill of this resource, as [{ grid, amount, max }]
    // with the lowest grid first; max is null when the game gives none. An
    // unreadable deposit is left out. [] means all were read and none fits, null
    // that this is not known.
    function targets(resource) {
        if (!isName(resource)) return null;
        return S.kernel.hostRead.pass(function () { return targetsNow(resource); });
    }

    function targetsNow(resource) {
        var lr = S.core.deposits.byTypeRead(resource);
        if (!S.kernel.read.isOk(lr)) return null;
        var out = [];
        var unknown = false;
        for (var i = 0; i < lr.value.length; i++) {
            var j = judge(lr.value[i], resource);
            if (j.fits === null) unknown = true;
            else if (j.fits) out.push({ grid: j.at.grid, amount: j.at.amount, max: j.at.max });
        }
        if (!out.length && unknown) return null;
        out.sort(function (a, b) { return a.grid - b.grid; });
        return out;
    }

    // targets() in the order to fill: the deposits a building draws on first, as
    // units elsewhere wait unused, then the emptiest, then the lowest grid. When
    // the buildings cannot be read, only amount and grid count. This asks every
    // building of the island for its deposit, so call it only when a send is due.
    function ranked(resource) {
        return S.kernel.hostRead.pass(function () {
            var out = targets(resource);
            if (!out || out.length < 2) return out;
            var used = drawnOn();
            out.sort(function (a, b) {
                var ua = used[a.grid] ? 0 : 1;
                var ub = used[b.grid] ? 0 : 1;
                return (ua - ub) || (a.amount - b.amount) || (a.grid - b.grid);
            });
            return out;
        });
    }

    // The deposit grids the buildings of the island draw on, as { <grid>: true }.
    function drawnOn() {
        var out = {};
        var lr = S.core.buildings.nonEmptyListRead();
        if (!S.kernel.read.isOk(lr)) return out;
        for (var i = 0; i < lr.value.length; i++) {
            var g = S.core.buildings.depositGrid(lr.value[i]);
            if (g !== null) out[g] = true;
        }
        return out;
    }

    // The deposit of the resource on the grid, read live: { deposit, unknown }.
    // unknown is true when it was not found but could not be ruled out either.
    function find(resource, grid) {
        var lr = S.core.deposits.byTypeRead(resource, { live: true });
        if (!S.kernel.read.isOk(lr)) return { deposit: null, unknown: true };
        var unknown = false;
        for (var i = 0; i < lr.value.length; i++) {
            var g = S.core.deposits.grid(lr.value[i]);
            if (g === grid) return { deposit: lr.value[i], unknown: false };
            if (!isGrid(g)) unknown = true;
        }
        return { deposit: null, unknown: unknown };
    }

    // The amount of the resource's deposit on the grid, null when unreadable or gone.
    function amountAt(resource, grid) {
        var at = depositRead(find(resource, grid).deposit);
        return at && at.grid === grid && at.name === resource ? at.amount : null;
    }

    function shown(v) { return S.kernel.is.num(v) ? v : '?'; }

    // Puts exactly `units` units on the resource's deposit at the grid, from one
    // stack. The baseline and the send use what the precheck read, so a value
    // unreadable right after it neither stops the send nor leaves it unverified.
    function apply(resource, grid, units) {
        var found = null;
        return {
            label:     'refill ' + units + ' ' + S.core.locale.resNamed(resource) + ' -> deposit ' + grid,
            category:  'buffs',
            timeoutMs: S.core.buffs.BUFF_TIMEOUT_MS,
            retries:   0,
            precheck: function () {
                found = null;
                var off = S.core.zone.homeRefusal();
                if (off) return off;
                if (!isName(resource)) return 'no resource';
                if (!S.kernel.is.finite(units) || units !== Math.floor(units) || !(units > 0)) return 'invalid amount';
                if (!isGrid(grid)) return 'no target grid';
                var r = S.core.buffs.stackRead(TYPE, resource, units);
                if (r.refusal) return r.refusal;
                if (r.stock < units) return 'not enough refill units in stock';
                if (!r.entry) return 'no single stack of ' + units;
                S.core.buildings.invalidate();
                var f = find(resource, grid);
                if (!f.deposit) return f.unknown ? TARGET_UNREADABLE : NO_REFILL;
                var j = judge(f.deposit, resource);
                if (j.fits === null) return TARGET_UNREADABLE;
                if (!j.fits) return NO_REFILL;
                // The deposit answered another grid than it did a moment ago.
                if (j.at.grid !== grid) return TARGET_UNREADABLE;
                found = { stack: r, amount: j.at.amount };
                return null;
            },
            baseline: function () {
                return { amount: found ? found.amount : null, stock: found ? found.stack.stock : null };
            },
            send: function () {
                var r = found ? found.stack : null;
                found = null;
                return S.core.buffs.sendStack(r, grid, units);
            },
            check: function (base) {
                if (!base) return false;
                var is = S.kernel.is;
                var a = amountAt(resource, grid);
                if (is.num(a) && is.num(base.amount) && a > base.amount) return true;
                var n = S.core.buffs.stock(TYPE, resource);
                return is.num(n) && is.num(base.stock) && n < base.stock;
            },
            describe: function (base) {
                return 'deposit ' + shown(base ? base.amount : null) + ' -> ' + shown(amountAt(resource, grid)) +
                    ', stock ' + shown(base ? base.stock : null) + ' -> ' +
                    shown(S.core.buffs.stock(TYPE, resource));
            }
        };
    }

    if (!S.core.deposits) S.core.deposits = {};
    S.core.deposits.refill = {
        TYPE:              TYPE,
        TARGET_UNREADABLE: TARGET_UNREADABLE,
        resourceOf:        resourceOf,
        items:             items,
        stack:             stack,
        targets:           targets,
        ranked:            ranked,
        apply:             apply
    };

}(Steward));
