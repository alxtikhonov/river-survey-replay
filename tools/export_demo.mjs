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
