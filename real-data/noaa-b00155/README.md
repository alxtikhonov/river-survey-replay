# NOAA NCEI B00155 real fragment

This folder contains one small, public multibeam survey fragment used as the
real-data import in v1.0. It is **not** synthetic.

## Provenance

- **Archive:** NOAA National Centers for Environmental Information (NCEI),
  Multibeam Bathymetry Database.
- **Metadata record:** `gov.noaa.ngdc.mgg.multibeam:B00155_Multibeam`
  ([ISO XML](metadata.xml), [metadata endpoint](https://www.ncei.noaa.gov/metadata/geoportal/rest/metadata/item/gov.noaa.ngdc.mgg.multibeam:B00155_Multibeam/xml)).
- **Citation:** National Oceanic and Atmospheric Administration (NOAA) (1988):
  *Multibeam collection for B00155: Multibeam data collected aboard Surveyor
  from 05-Aug-88 to 15-Aug-88, Seattle, Washington to Seattle, Washington.*
  NOAA National Centers for Environmental Information.
- **Cruise:** B00155, R/V Surveyor, 1988-08-05 to 1988-08-15.
- **Chief scientist / principal investigator:** William L. Stubblefield, NOAA
  National Ocean Service.
- **Sonar / format:** SeaBeam multibeam sonar, MB-System format 15 (SeaBeam
  Classic).
- **Source directory:** <https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00155/multibeam/data/version1/MB/>
- **Chosen source file:** `88219-0730.sbo.mb15` (49,152 bytes) — the smallest
  file in the B00155 listing; 480 pings, 6,832 valid beams, 1988-08-06
  08:06:00–08:30:27 UTC.
- **NOAA comparison product:** `88219-0730.xyz` (lon/lat/depth triples cached
  from the same directory).

### License and use

The archived ISO metadata (see `metadata.xml`) marks access and use as
`otherRestrictions` and carries distribution/use liability notices, a
"Not to be used for navigation" limitation and a raw-data disclaimer. The data
are public NOAA archival data and are redistributed here with attribution:
the unmodified `.mb15`, NOAA's `.xyz`, the metadata XML and the derived
fragment. These data are raw and were not subjected to NOAA quality-control or
quality-assurance procedures; they are not suitable for navigation or survey
acceptance.

## Files

| File | Description |
|---|---|
| `88219-0730.sbo.mb15` | Original NOAA/NCEI swath file (MB-System format 15). |
| `88219-0730.xyz` | Original NOAA/NCEI lon/lat/depth product, used as a second independent check. |
| `metadata.xml` | Archived NOAA ISO metadata. |
| `88219-0730.mblist.tsv` | Raw output of MB-System 5.8.2beta06 `mblist` with columns `unix_seconds, ping, beam, lon, lat, depth_m, across_m, heading_deg`. |
| `88219-0730_beams.csv` | Normalized georeferenced beams used by the app: `t,line_id,ping_id,beam_id,lon,lat,depth_m,across_m,heading_deg`. |
| `area.geojson` | Derived rectangular display box around the fragment (300 m margin), **not** an official survey boundary. |
| `config.json` | Display grid parameters: `cell_m=50`, `spike_m=20`, origin at the fragment centre. |
| `provenance.json` | Machine-readable provenance used by the app and `summary.json`. |
| `verification.json` | Match report against MB-System and NOAA XYZ, including 20 sample points. |
| `SHA256SUMS` | SHA-256 checksums of the files above. |

## Reproduction steps

Run from the repository root. Download the raw files:

```bash
curl -L -o real-data/noaa-b00155/88219-0730.sbo.mb15 \
  https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00155/multibeam/data/version1/MB/88219-0730.sbo.mb15
curl -L -o real-data/noaa-b00155/88219-0730.xyz \
  https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00155/multibeam/data/version1/MB/88219-0730.xyz
curl -L -o real-data/noaa-b00155/metadata.xml \
  https://www.ncei.noaa.gov/metadata/geoportal/rest/metadata/item/gov.noaa.ngdc.mgg.multibeam:B00155_Multibeam/xml
```

Check the checksums (on Windows use `certutil -hashfile` or Python hashing):

```bash
(cd real-data/noaa-b00155 && sha256sum -c SHA256SUMS)
```

Run MB-System's `mblist`. The command below uses the public
`mbari/mbsystem` Docker image (MB-System 5.8.2beta06); if MB-System is already
installed locally, run the `mblist` part directly:

```bash
docker run --rm -v "$PWD:/data" -w /data mbari/mbsystem \
  mblist -I real-data/noaa-b00155/88219-0730.sbo.mb15 -F15 -MA \
         -OMN#XYzDH -X real-data/noaa-b00155/88219-0730.mblist.tsv
```

`-M A` emits every valid beam, `-O M N # X Y z D H` selects Unix time, ping
count, beam number, longitude, latitude, depth, across-track distance and
heading. Then convert and verify:

```bash
python tools/convert_mblist.py \
  real-data/noaa-b00155/88219-0730.mblist.tsv \
  real-data/noaa-b00155/88219-0730_beams.csv \
  --line-id B00155-88219-0730
python tools/prepare_real_fragment.py
python tools/verify_real_fragment.py
```

The app loads the normalized CSV as a separate **georeferenced beams** import.
It does not use vessel navigation or recompute beam positions from offsets.
The input already has UTC, ping and beam identifiers, coordinates and depth;
no identifiers were reconstructed from a grid or GeoTIFF. The `.xyz` file is
used only for independent verification and is not used to invent ping/beam IDs.

## Verification result

`tools/verify_real_fragment.py` checks:

- all **6,832** normalized rows match the MB-System `mblist` output
  (time within 0.5 ms; lon/lat within 1e-9°; depth/across/heading within
  1e-3);
- all **6,832** NOAA XYZ rows match the same `mblist` rows (lon/lat rounded to
  1e-6°, depth to 1e-3 m);
- **20 matched sample points** are written to `verification.json` (the brief
  requires at least 10).

Example matching point: ping 1, beam 1, `1988-08-06T08:06:00.000Z`,
`lon=-147.4908540423`, `lat=59.0212689724`, depth `1010.000 m` — identical in
`mblist` and the imported CSV; NOAA's XYZ has the same values rounded to
`-147.490854, 59.021269, 1010.000`.

The fragment imports as 480 pings / 6,832 beams with 4 slope-aware
`SUSPECT_DEPTH` flags (at the display threshold `spike_m=20 m`), 13
`UNTESTED` beams and 2,567 filled cells out of 6,480 in the derived 50 m
display grid. These flags are review hints for this demo, not a statement
about NOAA data quality.
