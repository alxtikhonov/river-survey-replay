import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  processSurvey,
  processGeoreferencedSurvey,
  parseGeoreferencedBeamsCsv,
  parseNavCsv,
  parseBeamsCsv,
  parseConfigJson,
  parseAreaGeoJson,
  lonLatToLocal,
  localToLonLat,
  beamOffset,
  interpolateHeading,
  buildNavResolver,
  medianOf,
  buildEventsCsv,
  buildGapsGeoJson,
  buildGapsGeoJsonText,
  buildSummaryText,
  buildDepthGeoTiff,
  buildSurveyQaReport,
  buildOverlapAnalysis,
  computeBeamQualityStats,
  GridState,
  findPingIndex,
  formatUtc,
  formatClock,
  parseUtcMs,
  keyboardAction,
  FLAGS,
  NAV_STATUS,
} from "../js/core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE_MS = Date.parse("2026-05-01T06:00:00.000Z");

function loadFiles(dataset) {
  const read = (name) => fs.readFileSync(path.join(ROOT, "demo", dataset, name), "utf8");
  return {
    nav: { name: "nav.csv", text: read("nav.csv") },
    beams: { name: "beams.csv", text: read("beams.csv") },
    area: { name: "area.geojson", text: read("area.geojson") },
    config: { name: "config.json", text: read("config.json") },
  };
}

const demoFiles = { clean: loadFiles("clean"), faulty: loadFiles("faulty") };
const clean = await processSurvey(demoFiles.clean, { synthetic: true, dataset: "clean" });
const faulty = await processSurvey(demoFiles.faulty, { synthetic: true, dataset: "faulty" });
const truth = JSON.parse(fs.readFileSync(path.join(ROOT, "demo", "truth.json"), "utf8"));
const TRUTH_COUNT_KEYS = {
  nav_rows: "navRows",
  valid_positions: "navValidPositions",
  no_nav_pings: "noNavPings",
  no_nav_beams: "noNavBeams",
  suspect_beams: "suspectBeams",
  empty_cells_raw: "rawEmptyCells",
  filled_cells_raw: "rawFilledCells",
  empty_cells_reviewed: "reviewedEmptyCells",
  filled_cells_reviewed: "reviewedFilledCells",
  total_cells: "totalCells",
};

/* Small synthetic fixtures for unit-level behaviour. */
function makeConfig(overrides = {}) {
  return {
    max_gap_ms: 2000,
    cell_m: 2,
    spike_m: 1.5,
    origin_lon: 30.0,
    origin_lat: 60.0,
    ...overrides,
  };
}

function areaText(x0 = -5, x1 = 5, y0 = -5, y1 = 5, config = makeConfig()) {
  const corners = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ].map(([e, n]) => {
    const ll = localToLonLat(e, n, config);
    return [Number(ll.lon.toFixed(10)), Number(ll.lat.toFixed(10))];
  });
  return JSON.stringify({
    type: "Feature",
    properties: { name: "test" },
    geometry: { type: "Polygon", coordinates: [corners] },
  });
}

function navCsv(rows, header = "t,lon,lat,heading_deg,fix_valid") {
  return [header, ...rows].join("\n") + "\n";
}

function beamCsv(rows, header = "t,line_id,ping_id,beam_id,across_m,along_m,depth_m") {
  return [header, ...rows].join("\n") + "\n";
}

function utc(offsetMs) {
  return formatUtc(BASE_MS + offsetMs);
}

async function processCustom({ navRows, beamRows, config = makeConfig(), area = areaText() }) {
  return processSurvey(
    {
      nav: { name: "nav.csv", text: navCsv(navRows) },
      beams: { name: "beams.csv", text: beamCsv(beamRows) },
      area: { name: "area.geojson", text: area },
      config: { name: "config.json", text: JSON.stringify(config) },
    },
    { synthetic: false, dataset: "custom" }
  );
}

/* ------------------------------------------------------------------ */
/* Acceptance: demo counts and truth                                   */
/* ------------------------------------------------------------------ */

test("Clean demo matches acceptance counts and truth", () => {
  const c = clean.counts;
  assert.equal(c.pings, 1000);
  assert.equal(c.beams, 101000);
  assert.equal(c.noNavPings, 0);
  assert.equal(c.noNavBeams, 0);
  assert.equal(c.suspectBeams, 0);
  assert.equal(c.untestedBeams, 0);
  assert.equal(c.rawFilledCells, 6300);
  assert.equal(c.rawEmptyCells, 0);
  assert.equal(c.reviewedFilledCells, 6300);
  assert.equal(clean.events.length, 0);
  assert.equal(clean.errors.length, 0);
  assert.equal(clean.duplicates.total, 0);
  assert.equal(clean.grid.cols, 42);
  assert.equal(clean.grid.rows, 150);
  assert.equal(clean.grid.totalCells, 6300);
  assert.equal(clean.summary.synthetic, true);
});

test("Faulty demo matches acceptance counts and truth", () => {
  const c = faulty.counts;
  assert.equal(c.pings, 1000);
  assert.equal(c.beams, 99950);
  assert.equal(c.navRows, 213);
  assert.equal(c.noNavPings, 44);
  assert.equal(c.noNavBeams, 4444);
  assert.equal(c.suspectBeams, 1);
  assert.equal(c.untestedBeams, 0);
  assert.equal(c.rawFilledCells, 6023);
  assert.equal(c.rawEmptyCells, 277);
  assert.equal(c.reviewedFilledCells, 6023);
  assert.equal(c.reviewedEmptyCells, 277);
  assert.equal(faulty.errors.length, 0);
  assert.equal(faulty.duplicates.total, 0);
  for (const [key, value] of Object.entries(truth.datasets.faulty.expected)) {
    const actualKey = TRUTH_COUNT_KEYS[key] || key;
    assert.equal(c[actualKey], value, `faulty count ${key}`);
  }
  for (const [key, value] of Object.entries(truth.datasets.clean.expected)) {
    const actualKey = TRUTH_COUNT_KEYS[key] || key;
    assert.equal(clean.counts[actualKey], value, `clean count ${key}`);
  }
});

test("Faulty events: one navigation gap and one depth outlier with source rows", () => {
  assert.equal(faulty.events.length, 2);
  const [gap, spike] = faulty.events;
  assert.equal(gap.type, "NAVIGATION_GAP");
  assert.equal(gap.startMs, BASE_MS + 39000);
  assert.equal(gap.endMs, BASE_MS + 48000);
  assert.equal(gap.value, 9000);
  assert.equal(gap.threshold, 2000);
  assert.equal(gap.affectedPings, 44);
  assert.equal(gap.startFile, "nav.csv");
  assert.equal(gap.startLine, 41);
  assert.equal(gap.endLine, 42);
  assert.equal(faulty.pings.navStatus[findPingIndex(faulty.pings.timeMs, BASE_MS + 39000)], NAV_STATUS.FIX);
  assert.equal(faulty.pings.navStatus[findPingIndex(faulty.pings.timeMs, BASE_MS + 39200)], NAV_STATUS.NO_NAV);
  assert.equal(faulty.pings.navStatus[findPingIndex(faulty.pings.timeMs, BASE_MS + 47800)], NAV_STATUS.NO_NAV);
  assert.equal(faulty.pings.navStatus[findPingIndex(faulty.pings.timeMs, BASE_MS + 48000)], NAV_STATUS.FIX);

  assert.equal(spike.type, "SUSPECT_DEPTH");
  assert.equal(spike.startMs, BASE_MS + 150000);
  assert.equal(spike.endMs, BASE_MS + 150000);
  assert.equal(spike.lineId, "2");
  assert.equal(spike.pingId, "151");
  assert.equal(spike.beamId, 50);
  assert.equal(spike.file, "beams.csv");
  assert.equal(spike.line, 65702);
  assert.equal(spike.threshold, 1.5);
  assert.ok(Math.abs(spike.value - 6.0) < 0.05);
  assert.ok(spike.beamIndex >= 0);
  assert.ok(Math.abs(spike.details.depth_m - spike.details.local_median_m) > 1.5);
  const cleanSpike = clean.beams.localMedian[spike.beamIndex];
  assert.ok(Number.isFinite(cleanSpike));
  assert.equal(clean.beams.flags[spike.beamIndex] & FLAGS.SUSPECT_DEPTH, 0);
  assert.equal(faulty.beams.flags[spike.beamIndex] & FLAGS.SUSPECT_DEPTH, FLAGS.SUSPECT_DEPTH);
});

test("Faulty NO_NAV beams are absent from the map geometry and grid", () => {
  let noNavCount = 0;
  for (let b = 0; b < faulty.beams.count; b++) {
    if (faulty.beams.flags[b] & FLAGS.NO_NAV) {
      noNavCount++;
      assert.ok(Number.isNaN(faulty.beams.E[b]));
      assert.ok(Number.isNaN(faulty.beams.N[b]));
      assert.equal(faulty.beams.cellRaw[b], -1);
      assert.equal(faulty.beams.cellRev[b], -1);
    }
  }
  assert.equal(noNavCount, 4444);
  const noNavPings = [];
  for (let p = 0; p < faulty.pings.count; p++) {
    if (faulty.pings.navStatus[p] === NAV_STATUS.NO_NAV) noNavPings.push(p);
  }
  assert.equal(noNavPings.length, 44);
  assert.equal(formatClock(faulty.pings.timeMs[noNavPings[0]], true), "06:00:39.200");
  assert.equal(formatClock(faulty.pings.timeMs[noNavPings[noNavPings.length - 1]], true), "06:00:47.800");
});

/* ------------------------------------------------------------------ */
/* Geometry and navigation                                             */
/* ------------------------------------------------------------------ */

test("Beam offset: h=0 a=10 is 10 m east, h=90 a=10 is 10 m south", () => {
  const north = beamOffset(10, 0, 0);
  assert.ok(Math.abs(north.e - 10) < 1e-9);
  assert.ok(Math.abs(north.n) < 1e-9);
  const south = beamOffset(10, 0, 90);
  assert.ok(Math.abs(south.e) < 1e-9);
  assert.ok(Math.abs(south.n + 10) < 1e-9);
});

test("Heading interpolation 359 -> 1 passes through 0 along the shortest arc", () => {
  assert.ok(Math.abs(interpolateHeading(359, 1, 0.5)) < 1e-9);
  assert.ok(Math.abs(interpolateHeading(359, 1, 0.25) - 359.5) < 1e-9);
  assert.ok(Math.abs(interpolateHeading(10, 350, 0.5) - 0) < 1e-9);
  assert.ok(Math.abs(interpolateHeading(0, 90, 0.5) - 45) < 1e-9);
});

test("Azimuthal equidistant projection round-trips local metres and WGS84", () => {
  const origin = makeConfig();
  const originPoint = localToLonLat(0, 0, origin);
  assert.ok(Math.abs(originPoint.lon - 30) < 1e-12);
  assert.ok(Math.abs(originPoint.lat - 60) < 1e-12);
  for (const [e, n] of [
    [50, 300],
    [-180, 25],
    [400, -750],
    [0, 117.5],
  ]) {
    const ll = localToLonLat(e, n, origin);
    const back = lonLatToLocal(ll.lon, ll.lat, origin);
    assert.ok(Math.hypot(back.e - e, back.n - n) < 1e-6, `roundtrip ${e},${n}`);
  }
});

test("Navigation interpolation: exact fix, 2.000 s gap ok, 2.001 s gap NO_NAV, boundaries valid", () => {
  const p0 = { tMs: 0, E: 0, N: 0, headingDeg: 359, sourceLine: 2 };
  const p1 = { tMs: 2000, E: 20, N: 10, headingDeg: 1, sourceLine: 3 };
  const resolver = buildNavResolver([p0, p1], 2000);
  const exact = resolver.resolve(0);
  assert.equal(exact.status, NAV_STATUS.FIX);
  assert.equal(exact.E, 0);
  const mid = resolver.resolve(1000);
  assert.equal(mid.status, NAV_STATUS.INTERPOLATED);
  assert.ok(Math.abs(mid.E - 10) < 1e-9);
  assert.ok(Math.abs(mid.N - 5) < 1e-9);
  assert.ok(Math.abs(mid.headingDeg) < 1e-9);
  assert.equal(resolver.resolve(2000).status, NAV_STATUS.FIX);
  assert.equal(resolver.resolve(-1).status, NAV_STATUS.NO_NAV);
  assert.equal(resolver.resolve(2001).status, NAV_STATUS.NO_NAV);

  const longResolver = buildNavResolver(
    [p0, { ...p1, tMs: 2001 }],
    2000
  );
  assert.equal(longResolver.resolve(2000).status, NAV_STATUS.NO_NAV);
  assert.equal(longResolver.resolve(1999).status, NAV_STATUS.NO_NAV);
  assert.equal(longResolver.resolve(0).status, NAV_STATUS.FIX);
  assert.equal(longResolver.resolve(2001).status, NAV_STATUS.FIX);
  /* No extrapolation beyond the last valid position. */
  assert.equal(longResolver.resolve(2500).status, NAV_STATUS.NO_NAV);
});

/* ------------------------------------------------------------------ */
/* Parsing, validation, duplicates                                     */
/* ------------------------------------------------------------------ */

test("CSV validation: exact duplicates counted once; contradictory duplicates and bad values logged with file/line", () => {
  const navText = navCsv([
    "2026-01-01T00:00:00.000Z,30,60,0,1",
    "2026-01-01T00:00:00.000Z,30,60,0,1",
    "2026-01-01T00:00:01.000Z,30,60,0,1",
    "2026-01-01T00:00:01.000Z,30.001,60,0,1",
    "2026-01-01T00:00:02.000Z,30,60,0,1",
    "2026-01-01T00:00:03.000Z,not-a-number,60,0,1",
    "2026-01-01T00:00:04.000Z,181,60,0,1",
    "2026-01-01T00:00:05.000Z,30,-91,0,1",
    "2026-01-01T00:00:06.000Z,30,60,,1",
    "2026-01-01T00:00:07.000Z,30,60,0,2",
  ]);
  const nav = parseNavCsv(navText, "nav.csv");
  assert.equal(nav.exactDuplicates, 1);
  assert.equal(nav.rowCount, 10);
  assert.equal(nav.rows.length, 3);
  assert.equal(nav.errors.length, 6);
  const kinds = nav.errors.map((e) => e.kind);
  assert.ok(kinds.includes("DUPLICATE_NAV_TIME"));
  assert.ok(kinds.filter((k) => k === "INVALID_NAV").length === 5);
  for (const error of nav.errors) {
    assert.equal(error.file, "nav.csv");
    assert.ok(Number.isInteger(error.line) && error.line >= 2);
  }
  const duplicate = nav.errors.find((e) => e.kind === "DUPLICATE_NAV_TIME");
  assert.equal(duplicate.line, 5);
  assert.ok(duplicate.message.includes("line 4") || duplicate.message.includes("line 5"));

  const beamHeader = "t,line_id,ping_id,beam_id,across_m,along_m,depth_m";
  const beamsText = beamCsv(
    [
      "2026-01-01T00:00:00.000Z,1,1,0,0.0,0.0,10.000",
      "2026-01-01T00:00:00.000Z,1,1,0,0.0,0.0,10.000",
      "2026-01-01T00:00:00.000Z,1,1,0,0.0,0.0,11.000",
      "2026-01-01T00:00:00.200Z,1,1,1,0.5,0.0,10.000",
      "2026-01-01T00:00:00.000Z,1,1,2,1.0,0.0,-0.100",
      "2026-01-01T00:00:00.000Z,1,1,3,,0.0,10.000",
      "2026-01-01T00:00:00.000Z,1,1,4,1.5,0.0,10.000",
    ],
    beamHeader
  );
  const beams = parseBeamsCsv(beamsText, "beams.csv");
  assert.equal(beams.exactDuplicates, 1);
  assert.equal(beams.rows.length, 2);
  assert.equal(beams.errors.length, 4);
  const beamKinds = beams.errors.map((e) => e.kind);
  assert.ok(beamKinds.includes("DUPLICATE_BEAM_KEY"));
  assert.ok(beamKinds.includes("PING_TIME_MISMATCH"));
  assert.ok(beamKinds.filter((k) => k === "INVALID_BEAM").length === 2);
  const dup = beams.errors.find((e) => e.kind === "DUPLICATE_BEAM_KEY");
  assert.equal(dup.line, 4);
  const mismatch = beams.errors.find((e) => e.kind === "PING_TIME_MISMATCH");
  assert.equal(mismatch.line, 5);
  for (const error of beams.errors) {
    assert.equal(error.file, "beams.csv");
    assert.ok(error.line >= 2);
  }
});

test("Parser rejects bad headers and invalid config values gracefully", () => {
  const nav = parseNavCsv("wrong,header\n1,2\n", "nav.csv");
  assert.equal(nav.rows.length, 0);
  assert.equal(nav.errors[0].kind, "CSV_HEADER");
  const beams = parseBeamsCsv("wrong,header\n1,2\n", "beams.csv");
  assert.equal(beams.rows.length, 0);
  assert.equal(beams.errors[0].kind, "CSV_HEADER");
  const cfg = parseConfigJson('{"max_gap_ms": -1, "cell_m": "x", "spike_m": 1.5, "origin_lon": 30, "origin_lat": 60}', "config.json");
  assert.equal(cfg.config.max_gap_ms, 2000);
  assert.equal(cfg.config.cell_m, 2);
  assert.ok(cfg.errors.length >= 2);
  const area = parseAreaGeoJson("not json", "area.geojson", makeConfig());
  assert.equal(area.ringsLocal, null);
  assert.equal(area.errors[0].kind, "INVALID_AREA");
});

/* ------------------------------------------------------------------ */
/* Spike rule and untested rule                                        */
/* ------------------------------------------------------------------ */

test("Depth rule: median of up to four directly adjacent beam numbers; suspect > spike_m; untested when fewer than 3 values", async () => {
  const config = makeConfig();
  const navRows = [utc(0) + ",30,60,0,1", utc(1000) + ",30,60,0,1", utc(2000) + ",30,60,0,1"];
  /* beams 0..4 at t=1 s; one outlier at beam 4. */
  const rows = [
    [utc(1000), 1, 1, 0, -1.0, 0, 10.0],
    [utc(1000), 1, 1, 1, -0.5, 0, 10.0],
    [utc(1000), 1, 1, 2, 0.0, 0, 10.0],
    [utc(1000), 1, 1, 3, 0.5, 0, 10.0],
    [utc(1000), 1, 1, 4, 1.0, 0, 20.0],
  ].map((r) => r.join(","));
  const result = await processCustom({ navRows, beamRows: rows, config });
  assert.equal(result.pings.count, 1);
  const suspectIndexes = [];
  for (let b = 0; b < result.beams.count; b++) {
    if (result.beams.flags[b] & FLAGS.SUSPECT_DEPTH) suspectIndexes.push(result.beams.beamId[b]);
  }
  assert.deepEqual(suspectIndexes, [4]);
  assert.equal(result.beams.flags[4] & FLAGS.UNTESTED, 0);
  assert.ok(Math.abs(result.beams.localMedian[4] - 10) < 1e-9);
  assert.ok(Math.abs(result.beams.deviation[4] - 10) < 1e-9);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].type, "SUSPECT_DEPTH");
  assert.equal(result.events[0].beamId, 4);

  /* Only two beams: each has one neighbour -> untested, never suspect, retained in reviewed grid. */
  const twoRows = [
    [utc(1000), 1, 1, 0, -0.5, 0, 10.0].join(","),
    [utc(1000), 1, 1, 1, 0.5, 0, 20.0].join(","),
  ];
  const two = await processCustom({ navRows: navRows.slice(0, 3), beamRows: twoRows, config });
  assert.equal(two.beams.count, 2);
  for (let b = 0; b < 2; b++) {
    assert.ok(two.beams.flags[b] & FLAGS.UNTESTED);
    assert.equal(two.beams.flags[b] & FLAGS.SUSPECT_DEPTH, 0);
  }
  assert.equal(two.events.length, 0);
  assert.equal(two.counts.reviewedFilledCells, two.counts.rawFilledCells);
});

test("Threshold is strict: deviation exactly equal to spike_m is not flagged", async () => {
  const navRows = [utc(0) + ",30,60,0,1", utc(1000) + ",30,60,0,1", utc(2000) + ",30,60,0,1"];
  const rows = [
    [utc(1000), 1, 1, 0, -1.0, 0, 10.0],
    [utc(1000), 1, 1, 1, -0.5, 0, 10.0],
    [utc(1000), 1, 1, 2, 0.0, 0, 10.0],
    [utc(1000), 1, 1, 3, 0.5, 0, 10.0],
    [utc(1000), 1, 1, 4, 1.0, 0, 11.5],
  ].map((r) => r.join(","));
  const result = await processCustom({ navRows, beamRows: rows, config: makeConfig({ spike_m: 1.5 }) });
  /* beam 4: neighbours are beam 3 (10) and beam 2 (10), deviation exactly 1.5 */
  assert.equal(result.beams.flags[4] & FLAGS.SUSPECT_DEPTH, 0);
  assert.equal(result.counts.suspectBeams, 0);
});

test("NO_NAV pings keep profile depth rows but no georeferenced points", async () => {
  const config = makeConfig();
  const navRows = [utc(0) + ",30,60,0,1", utc(5000) + ",30,60,0,1"];
  const rows = [
    [utc(1000), 1, 1, 0, -1.0, 0, 10.0],
    [utc(1000), 1, 1, 1, -0.5, 0, 10.0],
    [utc(1000), 1, 1, 2, 0.0, 0, 10.0],
  ].map((r) => r.join(","));
  const result = await processCustom({ navRows, beamRows: rows, config });
  assert.equal(result.counts.noNavPings, 1);
  assert.equal(result.counts.noNavBeams, 3);
  assert.equal(result.pings.navStatus[0], NAV_STATUS.NO_NAV);
  for (let b = 0; b < 3; b++) {
    assert.ok(result.beams.flags[b] & FLAGS.NO_NAV);
    assert.ok(Number.isNaN(result.beams.E[b]));
    assert.equal(result.beams.cellRaw[b], -1);
    assert.ok(Number.isFinite(result.beams.depthM[b]));
  }
  assert.equal(result.counts.rawFilledCells, 0);
  assert.equal(result.counts.totalCells, 25);
  assert.equal(result.events.filter((e) => e.type === "NAVIGATION_GAP").length, 1);
  assert.ok(result.events[0].value >= 5000);
});

/* ------------------------------------------------------------------ */
/* Grid, exports, summary                                              */
/* ------------------------------------------------------------------ */

test("Faulty grid gaps: 277 empty cells; east strip is right of the second line", () => {
  const gaps = buildGapsGeoJson(faulty, "raw");
  const gapsReviewed = buildGapsGeoJson(faulty, "reviewed");
  assert.equal(gaps.type, "FeatureCollection");
  assert.equal(gaps.features.length, 277);
  assert.equal(gapsReviewed.features.length, 277);
  const byKey = new Map();
  for (const feature of gaps.features) {
    const p = feature.properties;
    assert.equal(feature.geometry.type, "Polygon");
    assert.equal(p.cell_m, 2);
    assert.equal(p.mode, "raw");
    assert.ok(Number.isInteger(p.row) && Number.isInteger(p.col));
    const ring = feature.geometry.coordinates[0];
    assert.equal(ring.length, 5);
    assert.deepEqual(ring[0], ring[4]);
    for (const [lon, lat] of ring) {
      assert.ok(lon >= 29 && lon <= 31);
      assert.ok(lat >= 59 && lat <= 61);
    }
    byKey.set(`${p.row}:${p.col}`, p);
    assert.equal(gapsReviewed.features.some((f) => f.properties.row === p.row && f.properties.col === p.col), true);
  }
  /* nav-gap block: rows 59..71, columns 0..16 = 221 */
  let navGapBlock = 0;
  let eastStrip = 0;
  for (const feature of gaps.features) {
    const { row, col } = feature.properties;
    if (row >= 59 && row <= 71 && col >= 0 && col <= 16) navGapBlock++;
    if (col >= 38 && col <= 41) {
      eastStrip++;
      assert.ok(row >= 61 && row <= 74, `east strip row ${row}`);
    }
  }
  assert.equal(navGapBlock, 221);
  assert.equal(eastStrip, 56);
  /* East strip cell centre is east of the second survey line (E=36 m). */
  const sample = gaps.features.find((f) => f.properties.col === 38 && f.properties.row === 61);
  const ring = sample.geometry.coordinates[0];
  const config = faulty.config;
  const centerE = ring.slice(0, 4).reduce((sum, [lon, lat]) => sum + lonLatToLocal(lon, lat, config).e, 0) / 4;
  assert.ok(centerE > 36, `east strip centre E=${centerE}`);
  assert.equal(buildGapsGeoJsonText(faulty, "raw").endsWith("\n"), true);
});

test("Events CSV has documented columns, source lines, and both faulty events", () => {
  const csv = buildEventsCsv(faulty);
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines.length, 3);
  const header = lines[0].split(",");
  assert.deepEqual(header, [
    "type",
    "start_utc",
    "end_utc",
    "line_id",
    "ping_id",
    "beam_id",
    "value",
    "threshold",
    "unit",
    "file",
    "line",
    "start_file",
    "start_line",
    "end_file",
    "end_line",
    "affected_pings",
    "details",
  ]);
  assert.ok(lines[1].startsWith("NAVIGATION_GAP,2026-05-01T06:00:39.000Z,2026-05-01T06:00:48.000Z,"));
  assert.ok(lines[1].includes(",nav.csv,41,nav.csv,41,nav.csv,42,44,"));
  assert.ok(lines[2].startsWith("SUSPECT_DEPTH,2026-05-01T06:02:30.000Z,2026-05-01T06:02:30.000Z,2,151,50,"));
  assert.ok(lines[2].includes(",beams.csv,65702,beams.csv,65702,beams.csv,65702,,"));
  const cleanCsv = buildEventsCsv(clean);
  assert.equal(cleanCsv.trimEnd().split("\n").length, 1);
});

test("Summary includes version, file SHA-256, parameters, counts, coverage and no current timestamp", async () => {
  const summary = faulty.summary;
  assert.equal(summary.version, "1.1.0");
  assert.equal(summary.kind, "survey");
  assert.equal(summary.parameters.max_gap_ms, 2000);
  assert.equal(summary.parameters.cell_m, 2);
  assert.equal(summary.parameters.spike_m, 1.5);
  assert.equal(summary.counts.no_nav_pings, 44);
  assert.equal(summary.counts.suspect_beams, 1);
  assert.equal(summary.coverage.raw.filled_cells, 6023);
  assert.equal(summary.coverage.reviewed.filled_cells, 6023);
  assert.equal(summary.coverage.cells_total, 6300);
  assert.equal(summary.rows.nav_rows, 213);
  assert.equal(summary.rows.beam_rows, 99950);
  assert.equal(summary.events.navigation_gaps, 1);
  assert.equal(summary.events.suspect_depth, 1);
  assert.equal(summary.inputs.length, 4);
  for (const input of summary.inputs) {
    const bytes = fs.readFileSync(path.join(ROOT, "demo", "faulty", input.name));
    const expected = crypto.createHash("sha256").update(bytes).digest("hex");
    assert.equal(input.sha256, expected, input.name);
    assert.equal(input.bytes, bytes.length, input.name);
  }
  const text = buildSummaryText(faulty);
  assert.equal(text, buildSummaryText(faulty));
  assert.ok(!/generated_at|measured_at|timestamp|current_time/i.test(text));
  const fresh = await processSurvey(demoFiles.faulty, { synthetic: true, dataset: "faulty" });
  assert.equal(buildSummaryText(fresh), text);
});

/* ------------------------------------------------------------------ */
/* Rewind determinism and state engine                                 */
/* ------------------------------------------------------------------ */

test("Rewind 180 s -> 30 s -> 180 s yields identical counters, grid counts and medians", () => {
  const times = faulty.pings.timeMs;
  const t180 = BASE_MS + 180000;
  const t30 = BASE_MS + 30000;
  const p180 = findPingIndex(times, t180);
  const p30 = findPingIndex(times, t30);
  const engine = new GridState(faulty, "raw");
  engine.rebuild(p180);
  const snapA = engine.snapshot();
  assert.equal(snapA.filledCells, faulty.prefix.coverageRawByPing[p180 + 1]);
  assert.equal(snapA.suspectBeams, faulty.prefix.suspectByPing[p180 + 1]);
  assert.equal(snapA.beams, faulty.prefix.beamsByPing[p180 + 1]);
  engine.rebuild(p30);
  const snap30 = engine.snapshot();
  assert.ok(snap30.filledCells < snapA.filledCells);
  engine.rebuild(p180);
  const snapB = engine.snapshot();
  assert.deepEqual(snapB, snapA);
  /* Forward playback-style advance from 30 s must equal a full rebuild. */
  engine.rebuild(p30);
  engine.advanceTo(p180);
  const snapAdvance = engine.snapshot();
  assert.deepEqual(snapAdvance, snapA);
  /* At 30 s suspect count has not yet seen the 150 s outlier. */
  assert.equal(snap30.suspectBeams, 0);
  assert.equal(snapA.suspectBeams, 1);
  /* At the end of the route raw and reviewed coverage match the summary. */
  engine.rebuild(faulty.pings.count - 1);
  assert.equal(engine.filledCells, 6023);
  engine.setMode("reviewed");
  assert.equal(engine.mode, "reviewed");
  assert.equal(engine.filledCells, 6023);
  assert.equal(engine.pingIndex, faulty.pings.count - 1);
});

test("Prefix coverage and suspect counters are monotonic and consistent at every ping", () => {
  for (const dataset of [clean, faulty]) {
    let prevBeams = 0;
    let prevSuspect = 0;
    let prevNoNav = 0;
    let prevCovRaw = 0;
    let prevCovRev = 0;
    for (let p = 0; p < dataset.pings.count; p++) {
      const i = p + 1;
      assert.ok(dataset.prefix.beamsByPing[i] >= prevBeams);
      assert.ok(dataset.prefix.suspectByPing[i] >= prevSuspect);
      assert.ok(dataset.prefix.noNavByPing[i] >= prevNoNav);
      assert.ok(dataset.prefix.coverageRawByPing[i] >= prevCovRaw);
      assert.ok(dataset.prefix.coverageRevByPing[i] >= prevCovRev);
      prevBeams = dataset.prefix.beamsByPing[i];
      prevSuspect = dataset.prefix.suspectByPing[i];
      prevNoNav = dataset.prefix.noNavByPing[i];
      prevCovRaw = dataset.prefix.coverageRawByPing[i];
      prevCovRev = dataset.prefix.coverageRevByPing[i];
    }
    assert.equal(prevBeams, dataset.beams.count);
    assert.equal(prevSuspect, dataset.counts.suspectBeams);
    assert.equal(prevNoNav, dataset.counts.noNavPings);
    assert.equal(prevCovRaw, dataset.counts.rawFilledCells);
    assert.equal(prevCovRev, dataset.counts.reviewedFilledCells);
  }
});

test("Keyboard shortcuts map only unmodified playback keys", () => {
  assert.equal(keyboardAction("Space"), "toggle-playback");
  assert.equal(keyboardAction("ArrowLeft"), "previous-ping");
  assert.equal(keyboardAction("ArrowRight"), "next-ping");
  assert.equal(keyboardAction("Home"), "reset-time");
  assert.equal(keyboardAction("End"), "last-ping");
  assert.equal(keyboardAction("KeyN"), "next-issue");
  assert.equal(keyboardAction("KeyN", { ctrlKey: true }), null);
  assert.equal(keyboardAction("KeyN", { metaKey: true }), null);
  assert.equal(keyboardAction("Space", { altKey: true }), null);
  assert.equal(keyboardAction("KeyN", { shiftKey: true }), null);
  assert.equal(keyboardAction("Escape"), null);
});

test("Time helpers accept strict UTC with milliseconds and format clocks", () => {
  assert.equal(parseUtcMs("2026-05-01T06:00:00.000Z"), BASE_MS);
  assert.equal(parseUtcMs("2026-05-01T06:00:00Z"), null);
  assert.equal(parseUtcMs("2026-02-30T06:00:00.000Z"), null);
  assert.equal(formatClock(BASE_MS + 39200, true), "06:00:39.200");
  assert.equal(formatClock(BASE_MS + 39200, false), "06:00:39");
});

test("Median helper handles odd and even samples", () => {
  assert.equal(medianOf([3, 1, 2]), 2);
  assert.equal(medianOf([1, 2, 3, 4]), 2.5);
  assert.ok(Number.isNaN(medianOf([])));
});

/* ------------------------------------------------------------------ */
/* v1.0: separate georeferenced import and real NOAA fragment          */
/* ------------------------------------------------------------------ */

test("Georeferenced beam CSV validates required/optional columns and duplicates", () => {
  const required = "t,line_id,ping_id,beam_id,lon,lat,depth_m";
  const text = [
    required,
    `${utc(0)},L1,1,0,-147.5,59.0,1000.0`,
    `${utc(0)},L1,1,0,-147.5,59.0,1000.0`,
    `${utc(0)},L1,1,1,-147.4,59.0,1001.0`,
    `${utc(1000)},L1,1,1,-147.4,59.0,1001.0`,
    `${utc(0)},L1,1,2,181.0,59.0,1000.0`,
    `${utc(0)},L1,1,3,-147.4,59.0,-2.0`,
    `${utc(1000)},L1,1,4,-147.4,59.0,1000.0`,
  ].join("\n") + "\n";
  const parsed = parseGeoreferencedBeamsCsv(text, "georef.csv");
  assert.equal(parsed.exactDuplicates, 1);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.errors.length, 4);
  assert.ok(parsed.errors.some((e) => e.kind === "DUPLICATE_BEAM_KEY" && e.line === 5));
  assert.ok(parsed.errors.some((e) => e.kind === "PING_TIME_MISMATCH" && e.line === 8));
  assert.ok(parsed.errors.some((e) => e.kind === "INVALID_GEOREF_BEAM" && e.line === 6));
  assert.ok(parsed.errors.some((e) => e.kind === "INVALID_GEOREF_BEAM" && e.line === 7));

  const optional = [
    `${required},across_m,heading_deg`,
    `${utc(0)},L1,1,0,-147.5,59.0,1000.0,-10.5,174.3`,
  ].join("\n") + "\n";
  const parsedOptional = parseGeoreferencedBeamsCsv(optional, "mblist.csv");
  assert.equal(parsedOptional.rows.length, 1);
  assert.equal(parsedOptional.hasAcross, true);
  assert.equal(parsedOptional.hasHeading, true);
  assert.equal(parsedOptional.rows[0].acrossM, -10.5);
  assert.equal(parsedOptional.rows[0].headingDeg, 174.3);
});

test("Real NOAA B00155 fragment imports as georeferenced beams without re-georeferencing", async () => {
  const dir = path.join(ROOT, "real-data", "noaa-b00155");
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  const files = {
    beams: { name: "88219-0730_beams.csv", text: read("88219-0730_beams.csv") },
    area: { name: "area.geojson", text: read("area.geojson") },
    config: { name: "config.json", text: read("config.json") },
  };
  const provenance = JSON.parse(read("provenance.json"));
  const result = await processGeoreferencedSurvey(files, {
    synthetic: false,
    dataset: "real",
    provenance,
  });
  const c = result.counts;
  assert.equal(result.kind, "georef");
  assert.equal(c.pings, 480);
  assert.equal(c.beams, 6832);
  assert.equal(c.noNavPings, 0);
  assert.equal(c.noNavBeams, 0);
  assert.equal(c.suspectBeams, 4);
  assert.equal(c.untestedBeams, 13);
  assert.equal(c.totalCells, 6480);
  assert.equal(c.rawFilledCells, 2567);
  assert.equal(c.reviewedFilledCells, 2567);
  assert.equal(result.events.length, 4);
  assert.ok(result.events.every((e) => e.type === "SUSPECT_DEPTH"));
  assert.deepEqual(
    result.events.map((e) => [e.pingId, e.beamId, e.line]),
    [
      ["166", 2, 2381],
      ["166", 3, 2382],
      ["179", 2, 2563],
      ["384", 1, 5468],
    ]
  );
  assert.equal(result.nav.count, 0);
  for (let p = 0; p < result.pings.count; p++) {
    assert.equal(result.pings.navStatus[p], NAV_STATUS.GEOREF);
  }
  for (let b = 0; b < result.beams.count; b++) {
    assert.equal(result.beams.flags[b] & FLAGS.NO_NAV, 0);
    assert.ok(Number.isFinite(result.beams.E[b]));
    assert.ok(Number.isFinite(result.beams.N[b]));
  }
  assert.equal(result.summary.kind, "georeferenced_beams");
  assert.equal(result.summary.synthetic, false);
  assert.equal(result.summary.provenance.cruise_id, "B00155");
  assert.equal(result.summary.inputs.length, 3);
  assert.equal(result.summary.version, "1.1.0");
  const gap = buildGapsGeoJson(result, "raw");
  assert.equal(gap.features.length, 3913);
  assert.equal(gap.features[0].properties.cell_m, 50);
  assert.equal(result.grid.originE, -900);
  assert.equal(result.grid.originN, -4500);
});

test("All real fragment points match independent MB-System mblist output (>= 10 required)", async () => {
  const dir = path.join(ROOT, "real-data", "noaa-b00155");
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  const verification = JSON.parse(read("verification.json"));
  assert.equal(verification.all_normalized_rows_match_mblist, true);
  assert.equal(verification.all_noaa_xyz_rows_match_mblist, true);
  assert.ok(verification.matched_sample_count >= 10);
  assert.ok(verification.sample_matches.length >= 10);

  const config = JSON.parse(read("config.json"));
  const files = {
    beams: { name: "88219-0730_beams.csv", text: read("88219-0730_beams.csv") },
    area: { name: "area.geojson", text: read("area.geojson") },
    config: { name: "config.json", text: read("config.json") },
  };
  const result = await processGeoreferencedSurvey(files, { synthetic: false, dataset: "real" });
  const byKey = new Map();
  for (let b = 0; b < result.beams.count; b++) {
    const p = result.beams.pingIndex[b];
    byKey.set(`${result.pings.pingId[p]}:${result.beams.beamId[b]}`, result.beams);
    byKey.set(`index:${result.pings.pingId[p]}:${result.beams.beamId[b]}`, b);
  }
  let matched = 0;
  for (const line of read("88219-0730.mblist.tsv").trim().split("\n")) {
    const [unixRaw, pingRaw, beamRaw, lonRaw, latRaw, depthRaw] = line.split("\t").map((v) => v.trim());
    const b = byKey.get(`index:${pingRaw}:${beamRaw}`);
    assert.notEqual(b, undefined, `missing mblist point ping ${pingRaw} beam ${beamRaw}`);
    const beams = byKey.get(`${pingRaw}:${beamRaw}`);
    const local = lonLatToLocal(Number(lonRaw), Number(latRaw), config);
    assert.ok(Math.abs(beams.E[b] - local.e) < 1e-6);
    assert.ok(Math.abs(beams.N[b] - local.n) < 1e-6);
    assert.ok(Math.abs(beams.depthM[b] - Number(depthRaw)) < 1e-3);
    const p = beams.pingIndex[b];
    assert.ok(Math.abs(result.pings.timeMs[p] - Number(unixRaw) * 1000) < 0.5);
    matched++;
  }
  assert.equal(matched, 6832);
  assert.ok(matched >= 10);
});

test("Stream comparison: ideal equals file replay; degraded documents loss and late drops", () => {
  const comparison = JSON.parse(
    fs.readFileSync(path.join(ROOT, "examples", "stream", "comparison.json"), "utf8")
  );
  const ideal = comparison.scenarios.find((s) => s.name === "ideal");
  assert.ok(ideal);
  assert.equal(ideal.byte_identical_inputs.nav, true);
  assert.equal(ideal.byte_identical_inputs.beams, true);
  assert.equal(ideal.summary_events_gaps_equal, true);
  assert.deepEqual(Object.values(ideal.differences).filter((v) => v !== 0), []);
  assert.equal(ideal.stream_replay.pings, ideal.file_replay.pings);
  assert.equal(ideal.stream_replay.beams, ideal.file_replay.beams);
  assert.equal(ideal.stream_replay.raw_filled_cells, ideal.file_replay.raw_filled_cells);
  assert.equal(ideal.transport.nav.transport_lost, 0);
  assert.equal(ideal.transport.bathymetry.transport_lost, 0);
  assert.equal(ideal.transport.nav.late_dropped, 0);
  assert.equal(ideal.transport.bathymetry.late_dropped, 0);

  const degraded = comparison.scenarios.find((s) => s.name === "degraded");
  assert.ok(degraded);
  assert.equal(degraded.source_dataset, "faulty");
  assert.ok(degraded.transport.bathymetry.transport_lost > 0);
  assert.ok(degraded.transport.bathymetry.late_dropped > 0);
  assert.equal(
    degraded.stream_replay.pings,
    degraded.transport.bathymetry.committed
  );
  assert.ok(degraded.stream_replay.pings < degraded.file_replay.pings);
  assert.ok(degraded.stream_replay.beams < degraded.file_replay.beams);
  assert.equal(
    degraded.differences.raw_filled_cells,
    degraded.stream_replay.raw_filled_cells - degraded.file_replay.raw_filled_cells
  );
  assert.ok(comparison.late_policy.includes("late"));
  assert.ok(degraded.emulator_output.join("\n").includes("degraded"));
});

/* ------------------------------------------------------------------ */
/* v1.1 priorities: slope-aware flags, overlap, density, GeoTIFF, QA   */
/* ------------------------------------------------------------------ */

test("Slope-aware depth control avoids false flags on an asymmetric steep slope and flags only the outlier", async () => {
  const navRows = [utc(0) + ",30,60,0,1", utc(1000) + ",30,60,0,1", utc(2000) + ",30,60,0,1"];
  const rows = [];
  for (let id = 0; id < 21; id++) {
    const across = id - 10;
    const depth = 100 + 2 * across + (id === 10 ? 6 : 0);
    rows.push([utc(1000), 1, 1, id, across.toFixed(1), "0.0", depth.toFixed(3)].join(","));
  }
  const result = await processCustom({ navRows, beamRows: rows, config: makeConfig() });
  const suspects = [];
  for (let b = 0; b < result.beams.count; b++) {
    if (result.beams.flags[b] & FLAGS.SUSPECT_DEPTH) suspects.push(result.beams.beamId[b]);
  }
  assert.deepEqual(suspects, [10]);
  const outlierIndex = Array.from(result.beams.beamId).indexOf(10);
  assert.ok(outlierIndex >= 0);
  /* For the outlier, the slope-aware prediction is the linear seabed without the outlier. */
  const beam = outlierIndex;
  assert.ok(Math.abs(result.beams.expectedM[beam] - 100) < 1e-4);
  assert.ok(Math.abs(result.beams.deviation[beam] - 6) < 1e-4);
  assert.ok(Math.abs(result.beams.slopeM[beam] - 2) < 1e-4);
});

test("Overlapping survey lines: shared-cell depth differences are computed and summarised", () => {
  const cleanOverlap = clean.overlaps.raw;
  assert.equal(cleanOverlap.pairs.length, 1);
  const pair = cleanOverlap.pairs[0];
  assert.equal(pair.lineA, "1");
  assert.equal(pair.lineB, "2");
  assert.equal(pair.sharedCells, 1200);
  assert.equal(pair.cellIds.length, 1200);
  assert.ok(pair.maxAbsDiff < 0.05);
  assert.equal(pair.withinToleranceFraction, 1);
  assert.equal(cleanOverlap.cellDiff instanceof Float32Array, true);
  const faultyOverlap = faulty.overlaps.raw;
  assert.equal(faultyOverlap.pairs[0].sharedCells, 1096);
  assert.equal(faultyOverlap.pairs[0].withinToleranceFraction, 1);
  const recomputed = buildOverlapAnalysis(faulty, "raw");
  assert.equal(recomputed.pairs[0].sharedCells, 1096);
  assert.deepEqual(faulty.summary.overlap.raw.pairs, faulty.summary.overlap.reviewed.pairs);
  assert.ok(faulty.summary.overlap.raw.pairs[0].median_diff < 0.05);
});

test("Beam quality statistics aggregate suspects, untested beams and slope-aware deviations", () => {
  const faultyStats = computeBeamQualityStats(faulty);
  assert.equal(faultyStats.length, 101);
  const beam50 = faultyStats.find((item) => item.beamId === 50);
  assert.equal(beam50.total, 1000);
  assert.equal(beam50.tested, 1000);
  assert.equal(beam50.suspect, 1);
  assert.equal(beam50.untested, 0);
  assert.ok(beam50.maxAbsDeviation > 6);
  assert.equal(faulty.beamStats.length, 101);
  assert.equal(faulty.summary.beam_quality.distinct_beams, 101);
  assert.equal(faulty.summary.beam_quality.beams_with_suspects, 1);
  for (const item of clean.beamStats) {
    assert.equal(item.suspect, 0);
    assert.equal(item.untested, 0);
  }
});

test("GeoTIFF export is a north-up WGS84 Float32 raster with NaN gaps and depth medians", () => {
  const tiff = buildDepthGeoTiff(faulty, "raw");
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  assert.equal(tiff[0], 0x49);
  assert.equal(tiff[1], 0x49);
  assert.equal(view.getUint16(2, true), 42);
  const ifdOffset = view.getUint32(4, true);
  const count = view.getUint16(ifdOffset, true);
  const tags = new Map();
  for (let i = 0; i < count; i++) {
    const entry = ifdOffset + 2 + i * 12;
    const tag = view.getUint16(entry, true);
    const type = view.getUint16(entry + 2, true);
    const n = view.getUint32(entry + 4, true);
    const valueOffset = view.getUint32(entry + 8, true);
    tags.set(tag, { type, n, valueOffset, entry });
  }
  assert.equal(tags.get(256).valueOffset, 42);
  assert.equal(tags.get(257).valueOffset, 150);
  assert.equal(view.getUint16(tags.get(258).entry + 8, true), 32);
  assert.equal(view.getUint16(tags.get(339).entry + 8, true), 3);
  /* GeoKeyDirectory contains GeographicTypeGeoKey = 4326. */
  const geoCount = tags.get(34735).n;
  const geoOffset = tags.get(34735).valueOffset;
  const keys = [];
  for (let i = 0; i < geoCount; i++) keys.push(view.getUint16(geoOffset + i * 2, true));
  const idx = keys.indexOf(2048);
  assert.ok(idx >= 0);
  assert.equal(keys[idx + 3], 4326);
  /* ModelPixelScale and tiepoint are positive/north-up; image data is Float32. */
  const scaleOffset = tags.get(33550).valueOffset;
  assert.ok(view.getFloat64(scaleOffset, true) > 0);
  assert.ok(view.getFloat64(scaleOffset + 8, true) > 0);
  const tieOffset = tags.get(33922).valueOffset;
  assert.ok(Math.abs(view.getFloat64(tieOffset + 24, true) - 30) < 0.01);
  assert.ok(Math.abs(view.getFloat64(tieOffset + 32, true) - 60.003) < 0.01);
  const imageOffset = tags.get(273).valueOffset;
  let finite = 0;
  let nan = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < 42 * 150; i++) {
    const value = view.getFloat32(imageOffset + i * 4, true);
    if (Number.isFinite(value)) {
      finite++;
      if (value < min) min = value;
      if (value > max) max = value;
    } else {
      nan++;
    }
  }
  assert.equal(finite, 6023);
  assert.equal(nan, 277);
  assert.ok(min >= 11 && max <= 14);
  const reviewed = buildDepthGeoTiff(faulty, "reviewed");
  assert.equal(reviewed.length, tiff.length);
});

test("Survey QA Report is deterministic, includes beam statistics, overlap comparison and density", () => {
  const report = buildSurveyQaReport(faulty, "raw");
  assert.equal(report, buildSurveyQaReport(faulty, "raw"));
  for (const heading of [
    "# Survey QA Report",
    "## Inputs",
    "## Coverage and density",
    "## Beam quality statistics",
    "## Overlapping survey lines",
    "## Events",
  ]) {
    assert.ok(report.includes(heading), heading);
  }
  assert.ok(report.includes("SUSPECT_DEPTH beams (slope-aware) | 1"));
  assert.ok(report.includes("| 1 | 2 | 1096 |"));
  assert.ok(report.includes("| 50 | 1000 | 1000 | 1 | 0 | 0.10 |"));
  assert.ok(report.includes("NAVIGATION_GAP"));
  assert.ok(!/generated_at|measured_at|current_time/i.test(report));
});

test("Second real cruise B00156 is available through the shared georeferenced import", async () => {
  const dir = path.join(ROOT, "real-data", "noaa-b00156");
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  const files = {
    beams: { name: "88209-0320_beams.csv", text: read("88209-0320_beams.csv") },
    area: { name: "area.geojson", text: read("area.geojson") },
    config: { name: "config.json", text: read("config.json") },
  };
  const result = await processGeoreferencedSurvey(files, {
    synthetic: false,
    dataset: "real:noaa-b00156-88209-0320",
    provenance: JSON.parse(read("provenance.json")),
  });
  assert.equal(result.counts.pings, 195);
  assert.equal(result.counts.beams, 2820);
  assert.equal(result.counts.suspectBeams, 3);
  assert.equal(result.counts.untestedBeams, 1);
  assert.equal(result.counts.totalCells, 4356);
  assert.equal(result.counts.rawFilledCells, 1186);
  assert.equal(result.events.length, 3);
  assert.equal(result.summary.provenance.cruise_id, "B00156");
  const verification = JSON.parse(read("verification.json"));
  assert.equal(verification.all_normalized_rows_match_mblist, true);
  assert.equal(verification.all_noaa_xyz_rows_match_mblist, true);
  assert.ok(verification.matched_sample_count >= 10);
});
