// Simulates what would've happened if a pollster had published something else, using the actual polls.
// The simulation itself doesn't use anything from the page, so that it can be tested using `node --test tests/*.test.js`

if (typeof require !== "undefined") { // Only for the tests, the page already loads it
    Object.assign(globalThis, require("./stats.js"));
}

const whatIfOptions = {
    averageLength: 14,  // The average that voters see uses the polls from the last 14 days
    // Voters only follow the polls during the last 120 days, which is how long the made-up election lasts. The effect
    // feeds itself, so after a year or two a single pollster would end up deciding everything
    bandwagonDays: 120,
    influencePoints: 3  // Change used to compare how much each pollster affects the average
};

//region simulation
// Moves support between 2 parties, without going past what either of them has
function movePoints(poll, from, to, points) {
    if (!hasResult(poll[from]) || !hasResult(poll[to])) {
        return poll;
    }
    const moved = Math.min(Math.max(points, -poll[to]), poll[from]);
    return moved === 0 ? poll : { ...poll, [from]: poll[from] - moved, [to]: poll[to] + moved };
}

/**
 * Makes a poll look like the ones from the other firms, by removing the firm's house effects. <br>
 * They don't add up to exactly 0, so the rest goes to Others. Otherwise, the poll wouldn't have the same total anymore.
 *
 * @param houseEffects { party: points }, without the parties that don't have a house effect
 */
function removeHouseEffects(poll, houseEffects, othersKey = "Others") {
    const result = { ...poll };
    let removed = 0;
    for (const party in houseEffects) {
        if (hasResult(poll[party])) {
            result[party] = Math.max(poll[party] - houseEffects[party], 0);
            removed += poll[party] - result[party];
        }
    }
    if (hasResult(poll[othersKey]) && poll[othersKey] + removed >= 0) {
        result[othersKey] = poll[othersKey] + removed;
        return result;
    }
    const parties = Object.keys(houseEffects).filter(party => hasResult(poll[party]));
    const total = parties.reduce((sum, party) => sum + result[party], 0);
    parties.forEach(party => result[party] *= total === 0 ? 1 : (total + removed) / total);
    return result;
}

/**
 * Average that voters would've seen on a specific day. Only uses the polls that were already done. <br>
 * Every firm counts the same no matter how many polls they do, just like the rest of the website.
 *
 * @param polls Must be sorted by date
 * @returns {number|null} `null` if there weren't any polls
 */
function getShownAverage(polls, party, date, options = whatIfOptions) {
    const recent = [];
    const firmCounts = new Map();
    for (let i = polls.length - 1; i >= 0 && polls[i].date > date - options.averageLength * DAY; i--) {
        if (polls[i].date <= date && hasResult(polls[i][party])) {
            recent.push(polls[i]);
            firmCounts.set(polls[i].PollingFirm, (firmCounts.get(polls[i].PollingFirm) ?? 0) + 1);
        }
    }
    let sum = 0, sumW = 0;
    for (const poll of recent) {
        const w = getPollWeight(poll) / firmCounts.get(poll.PollingFirm);
        sum += w * poll[party];
        sumW += w;
    }
    return sumW === 0 ? null : sum / sumW;
}

/**
 * Changes some polls, then follows what it does to the average and to voters. <br>
 * We don't know what voters actually thought, so nothing gets estimated. The actual polls stay the way they are, and
 * only the difference is added to them. Without any changes, the result is always exactly the actual polls.
 *
 * @param polls Every poll from a single election, sorted by date
 * @param settings.start First day, polls before it can still be part of the average but they never change
 * @param settings.end Last day
 * @param settings.parties The 2 parties competing for the lead
 * @param settings.bandwagon Points that move towards the leading party each month, for every 10 points of lead
 * @param changePoll Gets a poll from within those days & the actual one, and returns the changed poll. Must not
 *                   modify them
 * @returns {{polls: Map, days: {date: number, real: number|null, changed: number|null, moved: number}[]}}
 *          `polls` is Actual poll -> Changed poll, `real` & `changed` are the lead of the first party in the average,
 *          and `moved` is how many points went from the second party to the first one
 */
function simulateChanges(polls, settings, changePoll, options = whatIfOptions) {
    const [first, second] = settings.parties;
    const changedPolls = [...polls];
    const days = [];
    // Polls are always at midnight, but zooming can start & end at any time
    const start = Math.ceil(settings.start / DAY) * DAY;
    const bandwagonStart = settings.end - options.bandwagonDays * DAY;
    let next = polls.findIndex(poll => poll.date >= start);
    let moved = 0;
    const getLead = (polls, date) => {
        const support = settings.parties.map(party => getShownAverage(polls, party, date, options));
        return support.includes(null) ? null : support[0] - support[1];
    };
    for (let date = start; date <= settings.end; date += DAY) {
        for (; next !== -1 && polls[next]?.date <= date; next++) {
            // The people who answered would've already seen the earlier polls
            changedPolls[next] = changePoll(movePoints(polls[next], second, first, moved), polls[next]);
        }
        // Polls from after this day haven't been changed yet, although they aren't part of the average either
        const real = getLead(polls, date), changed = getLead(changedPolls, date);
        days.push({ date, real, changed, moved });
        if (real !== null && date >= bandwagonStart) {
            moved += settings.bandwagon * (changed - real) / 10 / 30;
        }
    }
    for (; next !== -1 && next < polls.length; next++) { // After the last day, voters don't suddenly change their mind
        changedPolls[next] = movePoints(polls[next], second, first, moved);
    }
    return { polls: new Map(polls.map((poll, i) => [poll, changedPolls[i]])), days };
}

/**
 * Gives every firm the same change, to see which one affects the average the most. Voters don't follow the polls here.
 *
 * @returns {{firm: string, count: number, value: number}[]} `value` is how much the lead changes on an average day
 */
function getInfluence(polls, settings, options = whatIfOptions) {
    const [first, second] = settings.parties;
    const counts = new Map();
    polls.filter(poll => poll.date >= settings.start && poll.date <= settings.end && hasResult(poll[first]) && hasResult(poll[second]))
        .forEach(poll => counts.set(poll.PollingFirm, (counts.get(poll.PollingFirm) ?? 0) + 1));
    return [...counts].map(([firm, count]) => {
        const { days } = simulateChanges(polls, { ...settings, bandwagon: 0 }, poll =>
            poll.PollingFirm === firm ? movePoints(poll, second, first, options.influencePoints) : poll, options);
        return { firm, count, value: getMean(days.filter(day => day.real !== null).map(day => day.changed - day.real)) };
    }).sort((a, b) => b.value - a.value || a.firm.localeCompare(b.firm));
}
//endregion

if (typeof module !== "undefined") { // Only for the tests
    module.exports = { whatIfOptions, movePoints, removeHouseEffects, getShownAverage, simulateChanges, getInfluence };
}
