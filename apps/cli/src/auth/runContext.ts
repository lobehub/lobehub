import { readFileSync } from 'node:fs';

// The pure contract file alone: every `lh` command starts by loading this.
import { RUN_CONTEXT_ENV_KEYS, RUN_CONTEXT_FILE_ENV } from '@lobechat/heterogeneous-agents/prewarm';

/**
 * Fill the run identity from `LOBEHUB_RUN_CONTEXT_FILE` once at startup.
 *
 * A prewarmed Claude Code starts before its run exists, so its env cannot carry
 * the run's ids; the wrapper writes them to this file when the run claims it
 * (see `createPrewarmRunContext`). Every reader of those env keys then sees them
 * as if the agent had been spawned with them.
 *
 * - Only keys in `RUN_CONTEXT_ENV_KEYS` are read: the file cannot set anything
 *   else, the JWT included (that comes from `LOBEHUB_JWT_FILE`).
 * - A key the env already defines wins, even when empty: an explicit
 *   `LOBEHUB_AGENT_ID= lh …` keeps its meaning.
 * - A missing, unreadable, empty or malformed file sets nothing.
 */
export const hydrateRunContextFromFile = (env: NodeJS.ProcessEnv = process.env): void => {
  const filePath = env[RUN_CONTEXT_FILE_ENV]?.trim();
  if (!filePath) return;

  let parsed: unknown;
  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    if (!raw) return;
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object') return;

  const values = parsed as Record<string, unknown>;
  for (const key of RUN_CONTEXT_ENV_KEYS) {
    const value = values[key];
    if (typeof value === 'string' && value && env[key] === undefined) env[key] = value;
  }
};
