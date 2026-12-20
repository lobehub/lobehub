import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { SCRCPY_SERVER_VERSION } from './scrcpyProtocol';

/** SHA-256 of the release asset `scrcpy-server-v${SCRCPY_SERVER_VERSION}` (Apache-2.0). */
export const SCRCPY_SERVER_SHA256 =
  '7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739';

const SERVER_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_SERVER_VERSION}/scrcpy-server-v${SCRCPY_SERVER_VERSION}`;

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/**
 * The scrcpy server jar pushed to the phone, downloaded once into `cacheDir` on first use and checked
 * against its pinned digest every time, so a tampered or truncated file never reaches a device.
 */
export const ensureScrcpyServer = async (
  cacheDir: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> => {
  const target = path.join(cacheDir, `scrcpy-server-v${SCRCPY_SERVER_VERSION}`);
  const existing = await readFile(target).catch(() => undefined);
  if (existing && sha256(existing) === SCRCPY_SERVER_SHA256) return target;

  const response = await fetchImpl(SERVER_URL, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`Could not download the Android streaming helper (HTTP ${response.status}).`);
  }
  const data = new Uint8Array(await response.arrayBuffer());
  if (sha256(data) !== SCRCPY_SERVER_SHA256) {
    throw new Error('The downloaded Android streaming helper did not match its checksum.');
  }
  await mkdir(cacheDir, { recursive: true });
  const partial = `${target}.${process.pid}.partial`;
  await writeFile(partial, data);
  await rm(target, { force: true });
  await rename(partial, target);
  return target;
};
