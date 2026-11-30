#!/usr/bin/env python3
"""Makes the library's preflop charts and spots at every stack depth.

    python3 scripts/make_depths.py                 # 40, 60, 80, 150, 200 and 260bb
    python3 scripts/make_depths.py --depths 40 200 --charts-only

For each depth it solves the no-rake chart with pt-preflop (web/data/preflop/<depth>bb.json, listed
in web/data/preflop/index.json for the Preflop and Ranges tabs), with the all-in allowed from the
3-bet on at 60bb and less (a short-stacked game 3-bet shoves), and writes its heads-up spots
(spots/<family>_<depth>bb.json, scripts/make_spots.py). 100bb keeps its chart and spots.

A chart only feeds the library once it passes the gate: its own blind and button pots, solved
postflop, must agree with the model the chart was made with (scripts/fit_realization.py --check,
run by .github/workflows/calibration.yml). Needs pt-preflop built (cd solver && cargo build --release).
"""

import argparse
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PREFLOP = os.path.join(ROOT, "web", "data", "preflop")
BIN = os.path.join(ROOT, "solver", "target", "release", "pt-preflop")
DEPTHS = [40, 60, 80, 150, 200, 260]


def solve_chart(depth):
    out = os.path.join(PREFLOP, f"{depth}bb.json")
    allin_from = 2 if depth <= 60 else 3
    subprocess.run([BIN, "--set", f"stack_bb={depth}", "--set", f"allin_from={allin_from}", "--out", out],
                   check=True, cwd=os.path.join(ROOT, "solver"))
    shove = "all-in from the 3-bet on" if allin_from == 2 else "all-in from the 4-bet on"
    entry = {
        "id": f"{depth}bb",
        "name": f"{depth}bb, no rake",
        "file": f"{depth}bb.json",
        "description": f"{depth}bb deep, no rake. 2.5bb opens (SB 3bb, raise or fold), 3-bets to 3x in position and 4x out "
                       f"of position, 4-bets to 2.2x and 2.5x, {shove}. The library's chart at {depth}bb.",
    }
    path = os.path.join(PREFLOP, "index.json")
    index = json.load(open(path))
    packs = [p for p in index["packs"] if p["id"] != entry["id"]]
    packs.append(entry)
    depth_of = lambda p: (float(p["id"].split("bb")[0]) if p["id"].split("bb")[0].isdigit() else 999, "rake" in p["id"])
    index["packs"] = sorted(packs, key=depth_of)
    with open(path, "w") as f:
        f.write('{\n  "packs": [\n' + ",\n".join(f"    {json.dumps(p)}" for p in index["packs"]) + "\n  ]\n}\n")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--depths", type=int, nargs="+", default=DEPTHS)
    ap.add_argument("--charts-only", action="store_true", help="solve the charts, write no spots")
    ap.add_argument("--spots-only", action="store_true", help="write the spots from the charts already there")
    ap.add_argument("--min-share", default="0.0005", help="passed to make_spots.py (default 0.0005, as at 100bb)")
    args = ap.parse_args()
    for d in args.depths:
        chart = os.path.join(PREFLOP, f"{d}bb.json")
        if not args.spots_only:
            print(f"solving the {d}bb chart", flush=True)
            solve_chart(d)
        if not args.charts_only:
            subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "make_spots.py"), "--chart", chart,
                            "--min-share", args.min_share], check=True)


if __name__ == "__main__":
    main()
