import {
  GridState,
  NAV_STATUS,
  NAV_STATUS_LABEL,
  FLAGS,
  findPingIndex,
  lowerBound,
  formatUtc,
  formatClock,
  buildEventsCsv,
  buildGapsGeoJsonText,
  buildSummaryText,
  buildDepthGeoTiff,
  buildSurveyQaReport,
  keyboardAction,
} from "./core.js";
import { MapView } from "./map.js";
import { ProfileView } from "./profile.js";
import { TimelineView } from "./timeline.js";
import { Terrain3DView } from "./terrain3d.js";

const $ = (id) => document.getElementById(id);

const mapView = new MapView($("map"), $("map-tooltip"));
const profileView = new ProfileView($("profile"));
const terrainView = new Terrain3DView($("terrain3d"));
const timelineView = new TimelineView($("timeline"), {
  onSeek: (ms) => handleTimelineSeek(ms),
  onEventClick: (evt) => {
    if (!data) return;
    const index = data.events.findIndex((e) => e.id === evt.id);
    if (index >= 0) selectEvent(index);
  },
});

let worker = null;
let nextRequestId = 1;
const pendingRequests = new Map();

let data = null;
let state = null;
let mode = "raw";
let layer = "depth";
let currentTimeMs = 0;
let currentPing = -1;
let selectedBeam = -1;
let activeEvent = null;
let playing = false;
let speed = 10;
let lastFrameTs = 0;
let rafId = 0;
let timeStart = 0;
let timeEnd = 1;
let currentFiles = null;
let sourceLines = { nav: [], beams: [], area: [], config: [] };
let loadToken = 0;
let toastTimer = 0;
let importMode = "survey";
let viewMode = "2d";
let qaTab = "beams";

const demoPromises = {
  faulty: fetchDemoFiles("faulty"),
  clean: fetchDemoFiles("clean"),
  realCatalog: fetchRealCatalog(),
};
const demoCache = { faulty: null, clean: null };
const realCatalog = new Map();

let resolveReady;
let rejectReady;
const readyPromise = new Promise((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});

window.addEventListener("unhandledrejection", (event) => {
  if (event.reason) console.error(event.reason);
});

/* ------------------------------------------------------------------ */
/* Worker and loading                                                  */
/* ------------------------------------------------------------------ */

function initWorker() {
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (event) => {
    const message = event.data;
    if (!message || message.id === undefined) return;
    const pending = pendingRequests.get(message.id);
    if (!pending) return;
    pendingRequests.delete(message.id);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error || "Processing failed."));
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || "Web Worker failed.");
    for (const pending of pendingRequests.values()) pending.reject(error);
    pendingRequests.clear();
  };
}

function processInWorker(files, options, kind = "survey") {
  return new Promise((resolve, reject) => {
    const id = nextRequestId++;
    pendingRequests.set(id, { resolve, reject });
    worker.postMessage({ type: "process", id, kind, files, options });
  });
}

async function fetchDemoFiles(dataset) {
  const names = {
    nav: "nav.csv",
    beams: "beams.csv",
    area: "area.geojson",
    config: "config.json",
  };
  const entries = await Promise.all(
    Object.entries(names).map(async ([key, fileName]) => {
      const url = `./demo/${dataset}/${fileName}`;
      const response = await fetch(url, { cache: "force-cache" });
      if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status}).`);
      return [key, { name: fileName, text: await response.text() }];
    })
  );
  return Object.fromEntries(entries);
}

async function fetchRealCatalog() {
  const manifestResponse = await fetch("./real-data/manifest.json", { cache: "force-cache" });
  if (!manifestResponse.ok) {
    throw new Error(`Could not load real-data manifest (HTTP ${manifestResponse.status}).`);
  }
  const manifest = await manifestResponse.json();
  const entries = await Promise.all(
    (manifest.datasets || []).map(async (entry) => {
      const base = `./real-data/${entry.directory}/`;
      const load = async (fileName) => {
        const url = `${base}${fileName}`;
        const response = await fetch(url, { cache: "force-cache" });
        if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status}).`);
        return response.text();
      };
      const [beamsText, areaText, configText, provenanceText] = await Promise.all([
        load(entry.beams),
        load(entry.area),
        load(entry.config),
        load(entry.provenance),
      ]);
      const key = `real:${entry.id}`;
      return {
        key,
        label: entry.label,
        directory: entry.directory,
        files: {
          beams: { name: entry.beams, text: beamsText },
          area: { name: entry.area, text: areaText },
          config: { name: entry.config, text: configText },
        },
        provenance: JSON.parse(provenanceText),
      };
    })
  );
  return entries;
}

function splitSource(text) {
  return (text || "").split(/\r\n|\n|\r/);
}

function setSourceFiles(files) {
  currentFiles = files;
  sourceLines = {
    nav: splitSource(files.nav?.text),
    beams: splitSource(files.beams?.text),
    area: splitSource(files.area?.text),
    config: splitSource(files.config?.text),
  };
}

function computeTimeRange(processed) {
  let min = Infinity;
  let max = -Infinity;
  const include = (value) => {
    if (!Number.isFinite(value)) return;
    if (value < min) min = value;
    if (value > max) max = value;
  };
  if (processed.nav.count > 0) {
    include(processed.nav.timeMs[0]);
    include(processed.nav.timeMs[processed.nav.count - 1]);
  }
  if (processed.pings.count > 0) {
    include(processed.pings.timeMs[0]);
    include(processed.pings.timeMs[processed.pings.count - 1]);
  }
  for (const event of processed.events) {
    include(event.startMs);
    include(event.endMs);
    include(event.focusMs);
  }
  if (!Number.isFinite(min)) return { start: 0, end: 1000 };
  let start = Math.floor(min / 1000) * 1000;
  let end = Math.ceil(max / 1000) * 1000;
  if (end <= start) end = start + 1000;
  return { start, end };
}

async function loadFiles(files, options) {
  const token = ++loadToken;
  pausePlayback(true);
  showLoading(options.dataset === "local" ? "Processing local survey…" : `Loading ${options.label}…`);
  try {
    const result = await processInWorker(
      files,
      {
        synthetic: options.synthetic,
        dataset: options.dataset,
        provenance: options.provenance || null,
      },
      options.kind || "survey"
    );
    if (token !== loadToken) return;
    applyResult(result, files, options);
  } catch (error) {
    if (token === loadToken) {
      showToast(error.message || String(error), true);
      console.error(error);
    }
  } finally {
    if (token === loadToken) hideLoading();
  }
}

function applyResult(result, files, options) {
  data = result;
  setSourceFiles(files);
  const range = computeTimeRange(data);
  timeStart = range.start;
  timeEnd = range.end;
  mode = "raw";
  layer = "depth";
  playing = false;
  activeEvent = null;
  selectedBeam = -1;
  currentTimeMs = timeStart;
  state = new GridState(data, mode);
  currentPing = findPingIndex(data.pings.timeMs, currentTimeMs);
  state.rebuild(currentPing);

  mapView.setData(data);
  profileView.setData(data);
  timelineView.setData(data);
  timelineView.setRange(timeStart, timeEnd);
  timelineView.setActiveEvent(null);
  terrainView.data = data;
  terrainView.state = state;
  terrainView.mode = mode;
  terrainView.exaggeration = terrainView.autoExaggeration(data);
  $("z-exag").value = String(terrainView.exaggeration);
  $("z-exag-value").textContent = String(terrainView.exaggeration);
  applyViewModeUI();

  updateDatasetUI(options);
  renderIssueList();
  renderJournal();
  syncControls();
  renderEverything();
  if ($("qa-dialog").open) renderQaDialog();
}

/* ------------------------------------------------------------------ */
/* Replay state and rendering                                          */
/* ------------------------------------------------------------------ */

function seekTo(timeMs, options = {}) {
  if (!data) return false;
  const fromPlayback = options.fromPlayback === true;
  const clamped = Math.max(timeStart, Math.min(timeEnd, timeMs));
  currentTimeMs = clamped;
  const nextPing = findPingIndex(data.pings.timeMs, currentTimeMs);
  let pingChanged = nextPing !== currentPing;
  if (pingChanged) {
    if (fromPlayback) state.advanceTo(nextPing);
    else state.rebuild(nextPing);
    currentPing = nextPing;
  } else if (!fromPlayback && state.pingIndex !== nextPing) {
    state.rebuild(nextPing);
    pingChanged = true;
  }
  if (options.render !== false) {
    if (fromPlayback) {
      if (pingChanged) renderStaticPanels();
      renderFrame();
    } else {
      renderEverything();
    }
  }
  return pingChanged;
}

function renderFrame() {
  if (!data) return;
  if (viewMode === "3d") {
    terrainView.data = data;
    terrainView.state = state;
    terrainView.mode = mode;
    terrainView.render();
  } else {
    mapView.update({
      state,
      mode,
      layer,
      currentTimeMs,
      pingIndex: currentPing,
      selectedBeam,
      activeEvent,
    });
    mapView.render();
  }
  timelineView.setTime(currentTimeMs);
  timelineView.setActiveEvent(activeEvent ? activeEvent.id : null);
  timelineView.render();
  updateStatus();
}

function renderStaticPanels() {
  if (!data) return;
  profileView.update({
    pingIndex: currentPing,
    selectedBeam,
    mode,
    activeEvent,
  });
  profileView.render();
  updateProfileSubtitle();
  updateInspector();
}

function renderEverything() {
  if (!data) return;
  renderFrame();
  renderStaticPanels();
  updateLegend();
  syncControls();
  updateIssueActive();
}

function startPlayback() {
  if (!data) return;
  if (currentTimeMs >= timeEnd - 1) {
    seekTo(timeStart, { render: false });
  }
  activeEvent = null;
  selectedBeam = -1;
  playing = true;
  lastFrameTs = performance.now();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(playbackFrame);
  timelineView.setActiveEvent(null);
  syncControls();
  renderEverything();
}

function pausePlayback(silent = false) {
  if (!playing) return;
  playing = false;
  cancelAnimationFrame(rafId);
  rafId = 0;
  if (!silent) syncControls();
}

function togglePlayback() {
  if (!data) return;
  if (playing) {
    pausePlayback();
    renderFrame();
  } else {
    startPlayback();
  }
}

function playbackFrame(now) {
  if (!playing || !data) return;
  const dt = Math.min(250, Math.max(0, now - lastFrameTs));
  lastFrameTs = now;
  const nextTime = currentTimeMs + dt * speed;
  if (nextTime >= timeEnd) {
    seekTo(timeEnd, { fromPlayback: true, render: false });
    playing = false;
    rafId = 0;
    syncControls();
    renderEverything();
    return;
  }
  const pingBefore = currentPing;
  seekTo(nextTime, { fromPlayback: true, render: false });
  if (currentPing !== pingBefore) {
    renderStaticPanels();
  }
  renderFrame();
  rafId = requestAnimationFrame(playbackFrame);
}

function handleTimelineSeek(ms) {
  if (!data) return;
  pausePlayback();
  activeEvent = null;
  selectedBeam = -1;
  timelineView.setActiveEvent(null);
  seekTo(ms);
  renderIssueList();
}

function stepPing(delta) {
  if (!data || data.pings.count === 0) return;
  pausePlayback();
  activeEvent = null;
  selectedBeam = -1;
  let target = currentPing < 0 ? 0 : currentPing + delta;
  if (currentPing < 0 && delta < 0) target = 0;
  target = Math.max(0, Math.min(data.pings.count - 1, target));
  seekTo(data.pings.timeMs[target]);
  renderIssueList();
}

function selectEvent(index) {
  if (!data || index < 0 || index >= data.events.length) return;
  pausePlayback();
  const event = data.events[index];
  activeEvent = event;
  selectedBeam = event.beamIndex !== null && event.beamIndex !== undefined ? event.beamIndex : -1;
  seekTo(event.focusMs);
  timelineView.setActiveEvent(event.id);
  timelineView.render();
  updateIssueActive();
  const item = document.querySelector(`.issue-item[data-index="${index}"]`);
  if (item) item.scrollIntoView({ block: "nearest" });
}

function nextIssue() {
  if (!data || data.events.length === 0) return;
  const currentIndex = activeEvent ? data.events.findIndex((e) => e.id === activeEvent.id) : -1;
  let next = 0;
  if (currentIndex >= 0) {
    next = (currentIndex + 1) % data.events.length;
  } else {
    const found = data.events.findIndex((e) => e.focusMs >= currentTimeMs - 1);
    next = found >= 0 ? found : 0;
  }
  selectEvent(next);
}

function handleMapClick(event) {
  if (!data) return;
  const beam = mapView.hitTestBeam(event.clientX, event.clientY);
  if (beam < 0) return;
  pausePlayback();
  const pingIndex = data.beams.pingIndex[beam];
  activeEvent =
    data.events.find(
      (e) => e.type === "SUSPECT_DEPTH" && e.beamIndex === beam
    ) || null;
  selectedBeam = beam;
  seekTo(data.pings.timeMs[pingIndex]);
  timelineView.setActiveEvent(activeEvent ? activeEvent.id : null);
  timelineView.render();
  updateIssueActive();
}

function handleProfileClick(event) {
  if (!data || currentPing < 0) return;
  const beam = profileView.hitTestBeam(event.clientX, event.clientY);
  if (beam < 0) return;
  pausePlayback();
  selectedBeam = beam;
  if (activeEvent && !(activeEvent.type === "SUSPECT_DEPTH" && activeEvent.beamIndex === beam)) {
    activeEvent = null;
  }
  timelineView.setActiveEvent(activeEvent ? activeEvent.id : null);
  timelineView.render();
  renderEverything();
}

function setMode(nextMode) {
  if (!data) return;
  mode = nextMode === "reviewed" ? "reviewed" : "raw";
  const ping = currentPing;
  state.setMode(mode);
  if (state.pingIndex !== ping) state.rebuild(ping);
  terrainView.mode = mode;
  if ($("qa-dialog").open) renderQaDialog();
  renderEverything();
}

function setLayer(nextLayer) {
  layer = ["depth", "count", "density", "gaps", "overlap"].includes(nextLayer)
    ? nextLayer
    : "depth";
  if (viewMode !== "2d") {
    viewMode = "2d";
    applyViewModeUI();
  }
  syncControls();
  if (!data) return;
  mapView.update({ layer });
  updateLegend();
  renderFrame();
}

function applyViewModeUI() {
  const is3d = viewMode === "3d";
  $("map").classList.toggle("hidden", is3d);
  $("terrain3d").classList.toggle("hidden", !is3d);
  $("terrain3d-controls").classList.toggle("hidden", !is3d);
  $("map-tooltip").classList.remove("visible");
  if (is3d) $("overlap-note").classList.add("hidden");
  document.querySelectorAll("#view-switch button").forEach((button) => {
    const active = button.dataset.view === viewMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function setViewMode(nextMode) {
  viewMode = nextMode === "3d" ? "3d" : "2d";
  applyViewModeUI();
  if (data) renderEverything();
}

function setSpeed(nextSpeed) {
  const parsed = Number(nextSpeed);
  speed = [1, 10, 50].includes(parsed) ? parsed : 10;
  syncControls();
}

/* ------------------------------------------------------------------ */
/* Panels                                                              */
/* ------------------------------------------------------------------ */

function updateStatus() {
  if (!data) return;
  $("state-utc").textContent = `${formatUtc(currentTimeMs).replace("T", " ").replace("Z", " UTC")}`;
  const navEl = $("state-nav");
  navEl.classList.remove("nav-no", "nav-interp", "nav-fix", "nav-georef");
  if (currentPing >= 0) {
    $("state-ping").textContent = `${data.pings.lineId[currentPing]} / ${data.pings.pingId[currentPing]}`;
    const status = data.pings.navStatus[currentPing];
    navEl.textContent = NAV_STATUS_LABEL[status];
    navEl.classList.add(
      status === NAV_STATUS.NO_NAV
        ? "nav-no"
        : status === NAV_STATUS.GEOREF
        ? "nav-georef"
        : status === NAV_STATUS.FIX
        ? "nav-fix"
        : "nav-interp"
    );
    const suspect = data.prefix.suspectByPing[currentPing + 1];
    const beamsSeen = data.prefix.beamsByPing[currentPing + 1];
    $("state-suspect").textContent = suspect.toLocaleString("en-US");
    $("state-counts").textContent = `${beamsSeen.toLocaleString("en-US")} / ${(currentPing + 1).toLocaleString("en-US")}`;
  } else {
    $("state-ping").textContent = "—";
    navEl.textContent = "—";
    $("state-suspect").textContent = "0";
    $("state-counts").textContent = "0 / 0";
  }
  const total = data.grid.totalCells;
  if (total > 0) {
    const pct = (state.filledCells / total) * 100;
    $("state-coverage").textContent = `${pct.toFixed(1)}% · ${state.filledCells.toLocaleString("en-US")}/${total.toLocaleString("en-US")}`;
  } else {
    $("state-coverage").textContent = "—";
  }
}

function updateProfileSubtitle() {
  if (!data || currentPing < 0) {
    $("profile-subtitle").textContent = "No ping at this time";
    return;
  }
  const status = data.pings.navStatus[currentPing];
  $("profile-subtitle").textContent =
    `Line ${data.pings.lineId[currentPing]} · Ping ${data.pings.pingId[currentPing]} · ` +
    `${formatClock(data.pings.timeMs[currentPing], true)} UTC · ${NAV_STATUS_LABEL[status]}`;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function getSourceLine(kind, lineNo) {
  const lines = sourceLines[kind] || [];
  return lines[lineNo - 1] ?? "";
}

function signed(value, digits = 3) {
  if (!Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}`;
}

function setInspectorBadge(text, className) {
  const badge = $("inspector-badge");
  badge.textContent = text;
  badge.className = `badge ${className || "muted"}`;
}

function renderBeamInspector(beamIndex) {
  const beams = data.beams;
  const p = beams.pingIndex[beamIndex];
  const flags = beams.flags[beamIndex];
  const suspect = (flags & FLAGS.SUSPECT_DEPTH) !== 0;
  const untested = (flags & FLAGS.UNTESTED) !== 0;
  const noNav = (flags & FLAGS.NO_NAV) !== 0;
  const median = beams.localMedian[beamIndex];
  const expected = beams.expectedM ? beams.expectedM[beamIndex] : NaN;
  const slope = beams.slopeM ? beams.slopeM[beamIndex] : NaN;
  const deviation = beams.deviation[beamIndex];
  const hasMedian = Number.isFinite(median);
  const hasExpected = Number.isFinite(expected);
  const status = data.pings.navStatus[p];
  const file = data.files.beams;
  const line = beams.sourceLine[beamIndex];
  const raw = getSourceLine("beams", line);
  const labels = [];
  if (suspect) labels.push("SUSPECT_DEPTH");
  if (untested) labels.push("UNTESTED");
  if (noNav) labels.push("NO_NAV");
  if (labels.length === 0) labels.push("OK");
  const badgeClass = suspect || noNav ? "danger" : untested ? "warn" : "ok";
  setInspectorBadge(labels.join(" + "), badgeClass);

  const reasons = [];
  let reasonClass = "ok";
  if (suspect) {
    reasonClass = "danger";
    reasons.push(
      `SUSPECT_DEPTH: |depth − slope-aware prediction| = ${Math.abs(deviation).toFixed(3)} m > spike threshold ${data.config.spike_m.toFixed(3)} m` +
        (Number.isFinite(slope) ? ` (local slope ${signed(slope, 4)} m/m). ` : ". ") +
        (mode === "reviewed"
          ? "Excluded from the Reviewed grid and reviewed profile aggregation."
          : "Included in Raw; flagged for manual review, not automatically deleted.")
    );
  }
  if (untested) {
    if (reasonClass === "ok") reasonClass = "warn";
    reasons.push(
      "UNTESTED: fewer than two directly adjacent beams are present (minimum three values including the beam), so the local trend and median could not be verified. Not automatically removed."
    );
  }
  if (noNav) {
    if (reasonClass === "ok") reasonClass = "danger";
    reasons.push(
      "NO_NAV: this ping has no valid or interpolable position. Its depths stay in the profile and journal and are not georeferenced onto the map or grid."
    );
  }
  if (reasons.length === 0) {
    reasons.push(
      "OK: depth is within the spike threshold against the slope-aware prediction from directly adjacent beams."
    );
  }
  const e = beams.E[beamIndex];
  const n = beams.N[beamIndex];
  const localText = Number.isFinite(e) ? `E ${e.toFixed(3)} m, N ${n.toFixed(3)} m` : "— (NO_NAV)";
  $("inspector").innerHTML = `
    <div class="inspector-title">
      <strong>Beam ${esc(beams.beamId[beamIndex])}</strong>
      <span>Line ${esc(data.pings.lineId[p])} · Ping ${esc(data.pings.pingId[p])}</span>
    </div>
    <dl class="kv">
      <dt>Depth</dt><dd>${beams.depthM[beamIndex].toFixed(3)} m</dd>
      <dt>Local median</dt><dd>${hasMedian ? `${median.toFixed(3)} m` : "— (insufficient neighbours)"}</dd>
      <dt>Slope prediction</dt><dd>${hasExpected ? `${expected.toFixed(3)} m` : "—"}</dd>
      <dt>Local slope</dt><dd>${Number.isFinite(slope) ? `${signed(slope, 4)} m/m` : "—"}</dd>
      <dt>Deviation</dt><dd>${hasExpected ? `${signed(deviation, 3)} m` : "—"}</dd>
      <dt>Spike threshold</dt><dd>${data.config.spike_m.toFixed(3)} m</dd>
      <dt>Across / along</dt><dd>${beams.acrossM[beamIndex].toFixed(1)} m / ${beams.alongM[beamIndex].toFixed(1)} m</dd>
      <dt>Local coordinates</dt><dd>${localText}</dd>
      <dt>Position / mode</dt><dd>${NAV_STATUS_LABEL[status]} / ${mode === "reviewed" ? "Reviewed" : "Raw"}${suspect ? (mode === "reviewed" ? " · excluded" : " · included until reviewed") : ""}</dd>
    </dl>
    <div class="flag-reason ${reasonClass}">${esc(reasons.join(" "))}</div>
    <div class="source-head"><span>Source row</span><span>${esc(file)}:${line}</span></div>
    <div class="source-row">${esc(raw)}</div>
  `;
}

function renderGapInspector(event) {
  const d = event.details || {};
  setInspectorBadge("NAVIGATION_GAP", "danger");
  const firstPingIndex = lowerBound(data.pings.timeMs, event.startMs + 1);
  const afterLast = lowerBound(data.pings.timeMs, event.endMs);
  const firstAffected = firstPingIndex < afterLast ? data.pings.timeMs[firstPingIndex] : null;
  const lastAffected = firstPingIndex < afterLast ? data.pings.timeMs[afterLast - 1] : null;
  const affectedRange =
    firstAffected !== null
      ? `${formatClock(firstAffected, true)} – ${formatClock(lastAffected, true)} UTC`
      : "—";
  $("inspector").innerHTML = `
    <div class="inspector-title">
      <strong>Navigation gap</strong>
      <span>${esc(data.files.nav)}</span>
    </div>
    <dl class="kv">
      <dt>Gap duration</dt><dd>${(event.value / 1000).toFixed(3)} s (${event.value} ms)</dd>
      <dt>Max allowed gap</dt><dd>${event.threshold} ms</dd>
      <dt>Affected pings</dt><dd>${event.affectedPings} · ${affectedRange}</dd>
      <dt>Last valid fix</dt><dd>${formatUtc(event.startMs)} · E ${d.last_fix_e.toFixed(3)} m, N ${d.last_fix_n.toFixed(3)} m</dd>
      <dt>Last fix source</dt><dd>${esc(event.startFile)}:${event.startLine}</dd>
      <dt>Next valid fix</dt><dd>${formatUtc(event.endMs)} · E ${d.next_fix_e.toFixed(3)} m, N ${d.next_fix_n.toFixed(3)} m</dd>
      <dt>Next fix source</dt><dd>${esc(event.endFile)}:${event.endLine}</dd>
    </dl>
    <div class="flag-reason danger">
      Long gap: no interpolation is attempted and no vessel position is drawn between the two edge fixes.
      Pings in the gap are marked NO_NAV and remain in the profile and journal only.
    </div>
  `;
}

function updateInspector() {
  if (!data) return;
  if (selectedBeam >= 0 && selectedBeam < data.beams.count) {
    renderBeamInspector(selectedBeam);
    return;
  }
  if (activeEvent && activeEvent.type === "NAVIGATION_GAP") {
    renderGapInspector(activeEvent);
    return;
  }
  setInspectorBadge("—", "muted");
  $("inspector").innerHTML = `
    <div class="inspector-empty">
      Click a beam in the cross-track profile or a point on the map to inspect its depth,
      local median, flag reason and the exact source row. Select an issue to jump to it.
    </div>
  `;
}

function renderIssueList() {
  const list = $("issue-list");
  if (!data) {
    list.innerHTML = "";
    return;
  }
  if (data.events.length === 0) {
    list.innerHTML = `<div class="issues-empty">No navigation gaps or suspect-depth events in this dataset.</div>`;
    return;
  }
  const limit = Math.min(data.events.length, 200);
  const parts = [];
  for (let index = 0; index < limit; index++) {
    const event = data.events[index];
    const isGap = event.type === "NAVIGATION_GAP";
    const active = activeEvent && activeEvent.id === event.id;
    const label = isGap ? "Navigation gap" : "Depth outlier";
    const icon = isGap ? "⚠" : "×";
    const meta = isGap
      ? `${event.affectedPings} pings · ${(event.value / 1000).toFixed(3)} s without valid position · ${formatClock(event.startMs, false)}–${formatClock(event.endMs, false)} UTC`
      : `Line ${event.lineId} · Ping ${event.pingId} · Beam ${event.beamId} · |Δ| ${event.value.toFixed(3)} m > ${event.threshold.toFixed(3)} m · ${event.file}:${event.line}`;
    parts.push(`
      <button type="button" class="issue-item ${isGap ? "" : "spike"} ${active ? "active" : ""}" data-index="${index}" data-id="${esc(event.id)}">
        <span class="issue-icon" aria-hidden="true">${icon}</span>
        <span>
          <span class="issue-title"><span>${label}</span><time>${formatClock(event.focusMs, true)} UTC</time></span>
          <span class="issue-meta">${esc(meta)}</span>
        </span>
      </button>
    `);
  }
  if (data.events.length > limit) {
    parts.push(`<div class="issues-empty">Showing the first ${limit} of ${data.events.length} events. Exports contain all events.</div>`);
  }
  list.innerHTML = parts.join("");
}

function updateIssueActive() {
  const items = document.querySelectorAll(".issue-item");
  items.forEach((item) => {
    const active = activeEvent && item.dataset.id === activeEvent.id;
    item.classList.toggle("active", Boolean(active));
  });
}

function renderJournal() {
  if (!data) return;
  const errors = data.errors || [];
  const counts = data.counts;
  const summaryText =
    `${errors.length} error${errors.length === 1 ? "" : "s"} · ` +
    `${data.duplicates.total} exact duplicate${data.duplicates.total === 1 ? "" : "s"} ignored · ` +
    `${counts.noNavPings} NO_NAV pings (${counts.noNavBeams.toLocaleString("en-US")} beams) · ` +
    `${counts.untestedBeams} untested`;
  $("journal-summary").textContent = `Data journal · ${summaryText}`;
  const parts = [];
  if (errors.length === 0) {
    parts.push(`<div class="journal-ok">No parse or validation errors. Exact duplicates: ${data.duplicates.total}.</div>`);
  } else {
    for (const error of errors.slice(0, 80)) {
      parts.push(
        `<div class="journal-error">${esc(error.file)}:${error.line} [${esc(error.kind)}] ${esc(error.message)}</div>`
      );
    }
    if (errors.length > 80) {
      parts.push(`<div class="journal-note">…and ${errors.length - 80} more errors.</div>`);
    }
    parts.push(`<div class="journal-note">Exact duplicates ignored: ${data.duplicates.total}.</div>`);
  }
  if (counts.noNavPings > 0) {
    parts.push(
      `<div class="journal-note">NO_NAV is a position-quality state, not proof of a sensor fault. ${counts.noNavPings} pings have no usable position; their beams stay in the profile and this journal only.</div>`
    );
  }
  parts.push(
    `<div class="journal-note">Rows read: ${counts.navRows.toLocaleString("en-US")} nav · ${counts.beamRows.toLocaleString("en-US")} beams. Accepted: ${counts.pings.toLocaleString("en-US")} pings / ${counts.beams.toLocaleString("en-US")} beams.</div>`
  );
  $("journal-list").innerHTML = parts.join("");
}

function renderQaDialog() {
  if (!data) return;
  document.querySelectorAll("#qa-tabs button").forEach((button) => {
    const active = button.dataset.qa === qaTab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const content = $("qa-content");
  if (qaTab === "beams") {
    const stats = data.beamStats || [];
    if (stats.length === 0) {
      content.innerHTML = `<div class="qa-note">No beam statistics available for this dataset.</div>`;
      return;
    }
    const rows = stats
      .map(
        (item) => `
        <tr class="${item.suspect > 0 ? "suspect-row" : ""}">
          <td>${item.beamId}</td>
          <td>${item.total.toLocaleString("en-US")}</td>
          <td>${item.tested.toLocaleString("en-US")}</td>
          <td>${item.suspect.toLocaleString("en-US")}</td>
          <td>${item.untested.toLocaleString("en-US")}</td>
          <td>${item.suspectPct.toFixed(2)}%</td>
          <td>${item.meanAbsDeviation.toFixed(3)}</td>
          <td>${item.rmsDeviation.toFixed(3)}</td>
          <td>${item.maxAbsDeviation.toFixed(3)}</td>
        </tr>`
      )
      .join("");
    content.innerHTML = `
      <div class="qa-note">Per-beam statistics across the whole route. Δ is depth minus the slope-aware predicted depth; UNTESTED beams are excluded from deviation statistics.</div>
      <table class="qa-table">
        <thead><tr>
          <th>Beam</th><th>Total</th><th>Tested</th><th>SUSPECT_DEPTH</th><th>UNTESTED</th>
          <th>Suspect %</th><th>Mean abs Δ (m)</th><th>RMS Δ (m)</th><th>Max abs Δ (m)</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    return;
  }
  if (qaTab === "overlap") {
    const analysis = data.overlaps ? data.overlaps[mode] : null;
    if (!analysis || analysis.pairs.length === 0) {
      content.innerHTML = `<div class="qa-note">No overlapping survey line pairs were found in this dataset (${mode === "reviewed" ? "Reviewed" : "Raw"} mode).</div>`;
      return;
    }
    const rows = analysis.pairs
      .map(
        (pair) => `
        <tr>
          <td>${esc(pair.lineA)}</td>
          <td>${esc(pair.lineB)}</td>
          <td>${pair.sharedCells.toLocaleString("en-US")}</td>
          <td>${pair.meanDiff.toFixed(3)}</td>
          <td>${pair.medianDiff.toFixed(3)}</td>
          <td>${pair.rmsDiff.toFixed(3)}</td>
          <td>${pair.maxAbsDiff.toFixed(3)}</td>
          <td>${(pair.withinToleranceFraction * 100).toFixed(2)}%</td>
        </tr>`
      )
      .join("");
    content.innerHTML = `
      <div class="qa-note">${mode === "reviewed" ? "Reviewed" : "Raw"} grid; tolerance ±${analysis.tolerance} m. Difference is line B minus line A on shared cells.</div>
      <table class="qa-table">
        <thead><tr>
          <th>Line A</th><th>Line B</th><th>Shared cells</th><th>Mean Δ (m)</th><th>Median Δ (m)</th>
          <th>RMS Δ (m)</th><th>Max abs Δ (m)</th><th>Within tolerance</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    return;
  }
  const grid = data.grid;
  const area = grid.cellM * grid.cellM;
  let sumRawCounts = 0;
  let filledRaw = 0;
  for (let i = 0; i < grid.cellCount; i++) {
    if (grid.finalCountsRaw[i] > 0) {
      filledRaw++;
      sumRawCounts += grid.finalCountsRaw[i];
    }
  }
  const maxDensity = (grid.countMax / Math.max(1e-12, area)) * 100;
  const meanDensity = filledRaw > 0 ? (sumRawCounts / filledRaw / Math.max(1e-12, area)) * 100 : 0;
  content.innerHTML = `
    <div class="qa-cards">
      <div class="qa-card"><span class="label">Grid</span><strong>${grid.cols} × ${grid.rows}</strong></div>
      <div class="qa-card"><span class="label">Cell size</span><strong>${grid.cellM} m</strong></div>
      <div class="qa-card"><span class="label">Cell area</span><strong>${area.toFixed(1)} m²</strong></div>
      <div class="qa-card"><span class="label">Filled cells (Raw)</span><strong>${filledRaw.toLocaleString("en-US")}</strong></div>
      <div class="qa-card"><span class="label">Max beams / cell</span><strong>${grid.countMax.toLocaleString("en-US")}</strong></div>
      <div class="qa-card"><span class="label">Max density</span><strong>${maxDensity.toFixed(2)} /100 m²</strong></div>
      <div class="qa-card"><span class="label">Mean density in filled cells</span><strong>${meanDensity.toFixed(2)} /100 m²</strong></div>
      <div class="qa-card"><span class="label">Coverage Raw / Reviewed</span><strong>${(data.counts.rawCoverage * 100).toFixed(1)}% / ${(data.counts.reviewedCoverage * 100).toFixed(1)}%</strong></div>
    </div>`;
}

function updateLegend() {
  if (!data) return;
  const grid = data.grid;
  const items = [];
  const overlapNote = $("overlap-note");
  if (viewMode === "3d") {
    items.push(
      `<span class="legend-item"><i class="swatch depth"></i>3D bathymetry surface · ${grid.depthMin.toFixed(2)}–${grid.depthMax.toFixed(2)} m</span>`,
      `<span class="legend-item">Drag to orbit · wheel to zoom · double-click to reset</span>`,
      `<span class="legend-item">Vertical exaggeration ×${terrainView.exaggeration}</span>`,
      `<span class="legend-item">${mode === "reviewed" ? "Reviewed" : "Raw"} grid · ${grid.cellM} m cells</span>`
    );
    $("map-legend").innerHTML = items.join("");
    overlapNote.classList.add("hidden");
    return;
  }
  if (layer === "overlap") {
    overlapNote.classList.remove("hidden");
    const analysis = data.overlaps ? data.overlaps[mode] : null;
    if (!analysis || analysis.pairs.length === 0) {
      overlapNote.textContent = "Overlap comparison: no overlapping survey lines in this dataset.";
    } else {
      overlapNote.textContent =
        `Overlap comparison · ${mode === "reviewed" ? "Reviewed" : "Raw"} · tolerance ±${analysis.tolerance} m — ` +
        analysis.pairs
          .map(
            (pair) =>
              `Lines ${pair.lineA} ↔ ${pair.lineB}: ${pair.sharedCells.toLocaleString("en-US")} shared cells, median Δ ${pair.medianDiff.toFixed(3)} m, RMS ${pair.rmsDiff.toFixed(3)} m, max |Δ| ${pair.maxAbsDiff.toFixed(3)} m, ${(pair.withinToleranceFraction * 100).toFixed(1)}% within tolerance`
          )
          .join(" · ");
    }
  } else {
    overlapNote.classList.add("hidden");
  }
  if (layer === "gaps") {
    items.push(
      `<span class="legend-item"><i class="swatch pending"></i>Not yet surveyed</span>`,
      `<span class="legend-item"><i class="swatch gap"></i>Final empty cell</span>`,
      `<span class="legend-item"><i class="swatch count"></i>Covered</span>`
    );
  } else if (layer === "count") {
    items.push(
      `<span class="legend-item"><i class="swatch count"></i>Beams per cell (log scale, max ${grid.countMax})</span>`
    );
  } else if (layer === "density") {
    const maxDensity =
      (grid.countMax / Math.max(1e-12, grid.cellM * grid.cellM)) * 100;
    items.push(
      `<span class="legend-item"><i class="swatch count"></i>Measurement density, beams / 100 m² (log scale, max ${maxDensity.toFixed(2)})</span>`
    );
  } else if (layer === "overlap") {
    const maxDiff = data.overlaps && data.overlaps[mode] ? data.overlaps[mode].maxAbsDiff : 0;
    items.push(
      `<span class="legend-item"><i class="swatch overlap"></i>Depth difference B − A (m), scale ±${maxDiff.toFixed(3)}</span>`,
      `<span class="legend-item">Only shared cells of overlapping lines</span>`
    );
  } else {
    items.push(
      `<span class="legend-item"><i class="swatch depth"></i>Median depth ${grid.depthMin.toFixed(2)}–${grid.depthMax.toFixed(2)} m</span>`
    );
  }
  if (layer !== "overlap") {
    items.push(
      `<span class="legend-item"><i class="swatch pending"></i>Not yet surveyed</span>`,
      `<span class="legend-item"><i class="swatch gap"></i>Final empty cell</span>`
    );
  }
  items.push(
    `<span class="legend-item"><i class="swatch boundary"></i>${data.kind === "georef" ? "Display area" : "Planned area"}</span>`
  );
  if (data.kind !== "georef") {
    items.push(
      `<span class="legend-item"><i class="swatch track"></i>Valid track</span>`,
      `<span class="legend-item"><i class="swatch vessel"></i>Vessel</span>`
    );
  }
  items.push(
    `<span class="legend-item"><span class="symbol">×</span> SUSPECT_DEPTH</span>`,
    `<span class="legend-item"><span class="symbol amber">◇</span> UNTESTED</span>`,
    `<span class="legend-item">${mode === "reviewed" ? "Reviewed" : "Raw"} grid · ${grid.cellM} m cells</span>`
  );
  $("map-legend").innerHTML = items.join("");
}

function updateDatasetUI(options) {
  const badge = $("dataset-badge");
  const isDemo = options.dataset === "faulty" || options.dataset === "clean";
  const isReal = options.isReal === true;
  if (isDemo) {
    badge.textContent = "SYNTHETIC DEMO DATA";
    badge.className = "badge synthetic";
    badge.title = "Fictional synthetic geometry generated with seed 42.";
    $("map-watermark").textContent = "Synthetic · fictional survey";
  } else if (isReal) {
    const cruise = options.provenance?.cruise_id || "NOAA";
    const platform = options.provenance?.platform || "R/V Surveyor";
    badge.textContent = `REAL NOAA FRAGMENT · ${cruise}`;
    badge.className = "badge real";
    badge.title = options.provenance?.citation || "NOAA NCEI public multibeam fragment.";
    $("map-watermark").textContent = `NOAA NCEI ${cruise} · ${platform} · real fragment`;
  } else {
    badge.textContent = "LOCAL FILES · BROWSER ONLY";
    badge.className = "badge local";
    badge.title = "Files were read locally in this browser tab.";
    $("map-watermark").textContent =
      data.kind === "georef"
        ? "Local georeferenced beams · processed in browser"
        : "Local survey · processed in browser";
  }
  document.querySelectorAll("#dataset-switch button").forEach((button) => {
    const active = button.dataset.dataset === options.dataset;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $("map-subtitle").textContent =
    `${options.label} · ${data.counts.pings.toLocaleString("en-US")} pings · ` +
    `${data.counts.beams.toLocaleString("en-US")} beams · ${data.grid.totalCells.toLocaleString("en-US")} cells @ ${data.config.cell_m} m` +
    (data.kind === "georef" ? " · georeferenced import" : "");
}

function syncControls() {
  const playButton = $("play-pause");
  playButton.textContent = playing ? "⏸ Pause" : "▶ Play";
  document.querySelectorAll("#speed-switch button").forEach((button) => {
    const active = Number(button.dataset.speed) === speed;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("#mode-switch button").forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("#layer-switch button").forEach((button) => {
    const active = button.dataset.layer === layer;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  for (const id of ["play-pause", "prev-ping", "next-ping", "reset-time", "play-demo"]) {
    $(id).disabled = !data;
  }
  $("next-issue").disabled = !data || data.events.length === 0;
  for (const id of [
    "download-events",
    "download-gaps",
    "download-geotiff",
    "download-summary",
    "download-qa",
    "open-qa",
  ]) {
    $(id).disabled = !data;
  }
}

/* ------------------------------------------------------------------ */
/* Demo, local files, downloads                                        */
/* ------------------------------------------------------------------ */

async function loadDemoDataset(dataset) {
  if (dataset.startsWith("real:")) {
    const entry = realCatalog.get(dataset);
    if (!entry) return;
    if (data && data.dataset === dataset) return;
    await loadFiles(entry.files, {
      synthetic: false,
      dataset,
      label: entry.label,
      kind: "georef",
      provenance: entry.provenance,
      isReal: true,
    });
    return;
  }
  if (!demoCache[dataset]) {
    try {
      const labels = { faulty: "Demo · Faulty", clean: "Demo · Clean" };
      showLoading(`Loading ${labels[dataset] || dataset}…`);
      demoCache[dataset] = await demoPromises[dataset];
    } catch (error) {
      hideLoading();
      showToast(error.message || String(error), true);
      return;
    }
  }
  if (data && data.dataset === dataset) {
    hideLoading();
    return;
  }
  await loadFiles(demoCache[dataset], {
    synthetic: true,
    dataset,
    label: dataset === "faulty" ? "Demo · Faulty" : "Demo · Clean",
  });
}

async function handlePlayDemo() {
  pausePlayback();
  if (!data || data.dataset !== "faulty") {
    if (!demoCache.faulty) {
      try {
        demoCache.faulty = await demoPromises.faulty;
      } catch (error) {
        showToast(error.message || String(error), true);
        return;
      }
    }
    await loadFiles(demoCache.faulty, {
      synthetic: true,
      dataset: "faulty",
      label: "Demo · Faulty",
    });
    if (!data || data.dataset !== "faulty") return;
  }
  mode = "raw";
  layer = "depth";
  viewMode = "2d";
  applyViewModeUI();
  state.setMode("raw");
  if (state.pingIndex !== currentPing) state.rebuild(currentPing);
  if (currentPing !== findPingIndex(data.pings.timeMs, timeStart)) {
    state.rebuild(findPingIndex(data.pings.timeMs, timeStart));
  }
  currentTimeMs = timeStart;
  currentPing = findPingIndex(data.pings.timeMs, timeStart);
  state.rebuild(currentPing);
  activeEvent = null;
  selectedBeam = -1;
  speed = 10;
  timelineView.setActiveEvent(null);
  syncControls();
  renderEverything();
  startPlayback();
}

function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Downloaded ${filename}`);
}

function exportEvents() {
  if (!data) return;
  downloadText("events.csv", buildEventsCsv(data), "text/csv;charset=utf-8");
}

function exportGaps() {
  if (!data) return;
  downloadText("gaps.geojson", buildGapsGeoJsonText(data, mode), "application/geo+json;charset=utf-8");
}

function exportSummary() {
  if (!data) return;
  downloadText("summary.json", buildSummaryText(data), "application/json;charset=utf-8");
}

function exportGeoTiff() {
  if (!data) return;
  const bytes = buildDepthGeoTiff(data, mode);
  downloadText(
    `bathymetry_${mode}.tif`,
    new Blob([bytes], { type: "image/tiff" }),
    "image/tiff"
  );
}

function exportQaReport() {
  if (!data) return;
  downloadText(
    "survey-qa-report.md",
    buildSurveyQaReport(data, mode),
    "text/markdown;charset=utf-8"
  );
}

async function handleLocalSubmit(event) {
  event.preventDefault();
  if (importMode === "georef") {
    const inputs = {
      beams: $("geo-beams"),
      area: $("geo-area"),
      config: $("geo-config"),
    };
    const files = {};
    for (const [key, input] of Object.entries(inputs)) {
      const file = input.files && input.files[0];
      if (!file) {
        const missing = key === "beams" ? "georeferenced beams CSV" : key === "area" ? "area.geojson" : "config.json";
        showToast(`Select ${missing} to continue.`, true);
        return;
      }
      files[key] = { name: file.name, text: await file.text() };
    }
    $("local-dialog").close();
    await loadFiles(files, {
      synthetic: false,
      dataset: "local",
      label: "Local georeferenced beams",
      kind: "georef",
    });
    return;
  }
  const inputs = {
    nav: $("local-nav"),
    beams: $("local-beams"),
    area: $("local-area"),
    config: $("local-config"),
  };
  const files = {};
  for (const [key, input] of Object.entries(inputs)) {
    const file = input.files && input.files[0];
    if (!file) {
      showToast(`Select ${key === "nav" ? "nav.csv" : key === "beams" ? "beams.csv" : key === "area" ? "area.geojson" : "config.json"} to continue.`, true);
      return;
    }
    files[key] = { name: file.name, text: await file.text() };
  }
  $("local-dialog").close();
  await loadFiles(files, { synthetic: false, dataset: "local", label: "Local survey" });
}

/* ------------------------------------------------------------------ */
/* Toast, loading, polling                                             */
/* ------------------------------------------------------------------ */

function showToast(message, isError = false) {
  const toast = $("toast");
  toast.textContent = message;
  toast.className = `toast visible${isError ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3200);
}

function showLoading(title) {
  $("loading-title").textContent = title || "Processing survey…";
  $("loading-overlay").classList.remove("hidden");
}

function hideLoading() {
  $("loading-overlay").classList.add("hidden");
}

/* ------------------------------------------------------------------ */
/* Benchmark and minimal public API                                    */
/* ------------------------------------------------------------------ */

function captureSnapshot() {
  return {
    pingIndex: currentPing,
    filledCells: state.filledCells,
    totalCells: data.grid.totalCells,
    counts: Array.from(state.counts),
    medians: Array.from(state.medians, (v) => (Number.isFinite(v) ? Math.round(v * 1000) : null)),
    suspectBeams: currentPing >= 0 ? data.prefix.suspectByPing[currentPing + 1] : 0,
    noNavPings: currentPing >= 0 ? data.prefix.noNavByPing[currentPing + 1] : 0,
    beams: currentPing >= 0 ? data.prefix.beamsByPing[currentPing + 1] : 0,
  };
}

function snapshotsEqual(a, b) {
  if (
    a.pingIndex !== b.pingIndex ||
    a.filledCells !== b.filledCells ||
    a.totalCells !== b.totalCells ||
    a.suspectBeams !== b.suspectBeams ||
    a.noNavPings !== b.noNavPings ||
    a.beams !== b.beams
  ) {
    return false;
  }
  for (let i = 0; i < a.counts.length; i++) {
    if (a.counts[i] !== b.counts[i] || a.medians[i] !== b.medians[i]) return false;
  }
  return true;
}

function benchmarkRewind(options = {}) {
  if (!data) throw new Error("No dataset is loaded.");
  pausePlayback();
  activeEvent = null;
  selectedBeam = -1;
  const aMs = options.aMs !== undefined ? options.aMs : timeStart + 180000;
  const bMs = options.bMs !== undefined ? options.bMs : timeStart + 30000;
  const a = Math.max(timeStart, Math.min(timeEnd, aMs));
  const b = Math.max(timeStart, Math.min(timeEnd, bMs));
  const t0 = performance.now();
  seekTo(a);
  const t1 = performance.now();
  const snapA = captureSnapshot();
  const t2 = performance.now();
  seekTo(b);
  const t3 = performance.now();
  seekTo(a);
  const t4 = performance.now();
  const snapB = captureSnapshot();
  const equal = snapshotsEqual(snapA, snapB);
  return {
    times_ms: {
      rewind_to_a: Number((t1 - t0).toFixed(2)),
      rewind_to_b: Number((t3 - t2).toFixed(2)),
      back_to_a: Number((t4 - t3).toFixed(2)),
      total: Number((t4 - t0).toFixed(2)),
    },
    snapshot_equal: equal,
    pingIndex: currentPing,
    filledCells: state.filledCells,
    totalCells: data.grid.totalCells,
    suspectBeams: snapA.suspectBeams,
    noNavPings: snapA.noNavPings,
    beams: snapA.beams,
    timeA: formatUtc(a),
    timeB: formatUtc(b),
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
  };
}

window.__riverReplay = {
  waitReady: () => readyPromise,
  seekTo: (ms) => {
    pausePlayback();
    activeEvent = null;
    selectedBeam = -1;
    seekTo(ms);
    renderIssueList();
  },
  selectEvent: (index) => selectEvent(index),
  nextIssue: () => nextIssue(),
  setMode: (nextMode) => setMode(nextMode),
  setLayer: (nextLayer) => setLayer(nextLayer),
  setViewMode: (nextMode) => setViewMode(nextMode),
  setSpeed: (nextSpeed) => setSpeed(nextSpeed),
  playDemo: () => handlePlayDemo(),
  togglePlayback: () => togglePlayback(),
  pause: () => {
    pausePlayback();
    renderFrame();
  },
  benchmarkRewind: (options) => benchmarkRewind(options),
  getEvents: () => (data ? data.events.map((e) => ({ ...e })) : []),
  getSummary: () => (data ? data.summary : null),
  getState: () => ({
    dataset: data?.dataset ?? null,
    mode,
    layer,
    viewMode,
    currentTimeMs,
    currentPing,
    selectedBeam,
    activeEvent: activeEvent ? activeEvent.id : null,
    playing,
    speed,
    filledCells: state ? state.filledCells : 0,
    totalCells: data ? data.grid.totalCells : 0,
    suspectBeams: currentPing >= 0 ? data.prefix.suspectByPing[currentPing + 1] : 0,
    noNavPings: currentPing >= 0 ? data.prefix.noNavByPing[currentPing + 1] : 0,
  }),
  exportEvents: () => exportEvents(),
  exportGaps: () => exportGaps(),
  exportSummary: () => exportSummary(),
  exportGeoTiff: () => exportGeoTiff(),
  exportQaReport: () => exportQaReport(),
};

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

function wireEvents() {
  $("dataset-switch").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-dataset]");
    if (!button) return;
    const dataset = button.dataset.dataset;
    loadDemoDataset(dataset);
  });

  $("layer-switch").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-layer]");
    if (!button) return;
    setLayer(button.dataset.layer);
  });

  $("view-switch").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button) return;
    setViewMode(button.dataset.view);
  });
  $("z-exag").addEventListener("input", (event) => {
    terrainView.exaggeration = Math.max(1, Number(event.target.value) || 1);
    $("z-exag-value").textContent = String(terrainView.exaggeration);
    if (viewMode === "3d" && data) {
      terrainView.render();
      updateLegend();
    }
  });
  $("reset-3d").addEventListener("click", () => {
    terrainView.yaw = (-35 * Math.PI) / 180;
    terrainView.elevation = (35 * Math.PI) / 180;
    terrainView.zoom = 1;
    terrainView.exaggeration = terrainView.autoExaggeration(data);
    $("z-exag").value = String(terrainView.exaggeration);
    $("z-exag-value").textContent = String(terrainView.exaggeration);
    if (viewMode === "3d" && data) {
      terrainView.render();
      updateLegend();
    }
  });

  $("mode-switch").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-mode]");
    if (!button) return;
    setMode(button.dataset.mode);
  });

  $("speed-switch").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-speed]");
    if (!button) return;
    setSpeed(button.dataset.speed);
  });

  $("play-demo").addEventListener("click", () => handlePlayDemo());
  $("play-pause").addEventListener("click", () => togglePlayback());
  $("prev-ping").addEventListener("click", () => stepPing(-1));
  $("next-ping").addEventListener("click", () => stepPing(1));
  $("reset-time").addEventListener("click", () => {
    pausePlayback();
    activeEvent = null;
    selectedBeam = -1;
    seekTo(timeStart);
    renderIssueList();
  });
  $("next-issue").addEventListener("click", () => nextIssue());

  $("issue-list").addEventListener("click", (event) => {
    const item = event.target.closest(".issue-item");
    if (!item) return;
    selectEvent(Number(item.dataset.index));
  });

  $("map").addEventListener("click", (event) => handleMapClick(event));
  $("profile").addEventListener("click", (event) => handleProfileClick(event));

  $("download-events").addEventListener("click", () => exportEvents());
  $("download-gaps").addEventListener("click", () => exportGaps());
  $("download-summary").addEventListener("click", () => exportSummary());
  $("download-geotiff").addEventListener("click", () => exportGeoTiff());
  $("download-qa").addEventListener("click", () => exportQaReport());

  const qaDialog = $("qa-dialog");
  $("open-qa").addEventListener("click", () => {
    if (!data) return;
    renderQaDialog();
    if (typeof qaDialog.showModal === "function") qaDialog.showModal();
    else qaDialog.setAttribute("open", "");
  });
  $("qa-close").addEventListener("click", () => qaDialog.close());
  $("qa-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-qa]");
    if (!button) return;
    qaTab = button.dataset.qa;
    renderQaDialog();
  });
  $("qa-download").addEventListener("click", () => exportQaReport());

  const dialog = $("local-dialog");
  $("import-mode").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-import]");
    if (!button) return;
    importMode = button.dataset.import === "georef" ? "georef" : "survey";
    document.querySelectorAll("#import-mode button").forEach((item) => {
      const active = item.dataset.import === importMode;
      item.classList.toggle("active", active);
      item.setAttribute("aria-pressed", String(active));
    });
    $("survey-files").classList.toggle("hidden", importMode !== "survey");
    $("georef-files").classList.toggle("hidden", importMode !== "georef");
  });
  $("open-local").addEventListener("click", () => {
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  });
  $("local-close").addEventListener("click", () => dialog.close());
  $("local-cancel").addEventListener("click", () => dialog.close());
  $("local-form").addEventListener("submit", handleLocalSubmit);

  let resizeScheduled = false;
  const resizeObserver = new ResizeObserver(() => {
    if (resizeScheduled) return;
    resizeScheduled = true;
    requestAnimationFrame(() => {
      resizeScheduled = false;
      mapView.resize();
      profileView.resize();
      timelineView.resize();
      terrainView.resize();
      if (data) renderEverything();
      else {
        mapView.render();
        profileView.render();
        timelineView.render();
      }
    });
  });
  resizeObserver.observe($("map-wrap"));
  resizeObserver.observe($("profile-wrap"));
  resizeObserver.observe($("timeline-wrap"));

  window.addEventListener("keydown", (event) => {
    if (event.target && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) return;
    if (event.target && event.target.tagName === "BUTTON") return;
    const action = keyboardAction(event.code, event);
    if (!action) return;
    event.preventDefault();
    if (action === "toggle-playback") {
      togglePlayback();
    } else if (action === "previous-ping") {
      stepPing(-1);
    } else if (action === "next-ping") {
      stepPing(1);
    } else if (action === "reset-time") {
      if (!data) return;
      pausePlayback();
      activeEvent = null;
      selectedBeam = -1;
      seekTo(timeStart);
      renderIssueList();
    } else if (action === "last-ping") {
      if (!data || data.pings.count === 0) return;
      pausePlayback();
      activeEvent = null;
      selectedBeam = -1;
      seekTo(data.pings.timeMs[data.pings.count - 1]);
      renderIssueList();
    } else if (action === "next-issue") {
      nextIssue();
    }
  });
}

async function boot() {
  initWorker();
  wireEvents();
  mapView.resize();
  profileView.resize();
  timelineView.resize();
  terrainView.resize();
  showLoading("Loading synthetic demo…");
  try {
    const [faultyFiles, cleanFiles, realEntries] = await Promise.all([
      demoPromises.faulty,
      demoPromises.clean,
      demoPromises.realCatalog,
    ]);
    demoCache.faulty = faultyFiles;
    demoCache.clean = cleanFiles;
    for (const entry of realEntries) {
      realCatalog.set(entry.key, entry);
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.dataset = entry.key;
      button.textContent = entry.label;
      button.setAttribute("aria-pressed", "false");
      $("dataset-switch").appendChild(button);
    }
    $("loading-title").textContent = "Processing Demo · Faulty…";
    await loadFiles(faultyFiles, {
      synthetic: true,
      dataset: "faulty",
      label: "Demo · Faulty",
    });
    if (!data) throw new Error("Demo processing did not produce a dataset.");
    resolveReady(window.__riverReplay);
  } catch (error) {
    hideLoading();
    showToast(error.message || String(error), true);
    console.error(error);
    rejectReady(error);
  } finally {
    hideLoading();
  }
}

boot();
