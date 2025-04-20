#!/usr/bin/env python3
"""Independent reference checker for the synthetic demo datasets.

This implementation is intentionally separate from the browser engine.  It
reads only nav.csv, beams.csv, area.geojson and config.json, rebuilds the
expected counts and events, and compares them with demo/truth.json.

Run from the repository root:
    python tools/reference_check.py
"""

from __future__ import annotations

import bisect
import csv
import json
import math
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEMO = ROOT / "demo"
R_EARTH = 6371008.8


def parse_utc(text: str) -> int:
    return int(round(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000))


def fmt_utc(ms: int) -> str:
    from datetime import timezone

    dt = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def to_local(lon: float, lat: float, lon0: float, lat0: float) -> tuple[float, float]:
    p0 = math.radians(lat0)
    l0 = math.radians(lon0)
    p = math.radians(lat)
    dl = math.radians(lon) - l0
    cosc = max(-1.0, min(1.0, math.sin(p0) * math.sin(p) + math.cos(p0) * math.cos(p) * math.cos(dl)))
    c = math.acos(cosc)
    k = 1.0 if math.sin(c) == 0 else c / math.sin(c)
    east = R_EARTH * k * math.cos(p) * math.sin(dl)
    north = R_EARTH * k * (math.cos(p0) * math.sin(p) - math.sin(p0) * math.cos(p) * math.cos(dl))
    return east, north


def median(values: list[float]) -> float:
    ordered = sorted(values)
    n = len(ordered)
    mid = n // 2
    return ordered[mid] if n % 2 else (ordered[mid - 1] + ordered[mid]) / 2


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def inside(ring: list[tuple[float, float]], x: float, y: float) -> bool:
    result = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            result = not result
        j = i
    return result


def shortest_heading(h1: float, h2: float, f: float) -> float:
    delta = ((h2 - h1 + 540.0) % 360.0) - 180.0
    return (h1 + delta * f) % 360.0


def process(folder: Path) -> tuple[dict, list[dict]]:
    config = json.loads((folder / "config.json").read_text(encoding="utf-8"))
    lon0 = config["origin_lon"]
    lat0 = config["origin_lat"]
    max_gap = config["max_gap_ms"]
    cell_m = config["cell_m"]
    spike_m = config["spike_m"]

    nav_rows = read_csv(folder / "nav.csv")
    valid = []
    for index, row in enumerate(nav_rows):
        t_ms = parse_utc(row["t"])
        if int(row["fix_valid"]) != 1:
            continue
        e, n = to_local(float(row["lon"]), float(row["lat"]), lon0, lat0)
        valid.append(
            {
                "t": t_ms,
                "e": e,
                "n": n,
                "h": float(row["heading_deg"]),
                "line": index + 2,
            }
        )
    valid.sort(key=lambda p: p["t"])
    nav_times = [p["t"] for p in valid]

    def nav_at(t: int):
        pos = bisect.bisect_right(nav_times, t)
        if pos == 0:
            return None
        left = valid[pos - 1]
        if left["t"] == t:
            return left
        if pos >= len(valid):
            return None
        right = valid[pos]
        if right["t"] - left["t"] > max_gap:
            return None
        f = (t - left["t"]) / (right["t"] - left["t"])
        return {
            "e": left["e"] + (right["e"] - left["e"]) * f,
            "n": left["n"] + (right["n"] - left["n"]) * f,
            "h": shortest_heading(left["h"], right["h"], f),
        }

    area = json.loads((folder / "area.geojson").read_text(encoding="utf-8"))
    geometry = area["geometry"] if area.get("type") == "Feature" else area
    ring = [to_local(lon, lat, lon0, lat0) for lon, lat in geometry["coordinates"][0]]
    min_e = math.floor(min(p[0] for p in ring) * 1000) / 1000
    max_e = math.ceil(max(p[0] for p in ring) * 1000) / 1000
    min_n = math.floor(min(p[1] for p in ring) * 1000) / 1000
    max_n = math.ceil(max(p[1] for p in ring) * 1000) / 1000
    cols = math.ceil((max_e - min_e) / cell_m - 1e-9)
    rows = math.ceil((max_n - min_n) / cell_m - 1e-9)
    # Use the same rounded SW corner convention as the generator geometry.
    min_e = round(min(p[0] for p in ring) * 1000) / 1000
    min_n = round(min(p[1] for p in ring) * 1000) / 1000
    inside_cells = set()
    for row in range(rows):
        for col in range(cols):
            cx = min_e + (col + 0.5) * cell_m
            cy = min_n + (row + 0.5) * cell_m
            if inside(ring, cx, cy):
                inside_cells.add((row, col))

    beams_raw = read_csv(folder / "beams.csv")
    pings: dict[tuple[str, str], dict] = {}
    for index, row in enumerate(beams_raw):
        ping = pings.setdefault(
            (row["line_id"], row["ping_id"]),
            {"t": parse_utc(row["t"]), "beams": []},
        )
        ping["beams"].append(
            {
                "beam_id": int(row["beam_id"]),
                "across": float(row["across_m"]),
                "along": float(row["along_m"]),
                "depth": float(row["depth_m"]),
                "line": index + 2,
                "line_id": row["line_id"],
                "ping_id": row["ping_id"],
            }
        )
    ping_list = sorted(pings.values(), key=lambda p: p["t"])
    for ping in ping_list:
        ping["beams"].sort(key=lambda b: b["beam_id"])

    raw_cells: dict[tuple[int, int], list[float]] = {}
    rev_cells: dict[tuple[int, int], list[float]] = {}
    suspect = 0
    no_nav_pings = 0
    no_nav_beams = 0
    events: list[dict] = []
    for ping in ping_list:
        beams = ping["beams"]
        by_id = {b["beam_id"]: b for b in beams}
        nav = nav_at(ping["t"])
        if nav is None:
            no_nav_pings += 1
            no_nav_beams += len(beams)
        for beam in beams:
            neighbors = [
                by_id[beam["beam_id"] + d]["depth"]
                for d in (-2, -1, 1, 2)
                if beam["beam_id"] + d in by_id
            ]
            is_suspect = False
            if len(neighbors) >= 2:
                med = median(neighbors)
                if abs(beam["depth"] - med) > spike_m:
                    is_suspect = True
            if is_suspect:
                suspect += 1
                events.append(
                    {
                        "type": "SUSPECT_DEPTH",
                        "start_utc": fmt_utc(ping["t"]),
                        "end_utc": fmt_utc(ping["t"]),
                        "line_id": int(beam["line_id"]),
                        "ping_id": int(beam["ping_id"]),
                        "beam_id": beam["beam_id"],
                        "file": "beams.csv",
                        "line": beam["line"],
                        "details": {
                            "depth_m": beam["depth"],
                            "local_median_m": med,
                        },
                    }
                )
            if nav is None:
                continue
            h = math.radians(nav["h"])
            east = nav["e"] + beam["across"] * math.cos(h) + beam["along"] * math.sin(h)
            north = nav["n"] - beam["across"] * math.sin(h) + beam["along"] * math.cos(h)
            col = math.floor((round(east * 1000) - round(min_e * 1000)) / (cell_m * 1000))
            row = math.floor((round(north * 1000) - round(min_n * 1000)) / (cell_m * 1000))
            cell = (row, col)
            if cell not in inside_cells:
                continue
            raw_cells.setdefault(cell, []).append(beam["depth"])
            if not is_suspect:
                rev_cells.setdefault(cell, []).append(beam["depth"])

    for index in range(len(valid) - 1):
        left, right = valid[index], valid[index + 1]
        gap = right["t"] - left["t"]
        if gap > max_gap:
            affected = sum(1 for p in ping_list if left["t"] < p["t"] < right["t"])
            events.append(
                {
                    "type": "NAVIGATION_GAP",
                    "start_utc": fmt_utc(left["t"]),
                    "end_utc": fmt_utc(right["t"]),
                    "duration_ms": gap,
                    "affected_pings": affected,
                    "start_file": "nav.csv",
                    "start_line": left["line"],
                    "end_file": "nav.csv",
                    "end_line": right["line"],
                }
            )
    events.sort(key=lambda e: (e["start_utc"], 0 if e["type"] == "NAVIGATION_GAP" else 1))
    result = {
        "pings": len(ping_list),
        "beams": len(beams_raw),
        "nav_rows": len(nav_rows),
        "valid_positions": len(valid),
        "no_nav_pings": no_nav_pings,
        "no_nav_beams": no_nav_beams,
        "suspect_beams": suspect,
        "empty_cells_raw": len(inside_cells) - len(raw_cells),
        "filled_cells_raw": len(raw_cells),
        "empty_cells_reviewed": len(inside_cells) - len(rev_cells),
        "filled_cells_reviewed": len(rev_cells),
        "total_cells": len(inside_cells),
    }
    return result, events


def main() -> int:
    truth = json.loads((DEMO / "truth.json").read_text(encoding="utf-8"))
    failed = False
    for dataset in ("clean", "faulty"):
        result, events = process(DEMO / dataset)
        expected = truth["datasets"][dataset]["expected"]
        print(f"[{dataset}]")
        for key, value in expected.items():
            got = result.get(key)
            ok = got == value
            if not ok:
                failed = True
            print(f"  {key:24s} expected={value!s:8s} got={got!s:8s} {'OK' if ok else 'FAIL'}")
        expected_events = truth["datasets"][dataset]["events"]
        ok_events = len(events) == len(expected_events)
        if ok_events:
            for got, want in zip(events, expected_events):
                for key, value in want.items():
                    if key == "deviation_m":
                        if abs(got["details"]["depth_m"] - got["details"]["local_median_m"] - value) > 0.05:
                            ok_events = False
                    elif got.get(key) != value:
                        ok_events = False
        if not ok_events:
            failed = True
            print("  events mismatch")
            print("   got:", json.dumps(events, indent=2))
            print("   want:", json.dumps(expected_events, indent=2))
        else:
            print(f"  events ({len(events)}) OK")
    print("RESULT:", "FAIL" if failed else "PASS")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
