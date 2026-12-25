// Run using `node --test tests/*.test.js`
const test = require('node:test');
const assert = require('node:assert');
const { DAY, getDifferences, getHouseEffect } = require('../src/assets/stats.js');
const {
    whatIfOptions, movePoints, removeHouseEffects, getShownAverage, simulateChanges, getInfluence, serializeChanges, parseChanges
} = require('../src/assets/whatIf.js');

const start = Date.UTC(2024, 0, 1);
const parties = ["A", "B"];

// 5 firms that take turns, with results that slowly change
function createPolls(days, getPoll = () => ({})) {
    return Array.from({ length: days }, (_, day) => {
        const A = 40 + 3 * Math.sin(day / 20) + day % 3;
        const B = 38 - day % 4;
        return { PollingFirm: `Firm ${day % 5}`, date: start + day * DAY, SampleSize: 1000, A, B, C: 15, Others: 85 - A - B, ...getPoll(day) };
    });
}

function getSettings(days, settings = {}) {
    return { start, end: start + (days - 1) * DAY, parties, bandwagon: 1, ...settings };
}

const change = (points, firm = null) => poll =>
    firm === null || poll.PollingFirm === firm ? movePoints(poll, "B", "A", points) : poll;
const getTotal = poll => poll.A + poll.B + poll.C + (poll.Others ?? 0);
const getLargest = ({ days }) => Math.max(...days.map(day => Math.abs(day.changed - day.real)));
const getLast = ({ days }) => days[days.length - 1];

test('without any changes, everything stays exactly the same', () => {
    const polls = createPolls(200);
    const result = simulateChanges(polls, getSettings(200, { bandwagon: 2 }), poll => poll);
    result.polls.forEach((changed, poll) => assert.strictEqual(changed, poll));
    result.days.forEach(day => {
        assert.strictEqual(day.changed, day.real);
        assert.strictEqual(day.moved, 0);
    });
    assert.strictEqual(result.days.length, 200);
});

test('without a bandwagon effect, only the changed polls are different', () => {
    const result = simulateChanges(createPolls(200), getSettings(200, { bandwagon: 0 }), change(3, "Firm 1"));
    result.polls.forEach((changed, poll) => {
        assert.ok(Math.abs(changed.A - poll.A - (poll.PollingFirm === "Firm 1" ? 3 : 0)) < 1e-9);
    });
    assert.ok(result.days.every(day => day.moved === 0));
});

test('changing every poll moves the lead by twice as much', () => {
    const { days } = simulateChanges(createPolls(100), getSettings(100, { bandwagon: 0 }), change(3));
    days.forEach(day => assert.ok(Math.abs(day.changed - day.real - 6) < 1e-9));
});

test('a firm does not count more for having more polls', () => {
    const polls = createPolls(60, day => ({ PollingFirm: day % 7 === 0 ? "Rare" : "Often" }));
    const settings = getSettings(60, { bandwagon: 0 });
    const last = firm => getLast(simulateChanges(polls, settings, change(3, firm)));
    assert.ok(Math.abs(last("Rare").changed - last("Rare").real - 3) < 1e-9);
    assert.ok(Math.abs(last("Often").changed - last("Often").real - 3) < 1e-9);
});

test('the average only uses polls that voters could have seen', () => {
    const polls = createPolls(60);
    const date = start + 30 * DAY;
    const average = getShownAverage(polls, "A", date);
    const seen = polls.filter(poll => poll.date <= date && poll.date > date - whatIfOptions.averageLength * DAY);
    assert.strictEqual(getShownAverage(seen, "A", date), average);
    assert.strictEqual(getShownAverage(polls, "A", start - DAY), null);
});

test('voters and later polls from everyone follow the changed polls', () => {
    const result = simulateChanges(createPolls(100), getSettings(100), change(3, "Firm 1"));
    assert.ok(getLast(result).moved > 0);
    const opposite = simulateChanges(createPolls(100), getSettings(100), change(-3, "Firm 1"));
    assert.ok(getLast(opposite).moved < 0);
    const others = [...result.polls].filter(([poll]) => poll.PollingFirm !== "Firm 1");
    assert.ok(others[others.length - 1][1].A > others[others.length - 1][0].A);
});

test('the effect stays reasonable no matter how long the range is', () => {
    const getMoved = days => getLast(simulateChanges(createPolls(days), getSettings(days, { bandwagon: 2 }), change(3, "Firm 1"))).moved;
    assert.ok(getMoved(1500) < 4, `Moved ${getMoved(1500)} points`);
    assert.ok(Math.abs(getMoved(1500) - getMoved(300)) < 0.5);
});

test('results keep their total and never go below 0', () => {
    const polls = createPolls(150);
    const houseEffects = { A: 6, B: -4, C: 20 };
    for (const changePoll of [change(100), change(-100), change(8, "Firm 2"), poll => removeHouseEffects(poll, houseEffects)]) {
        simulateChanges(polls, getSettings(150, { bandwagon: 2 }), changePoll).polls.forEach((changed, poll) => {
            assert.ok(Math.abs(getTotal(changed) - getTotal(poll)) < 1e-9);
            assert.ok(Math.min(changed.A, changed.B, changed.C, changed.Others) >= -1e-9);
        });
    }
});

test('missing results stay missing', () => {
    const polls = createPolls(60, day => day % 5 === 1 ? { B: null, Others: undefined } : {});
    const result = simulateChanges(polls, getSettings(60), change(3));
    result.polls.forEach((changed, poll) => assert.strictEqual(changed.B === null, poll.B === null));
    result.days.forEach(day => assert.ok(Number.isFinite(day.changed) && Number.isFinite(day.moved)));
    const { B } = removeHouseEffects(polls[1], { A: 2, B: 1 });
    assert.strictEqual(B, null);
    assert.strictEqual(removeHouseEffects(polls[0], {}), polls[0]);
});

test('days without polls do not have an average', () => {
    const polls = [...createPolls(10), ...createPolls(10).map(poll => ({ ...poll, date: poll.date + 60 * DAY }))];
    const { days } = simulateChanges(polls, getSettings(70), change(3));
    assert.strictEqual(days[40].real, null);
    assert.strictEqual(days[40].changed, null);
    assert.ok(getLast({ days }).real !== null);
});

test('only changes the polls within the range, even if it does not start at midnight', () => {
    const polls = createPolls(100);
    const settings = getSettings(100, { start: start + 20.4 * DAY, end: start + 60.2 * DAY, bandwagon: 0 });
    const { polls: changed, days } = simulateChanges(polls, settings, change(3));
    polls.forEach((poll, day) => assert.strictEqual(changed.get(poll) !== poll, day >= 21 && day <= 60));
    assert.strictEqual(days[0].date, start + 21 * DAY);
    assert.strictEqual(getLast({ days }).date, start + 60 * DAY);
});

test('removing the house effects makes a firm look like the others', () => {
    const polls = createPolls(200, day => day % 5 === 1 ? { A: 48, B: 30, Others: 7 } : {});
    const getEffects = polls => {
        const differences = getDifferences(polls, ["A", "B", "C"]);
        return Object.fromEntries(["A", "B", "C"].map(party =>
            [party, getHouseEffect(polls.filter(poll => poll.PollingFirm === "Firm 1"), party, differences).value]));
    };
    const houseEffects = getEffects(polls);
    assert.ok(houseEffects.A > 3);
    const result = simulateChanges(polls, getSettings(200, { bandwagon: 0 }), poll =>
        poll.PollingFirm === "Firm 1" ? removeHouseEffects(poll, houseEffects) : poll);
    Object.values(getEffects([...result.polls.values()])).forEach(value => assert.ok(Math.abs(value) < 1e-9));
});

test('the influence of every firm adds up to the whole change', () => {
    const influence = getInfluence(createPolls(100), getSettings(100));
    assert.strictEqual(influence.length, 5);
    const total = influence.reduce((sum, firm) => sum + firm.value, 0);
    assert.ok(Math.abs(total - 2 * whatIfOptions.influencePoints) < 1e-9);
});

test('changes stay the same when shared in a link', () => {
    const changes = [
        { firm: "Research Co.", from: "B", to: "A", points: 2.5 },
        { firm: "Research Co.", poll: "2024-02-03.2", from: "A", to: "B", points: 0 },
        { firm: "A, B: C & D=é", isMatched: true }
    ];
    const text = serializeChanges(changes);
    assert.match(text, /^[^&=?# ]+$/);
    assert.deepStrictEqual(parseChanges(text, parties), changes);
    assert.deepStrictEqual(parseChanges("", parties), []);
});

test('ignores links that are not valid', () => {
    for (const text of ["Leger", "Leger::B:A", "Leger::B:A:11", "Leger::B:A:-1", "Leger::B:A:", "Leger::B:A:x", "Leger::B:B:1",
        "Leger::date:A:1", "Leger:yesterday:B:A:1", ":match", "::B:A:1", "%E0%A4%A:match", ",,,"]) {
        assert.deepStrictEqual(parseChanges(text, parties), [], text);
    }
    assert.strictEqual(parseChanges("Leger::B:A:1,Leger::B:A:2,Leger:2024-01-01:B:A:2", parties).length, 2); // Only one for each
});
