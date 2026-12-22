// Draws the deep dive page. Uses the data from main.js, and the statistics from stats.js

const minDriftPolls = 5;
const minMethodFirms = 2; // Otherwise it would only be the house effect of a single firm
const maxMatrixFirms = 15; // Any more than this isn't readable
const deepDiveCharts = {};

let selectedParty = null;

//region helpers
function getInk() {
    return theme === "dark" ?
        { text: "#dee2e6", muted: "#adb5bd", grid: "#FFFFFF22", zero: "#FFFFFF99", surface: "#212529", dim: "#ADB5BD55" } :
        { text: "#212529", muted: "#6c757d", grid: "#0000001A", zero: "#00000099", surface: "#ffffff", dim: "#6C757D55" };
}

// These can't be red or blue, since those would be seen as a party
function getDeepDiveColors() {
    return theme === "dark" ?
        { above: "217, 131, 36", below: "31, 163, 150", accent: "#338ced", methods: ["#338ced", "#e76624", "#00a888"] } :
        { above: "184, 101, 10", below: "0, 145, 127", accent: "#257de0", methods: ["#257de0", "#f47230", "#00b894"] };
}

function formatNumber(value, digits = 1) {
    return value.toLocaleString(lang_site_locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatDifference(value) {
    const rounded = Math.round(value * 10) / 10;
    return (rounded > 0 ? "+" : rounded < 0 ? "−" : "") + formatNumber(Math.abs(rounded));
}

function formatHouseEffect(houseEffect) {
    if (houseEffect.value === null) {
        return "—";
    }
    return formatDifference(houseEffect.value) +
        (houseEffect.margin === null ? "" : ` ±${formatNumber(houseEffect.margin)}`);
}

function fillText(text, values) {
    return text.replace(/{(\w+)}/g, (match, key) => values[key] ?? match);
}

function createElement(tag, { text, className, title } = {}, children = []) {
    const element = document.createElement(tag);
    if (text !== undefined) {
        element.textContent = text;
    }
    if (className) {
        element.className = className;
    }
    if (title) {
        element.title = title;
    }
    element.append(...children);
    return element;
}

// Creates the chart, or updates it if it already exists
function drawChart(id, config, height = null) {
    const canvas = document.getElementById(id);
    if (height !== null) {
        canvas.parentElement.style.height = `${height}px`;
    }
    config.options = {
        responsive: true,
        maintainAspectRatio: false,
        locale: lang_site_locale,
        ...config.options
    };
    const chart = deepDiveCharts[id];
    if (chart === undefined) {
        deepDiveCharts[id] = new Chart(canvas.getContext("2d"), config);
    } else {
        chart.data = config.data;
        chart.options = config.options;
        chart.update('none');
    }
}

// Charts that have a date axis, so that they follow the date range
function getDeepDiveTimeCharts() {
    return ["driftChart", "timelineChart"].filter(id => id in deepDiveCharts).map(id => deepDiveCharts[id]);
}

function getTimeScale(ink) {
    return {
        type: "time",
        min: dateRange.min(),
        max: dateRange.max(),
        ticks: { color: ink.muted, maxRotation: 0, autoSkipPadding: 16 },
        grid: { color: ink.grid }
    };
}

function getDifferenceScale(ink, title) {
    return {
        title: { display: true, text: title, color: ink.muted },
        ticks: { color: ink.muted, callback: value => formatDifference(value) },
        grid: { color: context => context.tick?.value === 0 ? ink.zero : ink.grid }
    };
}

// Shows the name of the selected firm in bold
function getFirmScale(ink, firms, selectedFirm) {
    return {
        type: "category",
        labels: firms,
        offset: true,
        ticks: {
            autoSkip: false,
            color: context => firms[context.index] === selectedFirm ? ink.text : ink.muted,
            font: context => ({ weight: firms[context.index] === selectedFirm ? "bold" : "normal" })
        },
        grid: { display: false }
    };
}
//endregion

//region statistics
// IVR, Phone, or Online. Other methods & combinations are ignored since there aren't enough of them
function getPollingMethod(poll) {
    const method = (poll["PollingMethod"] ?? "").toLowerCase().replace("(rolling)", "").trim();
    return { "ivr": "ivr", "phone (ivr)": "ivr", "telephone": "phone", "phone": "phone", "online": "online" }[method] ?? null;
}

// Uses the 2 parties with the most support
function getLeadingParties(data, parties) {
    const support = party => getMean(data.map(poll => poll[party]).filter(hasValue));
    return [...parties].sort((a, b) => support(b) - support(a)).slice(0, 2);
}

function getLeadDifferences(data, differences, [first, second]) {
    const leads = new Map();
    data.forEach(poll => {
        const difference = differences.get(poll);
        if (hasValue(difference?.[first]) && hasValue(difference?.[second])) {
            leads.set(poll, { lead: difference[first] - difference[second] });
        }
    });
    return leads;
}

/**
 * Gets the average gap between the house effects of two firms.
 *
 * @returns {number|null} `null` if they have less than 3 parties in common
 */
function getFirmGap(a, b, parties) {
    const gaps = parties
        .filter(party => a.houseEffects[party].value !== null && b.houseEffects[party].value !== null)
        .map(party => Math.abs(a.houseEffects[party].value - b.houseEffects[party].value));
    return gaps.length < 3 ? null : getMean(gaps);
}

function getFirmStatistics(data, parties, differences, leadingParties) {
    const leads = getLeadDifferences(data, differences, leadingParties);
    return [...new Set(data.map(poll => poll.PollingFirm))].map(name => {
        const polls = data.filter(poll => poll.PollingFirm === name);
        return {
            name, polls,
            houseEffects: Object.fromEntries(parties.map(party => [party, getHouseEffect(polls, party, differences)])),
            lead: getHouseEffect(polls, "lead", leads),
            spread: getSpread(polls, parties, differences)
        };
    }).sort((a, b) => b.polls.length - a.polls.length || a.name.localeCompare(b.name));
}
//endregion

//region charts
function drawHouseEffectTable(firms, parties, leadingParties, selectedFirm) {
    const colors = getDeepDiveColors();
    const createCell = houseEffect => {
        if (houseEffect.value === null) {
            return createElement("td", { text: "—", className: "text-secondary" });
        }
        const cell = createElement("td", {}, [
            createElement("span", {
                text: formatDifference(houseEffect.value),
                className: isSignificant(houseEffect) ? "fw-bold" : ""
            }),
            createElement("small", {
                text: houseEffect.margin === null ? "" : ` ±${formatNumber(houseEffect.margin)}`,
                className: "opacity-75"
            })
        ]);
        if (isSignificant(houseEffect)) {
            const opacity = 0.12 + 0.43 * Math.min(Math.abs(houseEffect.value) / 5, 1);
            cell.style.backgroundColor = `rgba(${houseEffect.value > 0 ? colors.above : colors.below}, ${opacity})`;
        }
        return cell;
    };

    const headers = [
        lang_firm_firm, deepDiveText.polls, ...parties.map(getPartyLabel),
        fillText(deepDiveText.leadShort, { first: leadingParties[0], second: leadingParties[1] }), deepDiveText.spread
    ].map(text => {
        const header = createElement("th", { text });
        header.scope = "col";
        return header;
    });

    const rows = firms.map(firm => {
        const button = createElement("button", { text: firm.name, className: "btn btn-link p-0 text-start" });
        button.type = "button";
        button.addEventListener("click", () => selectFirm(firm.name));
        const header = createElement("th", {}, [button]);
        header.scope = "row";
        return createElement("tr", { className: firm.name === selectedFirm ? "table-active" : "" }, [
            header,
            createElement("td", { text: firm.polls.length }),
            ...parties.map(party => createCell(firm.houseEffects[party])),
            createCell(firm.lead),
            createElement("td", { text: firm.spread.ratio === null ? "—" : `${formatNumber(firm.spread.ratio)}×` })
        ]);
    });

    document.getElementById("houseEffectTable").replaceChildren(
        createElement("thead", {}, [createElement("tr", {}, headers)]),
        createElement("tbody", {}, rows)
    );
}

/**
 * Draws a point for each firm, with a line for its margin. <br>
 * The point is only filled when the difference is larger than its margin.
 */
function drawIntervalChart(id, rows, getColor, selectedFirm, axisTitle) {
    const ink = getInk();
    rows = rows.filter(row => row.houseEffect.value !== null).sort((a, b) => b.houseEffect.value - a.houseEffect.value);
    const colors = rows.map(row => getColor(row.houseEffect.value));
    const names = rows.map(row => row.name);
    drawChart(id, {
        type: "bar",
        data: {
            labels: names,
            datasets: [{
                type: "line",
                data: rows.map(row => row.houseEffect.value),
                showLine: false,
                pointRadius: rows.map(row => row.name === selectedFirm ? 7 : 5),
                pointHoverRadius: 8,
                pointBorderWidth: 2,
                pointBorderColor: colors,
                pointBackgroundColor: rows.map((row, i) => isSignificant(row.houseEffect) ? colors[i] : ink.surface)
            }, {
                data: rows.map(({ houseEffect: { value, margin } }) => margin === null ? null : [value - margin, value + margin]),
                backgroundColor: colors.map(color => color + "88"),
                barThickness: 3
            }]
        },
        options: {
            indexAxis: "y",
            interaction: { mode: "index", axis: "y", intersect: false },
            scales: { x: getDifferenceScale(ink, axisTitle), y: getFirmScale(ink, names, selectedFirm) },
            plugins: {
                legend: { display: false },
                tooltip: {
                    filter: item => item.datasetIndex === 0,
                    displayColors: false,
                    callbacks: {
                        label: item => {
                            const houseEffect = rows[item.dataIndex].houseEffect;
                            return [
                                `${formatHouseEffect(houseEffect)} (${fillText(deepDiveText.pollCount, houseEffect)})`,
                                houseEffect.margin === null ? deepDiveText.noMargin :
                                    isSignificant(houseEffect) ? deepDiveText.significant : deepDiveText.notSignificant
                            ];
                        }
                    }
                }
            }
        }
    }, rows.length * 28 + 70);
}

// House effect of every firm over time, along with each poll from the selected firm
function drawDriftChart(loadedData, firms, differences, selectedFirm) {
    const ink = getInk();
    const color = getPartyColor(selectedParty);
    // House effects are only comparable within the same election, so the lines are split
    const elections = Object.values(electionDifferences).map(election => [...election.differences.keys()]);

    const lines = firms.flatMap(firm => {
        const points = [];
        for (const polls of elections) {
            const drift = getDrift(polls.filter(poll => poll.PollingFirm === firm.name), selectedParty, differences);
            if (drift.length >= minDriftPolls) {
                points.push(...drift, { x: drift[drift.length - 1].x, y: NaN });
            }
        }
        const isSelected = firm.name === selectedFirm;
        return points.length === 0 ? [] : [{
            label: firm.name,
            data: points,
            borderColor: isSelected ? color : ink.dim,
            borderWidth: isSelected ? 3 : 1.5,
            pointRadius: 0,
            pointHitRadius: 6,
            order: isSelected ? 0 : 2
        }];
    });
    const polls = loadedData
        .filter(poll => poll.PollingFirm === selectedFirm && hasValue(differences.get(poll)?.[selectedParty]))
        .map(poll => ({ x: poll.date, y: differences.get(poll)[selectedParty] }))
        .sort((a, b) => a.x - b.x);

    drawChart("driftChart", {
        type: "line",
        data: {
            datasets: [...lines, {
                label: `${selectedFirm} (${deepDiveText.singlePoll})`,
                data: polls,
                showLine: false,
                pointRadius: 3,
                pointBackgroundColor: color + "88",
                pointBorderWidth: 0,
                order: 1
            }]
        },
        options: {
            parsing: false,
            spanGaps: false,
            interaction: { mode: "nearest", intersect: false },
            scales: { x: getTimeScale(ink), y: getDifferenceScale(ink, deepDiveText.pointsDifference) },
            plugins: {
                legend: { display: false },
                zoom: zoomOptions,
                tooltip: {
                    displayColors: false,
                    callbacks: {
                        title: items => items.length === 0 ? "" : new Date(items[0].parsed.x).toLocaleDateString(lang_site_locale),
                        label: item => `${item.dataset.label}: ${formatDifference(item.parsed.y)}`
                    }
                }
            }
        }
    });
}

function drawAgreementTable(firms, parties, selectedFirm) {
    const shown = firms.slice(0, maxMatrixFirms)
        .filter(firm => parties.filter(party => firm.houseEffects[party].value !== null).length >= 3);
    const gaps = shown.map(a => shown.map(b => a === b ? null : getFirmGap(a, b, parties)));
    const largest = Math.max(...gaps.flat().filter(hasValue), 1);
    const accent = getDeepDiveColors().accent;

    const headers = shown.map(firm => {
        const header = createElement("th", { className: "vertical-header" }, [createElement("span", { text: firm.name })]);
        header.scope = "col";
        return header;
    });
    const rows = shown.map((a, i) => {
        const header = createElement("th", { text: a.name, className: "text-start" });
        header.scope = "row";
        return createElement("tr", { className: a.name === selectedFirm ? "table-active" : "" }, [
            header,
            ...shown.map((b, j) => {
                const gap = gaps[i][j];
                const cell = createElement("td", {
                    text: gap === null ? "" : formatNumber(gap),
                    title: gap === null ? "" : fillText(deepDiveText.gap, { a: a.name, b: b.name, gap: formatNumber(gap) })
                });
                if (gap !== null) {
                    cell.style.backgroundColor = accent + Math.round(140 * gap / largest).toString(16).padStart(2, "0");
                }
                return cell;
            })
        ]);
    });
    document.getElementById("agreementTable").replaceChildren(
        createElement("thead", {}, [createElement("tr", {}, [createElement("td"), ...headers])]),
        createElement("tbody", {}, rows)
    );
}

// Every firm counts the same, otherwise this would mostly show the house effect of the firm with the most polls
function drawMethodChart(data, parties, differences) {
    const ink = getInk();
    const colors = getDeepDiveColors().methods;
    const methods = ["phone", "ivr", "online"].map((method, i) => {
        const polls = data.filter(poll => getPollingMethod(poll) === method);
        const names = [...new Set(polls.map(poll => poll.PollingFirm))];
        const results = parties.map(party => {
            const values = names
                .map(name => getHouseEffect(polls.filter(poll => poll.PollingFirm === name), party, differences).value)
                .filter(hasValue);
            return values.length < minMethodFirms ? [] : values;
        });
        return { label: deepDiveText.methods[method], color: colors[i], results };
    }).filter(method => method.results.some(values => values.length > 0));

    document.getElementById("methodSection").classList.toggle("d-none", methods.length < 2);
    if (methods.length < 2) {
        return;
    }
    drawChart("methodChart", {
        type: "bar",
        data: {
            labels: parties.map(getPartyLabel),
            datasets: methods.map(method => ({
                label: method.label,
                data: method.results.map(values => values.length === 0 ? null : getMean(values)),
                backgroundColor: method.color,
                borderRadius: 4,
                maxBarThickness: 28
            }))
        },
        options: {
            scales: {
                x: { ticks: { color: ink.text }, grid: { display: false } },
                y: getDifferenceScale(ink, deepDiveText.pointsDifference)
            },
            plugins: {
                legend: { labels: { color: ink.text } },
                tooltip: {
                    callbacks: {
                        label: item => {
                            const count = methods[item.datasetIndex].results[item.dataIndex].length;
                            return `${item.dataset.label}: ${formatDifference(item.parsed.y)} (${fillText(deepDiveText.firmCount, { count })})`;
                        }
                    }
                }
            }
        }
    });
}

function drawSpreadChart(firms, selectedFirm) {
    const ink = getInk();
    const accent = getDeepDiveColors().accent;
    const rows = firms.filter(firm => firm.spread.ratio !== null).sort((a, b) => b.spread.ratio - a.spread.ratio);
    const names = rows.map(row => row.name);
    document.getElementById("spreadSection").classList.toggle("d-none", rows.length === 0);
    if (rows.length === 0) {
        return;
    }
    drawChart("spreadChart", {
        type: "bar",
        data: {
            labels: names,
            datasets: [{
                data: rows.map(row => row.spread.ratio),
                backgroundColor: names.map(name => name === selectedFirm ? accent : accent + "77"),
                borderRadius: 4,
                barThickness: 14
            }]
        },
        options: {
            indexAxis: "y",
            interaction: { mode: "index", axis: "y", intersect: false },
            scales: {
                x: {
                    beginAtZero: true,
                    title: { display: true, text: deepDiveText.spreadAxis, color: ink.muted },
                    ticks: { color: ink.muted, stepSize: 0.5, callback: value => `${formatNumber(value)}×` },
                    grid: { color: context => context.tick?.value === 1 ? ink.zero : ink.grid, z: 1 }
                },
                y: getFirmScale(ink, names, selectedFirm)
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    displayColors: false,
                    callbacks: {
                        label: item => `${formatNumber(item.parsed.x, 2)}× (${fillText(deepDiveText.pollCount, rows[item.dataIndex].spread)})`
                    }
                }
            }
        }
    }, rows.length * 28 + 70);
}

function drawTimelineChart(loadedData, firms, selectedFirm) {
    const ink = getInk();
    const accent = getDeepDiveColors().accent;
    const names = firms.map(firm => firm.name);
    const polls = loadedData.filter(poll => names.includes(poll.PollingFirm)).sort((a, b) => a.date - b.date);
    const isSelected = polls.map(poll => poll.PollingFirm === selectedFirm);
    drawChart("timelineChart", {
        type: "line",
        data: {
            datasets: [{
                data: polls.map(poll => ({ x: poll.date, y: names.indexOf(poll.PollingFirm) })),
                showLine: false,
                clip: 8,
                pointRadius: polls.map(poll => Math.min(Math.max(Math.sqrt(poll.SampleSize ?? 0) / 10, 2), 8)),
                pointBorderWidth: 0,
                pointBackgroundColor: isSelected.map(selected => accent + (selected ? "DD" : "55"))
            }]
        },
        options: {
            parsing: false,
            scales: { x: getTimeScale(ink), y: getFirmScale(ink, names, selectedFirm) },
            plugins: {
                legend: { display: false },
                zoom: zoomOptions,
                tooltip: {
                    displayColors: false,
                    callbacks: {
                        title: items => items.length === 0 ? "" : new Date(items[0].parsed.x).toLocaleDateString(lang_site_locale),
                        label: item => {
                            const poll = polls[item.dataIndex];
                            return poll.PollingFirm + (poll.SampleSize > 0 ?
                                ` (${fillText(deepDiveText.respondents, { count: formatNumber(poll.SampleSize, 0) })})` : "");
                        }
                    }
                }
            }
        }
    }, names.length * 28 + 50);
}
//endregion

//region page
function updateSelector(id, values, getLabel, selected) {
    const selector = document.getElementById(id);
    selector.replaceChildren(...values.map(value => {
        const option = createElement("option", { text: getLabel(value) });
        option.value = value;
        return option;
    }));
    selector.value = selected;
}

function selectFirm(name) {
    const selector = document.getElementById("firmSelector");
    selector.value = name;
    selector.dispatchEvent(new Event("change")); // Handled in main.js, same as the homepage
}

// Gets called every time the date range, data, firm, or theme changes
function drawDeepDive() {
    const container = document.getElementById("deepDive");
    if (!container) {
        return;
    }
    if (currentDownloadingTasks !== 0) {
        return;
    }
    hideLoadingSpinner();

    const data = generateDataset(dateRange);
    const differences = getPollDifferences();
    const parties = getParties(data).filter(party => party !== othersKey);
    const leadingParties = getLeadingParties(data, parties);
    const allFirms = getFirmStatistics(data, parties, differences, leadingParties);
    const firms = allFirms.filter(firm => parties.some(party => firm.houseEffects[party].value !== null));

    const isEmpty = firms.length < 2;
    container.classList.toggle("d-none", isEmpty);
    document.getElementById("deepDiveEmpty").classList.toggle("d-none", !isEmpty);
    if (isEmpty) {
        return;
    }

    // The url is only used when the page loads, or when going back & forward
    const names = firms.map(firm => firm.name);
    let selectedFirm = document.getElementById("firmSelector").value;
    if (!hasSetFirmParameter) {
        hasSetFirmParameter = true;
        selectedFirm = "firm" in parameters ? getFirmName(decodeURIComponent(parameters["firm"])) : null;
        selectedParty = parameters["party"] ?? null;
    }
    if (!names.includes(selectedFirm)) {
        selectedFirm = names[0];
    }
    if (!parties.includes(selectedParty)) {
        selectedParty = leadingParties[0];
    }
    updateSelector("firmSelector", names, name => name, selectedFirm);
    updateSelector("partySelector", parties, getPartyLabel, selectedParty);

    document.querySelectorAll("[data-text]").forEach(element => {
        element.textContent = fillText(deepDiveText[element.dataset.text], {
            firm: selectedFirm, party: selectedParty, first: leadingParties[0], second: leadingParties[1]
        });
    });
    const excluded = allFirms.filter(firm => !firms.includes(firm)).map(firm => firm.name);
    document.getElementById("excludedFirms").textContent = excluded.length === 0 ? "" :
        fillText(deepDiveText.excluded, { firms: excluded.join(", ") });

    const loadedData = generateDataset();
    drawHouseEffectTable(firms, parties, leadingParties, selectedFirm);
    drawIntervalChart(
        "partyChart", firms.map(firm => ({ name: firm.name, houseEffect: firm.houseEffects[selectedParty] })),
        () => getPartyColor(selectedParty), selectedFirm, deepDiveText.pointsDifference
    );
    drawDriftChart(loadedData, firms, differences, selectedFirm);
    drawIntervalChart(
        "leadChart", firms.map(firm => ({ name: firm.name, houseEffect: firm.lead })),
        value => getPartyColor(leadingParties[value >= 0 ? 0 : 1]), selectedFirm,
        fillText(deepDiveText.leadAxis, { first: leadingParties[0], second: leadingParties[1] })
    );
    drawAgreementTable(firms, parties, selectedFirm);
    drawMethodChart(data, parties, differences);
    drawSpreadChart(firms, selectedFirm);
    drawTimelineChart(loadedData, firms, selectedFirm);
}

window.addEventListener("DOMContentLoaded", () => {
    document.getElementById("partySelector").addEventListener("change", event => {
        selectedParty = event.target.value;
        drawDeepDive();
        updateHistory({ party: selectedParty }, updateUrlParameter(window.location.href, "party", selectedParty));
    });
});
//endregion
