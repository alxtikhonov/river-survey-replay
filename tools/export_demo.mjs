#!/usr/bin/env node
/*
 * Rebuild the static example exports from the checked-in demo inputs.
 *
 *   node tools/export_demo.mjs
 *
 * Writes examples/{clean,faulty}/{events.csv,gaps.geojson,summary.json}.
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
} from "../js/core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadFiles(dataset) {
  const dir = path.join(ROOT, "demo", dataset);
  const read = (name) => fs.readFile(path.join(dir, name), "utf8");
  return {
    nav: { name: "nav.csv", text: await read("nav.csv") },
    beams: { name: "beams.csv", text: await read("beams.csv") },
    area: { name: "area.geojson", text: await read("area.geojson") },
    config: { name: "config.json", text: await read("config.json") },
  };
}

for (const dataset of ["clean", "faulty"]) {
  const files = await loadFiles(dataset);
  const processed = await processSurvey(files, { synthetic: true, dataset });
  const outDir = path.join(ROOT, "examples", dataset);
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, "events.csv"), buildEventsCsv(processed), "utf8");
  await fs.writeFile(
    path.join(outDir, "gaps.geojson"),
    buildGapsGeoJsonText(processed, "raw"),
    "utf8"
  );
  await fs.writeFile(path.join(outDir, "summary.json"), buildSummaryText(processed), "utf8");
  console.log(
    `${dataset}: events=${processed.events.length}, gaps(raw)=${processed.counts.rawEmptyCells}, cells=${processed.counts.totalCells}`
  );
}

/* Real NOAA B00155 georeferenced fragment (separate import path). */
const realDir = path.join(ROOT, "real-data", "noaa-b00155");
const realRead = (name) => fs.readFile(path.join(realDir, name), "utf8");
const realFiles = {
  beams: { name: "88219-0730_beams.csv", text: await realRead("88219-0730_beams.csv") },
  area: { name: "area.geojson", text: await realRead("area.geojson") },
  config: { name: "config.json", text: await realRead("config.json") },
};
const realProvenance = JSON.parse(await realRead("provenance.json"));
const realProcessed = await processGeoreferencedSurvey(realFiles, {
  synthetic: false,
  dataset: "real",
  provenance: realProvenance,
});
const realOutDir = path.join(ROOT, "examples", "real");
await fs.mkdir(realOutDir, { recursive: true });
await fs.writeFile(path.join(realOutDir, "events.csv"), buildEventsCsv(realProcessed), "utf8");
await fs.writeFile(
  path.join(realOutDir, "gaps.geojson"),
  buildGapsGeoJsonText(realProcessed, "raw"),
  "utf8"
);
await fs.writeFile(path.join(realOutDir, "summary.json"), buildSummaryText(realProcessed), "utf8");
console.log(
  `real: events=${realProcessed.events.length}, gaps(raw)=${realProcessed.counts.rawEmptyCells}, cells=${realProcessed.counts.totalCells}, pings=${realProcessed.counts.pings}, beams=${realProcessed.counts.beams}`
);
