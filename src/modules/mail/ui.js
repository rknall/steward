/*
 * Dashboard surface for the mail module.
 *
 * The Mail card, alone on the Mail tab: one row per mail type the module may
 * open (S.core.mail.openable(), collect types first, the delete-only battle
 * reports last), with the number of mails waiting and a Collect or Delete
 * switch. The card has no master switch and no settings column; the module's
 * on or off switch is the one on its Overview tile. The counts are replaced
 * by dashes, with a note, while the player is away from the home island or
 * the inbox has not been read; the switches stay editable and keep their
 * choice. A last note explains that battle reports are deleted for good.
 *
 * The Overview tile says whether the module is on, how many mail types it
 * opens and how many mails wait for it. Nothing here refreshes the inbox or
 * sends anything: it only reads the header list, the zone, the settings
 * buffer and the module's status().
 *
 * Bundle place: modules load in directory then file name order, so mail/
 * sits after geologists/ and before mining/; inside it this file loads after
 * module.js and settings.js. Names from those files are read through
 * S.modules.mail.* at call time.
 */

(function (S) {

    if (!S.modules.mail) S.modules.mail = {};

    // Row label per S.MailKind value. A kind core adds later gets a row with
    // its enum key until a label is written here.
    var LABELS = {};
    LABELS[S.MailKind.Loot]              = 'Loot and treasure finds';
    LABELS[S.MailKind.Geologist]         = 'Geologist finds';
    LABELS[S.MailKind.AdventureLoot]     = 'Adventure loot';
    LABELS[S.MailKind.AdventureShipment] = 'Adventure shipments';
    LABELS[S.MailKind.Gift]              = 'Gifts';
    LABELS[S.MailKind.AdventureMessage]  = 'Battle reports';

    function label(kind) {
        if (Object.prototype.hasOwnProperty.call(LABELS, kind)) return LABELS[kind];
        return S.kernel.enumKey(S.MailKind, kind) || kind;
    }

    // The openable kinds, delete-only ones moved behind the collect ones,
    // each group keeping core's order.
    function rows() {
        var list = S.core.mail.openable();
        var collect = [];
        var remove = [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].deleteOnly) remove.push(list[i]);
            else collect.push(list[i]);
        }
        return collect.concat(remove);
    }

    function isHome() {
        try { return S.core.zone.isHome() === true; }
        catch (e) { return false; }
    }

    function plural(n, word) {
        return S.kernel.text.plural(n, word);
    }

    // Number of waiting mails per kind, or null when the inbox is not
    // readable. A partial list still counts what it holds.
    function countsOf(r) {
        if (!S.kernel.read.has(r)) return null;
        var out = {};
        var list = r.value || [];
        for (var i = 0; i < list.length; i++) {
            out[list[i].kind] = (out[list[i].kind] || 0) + 1;
        }
        return out;
    }

    function note(text) {
        return $('<div>', { 'class': 'steward-muted steward-note' }).text(text);
    }

    function render($main, h) {
        var s = h.settings('mail');
        var pick = (s && s.kinds) || {};
        var r = S.core.mail.headers();
        var home = isHome();
        var counts = home ? countsOf(r) : null;

        var list = rows();
        var total = 0;
        var trs = [];
        for (var i = 0; i < list.length; i++) {
            var kind = list[i].kind;
            var name = label(kind);
            var waiting;
            if (counts) {
                var n = counts[kind] || 0;
                total += n;
                waiting = String(n);
            } else {
                waiting = $('<span>', { 'class': 'steward-muted' }).text('—');
            }
            var $name = $('<span>').text(name);
            if (list[i].deleteOnly) $name.append(' ').append(h.badge('tag', 'Delete'));
            trs.push([
                { $: $name, title: name },
                typeof waiting === 'string' ? waiting : { $: waiting },
                { cls: 'steward-c', $: h.toggle({
                    ns: 'mail', path: 'kinds.' + kind,
                    checked: pick[kind] === true,
                    label: (list[i].deleteOnly ? 'Delete ' : 'Collect ') + name
                }) }
            ]);
        }

        var spec = { icon: '✉', title: 'Mail' };
        if (counts) spec.meta = plural(total, 'mail');
        var $card = h.card(spec);
        $card.append(h.table({
            cols: [
                { label: 'Mail',    width: '55%' },
                { label: 'Waiting', width: '25%' },
                { label: 'Collect', width: '20%', cls: 'steward-c' }
            ],
            rows: trs
        }));

        if (!home) {
            $card.append(h.empty('Away from home',
                'Mails are opened on the home island only. The switches keep their choice.'));
        } else if (!counts) {
            $card.append(note('Not read yet: the counts show once the inbox has been read.'));
        }
        $card.append(note('Battle reports are deleted when their switch is on; a deleted report ' +
                          'cannot be restored. Trades, invites and mails written by players are never touched.'));
        $main.append($card);
    }

    function tiles(h) {
        var s = h.settings('mail');
        var on = S.modules.mail.picked(s);
        var line1;
        if (!s || s.enabled !== true) line1 = 'Off';
        else if (on.length === 0) line1 = 'No mail type on';
        else line1 = 'Opens ' + plural(on.length, 'mail type');

        var line2;
        var status = S.modules.mail.status();
        var r = S.core.mail.headers();
        // Only the window hold has a fixed wait; any other hold names its reason.
        if (status && status.hold === S.core.mail.HELD) {
            line2 = 'Waiting for the mail window to close';
        } else if (status && status.hold) {
            line2 = 'Waiting: ' + status.hold;
        } else if (!isHome()) {
            line2 = 'Away from home';
        } else if (!S.kernel.read.has(r)) {
            line2 = 'Inbox not read yet';
        } else {
            var m = 0;
            var list = r.value || [];
            for (var i = 0; i < list.length; i++) {
                if (on.indexOf(list[i].kind) >= 0) m++;
            }
            line2 = plural(m, 'mail') + ' to open';
        }
        return [{ title: 'Mail', icon: '✉', lines: [line1, line2] }];
    }

    S.modules.mail.label  = label;
    S.modules.mail.rows   = rows;
    S.modules.mail.render = render;
    S.modules.mail.tiles  = tiles;

}(Steward));
