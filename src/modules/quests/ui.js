/*
 * The Quests card and the Overview tile.
 *
 * The card lists every quest of S.modules.quests.LIST under its group: a
 * switch, the name, the start items in the star menu, the state and the open
 * steps, each open step with what stands in its way or what steward does about
 * it. A quest made of parts stays one row: each part is named with its state,
 * and its steps stand under it. Under an open adventure step the user picks the
 * template steward runs for it; which ones fit is for runs.js to say. A quest
 * the module cannot run yet is listed
 * with its switch disabled. A second card with the switches
 * for making and applying quest items is drawn only when S.modules.quests.work
 * exists, so no control is shown that has no effect.
 *
 * A quest shows its row of the module's last plan(). One without such a row is
 * read through the module's own row reader, so the card and the module never
 * disagree on a state or its reason. The steps of a quest that is switched off
 * are not shown. Away from the home island every state and count is a dash.
 * Nothing here sends anything.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it this file loads after
 * dashboard.js, list.js, module.js, rare.js, runs.js and settings.js, and before work.js where
 * present. Names from those files are read through S.modules.quests.* at call
 * time.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    var DASH = '—';

    // Shown for a quest the game has no text for; the families have no quest
    // name the game could translate.
    var NAMES = {
        SharpClaw:         'A Sharp Claw',
        StrangeIdols:      'Strange Idols',
        Annoholics:        '"The Annoholics" On Tour',
        SilkCat:           'The Larsian Silk Cat',
        Miranda:           'Miranda',
        Vigilante:         'A Vigilante\'s Insignia',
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
        [S.QuestState.Blocked,     'User interaction required', 'paused'],
        [S.QuestState.Finished,    'Finished',      'ok'],
        [S.QuestState.NotStarted,  'Not started',   'off'],
        [S.QuestState.NoStartItem, 'No start item', 'off'],
        [S.QuestState.Unknown,     'Unknown',       'tag']
    ];
    for (var i = 0; i < STATE_ORDER.length; i++) {
        STATES[STATE_ORDER[i][0]] = { text: STATE_ORDER[i][1], kind: STATE_ORDER[i][2] };
    }

    // What a step asks for, per step kind. {0} is the item, where it has one.
    // Steward never trades, so a trade step says that the player does it.
    var STEPS = {};
    STEPS[S.QuestStep.ResourceGathered]  = 'Gather {0}';
    STEPS[S.QuestStep.ResourceProduced]  = 'Produce {0}';
    STEPS[S.QuestStep.GoodsBought]       = 'Buy {0} at the Trade Office yourself';
    STEPS[S.QuestStep.GoodsSold]         = 'Sell {0} at the Trade Office yourself';
    STEPS[S.QuestStep.ResourceOwned]     = 'Own {0}';
    STEPS[S.QuestStep.BuildingOwned]     = 'Have {0}';
    STEPS[S.QuestStep.UnitOwned]         = 'Have {0}';
    STEPS[S.QuestStep.UnitProduced]      = 'Train {0}';
    STEPS[S.QuestStep.UnitPaid]          = 'Hand in {0}';
    STEPS[S.QuestStep.ResourcePaid]      = 'Pay {0}';
    STEPS[S.QuestStep.BuffApplied]       = 'Apply {0}';
    STEPS[S.QuestStep.BuffProduced]      = 'Make {0}';
    STEPS[S.QuestStep.BuffOwned]         = 'Have {0}';
    STEPS[S.QuestStep.BuffPaid]          = 'Hand in {0}';
    STEPS[S.QuestStep.ItemsProduced]     = 'Make {0}';
    STEPS[S.QuestStep.FriendBuffed]      = 'Buff a friend';
    STEPS[S.QuestStep.SpecialistTask]    = 'Send a specialist';
    STEPS[S.QuestStep.AdventureCompleted] = 'Complete adventure';
    STEPS[S.QuestStep.BuildingDestroyed] = 'Destroy a building';
    STEPS[S.QuestStep.SubQuest]          = 'Finish another quest';
    STEPS[S.QuestStep.ClickObject]       = 'Click an object';
    STEPS[S.QuestStep.Paid]              = 'Pay {0}';
    STEPS[S.QuestStep.Unknown]           = 'Unreadable trigger';

    // Where the game has the name of a step's item; every other kind asks for
    // something the resource texts name.
    var ITEM_TEXTS = {};
    ITEM_TEXTS[S.QuestStep.BuildingOwned]      = 'bui';
    ITEM_TEXTS[S.QuestStep.BuildingDestroyed]  = 'bui';

    // Badge per thing steward does about an open step. {0} is the resource that
    // is short, or what the adventure run does or waits for.
    var WORK = {};
    WORK[S.QuestWork.ToApply]      = { text: 'To apply',                         kind: 'tag' };
    WORK[S.QuestWork.ToPay]        = { text: 'To pay',                           kind: 'tag' };
    WORK[S.QuestWork.Ordered]      = { text: 'Ordered',                          kind: 'busy' };
    WORK[S.QuestWork.WaitQueue]    = { text: 'Waiting for the queue',            kind: 'tag' };
    WORK[S.QuestWork.Short]        = { text: 'Short of {0}',                     kind: 'paused' };
    WORK[S.QuestWork.NotOrderable] = { text: 'Not orderable yet',                kind: 'paused' };
    WORK[S.QuestWork.Counting]     = { text: 'Waiting for the game to count it', kind: 'busy' };
    WORK[S.QuestWork.Waiting]      = { text: 'Waiting',                          kind: 'busy' };
    WORK[S.QuestWork.AfterRun]     = { text: 'Waiting for the adventure run to end', kind: 'busy' };
    WORK[S.QuestWork.RunDue]       = { text: 'Starting the run',                 kind: 'busy' };
    WORK[S.QuestWork.RunWaits]     = { text: '{0}',                              kind: 'busy' };
    WORK[S.QuestWork.RunNoMap]     = { text: 'No map in the Star',               kind: 'off' };
    WORK[S.QuestWork.RunGoing]     = { text: 'Running: {0}',                     kind: 'busy' };
    WORK[S.QuestWork.RunCounting]  = { text: 'Finished, waiting for the game to count it', kind: 'busy' };

    // A step to use refills, {0} the resource of the deposit.
    var REFILL_TEXT = 'Refill {0} deposits';

    // A geologist search. Its work detail tells whether a geologist is out for it.
    var SEARCH_TEXT = 'Search for {0}';
    var SEARCHING = { text: 'Geologists are searching', kind: 'busy' };
    var SEARCH_WAITS = { text: 'Waiting for a geologist', kind: 'busy' };

    // A payment waits for every other step of its quest.
    var OTHERS_FIRST = { text: 'Waiting for the other steps', kind: 'paused' };

    var PART_INDENT = 'padding-left:32px';

    var CHOOSE_TEXT = 'Choose a template...';
    var RUN_TEXT = 'The run uses one map and your troops, takes the client to the map, ' +
        'and home modules wait until it is back.';
    var UNREAD_TEXT = 'The adventures cannot be read right now';

    var AWAY_TEXT = 'Quests are worked on the home island only. The switches keep their choice.';

    function has(obj, key) {
        return S.kernel.is.has(obj, key);
    }

    function nameOf(entry) {
        var known = entry.quest ? S.core.locale.known('QUL', entry.quest) : null;
        if (known !== null) return S.kernel.text.plain(known);
        return NAMES[entry.id] || entry.id;
    }

    function stateLabel(state) {
        return has(STATES, state) ? STATES[state].text : S.kernel.enumKey(S.QuestState, state) || state;
    }

    // The game's name of a step's item. A step that accepts several, as a comma
    // list, shows the first.
    function itemName(step) {
        var texts = has(ITEM_TEXTS, step.kind) ? ITEM_TEXTS[step.kind] : 'res';
        return S.kernel.text.plain(S.core.locale[texts](step.item.split(',')[0]));
    }

    // A list entry with a leading % stands for any name or type that holds the
    // rest of it; the sign says nothing to a player.
    function bare(text) {
        return text.charAt(0) === '%' ? text.substring(1) : text;
    }

    function adventureName(name) {
        return S.kernel.text.plain(S.core.locale.adn(bare(name)));
    }

    // What an adventure rule accepts, in words. typeArticle goes before the
    // types: 'any', or null for 'a' or 'an'.
    function askedText(rule, typeArticle) {
        var names = [];
        var types = [];
        var parts = [];
        var k;
        for (k = 0; k < rule.names.length; k++) names.push(adventureName(rule.names[k]));
        for (k = 0; k < rule.types.length; k++) types.push(S.core.adventures.typeText(bare(rule.types[k])));
        if (names.length) parts.push((names.length > 1 ? 'one of ' : '') + names.join(', '));
        if (types.length) {
            var article = typeArticle || (/^[aeiou]/i.test(types[0]) ? 'an' : 'a');
            parts.push(article + ' ' + types.join(' or '));
        }
        return parts.length ? parts.join(' or ') : 'any adventure';
    }

    function levelText(rule) {
        return rule.level > 0 ? ', level ' + rule.level + ' or higher' : '';
    }

    // The game lists what it accepts; only one plain name reads without a colon.
    function adventureText(step) {
        var head = STEPS[step.kind];
        var rule = step.rule;
        var text;
        if (!rule) {
            text = step.item ? head + ' ' + adventureName(step.item.split(',')[0]) : head;
        } else {
            var oneName = rule.names.length === 1 && rule.types.length === 0;
            text = head + (oneName ? ' ' : ': ') + askedText(rule, 'any') + levelText(rule);
        }
        if (!(step.amount > 1)) return text;
        return text + (S.kernel.is.finite(step.done) ?
            ' (' + step.done + ' of ' + step.amount + ' done)' : ' (' + step.amount + ')');
    }

    // The deposit of a geologist search, else null.
    function searchedName(step) {
        var deposit = S.modules.quests.depositOf(step);
        return deposit === null ? null : S.kernel.text.plain(S.core.locale.res(deposit));
    }

    function stepText(step) {
        // Every refill has the same item, so such a step is named by its deposit.
        if (step.refill) return S.core.locale.format(REFILL_TEXT, [S.kernel.text.plain(S.core.locale.res(step.refill))]);
        var deposit = searchedName(step);
        if (deposit !== null) return S.core.locale.format(SEARCH_TEXT, [deposit]);
        if (step.item && step.kind === S.QuestStep.Unknown) return 'Unknown step: ' + itemName(step);
        return S.core.locale.format(STEPS[step.kind] || STEPS[S.QuestStep.Unknown],
            [step.item ? itemName(step) : 'items']);
    }

    // The items still to make for a step that asks for an ordinary buff, as the game
    // counts what its runs yield, such as the deposit units of a refill. Empty for any
    // other step, also for a buff of which one run yields one, where the counter tells
    // the items already, and while the page, the yield or the progress cannot be read.
    function itemsLeftText(step) {
        if (!S.modules.quests.isBuffToMake(step) || !S.kernel.is.finite(step.done)) return '';
        var maker = S.modules.quests.makerOf(step.item);
        var per = S.core.production.yieldIn(maker.type, maker.order);
        if (!S.kernel.is.finite(per) || per === 1) return '';
        return ', ' + S.kernel.text.plural(Math.ceil((step.amount - step.done) / per), 'item') + ' left';
    }

    // With progress where it is known: what the game counts up is 'done', what
    // only has to be there is just counted.
    function stepLabel(step) {
        if (step.kind === S.QuestStep.AdventureCompleted) return adventureText(step);
        var text = stepText(step);
        if (step.tasks === true && S.kernel.is.finite(step.done) && step.amount > 0) {
            return text + ': ' + (step.amount - step.done) + ' of ' + step.amount + ' searches left';
        }
        if (S.kernel.is.finite(step.done) && step.amount > 0) {
            return text + ': ' + step.done + ' of ' + step.amount +
                (S.core.quests.isCounted(step) ? ' done' : '') + itemsLeftText(step);
        }
        return step.amount > 0 ? text + ' (' + step.amount + ')' : text;
    }

    // A refusal as a player reads it: without markup, and with a capital, as the
    // core's reasons start in lower case.
    function reasonText(reason) {
        if (reason === S.core.quests.UNREADABLE) return 'Quest book not readable yet';
        var text = S.kernel.text.plain(S.core.actions.refusalOf(reason));
        return text.charAt(0).toUpperCase() + text.slice(1);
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
            else out[entry.id] = has(last, entry.id) ? last[entry.id] : S.modules.quests.readRow(entry);
        }
        return out;
    }

    function dash() {
        return { $: $('<span>', { 'class': 'steward-muted' }).text(DASH) };
    }

    // A part whose own steps are listed is not a step of its own: they are
    // counted instead.
    function isCountedStep(step) {
        return !(step.kind === S.QuestStep.SubQuest && step.listed === true);
    }

    function stepCounts(row) {
        var open = 0;
        var all = 0;
        for (var k = 0; k < row.steps.length; k++) {
            if (!isCountedStep(row.steps[k])) continue;
            all++;
            if (row.steps[k].open !== false) open++;
        }
        return open + ' of ' + all;
    }

    // The part's name, or its place among the parts of the same quest.
    function partName(row, step) {
        var known = step.item ? S.core.locale.known('QUL', step.item) : null;
        if (known !== null) return S.kernel.text.plain(known);
        var n = 0;
        for (var k = 0; k < row.steps.length; k++) {
            var other = row.steps[k];
            if (other.kind === S.QuestStep.SubQuest && other.part === step.part) n++;
            if (other === step) break;
        }
        return 'Quest part ' + n;
    }

    function reasonBadge(reason) {
        var R = S.modules.quests.REASON;
        var kind = 'paused';
        if (reason === R.NotUnlocked) kind = 'tag';
        else if (reason === R.PartNotSeen) kind = 'busy';
        return { text: reasonText(reason), kind: kind };
    }

    // A part that is closed has been claimed, as the game closes it only then.
    function partBadge(step) {
        if (step.blocked !== null) return reasonBadge(step.blocked);
        if (step.open === false) return { text: 'Claimed', kind: 'ok' };
        return has(STATES, step.state) ? STATES[step.state] : null;
    }

    function hasOtherSteps(row, step) {
        for (var k = 0; k < row.steps.length; k++) {
            var other = row.steps[k];
            if (other.part === step.part && other.open !== false && !S.core.quests.isPayStep(other)) return true;
        }
        return false;
    }

    // Only a short resource is a name the game translates.
    function workDetail(work) {
        if (work.state === S.QuestWork.RunWaits) return reasonText(work.detail);
        if (work.state === S.QuestWork.RunGoing) return work.detail;
        return work.detail ? S.kernel.text.plain(S.core.locale.res(work.detail)) : 'resources';
    }

    // What stands in the step's way, else what steward does about it.
    function stepBadge(row, step) {
        if (step.blocked !== null) return reasonBadge(step.blocked);
        if (!step.work || !has(WORK, step.work.state)) return null;
        if (step.work.state === S.QuestWork.ToPay) {
            // A payment that is out shows on the step it was for.
            var paying = S.modules.quests.REASON.Paying;
            if (row.reason === paying) return { text: reasonText(paying), kind: 'busy' };
            if (hasOtherSteps(row, step)) return OTHERS_FIRST;
        }
        if (step.kind === S.QuestStep.SpecialistTask) return step.work.detail === true ? SEARCHING : SEARCH_WAITS;
        var work = WORK[step.work.state];
        return { text: S.core.locale.format(work.text, [workDetail(step.work)]), kind: work.kind };
    }

    function noteLine(h, text, badge, indented) {
        var attrs = { 'class': 'steward-note' };
        if (indented) attrs.style = PART_INDENT;
        var $d = $('<div>', attrs).append($('<span>').text(text));
        if (badge) $d.append(' ').append(h.badge(badge.kind, badge.text));
        return $d;
    }

    // Dropdown options of the choices, under a heading per group when there is
    // more than one. The options of one group stand together; one without a group
    // gets no heading.
    function pickOptions(options) {
        var out = [{ label: CHOOSE_TEXT, value: '' }];
        var heads = [];
        var last = null;
        for (var k = 0; k < options.length; k++) {
            var group = options[k].group;
            if (group && group !== last) {
                heads.push({ at: out.length, label: group });
                last = group;
            }
            out.push(options[k]);
        }
        // From the end, so the places before stay right.
        for (var i = heads.length - 1; heads.length > 1 && i >= 0; i--) {
            out.splice(heads[i].at, 0, { header: true, label: heads[i].label });
        }
        return out;
    }

    function pickLine($content, indented) {
        var attrs = { 'class': 'steward-note' };
        if (indented) attrs.style = PART_INDENT;
        return $('<div>', attrs).append($content);
    }

    // The lines that pick the template of an open adventure step: the choice, or
    // why there is none, and what a run does.
    function pickerLines(h, entry, step) {
        var choices = S.modules.quests.runs.choices(entry, step);
        var indented = !!step.part;
        var lines = [];
        if (choices.options.length === 0 && choices.picked === '') {
            var why = choices.unread ? UNREAD_TEXT :
                'No template for ' + askedText(step.rule, null) + levelText(step.rule);
            var $why = pickLine($('<span>').text(why), indented);
            if (!choices.unread) {
                $why.append(' ').append(h.button('Open adventure templates', {
                    size: 'sm',
                    onClick: function () { S.modules.adventures.dialog.open(); }
                }));
            }
            lines.push($why);
        } else {
            var $select = h.dropdown(pickOptions(choices.options), { ns: 'quests', path: 'picks.' + choices.key });
            lines.push(pickLine($select, indented));
        }
        lines.push(pickLine($('<span>', { 'class': 'steward-muted' }).text(RUN_TEXT), indented));
        return lines;
    }

    // The lines under a quest's row: its parts, its open steps, and the row's own
    // reason where no line already gives it. Null when there is nothing to say.
    function notes(h, entry, row) {
        var lines = [];
        var said = false;
        var openLines = 0;
        var reason = row.reason === null ? null : reasonText(row.reason);
        for (var k = 0; k < row.steps.length; k++) {
            var step = row.steps[k];
            var isPart = step.kind === S.QuestStep.SubQuest;
            if (!isPart && step.open === false) continue;
            var badge = isPart ? partBadge(step) : stepBadge(row, step);
            if (badge && badge.text === reason) said = true;
            if (step.open !== false) openLines++;
            lines.push(noteLine(h, isPart ? partName(row, step) : stepLabel(step), badge, !!step.part));
            if (step.kind === S.QuestStep.AdventureCompleted && step.open === true && step.rule) {
                lines = lines.concat(pickerLines(h, entry, step));
            }
        }
        if (reason !== null && !said) {
            var blockedRow = row.state === S.QuestState.Blocked && openLines === 0;
            lines.push(noteLine(h, reason, blockedRow ? STATES[row.state] : null, false));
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
            !on || row.steps.length === 0 ? dash() : stepCounts(row)
        ];
    }

    function settingsCard(h) {
        var $card = h.card({ icon: '❖', title: 'Quest settings' });
        var rare = S.modules.quests.rare;
        $card.append(h.field('Make quest items', 'Order missing quest items in the Provision House. Also order the items of its tabs ' +
            S.modules.quests.makePagesText() + ' that a quest asks you to make, and the buffs it asks you to apply. ' +
            (rare ? 'The Rarity Provision House makes items of its tabs ' + S.modules.quests.makePagesText(rare.PAGES) +
                ' that the Provision House does not offer. ' : '') +
            'Train the units a quest asks for in the barracks.',
            h.toggle({ ns: 'quests', path: 'produce', label: 'Make quest items' })));
        $card.append(h.field('Apply quest items', 'Use quest items on your buildings. Also use the buffs from your Star that a ' +
            'quest asks you to apply, on mines and masons first, then on farms, then on other workyards. ' +
            'Also put refills from your Star on your deposits when a quest asks for it.',
            h.toggle({ ns: 'quests', path: 'apply', label: 'Apply quest items' })));
        return $card;
    }

    function draw($main, h) {
        var s = h.settings('quests');
        var active = S.modules.quests.switchedOn(s);
        var isOn = {};
        for (var a = 0; a < active.length; a++) isOn[active[a].id] = true;
        var home = S.core.zone.isHome();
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
            var on = has(isOn, entry.id);
            trs.push(questRow(h, entry, rows[entry.id], on));
            var $notes = on && home ? notes(h, entry, rows[entry.id]) : null;
            if ($notes) trs.push({ span: $notes });
        }

        if (status.hold) $main.append(h.banner('Quests wait: ' + status.hold + '.'));
        var $card = h.card({ icon: '❖', title: 'Quests', meta: (active.length || 'none') + ' on' });
        $card.append(h.table({
            cols: [
                { label: 'On',         width: '8%',  cls: 'steward-c' },
                { label: 'Quest',      width: '28%' },
                { label: 'In Star',    width: '10%', cls: 'steward-num' },
                { label: 'State',      width: '28%' },
                { label: 'Open steps', width: '26%' }
            ],
            rows: trs
        }));
        if (!home) $card.append(h.empty('Away from home', AWAY_TEXT));
        $main.append($card);
        if (S.modules.quests.work) $main.append(settingsCard(h));
    }

    // The tab has no settings column, so the dashboard gives it no scrolling area
    // of its own and a panel of fixed height would cut the cards off.
    // One read pass, so all rows are judged on the same pool.
    function render($panel, h) {
        var $main = $('<div>', { 'class': 'steward-main' });
        $panel.append($main);
        S.kernel.hostRead.pass(function () { draw($main, h); });
    }

    // How many switched-on quests are in each state, as '1 running, 1 starting'.
    function stateCounts(on) {
        var home = S.core.zone.isHome();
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
            var on = S.modules.quests.switchedOn(s);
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
