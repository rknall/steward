/*
 * Default settings and settings readers for the mail module.
 *
 * Settings live in host's settings.json under 'steward.mail'.
 * The module's boot() writes these defaults on first run and adds any key
 * the stored settings lack, keeping every stored value.
 *
 * Bundle place: modules load in directory then file name order, so mail/
 * sits after geologists/ and before mining/; inside it module.js loads
 * first, then this file, then ui.js. Names from the other files are read
 * through S.modules.mail.* at call time.
 */

(function (S) {

    if (!S.modules.mail) S.modules.mail = {};

    S.modules.mail.defaultSettings = {
        // The switch on the Overview tile (and the native quick toggle). On
        // by default: the Collect tab card has no master switch, so a type
        // switched on there must work without a second, hidden step. With
        // every type off the module is idle anyway.
        enabled: true,

        // An S.MailKind value (e.g. MailKindLoot) -> true opens that type. A
        // missing key is off, so every type is off on a fresh install. Only
        // the kinds S.core.mail.openable() lists are read; a stored true for
        // any other kind is ignored.
        kinds: {}
    };

    function readSettings() {
        return S.kernel.settings.merged('mail', S.modules.mail.defaultSettings);
    }

    // The openable kinds switched on in s.kinds, in S.core.mail.openable()
    // order, whether or not the module is enabled. The card's switches show
    // this set.
    function picked(s) {
        s = s || readSettings();
        var out = [];
        var pick = (s && s.kinds) || {};
        var list = S.core.mail.openable();
        for (var i = 0; i < list.length; i++) {
            if (pick[list[i].kind] === true) out.push(list[i].kind);
        }
        return out;
    }

    // The kinds the module opens now: the picked kinds while enabled, else
    // none.
    function kindsOn(s) {
        s = s || readSettings();
        if (!s || s.enabled !== true) return [];
        return picked(s);
    }

    S.modules.mail.readSettings = readSettings;
    S.modules.mail.kindsOn      = kindsOn;
    S.modules.mail.picked       = picked;

}(Steward));
