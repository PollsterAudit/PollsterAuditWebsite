// Shared between the pages that have their own charts, like the deep dive & simulator

const charts = {};

function getInk() {
    return theme === "dark" ?
        { text: "#dee2e6", muted: "#adb5bd", grid: "#FFFFFF22", zero: "#FFFFFF99", surface: "#212529", dim: "#ADB5BD55" } :
        { text: "#212529", muted: "#6c757d", grid: "#0000001A", zero: "#00000099", surface: "#ffffff", dim: "#6C757D55" };
}

// These can't be red or blue, since those would be seen as a party
function getChartColors() {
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
    const chart = charts[id];
    if (chart === undefined) {
        charts[id] = new Chart(canvas.getContext("2d"), config);
    } else {
        chart.data = config.data;
        chart.options = config.options;
        chart.update('none');
    }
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
