// Run using `node --test tests/*.test.js`
const test = require('node:test');
const assert = require('node:assert');
const {
    DAY, statsOptions, estimateTrend, getDifferences, getHouseEffect, isSignificant, countOutliers, getSpread, getDrift
} = require('../src/assets/stats.js');

const start = Date.UTC(2024, 0, 1);

// Always returns the same numbers, so that the tests don't randomly fail
function createRandom(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function createNormal(seed) {
    const random = createRandom(seed);
    return () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

/**
 * @param firms { name: { shift, every, from, to, noise } }, in days
 * @param support Function that returns the actual support on a day
 */
function createPolls(firms, support, { days = 400, sampleSize = 1000, seed = 1 } = {}) {
    const normal = createNormal(seed);
    const polls = [];
    for (const [name, { shift = 0, every = 7, from = 0, to = days, noise = 1 }] of Object.entries(firms)) {
        for (let day = from; day < to; day += every) {
            const actual = support(day);
            const error = Math.sqrt(actual * (100 - actual) / sampleSize) * noise;
            polls.push({
                PollingFirm: name, date: start + day * DAY, SampleSize: sampleSize, MarginOfError: 3.1,
                LPC: actual + shift + normal() * error
            });
        }
    }
    return polls;
}

function getFirmHouseEffect(polls, firm) {
    const differences = getDifferences(polls, ['LPC']);
    return getHouseEffect(polls.filter(poll => poll.PollingFirm === firm), 'LPC', differences);
}

const honestFirms = { A: {}, B: { every: 9 }, C: { every: 11 }, D: { every: 5 } };

test('finds the shift of a firm', () => {
    const polls = createPolls({ ...honestFirms, Skewed: { shift: 3 } }, () => 35);
    const result = getFirmHouseEffect(polls, 'Skewed');
    assert.ok(Math.abs(result.value - 3) < 0.6, `Expected about 3, got ${result.value}`);
    assert.ok(isSignificant(result));
});

test('finds the shift of a firm that does most of the polls', () => {
    const polls = createPolls({ ...honestFirms, Skewed: { shift: 3, every: 1 } }, () => 35);
    const result = getFirmHouseEffect(polls, 'Skewed');
    assert.ok(Math.abs(result.value - 3) < 0.6, `Expected about 3, got ${result.value}`);
});

test('has no house effect without a shift', () => {
    const polls = createPolls(honestFirms, () => 35);
    for (const firm of Object.keys(honestFirms)) {
        const result = getFirmHouseEffect(polls, firm);
        assert.ok(Math.abs(result.value) < 0.7, `Expected about 0 for ${firm}, got ${result.value}`);
    }
});

test('has no house effect when a firm only polled while support was different', () => {
    // Support goes from 25% to 45%, although the firm stopped early on. Its average is far below everyone else's
    const polls = createPolls({ ...honestFirms, Early: { to: 100 } }, day => 25 + day / 20);
    const result = getFirmHouseEffect(polls, 'Early');
    assert.ok(Math.abs(result.value) < 0.8, `Expected about 0, got ${result.value}`);
});

test('is only rarely significant for honest firms', () => {
    let significant = 0, total = 0;
    for (let seed = 1; seed <= 100; seed++) {
        const polls = createPolls(honestFirms, day => 35 + 4 * Math.sin(day / 60), { seed });
        for (const firm of Object.keys(honestFirms)) {
            significant += isSignificant(getFirmHouseEffect(polls, firm)) ? 1 : 0;
            total++;
        }
    }
    assert.ok(significant / total < 0.08, `${significant} of ${total} were significant`);
});

test('is only rarely significant for honest firms with rolling polls', () => {
    let significant = 0;
    for (let seed = 1; seed <= 200; seed++) {
        const normal = createNormal(seed + 1000);
        const weeks = Array.from({ length: 80 }, normal);
        const polls = createPolls(honestFirms, day => 35 + 4 * Math.sin(day / 60), { seed });
        for (let week = 4; week < 57; week++) { // Every poll contains the respondents from the last 4 weeks
            const error = (weeks[week] + weeks[week - 1] + weeks[week - 2] + weeks[week - 3]) / 2;
            polls.push({
                PollingFirm: 'Rolling', date: start + week * 7 * DAY, SampleSize: 1000, MarginOfError: 3.1,
                LPC: 35 + 4 * Math.sin(week * 7 / 60) + error * 1.5
            });
        }
        significant += isSignificant(getFirmHouseEffect(polls, 'Rolling')) ? 1 : 0;
    }
    assert.ok(significant / 200 < 0.12, `${significant} of 200 were significant`);
});

test('ignores the polls of the firm itself', () => {
    const polls = createPolls(honestFirms, () => 35).sort((a, b) => a.date - b.date);
    const expected = estimateTrend(polls, 'LPC', start + 200 * DAY, 'A');
    polls.filter(poll => poll.PollingFirm === 'A').forEach(poll => poll.LPC = 90);
    assert.strictEqual(estimateTrend(polls, 'LPC', start + 200 * DAY, 'A'), expected);
});

test('needs enough polls from multiple firms', () => {
    const options = { ...statsOptions };
    const single = createPolls({ A: { every: 1 }, B: { every: 1000 } }, () => 35);
    assert.strictEqual(estimateTrend(single, 'LPC', start + 200 * DAY, 'B', options), null);
    assert.strictEqual(getFirmHouseEffect(single, 'A').value, null);

    const few = createPolls({ ...honestFirms, New: { to: 14 } }, () => 35);
    assert.deepStrictEqual(getFirmHouseEffect(few, 'New'), { count: 2, value: null, margin: null });
});

test('missing results are not counted as 0%', () => {
    const polls = createPolls({ ...honestFirms, Partial: {} }, () => 35);
    polls.filter(poll => poll.PollingFirm === 'Partial').forEach((poll, i) => {
        if (i % 2 === 0) {
            poll.LPC = null;
        }
    });
    const result = getFirmHouseEffect(polls, 'Partial');
    assert.strictEqual(result.count, 29);
    assert.ok(Math.abs(result.value) < 1);
});

test('counts outliers', () => {
    assert.strictEqual(countOutliers([0, 1, -1, 0, 1, -1, 0, 1, -1, 8]), 1);
    assert.strictEqual(countOutliers([2, 2, 2]), 0);
});

test('spread is about 1 when the only error is from sampling', () => {
    const firms = { ...honestFirms, Herding: { noise: 0.3 }, Wild: { noise: 2 } };
    const polls = createPolls(firms, () => 35, { days: 1500 });
    const differences = getDifferences(polls, ['LPC']);
    const spread = firm => getSpread(polls.filter(poll => poll.PollingFirm === firm), ['LPC'], differences).ratio;
    assert.ok(spread('A') > 0.85 && spread('A') < 1.35, `A: ${spread('A')}`);
    assert.ok(spread('Herding') < 0.7, `Herding: ${spread('Herding')}`);
    assert.ok(spread('Wild') > 1.7, `Wild: ${spread('Wild')}`);
});

test('a constant shift does not change the spread', () => {
    const honest = createPolls(honestFirms, () => 35);
    const shifted = honest.map(poll => poll.PollingFirm === 'A' ? { ...poll, LPC: poll.LPC + 5 } : poll);
    const spread = polls => getSpread(
        polls.filter(poll => poll.PollingFirm === 'A'), ['LPC'], getDifferences(polls, ['LPC'])
    ).ratio;
    assert.ok(Math.abs(spread(honest) - spread(shifted)) < 1e-9);
});

test('drift follows a house effect that changes', () => {
    const polls = createPolls({ ...honestFirms, Drifting: { every: 4 } }, () => 35, { days: 600 });
    polls.filter(poll => poll.PollingFirm === 'Drifting' && poll.date > start + 300 * DAY)
        .forEach(poll => poll.LPC += 4);
    const drift = getDrift(polls.filter(poll => poll.PollingFirm === 'Drifting'), 'LPC', getDifferences(polls, ['LPC']));
    assert.ok(Math.abs(drift[10].y) < 1.2, `Start: ${drift[10].y}`);
    assert.ok(Math.abs(drift[drift.length - 10].y - 4) < 1.2, `End: ${drift[drift.length - 10].y}`);
});
