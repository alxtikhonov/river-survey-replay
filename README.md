# River Survey Replay

A local, offline replay and QA workspace for a small multibeam river survey.
It reproduces a recorded run, grows the surveyed swath on a metric map, flags
navigation gaps and depth outliers, and lets you trace every flag back to the
source CSV row.

The interface, this README and the example outputs are in English. The
project needs no account, map key, backend or instrument connection. It is a
training and review aid; it is not intended for navigation or survey
acceptance.

![Faulty demo, depth outlier selected](docs/screenshot.png)

*Synthetic faulty demo at 150 s: the suspect center beam is selected in the
cross-track profile and inspected against its local median and source row.*

![Navigation gap selected](docs/screenshot-gap.png)

*The navigation gap at 39–48 s: the two edge fixes are marked, the gap is not
connected by a track line, and the affected NO_NAV pings stay in the profile
and journal only.*

## Quick start

Requirements: a modern browser and any static file server. Python 3 is enough
for the server; Node.js 24 is needed only for the tests and browser check.

```bash
# from the repository root
python -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/`. There is no build step and no npm install: the
app is plain ES modules, a Web Worker and Canvas, and the demo inputs are
checked-in static files. Serving over HTTP is required because ES modules and
module workers do not run from `file://`.

To load your own survey, use **Load local files**. The four files are read with
the browser File API and processed in a Web Worker; nothing is uploaded.

## 90-second demo

1. Open the page and press **▶ Play demo**. The faulty synthetic dataset loads
   automatically; playback starts at ×10 with both survey lines, the planned
   boundary, the vessel and the growing swath visible.
2. At about 39 s the vessel reaches the loss of position. The track and swath
   break. Select **Navigation gap** in the Issues panel (or let playback pass
   through the gap) to see the last valid fix at 39.000 s, the next valid fix at
   48.000 s, the 9.000 s gap and the 44 affected pings.
3. Press **Next issue**. Playback seeks to 150.000 s and selects the single
   depth outlier. Click the highlighted beam in the profile to see its depth,
   local median, deviation, reason and the raw line from `beams.csv`.
4. Toggle **Raw / Reviewed**. In Reviewed the suspect beam is excluded from
   the grid and drawn dimmed with a cross; final empty cells remain visible in
   the Gaps layer. Download **events.csv**, **gaps.geojson** (active mode) and
   **summary.json** from the export group.

Playback controls: **▶ Play / ⏸ Pause**, **⏮ / ⏭** for previous/next ping,
speed **×1 / ×10 / ×50**, **↺** to reset, and a draggable UTC timeline with
event markers. Space toggles playback and the arrow keys step pings when focus
is not in a button or input.

## What is in the box

- `demo/clean/` and `demo/faulty/` — the four input files for the synthetic
  demo, plus `demo/truth.json` with the expected events and counts.
- `index.html`, `styles.css`, `js/` — the static UI, map, profile, timeline,
  Web Worker and processing engine.
- `tools/generate_demo.py` — deterministic generator (`seed=42`) for the
  Synthetic datasets.
- `tools/reference_check.py` — an independent Python implementation used to
  check the demo counts, coverage and events.
- `tools/export_demo.mjs` — rebuilds the checked-in exports under `examples/`.
- `tools/browser_check.mjs` — headless Chrome/Edge acceptance check, rewind
  benchmark and screenshot generator.
- `tests/core.test.mjs` — Node test suite covering the acceptance criteria.
- `examples/clean/` and `examples/faulty/` — ready-to-open
  `events.csv`, `gaps.geojson` and `summary.json`.
- `docs/screenshot.png`, `docs/screenshot-gap.png`, `docs/benchmark.json`.

### Data flow

```mermaid
flowchart LR
  NAV[nav.csv] --> P[Parse, validate, duplicates]
  BEAMS[beams.csv] --> P
  AREA[area.geojson] --> GRID[Local AEQD + half-open cell grid]
  CFG[config.json] --> GRID
  P --> RES[Nav resolver: FIX / INTERPOLATED / NO_NAV]
  P --> FLAG[Per-ping local median and spike flags]
  RES --> GEO[Beam georeferencing]
  FLAG --> GEO
  GRID --> GEO
  GEO --> ACC[Raw / Reviewed grid accumulation]
  ACC --> EXP[events.csv · gaps.geojson · summary.json]
  ACC --> UI[Web UI: map, profile, timeline, inspector]
  UI --> EXP
  UI --> REPLAY[Deterministic rewind]
  REPLAY --> UI
```

Parsing, validation and the initial full-route processing run in a module Web
Worker so the page stays responsive. Rewinds rebuild the prefix state from the
processed typed arrays; playback advances incrementally. Both paths are
checked to produce identical counters, cell counts and depth medians.

## Input format

All files are UTF-8, CSV with a header and decimal points. UTC times are strict
ISO-8601 with milliseconds and `Z`, for example
`2026-05-01T06:00:00.000Z`; internally they are integer milliseconds since the
Unix epoch. All identifiers are preserved between runs.

| File | Columns | Notes |
|---|---|---|
| `nav.csv` | `t,lon,lat,heading_deg,fix_valid` | WGS84; heading clockwise from true north; `fix_valid` is `0` or `1`. Rows with `fix_valid=0` are not valid positions. |
| `beams.csv` | `t,line_id,ping_id,beam_id,across_m,along_m,depth_m` | One row per beam; across is positive to starboard, along positive forward. Depth is positive downward from the transducer. |
| `area.geojson` | Polygon | WGS84 coordinates in `[longitude, latitude]` order. A GeoJSON `Polygon`, or a `Feature`/`FeatureCollection` containing one, is accepted. |
| `config.json` | `max_gap_ms,cell_m,spike_m,origin_lon,origin_lat` | Demo values: `2000`, `2`, `1.5`, `30.0`, `60.0`. Missing or invalid numeric parameters fall back to those defaults and are logged. |

Rules applied while reading:

- The beam key is `(line_id, ping_id, beam_id)`. All beams of a ping must share
  one timestamp; a mismatching timestamp is rejected with file and line.
- Exact duplicate rows are counted once, ignored after the first copy, and the
  duplicate counter is shown in the journal and `summary.json`.
- Contradictory duplicate position times or beam keys are rejected and logged
  with the file and 1-based source line. The first occurrence is kept.
- Invalid numbers, empty required fields, coordinates outside their WGS84
  range, headings outside `[0, 360]`, invalid `fix_valid` values and negative
  depths go to the error journal with file and line.
- Rows are sorted by time (then line, ping and beam) before processing. Source
  file line numbers remain attached to the original rows.
- Input files are never modified.

## Synthetic demo data

The data is explicitly marked **Synthetic** in the UI, the GeoJSON properties,
`truth.json` and `summary.json`. The origin `(30.0° E, 60.0° N)` and the survey
area are fictional. The generator uses `random.Random(42)` and a fixed base
time, so regenerating produces byte-identical inputs.

- Two 300 m lines: north from local `(0, 0)` to `(0, 300)`, then south from
  `(36, 300)` to `(36, 0)`, at 3 m/s. Positions are recorded every second from
  0 to 220 s, including the endpoint. The 20 s transit has no beams.
- Pings at 5 Hz over `[0, 100)` and `[120, 220)` s: 1,000 pings × 101 beams
  (across `-25 … +25 m` every 0.5 m, `along=0`), 101,000 beams total.
- Control area `[-24, 60] × [0, 300]` m. At 2 m cells this gives 42 × 150 =
  6,300 cell centres inside the area.
- True depth `12 + 0.02·E + 0.4·sin(N/30)` metres plus uniform noise
  `±0.03 m`. This is test geometry, not an acoustic simulation.
- `faulty` removes positions at seconds 40–47 inclusive, drops 1,050 beams with
  `across_m ≤ −15` on the second line during `[170, 180)` s, and adds 6 m to
  the center beam of ping 151 at 150.0 s. The result is 99,950 beams.

Regenerate with:

```bash
python tools/generate_demo.py
python tools/reference_check.py
node tools/export_demo.mjs
```

The generator never reads `truth.json`; the detector reads only the four input
files. `truth.json` lists the expected events, source lines and acceptance
counts.

## Processing rules

1. **Local coordinates.** Valid positions are converted from WGS84 to local
   east/north metres with a spherical azimuthal equidistant projection centred
   on `origin_lon, origin_lat`. Local east/north axes are treated as true east
   and north, which is sufficient for this small synthetic area. The inverse
   projection is used for GeoJSON export.
2. **Navigation.** An exact timestamp match at a valid position is `FIX`.
   Between neighbouring valid positions with a time gap `≤ max_gap_ms`, east,
   north and heading are linearly interpolated (heading by the shortest arc,
   so 359° → 1° passes through 0°). Outside the valid range, or between
   positions whose gap is longer than `max_gap_ms`, the ping is `NO_NAV`: no
   extrapolation and no invented map position. Track segments are not joined
   across long gaps.
3. **Georeferencing.** For heading `h`, across `a` and along `b`, a beam is at
   `E + a·cos(h) + b·sin(h)`, `N − a·sin(h) + b·cos(h)`. Thus for `h=0°`,
   `a=10 m, b=0` is 10 m east; for `h=90°` it is 10 m south. Beams from a
   `NO_NAV` ping are never georeferenced.
4. **Depth control.** For each beam, take depths of the directly neighbouring
   beam numbers `±1` and `±2` in the same ping (up to four neighbours, minimum
   two neighbours = minimum three values including the beam itself) and use
   their median. If `|depth − local median| > spike_m`, set
   `SUSPECT_DEPTH`. If fewer than two neighbours exist, mark the beam
   `UNTESTED`. Untested is a reason to look, not automatic deletion. `NO_NAV`
   is a position-quality state, not evidence of a sensor fault.
5. **Grid.** Start at the south-west corner of the area bounding box. A point
   at coordinate `x` falls in the half-open cell `[origin + col·cell, origin +
   (col+1)·cell)`, and cells are retained only when their centres are inside
   the polygon. For the demo, local beam coordinates are rounded to millimetres
   before the cell index is computed, so WGS84 back-conversion does not nudge
   points across grid boundaries. Each cell stores its beam count and median
   depth. **Raw** includes all georeferenced beams; **Reviewed** excludes
   `SUSPECT_DEPTH` beams. In both modes `UNTESTED` beams remain and `NO_NAV`
   pings are journal/profile-only.
6. **Coverage.** Coverage is the fraction of in-area cells with at least one
   beam in the active mode. It is a grid-fill metric, not an accuracy or
   standard-compliance claim. During replay, uncovered cells are split into
   *not yet surveyed* (will be covered later) and *final gaps* (empty after the
   entire route). The final gap list is exported after full processing.

## Outputs

### `events.csv`

UTF-8 with one row per event, sorted by time. Header:

```text
type,start_utc,end_utc,line_id,ping_id,beam_id,value,threshold,unit,file,line,start_file,start_line,end_file,end_line,affected_pings,details
```

- `NAVIGATION_GAP`: `start_utc`/`end_utc` are the last valid fix and the next
  valid fix around the gap; `value` is the gap in milliseconds; `threshold` is
  `max_gap_ms`; `file`/`line` and `start_file`/`start_line` identify the last
  fix row; `end_file`/`end_line` identify the next fix row; `affected_pings` is
  the number of pings strictly between them. `details` is JSON with edge
  coordinates and headings.
- `SUSPECT_DEPTH`: `start_utc`/`end_utc` are the ping time; `line_id`,
  `ping_id`, `beam_id` identify the beam; `value` is `|depth − local median|`
  in metres; `threshold` is `spike_m`; `file`/`line` are the source beam row;
  `details` is JSON with depth, local median, signed deviation and beam offsets.

### `gaps.geojson`

An RFC 7946 `FeatureCollection` in WGS84 containing one polygon per final
empty cell for the active mode (`raw` or `reviewed`). Each feature has
`properties: { row, col, cell_m, mode }`; `row` 0 is the southern row and
`col` 0 is the western column. Cells are not merged. Exports use the current
toggle mode; switch Raw/Reviewed before downloading if you need the other.

The checked-in `examples/faulty/gaps.geojson` has 277 polygons: 221 in the
navigation-gap block and 56 in the eastern strip beside the second line. The
eastern strip lies to the right of the second line when north is up in QGIS.

### `summary.json`

Deterministic, with no current time, generated timestamp or random value:

```json
{
  "schema_version": "1.0",
  "version": "0.1.0",
  "synthetic": true,
  "dataset": "faulty",
  "inputs": [{ "name": "nav.csv", "sha256": "…", "bytes": 12820 }],
  "parameters": { "max_gap_ms": 2000, "cell_m": 2, "spike_m": 1.5 },
  "rows": { "nav_rows": 213, "beam_rows": 99950 },
  "duplicates": { "nav_exact": 0, "beams_exact": 0, "total_exact": 0 },
  "errors": { "count": 0 },
  "counts": { "no_nav_pings": 44, "suspect_beams": 1 },
  "coverage": {
    "cells_total": 6300,
    "raw": { "filled_cells": 6023, "empty_cells": 277, "fraction": 0.956… },
    "reviewed": { "filled_cells": 6023, "empty_cells": 277, "fraction": 0.956… }
  },
  "events": { "navigation_gaps": 1, "suspect_depth": 1, "total": 2 },
  "grid": { "cols": 42, "rows": 150, "cell_m": 2, "origin_e": -24, "origin_n": 0 }
}
```

(The example is abbreviated; the real file contains all four input hashes,
all counts and full numeric values. See
[examples/faulty/summary.json](examples/faulty/summary.json).)

## Acceptance checks

The checked-in demo and the Node/Python tests cover the v0.1 criteria:

| Criterion | Result |
|---|---|
| Clean: 1,000 pings, 101,000 beams, 0 NO_NAV, 0 SUSPECT_DEPTH | Pass |
| Faulty: 99,950 beams, 44 pings without position, 1 outlier at 150 s, eastern gap | Pass |
| Raw grid at 2 m: 6,300 filled cells clean; 6,023 filled / 277 empty faulty | Pass |
| Heading offsets and 359° → 1° shortest-arc interpolation | Pass |
| Gap exactly 2.000 s interpolates; 2.001 s does not; boundaries valid | Pass |
| Rewind 180 → 30 → 180 s gives identical counters and point sets | Pass |
| Playback speed does not change the final report | Pass (report is computed once from full sorted inputs; playback only reads prefix state) |
| Playback, event selection and export work after the page has loaded without network | Pass (both demos are fetched once at boot and kept in memory; exports are Blob downloads) |
| Rewind on 101k-point demo takes ≤ 250 ms on the test machine | Pass — worst single rewind 18.9 ms; see below |
| QGIS: eastern gap right of the second line, north up | GeoJSON is RFC 7946 WGS84 and tested for cell position; use the manual QGIS check below |

### QGIS check

1. Open `examples/faulty/gaps.geojson` in QGIS (EPSG:4326, north up).
2. Zoom to the layer. You should see a red-striped empty block across the
   western part of the first line's position gap (221 cells) and a narrow
   empty strip on the **right/east** side of the second line around northing
   121–151 m (56 cells), total 277 features.
3. The eastern strip is at local eastings 52–60 m, east of the second survey
   line at 36 m. Properties show `row`, `col`, `cell_m` and `mode`.

QGIS itself is not bundled in the repository; the checked-in GeoJSON is plain
RFC 7946 and is validated structurally by the test suite. The automated run
here did not launch a QGIS desktop installation.

## Performance

Measured with `node tools/browser_check.mjs --runs 5 --json docs/benchmark.json`
on the demo faulty dataset (99,950 beams, 1,000 pings) after the page became
ready:

- Machine: Windows 11 Pro 10.0.26300, AMD Ryzen AI 7 445 w/ Radeon 840M,
  12 logical processors exposed to the browser.
- Browser: Google Chrome 158.0.8127.108, headless new mode
  (`HeadlessChrome/158.0.0.0`), viewport 1422 × 904, device pixel ratio 1.
- Rewind benchmark: 180 s → 30 s → 180 s, including state rebuild, grid,
  map/profile/timeline Canvas rendering and panel updates.
- 5 runs: worst single rewind **18.9 ms**; full three-seek sequence
  26.7–43.3 ms. All 5 returned identical snapshots for the two 180 s states
  (`snapshot_equal: true`).
- Limit in the brief: 250 ms.

The full measurement report is in [docs/benchmark.json](docs/benchmark.json).
`npm run benchmark` repeats it with the locally installed Chrome or Edge; set
`CHROME_PATH` if the browser is not in a standard location.

## Tests and CI

No npm dependencies are required.

```bash
npm test                      # Node test suite, 20 tests
python tools/reference_check.py
node tools/browser_check.mjs --runs 1
```

The Python checker is an independent implementation of the projection, spike,
navigation and grid rules, not a wrapper around the browser engine. The GitHub
Actions workflow in `.github/workflows/ci.yml` regenerates the demo, checks
that the checked-in demo and example exports are unchanged, runs the Python
reference checker and runs the Node suite.

The browser check starts a temporary static server, drives the real page in
headless Chrome/Edge, exercises Play demo, measures the rewind, optionally
writes screenshots, and fails on page console errors or uncaught exceptions.

## Known limitations

- **Synthetic geometry only.** The demo is explicitly fictional; depths are a
  formula plus uniform noise, not an acoustic simulation and not survey-grade.
- **Instrument boundary.** Inputs are already computed beam offsets relative
  to the vessel. Acoustic decoding, motion compensation, sound-velocity
  profiles, water-level reduction and transducer offsets are out of scope;
  offsets and attitude in the demo are zero.
- **One source, one area, one line set.** There is no multi-source merge,
  multi-area workflow, tide model or fusion of overlapping lines.
- **Projection approximation.** A spherical azimuthal equidistant projection
  with local axes aligned to true east/north is used for the small synthetic
  area. It is not a replacement for a survey-grade ellipsoidal projection and
  grid-convergence treatment over large areas.
- **Coverage is not accuracy.** Grid fill counts cells with a beam; it says
  nothing about uncertainty, density standards, soundings adequacy or
  acceptance criteria.
- **No automatic deletion.** `SUSPECT_DEPTH` and `UNTESTED` are review flags.
  Reviewed mode excludes suspects from the grid and profile aggregation only;
  raw inputs and the raw event list remain available.
- **NO_NAV is a position state.** It reports missing/uninterpolable position
  and does not diagnose a sensor fault.
- **Static map fit.** The map fits the survey area north-up and supports
  layers, hover and click selection; interactive pan/zoom is not implemented.
- **Local browser data only.** Local files stay in the tab's memory and are
  not persisted. Very large files are limited by browser memory; reloading the
  page requires the files again. Cache/offline reload service-worker support is
  not included.
- **QGIS desktop is a manual check.** The GeoJSON is plain WGS84 and can be
  opened in QGIS, but no QGIS binary is shipped here.
- **No streaming emulator.** The next-version ideas (real NOAA fragment, Go
  stream emulator with two channels) are not part of v0.1.

## Project layout

```text
index.html, styles.css        static page and dashboard styling
js/core.js                    projection, parsing, flags, grid, replay, exports
js/worker.js                  module Web Worker wrapper
js/map.js                     Canvas map: cells, track, vessel, gap annotation
js/profile.js                 Canvas cross-track profile
js/timeline.js                Canvas UTC timeline and event markers
js/app.js                     UI wiring, playback, inspector, downloads
demo/{clean,faulty}/          generated synthetic input files
demo/truth.json               expected events and acceptance counts
examples/{clean,faulty}/      checked-in example exports
tools/generate_demo.py        deterministic generator (seed=42)
tools/reference_check.py      independent Python reference checker
tools/export_demo.mjs         rebuild example exports
tools/browser_check.mjs       headless browser check/benchmark/screenshots
tests/core.test.mjs           Node test suite
docs/                         screenshots and benchmark report
.github/workflows/ci.yml      CI
```
