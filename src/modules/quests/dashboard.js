/*
 * Dashboard surface for the quests module.
 *
 * The Quests card on its own Quests tab, and the Overview tile. This file only
 * sets S.modules.quests.surface, the spec module.js registers with; what is
 * drawn lives in ui.js.
 *
 * Bundle place: modules load in directory then file name order, so quests/
 * sits after production/ and before updater/; inside it this file loads first,
 * before list.js, module.js, rare.js, runs.js, settings.js, and then ui.js and work.js where
 * present. The render and tiles hooks therefore look up
 * S.modules.quests.* at call time.
 */

(function (S) {

    if (!S.modules.quests) S.modules.quests = {};

    S.modules.quests.surface = {
        ui: {
            tab: 'quests',
            section: {
                id:      'quests',
                title:   'Quests',
                heading: 'Quests',
                icon:    '❖',
                render: function ($main, h) {
                    if (S.modules.quests.render) S.modules.quests.render($main, h);
                },
                tiles: function (h) {
                    return S.modules.quests.tiles ? S.modules.quests.tiles(h) : [];
                }
            }
        }
    };

}(Steward));
