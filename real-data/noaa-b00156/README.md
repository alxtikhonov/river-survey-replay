# NOAA NCEI B00156 real fragment

Second public real cruise fragment shipped with v1.0. It is **not** synthetic.

## Provenance

- **Archive:** NOAA National Centers for Environmental Information (NCEI),
  Multibeam Bathymetry Database.
- **Metadata record:** `gov.noaa.ngdc.mgg.multibeam:B00156_Multibeam`
  ([ISO XML](metadata.xml), [metadata endpoint](https://www.ncei.noaa.gov/metadata/geoportal/rest/metadata/item/gov.noaa.ngdc.mgg.multibeam:B00156_Multibeam/xml)).
- **Citation:** National Oceanic and Atmospheric Administration (NOAA) (1988):
  *Multibeam collection for B00156: Multibeam data collected aboard Surveyor
  from 27-Jul-88 to 05-Aug-88, Seattle, Washington to Seattle, Washington.*
  NOAA National Centers for Environmental Information.
- **Cruise:** B00156, R/V Surveyor, 1988-07-27 to 1988-08-05.
- **Chief scientist / principal investigator:** William L. Stubblefield, NOAA
  National Ocean Service.
- **Sonar / format:** SeaBeam multibeam sonar, MB-System format 15.
- **Source directory:** <https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00156/multibeam/data/version1/MB/>
- **Chosen source file:** `88209-0320.sbo.mb15` (19,968 bytes) — 195 pings,
  2,820 valid beams, 1988-07-27 03:41:01–03:59:41 UTC.
- **NOAA comparison product:** `88209-0320.xyz`.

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
| `88209-0320.sbo.mb15` | Original NOAA/NCEI swath file (MB-System format 15). |
| `88209-0320.xyz` | Original NOAA/NCEI lon/lat/depth product. |
| `metadata.xml` | Archived NOAA ISO metadata. |
| `88209-0320.mblist.tsv` | Raw MB-System 5.8.2beta06 `mblist` output: `unix_seconds, ping, beam, lon, lat, depth_m, across_m, heading_deg`. |
| `88209-0320_beams.csv` | Normalized georeferenced beams used by the app. |
| `area.geojson` | Derived rectangular display box (300 m margin), not an official survey boundary. |
| `config.json` | Display grid: `cell_m=100`, `spike_m=100`, origin at fragment centre. |
| `provenance.json` | Machine-readable provenance used by the app and `summary.json`. |
| `verification.json` | Match report against MB-System and NOAA XYZ, including 20 sample points. |
| `SHA256SUMS` | SHA-256 checksums of the files above. |

## Reproduction steps

Run from the repository root:

```bash
curl -L -o real-data/noaa-b00156/88209-0320.sbo.mb15 \
  https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00156/multibeam/data/version1/MB/88209-0320.sbo.mb15
curl -L -o real-data/noaa-b00156/88209-0320.xyz \
  https://data.ngdc.noaa.gov/platforms/ocean/ships/surveyor/B00156/multibeam/data/version1/MB/88209-0320.xyz
curl -L -o real-data/noaa-b00156/metadata.xml \
  https://www.ncei.noaa.gov/metadata/geoportal/rest/metadata/item/gov.noaa.ngdc.mgg.multibeam:B00156_Multibeam/xml
(cd real-data/noaa-b00156 && sha256sum -c SHA256SUMS)
docker run --rm -v "$PWD:/data" -w /data mbari/mbsystem \
  mblist -I real-data/noaa-b00156/88209-0320.sbo.mb15 -F15 -MA \
         -OMN#XYzDH -X real-data/noaa-b00156/88209-0320.mblist.tsv
python tools/convert_mblist.py \
  real-data/noaa-b00156/88209-0320.mblist.tsv \
  real-data/noaa-b00156/88209-0320_beams.csv \
  --line-id B00156-88209-0320
python tools/prepare_real_fragment.py --dir real-data/noaa-b00156 \
  --beams 88209-0320_beams.csv --source-label "NOAA NCEI Multibeam Collection B00156" \
  --cell-m 100 --spike-m 100
python tools/verify_real_fragment.py --dir real-data/noaa-b00156 \
  --mblist 88209-0320.mblist.tsv --beams 88209-0320_beams.csv \
  --xyz 88209-0320.xyz --source-file 88209-0320.sbo.mb15
```

## Verification result

- All **2,820** normalized rows match MB-System `mblist`.
- All **2,820** NOAA XYZ rows match the same `mblist` rows within rounding.
- **20 matched sample points** are stored in `verification.json`.

The fragment imports as 195 pings / 2,820 beams with 3 `SUSPECT_DEPTH` flags at
the display threshold `spike_m=100 m`, 1 `UNTESTED` beam and 1,186 filled
cells out of 4,356 in the derived 100 m display grid. These flags are review
hints for this demo, not a statement about NOAA data quality.
