/*
 * Fake-specialist factories for tests.
 *
 * core/specialists/* reads specialists via host calls (game.def('Enums::SPECIALIST_TYPE'),
 * spec.GetType(), spec.GetSkills_vector(), etc). These factories produce objects
 * implementing just enough of that surface for planner-decision tests.
 *
 * Specialist type IDs are sentinel numbers — any consistent value works as long
 * as the test's stub `game.def('Enums::SPECIALIST_TYPE')` returns matching
 * constants. Geologist=2 and Explorer=3 are the autoTSO conventions.
 */

'use strict';

var hostStubs = require('./host');

var TYPE = {
    GENERAL:   0,
    CARRIER:   1,
    GEOLOGIST: 2,
    EXPLORER:  3,
    ADMIRAL:   4
};

function makeSkill(opts) {
    opts = opts || {};
    var levelVector = opts.levelVector || [];
    return {
        getId:         function () { return opts.id || 'Unknown'; },
        getLevel:      function () { return typeof opts.level === 'number' ? opts.level : 1; },
        getDefinition: function () {
            return {
                level_vector:  levelVector,
                effect_vector: opts.effects || []
            };
        }
    };
}

function makeSpec(opts) {
    opts = opts || {};
    var typeId  = (typeof opts.type === 'number') ? opts.type : TYPE.GENERAL;
    var getType = (typeof opts.kind === 'number') ? opts.kind : typeId;
    var uid     = opts.uid || ('spec-' + Math.random().toString(36).slice(2, 8));
    var name    = opts.name || 'Specialist';
    var task    = opts.task || null;
    var skills  = (opts.skills || []).map(makeSkill);
    var timeBonus = opts.timeBonus;

    return {
        GetType:     function () { return getType; },
        GetUniqueID: function () {
            // The client's template key is built from the two parts; a test
            // passes uidParts: false for an id that carries none.
            var id = hostStubs.uid(uid, opts.uid1, opts.uid2);
            if (opts.uidParts === false) {
                delete id.uniqueID1;
                delete id.uniqueID2;
            } else if (Object.prototype.hasOwnProperty.call(opts, 'uid1') ||
                       Object.prototype.hasOwnProperty.call(opts, 'uid2')) {
                // Explicit parts are served as given, even a bad one.
                id.uniqueID1 = opts.uid1;
                id.uniqueID2 = opts.uid2;
            }
            return id;
        },
        getPlayerID: function () { return typeof opts.playerId === 'number' ? opts.playerId : 1; },
        GetTask:     function () { return task; },
        IsInUse:     function () { return !!task; },
        GetName_string: function () { return name; },
        GetName:     function () { return name; },
        getName:     function () { return name; },
        GetSkills_vector: function () { return skills; },
        skills: {
            getItems_vector: function () { return skills; }
        },
        getIconID:   function () { return opts.iconID || null; },
        GetSpecialistDescription: function () {
            var desc = {
                getName_string:     function () { return name; },
                getBaseType:        function () { return typeId; },
                isTransportGeneral: function () { return false; }
            };
            // Only expose the time bonus when the test sets one, so the
            // missing-method path stays reachable.
            if (typeof timeBonus === 'number') {
                desc.GetTimeBonus = function () { return timeBonus; };
            }
            return desc;
        }
    };
}

// Turns spec into a bridge ghost: every function member except GetType reads
// undefined, the way a live cSpecialist can for a moment. Only GetType is known
// to keep working. Returns restore(), which puts the members back, so a test
// can flip an entry on and off, also from inside a getter in the middle of a
// pass. Non-function members stay as they are.
function ghost(spec) {
    var saved = {};
    var key;
    for (key in spec) {
        if (!Object.prototype.hasOwnProperty.call(spec, key)) continue;
        if (key === 'GetType' || typeof spec[key] !== 'function') continue;
        saved[key] = spec[key];
        delete spec[key];
    }
    return function restore() {
        for (var k in saved) {
            if (Object.prototype.hasOwnProperty.call(saved, k)) spec[k] = saved[k];
        }
    };
}

// Models the bridge member that passes a typeof guard and then reads undefined
// at the call: spec[name] becomes an accessor that returns the saved function on
// its first n reads and undefined after that (n = 0 means undefined on every
// read). A setter replaces the saved function. reads() reports how many times
// the member was read; restore() removes the accessor and puts the function back
// as a plain property. Works on members installed as own data properties, such
// as those of the army and general stubs.
function flipAfter(spec, name, n) {
    var saved = spec[name];
    var count = 0;
    Object.defineProperty(spec, name, {
        configurable: true,
        enumerable:   true,
        get: function () {
            count++;
            return count <= n ? saved : undefined;
        },
        set: function (v) {
            saved = v;
        }
    });
    return {
        reads: function () { return count; },
        restore: function () {
            delete spec[name];
            spec[name] = saved;
        }
    };
}

function geologist(opts) {
    opts = opts || {};
    opts.type = TYPE.GEOLOGIST;
    if (!opts.name) opts.name = 'Geologist';
    return makeSpec(opts);
}

// Fake Specialists::cSpecialist class for kind labels: the static
// GetSpecialistDescriptionForType(t) answers { getBaseType, getName_string }
// for every key of labels and null for any other type. baseType is the value
// every listed type answers from getBaseType (default 2, the geologist base);
// explorer tests pass 1 to model an explorer kind. Label values are strings.
// The core caches the class per context, so a test installs it before the
// first specialist read:
//   H.host.game.def = function (n) { return n === 'Specialists::cSpecialist' ? cls : null; };
function kindClass(labels, baseType) {
    labels = labels || {};
    var base = typeof baseType === 'number' ? baseType : 2;
    return {
        GetSpecialistDescriptionForType: function (t) {
            if (!Object.prototype.hasOwnProperty.call(labels, String(t))) return null;
            return {
                getBaseType:    function () { return base; },
                getName_string: function () { return labels[t]; }
            };
        }
    };
}

function explorer(opts) {
    opts = opts || {};
    opts.type = TYPE.EXPLORER;
    if (!opts.name) opts.name = 'Explorer';
    return makeSpec(opts);
}

function task(typeId, subTypeId, remainingMs) {
    return {
        GetType:          function () { return typeId; },
        GetSubType:       function () { return subTypeId; },
        GetRemainingTime: function () { return typeof remainingMs === 'number' ? remainingMs : 0; }
    };
}

module.exports = {
    TYPE:      TYPE,
    geologist: geologist,
    kindClass: kindClass,
    explorer:  explorer,
    spec:      makeSpec,
    ghost:     ghost,
    flipAfter: flipAfter,
    skill:     makeSkill,
    task:      task
};
