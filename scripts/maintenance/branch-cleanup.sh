#!/usr/bin/env bash
# One-off GitHub branch cleanup (19 December 2026). Dry run by default.
#
#   scripts/maintenance/branch-cleanup.sh            # show what would happen
#   scripts/maintenance/branch-cleanup.sh --execute  # do it
#
# 1. Tags every remote codex/* branch tip as archive/codex/<name> and main as
#    archive/main-v1.2, then pushes the tags. Every commit stays recoverable:
#      git checkout -b <name> archive/codex/<name>
# 2. Fast-forwards main to the consolidated line (refuses if that is not a
#    fast-forward).
# 3. Deletes the remote codex/* branches.
#
# Deleting a remote branch does not touch local checkouts, worktrees or running
# services on this Mac. Delete this script after use.
set -euo pipefail
LINE=${LINE:-claude/sleepy-wright-pwtdo7}
run(){ if [[ ${1:-} == --execute ]]; then shift; echo "+ $*"; "$@"; else shift; echo "would run: $*"; fi; }
mode=${1:-}
git fetch --prune origin
git merge-base --is-ancestor origin/main "origin/$LINE" || { echo "main is not an ancestor of $LINE; stopping" >&2; exit 1; }
branches=$(git for-each-ref --format='%(refname:lstrip=3)' 'refs/remotes/origin/codex/')
echo "$(echo "$branches" | wc -w | tr -d ' ') codex branches"
run "$mode" git tag -f archive/main-v1.2 origin/main
for b in $branches; do run "$mode" git tag -f "archive/codex/${b#codex/}" "origin/$b"; done
run "$mode" git push origin 'refs/tags/archive/*:refs/tags/archive/*'
run "$mode" git push origin "origin/$LINE:refs/heads/main"
for b in $branches; do run "$mode" git push origin --delete "$b"; done
echo "Done. Next: rename $LINE if you like (e.g. keep main as the only long-lived branch)."
