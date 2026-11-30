#!/usr/bin/env python3
"""Builds the solution library: batch-solves spots x flops into web/data/library/.

    python3 scripts/build_library.py                     # solve what's worth the most next, until stopped
    python3 scripts/build_library.py --hours 8           # stop starting new solves after 8 hours
    python3 scripts/build_library.py --solves 200        # the next 200 solves, then stop
    python3 scripts/build_library.py --flops 50          # only the first 50 flops of flops/library.txt
    python3 scripts/build_library.py --spots btn_vs_bb_srp sb_vs_bb_srp
    python3 scripts/build_library.py --spots co_vs_btn_4bp --max-flops 25 --no-index
    python3 scripts/build_library.py --library ../data --masters /tmp/masters   # another library folder
    python3 scripts/build_library.py --status            # what's solved, per spot
    python3 scripts/build_library.py --index-only        # rewrite the index and the reports
    python3 scripts/build_library.py --repack            # pack the kept solves again (format change)

Spots are spots/*.json (scripts/make_spots.py writes them from the preflop chart, with how often
each comes up). Flops come in the order of flops/library.txt (scripts/flops.py), where each flop
is the one that brings the rest closest to a solved flop, so every spot always has a good spread
of textures solved, however far the library has got.

What to solve next: every spot first gets --min-flops flops (25), one flop each in turn (most
common spots first). After that, the next solve is the one worth the most per second: the spot's
share of the flops you see, times its pot (a mistake costs a share of the pot, and a 4-bet pot is
7 to 8 times a single-raised pot), times what its next flop adds, divided by how long that spot
takes to solve. What a flop adds is how much it improves the spot's spread of textures (the gain
column of flops/library.txt) plus the chance that a hand's flop is exactly this one. So the spots
you play most get the most flops, and an overnight run on a few cores leaves a library that's
good where it counts. Stop it at any time: what's solved stays, and the next run picks up where
it left off. --max-flops caps how many flops any spot gets in a run, e.g. to bring new spots up
to the floor and no further.

Several machines can build one library at once, each with its own --spots and --no-index, and
one --index-only run afterwards (.github/workflows/library.yml does this on GitHub's runners).

Each solve is written by pt-solver as JSON to solver/cache/library/ (kept for re-packing; not in
git) and packed into web/data/library/<spot>/<flop>.bin (scripts/libformat.py), which the web app
reads. web/data/library/index.json lists the spots and their solved flops, and
web/data/library/<spot>/reports.json has the strategy summaries the Reports tab compares.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import flops as flopmod  # noqa: E402
import libformat  # noqa: E402

SPOTS_DIR = ROOT / "spots"
LIBRARY = ROOT / "web" / "data" / "library"
MASTERS = ROOT / "solver" / "cache" / "library"
ALL_FLOPS = 22100
SOLVER = ROOT / "solver" / "target" / "release" / "pt-solver"
ORDER = ROOT / "flops" / "library.txt"

# Seconds per GB of the tree (postflop-solver's compressed memory) to reach 0.5% of the pot on
# 4 cores, measured on the bundled spots; only used until a spot's first solve is timed.
SECONDS_PER_GB = 55.0


def read_order(path=ORDER):
    out = []
    for line in open(path):
        line = line.split("#", 1)[0].split()
        if line:
            out.append((line[0], int(line[1]), float(line[2])))
    return out


def load_spots(ids=None):
    spots = []
    for f in sorted(SPOTS_DIR.glob("*.json")):
        spot = json.loads(f.read_text())
        spot["_path"] = f
        spots.append(spot)
    if ids:
        missing = set(ids) - {s["id"] for s in spots}
        if missing:
            sys.exit(f"unknown spot(s): {', '.join(sorted(missing))}")
        spots = [s for s in spots if s["id"] in ids]
    return sorted(spots, key=lambda s: -s.get("share", 0))


def packed_path(spot_id, flop):
    return LIBRARY / spot_id / f"{flop}.bin"


def master_path(spot_id, flop):
    return MASTERS / spot_id / f"{flop}.json"


def solved_flops(spot_id):
    d = LIBRARY / spot_id
    return {p.stem for p in d.glob("*.bin")} if d.is_dir() else set()


# Report decisions: every flop decision up to two actions deep.
def report_of(sol):
    out = {}
    for node in sol["nodes"]:
        if len(node["path"]) > 2:
            continue
        k = len(node["actions"])
        freq = [0.0] * k
        total = 0.0
        for row in node["hands"]:
            if not row:
                continue
            total += row[0]
            for a in range(k):
                freq[a] += row[1 + a] * row[0]
        out[" / ".join(node["path"])] = {
            "player": node["player"],
            "actions": node["actions"],
            "freq": [round(f / total, 4) if total else 0 for f in freq],
            "equity": node.get("equity"),
            "ev_bb": node.get("ev_bb"),
        }
    return out


PUBLIC = ("id", "name", "description", "oop", "ip", "aggressor", "pot_type", "family", "depth_bb", "spr",
          "bet_band", "line", "chart", "chart_hash", "share", "pot_bb", "stack_bb", "ranges", "bets", "rake")


def current_flops(spot):
    """The spot's solved flops whose files match it now (stale files are left out), from the
    stamps that reports.json keeps, or the files themselves."""
    sid = spot["id"]
    try:
        reports = json.loads((LIBRARY / sid / "reports.json").read_text())["flops"]
    except (OSError, ValueError, KeyError):
        reports = {}
    out = set()
    for flop in solved_flops(sid):
        r = reports.get(flop)
        if r and r.get("mtime") == round(packed_path(sid, flop).stat().st_mtime):
            stamp = r.get("stamp")
        else:
            stamp = libformat.read_header(packed_path(sid, flop).read_bytes()).get("stamp")
        if is_current(stamp, spot):
            out.add(flop)
    return out


# The compact index (counts instead of flop lists) needs an app that reads format 2; until every
# copy of the app does, the index keeps listing each spot's flops as format 1 did.
COMPACT_INDEX = False


def write_index(spots=None, quiet=False):
    """Rewrites index.json and every spot's reports.json from the packed files. Reports already
    in a spot's reports.json are kept unless their file changed since.

    Every spot says `count`, how many flops are solved, and lists them in `flops`. With
    COMPACT_INDEX (format 2) a spot whose solved flops are the first `count` of the solving order
    (the usual case) leaves the list out, and any other lists them by name only. `stamp` is what the spot's solves are made
    from now and `stale` how many of its files were made from something else (out of date until
    they're solved again)."""
    spots = spots or load_spots()
    order = read_order()
    rank = {f: i for i, (f, _, _) in enumerate(order)}
    entries = []
    for spot in spots:
        sid = spot["id"]
        files = sorted(solved_flops(sid), key=lambda f: rank.get(f, 1e9))
        path = LIBRARY / sid / "reports.json"
        try:
            old = json.loads(path.read_text())["flops"]
        except (OSError, ValueError, KeyError):
            old = {}
        reports, stale = {}, 0
        for flop in files:
            mtime = round(packed_path(sid, flop).stat().st_mtime)
            prev = old.get(flop)
            if prev and prev.get("mtime") == mtime:
                reports[flop] = prev
            else:
                sol = libformat.unpack(packed_path(sid, flop).read_bytes())
                reports[flop] = {"mtime": mtime, "exploitability_pct": sol["exploitability_pct"],
                                 "solve_seconds": sol.get("solve_seconds"), "nodes": report_of(sol)}
                if sol.get("stamp"):
                    reports[flop]["stamp"] = sol["stamp"]
            stale += not is_current(reports[flop].get("stamp"), spot)
        if files:
            path.write_text(json.dumps({"spot": sid, "flops": reports}, separators=(",", ":")) + "\n")
        entry = {k: spot[k] for k in PUBLIC if k in spot}
        entry.setdefault("rake", {"rate": 0, "cap_bb": 0})
        entry.setdefault("family", spot_family(sid))
        entry.setdefault("depth_bb", 100)
        entry["count"] = len(files)
        if COMPACT_INDEX:
            if files != [f for f, _, _ in order[:len(files)]]:
                entry["flops"] = files
        else:
            entry["flops"] = [{"flop": f} for f in files]
        entry["stamp"] = stamp_of(spot)
        if stale:
            entry["stale"] = stale
        entries.append(entry)
    LIBRARY.mkdir(parents=True, exist_ok=True)
    index = {
        "format": 2 if COMPACT_INDEX else 1,
        "about": "Written by scripts/build_library.py. flops lists every flop that differs up to suits, "
                 "in solving order, with how many of the 22,100 flops it stands for. Each spot has its first "
                 "`count` flops solved, or lists them in `flops`.",
        "spots": entries,
        "flops": [[f, c] for f, c, _ in order],
    }
    (LIBRARY / "index.json").write_text(json.dumps(index, separators=(",", ":")) + "\n")
    if not quiet:
        total = sum(e["count"] for e in entries)
        print(f"index.json: {len(entries)} spots, {total} solved flops", flush=True)


def spot_family(spot_id):
    """btn_vs_bb_srp for btn_vs_bb_srp_150bb: the seats and the pot, without the depth."""
    return re.sub(r"_\d+bb$", "", spot_id)


def estimate_seconds(spot, flop):
    """A first guess at a solve's time, from its tree's memory."""
    try:
        out = subprocess.run([str(SOLVER), "--spot", str(spot["_path"]), "--flop", flop, "--count"],
                             capture_output=True, text=True, check=True).stdout
        # Trees with overbets (the deep band) solve about 1.85 times slower per GB.
        deep = 1.85 if "150%" in json.dumps(spot.get("bets", {})) else 1.0
        return max(5.0, json.loads(out)["memory_gb"] * SECONDS_PER_GB * deep)
    except (subprocess.CalledProcessError, ValueError, KeyError):
        return 120.0


def spot_seconds(spot, order):
    """Average solve time of a spot so far, from its packed files, or the estimate."""
    times = []
    for flop in solved_flops(spot["id"]):
        try:
            t = libformat.read_header(packed_path(spot["id"], flop).read_bytes()).get("solve_seconds")
        except (OSError, ValueError):
            t = None
        if t:
            times.append(t)
    if times:
        return sum(times) / len(times)
    return estimate_seconds(spot, order[0][0])


def flop_value(spot, flop_row, seconds):
    """What solving this flop next is worth per second: share x pot x (texture gain + the chance
    of exactly this flop) / seconds."""
    _, count, gain = flop_row
    return spot.get("share", 0) * spot.get("pot_bb", 1) * (gain + count / ALL_FLOPS) / seconds


def solve(spot, flop, args):
    master = master_path(spot["id"], flop)
    if not master.exists() or args.force:
        cmd = [str(SOLVER), "--spot", str(spot["_path"]), "--flop", flop, "--out", str(master),
               "--iters", str(args.iters), "--accuracy", str(args.accuracy), "--turns"]
        if args.threads:
            cmd += ["--threads", str(args.threads)]
        if subprocess.run(cmd).returncode != 0:
            return False
    write_packed(spot["id"], flop, json.loads(master.read_text()), spot)
    return True


# Bump when a change to pt-solver changes what a flop solve comes out as, so every packed file
# made before it shows as out of date.
SOLVER_VERSION = 1
# What a solve depends on: the spot's pot, stacks, ranges, bets and rake.
STAMPED = ("pot_bb", "stack_bb", "ranges", "bets", "rake")


def stamp_of(spot):
    """What a spot's solves are made from: a hash of the fields that change a solve, the preflop
    chart's hash and the solver version. Packed files carry it; a file whose stamp differs from
    its spot's is out of date and gets solved again."""
    fields = json.dumps({k: spot.get(k) for k in STAMPED}, sort_keys=True, separators=(",", ":"))
    out = {"spot": hashlib.sha256(fields.encode()).hexdigest()[:12], "solver": SOLVER_VERSION}
    if spot.get("chart_hash"):
        out["chart"] = spot["chart_hash"]
    return out


def is_current(stamp, spot):
    """Whether a packed file's stamp matches its spot. Files from before stamps count as current."""
    return not stamp or stamp == stamp_of(spot)


def write_packed(spot_id, flop, sol, spot=None):
    out = packed_path(spot_id, flop)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_bytes(libformat.pack(sol, spot_id, stamp_of(spot) if spot else None))
    os.replace(tmp, out)


def repack(spots):
    """Packs every kept solve again, e.g. after a change to scripts/libformat.py."""
    n = 0
    for spot in spots:
        for master in sorted((MASTERS / spot["id"]).glob("*.json")):
            write_packed(spot["id"], master.stem, json.loads(master.read_text()), spot)
            n += 1
    print(f"repacked {n} solves", flush=True)


def status(spots, order):
    rank = {f: i for i, (f, _, _) in enumerate(order)}
    total = 0
    print(f"{'spot':18} {'share':>6} {'flops':>6}  first unsolved")
    for s in spots:
        have = solved_flops(s["id"])
        total += len(have)
        nxt = next((i for i, (f, _, _) in enumerate(order) if f not in have), None)
        print(f"{s['id']:18} {s.get('share', 0) * 100:5.1f}% {len(have):6}  {'' if nxt is None else f'#{nxt + 1} {order[nxt][0]}'}")
    print(f"{total} solves")


def main():
    global LIBRARY, SPOTS_DIR, MASTERS
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--spots", nargs="*", help="spot ids (default: every spot in spots/)")
    ap.add_argument("--flops", type=int, help="only the first N flops of flops/library.txt")
    ap.add_argument("--min-flops", type=int, default=25, help="flops every spot gets before the rest (default 25)")
    ap.add_argument("--max-flops", type=int, help="give no spot more than this many flops")
    ap.add_argument("--hours", type=float, help="stop starting solves after this many hours")
    ap.add_argument("--solves", type=int, help="stop after this many solves")
    ap.add_argument("--iters", type=int, default=400)
    ap.add_argument("--accuracy", type=float, default=0.5, help="target exploitability, %% of pot (default 0.5)")
    ap.add_argument("--threads", type=int)
    ap.add_argument("--force", action="store_true", help="re-solve flops that are already solved")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--index-only", action="store_true")
    ap.add_argument("--repack", action="store_true", help=f"pack every solve kept in {MASTERS.relative_to(ROOT)} again, then rewrite the index")
    ap.add_argument("--no-index", action="store_true", help="don't write index.json and reports (for one of several machines)")
    ap.add_argument("--library", type=Path, help=f"the library folder (default {LIBRARY.relative_to(ROOT)})")
    ap.add_argument("--spots-dir", type=Path, help=f"where the spots are (default {SPOTS_DIR.relative_to(ROOT)})")
    ap.add_argument("--masters", type=Path, help=f"where full solves are kept (default {MASTERS.relative_to(ROOT)})")
    args = ap.parse_args()
    LIBRARY = args.library.resolve() if args.library else LIBRARY
    SPOTS_DIR = args.spots_dir.resolve() if args.spots_dir else SPOTS_DIR
    MASTERS = args.masters.resolve() if args.masters else MASTERS

    spots = load_spots(args.spots)
    order = read_order()
    if args.flops:
        order = order[:args.flops]
    if args.status:
        status(spots, order)
        return
    if args.repack:
        repack(spots)
        write_index()
        return
    if args.index_only:
        write_index()
        return
    if not SOLVER.exists():
        sys.exit("solver not built: run `cargo build --release` in solver/")

    seconds = {}
    # Out-of-date files (made from another chart, tree or solver) count as unsolved.
    done = {s["id"]: (set() if args.force else current_flops(s)) for s in spots}
    started = time.time()
    count = 0
    while True:
        if args.hours and time.time() - started > args.hours * 3600:
            print("time's up", flush=True)
            break
        if args.solves and count >= args.solves:
            print(f"{count} solves done", flush=True)
            break
        best = None
        for s in spots:
            nxt = next((i for i, (f, _, _) in enumerate(order) if f not in done[s["id"]]), None)
            if nxt is None or (args.max_flops and len(done[s["id"]]) >= args.max_flops):
                continue
            if s["id"] not in seconds:
                seconds[s["id"]] = spot_seconds(s, order)
            # Every spot gets its first flops before value decides: round by round, common spots first.
            n = len(done[s["id"]])
            if n < args.min_flops:
                value = (1, -n, s.get("share", 0))
            else:
                value = (0, 0, flop_value(s, order[nxt], seconds[s["id"]]))
            if best is None or value > best[0]:
                best = (value, s, nxt)
        if best is None:
            print("everything asked for is solved", flush=True)
            break
        _, spot, i = best
        flop = order[i][0]
        print(f"[{time.strftime('%H:%M:%S')}] {spot['id']} {flop} (flop #{i + 1}, {len(done[spot['id']]) + 1} for this spot)", flush=True)
        t0 = time.time()
        try:
            ok = solve(spot, flop, args)
        except Exception as e:  # a bad solve mustn't stop an overnight run
            print(f"  {type(e).__name__}: {e}", file=sys.stderr, flush=True)
            ok = False
        if not ok:
            print(f"  failed: {spot['id']} {flop}", file=sys.stderr, flush=True)
            done[spot["id"]].add(flop)  # don't retry it in this run
            continue
        done[spot["id"]].add(flop)
        count += 1
        took = time.time() - t0
        n = len(solved_flops(spot["id"]))
        seconds[spot["id"]] = (seconds[spot["id"]] * (n - 1) + took) / n if n > 1 else took
        if count % 5 == 0 and not args.no_index:
            write_index(quiet=True)
    if not args.no_index:
        write_index()


if __name__ == "__main__":
    main()
