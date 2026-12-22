// Run using `node --test tests/*.test.js`
const test = require('node:test');
const assert = require('node:assert');
const { simulatorDefaults, simulateElection, getLead } = require('../src/assets/simulator.js');

const honest = { ...simulatorDefaults, skew: 0, bandwagon: 0, lead: 0 };
const getLast = result => result.days[result.days.length - 1];

function getMean(values) {
    return values.reduce((a, b) => a + b, 0) / values.length;
}

test('results always add up to 100%', () => {
    for (const settings of [{}, { skew: 10, skewedPollsters: 8, bandwagon: 5, lead: 20 }, { lead: -20, bandwagon: 5 }]) {
        for (let seed = 1; seed <= 20; seed++) {
            const { polls, days } = simulateElection({ ...simulatorDefaults, ...settings, seed });
            for (const shares of [...polls, ...days.map(day => day.actual), ...days.map(day => day.average)]) {
                assert.ok(Math.abs(shares.A + shares.B + shares.C - 100) < 1e-9);
                assert.ok(Math.min(shares.A, shares.B, shares.C) >= -1e-9);
            }
        }
    }
});

test('skewed polls do not change any votes without a bandwagon effect', () => {
    const { days } = simulateElection({ ...honest, lead: 4, skew: 8, skewedPollsters: 8 });
    days.forEach(day => assert.strictEqual(getLead(day.actual), 4));
});

test('honest polls show the actual support on average', () => {
    const errors = [];
    for (let seed = 1; seed <= 200; seed++) {
        const { days } = simulateElection({ ...honest, seed });
        errors.push(getMean(days.map(day => getLead(day.average) - getLead(day.actual))));
    }
    assert.ok(Math.abs(getMean(errors)) < 0.15, `Average error of ${getMean(errors)}`);
});

test('skewed polls move the average by the right amount', () => {
    const difference = settings => getMean(Array.from({ length: 100 }, (_, seed) => {
        const { days } = simulateElection({ ...honest, ...settings, seed });
        return getMean(days.map(day => getLead(day.average) - getLead(day.actual)));
    }));
    assert.ok(Math.abs(difference({ skew: 3, skewedPollsters: 8 }) - 6) < 0.2); // 3 points from B to A changes the lead by 6
    assert.ok(Math.abs(difference({ skew: 3, skewedPollsters: 4 }) - 3) < 0.4);
});

test('a bandwagon effect moves votes towards the skew', () => {
    for (let seed = 1; seed <= 50; seed++) {
        const settings = { ...honest, bandwagon: 1, seed };
        const without = getLead(getLast(simulateElection(settings)).actual);
        const withSkew = getLead(getLast(simulateElection({ ...settings, skew: 4, skewedPollsters: 4 })).actual);
        assert.ok(withSkew > without);
    }
});

test('skewed pollsters can become accurate before the election', () => {
    const { polls } = simulateElection({ ...simulatorDefaults, honestDays: 20 });
    assert.ok(polls.some(poll => poll.isSkewed));
    assert.ok(polls.filter(poll => poll.day >= 100).every(poll => !poll.isSkewed));
});

test('the same seed always has the same result', () => {
    assert.deepStrictEqual(simulateElection(simulatorDefaults), simulateElection(simulatorDefaults));
});
