/*
 * Curated deposit-type enum.
 *
 * The value stored in S.Deposit.<Name> is the host's internal deposit name
 * (matches what a deposit VO's `GetName_string()` returns and what
 * `mStreetDataMap.getDeposits_vectorByType(name)` accepts). Same convention
 * as core/buildings/types.js.
 *
 * Ordering matters here. The index in TYPE_ORDER is the `subTaskId` the
 * host expects when dispatching a geologist to search for that deposit
 * (server action 95, taskId=0). The order mirrors autoTSO's
 * `aSettings.defaults.Deposits.data` (user_auto.js:1086-1095) which
 * fixed this convention by being shipped against the live host:
 *
 *   0=Stone, 1=BronzeOre, 2=Marble, 3=IronOre, 4=GoldOre,
 *   5=Coal, 6=Granite, 7=TitaniumOre, 8=Salpeter
 *
 * The matching trait `type_string` for skill scoring is
 * 'FindDeposit' + name (e.g. 'FindDepositIronOre'). Use
 * S.core.deposits.depositTypeStringFor(name) rather than concatenating
 * inline.
 *
 * S.core.deposits.mineKind(depositName, buildingName) tells a type's regular
 * mine from its special (industrial, arctic, event) variants.
 * S.core.deposits.typeOfBuilding(buildingName) names the type a mine or mason
 * works on.
 */

(function (S) {

    var TYPE_ORDER = [
        'Stone',
        'BronzeOre',
        'Marble',
        'IronOre',
        'GoldOre',
        'Coal',
        'Granite',
        'TitaniumOre',
        'Salpeter'
    ];

    for (var i = 0; i < TYPE_ORDER.length; i++) {
        S.Deposit[TYPE_ORDER[i]] = TYPE_ORDER[i];
    }

    // Per-deposit mine + mason metadata. Source: autoTSO/user_auto.js:1086-1095
    // (numeric mine IDs, mine name convention) and :5168 (mason name
    // convention — Stone uses bare 'Mason', the others get prefix).
    var MINE_DATA = {
        Stone:       { mineId: null, mineName: null,           masonName: 'Mason' },
        BronzeOre:   { mineId: 36,   mineName: 'BronzeMine',   masonName: null },
        Marble:      { mineId: null, mineName: null,           masonName: 'MarbleMason' },
        IronOre:     { mineId: 50,   mineName: 'IronMine',     masonName: null },
        GoldOre:     { mineId: 46,   mineName: 'GoldMine',     masonName: null },
        Coal:        { mineId: 37,   mineName: 'CoalMine',     masonName: null },
        Granite:     { mineId: null, mineName: null,           masonName: 'GraniteMason' },
        TitaniumOre: { mineId: 69,   mineName: 'TitaniumMine', masonName: null },
        Salpeter:    { mineId: 63,   mineName: 'SalpeterMine', masonName: null }
    };

    // Player level a geologist search for each deposit needs. Source: the
    // host's geoDropSpec requirements in tso_client 4-specialists.js.
    var MIN_LEVEL = {
        Stone:       0,
        BronzeOre:   9,
        Marble:      19,
        IronOre:     20,
        GoldOre:     23,
        Coal:        24,
        Granite:     60,
        TitaniumOre: 61,
        Salpeter:    62
    };

    // Cache the type-table so callers can iterate without rebuilding.
    var TABLE = [];
    for (var j = 0; j < TYPE_ORDER.length; j++) {
        var nm = TYPE_ORDER[j];
        var md = MINE_DATA[nm] || { mineId: null, mineName: null, masonName: null };
        TABLE.push({
            name:       nm,
            enumVal:    nm,
            index:      j,
            minLevel:   MIN_LEVEL[nm],
            typeString: 'FindDeposit' + nm,
            mineId:     md.mineId,
            mineName:   md.mineName,
            masonName:  md.masonName
        });
    }

    var INDEX_BY_NAME = {};
    for (var k = 0; k < TABLE.length; k++) {
        INDEX_BY_NAME[TABLE[k].name] = TABLE[k].index;
    }

    if (!S.core.deposits) S.core.deposits = {};

    // Ordered list of deposit metadata. Callers iterating in subTaskId
    // order should use this rather than Object.keys(S.Deposit) (which
    // is order-insensitive).
    S.core.deposits.types = function () { return TABLE.slice(); };

    // Name → 0..8 subTaskId. Returns -1 for unknown names.
    S.core.deposits.indexOf = function (depositName) {
        if (typeof depositName !== 'string') return -1;
        var idx = INDEX_BY_NAME[depositName];
        return (typeof idx === 'number') ? idx : -1;
    };

    // Player level needed to search a deposit type; -1 for unknown names.
    S.core.deposits.minLevel = function (depositName) {
        var idx = S.core.deposits.indexOf(depositName);
        return idx < 0 ? -1 : TABLE[idx].minLevel;
    };

    // 'IronOre' → 'FindDepositIronOre'. The `type_string` field on
    // skill effects uses this form.
    S.core.deposits.depositTypeStringFor = function (depositName) {
        if (typeof depositName !== 'string' || !depositName) return '';
        return 'FindDeposit' + depositName;
    };

    // Whether a building is the regular or a special mine of a deposit type.
    // Every special host name contains the type's mineName (EpicIronMine,
    // ArcticIronMine, IronMineEndless contain IronMine; SpookyBronzeMine
    // contains BronzeMine), so the rule is derived from the one table and no
    // list of special names is kept: event mines come and go. A depleted
    // shell (MineDepletedDepositIronOre) does not contain the mine name and
    // reads null, as do a type without a mine, an unknown deposit name and a
    // non-string or empty building name.
    S.core.deposits.mineKind = function (depositName, buildingName) {
        if (!Object.prototype.hasOwnProperty.call(MINE_DATA, depositName)) return null;
        var mineName = MINE_DATA[depositName].mineName;
        if (!mineName) return null;
        if (typeof buildingName !== 'string' || !buildingName) return null;
        if (buildingName === mineName) return S.MineKind.Regular;
        if (buildingName.indexOf(mineName) !== -1) return S.MineKind.Special;
        return null;
    };

    // The deposit type whose mine (regular or special) or mason this building
    // is; null for any other building, a depleted shell included.
    S.core.deposits.typeOfBuilding = function (buildingName) {
        if (typeof buildingName !== 'string' || !buildingName) return null;
        for (var i = 0; i < TABLE.length; i++) {
            if (TABLE[i].masonName === buildingName ||
                S.core.deposits.mineKind(TABLE[i].name, buildingName) !== null) return TABLE[i].name;
        }
        return null;
    };

}(Steward));
