# Survey QA Report

- Product version: 1.1.0
- Dataset: real:noaa-b00156-88209-0320
- Kind: georeferenced_beams
- Synthetic: no
- Active grid mode: Raw
- Cruise / survey: B00156 — NOAA NCEI Multibeam Collection B00156 — file 88209-0320
- Platform: R/V Surveyor
- Author: National Oceanic and Atmospheric Administration (NOAA)
- Citation: National Oceanic and Atmospheric Administration (NOAA) (1988): Multibeam collection for B00156: Multibeam data collected aboard Surveyor from 27-Jul-88 to 05-Aug-88, Seattle, Washington to Seattle, Washington. NOAA National Centers for Environmental Information.
- Source: https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00156/multibeam/data/version1/MB/
- Use note: U.S. Government data from NOAA NCEI. The archived ISO metadata marks access/use as otherRestrictions and carries distribution/use liability notices, a 'not to be used for navigation' limitation and a raw-data disclaimer. These files are public archival data; the unmodified source file, NOAA XYZ file, metadata and derived MB-System fragment are redistributed here with attribution. Not for navigation; raw and not quality-controlled for survey acceptance.

## Inputs

| File | SHA-256 | Bytes |
|---|---|---:|
| 88209-0320_beams.csv | 90ab3605ac60e71ab5e9fad3817de7b35ba9e8a947a8759c5cda4cf88602bffa | 294212 |
| area.geojson | 70507f20b6965dbf084843947b642786cab2291f284c96d52d73ff7b1bf6b098 | 749 |
| config.json | 8ecd49ad971694830191ef4823eb52c060b3a79c07d5c517d89c3c223d78d763 | 119 |

## Parameters

| Parameter | Value |
|---|---:|
| max_gap_ms | 2000 |
| cell_m | 100 |
| spike_m | 100 |
| origin_lon | -146.99645 |
| origin_lat | 58.601028 |

## Run counts

| Metric | Value |
|---|---:|
| Nav rows read | 0 |
| Beam rows read | 2820 |
| Pings | 195 |
| Beams accepted | 2820 |
| Exact duplicates ignored | 0 |
| Validation errors | 0 |
| Pings without position (NO_NAV) | 0 |
| NO_NAV beams | 0 |
| SUSPECT_DEPTH beams (slope-aware) | 3 |
| UNTESTED beams | 1 |

## Coverage and density

| Metric | Value |
|---|---:|
| Grid | 66 × 66 cells @ 100 m |
| Cells inside area | 4356 |
| Raw filled cells | 1186 (27.23%) |
| Raw empty cells | 3170 |
| Reviewed filled cells | 1186 (27.23%) |
| Reviewed empty cells | 3170 |
| Cell area | 10000.00 m² |
| Max beams per cell | 6 |
| Max density | 0.06 beams / 100 m² |
| Filled-cell median depth range | 2310.000–3288.500 m (Raw) |

## Beam quality statistics

Deviation is the depth minus the slope-aware predicted depth; it is omitted for UNTESTED beams.

| Beam | Total | Tested | SUSPECT_DEPTH | UNTESTED | Suspect % | Mean abs Δ (m) | RMS Δ (m) | Max abs Δ (m) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2 | 130 | 130 | 1 | 0 | 0.77 | 30.078 | 37.379 | 111.734 |
| 3 | 195 | 195 | 1 | 0 | 0.51 | 20.377 | 28.059 | 130.553 |
| 4 | 195 | 195 | 0 | 0 | 0.00 | 15.344 | 19.452 | 55.258 |
| 5 | 194 | 194 | 0 | 0 | 0.00 | 23.116 | 28.400 | 78.325 |
| 6 | 194 | 194 | 0 | 0 | 0.00 | 26.101 | 32.122 | 89.059 |
| 7 | 193 | 193 | 0 | 0 | 0.00 | 24.997 | 33.906 | 92.778 |
| 8 | 188 | 188 | 0 | 0 | 0.00 | 22.110 | 29.998 | 82.893 |
| 9 | 188 | 188 | 0 | 0 | 0.00 | 19.576 | 27.076 | 92.673 |
| 10 | 193 | 193 | 1 | 0 | 0.52 | 19.385 | 28.024 | 102.447 |
| 11 | 195 | 194 | 0 | 1 | 0.00 | 16.885 | 24.106 | 87.957 |
| 12 | 193 | 193 | 0 | 0 | 0.00 | 18.542 | 24.884 | 66.817 |
| 13 | 194 | 194 | 0 | 0 | 0.00 | 20.010 | 26.962 | 86.958 |
| 14 | 192 | 192 | 0 | 0 | 0.00 | 15.154 | 20.245 | 82.366 |
| 15 | 181 | 181 | 0 | 0 | 0.00 | 14.440 | 18.167 | 55.203 |
| 16 | 173 | 173 | 0 | 0 | 0.00 | 23.684 | 30.500 | 92.301 |
| 17 | 22 | 22 | 0 | 0 | 0.00 | 22.476 | 30.589 | 82.203 |

## Overlapping survey lines

Comparison mode: Raw; tolerance: ±100 m. Difference is line B minus line A on shared grid cells.

No overlapping survey line pairs were found in this dataset.

## Events

| Type | Start UTC | End UTC | Line | Ping | Beam | Value | Threshold | Source |
|---|---|---|---|---|---|---:|---:|---|
| SUSPECT_DEPTH | 1988-07-27T03:41:36.000Z | 1988-07-27T03:41:36.000Z | B00156-88209-0320 | 8 | 10 | 102.447 | 100 | 88209-0320_beams.csv:88 |
| SUSPECT_DEPTH | 1988-07-27T03:57:05.000Z | 1988-07-27T03:57:05.000Z | B00156-88209-0320 | 169 | 3 | 130.553 | 100 | 88209-0320_beams.csv:2429 |
| SUSPECT_DEPTH | 1988-07-27T03:58:17.000Z | 1988-07-27T03:58:17.000Z | B00156-88209-0320 | 181 | 2 | 111.734 | 100 | 88209-0320_beams.csv:2607 |

