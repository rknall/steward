/*
 * Specialist dispatch internals.
 *
 * Action IDs and packet shape are confirmed from existing implementations:
 *   - host:    tso_client/client/files/content/scripts/4-specialists.js:417
 *   - autoTSO: autoTSO/user_auto.js:1818-1827
 *
 * Dispatch a specialist:
 *
 *   var t = game.def('Communication.VO::dStartSpecialistTaskVO', true);
 *   t.subTaskID  = subTaskId;
 *   t.paramString = '';
 *   t.uniqueID   = spec.GetUniqueID();         // dUniqueID — NOT a string
 *   game.gi.SendServerAction(95, taskId, 0, 0, t);
 *
 *   - taskId   = which "task type" (explorers: 1 = treasure search,
 *                2 = adventure-zone search; geologists: 0 = deposit search).
 *                The host's explorer settings store the '<taskId>,<subTaskId>'
 *                string, not a bare taskId.
 *   - subTaskId = the variant within taskId (0 short, 1 medium, … for explorers;
 *                 deposit type index for geologists).
 *
 * Recall a specialist:
 *
 *   spec.GetTask().Retreat();
 *
 *   This is a host-side state-machine call, NOT a server action. Confirmed
 *   by tso_client/client/files/content/scripts/8-shortcuts.js:290.
 *
 * Lives under core/ and is kept thin — composed dispatch ("send geologist
 * to find iron" etc.) is a module concern. sendTask is exported for
 * core/specialists/orders.js, which sends the same packet with a target grid
 * in p2 (send() always passes 0 there).
 */

(function (S) {

    if (!S.core.specialists) S.core.specialists = {};

    var ACTION_DISPATCH_SPECIALIST = 95;

    function uniqueId(spec) {
        if (!spec) return null;
        try {
            // Specialists expose GetUniqueID() returning a dUniqueID, read
            // once. Callers use it for identity; a send builds a fresh id
            // from its parts.
            return S.kernel.hostRead.call(spec, 'GetUniqueID', null, null);
        } catch (e) { /* fall through */ }
        return null;
    }

    function buildTaskVO(subTaskId) {
        try {
            if (typeof game === 'undefined' || !game.def) return null;
            var t = game.def('Communication.VO::dStartSpecialistTaskVO', true);
            if (!t) return null;
            t.subTaskID  = (typeof subTaskId === 'number') ? subTaskId : 0;
            t.paramString = '';
            return t;
        } catch (e) {
            S.kernel.warn('specialists', 'buildTaskVO threw:', e);
            return null;
        }
    }

    // Builds and sends the task packet. p2 is the target grid for orders and 0
    // for searches; the VO carries the specialist's uniqueID in both cases.
    function sendPacket(spec, taskId, subTaskId, p2) {
        var uid = uniqueId(spec);
        // A string or other junk id would reach the server and drop the
        // connection, so only an id freshly built from the read parts is sent.
        var label = 'dispatch task ' + taskId + ',' + (subTaskId || 0);
        var parts = S.core.packets.uidOk('specialists', label, 'uniqueID', uid);
        if (!parts) return false;
        var fresh = S.core.packets.freshUid('specialists', label, parts);
        if (!fresh) return false;
        var taskVO = buildTaskVO(subTaskId);
        if (taskVO === null) {
            S.kernel.warn('specialists', 'cannot construct dStartSpecialistTaskVO');
            return false;
        }
        try {
            taskVO.uniqueID = fresh;
        } catch (e) {
            S.kernel.warn('specialists', 'failed to attach uniqueID:', e);
            return false;
        }
        return S.core.packets.sendAction(ACTION_DISPATCH_SPECIALIST, taskId, p2, 0, taskVO);
    }

    function send(spec, taskId, subTaskId, responder) {
        // The send is a SendServerAction; responses surface via the host's
        // mClientMessages router, not directly. The responder argument is
        // accepted for API symmetry; modules attach observers separately.
        if (responder && typeof responder.onResponse !== 'function') {
            S.kernel.warn('specialists', 'send: responder lacks onResponse - wrap with core.packets.responder()');
        }
        return sendPacket(spec, taskId || 0, subTaskId, 0);
    }

    // An order: the task code and the target grid (p2) are both required.
    function sendTask(spec, taskId, p2) {
        if (typeof taskId !== 'number' || typeof p2 !== 'number') {
            S.kernel.warn('specialists', 'sendTask: task code and grid must be numbers');
            return false;
        }
        return sendPacket(spec, taskId, 0, p2);
    }

    function recall(spec, responder) {
        if (!spec) return false;
        try {
            var task = S.kernel.hostRead.call(spec, 'GetTask', null, null);
            if (!task) {
                S.kernel.warn('specialists', 'recall: specialist has no current task');
                return false;
            }
            var retreat = S.kernel.hostRead.fn(task, 'Retreat');
            if (!retreat) {
                S.kernel.warn('specialists', 'recall: task has no Retreat method');
                return false;
            }
            retreat.call(task);
            // Retreat is purely client-side state-machine; responder will
            // never fire from here. Logged for parity with send().
            if (responder && typeof responder.onResponse !== 'function') {
                S.kernel.warn('specialists', 'recall: responder lacks onResponse — wrap with core.packets.responder()');
            }
            return true;
        } catch (e) {
            S.kernel.error('specialists', 'recall threw:', e);
            return false;
        }
    }

    S.core.specialists.dispatch = {
        send:        send,
        recall:      recall,
        uniqueId:    uniqueId,
        sendTask:    sendTask
    };

}(Steward));
