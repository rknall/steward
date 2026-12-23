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
 * quest, and only for a step that asks to make them. The game sorts its items on
 * these pages, so no item is named here. All other pages belong to an adventure, an
 * event or a story.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it dashboard.js
 * loads first, then this file, module.js, runs.js, settings.js, ui.js, and work.js where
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

    // Whether a step asks to make an ordinary buff steward may order: true, false, or
    // null while the page of the item cannot be read. step is a step of
    // S.core.quests or a row step.
    function isBuffToMake(step) {
        if (step.kind !== S.QuestStep.BuffProduced || typeof step.item !== 'string') return false;
        var page = S.core.production.provisionPage(step.item);
        return page === null ? null : MAKE_PAGES.indexOf(page) >= 0;
    }

    // The titles of those pages as the game shows them, for a text: 'A, B and C'.
    function makePagesText() {
        var names = MAKE_PAGES.map(function (page) {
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

    // The entry with this id, or null.
    function byId(id) {
        for (var i = 0; i < LIST.length; i++) {
            if (LIST[i].id === id) return LIST[i];
        }
        return null;
    }

    S.modules.quests.LIST = LIST;
    S.modules.quests.byId = byId;
    S.modules.quests.isBuffToMake = isBuffToMake;
    S.modules.quests.makePagesText = makePagesText;
    S.modules.quests.depositOf = depositOf;

}(Steward));
