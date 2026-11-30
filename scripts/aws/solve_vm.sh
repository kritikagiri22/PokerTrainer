#!/usr/bin/env bash
# User data of an AWS library VM (.github/workflows/aws-library.yml starts them, with the job's
# settings written above this script: RUN BUCKET REGION SPOTS HOURS MAX REPO REF NAME).
# Solves its spots with scripts/build_library.py, copies the packed files to the run's S3 folder
# every few minutes (a spot VM can be taken back at any time, and whatever was copied is kept),
# and shuts down when it's done; the VM is set to be deleted when it shuts down.
set -u
export HOME=${HOME:-/root} PATH=$PATH:/snap/bin
# Whatever happens, the VM goes away half an hour after its budget (scripts/gcloud/budget.py
# counts on it).
shutdown -h "+$(python3 -c "print(int(($HOURS + 0.5) * 60))")"
OUT="s3://$BUCKET/runs/$RUN"
WORK=/var/tmp/library
START=$(date +%s)
export AWS_DEFAULT_REGION=$REGION AWS_REGION=$REGION
log() {
  echo "$(date -u +%FT%TZ) $*" | tee -a "$WORK.log"
  aws s3 cp --quiet "$WORK.log" "$OUT/logs/$NAME.log" 2>/dev/null
}
# The VM's running time so far, which the collect job turns into what the run really cost.
usage() { echo "{\"start\": $START, \"end\": $(date +%s)}" | aws s3 cp --quiet - "$OUT/usage/$NAME.json"; }
done_() { log "$1"; usage; shutdown -h now; exit 0; }

mkdir -p "$WORK" && cd "$WORK" || done_ "no work folder"
for i in 1 2 3 4 5; do command -v aws > /dev/null && break; snap install aws-cli --classic > /dev/null 2>&1 || sleep 10; done
usage
log "starting: $SPOTS"
git clone -q --depth 1 -b "$REF" "https://github.com/$REPO" app || done_ "couldn't clone $REPO@$REF"
# Only this VM's spots of the library, so it knows which flops are solved already.
git clone -q --depth 1 --filter=blob:none --sparse -b library-data "https://github.com/$REPO" data || done_ "couldn't clone library-data"
(cd data && git sparse-checkout set --no-cone $(for s in $SPOTS; do echo "/$s/"; done) /index.json)
mkdir -p app/solver/target/release
aws s3 cp --quiet "$OUT/pt-solver" app/solver/target/release/pt-solver || done_ "no pt-solver in $OUT"
chmod +x app/solver/target/release/pt-solver

sync() {
  for s in $SPOTS; do [ -d "data/$s" ] && aws s3 sync --quiet "data/$s" "$OUT/data/$s"; done
  aws s3 cp --quiet "$WORK.log" "$OUT/logs/$NAME.log" 2>/dev/null
  usage
}
( while sleep 300; do sync; done ) &
SYNCER=$!

cd app && python3 scripts/build_library.py --spots $SPOTS --hours "$HOURS" ${MAX:+--max-flops $MAX} \
  --no-index --library ../data --masters "$WORK/masters" >> "$WORK.log" 2>&1
STATUS=$?
cd ..
kill "$SYNCER" 2>/dev/null
sync
done_ "finished (build_library exit $STATUS)"
