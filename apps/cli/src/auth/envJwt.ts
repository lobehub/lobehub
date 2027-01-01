import { readFileSync } from 'node:fs';

/**
 * Path of a per-run 0600 file holding the run's current JWT.
 *
 * - `OperationTokenRenewal` writes and refreshes this file for every long
 *   `hetero exec` run so spawned agents (Claude Code, ACP runtimes, DSH, Pi,
 *   etc.) and their nested `lh` commands see renewed operation tokens instead
 *   of the stale `LOBEHUB_JWT` frozen in their inherited process env.
 * - Codex also receives a `LOBEHUB_JWT_FILE` path via `-c shell_environment_policy`
 *   because `inherit = "core"` can drop `LOBEHUB_JWT` and the token itself must
 *   never appear in argv.
 */
export const JWT_FILE_ENV = 'LOBEHUB_JWT_FILE';

/**
 * Fill `LOBEHUB_JWT` from `LOBEHUB_JWT_FILE` once at startup, so every reader of
 * `LOBEHUB_JWT` (auth source, tRPC/HTTP clients, workspace scope, doctor) sees
 * the same credential.
 *
 * - A readable, non-empty file wins over an inherited non-empty `LOBEHUB_JWT`.
 *   Spawned child processes get both, and only the file is rewritten when the
 *   operation token renews, so the inherited env copy goes stale.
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
