/*
 * The home-island quests the quests module knows.
 *
 * The one list behind the settings, the start item names, the names and the rows.
 * An entry is { id, group, quest, start, ready }:
 *   id      the quest's own key; the settings key and the end of the start
 *           item's name
 *   group   one of S.QuestGroup (letter, mini or repeatable)
 *   quest   the name the quest has in the quest pool
 *   start   the star-menu item that starts it
 *   ready   true when the module may act on it; every other entry is listed
 *           only, whatever the settings say
 * A repeatable entry stands for a family of quests the game starts itself, so
 * it has match, a RegExp over the pool's quest names, and no quest or start.
 *
 * A listed pool name that has not been seen in the game is a guess. For a letter
 * quest it is the name its own quest items carry (requiresQuest). A wrong one
 * costs one start item at most: module.js notes a start and does not repeat it
 * while the quest was not seen.
 *
 * MAKE_PAGES are the pages of the Provision House whose items steward makes for a
 * quest: for a step that asks to make them, and for one that asks to apply an
 * ordinary buff. The game sorts its items on these pages, so no item is named here.
 * All other pages belong to an adventure, an event or a story. makerOf() is the one
 * place that says which building makes an item and under which name it is ordered.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it dashboard.js
 * loads first, then this file, module.js, rare.js, runs.js, settings.js, ui.js, and work.js where
 * present. The start item prefix comes from S.core.buffs, which
 * loads before every module.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    function startItem(id) {
        return S.core.buffs.QUEST_START_PREFIX + id;
    }

    function letter(id, ready) {
        return {
            id: id, group: S.QuestGroup.Letter, quest: 'BuffQuest' + id + 'Main', start: startItem(id),
            ready: ready === true
        };
    }

    // alias: the key inside the quest's name where it differs from the id.
    function mini(id, ready, alias) {
        return {
            id: id, group: S.QuestGroup.Mini, quest: 'BuffQuest' + (alias || id), start: startItem(id),
            ready: ready === true
        };
    }

    function family(id, match) {
        return { id: id, group: S.QuestGroup.Repeatable, match: match, ready: false };
    }

    var LIST = [
        letter('SharpClaw', true),
        letter('StrangeIdols', true),
        letter('Annoholics', true),
        letter('SilkCat', true),
        letter('Miranda'),
        letter('Vigilante', true),
        letter('SettlersBandits'),
        letter('LostCompass'),
        letter('AThreat'),
        mini('TheLittlePanda', true),
        mini('MysteriousCoin', true),
        mini('WeddingInvitation', true),
        mini('ANewStone', true, 'NewStone'),
        mini('SaveTheDeers', true),
        mini('WolfPuppy', true),
        family('Daily', /^Dai[A-Z]/),
        family('GuildDaily', /^GuiDai[A-Z]/),
        family('WeeklyChallenge', /WeeklyChallenge.*Main/),
        family('GhostLantern', /BuiBonus_GhostLantern_WeeklyQuest.*/),
        family('Starfall', /Starfall_Repeatable_.*_Main_lvl.*/)
    ];

    // Buffs, Resources and Deposits, by the number the game gives the page: its title
    // is a text in the player's language.
    var MAKE_PAGES = ['0', '1', '2'];

    // Who makes an ordinary item: { type, order, rare }, false when no building steward
    // may use makes it, null while that cannot be read. type is the production type,
    // order the name the item has in its queue. The Provision House comes first;
    // S.modules.quests.rare, where present, is asked only for what it does not offer,
    // and marks its answer with rare: true.
    function makerOf(item) {
        var P = S.core.production;
        var page = P.provisionPage(item);
        if (page === null) return null;
        if (page !== false) {
            return MAKE_PAGES.indexOf(page) >= 0 ? { type: P.queueIdFor(item), order: item, rare: false } : false;
        }
        return S.modules.quests.rare ? S.modules.quests.rare.makerOf(item) : false;
    }

    // Whether a step asks to make an ordinary buff steward may order: true, false, or
    // null while the maker of the item cannot be read. step is a step of
    // S.core.quests or a row step.
    function isBuffToMake(step) {
        if (step.kind !== S.QuestStep.BuffProduced || typeof step.item !== 'string') return false;
        var maker = makerOf(step.item);
        return maker === null ? null : maker !== false;
    }

    // The titles of these pages, without an argument those of MAKE_PAGES, as the game
    // shows them, for a text: 'A, B and C'.
    function makePagesText(pages) {
        var names = (pages || MAKE_PAGES).map(function (page) {
            return S.kernel.text.plain(S.core.production.buffPageTitle(page));
        });
        var last = names.pop();
        return names.join(', ') + ' and ' + last;
    }

    // The deposit type a step's geologist search is for, or null: any other step,
    // an explorer's task, and a name no deposit type has.
    function depositOf(step) {
        if (step.kind !== S.QuestStep.SpecialistTask) return null;
        var types = S.core.deposits.types();
        for (var i = 0; i < types.length; i++) {
            if (types[i].typeString === step.item) return types[i].name;
        }
        return null;
    }

    // The deposit a step that names the item of every refill is for: false for a step
    // with another item, null when unreadable, '' when the step takes any deposit or
    // several.
    function refillName(step) {
        if (step.item !== S.core.deposits.refill.TYPE) return false;
        var text = S.core.quests.refillText(step);
        if (typeof text !== 'string') return null;
        return text.indexOf(',') >= 0 || text.indexOf('*') >= 0 ? '' : S.kernel.is.trim(text);
    }

    // refillName() of a step that asks to use refills, false for every other step.
    function refillOf(step) {
        return step.kind === S.QuestStep.BuffApplied ? refillName(step) : false;
    }

    // The entry with this id, or null.
    function byId(id) {
        for (var i = 0; i < LIST.length; i++) {
            if (LIST[i].id === id) return LIST[i];
        }
        return null;
    }

    S.modules.quests.LIST = LIST;
    S.modules.quests.byId = byId;
    S.modules.quests.makerOf = makerOf;
    S.modules.quests.isBuffToMake = isBuffToMake;
    S.modules.quests.makePagesText = makePagesText;
    S.modules.quests.depositOf = depositOf;
    S.modules.quests.refillName = refillName;
    S.modules.quests.refillOf = refillOf;

}(Steward));
