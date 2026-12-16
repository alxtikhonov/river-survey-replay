#!/usr/bin/env node
/*
 * Run the Go stream emulator on the demo inputs, replay the reconstructed
 * files through the same processing engine, and write a deterministic
 * comparison report into examples/stream/.
 *
 *   node tools/stream_demo.mjs
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  processSurvey,
  buildEventsCsv,
  buildGapsGeoJsonText,
  buildSummaryText,
} from "../js/core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EMULATOR_DIR = path.join(ROOT, "stream-emulator");
const OUT_ROOT = path.join(ROOT, "examples", "stream");

function readDemo(dir) {
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  return {
    nav: { name: "nav.csv", text: read("nav.csv") },
    beams: { name: "beams.csv", text: read("beams.csv") },
    area: { name: "area.geojson", text: read("area.geojson") },
    config: { name: "config.json", text: read("config.json") },
  };
}

function readReconstructed(dir, areaText, configText) {
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  return {
    nav: { name: "nav.csv", text: read("nav.csv") },
    beams: { name: "beams.csv", text: read("beams.csv") },
    area: { name: "area.geojson", text: areaText },
    config: { name: "config.json", text: configText },
  };
}

function metrics(processed) {
  const c = processed.counts;
  return {
    pings: c.pings,
    beams: c.beams,
    no_nav_pings: c.noNavPings,
    no_nav_beams: c.noNavBeams,
    suspect_beams: c.suspectBeams,
    untested_beams: c.untestedBeams,
    raw_filled_cells: c.rawFilledCells,
    raw_empty_cells: c.rawEmptyCells,
    reviewed_filled_cells: c.reviewedFilledCells,
    reviewed_empty_cells: c.reviewedEmptyCells,
    raw_coverage: Number(c.rawCoverage.toFixed(6)),
    reviewed_coverage: Number(c.reviewedCoverage.toFixed(6)),
    event_counts: {
      navigation_gap: processed.events.filter((e) => e.type === "NAVIGATION_GAP").length,
      suspect_depth: processed.events.filter((e) => e.type === "SUSPECT_DEPTH").length,
    },
    event_list: processed.events.map((e) => ({
      type: e.type,
      start_utc: new Date(e.startMs).toISOString(),
      end_utc: new Date(e.endMs).toISOString(),
      line_id: e.lineId,
      ping_id: e.pingId,
      beam_id: e.beamId,
      affected_pings: e.affectedPings,
      value: e.value,
      file: e.file,
      line: e.line,
    })),
  };
}

function runEmulator(inputDir, outputDir, scenario, seed) {
  const args = [
    "run",
    "./cmd/emulator",
    "-input",
    inputDir,
    "-output",
    outputDir,
    "-scenario",
    scenario,
    "-seed",
    String(seed),
  ];
  const output = execFileSync("go", args, {
    cwd: EMULATOR_DIR,
    encoding: "utf8",
  });
  return output.trim();
}

async function runScenario({ name, dataset, scenario, seed, expectIdentical }) {
  const sourceDir = path.join(ROOT, "demo", dataset);
  const sourceFiles = readDemo(sourceDir);
  const original = await processSurvey(sourceFiles, { synthetic: true, dataset });

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `rsr-stream-${name}-`));
  const outDir = path.join(tempRoot, "out");
  try {
    const commandOutput = runEmulator(sourceDir, outDir, scenario, seed);
    const receiverReport = JSON.parse(
      fs.readFileSync(path.join(outDir, "receiver_report.json"), "utf8")
    );
    const rebuiltFiles = readReconstructed(
      outDir,
      sourceFiles.area.text,
      sourceFiles.config.text
    );
    const streamProcessed = await processSurvey(rebuiltFiles, {
      synthetic: true,
      dataset,
    });

    const byteIdentical = {
      nav: rebuiltFiles.nav.text === sourceFiles.nav.text,
      beams: rebuiltFiles.beams.text === sourceFiles.beams.text,
    };
    const summaryEqual =
      buildSummaryText(original) === buildSummaryText(streamProcessed) &&
      buildEventsCsv(original) === buildEventsCsv(streamProcessed) &&
      buildGapsGeoJsonText(original, "raw") === buildGapsGeoJsonText(streamProcessed, "raw");

    if (expectIdentical && (!byteIdentical.nav || !byteIdentical.beams || !summaryEqual)) {
      throw new Error(
        `Ideal stream did not reproduce file replay exactly: ${JSON.stringify(byteIdentical)}`
      );
    }

    const scenarioDir = path.join(OUT_ROOT, name);
    fs.mkdirSync(scenarioDir, { recursive: true });
    fs.copyFileSync(
      path.join(outDir, "receiver_report.json"),
      path.join(scenarioDir, "receiver_report.json")
    );
    fs.copyFileSync(
      path.join(outDir, "late_messages.csv"),
      path.join(scenarioDir, "late_messages.csv")
    );

    const a = metrics(original);
    const b = metrics(streamProcessed);
    const differences = {};
    for (const key of Object.keys(a)) {
      if (key === "event_list" || key === "event_counts") continue;
      if (a[key] !== b[key]) differences[key] = Number((b[key] - a[key]).toFixed(6));
    }
    const diff = (key) => differences[key] || 0;

    return {
      name,
      source_dataset: dataset,
      scenario,
      seed,
      command: `go run ./cmd/emulator -input demo/${dataset} -output <tmp> -scenario ${scenario} -seed ${seed}`,
      emulator_output: commandOutput
        .split("\n")
        .filter((line) => !line.trim().startsWith("output:")),
      receiver_report: `${name}/receiver_report.json`,
      late_messages: `${name}/late_messages.csv`,
      byte_identical_inputs: byteIdentical,
      summary_events_gaps_equal: summaryEqual,
      file_replay: a,
      stream_replay: b,
      differences: {
        pings: diff("pings"),
        beams: diff("beams"),
        no_nav_pings: diff("no_nav_pings"),
        no_nav_beams: diff("no_nav_beams"),
        suspect_beams: diff("suspect_beams"),
        untested_beams: diff("untested_beams"),
        raw_filled_cells: diff("raw_filled_cells"),
        raw_empty_cells: diff("raw_empty_cells"),
        reviewed_filled_cells: diff("reviewed_filled_cells"),
        reviewed_empty_cells: diff("reviewed_empty_cells"),
      },
      transport: {
        nav: {
          sent: receiverReport.channels[0].packets_sent,
          committed: receiverReport.channels[0].packets_committed,
          transport_lost: receiverReport.channels[0].transport_lost,
          late_dropped: receiverReport.channels[0].late_dropped,
        },
        bathymetry: {
          sent: receiverReport.channels[1].packets_sent,
          committed: receiverReport.channels[1].packets_committed,
          transport_lost: receiverReport.channels[1].transport_lost,
          late_dropped: receiverReport.channels[1].late_dropped,
        },
      },
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const ideal = await runScenario({
    name: "ideal",
    dataset: "clean",
    scenario: "ideal",
    seed: 42,
    expectIdentical: true,
  });
  const degraded = await runScenario({
    name: "degraded",
    dataset: "faulty",
    scenario: "degraded",
    seed: 2026,
    expectIdentical: false,
  });
  const comparison = {
    schema_version: "1.0",
    synthetic: true,
    description:
      "Go stream emulator (two independent channels: navigation and bathymetry pings) compared with file replay through js/core.js.",
    late_policy:
      "Each channel is independent. A packet is late when its event time is <= an already committed event time, or older than maxSeenEvent - reorderWindowMs on arrival. Late packets are logged in late_messages.csv and dropped from the primary replay. Out-of-order packets inside the reorder window are buffered and committed in event-time order; at end of stream the buffer is flushed in event-time order.",
    scenarios: [ideal, degraded],
  };
  const text = `${JSON.stringify(comparison, null, 2)}\n`;
  fs.writeFileSync(path.join(OUT_ROOT, "comparison.json"), text, "utf8");

  console.log("ideal (clean):");
  console.log(
    `  byte-identical nav/beams: ${ideal.byte_identical_inputs.nav}/${ideal.byte_identical_inputs.beams}; summary+events+gaps equal: ${ideal.summary_events_gaps_equal}`
  );
  console.log("degraded (faulty, seed 2026):");
  console.log(
    `  transport: nav committed ${degraded.transport.nav.committed}/${degraded.transport.nav.sent}, lost ${degraded.transport.nav.transport_lost}, late ${degraded.transport.nav.late_dropped}; ` +
      `beams committed ${degraded.transport.bathymetry.committed}/${degraded.transport.bathymetry.sent} pings, lost ${degraded.transport.bathymetry.transport_lost}, late ${degraded.transport.bathymetry.late_dropped}`
  );
  console.log(
    `  file replay: pings=${degraded.file_replay.pings}, beams=${degraded.file_replay.beams}, NO_NAV pings=${degraded.file_replay.no_nav_pings}, filled=${degraded.file_replay.raw_filled_cells}`
  );
  console.log(
    `  stream replay: pings=${degraded.stream_replay.pings}, beams=${degraded.stream_replay.beams}, NO_NAV pings=${degraded.stream_replay.no_nav_pings}, filled=${degraded.stream_replay.raw_filled_cells}`
  );
  console.log(`  differences: ${JSON.stringify(degraded.differences)}`);
  console.log("Wrote examples/stream/comparison.json");
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
