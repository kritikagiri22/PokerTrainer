#!/usr/bin/env bash
# Startup script of a Google Cloud library VM (.github/workflows/gcloud-library.yml starts them).
# Reads its job from the instance metadata, solves its spots with scripts/build_library.py,
# copies the packed files to the run's Cloud Storage folder every few minutes (a spot VM can be
# stopped at any time, and whatever was copied is kept), and deletes itself when it's done.
set -u
meta() { curl -sf -H "Metadata-Flavor: Google" "http://metadata.google.internal/computeMetadata/v1/instance/$1"; }
attr() { meta "attributes/$1"; }
NAME=$(meta name)
ZONE=$(meta zone | sed 's|.*/||')
RUN=$(attr run); BUCKET=$(attr bucket); SPOTS=$(attr spots); HOURS=$(attr hours)
MAX=$(attr max_flops || true); REPO=$(attr repo); REF=$(attr ref)
OUT="gs://$BUCKET/runs/$RUN"
WORK=/var/tmp/library
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$WORK.log"; gcloud storage cp -q "$WORK.log" "$OUT/logs/$NAME.log" 2>/dev/null; }
done_() { log "$1"; gcloud compute instances delete "$NAME" --zone "$ZONE" --quiet; exit 0; }

mkdir -p "$WORK" && cd "$WORK" || done_ "no work folder"
log "starting: $SPOTS"
git clone -q --depth 1 -b "$REF" "https://github.com/$REPO" app || done_ "couldn't clone $REPO@$REF"
# Only this VM's spots of the library, so it knows which flops are solved already.
git clone -q --depth 1 --filter=blob:none --sparse -b library-data "https://github.com/$REPO" data || done_ "couldn't clone library-data"
(cd data && git sparse-checkout set --no-cone $(for s in $SPOTS; do echo "/$s/"; done) /index.json)
mkdir -p app/solver/target/release
gcloud storage cp -q "$OUT/pt-solver" app/solver/target/release/pt-solver || done_ "no pt-solver in $OUT"
chmod +x app/solver/target/release/pt-solver

sync() {
  for s in $SPOTS; do [ -d "data/$s" ] && gcloud storage rsync -q -r "data/$s" "$OUT/data/$s"; done
  gcloud storage cp -q "$WORK.log" "$OUT/logs/$NAME.log" 2>/dev/null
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
