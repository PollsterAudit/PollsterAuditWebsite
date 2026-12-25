// Shared between the pages that have their own charts, like the deep dive & simulator

const charts = {};

function getInk() {
    return theme === "dark" ?
        { text: "#dee2e6", muted: "#adb5bd", grid: "#FFFFFF22", zero: "#FFFFFF99", surface: "#212529", dim: "#ADB5BD55", region: "#ADB5BD14", fingerprint: "#495057" } :
        { text: "#212529", muted: "#6c757d", grid: "#0000001A", zero: "#00000099", surface: "#ffffff", dim: "#6C757D55", region: "#6C757D14", fingerprint: "#dee2e6" };
}

// These can't be red or blue, since those would be seen as a party
function getChartColors() {
    return theme === "dark" ?
        { above: "217, 131, 36", below: "31, 163, 150", accent: "#338ced", methods: ["#338ced", "#e76624", "#00a888"], versus: ["#338ced", "#e76624"] } :
        { above: "184, 101, 10", below: "0, 145, 127", accent: "#257de0", methods: ["#257de0", "#f47230", "#00b894"], versus: ["#257de0", "#f47230"] };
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
function drawChart(id, config, height = null, isAnimated = false) {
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
    const chart = charts[id];
    if (chart === undefined) {
        charts[id] = new Chart(canvas.getContext("2d"), config);
    } else {
        chart.data = config.data;
        chart.options = config.options;
        chart.update(isAnimated ? undefined : 'none');
    }
}

function getDifferenceScale(ink, title) {
    return {
        title: { display: true, text: title, color: ink.muted },
        ticks: { color: ink.muted, callback: value => formatDifference(value) },
        grid: { color: context => context.tick?.value === 0 ? ink.zero : ink.grid }
    };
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

//region selection
// Uses the 2 parties with the most support
function getLeadingParties(data, parties) {
    const support = party => getMean(data.map(poll => poll[party]).filter(hasValue));
    return [...parties].sort((a, b) => support(b) - support(a)).slice(0, 2);
}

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

//region annotations
function getOverlap(a, b) {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function wrapText(ctx, text, maxWidth) {
    const lines = [];
    for (const word of text.split(" ")) {
        const line = lines.length === 0 ? word : `${lines[lines.length - 1]} ${word}`;
        if (lines.length === 0 || ctx.measureText(line).width > maxWidth) {
            lines.push(word);
        } else {
            lines[lines.length - 1] = line;
        }
    }
    return lines;
}

/**
 * Draws coloured regions behind a chart, and the names of its points on top. <br>
 * Everything is read from the chart's data, since drawChart() replaces it: <br>
 * - `regions`: `{ x: [min, max], y: [min, max], color, text, alignX, alignY, isBox }` <br>
 * - `labels`: `{ index, text, isSelected, maxWidth }` for points in the first dataset, the most important ones first <br>
 * - `crosshair`: `{ x, y, xMargin, yMargin }` <br>
 * Labels that don't fit are left out, the tooltips still have them
 */
const annotationsPlugin = {
    id: "annotations",
    beforeDraw(chart) {
        const { ctx, chartArea, scales: { x, y } } = chart;
        const ink = getInk();
        ctx.save();
        ctx.beginPath();
        ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
        ctx.clip();
        for (const region of chart.data.regions ?? []) {
            const [left, right] = region.x.map(value => x.getPixelForValue(value));
            const [bottom, top] = region.y.map(value => y.getPixelForValue(value));
            if (region.isBox) { // Drawn over the other regions
                ctx.fillStyle = ink.surface;
                ctx.fillRect(left, top, right - left, bottom - top);
            }
            ctx.fillStyle = region.color;
            ctx.fillRect(left, top, right - left, bottom - top);
            if (region.isBox) {
                ctx.strokeStyle = ink.muted;
                ctx.setLineDash([4, 4]);
                ctx.strokeRect(left, top, right - left, bottom - top);
                ctx.setLineDash([]);
            }
        }
        ctx.restore();
    },
    beforeDatasetsDraw(chart) {
        const { ctx, chartArea, scales: { x, y } } = chart;
        const ink = getInk();
        chart.regionTexts = [];
        ctx.save();
        for (const { x: xRange, y: yRange, text, alignX = "left", alignY = "top" } of chart.data.regions ?? []) {
            if (!text) {
                continue;
            }
            const [left, right] = xRange.map(value => Math.min(Math.max(x.getPixelForValue(value), chartArea.left), chartArea.right));
            const [bottom, top] = yRange.map(value => Math.min(Math.max(y.getPixelForValue(value), chartArea.top), chartArea.bottom));
            ctx.font = `600 13px ${Chart.defaults.font.family}`;
            ctx.fillStyle = ink.muted;
            ctx.textAlign = alignX;
            ctx.textBaseline = "top";
            const lines = wrapText(ctx, text, right - left - 16);
            const width = Math.max(...lines.map(line => ctx.measureText(line).width));
            const height = lines.length * 15;
            const textX = { left: left + 8, center: (left + right) / 2, right: right - 8 }[alignX];
            const textY = alignY === "top" ? top + 8 : bottom - 6 - height;
            lines.forEach((line, i) => ctx.fillText(line, textX, textY + i * 15));
            const boxLeft = { left: textX, center: textX - width / 2, right: textX - width }[alignX];
            chart.regionTexts.push({ left: boxLeft, right: boxLeft + width, top: textY, bottom: textY + height });
        }

        const crosshair = chart.data.crosshair;
        if (crosshair) {
            ctx.strokeStyle = ink.text;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
            ctx.clip();
            ctx.beginPath();
            const pointX = x.getPixelForValue(crosshair.x), pointY = y.getPixelForValue(crosshair.y);
            if (crosshair.xMargin !== null) {
                ctx.moveTo(x.getPixelForValue(crosshair.x - crosshair.xMargin), pointY);
                ctx.lineTo(x.getPixelForValue(crosshair.x + crosshair.xMargin), pointY);
            }
            if (crosshair.yMargin !== null) {
                ctx.moveTo(pointX, y.getPixelForValue(crosshair.y - crosshair.yMargin));
                ctx.lineTo(pointX, y.getPixelForValue(crosshair.y + crosshair.yMargin));
            }
            ctx.stroke();
        }
        ctx.restore();
    },
    afterDatasetsDraw(chart) {
        const { ctx, chartArea } = chart;
        const ink = getInk();
        const elements = chart.getDatasetMeta(0).data;
        const taken = [
            ...chart.regionTexts,
            ...elements.map(({ x, y, options: { radius } }) => (
                { left: x - radius, right: x + radius, top: y - radius, bottom: y + radius }
            ))
        ];
        ctx.save();
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.lineJoin = "round";
        for (const { index, text, isSelected, maxWidth = Infinity } of chart.data.labels ?? []) {
            const element = elements[index];
            if (!element) {
                continue;
            }
            const { x, y, options: { radius } } = element;
            ctx.font = `${isSelected ? "bold 15px" : "13px"} ${Chart.defaults.font.family}`;
            const width = ctx.measureText(text).width;
            if (width > maxWidth) {
                continue;
            }
            const gap = radius + 5;
            const beside = [[x + gap, y], [x - gap - width, y]];
            const above = [[x - width / 2, y - gap - 7], [x - width / 2, y + gap + 7]];
            // The lines of the crosshair are beside the selected point
            const box = (isSelected ? [
                [x + gap, y - 14], [x + gap, y + 14], [x - gap - width, y - 14], [x - gap - width, y + 14], ...above
            ] : [...beside, ...above]).map(([left, middle]) => ({ left, right: left + width, top: middle - 8, bottom: middle + 8, middle })).find(box =>
                box.left >= chartArea.left && box.right <= chartArea.right &&
                box.top >= chartArea.top && box.bottom <= chartArea.bottom &&
                !taken.some(other => getOverlap(box, other))
            );
            if (!box) {
                continue;
            }
            taken.push(box);
            ctx.strokeStyle = ink.surface;
            ctx.lineWidth = 3;
            ctx.strokeText(text, box.left, box.middle);
            ctx.fillStyle = ink.text;
            ctx.fillText(text, box.left, box.middle);
        }
        ctx.restore();
    }
};
//endregion
