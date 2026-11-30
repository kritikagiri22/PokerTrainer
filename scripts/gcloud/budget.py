#!/usr/bin/env python3
"""The spending cap of cloud library runs (Google Cloud, and AWS with scripts/aws/settle.py).

    python3 scripts/gcloud/budget.py RUN_FILE SHARDS_JSON SPENT_JSON RUN_ID

A run's worst case is every VM running until Google stops it, half an hour past its budget:
VMs x (hours + 0.5) x price_per_hour. SPENT_JSON keeps the worst case of every run so far. If this
run's worst case fits in budget_usd with them, it's added to SPENT_JSON; if not, the script fails
and no VM starts. Worst cases only ever overstate the bill (the VMs delete themselves when their
spots are done, and the price is set above Google's), so the real spend stays under the cap.
"""
import json
import sys

run_file, shards_file, spent_file, run_id = sys.argv[1:5]
run = json.load(open(run_file))
shards = json.load(open(shards_file))
spent = json.load(open(spent_file))
budget = float(run.get("budget_usd", 0))
price = float(run.get("price_per_hour", 0.15))
hours = float(run.get("hours", 5)) + 0.5
worst = round(len(shards) * hours * price, 2)
before = round(sum(spent["runs"].values()), 2)
print(f"{len(shards)} VMs x {hours} h x ${price}/h: at most ${worst:.2f}; earlier runs at most "
      f"${before:.2f}; budget ${budget:.2f}")
if not shards:
    print("nothing to solve")
    sys.exit(0)
if before + worst > budget:
    print(f"::error::This run could take the total to ${before + worst:.2f}, over the ${budget:.2f} "
          f"budget. Use fewer VMs or hours, or raise budget_usd in {run_file}.")
    sys.exit(1)
spent["runs"][run_id] = worst
spent.setdefault("vms", {})[run_id] = len(shards)
json.dump(spent, open(spent_file, "w"), indent=1)
