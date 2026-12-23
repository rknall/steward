/*
 * Orders in the Rarity Provision House for a quest.
 *
 * list.js asks makerOf() for an ordinary item the Provision House does not offer,
 * and work.js hands every order of such a maker to this file: look() what is queued
 * and on its way, batch() how many to ask for, orderDef() the order, lose() to stop.
 * Only the pages PAGES are used, and never for a quest's own item.
 *
 * This building differs from the Provision House in three ways:
 *   - It makes a buff under a name of its own (S.core.production.madeAs), and that
 *     the item then arrives under the buff's name is an assumption until it was seen.
 *     So the first order is one run. Only once one arrived ("proven") an order may
 *     have up to RUNS runs. An unproven one that never arrives stops the item
 *     ("lost"), as another one would cost the goods again.
 *   - Its runs are long and the player keeps his own orders there. Nothing in its
 *     queue is held or cancelled. An order goes behind what is there, past the entry
 *     limit of the type, and none goes out while one of the same item is queued or on
 *     its way. So the automatic row of the building gets its turn between two orders.
 *   - An order can wait longer than the client runs. So what is out is stored.
 *
 * There is one note per item, in the module's stored state (map STORE), read and
 * written through storedState and storeState only: { proven, lost, out, count, star,
 * quest }.
 *   out     an order is queued or on its way, whoever gave it
 *   count   how many items it brings, as last seen in the queue
 *   star    how many the star menu held at the last look, or the least of them since
 *           the order left the queue, so an arrival still shows after some were used
 *   quest   list id of the quest that asked for the order, or for what was lost
 * The note is written before the packet goes out, and only a send that made no host
 * call takes it back. An order found queued without a note, by the player or from
 * before a reload, is noted too.
 *
 * An order that left the queue has arrived when the star menu holds more than star.
 * It is given up after S.core.production.ORDER_LOST_MS, a time that runs only while
 * looks follow each other and starts anew after a reload.
 *
 * lost ends when the player switches the quest off, or its main quest is gone
 * (forget). proven and out never end that way: the order is real.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it this file loads after
 * dashboard.js, list.js and module.js, and before runs.js, settings.js, ui.js and
 * work.js. Every name from another module file is read at call time.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    // The map of the module's stored state the notes are in.
    var STORE = 'rare';
    // Buffs and Deposits, numbered as the pages of the Provision House.
    var PAGES = ['0', '2'];
    // The most runs of one order, once an order was seen to arrive.
    var RUNS = 5;

    // Precheck refusal for a passing read fault, so it is tried again soon.
    var UNREADABLE = S.kernel.read.readRefusal('queue or stock of the item unreadable');

    // Item -> { since, last }, the first and the latest look of the run that found an
    // order neither queued nor arrived. Memory only.
    var missing = {};
    // Item -> list id of the quest that asked last. Memory only.
    var askers = {};

    function P() { return S.core.production; }

    function has(o, k) { return S.kernel.is.has(o, k); }

    // ---- The maker -------------------------------------------------------------

    // The maker of an ordinary item as S.modules.quests.makerOf answers it: false when
    // the Rarity Provision House does not make it on one of PAGES, null while that
    // cannot be read.
    function makerOf(item) {
        var made = P().madeAs(P().QUEUE_RARE, item);
        if (!made) return made;
        if (made.page === null) return null;
        return PAGES.indexOf(made.page) >= 0 ? { type: P().QUEUE_RARE, order: made.order, rare: true } : false;
    }

    // The titles of PAGES as the game shows them, for a text: 'A and B'.
    function pagesText() {
        return PAGES.map(function (page) { return S.kernel.text.plain(P().buffPageTitle(page)); }).join(' and ');
    }

    // The profile of a production type for the planner. The entry limit of this building
    // does not count, as its orders go behind those of the player.
    function profile(type) {
        var p = P().profile(type);
        if (p && type === P().QUEUE_RARE) p.maxEntries = null;
        return p;
    }

    // ---- Notes -----------------------------------------------------------------

    var EMPTY = { proven: false, lost: false, out: false, count: 0, star: 0, quest: null };

    // A new note with these fields changed.
    function changed(note, fields) {
        var out = {};
        for (var k in EMPTY) {
            if (has(EMPTY, k)) out[k] = has(fields, k) ? fields[k] : note[k];
        }
        return out;
    }

    // A stored note with every field of the right kind.
    function readNote(stored) {
        var fields = {};
        for (var k in EMPTY) {
            if (!has(EMPTY, k) || !S.kernel.is.plainObject(stored) || !has(stored, k)) continue;
            if (k === 'quest' || typeof stored[k] === typeof EMPTY[k]) fields[k] = stored[k];
        }
        return changed(EMPTY, fields);
    }

    function noteOf(item) {
        var notes = S.modules.quests.storedState(STORE);
        return readNote(has(notes, item) ? notes[item] : null);
    }

    // Stores the note with these fields changed; false when that failed.
    function store(item, note, fields) {
        var next = changed(note, fields);
        for (var k in EMPTY) {
            if (has(EMPTY, k) && next[k] !== note[k]) return S.modules.quests.storeState(STORE, item, next);
        }
        return true;
    }

    // Both names of an item for a log line.
    function named(item, order) {
        return S.core.locale.resNamed(item) + ', ordered as ' + order + ' in the Rarity Provision House';
    }

    // ---- What is queued and on its way -----------------------------------------

    // Whether the order of an item was missed for its whole time.
    function isOverdue(item) {
        var now = S.kernel.now();
        var gap = S.modules.quests.work.lookGapMs();
        var run = has(missing, item) ? missing[item] : null;
        if (run === null || now - run.last > gap) run = { since: now, last: now };
        run.last = now;
        missing[item] = run;
        return now - run.since >= P().ORDER_LOST_MS;
    }

    // Brings the note of an item in line with queue and star menu. Answers { queued,
    // way }: the items queued, and those in neither place yet; both null, with nothing
    // changed, when one of the two cannot be read.
    function look(entry, item, maker) {
        askers[item] = entry.id;
        var queued = P().queuedItemsIn(maker.type, maker.order);
        var stock = P().madeStock(item);
        if (queued === null || stock === null) return { queued: null, way: null };
        var note = noteOf(item);
        if (queued > 0) {
            delete missing[item];
            store(item, note, { out: true, count: queued, star: stock, quest: note.out ? note.quest : entry.id });
            return { queued: queued, way: 0 };
        }
        if (!note.out) return { queued: 0, way: 0 };
        if (stock > note.star) {
            delete missing[item];
            store(item, note, { out: false, proven: true });
            if (!note.proven) S.kernel.log('quests', named(item, maker.order) + ': the first order arrived');
            return { queued: 0, way: 0 };
        }
        if (isOverdue(item)) {
            delete missing[item];
            store(item, note, { out: false });
            if (!note.proven) lose(item, 'ordered, but not seen to arrive');
            return { queued: 0, way: 0 };
        }
        store(item, note, { star: Math.min(note.star, stock) });
        return { queued: 0, way: note.count };
    }

    // Stops the orders of an item, until forget().
    function lose(item, why) {
        var note = noteOf(item);
        if (note.lost) return;
        store(item, note, { lost: true, quest: has(askers, item) ? askers[item] : note.quest });
        var maker = makerOf(item);
        S.kernel.warn('quests', named(item, maker ? maker.order : '?') + ': ' + why +
            '. No more is ordered until the quest is switched off and on');
    }

    // Allows orders again of what was lost for the quest with this list id.
    function forget(id) {
        var notes = S.modules.quests.storedState(STORE);
        for (var item in notes) {
            if (!has(notes, item)) continue;
            var note = readNote(notes[item]);
            if (note.lost && note.quest === id) store(item, note, { lost: false });
        }
    }

    // ---- The order -------------------------------------------------------------

    // How many items to ask for in one order when n are missing: 0 while the item is
    // lost, null when the yield of a run cannot be read.
    function batch(item, maker, n) {
        var note = noteOf(item);
        if (note.lost) return 0;
        var per = P().yieldIn(maker.type, maker.order);
        return per === null ? null : Math.min(n, per * (note.proven ? RUNS : 1));
    }

    // Def of one order of this many runs, with its note.
    function orderDef(entry, item, maker, runs) {
        var def = P().orderIn(maker.type, maker.order, runs, { behind: true });
        var precheck = def.precheck;
        var send = def.send;
        var out = null;

        def.precheck = function () {
            var queued = P().queuedItemsIn(maker.type, maker.order);
            var stock = P().madeStock(item);
            var per = P().yieldIn(maker.type, maker.order);
            if (queued === null || stock === null || per === null) return UNREADABLE;
            var note = noteOf(item);
            if (note.lost) return 'an earlier order did not count or arrive';
            if (queued > 0) return 'already queued';
            if (note.out) return 'an earlier order is on its way';
            out = { out: true, count: runs * per, star: stock, quest: entry.id };
            return precheck();
        };

        def.send = function (base) {
            var was = noteOf(item);
            // Without the note a reload would order the same again.
            if (!store(item, was, out)) return S.core.actions.NOT_SENT;
            delete missing[item];
            var sent = send(base);
            if (sent === S.core.actions.NOT_SENT) store(item, noteOf(item), was);
            else if (!was.proven) S.kernel.log('quests', named(item, maker.order) + ': first order, one at a time until it arrives');
            return sent;
        };
        return def;
    }

    S.modules.quests.rare = {
        PAGES:     PAGES,
        RUNS:      RUNS,
        makerOf:   makerOf,
        pagesText: pagesText,
        profile:   profile,
        look:      look,
        lose:      lose,
        forget:    forget,
        batch:     batch,
        orderDef:  orderDef
    };

}(Steward));
