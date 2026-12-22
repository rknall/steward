/*
 * Default settings and settings readers for the quests module.
 *
 * Settings live in host's settings.json under 'steward.quests'. The module's
 * boot() writes these defaults on first run and adds any key the stored
 * settings lack, keeping every stored value.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it a dashboard.js would
 * load first, then list.js, module.js, this file, and then ui.js and work.js
 * where present. Names from the other files are read through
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

        // Whether the quest items are produced and applied.
        produce: true,
        apply: true
    };

    function readSettings() {
        return S.kernel.settings.merged('quests', S.modules.quests.defaultSettings);
    }

    // The list entries the module acts on, in list order: ready ones switched
    // on, none while the module is off. A stored true for an entry that is
    // not ready is ignored.
    function questsOn(s) {
        s = s || readSettings();
        var out = [];
        if (!s || s.enabled !== true) return out;
        var pick = s.quests || {};
        var list = S.modules.quests.LIST;
        for (var i = 0; i < list.length; i++) {
            if (list[i].ready === true && pick[list[i].id] === true) out.push(list[i]);
        }
        return out;
    }

    S.modules.quests.readSettings = readSettings;
    S.modules.quests.questsOn     = questsOn;

}(Steward));
