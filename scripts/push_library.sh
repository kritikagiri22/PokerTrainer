#!/usr/bin/env bash
# Commits some paths of a library-data checkout and pushes them, retrying when another machine
# pushed first. Machines write different paths (one spot each, or the index), so a retry only has
# to move this commit onto the newest branch tip:
#
#     scripts/push_library.sh DATA_DIR "message" PATH...
set -u
dir=$1; msg=$2; shift 2
cd "$dir" || exit 1
git config user.name poshakpathak
git config user.email 38040730+poshakpathak@users.noreply.github.com
for attempt in 1 2 3 4 5 6 7 8; do
  git add -A -- "$@" 2>/dev/null
  if git diff --cached --quiet; then
    echo "nothing new to push"
    exit 0
  fi
  git commit -q -m "$msg" && git push -q origin HEAD:library-data && { echo "pushed: $msg"; exit 0; }
  sleep $((attempt * 5 + RANDOM % 10))
  # Someone else pushed first: start again from their tip, keeping these files.
  git fetch -q --depth=1 origin library-data && git reset -q --mixed FETCH_HEAD
done
echo "couldn't push after 8 tries" >&2
exit 1
