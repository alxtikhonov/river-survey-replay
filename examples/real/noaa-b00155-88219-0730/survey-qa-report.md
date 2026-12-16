# Survey QA Report

- Product version: 1.1.0
- Dataset: real:noaa-b00155-88219-0730
- Kind: georeferenced_beams
- Synthetic: no
- Active grid mode: Raw
- Cruise / survey: B00155 — NOAA NCEI Multibeam Collection B00155 — file 88219-0730
- Platform: R/V Surveyor
- Author: National Oceanic and Atmospheric Administration (NOAA)
- Citation: National Oceanic and Atmospheric Administration (NOAA) (1988): Multibeam collection for B00155: Multibeam data collected aboard Surveyor from 05-Aug-88 to 15-Aug-88, Seattle, Washington to Seattle, Washington. NOAA National Centers for Environmental Information.
- Source: https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00155/multibeam/data/version1/MB/
- Use note: U.S. Government data from NOAA NCEI. The archived ISO metadata marks access/use as otherRestrictions and carries distribution/use liability notices, a 'not to be used for navigation' limitation and a raw-data disclaimer. These files are public archival data; the unmodified source file, NOAA XYZ file, metadata and derived MB-System fragment are redistributed here with attribution. Not for navigation; raw and not quality-controlled for survey acceptance.

## Inputs

| File | SHA-256 | Bytes |
|---|---|---:|
| 88219-0730_beams.csv | 4b0d42855b1714bfe442cdea45dbef2d980edaacc83fe7f78256775cf8edeced | 713281 |
| area.geojson | 67c57da211a74c95b77abd500e493ebc4340b8fd0e61d51a94b457fb2ca2ca9e | 710 |
| config.json | 7dbc114d9a79c8c8be0044a90af9923d2eb58be89589b324aa51f74b560c33f0 | 118 |

## Parameters

| Parameter | Value |
|---|---:|
| max_gap_ms | 2000 |
| cell_m | 50 |
| spike_m | 20 |
| origin_lon | -147.497594 |
| origin_lat | 58.983769 |

## Run counts

| Metric | Value |
|---|---:|
| Nav rows read | 0 |
| Beam rows read | 6832 |
| Pings | 480 |
| Beams accepted | 6832 |
| Exact duplicates ignored | 0 |
| Validation errors | 0 |
| Pings without position (NO_NAV) | 0 |
| NO_NAV beams | 0 |
| SUSPECT_DEPTH beams (slope-aware) | 4 |
| UNTESTED beams | 13 |

## Coverage and density

| Metric | Value |
|---|---:|
| Grid | 36 × 180 cells @ 50 m |
| Cells inside area | 6480 |
| Raw filled cells | 2567 (39.61%) |
| Raw empty cells | 3913 |
| Reviewed filled cells | 2567 (39.61%) |
| Reviewed empty cells | 3913 |
| Cell area | 2500.00 m² |
| Max beams per cell | 6 |
| Max density | 0.24 beams / 100 m² |
| Filled-cell median depth range | 998.500–1602.000 m (Raw) |

## Beam quality statistics

Deviation is the depth minus the slope-aware predicted depth; it is omitted for UNTESTED beams.

| Beam | Total | Tested | SUSPECT_DEPTH | UNTESTED | Suspect % | Mean abs Δ (m) | RMS Δ (m) | Max abs Δ (m) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 193 | 193 | 1 | 0 | 0.52 | 4.100 | 5.499 | 23.583 |
| 2 | 476 | 476 | 2 | 0 | 0.42 | 3.250 | 4.363 | 28.484 |
| 3 | 480 | 480 | 1 | 0 | 0.21 | 2.400 | 3.239 | 25.524 |
| 4 | 479 | 479 | 0 | 0 | 0.00 | 2.263 | 2.853 | 9.280 |
| 5 | 478 | 478 | 0 | 0 | 0.00 | 2.191 | 2.813 | 11.000 |
| 6 | 477 | 477 | 0 | 0 | 0.00 | 2.196 | 2.834 | 9.286 |
| 7 | 469 | 469 | 0 | 0 | 0.00 | 1.996 | 2.627 | 10.000 |
| 8 | 476 | 476 | 0 | 0 | 0.00 | 2.536 | 3.198 | 11.015 |
| 9 | 474 | 474 | 0 | 0 | 0.00 | 2.627 | 3.354 | 13.713 |
| 10 | 463 | 463 | 0 | 0 | 0.00 | 2.362 | 3.358 | 18.149 |
| 11 | 461 | 461 | 0 | 0 | 0.00 | 2.273 | 3.275 | 18.126 |
| 12 | 475 | 472 | 0 | 3 | 0.00 | 2.170 | 2.934 | 15.023 |
| 13 | 477 | 473 | 0 | 4 | 0.00 | 2.057 | 2.611 | 9.298 |
| 14 | 470 | 465 | 0 | 5 | 0.00 | 2.456 | 3.124 | 15.467 |
| 15 | 421 | 420 | 0 | 1 | 0.00 | 3.280 | 4.206 | 16.594 |
| 16 | 63 | 63 | 0 | 0 | 0.00 | 3.776 | 4.824 | 14.703 |

## Overlapping survey lines

Comparison mode: Raw; tolerance: ±20 m. Difference is line B minus line A on shared grid cells.

No overlapping survey line pairs were found in this dataset.

## Events

| Type | Start UTC | End UTC | Line | Ping | Beam | Value | Threshold | Source |
|---|---|---|---|---|---|---:|---:|---|
| SUSPECT_DEPTH | 1988-08-06T08:14:15.000Z | 1988-08-06T08:14:15.000Z | B00155-88219-0730 | 166 | 2 | 28.484 | 20 | 88219-0730_beams.csv:2381 |
| SUSPECT_DEPTH | 1988-08-06T08:14:15.000Z | 1988-08-06T08:14:15.000Z | B00155-88219-0730 | 166 | 3 | 25.524 | 20 | 88219-0730_beams.csv:2382 |
| SUSPECT_DEPTH | 1988-08-06T08:14:54.000Z | 1988-08-06T08:14:54.000Z | B00155-88219-0730 | 179 | 2 | 22.441 | 20 | 88219-0730_beams.csv:2563 |
| SUSPECT_DEPTH | 1988-08-06T08:25:23.000Z | 1988-08-06T08:25:23.000Z | B00155-88219-0730 | 384 | 1 | 23.583 | 20 | 88219-0730_beams.csv:5468 |

