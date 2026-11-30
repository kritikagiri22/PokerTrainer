#!/usr/bin/env python3
"""Splits calibration solves across machines: prints a GitHub Actions matrix.

    python3 scripts/calibration/plan_calibration.py --run .github/calibration-run.json

The run file names the calibration spots (scripts/calibration/<id>.json), how many flops each
gets (the first ones in flops/library.txt, which spread textures out) and how many machines to
use. Unlike the library, one spot's flops can go to several machines: each flop is its own file.
Work is estimated from each tree's memory (pt-solver --count) and dealt biggest first to the
machine with the least so far. Prints [{"shard": 1, "tasks": "spot:flop spot:flop", "estimate_h": 0.8}].
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
SOLVER = ROOT / "solver" / "target" / "release" / "pt-solver"
SECONDS_PER_GB = 60.0
DEEP_FACTOR = 1.85  # overbet trees solve slower per GB


def flop_order(n):
    out = []
    for line in open(ROOT / "flops" / "library.txt"):
        line = line.split("#", 1)[0].split()
        if line:
            out.append(line[0])
    return out[:n]


def seconds(path, flop):
    spot = json.loads(path.read_text())
    try:
        out = subprocess.run([str(SOLVER), "--spot", str(path), "--flop", flop, "--count"],
                             capture_output=True, text=True, check=True).stdout
        gb = json.loads(out.strip().splitlines()[-1])["memory_gb"]
    except (subprocess.CalledProcessError, ValueError, KeyError, IndexError):
        gb = 2.0
    deep = "150%" in json.dumps(spot.get("bets", {}))
    return max(5.0, gb * SECONDS_PER_GB * (DEEP_FACTOR if deep else 1.0))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", type=Path, required=True)
    args = ap.parse_args()
    run = json.loads(args.run.read_text())
    flops = flop_order(int(run.get("flops", 25)))
    work = []
    for sid in run["spots"]:
        path = ROOT / "scripts" / "calibration" / f"{sid}.json"
        if not path.exists():
            sys.exit(f"no calibration spot {path}")
        sec = seconds(path, flops[0])
        work += [(sec, f"{sid}:{f}") for f in flops]
    jobs = max(1, min(int(run.get("jobs", 20)), len(work)))
    shards = [[0.0, []] for _ in range(jobs)]
    for sec, task in sorted(work, reverse=True):
        shard = min(shards, key=lambda s: s[0])
        shard[0] += sec
        shard[1].append(task)
    out = [{"shard": i + 1, "tasks": " ".join(t), "estimate_h": round(sec / 3600, 2)}
           for i, (sec, t) in enumerate(s for s in shards if s[1])]
    for s in out:
        print(f"shard {s['shard']}: about {s['estimate_h']} h, {len(s['tasks'].split())} solves", file=sys.stderr)
    print(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    main()
