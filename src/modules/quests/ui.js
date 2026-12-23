/*
 * The Quests card and the Overview tile.
 *
 * The card lists every quest of S.modules.quests.LIST under its group: a
 * switch, the name, the start items in the star menu, the state and the open
 * steps, each open step with what stands in its way. A quest the module cannot
 * run yet is listed with its switch disabled. A second card with the switches
 * for making and applying quest items is drawn only when S.modules.quests.work
 * exists, so no control is shown that has no effect.
 *
 * A switched-on quest shows the row of the module's last plan(). Any other
 * quest is read here through the core readers, and only for the state: its
 * steps are not shown. Away from the home island every state and count is a
 * dash. Nothing here sends anything.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it this file loads after
 * dashboard.js, list.js, module.js and settings.js, and before work.js where
 * present. Names from those files are read through S.modules.quests.* at call
 * time.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    var DASH = '—';

    // Shown for a quest the game has no text for; the families have no quest
    // name the game could translate.
    var NAMES = {
        SharpClaw:         'Sharp Claw',
        Annoholics:        'Annoholics',
        SilkCat:           'Silk Cat',
        Miranda:           'Miranda',
        Vigilante:         'Vigilante',
        SettlersBandits:   'Settlers & Bandits',
        LostCompass:       'Lost Compass',
        AThreat:           'A Threat',
        TheLittlePanda:    'The Little Panda',
        MysteriousCoin:    'Mysterious Coin',
        WeddingInvitation: 'Wedding Invitation',
        ANewStone:         'A New Stone',
        SaveTheDeers:      'Save the Deers',
        WolfPuppy:         'Wolf Puppy',
        Daily:             'Daily',
        GuildDaily:        'Guild daily',
        WeeklyChallenge:   'Weekly challenge',
        GhostLantern:      'Ghost Lantern weekly',
        Starfall:          'Starfall repeatable'
    };

    var GROUPS = {};
    GROUPS[S.QuestGroup.Letter]     = 'Letter quests';
    GROUPS[S.QuestGroup.Mini]       = 'Mini quests';
    GROUPS[S.QuestGroup.Repeatable] = 'Repeatable quests';

    // Badge per state, in the order the tile counts them.
    var STATES = {};
    var STATE_ORDER = [
        [S.QuestState.Running,     'Running',       'ok'],
        [S.QuestState.Starting,    'Starting',      'busy'],
        [S.QuestState.Unread,      'Unread',        'busy'],
        [S.QuestState.Blocked,     'Blocked',       'paused'],
        [S.QuestState.Finished,    'Finished',      'ok'],
        [S.QuestState.NotStarted,  'Not started',   'off'],
        [S.QuestState.NoStartItem, 'No start item', 'off'],
        [S.QuestState.Unknown,     'Unknown',       'tag']
    ];
    for (var i = 0; i < STATE_ORDER.length; i++) {
        STATES[STATE_ORDER[i][0]] = { text: STATE_ORDER[i][1], kind: STATE_ORDER[i][2] };
    }

    // What a step asks for, per step kind. {0} is the item, where it has one.
    var STEPS = {};
    STEPS[S.QuestStep.ResourceGathered]  = 'Gather {0}';
    STEPS[S.QuestStep.ResourceProduced]  = 'Produce {0}';
    STEPS[S.QuestStep.GoodsBought]       = 'Buy goods at the Trade Office';
    STEPS[S.QuestStep.GoodsSold]         = 'Sell goods at the Trade Office';
    STEPS[S.QuestStep.UnitOwned]         = 'Have {0}';
    STEPS[S.QuestStep.UnitPaid]          = 'Hand in {0}';
    STEPS[S.QuestStep.ResourcePaid]      = 'Pay {0}';
    STEPS[S.QuestStep.BuffApplied]       = 'Apply {0}';
    STEPS[S.QuestStep.BuffProduced]      = 'Make {0}';
    STEPS[S.QuestStep.BuffOwned]         = 'Have {0}';
    STEPS[S.QuestStep.BuffPaid]          = 'Hand in {0}';
    STEPS[S.QuestStep.ItemsProduced]     = 'Make {0}';
    STEPS[S.QuestStep.FriendBuffed]      = 'Buff a friend';
    STEPS[S.QuestStep.SpecialistTask]    = 'Send a specialist';
    STEPS[S.QuestStep.BuildingDestroyed] = 'Destroy a building';
    STEPS[S.QuestStep.SubQuest]          = 'Finish another quest';
    STEPS[S.QuestStep.ClickObject]       = 'Click an object';
    STEPS[S.QuestStep.Paid]              = 'Pay {0}';
    STEPS[S.QuestStep.Unknown]           = 'Unreadable trigger';

    var AWAY_TEXT = 'Quests are worked on the home island only. The switches keep their choice.';

    function has(obj, key) {
        return S.kernel.is.has(obj, key);
    }

    function isHome() {
        try { return S.core.zone.isHome() === true; }
        catch (e) { return false; }
    }

    function nameOf(entry) {
        var known = entry.quest ? S.core.locale.known('QUL', entry.quest) : null;
        if (known !== null) return S.kernel.text.plain(known);
        return NAMES[entry.id] || entry.id;
    }

    function stateLabel(state) {
        return has(STATES, state) ? STATES[state].text : S.kernel.enumKey(S.QuestState, state) || state;
    }

    function stepLabel(step) {
        var item = step.item ? S.kernel.text.plain(S.core.locale.res(step.item)) : 'items';
        var text = S.core.locale.format(STEPS[step.kind] || STEPS[S.QuestStep.Unknown], [item]);
        return step.amount > 0 ? text + ' (' + step.amount + ')' : text;
    }

    // A refusal as a player reads it.
    function reasonText(reason) {
        if (reason === S.core.quests.UNREADABLE) return 'Quest book not readable yet';
        return S.core.actions.refusalOf(reason);
    }

    // The row of a quest the last plan() did not look at.
    function readRow(entry) {
        var n = S.core.buffs.stock(entry.start, '');
        var row = {
            id: entry.id, state: S.QuestState.Unknown, startStock: S.kernel.is.finite(n) ? n : null,
            steps: [], reason: null
        };
        var s = S.core.quests.state(entry.quest);
        if (s.present === false) {
            row.state = row.startStock === 0 ? S.QuestState.NoStartItem : S.QuestState.NotStarted;
        } else if (s.present !== true) {
            row.reason = s.problem;
        } else if (s.unread === true) {
            row.state = S.QuestState.Unread;
        } else if (s.finished === true) {
            row.state = S.QuestState.Finished;
        } else if (s.running === true) {
            row.state = S.QuestState.Running;
        }
        return row;
    }

    function unknownRow(entry) {
        return { id: entry.id, state: S.QuestState.Unknown, startStock: null, steps: [], reason: null };
    }

    // Quest id -> row of the module's last plan().
    function planned(status) {
        var out = {};
        for (var k = 0; k < status.rows.length; k++) out[status.rows[k].id] = status.rows[k];
        return out;
    }

    // Quest id -> row, for every ready quest.
    function rowsOf(status, home) {
        var last = planned(status);
        var out = {};
        var list = S.modules.quests.LIST;
        for (var k = 0; k < list.length; k++) {
            var entry = list[k];
            if (entry.ready !== true) continue;
            if (!home) out[entry.id] = unknownRow(entry);
            else out[entry.id] = has(last, entry.id) ? last[entry.id] : readRow(entry);
        }
        return out;
    }

    function dash() {
        return { $: $('<span>', { 'class': 'steward-muted' }).text(DASH) };
    }

    function openSteps(row) {
        var n = 0;
        for (var k = 0; k < row.steps.length; k++) {
            if (row.steps[k].open !== false) n++;
        }
        return n;
    }

    function noteLine(h, text, $badge) {
        var $d = $('<div>', { 'class': 'steward-note' }).append($('<span>').text(text));
        if ($badge) $d.append(' ').append($badge);
        return $d;
    }

    // The lines under a quest's row: its open steps, and the row's own reason
    // where no step already gives it. Null when there is nothing to say.
    function notes(h, row) {
        var lines = [];
        var said = false;
        for (var k = 0; k < row.steps.length; k++) {
            var step = row.steps[k];
            if (step.open === false) continue;
            var blocked = step.blocked;
            if (blocked !== null && blocked === row.reason) said = true;
            lines.push(noteLine(h, stepLabel(step),
                blocked === null ? null : h.badge('paused', blocked)));
        }
        if (row.reason !== null && !said) {
            var blockedRow = row.state === S.QuestState.Blocked && lines.length === 0;
            lines.push(noteLine(h, reasonText(row.reason),
                blockedRow ? h.badge('paused', stateLabel(row.state)) : null));
        }
        if (lines.length === 0) return null;
        var $all = $('<div>');
        for (var m = 0; m < lines.length; m++) $all.append(lines[m]);
        return $all;
    }

    function listedRow(h, entry) {
        var name = nameOf(entry);
        return [
            { cls: 'steward-c', $: h.toggle({ checked: false, disabled: true, label: name }) },
            { $: $('<span>', { 'class': 'steward-muted' }).text(name), title: name },
            dash(),
            { $: h.badge('tag', 'Not available yet') },
            dash()
        ];
    }

    function questRow(h, entry, row, on) {
        var name = nameOf(entry);
        var state = has(STATES, row.state) ? STATES[row.state] : STATES[S.QuestState.Unknown];
        return [
            { cls: 'steward-c', $: h.toggle({
                ns: 'quests', path: 'quests.' + entry.id, checked: on, label: 'Run ' + name
            }) },
            name,
            row.startStock === null ? dash() : String(row.startStock),
            { $: h.badge(state.kind, stateLabel(row.state)) },
            row.steps.length === 0 ? dash() : openSteps(row) + ' of ' + row.steps.length
        ];
    }

    // The quests switched on in the settings shown, whether or not the module
    // itself is on.
    function switchedOn(s) {
        var pick = (s && s.quests) || {};
        return S.modules.quests.LIST.filter(function (e) {
            return e.ready === true && pick[e.id] === true;
        });
    }

    function settingsCard(h) {
        var $card = h.card({ icon: '❖', title: 'Quest settings' });
        $card.append(h.field('Make quest items', 'Order missing quest items in the Provision House.',
            h.toggle({ ns: 'quests', path: 'produce', label: 'Make quest items' })));
        $card.append(h.field('Apply quest items', 'Use quest items on your buildings.',
            h.toggle({ ns: 'quests', path: 'apply', label: 'Apply quest items' })));
        return $card;
    }

    function draw($main, h) {
        var s = h.settings('quests');
        var pick = (s && s.quests) || {};
        var home = isHome();
        var status = S.modules.quests.status();
        var rows = rowsOf(status, home);

        var trs = [];
        var group = null;
        var list = S.modules.quests.LIST;
        for (var k = 0; k < list.length; k++) {
            var entry = list[k];
            if (entry.group !== group) {
                group = entry.group;
                trs.push({ span: h.subHead(GROUPS[group]) });
            }
            if (entry.ready !== true) {
                trs.push(listedRow(h, entry));
                continue;
            }
            var on = pick[entry.id] === true;
            trs.push(questRow(h, entry, rows[entry.id], on));
            var $notes = on && home ? notes(h, rows[entry.id]) : null;
            if ($notes) trs.push({ span: $notes });
        }

        if (status.hold) $main.append(h.banner('Quests wait: ' + status.hold + '.'));
        var count = switchedOn(s).length;
        var $card = h.card({ icon: '❖', title: 'Quests', meta: (count || 'none') + ' on' });
        $card.append(h.table({
            cols: [
                { label: 'On',         width: '8%',  cls: 'steward-c' },
                { label: 'Quest',      width: '30%' },
                { label: 'In Star',    width: '12%', cls: 'steward-num' },
                { label: 'State',      width: '18%' },
                { label: 'Open steps', width: '32%' }
            ],
            rows: trs
        }));
        if (!home) $card.append(h.empty('Away from home', AWAY_TEXT));
        $main.append($card);
        if (S.modules.quests.work) $main.append(settingsCard(h));
    }

    // One read pass, so all rows are judged on the same pool.
    function render($main, h) {
        S.kernel.hostRead.pass(function () { draw($main, h); });
    }

    // How many switched-on quests are in each state, as '1 running, 1 starting'.
    function stateCounts(on) {
        var home = isHome();
        var status = S.modules.quests.status();
        if (!home) return 'Away from home';
        if (status.hold) return 'Waiting: ' + status.hold;
        var last = planned(status);
        var counts = {};
        for (var k = 0; k < on.length; k++) {
            if (!has(last, on[k].id)) continue;
            var state = last[on[k].id].state;
            counts[state] = (counts[state] || 0) + 1;
        }
        var out = [];
        for (var m = 0; m < STATE_ORDER.length; m++) {
            var n = counts[STATE_ORDER[m][0]];
            if (n) out.push(n + ' ' + STATE_ORDER[m][1].toLowerCase());
        }
        return out.length ? out.join(', ') : 'Not looked at yet';
    }

    function tiles(h) {
        var s = h.settings('quests');
        var lines;
        if (!s || s.enabled !== true) {
            lines = ['Off', 'Nothing is started or claimed'];
        } else {
            var on = switchedOn(s);
            lines = on.length === 0
                ? ['No quest on', 'Switch a quest on to run it']
                : [S.kernel.text.plural(on.length, 'quest') + ' on', stateCounts(on)];
        }
        return [{ title: 'Quests', icon: '❖', lines: lines }];
    }

    S.modules.quests.nameOf     = nameOf;
    S.modules.quests.stateLabel = stateLabel;
    S.modules.quests.stepLabel  = stepLabel;
    S.modules.quests.render     = render;
    S.modules.quests.tiles      = tiles;

}(Steward));
