'use strict';

var t = require('../runner');
var harness = require('../harness');

var jq = require('../stubs/jq');

// The element-tree jQuery fake gives the helpers and the section's redraw
// a real tree to build and inspect.
function withJq(H) {
    H.$ = jq.install(H);
    return H;
}

function liveHalloween(H) {
    H.host.game.gi.mEventManager.GetActiveEventNames = function () {
        return ['HW2017plus_Content', 'HW2017plus_Shop'];
    };
    H.host.game.gi.mEventManager.GetEventStopDate = function (name) {
        return name === 'HW2017plus_Shop' ? 1795381200000 : 1794819600000;
    };
}

// A field row as refill.rows returns it. workTime 3600 with the default
// 6 s route gives a fixed rate; the time left comes from fixedEvent.
function field(key, deposit, source, buffed) {
    return {
        key:            key,
        building:       'PumpkinField',
        grid:           null,
        deposit:        deposit,
        workTime:       3600,
        perCycle:       1,
        source:         source || 'game',
        buffedPerCycle: buffed ? 2 : null,
        buffEndMs:      buffed ? new Date().getTime() + 10 * 86400000 : null
    };
}

// Live Halloween with fixed refill rows and three days left, and a spy that
// keeps every compute input and result.
function liveWithRows(rows, source) {
    var H = withJq(harness.boot());
    liveHalloween(H);
    var refill = H.Steward.core.events.refill;
    var spy = { calls: [] };
    var orig = refill.compute;
    refill.depositEvent = function () {
        return { code: 'HW', name: 'Halloween', resource: 'HalloweenResource',
                 endTime: new Date().getTime() + 3 * 86400000, remainingSec: 3 * 86400 };
    };
    refill.rows = function () { return { source: source || 'game', rows: rows }; };
    refill.compute = function (r, T, route, upi) {
        var res = orig(r, T, route, upi);
        spy.calls.push({ rows: r, T: T, route: route, upi: upi, result: res });
        return res;
    };
    H.Steward.modules.eventcalc.resetSession();
    var $p = H.$('<div>');
    H.Steward.modules.eventcalc.renderSection($p, H.Steward.kernel.ui.helpers);
    spy.H = H;
    spy.$p = $p;
    return spy;
}

function cardTitles(H, $p) {
    var out = [];
    $p.find('.steward-card-h').each(function () { out.push(H.$(this).text()); });
    return out;
}

function refillCardOf(H, $p) {
    var found = null;
    $p.find('.steward-card').each(function () {
        if (H.$(this).find('.steward-card-h').text() === 'Refill calculator') found = H.$(this);
    });
    return found;
}

function headLabels(H, $card) {
    var out = [];
    $card.find('th').each(function () { out.push(H.$(this).text()); });
    return out;
}

// Text of column `col` in every body row of the refill table.
function columnTexts(H, $card, col) {
    var out = [];
    $card.find('tbody tr').each(function () {
        out.push(H.$(this).find('td').eq(col).text());
    });
    return out;
}

t.test('eventcalc registers on the events tab with an Events submenu of 2 items', function () {
    var H = harness.boot();
    var mod = H.module('eventcalc');
    t.assert.ok(mod, 'eventcalc registered');
    t.assert.strictEqual(mod.ui.tab, 'events');

    var withMenu = H.Steward.kernel.registry.withMenu();
    var found = null;
    for (var i = 0; i < withMenu.length; i++) {
        if (withMenu[i].id === 'eventcalc') found = withMenu[i];
    }
    t.assert.ok(found, 'eventcalc in withMenu()');
    t.assert.strictEqual(found.menu.title, 'Events');
    t.assert.strictEqual(found.menu.items.length, 2);
});

t.test('boot seeds { routeSeconds: 6, unitsPerItem: 1 }', function () {
    var H = harness.boot();
    t.assert.strictEqual(H.settings.read('eventcalc'), null);
    H.module('eventcalc').boot();
    var s = H.settings.read('eventcalc');
    t.assert.strictEqual(s.routeSeconds, 6);
    t.assert.strictEqual(s.unitsPerItem, 1);
});

t.test('showEstimateAlert with no event shows the "no event" text', function () {
    var shown = [];
    var H = harness.boot({ host: { showGameAlert: function (msg) { shown.push(msg); } } });
    H.Steward.modules.eventcalc.showEstimateAlert();
    t.assert.strictEqual(shown.length, 1);
    t.assert.strictEqual(shown[0], 'Steward: no event with explorer items is live');
});

t.test('renderSection without a live event shows the refill empty state, then the held card', function () {
    var H = withJq(harness.boot());
    var $p = H.$('<div>');
    H.Steward.modules.eventcalc.renderSection($p, H.Steward.kernel.ui.helpers);
    t.assert.deepStrictEqual(cardTitles(H, $p), ['Refill calculator', 'Event resources']);
    var $refill = refillCardOf(H, $p);
    t.assert.strictEqual($refill.find('.steward-empty-title').text(),
        'No event with refillable fields is live.');
});

t.test('renderSection while live draws estimate, refill and held cards in that order', function () {
    var spy = liveWithRows([field('f1', 5)]);
    var titles = cardTitles(spy.H, spy.$p);
    t.assert.strictEqual(titles.length, 3);
    t.assert.strictEqual(titles[1], 'Refill calculator');
    t.assert.strictEqual(titles[2], 'Event resources');
});

t.test('the refill table has Field, Amount, Per 12 h and Refills needed without a buff', function () {
    var spy = liveWithRows([field('f1', 5), field('f2', 0)]);
    var $card = refillCardOf(spy.H, spy.$p);
    t.assert.deepStrictEqual(headLabels(spy.H, $card),
        ['Field', 'Amount', 'Per 12 h', 'Refills needed']);
    t.assert.strictEqual($card.find('tbody tr').length, 2, 'one body row per field');
    t.assert.strictEqual($card.find('tfoot tr').length, 1, 'total row');
    t.assert.strictEqual($card.find('button').length, 0, 'no buttons');
    t.assert.strictEqual($card.find('input').length, 0, 'no inputs on game rows');
});

t.test('the Amount header is aligned like its figures', function () {
    var spy = liveWithRows([field('f1', 5)]);
    var $card = refillCardOf(spy.H, spy.$p);
    t.assert.ok($card.find('th').eq(1).hasClass('steward-num'), 'Amount header right-aligned');
    t.assert.ok($card.find('tbody td').eq(1).hasClass('steward-num'), 'Amount cell right-aligned');
});

t.test('a buffed field adds the Buffed 12 h column, filled only on that row', function () {
    var spy = liveWithRows([field('f1', 5), field('f2', 3, 'game', true)]);
    var $card = refillCardOf(spy.H, spy.$p);
    t.assert.deepStrictEqual(headLabels(spy.H, $card),
        ['Field', 'Amount', 'Per 12 h', 'Buffed 12 h', 'Refills needed']);
    var result = spy.calls[0].result;
    t.assert.strictEqual(result.rows[0].rate12hBuffed, null);
    t.assert.deepStrictEqual(columnTexts(spy.H, $card, 3),
        ['—', String(result.rows[1].rate12hBuffed)]);
    t.assert.strictEqual($card.find('tfoot td').eq(3).text(), String(result.totalRate12hBuffed));
});

t.test('Refills needed and the totals come from compute', function () {
    var spy = liveWithRows([field('f1', 5), field('f2', 40)]);
    var $card = refillCardOf(spy.H, spy.$p);
    var result = spy.calls[0].result;
    t.assert.strictEqual(spy.calls[0].T, 3 * 86400, 'time left from the event');
    t.assert.deepStrictEqual(columnTexts(spy.H, $card, 3),
        [String(result.rows[0].units), String(result.rows[1].units)]);
    t.assert.deepStrictEqual(columnTexts(spy.H, $card, 1), ['5', '40']);
    var foot = [];
    $card.find('tfoot td').each(function () { foot.push(spy.H.$(this).text()); });
    t.assert.deepStrictEqual(foot, ['Total', String(result.totalDeposit),
        String(result.totalRate12h), String(result.totalUnits)]);
});

t.test('template rows take the amount as an input and a change recomputes', function () {
    var spy = liveWithRows([field('f1', 0, 'manual'), field('f2', 0, 'manual')], 'manual');
    var $card = refillCardOf(spy.H, spy.$p);
    t.assert.strictEqual($card.find('input').length, 2, 'one input per template row');
    t.assert.ok(spy.$p.find('.steward-note').length > 0, 'not-readable note');
    $card.find('input').eq(0).val('7').trigger('change');
    var last = spy.calls[spy.calls.length - 1];
    t.assert.ok(spy.calls.length > 1, 'redrawn');
    t.assert.strictEqual(last.rows[0].deposit, 7);
});

t.test('refill compute receives the buffered route and units, not the saved ones', function () {
    var H = withJq(harness.boot());
    liveHalloween(H);
    var h = H.Steward.kernel.ui.helpers;
    var refill = H.Steward.core.events.refill;
    var calls = [];
    var orig = refill.compute;
    refill.compute = function (rows, T, route, upi) {
        calls.push({ route: route, upi: upi });
        return orig(rows, T, route, upi);
    };
    H.Steward.modules.eventcalc.resetSession();
    h.set('eventcalc', 'routeSeconds', 11);
    h.set('eventcalc', 'unitsPerItem', 4);
    H.Steward.modules.eventcalc.renderSection(H.$('<div>'), h);
    t.assert.strictEqual(calls[0].route, 11);
    t.assert.strictEqual(calls[0].upi, 4);
    t.assert.strictEqual(H.settings.read('eventcalc'), null, 'nothing saved by rendering');
});

t.test('eventPhase names the treasure and cooldown phases', function () {
    var H = harness.boot();
    var phase = H.Steward.modules.eventcalc.eventPhase;
    t.assert.strictEqual(phase({ categories: { treasure: true, shop: true } }).label, 'Treasure phase');
    t.assert.strictEqual(phase({ categories: { shop: true } }).label, 'Cooldown phase');
    t.assert.strictEqual(phase({ categories: { shop: true } }).kind, 'busy');
    t.assert.strictEqual(phase({ categoryList: ['a', 'b'] }).label, 'a, b');
    t.assert.strictEqual(phase({}).label, 'Live');
});

t.test('tiles gives nothing without an event and one tile per live event', function () {
    var H = withJq(harness.boot());
    var mod = H.Steward.modules.eventcalc;
    t.assert.strictEqual(mod.tiles(H.Steward.kernel.ui.helpers).length, 0);
    liveHalloween(H);
    var live = H.Steward.core.events.active();
    var tiles = mod.tiles(H.Steward.kernel.ui.helpers);
    t.assert.strictEqual(tiles.length, live.length);
    t.assert.ok(tiles.length > 0, 'a live event is reported');
    t.assert.strictEqual(tiles[0].title, live[0].name);
    t.assert.strictEqual(tiles[0].badge.text, 'Live');
    t.assert.strictEqual(tiles[0].links[0].tab, 'events');
});

t.test('tiles appends the held-resources tile when the hook returns one', function () {
    var H = withJq(harness.boot());
    var mod = H.Steward.modules.eventcalc;
    var tile = { title: 'Event resources', lines: [], links: [{ label: 'Events', tab: 'events' }] };
    mod.heldTile = function () { return tile; };
    var out = mod.tiles(H.Steward.kernel.ui.helpers);
    t.assert.strictEqual(out.length, 1);
    t.assert.strictEqual(out[0], tile);
    mod.heldTile = function () { throw new Error('boom'); };
    t.assert.strictEqual(mod.tiles(H.Steward.kernel.ui.helpers).length, 0, 'a throw adds nothing');
});

t.test('the Events cards use the spacing classes and set no inline spacing', function () {
    var spy = liveWithRows([field('f1', 0, 'manual')], 'manual');
    var $p = spy.$p;
    t.assert.ok($p.find('.steward-stack').length > 0, 'card stack');
    t.assert.ok($p.find('.steward-note').length > 0, 'note');
    var spaced = ['.steward-stack', '.steward-card', '.steward-card-badge', '.steward-note'];
    spaced.forEach(function (sel) {
        $p.find(sel).each(function () {
            var style = spy.H.$(this)[0].style;
            t.assert.deepStrictEqual(Object.keys(style), [], sel + ' has no inline style');
        });
    });
});

// --- estimate card states ---------------------------------------------------

var NOT_ON_SEARCH = ' not on a treasure search (override, host default or nothing to run).';

// A complete estimate as the core returns it; `over` changes fields.
function estimateOf(H, over) {
    var est = {
        code: 'HW', name: 'Halloween', resource: 'HalloweenResource',
        endTime: new Date().getTime() + 3 * 86400000, hoursLeft: 72,
        explorers: 10, counted: 8, elsewhere: 1, idle: 1, unrated: 0, lost: 0,
        perHour: 10, perDay: 240, untilEnd: 720,
        read: H.Steward.kernel.read.OK, complete: true
    };
    Object.keys(over || {}).forEach(function (k) { est[k] = over[k]; });
    return est;
}

// Live Halloween with the estimate stubbed to `holder.est`, the panel mounted
// under an html node so the card counts as attached, and setTimeout captured
// in `timers` so a test runs the re-reads itself.
function liveCard(over) {
    var timers = { queue: [], gaps: [] };
    var H = withJq(harness.boot({ timers: {
        setTimeout: function (fn, ms) { timers.queue.push(fn); timers.gaps.push(ms); return timers.queue.length; },
        clearTimeout: function () {}
    } }));
    liveHalloween(H);
    var refill = H.Steward.core.events.refill;
    refill.depositEvent = function () {
        return { code: 'HW', name: 'Halloween', resource: 'HalloweenResource',
                 endTime: new Date().getTime() + 3 * 86400000, remainingSec: 3 * 86400 };
    };
    refill.rows = function () { return { source: 'game', rows: [field('f1', 5)] }; };
    var env = { H: H, timers: timers, calls: 0, est: estimateOf(H, over) };
    H.Steward.core.specialists.estimateEventItems = function () {
        env.calls++;
        return env.est;
    };
    H.Steward.modules.eventcalc.resetSession();
    // The kernel's own boot wake is not the card's: count from here.
    timers.queue.length = 0;
    timers.gaps.length = 0;
    env.$root = H.$('<html>');
    env.$p = H.$('<div>');
    env.$root.append(env.$p);
    H.Steward.modules.eventcalc.renderSection(env.$p, H.Steward.kernel.ui.helpers);
    return env;
}

// The estimate card is the first card of the section.
function estimateCardOf(env) {
    return env.$p.find('.steward-card').eq(0);
}

function notesOf(env, $card) {
    var out = [];
    $card.find('.steward-note').each(function () { out.push(env.H.$(this).text()); });
    return out;
}

// Runs the oldest captured timer callback.
function fire(env) {
    env.timers.queue.shift()();
    env.timers.gaps.shift();
}

t.test('a complete estimate shows three stats, the breakdown note and the counting note', function () {
    var env = liveCard();
    var $card = estimateCardOf(env);
    t.assert.strictEqual($card.find('.steward-stat').length, 3, 'three stats');
    var notes = notesOf(env, $card);
    t.assert.strictEqual(notes.length, 2, 'breakdown and counting note');
    t.assert.strictEqual(notes[0], '2 explorers are' + NOT_ON_SEARCH);
    t.assert.ok(notes[1].indexOf('Each explorer is counted on the search Steward would send it on') === 0,
        'counting note');
    t.assert.strictEqual($card.text().indexOf('How it is counted'), -1, 'old stat is gone');
    t.assert.strictEqual($card.text().indexOf('≥'), -1, 'no lower-bound marks');
    t.assert.strictEqual(env.timers.queue.length, 0, 'a complete estimate schedules no re-read');
});

t.test('the breakdown note is absent when every explorer is on a treasure search', function () {
    var env = liveCard({ elsewhere: 0, idle: 0 });
    var notes = notesOf(env, estimateCardOf(env));
    t.assert.strictEqual(notes.length, 1, 'only the counting note');
    t.assert.strictEqual(notes[0].indexOf('not on a treasure search'), -1);
});

t.test('one explorer elsewhere reads in the singular', function () {
    var env = liveCard({ elsewhere: 1, idle: 0 });
    t.assert.strictEqual(notesOf(env, estimateCardOf(env))[0], '1 explorer is' + NOT_ON_SEARCH);
});

t.test('a partial estimate shows the reading badge, lower bounds, "of N read" and the note', function () {
    var env = liveCard();
    env.est = estimateOf(env.H, { read: env.H.Steward.kernel.read.PARTIAL, complete: false,
                                  lost: 3, unrated: 1, explorers: 10, counted: 7,
                                  perDay: 240, untilEnd: 720 });
    env.H.Steward.modules.eventcalc.resetSession();
    env.$p.empty();
    env.H.Steward.modules.eventcalc.renderSection(env.$p, env.H.Steward.kernel.ui.helpers);
    var $card = estimateCardOf(env);
    var text = $card.text();
    t.assert.ok(text.indexOf('Reading…') >= 0, 'busy badge');
    t.assert.ok($card.find('.steward-b-busy').length >= 1, 'busy badge class');
    t.assert.ok(text.indexOf('of 10 read') >= 0, 'denominator is the explorers read');
    t.assert.ok(text.indexOf('≥ 240') >= 0, 'per day is a lower bound');
    t.assert.ok(text.indexOf('≥ 720') >= 0, 'until end is a lower bound');
    var notes = notesOf(env, $card);
    var last = notes[notes.length - 1];
    t.assert.ok(last.indexOf('3 specialist entries could not be read yet') >= 0, last);
    t.assert.ok(last.indexOf('1 explorer rated on fallback data') >= 0, last);
    t.assert.ok(last.indexOf('Figures update by themselves.') >= 0, last);
});

t.test('an unreadable estimate shows the reading state and no figures', function () {
    var env = liveCard();
    var R = env.H.Steward.kernel.read;
    env.est = estimateOf(env.H, { read: R.UNREADABLE, complete: false, explorers: 0, counted: 0,
                                  perDay: 0, untilEnd: null });
    env.H.Steward.modules.eventcalc.resetSession();
    env.$p.empty();
    env.H.Steward.modules.eventcalc.renderSection(env.$p, env.H.Steward.kernel.ui.helpers);
    var $card = estimateCardOf(env);
    t.assert.ok($card.text().indexOf('Reading the explorer list…') >= 0, 'reading text');
    t.assert.strictEqual($card.find('.steward-stat').length, 0, 'no stats');
    t.assert.strictEqual($card.find('.steward-note').length, 0, 'no notes');
});

// An incomplete estimate in a live card; resolves to the env.
function partialCard() {
    var env = liveCard();
    env.est = estimateOf(env.H, { read: env.H.Steward.kernel.read.PARTIAL, complete: false,
                                  lost: 2, perDay: 100, untilEnd: 300 });
    env.timers.queue.length = 0;
    env.timers.gaps.length = 0;
    env.H.Steward.modules.eventcalc.resetSession();
    env.$p.empty();
    env.H.Steward.modules.eventcalc.renderSection(env.$p, env.H.Steward.kernel.ui.helpers);
    return env;
}

t.test('an incomplete estimate schedules a re-read; a complete one does not', function () {
    var env = partialCard();
    var K = env.H.Steward.kernel;
    t.assert.strictEqual(env.timers.queue.length, 1, 'a re-read is scheduled');
    t.assert.strictEqual(env.timers.gaps[0], K.TIMEOUTS.READ_RETRY_MS);
    var before = env.calls;
    fire(env);
    t.assert.ok(env.calls > before, 'the estimate was read again');
    t.assert.strictEqual(env.timers.queue.length, 1, 'still incomplete: another re-read');
    // The list settles: the next re-read ends the loop and the badge goes.
    env.est = estimateOf(env.H);
    fire(env);
    t.assert.strictEqual(env.timers.queue.length, 0, 'settled: no further timer');
    var $card = estimateCardOf(env);
    t.assert.strictEqual($card.find('.steward-b-busy').length, 0, 'no busy badge');
    t.assert.strictEqual($card.text().indexOf('≥'), -1, 'figures are exact');
});

t.test('after the quick re-reads the gap is slow and the badge says Still reading…', function () {
    var env = partialCard();
    var K = env.H.Steward.kernel;
    var tries = K.LIMITS.ESTIMATE_RETRIES;
    for (var i = 0; i < tries; i++) {
        t.assert.strictEqual(env.timers.gaps[0], K.TIMEOUTS.READ_RETRY_MS, 'quick gap ' + i);
        fire(env);
    }
    t.assert.strictEqual(env.timers.gaps[0], K.TIMEOUTS.ESTIMATE_SLOW_RETRY_MS, 'slow gap');
    t.assert.ok(estimateCardOf(env).text().indexOf('Still reading…') >= 0, 'slow badge');
});

t.test('the re-read stops once the card is detached', function () {
    var env = partialCard();
    env.$p.empty();
    var before = env.calls;
    fire(env);
    t.assert.strictEqual(env.calls, before, 'no estimate call after the card left');
    t.assert.strictEqual(env.timers.queue.length, 0, 'no further timer');
});

t.test('a re-read leaves the refill card input in place', function () {
    var env = partialCard();
    var R = env.H.Steward.core.events.refill;
    R.rows = function () { return { source: 'manual', rows: [field('f1', 0, 'manual')] }; };
    env.H.Steward.modules.eventcalc.resetSession();
    env.$p.empty();
    env.H.Steward.modules.eventcalc.renderSection(env.$p, env.H.Steward.kernel.ui.helpers);
    var $input = refillCardOf(env.H, env.$p).find('input').eq(0);
    t.assert.strictEqual($input.length, 1, 'refill input drawn');
    var node = $input[0];
    fire(env);
    t.assert.strictEqual(refillCardOf(env.H, env.$p).find('input')[0], node, 'same node');
});

// --- tile and alert states ---------------------------------------------------

function tileLines(env) {
    var tiles = env.H.Steward.modules.eventcalc.tiles(env.H.Steward.kernel.ui.helpers);
    return tiles[0].lines;
}

t.test('the tile line is exact for a complete estimate', function () {
    var env = liveCard();
    var lines = tileLines(env);
    t.assert.ok(/^Explorers bring about 240 a day until /.test(lines[1]), lines[1]);
});

t.test('the tile says at least and still reading for a partial estimate', function () {
    var env = liveCard();
    env.est = estimateOf(env.H, { read: env.H.Steward.kernel.read.PARTIAL, complete: false, perDay: 99.6 });
    t.assert.strictEqual(tileLines(env)[1], 'Explorers bring at least 100 a day (still reading)');
});

t.test('the tile says the list is not readable yet for an unreadable estimate', function () {
    var env = liveCard();
    env.est = estimateOf(env.H, { read: env.H.Steward.kernel.read.NOT_READY, complete: false, perDay: 0 });
    t.assert.strictEqual(tileLines(env)[1], 'Explorer list not readable yet');
});

// Runs the alert with the estimate stubbed and returns what it notified.
function alertText(over) {
    var env = liveCard();
    env.est = estimateOf(env.H, over);
    var seen = [];
    env.H.Steward.kernel.ui.notify = function (msg) { seen.push(msg); };
    env.H.Steward.modules.eventcalc.showEstimateAlert();
    t.assert.strictEqual(seen.length, 1, 'one alert');
    return seen[0];
}

t.test('showEstimateAlert gives the figure for a complete estimate', function () {
    var msg = alertText();
    t.assert.ok(msg.indexOf('Halloween: ≈ 240 ') === 0, msg);
    t.assert.strictEqual(msg.indexOf('incomplete'), -1);
});

t.test('showEstimateAlert says at least and what is missing for a partial estimate', function () {
    var msg = alertText({ read: 'partial', complete: false, lost: 2, unrated: 1, counted: 7, perDay: 240 });
    t.assert.ok(msg.indexOf('Halloween: ≈ at least 240 ') === 0, msg);
    t.assert.ok(msg.indexOf('7 counted, 2 entries unreadable, 1 rated on fallback data') >= 0, msg);
    t.assert.ok(msg.indexOf('open the calculator for the settled figure') >= 0, msg);
});

t.test('showEstimateAlert says the list is not readable for an unreadable estimate', function () {
    var msg = alertText({ read: 'unreadable', complete: false, perDay: 0 });
    t.assert.strictEqual(msg, 'Halloween: explorer list not readable yet, try again in a moment');
});
