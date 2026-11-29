#!/usr/bin/env python3
"""Writes the solution library's spots (spots/*.json) from a preflop chart.

Every heads-up pot that the chart reaches the flop with is a spot: who raised, who called, the
pot, the stacks behind and both players' ranges, taken from the chart. The ones that come up
often enough (by default at least 1% of the flops you see) are written, with how often they come
up, so the library can spend its solving time where you play the most hands:

    python3 scripts/make_spots.py                                  # from web/data/preflop/100bb.json
    python3 scripts/make_spots.py --min-share 0.005 --dry-run      # list more spots, write nothing
    python3 scripts/make_spots.py --chart web/data/preflop/100bb-rake.json --suffix _rake

Spot ids are the preflop aggressor, then the caller, then the pot: btn_vs_bb_srp (BTN opens, BB
calls), bb_vs_btn_3bp (BTN opens, BB 3-bets, BTN calls), co_vs_btn_4bp. Bet sizes follow the pot
type: two flop sizes for the preflop aggressor and for the player in position, none for a
preflop caller out of position (they check to the aggressor: no donk bets), raises 3x on the
flop, and one size on the turn and the river with no raises there, like the bundled spots have
always had.
"""

import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts", "calibration"))
from preflop_check import COMBOS, SEATS, State, range_string  # noqa: E402

SPOTS_DIR = os.path.join(ROOT, "spots")
POT_NAMES = {1: "srp", 2: "3bp", 3: "4bp"}
POT_TEXT = {"srp": "single-raised pot", "3bp": "3-bet pot", "4bp": "4-bet pot"}


def bets(pot_type, oop_aggressor):
    """Bet sizes by pot type. A preflop caller out of position checks the flop to the aggressor
    (no donk bets): leading is rare in solver play, and leaving it out halves the tree."""
    big = {"srp": "75%", "3bp": "66%", "4bp": "50%"}[pot_type]
    two = f"33%, {big}"
    flop = {"oop": two if oop_aggressor else "", "ip": two, "raise": "3x"}
    if pot_type == "4bp":
        # Little is left behind: one flop size and all-in as the only raise.
        flop = {"oop": "33%" if oop_aggressor else "", "ip": "33%", "raise": "a"}
        return {
            "flop": flop,
            "turn": {"oop": "50%", "ip": "50%", "raise": ""},
            "river": {"oop": "a", "ip": "a", "raise": ""},
        }
    return {
        "flop": flop,
        "turn": {"oop": "66%", "ip": "66%", "raise": ""},
        "river": {"oop": "75%", "ip": "75%", "raise": ""},
    }


def seat_share(st, s):
    """The share of hands dealt to seat s that take the line so far."""
    return sum(COMBOS[c] * st.reach[s][c] for c in range(169)) / 1326


def walk(pack):
    """Every flop the chart reaches: (probability per hand dealt, state at the flop)."""
    out = []

    def rec(history):
        st = State(pack)
        for i in history:
            st.play(i)
        node = st.node
        if node.get("t") == "flop":
            prob = 1.0
            for s in range(6):
                prob *= seat_share(st, s)
            out.append((prob, st))
            return
        if node.get("t") or node.get("cut"):
            return
        for i in range(len(node["a"])):
            rec(history + [i])

    rec([])
    return out


def describe(pack, st):
    """The line as text ("BTN raises to 2.5bb, BB calls"), the aggressor and the raise count."""
    replay = State(pack)
    parts, aggressor, raises = [], None, 0
    for i in st.history:
        node = replay.node
        kind, to = node["a"][i]
        seat = SEATS[node["s"]]
        if kind in ("raise", "allin"):
            raises += 1
            aggressor = node["s"]
            parts.append(f"{seat} {'raises' if raises == 1 else f'{raises + 1}-bets'} to {to:g}bb")
        elif kind == "call":
            parts.append(f"{seat} calls")
        elif kind == "check":
            parts.append(f"{seat} checks")
        replay.play(i)
    return ", ".join(parts), aggressor, raises


def make(pack, chart_name, min_share, suffix):
    flops = walk(pack)
    total = sum(p for p, _ in flops)
    spots = []
    for prob, st in flops:
        node = st.node
        if len(node["p"]) != 2:
            continue
        line, aggressor, raises = describe(pack, st)
        if raises not in POT_NAMES or aggressor is None:
            continue  # limped pots, 5-bet pots
        oop, ip = node["p"]
        caller = ip if aggressor == oop else oop
        pot_type = POT_NAMES[raises]
        stack = pack["config"]["stack_bb"] - st.invested[oop]
        if stack <= 0:
            continue  # all-in before the flop
        sid = f"{SEATS[aggressor].lower()}_vs_{SEATS[caller].lower()}_{pot_type}{suffix}"
        rake = pack["config"].get("rake") or {"rate": 0, "cap_bb": 0}
        rake_text = "no rake" if not rake.get("rate") else f"{rake['rate'] * 100:g}% rake capped at {rake.get('cap_bb', 0):g}bb"
        spots.append({
            "id": sid,
            "name": f"{SEATS[aggressor]} vs {SEATS[caller]}, {POT_TEXT[pot_type]}",
            "description": f"{line}. {pack['config']['stack_bb']:g}bb deep, {rake_text}. Ranges from the {chart_name} preflop chart.",
            "oop": SEATS[oop],
            "ip": SEATS[ip],
            "aggressor": SEATS[aggressor],
            "pot_type": pot_type,
            "line": line,
            "chart": chart_name,
            "share": round(prob / total, 5),
            "pot_bb": round(node["pot"], 2),
            "stack_bb": round(stack, 2),
            "ranges": {"oop": range_string(st.reach[oop]), "ip": range_string(st.reach[ip])},
            "bets": bets(pot_type, aggressor == oop),
            "rake": {"rate": rake.get("rate", 0), "cap_bb": rake.get("cap_bb", 0)},
        })
    # The same pot can be reached by more than one line (e.g. a cold call and an overcall):
    # keep the most common line for each id.
    best = {}
    for s in spots:
        if s["id"] not in best or s["share"] > best[s["id"]]["share"]:
            best[s["id"]] = s
    chosen = sorted((s for s in best.values() if s["share"] >= min_share), key=lambda s: -s["share"])
    return chosen, total


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--chart", default=os.path.join(ROOT, "web", "data", "preflop", "100bb.json"))
    ap.add_argument("--min-share", type=float, default=0.01, help="smallest share of flops to write a spot for (default 0.01)")
    ap.add_argument("--suffix", default="", help="added to every spot id, e.g. _rake for a second library")
    ap.add_argument("--dry-run", action="store_true", help="list the spots without writing them")
    args = ap.parse_args()
    pack = json.load(open(args.chart))
    index = os.path.join(os.path.dirname(args.chart), "index.json")
    chart_name = os.path.basename(args.chart).removesuffix(".json")
    if os.path.exists(index):
        for p in json.load(open(index)).get("packs", []):
            if p.get("file") == os.path.basename(args.chart):
                chart_name = p["name"]
    spots, total = make(pack, chart_name, args.min_share, args.suffix)
    print(f"{chart_name}: {total * 100:.1f}% of hands see a flop; {len(spots)} heads-up spots with at least "
          f"{args.min_share * 100:g}% of flops cover {sum(s['share'] for s in spots) * 100:.1f}% of them")
    for s in spots:
        print(f"  {s['id']:18} {s['share'] * 100:5.1f}%  pot {s['pot_bb']:5.1f}bb, {s['stack_bb']:5.1f}bb behind  {s['line']}")
        if not args.dry_run:
            with open(os.path.join(SPOTS_DIR, f"{s['id']}.json"), "w") as f:
                json.dump(s, f, indent=2)
                f.write("\n")


if __name__ == "__main__":
    main()
