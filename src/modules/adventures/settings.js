/*
 * Default settings for the adventures module.
 *
 * Stored under steward.adventures. Shape:
 *
 *   {
 *     lastDir:              '',
 *     stuckMinutes:         45,
 *     busyRefreshMinutes:   5,
 *     mapGapSeconds:        180,
 *     retrain:              false,
 *     retrainSettlersOnly:  false,
 *     retrainResourcesOnly: false,
 *     pauseHome:            true
 *   }
 *
 * `lastDir` is the folder the battle-file picker last opened from, so the
 * next pick starts there.
 *
 * `stuckMinutes` is the stuck-step limit: a run step on the island that has
 * watched a wait this many minutes takes a zone trip home and back, which
 * makes the host refresh what it reports. 0 switches the trip off. It is
 * edited in the Adventures group of the Settings screen. `stuckMinutes()`
 * is the reader the trip uses.
 *
 * `busyRefreshMinutes` is the busy gate refresh: a wave Gate that has
 * watched a wait on a busy general this many minutes sends the game's own
 * Update (the server resends the island), and again each time the wait lasts
 * that long once more. The game can keep showing a general busy after his
 * battle is over, and the Update clears it. It leaves the stuck-step limit
 * and its trip alone. Allowed values are 0..60 whole minutes, 0 switches it
 * off; any other stored value, or a missing one, reads as 5.
 * `busyRefreshMinutes()` is its reader.
 *
 * `mapGapSeconds` is the wait in seconds before every map start, counted
 * from the moment the last map seen closed (or from the last start of a run
 * that is gone). Allowed values are 30..600 s; any other stored value, or a
 * missing one, reads as 180. It is edited in the Adventures group of the
 * Settings screen and read on every pass, so a change applies to a run that
 * is already waiting. `mapGapSeconds()` is its reader.
 *
 * `retrain` switches retraining of the troops lost on a map on or off for
 * every run. It is read again each time a run reaches Snapshot, Account,
 * Population and Retrain, so a change takes effect in the middle of a run.
 * A `retrain` key in an older template file or run file is ignored, because
 * this setting decides unless a running queue sets its own Retrain option.
 * `retrainOn()` is its reader.
 *
 * `retrainSettlersOnly`, while retraining is on, skips retraining and moves
 * on instead of pausing when free settlers cannot cover the orders and
 * cannot be topped up with a population buff. `retrainSettlersOnly()` is its
 * reader. `retrainResourcesOnly`, while retraining is on, skips retraining
 * and moves on instead of pausing when the home island lacks any other cost
 * of the orders; an amount that cannot be read is waited for, never judged
 * short. `retrainResourcesOnly()` is its reader. The two sub-switches are
 * independent: with both on, a retrain needs enough settlers and enough
 * resources. All three switches default to off, and any stored value that
 * is not exactly `true` reads as off, so a hand-edited file never turns
 * them on. On the Settings screen the two sub-switches are greyed out while
 * `retrain` is off, since they have no effect then; their stored values are
 * kept.
 *
 * `pauseHome`, when a run pauses on a problem (any pause but the user's own
 * Pause and a template Pause step) while the client is away from home, sends
 * the client to the home island once, so the home modules keep working. The
 * attempt is bounded by the zone-jump timing in away.js: one visit, one more
 * if home has not loaded after the jump wait, and it gives up at the jump
 * retry limit. The run stays paused with its reason, and Resume needs the
 * island viewed again. The open map keeps its game timer meanwhile. It
 * defaults to on and only a stored `false` switches it off. `pauseHomeOn()`
 * is its reader.
 *
 * Run templates are not settings: each one is its own JSON file under the
 * steward folder (see templates.js), so they can be shared and survive a
 * profile switch. All module settings are scalars that are only ever
 * overwritten, never removed, so the host's merging write is correct for
 * them. One known overlap: the Settings screen snapshots the adventures
 * buffer when it is first used, so a `lastDir` the template dialog writes
 * while that buffer is dirty is overwritten by Save; `lastDir` is only the
 * dialog's start folder, so this is accepted.
 *
 * Older versions also stored a module-wide default horseshoe. That stored
 * key is ignored without any migration, because only keys present in these
 * defaults are read.
 *
 * The run request and the running wave executor's state are not settings
 * either: they live in their own steward file (see state.js), written whole
 * on every change, because the host's merging write would keep stale keys of
 * a shrinking object.
 *
 * There is no `enabled` key: the executor only acts while the user has
 * started a run, and Pause and Stop in the menu switch it off.
 */

(function (S) {

    if (!S.modules.adventures) S.modules.adventures = {};

    S.modules.adventures.defaultSettings = {
        lastDir:              '',
        stuckMinutes:         45,
        busyRefreshMinutes:   5,
        mapGapSeconds:        180,
        retrain:              false,
        retrainSettlersOnly:  false,
        retrainResourcesOnly: false,
        pauseHome:            true
    };

    // The stored settings with the defaults filled in. templates.js owns the
    // reader and is read at call time, so every reader below sees the same
    // values.
    function settingsNow() {
        return S.modules.adventures.templates.settings();
    }

    // A stored limit that is not a usable minute count falls back to the
    // default, so a hand-edited or missing value never disables the trip.
    function minutesOf(s) {
        var m = s ? s.stuckMinutes : undefined;
        if (typeof m === 'number' && isFinite(m) && m >= 0) return m;
        return S.modules.adventures.defaultSettings.stuckMinutes;
    }

    // The busy gate refresh is cheap, so 0 may switch it off; the ceiling
    // keeps a typo from turning it into a second stuck limit.
    var BUSY_REFRESH_MAX = 60;
    var BUSY_REFRESH_LABEL = 'Busy gate refresh';
    var BUSY_REFRESH_HELP = 'A wave Gate that waits this long on a busy general asks the game to resend ' +
        'the island, and again each time it waits that long. 0-' + BUSY_REFRESH_MAX + ' min, 0 turns it off.';

    // One range test for both the stored value and the typed one, so the
    // editor never accepts what the reader would discard.
    function busyRefreshInRange(v) {
        return typeof v === 'number' && isFinite(v) && Math.floor(v) === v &&
            v >= 0 && v <= BUSY_REFRESH_MAX;
    }

    // A stored interval outside the range reads as the default instead of
    // being clamped, so a hand-edited file never changes it by surprise.
    function busyRefreshOf(s) {
        var v = s ? s.busyRefreshMinutes : undefined;
        if (busyRefreshInRange(v)) return v;
        return S.modules.adventures.defaultSettings.busyRefreshMinutes;
    }

    // Typed text outside the range is refused (null), never clamped.
    function parseBusyRefresh(text) {
        var n = S.kernel.ui.settingsParse.whole(text);
        return busyRefreshInRange(n) ? n : null;
    }

    // The map gap is a precaution kept since an earlier game lockout, so the
    // floor keeps it from being switched off and the ceiling keeps a typo
    // from stalling a series for hours.
    var GAP_SECONDS_MIN = 30;
    var GAP_SECONDS_MAX = 600;
    var GAP_LABEL = 'Wait between maps';
    var GAP_HELP = 'Time kept after a map closes before the next map starts. ' +
        GAP_SECONDS_MIN + '-' + GAP_SECONDS_MAX + ' s.';

    // One range test for both the stored value and the typed one, so the
    // editor never accepts what the reader would discard.
    function gapInRange(v) {
        return typeof v === 'number' && isFinite(v) &&
            v >= GAP_SECONDS_MIN && v <= GAP_SECONDS_MAX;
    }

    // A stored gap outside the range reads as the default instead of being
    // clamped, so a hand-edited file never shortens the gap by surprise.
    function gapSecondsOf(s) {
        var v = s ? s.mapGapSeconds : undefined;
        if (gapInRange(v)) return v;
        return S.modules.adventures.defaultSettings.mapGapSeconds;
    }

    // Typed text outside the range is refused (null), never clamped: the
    // field turns invalid while typing and reverts when left.
    function parseGap(text) {
        var n = S.kernel.ui.settingsParse.whole(text);
        return gapInRange(n) ? n : null;
    }

    var RETRAIN_LABEL = 'Retrain lost troops';
    var SETTLERS_LABEL = 'Only with enough settlers';
    var SETTLERS_HELP = 'With too few settlers and no population buff, skip retraining instead of pausing the series';
    var RESOURCES_LABEL = 'Only with enough resources';
    var RESOURCES_HELP = 'With too few resources on the home island for the lost troops, skip retraining ' +
        'instead of pausing the series';
    var RETRAIN_NEEDS = 'Needs ' + RETRAIN_LABEL;
    var PAUSE_HOME_LABEL = 'Go home on a problem pause';
    var PAUSE_HOME_HELP = 'When a run pauses on a problem, go to the home island once so home ' +
        'modules keep working; the run stays paused';

    // One switch under Retrain lost troops, greyed out with a pointer to
    // that switch while it is off. The stored value is shown either way.
    function retrainSub(h, s, path, label, help, enabled) {
        var $toggle = h.toggle({
            ns:       'adventures',
            path:     path,
            checked:  s[path] === true,
            disabled: !enabled,
            label:    label
        });
        var $field = h.field(label, enabled ? help : RETRAIN_NEEDS, $toggle,
            { sub: true, disabled: !enabled });
        return { $toggle: $toggle, $field: $field, help: help };
    }

    // Greys a sub-switch out or back in where it stands, without a redraw.
    function enableSub(sub, enable) {
        sub.$field.toggleClass('steward-dis', !enable);
        sub.$field.children('.steward-field-lbl').children('.steward-field-help')
            .text(enable ? sub.help : RETRAIN_NEEDS);
        sub.$toggle.toggleClass('steward-disabled', !enable);
        sub.$toggle.children('input').prop('disabled', !enable);
    }

    // The Adventures group of the Settings screen. Reads and writes go
    // through the shared settings buffer, so Save and Close on the screen
    // cover these fields. The shown values have the defaults filled in, and
    // the baseline makes them the saved state, so a default nobody stored
    // does not count as a change.
    S.modules.adventures.renderSettings = function ($main, h) {
        h.baseline('adventures', settingsNow());
        var s = h.settings('adventures');

        var $run = h.card({ icon: '⚔', title: 'Running an adventure' });
        $run.append(h.field('Stuck step limit',
            'A step on the island that waits this long goes home and back. 0 turns it off.',
            h.number({
                ns:    'adventures',
                path:  'stuckMinutes',
                value: minutesOf(s),
                unit:  'min',
                label: 'Stuck step limit'
            })));
        $run.append(h.field(BUSY_REFRESH_LABEL, BUSY_REFRESH_HELP,
            h.number({
                ns:    'adventures',
                path:  'busyRefreshMinutes',
                value: busyRefreshOf(s),
                unit:  'min',
                label: BUSY_REFRESH_LABEL,
                parse: parseBusyRefresh
            })));
        $run.append(h.field(GAP_LABEL, GAP_HELP,
            h.number({
                ns:    'adventures',
                path:  'mapGapSeconds',
                value: gapSecondsOf(s),
                unit:  's',
                label: GAP_LABEL,
                parse: parseGap
            })));
        $main.append($run);

        // The two sub-switches only mean something while retraining is on,
        // so they follow the buffered retrain switch in place: a redraw here
        // would run at the blur of another field and swallow a Save click.
        var retrainOn = s.retrain === true;
        var subs = [
            retrainSub(h, s, 'retrainSettlersOnly', SETTLERS_LABEL, SETTLERS_HELP, retrainOn),
            retrainSub(h, s, 'retrainResourcesOnly', RESOURCES_LABEL, RESOURCES_HELP, retrainOn)
        ];

        var $after = h.card({ title: 'After each map' });
        $after.append(h.field(RETRAIN_LABEL, 'Order the troops lost on the map', h.toggle({
            ns:       'adventures',
            path:     'retrain',
            checked:  retrainOn,
            label:    RETRAIN_LABEL,
            onChange: function (on) {
                var i;
                for (i = 0; i < subs.length; i++) enableSub(subs[i], on === true);
            }
        })));
        for (var i = 0; i < subs.length; i++) $after.append(subs[i].$field);
        $after.append(h.field(PAUSE_HOME_LABEL, PAUSE_HOME_HELP, h.toggle({
            ns:      'adventures',
            path:    'pauseHome',
            checked: s.pauseHome !== false,
            label:   PAUSE_HOME_LABEL
        })));
        $main.append($after);

        $main.append(h.banner('Templates have their own window. Runs start from ~Steward~ › Adventures ' +
            'and are paused or stopped in the ~Adventures~ menu.', {
            icon:    'ℹ',
            $action: h.button('Run templates…', {
                size:    'sm',
                onClick: function () {
                    var d = S.modules.adventures.dialog;
                    if (d && d.open) d.open();
                }
            })
        }));
    };

    // The stored stuck-step limit in minutes. The trip and the Settings
    // summary both read it here, so they never disagree.
    S.modules.adventures.stuckMinutes = function () {
        return minutesOf(settingsNow());
    };

    // The busy gate refresh interval in minutes, 0 when off. The refresh
    // reads it on every Gate pass, so a saved change applies at once.
    S.modules.adventures.busyRefreshMinutes = function () {
        return busyRefreshOf(settingsNow());
    };

    // The wait in seconds before every map start. The map-start gap and its
    // log lines read it at call time, so a saved change reaches a waiting run.
    S.modules.adventures.mapGapSeconds = function () {
        return gapSecondsOf(settingsNow());
    };

    // Whether lost troops are retrained. The run steps, the run state and the
    // summary all read it here; only a stored `true` switches it on.
    S.modules.adventures.retrainOn = function () {
        return settingsNow().retrain === true;
    };

    // Whether a settler shortage skips retraining instead of pausing the run.
    S.modules.adventures.retrainSettlersOnly = function () {
        return settingsNow().retrainSettlersOnly === true;
    };

    // Whether a resource shortage skips retraining instead of pausing the run.
    S.modules.adventures.retrainResourcesOnly = function () {
        return settingsNow().retrainResourcesOnly === true;
    };

    // Whether a problem pause away from home sends the client home once.
    // The pause trip and the summary read it here; only a stored `true`
    // switches it on.
    S.modules.adventures.pauseHomeOn = function () {
        return settingsNow().pauseHome !== false;
    };

    // Section summary, from the same readers the run uses.
    S.modules.adventures.settingsSummary = function () {
        var a = S.modules.adventures;
        var m = a.stuckMinutes();
        var text = m > 0 ? 'stuck limit ' + m + ' min' : 'stuck limit off';
        var g = a.busyRefreshMinutes();
        text += g > 0 ? ', gate refresh ' + g + ' min' : ', gate refresh off';
        if (!a.retrainOn()) text += ', retrain off';
        else {
            text += ', retrain on';
            if (a.retrainSettlersOnly()) text += ', settlers only';
            if (a.retrainResourcesOnly()) text += ', resources only';
        }
        // Only named when on, so the summary of an untouched setup is unchanged.
        if (a.pauseHomeOn()) text += ', home on pause';
        return text;
    };

}(Steward));
