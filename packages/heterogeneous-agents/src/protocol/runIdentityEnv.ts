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
  // A prewarmed run's identity file (`./prewarm`): it names the ancestor's run.
  'LOBEHUB_RUN_CONTEXT_FILE',
  'LOBEHUB_TASK_ID',
  'LOBEHUB_WORKSPACE_ID',
] as const;

/** A copy of `env` without the ancestor run's identity; the launcher sets its own. */
export const stripInheritedRunIdentity = <T extends Record<string, string | undefined>>(
  env: T,
): T => {
  const next = { ...env };
  for (const key of INHERITED_RUN_IDENTITY_ENV_KEYS) delete next[key];
  return next;
};

/**
 * Every run-identity key, the operation's own included: a prewarmed wrapper
 * has no run yet, so nothing an ancestor set may reach it (`LOBEHUB_JWT`
 * especially). `stripInheritedRunIdentity` keeps these because a cold spawn
 * overwrites them; a prewarmed spawn has nothing to overwrite them with.
 */
export const stripAllRunIdentity = <T extends Record<string, string | undefined>>(env: T): T => {
  const next = stripInheritedRunIdentity(env);
  for (const key of [
    'LOBEHUB_JWT',
    'LOBEHUB_OPERATION_ID',
    'LOBEHUB_SERVER',
    'LOBEHUB_TOPIC_ID',
  ] as const)
    delete next[key];
  return next;
};
