// Statistics used to compare polling firms. Everything here is explained on the methodology page, keep it up to date!
// This file doesn't use anything from the page, so that it can be tested using `node --test tests/*.test.js`

const DAY = 24 * 60 * 60 * 1000;

const statsOptions = {
    bandwidth: 21 * DAY,    // How far a poll can be from another one to be compared with it
    minNearbyPolls: 5,      // Polls from other firms needed to estimate the trend
    minNearbyFirms: 2,
    minPolls: 3,            // Polls needed to calculate the house effect of a firm
    minSpreadPolls: 8,      // Polls needed to calculate the spread of a firm
    blockLength: 28 * DAY,  // Rolling polls share respondents for up to 4 weeks
    minBlocks: 3,
    defaultSampleSize: 1500,
    defaultMarginOfError: 2.5
};

// 97.5th percentile of Student's t-distribution, by degrees of freedom
const tValues = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086
];

function getTValue(degreesOfFreedom) {
    return tValues[degreesOfFreedom - 1] ?? 1.96 + 2.5 / degreesOfFreedom;
}

function hasResult(value) {
    return value != null && !isNaN(value);
}

function getMean(values) {
    return values.reduce((a, b) => a + b, 0) / values.length;
}

function getMedian(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Same weights as the trendlines on the homepage: larger samples count more, larger margins of error count less
function getPollWeight(poll, options = statsOptions) {
    const sampleSize = poll.SampleSize > 0 ? poll.SampleSize : options.defaultSampleSize;
    const marginOfError = poll.MarginOfError ?? options.defaultMarginOfError;
    return Math.log(sampleSize + 1) / (1 + marginOfError);
}

/**
 * Estimates the support of a party on a specific date, using a weighted local linear regression. <br>
 * Polls closer to the date count more. Every firm counts the same no matter how many polls they do, otherwise the
 * firms that release a new poll every day would decide what the trend is.
 *
 * @param polls Must be sorted by date
 * @param ignoredFirm Firm that shouldn't be part of the trend
 * @returns {number|null} `null` if there aren't enough polls near that date
 */
function estimateTrend(polls, party, date, ignoredFirm = null, options = statsOptions) {
    const nearby = [];
    const firmCounts = new Map();
    // Binary search for the first poll that's close enough
    let low = 0, high = polls.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (polls[middle].date <= date - options.bandwidth) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    for (let i = low; i < polls.length && polls[i].date < date + options.bandwidth; i++) {
        const poll = polls[i];
        if (poll.PollingFirm !== ignoredFirm && hasResult(poll[party])) {
            nearby.push(poll);
            firmCounts.set(poll.PollingFirm, (firmCounts.get(poll.PollingFirm) ?? 0) + 1);
        }
    }
    if (nearby.length < options.minNearbyPolls || firmCounts.size < options.minNearbyFirms) {
        return null;
    }

    let sumW = 0, sumX = 0, sumY = 0, sumXX = 0, sumXY = 0;
    for (const poll of nearby) {
        const x = (poll.date - date) / options.bandwidth;
        const closeness = Math.pow(1 - Math.pow(Math.abs(x), 3), 3);
        const w = closeness * getPollWeight(poll, options) / firmCounts.get(poll.PollingFirm);
        sumW += w;
        sumX += w * x;
        sumY += w * poll[party];
        sumXX += w * x * x;
        sumXY += w * x * poll[party];
    }
    const denominator = sumW * sumXX - sumX * sumX;
    // Without polls on both sides, a line could end up anywhere. So the average is used instead
    const hasBothSides = nearby[0].date <= date && nearby[nearby.length - 1].date >= date;
    if (!hasBothSides || denominator < 1e-3 * sumW * sumW) {
        return sumY / sumW;
    }
    return (sumXX * sumY - sumX * sumXY) / denominator; // Value of the line at x = 0
}

/**
 * Compares every poll with what the other firms were showing at that time.
 *
 * @param polls Every poll from a single election, since the parties & firms change between elections
 * @returns {Map} Poll -> { party: difference in percentage points }
 */
function getDifferences(polls, parties, options = statsOptions) {
    const sorted = [...polls].sort((a, b) => a.date - b.date);
    const trends = new Map(); // A firm can have multiple polls on the same date
    const differences = new Map();
    for (const poll of sorted) {
        const result = {};
        for (const party of parties) {
            if (!hasResult(poll[party])) {
                continue;
            }
            const key = `${poll.PollingFirm}|${party}|${poll.date}`;
            if (!trends.has(key)) {
                trends.set(key, estimateTrend(sorted, party, poll.date, poll.PollingFirm, options));
            }
            if (trends.get(key) !== null) {
                result[party] = poll[party] - trends.get(key);
            }
        }
        differences.set(poll, result);
    }
    return differences;
}

/**
 * Calculates the average difference between a firm and all the other firms.
 *
 * Polls from the same firm that are close to each other aren't independent. Rolling polls even share most of their
 * respondents. So the margin is based on how much the average changes between 4 week blocks, instead of each poll.
 * Blocks next to each other are also compared, since a rolling poll can be part of both.
 *
 * @param polls Polls from a single firm
 * @returns {{count: number, value: number|null, margin: number|null}} `margin` is for a 95% confidence interval
 */
function getHouseEffect(polls, party, differences, options = statsOptions) {
    const values = polls
        .map(poll => ({ date: poll.date, value: differences.get(poll)?.[party] }))
        .filter(d => hasResult(d.value));
    if (values.length < options.minPolls) {
        return { count: values.length, value: null, margin: null };
    }
    const mean = getMean(values.map(d => d.value));
    const start = Math.min(...values.map(d => d.date));
    const blocks = new Map();
    for (const { date, value } of values) {
        const block = Math.floor((date - start) / options.blockLength);
        blocks.set(block, (blocks.get(block) ?? 0) + value - mean);
    }
    let margin = null;
    if (blocks.size >= options.minBlocks) {
        let sumOfSquares = 0, sumOfNeighbours = 0;
        blocks.forEach((value, block) => {
            sumOfSquares += value * value;
            sumOfNeighbours += 2 * value * (blocks.get(block + 1) ?? 0);
        });
        const variance = sumOfSquares + Math.max(sumOfNeighbours, 0); // Should never make us more confident
        const error = Math.sqrt(variance * blocks.size / (blocks.size - 1)) / values.length;
        margin = getTValue(blocks.size - 1) * error;
    }
    return { count: values.length, value: mean, margin: margin };
}

// Counts the values that are more than 2 standard deviations away from the average
function countOutliers(values) {
    const mean = getMean(values);
    const deviation = Math.sqrt(getMean(values.map(value => Math.pow(value - mean, 2))));
    return values.filter(value => Math.abs(value - mean) > 2 * deviation).length;
}

// Whether the difference is large enough that it probably isn't random
function isSignificant(houseEffect) {
    return houseEffect.margin !== null && Math.abs(houseEffect.value) > houseEffect.margin;
}

/**
 * Compares how much the results of a firm vary, with how much they should vary by only asking a sample of people. <br>
 * 1 is exactly what's expected. Most firms should be higher, since sampling isn't the only source of error.
 *
 * @returns {{count: number, ratio: number|null}}
 */
function getSpread(polls, parties, differences, options = statsOptions) {
    let sum = 0, results = 0;
    const usedPolls = new Set();
    for (const party of parties) {
        const values = polls.filter(poll => hasResult(differences.get(poll)?.[party]) && poll.SampleSize > 0);
        if (values.length < options.minSpreadPolls) {
            continue;
        }
        const mean = getMean(values.map(poll => differences.get(poll)[party]));
        for (const poll of values) {
            // The support without the firm's difference, otherwise it would change how much variation is expected
            const support = Math.min(Math.max(poll[party] - differences.get(poll)[party], 1), 99) / 100;
            const expectedVariance = support * (1 - support) / poll.SampleSize * 10000;
            sum += Math.pow(differences.get(poll)[party] - mean, 2) / expectedVariance * values.length / (values.length - 1);
            results++;
            usedPolls.add(poll);
        }
    }
    return { count: usedPolls.size, ratio: results === 0 ? null : Math.sqrt(sum / results) };
}

/**
 * Smooths the differences of a firm, to see if its house effect changes over time.
 *
 * @returns {{x: number, y: number}[]} One point for each poll
 */
function getDrift(polls, party, differences, bandwidth = 60 * DAY) {
    const values = polls
        .map(poll => ({ x: poll.date, y: differences.get(poll)?.[party] }))
        .filter(d => hasResult(d.y))
        .sort((a, b) => a.x - b.x);
    return values.map(({ x }) => {
        let sum = 0, sumW = 0;
        for (const d of values) {
            const distance = Math.abs(d.x - x) / bandwidth;
            if (distance < 1) {
                const w = Math.pow(1 - Math.pow(distance, 3), 3);
                sum += w * d.y;
                sumW += w;
            }
        }
        return { x: x, y: sum / sumW };
    });
}

if (typeof module !== "undefined") { // Only for the tests
    module.exports = {
        DAY, statsOptions, hasResult, getMean, getMedian, getPollWeight, estimateTrend, getDifferences, getHouseEffect,
        isSignificant, countOutliers, getSpread, getDrift
    };
}
