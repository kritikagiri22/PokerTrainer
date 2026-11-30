"""The solution library's file format: one gzip-compressed binary file per spot and flop.

pt-solver writes a solve as JSON (every flop decision with each combo's strategy, EV and equity,
and with --turns a report of every turn card). That's about 300 KB for a single-raised pot, so
the library packs it into about a tenth of that, which web/js/data.js reads back:

    "PTL1"                      magic
    u32 header length, little-endian
    header                      UTF-8 JSON, below
    body                        bytes, below
(all of it gzip-compressed)

The header has the solve's facts (spot, flop, pot_bb, stack_bb, exploitability_pct, iterations,
solve_seconds), `ev_scale` (bb per unit of the stored EVs), `nodes` (each flop decision: path,
player, pot_bb, to_call_bb, actions, equity and ev_bb of both ranges, and `n`, how many of the
acting player's combos have data there) and `turns` (the turn reports, as pt-solver writes them).

The body has, for each player (OOP first): a 1326-bit mask of the combos in the range, in
postflop-solver's order (card ids c1 < c2, c1 outermost; a card is 4 * rank + suit with rank 0 the
deuce and suits c, d, h, s), then each combo's starting weight as a u16 (65535 = 1). Then, for each
node in header order: a bit mask of which of the acting player's combos have data, and for those
combos, column by column: the strategy of every action but the last as a u8 (255 = always; the
last action gets the rest, so they add up to 255), each action's EV as an i16 times ev_scale,
and the equity as a u8.

How often a combo reaches a node isn't stored: it's the starting weight times the player's own
strategy at each of their earlier decisions on the path, which the reader multiplies out.
"""

import gzip
import json
import struct

MAGIC = b"PTL1"
RANKS = "23456789TJQKA"
SUITS = "cdhs"


def card_id(card):
    return 4 * RANKS.index(card[0]) + SUITS.index(card[1])


def card_name(cid):
    return RANKS[cid // 4] + SUITS[cid % 4]


def combo_index():
    """Every two-card combo in postflop-solver's order, as (c1, c2) with c1 < c2."""
    return [(a, b) for a in range(52) for b in range(a + 1, 52)]


COMBOS = combo_index()
COMBO_POS = {c: i for i, c in enumerate(COMBOS)}


def combo_string(c1, c2):
    """Higher card id first, like postflop-solver's holes_to_strings."""
    return card_name(max(c1, c2)) + card_name(min(c1, c2))


def parse_combo(s):
    a, b = card_id(s[:2]), card_id(s[2:])
    return (min(a, b), max(a, b))


def _bits(flags):
    out = bytearray((len(flags) + 7) // 8)
    for i, f in enumerate(flags):
        if f:
            out[i >> 3] |= 1 << (i & 7)
    return bytes(out)


def _u8(x):
    return max(0, min(255, int(round(x * 255))))


def _quantize(strategy):
    """A strategy as whole 255ths that add up to 255: each action rounded down, then the units
    left over go to the actions that lost the most. An action the solver never takes stays at 0,
    which it wouldn't if the last action simply got whatever the others left."""
    total = sum(strategy)
    scaled = [max(0.0, s) * 255 / total if total > 0 else 255 / len(strategy) for s in strategy]
    units = [int(x) for x in scaled]
    left = 255 - sum(units)
    for i in sorted(range(len(units)), key=lambda i: (units[i] - scaled[i], i))[:left]:
        units[i] += 1
    return units


def pack(sol, spot_id=None, stamp=None):
    """The packed bytes for a pt-solver JSON solve. `stamp` (build_library.stamp_of) records what
    the solve was made from, so a later change to the spot shows the file is out of date."""
    players = ("oop", "ip")
    combos = {p: [parse_combo(s) for s in sol["hands"][p]] for p in players}
    for p in players:
        if combos[p] != sorted(combos[p]):
            raise ValueError(f"{p}'s combos aren't in postflop-solver's order")
    max_ev = max((abs(v) for n in sol["nodes"] for row in n["hands"] if row for v in row[1 + len(n["actions"]):1 + 2 * len(n["actions"])]), default=1.0)
    ev_scale = 0.01
    while max_ev / ev_scale > 32000:
        ev_scale *= 2
    body = bytearray()
    for p in players:
        present = set(combos[p])
        body += _bits([c in present for c in COMBOS])
        weights = sol["weights"][p]
        body += struct.pack(f"<{len(weights)}H", *[max(0, min(65535, int(round(w * 65535)))) for w in weights])
    nodes = []
    for n in sol["nodes"]:
        k = len(n["actions"])
        rows = n["hands"]
        have = [r for r in rows if r]
        body += _bits([bool(r) for r in rows])
        units = [_quantize(r[1:1 + k]) for r in have]
        for a in range(k - 1):
            body += bytes(u[a] for u in units)
        for a in range(k):
            body += struct.pack(f"<{len(have)}h", *[max(-32768, min(32767, int(round(r[1 + k + a] / ev_scale)))) for r in have])
        body += bytes(_u8(r[1 + 2 * k]) for r in have)
        nodes.append({
            "path": n["path"],
            "player": n["player"],
            "pot_bb": n["pot_bb"],
            "to_call_bb": n["to_call_bb"],
            "actions": n["actions"],
            "equity": n.get("equity"),
            "ev_bb": n.get("ev_bb"),
            "n": len(have),
        })
    turns = []
    for t in sol.get("turns", []):
        cards = []
        for c in t["cards"]:
            if any(v is None for v in (*c["freq"], *c["equity"], *c["ev_bb"])):
                continue  # one range has no hands left with this card: it can't come on this line
            entry = {"card": c["card"], "freq": [round(f, 3) for f in c["freq"]],
                     "equity": [round(e, 3) for e in c["equity"]], "ev_bb": [round(v, 2) for v in c["ev_bb"]]}
            if "actions" in c:
                entry["actions"] = c["actions"]
            cards.append(entry)
        if cards:  # no turn card at all: nobody gets to this line
            turns.append({**t, "cards": cards})
    header = {
        "spot": spot_id or sol["spot"],
        "flop": sol["flop"],
        "pot_bb": sol["pot_bb"],
        "stack_bb": sol["stack_bb"],
        "exploitability_pct": sol["exploitability_pct"],
        "iterations": sol.get("iterations"),
        "solve_seconds": sol.get("solve_seconds"),
        "ev_scale": ev_scale,
        "hands": {p: len(combos[p]) for p in players},
        "nodes": nodes,
        "turns": turns,
    }
    if stamp:
        header["stamp"] = stamp
    head = json.dumps(header, separators=(",", ":")).encode()
    return gzip.compress(MAGIC + struct.pack("<I", len(head)) + head + bytes(body), compresslevel=9, mtime=0)


def read_header(data):
    """Only the header of packed bytes: the solve's facts, the nodes' actions and the turn reports."""
    raw = gzip.decompress(data)
    if raw[:4] != MAGIC:
        raise ValueError("not a library file")
    (hlen,) = struct.unpack_from("<I", raw, 4)
    return json.loads(raw[8:8 + hlen])


def unpack(data):
    """Reads packed bytes back into pt-solver's JSON shape (reach worked out, rounded)."""
    raw = gzip.decompress(data)
    if raw[:4] != MAGIC:
        raise ValueError("not a library file")
    (hlen,) = struct.unpack_from("<I", raw, 4)
    header = json.loads(raw[8:8 + hlen])
    pos = 8 + hlen

    def bits(n):
        nonlocal pos
        size = (n + 7) // 8
        chunk = raw[pos:pos + size]
        pos += size
        return [bool(chunk[i >> 3] >> (i & 7) & 1) for i in range(n)]

    players = ("oop", "ip")
    combos, weights = {}, {}
    for p in players:
        mask = bits(len(COMBOS))
        combos[p] = [COMBOS[i] for i, m in enumerate(mask) if m]
        n = len(combos[p])
        weights[p] = [w / 65535 for w in struct.unpack_from(f"<{n}H", raw, pos)]
        pos += 2 * n
    ev_scale = header["ev_scale"]
    labels = {}
    reach = {(): {p: list(weights[p]) for p in players}}
    nodes = []
    for meta in header["nodes"]:
        p = meta["player"]
        k = len(meta["actions"])
        n_all = len(combos[p])
        have = bits(n_all)
        m = sum(have)
        units = []
        for _ in range(k - 1):
            units.append(list(raw[pos:pos + m]))
            pos += m
        units.append([max(0, 255 - sum(u[i] for u in units)) for i in range(m)])
        cols = [[b / 255 for b in u] for u in units]
        evs = []
        for _ in range(k):
            evs.append([v * ev_scale for v in struct.unpack_from(f"<{m}h", raw, pos)])
            pos += 2 * m
        eq = [b / 255 for b in raw[pos:pos + m]]
        pos += m
        path = tuple(meta["path"])
        r = reach[path][p]
        rows, j = [], 0
        for i in range(n_all):
            if not have[i]:
                rows.append(None)
                continue
            rows.append([round(r[i], 4)] + [round(c[j], 4) for c in cols] + [round(e[j], 2) for e in evs] + [round(eq[j], 3)])
            j += 1
        # Reach after each action, for the nodes below.
        node_labels = [_label(a) for a in meta["actions"]]
        labels[path] = node_labels
        full = {i: jj for jj, i in enumerate(ii for ii in range(n_all) if have[ii])}
        for a, label in enumerate(node_labels):
            child = dict(reach[path])
            child[p] = [r[i] * (cols[a][full[i]] if i in full else 0.0) for i in range(n_all)]
            reach[path + (label,)] = child
        nodes.append({**{k2: v for k2, v in meta.items() if k2 != "n"}, "hands": rows})
    sol = {k: v for k, v in header.items() if k not in ("nodes", "hands", "ev_scale")}
    sol["hands"] = {p: [combo_string(*c) for c in combos[p]] for p in players}
    sol["weights"] = weights
    sol["nodes"] = nodes
    return sol


def _label(a):
    """Must match action_label in solver/src/lib.rs and actionLabel in web/js/data.js."""
    t = a["type"]
    if t == "fold":
        return "Fold"
    if t == "check":
        return "Check"
    if t == "call":
        return "Call"
    if t == "bet":
        return f"Bet {a['pct']}%"
    if t == "raise":
        to = a["to_bb"]
        return f"Raise {float(to):.1f}bb" if float(to).is_integer() else f"Raise {to}bb"
    if t == "allin":
        return "All-in"
    return "?"
