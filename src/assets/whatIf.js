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
    const parties = Object.keys(houseEffects).filter(party => hasResult(poll[party]));
    if (parties.length === 0) {
        return poll;
    }
    const result = { ...poll };
    let removed = 0;
    for (const party of parties) {
        result[party] = Math.max(poll[party] - houseEffects[party], 0);
        removed += poll[party] - result[party];
    }
    if (hasResult(poll[othersKey]) && poll[othersKey] + removed >= 0) {
        result[othersKey] = poll[othersKey] + removed;
        return result;
    }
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

//region links
/**
 * Converts the changes to a url parameter, so that they can be shared. Doesn't need to be encoded. <br>
 * E.x. `Leger::CPC:LPC:3,Leger:2025-04-14:CPC:LPC:6,Research%20Co.:match`
 */
function serializeChanges(changes) {
    return changes.map(({ firm, poll, isMatched, from, to, points }) =>
        (isMatched ? [firm, "match"] : [firm, poll ?? "", from, to, points]).map(encodeURIComponent).join(":")).join(",");
}

/**
 * Reads the changes from a url parameter. Anyone can write a link, so anything that isn't valid gets ignored.
 *
 * @param parties Every party that's allowed, otherwise a link could change something else in the polls
 */
function parseChanges(text, parties, maxPoints = 10) {
    const changes = [];
    for (const part of text.split(",")) {
        let values;
        try {
            values = part.split(":").map(decodeURIComponent);
        } catch {
            continue; // Isn't encoded properly
        }
        const [firm, poll, from, to, pointsText] = values;
        const points = Number(pointsText);
        const change = values.length === 2 && poll === "match" ? { firm, isMatched: true } :
            { firm, ...(poll ? { poll } : {}), from, to, points };
        const isValid = change.isMatched || (values.length === 5 && /^(\d{4}-\d{2}-\d{2}(\.\d+)?)?$/.test(poll) &&
            parties.includes(from) && parties.includes(to) && from !== to && pointsText !== "" && points >= 0 && points <= maxPoints);
        if (firm && isValid && !changes.some(other => other.firm === firm && other.poll === change.poll)) {
            changes.push(change);
        }
    }
    return changes;
}
//endregion

//region page
const whatIfDefaults = { bandwagon: 1 };

// { firm, poll, from, to, points }, or { firm, isMatched: true } when its house effects are removed.
// `poll` is the key of a single poll, otherwise it's for all of them. A single poll ignores the change of its firm
let whatIfChanges = [];
let selectedPoll = null; // { firm, key }, or `null` for every poll of the selected firm
let whatIfBandwagon = whatIfDefaults.bandwagon;
let whatIfDirection = {}; // Parties that the slider moves points between
let shownResult = null; // What the graph shows, either "lead" or a party. Follows the changes when it isn't set
let detectionParty = null; // Party of the house effects, the one that gets the points when it isn't set
let linkTimeout = null;
let whatIfData = null;  // Everything that only depends on the dates

// Charts that have a date axis, so that they follow the date range
function getPageTimeCharts() {
    return "whatIfChart" in charts ? [charts["whatIfChart"]] : [];
}

function formatPoints(value) {
    return fillText(whatIfText.points, { count: formatNumber(Math.abs(value)) });
}

function formatShortDate(date) {
    return new Date(date).toLocaleDateString(lang_site_locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
}

// Gets the party that's ahead, or `null` for leads that would be shown as 0.0
function getLeader(lead) {
    return lead === null || Math.abs(lead) < 0.05 ? null : whatIfData.leadingParties[lead > 0 ? 0 : 1];
}

function describeLead(lead) {
    const party = getLeader(lead);
    return lead === null ? "—" : party === null ? whatIfText.tie : fillText(whatIfText.leads, { party, points: formatPoints(lead) });
}

//region data
/**
 * Gets the polls from the last election that's part of the dates. <br>
 * The parties & firms change between elections, and a new average shouldn't start with polls from the previous one.
 */
function loadWhatIfData() {
    const elections = Object.keys(apiAccess).map(yearName => ({
        yearName, polls: Object.values(apiAccess[yearName]).flatMap(getPolls).sort((a, b) => a.date - b.date)
    })).filter(({ polls }) => polls.some(poll => poll.date >= dateRange.min() && poll.date <= dateRange.max()))
        .sort((a, b) => a.polls[0].date - b.polls[0].date);
    if (elections.length === 0) {
        return null;
    }
    const { yearName, polls } = elections[elections.length - 1];
    const start = Math.max(dateRange.min(), polls[0].date);
    const end = Math.min(dateRange.max(), polls[polls.length - 1].date);
    const key = [yearName, polls.length, start, end, elections.length].join();
    if (whatIfData?.key === key) { // Only the pollster or theme changed
        return whatIfData;
    }
    const shownPolls = polls.filter(poll => poll.date >= start && poll.date <= end);
    const parties = getParties(shownPolls).filter(party => party !== othersKey);
    if (parties.length < 2) {
        return null;
    }
    const counts = new Map();
    shownPolls.forEach(poll => counts.set(poll.PollingFirm, (counts.get(poll.PollingFirm) ?? 0) + 1));
    const firms = [...counts].map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const differences = getPollDifferences();
    firms.forEach(firm => {
        firm.polls = shownPolls.filter(poll => poll.PollingFirm === firm.name);
        firm.parties = getParties(firm.polls).filter(party => party !== othersKey);
        firm.houseEffects = Object.fromEntries(parties.map(party => [party, getHouseEffect(firm.polls, party, differences)]));
        firm.pollKeys = getPollKeys(firm.polls);
        firm.canMatch = parties.some(party => firm.houseEffects[party].value !== null);
    });
    const leadingParties = getLeadingParties(shownPolls, parties);
    return {
        key, polls, shownPolls, parties, firms, start, end, leadingParties,
        influence: getInfluence(polls, { start, end, parties: leadingParties }),
        hasOtherElections: elections.length > 1
    };
}

function getSelectedFirm() {
    return whatIfData.firms.find(firm => firm.name === document.getElementById("firmSelector").value);
}

// Identifies the polls of a firm by their date, since a url can't contain the poll itself. They can have more than one per day
function getPollKeys(polls) {
    const counts = {};
    return new Map(polls.map(poll => {
        const date = formatDate(new Date(poll.date));
        counts[date] = (counts[date] ?? 0) + 1;
        return [counts[date] === 1 ? date : `${date}.${counts[date]}`, poll];
    }));
}

function getSelectedPollKey(firm) {
    return selectedPoll?.firm === firm.name && firm.pollKeys.has(selectedPoll.key) ? selectedPoll.key : null;
}

function findChange(firm, poll = null) {
    return whatIfChanges.find(change => change.firm === firm && (change.poll ?? null) === poll);
}

// Gets what should be done to each poll
function getPollChanges() {
    return new Map(whatIfData.firms.flatMap(firm => [...firm.pollKeys].map(([key, poll]) =>
        [poll, findChange(firm.name, key) ?? findChange(firm.name)])));
}

function applyChange(poll, change) {
    if (!change) {
        return poll;
    }
    if (!change.isMatched) {
        return movePoints(poll, change.from, change.to, change.points);
    }
    const { houseEffects } = whatIfData.firms.find(firm => firm.name === change.firm);
    return removeHouseEffects(poll, Object.fromEntries(
        Object.entries(houseEffects).filter(([, { value }]) => value !== null).map(([party, { value }]) => [party, value])
    ), othersKey);
}

function getSimulation() {
    const { polls, start, end, leadingParties } = whatIfData;
    const changes = getPollChanges();
    return simulateChanges(polls, { start, end, parties: leadingParties, bandwagon: whatIfBandwagon },
        (poll, actualPoll) => {
            const change = changes.get(actualPoll);
            // A poll that's changed on its own should have the exact numbers that were picked, no matter what voters did
            return applyChange(change?.poll ? actualPoll : poll, change);
        });
}

// Changes that are part of the selected dates
function getActiveChanges() {
    return whatIfChanges.filter(change => whatIfData.firms.some(firm =>
        firm.name === change.firm && (!change.poll || firm.pollKeys.has(change.poll))));
}
//endregion

//region drawing
// Makes sure that a screenshot of changed polls can't be mistaken for actual ones
const simulatedMarkPlugin = {
    id: "simulatedMark",
    beforeDatasetsDraw(chart) {
        if (!chart.data.isSimulated) {
            return;
        }
        const { ctx, chartArea: { left, top, width, height } } = chart;
        const ink = getInk();
        const text = whatIfText.simulatedMark;
        ctx.save();
        ctx.font = `bold 100px ${Chart.defaults.font.family}`;
        ctx.font = `bold ${Math.min(100 * width * 0.75 / ctx.measureText(text).width, height * 0.3)}px ${Chart.defaults.font.family}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = ink.text;
        ctx.globalAlpha = 0.13;
        ctx.fillText(text, left + width / 2, top + height / 2);
        ctx.restore();
    }
};

function getShownResult() {
    const { parties, leadingParties } = whatIfData;
    if (shownResult === "lead" || parties.includes(shownResult)) {
        return shownResult;
    }
    // The lead wouldn't show anything if none of the changes are about those parties
    const changes = getActiveChanges();
    const isLeadChanged = changes.some(change => change.isMatched || leadingParties.includes(change.from) || leadingParties.includes(change.to));
    const party = changes[0]?.to;
    return changes.length === 0 || isLeadChanged || !parties.includes(party) ? "lead" : party;
}

function drawWhatIfChart(result, selectedFirm) {
    const ink = getInk();
    const { accent, methods: [, changedColor] } = getChartColors();
    const { polls, shownPolls, leadingParties: [first, second] } = whatIfData;
    const shown = getShownResult();
    const isChanged = getActiveChanges().length !== 0;
    const isLead = shown === "lead";
    const getValue = poll => isLead ? (hasValue(poll[first]) && hasValue(poll[second]) ? poll[first] - poll[second] : null) : poll[shown];
    const formatValue = value => isLead ? describeLead(value) : `${formatNumber(value)}%`;
    const changedPolls = [...result.polls.values()];
    const averages = isLead ? result.days : result.days.map(({ date }) => ({
        date, real: getShownAverage(polls, shown, date), changed: getShownAverage(changedPolls, shown, date)
    }));

    const createLine = (label, key, color, dash = []) => ({
        type: "line", label, data: averages.map(day => ({ x: day.date, y: day[key] })),
        borderColor: color, backgroundColor: color, borderWidth: 2.5, borderDash: dash, pointRadius: 0, pointStyle: "line"
    });
    const createPolls = (label, polls, color, style, radius, getShownPoll = poll => poll) => ({
        type: "scatter", label,
        data: polls.map(poll => ({ x: poll.date, y: getValue(getShownPoll(poll)), poll, firm: { name: poll.PollingFirm } }))
            .filter(point => hasValue(point.y)),
        backgroundColor: color, borderColor: color, pointStyle: style, order: 1,
        pointBorderColor: ({ raw }) => raw?.poll === highlighted ? ink.text : color,
        pointBorderWidth: ({ raw }) => raw?.poll === highlighted ? 2 : 1,
        pointRadius: ({ raw }) => raw?.poll === highlighted ? radius + 3 : radius
    });
    const highlighted = selectedFirm.pollKeys.get(getSelectedPollKey(selectedFirm));
    const changes = getPollChanges();
    const edited = shownPolls.filter(poll => applyChange(poll, changes.get(poll)) !== poll);
    // The tooltip also works close to a poll, but selecting one should be more precise
    const getClickedPoll = (event, chart) => chart.getElementsAtEventForMode(event.native, "nearest", { intersect: true }, false)
        .map(({ datasetIndex, index }) => chart.data.datasets[datasetIndex].data[index].poll).find(poll => poll);
    drawChart("whatIfChart", {
        type: "line",
        plugins: [simulatedMarkPlugin],
        data: {
            isSimulated: isChanged,
            datasets: [
                createLine(whatIfText.realAverage, "real", ink.muted, [6, 4]),
                ...(isChanged ? [
                    createLine(whatIfText.changedAverage, "changed", changedColor),
                    createPolls(whatIfText.changedPoll, edited, changedColor, "triangle", 5, poll => result.polls.get(poll))
                ] : []),
                createPolls(fillText(whatIfText.firmPoll, { firm: selectedFirm.name }), selectedFirm.polls, accent, "circle", 4),
                createPolls(whatIfText.otherPoll, shownPolls.filter(poll => poll.PollingFirm !== selectedFirm.name), ink.dim, "circle", 3)
            ]
        },
        options: {
            onClick: (event, elements, chart) => {
                const poll = getClickedPoll(event, chart);
                if (poll) {
                    const { pollKeys } = whatIfData.firms.find(firm => firm.name === poll.PollingFirm);
                    selectedPoll = { firm: poll.PollingFirm, key: [...pollKeys].find(([, other]) => other === poll)[0] };
                    selectFirm(poll.PollingFirm);
                }
            },
            onHover: (event, elements, chart) => {
                event.native.target.style.cursor = getClickedPoll(event, chart) ? "pointer" : "";
            },
            parsing: false,
            interaction: { mode: "nearest", intersect: false },
            scales: {
                x: getTimeScale(ink),
                y: isLead ? getDifferenceScale(ink, fillText(whatIfText.leadAxis, { first, second })) : {
                    title: { display: true, text: fillText(whatIfText.supportAxis, { party: shown }), color: ink.muted },
                    ticks: { color: ink.muted, callback: value => `${value}%` },
                    grid: { color: ink.grid }
                }
            },
            plugins: {
                legend: { labels: { color: ink.text, usePointStyle: true, pointStyleWidth: 24, boxHeight: 7 } },
                zoom: zoomOptions,
                tooltip: {
                    callbacks: {
                        title: items => items.length === 0 ? "" : formatShortDate(items[0].parsed.x),
                        label: ({ dataset, raw }) => {
                            if (!raw.poll) {
                                return `${dataset.label}: ${formatValue(raw.y)}`;
                            }
                            const real = getValue(raw.poll);
                            return raw.y === real ? `${raw.firm.name}: ${formatValue(real)}` : [
                                `${raw.firm.name} (${whatIfText.changedByYou}): ${formatValue(raw.y)}`,
                                `${whatIfText.realResult}: ${formatValue(real)}`
                            ];
                        }
                    }
                }
            }
        }
    });
}

function updateWhatIfResults({ days }) {
    const known = days.filter(day => day.real !== null);
    const last = known[known.length - 1];
    const { moved } = days[days.length - 1];
    const { leadingParties: [first, second] } = whatIfData;
    const setText = (id, text) => document.getElementById(id).textContent = text;
    setText("resultReal", describeLead(last?.real ?? null));
    setText("resultChanged", describeLead(last?.changed ?? null));
    setText("resultMoved", Math.abs(moved) < 0.05 ? whatIfText.nobody :
        fillText(whatIfText.movedTo, { points: formatPoints(moved), party: moved > 0 ? first : second }));
    const differentLeader = known.filter(({ real, changed }) =>
        getLeader(real) !== null && getLeader(changed) !== null && getLeader(real) !== getLeader(changed)).length;
    setText("resultDays", fillText(whatIfText.dayCount, { count: formatNumber(differentLeader, 0), total: formatNumber(known.length, 0) }));

    const getChange = day => Math.abs(day.changed - day.real);
    const largest = known.reduce((largest, day) => getChange(day) > getChange(largest) ? day : largest, known[0]);
    setText("resultSummary", getActiveChanges().length === 0 ? whatIfText.noChanges :
        getChange(largest) < 0.05 ? fillText(whatIfText.sameLead, { first, second }) :
        fillText(whatIfText.largestChange, { points: formatPoints(getChange(largest)), date: formatShortDate(largest.date) }));
}

// Uses the same statistics as the rest of the website, to see if the changes would've been noticed
function updateDetection(result, selectedFirm) {
    const { parties, firms } = whatIfData;
    const party = parties.includes(detectionParty) ? detectionParty : whatIfDirection.to;
    updateSelector("partySelector", parties, getPartyLabel, party);
    const differences = getDifferences([...result.polls.values()], [party]);
    const rows = firms.map(firm => ({
        firm,
        real: firm.houseEffects[party],
        changed: getHouseEffect(firm.polls.map(poll => result.polls.get(poll)), party, differences)
    })).filter(({ real }) => real.value !== null);

    document.getElementById("detectionTable").replaceChildren(...rows.map(({ firm, real, changed }) => {
        const header = createElement("th", { text: firm.name });
        header.scope = "row";
        return createElement("tr", { className: firm === selectedFirm ? "table-active" : "" }, [
            header,
            createElement("td", { text: formatHouseEffect(real) }),
            createElement("td", { text: formatHouseEffect(changed) }),
            createElement("td", { text: changed.margin === null ? whatIfText.unknown : !isSignificant(changed) ? whatIfText.nothing :
                changed.value > 0 ? whatIfText.higher : whatIfText.lower })
        ]);
    }));

    const row = rows.find(({ firm }) => firm === selectedFirm);
    const getSummary = () => {
        if (!row || row.real.margin === null || row.changed.margin === null) {
            return "unknown";
        } else if (!getActiveChanges().some(change => change.firm === selectedFirm.name)) {
            return "unchanged";
        } else if (isSignificant(row.changed)) {
            return isSignificant(row.real) ? "stays" : "appears";
        }
        return isSignificant(row.real) ? "disappears" : "never";
    };
    document.getElementById("detectionSummary").textContent = fillText(whatIfText.detection[getSummary()], { firm: selectedFirm.name });
}

function drawInfluenceChart(selectedFirm) {
    const ink = getInk();
    const { accent } = getChartColors();
    const { influence, leadingParties: [first, second] } = whatIfData;
    document.getElementById("influenceText").textContent = fillText(whatIfText.influenceText, {
        points: formatPoints(whatIfOptions.influencePoints), from: second, to: first
    });
    drawChart("influenceChart", {
        type: "bar",
        data: {
            datasets: [{
                data: influence.map(({ firm, value, count }) => ({ x: value, y: firm, count, firm: { name: firm } })),
                backgroundColor: influence.map(({ firm }) => accent + (firm === selectedFirm.name ? "" : "77")),
                borderRadius: 4,
                barPercentage: 0.8
            }]
        },
        options: {
            ...selectOnClick,
            indexAxis: "y",
            interaction: { mode: "y", intersect: false }, // Some bars are too small to click on
            scales: {
                x: {
                    min: 0,
                    title: { display: true, text: whatIfText.influenceAxis, color: ink.muted },
                    ticks: { color: ink.muted, callback: value => formatNumber(value) },
                    grid: { color: ink.grid }
                },
                y: getFirmScale(ink, influence.map(({ firm }) => firm), selectedFirm.name)
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    displayColors: false,
                    callbacks: {
                        label: ({ raw }) => `${formatPoints(raw.x)} (${fillText(whatIfText.pollCount, { count: formatNumber(raw.count, 0) })})`
                    }
                }
            }
        }
    }, influence.length * 28 + 60);
}

function describeChange(change) {
    const text = change.isMatched ? whatIfText.changes.matched : change.points === 0 ? whatIfText.changes.kept :
        fillText(whatIfText.changes.moved, { points: formatPoints(change.points), from: change.from, to: change.to });
    const isActive = getActiveChanges().includes(change);
    return fillText(whatIfText.changes.item, {
        firm: change.poll ? fillText(whatIfText.pollName, { firm: change.firm, date: formatShortDate(Date.parse(change.poll.substring(0, 10))) }) : change.firm,
        change: text
    }) +
        (isActive ? "" : ` (${whatIfText.changes.inactive})`);
}

function updateChangeList() {
    document.getElementById("changes").classList.toggle("d-none", whatIfChanges.length === 0);
    document.getElementById("changeList").replaceChildren(...whatIfChanges.map(change => {
        const text = describeChange(change);
        const button = createElement("button", { className: "btn-close btn-sm flex-shrink-0" });
        button.type = "button";
        button.setAttribute("aria-label", fillText(whatIfText.changes.remove, { change: text }));
        button.addEventListener("click", () => {
            whatIfChanges = whatIfChanges.filter(other => other !== change);
            drawWhatIf();
        });
        return createElement("li", { className: "d-flex justify-content-between align-items-center gap-2 py-1" }, [
            createElement("span", { text }), button
        ]);
    }));
}

function updateWhatIfControls(selectedFirm) {
    const { firms, parties, leadingParties } = whatIfData;
    updateSelector("firmSelector", firms.map(firm => firm.name), name =>
        fillText(whatIfText.firmOption, { firm: name, count: firms.find(firm => firm.name === name).count }), selectedFirm.name);
    updateSelector("resultSelector", ["lead", ...parties], value => value === "lead" ?
        fillText(whatIfText.showLead, { first: leadingParties[0], second: leadingParties[1] }) :
        fillText(whatIfText.showParty, { party: value }), getShownResult());

    const pollKey = getSelectedPollKey(selectedFirm);
    const getPollResult = poll => {
        const support = leadingParties.map(party => poll[party]);
        return support.every(hasValue) ? describeLead(support[0] - support[1]) : "—";
    };
    updateSelector("pollSelector", ["", ...[...selectedFirm.pollKeys.keys()].reverse()], key => key === "" ? whatIfText.allPolls :
        fillText(whatIfText.pollOption, {
            date: formatShortDate(selectedFirm.pollKeys.get(key).date), result: getPollResult(selectedFirm.pollKeys.get(key))
        }), pollKey ?? "");

    const change = findChange(selectedFirm.name, pollKey) ?? findChange(selectedFirm.name);
    if (change && !change.isMatched) {
        whatIfDirection = { from: change.from, to: change.to };
    }
    // Not every firm publishes results for every party
    const actualPoll = selectedFirm.pollKeys.get(pollKey);
    const published = actualPoll ? parties.filter(party => hasValue(actualPoll[party])) : selectedFirm.parties;
    const available = published.length < 2 ? parties : published;
    const pick = (party, ignored) => available.includes(party) && party !== ignored ? party :
        [...leadingParties, ...available].find(other => available.includes(other) && other !== ignored);
    const to = pick(whatIfDirection.to ?? leadingParties[0], null);
    const from = pick(whatIfDirection.from ?? leadingParties[1], to);
    whatIfDirection = { from, to };
    updateSelector("fromSelector", available, getPartyLabel, from);
    updateSelector("toSelector", available, getPartyLabel, to);

    const points = change?.points ?? 0;
    const setSlider = (id, value, text) => {
        const slider = document.getElementById(id);
        slider.value = value;
        slider.setAttribute("aria-valuetext", text);
        document.getElementById(`${id}Value`).textContent = text;
    };
    setSlider("points", points, formatPoints(points));
    setSlider("bandwagon", whatIfBandwagon, fillText(whatIfText.perMonth, { count: formatNumber(whatIfBandwagon) }));

    const changedPoll = actualPoll && movePoints(actualPoll, from, to, points);
    const format = value => formatNumber(value ?? 0);
    const pointsHelp = !actualPoll ? whatIfText.pointsHelp : points === 0 ? whatIfText.pollResult : whatIfText.pollPreview;
    document.getElementById("pointsHelp").textContent = fillText(pointsHelp, !actualPoll ? {} : {
        from, to, fromReal: format(actualPoll[from]), fromChanged: format(changedPoll[from]),
        toReal: format(actualPoll[to]), toChanged: format(changedPoll[to])
    });

    document.getElementById("matchSection").classList.toggle("d-none", pollKey !== null); // Needs multiple polls
    const matchButton = document.getElementById("matchOthers");
    matchButton.disabled = !selectedFirm.canMatch;
    matchButton.setAttribute("aria-pressed", String(change?.isMatched ?? false));
    matchButton.classList.toggle("active", change?.isMatched ?? false);
    document.getElementById("matchHelp").textContent =
        selectedFirm.canMatch ? whatIfText.matchHelp : fillText(whatIfText.matchUnavailable, { firm: selectedFirm.name });
}

// Reads the changes from the url
function loadLink() {
    clearTimeout(linkTimeout);
    const parties = apiParties.flatMap(party => party["abbreviations"]);
    whatIfChanges = parseChanges(parameters["changes"] ?? "", parties).map(change => ({ ...change, firm: getFirmName(change.firm) }));
    const bandwagon = parseFloat(parameters["bandwagon"]);
    whatIfBandwagon = bandwagon >= 0 && bandwagon <= 2 ? bandwagon : whatIfDefaults.bandwagon;
}

// Keeps the url up to date. Doesn't add anything to the history, otherwise going back would undo every step of a slider
function updateLink() {
    clearTimeout(linkTimeout); // Browsers limit how often it can change
    linkTimeout = setTimeout(() => {
        const url = updateUrlParameter(
            updateUrlParameter(window.location.href, "changes", whatIfChanges.length === 0 ? null : serializeChanges(whatIfChanges)),
            "bandwagon", whatIfBandwagon === whatIfDefaults.bandwagon ? null : whatIfBandwagon
        );
        if (url !== window.location.href) {
            window.history.replaceState(window.history.state, "", url);
        }
    }, 300);
}

// Draws everything that changes with the controls
function drawWhatIf() {
    const selectedFirm = getSelectedFirm();
    const result = getSimulation();
    updateWhatIfControls(selectedFirm);
    updateChangeList();
    updateWhatIfResults(result);
    drawWhatIfChart(result, selectedFirm);
    updateDetection(result, selectedFirm);
    updateLink();
}

// Gets called every time the date range, data, firm, or theme changes
function drawPage() {
    if (currentDownloadingTasks !== 0) {
        return;
    }
    hideLoadingSpinner();
    whatIfData = loadWhatIfData();
    document.getElementById("whatIf").classList.toggle("d-none", whatIfData === null);
    document.getElementById("whatIfEmpty").classList.toggle("d-none", whatIfData !== null);
    if (whatIfData === null) {
        return;
    }

    // The url is only used when the page loads, or when going back & forward
    let selectedFirm = document.getElementById("firmSelector").value;
    if (!hasSetFirmParameter) {
        hasSetFirmParameter = true;
        selectedFirm = "firm" in parameters ? getFirmName(decodeURIComponent(parameters["firm"])) : null;
        loadLink();
    }
    const names = whatIfData.firms.map(firm => firm.name);
    updateSelector("firmSelector", names, name => name, names.includes(selectedFirm) ? selectedFirm : names[0]);

    const { shownPolls } = whatIfData;
    document.getElementById("rangeText").textContent = [
        ...(whatIfData.hasOtherElections ? [whatIfText.multipleElections] : []),
        fillText(whatIfText.range, {
            count: formatNumber(shownPolls.length, 0), start: formatShortDate(shownPolls[0].date),
            end: formatShortDate(shownPolls[shownPolls.length - 1].date)
        })
    ].join(" ");
    drawWhatIf();
    drawInfluenceChart(getSelectedFirm()); // Always uses the same change, so the controls don't affect it
}

// Replaces the change of the selected firm or poll
function changeSelection(change) {
    const firm = getSelectedFirm();
    const poll = getSelectedPollKey(firm);
    const index = whatIfChanges.indexOf(findChange(firm.name, poll));
    // A single poll can stay the same while the rest of the firm changes
    const isRemoved = change === null || (change.points === 0 && !(poll !== null && findChange(firm.name)));
    const added = isRemoved ? [] : [{ firm: firm.name, ...(poll === null ? {} : { poll }), ...change }];
    whatIfChanges.splice(index === -1 ? whatIfChanges.length : index, index === -1 ? 0 : 1, ...added); // Keeps its place in the list
    drawWhatIf();
}
//endregion

if (typeof window !== "undefined") {
    window.addEventListener("DOMContentLoaded", () => {
        const points = document.getElementById("points");
        const from = document.getElementById("fromSelector"), to = document.getElementById("toSelector");
        const changeParties = (newFrom, newTo) => {
            whatIfDirection = { from: newFrom, to: newTo };
            changeSelection(Number(points.value) === 0 ? null : { ...whatIfDirection, points: Number(points.value) });
        };
        points.addEventListener("input", () => changeSelection({ ...whatIfDirection, points: Number(points.value) }));
        // Picking the same party twice switches them around
        from.addEventListener("change", () => changeParties(from.value, from.value === to.value ? whatIfDirection.from : to.value));
        to.addEventListener("change", () => changeParties(from.value === to.value ? whatIfDirection.to : from.value, to.value));
        document.getElementById("pollSelector").addEventListener("change", event => {
            selectedPoll = event.target.value === "" ? null : { firm: getSelectedFirm().name, key: event.target.value };
            drawWhatIf();
        });
        document.getElementById("matchOthers").addEventListener("click", () =>
            changeSelection(findChange(getSelectedFirm().name)?.isMatched ? null : { isMatched: true }));
        document.getElementById("bandwagon").addEventListener("input", event => {
            whatIfBandwagon = Number(event.target.value);
            drawWhatIf();
        });
        document.getElementById("resultSelector").addEventListener("change", event => {
            shownResult = event.target.value;
            drawWhatIf();
        });
        document.getElementById("partySelector").addEventListener("change", event => {
            detectionParty = event.target.value;
            drawWhatIf();
        });
        document.getElementById("resetWhatIf").addEventListener("click", () => {
            whatIfChanges = [];
            selectedPoll = null;
            whatIfBandwagon = whatIfDefaults.bandwagon;
            whatIfDirection = {};
            shownResult = null;
            detectionParty = null;
            drawWhatIf();
        });
    });
}
//endregion

if (typeof module !== "undefined") { // Only for the tests
    module.exports = {
        whatIfOptions, movePoints, removeHouseEffects, getShownAverage, simulateChanges, getInfluence,
        serializeChanges, parseChanges
    };
}
