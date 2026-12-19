/*
 * Localization wrapper.
 *
 * Thin layer over the host loca.GetText. Centralises category strings
 * ('BUI', 'RES', …) so a typo doesn't ship, and provides a string formatter
 * that survives the AIR-32 ban on template literals. `known` returns the host
 * text or null, to tell an untranslated key apart from a translated one.
 * `named` prints 'Text (key)' for a log or pause line, so a player sees the
 * name and the key stays findable.
 */

(function (S) {

    function safeText(category, key) {
        if (!key) return '';
        try {
            if (typeof loca !== 'undefined' && loca && typeof loca.GetText === 'function') {
                var v = loca.GetText(category, key);
                if (v && typeof v === 'string' && v.length > 0) return v;
            }
        } catch (e) {
            S.kernel.warn('locale', 'GetText threw for', category + ':' + key, ':', e);
        }
        return key;
    }

    // The host text for a key, or null when the host has none (empty key,
    // no text, or the text is the key itself).
    function known(category, key) {
        var v = safeText(category, key);
        return (v && v !== key) ? v : null;
    }

    // How a host key is printed in a log or pause line: 'Text (key)' when the
    // host has a text for it, the bare key otherwise (no text, loca not ready,
    // text equal to the key). Loca text may carry markup, so it is cleaned with
    // S.kernel.text.plain. Nothing is cached: a locale that becomes ready later
    // shows on the next print.
    function named(category, key) {
        var k = (key === null || key === undefined) ? '' : String(key);
        var v = known(category, k);
        if (v === null) return k;
        var p = S.kernel.text.plain(v);
        return (p && p !== k) ? p + ' (' + k + ')' : k;
    }

    function format(template, args) {
        if (typeof template !== 'string') return '';
        if (!args || !args.length) return template;
        var out = template;
        for (var i = 0; i < args.length; i++) {
            // Use indexOf-loop replace to avoid RegExp creation per arg.
            var token = '{' + i + '}';
            var idx = out.indexOf(token);
            while (idx !== -1) {
                out = out.substring(0, idx) + String(args[i]) + out.substring(idx + token.length);
                idx = out.indexOf(token, idx + String(args[i]).length);
            }
        }
        return out;
    }

    S.core.locale = {
        text:   safeText,
        known:  known,
        named:  named,
        bui:    function (k) { return safeText('BUI', k); },
        res:    function (k) { return safeText('RES', k); },
        buiNamed: function (k) { return named('BUI', k); },
        resNamed: function (k) { return named('RES', k); },
        lab:    function (k) { return safeText('LAB', k); },
        adn:    function (k) { return safeText('ADN', k); },
        qul:    function (k) { return safeText('QUL', k); },
        mel:    function (k) { return safeText('MEL', k); },
        alt:    function (k) { return safeText('ALT', k); },
        spe:    function (k) { return safeText('SPE', k); },
        format: format
    };

}(Steward));
