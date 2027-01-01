/*
 * Production probe.
 *
 * Read-only dump of everything the production manager has to decide on and
 * cannot yet assume: for every production queue type of the viewed zone the
 * host enum name, the buildings that run it, every queue field and every
 * capacity-looking getter, each queue entry with its order VO and the items
 * the host offers for that type, each with its effects and the flag that
 * books the product into the storehouse (instantOnProduce). Once per
 * document: the unit catalogue by tier and by elite flag, the book list, the
 * produceable buffs and their star stock, and the collections of the
 * Mayor's House with their level, event, recipe, costs (with stock and the
 * collectible flag) and output. Cost lines are read as the fields name_string
 * and amount. Written as JSON under steward/dumps/ as
 * production-<zone>-<epoch ms>.json.
 *
 * Reads the host directly and not the production core readers, so the dump
 * stays valid when those readers rest on a wrong assumption. The exceptions
 * are the `steward` entries. The one of a type is the core's own availability
 * verdict, kept beside the raw host items and their requirement fields so a
 * run settles the hiding rule for every building. The one of a collection is
 * the core's costs, arrival and star stock, so a run shows whether the core
 * accepts what the host gives. The `arrival` of a produceable buff is the
 * core's answer too, so a run shows which ones can have a limit. Collection
 * getters that only the open game panel fills, and hard currency members, are
 * never called.
 *
 * Never enqueues queue work. Never sends a packet.
 *
 * Loads after inspect.js; every helper is read at call time.
 */

(function (S) {

    if (!S.modules.diagnostics) S.modules.diagnostics = {};

    // Queue keys whose zero-argument getter may reveal the queue capacity.
    var CAPACITY_KEY = /max|slot|size|capacity|limit/i;

    var TIERS = [1, 2, 3];

    // One failed read becomes a value in the document, never an abort.
    function guard(fn) {
        return S.modules.diagnostics.inspect.guard(fn);
    }

    // The host definition that holds the item vectors (timedProductions_vector,
    // skillPoints_vector).
    function hostGlobal() {
        var g = game.def('global');
        if (!g) throw new Error('no global definition');
        return g;
    }

    // A host vector as a plain array, [] when absent; a throwing index read
    // reaches guard.
    function toArray(vec) {
        return S.kernel.hostRead.list(vec) || [];
    }

    // Kernel single read: the member is read once, so a getter that the host
    // swaps between a value and a function is not seen twice in one dump line.
    function call(o, method) {
        return S.kernel.hostRead.call(o, method);
    }

    function enumName(type) {
        return guard(function () {
            return swmmo.getDefinitionByName(S.core.production.ENUM_TYPES).toString(type);
        });
    }

    function queueType(b) {
        var q = b.productionQueue;
        var t = q ? q.mProductionType : undefined;
        return (typeof t === 'number') ? t : b.productionType;
    }

    function buildingRecord(b) {
        var bl = S.core.buildings;
        return {
            name:            bl.name(b),
            grid:            bl.grid(b),
            level:           bl.level(b),
            active:          guard(function () { return b.IsProductionActive(); }),
            productionState: guard(function () { return b.GetResourceCreation().GetProductionState(); }),
            productionBuff:  !!b.productionBuff,
            cooldown:        guard(function () {
                var pb = b.productionQueue && b.productionQueue.productionBuilding;
                return (pb && typeof pb.getRemainingCooldown === 'function')
                    ? pb.getRemainingCooldown() : null;
            })
        };
    }

    // Every own enumerable key: a primitive keeps its value, anything else its
    // typeof. A capacity-looking getter is also called once with no argument.
    function queueFields(q) {
        var out = {};
        var calls = {};
        for (var k in q) {
            var v;
            try { v = q[k]; } catch (e) { out[k] = { error: String(e) }; continue; }
            var tv = typeof v;
            out[k] = (tv === 'string' || tv === 'number' || tv === 'boolean' || v === null) ? v : tv;
            if (tv === 'function' && CAPACITY_KEY.test(k)) {
                calls[k] = guard(function () { return q[k](); });
            }
        }
        return { fields: out, capacityCalls: calls };
    }

    function entryRecord(e) {
        return {
            type:        guard(function () { return call(e, 'GetType'); }),
            typeString:  guard(function () { return call(e, 'GetType_string'); }),
            amount:      guard(function () { return call(e, 'GetAmount'); }),
            produced:    guard(function () { return call(e, 'GetProducedItems'); }),
            timeMs:      guard(function () { return call(e, 'GetProductionTime'); }),
            collectedMs: guard(function () { return call(e, 'GetCollectedTime'); }),
            timeBonus:   guard(function () { return e.GetProductionOrder().GetTimeBonus(); }),
            vo:          guard(function () {
                var vo = e.GetProductionOrder().GetProductionVO();
                return {
                    type_string:    vo.type_string,
                    amount:         vo.amount,
                    stacks:         vo.stacks,
                    producedItems:  vo.producedItems,
                    productionType: vo.productionType,
                    buildingGrid:   vo.buildingGrid
                };
            })
        };
    }

    // The lines of the cost vector read() answers; where it sits differs by
    // holder: a getter on items and buffs, a field on book levels. null for no
    // vector keeps it apart from an empty one. more adds readings to a line.
    function costLines(read, more) {
        return guard(function () {
            var vec = S.kernel.hostRead.list(read());
            if (vec === null) return null;
            var out = [];
            for (var i = 0; i < vec.length; i++) {
                var line = vec[i];
                var rec = {
                    name:   guard(function () { return line.name_string; }),
                    amount: guard(function () { return line.amount; })
                };
                if (more) more(rec);
                out.push(rec);
            }
            return out;
        });
    }

    // Member values as the host holds them: they decide where the runs of an
    // item arrive, so nothing is collapsed or defaulted here. null for an
    // absent or unreadable list keeps it apart from an empty one.
    function effectLines(item) {
        return guard(function () {
            var vec = S.kernel.hostRead.list(item.effects_vector);
            if (vec === null) return null;
            var out = [];
            for (var i = 0; i < vec.length; i++) {
                var effect = vec[i];
                out.push({
                    type:   guard(function () { return effect.type_string; }),
                    item:   guard(function () { return effect.item_string; }),
                    name:   guard(function () { return effect.name_string; }),
                    amount: guard(function () { return effect.amount; })
                });
            }
            return out;
        });
    }

    // The storehouse flag of the buff definition with the item's name; null
    // when no definition has the name.
    function instantOnProduce(item) {
        return guard(function () {
            var def = hostGlobal().map_BuffName_BuffDefinition[item.name_string];
            return def ? def.isAllowInstantApplyOnProduce() : null;
        });
    }

    function timedItems(type) {
        return guard(function () {
            var vec = toArray(hostGlobal().timedProductions_vector[type]);
            var out = [];
            for (var i = 0; i < vec.length; i++) {
                var it = vec[i];
                out.push({
                    name:  guard(function () { return it.name_string; }),
                    costs: costLines(function () { return it.GetCosts_vector(); }),
                    yield: guard(function () { return it.GetProductionAmount(); }),
                    group:                   guard(function () { return it.GetGroup(); }),
                    requiresEvent:           guard(function () { return it.requiresEvent; }),
                    requiresQuest:           guard(function () { return it.requiresQuest; }),
                    requiresUpgradeLevelMin: guard(function () { return it.requiresUpgradeLevelMin; }),
                    requiresUpgradeLevelMax: guard(function () { return it.requiresUpgradeLevelMax; }),
                    typeKey:                 guard(function () { return it.GetType(); }),
                    effects:                 effectLines(it),
                    instantOnProduce:        instantOnProduce(it)
                });
            }
            return out;
        });
    }

    function queueRecord(type) {
        var q = guard(function () { return S.core.zone.current().GetProductionQueue(type); });
        if (!q) return { error: 'no queue' };
        if (q.error) return q;
        var f = guard(function () { return queueFields(q); });
        return {
            fields:          f.fields,
            capacityCalls:   f.capacityCalls,
            error:           f.error,
            mProductionType: guard(function () { return q.mProductionType; }),
            buildingGrid:    guard(function () { return q.productionBuilding.GetGrid(); }),
            entries:         guard(function () {
                var vec = toArray(q.mTimedProductions_vector);
                var out = [];
                for (var i = 0; i < vec.length; i++) {
                    var e = vec[i];
                    out.push(guard(function () { return entryRecord(e); }));
                }
                return out;
            })
        };
    }

    function typeRecord(type, buildings) {
        var recs = [];
        for (var i = 0; i < buildings.length; i++) {
            var b = buildings[i];
            recs.push(guard(function () { return buildingRecord(b); }));
        }
        return {
            type:      type,
            enumName:  enumName(type),
            buildings: recs,
            queue:     queueRecord(type),
            items:     timedItems(type),
            // What the steward lists for the type, so the dump shows next to
            // the raw host items which ones the window would offer.
            steward:   guard(function () { return S.core.production.itemsOf(type); }),
            orderMax:  guard(function () { return S.core.production.orderMax(type); })
        };
    }

    function queueTypeRecords() {
        var all = S.core.buildings.list();
        var byType = {};
        var order = [];
        for (var i = 0; i < all.length; i++) {
            var b = all[i];
            if (!b || !b.productionQueue) continue;
            var t = guard(function () { return queueType(b); });
            if (typeof t !== 'number') continue;
            if (!byType[t]) { byType[t] = []; order.push(t); }
            byType[t].push(b);
        }
        order.sort(function (x, y) { return x - y; });
        var out = [];
        for (var j = 0; j < order.length; j++) {
            var type = order[j];
            out.push(guard(function () { return typeRecord(type, byType[type]); }));
        }
        return out;
    }

    function resolves(name) {
        return guard(function () { return !!S.core.army.unitBase(name); });
    }

    function unitsByTier() {
        var data = game.def('MilitarySystem::cMilitaryUnitData');
        var out = {};
        for (var i = 0; i < TIERS.length; i++) {
            var tier = TIERS[i];
            out[tier] = guard(function () {
                var vec = toArray(data.GetAllUnitDataByTier(true, tier));
                var names = [];
                for (var k = 0; k < vec.length; k++) {
                    var n = vec[k].GetProductionName_string();
                    names.push({ name: n, resolves: resolves(n) });
                }
                return names;
            });
        }
        return out;
    }

    function unitDescriptions() {
        var vec = toArray(game.def('MilitarySystem::cMilitaryUnitDescription').GetAllUnitDescriptions(true));
        var out = [];
        for (var i = 0; i < vec.length; i++) {
            var u = vec[i];
            out.push(guard(function () {
                var n = u.GetProductionName_string();
                return {
                    elite:    !!u.GetIsElite(),
                    prodName: n,
                    resolves: resolves(n)
                };
            }));
        }
        return out;
    }

    function skillPoints() {
        var vec = toArray(hostGlobal().skillPoints_vector);
        var out = [];
        for (var i = 0; i < vec.length; i++) {
            var sp = vec[i];
            out.push(guard(function () {
                var id = sp.id_string;
                var lv = toArray(sp.levels_vector);
                var levels = [];
                for (var k = 0; k < lv.length; k++) {
                    var l = lv[k];
                    levels.push({
                        amountProduced: guard(function () { return l.amountProduced; }),
                        costs:          costLines(function () { return l.costs; })
                    });
                }
                return {
                    id:       id,
                    levels:   levels,
                    produced: guard(function () {
                        return game.getResources().GetPlayerResource(id).producedAmount;
                    })
                };
            }));
        }
        return out;
    }

    function produceableBuffs() {
        var P = S.core.production;
        var defs = game.def('BuffSystem::cBuff').GetProduceableBuffDefinitions(game.gi);
        var vec = toArray(defs);
        var out = [];
        for (var i = 0; i < vec.length; i++) {
            var d = vec[i];
            out.push(guard(function () {
                var name = d.GetName_string();
                return {
                    name:  name,
                    group: guard(function () { return d.GetGroup_string(); }),
                    yield: guard(function () { return d.GetProductionAmount(); }),
                    stock: guard(function () { return S.core.buffs.stock(name, ''); }),
                    arrival: guard(function () { return P.arrivalOf(P.queueIdFor(name), name); }),
                    costs: costLines(function () { return d.GetCosts_vector(); })
                };
            }));
        }
        return out;
    }

    function collectionManager() {
        var cls = game.def('Collections::CollectionsManager');
        if (!cls) throw new Error('no CollectionsManager definition');
        return cls.getInstance();
    }

    // null when the item has no lock, else the host's answer for it.
    function recipeOf(key) {
        var lock = game.gi.mRequirements.timedProductionRequirements_vector[key];
        return lock ? lock.isFulfilledForSkillList(game.gi.mCurrentPlayer.getSkills()) : null;
    }

    // The buff a collection puts into the star, with what its definition names.
    function outputRecord(vo) {
        var name = vo.getOutputBuffName();
        function def() { return hostGlobal().map_BuffName_BuffDefinition[name]; }
        return {
            name:     name,
            resource: guard(function () { return def().GetResourceName_string(); }),
            amount:   guard(function () { return def().GetAmount(); })
        };
    }

    function collectionRecord(vo, manager) {
        var P = S.core.production;
        var name = guard(function () { return vo.getName(); });
        var typeKey = guard(function () { return vo.GetType(); });
        return {
            name:          name,
            text:          guard(function () { return loca.GetText('COL', name); }),
            active:        guard(function () { return vo.getIsActive(game.gi); }),
            requiresEvent: guard(function () { return vo.getRequiresEvent(); }),
            requiredLevel: guard(function () { return vo.getRequiredPlayerLevel(); }),
            durationMs:    guard(function () { return vo.GetProductionTime(); }),
            yield:         guard(function () { return vo.GetProductionAmount(); }),
            typeKey:       typeKey,
            recipe:        guard(function () { return recipeOf(typeKey); }),
            costs:         costLines(function () { return vo.GetCosts_vector(); }, function (line) {
                line.text = guard(function () { return loca.GetText('RES', line.name); });
                line.stock = guard(function () { return game.getResources().GetResourceAmount(line.name); });
                line.collectible = guard(function () { return manager.isCollectibleResource(line.name); });
            }),
            output:        guard(function () { return outputRecord(vo); }),
            steward: {
                info:      guard(function () { return P.itemInfo(P.QUEUE_COLLECTIONS, name); }),
                arrival:   guard(function () { return P.arrivalOf(P.QUEUE_COLLECTIONS, name); }),
                starStock: guard(function () { return P.madeStock(name, P.QUEUE_COLLECTIONS); })
            }
        };
    }

    // Every collection, active or not, so one can be checked outside its event.
    // Read from the manager, so no building and no setting is needed.
    function collectionsRecord() {
        return {
            playerLevel: guard(function () { return game.gi.mCurrentPlayer.GetPlayerLevel(); }),
            items:       guard(function () {
                var manager = collectionManager();
                var vec = toArray(manager.getAllCollections());
                var out = [];
                for (var i = 0; i < vec.length; i++) {
                    var vo = vec[i];
                    out.push(guard(function () { return collectionRecord(vo, manager); }));
                }
                return out;
            })
        };
    }

    // The whole document. The building snapshot is dropped first because the
    // scheduler may be paused and the per-tick snapshot would be stale.
    function record() {
        try { S.core.buildings.invalidate(); } catch (e) { /* the reads below report it */ }
        return {
            zoneId:           guard(function () { return S.core.zone.id(); }),
            home:             guard(function () { return S.core.zone.isHome(); }),
            types:            guard(queueTypeRecords),
            unitsByTier:      guard(unitsByTier),
            unitDescriptions: guard(unitDescriptions),
            skillPoints:      guard(skillPoints),
            produceableBuffs: guard(produceableBuffs),
            collections:      guard(collectionsRecord)
        };
    }

    // The pieces the document is logged in, one header per section, for a dump
    // that has no file to go to.
    function partsOf(doc) {
        var parts = [];
        var keys = ['zoneId', 'home', 'unitsByTier', 'unitDescriptions', 'skillPoints', 'produceableBuffs', 'collections'];
        for (var k = 0; k < keys.length; k++) parts.push([keys[k], doc[keys[k]]]);
        var types = (doc.types && typeof doc.types.length === 'number') ? doc.types : [doc.types];
        for (var i = 0; i < types.length; i++) {
            var t = types[i];
            parts.push(['type ' + ((t && t.type !== undefined) ? t.type : i), t]);
        }
        return parts;
    }

    function dump() {
        var cat = 'diag:production';
        S.kernel.log(cat, '--- production ---');
        var doc = record();
        var text = null;
        try { text = JSON.stringify(doc, null, 2); }
        catch (e) { text = null; }

        var w = (text !== null)
            ? S.kernel.files.writeDump(S.kernel.files.dumpFileName('production', doc.zoneId), text) : null;
        if (w && w.ok) {
            S.kernel.log(cat, 'production written to ' + w.path);
            S.kernel.ui.notify('Production dumped to ' + w.path + '.');
        } else {
            S.kernel.warn(cat, w && w.path ? 'write failed: ' + w.message
                                           : 'no writable dumps folder, logging the document');
            S.modules.diagnostics.inspect.logChunks(cat, partsOf(doc));
            S.kernel.ui.notify('Production dumped to log (category ' + cat + ').');
        }
        S.kernel.log(cat, '--- end production ---');
    }

    S.modules.diagnostics.production = { dump: dump, record: record };

}(Steward));
