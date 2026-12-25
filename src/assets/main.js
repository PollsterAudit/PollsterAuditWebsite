//region global variables
const defaultHeadings = ["PollingFirm", "Date", "Citation", "MarginOfError", "SampleSize"];
const othersKey = "Others"; // Isn't an actual party, so the api doesn't provide any information about it
const othersColor = "#FFCE56";
// The api lists these as alternative names of another firm, although they are different companies or partnerships
const separateFirms = {
    "zogby": "Zogby",
    "insights west": "Insights West",
    "insight canada research": "Insight Canada Research",
    "strategic": "Strategic Counsel",
    "strategic counsel": "Strategic Counsel",
    "unimarketing": "UniMarketing",
    "earnscliffe/leger": "Earnscliffe/Leger",
    "dart/maru": "DART/Maru",
    "crop-environics": "CROP-Environics"
};

// Used to weigh polls that don't provide these. A margin of error of 2.5% is a sample size of about 1500
const defaultSampleSize = 1500;
const defaultMarginOfError = 2.5;

let parameters = getParameters();

let lastApiLoad = 0;
let apiIndex = null;
let apiParties = [];
let apiPollsters = [];
let firmNames = new Map(); // Normalized name -> Name
let apiAccess = {};
let electionDifferences = {}; // Differences between each poll and the other firms, for each election
let currentDownloadingTasks = 0;

let startDate = null;
let endDate = null;
let firmSections = new Map(); // Bias analysis elements & charts for each polling firm
let isBlockingGlobalEvents = false;
let generalChart = null;
let disablePadding = false;
let hasSetFirmParameter = false;
let isRestoringUrl = false;

let dateRange = createRange(new Date(), new Date());
// What the general chart has data for. Stays the same when zooming in, otherwise the trendlines would change
let dataRange = dateRange;

const zoomOptions = {
    pan: {
        enabled: true,
        mode: 'x',
        modifierKey: 'ctrl',
        onPanStart: isPanning,
        onPan: updateGlobalZoom,
        onPanComplete: finishGlobalZoom
    },
    zoom: {
        drag: {
            enabled: true,
            borderColor: 'rgb(54, 162, 235)',
            borderWidth: 1,
            backgroundColor: 'rgba(54, 162, 235, 0.3)'
        },
        pinch: {
            enabled: true,
            borderColor: 'rgb(54, 162, 235)',
            borderWidth: 1,
            backgroundColor: 'rgba(54, 162, 235, 0.3)'
        },
        mode: 'x',
        onZoom: updateGlobalZoom,
        onZoomComplete: finishGlobalZoom
    }
};
//endregion

//region api
function showLoadingSpinner() {
    document.getElementById("loading-spinner")?.style.setProperty("display", "block");
    hideLoadingError();
}

function hideLoadingSpinner() {
    document.getElementById("loading-spinner")?.style.setProperty("display", "none");
}

function hideLoadingError() {
    document.getElementById("loading-error")?.classList.add("d-none");
}

function showLoadingError(error) {
    console.error('Error:', error);
    document.getElementById("loading-error")?.classList.remove("d-none");
}

function loadApi(callback) {
    const currentTime = new Date().getTime();
    // Update every 15 minutes, api only updates every hour anyway
    if (apiIndex == null || lastApiLoad < currentTime - 900000) {
        currentDownloadingTasks++;
        lastApiLoad = currentTime;
        showLoadingSpinner();
        Promise.all(['index', 'parties', 'pollsters'].map(name =>
            fetch(`https://api.pollsteraudit.ca/v1/${name}.json`).then(response => response.json())
        ))
            .then(([index, parties, pollsters]) => {
                currentDownloadingTasks--;
                apiIndex = index;
                apiParties = parties;
                apiPollsters = pollsters;
                firmNames = createFirmNames(pollsters);
                callback();
            }, error => {
                currentDownloadingTasks--;
                hideLoadingSpinner();
                showLoadingError(error);
            });
    }
}

function getApiTimeRange(from, to) {
    if (apiIndex == null) {
        return;
    }
    let awaitingDownload = false;
    for (let yearName in apiIndex) {
        const year = apiIndex[yearName];
        const range = year["range"];
        if (range[1] >= from && range[0] <= to) { // year.to >= from && year.from <= to
            for (let periodName in year) {
                if (periodName === "range") {
                    continue;
                }
                const period = year[periodName];
                if ("downloaded" in period) {
                    continue;
                }
                const periodRange = period["range"];
                // Comparing firms uses the entire election, otherwise the results would depend on what's been loaded
                if (needsComparisons() || (periodRange[1] >= from && periodRange[0] <= to)) { // period.to >= from && period.from <= to
                    showLoadingSpinner();
                    awaitingDownload = true;
                    currentDownloadingTasks++;
                    fetch(period["url"])
                        .then(response => response.json())
                        .then(data => {
                            period["downloaded"] = true; // fast ignore
                            if (!(yearName in apiAccess)) {
                                apiAccess[yearName] = {};
                            }
                            apiAccess[yearName][periodName] = data;
                        })
                        .catch(showLoadingError)
                        .then(() => { // Even if it failed, we still want to show everything else that did load
                            currentDownloadingTasks--;
                            if (currentDownloadingTasks === 0) {
                                updateCharts();
                            }
                        });
                }
            }
        }
    }
    if (!awaitingDownload) {
        hideLoadingError(); // Everything in this range is already loaded
        updateCharts();
    }
}
//endregion

//region parties
// Gets every party that has results within the data, using the same order as the api
function getParties(data) {
    const keys = [...apiParties.flatMap(party => party["abbreviations"]), othersKey];
    return keys.filter(key => data.some(d => hasValue(d[key])));
}

/**
 * Checks if a party didn't exist when the poll was done. <br>
 * Only results of 0% should be ignored using this, since some results from outside those dates are real.
 * E.x. Polls for the Reform party from before 2000 are under the Canadian Alliance (CA).
 */
function isOutsidePartyLifetime(key, date) {
    const party = apiParties.find(party => party["abbreviations"].includes(key));
    return (party?.["founded"] != null && date < Date.parse(party["founded"])) ||
        (party?.["dissolved"] != null && date > Date.parse(party["dissolved"]));
}

function getPartyLabel(key) {
    return key === othersKey ? lang_chart_others : key;
}

function getPartyColor(key) {
    const party = apiParties.find(party => party["abbreviations"].includes(key));
    return party?.["graphColor"] ?? party?.["color"] ?? othersColor;
}

function getDimPartyColor(key) {
    return getPartyColor(key) + "66";
}
//endregion

//region firms
function normalizeFirmName(name) {
    return name.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function createFirmNames(pollsters) {
    const names = new Map();
    pollsters.forEach(pollster => {
        (pollster["alternatives"] ?? []).map(normalizeFirmName)
            .forEach(name => names.set(name, separateFirms[name] ?? pollster["name"]));
    });
    // Done last, since the actual name of a firm is more important than an alternative name
    pollsters.forEach(pollster => names.set(normalizeFirmName(pollster["name"]), pollster["name"]));
    return names;
}

// The same firm can be written in multiple ways. E.x. `EKOS`, `Ekos`, & `EKOS Research Associates`
function getFirmName(name) {
    return firmNames.get(normalizeFirmName(name)) ?? name;
}
//endregion

//region charts
// Missing values are `null`, which `isNaN` doesn't catch since it would convert them to 0
function hasValue(value) {
    return value != null && !isNaN(value);
}

// Values can't be calculated when a firm never published any results for a party
function formatMetric(value, digits) {
    return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

// Only some pages compare firms with each other
function needsComparisons() {
    return ["biasAnalysisContainer", "deepDive", "whatIf"].some(id => document.getElementById(id) != null);
}

/**
 * Compares every loaded poll with what the other firms were showing at that time. <br>
 * Others isn't included, since what's part of it depends on which parties the firm asks about.
 *
 * @returns {Map} Poll -> { party: difference in percentage points }
 */
function getPollDifferences() {
    const differences = new Map();
    for (const yearName in apiAccess) {
        const polls = Object.values(apiAccess[yearName]).flatMap(getPolls);
        if (electionDifferences[yearName]?.count !== polls.length) { // Loaded more of this election
            electionDifferences[yearName] = {
                count: polls.length,
                differences: getDifferences(polls, getParties(polls).filter(party => party !== othersKey))
            };
        }
        electionDifferences[yearName].differences.forEach((difference, poll) => differences.set(poll, difference));
    }
    return differences;
}

// Compute metrics for a given firm's data
function computeMetricsForFirm(data, parties, differences) {
    let metrics = {};
    parties.forEach(p => {
        const values = data.map(d => d[p]).filter(hasValue);
        const count = values.length;
        const mean = values.reduce((a, b) => a + b, 0) / values.length;
        const std = Math.sqrt(values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / values.length);
        const houseEffect = getHouseEffect(data, p, differences);
        // Based on the difference with other firms, otherwise actual changes in public opinion would be outliers
        const comparisons = data.map(d => differences.get(d)?.[p]).filter(hasValue);
        const isComparable = comparisons.length >= statsOptions.minPolls;
        const outliers = isComparable ? countOutliers(comparisons) : NaN;
        const outlierRatio = outliers / comparisons.length;
        // Trend: linear regression (convert dates to numeric)
        const x = [];
        const y = [];
        data.forEach(d => {
            if (hasValue(d[p])) {
                x.push(d.date);
                y.push(d[p]);
            }
        });
        const n = x.length;
        let slope = count ? 0 : NaN;
        if (n > 1) {
            const sumX = x.reduce((a, b) => a + b, 0);
            const sumY = y.reduce((a, b) => a + b, 0);
            const sumXY = x.reduce((acc, val, i) => acc + val * y[i], 0);
            const sumX2 = x.reduce((acc, val) => acc + val * val, 0);
            slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
        }
        // Convert slope from per millisecond to per day
        const trendSlope = slope * (1000 * 60 * 60 * 24);
        metrics[p] = { mean, std, houseEffect, outliers, outlierRatio, trendSlope };
    });
    // Also compute overall firm metrics (e.g., average margin)
    const marginValues = data.map(d => d.MarginOfError).filter(hasValue);
    const avgMargin = marginValues.reduce((a, b) => a + b, 0) / (marginValues.length || 1);
    metrics["Overall"] = { avgMargin };
    return metrics;
}

// Draw the General Polling Data chart (line chart)
function drawGeneralChart() {
    const container = document.getElementById("generalChart");
    if (!container) {
        return;
    }

    if (generalChart) {
        generalChart.destroy(); // Destroy previous chart instance
    }

    const datasets = [];

    // Create the chart
    const ctx = container.getContext("2d");
    generalChart = new Chart(ctx, {
        type: "line",
        data: { datasets },
        options: {
            spanGaps: true,
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    offset: !disablePadding,
                    type: "time",
                    time: {
                        unit: 'day',
                        round: true
                    },
                    grid: { color: theme === "dark" ? "#FFFFFF44" : "rgba(0,0,0,0.1)" },
                    title: { display: true, text: lang_chart_date }
                },
                y: {
                    grid: { color: theme === "dark" ? "#FFFFFF44" : "rgba(0,0,0,0.1)" },
                    title: { display: true, text: lang_chart_pollingPercentage }
                }
            },
            plugins: {
                title: {
                    display: true,
                    text: lang_chart_firmTrendOverTime
                },
                tooltip: {
                    callbacks: {
                        title: function(context) {
                            return new Date(context[0].parsed.x).toLocaleDateString();
                        },
                        label: (context) => {
                            const label = context.dataset.label || '';
                            const firm = context.raw.firm || '';
                            return `${label}: ${context.raw.y}% (${firm})`;
                        }
                    }
                },
                zoom: zoomOptions,
                regressionTrendline: {
                    enabled: true,
                    type: 'local',
                    span: 0.25,         // 25% neighborhood
                    degree: 2,          // local quadratic fit
                    borderWidth: 2,
                    weightField: 'weight'
                }
            },
            locale: lang_site_locale,
            normalized: true,
            parsing: false
        }
    });
}

// Gets the polls of a period. These are only created once, so that the same poll is always the same object
function getPolls(period) {
    if (!("polls" in period)) {
        const headings = period["headings"];
        const marginOfErrorIndex = headings.indexOf("MarginOfError");
        const sampleSizeIndex = headings.indexOf("SampleSize");
        period["polls"] = period["data"]
            .filter(d => d[headings.indexOf("Date")] != null) // Would be treated as 1970
            .map(d => {
                const date = d[headings.indexOf("Date")];
                const poll = {
                    PollingFirm: getFirmName(d[headings.indexOf("PollingFirm")]),
                    date: date,
                    MarginOfError: marginOfErrorIndex === -1 ? null : d[marginOfErrorIndex],
                    SampleSize: sampleSizeIndex === -1 ? null : d[sampleSizeIndex]
                };
                headings.forEach((heading, i) => {
                    if (!defaultHeadings.includes(heading)) {
                        poll[heading] = d[i] === 0 && isOutsidePartyLifetime(heading, date) ? null : d[i];
                    }
                });
                return poll;
            });
    }
    return period["polls"];
}

// Gets the polls within the range, or everything that's loaded when no range is provided
function generateDataset(range = null) {
    const data = [];
    for (let yearName in apiAccess) {
        const year = apiAccess[yearName];
        for (let periodName in year) {
            if (periodName === "range") {
                continue;
            }
            for (const poll of getPolls(year[periodName])) {
                if (range != null && range.min() !== range.max()) { // Not first time
                    if (poll.date < range.min() || poll.date > range.max()) {
                        continue;
                    }
                }
                if (range != null) { // Only keep track of what has been viewed
                    if (startDate == null || poll.date < startDate.getTime()) {
                        startDate = new Date(poll.date);
                    }
                    if (endDate == null || poll.date > endDate.getTime()) {
                        endDate = new Date(poll.date);
                    }
                }

                data.push(poll);
            }
        }
    }
    return data;
}

function updateGeneralChartData(selectedFirm = null) {
    const firmSelector = document.getElementById('firmSelector');
    if (!firmSelector) {
        return;
    }

    const data = generateDataset(dataRange);

    const firms = [...new Set(data.map(d => d.PollingFirm))];

    // Populate dropdown options
    const optionValues = [];
    for (let option of [...firmSelector.childNodes]) { // Copied since options get removed while looping
        if (option.value === undefined || option.value === "") {
            continue;
        }
        if (!firms.includes(option.value)) {
            firmSelector.removeChild(option);
        } else {
            optionValues.push(option.value);
        }
    }
    firms.forEach(firm => {
        if (!optionValues.includes(firm)) {
            const option = document.createElement('option');
            option.value = firm;
            option.textContent = firm;
            firmSelector.appendChild(option);
        }
    });

    if (!hasSetFirmParameter) {
        hasSetFirmParameter = true;
        firmSelector.value = "firm" in parameters ? getFirmName(decodeURIComponent(parameters["firm"])) : "";
        if (firmSelector.selectedIndex === -1) { // Firm doesn't exist
            firmSelector.value = "";
        }
        selectedFirm = firmSelector.value;
    }

    if (selectedFirm && firmSelector.value !== selectedFirm) { // Selected firm isn't part of this date range
        firmSelector.value = "";
        selectedFirm = null;
    }

    const parties = getParties(data);
    const newDatasets = [];

    // Datasets change based on the parties & selected firm, so the hidden state is kept using a key
    const isHidden = key => {
        const index = generalChart.data.datasets.findIndex(dataset => dataset.key === key);
        return index !== -1 && !generalChart.isDatasetVisible(index);
    };

    // Prepare data for each party
    parties.forEach(p => {
        const color = getPartyColor(p);
        const dimColor = getDimPartyColor(p);
        const partyData = data
            .filter(d => hasValue(d[p]))
            .map(d => ({
                x: d.date,
                y: d[p],
                firm: d.PollingFirm,
                SampleSize: d.SampleSize,
                MarginOfError: d.MarginOfError
            }))
            .sort((a, b) => a.x - b.x);

        // This is how we calculate weights per data point!
        const sampleSizeWeight = WeightStrategies.logScaled('SampleSize');
        const weightedPartyData = WeightStrategies.applyWeights(
            partyData,
            WeightStrategies.combineWeightFns([
                // Without a default, polls that don't have a sample size would end up with a weight of 0
                d => sampleSizeWeight(d.SampleSize > 0 ? d : { SampleSize: defaultSampleSize }),
                WeightStrategies.inverseError('MarginOfError', defaultMarginOfError)
            ])
        );

        newDatasets.push({
            key: p,
            label: getPartyLabel(p),
            data: weightedPartyData,
            borderColor: selectedFirm ? dimColor : color,
            showLine: false, // We only want to show the trendline
            backgroundColor: selectedFirm ? dimColor : color,
            hidden: isHidden(p),
            fill: false,
            borderWidth: selectedFirm ? 1 : 2,
            pointRadius: 2,
            pointBackgroundColor: dimColor, //selectedFirm ? dimColor : color,
            pointBorderColor: dimColor, //selectedFirm ? dimColor : color,
            pointHitRadius: 2
        });
    });

    // Highlight selected firm
    if (selectedFirm) {
        parties.forEach(p => {
            const color = getPartyColor(p);
            const firmData = data
                .filter(d => d.PollingFirm === selectedFirm && hasValue(d[p]))
                .map(d => ({ x: d.date, y: d[p] }))
                .sort((a, b) => a.x - b.x);

            if (firmData.length) {
                newDatasets.push({
                    key: `${p}-highlight`,
                    label: `${getPartyLabel(p)} (${selectedFirm})`,
                    data: firmData,
                    borderColor: color,
                    backgroundColor: color,
                    borderWidth: 2, // Thicker line for emphasis
                    pointRadius: 3,
                    hidden: isHidden(`${p}-highlight`),
                    fill: false,
                    pointBackgroundColor: color,
                    pointBorderColor: color,
                    pointHitRadius: 2,
                    regressionTrendline: {
                        showLine: false
                    }
                });
            }
        });
    }

    // Apply the zoom scale
    applyZoomScale(generalChart);

    // Update datasets directly for smooth animations
    generalChart.data.datasets = newDatasets;
    generalChart.update('none'); // Smooth transition
}

// Sort firms based on the amount of polls they have done in the last 6 months
function sortPollingFirms(data) {
    // Filter data for the last 6 months
    const cutoffDate = new Date();
    cutoffDate.setMonth(cutoffDate.getMonth() - 6);

    const recentData = data.filter(d => d.date >= cutoffDate);

    // Group and count polls per firm within the last 6 months
    const firmPollCount = {};
    recentData.forEach(d => {
        firmPollCount[d.PollingFirm] = (firmPollCount[d.PollingFirm] || 0) + 1;
    });

    // Sort firms by poll count in descending order
    const sortedFirms = Object.keys(firmPollCount)
        .sort((a, b) => firmPollCount[b] - firmPollCount[a]);
    data.forEach(d => {
        if (!sortedFirms.includes(d.PollingFirm)) {
            sortedFirms.push(d.PollingFirm);
        }
    });
    return sortedFirms;
}

// Updates the datasets without replacing them, so that the animation is smooth and hidden parties stay hidden
function updateDatasets(chart, newDatasets) {
    chart.data.datasets = newDatasets.map(newDataset => {
        const dataset = chart.data.datasets.find(dataset => dataset.label === newDataset.label);
        return dataset === undefined ? newDataset : Object.assign(dataset, newDataset);
    });
    chart.update();
}

// Creates the elements & charts of a polling firm, although it doesn't set the data
function createFirmSection(container, firm) {
    // Create a div for this firm
    const firmDiv = document.createElement("div");
    firmDiv.classList.add("firm-analysis", "col");

    // Firm title and overall info
    const firmTitle = document.createElement("h3");
    firmTitle.textContent = `${lang_firm_pollingFirm}: ${firm}`;
    firmDiv.appendChild(firmTitle);

    // Create a table for party metrics
    const tableWrapper = document.createElement("div");
    tableWrapper.classList.add("table-responsive");
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    thead.innerHTML = `<tr>
        <th>${lang_data_party}</th>
        <th>${lang_data_mean}</th>
        <th>${lang_data_stdDev}</th>
        <th>${lang_data_houseEffect}</th>
        <th>${lang_data_outliers}</th>
        <th>${lang_data_outlierRatio}</th>
        <th>${lang_data_trend}</th>
      </tr>`;
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    table.appendChild(tbody);
    tableWrapper.appendChild(table);
    firmDiv.appendChild(tableWrapper);

    // 1. Firm Polling Trend Chart (line chart for each party)
    const trendCanvasWrapper = document.createElement("div");
    trendCanvasWrapper.classList.add("table-responsive");
    const trendCanvas = document.createElement("canvas");
    trendCanvas.style.minHeight = "320px";
    trendCanvasWrapper.appendChild(trendCanvas);
    firmDiv.appendChild(trendCanvasWrapper);

    // 2. Distribution Box Plot (using Chart.js BoxPlot plugin)
    const boxCanvasWrapper = document.createElement("div");
    boxCanvasWrapper.classList.add("table-responsive");
    const boxCanvas = document.createElement("canvas");
    boxCanvas.style.minHeight = "320px";
    boxCanvasWrapper.appendChild(boxCanvas);
    firmDiv.appendChild(boxCanvasWrapper);

    container.appendChild(firmDiv); // The charts need to be on the page to get the right size

    const trendChart = new Chart(trendCanvas.getContext("2d"), {
        type: "line",
        data: { datasets: [] },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    offset: !disablePadding,
                    type: "time",
                    time: {
                        unit: "day",
                        displayFormats: {
                            quarter: 'DD MMM YYYY'
                        }
                    },
                    grid: { color: theme === "dark" ? "#FFFFFF44" : "rgba(0,0,0,0.1)" },
                    title: { display: true, text: lang_chart_date }
                },
                y: {
                    grid: { color: theme === "dark" ? "#FFFFFF44" : "rgba(0,0,0,0.1)" },
                    title: { display: true, text: lang_chart_pollingPercentage }
                }
            },
            plugins: {
                title: {
                    display: true,
                    text: lang_chart_firmTrendOverTime
                },
                zoom: zoomOptions,
                tooltip: {
                    callbacks: {
                        title: function(context) {
                            return new Date(context[0].parsed.x).toLocaleDateString();
                        }
                    }
                }
            },
            locale: lang_site_locale,
            normalized: true,
            parsing: false
        }
    });
    applyZoomScale(trendChart);

    const boxChart = new Chart(boxCanvas.getContext("2d"), {
        type: 'boxplot',
        data: {
            labels: [lang_chart_distribution],
            datasets: []
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                title: {
                    display: true,
                    text: lang_chart_pollingPercentagesDistribution
                }
            },
            scales: {
                x: {
                    grid: { color: theme === "dark" ? "#FFFFFF44" : "rgba(0,0,0,0.1)" },
                },
                y: {
                    grid: { color: theme === "dark" ? "#FFFFFF44" : "rgba(0,0,0,0.1)" },
                }
            },
            locale: lang_site_locale
        }
    });

    return { firmDiv, tbody, trendChart, boxChart };
}

/**
 * Updates the table & charts of a polling firm. <br>
 * The trend chart uses all the loaded data instead of only what's in the date range, since the graph already hides
 * everything outside of it. This way the lines don't need to change when zooming.
 */
function updateFirmSection(section, parties, metrics, firmData, loadedFirmData) {
    section.tbody.innerHTML = parties.map(p => `<tr>
        <td>${getPartyLabel(p)}</td>
        <td>${formatMetric(metrics[p].mean, 2)}</td>
        <td>${formatMetric(metrics[p].std, 2)}</td>
        <td class="text-nowrap">${formatHouseEffect(metrics[p].houseEffect)}</td>
        <td>${formatMetric(metrics[p].outliers, 0)}</td>
        <td>${formatMetric(metrics[p].outlierRatio, 2)}</td>
        <td>${formatMetric(metrics[p].trendSlope, 4)}</td>
      </tr>`).join("");

    section.trendChart.options.scales.x.offset = !disablePadding;
    updateDatasets(section.trendChart, parties.map(p => ({
        label: getPartyLabel(p),
        data: loadedFirmData
            .filter(d => hasValue(d[p]))
            .map(d => ({ x: d.date, y: d[p] }))
            .sort((a, b) => a.x - b.x),
        borderColor: getPartyColor(p),
        backgroundColor: getPartyColor(p),
        fill: false
    })));

    // For each party, prepare an array of polling values
    updateDatasets(section.boxChart, parties.map(p => ({
        label: getPartyLabel(p),
        backgroundColor: getPartyColor(p),
        borderColor: getPartyColor(p),
        borderWidth: 1,
        outlierColor: '#666666',
        itemRadius: 0,
        data: [firmData.map(d => d[p]).filter(hasValue)] // BoxPlot plugin expects data as an array of arrays.
    })));
}

// Draw bias analysis charts for each polling firm with expanded metrics
function drawBiasAnalysis() {
    const container = document.getElementById("biasAnalysisContainer");
    if (!container) {
        return;
    }
    if (currentDownloadingTasks === 0) {
        hideLoadingSpinner();
    }

    const data = generateDataset(dateRange);
    const loadedData = generateDataset();
    const parties = getParties(data);
    const differences = getPollDifferences();

    // Sort firms by poll count in descending order
    const sortedFirms = sortPollingFirms(data);

    // Remove firms that aren't part of this date range
    for (const [firm, section] of [...firmSections]) {
        if (!sortedFirms.includes(firm)) {
            section.trendChart.destroy();
            section.boxChart.destroy();
            section.firmDiv.remove();
            firmSections.delete(firm);
        }
    }

    sortedFirms.forEach((firm, index) => {
        if (!firmSections.has(firm)) {
            firmSections.set(firm, createFirmSection(container, firm));
        }
        const section = firmSections.get(firm);
        if (container.children[index] !== section.firmDiv) {
            container.insertBefore(section.firmDiv, container.children[index]);
        }
        const firmData = data.filter(d => d.PollingFirm === firm);
        const loadedFirmData = loadedData.filter(d => d.PollingFirm === firm);
        const metrics = computeMetricsForFirm(firmData, parties, differences);
        updateFirmSection(section, parties, metrics, firmData, loadedFirmData);
    });

    document.getElementById("biasAnalysisFiller")?.remove();
    if (sortedFirms.length % 2 === 1) { // Odd amount, so add a filler at the bottom
        const fillerDiv = document.createElement("div");
        fillerDiv.id = "biasAnalysisFiller";
        fillerDiv.classList.add("col", "flex-md-grow-1");
        fillerDiv.style.flexGrow = "0";
        container.appendChild(fillerDiv);
    }
}

function drawComparisons() {
    drawBiasAnalysis();
    if (typeof drawPage === "function") { // Pages with their own script, like the deep dive
        drawPage();
    }
}

function updateCharts(forceRangeUpdate = false) {
    if (generalChart != null) {
        const selectedFirm = document.getElementById('firmSelector').value;
        updateGeneralChartData(selectedFirm);
    }
    drawComparisons();

    if (forceRangeUpdate) {
        setRange(startDate, endDate);
    }
}

// Initialize the graphs, although it doesn't set the data
function drawCharts() {
    // Draw the general polling data chart
    drawGeneralChart();
    // Draw the charts which compare polling firms
    drawComparisons();
}

function applyZoomScale(graph) {
    isBlockingGlobalEvents = true;
    graph.zoomScale("x", {"min": dateRange.min(), "max": dateRange.max()}, "zoom");
    isBlockingGlobalEvents = false;
}

// Zooms every chart that has a date axis to the current date range
function syncChartZoom(ignoredChart = null) {
    const charts = [...firmSections.values()].map(section => section.trendChart);
    if (generalChart != null) {
        charts.push(generalChart);
    }
    if (typeof getPageTimeCharts === "function") {
        charts.push(...getPageTimeCharts());
    }
    charts.filter(chart => chart !== ignoredChart).forEach(applyZoomScale);
}

/**
 * Checks if a touch is actually moving the chart, instead of scrolling the page. <br>
 * Browsers cancel the touch once they start scrolling, and its position becomes 0,0. That would count as moving all the
 * way to the left, so the chart ended up somewhere without any polls.
 */
function isPanning({ event }) {
    return event.pointerType === 'mouse' ||
        (event.eventType !== Hammer.INPUT_CANCEL && Math.abs(event.deltaX) > Math.abs(event.deltaY));
}

// Gets called constantly while panning & pinching, so this only does what's needed to keep the charts in sync
function updateGlobalZoom(event) {
    if (isBlockingGlobalEvents) {
        return;
    }
    const zoomBounds = event.chart.getZoomedScaleBounds();
    if (!zoomBounds.x) { // Hasn't moved yet
        return;
    }
    dateRange.start = new Date(zoomBounds.x.min);
    dateRange.end = new Date(zoomBounds.x.max);
    syncChartZoom(event.chart);
    updateButtonLabel(formatDate(dateRange.start), formatDate(dateRange.end));
}

function finishGlobalZoom() {
    disablePadding = true;
    // Panning can go outside of what's loaded
    const needsData = dateRange.min() < dataRange.min() || dateRange.max() > dataRange.max();
    setRange(dateRange.start, dateRange.end, needsData);
    if (!needsData) {
        drawComparisons();
    }
}
//endregion

//region date range
function createRange(start, end) {
    return {
        start: start,
        end: end,
        min: function() {
            return this.start.getTime()
        },
        max: function() {
            return this.end.getTime()
        }
    };
}

function formatDate(date) {
    return date.toISOString().split('T')[0];
}

function setRange(start, end, updateData=true, label=null) {
    const shownStart = start ?? startDate ?? getElectionStart(end) ?? end;
    document.getElementById('startDate').value = formatDate(shownStart);
    document.getElementById('endDate').value = formatDate(end);

    if (start == null) {
        setButtonLabel(label == null ? `${lang_time_until} ${formatDate(end)}` : label);
        updateDateRange(shownStart, end, updateData);
    } else {
        if (end === endDate) {
            setButtonLabel(label == null ? `${lang_time_since} ${formatDate(start)}` : label)
        } else {
            if (label == null) {
                updateButtonLabel(formatDate(start), formatDate(end));
            } else {
                setButtonLabel(label)
            }
        }
        updateDateRange(start, end, updateData);
    }
    const newStart = formatDate(shownStart);
    // The end date is only the latest poll that was viewed, so it can't be left out unless there's nothing after it
    const newEnd = end === endDate && end.getTime() >= getLatestPollTime() ? null : formatDate(end);
    let newUrl = updateUrlParameter(
        updateUrlParameter(window.location.href, "startDate", newStart),
        "endDate",
        newEnd
    );
    updateHistory({ startDate: newStart, endDate: newEnd }, newUrl);
}

function setRangeToLastPeriod() {
    if (apiIndex == null) {
        return;
    }
    let latestYear;
    let latestTime = 0;
    for (let yearName in apiIndex) {
        const year = apiIndex[yearName];
        const range = year["range"];
        if (range[1] >= latestTime) {
            latestYear = yearName;
            latestTime = range[1];
        }
    }
    let latestPeriod;
    let latestRange = null;
    const year = apiIndex[latestYear];
    for (let periodName in year) {
        if (periodName === "range") {
            continue;
        }
        const period = year[periodName];
        const periodRange = period["range"];
        if (latestRange == null || periodRange[1] >= latestRange[1]) {
            latestRange = periodRange;
            latestPeriod = periodName;
        }
    }
    return latestRange;
}

/**
 * Gets the start date of the last election in the data. <br>
 * Last election won't be based on your current graph. Although we could implement that in the future
 */
function getLatestElectionStart() {
    if (apiIndex == null) {
        return null;
    }
    let latestYear;
    let latestTime = 0;
    for (let yearName in apiIndex) {
        const year = apiIndex[yearName];
        const range = year["range"];
        if (range[1] >= latestTime) {
            latestYear = yearName;
            latestTime = range[1];
        }
    }
    return new Date(apiIndex[latestYear]["range"][0])
}

/**
 * Gets the date range of the last campaign period. <br>
 * This will get the last years campaign period if we aren't currently in a campaign period.
 * Should inform the user about this somehow.
 * <p>
 * Looks for the latest period with id `campaign_period` from the api.
 */
function getLatestCampaignPeriod() {
    if (apiIndex == null) {
        return null;
    }
    let latestYear;
    let latestRange = null;
    for (let yearName in apiIndex) {
        const year = apiIndex[yearName];
        if ("campaign_period" in year) {
            const range = year["campaign_period"]["range"];
            if (latestRange == null || range[1] >= latestRange[1]) {
                latestYear = yearName;
                latestRange = range;
            }
        }
    }
    return [new Date(latestRange[0]), new Date(latestRange[1])];
}

/**
 * Gets the date range of the last pre-campaign period. <br>
 * <p>
 * Instead of looking for a period with id `pre-campaign_period`, we instead take the latest year and remove
 * `campaign_period`. We do this since its possible that the pre-campaign graph got split. <p>
 * E.x. 2004 has `campaign_period`, `pre-campaign_period`, & `pre-conservative`.
 * Where the two last ones are technically both the per-campaign. <p>
 * We don't currently account for a campaign period to split into two, as its incredibly unlikely that a party would
 * do this halfway through a campaign period.
 */
function getLatestPreCampaignPeriod() {
    if (apiIndex == null) {
        return null;
    }
    let latestYear;
    let latestTime = 0;
    for (let yearName in apiIndex) {
        const year = apiIndex[yearName];
        const range = year["range"];
        if (range[1] >= latestTime) {
            latestYear = yearName;
            latestTime = range[1];
        }
    }
    let preCampaignRange = null;
    for (let periodName in apiIndex[latestYear]) {
        if (periodName !== "campaign_period" && periodName !== "range") {
            const tempRange = apiIndex[latestYear][periodName]["range"];
            if (preCampaignRange == null) {
                preCampaignRange = [...tempRange]; // Copied so that we don't modify the api index
            } else {
                if (tempRange[0] < preCampaignRange[0]) {
                    preCampaignRange[0] = tempRange[0];
                }
                if (tempRange[1] > preCampaignRange[1]) {
                    preCampaignRange[1] = tempRange[1];
                }
            }
        }
    }
    return [new Date(preCampaignRange[0]), new Date(preCampaignRange[1])];
}

// Gets the start date of the election period that a date is part of
function getElectionStart(date) {
    const startTimes = Object.values(apiIndex).map(year => year["range"][0]).filter(time => time <= date);
    return startTimes.length === 0 ? null : new Date(Math.max(...startTimes));
}

// Gets the date of the latest poll available in the api
function getLatestPollTime() {
    return Math.max(...Object.values(apiIndex).map(year => year["range"][1]));
}

/**
 * Moves the end date to the latest poll available in the api. <br>
 * Until then, it's only the latest poll that you've seen so far.
 */
function moveEndDateToLatest() {
    const latestTime = getLatestPollTime();
    if (endDate == null || latestTime > endDate.getTime()) {
        endDate = new Date(latestTime);
    }
}

function setRangeFormat(range, fromStartup=true) {
    if (apiIndex == null) {
        return;
    }
    if (endDate == null || ['last7', 'last30', 'last6Months', 'sinceLastElection'].includes(range)) {
        moveEndDateToLatest();
    }

    let start, end;
    let label = null;

    switch (range) {
        case 'last7':
            start = new Date(endDate);
            start.setUTCDate(start.getUTCDate() - 6);
            end = endDate;
            label = lang_time_last7Days;
            break;
        case 'last30':
            start = new Date(endDate);
            start.setUTCDate(start.getUTCDate() - 29);
            end = endDate;
            label = lang_time_last30Days;
            break;
        case 'last6Months':
            start = new Date(endDate);
            start.setUTCMonth(start.getUTCMonth() - 6);
            end = endDate;
            label = lang_time_last6Months;
            break;
        case 'sinceLastElection':
            start = getLatestElectionStart();
            end = endDate;
            label = lang_time_sinceLastElection;
            break;
        case 'campaignPeriod':
            const campaignRange = getLatestCampaignPeriod();
            start = campaignRange?.[0];
            end = campaignRange?.[1] ?? endDate;
            label = lang_time_campaignPeriod;
            break;
        case 'preCampaignPeriod':
            const preCampaignRange = getLatestPreCampaignPeriod();
            start = preCampaignRange?.[0];
            end = preCampaignRange?.[1] ?? endDate;
            label = lang_time_preCampaignPeriod;
            break;
        case 'all':
            // This currently only returns all data that you've seen so far. No all data in general. This is intended
            start = null;
            end = endDate;
            label = lang_time_all;
            break;
    }
    disablePadding = false;
    setRange(start, end, fromStartup, label);
}

function applyCustomRange() {
    const start = new Date(document.getElementById('startDate').value);
    const end = new Date(document.getElementById('endDate').value);
    if (start > end) {
        alert(lang_time_mustBeBefore);
        return;
    }
    bootstrap.Dropdown.getInstance(document.getElementById('dateRangeButton')).hide();
    setRange(start, end);
}

function updateButtonLabel(formattedStart, formattedEnd) {
    setButtonLabel(`${formattedStart} ${lang_time_to} ${formattedEnd}`);
}

function setButtonLabel(text) {
    document.getElementById('dateRangeButton').textContent = text;
}

function updateDateRange(start, end, updateGraphs) {
    if (updateGraphs) {
        dateRange = createRange(start, end);
        dataRange = createRange(start, end);
        getApiTimeRange(start, end);
        syncChartZoom();
    }
}
//endregion

//region url parameters
function updateUrlParameter(url, param, paramVal) {
    let newAdditionalUrl = "";
    let tempArray = url.split("?");
    const baseURL = tempArray[0];
    let additionalURL = tempArray[1];
    let temp = "";
    if (additionalURL) {
        tempArray = additionalURL.split("&");
        for (let i=0; i<tempArray.length; i++) {
            if (tempArray[i].split('=')[0] !== param) {
                newAdditionalUrl += temp + tempArray[i];
                temp = "&";
            }
        }
    }
    if (paramVal == null) {
        const addition = newAdditionalUrl + temp.replace(/&+$/, "");
        return baseURL + (addition === "" ? "" : "?" + addition);
    }
    return baseURL + "?" + newAdditionalUrl + temp + "" + param + "=" + paramVal;
}

function updateHistory(state, newUrl) {
    if (window.location.href === newUrl) {
        return;
    }
    if (isRestoringUrl) { // Already has a history entry
        window.history.replaceState(state, '', newUrl);
    } else {
        window.history.pushState(state, '', newUrl);
    }
}

function getParameters() {
    let paramString = window.location.search.substring(1);
    let params_arr = paramString.split('&');
    const parametersMap = {};
    for (let i = 0; i < params_arr.length; i++) {
        let pair = params_arr[i].split('=');
        parametersMap[pair[0]] = pair[1];
    }
    return parametersMap;
}
//endregion

//region startup
// Sets the date range & firm based on the url
function applyUrlParameters() {
    isRestoringUrl = true;
    parameters = getParameters();
    hasSetFirmParameter = false;
    disablePadding = false;
    if ("startDate" in parameters || "endDate" in parameters) {
        let start = null;
        if ("startDate" in parameters) {
            start = new Date(parameters["startDate"]);
        }
        setRange(
            start,
            "endDate" in parameters ? new Date(parameters["endDate"]) :
                (endDate == null ? new Date() : endDate),
            true
        );
    } else {
        const range = setRangeToLastPeriod();
        setRange(
            range == null ? startDate : new Date(range[0]),
            range == null ? endDate : new Date(range[1]),
            true
        );
    }
    isRestoringUrl = false;
}

if (document.getElementById("dateRangeButton") != null) {
    loadApi(() => {
        applyUrlParameters();
        drawCharts();
    });

    // Back & forward buttons
    window.addEventListener('popstate', () => {
        if (apiIndex != null) {
            applyUrlParameters();
        }
    });
}

window.addEventListener('DOMContentLoaded', () => {
    const themeToggler = document.getElementById("theme-toggle");
    themeToggler.addEventListener("click", function(){
        // Delayed to make sure the theme has been set
        setTimeout(() => {
            const gridColor = theme === "dark" ? "#FFFFFF44" : "rgba(0,0,0,0.1)";
            if (generalChart != null) {
                generalChart.options.scales.x.grid.color = gridColor;
                generalChart.options.scales.y.grid.color = gridColor;
                generalChart.update('none');
            }
            [...firmSections.values()].flatMap(section => [section.trendChart, section.boxChart]).forEach(chart => {
                chart.options.scales.x.grid.color = gridColor;
                chart.options.scales.y.grid.color = gridColor;
                chart.update('none');
            });
            if (typeof drawPage === "function" && apiIndex != null) {
                drawPage();
            }
        }, 1);
    }, false);

    const firmSelector = document.getElementById('firmSelector');
    if (firmSelector != null) {
        firmSelector.addEventListener("change", function(){
            updateCharts();
            const firm = firmSelector.value === "" ? null : firmSelector.value;
            let newUrl = updateUrlParameter(
                window.location.href,
                "firm",
                firm
            );
            updateHistory({ firm: firm }, newUrl);
        }, false);
    }
});
//endregion