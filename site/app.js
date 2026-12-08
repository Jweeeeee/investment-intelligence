"use strict";

const find = (id) => document.getElementById(id);
const make = (tag, value, className) => {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
};
const formatTime = (value) => value.replace("T", " ").slice(0, 16);
const kinds = {alert: "重要事件", hotspot: "热点观察", morning: "盘前", close: "盘后", evening: "晚报", weekly: "周报"};
let reports = [];
let archiveLimit = 12;
let selected;

function sourceLink(url) {
  const link = make("a", "查看来源", "source");
  if (/^https:\/\/[a-z0-9.-]+\/[a-z0-9./_-]*$/i.test(url)) link.href = url;
  link.rel = "noopener noreferrer";
  return link;
}

function items(id, rows, render) {
  find(id).replaceChildren(...(rows.length ? rows.map(render) : [make("p", "暂无已发布数据", "muted")]));
}

function item(row) {
  const card = make("article", undefined, "item");
  if (row.time) card.append(make("time", formatTime(row.time)));
  card.append(make("strong", row.title));
  if (row.summary || row.reason) card.append(make("p", row.summary || row.reason));
  if (row.verify) card.append(make("p", "待验证 · " + row.verify));
  if (row.source) card.append(sourceLink(row.source));
  return card;
}

function chart(series) {
  const target = find("chart");
  const meta = find("chart-meta");
  target.replaceChildren();
  meta.replaceChildren();
  if (!series) {
    target.append(make("p", "暂无已发布序列", "muted"));
    return;
  }
  meta.append(document.createTextNode(series.unit + " · " + series.points.length + " 个观测点 · "), sourceLink(series.source));
  const svg = (tag, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const points = series.points;
  const values = points.map((point) => point[1]);
  const timestamps = points.map((point) => Date.parse(point[0].length === 7 ? point[0] + "-01" : point[0]));
  const low = Math.min(...values);
  const high = Math.max(...values);
  const padding = high === low ? Math.max(Math.abs(high) * .01, 1) : (high - low) * .12;
  const min = low - padding;
  const max = high + padding;
  const coordinates = points.map((point, index) => [
    65 + 415 * (timestamps[index] - timestamps[0]) / (timestamps[timestamps.length - 1] - timestamps[0]),
    146 - 118 * (point[1] - min) / (max - min),
  ]);
  const graph = svg("svg", {viewBox: "0 0 500 177", role: "img", "aria-label": series.title + "折线图"});
  const numeric = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 4});
  for (let i = 0; i <= 4; i += 1) {
    const y = 28 + 118 * i / 4;
    graph.append(svg("line", {x1: 65, y1: y, x2: 480, y2: y, class: "grid"}));
    const label = svg("text", {x: 0, y: y + 4, class: "tick"});
    label.textContent = numeric.format(max - (max - min) * i / 4);
    graph.append(label);
  }
  graph.append(svg("polyline", {points: coordinates.map((point) => point.join(",")).join(" "), class: "trendline"}));
  for (const [index, anchor] of [[0, "start"], [points.length - 1, "end"]]) {
    const label = svg("text", {x: coordinates[index][0], y: 168, class: "tick", "text-anchor": anchor});
    label.textContent = points[index][0];
    graph.append(label);
  }
  const guide = svg("line", {y1: 28, y2: 146, class: "guide"});
  const dot = svg("circle", {r: 4, class: "dot"});
  graph.append(guide, dot);
  const readout = make("p", "", "point");
  readout.setAttribute("aria-live", "polite");
  const range = make("input", undefined, "range");
  Object.assign(range, {type: "range", min: 0, max: points.length - 1, step: 1});
  range.setAttribute("aria-label", "查看日期和数值");
  function inspect(index) {
    const [x, y] = coordinates[index];
    guide.setAttribute("x1", x);
    guide.setAttribute("x2", x);
    dot.setAttribute("cx", x);
    dot.setAttribute("cy", y);
    range.value = index;
    const message = points[index][0] + " · " + numeric.format(values[index]) + " " + series.unit;
    if (readout.textContent !== message) readout.textContent = message;
    range.setAttribute("aria-valuetext", message);
  }
  function inspectPointer(event) {
    const box = graph.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width * 500;
    const closest = coordinates.reduce((best, coord, index) =>
      Math.abs(coord[0] - x) < Math.abs(coordinates[best][0] - x) ? index : best, 0);
    inspect(closest);
  }
  graph.addEventListener("pointerdown", inspectPointer);
  graph.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") inspectPointer(event);
  });
  range.addEventListener("input", () => inspect(Number(range.value)));
  target.append(graph, readout, range);
  inspect(points.length - 1);
}

function archive() {
  const query = find("search").value.trim().toLocaleLowerCase();
  const matching = reports.filter((report) =>
    [report.title, report.summary, report.created_at, kinds[report.kind]].join(" ").toLocaleLowerCase().includes(query));
  items("reports", matching.slice(0, archiveLimit), (report) => {
    const row = make("article", undefined, "item");
    const link = make("a", report.title);
    link.href = "#report-" + report.id;
    row.append(make("p", formatTime(report.created_at) + " · " + kinds[report.kind]), link);
    return row;
  });
  find("more").hidden = matching.length <= archiveLimit;
}

function showReport(scroll = false) {
  const id = location.hash.startsWith("#report-") ? location.hash.slice(8) : "";
  const report = reports.find((record) => record.id === id) || (id ? undefined : selected || reports[0]);
  find("stamp").textContent = report
    ? formatTime(report.created_at) + " 北京时间 · " + kinds[report.kind]
    : id ? "报告未找到" : "暂无公开报告";
  find("title").textContent = report ? report.title : "市场观察";
  find("summary").textContent = report ? report.summary : "";
  find("metrics").replaceChildren(...(report?.metrics || []).map((metric) => {
    const cell = make("article", undefined, "metric");
    cell.append(make("span", metric.label, "muted"), make("strong", metric.value), make("span", metric.as_of, "muted"));
    if (metric.source) cell.append(make("br"), sourceLink(metric.source));
    return cell;
  }));
  items("hotspots", report?.hotspots || [], item);
  items("events", [...(report?.events || [])].sort((a, b) => b.time.localeCompare(a.time)), item);
  items("calendar-items", [...(report?.calendar || [])].sort((a, b) => a.time.localeCompare(b.time)), item);
  const options = find("series");
  options.replaceChildren(...(report?.series || []).map((dataset) => make("option", dataset.title)));
  options.disabled = !options.length;
  options.onchange = () => chart(report.series[options.selectedIndex]);
  chart(report?.series[0]);
  if (report) selected = report;
  if (scroll && id) window.scrollTo(0, 0);
}

window.addEventListener("hashchange", () => {
  if (location.hash.startsWith("#report-")) showReport(true);
});
find("search").addEventListener("input", () => { archiveLimit = 12; archive(); });
find("more").addEventListener("click", () => { archiveLimit += 12; archive(); });

fetch("reports.json", {cache: "no-cache"})
  .then((response) => {
    if (!response.ok) throw new Error("report fetch failed");
    return response.json();
  })
  .then((data) => {
    if (data.version !== 1 || !Array.isArray(data.reports)) throw new Error("invalid reports");
    reports = data.reports;
    showReport();
    archive();
  })
  .catch(() => { find("stamp").textContent = "报告读取失败，请联网后刷新"; });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
