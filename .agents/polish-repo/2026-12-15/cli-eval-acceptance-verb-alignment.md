# CLI Eval/Acceptance Verb Alignment and Test Harness Duplication

- **Date:** 2026-12-15
- **Commit / Permalink:** `refactor/cli-command-naming` (base `21b5abeeb4`)
- **Files / Lines:** `apps/cli/src/commands/eval.ts`, `apps/cli/src/commands/acceptance/run/index.ts`, `apps/cli/src/commands/acceptance/rubric.ts`, `apps/cli/src/commands/*.test.ts`
- **Friction Type:** `repeated-pattern`

## Observation

1. `eval` (`benchmark|experiment|dataset|testcase|run`) and `acceptance run` / `acceptance rubric` still use `get`/`update` and `--id <id>` (in `eval`), diverging from the rest of the CLI's `view`/`edit` + positional `<id>` convention; they are heavily referenced in automated eval/verification harnesses (`run-eval-harbor`, `apps/server/src/services/verify/executor.ts`), so changing their primary names was deferred to avoid churn across harness scripts.
2. Across 169 command test files, `new Command()` setup, hoisted mock tRPC client resets, `stripAnsi`, and `process.exit` stubs are copy-pasted 150+ times with divergent exit behavior (no-op vs throw), and `.option('--json ...')` + `typeof options.json === 'string'` extraction is duplicated 138+ times even though `outputJson(data, options.json)` already accepts `boolean | string`.

## Trigger Condition

During next `house-keeping` pass on `apps/cli` or before adding new `eval` / `acceptance` resource subcommands.

## Candidate `alint` Rule / Refactor

1. Extract a shared `apps/cli/src/testUtils/commandHarness.ts` helper for Vitest command suites.
2. Add `view`/`edit` aliases alongside `get`/`update` on `eval` and `acceptance` once `run-eval-harbor` and `verify/executor.ts` are updated together.
