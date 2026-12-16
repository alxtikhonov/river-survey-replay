#!/usr/bin/env python3
"""Convert MB-System mblist beam output to the georeferenced beam CSV format.

The raw TSV is produced by MB-System's mblist from the NOAA NCEI B00155
SeaBeam file:

    mblist -I 88219-0730.sbo.mb15 -F15 -MA -OMN#XYzDH -X out.tsv

Columns of the raw output:
    unix_seconds  ping_number  beam_number  lon  lat  depth_m  across_m  heading_deg

This converter keeps the real source fields and writes:

    t,line_id,ping_id,beam_id,lon,lat,depth_m,across_m,heading_deg

Run:
    python tools/convert_mblist.py \
        real-data/noaa-b00155/88219-0730.mblist.tsv \
        real-data/noaa-b00155/88219-0730_beams.csv \
        --line-id B00155-88219-0730
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path


def unix_seconds_to_utc_ms(text: str) -> int:
    value = Decimal(text) * Decimal(1000)
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def utc_iso(ms: int) -> str:
    dt = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--line-id", default="B00155-88219-0730")
    args = parser.parse_args()

    rows = []
    with args.source.open("r", encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            fields = line.rstrip("\n").split("\t")
            if len(fields) != 8:
                raise ValueError(f"{args.source}:{line_no}: expected 8 tab-separated fields")
            unix_text, ping_text, beam_text, lon, lat, depth, across, heading = (
                value.strip() for value in fields
            )
            rows.append(
                (
                    unix_seconds_to_utc_ms(unix_text),
                    int(ping_text),
                    int(beam_text),
                    Decimal(lon),
                    Decimal(lat),
                    Decimal(depth),
                    Decimal(across),
                    Decimal(heading),
                )
            )

    rows.sort(key=lambda row: (row[0], row[1], row[2]))
    args.target.parent.mkdir(parents=True, exist_ok=True)
    with args.target.open("w", encoding="utf-8", newline="\n") as out:
        out.write("t,line_id,ping_id,beam_id,lon,lat,depth_m,across_m,heading_deg\n")
        for ms, ping, beam, lon, lat, depth, across, heading in rows:
            out.write(
                f"{utc_iso(ms)},{args.line_id},{ping},{beam},"
                f"{lon:.10f},{lat:.10f},{depth:.3f},{across:.3f},{heading:.3f}\n"
            )
    print(f"Wrote {len(rows)} georeferenced beams to {args.target}")


if __name__ == "__main__":
    main()
