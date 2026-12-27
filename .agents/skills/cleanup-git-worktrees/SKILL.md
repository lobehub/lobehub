---
name: cleanup-git-worktrees
description: 'Use for stale-worktree, Git registration and branch audits. Managed removal uses the repo lifecycle.'
---

# Cleanup Git Worktrees

Use the bundled script to make classification deterministic. Treat cleanup as a destructive action: audit first, show the exact candidates grouped by why they are deletable, and obtain one explicit approval before applying deletion unless the user's current request already names the exact targets. Aim for a single approval round-trip, not a per-item Q\&A.

## Workflow

1. Run the audit from any worktree in the repository:

   ```bash
   bash .agents/skills/cleanup-git-worktrees/scripts/cleanup.sh audit --fetch --gh --stale-days 15 --base origin/canary
   ```

   - `--fetch`: prune the remote first. Omit only when offline and say so.
   - `--gh`: look up each branch's PR (number, state, head SHA, `mergedAt`) with the `gh` CLI. Use when `gh` is authenticated. A missing upstream alone cannot prove a merge. The script prefetches the latest 3000 PRs in one call and only queries older branches one by one; a full audit of \~300 entries still takes minutes, so run it in the background.
   - `--stale-days N`: mark clean branches idle longer than N days with nothing unpushed as `candidate-stale`. The repository default the user has approved is 15 days.
   - `--noise REGEX`: untracked paths that never count as dirt (default `node_modules|\.goal-tracing/`).
   - `--scratch REGEX`: untracked local scratch that never counts as dirt (default: `*.probe.test.ts(x)`, `*.png`, `pr-body*.md`, `.records*`). The `noise` column includes untracked noise, scratch and tracked changes that match the base in their only modified layer (index or worktree). These are removed with `--force`. Mixed staged/unstaged changes, conflicts, renames and copies count as dirty.

2. Interpret classifications:

   | Classification                | Meaning                                                                        | Action                                 |
   | ----------------------------- | ------------------------------------------------------------------------------ | -------------------------------------- |
   | `protected-branch`            | `main`, `canary`, or the base ref                                              | never                                  |
   | `protect-current`             | the worktree running the command                                               | never                                  |
   | `protect-main`                | the repository's main worktree                                                 | never                                  |
   | `review-pr-done-dirty`        | PR MERGED/CLOSED but the tree has real (non-scratch) edits                     | keep and report the edits for approval |
   | `protect-dirty`               | real dirt and no merged/closed PR                                              | keep; list the files                   |
   | `candidate-merged`            | tip is an ancestor of the base                                                 | delete                                 |
   | `candidate-pr-merged`         | PR state MERGED and local tip == PR head SHA                                   | delete                                 |
   | `candidate-pr-merged-history` | PR MERGED and local tip is an ancestor of the original PR head                 | delete                                 |
   | `candidate-pr-merged-pushed`  | PR MERGED and all local commits are on a remote ref, even those outside the PR | delete after flagging unmerged work    |
   | `candidate-pr-closed`         | PR CLOSED and tip == PR head or nothing unpushed                               | delete                                 |
   | `candidate-gone`              | upstream pruned and nothing unpushed                                           | delete after confirming PR state       |
   | `candidate-stale`             | older than `--stale-days`, clean, nothing unpushed                             | delete                                 |
   | `review-pr-merged-ahead`      | PR merged but inclusion of local-only commits is unproven                      | inspect those commits (below)          |
   | `review-gone-unpushed`        | upstream pruned but local-only commits exist                                   | keep; deleting loses work              |
   | `review-no-upstream`          | no upstream, not merged                                                        | keep unless the user names it          |
   | `review-detached`             | detached HEAD worktree                                                         | keep; show its dirty files             |
   | `broken-registration(...)`    | registration whose gitdir is gone                                              | see below                              |
   | `active`                      | everything else                                                                | keep                                   |

   Columns worth reading: `dirty` (real dirt), `noise` (disposable: noise, scratch, base-equal files), `age_days`, `unpushed` (commits no remote ref reaches), `pr` / `pr_state` / `tip_eq_pr`, `after_merge` (commits outside the base newer than `mergedAt`, for diagnosis only). A local commit can predate the merge without having been pushed.

3. Present one compact table split into three groups: deletable now (all `candidate-*`), needs a manual check (`review-*`), and protected. Keep `candidate-merged` separate from `candidate-gone`, and never describe `[gone]` alone as proof of merge.

4. After approval, use the repository's worktree lifecycle workflow when it manages services or other resources alongside a checkout; the Git-only script does not tear those down. For plain Git worktrees, pass exact branch names and the same classification flags used for the audit:

   ```bash
   bash .agents/skills/cleanup-git-worktrees/scripts/cleanup.sh clean \
     --gh --stale-days 15 --base origin/canary \
     --branch feat/example \
     --branch fix/example \
     --apply
   ```

   For a batch, write the branch names one per line and pass `--branches-file <path>`. Do not build `--branch` lists in a shell variable: the interactive shell is zsh, which passes an unquoted `$args` as one argument.

   Without `--apply`, cleanup is a dry run. The script re-classifies every target immediately before deletion. It skips, with a `REFUSED` line on stderr, anything that is not `candidate-*` and any worktree a live process uses as its cwd (another session may be working there); the rest of the batch continues. Worktrees whose only dirt is disposable are removed with `git worktree remove --force`; everything else uses the plain, refusing form.

   Removing a worktree that still holds `node_modules` takes one to two minutes each, so a batch of 100 runs for hours, longer than a background task's time limit. A time limit kills the run mid-removal and leaves a half-deleted directory. Launch large batches detached and poll the log:

   ```bash
   nohup bash .agents/skills/cleanup-git-worktrees/scripts/cleanup.sh clean \
     --gh --stale-days 15 --base origin/canary --branches-file /tmp/<unique>-targets.txt --apply \
     > /tmp/<unique>-clean.log 2>&1 < /dev/null & disown
   ```

5. Run the audit again and report:

   - removed worktrees and branches, with the SHA each branch pointed at (save the script output, as branch deletion also removes its reflog);
   - retained dirty / unpushed / detached targets and why;
   - remaining worktree and local-branch counts;
   - any partial deletion or Git error.

## Proving a merge

A squash may leave the original commits off the base. Check the local tip against the **original merged PR head**. An exact match or a successful `git merge-base --is-ancestor refs/heads/<branch> <pr-head>` proves inclusion in that PR. Commit dates and subject matches cannot establish inclusion.

For `review-pr-merged-ahead`, inspect `git log --oneline refs/heads/<branch> --not origin/canary --remotes=origin`. If the PR head is available, compare its history with the local branch. If it is missing or the histories diverge, keep any unaccounted-for local work for review. A zero `unpushed` count establishes remote reachability only.

## Broken registrations

`git worktree list --porcelain` marks an entry `prunable` when its gitdir file points nowhere (typically after a partial removal). The audit reports these as `broken-registration(directory-present|missing; reason)` instead of crashing on them.

- `git worktree prune` drops only the registration. It never touches the directory or the branch, so it is safe to run before re-auditing.
- A leftover directory has no `.git`, so its dirty state cannot be checked. Show its size and file count and ask before deleting it with `rm -rf`; that is the one place recursive deletion is acceptable, and only on a path the user named.

## Safety rules

- A merged or closed PR alone cannot justify discarding local edits or unpublished commits. Report the exact files and commits for `review-*`. Keep them unless the user explicitly authorizes discarding that work. The script refuses these targets.
- A failed Git status check stops cleanup. Inspect the error and re-audit before retrying.
- Never use recursive deletion on a registered worktree. If Git partially removes a directory, stop and inspect the exact path before deciding how to recover.
- Never delete `main`, `canary`, or the base branch.
- Preserve unrelated user changes and concurrent worktrees. The user's other sessions may be working in them.
- The repo is a partial clone. Probing an object that is not local (an old PR head via `git cat-file`, `git log <pr-head>..`) silently fetches it from the remote, which turns a loop over 30 branches into tens of minutes. Export `GIT_NO_LAZY_FETCH=1` in ad-hoc loops, as the script does.
- When writing ad-hoc verification loops, run them under `bash`, not the interactive `zsh`: zsh does not word-split `$var` in `for`/argument positions, so file lists collapse into one argument and checks silently pass.

## Script

Use `scripts/cleanup.sh` for both audit and cleanup. Run `bash .agents/skills/cleanup-git-worktrees/scripts/cleanup.test.sh` to exercise the classifications in a disposable local repository.
