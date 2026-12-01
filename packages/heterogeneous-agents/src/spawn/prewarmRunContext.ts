import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createCodexJwtFile, LOBEHUB_JWT_FILE_ENV } from '../adapters/codex/shellEnv';
import {
  type HeteroPrewarmIdentity,
  RUN_CONTEXT_FILE_ENV,
  runContextEnvFromIdentity,
} from '../protocol/prewarm';

export interface PrewarmRunContext {
  /**
   * Write the claimed run's identity where the agent's `lh` commands read it.
   * Resolves once both files are in place.
   */
  bind: (identity: HeteroPrewarmIdentity) => Promise<void>;
  /** Remove both files and their private directory. Idempotent and never throws. */
  cleanup: () => Promise<void>;
  /** Env for the prewarmed agent: where its `lh` commands find the run identity. */
  env: Record<string, string>;
}

const writeAtomically = async (filePath: string, content: string) => {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
};

/**
 * Files carrying a prewarmed run's identity to the agent it started before the
 * run existed. The agent's env is fixed at spawn, so it names two files in a
 * private 0700 directory instead, both empty until the claim:
 *
 * - `LOBEHUB_JWT_FILE`: the operation token. It is registered like a Codex JWT
 *   file, so the wrapper's token renewal rewrites it (`refreshCodexJwtFiles`).
 * - `LOBEHUB_RUN_CONTEXT_FILE`: the non-secret ids (`RUN_CONTEXT_ENV_KEYS`).
 *
 * An `lh` command run before the claim (a SessionStart hook) finds both empty
 * and has no sign-in: `lh` treats a set `LOBEHUB_RUN_CONTEXT_FILE` as an agent
 * run, so it never falls back to the machine's own login.
 */
export const createPrewarmRunContext = async (): Promise<PrewarmRunContext> => {
  const jwtFile = await createCodexJwtFile('');
  const contextPath = path.join(path.dirname(jwtFile.path), 'context.json');
  return {
    bind: async (identity) => {
      const { jwt, ...ids } = identity;
      await writeAtomically(contextPath, JSON.stringify(runContextEnvFromIdentity(ids)));
      await writeAtomically(jwtFile.path, jwt);
    },
    cleanup: jwtFile.cleanup,
    env: { [LOBEHUB_JWT_FILE_ENV]: jwtFile.path, [RUN_CONTEXT_FILE_ENV]: contextPath },
  };
};
