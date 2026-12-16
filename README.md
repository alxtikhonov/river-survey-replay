# River Survey Replay v1.0

A local, offline replay and QA workspace for a small multibeam river survey.
It reproduces a recorded run, grows the surveyed swath on a metric map, flags
navigation gaps and depth outliers, and traces every flag back to the source
CSV row.

Version 1.0 adds two integration paths beyond the synthetic demo:

- a **real public NOAA NCEI B00155 fragment** imported as already georeferenced
  beams from an MB-System `mblist` export, with provenance, checksums and an
  independent point-for-point check;
- a **Go stream emulator** with two independent channels (navigation and
  bathymetry pings), deterministic delays, reordering and packet loss, plus a
  documented late-message policy and comparison against file replay.

The project needs no account, map key, backend or instrument connection. It is
a training and review aid; it is not intended for navigation or survey
acceptance.

![Faulty demo, depth outlier selected](docs/screenshot.png)

*Synthetic faulty demo at 150 s: the suspect center beam is selected in the
cross-track profile and inspected against its local median and source row.*

![Navigation gap selected](docs/screenshot-gap.png)

*The synthetic navigation gap at 39–48 s: the two edge fixes are marked, the
gap is not connected by a track line, and the affected NO_NAV pings stay in the
profile and journal only.*

![Real NOAA B00155 fragment](docs/screenshot-real.png)

*The real NOAA NCEI B00155 fragment opened through the georeferenced-beam
import: 480 pings / 6,832 beams, 50 m display grid, and a depth outlier at
ping 166 inspected against its source row.*

## Quick start

Requirements: a modern browser and any static file server. Python 3 is enough
for the server; Node.js 24 is used for tests and the browser check, and Go 1.22+
is used for the stream emulator.

```bash
# from the repository root
python -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/`. There is no build step and no npm install: the
app is plain ES modules, a Web Worker and Canvas, and all demo/real inputs are
checked-in static files. Serving over HTTP is required because ES modules and
module workers do not run from `file://`.

The dataset switch contains **Demo · Faulty**, **Demo · Clean** and
**Real · NOAA B00155**. **Load local files** supports two import tabs:

- **Nav + beams** — the four demo-style files `nav.csv`, `beams.csv`,
  `area.geojson`, `config.json`;
- **Georeferenced beams (mblist)** — a normalized CSV from MB-System
  `mblist`, plus `area.geojson` and `config.json`.

Local files are read with the browser File API and processed in a Web Worker;
nothing is uploaded.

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
5. Optionally switch to **Real · NOAA B00155** and inspect the real fragment:
   two depth outliers, 13 untested beams, 480 pings and the 50 m display grid.

Playback controls: **▶ Play / ⏸ Pause**, **⏮ / ⏭** for previous/next ping,
speed **×1 / ×10 / ×50**, **↺** to reset, and a draggable UTC timeline with
event markers. Space toggles playback and the arrow keys step pings when focus
is not in a button or input.

## What is in the box

- `demo/clean/` and `demo/faulty/` — the four input files for the synthetic
  demo, plus `demo/truth.json` with the expected events and counts.
- `real-data/noaa-b00155/` — the real NOAA NCEI B00155 fragment, its
  provenance, checksums, metadata, MB-System `mblist` output and verification
  report. See [real-data/noaa-b00155/README.md](real-data/noaa-b00155/README.md).
- `index.html`, `styles.css`, `js/` — the static UI, map, profile, timeline,
  Web Worker and processing engine.
- `stream-emulator/` — the Go emulator with two independent channels,
  deterministic transport simulation, receiver/watermark logic and Go tests.
- `tools/generate_demo.py` — deterministic generator (`seed=42`) for the
  Synthetic datasets.
- `tools/reference_check.py` — an independent Python implementation used to
  check the demo counts, coverage and events.
- `tools/convert_mblist.py`, `tools/prepare_real_fragment.py`,
  `tools/verify_real_fragment.py` — real-fragment conversion, display box and
  independent verification.
- `tools/export_demo.mjs` — rebuilds the checked-in exports under `examples/`.
- `tools/stream_demo.mjs` — runs the Go emulator on the demos, replays the
  reconstructed files through `js/core.js` and writes the comparison report.
- `tools/browser_check.mjs` — headless Chrome/Edge acceptance check, rewind
  benchmark and screenshot generator.
- `tests/core.test.mjs` — Node test suite covering the acceptance criteria.
- `examples/clean/`, `examples/faulty/`, `examples/real/` — ready-to-open
  `events.csv`, `gaps.geojson` and `summary.json`.
- `examples/stream/` — ideal/degraded receiver reports, late-message audit and
  `comparison.json`.
- `docs/` — screenshots and benchmark report.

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

For the separate real-fragment path, already georeferenced beams
(`t,line_id,ping_id,beam_id,lon,lat,depth_m,...`) bypass the navigation
resolver and beam-offset georeferencing, are projected only to the local
metric grid, and use the same depth flags, grid, replay and export engine.

```mermaid
flowchart LR
  MB[MB-System mblist] --> N[mblist TSV]
  N --> C[convert_mblist.py]
  C --> G[georeferenced beams CSV]
  R[NOAA raw mb15 + XYZ + metadata] --> V[verify_real_fragment.py]
  V --> G
  G --> IMP[Georeferenced importer]
  IMP --> GRID[Local metric grid + profile]
  GRID --> OUT[map · profile · events · gaps · summary]
```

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
and `across_m` is used only for the profile x-axis. Rules are the same as for
`beams.csv`: key `(line_id,ping_id,beam_id)`, one timestamp per ping, exact
duplicates counted once, contradictory or invalid rows logged with file and
line. The importer does **not** use vessel navigation and does **not**
recompute the supplied beam coordinates; it only projects lon/lat to the local
metric grid. A beam CSV that lacks ping/beam identifiers (for example an
XYZ-only file) is not accepted: identifiers are never invented from a grid or
GeoTIFF. The shipped real fragment has the full field set from MB-System, so
the profile and events are available; a hypothetical XYZ-only dataset would
only be suitable for map/grid display.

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

## Real NOAA NCEI B00155 fragment

Selected public dataset: NOAA NCEI Multibeam Collection **B00155**, R/V
**Surveyor**, 1988-08-05 to 1988-08-15, SeaBeam multibeam sonar (MB-System
format 15). The chosen source file `88219-0730.sbo.mb15` is the smallest file
in the B00155 listing and covers 1988-08-06 08:06:00–08:30:27 UTC.

- **Author / publisher:** NOAA / NOAA National Centers for Environmental
  Information (NCEI).
- **Chief scientist / principal investigator:** William L. Stubblefield, NOAA
  National Ocean Service.
- **Metadata ID:** `gov.noaa.ngdc.mgg.multibeam:B00155_Multibeam`.
- **Source files:** [B00155 file directory](https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00155/multibeam/data/version1/MB/),
  with the exact URLs, citation, license note, retrieval commands and SHA-256
  checksums in [real-data/noaa-b00155/README.md](real-data/noaa-b00155/README.md)
  and [SHA256SUMS](real-data/noaa-b00155/SHA256SUMS).
- **License / use:** U.S. Government NOAA NCEI archival data. The metadata
  marks access/use as `otherRestrictions`, includes liability notices, a
  "not to be used for navigation" limitation and a raw-data disclaimer. The
  unmodified source, NOAA XYZ, metadata and derived fragment are redistributed
  with attribution. They are raw and not quality-controlled for survey
  acceptance.

### How the real fragment was obtained

1. Downloaded `88219-0730.sbo.mb15`, `88219-0730.xyz` and the ISO metadata XML
   from NOAA NCEI; their hashes are recorded in `SHA256SUMS`.
2. Ran MB-System 5.8.2beta06 (`mbari/mbsystem` Docker image) on the raw
   `.mb15` file:

   ```bash
   mblist -I real-data/noaa-b00155/88219-0730.sbo.mb15 -F15 -MA \
          -OMN#XYzDH -X real-data/noaa-b00155/88219-0730.mblist.tsv
   ```

   The requested fields are Unix time, ping count, beam number, longitude,
   latitude, depth, across-track distance and heading.
3. Converted the raw TSV to `88219-0730_beams.csv` with
   `tools/convert_mblist.py`; source rows, line numbers and identifiers are
   preserved. No ping or beam identifier was reconstructed from a grid or
   GeoTIFF.
4. Defined an explicitly derived rectangular **display** box around all beam
   positions (300 m margin) with `tools/prepare_real_fragment.py`; the official
   survey boundary is not part of this small fragment. Display grid parameters
   are `cell_m=50`, `spike_m=20 m`, origin at the fragment centre.
5. Verified with `tools/verify_real_fragment.py`:
   - all **6,832** imported rows match the raw MB-System `mblist` output;
   - all **6,832** rows match NOAA NCEI's independent `88219-0730.xyz`
     product within its published rounding;
   - **20 matched sample points** (the brief requires at least 10) are stored
     in `verification.json` with MB-System, imported and NOAA-XYZ values.

### Real-fragment results

| Metric | Value |
|---|---|
| Pings | 480 |
| Georeferenced beams | 6,832 |
| Time range | 1988-08-06T08:06:00.000Z – 1988-08-06T08:30:27.000Z |
| Display grid | 36 × 180 = 6,480 cells, 50 m |
| Filled cells (Raw / Reviewed) | 2,567 / 2,567 (39.6 %) |
| Final empty cells | 3,913 |
| SUSPECT_DEPTH at `spike_m=20 m` | 2 (ping 166 beam 3, ping 477 beam 2) |
| UNTESTED beams | 13 |
| No navigation channel | Position quality is `GEOREF`; vessel track and NO_NAV are not drawn |

The two flags are review hints under the demo threshold; they are not a
statement about the quality of the NOAA data.

## Processing rules

1. **Local coordinates.** Valid positions are converted from WGS84 to local
   east/north metres with a spherical azimuthal equidistant projection centred
   on `origin_lon, origin_lat`. Local east/north axes are treated as true east
   and north, which is sufficient for these small areas. The inverse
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
   `NO_NAV` ping are never georeferenced. In the separate georeferenced import,
   supplied lon/lat values are used directly and only projected to local
   metres; they are never recomputed from vessel navigation.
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
  `details` is JSON with depth, local median, signed deviation and beam
  offsets.

Georeferenced imports have no navigation channel, so their events are
`SUSPECT_DEPTH` only.

### `gaps.geojson`

An RFC 7946 `FeatureCollection` in WGS84 containing one polygon per final
empty cell for the active mode (`raw` or `reviewed`). Each feature has
`properties: { row, col, cell_m, mode }`; `row` 0 is the southern row and
`col` 0 is the western column. Cells are not merged. Exports use the current
toggle mode; switch Raw/Reviewed before downloading if you need the other.

The checked-in `examples/faulty/gaps.geojson` has 277 polygons: 221 in the
navigation-gap block and 56 in the eastern strip beside the second line. The
eastern strip lies to the right of the second line when north is up in QGIS.
`examples/real/gaps.geojson` has 3,913 polygons for the derived real-fragment
display box.

### `summary.json`

Deterministic, with no current time, generated timestamp or random value:

```json
{
  "schema_version": "1.0",
  "version": "1.0.0",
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
  "grid": { "cols": 42, "rows": 150, "cell_m": 2, "origin_e": -24, "origin_n": 0 }
}
```

Georeferenced imports use `"kind": "georeferenced_beams"` and include a
`provenance` object (cruise, citation, source URLs, license note) in addition
to the three input hashes (`beams`, `area`, `config`). The full faulty example
is in [examples/faulty/summary.json](examples/faulty/summary.json); the real
fragment example is in [examples/real/summary.json](examples/real/summary.json).

## Go stream emulator

`stream-emulator/` is a dependency-free Go module. It reads a survey's
`nav.csv` and `beams.csv` as the ground truth, builds one packet per navigation
row and one packet per bathymetry ping (all beams of the ping in one payload),
then simulates two independent channels with a deterministic SplitMix64 PRNG:

- per-packet loss (packets that never arrive);
- per-packet delay in a configured range, causing reordering;
- an independent receiver per channel with a watermark/reorder buffer.

Run it directly:

```bash
cd stream-emulator
go run ./cmd/emulator -input ../demo/clean  -output /tmp/rsr-ideal    -scenario ideal    -seed 42
go run ./cmd/emulator -input ../demo/faulty -output /tmp/rsr-degraded -scenario degraded -seed 2026
go test ./...
```

`ideal` uses zero loss and fixed 50 ms delay; `degraded` uses 2 % navigation
loss, 3 % ping loss, delays of 25–1200 ms and a 600 ms reorder window. The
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
the two event types are unchanged. All 6,832 reconstructed pings/rows are
deterministic for a given seed.

## Acceptance checks

The synthetic v0.1 criteria and the v1.0 integration checks are covered by the
Node, Python, Go and browser checks:

| Criterion | Result |
|---|---|
| Clean: 1,000 pings, 101,000 beams, 0 NO_NAV, 0 SUSPECT_DEPTH | Pass |
| Faulty: 99,950 beams, 44 pings without position, 1 outlier at 150 s, eastern gap | Pass |
| Raw grid at 2 m: 6,300 filled cells clean; 6,023 filled / 277 empty faulty | Pass |
| Heading offsets and 359° → 1° shortest-arc interpolation | Pass |
| Gap exactly 2.000 s interpolates; 2.001 s does not; boundaries valid | Pass |
| Rewind 180 → 30 → 180 s gives identical counters and point sets | Pass |
| Playback speed does not change the final report | Pass (report is computed once from full sorted inputs; playback only reads prefix state) |
| Playback, event selection and export work after the page has loaded without network | Pass (demos and real fragment are fetched once at boot; exports are Blob downloads) |
| Rewind on 101k-point demo takes ≤ 250 ms on the test machine | Pass — worst single rewind 14.8 ms; see below |
| Real public fragment with author, cruise ID, link, checksum and steps | B00155, NOAA NCEI, `real-data/noaa-b00155/README.md` and `SHA256SUMS` |
| Separate georeferenced-beam import with UTC, ping, beam, coordinates and depth | Pass; MB-System mblist export path and local import tab |
| At least 10 points checked against an independent tool | Pass — all 6,832 rows vs mblist and NOAA XYZ; 20 sample points in `verification.json` |
| Missing identifiers are not invented from a grid/GeoTIFF | Pass — importer requires full identifiers; XYZ-only is refused |
| Two-channel Go stream emulator with reproducible delays, reordering and loss | Pass — `go test ./...` and `examples/stream/` |
| Compare stream result with file replay and document late-message rules | Pass — ideal byte-identical, degraded differences documented; policy above |
| QGIS: eastern gap right of the second line, north up | GeoJSON is RFC 7946 WGS84 and tested; manual QGIS check below |

### QGIS check

1. Open `examples/faulty/gaps.geojson` in QGIS (EPSG:4326, north up).
2. Zoom to the layer. You should see a red-striped empty block across the
   western part of the first line's position gap (221 cells) and a narrow
   empty strip on the **right/east** side of the second line around northing
   121–151 m (56 cells), total 277 features.
3. The eastern strip is at local eastings 52–60 m, east of the second survey
   line at 36 m. Properties show `row`, `col`, `cell_m` and `mode`.
4. Open `examples/real/gaps.geojson` for the real fragment: 3,913 empty cells
   in the derived 50 m display box around the NOAA track, with the same
   properties and `mode=raw`.

QGIS itself is not bundled in the repository; the checked-in GeoJSON is plain
RFC 7946 and is validated structurally by the test suite. The automated run
here did not launch a QGIS desktop installation.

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
- 5 runs: worst single rewind **14.8 ms**; full three-seek sequence
  18.0–32.9 ms. All 5 returned identical snapshots for the two 180 s states
  (`snapshot_equal: true`).
- Limit in the brief: 250 ms.

The full measurement report is in [docs/benchmark.json](docs/benchmark.json).
`npm run benchmark` repeats it with the locally installed Chrome or Edge; set
`CHROME_PATH` if the browser is not in a standard location.

## Tests and CI

No npm dependencies are required.

```bash
npm test                         # Node test suite, 24 tests
python tools/reference_check.py  # independent synthetic checks
python tools/verify_real_fragment.py
npm run test:go                  # Go stream emulator tests
node tools/stream_demo.mjs       # rebuild examples/stream comparison
node tools/browser_check.mjs --runs 1
```

The browser check starts a temporary static server, drives the real page in
headless Chrome/Edge, exercises Play demo, the rewind benchmark, offline
events/exports, local nav+beams loading, local georeferenced loading, the real
NOAA tab and screenshots, and fails on page console errors or uncaught
exceptions.

The GitHub Actions workflow in `.github/workflows/ci.yml` regenerates the
synthetic demo and checks that checked-in demo and example files are unchanged,
runs the Python reference check and real-fragment verification, runs Go tests,
rebuilds the stream comparison, and runs the Node suite.

## Known limitations

- **Synthetic geometry for the demo.** The demo is explicitly fictional;
  depths are a formula plus uniform noise, not an acoustic simulation and not
  survey-grade.
- **Real fragment scope.** The real fragment is one small 1988 SeaBeam file
  from NOAA NCEI B00155. The official survey boundary is not distributed with
  it, so the app uses a derived rectangular display box; the 50 m cell and
  20 m spike threshold are display/demo parameters, not NOAA QA criteria.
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
- **XYZ-only fallback.** The shipped real fragment has full MB-System fields.
  The local importer rejects an XYZ-only file rather than inventing ping/beam
  identifiers; a map/grid-only XYZ view is not implemented.
- **Static map fit.** The map fits the survey area north-up and supports
  layers, hover and click selection; interactive pan/zoom is not implemented.
- **Local browser data only.** Local files stay in the tab's memory and are
  not persisted. Reloading the page requires the files again. Cache/offline
  reload service-worker support is not included.
- **Stream emulator is a deterministic local simulation.** It simulates two
  independent channels and writes reconstructed files; it does not connect to
  real UDP sockets or an instrument, and it does not retransmit lost packets.
- **QGIS desktop is a manual check.** No QGIS binary is shipped here. A screen
  recording is not checked in; the 90-second demo script is documented above.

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
real-data/noaa-b00155/        NOAA B00155 source, provenance, checksums, mblist
examples/{clean,faulty}/      checked-in synthetic example exports
examples/real/                checked-in real-fragment example exports
examples/stream/              stream emulator reports and comparison
stream-emulator/              Go module: cmd/emulator and internal/streamsim
tools/generate_demo.py        deterministic generator (seed=42)
tools/reference_check.py      independent Python reference checker
tools/convert_mblist.py       MB-System mblist TSV -> georeferenced beam CSV
tools/prepare_real_fragment.py  derived display area/config for real fragment
tools/verify_real_fragment.py  mblist + NOAA XYZ point verification
tools/export_demo.mjs         rebuild example exports (including real)
tools/stream_demo.mjs         run emulator and compare with file replay
tools/browser_check.mjs       headless browser check/benchmark/screenshots
tests/core.test.mjs           Node test suite
docs/                         screenshots and benchmark report
.github/workflows/ci.yml      CI
```
