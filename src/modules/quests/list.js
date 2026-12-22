/*
 * The home-island quests the quests module knows.
 *
 * The one list behind the settings, the start items, the names and the rows.
 * An entry is { id, group, quest, start, items, ready }:
 *   id      the quest's own key; the settings key and the end of the start
 *           item's name
 *   group   'letter', 'mini' or 'repeatable'
 *   quest   the name the quest has in the quest pool
 *   start   the star-menu item that starts it
 *   items   the items that can be produced only while this quest is active
 *   ready   true when the module may act on it; every other entry is listed
 *           only, whatever the settings say
 * A repeatable entry stands for a family of quests the game starts itself, so
 * it has match, a RegExp over the pool's quest names, and no quest or start.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it a dashboard.js would
 * load first, then this file, module.js, settings.js, and then ui.js and
 * work.js where present. The start item prefix comes from S.core.buffs, which
 * loads before every module.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    function startItem(id) {
        return S.core.buffs.QUEST_START_PREFIX + id;
    }

    function letter(id, items) {
        return {
            id: id, group: 'letter', quest: 'BuffQuest' + id + 'Main', start: startItem(id),
            items: items, ready: false
        };
    }

    // alias: the key inside the quest's name where it differs from the id.
    function mini(id, items, ready, alias) {
        return {
            id: id, group: 'mini', quest: 'BuffQuest' + (alias || id), start: startItem(id),
            items: items, ready: ready === true
        };
    }

    function family(id, match) {
        return { id: id, group: 'repeatable', match: match, items: [], ready: false };
    }

    var LIST = [
        letter('SharpClaw', ['EffectBuffArmoredCage']),
        letter('Annoholics', ['EffectBuffLiveStage', 'EffectBuffLute', 'EffectBuffFlute', 'EffectBuffDrum']),
        letter('SilkCat', ['EffectBuffTentDecoration', 'EffectBuffCatChow', 'EffectBuffScratchingPost']),
        letter('Miranda', ['EffectBuffMessengerPigeon', 'EffectBuffVitaminRemedy']),
        letter('Vigilante', ['EffectBuffFakeCoins', 'EffectBuffFlimsyProp']),
        letter('SettlersBandits', ['EffectBuffRulebook', 'EffectBuffDice']),
        letter('LostCompass', ['EffectBuffChestKey']),
        letter('AThreat', ['EffectBuffSpyglass']),
        mini('TheLittlePanda', ['EffectBuffPandaCage'], true),
        mini('MysteriousCoin', []),
        mini('WeddingInvitation', ['EffectBuffWeddingCake'], true),
        mini('ANewStone', [], false, 'NewStone'),
        mini('SaveTheDeers', []),
        mini('WolfPuppy', []),
        family('Daily', /^Dai[A-Z]/),
        family('GuildDaily', /^GuiDai[A-Z]/),
        family('WeeklyChallenge', /WeeklyChallenge.*Main/),
        family('GhostLantern', /BuiBonus_GhostLantern_WeeklyQuest.*/),
        family('Starfall', /Starfall_Repeatable_.*_Main_lvl.*/)
    ];

    // The entry with this id, or null.
    function byId(id) {
        for (var i = 0; i < LIST.length; i++) {
            if (LIST[i].id === id) return LIST[i];
        }
        return null;
    }

    S.modules.quests.LIST = LIST;
    S.modules.quests.byId = byId;

}(Steward));
