/*
 * Default settings for the diagnostics module.
 *
 * Stored under steward.diagnostics. Shape:
 *
 *   {
 *     sampleMinutes: 3,
 *     sampleSeconds: 5
 *   }
 *
 * `sampleMinutes` is how long one run of Sample generals lasts, in whole
 * minutes (1-60). `sampleSeconds` is the time between two generals dumps of
 * that run, in whole seconds (2-60). The number of samples follows from the
 * two, so it is not stored. A stored value outside its range, not a whole
 * number or not a number at all reads as the default instead of being
 * clamped, so a hand-edited file never changes a run by surprise.
 *
 * Both are edited in the Diagnostics group of the Settings screen through
 * the shared settings buffer, so they apply on Save and Close discards them.
 * The sampler reads them at each Start, so a running sample keeps the values
 * it started with.
 *
 * Loads after army.js and module.js and before ui.js (modules load by
 * filename); army.js and ui.js read it at call time.
 */

(function (S) {

    if (!S.modules.diagnostics) S.modules.diagnostics = {};

    S.modules.diagnostics.defaultSettings = {
        sampleMinutes: 3,
        sampleSeconds: 5
    };

    // The ceiling keeps the one module-owned timer bounded while still
    // covering the 45-min adventures stuck-step default; the floor caps a
    // 60-min run at 1800 dumps.
    var MINUTES_MIN = 1;
    var MINUTES_MAX = 60;
    var SECONDS_MIN = 2;
    var SECONDS_MAX = 60;

    var LEN_LABEL = 'Sample length';
    var LEN_HELP = 'How long one run of Sample generals lasts. ' +
        MINUTES_MIN + '-' + MINUTES_MAX + ' min. Used by the next Start after Save.';
    var EVERY_LABEL = 'Sample every';
    var EVERY_HELP = 'Time between two generals dumps. ' +
        SECONDS_MIN + '-' + SECONDS_MAX + ' s.';

    // One range test for both the stored value and the typed one, so the
    // field never accepts what the reader would discard.
    function inRange(v, lo, hi) {
        return typeof v === 'number' && isFinite(v) && Math.floor(v) === v &&
            v >= lo && v <= hi;
    }

    // The stored settings with the defaults filled in; a stored key of the
    // wrong type reads as its default.
    function settingsNow() {
        return S.kernel.settings.merged('diagnostics', S.modules.diagnostics.defaultSettings,
            { only: true, typed: true });
    }

    function minutesOf(s) {
        var v = s ? s.sampleMinutes : undefined;
        if (inRange(v, MINUTES_MIN, MINUTES_MAX)) return v;
        return S.modules.diagnostics.defaultSettings.sampleMinutes;
    }

    function secondsOf(s) {
        var v = s ? s.sampleSeconds : undefined;
        if (inRange(v, SECONDS_MIN, SECONDS_MAX)) return v;
        return S.modules.diagnostics.defaultSettings.sampleSeconds;
    }

    // Typed text outside the range is refused (null), never clamped: the
    // field turns invalid while typing and reverts when left.
    function parseMinutes(text) {
        var n = S.kernel.ui.settingsParse.whole(text);
        return inRange(n, MINUTES_MIN, MINUTES_MAX) ? n : null;
    }

    function parseSeconds(text) {
        var n = S.kernel.ui.settingsParse.whole(text);
        return inRange(n, SECONDS_MIN, SECONDS_MAX) ? n : null;
    }

    // The length and interval the next Start uses. Only the stored values
    // count, never an unsaved edit, so Start does what Save last stored.
    function sampleSpan() {
        var s = settingsNow();
        return { minutes: minutesOf(s), seconds: secondsOf(s) };
    }

    // The two sampler fields, as sub fields of the Sample generals row. The
    // shown values lay the unsaved edit over the stored ones, so a group
    // drawn again while the screen is open keeps what was typed.
    function sampleFields(h) {
        var s = h.shown('diagnostics', settingsNow());
        return [
            h.field(LEN_LABEL, LEN_HELP, h.number({
                ns:    'diagnostics',
                path:  'sampleMinutes',
                value: minutesOf(s),
                unit:  'min',
                label: LEN_LABEL,
                parse: parseMinutes
            }), { sub: true }),
            h.field(EVERY_LABEL, EVERY_HELP, h.number({
                ns:    'diagnostics',
                path:  'sampleSeconds',
                value: secondsOf(s),
                unit:  's',
                label: EVERY_LABEL,
                parse: parseSeconds
            }), { sub: true })
        ];
    }

    S.modules.diagnostics.settings = {
        now:          settingsNow,
        sampleSpan:   sampleSpan,
        sampleFields: sampleFields,
        parseMinutes: parseMinutes,
        parseSeconds: parseSeconds,
        minutesOf:    minutesOf,
        secondsOf:    secondsOf
    };

}(Steward));
