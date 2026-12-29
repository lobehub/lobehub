import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { HeteroBrainExecTarget } from '@lobechat/types';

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
  cwd?: string;
  deviceId: string;
  updatedAt: string;
  workspaceId?: string;
}

export interface WriteSessionDeviceOptions {
  /** Remote default working directory; empty string clears it. */
  cwd?: string;
  /** Remote device workspace pool id; empty string clears it. */
  workspaceId?: string;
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
    return {
      ...(typeof parsed.cwd === 'string' && parsed.cwd ? { cwd: parsed.cwd } : {}),
      deviceId: parsed.deviceId,
      updatedAt: String(parsed.updatedAt ?? ''),
      ...(typeof parsed.workspaceId === 'string' && parsed.workspaceId
        ? { workspaceId: parsed.workspaceId }
        : {}),
    };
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

/**
 * Remember `deviceId` (and optional default `cwd` / `workspaceId`) for this conversation.
 * Switching to a different `deviceId` drops the previous device's `cwd` and `workspaceId`
 * unless explicitly provided; re-writing the same `deviceId` preserves omitted fields.
 * Never throws: it is a convenience.
 */
export const writeSessionDevice = (
  deviceId: string,
  keyOrOptions?: string | WriteSessionDeviceOptions,
  maybeKey?: string,
): void => {
  const options = typeof keyOrOptions === 'object' ? keyOrOptions : undefined;
  const key = typeof keyOrOptions === 'string' ? keyOrOptions : (maybeKey ?? resolveSessionKey());
  try {
    const dir = resolveSessionDir();
    mkdirSync(dir, { mode: 0o700, recursive: true });
    pruneStale(dir, Date.now());
    const existing = readSessionDevice(key);
    const sameDevice = existing?.deviceId === deviceId;
    const cwd =
      options?.cwd !== undefined
        ? options.cwd.trim() || undefined
        : sameDevice
          ? existing?.cwd
          : undefined;
    const workspaceId =
      options?.workspaceId !== undefined
        ? options.workspaceId.trim() || undefined
        : sameDevice
          ? existing?.workspaceId
          : undefined;
    const entry: SessionDevice = {
      ...(cwd ? { cwd } : {}),
      deviceId,
      updatedAt: new Date().toISOString(),
      ...(workspaceId ? { workspaceId } : {}),
    };
    writeFileSync(sessionFile(key), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // ignore
  }
};

export const clearSessionDevice = (key = resolveSessionKey()): void => {
  rmSync(sessionFile(key), { force: true });
};

/**
 * Point this conversation's `lh device` commands at the Hand of a Brain-Hand
 * run, so its first command needs no device listing and no `--cwd`. Done by
 * `lh hetero exec` itself: both `lh connect` and the desktop app start it.
 */
export const bindSessionToHand = (target: HeteroBrainExecTarget, topicId?: string): void => {
  const key = resolveSessionKey({ LOBEHUB_TOPIC_ID: topicId });
  if (target.mode !== 'local-system' || !target.handDeviceId) return clearSessionDevice(key);
  writeSessionDevice(
    target.handDeviceId,
    { cwd: target.handWorkingDirectory ?? '', workspaceId: target.handDeviceWorkspaceId ?? '' },
    key,
  );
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
