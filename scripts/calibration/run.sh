#!/usr/bin/env bash
# Solves calibration spots on a set of flops with pt-solver, for fit_realization.py.
# Usage: scripts/calibration/run.sh OUT_DIR [SPOT ...]   (from the repository root, after building solver/)
# With no spots it solves all of them. FLOPS="AhKc5d Ks7d2c" picks other flops; solved flops are skipped.
set -euo pipefail
out=${1:?usage: run.sh OUT_DIR [SPOT ...]}
shift
here=$(dirname "$0")
bin=solver/target/release/pt-solver
flops=${FLOPS:-"AhKc5d As7d2c Ah8h3h Ks7d2c KhQdTs Qh9c4d Jd8c3s Td9d6h 8c7c5d 7h7c2d 6s4d2h 9s6s3s"}
spots=("$@")
if [ ${#spots[@]} -eq 0 ]; then
  spots=(btn_vs_bb_srp co_vs_bb_srp bb_vs_btn_3bp btn_vs_co_3bp co_vs_btn_srp sb_vs_bb_srp
         bb_vs_btn_3bp_chart sb_vs_btn_3bp_chart bb_vs_sb_3bp_chart btn_vs_bb_srp_chart sb_vs_bb_srp_chart)
fi
for spot in "${spots[@]}"; do
  mkdir -p "$out/$spot"
  for flop in $flops; do
    [ -s "$out/$spot/$flop.json" ] && continue
    "$bin" --spot "$here/$spot.json" --flop "$flop" --out "$out/$spot/$flop.json" --accuracy 1.0 --iters 400
  done
done
