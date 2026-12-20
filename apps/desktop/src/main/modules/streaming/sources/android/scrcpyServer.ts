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
/**
 * Where the jar is fetched from, in order: our CDN first, because GitHub can stall from some
 * networks; the upstream release as the fallback. On the CDN it sits under Develop Center's
 * ops-assets archive prefix, which only takes `.zip` names: the jar is a zip archive, stored there
 * unchanged under that name. Both serve the same bytes, checked against SCRCPY_SERVER_SHA256
 * whichever answers.
 */
export const SCRCPY_SERVER_URLS = [
  `https://chat-cloud.lobeobjects.space/dc/ops-assets/archives/scrcpy/${SCRCPY_SERVER_FILE}.zip`,
  `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_SERVER_VERSION}/${SCRCPY_SERVER_FILE}`,
];
/** Per source: one that takes longer fails over to the next instead of hanging. */
const DOWNLOAD_TIMEOUT_MS = 30_000;

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** How a download is made; the defaults are production's, tests swap them. */
export interface DownloadOptions {
  fetchImpl?: typeof fetch;
  /** The digest the bytes must have. */
  sha256?: string;
  timeoutMs?: number;
  urls?: string[];
}

/** The file at `file` when it has the expected digest, else undefined. */
const verified = async (file: string, expected = SCRCPY_SERVER_SHA256) => {
  const data = await readFile(file).catch(() => undefined);
  return data && sha256(data) === expected ? file : undefined;
};

const fetchVerified = async (
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  expected: string,
) => {
  const response = await fetchImpl(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (sha256(data) !== expected) throw new Error('checksum mismatch');
  return data;
};

/**
 * Downloads the pinned jar to `target` from the first source that answers with the right bytes,
 * verifying it before it replaces anything there.
 */
export const downloadScrcpyServer = async (
  target: string,
  {
    fetchImpl = fetch,
    sha256: expected = SCRCPY_SERVER_SHA256,
    timeoutMs = DOWNLOAD_TIMEOUT_MS,
    urls = SCRCPY_SERVER_URLS,
  }: DownloadOptions = {},
): Promise<string> => {
  const failures: string[] = [];
  for (const url of urls) {
    let data: Uint8Array;
    try {
      data = await fetchVerified(url, fetchImpl, timeoutMs, expected);
    } catch (error) {
      failures.push(`${new URL(url).host}: ${(error as Error).message}`);
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    const partial = `${target}.${process.pid}.partial`;
    await writeFile(partial, data);
    await rm(target, { force: true });
    await rename(partial, target);
    return target;
  }
  throw new Error(`Could not download the Android streaming helper (${failures.join('; ')}).`);
};

/**
 * The jar to push to a phone, as a plain file adb can read. It ships next to the stream host bundle
 * (installer and core updates alike), so a phone needs no network; it is copied into `cacheDir`
 * first because the bundle may sit inside an asar archive, which only Electron can read. Only a
 * development build that could not stage the jar downloads it, CDN first, with a timeout per
 * source. Every
 * candidate is checked against the pinned digest, so a tampered or truncated file never reaches a
 * device.
 */
export const ensureScrcpyServer = async (
  dirs: { bundledDir?: string; cacheDir: string },
  options: DownloadOptions = {},
): Promise<string> => {
  const cached = path.join(dirs.cacheDir, SCRCPY_SERVER_FILE);
  if (await verified(cached, options.sha256)) return cached;
  const bundled =
    dirs.bundledDir &&
    (await verified(path.join(dirs.bundledDir, SCRCPY_SERVER_FILE), options.sha256));
  if (!bundled) return downloadScrcpyServer(cached, options);
  await mkdir(dirs.cacheDir, { recursive: true });
  const partial = `${cached}.${process.pid}.partial`;
  await writeFile(partial, await readFile(bundled));
  await rm(cached, { force: true });
  await rename(partial, cached);
  return cached;
};

/**
 * Build step: puts the pinned jar into the stream host's output directory, downloading it once into
 * `cacheDir` (reused across builds). Returns the staged path.
 */
export const stageScrcpyServer = async (
  outDir: string,
  cacheDir: string,
  options: DownloadOptions = {},
): Promise<string> => {
  const cached = path.join(cacheDir, SCRCPY_SERVER_FILE);
  const source =
    (await verified(cached, options.sha256)) ?? (await downloadScrcpyServer(cached, options));
  const target = path.join(outDir, SCRCPY_SERVER_FILE);
  await mkdir(outDir, { recursive: true });
  await writeFile(target, await readFile(source));
  return target;
};
