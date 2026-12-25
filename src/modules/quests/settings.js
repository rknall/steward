/*
 * Default settings and settings readers for the quests module.
 *
 * Settings live in host's settings.json under 'steward.quests'. The module's
 * boot() writes these defaults on first run and adds any key the stored
 * settings lack, keeping every stored value.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it dashboard.js
 * loads first, then list.js, module.js, rare.js, runs.js, this file, ui.js, and work.js where
 * present. Names from the other files are read through
 * S.modules.quests.* at call time.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    S.modules.quests.defaultSettings = {
        // The module's own switch. On by default: with every quest off the
        // module is idle anyway, and a quest switched on must work without a
        // second step.
        enabled: true,

        // Quest id (list.js) -> true runs that quest. A missing key is off,
        // so every quest is off on a fresh install. Off is stored as false
        // and never by removing the key: the client merges stored settings,
        // so a removed key would keep its old value.
        quests: {},

        // Whether what quests ask for is made (quest items, ordinary buffs to make or
        // to apply, and units), and whether quest items, the ordinary buffs a step
        // asks to apply and the refills it asks to put on deposits are used. Without
        // apply no buff is made just to be used.
        produce: true,
        apply: true,

        // Step key (runs.js) -> the adventure template to run for that step, as
        // the text of S.modules.adventures.queues.pickText. '' or a missing key:
        // nothing picked, and never removed for the same reason as above. It
        // stays while the quest is off, so the next round uses it again.
        picks: {}
    };

    function readSettings() {
        return S.kernel.settings.merged('quests', S.modules.quests.defaultSettings);
    }

    // The list entries switched on in the given settings, in list order,
    // whether or not the module itself is on. A stored true for an entry that
    // is not ready is ignored. The caller passes the settings, so the card can
    // ask about the ones it shows before they are saved.
    function switchedOn(s) {
        var out = [];
        var pick = (s && s.quests) || {};
        var list = S.modules.quests.LIST;
        for (var i = 0; i < list.length; i++) {
            if (list[i].ready === true && pick[list[i].id] === true) out.push(list[i]);
        }
        return out;
    }

    // The list entries the module acts on: the switched-on ones, none while
    // the module is off.
    function questsOn(s) {
        s = s || readSettings();
        if (!s || s.enabled !== true) return [];
        return switchedOn(s);
    }

    S.modules.quests.readSettings = readSettings;
    S.modules.quests.switchedOn   = switchedOn;
    S.modules.quests.questsOn     = questsOn;

}(Steward));
