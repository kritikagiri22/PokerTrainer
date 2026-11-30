#!/usr/bin/env python3
"""Splits a library run across several machines: prints a GitHub Actions matrix.

    python3 scripts/plan_shards.py --run .github/library-run.json --library data

The run file says what to solve:

    {
      "spots": ["co_vs_btn_4bp", "btn_vs_sb_srp"],   # or "all" for every spot in spots/
      "max_flops": 25,      # bring each spot up to this many flops (optional: no cap)
      "jobs": 8,            # at most this many machines
      "hours": 5            # each machine stops starting solves after this long
    }

Each spot's remaining work is estimated from its tree's memory (pt-solver --count, so the solver
must be built) times the flops it still needs, and the spots are dealt to the machines biggest
first, each to the machine with the least work so far. A spot is never split, so two machines
never write the same files. Prints [{"shard": 1, "spots": "a b c", "hours": 4.5, "estimate_h": 1.2}, ...],
or [] when there's nothing to do.

With "depth_mix" ({"40": 0.07, "100": 0.4, ...}) the run is a time budget instead, the nightly
build: every spot, each machine on one depth, machines per depth by how often it's played.
"""

import argparse
import datetime
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import build_library as bl  # noqa: E402


def plan(run, order):
    ids = None if run.get("spots", "all") == "all" else run["spots"]
    if ids is not None and not ids:
        return []  # an empty list means nothing to do, not every spot
    spots = bl.load_spots(ids)
    cap = run.get("max_flops")
    work = []
    for spot in spots:
        have = len(bl.current_flops(spot))
        need = (min(cap, len(order)) if cap else len(order)) - have
        if need <= 0:
            continue
        work.append((bl.estimate_seconds(spot, order[0][0]) * need, spot["id"]))
    jobs = max(1, min(int(run.get("jobs", 8)), len(work)))
    shards = [[0.0, []] for _ in range(jobs)]
    for seconds, sid in sorted(work, reverse=True):
        shard = min(shards, key=lambda s: s[0])
        shard[0] += seconds
        shard[1].append(sid)
    hours = float(run.get("hours", 5))
    return [{"shard": i + 1, "spots": " ".join(ids), "hours": hours, "estimate_h": round(sec / 3600, 2)}
            for i, (sec, ids) in enumerate(s for s in shards if s[1])]


def plan_by_depth(run):
    """A time-budgeted run over every spot (the nightly build): each machine takes the spots of one
    depth, and each depth gets machines in proportion to how often it's played (`depth_mix`), at
    least one if it has spots. Inside a machine, build_library.py spends its hours where they're
    worth the most. Spots are dealt to a depth's machines by value (share x pot), so the big spots
    spread out."""
    spots = bl.load_spots(None if run.get("spots", "all") == "all" else run["spots"])
    by_depth = {}
    for spot in spots:
        by_depth.setdefault(float(spot.get("depth_bb", 100)), []).append(spot)
    mix = {float(k): v for k, v in run["depth_mix"].items()}
    jobs = int(run.get("jobs", 8))
    weight = {d: mix.get(d, 0.0) for d in by_depth}
    total = sum(weight.values()) or 1.0
    machines = {d: max(1, round(jobs * w / total)) for d, w in weight.items()}
    hours = float(run.get("hours", 5))
    out = []
    for d in sorted(by_depth):
        shards = [[0.0, []] for _ in range(min(machines[d], len(by_depth[d])))]
        for spot in sorted(by_depth[d], key=lambda s: -s.get("share", 0) * s.get("pot_bb", 1)):
            shard = min(shards, key=lambda x: x[0])
            shard[0] += spot.get("share", 0) * spot.get("pot_bb", 1)
            shard[1].append(spot["id"])
        for _, ids in shards:
            out.append({"shard": len(out) + 1, "spots": " ".join(ids), "hours": hours, "estimate_h": hours, "depth": d})
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", type=Path, required=True, help="the run file")
    ap.add_argument("--library", type=Path, help="the library folder the run adds to")
    ap.add_argument("--spots-dir", type=Path)
    args = ap.parse_args()
    if args.library:
        bl.LIBRARY = args.library.resolve()
    if args.spots_dir:
        bl.SPOTS_DIR = args.spots_dir.resolve()
    run = json.loads(args.run.read_text())
    # "paused_until": "2026-12-03" skips a run file until that day (UTC), e.g. the nightly build
    # while a long run elsewhere (Google Cloud, a laptop) is solving the same spots.
    paused = run.get("paused_until")
    if paused and datetime.datetime.now(datetime.timezone.utc).date().isoformat() < paused:
        print(f"paused until {paused}", file=sys.stderr)
        print("[]")
        return
    shards = plan_by_depth(run) if run.get("depth_mix") else plan(run, bl.read_order())
    for s in shards:
        print(f"shard {s['shard']}: about {s['estimate_h']} h, {s['spots']}", file=sys.stderr)
    print(json.dumps(shards, separators=(",", ":")))


if __name__ == "__main__":
    main()
