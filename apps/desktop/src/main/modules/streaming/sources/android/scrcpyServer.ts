import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The scrcpy server jar (Apache-2.0) pushed to a phone; the client speaks exactly this version. */
export const SCRCPY_SERVER_VERSION = '5.1';
/** SHA-256 of the release asset `scrcpy-server-v${SCRCPY_SERVER_VERSION}`. */
export const SCRCPY_SERVER_SHA256 =
  '7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739';
/** Its file name, next to the stream host bundle and in the download cache. */
export const SCRCPY_SERVER_FILE = `scrcpy-server-v${SCRCPY_SERVER_VERSION}`;
const SERVER_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_SERVER_VERSION}/${SCRCPY_SERVER_FILE}`;
/** GitHub can stall from some networks: a download that takes longer fails instead of hanging. */
const DOWNLOAD_TIMEOUT_MS = 30_000;

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** The file at `file` when it is the pinned jar, else undefined. */
const verified = async (file: string) => {
  const data = await readFile(file).catch(() => undefined);
  return data && sha256(data) === SCRCPY_SERVER_SHA256 ? file : undefined;
};

/** Downloads the pinned jar to `target`, verifying it before it replaces anything there. */
export const downloadScrcpyServer = async (
  target: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
): Promise<string> => {
  const response = await fetchImpl(SERVER_URL, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Could not download the Android streaming helper (HTTP ${response.status}).`);
  }
  const data = new Uint8Array(await response.arrayBuffer());
  if (sha256(data) !== SCRCPY_SERVER_SHA256) {
    throw new Error('The downloaded Android streaming helper did not match its checksum.');
  }
  await mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.${process.pid}.partial`;
  await writeFile(partial, data);
  await rm(target, { force: true });
  await rename(partial, target);
  return target;
};

/**
 * The jar to push to a phone, as a plain file adb can read. It ships next to the stream host bundle
 * (installer and core updates alike), so a phone needs no network; it is copied into `cacheDir`
 * first because the bundle may sit inside an asar archive, which only Electron can read. Only a
 * development host started before its build staged the jar downloads it, with a timeout. Every
 * candidate is checked against the pinned digest, so a tampered or truncated file never reaches a
 * device.
 */
export const ensureScrcpyServer = async (
  dirs: { bundledDir?: string; cacheDir: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> => {
  const cached = path.join(dirs.cacheDir, SCRCPY_SERVER_FILE);
  if (await verified(cached)) return cached;
  const bundled =
    dirs.bundledDir && (await verified(path.join(dirs.bundledDir, SCRCPY_SERVER_FILE)));
  if (!bundled) return downloadScrcpyServer(cached, fetchImpl);
  await mkdir(dirs.cacheDir, { recursive: true });
  const partial = `${cached}.${process.pid}.partial`;
  await writeFile(partial, await readFile(bundled));
  await rm(cached, { force: true });
  await rename(partial, cached);
  return cached;
};

/**
 * Build step: copies the jar committed under `vendorDir` into the stream host's output directory.
 * No network: a mismatched digest fails the build rather than shipping the wrong jar.
 */
export const stageScrcpyServer = async (vendorDir: string, outDir: string): Promise<string> => {
  const source = await verified(path.join(vendorDir, SCRCPY_SERVER_FILE));
  if (!source) {
    throw new Error(
      `${path.join(vendorDir, SCRCPY_SERVER_FILE)} is missing or does not match SCRCPY_SERVER_SHA256.`,
    );
  }
  const target = path.join(outDir, SCRCPY_SERVER_FILE);
  await mkdir(outDir, { recursive: true });
  await writeFile(target, await readFile(source));
  return target;
};
