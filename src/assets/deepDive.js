// Draws the deep dive page. Uses the data from main.js, the statistics from stats.js, and charts.js

const minDriftPolls = 5;
const minMethodFirms = 2; // Otherwise it would only be the house effect of a single firm
const maxMatrixFirms = 15; // Any more than this isn't readable
const minStyleFirms = 4; // Otherwise the regions would be meaningless
const mapAxisSize = 56; // Pixels
const similarRange = 1; // Differences smaller than this many points are shown as being close to the other firms

let selectedParty = null;
let comparedFirm = null; // Uses the most different firm when it isn't set

//region helpers
// Charts that have a date axis, so that they follow the date range
function getDeepDiveTimeCharts() {
    return ["driftChart", "timelineChart"].filter(id => id in charts).map(id => charts[id]);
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

// The area of the bubble is based on the number of polls
function getBubbleSize(firm, firms, largest = 26) {
    const mostPolls = Math.max(...firms.map(other => other.polls.length));
    const scale = window.innerWidth < 768 ? 0.6 : 1;
    return Math.max(largest * scale * Math.sqrt(firm.polls.length / mostPolls), 7 * scale);
}

// E.x. Abacus Data shows the CPC 3.4 points higher than the other firms
function describeHouseEffect(firm, party) {
    const value = firm.houseEffects[party].value;
    const points = formatNumber(Math.abs(value));
    const text = points === formatNumber(0) ? deepDiveText.showsSame :
        value > 0 ? deepDiveText.showsHigher : deepDiveText.showsLower;
    return fillText(text, { firm: firm.name, party: getPartyLabel(party), points });
}

// Selects the firm when clicking on its point. The points need to have a firm
const selectOnClick = {
    onClick: (event, elements, chart) => {
        const firm = elements.length === 0 ? null : chart.data.datasets[elements[0].datasetIndex].data[elements[0].index].firm;
        if (firm) {
            selectFirm(firm.name);
        }
    },
    onHover: (event, elements) => {
        event.native.target.style.cursor = elements.length === 0 ? "" : "pointer";
    }
};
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
function getRadarLimit(firms, parties) {
    return Math.ceil(Math.max(...firms.flatMap(firm => parties.map(party => Math.abs(firm.houseEffects[party].value ?? 0))), 2));
}

// Compares the selected firm with another one
function drawRadarChart(firms, parties, selectedFirm, isAnimated) {
    const ink = getInk();
    const firm = firms.find(firm => firm.name === selectedFirm);
    const others = firms.map(other => ({ other, gap: other === firm ? null : getFirmGap(firm, other, parties) }))
        .filter(({ gap }) => gap !== null).sort((a, b) => b.gap - a.gap).map(({ other }) => other);
    document.getElementById("radarContent").classList.toggle("d-none", others.length === 0);
    document.getElementById("radarEmpty").classList.toggle("d-none", others.length !== 0);
    if (others.length === 0) {
        return;
    }
    const compared = others.find(other => other.name === comparedFirm) ?? others[0];
    const names = others.map(other => other.name);
    updateSelector("compareSelector", [...names].sort((a, b) => a.localeCompare(b)), name =>
        name === names[0] ? fillText(deepDiveText.mostDifferent, { firm: name }) : name, compared.name);

    // Only the parties that both of them have results for, since 0 would mean that it's the same as the other firms
    const shown = parties.filter(party => firm.houseEffects[party].value !== null && compared.houseEffects[party].value !== null);
    const getGap = party => Math.abs(firm.houseEffects[party].value - compared.houseEffects[party].value);
    const furthest = [...shown].sort((a, b) => getGap(b) - getGap(a))[0];
    document.getElementById("radarSummary").textContent = fillText(deepDiveText.radarSummary, {
        a: firm.name, b: compared.name, party: getPartyLabel(furthest), points: formatNumber(getGap(furthest))
    });

    const limit = getRadarLimit(firms, parties);
    const colors = getChartColors().versus;
    drawChart("radarChart", {
        type: "radar",
        data: {
            labels: shown.map(getPartyLabel),
            datasets: [firm, compared].map((firm, i) => ({
                label: firm.name,
                data: shown.map(party => firm.houseEffects[party].value),
                firm,
                borderColor: colors[i],
                backgroundColor: colors[i] + "40",
                pointBackgroundColor: colors[i],
                pointRadius: 5,
                pointHoverRadius: 7,
                borderWidth: 3
            })).concat({
                label: deepDiveText.otherFirms,
                data: shown.map(() => 0),
                borderColor: ink.text,
                borderDash: [4, 4],
                borderWidth: 2,
                backgroundColor: "transparent",
                pointRadius: 0,
                pointHitRadius: 0
            })
        },
        options: {
            interaction: { mode: "index", intersect: false },
            scales: {
                r: {
                    min: -limit,
                    max: limit,
                    ticks: { stepSize: limit / 2, color: ink.muted, backdropColor: "transparent", callback: value => value === limit ? formatDifference(value) : "" },
                    grid: { color: ink.grid },
                    angleLines: { color: ink.grid },
                    pointLabels: { color: ink.text, font: { size: 15, weight: "bold" } }
                }
            },
            plugins: {
                legend: { labels: { color: ink.text } },
                tooltip: {
                    filter: item => item.datasetIndex < 2,
                    callbacks: {
                        label: item => `${item.dataset.label}: ${formatHouseEffect(item.dataset.firm.houseEffects[shown[item.dataIndex]])}`
                    }
                }
            }
        }
    }, null, isAnimated);
}

/**
 * Compares how different a firm is with how much its results vary. <br>
 * The regions are split at the median, so they're only relative to the other firms
 */
function drawStyleChart(firms, parties, selectedFirm) {
    const ink = getInk();
    const { above, below, accent } = getChartColors();
    const points = firms.filter(firm => firm.spread.ratio !== null).sort((a, b) => b.polls.length - a.polls.length).map(firm => ({
        x: getMean(parties.map(party => firm.houseEffects[party].value).filter(hasValue).map(Math.abs)), y: firm.spread.ratio, firm
    })).map((point, i, points) => ({ ...point, r: getBubbleSize(point.firm, points.map(({ firm }) => firm)) }));
    document.getElementById("styleSection").classList.toggle("d-none", points.length < minStyleFirms);
    if (points.length < minStyleFirms) {
        return;
    }
    const isSelected = point => point.firm.name === selectedFirm;
    const splitX = getMedian(points.map(point => point.x)), splitY = getMedian(points.map(point => point.y));
    const maxX = Math.max(...points.map(point => point.x)) * 1.25;
    const values = points.map(point => point.y);
    const padding = Math.max((Math.max(...values) - Math.min(...values)) * 0.35, 0.2);
    const minY = Math.min(...values) - padding, maxY = Math.max(...values) + padding;

    drawChart("styleChart", {
        type: "bubble",
        data: {
            datasets: [{
                data: points,
                clip: false,
                backgroundColor: accent + "BB",
                borderColor: points.map(point => isSelected(point) ? ink.text : ink.surface),
                borderWidth: points.map(point => isSelected(point) ? 3 : 1),
                hoverRadius: 2
            }],
            regions: [
                { x: [0, splitX], y: [minY, splitY], color: `rgba(${below}, 0.2)`, alignY: "bottom", text: deepDiveText.styleSimilarSteady },
                { x: [splitX, maxX], y: [minY, splitY], color: accent + "2E", alignX: "right", alignY: "bottom", text: deepDiveText.styleDifferentSteady },
                { x: [0, splitX], y: [splitY, maxY], color: ink.region, text: deepDiveText.styleSimilarVaried },
                { x: [splitX, maxX], y: [splitY, maxY], color: `rgba(${above}, 0.2)`, alignX: "right", text: deepDiveText.styleDifferentVaried }
            ],
            labels: points.map((point, index) => ({ index, text: point.firm.name, isSelected: isSelected(point) }))
                .sort((a, b) => b.isSelected - a.isSelected)
        },
        options: {
            ...selectOnClick,
            scales: {
                x: {
                    min: 0, max: maxX,
                    title: { display: true, text: deepDiveText.styleX, color: ink.muted },
                    ticks: { color: ink.muted, includeBounds: false, callback: value => formatNumber(value) },
                    grid: { color: ink.grid }
                },
                y: {
                    min: minY, max: maxY,
                    title: { display: true, text: deepDiveText.styleY, color: ink.muted },
                    ticks: { color: ink.muted, includeBounds: false, callback: value => `${formatNumber(value)}×` },
                    grid: { color: ink.grid }
                }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    displayColors: false,
                    callbacks: {
                        title: items => items[0]?.raw.firm.name,
                        label: ({ raw: { x, y, firm } }) => [
                            fillText(deepDiveText.styleGap, { points: formatNumber(x) }),
                            fillText(deepDiveText.styleSpread, { ratio: formatNumber(y) }),
                            fillText(deepDiveText.totalPolls, { count: firm.polls.length })
                        ]
                    }
                }
            }
        },
        plugins: [annotationsPlugin]
    });
}

function createSvgElement(tag, attributes, children = []) {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
    element.append(...children);
    return element;
}

/**
 * Draws a small radar for each firm. The ring is what the other firms show, so anything outside of it is higher,
 * and anything missing from it is lower
 */
function drawFingerprints(firms, parties, selectedFirm) {
    const ink = getInk();
    const { above, below } = getChartColors();
    const limit = getRadarLimit(firms, parties);
    const radius = 50;
    const getPoint = (party, value) => {
        const angle = 2 * Math.PI * parties.indexOf(party) / parties.length;
        const distance = radius * (value + limit) / (2 * limit);
        return [Math.sin(angle) * distance, -Math.cos(angle) * distance].map(position => position.toFixed(1)).join(",");
    };

    const fingerprints = firms.map((firm, i) => {
        // Parties without a result are skipped, instead of looking like they're the same as the other firms
        const shown = parties.filter(party => firm.houseEffects[party].value !== null);
        if (shown.length < 3) {
            return null;
        }
        const ring = shown.map(party => getPoint(party, 0)).join(" ");
        const shape = shown.map(party => getPoint(party, firm.houseEffects[party].value)).join(" ");
        const clip = `fingerprint-ring-${i}`;
        const svg = createSvgElement("svg", { viewBox: "-68 -62 136 124", "aria-hidden": "true" }, [
            createSvgElement("clipPath", { id: clip }, [createSvgElement("polygon", { points: ring })]),
            ...shown.map(party => {
                const [x, y] = getPoint(party, limit).split(",");
                return createSvgElement("line", { x1: 0, y1: 0, x2: x, y2: y, stroke: ink.grid });
            }),
            createSvgElement("polygon", { points: shape, fill: `rgb(${above})` }),
            createSvgElement("polygon", { points: ring, fill: `rgb(${below})` }),
            createSvgElement("polygon", { points: shape, fill: ink.fingerprint, "clip-path": `url(#${clip})` }),
            createSvgElement("polygon", { points: ring, fill: "none", stroke: ink.text, "stroke-dasharray": "3 2" }),
            createSvgElement("polygon", { points: shape, fill: "none", stroke: ink.text, "stroke-width": 1.5, "stroke-linejoin": "round" }),
            ...shown.map(party => {
                const [x, y] = getPoint(party, limit * 1.2).split(",");
                const label = createSvgElement("text", {
                    x, y, fill: ink.muted, "font-size": 9, "text-anchor": "middle", "dominant-baseline": "middle"
                });
                label.textContent = getPartyLabel(party);
                return label;
            })
        ]);
        const button = createElement("button", {
            className: `fingerprint ${firm.name === selectedFirm ? "active" : ""}`,
            title: shown.map(party => `${getPartyLabel(party)} ${formatHouseEffect(firm.houseEffects[party])}`).join("\n")
        }, [svg, createElement("span", { text: firm.name })]);
        button.type = "button";
        button.setAttribute("aria-pressed", firm.name === selectedFirm);
        button.addEventListener("click", () => {
            selectFirm(firm.name);
            document.querySelector(".fingerprint.active")?.focus({ preventScroll: true }); // The buttons get recreated
        });
        return button;
    }).filter(button => button !== null);
    document.getElementById("fingerprintSection").classList.toggle("d-none", fingerprints.length === 0);
    document.getElementById("fingerprints").replaceChildren(...fingerprints);
}

// Lists the differences of the selected firm that are larger than their margin
function drawSummary(firm, parties) {
    const colors = getChartColors();
    const badges = parties.filter(party => isSignificant(firm.houseEffects[party]))
        .sort((a, b) => Math.abs(firm.houseEffects[b].value) - Math.abs(firm.houseEffects[a].value))
        .map(party => {
            const value = firm.houseEffects[party].value;
            const badge = createElement("span", { className: "difference-badge" }, [
                createElement("strong", { text: getPartyLabel(party) }),
                ` ${value > 0 ? "▲" : "▼"} ` + fillText(value > 0 ? deepDiveText.higher : deepDiveText.lower, {
                    points: formatNumber(Math.abs(value))
                })
            ]);
            badge.style.backgroundColor = `rgba(${value > 0 ? colors.above : colors.below}, 0.3)`;
            return badge;
        });
    document.getElementById("firmSummary").replaceChildren(
        ...(badges.length === 0 ? [deepDiveText.nothingSignificant] : badges)
    );
}

// Places the firms based on how they show the 2 leading parties
function drawMapChart(firms, parties, leadingParties, selectedFirm) {
    const ink = getInk();
    // Always uses the same order, so that the axes don't swap when another party takes the lead
    const [yParty, xParty] = parties.filter(party => leadingParties.includes(party));
    const shown = firms.filter(firm => firm.houseEffects[xParty].value !== null && firm.houseEffects[yParty].value !== null)
        .sort((a, b) => b.polls.length - a.polls.length); // Smaller bubbles are drawn on top
    document.getElementById("mapSection").classList.toggle("d-none", shown.length === 0);
    if (shown.length === 0) {
        return;
    }
    const points = shown.map(firm => ({
        x: firm.houseEffects[xParty].value, y: firm.houseEffects[yParty].value, r: getBubbleSize(firm, shown), firm
    }));
    const limit = Math.ceil(Math.max(...points.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)]), 2) + 0.3);
    const xColor = getPartyColor(xParty), yColor = getPartyColor(yParty);
    const getColor = ({ x, y }) => x < 0 && y > 0 ? yColor : x > 0 && y < 0 ? xColor : ink.muted;
    const isFilled = firm => isSignificant(firm.houseEffects[xParty]) || isSignificant(firm.houseEffects[yParty]);
    const selected = points.find(point => point.firm.name === selectedFirm);
    const names = { x: getPartyLabel(xParty), y: getPartyLabel(yParty) };
    const colors = points.map(getColor);

    // Both axes need to be the same length, otherwise the differences of one party would look larger than the other's
    const getMapScale = party => {
        const scale = getDifferenceScale(ink, fillText(deepDiveText.mapAxis, { party }));
        return {
            ...scale, min: -limit, max: limit,
            ticks: { ...scale.ticks, stepSize: limit > 4 ? 2 : 1, includeBounds: false, maxRotation: 0 },
            afterFit: axis => { axis[axis.isHorizontal() ? "height" : "width"] = mapAxisSize; }
        };
    };

    drawChart("mapChart", {
        type: "bubble",
        data: {
            datasets: [{
                data: points,
                clip: false,
                backgroundColor: points.map((point, i) => isFilled(point.firm) ? colors[i] + "CC" : ink.surface),
                borderColor: points.map((point, i) => point === selected ? ink.text : isFilled(point.firm) ? ink.surface : colors[i]),
                borderWidth: points.map(point => point === selected ? 3 : isFilled(point.firm) ? 1 : 2),
                hoverRadius: 2
            }],
            regions: [
                { x: [-limit, 0], y: [0, limit], color: yColor + "40", text: fillText(deepDiveText.mapOne, { higher: names.y, lower: names.x }) },
                { x: [0, limit], y: [-limit, 0], color: xColor + "40", alignX: "right", alignY: "bottom",
                    text: fillText(deepDiveText.mapOne, { higher: names.x, lower: names.y }) },
                { x: [0, limit], y: [0, limit], color: ink.region, alignX: "right", text: deepDiveText.mapBothHigher },
                { x: [-limit, 0], y: [-limit, 0], color: ink.region, alignY: "bottom", text: deepDiveText.mapBothLower },
                { x: [-similarRange, similarRange], y: [-similarRange, similarRange], color: ink.region, isBox: true }
            ],
            labels: points.map((point, index) => ({ index, text: point.firm.name, isSelected: point === selected }))
                // Firms that are further away are more important
                .sort((a, b) => b.isSelected - a.isSelected ||
                    Math.hypot(points[b.index].x, points[b.index].y) - Math.hypot(points[a.index].x, points[a.index].y)),
            crosshair: selected && {
                x: selected.x, y: selected.y,
                xMargin: selected.firm.houseEffects[xParty].margin, yMargin: selected.firm.houseEffects[yParty].margin
            }
        },
        options: {
            ...selectOnClick,
            scales: {
                x: getMapScale(names.x),
                y: getMapScale(names.y)
            },
            layout: { autoPadding: false, padding: { top: 24, right: 24 } },
            plugins: {
                legend: { display: false },
                tooltip: {
                    displayColors: false,
                    callbacks: {
                        title: items => items[0]?.raw.firm.name,
                        label: ({ raw: { firm } }) => [
                            describeHouseEffect(firm, yParty), describeHouseEffect(firm, xParty),
                            isFilled(firm) ? deepDiveText.significant : deepDiveText.notSignificant,
                            fillText(deepDiveText.totalPolls, { count: firm.polls.length })
                        ]
                    }
                }
            }
        },
        plugins: [annotationsPlugin]
    });
}

// Shows every firm for every party, with a line that follows the selected firm
function drawPartiesChart(firms, parties, selectedFirm) {
    const ink = getInk();
    const { above, below } = getChartColors();
    const values = firms.flatMap(firm => parties.map(party => firm.houseEffects[party].value)).filter(hasValue);
    const limit = Math.ceil(Math.max(...values.map(Math.abs), 2) + 0.5);

    // Bubbles that would overlap are moved to the side
    const offsets = [0, 0.13, -0.13, 0.26, -0.26, 0.39, -0.39];
    const points = parties.flatMap((party, column) => {
        const selectedY = firms.find(firm => firm.name === selectedFirm).houseEffects[party].value;
        const placed = selectedY === null ? [] : [{ offset: 0, y: selectedY }];
        return firms.filter(firm => firm.houseEffects[party].value !== null).map(firm => {
            const y = firm.houseEffects[party].value;
            // The selected firm is always in the middle, so that its line is easier to follow
            const isFree = offset => !placed.some(other => Math.abs(other.offset - offset) < 0.1 && Math.abs(other.y - y) < limit / 14);
            const offset = firm.name === selectedFirm ? 0 : offsets.find(isFree) ?? 0;
            placed.push({ offset, y });
            return { x: column + offset, y, r: getBubbleSize(firm, firms, 13), firm, party };
        });
    });
    const isSelected = point => point.firm.name === selectedFirm;
    const isFilled = point => isSignificant(point.firm.houseEffects[point.party]);

    const labels = parties.flatMap(party => {
        const sorted = points.map((point, index) => ({ ...point, index }))
            .filter(point => point.party === party && isFilled(point)).sort((a, b) => b.y - a.y);
        const highest = sorted[0], lowest = sorted[sorted.length - 1];
        return [...new Set([highest?.y > 0 ? highest : null, lowest?.y < 0 ? lowest : null])].filter(point => point !== null);
    }).map(point => ({ index: point.index, text: point.firm.name }));

    drawChart("partiesChart", {
        type: "bubble",
        data: {
            datasets: [{
                data: points,
                clip: false,
                backgroundColor: points.map(point => isFilled(point) ? getPartyColor(point.party) + (isSelected(point) ? "" : "99") : ink.surface),
                borderColor: points.map(point => isSelected(point) ? ink.text : getPartyColor(point.party)),
                borderWidth: points.map(point => isSelected(point) ? 3 : isFilled(point) ? 0 : 1.5),
                hoverRadius: 2
            }, {
                type: "line",
                data: points.filter(isSelected).map(({ x, y }) => ({ x, y })),
                borderColor: ink.text,
                borderWidth: 2,
                borderDash: [2, 4],
                pointRadius: 0,
                pointHitRadius: 0,
                order: 1 // Behind the bubbles
            }],
            regions: [
                { x: [-0.5, parties.length - 0.5], y: [similarRange, limit], color: `rgba(${above}, 0.16)`, text: deepDiveText.regionHigher },
                { x: [-0.5, parties.length - 0.5], y: [-similarRange, similarRange], color: ink.region },
                { x: [-0.5, parties.length - 0.5], y: [-limit, -similarRange], color: `rgba(${below}, 0.16)`, alignY: "bottom", text: deepDiveText.regionLower }
            ],
            labels
        },
        options: {
            ...selectOnClick,
            scales: {
                x: {
                    type: "linear",
                    min: -0.5,
                    max: parties.length - 0.5,
                    afterBuildTicks: axis => { axis.ticks = parties.map((party, value) => ({ value })); },
                    ticks: { color: ink.text, font: { size: 14, weight: "bold" }, callback: value => getPartyLabel(parties[value]) },
                    grid: { display: false }
                },
                y: { ...getDifferenceScale(ink, deepDiveText.pointsDifference), min: -limit, max: limit }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    displayColors: false,
                    filter: item => item.datasetIndex === 0,
                    callbacks: {
                        title: items => items[0]?.raw.firm.name,
                        label: ({ raw: { firm, party } }) => [
                            describeHouseEffect(firm, party),
                            isSignificant(firm.houseEffects[party]) ? deepDiveText.significant : deepDiveText.notSignificant
                        ]
                    }
                }
            }
        },
        plugins: [annotationsPlugin]
    });
}

function drawHouseEffectTable(firms, parties, leadingParties, selectedFirm) {
    const colors = getChartColors();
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
    const accent = getChartColors().accent;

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
    const colors = getChartColors().methods;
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
    const accent = getChartColors().accent;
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
    const accent = getChartColors().accent;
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

let lastSelection = null;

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
            firm: selectedFirm, party: selectedParty, first: leadingParties[0], second: leadingParties[1],
            range: similarRange
        });
    });
    const excluded = allFirms.filter(firm => !firms.includes(firm)).map(firm => firm.name);
    document.getElementById("excludedFirms").textContent = excluded.length === 0 ? "" :
        fillText(deepDiveText.excluded, { firms: excluded.join(", ") });

    // Moving to another shape makes the difference easier to see, but it can't keep up when the dates are being changed
    const selection = `${selectedFirm}/${comparedFirm}`;
    const isAnimated = selection !== lastSelection && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    lastSelection = selection;

    const loadedData = generateDataset();
    drawSummary(firms.find(firm => firm.name === selectedFirm), parties);
    drawMapChart(firms, parties, leadingParties, selectedFirm);
    drawPartiesChart(firms, parties, selectedFirm);
    drawRadarChart(firms, parties, selectedFirm, isAnimated);
    drawFingerprints(firms, parties, selectedFirm);
    drawStyleChart(firms, parties, selectedFirm);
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
    document.getElementById("compareSelector").addEventListener("change", event => {
        comparedFirm = event.target.value;
        drawDeepDive();
    });
    document.getElementById("partySelector").addEventListener("change", event => {
        selectedParty = event.target.value;
        drawDeepDive();
        updateHistory({ party: selectedParty }, updateUrlParameter(window.location.href, "party", selectedParty));
    });
});
//endregion
