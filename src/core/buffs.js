/*
 * Buff inventory and buff actions.
 *
 * Reads the star-menu buff stock (including adventure maps) and the buff
 * definitions, and builds the action defs that apply a buff (speed, camp,
 * population, building production buffs) or start an adventure map or a quest.
 * A def is run with S.core.actions.attempt. Adventure items (a buff applied
 * to a grid on the island) and the quest targets of a buff are here too. Every
 * reader reports an unreadable host as null, and a def treats null as not
 * observed: an unreadable stock never counts as
 * "the stock dropped". Inside a host-read pass (S.kernel.hostRead) the star
 * menu and the target table are read once; buildingBuffCandidates and
 * speedBuffs read them once per call even outside a pass, and the action defs
 * always read live, except that an adventure item sends the entry its
 * precheck read. A unique id with no integer parts gets a fresh read and one
 * more call of GetUniqueId; an entry still bad after it goes to
 * S.kernel.probe, which writes a rate-limited dump of the value and its entry
 * so the odd shape can be read instead of guessed. A send never forwards the
 * read id: it sends an id freshly built from its parts
 * (S.core.packets.freshUid).
 * An unreadable stock at a precheck is the registered read refusal
 * STOCK_UNREADABLE, so a caller retries instead of counting a failure. An item
 * that is sent only once (questStart, core/effectbuffs apply) goes through
 * itemRead: when its unique id is bad the menu is read once more, and an id
 * that stays bad is the read refusal UID_UNREADABLE. The parts of the id and
 * the stock of that one read serve the send and the baseline too, since a value
 * good in the precheck can read as junk a moment later. An item bound to a
 * resource, or sent with an amount (core/deposits/refill), goes the same way
 * through the general forms stackRead and sendStack.
 */

(function (S) {

    // The only place the speed-buff name prefix exists.
    var SPEED_BUFF_PREFIX = 'GeneralSpeedBuff_';

    // Zone-wide buffs a template may apply when an adventure starts, besides a
    // horseshoe: the one list, in the order the dialog offers them. Each is
    // sent like a speed buff (grid 0) and only when it is in stock. A new
    // entry here is all it takes to offer another buff.
    var START_BUFFS = [
        { name: 'PropagationBuff_AdventureZoneTravelBoost_BlackTree', label: 'Black Vortex' },
        { name: 'PropagationBuff_AdventureZoneTravelBoost_DoggyBag', label: 'Doggy Bag' }
    ];

    // Star-menu type of adventure maps; the entry's resource is the adventure
    // name. The only place this type name exists.
    var ADVENTURE_MAP_TYPE = 'Adventure';

    // Star-menu type prefix of the items that start a quest; the rest of the
    // name is the quest's own. The only place this prefix exists.
    var QUEST_START_PREFIX = 'QuestStart_';

    // Wire values of the buff action (61): the player's own island grid and the
    // zone-wide target of a speed buff. 8825 and 0 are what the client's own buff
    // UI sends; they exist only here. The population resource name is read from
    // S.core.resources.POPULATION at call time, since that file loads after
    // this one.
    var PLAYER_GRID = 8825;
    var ZONE_GRID = 0;
    // Star-menu type of every resource-adding item, population included: the
    // stack carries any resource, so this is not a population-only type. The
    // only copy of the literal; other files read it from S.core.buffs.
    var ADD_RESOURCE_TYPE = 'AddResource';
    // A precheck refusal that only means the star menu could not be read: nothing
    // went out, and a later look may read. Registered as a read refusal so a
    // caller retries instead of counting a failure.
    var STOCK_UNREADABLE = S.kernel.read.readRefusal('buff stock unreadable');
    // The same for an item in stock whose unique id could not be read.
    var UID_UNREADABLE = S.kernel.read.readRefusal('item id unreadable');

    // How long a buff action watches for its effect. Callers read it as
    // S.core.buffs.BUFF_TIMEOUT_MS so the window is never copied.
    var BUFF_TIMEOUT_MS = 15000;
    // A camp buff has no retry, so it gets the window of a send and a retry.
    var CAMP_TIMEOUT_MS = 2 * BUFF_TIMEOUT_MS;

    // GetBuffType() of a buff that boosts the production of one building.
    // Zone (8), skin (4) and military (1) buffs also name buildings as their
    // target but are not production buffs, so only this type is offered.
    var PRODUCTION_BUFF_TYPE = 0;

    // GetBuffType() of a timed buff on the whole zone. It names the building
    // it helps as its target, but the game keeps it on the zone.
    var ZONE_BUFF_TYPE = 8;

    // The zone buffs a production row may use. Which building offers one comes
    // from the target in its definition: the Engineering Manual names
    // SiegeWorkshop. Every other zone buff stays not offered.
    var QUEUE_ZONE_BUFFS = ['ProvisionerBuffArtificerStudy1'];

    // GetBuffType() of an item that acts at once and is then gone: it never
    // stays on the building, so the building needs no free buff slot and shows
    // no running buff afterwards.
    var INSTANT_BUFF_TYPE = 2;

    // Target-description token that stands for every workyard, which covers
    // every mine and mason, industrial (Epic*) mines included (confirmed in
    // game).
    var WORKYARD_TARGET = 'Workyard';

    // Host definition that resolves a buff's target group to building names.
    var TARGET_GROUPS_DEF = 'BuffSystem.cBuffDefinition';
    var MAP_TIMEOUT_MS = 30000;

    // Raw star-menu entries { type, resource, amount, uid, parts } where uid is
    // the host's unique-id object as read and parts its integer parts as plain
    // numbers (null when it has none); a send builds a fresh id from such
    // parts. null means
    // the player or the menu could not be read, so callers can tell "no buffs"
    // from "unreadable". An item whose type or amount read failed carries
    // bad = true (typeBad when it was the type), so an entry caught mid-update
    // is not taken for an empty stock. uidBad marks an entry whose unique id
    // has no integer parts, even after its second call: it keeps its amount in the stock, but is never
    // chosen as a usable entry. Inside a host-read pass the menu is read once
    // and the list is shared, so no caller may change it or its items.
    function readEntries() {
        return S.kernel.hostRead.cached('buffs.readEntries', readEntriesNow);
    }

    // Star-menu reads that returned a list, how many of them held at least
    // one uidBad entry, and how many unique id reads needed a second call; the
    // probe dump carries them so a dump says how rare the odd value is.
    // probing stops a probe from starting another one.
    var uidReads = 0;
    var uidBadReads = 0;
    var uidRecalls = 0;
    var probing = false;

    // An entry's unique id as { uid, err, recalled }. GetUniqueId is read and
    // called; when its value has no integer parts the member is read again and
    // the fresh value called once more, because a junk first value has been
    // seen to come back good on the next call, and the bridge can hand back a
    // member that fails at the call itself. err is the throw of the call that
    // gave uid, or the "not a function" text when the member is gone on the
    // re-read.
    function readUid(b) {
        var member = 'GetUniqueId';
        var f = S.kernel.hostRead.fn(b, member);
        if (!f) return { uid: null, err: member + ' is not a function', recalled: false };
        var uid = null;
        var err = null;
        try { uid = f.call(b); } catch (e1) { uid = null; err = e1; }
        if (S.core.packets.uidParts(uid)) return { uid: uid, err: null, recalled: false };
        // Read the member afresh: a value that failed at the call fails the same
        // way when called again.
        var again = S.kernel.hostRead.fn(b, member);
        if (!again) return { uid: null, err: member + ' is not a function', recalled: true };
        err = null;
        try { uid = again.call(b); } catch (e2) { uid = null; err = e2; }
        return { uid: uid, err: err, recalled: true };
    }

    function readEntriesNow() {
        try {
            if (typeof game === 'undefined' || !game.gi || !game.gi.mCurrentPlayer) return null;
            // One read of the member: the bridge can show it as a function and
            // then as undefined on the next read.
            var vec = S.kernel.hostRead.call(game.gi.mCurrentPlayer, 'getAvailableBuffs_vector');
            if (!vec) return null;
            var out = [];
            var arr = S.kernel.hostRead.list(vec);
            // A value that is no list is unreadable, not an empty menu: an empty
            // menu would read as a stock of 0.
            if (!arr) return null;
            var firstBad = null;
            var badCount = 0;
            for (var i = 0; i < arr.length; i++) {
                var b = arr[i];
                // Kept in a local, not on the item: items are shared and
                // their shape is fixed.
                var uidErr = null;
                var item = { type: '', resource: '', amount: 0, uid: null, parts: null, bad: false, typeBad: false, uidBad: false };
                try {
                    var ty = b.GetType();
                    if (typeof ty === 'string') item.type = ty; else item.typeBad = true;
                } catch (e1) { item.typeBad = true; }
                try { item.resource = b.GetResourceName_string(); } catch (e2) { /* leave default */ }
                try {
                    var am = b.amount;
                    if (typeof am === 'number' && isFinite(am)) item.amount = am; else item.bad = true;
                } catch (e3) { item.bad = true; }
                if (item.typeBad) item.bad = true;
                var ru = readUid(b);
                item.uid = ru.uid;
                uidErr = ru.err;
                if (ru.recalled) uidRecalls++;
                // Set even when the read threw: the uid then stays null. bad is
                // left alone, so the stock readers still count this entry.
                item.parts = S.core.packets.uidParts(item.uid);
                item.uidBad = !item.parts;
                if (item.uidBad) {
                    badCount++;
                    if (!firstBad) firstBad = { b: b, item: item, err: uidErr, index: i };
                }
                out.push(item);
            }
            uidReads++;
            if (firstBad) {
                uidBadReads++;
                if (!probing) probeBadUid(firstBad, out.length, badCount);
            }
            return out;
        } catch (e) {
            S.kernel.warn('buffs', 'inventory() threw:', e);
            return null;
        }
    }

    // Hands the first entry of a read that stayed uidBad after its second
    // call to the kernel probe. The context function runs only when a dump is
    // due, so the extra GetUniqueId call
    // and the extra menu read happen at most once per probe interval. It
    // never touches the list the read returns, and nothing here may throw
    // into the read.
    function probeBadUid(first, entries, badCount) {
        try {
            probing = true;
            try {
                S.kernel.probe.record('buffs.star-uid', first.item.uid, {
                    category: 'buffs',
                    label: 'star-menu uid probe',
                    prefix: 'uidprobe',
                    zone: S.core.zone.id(),
                    context: function () {
                        var b = first.b;
                        var it = first.item;
                        var getType;
                        try { getType = typeof b.GetUniqueId; } catch (eg) { getType = 'threw'; }
                        var second;
                        try { second = S.kernel.probe.snapshot(b.GetUniqueId()); } catch (es) { second = { error: String(es) }; }
                        return {
                            entryClass: S.kernel.reflect.className(b),
                            getUniqueIdType: getType,
                            type: it.type,
                            resource: it.resource,
                            amount: it.amount,
                            typeBad: it.typeBad,
                            bad: it.bad,
                            uidError: first.err === null ? null : String(first.err),
                            secondRead: second,
                            reread: rereadUid(it.type, it.resource),
                            index: first.index,
                            badInRead: badCount,
                            entriesInRead: entries,
                            session: { reads: uidReads, badReads: uidBadReads, recalls: uidRecalls }
                        };
                    }
                });
            } finally {
                probing = false;
            }
        } catch (e) { /* the probe only observes; the read stands */ }
    }

    // One fresh read of the star menu, straight from the host: never through
    // readEntries (whose list a host-read pass shares) and never forgetting
    // the pass memo. Tells whether a new read of the same entry, with its
    // second call when needed, gives a unique id with integer parts.
    function rereadUid(type, resource) {
        try {
            var vec = S.kernel.hostRead.call(game.gi.mCurrentPlayer, 'getAvailableBuffs_vector');
            var arr = S.kernel.hostRead.list(vec) || [];
            for (var i = 0; i < arr.length; i++) {
                var ty = null, res = null;
                try { ty = arr[i].GetType(); } catch (e1) { /* not a match */ }
                try { res = arr[i].GetResourceName_string(); } catch (e2) { /* not a match */ }
                if (ty !== type || res !== resource) continue;
                var r = readUid(arr[i]);
                return {
                    found: true,
                    index: i,
                    entries: arr.length,
                    uid: r.err !== null ? { error: String(r.err) } : S.kernel.probe.snapshot(r.uid),
                    uidOk: !!S.core.packets.uidParts(r.uid),
                    recalled: r.recalled
                };
            }
            return { found: false, index: -1, entries: arr.length };
        } catch (e) {
            return { error: String(e) };
        }
    }

    // null while the star menu cannot be read, so an unreadable menu never
    // looks like an empty stock.
    function inventory() {
        var raw = readEntries();
        if (!raw) return null;
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var key = '';
            try { key = S.core.packets.uidKey(raw[i].uid) || ''; } catch (e) { /* leave default */ }
            // bad is passed on, so a consumer never takes an entry caught
            // mid-update for a real amount.
            out.push({ type: raw[i].type, resource: raw[i].resource, amount: raw[i].amount, uid: key, bad: raw[i].bad });
        }
        return out;
    }

    // The same as entryAtLeast with no minimum, so empty entries are skipped.
    function entry(type, resource) {
        return entryAtLeast(type, resource, 0);
    }

    // Whether an entry read for the given type makes the result unknown: it
    // could not be read fully, and either its type is unknown or it is this
    // type. Readers return null then, rather than a value that silently
    // misses it.
    function unreadableAs(e, type) {
        return e.bad && (e.typeBad || e.type === type);
    }

    // Stock of exactly this type and resource ('' = not bound to a resource):
    // a number, or null when the menu cannot be read. The map stock of an
    // adventure is stock(ADVENTURE_MAP_TYPE, name).
    function stock(type, resource) {
        var raw = readEntries();
        return raw ? stockIn(raw, type, resource) : null;
    }

    // stock() over a list already read, so a caller that needs the stock and
    // an entry can take both from one read.
    function stockIn(raw, type, resource) {
        var res = resource || '';
        var sum = 0;
        for (var i = 0; i < raw.length; i++) {
            if (unreadableAs(raw[i], type)) return null;
            if (raw[i].type === type && (raw[i].resource || '') === res) sum += (raw[i].amount || 0);
        }
        return sum;
    }

    // Whether the zone buff manager says this buff is running; null when the
    // manager is missing or the call throws.
    function isRunning(name) {
        try {
            var mgr = game.gi.mZoneBuffManager;
            // One read: a member gone after a separate check would answer
            // false instead of unknown.
            var f = S.kernel.hostRead.fn(mgr, 'isBuffRunning');
            if (!f) return null;
            return !!f.call(mgr, name);
        } catch (e) {
            return null;
        }
    }

    // First in-stock entry of exactly this type and resource ('' = not bound
    // to a resource) holding at least `amount`; null when there is none or the
    // menu cannot be read. One buff action spends one entry, so a split stock
    // cannot cover a larger amount. The entry is returned with its uid object.
    function entryAtLeast(type, resource, amount) {
        var raw = readEntries();
        return raw ? entryIn(raw, type, resource, amount) : null;
    }

    // entryAtLeast() over a list already read. Never returns a uid-bad entry.
    function entryIn(raw, type, resource, amount) {
        return matchIn(raw, type, resource, amount, false);
    }

    // The entry a send uses: a usable one first, else a uid-bad one. The
    // uid-bad entry is returned on purpose, so the send refuses it with a
    // warning instead of the def reading it as no stock.
    function pickIn(raw, type, resource, amount) {
        return matchIn(raw, type, resource, amount, false) || matchIn(raw, type, resource, amount, true);
    }

    function matchIn(raw, type, resource, amount, uidBad) {
        var res = resource || '';
        for (var i = 0; i < raw.length; i++) {
            if (!raw[i].bad && raw[i].type === type && (raw[i].resource || '') === res &&
                raw[i].amount > 0 && raw[i].amount >= amount && !!raw[i].uidBad === uidBad) return raw[i];
        }
        return null;
    }

    // pickIn() over a fresh read.
    function pick(type, resource, amount) {
        var raw = readEntries();
        return raw ? pickIn(raw, type, resource, amount) : null;
    }

    // What a precheck needs to send from the entries of this type and resource
    // ('' = not bound to a resource), as { refusal, stock, entry }: refusal is
    // the read refusal when the stock or the unique id cannot be read, else
    // null; stock is the sum over all entries; entry is the one to send, null
    // when no single one holds at least `amount`. An odd id is mostly gone on the
    // next read of the menu, so a bad one gets one more read here, before anything
    // goes out. That read skips the memo of a host-read pass, which would give the
    // same list.
    // The caller keeps the result for its baseline (stock) and its send
    // (sendStack), so nothing is read again between the precheck and the packet.
    function stackRead(type, resource, amount) {
        var r = stackFrom(readEntries(), type, resource, amount);
        return r.refusal === UID_UNREADABLE ? stackFrom(readEntriesNow(), type, resource, amount) : r;
    }

    function stackFrom(raw, type, resource, amount) {
        var n = raw ? stockIn(raw, type, resource) : null;
        if (!isNum(n)) return { refusal: STOCK_UNREADABLE, stock: null, entry: null };
        var e = pickIn(raw, type, resource, amount);
        if (e && e.uidBad) return { refusal: UID_UNREADABLE, stock: n, entry: null };
        return { refusal: null, stock: n, entry: e };
    }

    // stackRead for one item that is not bound to a resource.
    function itemRead(item) {
        return stackRead(item, '', 0);
    }

    // The parts of the entry's unique id, or null with a warning when it has
    // none, so nothing is sent.
    function uidUsable(e, label) {
        return S.core.packets.uidOk('buffs', label, 'star-menu uid', e.uid);
    }

    // The one place the buff packet is sent: true when sent, false when the
    // host call failed, NOT_SENT when nothing went out (no entry, its unique
    // id has no parts, or no fresh id could be built), so the caller tries
    // again after a fresh read instead of counting a failed send. parts is
    // optional: a burst passes the parts it read once for all its sends, and
    // sendStack those of the precheck. The read uid is never sent; each send gets
    // an id freshly built from parts.
    function sendEntry(e, grid, amount, parts) {
        if (!e) {
            S.kernel.warn('buffs', 'buff -> ' + grid + ': not sent, no star-menu entry');
            return S.core.actions.NOT_SENT;
        }
        var label = 'buff ' + e.type + (e.resource ? ' (' + e.resource + ')' : '') + ' -> ' + grid;
        var p = parts || uidUsable(e, label);
        if (!p) return S.core.actions.NOT_SENT;
        var uid = S.core.packets.freshUid('buffs', label, p);
        if (!uid) return S.core.actions.NOT_SENT;
        return S.core.packets.sendAction(61, 0, grid, amount, uid) === true;
    }

    // Sends `amount` from the stackRead() result of the precheck. The id is built
    // from the parts taken in that read, never from the host's id object, which
    // can read as junk by now.
    function sendStack(r, grid, amount) {
        var e = r ? r.entry : null;
        return sendEntry(e, grid, amount, e ? e.parts : null);
    }

    // sendStack for one item. The amount on the wire is 0; one send uses one item.
    function sendItem(r, grid) {
        return sendStack(r, grid, 0);
    }

    // Sends one buff of this type and resource to a grid: true when sent,
    // false when the packet could not be sent, NOT_SENT when no entry is in
    // stock or its unique id is unusable.
    function send(type, resource, grid, amount) {
        return sendEntry(pick(type, resource, 0), grid, amount);
    }

    // Plain buffs only: entries bound to a resource are a different stock.
    // A number, or null when the menu or an entry that may be this stock
    // cannot be read, so a view can show unknown instead of an empty stock.
    function amount(type) {
        return stock(type, '');
    }

    // Adventure maps per adventure name. Runs on the menu's status tick, so
    // it stays silent ({}) while the game is not loaded. null means the menu
    // or an entry that may be a map cannot be read, never "no maps".
    function mapCounts() {
        try {
            if (typeof game === 'undefined' || !game.gi || !game.gi.mCurrentPlayer) return {};
        } catch (e) {
            return {};
        }
        var raw = readEntries();
        if (!raw) return null;
        var out = {};
        for (var i = 0; i < raw.length; i++) {
            if (unreadableAs(raw[i], ADVENTURE_MAP_TYPE)) return null;
            if (raw[i].type !== ADVENTURE_MAP_TYPE || !raw[i].resource) continue;
            var name = raw[i].resource;
            out[name] = (out[name] || 0) + (raw[i].amount || 0);
        }
        return out;
    }

    function definedNames(prefix) {
        var out = [];
        try {
            var map = game.def('global').map_BuffName_BuffDefinition;
            if (map) {
                for (var k in map) {
                    if (typeof k === 'string' && k.indexOf(prefix) === 0) out.push(k);
                }
            }
        } catch (e) { /* not enumerable */ }
        return out;
    }

    function isSpeedBuff(name) {
        return typeof name === 'string' && name.indexOf(SPEED_BUFF_PREFIX) === 0;
    }

    function isStartBuff(name) {
        for (var i = 0; i < START_BUFFS.length; i++) {
            if (START_BUFFS[i].name === name) return true;
        }
        return false;
    }

    // The start buffs with their stock (null when unreadable) and label.
    function startBuffs() {
        return S.kernel.hostRead.pass(function () {
            var out = [];
            for (var i = 0; i < START_BUFFS.length; i++) {
                var name = START_BUFFS[i].name;
                var shown = S.core.locale.known('RES', name);
                out.push({
                    name:   name,
                    amount: amount(name),
                    label:  shown || START_BUFFS[i].label
                });
            }
            return out;
        });
    }

    function effectText(name) {
        var t = S.core.locale.text('DES', name);
        var cut = t.indexOf('Target');
        if (cut !== -1) t = t.substring(0, cut);
        return t.replace(/^\s+|\s+$/g, '');
    }

    // Every defined or stocked speed buff with its amount (null when
    // unreadable). One read pass per call, so all amounts come from the same
    // star-menu read.
    function speedBuffs() {
        return S.kernel.hostRead.pass(speedBuffsNow);
    }

    function speedBuffsNow() {
        var names = definedNames(SPEED_BUFF_PREFIX);
        // An unreadable menu still lists the defined names; amount() then
        // reports each as null.
        var inv = inventory() || [];
        var i;
        for (i = 0; i < inv.length; i++) {
            if (isSpeedBuff(inv[i].type) && names.indexOf(inv[i].type) === -1) names.push(inv[i].type);
        }
        names.sort();
        var out = [];
        for (i = 0; i < names.length; i++) {
            out.push({
                name:   names[i],
                amount: amount(names[i]),
                label:  S.core.locale.res(names[i]),
                effect: effectText(names[i])
            });
        }
        return out;
    }

    function isNum(v) { return S.kernel.is.num(v); }

    // The host's population resource name, owned by core/resources.js.
    function populationResource() { return S.core.resources.POPULATION; }

    // A zone-wide buff, so it targets grid 0. Verified by the buff running or
    // by the stock dropping below the baseline.
    function zoneWide(name, kind, allowed, refusal) {
        return {
            label:     kind + ' ' + S.core.locale.resNamed(name),
            category:  'buffs',
            timeoutMs: BUFF_TIMEOUT_MS,
            precheck: function () {
                if (!allowed(name)) return refusal;
                var n = stock(name, '');
                if (!isNum(n)) return STOCK_UNREADABLE;
                if (!(n > 0)) return 'no buff in stock';
                if (isRunning(name) === true) return 'buff already running';
                return null;
            },
            baseline: function () { return { stock: stock(name, '') }; },
            send: function () { return send(name, '', ZONE_GRID, 0); },
            check: function (base) {
                if (isRunning(name) === true) return true;
                var n = stock(name, '');
                return !!base && isNum(base.stock) && isNum(n) && n < base.stock;
            }
        };
    }

    function speed(name) {
        return zoneWide(name, 'speed buff', isSpeedBuff, 'not a speed buff');
    }

    // Start buff: a zone-wide buff of START_BUFFS, applied like a speed buff.
    function startBuff(name) {
        return zoneWide(name, 'start buff', isStartBuff, 'not a start buff');
    }

    // Camp buff: sent to the grid of the camp it is meant for, never to the
    // player grid. Verified by the stock dropping below the baseline.
    // Never sent twice: a second buff on a camp the first one already hit
    // makes the client fail and close (#63). In place of a retry the stock is
    // watched for CAMP_TIMEOUT_MS, the time a send and its retry had. The
    // camp is checked in the precheck, right before the only send. As with
    // an adventure item, the star menu is read once in the precheck and the
    // send uses that entry; with no usable entry nothing goes out (NOT_SENT).
    function camp(name, grid) {
        var found = null;
        return {
            label:     'camp buff ' + S.core.locale.resNamed(name) + ' -> ' + grid,
            category:  'buffs',
            timeoutMs: CAMP_TIMEOUT_MS,
            retries:   0,
            precheck: function () {
                if (!isNum(grid) || !(grid > 0)) return 'no target grid';
                found = null;
                var raw = readEntries();
                var n = raw ? stockIn(raw, name, '') : null;
                if (!isNum(n)) return STOCK_UNREADABLE;
                if (!(n > 0)) return 'no buff in stock';
                S.core.buildings.invalidate();
                var b = S.core.buildings.byGrid(grid);
                if (!b || !S.core.buildings.isEnemy(b)) return 'no enemy building at grid';
                found = pickIn(raw, name, '', 0);
                return null;
            },
            baseline: function () { return { stock: stock(name, '') }; },
            send: function () {
                var e = found;
                found = null;
                if (!e) {
                    S.kernel.warn('buffs', 'camp buff ' + name + ' -> ' + grid + ': not sent, no usable star-menu entry');
                    return S.core.actions.NOT_SENT;
                }
                return sendEntry(e, grid, 0);
            },
            check: function (base) {
                var n = stock(name, '');
                return !!base && isNum(base.stock) && isNum(n) && n < base.stock;
            }
        };
    }

    // Host definition of a buff name, or null when it is missing or the
    // definition map cannot be read.
    function defOf(name) {
        try {
            var map = game.def('global').map_BuffName_BuffDefinition;
            return (map && map[name]) || null;
        } catch (e) { return null; }
    }

    // Target names of a buff definition (its target description is a comma
    // list), or null when they could not be read: definition or method missing,
    // a throw, or a text that is no string. [] is a readable "names nothing".
    function targetsRead(name) {
        try {
            var text = defOf(name).GetTargetDescription_string();
            if (typeof text !== 'string') return null;
            var out = [];
            var parts = text.split(',');
            for (var i = 0; i < parts.length; i++) {
                var p = parts[i].replace(/^\s+|\s+$/g, '');
                if (p) out.push(p);
            }
            return out;
        } catch (e) { return null; }
    }

    // targetsRead for callers whose targets only widen a match, so any failure
    // is [].
    function targetsOf(name) {
        return targetsRead(name) || [];
    }

    // Target group of a buff definition, trimmed: '' when it has none, null
    // when it could not be read.
    function groupRead(name) {
        try {
            var g = defOf(name).GetTargetGroup_string();
            return typeof g === 'string' ? g.replace(/^\s+|\s+$/g, '') : null;
        } catch (e) { return null; }
    }

    // groupRead with '' for a failure too.
    function groupOf(name) {
        return groupRead(name) || '';
    }

    // Whether the host puts this building in the target group; null when the
    // group container is missing, throws or gives no answer. No group is a
    // readable false.
    function groupContains(group, buildingName) {
        if (!group) return false;
        try {
            var v = game.def(TARGET_GROUPS_DEF).targetGroups.groupContains(group, buildingName);
            return v === undefined || v === null ? null : !!v;
        } catch (e) { return null; }
    }

    // GetBuffType() of a buff definition as a number; null when the
    // definition or the method is missing or throws. The only reader of it.
    function buffTypeOf(name) {
        try {
            var v = S.kernel.hostRead.call(defOf(name), 'GetBuffType', null, null);
            return isNum(v) ? v : null;
        } catch (e) { return null; }
    }

    // The resource a buff definition is bound to, '' when it names none; null when
    // the definition or the method is missing, throws or gives no string. The
    // only reader of it.
    function definedResource(name) {
        try {
            var v = S.kernel.hostRead.call(defOf(name), 'GetResourceName_string', null, null);
            return typeof v === 'string' ? v : null;
        } catch (e) { return null; }
    }

    // Whether the client books a produced item of this name into the storehouse
    // and not into the star menu; null when that cannot be read. An item without
    // a definition is never booked that way. The bridge can drop a member for one
    // read, so a definition counts as absent only when the names of the map can be
    // listed and this one is not among them.
    function instantOnProduce(name) {
        try {
            var def = defOf(name);
            if (def) {
                var v = S.kernel.hostRead.call(def, 'isAllowInstantApplyOnProduce', null, null);
                return typeof v === 'boolean' ? v : null;
            }
            var names = definedNames('');
            return names.length && names.indexOf(name) === -1 ? false : null;
        } catch (e) { return null; }
    }

    // Every defined buff and every inventory type with a definition, each as
    // { name, targets, group }. Inventory types without a definition are left
    // out, since their targets cannot be checked. Reading the target
    // description of every definition is the costly part of a candidate
    // lookup, so inside a host-read pass it is done once for all buildings;
    // the table is shared and must not be changed.
    function targetTable() {
        return S.kernel.hostRead.cached('buffs.targetTable', targetTableNow);
    }

    function targetTableNow() {
        var names = definedNames('');
        var inv = inventory() || [];
        var i;
        for (i = 0; i < inv.length; i++) {
            if (inv[i].type && names.indexOf(inv[i].type) === -1) names.push(inv[i].type);
        }
        var out = [];
        for (i = 0; i < names.length; i++) {
            if (!defOf(names[i])) continue;
            out.push({ name: names[i], targets: targetsOf(names[i]), group: groupOf(names[i]) });
        }
        return out;
    }

    // groupContains, shared across the buildings of one host-read pass. The
    // null of a failed read is kept.
    function groupHas(group, buildingName) {
        return S.kernel.hostRead.cached('buffs.groupContains|' + group + '|' + buildingName, function () {
            return groupContains(group, buildingName);
        });
    }

    // How a buff's definition reaches this building: 'name', 'workyard' (the
    // Workyard token, only for a workyard), 'group' or null. The one place
    // this rule exists, shared by the candidate scan, the single-name match and
    // reaches. An unreadable group is no match, so it never widens what a buff
    // may target.
    function viaOf(targets, group, buildingName, workyard) {
        if (targets.indexOf(buildingName) !== -1) return 'name';
        if (workyard && targets.indexOf(WORKYARD_TARGET) !== -1) return 'workyard';
        if (groupHas(group, buildingName) === true) return 'group';
        return null;
    }

    // Whether the definition of this item names this building or its group:
    // true, false, or null when that could not be read. A match stands even
    // when another part was unreadable; without one, any unreadable part leaves
    // the answer open. The pass makes the rule and the null test below see the
    // same group read, and lets a caller's own pass judge many buildings on one
    // read of the definition. workyard true lets the Workyard token match too;
    // the caller then has to know that the building is a workyard.
    function reaches(name, buildingName, workyard) {
        if (typeof buildingName !== 'string' || !buildingName) return null;
        return S.kernel.hostRead.pass(function () {
            var targets = S.kernel.hostRead.cached('buffs.targetsRead|' + name, function () { return targetsRead(name); });
            var group = S.kernel.hostRead.cached('buffs.groupRead|' + name, function () { return groupRead(name); });
            if (viaOf(targets || [], group || '', buildingName, workyard === true) !== null) return true;
            if (targets === null || group === null || groupHas(group, buildingName) === null) return null;
            return false;
        });
    }

    // Every buff whose definition targets this building: by name, through the
    // Workyard token (only when the building is a workyard) or through its
    // target group. Each entry says whether it is offered and, if not, why.
    function buildingBuffCandidates(buildingName, workyard) {
        var table = targetTable();
        var out = [];
        for (var i = 0; i < table.length; i++) {
            var nm = table[i].name;
            var targets = table[i].targets;
            var group = table[i].group;
            var via = viaOf(targets, group, buildingName, workyard);
            if (!via) continue;
            var type = buffTypeOf(nm);
            var offered = type === PRODUCTION_BUFF_TYPE;
            out.push({
                name:     nm,
                label:    S.core.locale.res(nm),
                effect:   effectText(nm),
                amount:   amount(nm),
                buffType: type,
                // A copy, so a caller cannot change the shared table.
                targets:  targets.slice(),
                group:    group,
                via:      via,
                offered:  offered,
                reason:   offered ? '' : (type === null ? 'buff type unreadable' : 'buff type ' + type)
            });
        }
        out.sort(function (a, b) {
            var la = String(a.label);
            var lb = String(b.label);
            if (la !== lb) return la < lb ? -1 : 1;
            if (a.name === b.name) return 0;
            return a.name < b.name ? -1 : 1;
        });
        return out;
    }

    // One star-menu read and one target table per call, also outside a pass,
    // so every amount of one call comes from the same list.
    function candidatesOnce(buildingName, workyard) {
        return S.kernel.hostRead.pass(function () { return buildingBuffCandidates(buildingName, workyard); });
    }

    // The candidates that may be applied to this building.
    function buildingBuffs(buildingName, workyard) {
        var all = candidatesOnce(buildingName, workyard);
        var out = [];
        for (var i = 0; i < all.length; i++) {
            if (all[i].offered) out.push(all[i]);
        }
        return out;
    }

    // Whether this buff is offered for this building: the same answer as the
    // candidate scan for one name, read live, so a queued apply's precheck
    // costs a handful of host calls instead of a scan of every definition.
    function buildingBuffMatch(name, buildingName, workyard) {
        if (!defOf(name)) return false;
        return viaOf(targetsOf(name), groupOf(name), buildingName, workyard) !== null &&
            buffTypeOf(name) === PRODUCTION_BUFF_TYPE;
    }

    // Whether this is a zone buff that a production row may use.
    function isQueueZoneBuff(name) {
        return QUEUE_ZONE_BUFFS.indexOf(name) !== -1 && buffTypeOf(name) === ZONE_BUFF_TYPE;
    }

    // The text up to its first sentence end, or all of it when there is none. A
    // point inside a number ends no sentence: a space, a line break, markup or
    // the end of the text has to follow.
    function firstSentence(text) {
        var end = text.search(/[.!?](\s|<|$)/);
        return end === -1 ? text : text.substring(0, end + 1);
    }

    // The candidates of a queue building for its production row: those of
    // buildingBuffCandidates, with the zone buffs of QUEUE_ZONE_BUFFS offered.
    // Their effect is only the first sentence of the game's text: the rest
    // (kind, target, duration) is too long for the drop-down of a row.
    function queueBuffCandidates(buildingName) {
        var all = candidatesOnce(buildingName, false);
        for (var i = 0; i < all.length; i++) {
            if (!isQueueZoneBuff(all[i].name)) continue;
            all[i].offered = true;
            all[i].reason = '';
            all[i].effect = firstSentence(all[i].effect);
        }
        return all;
    }

    // Whether this buff is offered on the production row of this building: the
    // same answer as queueBuffCandidates for one name, read live.
    function queueBuffMatch(name, buildingName) {
        if (!isQueueZoneBuff(name)) return buildingBuffMatch(name, buildingName, false);
        return viaOf(targetsOf(name), groupOf(name), buildingName, false) !== null;
    }

    // Null when this zone buff may start now, else the reason it may not. The
    // game ends a running zone buff of the same exclusivity group when another
    // one starts (it asks the player first), so that blocks as well. A state
    // that cannot be read blocks: it is never taken for "not running".
    function zoneBuffBlock(name) {
        var on = isRunning(name);
        if (on === true) return 'zone buff already running';
        if (on === null) return 'zone buff state unreadable';
        try {
            var H = S.kernel.hostRead;
            var group = H.call(defOf(name), 'GetExclusivityGroup', null, null);
            if (group === '') return null;
            var same = typeof group !== 'string' ? null :
                H.list(H.call(game.gi.mZoneBuffManager, 'getBuffInExclusivityGroup_vector', [group], null));
            if (!same) return 'zone buff state unreadable';
            return same.length ? 'another zone buff of its group is running' : null;
        } catch (e) { return 'zone buff state unreadable'; }
    }

    // Null when the building may take this buff of its production row now, else
    // the reason. A zone buff does not look at the building's own buff.
    function queueBuffBlock(name, b) {
        if (!isQueueZoneBuff(name)) return S.core.buildings.buffBlock(b);
        return zoneBuffBlock(name) || S.core.buildings.workBlock(b);
    }

    // Applies of one buff name that are in flight (open) and how many have
    // started (seq). Applies of the same buff interleave their steps, so a
    // baseline read after another apply's send and a describe read after its
    // spend would print a before/after pair that is not this apply's change.
    // Such a pair is printed only for an apply that had the stock to itself;
    // the others print the current stock. An attempt dropped without finishing
    // (queue reset without a script reload) leaves open raised, so later lines
    // use the overlap text until reload. Text only; no decision reads this.
    var buildingRuns = {};

    function runsOf(name) {
        if (!buildingRuns[name]) buildingRuns[name] = { open: 0, seq: 0 };
        return buildingRuns[name];
    }

    function fmtStock(n) {
        return typeof n === 'number' ? String(n) : 'unreadable';
    }

    // Production buff on one building of the home island, sent to that
    // building's grid. Verified only by the building showing a running
    // production buff: a stock drop alone does not say the buff landed on this
    // building. No retry, since a second send could spend a second buff when
    // the first one applied without being seen.
    function building(name, grid, buildingName, workyard) {
        return buildingDef(name, grid, buildingName, {
            kind:  'building buff',
            grid:  grid,
            match: function () { return buildingBuffMatch(name, buildingName, workyard); },
            block: function (b) { return S.core.buildings.buffBlock(b); },
            seen:  function () {
                return S.core.buildings.hasProductionBuff(S.core.buildings.byGrid(grid)) === true;
            }
        });
    }

    // The buff of a production row. An ordinary one is building(). A zone buff
    // has the same checks on its building, but goes to the zone and is verified
    // only by the game reporting it as running: a stock drop alone would count
    // as done while the next pass still sees no running buff and spends another.
    function queueBuff(name, grid, buildingName) {
        if (!isQueueZoneBuff(name)) return building(name, grid, buildingName, false);
        return buildingDef(name, grid, buildingName, {
            kind:  'zone buff',
            grid:  ZONE_GRID,
            match: function () { return queueBuffMatch(name, buildingName); },
            block: function (b) { return queueBuffBlock(name, b); },
            seen:  function () { return isRunning(name) === true; }
        });
    }

    // The def both share. way: { kind (label text), grid (where the buff is
    // sent), match(), block(building), seen() }; grid is the building's own.
    function buildingDef(name, grid, buildingName, way) {
        return {
            label:     way.kind + ' ' + S.core.locale.resNamed(name) + ' -> ' +
                       S.core.locale.buiNamed(buildingName) + ' ' + grid,
            category:  'buffs',
            timeoutMs: BUFF_TIMEOUT_MS,
            retries:   0,
            precheck: function () {
                var off = S.core.zone.homeRefusal();
                if (off) return off;
                if (!isNum(grid) || !(grid > 0)) return 'no target grid';
                if (!way.match()) return 'buff does not target ' + buildingName;
                var n = stock(name, '');
                if (!isNum(n)) return STOCK_UNREADABLE;
                if (!(n > 0)) return 'no buff in stock';
                S.core.buildings.invalidate();
                var b = S.core.buildings.byGrid(grid);
                if (S.core.buildings.name(b) !== buildingName) return 'building changed';
                return way.block(b);
            },
            baseline: function () {
                var r = runsOf(name);
                var base = { stock: stock(name, ''), overlap: r.open > 0, seq: ++r.seq };
                r.open++;
                return base;
            },
            send: function () { return send(name, '', way.grid, 0); },
            check: way.seen,
            describe: function (base) {
                if (!base || typeof base.seq !== 'number') return '';
                var r = runsOf(name);
                r.open = Math.max(0, r.open - 1);
                var now = stock(name, '');
                var alone = !base.overlap && r.seq === base.seq;
                if (alone) return 'stock ' + fmtStock(base.stock) + ' -> ' + fmtStock(now);
                return 'stock ' + fmtStock(now) + ' now (other applies of this buff overlapped)';
            }
        };
    }

    // HH:MM:SS.mmm of a ms time, for the burst line: the packets of a burst
    // are ms apart, so the logger's second stamp cannot tell them apart.
    function clockMs(ms) {
        return S.kernel.text.clock(new Date(ms), { seconds: true, ms: true });
    }

    function uidText(e) {
        try {
            var k = e ? S.core.packets.uidKey(e.uid) : null;
            if (k) return k;
        } catch (err) { /* left as unknown */ }
        return '?';
    }

    function isArray(v) { return S.kernel.is.array(v); }

    function gridsText(grids) {
        return isArray(grids) ? grids.join(',') : String(grids);
    }

    // Buffs on the building at each grid ('<grid>:<count>', '?' when there is
    // no building or no readable list). A count that grew while the stock did
    // not drop points at client lag; both unchanged point at a server refusal.
    function gridBuffs(grids) {
        var out = [];
        for (var i = 0; i < grids.length; i++) {
            var c = null;
            try {
                var st = S.core.buildings.buffState(S.core.buildings.byGrid(grids[i]));
                c = st ? st.buffsVector : null;
            } catch (e) { c = null; }
            out.push(grids[i] + ':' + (isNum(c) ? c : '?'));
        }
        return out.join(',');
    }

    // Adventure item burst: one buff of this name applied to every grid in
    // `grids`, each offered `amount`, as one action whose single send issues
    // one packet per grid back to back. No queue step, poll, read or log sits
    // between two packets, so the server gets the whole item at once, as the
    // client's own multi-target apply does. Every packet spends the one
    // star-menu entry the precheck chose: the AIR bridge can miss the menu on
    // a re-read within the same step, and one stack holding opts.need (what
    // the whole burst may take, default amount) means no packet finds it
    // empty. The game takes at most what each grid still needs, so the stock
    // drop can be smaller than the offer; dropped() reports the drop of the
    // whole burst, since the takes of single grids are not known.
    // opts.quietMs holds the check back for that long after the send, so the
    // burst is read only once the server has reacted to it; the verify window
    // runs on top of it. The baseline is the stock the precheck read, so a
    // missed re-read cannot leave the burst unverifiable.
    // opts.buildings (parallel to grids, '' for an empty grid) are the
    // buildings the caller saw when it chose to send. The action may run later
    // than that read, so the precheck reads every grid again before the first
    // packet; when any grid shows another building, the whole burst is a
    // NOT_SENT: nothing goes out and the caller decides again on a fresh read.
    // Without it no building is read. A send with no usable entry is a
    // NOT_SENT too, so it can be tried again later; only a packet that could
    // not be sent is a failure, and the burst stops at that grid, so no later
    // grid is sent.
    function adventureBurst(name, grids, amount, opts) {
        // Shown in labels and log lines only; stock and entry reads keep the raw name.
        var shown = S.core.locale.resNamed(name);
        var drop = null;
        var found = null;
        var moved = null;
        var pre = null;
        var need = opts && opts.need !== undefined && opts.need !== null ? opts.need : amount;
        var expected = opts && isArray(opts.buildings) ? opts.buildings : null;
        var quietMs = opts && isNum(opts.quietMs) && opts.quietMs > 0 ? opts.quietMs : 0;
        var def = {
            label:     'item ' + shown + ' x' + amount + ' -> ' + gridsText(grids),
            category:  'buffs',
            timeoutMs: quietMs + BUFF_TIMEOUT_MS,
            precheck: function () {
                if (!isArray(grids) || grids.length === 0) return 'no target grid';
                for (var g = 0; g < grids.length; g++) {
                    if (!isNum(grids[g]) || !(grids[g] > 0)) return 'no target grid';
                }
                if (!isNum(amount) || amount !== Math.floor(amount) || !(amount > 0)) return 'invalid amount';
                if (S.core.zone.isAdventure() !== true) return 'not on an adventure';
                found = null;
                moved = null;
                pre = null;
                var raw = readEntries();
                var n = raw ? stockIn(raw, name, '') : null;
                if (!isNum(n)) return STOCK_UNREADABLE;
                if (!isNum(need) || need !== Math.floor(need) || need < amount) return 'invalid amount';
                if (n < need) return 'not enough in stock';
                found = pickIn(raw, name, '', need);
                if (!found) return 'no single stack of ' + need;
                pre = n;
                if (expected !== null) {
                    var list = [];
                    try { S.core.buildings.invalidate(); } catch (e) { /* the reads below still run */ }
                    for (var i = 0; i < grids.length; i++) {
                        if (typeof expected[i] !== 'string') continue;
                        var nm = '';
                        try {
                            nm = S.core.buildings.name(S.core.buildings.byGrid(grids[i]));
                            if (typeof nm !== 'string') nm = '';
                        } catch (e2) { nm = ''; }
                        if (nm !== expected[i]) {
                            list.push(grids[i] + ' (was ' + (expected[i] || 'none') + ', now ' + (nm || 'none') + ')');
                        }
                    }
                    if (list.length) {
                        moved = 'the building at the grid changed since the target was chosen: ' + list.join(', ');
                    }
                }
                return null;
            },
            baseline: function () { return { stock: isNum(pre) ? pre : stock(name, '') }; },
            send: function () {
                var e = found;
                var m = moved;
                found = null;
                moved = null;
                var why = m || (!e ? 'no star-menu entry' : null);
                if (why) {
                    S.kernel.warn('buffs', 'item ' + shown + ' -> ' + gridsText(grids) + ': not sent, ' + why);
                    return S.core.actions.NOT_SENT;
                }
                // Parts read once before the loop, so a bad uid writes one
                // warning and no packet of the burst goes out; each send still
                // gets its own fresh id built from them.
                var parts = uidUsable(e, 'item ' + shown + ' -> ' + gridsText(grids));
                if (!parts) return S.core.actions.NOT_SENT;
                var t0 = new Date().getTime();
                var went = [];
                var failed = -1;
                var last = true;
                for (var i = 0; i < grids.length; i++) {
                    last = sendEntry(e, grids[i], amount, parts);
                    if (last !== true) {
                        failed = i;
                        break;
                    }
                    went.push(grids[i] + '@+' + (new Date().getTime() - t0));
                }
                // Written after the loop, so no log call delays a packet.
                var text = 'item ' + shown + ' burst x' + amount + ' -> ' + grids.length + ' grid(s): ' +
                    (went.length ? went.join(', ') : 'none');
                if (failed >= 0) {
                    text += '; ' + grids[failed] + ' failed';
                    if (failed + 1 < grids.length) text += '; not sent ' + grids.slice(failed + 1).join(',');
                }
                text += ' (stack ' + e.amount + '[' + uidText(e) + '], stock ' + fmtStock(pre) +
                    ', need ' + need + ', first at ' + clockMs(t0) + ')';
                S.kernel.log('buffs', text);
                // Nothing went out when the first send was not even tried, so
                // the caller retries later instead of counting a failure.
                if (failed === 0 && last === S.core.actions.NOT_SENT) return S.core.actions.NOT_SENT;
                return failed < 0;
            },
            check: function (base) {
                var n = stock(name, '');
                if (!!base && isNum(base.stock) && isNum(n) && n < base.stock) {
                    drop = base.stock - n;
                    return true;
                }
                return false;
            },
            // The buffs per grid are read only when the caller named the
            // buildings: without them the action reads no building at all.
            describe: function (base) {
                var text = 'stock ' + (base ? base.stock : '?') + ' -> ' + stock(name, '');
                if (expected !== null && isArray(grids)) text += '; buffs ' + gridBuffs(grids);
                return text;
            },
            dropped: function () { return drop; }
        };
        if (quietMs > 0) def.checkAfterMs = quietMs;
        return def;
    }

    // Adventure item on one grid: a burst of one, so a single send and a
    // burst share one implementation. opts.building (a string, '' for an empty
    // grid) is the building the caller saw at the grid, checked as in the
    // burst; without it no building is read.
    function adventureItem(name, grid, amount, opts) {
        return adventureBurst(name, [grid], amount, {
            buildings: opts && typeof opts.building === 'string' ? [opts.building] : null
        });
    }

    // How the definition of an adventure item relates to the building at a
    // grid, for the diagnostic line of a send: { targets, group, via }. via is
    // null when no building stands (buildingName ''), else what viaOf says
    // ('name', 'group', or null when the definition does not reach it). Text
    // only: no send decision reads it.
    function adventureTarget(name, buildingName) {
        var targets = targetsOf(name);
        var group = groupOf(name);
        var via = null;
        if (buildingName) {
            try { via = viaOf(targets, group, buildingName, false); } catch (e) { via = null; }
        }
        return { targets: targets, group: group, via: via };
    }

    // Stock of exactly this type and resource: { total, largest } over its
    // entries, or null when the menu or an entry that may be this stock cannot
    // be read. largest is the biggest amount one buff action can send.
    function stack(type, resource) {
        var raw = readEntries();
        if (!raw) return null;
        var res = resource || '';
        var total = 0;
        var largest = 0;
        for (var i = 0; i < raw.length; i++) {
            if (unreadableAs(raw[i], type)) return null;
            if (raw[i].type !== type || (raw[i].resource || '') !== res) continue;
            var a = raw[i].amount || 0;
            total += a;
            if (a > largest) largest = a;
        }
        return { total: total, largest: largest };
    }

    // Population buff stock: stack() of the population entries.
    function populationStock() {
        return stack(ADD_RESOURCE_TYPE, populationResource());
    }

    // Population buff: the exact amount the caller asks for, sent from a
    // single stack that holds at least that amount. Verified by the free
    // population rising by that amount or the stock dropping by it.
    function population(amount) {
        return {
            label:     'population buff ' + amount,
            category:  'buffs',
            timeoutMs: BUFF_TIMEOUT_MS,
            precheck: function () {
                if (!isNum(amount) || amount !== Math.floor(amount) || !(amount > 0)) return 'invalid amount';
                var n = stock(ADD_RESOURCE_TYPE, populationResource());
                if (!isNum(n)) return STOCK_UNREADABLE;
                if (n < amount) return 'not enough in stock';
                if (!pick(ADD_RESOURCE_TYPE, populationResource(), amount)) return 'no single stack of ' + amount;
                if (!isNum(S.core.resources.freePopulation())) return 'free population unreadable';
                return null;
            },
            baseline: function () {
                return {
                    free:  S.core.resources.freePopulation(),
                    stock: stock(ADD_RESOURCE_TYPE, populationResource())
                };
            },
            send: function () {
                return sendEntry(pick(ADD_RESOURCE_TYPE, populationResource(), amount), PLAYER_GRID, amount);
            },
            check: function (base) {
                if (!base) return false;
                var free = S.core.resources.freePopulation();
                if (isNum(free) && isNum(base.free) && free >= base.free + amount) return true;
                var n = stock(ADD_RESOURCE_TYPE, populationResource());
                return isNum(n) && isNum(base.stock) && n <= base.stock - amount;
            },
            describe: function (base) {
                return 'free population ' + (base ? base.free : '?') + ' -> ' + S.core.resources.freePopulation();
            }
        };
    }

    function countOpen(list, name) {
        var c = 0;
        for (var i = 0; i < list.length; i++) {
            if (list[i].name === name) c++;
        }
        return c;
    }

    // Precheck refusals of a map start that only say a read failed: nothing
    // went out, and a later look may read.
    var MAP_STOCK_UNREADABLE = 'map stock unreadable';
    var ADVENTURES_UNREADABLE = 'adventures unreadable';

    // The read a map-start refusal names ('zone', 'map stock', 'adventure list'), or
    // null when the refusal is no failed read.
    function mapReadRefusal(reason) {
        if (reason === S.core.zone.UNREADABLE) return 'zone';
        if (reason === MAP_STOCK_UNREADABLE) return 'map stock';
        if (reason === ADVENTURES_UNREADABLE) return 'adventure list';
        return null;
    }

    // Map stock of one adventure: a number, or null when the star menu
    // cannot be read.
    function mapStock(name) {
        return stock(ADVENTURE_MAP_TYPE, name);
    }

    // Starts an adventure map from the star menu; only on the home island.
    // Verified by one more open adventure of that name or the map stock
    // dropping below the baseline. The star menu is read once, in the
    // precheck, and the send uses that entry (see adventureItem); with no
    // usable entry nothing goes out (NOT_SENT). The final log line names the
    // stock and open count before and after, so an unseen start shows what the
    // game did. heldByForeign: autoTSO starts maps on its own, so no start goes
    // out while it runs in this client unless Settings allows it; the MapStart
    // scope leaves a script that never starts maps (drunkenMiner) out of it.
    function map(name) {
        var found = null;
        return {
            label:     'start map ' + S.core.locale.named('ADN', name),
            category:  'buffs',
            timeoutMs: MAP_TIMEOUT_MS,
            heldByForeign: S.ForeignHold.MapStart,
            precheck: function () {
                found = null;
                var off = S.core.zone.homeRefusal();
                if (off) return off;
                var raw = readEntries();
                var n = raw ? stockIn(raw, ADVENTURE_MAP_TYPE, name) : null;
                if (!isNum(n)) return MAP_STOCK_UNREADABLE;
                if (!(n > 0)) return 'no map in stock';
                if (!S.core.adventures.own()) return ADVENTURES_UNREADABLE;
                found = pickIn(raw, ADVENTURE_MAP_TYPE, name, 0);
                return null;
            },
            baseline: function () {
                var list = S.core.adventures.own();
                return {
                    open:  list ? countOpen(list, name) : null,
                    stock: stock(ADVENTURE_MAP_TYPE, name)
                };
            },
            send: function () {
                var e = found;
                found = null;
                if (!e) {
                    S.kernel.warn('buffs', 'start map ' + S.core.locale.named('ADN', name) + ': not sent, no usable star-menu entry');
                    return S.core.actions.NOT_SENT;
                }
                return sendEntry(e, PLAYER_GRID, 0);
            },
            check: function (base) {
                if (!base) return false;
                var list = S.core.adventures.own();
                if (list && isNum(base.open) && countOpen(list, name) > base.open) return true;
                var n = stock(ADVENTURE_MAP_TYPE, name);
                return isNum(n) && isNum(base.stock) && n < base.stock;
            },
            describe: function (base) {
                var list = S.core.adventures.own();
                var n = stock(ADVENTURE_MAP_TYPE, name);
                return 'stock ' + (base && isNum(base.stock) ? base.stock : '?') + ' -> ' + (isNum(n) ? n : '?') +
                    ', open ' + (base && isNum(base.open) ? base.open : '?') + ' -> ' + (list ? countOpen(list, name) : '?');
            }
        };
    }

    // Starts a quest from its start item in the star menu; only on the home
    // island. 8825 is the grid autoTSO sends for a quest item and the one map()
    // uses; it has not been seen live for a quest item yet. A start spends the
    // item, so it is never sent twice. Verified by the stock of the item falling
    // below a readable baseline: which quest an item starts is the caller's
    // knowledge, so the quest pool is not read here. The item is read once, in
    // the precheck (once more when its unique id is bad, see itemRead); the
    // baseline and the send use that read, so a stock unreadable right after it
    // does not leave a started quest unverified. heldByForeign: autoTSO starts
    // quests on its own.
    function questStart(item) {
        var found = null;
        return {
            label:     'start quest item ' + S.core.locale.resNamed(item),
            category:  'buffs',
            timeoutMs: MAP_TIMEOUT_MS,
            retries:   0,
            heldByForeign: S.ForeignHold.Quests,
            precheck: function () {
                found = null;
                var off = S.core.zone.homeRefusal();
                if (off) return off;
                if (typeof item !== 'string' || item.indexOf(QUEST_START_PREFIX) !== 0) return 'not a quest start item';
                var r = itemRead(item);
                if (r.refusal) return r.refusal;
                if (!(r.stock > 0)) return 'no start item in stock';
                found = r;
                return null;
            },
            baseline: function () { return { stock: found ? found.stock : null }; },
            send: function () {
                var r = found;
                found = null;
                return sendItem(r, PLAYER_GRID);
            },
            check: function (base) {
                var n = stock(item, '');
                return !!base && isNum(base.stock) && isNum(n) && n < base.stock;
            },
            describe: function (base) {
                var n = stock(item, '');
                return 'stock ' + (base && isNum(base.stock) ? base.stock : '?') + ' -> ' + (isNum(n) ? n : '?');
            }
        };
    }

    S.core.buffs = {
        SPEED_BUFF_PREFIX: SPEED_BUFF_PREFIX,
        QUEST_START_PREFIX: QUEST_START_PREFIX,
        BUFF_TIMEOUT_MS: BUFF_TIMEOUT_MS,
        PLAYER_GRID:   PLAYER_GRID,
        ZONE_GRID:     ZONE_GRID,
        ADD_RESOURCE_TYPE: ADD_RESOURCE_TYPE,
        STOCK_UNREADABLE: STOCK_UNREADABLE,
        UID_UNREADABLE: UID_UNREADABLE,
        inventory:     inventory,
        entry:         entry,
        stock:         stock,
        stack:         stack,
        isRunning:     isRunning,
        stackRead:     stackRead,
        sendStack:     sendStack,
        itemRead:      itemRead,
        sendItem:      sendItem,
        amount:        amount,
        speed:         speed,
        camp:          camp,
        adventureItem: adventureItem,
        adventureBurst: adventureBurst,
        targetsOf:     targetsOf,
        reaches:       reaches,
        adventureTarget: adventureTarget,
        buffTypeOf:    buffTypeOf,
        buildingBuffCandidates: candidatesOnce,
        buildingBuffs: buildingBuffs,
        buildingBuffMatch: buildingBuffMatch,
        isQueueZoneBuff: isQueueZoneBuff,
        queueBuffCandidates: queueBuffCandidates,
        queueBuffMatch: queueBuffMatch,
        queueBuffBlock: queueBuffBlock,
        zoneBuffBlock: zoneBuffBlock,
        building:      building,
        queueBuff:     queueBuff,
        PRODUCTION_BUFF_TYPE: PRODUCTION_BUFF_TYPE,
        INSTANT_BUFF_TYPE: INSTANT_BUFF_TYPE,
        WORKYARD_TARGET: WORKYARD_TARGET,
        population:    population,
        populationStock: populationStock,
        map:           map,
        questStart:    questStart,
        mapStock:      mapStock,
        mapReadRefusal: mapReadRefusal,
        mapCounts:     mapCounts,
        definedNames:  definedNames,
        definedResource: definedResource,
        instantOnProduce: instantOnProduce,
        isSpeedBuff:   isSpeedBuff,
        isStartBuff:   isStartBuff,
        isRunning:     isRunning,
        startBuffs:    startBuffs,
        startBuff:     startBuff,
        effectText:    effectText,
        speedBuffs:    speedBuffs
    };

}(Steward));
