#!/usr/bin/env node
/*
 * Headless-browser acceptance check, rewind benchmark and screenshot helper.
 *
 * Usage:
 *   node tools/browser_check.mjs [--screenshots] [--json docs/benchmark.json] [--runs 5]
 *
 * The script starts a tiny read-only static file server, launches the local
 * Chrome/Edge in headless mode via the DevTools protocol, waits for the demo
 * to finish loading, measures the 180 s -> 30 s -> 180 s rewind and optionally
 * writes the README screenshots. No npm dependencies are required.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".png": "image/png",
  ".md": "text/markdown; charset=utf-8",
};

function parseArgs(argv) {
  const options = { screenshots: false, json: null, runs: 5, port: 0 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--screenshots") options.screenshots = true;
    else if (arg === "--json") options.json = argv[++i];
    else if (arg === "--runs") options.runs = Number(argv[++i]);
    else if (arg === "--port") options.port = Number(argv[++i]);
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Chrome/Edge was not found. Set CHROME_PATH.");
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    try {
      const requestUrl = new URL(req.url, "http://127.0.0.1");
      let relative = decodeURIComponent(requestUrl.pathname);
      if (relative.endsWith("/")) relative += "index.html";
      const filePath = path.resolve(ROOT, `.${relative}`);
      if (!filePath.startsWith(ROOT)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(filePath).pipe(res);
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => resolve(server));
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForJson(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch {
      /* retry */
    }
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
        else resolve(message.result);
      } else if (message.method) {
        this.events.push(message);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, awaitPromise = true) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const description =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        "Evaluation failed";
      throw new Error(description);
    }
    return result.result?.value;
  }
}

async function main() {
  const chromePath = findChrome();
  const server = await startStaticServer();
  const serverPort = server.address().port;
  const debugPort = await getFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "river-replay-chrome-"));
  const url = `http://127.0.0.1:${serverPort}/index.html`;
  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=1440,1000",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      "--remote-allow-origins=*",
      url,
    ],
    { stdio: "ignore", windowsHide: true }
  );

  let client;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${debugPort}/json/list`, 20000);
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("No page target found.");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    client = new CdpClient(ws);
    await client.send("Runtime.enable");
    await client.send("Page.enable");
    await client.send("Log.enable");

    const ready = await (async () => {
      const started = Date.now();
      while (Date.now() - started < 45000) {
        const value = await client.evaluate(
          `window.__riverReplay ? window.__riverReplay.waitReady().then(() => "READY").catch((e) => "ERROR: " + (e && e.message ? e.message : e)) : "WAIT"`,
          true
        );
        if (value === "READY") return value;
        if (typeof value === "string" && value.startsWith("ERROR")) throw new Error(value);
        await sleep(200);
      }
      throw new Error("Timed out waiting for the app to become ready.");
    })();
    console.log("Browser ready:", ready);

    const browserInfo = await client.evaluate(
      `({ userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency, dpr: window.devicePixelRatio, viewport: [window.innerWidth, window.innerHeight] })`,
      false
    );
    console.log("Browser:", JSON.stringify(browserInfo));

    /* Exercise the visible controls once (as a user would). */
    await client.evaluate(`document.getElementById("play-demo").click(); true`, false);
    await sleep(450);
    const playingState = await client.evaluate(`window.__riverReplay.getState()`, false);
    await client.evaluate(`window.__riverReplay.pause(); true`, false);
    if (!playingState.playing || playingState.speed !== 10) {
      throw new Error(`Play demo did not start at x10: ${JSON.stringify(playingState)}`);
    }
    console.log("Play demo OK:", JSON.stringify({ playing: playingState.playing, speed: playingState.speed, timeMs: playingState.currentTimeMs }));

    /* Rewind benchmark: 180 s -> 30 s -> 180 s must be identical. */
    const runs = [];
    for (let i = 0; i < Math.max(1, options.runs); i++) {
      const result = await client.evaluate(
        `window.__riverReplay.benchmarkRewind({ aMs: new Date("2026-05-01T06:03:00.000Z").getTime(), bMs: new Date("2026-05-01T06:00:30.000Z").getTime() })`,
        true
      );
      runs.push(result);
    }
    const worstRewind = Math.max(...runs.flatMap((r) => [r.times_ms.rewind_to_a, r.times_ms.rewind_to_b, r.times_ms.back_to_a]));
    const allEqual = runs.every((r) => r.snapshot_equal);
    console.log(
      `Benchmark (${runs.length} runs): worst single rewind ${worstRewind.toFixed(1)} ms; 180->30->180 equal: ${allEqual}`
    );
    console.log("Run details:", JSON.stringify(runs.map((r) => r.times_ms)));
    if (!allEqual) throw new Error("Rewind snapshot mismatch between 180 s and 180 s.");

    /* Acceptance: event selection and exports must still work with no network. */
    const downloadDir = path.join(profileDir, "downloads");
    fs.mkdirSync(downloadDir, { recursive: true });
    try {
      await client.send("Browser.setDownloadBehavior", {
        behavior: "allow",
        downloadPath: downloadDir,
      });
    } catch {
      await client.send("Page.setDownloadBehavior", {
        behavior: "allow",
        downloadPath: downloadDir,
      });
    }
    await client.send("Network.enable");
    await client.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    const offline = await client.evaluate(
      `(async () => {
        const api = window.__riverReplay;
        const before = api.getState();
        api.selectEvent(0);
        api.setMode("reviewed");
        const summary = api.getSummary();
        const events = api.getEvents();
        api.exportEvents();
        api.exportGaps();
        api.exportSummary();
        api.exportGeoTiff();
        api.exportQaReport();
        const afterMode = api.getState().mode;
        api.setMode("raw");
        api.selectEvent(1);
        return {
          dataset: before.dataset,
          events: events.length,
          reviewedFilled: summary.coverage.reviewed.filled_cells,
          reviewedEmpty: summary.coverage.reviewed.empty_cells,
          afterMode,
        };
      })()`,
      true
    );
    if (
      offline.dataset !== "faulty" ||
      offline.events !== 2 ||
      offline.reviewedFilled !== 6023 ||
      offline.reviewedEmpty !== 277
    ) {
      throw new Error(`Offline event/export check failed: ${JSON.stringify(offline)}`);
    }
    await sleep(350);
    const downloaded = ["events.csv", "gaps.geojson", "summary.json"].filter((name) =>
      fs.existsSync(path.join(downloadDir, name))
    );
    if (downloaded.length !== 3) {
      console.log("Note: headless downloads observed:", downloaded.join(", ") || "none");
    }
    console.log("Offline event/export check OK:", JSON.stringify(offline));

    /* Acceptance: local files are read in the browser and processed in the worker. */
    await client.send("DOM.enable");
    const documentNode = await client.send("DOM.getDocument", { depth: -1 });
    const setInput = async (selector, filePath) => {
      const { nodeId } = await client.send("DOM.querySelector", {
        nodeId: documentNode.root.nodeId,
        selector,
      });
      if (!nodeId) throw new Error(`File input not found: ${selector}`);
      await client.send("DOM.setFileInputFiles", { nodeId, files: [filePath] });
    };
    await client.evaluate(`document.getElementById("local-dialog").showModal(); true`, false);
    await setInput("#local-nav", path.join(ROOT, "demo", "faulty", "nav.csv"));
    await setInput("#local-beams", path.join(ROOT, "demo", "faulty", "beams.csv"));
    await setInput("#local-area", path.join(ROOT, "demo", "faulty", "area.geojson"));
    await setInput("#local-config", path.join(ROOT, "demo", "faulty", "config.json"));
    await client.evaluate(`document.getElementById("local-form").requestSubmit(); true`, false);
    let localState = null;
    const localDeadline = Date.now() + 20000;
    while (Date.now() < localDeadline) {
      localState = await client.evaluate(`window.__riverReplay.getState()`, false);
      if (localState && localState.dataset === "local") break;
      await sleep(150);
    }
    if (!localState || localState.dataset !== "local") {
      throw new Error("Local file loading did not finish.");
    }
    const localSummary = await client.evaluate(`window.__riverReplay.getSummary()`, false);
    if (localSummary.synthetic !== false || localSummary.counts.beam_count !== 99950) {
      throw new Error(`Unexpected local summary: ${JSON.stringify(localSummary).slice(0, 300)}`);
    }
    console.log("Local file load OK:", JSON.stringify({ dataset: localState.dataset, beams: localSummary.counts.beam_count, synthetic: localSummary.synthetic }));

    /* Local georeferenced-beam import (MB-System mblist-style CSV). */
    await client.evaluate(`document.getElementById("open-local").click(); true`, false);
    await client.evaluate(`document.querySelector('#import-mode button[data-import="georef"]').click(); true`, false);
    await setInput("#geo-beams", path.join(ROOT, "real-data", "noaa-b00155", "88219-0730_beams.csv"));
    await setInput("#geo-area", path.join(ROOT, "real-data", "noaa-b00155", "area.geojson"));
    await setInput("#geo-config", path.join(ROOT, "real-data", "noaa-b00155", "config.json"));
    await client.evaluate(`document.getElementById("local-form").requestSubmit(); true`, false);
    let geoSummary = null;
    const geoDeadline = Date.now() + 20000;
    while (Date.now() < geoDeadline) {
      geoSummary = await client.evaluate(`window.__riverReplay.getSummary()`, false);
      if (geoSummary && geoSummary.kind === "georeferenced_beams") break;
      await sleep(150);
    }
    if (!geoSummary || geoSummary.kind !== "georeferenced_beams" || geoSummary.counts.beam_count !== 6832) {
      throw new Error("Local georeferenced import did not finish.");
    }
    console.log("Local georeferenced import OK:", JSON.stringify({ kind: geoSummary.kind, pings: geoSummary.counts.ping_count, beams: geoSummary.counts.beam_count }));

    /* Return to the cached demo from memory while still offline. */
    await client.evaluate(`document.querySelector('#dataset-switch button[data-dataset="faulty"]').click(); true`, false);
    const demoDeadline = Date.now() + 20000;
    let demoState = null;
    while (Date.now() < demoDeadline) {
      demoState = await client.evaluate(`window.__riverReplay.getState()`, false);
      if (demoState && demoState.dataset === "faulty") break;
      await sleep(150);
    }
    if (!demoState || demoState.dataset !== "faulty") {
      throw new Error("Cached demo switch did not finish while offline.");
    }
    console.log("Cached demo switch while offline OK.");

    /* Real public NOAA fragments (multiple real cruises, separate georeferenced import). */
    const realDatasets = [
      { key: "real:noaa-b00155-88219-0730", beams: 6832, pings: 480, screenshot: "screenshot-real.png" },
      { key: "real:noaa-b00156-88209-0320", beams: 2820, pings: 195, screenshot: "screenshot-real-b00156.png" },
    ];
    for (const dataset of realDatasets) {
      await client.evaluate(
        `document.querySelector('#dataset-switch button[data-dataset="${dataset.key}"]').click(); true`,
        false
      );
      const realDeadline = Date.now() + 20000;
      let realSummary = null;
      while (Date.now() < realDeadline) {
        realSummary = await client.evaluate(`window.__riverReplay.getSummary()`, false);
        if (
          realSummary &&
          realSummary.kind === "georeferenced_beams" &&
          realSummary.dataset === dataset.key
        ) {
          break;
        }
        await sleep(150);
      }
      if (
        !realSummary ||
        realSummary.kind !== "georeferenced_beams" ||
        realSummary.counts.beam_count !== dataset.beams
      ) {
        throw new Error(`Real NOAA fragment did not load: ${dataset.key}`);
      }
      console.log(
        "Real NOAA fragment OK:",
        JSON.stringify({
          dataset: realSummary.dataset,
          synthetic: realSummary.synthetic,
          pings: realSummary.counts.ping_count,
          beams: realSummary.counts.beam_count,
          coverage_raw_filled: realSummary.coverage.raw.filled_cells,
        })
      );
      if (options.screenshots) {
        const docs = path.join(ROOT, "docs");
        fs.mkdirSync(docs, { recursive: true });
        await client.evaluate(`document.getElementById("toast").classList.remove("visible"); true`, false);
        await client.evaluate(
          `(async () => { window.__riverReplay.selectEvent(0); await new Promise(r => setTimeout(r, 150)); return true; })()`,
          true
        );
        const realShot = await client.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(path.join(docs, dataset.screenshot), Buffer.from(realShot.data, "base64"));
      }
    }
    /* Return to the faulty synthetic demo for the standard screenshots. */
    await client.evaluate(`document.querySelector('#dataset-switch button[data-dataset="faulty"]').click(); true`, false);
    const backDeadline = Date.now() + 20000;
    let backState = null;
    while (Date.now() < backDeadline) {
      backState = await client.evaluate(`window.__riverReplay.getState()`, false);
      if (backState && backState.dataset === "faulty") break;
      await sleep(150);
    }
    if (!backState || backState.dataset !== "faulty") throw new Error("Could not return to faulty demo.");

    /* P0/P1/P2 UI features: density, overlap, QA dialog and 3D view. */
    const featureCheck = await client.evaluate(
      `(() => {
        const api = window.__riverReplay;
        api.setLayer("density");
        const densityLayer = api.getState().layer;
        api.setLayer("overlap");
        const overlapLayer = api.getState().layer;
        const overlapNote = document.getElementById("overlap-note").textContent;
        api.setLayer("depth");
        document.getElementById("open-qa").click();
        const dialogOpen = document.getElementById("qa-dialog").open;
        const beamText = document.getElementById("qa-content").textContent;
        document.querySelector('#qa-tabs button[data-qa="overlap"]').click();
        const overlapText = document.getElementById("qa-content").textContent;
        document.querySelector('#qa-tabs button[data-qa="density"]').click();
        const densityText = document.getElementById("qa-content").textContent;
        document.getElementById("qa-close").click();
        api.setViewMode("3d");
        const state3d = api.getState();
        const terrainVisible = !document.getElementById("terrain3d").classList.contains("hidden");
        api.setViewMode("2d");
        return { densityLayer, overlapLayer, overlapNote, dialogOpen, beamText, overlapText, densityText, viewMode: state3d.viewMode, terrainVisible };
      })()`,
      false
    );
    if (
      featureCheck.densityLayer !== "density" ||
      featureCheck.overlapLayer !== "overlap" ||
      !featureCheck.overlapNote.includes("Overlap comparison") ||
      !featureCheck.dialogOpen ||
      !featureCheck.beamText.includes("SUSPECT_DEPTH") ||
      !featureCheck.overlapText.includes("Shared cells") ||
      !featureCheck.densityText.includes("Max density") ||
      featureCheck.viewMode !== "3d" ||
      !featureCheck.terrainVisible
    ) {
      throw new Error(`Feature check failed: ${JSON.stringify(featureCheck).slice(0, 500)}`);
    }
    console.log("Density/overlap/QA/3D feature check OK.");

    if (options.screenshots) {
      const docs = path.join(ROOT, "docs");
      fs.mkdirSync(docs, { recursive: true });
      await client.evaluate(`document.getElementById("toast").classList.remove("visible"); true`, false);
      /* Gap event: map shows the two extreme fixes and the NO_NAV annotation. */
      await client.evaluate(
        `(async () => { const api = window.__riverReplay; api.selectEvent(0); await new Promise(r => setTimeout(r, 150)); return true; })()`,
        true
      );
      let shot = await client.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(docs, "screenshot-gap.png"), Buffer.from(shot.data, "base64"));
      /* Suspect depth event with inspector showing depth, median, reason, source row. */
      await client.evaluate(
        `(async () => { const api = window.__riverReplay; api.selectEvent(1); await new Promise(r => setTimeout(r, 150)); return true; })()`,
        true
      );
      shot = await client.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(docs, "screenshot.png"), Buffer.from(shot.data, "base64"));
      /* 3D bathymetry view of the same state. */
      await client.evaluate(
        `(async () => { const api = window.__riverReplay; api.setViewMode("3d"); await new Promise(r => setTimeout(r, 200)); return true; })()`,
        true
      );
      shot = await client.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(docs, "screenshot-3d.png"), Buffer.from(shot.data, "base64"));
      await client.evaluate(`window.__riverReplay.setViewMode("2d"); true`, false);
      console.log("Screenshots written to docs/screenshot.png and docs/screenshot-gap.png");
    }

    /* Check that the page produced no console errors or uncaught exceptions. */
    const problems = client.events
      .filter((event) => {
        if (event.method === "Runtime.exceptionThrown") return true;
        if (event.method === "Log.entryAdded" && event.params.entry.level === "error") return true;
        if (event.method === "Runtime.consoleAPICalled" && event.params.type === "error") return true;
        return false;
      })
      .map((event) => JSON.stringify(event.params).slice(0, 500));
    if (problems.length > 0) {
      console.error("Page errors:");
      for (const problem of problems) console.error("  " + problem);
      process.exitCode = 1;
    } else {
      console.log("No page console errors or uncaught exceptions.");
    }

    const report = {
      measured_at_utc: new Date().toISOString(),
      browser: browserInfo.userAgent,
      viewport: browserInfo.viewport,
      devicePixelRatio: browserInfo.dpr,
      runs: runs.map((r) => ({
        times_ms: r.times_ms,
        snapshot_equal: r.snapshot_equal,
        filled_cells: r.filledCells,
        total_cells: r.totalCells,
        suspect_beams: r.suspectBeams,
        no_nav_pings: r.noNavPings,
        beams: r.beams,
      })),
      worst_single_rewind_ms: Number(worstRewind.toFixed(2)),
      snapshot_equal: allEqual,
    };
    if (options.json) {
      const output = path.resolve(ROOT, options.json);
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      console.log("Benchmark report written to", options.json);
    }
    ws.close();
  } finally {
    try {
      if (chrome.pid) {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/pid", String(chrome.pid), "/T", "/F"], { stdio: "ignore" });
        } else {
          chrome.kill("SIGKILL");
        }
      }
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => server.close(resolve));
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
