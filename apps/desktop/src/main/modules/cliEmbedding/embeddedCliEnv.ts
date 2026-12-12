import { existsSync } from 'node:fs';
import path from 'node:path';

import { getCliWrapperDir } from './generateCliWrapper';

/**
 * Absolute path of the `lh` this desktop build ships, for an agent whose shell
 * resolves an older global install first. Login shells (`zsh -lc`, which Codex
 * uses) re-run the user's profile and can move a pnpm/npm bin dir back in front
 * of the PATH entry below, so the path alone is the reliable handle.
 */
export const LOBEHUB_CLI_ENV = 'LOBEHUB_CLI';

/**
 * Absolute path of the `auv` this desktop build ships, which an external agent
 * runs for Computer Use (`computerUsePrompt` in `@lobechat/heterogeneous-agents`).
 * It is not on PATH, so without this the agent only finds a user-installed one.
 */
export const LOBEHUB_COMPUTER_USE_ENV = 'LOBEHUB_COMPUTER_USE';

/** The packaged `auv`, or `undefined` in development or a build without it. */
export const getBundledAuvPath = (
  resourcesPath: string | undefined = process.resourcesPath,
  platform: NodeJS.Platform = process.platform,
): string | undefined => {
  if (!resourcesPath) return;
  const binary = path.join(resourcesPath, 'bin', platform === 'win32' ? 'auv.exe' : 'auv');
  return existsSync(binary) ? binary : undefined;
};

const CLI_WRAPPER_NAME = process.platform === 'win32' ? 'lh.cmd' : 'lh';

export const getEmbeddedCliPath = (wrapperDir: string = getCliWrapperDir()): string =>
  path.join(wrapperDir, CLI_WRAPPER_NAME);

/**
 * The env key holding the search path. Windows env names are case-insensitive and
 * `process.env` usually spells it `Path`, which a plain-object copy keeps; writing
 * `PATH` beside it would make the child keep only one of the two. An explicit
 * `PATH` (e.g. a resolved login-shell PATH set by the caller) wins.
 */
const findPathKey = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string => {
  if (platform !== 'win32' || 'PATH' in env) return 'PATH';
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
};

/**
 * Spawn env for an external agent: the bundled CLI's wrapper dir goes to the
 * front of PATH (the app only appends it, so a stale global `lh` wins),
 * `LOBEHUB_CLI` names the wrapper itself, and `LOBEHUB_COMPUTER_USE` names the bundled
 * `auv` when this build ships one.
 */
export const withEmbeddedCliEnv = (
  env: NodeJS.ProcessEnv,
  wrapperDir: string = getCliWrapperDir(),
  platform: NodeJS.Platform = process.platform,
  auvPath: string | undefined = getBundledAuvPath(undefined, platform),
): NodeJS.ProcessEnv => {
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathKey = findPathKey(env, platform);
  const rest = (env[pathKey] ?? '').split(delimiter).filter((dir) => dir && dir !== wrapperDir);
  const next: NodeJS.ProcessEnv = {
    ...env,
    [LOBEHUB_CLI_ENV]: getEmbeddedCliPath(wrapperDir),
    ...(auvPath && { [LOBEHUB_COMPUTER_USE_ENV]: auvPath }),
  };
  // Drop other spellings so the child cannot pick a stale duplicate over the prefixed one.
  if (platform === 'win32') {
    for (const key of Object.keys(next)) {
      if (key !== pathKey && key.toUpperCase() === 'PATH') delete next[key];
    }
  }
  next[pathKey] = [wrapperDir, ...rest].join(delimiter);
  return next;
};
