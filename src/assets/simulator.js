// Simulates how skewed polls could affect an election. Everything in here is made up, it doesn't use any real polls
// The simulation itself doesn't use anything from the page, so that it can be tested using `node --test tests/*.test.js`

const simulatorOptions = {
    days: 120,          // Length of the simulation, the election is on the last day
    pollsters: 8,
    daysBetweenPolls: 5,
    averageLength: 14,  // The average that voters see uses the polls from the last 14 days
    support: 38,        // Support of both parties at the start, before the lead. Everyone else supports another party
    errorMultiplier: 1.5 // Actual polls vary about 1.5 times more than what's expected from their sample size
};

const simulatorDefaults = { skew: 4, skewedPollsters: 4, bandwagon: 1, lead: -1, honestDays: 0, seed: 1 };
const simulatorRuns = 200;

//region simulation
// Always returns the same numbers for a seed, so that changing a setting doesn't also change the random errors
function createRandom(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function getNormal(random) {
    return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

// Moves support from party B to party A, without going past what either party has
function moveSupport({ A, B, C }, points) {
    const moved = Math.min(Math.max(points, -A), B);
    return { A: A + moved, B: B - moved, C };
}

/**
 * Every day, some of the pollsters publish a poll. Voters then move towards whoever is ahead in the average.
 *
 * @param settings.skew Points moved from party B to party A by skewed pollsters
 * @param settings.skewedPollsters Amount of pollsters that are skewed
 * @param settings.bandwagon Points that move towards the leading party each month, for every 10 points of lead
 * @param settings.lead Actual lead of party A at the start
 * @param settings.honestDays Days before the election where skewed pollsters start publishing accurate polls
 * @returns {{polls: Object[], days: {day: number, actual: Object, average: Object}[]}}
 */
function simulateElection(settings, options = simulatorOptions) {
    const random = createRandom(settings.seed);
    let support = moveSupport(
        { A: options.support, B: options.support, C: 100 - 2 * options.support }, settings.lead / 2
    );
    const polls = [];
    const days = [];
    let firstRecent = 0; // Index of the first poll that's part of the average
    for (let day = 0; day <= options.days; day++) {
        for (let pollster = 0; pollster < options.pollsters; pollster++) {
            if ((day + pollster * 2) % options.daysBetweenPolls !== 0) {
                continue;
            }
            const sampleSize = 1000 + 250 * (pollster % 4);
            const isSkewed = pollster < settings.skewedPollsters && day < options.days - settings.honestDays;
            const shown = moveSupport(support, isSkewed ? settings.skew : 0);
            // Random error of asking a sample of people
            const errorA = getNormal(random) * options.errorMultiplier * Math.sqrt(shown.A * (100 - shown.A) / sampleSize);
            const errorB = getNormal(random) * options.errorMultiplier * Math.sqrt(shown.B * (100 - shown.B) / sampleSize);
            const A = Math.min(Math.max(shown.A + errorA, 0), 100);
            const B = Math.min(Math.max(shown.B + errorB, 0), 100 - A);
            polls.push({ day, pollster, sampleSize, isSkewed, A, B, C: 100 - A - B });
        }
        while (polls[firstRecent].day <= day - options.averageLength) {
            firstRecent++;
        }
        const recent = polls.slice(firstRecent);
        const getAverage = party => recent.reduce((sum, poll) => sum + poll[party], 0) / recent.length;
        const average = { A: getAverage("A"), B: getAverage("B"), C: getAverage("C") };
        days.push({ day, actual: support, average });

        const shownLead = average.A - average.B;
        support = moveSupport(support, settings.bandwagon * shownLead / 10 / 30);
    }
    return { polls, days };
}

function getLead(shares) {
    return shares.A - shares.B;
}

// Lead on the day of the election, for many different sets of random errors
function getElectionLeads(settings, runs = simulatorRuns) {
    return Array.from({ length: runs }, (_, i) => {
        const { days } = simulateElection({ ...settings, seed: settings.seed * 1000 + i });
        return getLead(days[days.length - 1].actual);
    });
}
//endregion

//region page
let simulatorSettings = { ...simulatorDefaults };
let runsTimeout = null;

function formatPoints(value) {
    return fillText(simulatorText.points, { count: formatNumber(Math.abs(value)) });
}

// Gets "A", "B", or `null` for leads that would be shown as 0.0
function getLeader(lead) {
    return Math.abs(lead) < 0.05 ? null : lead > 0 ? "A" : "B";
}

function getWinner(lead) {
    const party = getLeader(lead);
    return party === null ? simulatorText.tie : fillText(simulatorText.leads, { party, points: formatPoints(lead) });
}

function drawLeadChart(result, honestResult) {
    const ink = getInk();
    const [actualColor, shownColor, honestColor] = getChartColors().methods;
    const toPoints = (days, getShares) => days.map(day => ({ x: day.day - simulatorOptions.days, y: getLead(getShares(day)) }));
    const createLine = (label, data, color, dash = []) => ({
        type: "line", label, data, borderColor: color, backgroundColor: color, borderWidth: 2.5, borderDash: dash, pointRadius: 0,
        pointStyle: "line"
    });
    const createPolls = (label, polls, color, style) => ({
        type: "scatter", label, data: polls.map(poll => ({ x: poll.day - simulatorOptions.days, y: getLead(poll), poll })),
        backgroundColor: color, borderColor: color, borderWidth: 1, pointRadius: 3, pointStyle: style, order: 1
    });
    drawChart("simulatorChart", {
        type: "line",
        data: {
            datasets: [
                createLine(simulatorText.shownLead, toPoints(result.days, day => day.average), shownColor),
                createLine(simulatorText.actualLead, toPoints(result.days, day => day.actual), actualColor),
                createLine(simulatorText.honestLead, toPoints(honestResult.days, day => day.actual), honestColor, [6, 4]),
                createPolls(simulatorText.skewedPoll, result.polls.filter(poll => poll.isSkewed), shownColor + "99", "triangle"),
                createPolls(simulatorText.honestPoll, result.polls.filter(poll => !poll.isSkewed), ink.dim, "circle")
            ]
        },
        options: {
            parsing: false,
            interaction: { mode: "nearest", intersect: false },
            scales: {
                x: {
                    type: "linear",
                    min: -simulatorOptions.days,
                    max: 0,
                    title: { display: true, text: simulatorText.daysAxis, color: ink.muted },
                    ticks: { color: ink.muted, stepSize: 20, callback: value => Math.abs(value) },
                    grid: { color: ink.grid }
                },
                y: getDifferenceScale(ink, simulatorText.leadAxis)
            },
            plugins: {
                legend: { labels: { color: ink.text, usePointStyle: true, pointStyleWidth: 24, boxHeight: 7 } },
                tooltip: {
                    callbacks: {
                        title: items => items.length === 0 ? "" :
                            fillText(simulatorText.daysBefore, { count: Math.abs(items[0].parsed.x) }),
                        label: item => `${item.dataset.label}: ${getWinner(item.parsed.y)}`
                    }
                }
            }
        }
    });
}

function updateResults(result, honestResult) {
    const finalLead = getLead(result.days[simulatorOptions.days].actual);
    const honestLead = getLead(honestResult.days[simulatorOptions.days].actual);
    document.getElementById("resultHonest").textContent = getWinner(honestLead);
    document.getElementById("resultSkewed").textContent = getWinner(finalLead);
    document.getElementById("resultMoved").textContent = formatPoints(finalLead - honestLead);
    document.getElementById("resultChanged").textContent =
        getLeader(finalLead) !== getLeader(honestLead) ? simulatorText.changedWinner : simulatorText.sameWinner;
}

// Uses the same statistics as the rest of the website, to see if the skewed pollsters would've been noticed
function updateDetection(result) {
    const polls = result.polls.map(poll => ({
        PollingFirm: poll.pollster, date: poll.day * DAY, SampleSize: poll.sampleSize, A: poll.A
    }));
    const differences = getDifferences(polls, ["A"]);
    const isSkewed = pollster => simulatorSettings.skew > 0 && pollster < simulatorSettings.skewedPollsters;
    const pollsters = Array.from({ length: simulatorOptions.pollsters }, (_, pollster) => ({
        pollster, houseEffect: getHouseEffect(polls.filter(poll => poll.PollingFirm === pollster), "A", differences)
    }));

    document.getElementById("detectionTable").replaceChildren(...pollsters.map(({ pollster, houseEffect }) => {
        const header = createElement("th", { text: fillText(simulatorText.pollster, { number: pollster + 1 }) });
        header.scope = "row";
        return createElement("tr", {}, [
            header,
            createElement("td", { text: isSkewed(pollster) ? simulatorText.yes : simulatorText.no }),
            createElement("td", { text: formatHouseEffect(houseEffect) }),
            createElement("td", { text: !isSignificant(houseEffect) ? simulatorText.nothing :
                houseEffect.value > 0 ? simulatorText.higher : simulatorText.lower })
        ]);
    }));

    const count = (skewed) => pollsters.filter(({ pollster, houseEffect }) =>
        isSkewed(pollster) === skewed && isSignificant(houseEffect)).length;
    const skewedCount = pollsters.filter(({ pollster }) => isSkewed(pollster)).length;
    document.getElementById("detectionSummary").textContent = fillText(simulatorText.detection, {
        found: count(true), skewed: skewedCount, wrong: count(false), honest: simulatorOptions.pollsters - skewedCount
    });
}

function drawRunsChart() {
    const ink = getInk();
    const [actualColor, , honestColor] = getChartColors().methods;
    const leads = getElectionLeads(simulatorSettings);
    const honestLeads = getElectionLeads({ ...simulatorSettings, skew: 0 });
    const all = [...leads, ...honestLeads];
    const size = Math.max(0.5, Math.ceil((Math.max(...all) - Math.min(...all)) / 20) / 2); // About 40 bars at most
    const first = Math.floor(Math.min(...all) / size) - 1;
    const last = Math.floor(Math.max(...all) / size) + 1;
    const leadScale = getDifferenceScale(ink, simulatorText.leadAxis);
    const bins = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * size);
    const createBars = (label, values, color) => ({
        label,
        data: bins.map(start => ({
            x: start + size / 2, y: values.filter(value => Math.floor(value / size) * size === start).length
        })),
        backgroundColor: color + "AA",
        grouped: false,
        barPercentage: 1,
        categoryPercentage: 0.94
    });
    drawChart("runsChart", {
        type: "bar",
        data: {
            datasets: [
                createBars(simulatorText.withSkew, leads, actualColor),
                createBars(simulatorText.withoutSkew, honestLeads, honestColor)
            ]
        },
        options: {
            parsing: false,
            scales: {
                x: {
                    ...leadScale,
                    type: "linear",
                    offset: false,
                    min: Math.floor(first * size),
                    max: Math.ceil((last + 1) * size),
                    grid: { ...leadScale.grid, offset: false }
                },
                y: {
                    title: { display: true, text: simulatorText.runsAxis, color: ink.muted },
                    ticks: { color: ink.muted, precision: 0 },
                    grid: { color: ink.grid }
                }
            },
            plugins: {
                legend: { labels: { color: ink.text } },
                tooltip: {
                    callbacks: {
                        title: items => items.length === 0 ? "" :
                            `${formatDifference(items[0].parsed.x - size / 2)} ${lang_time_to} ${formatDifference(items[0].parsed.x + size / 2)}`
                    }
                }
            }
        }
    });
    const getWins = values => formatNumber(values.filter(lead => lead > 0).length / values.length * 100, 0);
    document.getElementById("runsSummary").textContent = fillText(simulatorText.runs, {
        runs: simulatorRuns, skewed: getWins(leads), honest: getWins(honestLeads)
    });
}

function drawSimulator() {
    const result = simulateElection(simulatorSettings);
    const honestResult = simulateElection({ ...simulatorSettings, skew: 0 });
    drawLeadChart(result, honestResult);
    updateResults(result, honestResult);
    updateDetection(result);
    // Takes longer, so it shouldn't be done constantly while a slider is moving
    clearTimeout(runsTimeout);
    runsTimeout = setTimeout(drawRunsChart, 150);
}

function updateControls() {
    document.querySelectorAll("[data-setting]").forEach(input => {
        const setting = input.dataset.setting;
        const value = simulatorSettings[setting];
        input.value = value;
        const digits = Number.isInteger(Number(input.step)) ? 0 : 1;
        const text = setting === "lead" ? getWinner(value) :
            fillText(simulatorText.values[setting], { value: formatNumber(value, digits) });
        document.getElementById(`${input.id}Value`).textContent = text;
        input.setAttribute("aria-valuetext", text);
    });
}

function changeSettings(settings) {
    simulatorSettings = { ...simulatorSettings, ...settings };
    updateControls();
    drawSimulator();
}

if (typeof window !== "undefined") {
    window.addEventListener("DOMContentLoaded", () => {
        document.querySelectorAll("[data-setting]").forEach(input => {
            input.addEventListener("input", () => changeSettings({ [input.dataset.setting]: Number(input.value) }));
        });
        document.getElementById("newPolls").addEventListener("click", () => changeSettings({ seed: simulatorSettings.seed + 1 }));
        document.getElementById("resetSimulator").addEventListener("click", () => changeSettings(simulatorDefaults));
        // Delayed to make sure the theme has been set
        document.getElementById("theme-toggle").addEventListener("click", () => setTimeout(drawSimulator, 1));
        changeSettings({});
    });
}
//endregion

if (typeof module !== "undefined") { // Only for the tests
    module.exports = { simulatorOptions, simulatorDefaults, simulateElection, getLead };
}
