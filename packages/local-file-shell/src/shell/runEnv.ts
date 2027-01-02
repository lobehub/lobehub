/**
 * Environment for a dispatched `runCommand`.
 *
 * The launcher (`lh connect`, LobeHub Desktop) can itself run inside an
 * ancestor agent's shell, so its `process.env` carries that ancestor run's
 * identity: credentials, run ids, and workspace scope. Merging the dispatched
 * run's env onto raw `process.env` leaks every variable the dispatched run
 * omits — a personal-scope run inherits the ancestor's `LOBEHUB_WORKSPACE_ID`,
 * a run without its own JWT inherits the ancestor's hydrated `LOBEHUB_JWT`,
 * and an inherited `LOBEHUB_JWT_FILE` outranks the dispatched run's
 * `LOBEHUB_JWT` in the CLI (see `apps/cli/src/auth/envJwt.ts`).
 *
 * So the inherited copy is stripped of ancestor run identity before the
 * dispatched run's own env is layered on top. Variables the caller passes
 * explicitly always win, and host settings such as `LOBEHUB_SERVER` and
 * `LOBEHUB_CONNECT_SERVICE` are kept.
 *
 * The identity list mirrors `INHERITED_RUN_IDENTITY_ENV_KEYS` in
 * `@lobechat/heterogeneous-agents/protocol` (`runIdentityEnv.ts`), which the
 * heterogeneous-agent spawn paths already strip. Those paths then overwrite
 * `LOBEHUB_JWT` / `LOBEHUB_OPERATION_ID` / `LOBEHUB_TOPIC_ID` unconditionally,
 * so the shared list omits them; a dispatched `runCommand` may omit them, so
 * they are stripped here too, along with LobeHub-scoped credential variables
 * an ancestor run may carry. Generic provider keys (e.g. `ANTHROPIC_API_KEY`)
 * are deliberately not stripped: they are indistinguishable from the user's
 * own shell environment, and the provider spawn paths handle those.
 */
const ANCESTOR_RUN_ENV_KEYS = new Set([
  'LOBEHUB_AGENT_CREDENTIAL_RUN_DIR',
  'LOBEHUB_AGENT_ID',
  'LOBEHUB_AGENT_INBOX_KEY',
  'LOBEHUB_ANTIGRAVITY_GEMINI_DIR',
  'LOBEHUB_ASSISTANT_MESSAGE_ID',
  'LOBEHUB_HETERO_EXEC_INHERIT_PROCESS_GROUP',
  'LOBEHUB_JWT',
  'LOBEHUB_JWT_FILE',
  'LOBEHUB_OPERATION_ID',
  'LOBEHUB_TASK_ID',
  'LOBEHUB_TOPIC_ID',
  'LOBEHUB_WORKSPACE_ID',
]);

/** LobeHub-scoped credentials, e.g. `LOBEHUB_CLI_API_KEY`, `LOBEHUB_HETERO_TOKEN`. */
const ANCESTOR_RUN_CREDENTIAL_PATTERN = /^LOBEHUB_.*(?:_API_KEY|_PASSWORD|_SECRET|_TOKEN)$/;

/**
 * Whether an inherited env key belongs to an ancestor run. Matching ignores
 * letter case: Windows env lookup is case-insensitive, so an inherited
 * `lobehub_jwt_file` would match just the same.
 */
export const isAncestorRunEnvKey = (key: string): boolean => {
  const normalized = key.toUpperCase();
  return ANCESTOR_RUN_ENV_KEYS.has(normalized) || ANCESTOR_RUN_CREDENTIAL_PATTERN.test(normalized);
};

/**
 * The env a dispatched command spawns with: `baseEnv` (the launcher's
 * `process.env`) without ancestor run identity, overlaid with the dispatched
 * run's own `extraEnv`.
 */
export const buildRunCommandEnv = (
  extraEnv?: Record<string, string>,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!isAncestorRunEnvKey(key)) env[key] = value;
  }
  return { ...env, ...extraEnv };
};
