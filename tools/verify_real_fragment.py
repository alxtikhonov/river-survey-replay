#!/usr/bin/env python3
"""Verify the NOAA B00155 fragment against MB-System mblist and NOAA's XYZ.

This is an independent check of the real-data provenance:

* every normalized georeferenced beam row is compared with the raw MB-System
  mblist beam output (the independent tool result);
* every row is also compared with NOAA NCEI's own 88219-0730.xyz product;
* at least 10 matched sample points are written to verification.json.

Run:
    python tools/verify_real_fragment.py
"""

from __future__ import annotations

import argparse
import csv
import json
import math
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def unix_ms(text: str) -> int:
    return int((Decimal(text) * Decimal(1000)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def iso(ms: int) -> str:
    dt = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", default="real-data/noaa-b00155")
    parser.add_argument("--mblist", default="88219-0730.mblist.tsv")
    parser.add_argument("--beams", default="88219-0730_beams.csv")
    parser.add_argument("--xyz", default="88219-0730.xyz")
    parser.add_argument("--source-file", default="88219-0730.sbo.mb15")
    args = parser.parse_args()
    fragment = ROOT / args.dir
    mblist = fragment / args.mblist
    normalized_path = fragment / args.beams
    noaa_xyz = fragment / args.xyz
    raw = []
    with mblist.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                parts = [part.strip() for part in line.rstrip("\n").split("\t")]
                if len(parts) != 8:
                    raise SystemExit(f"Unexpected mblist row: {line!r}")
                raw.append(
                    {
                        "time_ms": unix_ms(parts[0]),
                        "ping": int(parts[1]),
                        "beam": int(parts[2]),
                        "lon": float(parts[3]),
                        "lat": float(parts[4]),
                        "depth": float(parts[5]),
                        "across": float(parts[6]),
                        "heading": float(parts[7]),
                    }
                )

    normalized = []
    with normalized_path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            normalized.append(row)

    if len(raw) != len(normalized):
        raise SystemExit(f"Row count mismatch: mblist={len(raw)} normalized={len(normalized)}")

    by_key = {}
    for row in normalized:
        key = (int(row["ping_id"]), int(row["beam_id"]))
        by_key[key] = row

    exact_matches = 0
    for item in raw:
        row = by_key.get((item["ping"], item["beam"]))
        if row is None:
            raise SystemExit(f"Missing normalized row for ping {item['ping']} beam {item['beam']}")
        ok = (
            abs((datetime.fromisoformat(row["t"].replace("Z", "+00:00")).timestamp() * 1000) - item["time_ms"]) < 0.5
            and abs(float(row["lon"]) - item["lon"]) < 1e-9
            and abs(float(row["lat"]) - item["lat"]) < 1e-9
            and abs(float(row["depth_m"]) - item["depth"]) < 1e-3
            and abs(float(row["across_m"]) - item["across"]) < 1e-3
            and abs(float(row["heading_deg"]) - item["heading"]) < 1e-3
        )
        if not ok:
            raise SystemExit(f"Normalized row differs from mblist: {item}")
        exact_matches += 1

    xyz = []
    with noaa_xyz.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                parts = line.split()
                xyz.append((float(parts[0]), float(parts[1]), float(parts[2])))
    if len(xyz) != len(raw):
        raise SystemExit(f"NOAA XYZ row count mismatch: {len(xyz)} vs {len(raw)}")
    xyz_matches = 0
    for item, (lon, lat, depth) in zip(raw, xyz):
        if (
            abs(lon - item["lon"]) <= 1e-6
            and abs(lat - item["lat"]) <= 1e-6
            and abs(depth - item["depth"]) <= 1e-3
        ):
            xyz_matches += 1
        else:
            raise SystemExit(
                f"NOAA XYZ mismatch for ping {item['ping']} beam {item['beam']}: "
                f"{lon},{lat},{depth} vs {item['lon']},{item['lat']},{item['depth']}"
            )

    sample_indexes = sorted({round(i * (len(raw) - 1) / 19) for i in range(20)})
    samples = []
    for index in sample_indexes:
        item = raw[index]
        row = by_key[(item["ping"], item["beam"])]
        lon, lat, depth = xyz[index]
        samples.append(
            {
                "ping_id": item["ping"],
                "beam_id": item["beam"],
                "t_utc": iso(item["time_ms"]),
                "mblist_lon": round(item["lon"], 10),
                "imported_lon": float(row["lon"]),
                "noaa_xyz_lon": lon,
                "mblist_lat": round(item["lat"], 10),
                "imported_lat": float(row["lat"]),
                "noaa_xyz_lat": lat,
                "depth_m": item["depth"],
                "noaa_xyz_depth_m": depth,
            }
        )

    report = {
        "synthetic": False,
        "tool": "MB-System 5.8.2beta06 mblist",
        "source_file": args.source_file,
        "mblist_rows": len(raw),
        "normalized_rows": len(normalized),
        "noaa_xyz_rows": len(xyz),
        "pings": len({item["ping"] for item in raw}),
        "all_normalized_rows_match_mblist": exact_matches == len(raw),
        "all_noaa_xyz_rows_match_mblist": xyz_matches == len(raw),
        "matched_sample_count": len(samples),
        "sample_matches": samples,
    }
    out = fragment / "verification.json"
    with out.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(report, indent=2) + "\n")
    print(f"mblist rows: {len(raw)}, normalized: {len(normalized)}, NOAA XYZ: {len(xyz)}")
    print(f"all normalized rows match mblist: {exact_matches == len(raw)}")
    print(f"all NOAA XYZ rows match mblist: {xyz_matches == len(raw)}")
    print(f"sample matches: {len(samples)}; report: {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
