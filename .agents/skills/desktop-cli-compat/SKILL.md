---
name: desktop-cli-compat
description: 'Use when changing what LobeHub Desktop passes to its embedded `lh` CLI or reads back (argv, env, files, stdin, stdout), raising the CLI engines.node, or editing CLI_HOST_API, HOST_API or minHostApi. Decides whether the desktop/CLI host API must be raised.'
---

# Desktop and Embedded CLI Compatibility

The desktop's embedded `lh` updates over the air, on its own. Every CLI release from `canary` reaches all desktop channels, so a new CLI runs under desktops that are weeks old. The host API number keeps a CLI away from desktops it cannot run on.

## What Counts As The Contract

A change to any of these, on either side, needs the decision below. Paths without a root are under `apps/desktop/src/main/`.

- `lh hetero exec`: argv and stdin in `spawnLhHeteroExec` (`controllers/HeterogeneousAgentImpl.ts`), env in `modules/heterogeneousAgent/lhHeteroExecEnv.ts`
- `lh device exec-serve`: the stdin frame in `services/gatewayExecSession.ts`
- `lh connect capabilities`: the stdout JSON read by `services/gatewaySystemInfo.ts`
- `lh file upload --json id,url`: the output read by `services/remoteFileUploadSrv.ts`
- `lh skill status | push | pull | link | unlink | remove | sync --json`: the argv and output in `services/skillSyncSrv.ts`
- `modules/cliEmbedding/` and `controllers/CliCtr.ts`: the env vars, the app sign-in file, the node-pty path, the wrapper and the generated entry
- `check-request` and `last-check.json` in the CLI OTA root (`apps/cli/src/utils/desktopCliOta.ts`)

## The Two Numbers

| Number           | Meaning                                | Where                                                                                                                                     |
| ---------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Host API         | What this desktop provides             | `CLI_HOST_API` in `apps/desktop/src/main/core/infrastructure/cliOta/manifest.ts` and `HOST_API` in `apps/desktop/scripts/buildCliOta.mjs` |
| Minimum host API | The oldest desktop this CLI can run on | `DEFAULT_MIN_HOST_API` in `apps/desktop/scripts/buildCliOta.mjs`                                                                          |

Each desktop polls `<channel>/cli/host-<n>/latest.json` for its own host API. A release is written to every feed from the minimum up to the host API.

## Which One To Raise

1. **The contract does not change:** neither.
2. **The desktop provides something new:** raise the host API, in both files. Keep the minimum, and make the CLI work without the new thing, so older desktops keep updating.
3. **The CLI cannot work without the new thing, or drops or changes something an older desktop still uses:** raise the minimum to the first host API whose desktop is ready for it, **in the same PR as the CLI change**. Merging publishes the CLI at once, so a later PR is too late.
4. **`engines.node` in `apps/cli/package.json` goes above the Node of an older supported desktop's Electron:** raise both. The Node floor reaches the manifest by itself but does not pick the feed, so without this the release replaces the last one those desktops could install.

Prefer 2 and leave time before 3. Raising the minimum freezes older desktops on their last compatible CLI until the user updates the app.

## Before You Finish

- A test in `core/infrastructure/cliOta/__tests__/CliUpdateManager.int.test.ts` fails when the two host API constants differ. **Nothing detects a contract change that raised no number**, so state the decision in the PR description.
- Raising the host API drops the installed OTA version: that desktop runs its bundled CLI until the next check (up to a day on stable).
- An older feed has no automated way to get a fix. Release CLI only runs on `canary`, so a fix means building, signing and uploading by hand from the older source, with a version above the one in that feed.
