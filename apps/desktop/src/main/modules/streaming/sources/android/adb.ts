import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type { StreamAndroidEntry } from '@lobechat/electron-client-ipc/streaming';

const execFileAsync = promisify(execFile);

/**
 * adb is not bundled: Google's SDK license does not allow redistributing it. These are the places a
 * user's own copy lives: `$ADB`, an Android SDK (`$ANDROID_HOME`, Android Studio's default), Homebrew
 * (`brew install android-platform-tools`), then `PATH`.
 */
export const adbCandidates = (
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): string[] => {
  const exe = platform === 'win32' ? 'adb.exe' : 'adb';
  const sdkRoots = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    platform === 'darwin' ? path.join(home, 'Library/Android/sdk') : undefined,
    platform === 'linux' ? path.join(home, 'Android/Sdk') : undefined,
    platform === 'win32' && env.LOCALAPPDATA
      ? path.join(env.LOCALAPPDATA, 'Android/Sdk')
      : undefined,
  ];
  const candidates = [
    env.ADB,
    ...sdkRoots.map((root) => root && path.join(root, 'platform-tools', exe)),
    ...(platform === 'darwin' ? ['/opt/homebrew/bin/adb', '/usr/local/bin/adb'] : []),
    ...(env.PATH ?? '')
      .split(path.delimiter)
      .filter(Boolean)
      .map((dir) => path.join(dir, exe)),
  ];
  return [...new Set(candidates.filter((candidate): candidate is string => !!candidate))];
};

/** The first executable adb among the candidates, or undefined when this computer has none. */
export const findAdb = async (candidates = adbCandidates()): Promise<string | undefined> => {
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next location.
    }
  }
  return undefined;
};

const STATES = new Set<StreamAndroidEntry['state']>(['device', 'offline', 'unauthorized']);

/**
 * Phones from `adb devices -l`: one `serial state key:value…` line each. Usable phones come first;
 * other states (`recovery`, `sideload`, …) are left out, nothing can be streamed from them.
 */
export const parseAdbDevices = (output: string): StreamAndroidEntry[] => {
  const entries: StreamAndroidEntry[] = [];
  for (const line of output.split('\n')) {
    const [serial, state, ...details] = line.trim().split(/\s+/);
    if (!serial || !state || serial === 'List' || serial.startsWith('*')) continue;
    if (!STATES.has(state as StreamAndroidEntry['state'])) continue;
    const model = details.find((detail) => detail.startsWith('model:'))?.slice(6);
    entries.push({
      model: model ? model.replaceAll('_', ' ') : serial,
      serial,
      state: state as StreamAndroidEntry['state'],
    });
  }
  return entries.sort(
    (a, b) =>
      Number(b.state === 'device') - Number(a.state === 'device') || a.model.localeCompare(b.model),
  );
};

export const listAndroidDevices = async (adb: string): Promise<StreamAndroidEntry[]> => {
  const { stdout } = await execFileAsync(adb, ['devices', '-l'], { timeout: 10_000 });
  return parseAdbDevices(stdout);
};

/** Runs `adb -s <serial> <args>` and returns its stdout. */
export const adbFor =
  (adb: string, serial: string) =>
  async (args: string[], timeout = 30_000): Promise<string> => {
    const { stdout } = await execFileAsync(adb, ['-s', serial, ...args], { timeout });
    return stdout;
  };
