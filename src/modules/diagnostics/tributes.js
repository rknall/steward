/*
 * Tribute probe.
 *
 * Read-only dump of what the tribute feature decides on, for the home island:
 * per tribute building (Christmas Tree, Balloon Market, Flying House, Ghost
 * Ship, Smokehouse Mini) the placed count, the collectible flag, each
 * instance's grid, selectable flag, owner and level, and for the first
 * instance the members
 * that could carry a readiness flag; every pool quest that looks like a
 * tribute timer with its mode, state and end conditions; both timer-quest
 * lookups per kind; the state the tribute list derives; and the star-menu
 * boxes. Logged under category diag:tribute, so a user can paste the lines
 * back when a tribute is misread.
 *
 * Never enqueues queue work. Never sends a packet or clicks a building.
 *
 * Loads after storehouse.js and before ui.js; every helper is read at call
 * time.
 */

(function (S) {

    if (!S.modules.diagnostics) S.modules.diagnostics = {};

    var CAT = 'diag:tribute';

    // Members of a building or quest that might hold a readiness flag or a
    // timer key.
    var MEMBER_RX = /bonus|quest|timer|tribute|gift|loot|reward|cooldown|ready|collect|harvest|click|state/i;

    // Pool quests that can belong to a tribute building.
    var QUEST_RX = /BuiBonus|Christmas|Balloon|FlyingHouse|Ghost/i;

    // Star-menu boxes the tributes land in.
    var BOX_RX = /Loottable_(GiftChristmasTree|BalloonMarket|FlyingHouse|Ghost)/;

    function line() {
        var parts = [];
        for (var i = 0; i < arguments.length; i++) parts.push(String(arguments[i]));
        S.kernel.log(CAT, parts.join(' '));
    }

    // One failed read becomes text in the line, never an abort.
    function val(fn) {
        try {
            var v = fn();
            return v === undefined ? 'undefined' : v;
        } catch (e) {
            return 'ERR ' + e;
        }
    }

    function listOf(vec) {
        return S.kernel.hostRead.list(vec) || [];
    }

    // The matching member names of an object, through the reflection helper.
    function members(obj, label) {
        var R = S.kernel.reflect;
        var d = R ? R.describe(obj) : null;
        if (!d || d.error !== undefined) {
            line('  ' + label + ' reflect:', d ? d.error : 'n/a');
            return;
        }
        var hit = [];
        var lists = [d.accessors || [], d.variables || [], d.methods || []];
        for (var i = 0; i < lists.length; i++) {
            for (var k = 0; k < lists[i].length; k++) {
                if (MEMBER_RX.test(lists[i][k].name)) hit.push(lists[i][k].name);
            }
        }
        line('  ' + label + ' class=' + d.name + ' matching members: ' + hit.join(','));
    }

    function buildingLines(kind) {
        var name = kind.building;
        var zone = game.gi.mCurrentPlayerZone;
        var vec = val(function () { return zone.mStreetDataMap.getBuildingsByName_vector(name); });
        var all = (vec && typeof vec === 'object') ? listOf(vec) : [];
        var cm = val(function () { return game.def('Collections::CollectionsManager').getInstance(); });
        line('building ' + name + ' count=' + all.length + ' collectibleFlag=' +
            val(function () { return cm.getBuildingIsCollectible(name); }));
        for (var k = 0; k < all.length; k++) {
            var b = all[k];
            line('  grid=' + val(function () { return b.GetGrid(); }) +
                ' selectable=' + val(function () { return b.mIsSelectable; }) +
                ' playerId=' + val(function () { return b.getPlayerID(); }) +
                ' level=' + val(function () { return b.GetUpgradeLevel(); }));
            if (k === 0) members(b, name);
        }
    }

    function endLines(def) {
        var ec = val(function () { return def.endConditions_vector; });
        var all = (ec && typeof ec === 'object') ? listOf(ec) : [];
        for (var e = 0; e < all.length; e++) {
            var c = all[e];
            line('  end[' + e + '] action=' + val(function () { return c.action_string; }) +
                ' item=' + val(function () { return c.item_string; }) +
                ' name=' + val(function () { return c.name_string; }) +
                ' amount=' + val(function () { return c.amount; }) +
                ' time=' + val(function () { return c.time; }) +
                ' duration=' + val(function () { return c.duration; }));
        }
    }

    function questLines() {
        var vec = val(function () { return game.quests.GetQuestPool().GetQuest_vector(); });
        var all = (vec && typeof vec === 'object') ? listOf(vec) : [];
        line('quest pool size=' + all.length);
        for (var j = 0; j < all.length; j++) {
            var q = all[j];
            var qn = String(val(function () { return q.getQuestName_string(); }));
            if (!QUEST_RX.test(qn)) continue;
            line('quest ' + qn + ' mode=' + val(function () { return q.mQuestMode; }) +
                ' finished=' + val(function () { return q.isFinished(); }) +
                ' active=' + val(function () { return q.IsQuestActive(); }));
            var def = val(function () { return q.GetQuestDefinition(); });
            members(q, 'quest');
            members(def, 'questDef');
            endLines(def);
        }
    }

    function lookupLines(ks) {
        for (var m = 0; m < ks.length; m++) {
            var names = S.core.tributes.timerNames(ks[m]);
            var parts = [];
            for (var n = 0; n < names.length; n++) {
                var nm = names[n];
                parts.push(nm + '=' + val(function () { return !!game.quests.getQuest(nm); }));
            }
            line('getQuest ' + parts.join(' '));
            var k = ks[m];
            line('state ' + k.building + ' timer=' + k.timer + ' ' +
                val(function () { return S.core.tributes.state(k, { live: true }); }));
        }
    }

    function boxLines() {
        var vec = val(function () { return game.gi.mCurrentPlayer.getAvailableBuffs_vector(); });
        var all = (vec && typeof vec === 'object') ? listOf(vec) : [];
        for (var s = 0; s < all.length; s++) {
            var it = all[s];
            var type = String(val(function () { return it.GetType(); }));
            if (BOX_RX.test(type)) {
                line('star ' + type + ' amount=' + val(function () { return it.amount; }));
            }
        }
    }

    function dump() {
        line('--- tributes ---');
        try {
            line('home=' + val(function () { return S.kernel.home.isHome(); }),
                'homeCheck=' + val(function () {
                    var r = S.kernel.home.read();
                    var why = (r.value && r.value.why) ? r.value.why : r.why;
                    return r.state + (why ? ' ' + why : '');
                }),
                'zoneId=' + val(function () { return S.core.zone.id(); }),
                'clientTime=' + val(function () { return S.core.buildings.clientTime(); }));
            var ks = S.core.tributes.kinds();
            for (var i = 0; i < ks.length; i++) buildingLines(ks[i]);
            questLines();
            lookupLines(ks);
            boxLines();
            S.kernel.ui.notify('Tributes dumped to log (category ' + CAT + ').');
        } catch (e) {
            S.kernel.error(CAT, 'threw:', e);
        }
        line('--- end tributes ---');
    }

    S.modules.diagnostics.tributes = { dump: dump };

}(Steward));
