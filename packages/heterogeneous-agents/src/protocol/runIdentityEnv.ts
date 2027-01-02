export const HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV = 'LOBEHUB_HETERO_EXEC_INHERIT_PROCESS_GROUP';

/**
 * Env a launcher must not pass from its own run to one it dispatches.
 *
 * A launcher (`lh connect`, the desktop gateway, a desktop `lh` command) can
 * itself run inside an agent's shell. Its ambient run identity belongs to that
 * ancestor: inherited ids would attach the dispatched run's output to the wrong
 * conversation, and an inherited `LOBEHUB_JWT_FILE` points at the ancestor's
 * token, which the CLI prefers over the fresh `LOBEHUB_JWT` the launcher injects.
 */
export const INHERITED_RUN_IDENTITY_ENV_KEYS = [
  // The credential-run lease dir (`@lobechat/device-control` agentCredentials):
  // only a run spawned on the installed credential may hold that lease.
  'LOBEHUB_AGENT_CREDENTIAL_RUN_DIR',
  'LOBEHUB_AGENT_ID',
  // The isolated Antigravity relay `--gemini-dir`: only a relay run may use it.
  'LOBEHUB_ANTIGRAVITY_GEMINI_DIR',
  'LOBEHUB_ASSISTANT_MESSAGE_ID',
  'LOBEHUB_JWT_FILE',
  'LOBEHUB_TASK_ID',
  'LOBEHUB_WORKSPACE_ID',
] as const;

/**
 * Full ancestor-run env stripped before spawning a dispatched `runCommand` or
 * long-lived terminal session.
 *
 * Unlike `spawnHeteroAgentRun` (which always overwrites `LOBEHUB_JWT`,
 * `LOBEHUB_OPERATION_ID`, and `LOBEHUB_TOPIC_ID` for the child), a dispatched
 * `runCommand` may legitimately omit any of them (e.g. a share-visitor run
 * receives no `LOBEHUB_JWT`, and a personal run receives no
 * `LOBEHUB_WORKSPACE_ID`). `lh` also hydrates `LOBEHUB_JWT` from
 * `LOBEHUB_JWT_FILE` at process start, so the launcher's own `process.env` can
 * hold both, and non-Codex ancestor agents pass provider/relay tokens through
 * to child shells. Stripping the full set ensures only the dispatched command's
 * own `env` reaches the shell, while preserving user-configured host variables
 * such as `LOBEHUB_SERVER` and `LOBEHUB_CONNECT_SERVICE`.
 */
export const INHERITED_COMMAND_RUN_ENV_KEYS = [
  ...INHERITED_RUN_IDENTITY_ENV_KEYS,
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  'LOBEHUB_CODEX_API_KEY',
  'LOBEHUB_CODEX_RELAY_TOKEN',
  'LOBEHUB_DEVICE_ID',
  'LOBEHUB_DROID_API_KEY',
  'LOBEHUB_GROK_API_KEY',
  'LOBEHUB_HETERO_TOKEN',
  'LOBEHUB_JWT',
  'LOBEHUB_MASKED_ENV',
  'LOBEHUB_MODEL',
  'LOBEHUB_OPENCODE_API_KEY',
  'LOBEHUB_OPERATION_ID',
  'LOBEHUB_PI_API_KEY',
  'LOBEHUB_PROVIDER',
  'LOBEHUB_ROUTED_ACCOUNT_ID',
  'LOBEHUB_TOPIC_ID',
  'LOBEHUB_TRAE_API_KEY',
] as const;

const INHERITED_RUN_IDENTITY_SET: ReadonlySet<string> = new Set(INHERITED_RUN_IDENTITY_ENV_KEYS);
const INHERITED_COMMAND_RUN_ENV_SET: ReadonlySet<string> = new Set(INHERITED_COMMAND_RUN_ENV_KEYS);

// Match case-insensitively: `{ ...process.env }` on Windows preserves whatever
// casing the parent environment block used, while child processes still look up
// `LOBEHUB_JWT_FILE` / `LOBEHUB_JWT` case-insensitively.
const stripEnvKeys = <T extends Record<string, string | undefined>>(
  env: T,
  keys: ReadonlySet<string>,
): T => {
  const next = { ...env };
  for (const key of Object.keys(next)) {
    if (keys.has(key.toUpperCase())) delete next[key];
  }
  return next;
};

/** A copy of `env` without the ancestor run's identity; the launcher sets its own. */
export const stripInheritedRunIdentity = <T extends Record<string, string | undefined>>(
  env: T,
): T => stripEnvKeys(env, INHERITED_RUN_IDENTITY_SET);

/** A copy of `env` without any ancestor run's token, ids, or workspace scope. */
export const stripInheritedCommandRunEnv = <T extends Record<string, string | undefined>>(
  env: T,
): T => stripEnvKeys(env, INHERITED_COMMAND_RUN_ENV_SET);
