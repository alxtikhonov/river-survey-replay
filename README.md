# River Survey Replay v1.1

![River Survey Replay — Hydrographic Survey & Geospatial Data Processing](assets/cover.png)

**[▶ Open the Live Demo](https://alxtikhonov.github.io/river-survey-replay/)** · [Architecture](assets/architecture.svg) · [Demo animation](docs/demo.gif) · [Survey QA Report example](examples/faulty/survey-qa-report.md) · [Benchmark](docs/benchmark.json)

## Problem Statement

After a river survey, engineers need to know where navigation was lost, which
depths need review, and whether parts of the planned area were never surveyed —
and they need to trace every finding to the source line. Recorded multibeam
runs are large, and a replay that only animates points does not give an
auditable QA trail.

## Solution

River Survey Replay is a local, offline replay and QA workspace for a small
multibeam survey. It reproduces a recorded run, grows the surveyed swath on a
metric map, shows 3D bathymetry, flags navigation gaps and slope-aware depth
outliers, compares overlapping survey lines, and traces every flag back to the
source CSV row.

The product ships with:

- a deterministic Synthetic demo (`clean` and `faulty`);
- two public NOAA NCEI real cruise fragments imported as georeferenced beams
  from MB-System `mblist` exports, with provenance, checksums and independent
  point checks;
- a Go stream emulator with two independent channels (navigation and
  bathymetry pings), deterministic delays, reordering and packet loss;
- a 3D bathymetry view, slope-aware outlier control, overlap comparison,
  measurement-density map, beam statistics, GeoTIFF export and an automatically
  generated Survey QA Report.

No account, map key, backend or instrument connection is needed. This is a
training and review aid, not intended for navigation or survey acceptance.

## Architecture

![Architecture](assets/architecture.svg)

The processing engine runs in a module Web Worker; the UI uses Canvas, typed
arrays and deterministic prefix states for exact rewinds. See
[Architecture and processing rules](#processing-rules) for the detailed data
model, and [Go stream emulator](#go-stream-emulator) for the two-channel
transport integration.

## Professional applications

- Post-survey QA review and handover checks for small multibeam surveys.
- Reproducible replay and source-line traceability for engineering audits.
- Training and demonstration of soundings QA, coverage metrics and overlap
  comparison.
- Integration path for georeferenced beam exports from MB-System workflows.

## NOAA data sources and accuracy

Real fragments come from the public NOAA NCEI Multibeam Bathymetry Database
(cruises B00155 and B00156), verified against MB-System `mblist` and NOAA XYZ
products. The algorithms are review aids: coverage is a grid-fill metric, not
an accuracy standard; AEQD is a local approximation; raw NOAA data are not
quality-controlled for survey acceptance. See [Known limitations](#known-limitations)
for the full scope and accuracy statement.

![Faulty demo, depth outlier selected](docs/screenshot.png)

*Synthetic faulty demo at 150 s: the suspect center beam is selected in the
cross-track profile and inspected against its slope-aware prediction and source
row.*

![Navigation gap selected](docs/screenshot-gap.png)

*The synthetic navigation gap at 39–48 s: the two edge fixes are marked, the
gap is not connected by a track line, and the affected NO_NAV pings stay in the
profile and journal only.*

![3D bathymetry view](docs/screenshot-3d.png)

*3D bathymetry view of the same replay state: orbit with drag, zoom with the
wheel, and change vertical exaggeration.*

![Real NOAA B00155 fragment](docs/screenshot-real.png)

*The real NOAA NCEI B00155 fragment opened through the georeferenced-beam
import.*

## Key Features

- Deterministic replay with growing swath, vessel track, NO_NAV gaps, selected
  ping profile, source-line inspector and exact rewind.
- Slope-aware outlier control, Raw / Reviewed grids, overlap comparison,
  measurement-density map and per-beam statistics.
- 3D bathymetry view with orbit, zoom and vertical exaggeration.
- Exports: events.csv, gaps.geojson, summary.json, GeoTIFF and Survey QA Report.
- Local file import for nav+beams and georeferenced beams; two real NOAA
  cruise fragments with checksums and verification.
- Two-channel Go stream emulator with deterministic delays, reordering, loss
  and a documented late-message policy.

## Technology Stack

JavaScript ES modules, Canvas 2D, Web Worker, Python 3 (generator and reference
checks), Go 1.26 (stream emulator), Python/Pillow/Chrome for asset and browser
verification. No build step and no npm runtime dependencies.

## Design Decisions & Trade-offs

- **Typed arrays and prefix state over DOM-heavy replay:** exact deterministic
  rewinds and a measured 20.5 ms worst rewind, at the cost of keeping processed
  arrays in memory.
- **Slope-aware Theil–Sen prediction over a plain neighbour median:** reduces
  false flags on steep or asymmetric seabed geometry while keeping a local
  median fallback for small pings.
- **Raw and Reviewed grids side by side:** suspect beams remain inspectable but
  can be excluded from QA aggregates without mutating source data.
- **Static, offline architecture:** no backend, map tiles or keys; real data
  provenance is embedded and verified. The trade-off is no live streaming
  instrument connection in the browser.
- **Local spherical AEQD:** sufficient for small survey fragments, not a
  replacement for a survey-grade ellipsoidal projection.

## Testing

30 Node tests, Python reference checks, both real-fragment verifications, Go
stream-emulator tests and a headless Chrome/Edge acceptance check. See
[Tests and CI](#tests-and-ci).

## Roadmap

- Additional public NOAA/IHO fragments and richer real survey catalogs.
- Configurable multi-source overlap and uncertainty-aware QA metrics.
- Optional static HTML report export and further stream-emulator scenarios (for example bursty outages).

## License

Project code is MIT-licensed — see [`LICENSE`](LICENSE). The NOAA NCEI
source data under `real-data/` keeps its own provenance and use note (see
[Provenance, license and verification](#provenance-license-and-verification)).

## Quick start

Requirements: a modern browser and any static file server. Python 3 serves the
static files; Node.js 24 is used for tests and the browser check, and Go 1.22+
is used for the stream emulator.

```bash
# from the repository root
python -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/`. There is no build step and no npm install: the
app is plain ES modules, a Web Worker and Canvas, and all demo/real inputs are
checked-in static files. Serving over HTTP is required because ES modules and
module workers do not run from `file://`.

The dataset switch contains **Demo · Faulty**, **Demo · Clean**,
**Real · NOAA B00155**, **Real · NOAA B00156** and **Load local files**.
The local dialog supports two import tabs:

- **Nav + beams** — the four demo-style files `nav.csv`, `beams.csv`,
  `area.geojson`, `config.json`;
- **Georeferenced beams (mblist)** — a normalized CSV from MB-System
  `mblist`, plus `area.geojson` and `config.json`.

Local files are read with the browser File API and processed in a Web Worker;
nothing is uploaded.

## 90-second demo

1. Open the live demo page and press **▶ Play demo**. The faulty synthetic
   dataset loads automatically; playback starts at ×10 with both survey lines,
   the planned boundary, the vessel and the growing swath visible.
2. At about 39 s the vessel reaches the loss of position. The track and swath
   break. Select **Navigation gap** in the Issues panel to see the last valid
   fix at 39.000 s, the next valid fix at 48.000 s, the 9.000 s gap and the 44
   affected pings.
3. Press **Next issue**. Playback seeks to 150.000 s and selects the single
   depth outlier. Click the highlighted beam in the profile to see its depth,
   local median, slope prediction, deviation, reason and the raw line from
   `beams.csv`.
4. Toggle **Raw / Reviewed**. In Reviewed the suspect beam is excluded from
   the grid and drawn dimmed with a cross; final empty cells remain visible in
   the Gaps layer. Switch to **Density** to inspect beams per 100 m², or to
   **Overlap** to compare the two lines on shared cells.
5. Switch the map to **3D** to inspect the current bathymetry surface; drag to
   orbit, use the wheel to zoom and the Z slider to change vertical
   exaggeration.
6. Open **QA details** for per-beam statistics, overlap comparison and density
   summary. Download **events.csv**, **gaps.geojson**, **geotiff**,
   **summary.json** or the automatically generated **QA report**.
7. Optionally switch to **Real · NOAA B00155** or **Real · NOAA B00156** and
   inspect the real cruise fragments.

Playback controls: **▶ Play / ⏸ Pause**, **⏮ / ⏭** for previous/next ping,
speed **×1 / ×10 / ×50**, **↺** to reset, and a draggable UTC timeline with
event markers. Space toggles playback and the arrow keys step pings when focus
is not in a button or input.

## What is in the box

- `demo/clean/` and `demo/faulty/` — the four input files for the synthetic
  demo, plus `demo/truth.json` with the expected events and counts.
- `real-data/manifest.json` — catalog of shipped real cruises.
- `real-data/noaa-b00155/` and `real-data/noaa-b00156/` — NOAA NCEI source
  files, provenance, checksums, metadata, MB-System `mblist` output and
  verification reports. See their `README.md` files.
- `index.html`, `styles.css`, `js/` — static UI, 2D map, 3D terrain view,
  profile, timeline, Web Worker and processing engine.
- `stream-emulator/` — Go emulator with two independent channels,
  deterministic transport simulation, receiver/watermark logic and Go tests.
- `tools/generate_demo.py` — deterministic generator (`seed=42`) for the
  Synthetic datasets.
- `tools/reference_check.py` — independent Python implementation used to check
  demo counts, coverage and events.
- `tools/convert_mblist.py`, `tools/prepare_real_fragment.py`,
  `tools/verify_real_fragment.py` — real-fragment conversion, display box and
  independent verification.
- `tools/export_demo.mjs` — rebuilds checked-in exports under `examples/`.
- `tools/stream_demo.mjs` — runs the Go emulator on the demos, replays
  reconstructed files through `js/core.js` and writes the comparison report.
- `tools/browser_check.mjs` — headless Chrome/Edge acceptance check, rewind
  benchmark and screenshot generator.
- `tests/core.test.mjs` — Node test suite covering acceptance criteria and all
  v1.1 features.
- `examples/clean/`, `examples/faulty/`, `examples/real/<dataset-id>/` —
  ready-to-open `events.csv`, `gaps.geojson`, `summary.json`,
  `bathymetry_raw.tif` and `survey-qa-report.md`.
- `examples/stream/` — ideal/degraded receiver reports, late-message audit and
  `comparison.json`.
- `docs/` — screenshots and benchmark report.

## Input format

All files are UTF-8, CSV with a header and decimal points. UTC times are strict
ISO-8601 with milliseconds and `Z`, for example `2026-05-01T06:00:00.000Z`;
internally they are integer milliseconds since the Unix epoch. All identifiers
are preserved between runs.

| File | Columns | Notes |
|---|---|---|
| `nav.csv` | `t,lon,lat,heading_deg,fix_valid` | WGS84; heading clockwise from true north; `fix_valid` is `0` or `1`. Rows with `fix_valid=0` are not valid positions. |
| `beams.csv` | `t,line_id,ping_id,beam_id,across_m,along_m,depth_m` | One row per beam; across is positive to starboard, along positive forward. Depth is positive downward from the transducer. |
| `area.geojson` | Polygon | WGS84 coordinates in `[longitude, latitude]` order. A GeoJSON `Polygon`, or a `Feature`/`FeatureCollection` containing one, is accepted. |
| `config.json` | `max_gap_ms,cell_m,spike_m,origin_lon,origin_lat` | Demo values: `2000`, `2`, `1.5`, `30.0`, `60.0`. Missing or invalid numeric parameters fall back to those defaults and are logged. |

### Georeferenced beams CSV

Separate import for already positioned beams:

```text
t,line_id,ping_id,beam_id,lon,lat,depth_m,across_m,heading_deg
```

The first seven columns are required; `across_m` and `heading_deg` are optional
and `across_m` is used for the profile x-axis and slope-aware prediction. Rules
are the same as for `beams.csv`: key `(line_id,ping_id,beam_id)`, one timestamp
per ping, exact duplicates counted once, contradictory or invalid rows logged
with file and line. The importer does **not** use vessel navigation and does
**not** recompute supplied beam coordinates; it only projects lon/lat to the
local metric grid. Ping and beam identifiers are never invented from a grid or
GeoTIFF.

## Synthetic demo data

The data is explicitly marked **Synthetic** in the UI, GeoJSON properties,
`truth.json` and `summary.json`. Origin `(30.0° E, 60.0° N)` and the survey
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
files. `truth.json` lists expected events, source lines and acceptance counts.

## Real NOAA NCEI fragments (multiple cruises)

Two public NOAA NCEI Multibeam collections are shipped, listed in
`real-data/manifest.json` and selectable as **Real · NOAA B00155** and
**Real · NOAA B00156**. Both use NOAA NCEI source files and MB-System format 15
(SeaBeam Classic), and both are redistributed with attribution, metadata XML
and SHA-256 checksums.

### B00155 — `88219-0730`

- **Cruise:** B00155, R/V Surveyor, 1988-08-05 to 1988-08-15; source file
  `88219-0730.sbo.mb15`.
- **Metadata ID:** `gov.noaa.ngdc.mgg.multibeam:B00155_Multibeam`.
- **Chief scientist / principal investigator:** William L. Stubblefield, NOAA
  National Ocean Service.
- **Author / publisher:** NOAA / NOAA National Centers for Environmental
  Information (NCEI).
- **Files and checksums:** [real-data/noaa-b00155/README.md](real-data/noaa-b00155/README.md),
  [SHA256SUMS](real-data/noaa-b00155/SHA256SUMS).
- **Result:** 480 pings, 6,832 beams, 6,480 display cells (50 m), 2,567 filled
  cells (39.6 %), 4 slope-aware `SUSPECT_DEPTH` flags at `spike_m=20 m`,
  13 `UNTESTED` beams.

### B00156 — `88209-0320`

- **Cruise:** B00156, R/V Surveyor, 1988-07-27 to 1988-08-05; source file
  `88209-0320.sbo.mb15`.
- **Metadata ID:** `gov.noaa.ngdc.mgg.multibeam:B00156_Multibeam`.
- **Chief scientist / principal investigator:** William L. Stubblefield, NOAA
  National Ocean Service.
- **Author / publisher:** NOAA / NOAA National Centers for Environmental
  Information (NCEI).
- **Files and checksums:** [real-data/noaa-b00156/README.md](real-data/noaa-b00156/README.md),
  [SHA256SUMS](real-data/noaa-b00156/SHA256SUMS).
- **Result:** 195 pings, 2,820 beams, 4,356 display cells (100 m), 1,186 filled
  cells (27.2 %), 3 slope-aware `SUSPECT_DEPTH` flags at `spike_m=100 m`,
  1 `UNTESTED` beam.

### Provenance, license and verification

- **License / use:** U.S. Government NOAA NCEI archival data. The archived
  metadata marks access/use as `otherRestrictions`, includes liability notices,
  a "not to be used for navigation" limitation and a raw-data disclaimer. The
  unmodified source, NOAA XYZ comparison file, metadata and derived fragment
  are redistributed with attribution. These data are raw and not
  quality-controlled for survey acceptance.
- **MB-System command for each fragment:**

  ```bash
  mblist -I <file>.sbo.mb15 -F15 -MA -OMN#XYzDH -X <file>.mblist.tsv
  ```

  The requested fields are Unix time, ping count, beam number, longitude,
  latitude, depth, across-track distance and heading (MB-System 5.8.2beta06 via
  the public `mbari/mbsystem` Docker image).
- **Display boxes:** the official survey boundaries are not part of these
  small fragments, so each dataset uses an explicitly derived rectangular
  display box around its beam positions (300 m margin). B00155 uses a 50 m
  grid and B00156 a 100 m grid; the thresholds are display/demo parameters, not
  NOAA QA criteria.
- **Independent check:** `tools/verify_real_fragment.py` confirms all 6,832
  B00155 rows and all 2,820 B00156 rows match both MB-System `mblist` and
  NOAA's own `.xyz` product within rounding. Each `verification.json` includes
  20 matched sample points (the brief requires at least 10).
- **Import behavior:** already georeferenced lon/lat values are used directly
  and only projected to local metres; no vessel-navigation georeferencing and
  no identifier reconstruction from a grid or GeoTIFF.

The 2/3/4 flag counts above are slope-aware review hints, not a statement about
the quality of NOAA data.

## Processing rules

1. **Local coordinates.** Valid positions are converted from WGS84 to local
   east/north metres with a spherical azimuthal equidistant projection centred
   on `origin_lon, origin_lat`. Local east/north axes are treated as true east
   and north, which is sufficient for these small areas. The inverse projection
   is used for GeoJSON export.
2. **Navigation.** An exact timestamp match at a valid position is `FIX`.
   Between neighbouring valid positions with a time gap `≤ max_gap_ms`, east,
   north and heading are linearly interpolated (heading by the shortest arc, so
   359° → 1° passes through 0°). Outside the valid range, or between positions
   whose gap is longer than `max_gap_ms`, the ping is `NO_NAV`: no extrapolation
   and no invented map position. Track segments are not joined across long
   gaps.
3. **Georeferencing.** For heading `h`, across `a` and along `b`, a beam is at
   `E + a·cos(h) + b·sin(h)`, `N − a·sin(h) + b·cos(h)`. Thus for `h=0°`,
   `a=10 m, b=0` is 10 m east; for `h=90°` it is 10 m south. Beams from a
   `NO_NAV` ping are never georeferenced. In the separate georeferenced import,
   supplied lon/lat values are used directly and only projected to local
   metres; they are never recomputed from vessel navigation.
4. **Slope-aware depth control.** For each beam, the local median uses the
   directly adjacent beam numbers `±1` and `±2` in the same ping (minimum two
   neighbours = minimum three values including the beam). When a ping has at
   least seven beams and `across_m` is available, a robust local seabed
   prediction is also fitted to the directly neighbouring beam numbers `±1`
   through `±4`: the slope is the median of all pairwise slopes (Theil–Sen) and
   the intercept is the median of the adjusted neighbour depths. The residual
   is `depth − slope_prediction`. With fewer than two near neighbours the beam
   is `UNTESTED`; with a small ping, irregular data or no `across_m`, the local
   median is used as the fallback prediction. If `|residual| > spike_m`, set
   `SUSPECT_DEPTH`. Untested is a reason to look, not automatic deletion.
   `NO_NAV` is a position-quality state, not evidence of a sensor fault.
5. **Grid.** Start at the south-west corner of the area bounding box. A point
   at coordinate `x` falls in the half-open cell `[origin + col·cell, origin +
   (col+1)·cell)`, and cells are retained only when their centres are inside
   the polygon. For the demo, local beam coordinates are rounded to millimetres
   before the cell index is computed, so WGS84 back-conversion does not nudge
   points across grid boundaries. Each cell stores its beam count and median
   depth. **Raw** includes all georeferenced beams; **Reviewed** excludes
   `SUSPECT_DEPTH` beams. In both modes `UNTESTED` beams remain and `NO_NAV`
   pings are journal/profile-only.
6. **Coverage and density.** Coverage is the fraction of in-area cells with at
   least one beam in the active mode. Measurement density is beams per cell or
   beams per 100 m² (`count / cell_m² × 100`). During replay, uncovered cells
   are split into *not yet surveyed* and *final gaps*; the final gap list is
   exported after full processing.
7. **Overlapping lines.** For every pair of line IDs, per-cell median depths are
   computed independently on the active grid mode. Shared cells are compared as
   `line B − line A`; the summary reports shared-cell count, mean, median, RMS
   and maximum absolute difference, and the percentage within `spike_m`
   tolerance. The Overlap map layer uses the active mode's final comparison.

## 3D bathymetry view

Use the **2D / 3D** switch in the map header. The 3D view renders the current
grid state as a continuous height field (vertex depths averaged from adjacent
filled cells), with the same depth colour scale as the 2D Depth layer. Drag to
orbit, use the mouse wheel to zoom, double-click to reset, and use the **Z ×**
slider or **Reset view** to change vertical exaggeration. The surface follows
the replay state, so it grows as the route is played and respects the Raw /
Reviewed toggle. The 3D view is an orthographic rendering of per-cell medians
for visual QA, not a certified TIN or DEM.

## Overlapping lines, density and beam statistics

- **Overlap map layer** highlights only cells shared by two or more survey
  lines, coloured by depth difference (blue negative, light near zero, red
  positive) with a summary line under the map and a detail table in **QA
  details**.
- **Density map layer** shows measurement density in beams per 100 m² on a log
  scale; tooltips show beams per cell and density. The QA details dialog also
  shows grid, cell area, filled cells, max beams/cell, max and mean density.
- **Beam statistics** in **QA details**: total beams, tested beams,
  `SUSPECT_DEPTH`, `UNTESTED`, suspect percentage, mean absolute deviation,
  RMS deviation and maximum absolute deviation per beam ID, using the
  slope-aware residual.

Synthetic faulty demo overlap result (Raw and Reviewed): lines `1` and `2`
share 1,096 cells; mean Δ 0.002 m, median Δ 0.002 m, RMS 0.011 m, max |Δ|
0.038 m, 100 % within ±1.5 m. Clean shares 1,200 cells.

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
  `ping_id`, `beam_id` identify the beam; `value` is `|depth − slope-aware
  prediction|` in metres; `threshold` is `spike_m`; `file`/`line` are the
  source beam row; `details` is JSON with depth, local median, slope
  prediction, local slope, signed deviation and beam offsets.

Georeferenced imports have no navigation channel, so their events are
`SUSPECT_DEPTH` only.

### `gaps.geojson`

An RFC 7946 `FeatureCollection` in WGS84 containing one polygon per final
empty cell for the active mode (`raw` or `reviewed`). Each feature has
`properties: { row, col, cell_m, mode }`; `row` 0 is the southern row and
`col` 0 is the western column. Cells are not merged. Exports use the current
toggle mode; switch Raw/Reviewed before downloading if you need the other.

`examples/faulty/gaps.geojson` has 277 polygons: 221 in the navigation-gap
block and 56 in the eastern strip beside the second line. The eastern strip
lies right of the second line when north is up in QGIS. Real-fragment gap files
are under `examples/real/<dataset-id>/`.

### `bathymetry_<mode>.tif` — GeoTIFF

**geotiff** in the export group downloads an uncompressed one-band Float32
GeoTIFF of the final grid in the active mode. The raster is north-up WGS84
(EPSG:4326); the local AEQD grid is sampled onto a regular lon/lat raster
(GeoTransform via ModelPixelScale/ModelTiepoint, GeoKeys for EPSG:4326). Cell
values are depth in metres, positive downward; cells without usable beams are
`NaN` (GDAL_NODATA `nan`). Examples:
`examples/faulty/bathymetry_raw.tif` (42 × 150, 6,023 finite values / 277 NaN)
and the matching files under `examples/real/`.

### `survey-qa-report.md` — Survey QA Report

The **QA report** button (also **Download QA report** in the QA details dialog)
generates a deterministic Markdown report for the active mode: provenance,
input SHA-256 hashes, parameters, run counts, coverage and density, beam
quality table, overlap comparison table and the full events table. No current
timestamp is embedded. Checked-in examples:
`examples/faulty/survey-qa-report.md`, `examples/clean/survey-qa-report.md`
and `examples/real/<dataset-id>/survey-qa-report.md`.

### `summary.json`

Deterministic, with no current time, generated timestamp or random value:

```json
{
  "schema_version": "1.0",
  "version": "1.1.0",
  "kind": "survey",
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
  "overlap": { "tolerance_m": 1.5, "raw": { "pairs": [] }, "reviewed": { "pairs": [] } },
  "density": { "cell_area_m2": 4, "max_beams_per_cell": 32, "max_beams_per_100m2": 800 },
  "beam_quality": { "distinct_beams": 101, "beams_with_suspects": 1, "beams_with_untested": 0 },
  "grid": { "cols": 42, "rows": 150, "cell_m": 2, "origin_e": -24, "origin_n": 0 }
}
```

Georeferenced imports use `"kind": "georeferenced_beams"` and include a
`provenance` object (cruise, citation, source URLs, license note) plus the
three input hashes (`beams`, `area`, `config`). Full examples:
[examples/faulty/summary.json](examples/faulty/summary.json) and
[examples/real/noaa-b00155-88219-0730/summary.json](examples/real/noaa-b00155-88219-0730/summary.json).

## Go stream emulator

`stream-emulator/` is a dependency-free Go module. It reads a survey's
`nav.csv` and `beams.csv` as ground truth, builds one packet per navigation row
and one packet per bathymetry ping (all beams of the ping in one payload), then
simulates two independent channels with a deterministic SplitMix64 PRNG:

- per-packet loss (packets that never arrive);
- per-packet delay in a configured range, causing reordering;
- an independent receiver per channel with a watermark/reorder buffer.

Run it directly:

```bash
cd stream-emulator
go run ./cmd/emulator -input ../demo/clean  -output /tmp/rsr-ideal    -scenario ideal    -seed 42
go run ./cmd/emulator -input ../demo/faulty -output /tmp/rsr-degraded -scenario degraded -seed 2026
go run ./cmd/emulator -input ../demo/faulty -output /tmp/rsr-lossy -scenario lossy -seed 2026
go run ./cmd/emulator -input ../demo/faulty -output /tmp/rsr-congested -scenario congested -seed 2026
go test ./...
```

`ideal` uses zero loss and fixed 50 ms delay; `degraded` uses 2 % navigation
loss, 3 % ping loss, delays of 25–1200 ms and a 600 ms reorder window. Two
focused presets isolate the failure modes: `lossy` uses 8 % navigation loss,
12 % ping loss, 20–250 ms delay and a 400 ms reorder window (loss without
large reordering); `congested` uses no loss, 50–2000 ms delay and a 2500 ms
reorder window (reordering without loss). The
emulator writes reconstructed `nav.csv` and `beams.csv`, a deterministic
`receiver_report.json` and `late_messages.csv`.

### Late-message policy

1. Each channel is independent: a late navigation packet is dropped/logged
   without affecting the bathymetry channel and vice versa.
2. A packet is **late** when its event time is at or below an already
   committed event time, or older than `maxSeenEvent − reorderWindowMs` when it
   arrives. Late packets are recorded in `late_messages.csv` and dropped from
   the primary replay.
3. Packets that arrive out of order but inside the reorder window are buffered
   and committed in ascending event-time order; this is not a late loss.
4. The watermark is `maxSeenEvent − reorderWindowMs` per channel. Once an event
   is committed the channel never inserts an older event afterwards.
5. At end of stream the remaining buffer is flushed in event-time order.

`node tools/stream_demo.mjs` runs both scenarios, replays the reconstructed
files through the same `js/core.js` engine and compares the result with file
replay. Results are in [examples/stream/comparison.json](examples/stream/comparison.json):

| Scenario | Source | Transport | File replay | Stream replay |
|---|---|---|---|---|
| `ideal`, seed 42 | demo clean | 221/221 nav, 1,000/1,000 ping packets; 0 lost, 0 late | 1,000 pings, 101,000 beams, 6,300 filled cells | **byte-identical** nav/beams; summary, events and gaps equal; 1,000 pings, 101,000 beams, 6,300 filled |
| `degraded`, seed 2026 | demo faulty | nav 208/213 committed, 3 lost, 2 late; beams 925/1,000 pings committed, 25 lost, 50 late | 1,000 pings, 99,950 beams, 44 NO_NAV, 6,023 filled | 925 pings, 92,438 beams, 42 NO_NAV, 6,016 filled, 7 more empty cells |

The degraded comparison reports every difference (`-75` pings, `-7,512` beams,
`-2` NO_NAV pings, `-7` filled cells, `+7` empty cells); the suspect count and
the two event types are unchanged.

## Acceptance checks

| Criterion | Result |
|---|---|
| Clean: 1,000 pings, 101,000 beams, 0 NO_NAV, 0 SUSPECT_DEPTH | Pass |
| Faulty: 99,950 beams, 44 pings without position, 1 outlier at 150 s, eastern gap | Pass |
| Raw grid at 2 m: 6,300 filled cells clean; 6,023 filled / 277 empty faulty | Pass |
| Heading offsets and 359° → 1° shortest-arc interpolation | Pass |
| Gap exactly 2.000 s interpolates; 2.001 s does not; boundaries valid | Pass |
| Rewind 180 → 30 → 180 s gives identical counters and point sets | Pass |
| Playback speed does not change the final report | Pass |
| Playback, event selection and export work after the page has loaded without network | Pass (demos and real fragments are fetched once at boot; exports are Blob downloads) |
| Rewind on 101k-point demo takes ≤ 250 ms on the test machine | Pass — see Performance |
| Public interactive demo with direct link from README | Pass — live link at the top of this file |
| 3D bathymetry visualization | Pass — 2D/3D switch, orbit/zoom, Z exaggeration |
| Slope-aware outlier control | Pass — Theil–Sen local trend prediction, asymmetric-slope test |
| Real public fragments with author, cruise ID, link, checksum and steps | Pass — B00155 and B00156, see their README/SHA256SUMS |
| Separate georeferenced-beam import with UTC, ping, beam, coordinates and depth | Pass — MB-System mblist path and local import tab |
| At least 10 points checked against an independent tool | Pass — all 6,832 + 2,820 rows vs mblist and NOAA XYZ; 20 samples each |
| Missing identifiers are not invented from a grid/GeoTIFF | Pass — importer requires full identifiers |
| Overlapping survey line comparison | Pass — shared-cell table, map layer, QA report |
| Measurement density map | Pass — Density layer + QA details cards |
| GeoTIFF export | Pass — WGS84 north-up Float32 raster with NaN gaps |
| Beam quality statistics | Pass — per-beam table in QA details and Survey QA Report |
| Support for multiple real cruises | Pass — manifest, B00155 and B00156 selectable |
| Automatically generated Survey QA Report | Pass — Markdown report download and checked-in examples |
| Two-channel Go stream emulator with reproducible delays, reordering and loss | Pass — `go test ./...` and `examples/stream/` |
| Compare stream result with file replay and document late-message rules | Pass — ideal byte-identical, degraded differences documented |
| QGIS: eastern gap right of the second line, north up | GeoJSON is RFC 7946 WGS84 and tested; opening steps below |

### QGIS check

1. Open `examples/faulty/gaps.geojson` in QGIS (EPSG:4326, north up).
2. Zoom to the layer. You should see a red-striped empty block across the
   western part of the first line's position gap (221 cells) and a narrow
   empty strip on the **right/east** side of the second line around northing
   121–151 m (56 cells), total 277 features.
3. The eastern strip is at local eastings 52–60 m, east of the second survey
   line at 36 m. Properties show `row`, `col`, `cell_m` and `mode`.
4. Open `examples/faulty/bathymetry_raw.tif` for the depth raster or
   `examples/real/<dataset-id>/gaps.geojson` for the real-fragment empty cells.

## Performance

Measured with `node tools/browser_check.mjs --runs 5 --json docs/benchmark.json`
on the demo faulty dataset (99,950 beams, 1,000 pings) after the page became
ready:

- Machine: Windows 11 Pro 10.0.26300, AMD Ryzen 445-class mobile processor
  with Radeon 840M graphics, 12 logical processors exposed to the browser.
- Browser: Google Chrome 158.0.8127.108, headless new mode
  (`HeadlessChrome/158.0.0.0`), viewport 1422 × 904, device pixel ratio 1.
- Rewind benchmark: 180 s → 30 s → 180 s, including state rebuild, grid,
  map/profile/timeline Canvas rendering and panel updates.
- 5 runs: worst single rewind **20.5 ms**; full three-seek sequence
  23.2–47.4 ms. All 5 returned identical snapshots for the two 180 s states
  (`snapshot_equal: true`).
- Limit in the brief: 250 ms.

The full measurement report is in [docs/benchmark.json](docs/benchmark.json).
`npm run benchmark` repeats it with the locally installed Chrome or Edge; set
`CHROME_PATH` if the browser is not in a standard location.

## Tests and CI

No npm dependencies are required.

```bash
npm test                         # Node test suite, 30 tests
python tools/reference_check.py  # independent synthetic checks
npm run verify:real              # both real fragments vs mblist and NOAA XYZ
npm run test:go                  # Go stream emulator tests
node tools/stream_demo.mjs       # rebuild examples/stream comparison
node tools/browser_check.mjs --runs 1
```

The browser check starts a temporary static server, drives the real page in
headless Chrome/Edge, exercises Play demo, the rewind benchmark, offline
events/exports (including GeoTIFF and QA report), local nav+beams loading,
local georeferenced loading, both real NOAA tabs, density/overlap/QA/3D
features and screenshots, and fails on page console errors or uncaught
exceptions.

The GitHub Actions workflow in `.github/workflows/ci.yml` regenerates the
synthetic demo and checks that checked-in demo and example files are unchanged,
runs the Python reference check and both real-fragment verifications, runs Go
tests, rebuilds the stream comparison, and runs the Node suite.

## Known limitations

- **Synthetic geometry for the demo.** The demo is explicitly fictional;
  depths are a formula plus uniform noise, not an acoustic simulation and not
  survey-grade.
- **Real fragment scope.** The real fragment files are small 1988 SeaBeam
  excerpts from NOAA NCEI B00155 and B00156. Official survey boundaries are not
  part of them, so each uses a derived rectangular display box; cell sizes and
  spike thresholds are display/demo parameters, not NOAA QA criteria.
- **Raw real data.** NOAA NCEI describes these data as raw and not subjected
  to its quality-control/quality-assurance procedures. Not for navigation.
- **Instrument boundary.** Inputs are already computed beam offsets relative
  to the vessel or already georeferenced beam positions. Acoustic decoding,
  motion compensation, sound-velocity profiles, water-level reduction,
  transducer offsets and tide correction are out of scope.
- **Projection approximation.** A spherical azimuthal equidistant projection
  with local axes aligned to true east/north is used. It is not a replacement
  for a survey-grade ellipsoidal projection and grid-convergence treatment
  over large areas.
- **Coverage is not accuracy.** Grid fill counts cells with a beam; it says
  nothing about uncertainty, density standards, sounding adequacy or survey
  acceptance.
- **No automatic deletion.** `SUSPECT_DEPTH` and `UNTESTED` are review flags.
  Reviewed mode excludes suspects from the grid and profile aggregation only;
  raw inputs and the raw event list remain available.
- **NO_NAV is a position state.** It reports missing/uninterpolable position
  and does not diagnose a sensor fault.
- **Georeferenced identifiers.** The shipped real fragments have the full
  MB-System field set. The local importer requires ping and beam identifiers
  and does not infer them from a grid or GeoTIFF.
- **Map view.** The 2D map is fit-to-area and north-up, with Depth / Count /
  Density / Gaps / Overlap layers, hover and click selection. The 3D view is a
  per-cell median surface for visual QA, not a certified TIN or DEM.
- **Local browser data.** Local files are processed in the browser tab and
  stay in memory for the session.
- **Stream emulator scope.** The emulator is a deterministic local simulation
  with two independent channels that writes reconstructed CSV files for
  comparison with file replay.

## Project layout

```text
index.html, styles.css        static page and dashboard styling
js/core.js                    projection, parsing, flags, grid, replay, exports,
                              overlap, density, GeoTIFF, QA report
js/worker.js                  module Web Worker wrapper
js/map.js                     Canvas map: cells, track, vessel, gap annotation
js/terrain3d.js               Canvas 3D bathymetry view
js/profile.js                 Canvas cross-track profile
js/timeline.js                Canvas UTC timeline and event markers
js/app.js                     UI wiring, playback, inspector, QA dialog, downloads
demo/{clean,faulty}/          generated synthetic input files
demo/truth.json               expected events and acceptance counts
real-data/manifest.json       catalog of real cruise fragments
real-data/noaa-b00155/        NOAA B00155 source, provenance, checksums, mblist
real-data/noaa-b00156/        NOAA B00156 source, provenance, checksums, mblist
examples/{clean,faulty}/      checked-in synthetic example exports
examples/real/<dataset-id>/   checked-in real-fragment example exports
examples/stream/              stream emulator reports and comparison
stream-emulator/              Go module: cmd/emulator and internal/streamsim
tools/generate_demo.py        deterministic generator (seed=42)
tools/reference_check.py      independent Python reference checker
tools/convert_mblist.py       MB-System mblist TSV -> georeferenced beam CSV
tools/prepare_real_fragment.py  derived display area/config for real fragments
tools/verify_real_fragment.py  mblist + NOAA XYZ point verification
tools/export_demo.mjs         rebuild example exports (including real, GeoTIFF, QA)
tools/stream_demo.mjs         run emulator and compare with file replay
tools/browser_check.mjs       headless browser check/benchmark/screenshots
tests/core.test.mjs           Node test suite
docs/                         screenshots and benchmark report
.github/workflows/ci.yml      CI
```

## Deploying the public demo

The repository root is the static site. The live demo is published with GitHub
Pages from the `main` branch root:
<https://alxtikhonov.github.io/river-survey-replay/>.
