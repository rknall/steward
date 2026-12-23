'use strict';

// The Quests card and its Overview tile.

var t = require('../runner');
var harness = require('../harness');
var jq = require('../stubs/jq');
var AC = require('../stubs/actions');

var assert = t.assert;

var WEDDING = 'WeddingInvitation';
var PANDA = 'TheLittlePanda';

function step(kind, open, blocked, item, amount) {
    return { kind: kind, item: item || null, amount: amount || null, open: open, blocked: blocked };
}

function row(id, state, extra) {
    var out = { id: id, state: state, startStock: 3, steps: [], reason: null };
    for (var k in extra) out[k] = extra[k];
    return out;
}

function boot(opts) {
    opts = opts || {};
    var H = harness.boot();
    jq.install(H);
    var sent = AC.wire(H);
    var S = H.Steward;
    // The card with stub rows; what works on the steps has its own tests.
    delete S.modules.quests.work;
    var b = { H: H, S: S, api: S.modules.quests, sent: sent, rows: [], hold: null, home: true, stock: 5 };
    S.core.zone.isHome = function () { return b.home; };
    S.core.buffs.stock = function () { return b.stock; };
    S.core.quests.state = function () { return { present: false, problem: null }; };
    b.api.status = function () { return { hold: b.hold, rows: b.rows }; };
    var buf = S.kernel.ui.bufferedSettings('quests');
    buf.enabled = true;
    buf.quests = {};
    (opts.on || []).forEach(function (id) { buf.quests[id] = true; });
    return b;
}

function render(b) {
    var $el = b.H.ctx.$('<div>');
    b.api.render($el, b.S.kernel.ui.helpers);
    return $el;
}

// Cell texts of the table's row for the quest name.
function cells($el, name) {
    var $rows = $el.find('tbody tr');
    for (var i = 0; i < $rows.length; i++) {
        var $tds = $rows.eq(i).find('td');
        if ($tds.length > 1 && $tds.eq(1).text() === name) return $tds;
    }
    return null;
}

function texts($tds) {
    var out = [];
    for (var i = 2; i < $tds.length; i++) out.push($tds.eq(i).text());
    return out.join('|');
}

function noteTexts($el) {
    var $n = $el.find('.steward-note');
    var out = [];
    for (var i = 0; i < $n.length; i++) out.push($n.eq(i).text());
    return out;
}

t.test('every quest is listed, and one not ready has a disabled switch', function () {
    var b = boot();
    var $el = render(b);
    b.api.LIST.forEach(function (e) {
        var $tds = cells($el, b.api.nameOf(e));
        assert.ok($tds, e.id);
        assert.strictEqual($tds.eq(0).find('input').attr('disabled') === 'disabled', !e.ready, e.id);
    });
    assert.strictEqual(texts(cells($el, 'Miranda')), '—|Not available yet|—');
});

t.test('every state, step kind and group has a label', function () {
    var b = boot();
    Object.keys(b.S.QuestState).forEach(function (k) {
        assert.ok(b.api.stateLabel(b.S.QuestState[k]).indexOf('QuestState') < 0, k);
        assert.notStrictEqual(b.api.stateLabel(b.S.QuestState[k]), k === 'NotStarted' ? k : '');
    });
    Object.keys(b.S.QuestStep).forEach(function (k) {
        var text = b.api.stepLabel(step(b.S.QuestStep[k], true, null, 'Water', 2));
        assert.ok(text.indexOf('{0}') < 0, k);
        if (k !== 'Unknown') assert.notStrictEqual(text, 'Unreadable trigger (2)', k);
    });
    var heads = render(b).find('.steward-subhead');
    assert.strictEqual(heads.length, Object.keys(b.S.QuestGroup).length);
});

t.test('a switched-on quest shows the state of each row', function () {
    var b = boot({ on: [WEDDING] });
    Object.keys(b.S.QuestState).forEach(function (k) {
        b.rows = [row(WEDDING, b.S.QuestState[k])];
        var $tds = cells(render(b), 'Wedding Invitation');
        assert.strictEqual(texts($tds), '3|' + b.api.stateLabel(b.S.QuestState[k]) + '|—', k);
    });
});

t.test('open steps show why they are blocked, without repeating the row reason', function () {
    var b = boot({ on: [PANDA] });
    b.rows = [row(PANDA, b.S.QuestState.Blocked, {
        reason: 'Not supported yet',
        steps: [
            step(b.S.QuestStep.BuildingDestroyed, true, 'Not supported yet'),
            step(b.S.QuestStep.BuffProduced, false, null, 'Cake', 1)
        ]
    })];
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'The Little Panda')), '3|User interaction required|1 of 2');
    assert.strictEqual(JSON.stringify(noteTexts($el)),
        JSON.stringify(['Destroy a building Not supported yet']));
});

t.test('a row reason without a step is its own line', function () {
    var b = boot({ on: [WEDDING] });
    b.rows = [row(WEDDING, b.S.QuestState.Blocked, { reason: 'Start sent, quest not seen' })];
    assert.strictEqual(noteTexts(render(b)).join(), 'Start sent, quest not seen User interaction required');
    b.rows = [row(WEDDING, b.S.QuestState.Unknown, { reason: b.S.core.quests.UNREADABLE })];
    assert.strictEqual(noteTexts(render(b)).join(), 'Quest book not readable yet');
});

t.test('an unreadable start stock is a dash, not 0', function () {
    var b = boot({ on: [WEDDING] });
    b.rows = [row(WEDDING, b.S.QuestState.Unknown, { startStock: null })];
    b.stock = null;
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '—|Unknown|—');
    assert.strictEqual(texts(cells($el, 'The Little Panda')), '—|Not started|—');
});

t.test('a quest that is off is read here', function () {
    var b = boot();
    assert.strictEqual(texts(cells(render(b), 'Wedding Invitation')), '5|Not started|—');
    b.stock = 0;
    assert.strictEqual(texts(cells(render(b), 'Wedding Invitation')), '0|No start item|—');
});

t.test('away from home the states and counts are dashes and a note says why', function () {
    var b = boot({ on: [WEDDING] });
    b.rows = [row(WEDDING, b.S.QuestState.Running)];
    b.home = false;
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '—|Unknown|—');
    assert.ok($el.text().indexOf('Away from home') >= 0);
});

t.test('a hold is named above the card', function () {
    var b = boot({ on: [WEDDING] });
    b.hold = 'held while another script runs';
    assert.strictEqual(render(b).find('.steward-banner').text(), 'Quests wait: held while another script runs.');
});

t.test('the whole tab stands in one scrolling area', function () {
    var b = boot({ on: [WEDDING] });
    b.hold = 'held while another script runs';
    b.api.work = { canDo: function () { return false; }, plan: function () {} };
    var $el = render(b);
    var $main = $el.find('.steward-main');
    assert.strictEqual($el.children().length, 1);
    assert.strictEqual($main.length, 1);
    assert.strictEqual($main.find('.steward-banner').length, 1);
    assert.strictEqual($main.find('.steward-card').length, 2);
});

t.test('switching a quest off stores false', function () {
    var b = boot({ on: [WEDDING] });
    var $input = cells(render(b), 'Wedding Invitation').eq(0).find('input');
    $input.prop('checked', false);
    $input.trigger('change');
    assert.strictEqual(b.S.kernel.ui.bufferedSettings('quests').quests.WeddingInvitation, false);
    assert.strictEqual(b.sent.actions.length + b.sent.messages.length, 0);
});

t.test('the item switches are drawn only when the module can work steps', function () {
    var b = boot();
    assert.ok(render(b).text().indexOf('Make quest items') < 0);
    b.api.work = { canDo: function () { return false; }, plan: function () {} };
    assert.ok(render(b).text().indexOf('Make quest items') >= 0);
});

t.test('the tile counts the switched-on quests by state', function () {
    var b = boot({ on: [WEDDING, PANDA] });
    var h = b.S.kernel.ui.helpers;
    b.rows = [row(PANDA, b.S.QuestState.Starting), row(WEDDING, b.S.QuestState.Running)];
    assert.strictEqual(b.api.tiles(h)[0].lines.join('; '), '2 quests on; 1 running, 1 starting');
    b.home = false;
    assert.strictEqual(b.api.tiles(h)[0].lines[1], 'Away from home');
    b.S.kernel.ui.bufferedSettings('quests').enabled = false;
    assert.strictEqual(b.api.tiles(h)[0].lines[0], 'Off');
});

t.test('with the module off a switched-on quest shows what the module holds, an off one only its state', function () {
    var b = boot({ on: [WEDDING] });
    var buf = b.S.kernel.ui.bufferedSettings('quests');
    buf.enabled = false;
    b.api.readRow = function (entry) {
        return row(entry.id, b.S.QuestState.Blocked, {
            reason: 'Quest gone, end not seen', steps: [step(b.S.QuestStep.BuffProduced, false, null, 'Cake', 1)]
        });
    };
    var $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '3|User interaction required|0 of 1');
    assert.strictEqual(texts(cells($el, 'The Little Panda')), '3|User interaction required|—');
    assert.strictEqual(noteTexts($el).join('; '), 'Quest gone, end not seen User interaction required');
    buf.quests[WEDDING] = false;
    $el = render(b);
    assert.strictEqual(texts(cells($el, 'Wedding Invitation')), '3|User interaction required|—');
    assert.strictEqual(noteTexts($el).length, 0);
});

t.test('a quest with a planned row is not read again', function () {
    var b = boot({ on: [WEDDING] });
    var asked = [];
    b.api.readRow = function (entry) {
        asked.push(entry.id);
        return row(entry.id, b.S.QuestState.NotStarted);
    };
    b.rows = [row(WEDDING, b.S.QuestState.Running)];
    assert.strictEqual(texts(cells(render(b), 'Wedding Invitation')), '3|Running|—');
    assert.strictEqual(asked.join(','), b.api.LIST.filter(function (e) {
        return e.ready && e.id !== WEDDING;
    }).map(function (e) { return e.id; }).join(','));
});

// ---- parts, progress and what steward does ------------------------------------

// A row step as the module fills it.
function full(b, kind, extra) {
    var out = {
        kind: b.S.QuestStep[kind], item: null, amount: null, open: true, blocked: null,
        done: null, part: null, state: null, listed: false, work: null
    };
    for (var k in extra) out[k] = extra[k];
    return out;
}

function work(b, state, detail) {
    return { state: b.S.QuestWork[state], detail: detail || null };
}

// The card with one running Panda row of these steps.
function panda(steps, extra) {
    var b = boot({ on: [PANDA] });
    var more = { steps: steps(b) };
    for (var k in extra) more[k] = extra[k];
    b.rows = [row(PANDA, b.S.QuestState.Running, more)];
    b.$el = render(b);
    return b;
}

function lines(steps, extra) {
    return noteTexts(panda(steps, extra).$el);
}

function same(actual, expected) {
    assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected));
}

t.test('a part shows its name and state, its steps under it', function () {
    var b = panda(function (b) {
        return [
            full(b, 'SubQuest', { item: 'Cub', state: b.S.QuestState.Running, listed: true }),
            full(b, 'ResourcePaid', { item: 'Bread', amount: 500, part: 'Cub', work: work(b, 'ToPay') }),
            full(b, 'ResourcePaid', { item: 'Water', amount: 1000, part: 'Cub', work: work(b, 'ToPay') }),
            full(b, 'SubQuest', { item: 'Cage', blocked: b.api.REASON.NotUnlocked })
        ];
    });
    same(noteTexts(b.$el), ['Quest part 1 Running', 'Pay Bread (500) To pay', 'Pay Water (1000) To pay',
        'Quest part 2 Not unlocked yet']);
    var $n = b.$el.find('.steward-note');
    assert.ok(!$n.eq(0).attr('style'));
    assert.ok($n.eq(1).attr('style'));
    assert.strictEqual(texts(cells(b.$el, 'The Little Panda')), '3|Running|3 of 3');
});

t.test('a claimed part is named, and the steps of the next one are counted', function () {
    var b = panda(function (b) {
        b.S.core.locale.known = function (cat, key) { return key === 'Cage' ? 'Travel Cage' : null; };
        return [
            full(b, 'SubQuest', { item: 'Cub', open: false }),
            full(b, 'SubQuest', { item: 'Cage', state: b.S.QuestState.Running, listed: true }),
            full(b, 'BuffApplied', { item: 'Cage', amount: 1, done: 0, part: 'Cage', work: work(b, 'ToApply') }),
            full(b, 'ResourcePaid', { item: 'Coin', amount: 50, part: 'Cage', work: work(b, 'ToPay') }),
            full(b, 'BuffOwned', { item: 'Cage', amount: 1, done: 1, open: false, part: 'Cage' })
        ];
    });
    same(noteTexts(b.$el), ['Quest part 1 Claimed', 'Travel Cage Running', 'Apply Cage: 0 of 1 done To apply',
        'Pay Coin (50) Waiting for the other steps']);
    assert.strictEqual(texts(cells(b.$el, 'The Little Panda')), '3|Running|2 of 4');
});

t.test('a part shows every state the module gives it', function () {
    ['Finished', 'Unread', 'Unknown', 'Blocked'].forEach(function (k) {
        var b = panda(function (b) { return [full(b, 'SubQuest', { item: 'Cub', state: b.S.QuestState[k] })]; });
        same(noteTexts(b.$el), ['Quest part 1 ' + b.api.stateLabel(b.S.QuestState[k])]);
        assert.strictEqual(texts(cells(b.$el, 'The Little Panda')), '3|Running|1 of 1');
    });
});

t.test('a part the game has not shown yet says so once', function () {
    var text = 'Waiting for the next part to appear';
    same(lines(function (b) {
        return [full(b, 'SubQuest', { item: 'Cub', blocked: b.api.REASON.PartNotSeen })];
    }, { reason: text }), ['Quest part 1 ' + text]);
});

t.test('a row reason stands beside claimed parts', function () {
    var b = boot({ on: [PANDA] });
    b.rows = [row(PANDA, b.S.QuestState.Blocked, {
        reason: b.api.REASON.NotRunning, steps: [full(b, 'SubQuest', { open: false })]
    })];
    same(noteTexts(render(b)),
        ['Quest part 1 Claimed', 'Quest is not running User interaction required']);
});

t.test('counted steps are done, owned ones only counted', function () {
    same(lines(function (b) {
        return [
            full(b, 'ResourceProduced', { item: 'Water', amount: 8300, done: 2100, work: work(b, 'Waiting') }),
            full(b, 'ResourceOwned', { item: 'Bread', amount: 10000, done: 4000, work: work(b, 'Waiting') }),
            full(b, 'ResourceProduced', { item: 'Beer', amount: 1500, work: work(b, 'Waiting') })
        ];
    }), ['Produce Water: 2100 of 8300 done Waiting', 'Own Bread: 4000 of 10000 Waiting',
        'Produce Beer (1500) Waiting']);
});

t.test('a step that trains units names them, its progress and what it waits for', function () {
    same(lines(function (b) {
        return [
            full(b, 'UnitProduced', { item: 'Recruit', amount: 200, done: 50, work: work(b, 'Ordered') }),
            full(b, 'UnitOwned', { item: 'Bowman', amount: 100, work: work(b, 'AfterRun') }),
            full(b, 'UnitOwned', { item: 'Militia', amount: 100, work: work(b, 'Short', 'Population') })
        ];
    }), ['Train Recruit: 50 of 200 done Ordered', 'Have Bowman (100) Waiting for the adventure run to end',
        'Have Militia (100) Short of Population']);
});

t.test('a search step names the deposit, the searches left and whether a geologist is out', function () {
    same(lines(function (b) {
        b.S.core.locale.res = function (k) { return 'res ' + k; };
        return [
            full(b, 'SpecialistTask', { item: 'FindDepositStone', amount: 6, done: 2, tasks: true, work: work(b, 'Waiting', true) }),
            full(b, 'SpecialistTask', { item: 'FindDepositBronzeOre', amount: 500, done: 60, tasks: false, work: work(b, 'Waiting') }),
            full(b, 'SpecialistTask', { item: 'FindDepositCoal', amount: 2, tasks: true, blocked: 'Off' }),
            full(b, 'SpecialistTask', { item: 'FindTreasureShort', amount: 5, done: 1, tasks: true, blocked: 'Not supported yet' })
        ];
    }), ['Search for res Stone: 4 of 6 searches left Geologists are searching',
        'Search for res BronzeOre: 60 of 500 done Waiting for a geologist', 'Search for res Coal (2) Off',
        'Send a specialist: 4 of 5 searches left Not supported yet']);
});

t.test('a trade step names the goods and says that the player trades', function () {
    var b = boot();
    b.S.core.locale.res = function (k) { return 'res ' + k; };
    assert.strictEqual(b.api.stepLabel(step(b.S.QuestStep.GoodsSold, true, null, 'Corn', 1000)),
        'Sell res Corn at the Trade Office yourself (1000)');
    assert.strictEqual(b.api.stepLabel(step(b.S.QuestStep.GoodsBought, true, null, null, 10)),
        'Buy items at the Trade Office yourself (10)');
});

t.test('a refill step tells how many items are left, where the yield can be read', function () {
    function text(kind, item, done, per) {
        return lines(function (b) {
            b.S.core.production.queueIdFor = function () { return 1; };
            b.S.core.production.yieldIn = function (type, k) { return type === 1 && k === item ? per : null; };
            b.S.core.production.provisionPage = function (k) { return pages[k]; };
            return [full(b, kind, { item: item, amount: 16000, done: done })];
        })[0];
    }
    var name = 'FillDeposit_Hunter';
    var pages = { FillDeposit_Hunter: '2', AddResource_X: '1', Cake: '14', Unread: null, Rare: false };
    assert.strictEqual(text('BuffProduced', name, 0, 100), 'Make ' + name + ': 0 of 16000 done, 160 items left');
    assert.strictEqual(text('BuffProduced', name, 15850, 100), 'Make ' + name + ': 15850 of 16000 done, 2 items left');
    assert.strictEqual(text('BuffProduced', name, 0, null), 'Make ' + name + ': 0 of 16000 done');
    assert.strictEqual(text('BuffProduced', name, null, 100), 'Make ' + name + ' (16000)');
    assert.strictEqual(text('BuffProduced', 'AddResource_X', 0, 50), 'Make AddResource_X: 0 of 16000 done, 320 items left');
    ['Cake', 'Unread', 'Rare'].forEach(function (k) {
        assert.strictEqual(text('BuffProduced', k, 0, 100), 'Make ' + k + ': 0 of 16000 done');
    });
    assert.strictEqual(text('BuffApplied', name, 0, 100), 'Apply ' + name + ': 0 of 16000 done');
});

t.test('a step to use refills names the deposit, any other step keeps its label', function () {
    function text(refill, done) {
        return lines(function (b) {
            b.S.core.locale.res = function (k) { return k === 'Meat' ? '<b>Meat</b>' : k; };
            return [full(b, 'BuffApplied', { item: 'FillDeposit', amount: 16000, done: done, refill: refill })];
        })[0];
    }
    assert.strictEqual(text('Meat', 100), 'Refill Meat deposits: 100 of 16000 done');
    assert.strictEqual(text('Meat', null), 'Refill Meat deposits (16000)');
    [false, null, ''].forEach(function (refill) {
        assert.strictEqual(text(refill, 100), 'Apply FillDeposit: 100 of 16000 done');
    });
});

t.test('a basket step names the baskets and counts them once, and the setting names the tabs', function () {
    assert.strictEqual(lines(function (b) {
        b.S.core.production.yieldIn = function () { return 1; };
        b.S.core.production.provisionPage = function () { return '0'; };
        b.S.core.locale.res = function (k) { return k === 'ProductivityBuffLvl3' ? 'Aunt Irma\'s Gift Basket' : k; };
        return [full(b, 'BuffProduced', {
            item: 'ProductivityBuffLvl3', amount: 25, done: 5, work: work(b, 'Ordered')
        })];
    })[0], 'Make Aunt Irma\'s Gift Basket: 5 of 25 done Ordered');
    // The titles are the ones the game has, in the player's language.
    var b = boot();
    var titles = { BuffGroup0: 'Puffer', BuffGroup1: 'Rohstoffe', BuffGroup2: 'Vorkommen' };
    b.S.core.locale.known = function (cat, k) { return cat === 'LAB' && titles[k] || null; };
    b.api.work = { canDo: function () { return false; }, plan: function () {} };
    assert.ok(render(b).text().indexOf('its tabs Puffer, Rohstoffe and Vorkommen that a quest asks you to make') >= 0);
});

t.test('the item switches say which buffs are made and used, and name the Rarity Provision House only when it is used', function () {
    var b = boot();
    b.api.work = { canDo: function () { return false; }, plan: function () {} };
    b.api.rare = undefined;
    var text = render(b).text();
    assert.ok(text.indexOf('and the buffs it asks you to apply') >= 0);
    assert.ok(text.indexOf('Use quest items on your buildings. Also use the buffs from your Star that a quest asks you to apply, ' +
        'on mines and masons first, then on farms, then on other workyards. ' +
        'Also put refills from your Star on your deposits when a quest asks for it.') >= 0);
    assert.ok(text.indexOf('Rarity Provision House') < 0);
    b.api.rare = { PAGES: ['0', '2'] };
    b.S.core.locale.known = function (cat, k) { return cat === 'LAB' && { BuffGroup0: 'Puffer', BuffGroup2: 'Vorkommen' }[k] || null; };
    assert.ok(render(b).text().indexOf('The Rarity Provision House makes items of its tabs Puffer and Vorkommen that the ' +
        'Provision House does not offer.') >= 0);
});

t.test('every kind of work has a badge', function () {
    var b = boot({ on: [PANDA] });
    Object.keys(b.S.QuestWork).forEach(function (k) {
        b.rows = [row(PANDA, b.S.QuestState.Running, {
            steps: [full(b, 'BuffProduced', { item: 'Cake', work: work(b, k, 'Flour') })]
        })];
        var $badge = render(b).find('.steward-note .steward-badge');
        assert.strictEqual($badge.length, 1, k);
        assert.ok($badge.text().length > 0, k);
        assert.ok($badge.text().indexOf('{0}') < 0 && $badge.text().indexOf('QuestWork') < 0, k);
    });
});

t.test('a pay step is ready, short or sent', function () {
    var pay = function (extra) {
        return function (b) {
            var more = { item: 'Water', amount: 10, work: work(b, 'ToPay') };
            for (var k in extra) more[k] = extra[k];
            return [full(b, 'ResourcePaid', more)];
        };
    };
    same(lines(pay({})), ['Pay Water (10) To pay']);
    same(lines(pay({ blocked: 'Short of Water', work: null })), ['Pay Water (10) Short of Water']);
    var sent = 'Payment sent, waiting for the game';
    same(lines(pay({}), { reason: sent }), ['Pay Water (10) ' + sent]);
});

t.test('an adventure run says what it does or waits for', function () {
    var b = boot({ on: [PANDA] });
    function badge(state, detail) {
        b.rows = [row(PANDA, b.S.QuestState.Running, {
            steps: [full(b, 'AdventureCompleted', { item: 'Tikki', work: work(b, state, detail) })]
        })];
        return render(b).find('.steward-note .steward-badge').text();
    }
    assert.strictEqual(badge('RunDue'), 'Starting the run');
    assert.strictEqual(badge('RunWaits', 'held while another script runs'), 'Held while another script runs');
    assert.strictEqual(badge('RunNoMap'), 'No map in the Star');
    assert.strictEqual(badge('RunGoing', 'wave 2 of 5'), 'Running: wave 2 of 5');
    assert.strictEqual(badge('RunCounting'), 'Finished, waiting for the game to count it');
});

t.test('both kinds of short read alike, and blocked wins over work', function () {
    same(lines(function (b) {
        return [
            full(b, 'BuffProduced', { item: 'Cake', work: work(b, 'Short', 'Water') }),
            full(b, 'ResourcePaid', { item: 'Water', blocked: 'Short of Water', work: work(b, 'ToPay') })
        ];
    }), ['Make Cake Short of Water', 'Pay Water Short of Water']);
});

t.test('a reason from the core starts with a capital', function () {
    same(lines(function (b) {
        return [full(b, 'ResourcePaid', { item: 'HardCurrency', blocked: 'gems are never paid' })];
    }), ['Pay HardCurrency Gems are never paid']);
});

t.test('building and adventure names come from their own texts', function () {
    same(lines(function (b) {
        b.S.core.locale.bui = function (k) { return 'bui ' + k; };
        b.S.core.locale.adn = function (k) { return 'adn ' + k; };
        return [
            full(b, 'BuildingOwned', { item: 'WellA,WellB', amount: 2 }),
            full(b, 'AdventureCompleted', { item: 'Tikki', blocked: b.api.REASON.NotSupported }),
            full(b, 'AdventureCompleted', {}),
            full(b, 'Unknown', { item: 'Recruit', amount: 200 }),
            full(b, 'Unknown', {})
        ];
    }), ['Have bui WellA (2)', 'Complete adventure adn Tikki Not supported yet', 'Complete adventure',
        'Unknown step: Recruit (200)', 'Unreadable trigger']);
});

t.test('no text of the card or the tile says Blocked, and every ready quest can be switched on', function () {
    var b = boot({ on: [WEDDING] });
    b.rows = [row(WEDDING, b.S.QuestState.Blocked)];
    var $el = render(b);
    var tile = b.api.tiles(b.S.kernel.ui.helpers)[0].lines.join('; ');
    assert.strictEqual(tile, '1 quest on; 1 user interaction required');
    assert.ok(($el.text() + tile).indexOf('Blocked') < 0);
    var enabled = 0;
    b.api.LIST.forEach(function (e) {
        if (cells($el, b.api.nameOf(e)).eq(0).find('input').attr('disabled') !== 'disabled') enabled++;
    });
    assert.strictEqual(enabled, 11);
});

// ---- adventure steps and their picker -----------------------------------------

function rule(names, types, level) {
    return { names: names || [], types: types || [], modes: [], level: level || 0 };
}

// The card with one adventure step; choices is what runs.js answers for it.
function adventure(choices, extra) {
    var b = boot({ on: [PANDA] });
    b.S.core.locale.adn = function (k) { return 'adn ' + k; };
    var more = { rule: rule(['Tikki']), idx: 0 };
    for (var k in extra) more[k] = extra[k];
    var given = { key: PANDA + '|Quest|0', options: [], picked: '', unread: false };
    for (var c in choices) given[c] = choices[c];
    b.api.runs.choices = function () { return given; };
    b.rows = [row(PANDA, b.S.QuestState.Running, { steps: [full(b, 'AdventureCompleted', more)] })];
    b.$el = render(b);
    return b;
}

function pick(b, id, kind) {
    var queues = b.S.modules.adventures.queues;
    return queues.pickText(queues.KIND[kind || 'Template'], id);
}

function optionTexts($el) {
    var $o = $el.find('select option');
    var out = [];
    for (var i = 0; i < $o.length; i++) out.push($o.eq(i).text());
    return out;
}

var RUN_NOTE = 'The run uses one map and your troops, takes the client to the map, ' +
    'and home modules wait until it is back.';

t.test('an adventure step says what it accepts', function () {
    var b = boot();
    b.S.core.locale.adn = function (k) { return 'adn ' + k; };
    function label(extra) { return b.api.stepLabel(full(b, 'AdventureCompleted', extra)); }
    assert.strictEqual(label({ rule: rule(['Tikki']) }), 'Complete adventure adn Tikki');
    assert.strictEqual(label({ rule: rule(['A', '%B']) }), 'Complete adventure: one of adn A, adn B');
    assert.strictEqual(label({ rule: rule([], ['Mini']) }), 'Complete adventure: any mini mission');
    assert.strictEqual(label({ rule: rule([], ['%Venture', 'Coop']) }),
        'Complete adventure: any venture or co-op mission');
    assert.strictEqual(label({ rule: rule(['A'], ['Venture']) }), 'Complete adventure: adn A or any venture');
    assert.strictEqual(label({ rule: rule() }), 'Complete adventure: any adventure');
    assert.strictEqual(label({ rule: rule(['Tikki'], [], 9), amount: 1, done: 0 }),
        'Complete adventure adn Tikki, level 9 or higher');
    assert.strictEqual(label({ rule: rule(), amount: 3, done: 1 }),
        'Complete adventure: any adventure (1 of 3 done)');
    assert.strictEqual(label({ rule: rule(), amount: 3 }), 'Complete adventure: any adventure (3)');
    assert.strictEqual(label({ rule: null, item: 'Tikki' }), 'Complete adventure adn Tikki');
    assert.strictEqual(label({ rule: null }), 'Complete adventure');
});

t.test('the dropdown stores the pick of the step, and an empty one clears it', function () {
    var tikki = pick(boot(), 'tikki');
    var b = adventure({ options: [{ value: tikki, label: 'My Tikki - Tikki (1 map)' }] });
    same(optionTexts(b.$el), ['Choose a template...', 'My Tikki - Tikki (1 map)']);
    same(noteTexts(b.$el).slice(2), [RUN_NOTE]);
    var buf = b.S.kernel.ui.bufferedSettings('quests');
    var $sel = b.$el.find('select');
    var dirty = [];
    b.S.kernel.ui.markDirty = function (ns) { dirty.push(ns); };
    $sel.val(tikki);
    $sel.trigger('change');
    assert.strictEqual(buf.picks[PANDA + '|Quest|0'], tikki);
    same(dirty, ['quests']);
    $sel.val('');
    $sel.trigger('change');
    assert.strictEqual(buf.picks[PANDA + '|Quest|0'], '');
    assert.ok(b.$el.find('button').length === 0);
    assert.ok(b.$el.text().indexOf('Run now') < 0);
});

t.test('a stored pick stays selected, also when it no longer fits', function () {
    var b = boot();
    var lost = pick(b, 'old');
    b = boot({ on: [PANDA] });
    b.S.kernel.ui.bufferedSettings('quests').picks = {};
    b.S.kernel.ui.bufferedSettings('quests').picks[PANDA + '|Quest|0'] = lost;
    b.api.runs.choices = function () {
        return { key: PANDA + '|Quest|0', picked: lost, unread: false,
            options: [{ value: lost, label: 'Old (does not fit)' }] };
    };
    b.rows = [row(PANDA, b.S.QuestState.Running, {
        steps: [full(b, 'AdventureCompleted', { rule: rule(), idx: 0 })]
    })];
    var $el = render(b);
    var $chosen = $el.find('select option[selected]');
    assert.strictEqual($chosen.length, 1);
    assert.strictEqual($chosen.text(), 'Old (does not fit)');
});

t.test('kinds get a heading only when there is more than one', function () {
    var b = boot();
    var one = { value: pick(b, 'a'), label: 'One', group: 'Adventures' };
    var two = { value: pick(b, 'c'), label: 'Two', group: 'Adventures' };
    var three = { value: pick(b, 'b', 'Scenario'), label: 'Three', group: 'Scenarios' };
    var lost = { value: 'nonsense', label: 'nonsense (does not fit)', group: null };
    var options = [one, two, three, lost];
    b = boot({ on: [PANDA] });
    b.api.runs.choices = function () { return { key: 'k', options: options, picked: '', unread: false }; };
    b.rows = [row(PANDA, b.S.QuestState.Running, {
        steps: [full(b, 'AdventureCompleted', { rule: rule(), idx: 0 })]
    })];
    same(optionTexts(render(b)), ['Choose a template...', 'Adventures', 'One', 'Two', 'Scenarios', 'Three',
        'nonsense (does not fit)']);
    options = [one, two, lost];
    same(optionTexts(render(b)), ['Choose a template...', 'One', 'Two', 'nonsense (does not fit)']);
});

t.test('two pickers in one draw read the templates once', function () {
    var b = boot({ on: [PANDA] });
    var queues = b.S.modules.adventures.queues;
    var reads = 0;
    queues.options = function () {
        reads++;
        return [
            { kind: queues.KIND.Template, label: 'Adventures',
                items: [{ kind: queues.KIND.Template, id: 'a', label: 'One', adventure: 'Tikki' }] },
            { kind: queues.KIND.Scenario, label: 'Scenarios',
                items: [{ kind: queues.KIND.Scenario, id: 'b', label: 'Two', adventure: 'Tikki' }] }
        ];
    };
    b.S.core.adventures.definition = function () { return {}; };
    b.S.core.adventures.isSpecial = function () { return false; };
    b.S.core.adventures.asksFor = function () { return true; };
    b.S.core.adventures.counts = function () { return true; };
    b.S.core.adventures.label = function (name) { return name; };
    b.S.core.buffs.mapCounts = function () { return null; };
    b.rows = [row(PANDA, b.S.QuestState.Running, { steps: [
        full(b, 'AdventureCompleted', { rule: rule(['Tikki']), idx: 0 }),
        full(b, 'AdventureCompleted', { rule: rule(['Tikki']), idx: 1 })
    ] })];
    var $el = render(b);
    var one = ['Choose a template...', 'Adventures', 'One - Tikki', 'Scenarios', 'Two - Tikki'];
    same(optionTexts($el), one.concat(one));
    assert.strictEqual(reads, 1);
});

t.test('nothing fits: the step says so and opens the templates', function () {
    var b = adventure({}, { rule: rule(['Tikki'], [], 9), blocked: 'User runs the map' });
    same(noteTexts(b.$el), ['Complete adventure adn Tikki, level 9 or higher User runs the map',
        'No template for adn Tikki, level 9 or higher Open adventure templates', RUN_NOTE]);
    assert.strictEqual(b.$el.find('select').length, 0);
    var opened = 0;
    b.S.modules.adventures.dialog.open = function () { opened++; };
    b.$el.find('button').trigger('click');
    assert.strictEqual(opened, 1);
    assert.strictEqual(noteTexts(adventure({}, { rule: rule([], ['Mini']) }).$el)[1],
        'No template for a mini mission Open adventure templates');
    assert.strictEqual(noteTexts(adventure({}, { rule: rule() }).$el)[1],
        'No template for any adventure Open adventure templates');
});

t.test('unreadable adventures are said, without the button', function () {
    var b = adventure({ unread: true }, { blocked: 'User runs the map' });
    same(noteTexts(b.$el).slice(1), ['The adventures cannot be read right now', RUN_NOTE]);
    assert.strictEqual(b.$el.find('button').length, 0);
});

t.test('a picker stands under a part step, and not without a rule, when closed, off or away', function () {
    var b = adventure({}, { part: 'Cub' });
    assert.ok(b.$el.find('.steward-note').eq(1).attr('style'));
    assert.strictEqual(noteTexts(adventure({}, { rule: null }).$el).length, 1);
    assert.strictEqual(noteTexts(adventure({}, { open: false }).$el).length, 0);
    b = adventure({});
    b.S.kernel.ui.bufferedSettings('quests').quests[PANDA] = false;
    assert.strictEqual(noteTexts(render(b)).length, 0);
    b.S.kernel.ui.bufferedSettings('quests').quests[PANDA] = true;
    b.home = false;
    assert.strictEqual(noteTexts(render(b)).length, 0);
});

t.test('every reason an adventure step needs the user is its badge', function () {
    var R = boot().api.runs.REASON;
    [R.UserRuns, R.NotCounted, R.Stopped, R.Stopped + ': no troops', R.Paused + ': not enough troops',
        R.Template + ': ' + R.Missing, R.Template + ': ' + R.NoFit, R.Template + ': ' + R.Unreadable,
        'Step status unreadable'].forEach(function (text) {
        var b = adventure({}, { blocked: text });
        assert.strictEqual(b.$el.find('.steward-note .steward-badge').text(), text);
        assert.ok(b.$el.text().indexOf('Blocked') < 0);
    });
});
