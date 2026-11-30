#!/usr/bin/env python3
"""Flops for the solution library.

Of the 22,100 flops, 1,755 are different up to suits: Ks7d2c plays exactly like Kh7c2s, with the
suits renamed. This module finds each flop's canonical form, counts how often each canonical
flop comes, and orders all 1,755 so that the first N of the order stand for every flop as well
as N flops can. The library solves flops in that order, so whatever it has solved so far is a
good spread of textures, and the Reports tab weighs each solved flop by the flops closest to it.

    python3 scripts/flops.py --write              # writes flops/library.txt
    python3 scripts/flops.py --canon Kh8d3c       # Ks8h3d
    python3 scripts/flops.py --nearest Kh8d3c --among As7h2d,Ks9h3d,Qs8h4d

Canonical form: rename the suits so that, with the cards sorted by rank (aces first, ties by suit
in the order s, h, d, c), the board reads first in that order. web/js/flops.js does the same.

How close two flops are (`distance`) is a judgment call: what makes ranges play differently is,
roughly in this order, whether the board is paired, how many suits it has, the high card, how
connected it is, and the lower cards. The order is greedy: keep adding the flop that most cuts
the average distance from a random flop to the closest flop chosen so far. Each flop cuts it
less than the one before (the gain column), which is what lets the library decide how many flops
each spot is worth.
"""

import argparse
import itertools
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RANKS = "AKQJT98765432"  # index 0 is the ace
SUITS = "shdc"
LIBRARY = os.path.join(ROOT, "flops", "library.txt")
TOTAL_FLOPS = 22100


def split_cards(text):
    text = text.strip()
    if len(text) % 2:
        raise ValueError(f"not a list of cards: {text!r}")
    cards = []
    for i in range(0, len(text), 2):
        r, s = text[i].upper(), text[i + 1].lower()
        if r not in RANKS or s not in SUITS:
            raise ValueError(f"not a card: {text[i:i + 2]!r}")
        cards.append(r + s)
    if len(set(cards)) != len(cards):
        raise ValueError(f"the same card twice: {text!r}")
    return cards


def _sort_key(card):
    return (RANKS.index(card[0]), SUITS.index(card[1]))


def canonical(flop):
    """The canonical form of a flop and the suit renaming that gets there, as {old: new}."""
    cards = split_cards(flop)
    if len(cards) != 3:
        raise ValueError(f"a flop has 3 cards: {flop!r}")
    best = None
    for perm in itertools.permutations(SUITS):
        rename = dict(zip(SUITS, perm))
        mapped = sorted((c[0] + rename[c[1]] for c in cards), key=_sort_key)
        key = [_sort_key(c) for c in mapped]
        if best is None or key < best[0]:
            best = (key, "".join(mapped), rename)
    return best[1], best[2]


def all_flops():
    """Every canonical flop with the number of the 22,100 flops it stands for."""
    deck = [r + s for r in RANKS for s in SUITS]
    counts = {}
    for combo in itertools.combinations(deck, 3):
        c, _ = canonical("".join(combo))
        counts[c] = counts.get(c, 0) + 1
    return counts


def features(flop):
    """(high, middle, low rank value, pairing, suits, suited pair, connectedness)."""
    cards = split_cards(flop)
    ranks = sorted((14 - RANKS.index(c[0]) for c in cards), reverse=True)  # ace 14 .. deuce 2
    distinct = sorted(set(ranks), reverse=True)
    if len(distinct) == 1:
        pairing = "trips"
    elif len(distinct) == 2:
        pairing = "top" if ranks[0] == ranks[1] else "bottom"
    else:
        pairing = "none"
    suits = [c[1] for c in cards]
    n_suits = len(set(suits))
    # Which two cards share a suit on a two-tone board: 0 high and middle, 1 high and low,
    # 2 middle and low (by rank order).
    by_rank = sorted(cards, key=_sort_key)
    suited = -1
    if n_suits == 2:
        for k, (i, j) in enumerate([(0, 1), (0, 2), (1, 2)]):
            if by_rank[i][1] == by_rank[j][1]:
                suited = k
    # Connectedness: how many 5-rank windows hold every distinct rank (a straight is possible
    # with two cards), with the ace also low.
    windows = 0
    for low in range(1, 11):
        span = set(range(low, low + 5))
        if all(r in span or (r == 14 and 1 in span) for r in distinct):
            windows += 1
    value = lambda r: r + max(0, r - 9) * 0.5  # broadway ranks spread out a little more
    return (value(ranks[0]), value(ranks[1]), value(ranks[2]), pairing, n_suits, suited, windows)


PAIRING_GAP = {
    frozenset(["none", "top"]): 7.0,
    frozenset(["none", "bottom"]): 6.0,
    frozenset(["top", "bottom"]): 4.0,
    frozenset(["none", "trips"]): 12.0,
    frozenset(["top", "trips"]): 6.0,
    frozenset(["bottom", "trips"]): 6.0,
}


def distance(a, b):
    """How differently two flops (given as `features`) play. 0 is the same flop."""
    ha, ma, la, pa, sa, ta, wa = a
    hb, mb, lb, pb, sb, tb, wb = b
    d = 1.6 * abs(ha - hb) + 0.9 * abs(ma - mb) + 0.6 * abs(la - lb)
    if pa != pb:
        d += PAIRING_GAP[frozenset([pa, pb])]
    if sa != sb:
        d += 9.0 if 1 in (sa, sb) else 3.5  # monotone against anything else, two-tone against rainbow
    elif sa == 2 and ta != tb:
        d += 1.5  # the flush draw is on different cards
    d += 0.8 * abs(wa - wb)
    return d


def order_flops():
    """All canonical flops in solving order, with their counts and the share of the average
    distance each one cuts when it's added (a 'gain', for deciding what to solve next)."""
    import numpy as np

    counts = all_flops()
    flops = sorted(counts, key=lambda f: [_sort_key(c) for c in split_cards(f)])
    feats = [features(f) for f in flops]
    n = len(flops)
    w = np.array([counts[f] for f in flops], dtype=float) / TOTAL_FLOPS
    dist = np.array([[distance(feats[i], feats[j]) for j in range(n)] for i in range(n)])

    chosen = []
    # Before anything is chosen, every flop is as far as the farthest pair of flops.
    nearest = np.full(n, dist.max())
    cost = float(w @ nearest)
    start_cost = cost
    gains = []
    remaining = np.ones(n, dtype=bool)
    while remaining.any():
        # Total weighted distance if each remaining flop were added.
        cand = np.where(remaining)[0]
        totals = (np.minimum(nearest[None, :], dist[cand]) * w[None, :]).sum(axis=1)
        pick = int(cand[np.argmin(totals)])
        nearest = np.minimum(nearest, dist[pick])
        new_cost = float(w @ nearest)
        gains.append((cost - new_cost) / start_cost)
        cost = new_cost
        chosen.append(pick)
        remaining[pick] = False
    return [(flops[i], counts[flops[i]], g) for i, g in zip(chosen, gains)]


def nearest(flop, among):
    """The flop in `among` closest to `flop` (all canonical)."""
    f = features(flop)
    return min(among, key=lambda g: (distance(f, features(g)), g))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--write", action="store_true", help=f"write the solving order to {os.path.relpath(LIBRARY, ROOT)}")
    ap.add_argument("--canon", metavar="FLOP", help="print a flop's canonical form")
    ap.add_argument("--nearest", metavar="FLOP", help="print the closest flop in --among")
    ap.add_argument("--among", help="comma-separated flops for --nearest")
    args = ap.parse_args()
    if args.canon:
        print(canonical(args.canon)[0])
    if args.nearest:
        among = [canonical(f)[0] for f in (args.among or "").split(",") if f]
        if not among:
            sys.exit("--nearest needs --among")
        print(nearest(canonical(args.nearest)[0], among))
    if args.write:
        order = order_flops()
        with open(LIBRARY, "w") as out:
            out.write(
                "# Every flop that differs up to suits (1,755), in the order the library solves them.\n"
                "# Written by scripts/flops.py --write. Each flop is the one that brings the rest of the flops\n"
                "# closest to a solved one, given the flops before it.\n"
                "# Columns: flop, how many of the 22,100 flops it stands for, the share of the average\n"
                "# distance to the closest solved flop that adding it cuts (used to pick what to solve next).\n"
            )
            for flop, count, gain in order:
                out.write(f"{flop} {count} {gain:.6f}\n")
        print(f"wrote {os.path.relpath(LIBRARY, ROOT)}: {len(order)} flops")


if __name__ == "__main__":
    main()
