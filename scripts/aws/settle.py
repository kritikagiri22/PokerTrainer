#!/usr/bin/env python3
"""Replaces an AWS run's worst case in the spending ledger with what its VMs really ran.

    python3 scripts/aws/settle.py RUN_FILE USAGE_DIR SPENT_JSON RUN_ID

scripts/gcloud/budget.py books every run at its worst case (every VM to its limit) before it
starts. Each AWS VM writes its start and latest time to usage/<vm>.json every five minutes, so once
the VMs are gone the run is booked again at (end - start + 10 minutes) x price_per_hour per VM,
still above the bill (the spot price is under price_per_hour, which is the most the VMs may cost).
A VM that never wrote its usage keeps its share of the worst case.
"""
import json
import sys
from pathlib import Path

run_file, usage_dir, spent_file, run_id = sys.argv[1:5]
run = json.load(open(run_file))
spent = json.load(open(spent_file))
price = float(run.get("price_per_hour", 0.2))
booked = spent["runs"].get(run_id)
if booked is None:
    print(f"{run_id} isn't in the ledger")
    sys.exit(0)
files = sorted(Path(usage_dir).glob("*.json")) if Path(usage_dir).is_dir() else []
vms = int(spent.get("vms", {}).get(run_id, len(files)) or len(files))
hours = 0.0
for f in files:
    u = json.loads(f.read_text())
    hours += (u["end"] - u["start"]) / 3600 + 10 / 60
missing = max(0, vms - len(files))
worst_each = booked / vms if vms else 0
cost = round(hours * price + missing * worst_each, 2)
spent["runs"][run_id] = min(booked, cost)
json.dump(spent, open(spent_file, "w"), indent=1)
print(f"{run_id}: {len(files)} VMs ran {hours:.1f} h, booked ${booked:.2f}, now ${spent['runs'][run_id]:.2f}; "
      f"all runs ${sum(spent['runs'].values()):.2f}")
