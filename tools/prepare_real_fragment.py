#!/usr/bin/env python3
"""Prepare display area/config for the real NOAA B00155 georeferenced fragment.

The official survey boundary is not distributed with this small MB-System
fragment, so the application uses an explicitly derived rectangular display
box around all imported beams. It is not an official survey boundary.

Run:
    python tools/prepare_real_fragment.py
"""

from __future__ import annotations

import argparse
import csv
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
R_EARTH = 6371008.8


def to_local(lon: float, lat: float, lon0: float, lat0: float) -> tuple[float, float]:
    p0 = math.radians(lat0)
    l0 = math.radians(lon0)
    p = math.radians(lat)
    dl = math.radians(lon) - l0
    cosc = max(-1.0, min(1.0, math.sin(p0) * math.sin(p) + math.cos(p0) * math.cos(p) * math.cos(dl)))
    c = math.acos(cosc)
    k = 1.0 if math.sin(c) == 0 else c / math.sin(c)
    return (
        R_EARTH * k * math.cos(p) * math.sin(dl),
        R_EARTH * k * (math.cos(p0) * math.sin(p) - math.sin(p0) * math.cos(p) * math.cos(dl)),
    )


def to_lonlat(east: float, north: float, lon0: float, lat0: float) -> tuple[float, float]:
    p0 = math.radians(lat0)
    l0 = math.radians(lon0)
    rho = math.hypot(east, north)
    if rho == 0:
        return lon0, lat0
    c = rho / R_EARTH
    lat = math.asin(math.cos(c) * math.sin(p0) + north * math.sin(c) * math.cos(p0) / rho)
    lon = l0 + math.atan2(
        east * math.sin(c),
        rho * math.cos(p0) * math.cos(c) - north * math.sin(p0) * math.sin(c),
    )
    return math.degrees(lon), math.degrees(lat)


def write_lf(path: Path, text: str) -> None:
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", default="real-data/noaa-b00155")
    parser.add_argument("--beams", default="88219-0730_beams.csv")
    parser.add_argument("--source-label", default="NOAA NCEI Multibeam Collection B00155")
    parser.add_argument("--margin-m", type=float, default=300.0)
    parser.add_argument("--cell-m", type=float, default=50.0)
    parser.add_argument("--spike-m", type=float, default=20.0)
    parser.add_argument("--max-gap-ms", type=int, default=2000)
    args = parser.parse_args()
    fragment = ROOT / args.dir
    beams_path = fragment / args.beams
    margin_m = args.margin_m
    cell_m = args.cell_m
    spike_m = args.spike_m
    max_gap_ms = args.max_gap_ms
    with beams_path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    lons = [float(row["lon"]) for row in rows]
    lats = [float(row["lat"]) for row in rows]
    origin_lon = round((min(lons) + max(lons)) / 2, 6)
    origin_lat = round((min(lats) + max(lats)) / 2, 6)
    local = [to_local(float(row["lon"]), float(row["lat"]), origin_lon, origin_lat) for row in rows]
    min_e = min(p[0] for p in local)
    max_e = max(p[0] for p in local)
    min_n = min(p[1] for p in local)
    max_n = max(p[1] for p in local)
    x0 = math.floor((min_e - margin_m) / cell_m) * cell_m
    x1 = math.ceil((max_e + margin_m) / cell_m) * cell_m
    y0 = math.floor((min_n - margin_m) / cell_m) * cell_m
    y1 = math.ceil((max_n + margin_m) / cell_m) * cell_m

    ring = []
    for east, north in [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]:
        lon, lat = to_lonlat(east, north, origin_lon, origin_lat)
        ring.append([round(lon, 10), round(lat, 10)])
    area = {
        "type": "Feature",
        "properties": {
            "name": f"Derived display box around {args.source_label} file {args.beams} (not an official survey boundary)",
            "synthetic": False,
            "derived_display_boundary": True,
            "source": args.source_label,
        },
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }
    config = {
        "max_gap_ms": max_gap_ms,
        "cell_m": cell_m,
        "spike_m": spike_m,
        "origin_lon": origin_lon,
        "origin_lat": origin_lat,
    }
    write_lf(fragment / "area.geojson", json.dumps(area, indent=2) + "\n")
    write_lf(fragment / "config.json", json.dumps(config, indent=2, sort_keys=True) + "\n")
    print(f"Area local box: [{x0}, {x1}] x [{y0}, {y1}] m, cell {cell_m} m")
    print(f"Origin: {origin_lon}, {origin_lat}; spike_m={spike_m}")


if __name__ == "__main__":
    main()
