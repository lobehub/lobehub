# CLI Positional-Argument vs Subcommand-Group Conflicts

- **Date:** 2026-12-15
- **Commit / Permalink:** `refactor/cli-command-naming` (base `21b5abeeb4`)
- **Files / Lines:** `apps/cli/src/commands/deviceGrant.ts#L38-L114`, `apps/cli/src/commands/widget.ts#L280-L360`, `apps/cli/src/commands/goal/objective.ts#L290-L347`, `apps/cli/src/commands/notify.ts#L7-L30`
- **Friction Type:** `api-smell`

## Observation

Several flat CLI command pairs cannot be nested into `<resource> <sub-resource> <action>` without breaking existing positional syntax:

- `lh device grant <deviceId> <userId>` / `revoke` / `grants` (converting `device grant` into a group breaks `device grant <deviceId> <userId>`).
- `lh widget run <widgetId>` / `lh widget runs <widgetId>` (converting `widget run` into a group breaks executing a widget directly).
- `lh goal objective [goal-id]` / `lh goal set-objective <goal-id>` (same runnable-parent conflict).
- Top-level `lh notify` (sends a callback message to a topic) sits beside `lh notification` (manages user notification channel settings); the names collide mentally even though they operate on unrelated resources.

## Trigger Condition

Next major `@lobehub/cli` breaking release (or when a new sub-action is added to `device grant`, `widget runs`, or `goal objective`).

## Candidate `alint` Rule / Refactor

Introduce `lh device access grant|revoke|list`, `lh widget execution run|list` (or `--list` on `widget run`), `lh goal objective view|set`, and `lh topic notify`, while keeping current paths as deprecated `{ hidden: true }` aliases emitting stderr migration warnings.
