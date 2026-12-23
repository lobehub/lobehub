#!/usr/bin/env bash
# Exercise audit and clean (dry run) in a private repo, without network access.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cleanup.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.org
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.org
export GIT_AUTHOR_DATE=2025-01-01T00:00:00Z GIT_COMMITTER_DATE=2025-01-01T00:00:00Z

git init -q -b canary "$tmp/repo"
cd "$tmp/repo"
printf 'base\n' >file
cp file 中文.txt
cp file 'literal[1]'
cp file $'line\nbreak'
git add .
git commit -qm base
git update-ref refs/remotes/origin/canary HEAD

for branch in quoted special staged ordinary rename scratch stale topic busy pushed; do
  git worktree add -q -b "$branch" "$tmp/$branch"
done
printf 'changed\n' >"$tmp/quoted/中文.txt"
for file in 'literal[1]' $'line\nbreak'; do
  printf 'changed\n' >"$tmp/special/$file"
done
printf 'staged only\n' >"$tmp/staged/file"
git -C "$tmp/staged" add file
printf 'changed\n' >"$tmp/ordinary/file"
git -C "$tmp/rename" mv file renamed
touch "$tmp/scratch/example.probe.test.ts"

# The branch is behind, but this unstaged edit really does match the base.
printf 'new base\n' >file
git commit -qam advance
git update-ref refs/remotes/origin/canary HEAD
cp file "$tmp/stale/file"
cp file "$tmp/staged/file"

# Simulate a squash merge. Only the first two commits were on the PR, even
# though all three commits predate mergedAt. A missing head proves nothing.
git -C "$tmp/topic" commit --allow-empty -qm first
git branch earlier topic
git -C "$tmp/topic" commit --allow-empty -qm published
git branch exact topic
git -C "$tmp/topic" commit --allow-empty -qm 'local only'
git branch unknown topic
git -C "$tmp/pushed" commit --allow-empty -qm 'also on remote'
git update-ref refs/remotes/origin/pushed refs/heads/pushed
# Tags must not shadow either a checked-out branch or a branch without a tree.
git tag pushed canary
git tag unknown canary
mkdir "$tmp/bin"
PR_HEAD=$(git rev-parse exact)
export PR_HEAD
cat >"$tmp/bin/gh" <<'SH'
#!/usr/bin/env bash
[[ " $* " != *' --head '* ]] || exit 0
for branch in earlier exact topic pushed; do
  printf '%s\t1\tMERGED\t%s\t2025-01-02T00:00:00Z\n' "$branch" "$PR_HEAD"
done
printf 'unknown\t2\tMERGED\t%040d\t2025-01-02T00:00:00Z\n' 1
SH
BUSY_PATH=$(cd "$tmp/busy" && pwd -P)
export BUSY_PATH
cat >"$tmp/bin/lsof" <<'SH'
#!/bin/sh
printf 'n%s/subdir\n' "$BUSY_PATH"
# Give an early-exiting reader enough output to cause SIGPIPE with pipefail.
awk 'BEGIN { for (i = 0; i < 10000; i++) print "n/another/worktree" }'
SH
chmod +x "$tmp/bin/gh" "$tmp/bin/lsof"
export PATH="$tmp/bin:$PATH"

audit=$(bash "$script" audit --gh)
failures=0
expect_row() {
  local actual
  actual=$(awk -F '\t' -v b="$1" '$3 == b {print $4, $5, $NF}' <<<"$audit")
  if [[ "$actual" != "$2" ]]; then
    printf 'FAIL %s: expected "%s", got "%s"\n' "$1" "$2" "$actual" >&2
    failures=$((failures + 1))
  fi
}

expect_row quoted '1 0 protect-dirty'
expect_row special '2 0 protect-dirty'
expect_row staged '1 0 protect-dirty'
expect_row ordinary '1 0 protect-dirty'
expect_row rename '1 0 protect-dirty'
expect_row scratch '0 1 candidate-merged'
expect_row stale '0 1 candidate-merged'
expect_row earlier '0 0 candidate-pr-merged-history'
expect_row exact '0 0 candidate-pr-merged'
expect_row topic '0 0 review-pr-merged-ahead'
expect_row unknown '0 0 review-pr-merged-ahead'
expect_row pushed '0 0 candidate-pr-merged-pushed'

dry_run=$(bash "$script" clean --gh --branch quoted --branch staged --branch topic --branch scratch --branch busy 2>&1)
if [[ $(awk -F '\t' '$1=="DRY-RUN" {print $2}' <<<"$dry_run") != scratch ]] ||
   [[ $(grep -c '^REFUSED' <<<"$dry_run") != 4 ]] ||
   ! grep -q $'^REFUSED\tbusy\tin-use' <<<"$dry_run"; then
  printf 'FAIL unsafe dry run:\n%s\n' "$dry_run" >&2
  failures=$((failures + 1))
fi

# Shadow the base separately so it cannot mask the staged and unstaged cases.
git tag origin/canary refs/heads/topic
if ! bash "$script" clean --branch topic 2>&1 | grep $'^REFUSED\ttopic\t' >/dev/null; then
  echo 'FAIL a tag shadowed the base ref' >&2
  failures=$((failures + 1))
fi

# An unreadable status must never be interpreted as an empty worktree.
REAL_GIT=$(command -v git)
export REAL_GIT
cat >"$tmp/bin/git" <<'SH'
#!/bin/sh
case " $* " in *" status "*) exit 1 ;; esac
exec "$REAL_GIT" "$@"
SH
chmod +x "$tmp/bin/git"
if bash "$script" clean --branch ordinary >"$tmp/out" 2>&1 || grep -q '^DRY-RUN' "$tmp/out"; then
  echo 'FAIL offered to remove a worktree whose status failed' >&2
  failures=$((failures + 1))
fi

((failures == 0)) || exit 1
echo 'cleanup audit and dry-run checks passed'
