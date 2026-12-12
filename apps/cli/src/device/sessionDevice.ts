import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveCliDirName } from '../constants/identity';

/**
 * The device `lh device exec` targets when no id is given, kept per
 * conversation so an agent picks a machine once and then just runs commands:
 *
 *   lh device exec <deviceId> -- git status   # runs there, remembers the id
 *   lh device exec -- pnpm test               # same device
 *
 * Keyed by `LOBEHUB_TOPIC_ID`, which every agent run carries, so two
 * conversations on one machine never share a target. Outside a run (a person in
 * a terminal) a single `default` entry plays the same role.
 */

const SESSION_DIR_NAME = 'device-sessions';
const DEFAULT_SESSION_KEY = 'default';
/** Entries untouched this long are dropped the next time one is written. */
const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface SessionDevice {
  deviceId: string;
  updatedAt: string;
}

const resolveSessionDir = () => path.join(os.homedir(), resolveCliDirName(), SESSION_DIR_NAME);

/** The current conversation's key, made safe to use as a file name. */
export const resolveSessionKey = (env: NodeJS.ProcessEnv = process.env): string => {
  const topicId = env.LOBEHUB_TOPIC_ID?.trim();
  if (!topicId) return DEFAULT_SESSION_KEY;
  return topicId.replaceAll(/[^\w-]/g, '_');
};

const sessionFile = (key: string) => path.join(resolveSessionDir(), `${key}.json`);

export const readSessionDevice = (key = resolveSessionKey()): SessionDevice | undefined => {
  try {
    const parsed = JSON.parse(readFileSync(sessionFile(key), 'utf8')) as Partial<SessionDevice>;
    if (typeof parsed.deviceId !== 'string' || !parsed.deviceId) return undefined;
    return { deviceId: parsed.deviceId, updatedAt: String(parsed.updatedAt ?? '') };
  } catch {
    return undefined;
  }
};

/** Delete files in `dir` untouched for `maxAgeMs`. Best effort, never throws. */
export const pruneStale = (dir: string, now: number, maxAgeMs = STALE_AFTER_MS) => {
  try {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (now - statSync(file).mtimeMs > maxAgeMs) rmSync(file, { force: true });
    }
  } catch {
    // Best effort: a stale entry only costs a few bytes.
  }
};

/** Remember `deviceId` for this conversation. Never throws: it is a convenience. */
export const writeSessionDevice = (deviceId: string, key = resolveSessionKey()): void => {
  try {
    const dir = resolveSessionDir();
    mkdirSync(dir, { mode: 0o700, recursive: true });
    pruneStale(dir, Date.now());
    const entry: SessionDevice = { deviceId, updatedAt: new Date().toISOString() };
    writeFileSync(sessionFile(key), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // ignore
  }
};

export const clearSessionDevice = (key = resolveSessionKey()): void => {
  rmSync(sessionFile(key), { force: true });
};

/** Options of `lh device exec` that take a separate value (`--cwd /x`, `-e K=V`). */
const VALUE_OPTIONS = new Set(['--cwd', '-e', '--env', '--gateway', '--workspace']);

/**
 * Whether `lh device exec` was called without a device id, i.e. the command
 * starts right at `--` (`lh device exec --cwd ~/app -- ls`). Commander drops
 * the `--` before the action runs, so this reads the raw argv after `exec`.
 */
export const isDeviceIdOmitted = (argv: string[]): boolean => {
  const execIndex = argv.findIndex(
    (arg, index) => arg === 'exec' && index > 0 && argv[index - 1] === 'device',
  );
  if (execIndex === -1) return false;

  for (let i = execIndex + 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') return true;
    if (!arg.startsWith('-')) return false;
    if (VALUE_OPTIONS.has(arg)) i++;
  }
  // `lh device exec` alone, or only options: no id given either.
  return true;
};
