#!/usr/bin/env python3
"""Generate the deterministic Synthetic demo datasets for River Survey Replay.

Run from the repository root:
    python tools/generate_demo.py

Outputs:
    demo/clean/{nav.csv,beams.csv,area.geojson,config.json}
    demo/faulty/{nav.csv,beams.csv,area.geojson,config.json}
    demo/truth.json

The geometry is fictional and explicitly marked Synthetic.  The generator
never reads truth.json itself; the detector in the application and the
independent reference checker work only from the four input files.
"""

from __future__ import annotations

import json
import math
import random
import shutil
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEMO = ROOT / "demo"

SEED = 42
EARTH_RADIUS_M = 6371008.8

ORIGIN_LON = 30.0
ORIGIN_LAT = 60.0
MAX_GAP_MS = 2000
CELL_M = 2.0
SPIKE_M = 1.5

BASE_TIME = datetime(2026, 5, 1, 6, 0, 0, tzinfo=timezone.utc)
TRIP_MS = 220_000
NAV_STEP_MS = 1_000
PING_STEP_MS = 200
BEAM_IDS = list(range(101))
ACROSS_VALUES = [-25.0 + 0.5 * beam_id for beam_id in BEAM_IDS]

AREA_LOCAL = [(-24.0, 0.0), (60.0, 0.0), (60.0, 300.0), (-24.0, 300.0)]


def utc_iso(offset_ms: int) -> str:
    moment = BASE_TIME + timedelta(milliseconds=offset_ms)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def local_to_lonlat(east: float, north: float, lon0: float = ORIGIN_LON, lat0: float = ORIGIN_LAT) -> tuple[float, float]:
    """Inverse spherical azimuthal equidistant projection (local m -> WGS84)."""
    p0 = math.radians(lat0)
    l0 = math.radians(lon0)
    rho = math.hypot(east, north)
    if rho == 0.0:
        return lon0, lat0
    c = rho / EARTH_RADIUS_M
    lat = math.asin(
        math.cos(c) * math.sin(p0) + north * math.sin(c) * math.cos(p0) / rho
    )
    lon = l0 + math.atan2(
        east * math.sin(c),
        rho * math.cos(p0) * math.cos(c) - north * math.sin(p0) * math.sin(c),
    )
    return math.degrees(lon), math.degrees(lat)


@dataclass
class NavRow:
    t_ms: int
    lon: float
    lat: float
    heading_deg: float
    fix_valid: int
    source_line: int = 0


@dataclass
class BeamRow:
    t_ms: int
    line_id: int
    ping_id: int
    beam_id: int
    across_m: float
    along_m: float
    depth_m: float
    source_line: int = 0


def nav_pose(second: int) -> tuple[float, float, float]:
    """Nominal vessel pose in local metres at an integer second."""
    if second <= 100:
        return 0.0, 3.0 * second, 0.0
    if second < 120:
        frac = (second - 100) / 20.0
        return 36.0 * frac, 300.0, 90.0
    return 36.0, 300.0 - 3.0 * (second - 120), 180.0


def make_nav() -> list[NavRow]:
    rows: list[NavRow] = []
    for second in range(0, 221):
        east, north, heading = nav_pose(second)
        lon, lat = local_to_lonlat(east, north)
        rows.append(
            NavRow(
                t_ms=second * 1000,
                lon=round(lon, 10),
                lat=round(lat, 10),
                heading_deg=heading,
                fix_valid=1,
            )
        )
    return rows


def make_beams() -> list[BeamRow]:
    rng = random.Random(SEED)
    rows: list[BeamRow] = []
    pings: list[tuple[int, int, int, float, float, float]] = []
    for k in range(500):
        t_ms = k * PING_STEP_MS
        pings.append((t_ms, 1, k + 1, 0.0, 3.0 * (t_ms / 1000.0), 0.0))
    for k in range(500):
        t_ms = 120_000 + k * PING_STEP_MS
        pings.append(
            (t_ms, 2, k + 1, 36.0, 300.0 - 3.0 * ((t_ms - 120_000) / 1000.0), 180.0)
        )

    for t_ms, line_id, ping_id, ship_e, ship_n, heading_deg in pings:
        h = math.radians(heading_deg)
        for beam_id, across in zip(BEAM_IDS, ACROSS_VALUES):
            east = ship_e + across * math.cos(h)
            north = ship_n - across * math.sin(h)
            truth_depth = 12.0 + 0.02 * east + 0.4 * math.sin(north / 30.0)
            depth = truth_depth + rng.uniform(-0.03, 0.03)
            rows.append(
                BeamRow(
                    t_ms=t_ms,
                    line_id=line_id,
                    ping_id=ping_id,
                    beam_id=beam_id,
                    across_m=across,
                    along_m=0.0,
                    depth_m=round(depth, 3),
                )
            )
    return rows


def area_geojson() -> dict:
    ring = [list(local_to_lonlat(e, n)) for e, n in AREA_LOCAL]
    ring.append(ring[0])
    return {
        "type": "Feature",
        "properties": {
            "name": "Synthetic survey area (fictional)",
            "synthetic": True,
        },
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[round(lon, 10), round(lat, 10)] for lon, lat in ring]],
        },
    }


def config() -> dict:
    return {
        "max_gap_ms": MAX_GAP_MS,
        "cell_m": CELL_M,
        "spike_m": SPIKE_M,
        "origin_lon": ORIGIN_LON,
        "origin_lat": ORIGIN_LAT,
    }


def write_dataset(
    target: Path,
    nav_rows: list[NavRow],
    beam_rows: list[BeamRow],
) -> None:
    target.mkdir(parents=True, exist_ok=True)

    with (target / "nav.csv").open("w", encoding="utf-8", newline="\n") as handle:
        handle.write("t,lon,lat,heading_deg,fix_valid\n")
        for row in nav_rows:
            handle.write(
                f"{utc_iso(row.t_ms)},{row.lon:.10f},{row.lat:.10f},"
                f"{row.heading_deg:.1f},{row.fix_valid}\n"
            )

    with (target / "beams.csv").open("w", encoding="utf-8", newline="\n") as handle:
        handle.write("t,line_id,ping_id,beam_id,across_m,along_m,depth_m\n")
        for row in beam_rows:
            handle.write(
                f"{utc_iso(row.t_ms)},{row.line_id},{row.ping_id},{row.beam_id},"
                f"{row.across_m:.1f},{row.along_m:.1f},{row.depth_m:.3f}\n"
            )

    write_lf(target / "area.geojson", json.dumps(area_geojson(), indent=2) + "\n")
    write_lf(target / "config.json", json.dumps(config(), indent=2, sort_keys=True) + "\n")


def write_lf(path: Path, text: str) -> None:
    """Write UTF-8 with LF regardless of the host operating system."""
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def line_for_beam(rows: list[BeamRow], line_id: int, ping_id: int, beam_id: int) -> int:
    for index, row in enumerate(rows):
        if (row.line_id, row.ping_id, row.beam_id) == (line_id, ping_id, beam_id):
            return index + 2  # header occupies line 1
    raise LookupError("beam not found")


def line_for_nav(rows: list[NavRow], t_ms: int) -> int:
    for index, row in enumerate(rows):
        if row.t_ms == t_ms:
            return index + 2
    raise LookupError("nav row not found")


def main() -> None:
    clean_nav = make_nav()
    clean_beams = make_beams()

    faulty_nav = [row for row in clean_nav if not (40_000 <= row.t_ms <= 47_000)]
    faulty_beams: list[BeamRow] = []
    for row in clean_beams:
        second_ms = row.t_ms
        if row.line_id == 2 and row.ping_id == 151 and row.beam_id == 50:
            # Ping 151 is at 150.0 s on the second line.
            row = BeamRow(
                t_ms=row.t_ms,
                line_id=row.line_id,
                ping_id=row.ping_id,
                beam_id=row.beam_id,
                across_m=row.across_m,
                along_m=row.along_m,
                depth_m=round(row.depth_m + 6.0, 3),
            )
        if (
            row.line_id == 2
            and 170_000 <= second_ms < 180_000
            and row.across_m <= -15.0
        ):
            continue
        faulty_beams.append(row)

    if DEMO.exists():
        shutil.rmtree(DEMO)
    write_dataset(DEMO / "clean", clean_nav, clean_beams)
    write_dataset(DEMO / "faulty", faulty_nav, faulty_beams)

    spike_line_clean = line_for_beam(clean_beams, 2, 151, 50)
    spike_line_faulty = line_for_beam(faulty_beams, 2, 151, 50)
    gap_start_line = line_for_nav(faulty_nav, 39_000)
    gap_end_line = line_for_nav(faulty_nav, 48_000)

    truth = {
        "synthetic": True,
        "seed": SEED,
        "description": "Synthetic fictional survey; heights are test geometry, not acoustic simulation.",
        "parameters": {
            "max_gap_ms": MAX_GAP_MS,
            "cell_m": CELL_M,
            "spike_m": SPIKE_M,
            "origin_lon": ORIGIN_LON,
            "origin_lat": ORIGIN_LAT,
        },
        "time_base_utc": utc_iso(0),
        "datasets": {
            "clean": {
                "expected": {
                    "pings": 1000,
                    "beams": 101000,
                    "nav_rows": 221,
                    "valid_positions": 221,
                    "no_nav_pings": 0,
                    "no_nav_beams": 0,
                    "suspect_beams": 0,
                    "empty_cells_raw": 0,
                    "filled_cells_raw": 6300,
                    "empty_cells_reviewed": 0,
                    "filled_cells_reviewed": 6300,
                    "total_cells": 6300,
                },
                "events": [],
            },
            "faulty": {
                "expected": {
                    "pings": 1000,
                    "beams": 99950,
                    "nav_rows": 213,
                    "valid_positions": 213,
                    "no_nav_pings": 44,
                    "no_nav_beams": 4444,
                    "suspect_beams": 1,
                    "empty_cells_raw": 277,
                    "filled_cells_raw": 6023,
                    "empty_cells_reviewed": 277,
                    "filled_cells_reviewed": 6023,
                    "total_cells": 6300,
                },
                "events": [
                    {
                        "type": "NAVIGATION_GAP",
                        "start_utc": utc_iso(39_000),
                        "end_utc": utc_iso(48_000),
                        "duration_ms": 9000,
                        "affected_pings": 44,
                        "start_file": "nav.csv",
                        "start_line": gap_start_line,
                        "end_file": "nav.csv",
                        "end_line": gap_end_line,
                    },
                    {
                        "type": "SUSPECT_DEPTH",
                        "start_utc": utc_iso(150_000),
                        "end_utc": utc_iso(150_000),
                        "line_id": 2,
                        "ping_id": 151,
                        "beam_id": 50,
                        "file": "beams.csv",
                        "line": spike_line_faulty,
                        "deviation_m": 6.0,
                    },
                ],
            },
        },
    }
    write_lf(DEMO / "truth.json", json.dumps(truth, indent=2) + "\n")

    print(f"Wrote clean:  {len(clean_nav)} nav rows, {len(clean_beams)} beam rows")
    print(f"Wrote faulty: {len(faulty_nav)} nav rows, {len(faulty_beams)} beam rows")
    print(
        "Faulty expected lines: gap nav "
        f"{gap_start_line}/{gap_end_line}, spike beams.csv:{spike_line_faulty} "
        f"(clean beams.csv:{spike_line_clean})"
    )


if __name__ == "__main__":
    main()
