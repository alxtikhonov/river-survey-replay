#!/usr/bin/env node
/*
 * Rebuild the static example exports from the checked-in demo and real inputs.
 *
 *   node tools/export_demo.mjs
 *
 * Writes examples/{clean,faulty}/{events.csv,gaps.geojson,summary.json,
 * bathymetry_raw.tif,survey-qa-report.md} and one directory per real dataset
 * under examples/real/<dataset-id>/.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  processSurvey,
  processGeoreferencedSurvey,
  buildEventsCsv,
  buildGapsGeoJsonText,
  buildSummaryText,
  buildDepthGeoTiff,
  buildSurveyQaReport,
} from "../js/core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadDemoFiles(dataset) {
  const dir = path.join(ROOT, "demo", dataset);
  const read = (name) => fs.readFile(path.join(dir, name), "utf8");
  return {
    nav: { name: "nav.csv", text: await read("nav.csv") },
    beams: { name: "beams.csv", text: await read("beams.csv") },
    area: { name: "area.geojson", text: await read("area.geojson") },
    config: { name: "config.json", text: await read("config.json") },
  };
}

async function writeExports(outDir, processed) {
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, "events.csv"), buildEventsCsv(processed), "utf8");
  await fs.writeFile(
    path.join(outDir, "gaps.geojson"),
    buildGapsGeoJsonText(processed, "raw"),
    "utf8"
  );
  await fs.writeFile(path.join(outDir, "summary.json"), buildSummaryText(processed), "utf8");
  await fs.writeFile(
    path.join(outDir, "bathymetry_raw.tif"),
    buildDepthGeoTiff(processed, "raw")
  );
  await fs.writeFile(
    path.join(outDir, "survey-qa-report.md"),
    buildSurveyQaReport(processed, "raw"),
    "utf8"
  );
}

for (const dataset of ["clean", "faulty"]) {
  const files = await loadDemoFiles(dataset);
  const processed = await processSurvey(files, { synthetic: true, dataset });
  const outDir = path.join(ROOT, "examples", dataset);
  await writeExports(outDir, processed);
  console.log(
    `${dataset}: events=${processed.events.length}, gaps(raw)=${processed.counts.rawEmptyCells}, cells=${processed.counts.totalCells}, suspects=${processed.counts.suspectBeams}`
  );
}

/* Real NOAA fragments listed in real-data/manifest.json (separate import path). */
const manifest = JSON.parse(
  await fs.readFile(path.join(ROOT, "real-data", "manifest.json"), "utf8")
);
const realRoot = path.join(ROOT, "examples", "real");
await fs.rm(realRoot, { recursive: true, force: true });
for (const entry of manifest.datasets || []) {
  const dir = path.join(ROOT, "real-data", entry.directory);
  const read = (name) => fs.readFile(path.join(dir, name), "utf8");
  const files = {
    beams: { name: entry.beams, text: await read(entry.beams) },
    area: { name: entry.area, text: await read(entry.area) },
    config: { name: entry.config, text: await read(entry.config) },
  };
  const provenance = JSON.parse(await read(entry.provenance));
  const processed = await processGeoreferencedSurvey(files, {
    synthetic: false,
    dataset: `real:${entry.id}`,
    provenance,
  });
  const outDir = path.join(realRoot, entry.id);
  await writeExports(outDir, processed);
  console.log(
    `real:${entry.id}: events=${processed.events.length}, gaps(raw)=${processed.counts.rawEmptyCells}, cells=${processed.counts.totalCells}, pings=${processed.counts.pings}, beams=${processed.counts.beams}, suspects=${processed.counts.suspectBeams}`
  );
}
