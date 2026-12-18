import { readFileSync } from 'node:fs';

/**
 * Path of a file holding the run's JWT. Every spawned heterogeneous agent
 * receives a per-run 0600 file path here so `OperationTokenRenewal` can
 * atomically rewrite the token in place for long runs (and Codex's
 * `[shell_environment_policy]` forwards the path instead of placing a secret
 * in argv).
 */
export const JWT_FILE_ENV = 'LOBEHUB_JWT_FILE';

/**
 * Fill `LOBEHUB_JWT` from `LOBEHUB_JWT_FILE` once at startup, so every reader of
 * `LOBEHUB_JWT` (auth source, tRPC/HTTP clients, workspace scope, doctor) sees
 * the same credential.
 *
 * - A readable, non-empty file wins over an inherited non-empty `LOBEHUB_JWT`.
 *   Agent shells inherit both, and only the file is rewritten when the
 *   operation token renews, so the env copy goes stale.
 * - A `LOBEHUB_JWT` that is defined but empty (`LOBEHUB_JWT= lh …`) is an
 *   explicit opt-out: the file is ignored, so clearing the variable still means
 *   "use this machine's login" (older `lh` guides taught agents to do so).
 * - A missing, unreadable or empty file behaves as if no file were configured.
 */
export const hydrateJwtFromFile = (env: NodeJS.ProcessEnv = process.env): void => {
  if (env.LOBEHUB_JWT === '') return;

  const filePath = env[JWT_FILE_ENV]?.trim();
  if (!filePath) return;

  try {
    const token = readFileSync(filePath, 'utf8').trim();
    if (token) env.LOBEHUB_JWT = token;
  } catch {
    // Missing or unreadable: fall through to the other credential sources.
  }
};
