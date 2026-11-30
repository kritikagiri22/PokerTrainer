#!/usr/bin/env python3
"""Fits the preflop solver's postflop model (solver/src/preflop/model.rs) to postflop solves.

A preflop solve can't play the flop, so it needs each hand's share of the pot when it sees one.
The model gives the player out of position, holding hand class a against b, this share:

    share(a, b) = 1/2 + alpha * x + cubic * x^3 - D + play(a) - play(b),   x = equity(a, b) - 1/2

and the player in position the rest. D is the in-position player's edge (position, plus or minus
initiative for the preflop raiser) and play() scores playability from four features: suited,
pair, straight potential and kicker height.

For every solved spot, each hand class's average share of the flop pot (its EV after the flop
divided by the pot) is taken over the solved flops. Against the opponent's preflop range, with
card removal, the model predicts that share from the averages of x and x^3 over the opponent's
hands and from the playability difference, so alpha, cubic and the feature weights are fit by
weighted least squares per pot type (single-raised and 3-bet pots), with one constant per spot
and side. Each spot's two constants give its D, and spots where the preflop raiser is in
position against spots where the caller is split D into position and initiative.

Usage:
    python3 scripts/fit_realization.py                       # fit the saved per-class data
    python3 scripts/fit_realization.py --extract CALIB_DIR    # re-extract it from solves first

--extract reads the calibration solves made by scripts/calibration/run.sh CALIB_DIR and saves
scripts/calibration/realization_data.json. (btn_vs_bb_srp, co_vs_bb_srp and bb_vs_btn_3bp are the
hand-written spots the solution library had before it took its ranges from the preflop chart;
their definitions are in scripts/calibration/ now.)
Spots with no solves in CALIB_DIR keep the data saved for them, so solving one new spot doesn't
mean solving them all again.
The fit reads the preflop equity table from solver/cache/preflop-equity.bin, which pt-preflop
and pt-server build the first time they run. Needs numpy.
"""

import argparse
import collections
import glob
import itertools
import json
import os
import re

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "scripts", "calibration", "realization_data.json")
EQUITY = os.path.join(ROOT, "solver", "cache", "preflop-equity.bin")
RANKS = "AKQJT98765432"
FEATURES = ["suited", "pair", "straights", "kicker"]

# Every spot used: where its solves are (the calibration folder), its definition, the pot type,
# and whether the preflop raiser is in position.
# The *_chart spots are the blind and button pots with both ranges taken from the bundled 100bb
# chart (scripts/calibration/preflop_check.py --spots), so the model is fit where those ranges
# actually meet.
SPOTS = {
    "btn_vs_bb_srp": ("calibration", "scripts/calibration/btn_vs_bb_srp.json", "srp", True),
    "co_vs_bb_srp": ("calibration", "scripts/calibration/co_vs_bb_srp.json", "srp", True),
    "co_vs_btn_srp": ("calibration", "scripts/calibration/co_vs_btn_srp.json", "srp", False),
    "sb_vs_bb_srp": ("calibration", "scripts/calibration/sb_vs_bb_srp.json", "srp", False),
    "btn_vs_bb_srp_chart": ("calibration", "scripts/calibration/btn_vs_bb_srp_chart.json", "srp", True),
    "sb_vs_bb_srp_chart": ("calibration", "scripts/calibration/sb_vs_bb_srp_chart.json", "srp", False),
    "bb_vs_btn_3bp": ("calibration", "scripts/calibration/bb_vs_btn_3bp.json", "3bp", False),
    "btn_vs_co_3bp": ("calibration", "scripts/calibration/btn_vs_co_3bp.json", "3bp", True),
    "bb_vs_btn_3bp_chart": ("calibration", "scripts/calibration/bb_vs_btn_3bp_chart.json", "3bp", False),
    "sb_vs_btn_3bp_chart": ("calibration", "scripts/calibration/sb_vs_btn_3bp_chart.json", "3bp", False),
    "bb_vs_sb_3bp_chart": ("calibration", "scripts/calibration/bb_vs_sb_3bp_chart.json", "3bp", True),
}

# The same five chart spots at other stack depths (btn_vs_bb_srp_chart_40bb.json and so on,
# written by preflop_check.py --spots from that depth's chart) give the fit its other
# stack-to-pot ratios.
for _path in sorted(glob.glob(os.path.join(ROOT, "scripts", "calibration", "*_chart_*bb.json"))):
    _d = json.load(open(_path))
    SPOTS[_d["id"]] = ("calibration", os.path.relpath(_path, ROOT), _d["pot_type"], _d["raiser_ip"])


# Hand classes in the solver's order: row * 13 + col of the grid, suited above the diagonal.
def class_name(i):
    r, c = divmod(i, 13)
    if r == c:
        return RANKS[r] * 2
    return RANKS[min(r, c)] + RANKS[max(r, c)] + ("s" if r < c else "o")


CLASSES = [class_name(i) for i in range(169)]
CLASS_INDEX = {c: i for i, c in enumerate(CLASSES)}


def class_combos(i):
    r, c = divmod(i, 13)
    if r == c:
        return [((r, s1), (r, s2)) for s1, s2 in itertools.combinations(range(4), 2)]
    hi, lo = min(r, c), max(r, c)
    if r < c:
        return [((hi, s), (lo, s)) for s in range(4)]
    return [((hi, s1), (lo, s2)) for s1 in range(4) for s2 in range(4) if s1 != s2]


def hand_class(combo):
    r1, s1, r2, s2 = combo
    if RANKS.index(r1) > RANKS.index(r2):
        r1, s1, r2, s2 = r2, s2, r1, s1
    if r1 == r2:
        return r1 + r2
    return r1 + r2 + ("s" if s1 == s2 else "o")


def features(cls):
    """Suited, pair, straight potential (share of the 4 most), kicker height (0 deuce, 1 ace)."""
    hi, lo = RANKS.index(cls[0]), RANKS.index(cls[1])
    pair = cls[0] == cls[1]
    suited = cls.endswith("s")
    straights = 0
    if not pair:
        r1, r2 = 14 - hi, 14 - lo  # ace = 14
        for low in range(1, 11):
            ranks = set(range(low, low + 5))
            has = lambda r: r in ranks or (r == 14 and 1 in ranks)
            if has(r1) and has(r2):
                straights += 1
    return np.array([float(suited), float(pair), straights / 4.0, (12 - lo) / 12.0])


def parse_range(text):
    """Weight per class of a range in solver syntax: "22+,A2s+,KQo,QJs:0.5,T9s-T7s"."""
    w = np.zeros(169)
    for tok in filter(None, (t.strip() for t in text.split(","))):
        weight = 1.0
        if ":" in tok:
            tok, x = tok.split(":")
            weight = float(x)
        if "-" in tok:
            a, b = tok.split("-")
            if a[0] == a[1]:
                lo, hi = sorted([RANKS.index(a[0]), RANKS.index(b[0])])
                names = [RANKS[k] * 2 for k in range(lo, hi + 1)]
            else:
                lo, hi = sorted([RANKS.index(a[1]), RANKS.index(b[1])])
                names = [a[0] + RANKS[k] + a[2] for k in range(lo, hi + 1)]
        elif tok.endswith("+"):
            t = tok[:-1]
            if t[0] == t[1]:
                names = [RANKS[k] * 2 for k in range(RANKS.index(t[0]) + 1)]
            else:
                names = [t[0] + RANKS[k] + t[2] for k in range(RANKS.index(t[0]) + 1, RANKS.index(t[1]) + 1)]
        else:
            names = [tok]
        for n in names:
            w[CLASS_INDEX[n]] = weight
    return w


def extract_spot(folder):
    """Per class and side: summed reach * share, reach * equity, and reach over the flops."""
    acc = {"oop": collections.defaultdict(lambda: np.zeros(3)), "ip": collections.defaultdict(lambda: np.zeros(3))}
    files = sorted(glob.glob(os.path.join(folder, "*.json")))
    for path in files:
        d = json.load(open(path))
        nodes = {tuple(n["path"]): n for n in d["nodes"]}
        root = nodes[()]
        pot = root["pot_bb"]
        k = len(root["actions"])
        freq = np.zeros(k)
        total = 0.0
        for combo, row in zip(d["hands"]["oop"], root["hands"]):
            if not row:
                continue
            reach, strat, ev, eq = row[0], row[1:1 + k], row[1 + k:1 + 2 * k], row[1 + 2 * k]
            value = sum(s * e for s, e in zip(strat, ev))
            acc["oop"][hand_class(combo)] += np.array([reach * value / pot, reach * eq, reach])
            freq += reach * np.array(strat)
            total += reach
        freq /= total
        # In position: its value after each of OOP's first actions, weighted by how often OOP
        # takes them.
        labels = []
        for a in root["actions"]:
            t = a["type"]
            labels.append("Check" if t == "check" else (f"Bet {a['pct']}%" if t == "bet" else "All-in"))
        value, equity, reach_ip = collections.defaultdict(float), collections.defaultdict(float), {}
        for ai, label in enumerate(labels):
            node = nodes[(label,)]
            kk = len(node["actions"])
            for combo, row in zip(d["hands"]["ip"], node["hands"]):
                if not row:
                    continue
                strat, ev = row[1:1 + kk], row[1 + kk:1 + 2 * kk]
                value[combo] += freq[ai] * sum(s * e for s, e in zip(strat, ev))
                equity[combo] += freq[ai] * row[1 + 2 * kk]
                reach_ip[combo] = row[0]
        for combo, reach in reach_ip.items():
            acc["ip"][hand_class(combo)] += np.array([reach * value[combo] / pot, reach * equity[combo], reach])
    out = {}
    for side in ("oop", "ip"):
        out[side] = [[c, v[0] / v[2], v[1] / v[2], v[2]] for c, v in sorted(acc[side].items()) if v[2] > 1e-9]
    return out, len(files)


def extract(calib_dir):
    """Re-extracts every spot solved in calib_dir; the rest keep their saved data."""
    data = json.load(open(DATA)) if os.path.exists(DATA) else {}
    for spot, (_, definition, _, _) in SPOTS.items():
        folder = os.path.join(calib_dir, spot)
        if not glob.glob(os.path.join(folder, "*.json")):
            print(f"{spot}: no solves in {os.path.relpath(folder, ROOT)}, "
                  + (f"keeping the saved data ({data[spot]['flops']} flops)" if spot in data else "left out"))
            continue
        rows, n = extract_spot(folder)
        d = json.load(open(os.path.join(ROOT, definition)))
        data[spot] = {"flops": n, "pot_bb": d["pot_bb"], "stack_bb": d["stack_bb"], "depth_bb": d.get("depth_bb", 100),
                      "ranges": d["ranges"], **rows}
        print(f"{spot}: {n} flops, {len(rows['oop'])} + {len(rows['ip'])} classes")
    json.dump(data, open(DATA, "w"), indent=1)
    print(f"saved {os.path.relpath(DATA, ROOT)}")
    return data


def register_rounds(data):
    """Earlier calibration rounds kept as <spot>_round<n> (the solves of a chart before a refit
    changed it) count for their spot's pot type and depth too, so a fit pools every round."""
    for s in data:
        base = re.sub(r"_round\d+$", "", s)
        if s not in SPOTS and base in SPOTS:
            SPOTS[s] = SPOTS[base]


def load_equity():
    """Heads-up equity between classes, from the preflop solver's cache."""
    if not os.path.exists(EQUITY):
        raise SystemExit(f"{os.path.relpath(EQUITY, ROOT)} is missing: run pt-preflop once to build it.")
    raw = np.fromfile(EQUITY, dtype="<f4", count=4 + 169 * 169)
    return raw[4:].reshape(169, 169).astype(np.float64)


def removal():
    """removal[a, b]: how many combos of class b are left, on average, given a combo of a."""
    sets = [[set(c) for c in class_combos(i)] for i in range(169)]
    out = np.zeros((169, 169))
    for a in range(169):
        for b in range(169):
            out[a, b] = sum(1 for x in sets[a] for y in sets[b] if not x & y) / len(sets[a])
    return out


def depth_of(spot, data):
    return data[spot].get("depth_bb", 100)


def fit(data, pot_type, equity, avail, depth=100):
    """Pooled fit of one pot type at one depth: alpha, cubic, the feature weights, R2 and per
    spot its D."""
    spots = [s for s, v in SPOTS.items() if v[2] == pot_type and s in data and depth_of(s, data) == depth]
    sides = [(s, side) for s in spots for side in ("oop", "ip")]
    feats = np.array([features(c) for c in CLASSES])
    x = equity - 0.5
    X, y, w = [], [], []
    for j, (s, side) in enumerate(sides):
        other = "ip" if side == "oop" else "oop"
        m = avail * parse_range(data[s]["ranges"][other])[None, :]
        mass = m.sum(1)
        x1, x3 = (m * x).sum(1) / mass, (m * x ** 3).sum(1) / mass
        f_opp = (m @ feats) / mass[:, None]
        for cls, share, _, reach in data[s][side]:
            a = CLASS_INDEX[cls]
            X.append([x1[a], x3[a], *(feats[a] - f_opp[a]), *[1.0 if i == j else 0.0 for i in range(len(sides))]])
            y.append(share)
            w.append(reach)
    X, y, w = np.array(X), np.array(y), np.array(w)
    sw = np.sqrt(w)
    beta, *_ = np.linalg.lstsq(X * sw[:, None], y * sw, rcond=None)
    if beta[0] < 0:
        # x and x^3 move together over the narrow equity edges of 3-bet pots, and the fit can trade
        # one for the other into a share that falls as equity rises for small edges. Keep the model
        # monotonic: no linear term, the cubic carries it.
        X[:, 0] = 0.0
        beta, *_ = np.linalg.lstsq(X * sw[:, None], y * sw, rcond=None)
        beta[0] = 0.0
    pred = X @ beta
    r2 = 1 - np.sum(w * (y - pred) ** 2) / np.sum(w * (y - np.average(y, weights=w)) ** 2)
    consts = dict(zip(sides, beta[6:]))
    # The OOP side's constant is 1/2 - D and the IP side's 1/2 + D.
    result = {s: ((consts[(s, "ip")] - consts[(s, "oop")]) / 2, data[s]["stack_bb"] / data[s]["pot_bb"],
                  consts[(s, "ip")] + consts[(s, "oop")]) for s in spots}
    return beta[0], beta[1], beta[2:6], r2, result


def model_params(anchors, spr, kind_raked=None):
    """solver/src/preflop/model.rs params(): linear from all-in to the lowest anchor, then linear
    in log(SPR) from anchor to anchor, constant beyond the highest. No rake."""
    keys = ("alpha", "cubic", "position", "initiative")
    allin = {"alpha": 1.0, "cubic": 0.0, "position": 0.0, "initiative": 0.0, "play": [0.0] * 4}
    lerp = lambda a, b, t: {**{k: a[k] + (b[k] - a[k]) * t for k in keys},
                            "play": [x + (y - x) * t for x, y in zip(a["play"], b["play"])]}
    anchors = sorted(anchors, key=lambda a: a["spr"])
    if spr <= 0:
        return allin
    if spr < anchors[0]["spr"]:
        return lerp(allin, anchors[0], spr / anchors[0]["spr"])
    for a, b in zip(anchors, anchors[1:]):
        if spr < b["spr"]:
            return lerp(a, b, (np.log(spr) - np.log(a["spr"])) / (np.log(b["spr"]) - np.log(a["spr"])))
    return anchors[-1]


def check(data, anchors, equity, avail, spots=None, tolerance=0.02):
    """The gate: for each solved spot, each side's average share of the pot in the solves against
    what the model (at the spot's stack-to-pot ratio) predicts for the same hands. Returns rows
    [{spot, side, solved, model, diff}] and whether every |diff| is within `tolerance` of the pot."""
    feats = np.array([features(c) for c in CLASSES])
    x = equity - 0.5
    rows = []
    # By default the chart spots: where a chart's own ranges meet, which is what the gate is about.
    for s in spots or [s for s in data if s in SPOTS and "_chart" in s and "_round" not in s]:
        d = data[s]
        spr = d["stack_bb"] / d["pot_bb"]
        p = model_params(anchors, spr)
        raiser_ip = SPOTS[s][3]
        edge = p["position"] + (p["initiative"] if raiser_ip else -p["initiative"])  # IP's edge
        for side in ("oop", "ip"):
            other = "ip" if side == "oop" else "oop"
            m = avail * parse_range(d["ranges"][other])[None, :]
            mass = m.sum(1)
            x1, x3 = (m * x).sum(1) / mass, (m * x ** 3).sum(1) / mass
            f_opp = (m @ feats) / mass[:, None]
            sign = 1 if side == "oop" else -1  # x is from this side's view; OOP loses the edge
            solved = model = weight = 0.0
            for cls, share, _, reach in d[side]:
                a = CLASS_INDEX[cls]
                pred = 0.5 + p["alpha"] * x1[a] + p["cubic"] * x3[a] + float(np.dot(p["play"], feats[a] - f_opp[a])) - sign * edge
                solved += reach * share
                model += reach * pred
                weight += reach
            rows.append({"spot": s, "side": side, "spr": spr, "solved": solved / weight, "model": model / weight,
                         "diff": (model - solved) / weight})
    return rows, all(abs(r["diff"]) <= tolerance for r in rows)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--extract", metavar="CALIB_DIR", help="re-extract the per-class data from solves first")
    ap.add_argument("--json", metavar="FILE", help="also write every anchor's numbers as JSON")
    ap.add_argument("--check", metavar="ANCHORS", help="don't fit: check the solves against these anchors "
                    "(the --json of an earlier fit), the gate a chart passes before it feeds the library")
    ap.add_argument("--tolerance", type=float, default=0.02, help="--check: largest gap allowed, as a share of the pot")
    args = ap.parse_args()
    data = extract(args.extract) if args.extract else json.load(open(DATA))
    register_rounds(data)
    equity, avail = load_equity(), removal()
    if args.check:
        anchors = json.load(open(args.check))["anchors"]
        rows, ok = check(data, anchors, equity, avail, tolerance=args.tolerance)
        print(f"{'spot':30} {'side':4} {'SPR':>5} {'solved':>7} {'model':>7} {'gap':>7}")
        for r in rows:
            flag = "" if abs(r["diff"]) <= args.tolerance else "  <-- outside"
            print(f"{r['spot']:30} {r['side']:4} {r['spr']:5.1f} {r['solved']:7.3f} {r['model']:7.3f} {r['diff']:+7.3f}{flag}")
        print(f"\ngate {'passed' if ok else 'failed'}: every side within {args.tolerance * 100:g}% of the pot" if ok
              else f"\ngate failed: some sides are more than {args.tolerance * 100:g}% of the pot from the model")
        if args.json:
            json.dump({"rows": rows, "passed": ok, "tolerance": args.tolerance}, open(args.json, "w"), indent=1)
        return
    anchors = []
    depths = sorted({depth_of(s, data) for s in data if s in SPOTS})
    for depth in depths:
        for pot_type in ("srp", "3bp"):
            if not any(SPOTS[s][2] == pot_type and depth_of(s, data) == depth for s in data if s in SPOTS):
                continue
            alpha, cubic, gamma, r2, spots = fit(data, pot_type, equity, avail, depth)
            print(f"\n{pot_type} at {depth:g}bb: alpha {alpha:.3f}, cubic {cubic:.3f}, play weights"
                  f" {np.round(gamma, 3).tolist()} ({', '.join(FEATURES)}), R2 {r2:.3f}")
            raiser_ip, caller_ip, sprs = [], [], []
            for s, (d, spr, total) in spots.items():
                print(f"  {s}: in-position edge {d:+.4f} (SPR {spr:.1f}, preflop raiser"
                      f" {'in' if SPOTS[s][3] else 'out of'} position; constants sum to {total:.3f})")
                (raiser_ip if SPOTS[s][3] else caller_ip).append(d)
                sprs.append(spr)
            if raiser_ip and caller_ip:
                a, c = np.mean(raiser_ip), np.mean(caller_ip)
                position, initiative = (a + c) / 2, (a - c) / 2
            else:  # one side only: the whole edge is position
                position, initiative = float(np.mean(raiser_ip or caller_ip)), 0.0
            print(f"  position {position:+.4f}, initiative {initiative:+.4f} (mean SPR {np.mean(sprs):.2f})")
            anchors.append({"spr": float(np.mean(sprs)), "kind": pot_type, "depth_bb": depth, "r2": float(r2),
                            "alpha": float(alpha), "cubic": float(cubic), "position": float(position),
                            "initiative": float(initiative), "play": [float(g) for g in gamma]})
    anchors.sort(key=lambda a: a["spr"])
    rows = []
    for a in anchors:
        play = ", ".join(f"{g:.3f}" for g in a["play"])
        kind = "Kind::SingleRaised" if a["kind"] == "srp" else "Kind::ThreeBet"
        rows.append(f"    // {a['kind']} at {a['depth_bb']:g}bb, R2 {a['r2']:.2f}\n"
                    f"    Anchor {{ spr: {a['spr']:.2f}, kind: {kind}, params: Params {{ alpha: {a['alpha']:.3f},"
                    f" cubic: {a['cubic']:.3f}, position: {a['position']:.4f}, initiative: {a['initiative']:.4f},"
                    f" play: [{play}] }} }},")
    print("\nFor solver/src/preflop/model.rs:\n\nconst ANCHORS: &[Anchor] = &[\n" + "\n".join(rows) + "\n];")
    if args.json:
        json.dump({"anchors": anchors}, open(args.json, "w"), indent=1)


if __name__ == "__main__":
    main()
