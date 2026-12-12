/*
 * Value checks.
 *
 * The one home of the small type guards core and modules share. Each contract
 * has its own name and must not be widened: num lets Infinity through while
 * finite does not, str gives '' for anything that is not a string, and has
 * throws on a null or undefined object exactly like hasOwnProperty.call does,
 * and uniqueId accepts only the host unique-id object, never its text.
 * hostObject is the one rule for "a real host object with these function
 * members"; it never reports, so callers decide what a miss means.
 * The bodies keep the toString and regex forms used on AIR, where bridged
 * objects and old JavaScriptCore make Array.isArray and String.trim a
 * behaviour question. The functions are pure, so a reload just replaces the
 * slot.
 */

(function (S) {

    function has(o, k) {
        return Object.prototype.hasOwnProperty.call(o, k);
    }

    function array(v) {
        return Object.prototype.toString.call(v) === '[object Array]';
    }

    function plainObject(v) {
        return v !== null && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Object]';
    }

    function str(v) {
        return typeof v === 'string' ? v : '';
    }

    // Coerces first, so null gives 'null' and 5 gives '5'.
    function trim(v) {
        return String(v).replace(/^\s+|\s+$/g, '');
    }

    // A number that is not NaN; booleans fail, Infinity passes.
    function num(v) {
        return typeof v === 'number' && !isNaN(v);
    }

    // A finite number; Infinity and NaN fail.
    function finite(v) {
        return typeof v === 'number' && isFinite(v);
    }

    // Whether v is a real host object with every named function member: null
    // when it is, else the name of the first member that fails. A value that is
    // not a non-null object (a string, a number, an AS3 class function) fails
    // on members[0]. Each member is read once and inside one try, because a
    // bridged member read can throw; the throwing member is the one named.
    function hostMissing(v, members) {
        var i = 0;
        try {
            if (v === null || typeof v !== 'object') {
                return members[0];
            }
            for (i = 0; i < members.length; i++) {
                if (typeof v[members[i]] !== 'function') {
                    return members[i];
                }
            }
            return null;
        } catch (e) {
            return members[i];
        }
    }

    function hostObject(v, members) {
        return hostMissing(v, members) === null;
    }

    // The host unique id shape (dUniqueID) that server packets need: an object
    // with a toKeyString function, never a string.
    function uniqueId(v) {
        return hostObject(v, ['toKeyString']);
    }

    S.kernel.is = {
        has:         has,
        array:       array,
        plainObject: plainObject,
        str:         str,
        trim:        trim,
        num:         num,
        finite:      finite,
        hostMissing: hostMissing,
        hostObject:  hostObject,
        uniqueId:    uniqueId
    };

}(Steward));
