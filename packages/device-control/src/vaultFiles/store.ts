import { randomBytes } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Owner-only permissions for staged vault directories and files. */
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const RUNS_SUBDIR = 'runs';
const STAGING_SUBDIR = '.staging';
const LEASE_FILE = '.lease.json';
/** Grace period before an unpublished `.staging/` directory is treated as abandoned. */
const STAGING_GRACE_MS = 60_000;

/** Default lease window for a long-lived run; short commands pass a tighter TTL. */
export const DEFAULT_VAULT_FILE_LEASE_TTL_MS = 4 * 60 * 60 * 1000;
/** Hard cap per staged credential file (1 MiB). */
export const MAX_VAULT_FILE_BYTES = 1024 * 1024;
/** Hard cap on how many files one run or command may stage at once. */
export const MAX_VAULT_FILES_PER_RUN = 16;

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_ENV_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;
const RESERVED_ENV_PREFIX =
  /^(?:BASH|CURL|DYLD|GIT|LD|LOBEHUB|NODE|NPM_CONFIG|OPENSSL|PATH$|PYTHON|SHELL$|SSL|SSH|SYSTEMD|HOME$)(?:_|$)/;

/** One credential file ready to stage into the device's protected vault-files root. */
export interface VaultFileInput {
  /** Raw bytes or UTF-8 content to write. */
  content: Buffer | Uint8Array | string;
  /** Optional environment variable name that will receive the staged absolute path. */
  envName?: string;
  /** Basename of the credential file (e.g. `credentials.json`). */
  fileName: string;
  /** Vault credential key (e.g. `gcp-service-account`). */
  key: string;
}

/** Wire representation for transferring file credentials over JSON redemption payloads. */
export interface VaultFileWireEntry {
  contentBase64: string;
  envName?: string;
  fileName: string;
  key: string;
}

export interface StagedVaultFile {
  envName: string;
  fileName: string;
  key: string;
  path: string;
}

export interface StagedVaultFilesHandle {
  /** The run's isolated staging directory under `~/.lobehub/vault-files/runs/`. */
  dir: string;
  /** Map from environment variable name to the staged file's absolute path. */
  env: Record<string, string>;
  files: StagedVaultFile[];
  /** Overwrite and remove every staged file for this run. Safe to call more than once. */
  release: () => Promise<void>;
}

export interface StageVaultFilesOptions {
  files: readonly VaultFileInput[];
  /** Custom liveness probe for stale-lease sweep; tests inject one. */
  isPidAlive?: (pid: number) => boolean;
  /** Lease lifetime before a crashed run's directory becomes eligible for sweep. */
  leaseTtlMs?: number;
  now?: () => number;
  pid?: number;
  /** Override `~/.lobehub/vault-files`; tests pin a temp directory. */
  rootDir?: string;
  /** Run or operation identifier used to namespace the staging directory. */
  runId: string;
}

export interface SweepVaultFilesOptions {
  isPidAlive?: (pid: number) => boolean;
  now?: () => number;
}

interface VaultLeaseRecord {
  createdAt: number;
  expiresAt: number;
  pid: number;
  runId: string;
}

/**
 * `~/.lobehub/vault-files`, shared by the desktop app and `lh connect`.
 * Protected by the same path guard as `~/.lobehub/agent-credentials` so no file
 * RPC or Local System file tool can read, list, copy or move staged secrets.
 */
export const defaultVaultFilesRootDir = (homeDir: string = os.homedir()) =>
  path.join(homeDir, '.lobehub', 'vault-files');

const isPosix = process.platform !== 'win32';

const defaultIsPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM means the process exists under another owner; ESRCH means it is gone.
    return code === 'EPERM';
  }
};

const assertSafeIdSegment = (value: string, label: string): string => {
  if (!SAFE_SEGMENT.test(value) || value === LEASE_FILE || value.includes('..')) {
    throw new Error(`Invalid vault ${label}`);
  }
  return value;
};

const assertSafeFileName = (fileName: string): string => {
  if (
    !fileName ||
    fileName.length > 128 ||
    fileName === '.' ||
    fileName === '..' ||
    fileName === LEASE_FILE ||
    fileName.startsWith('.tmp-') ||
    fileName.trim() !== fileName ||
    /[\0/\\]/.test(fileName) ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001F\u007F]/.test(fileName)
  ) {
    throw new Error('Invalid vault file name');
  }
  return fileName;
};

export const isSafeVaultFileEnvName = (name: string): boolean =>
  SAFE_ENV_NAME.test(name) && !RESERVED_ENV_PREFIX.test(name);

/** Derive a safe environment variable name pointing to a staged file credential. */
export const deriveVaultFileEnvName = (key: string, requested?: string): string => {
  if (requested && isSafeVaultFileEnvName(requested)) return requested;
  const normalized = key
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
  const suffix = normalized || 'CREDENTIAL';
  return `VAULT_FILE_${suffix}`.slice(0, 128);
};

/** Validate a JSON wire entry before decoding or staging. */
export const isVaultFileWireEntry = (value: unknown): value is VaultFileWireEntry => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return false;
  const entry = value as Record<string, unknown>;
  const keys = Object.keys(entry);
  if (keys.some((k) => !['contentBase64', 'envName', 'fileName', 'key'].includes(k))) return false;
  if (
    typeof entry.key !== 'string' ||
    typeof entry.fileName !== 'string' ||
    typeof entry.contentBase64 !== 'string'
  )
    return false;
  if (entry.envName !== undefined && (typeof entry.envName !== 'string' || !entry.envName))
    return false;
  // Base64 expands 3 bytes to 4 chars; cap wire size before decoding.
  if (entry.contentBase64.length > Math.ceil((MAX_VAULT_FILE_BYTES * 4) / 3) + 8) return false;
  try {
    assertSafeIdSegment(entry.key, 'key');
    assertSafeFileName(entry.fileName);
    if (entry.envName !== undefined && !isSafeVaultFileEnvName(entry.envName)) return false;
    return true;
  } catch {
    return false;
  }
};

export const decodeVaultFileWireEntries = (
  entries: readonly VaultFileWireEntry[],
): VaultFileInput[] =>
  entries.map((entry) => ({
    content: Buffer.from(entry.contentBase64, 'base64'),
    envName: entry.envName,
    fileName: entry.fileName,
    key: entry.key,
  }));

const assertNoSymlink = async (target: string): Promise<'dir' | 'file' | 'missing'> => {
  try {
    const stats = await lstat(target);
    if (stats.isSymbolicLink()) {
      throw new Error('Refusing symlink in vault staging path');
    }
    return stats.isDirectory() ? 'dir' : 'file';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
};

const ensureSafeDir = async (dirPath: string): Promise<void> => {
  const kind = await assertNoSymlink(dirPath);
  if (kind === 'file') throw new Error('Vault staging path is not a directory');
  if (kind === 'missing') {
    try {
      await mkdir(dirPath, { mode: DIR_MODE });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  // Verify before and after chmod in case of a concurrent symlink race.
  const after = await assertNoSymlink(dirPath);
  if (after !== 'dir') throw new Error('Vault staging path is not a directory');
  if (isPosix) await chmod(dirPath, DIR_MODE);
};

/** Ensure `rootDir`, `runs/` and `.staging/` are real 0700 directories. */
const ensureVaultRootTree = async (
  rootDir: string,
): Promise<{ runsDir: string; stagingDir: string }> => {
  const parent = path.dirname(rootDir);
  await mkdir(parent, { recursive: true });
  await ensureSafeDir(rootDir);
  const runsDir = path.join(rootDir, RUNS_SUBDIR);
  const stagingDir = path.join(rootDir, STAGING_SUBDIR);
  await ensureSafeDir(runsDir);
  await ensureSafeDir(stagingDir);
  return { runsDir, stagingDir };
};

const writeFileAtomicOwnerOnly = async (targetPath: string, data: Uint8Array): Promise<void> => {
  const dir = path.dirname(targetPath);
  const tempPath = path.join(dir, `.tmp-${randomBytes(8).toString('hex')}`);
  const fh = await open(tempPath, 'wx', FILE_MODE);
  try {
    await fh.writeFile(data);
    await fh.sync().catch(() => {});
  } finally {
    await fh.close();
  }
  try {
    if (isPosix) await chmod(tempPath, FILE_MODE);
    await assertNoSymlink(targetPath);
    await rename(tempPath, targetPath);
    if (isPosix) await chmod(targetPath, FILE_MODE);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
};

const zeroAndRemoveTree = async (dirPath: string): Promise<void> => {
  const zeroFiles = async (current: string) => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await zeroFiles(fullPath);
      } else if (entry.isFile()) {
        try {
          const stats = await lstat(fullPath);
          if (stats.size > 0 && stats.size <= MAX_VAULT_FILE_BYTES) {
            await writeFile(fullPath, Buffer.alloc(stats.size), { mode: FILE_MODE });
          }
        } catch {
          // Best-effort overwrite before unlink.
        }
      }
    }
  };

  await zeroFiles(dirPath);
  await rm(dirPath, { force: true, recursive: true });
};

const parseLease = (raw: string): VaultLeaseRecord | undefined => {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed?.createdAt === 'number' &&
      typeof parsed?.expiresAt === 'number' &&
      typeof parsed?.pid === 'number' &&
      typeof parsed?.runId === 'string' &&
      Number.isFinite(parsed.createdAt) &&
      Number.isFinite(parsed.expiresAt) &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0
    ) {
      return {
        createdAt: parsed.createdAt,
        expiresAt: parsed.expiresAt,
        pid: parsed.pid,
        runId: parsed.runId,
      };
    }
  } catch {
    // Corrupt lease is treated as stale.
  }
  return undefined;
};

/**
 * Remove staged vault-file run directories left behind by expired leases or
 * processes that crashed before calling `release()`.
 */
export const sweepStaleVaultFiles = async (
  rootDir: string = defaultVaultFilesRootDir(),
  options: SweepVaultFilesOptions = {},
): Promise<{ removed: number }> => {
  const now = options.now ?? Date.now;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const runsDir = path.join(rootDir, RUNS_SUBDIR);

  let entries;
  try {
    const rootKind = await assertNoSymlink(rootDir);
    if (rootKind !== 'dir') return { removed: 0 };
    const runsKind = await assertNoSymlink(runsDir);
    if (runsKind !== 'dir') return { removed: 0 };
    entries = await readdir(runsDir, { withFileTypes: true });
  } catch {
    return { removed: 0 };
  }

  let removed = 0;
  const currentNow = now();
  for (const entry of entries) {
    const entryPath = path.join(runsDir, entry.name);
    try {
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        await rm(entryPath, { force: true });
        removed += 1;
        continue;
      }
      const leasePath = path.join(entryPath, LEASE_FILE);
      const leaseKind = await assertNoSymlink(leasePath);
      const lease =
        leaseKind === 'file' ? parseLease(await readFile(leasePath, 'utf8')) : undefined;
      if (!lease || lease.expiresAt <= currentNow || !isPidAlive(lease.pid)) {
        await zeroAndRemoveTree(entryPath);
        removed += 1;
      }
    } catch {
      // One unreadable entry must not stop sweeping the rest.
    }
  }

  // Sweep abandoned `.staging/` directories only after the staging grace window
  // so an overlapping `stageVaultFiles` call is never raced before rename().
  const stagingDir = path.join(rootDir, STAGING_SUBDIR);
  try {
    if ((await assertNoSymlink(stagingDir)) === 'dir') {
      const stagingEntries = await readdir(stagingDir, { withFileTypes: true });
      for (const entry of stagingEntries) {
        const entryPath = path.join(stagingDir, entry.name);
        try {
          const stats = await lstat(entryPath);
          if (stats.isSymbolicLink() || stats.mtimeMs + STAGING_GRACE_MS <= currentNow) {
            if (stats.isDirectory() && !stats.isSymbolicLink()) {
              await zeroAndRemoveTree(entryPath);
            } else {
              await rm(entryPath, { force: true });
            }
            removed += 1;
          }
        } catch {
          // Ignore races with concurrent staging finishing rename().
        }
      }
    }
  } catch {
    // Missing or unreadable staging dir is non-fatal.
  }

  return { removed };
};

/** Remove every staged run under `rootDir` (used on logout, unbind or shutdown). */
export const clearVaultFiles = async (
  rootDir: string = defaultVaultFilesRootDir(),
): Promise<void> => {
  const runsDir = path.join(rootDir, RUNS_SUBDIR);
  try {
    const rootKind = await assertNoSymlink(rootDir);
    if (rootKind !== 'dir') return;
    const runsKind = await assertNoSymlink(runsDir);
    if (runsKind !== 'dir') return;
    const entries = await readdir(runsDir, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(runsDir, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        await zeroAndRemoveTree(entryPath);
      } else {
        await rm(entryPath, { force: true });
      }
    }
  } catch {
    // Best-effort cleanup on shutdown.
  }
};

/**
 * Stage vault file credentials into an owner-only (`0700`/`0600`) per-run
 * directory under `~/.lobehub/vault-files/runs/<runId>-<nonce>/` and return
 * the env vars pointing to those paths plus an idempotent `release()` hook.
 */
export const stageVaultFiles = async (
  options: StageVaultFilesOptions,
): Promise<StagedVaultFilesHandle> => {
  const {
    files,
    isPidAlive = defaultIsPidAlive,
    leaseTtlMs = DEFAULT_VAULT_FILE_LEASE_TTL_MS,
    now = Date.now,
    pid = process.pid,
    rootDir = defaultVaultFilesRootDir(),
    runId,
  } = options;

  const safeRunId = assertSafeIdSegment(runId, 'runId');
  if (files.length === 0) throw new Error('At least one vault file is required');
  if (files.length > MAX_VAULT_FILES_PER_RUN) {
    throw new Error(`Too many vault files (max ${MAX_VAULT_FILES_PER_RUN})`);
  }

  // Sweep stale crashed runs first; never fail staging if an unrelated entry fails to sweep.
  await sweepStaleVaultFiles(rootDir, { isPidAlive, now }).catch(() => {});

  const { runsDir, stagingDir } = await ensureVaultRootTree(rootDir);
  const runDirName = `${safeRunId.slice(0, 64)}-${randomBytes(8).toString('hex')}`;
  const stagingRunDir = path.join(stagingDir, runDirName);
  const runDir = path.join(runsDir, runDirName);
  await ensureSafeDir(stagingRunDir);

  const createdAt = now();
  const lease: VaultLeaseRecord = {
    createdAt,
    expiresAt: createdAt + Math.max(1_000, leaseTtlMs),
    pid,
    runId: safeRunId,
  };

  const staged: StagedVaultFile[] = [];
  const env: Record<string, string> = {};

  try {
    await writeFileAtomicOwnerOnly(
      path.join(stagingRunDir, LEASE_FILE),
      Buffer.from(JSON.stringify(lease), 'utf8'),
    );

    const seenTargets = new Set<string>();
    for (const item of files) {
      const safeKey = assertSafeIdSegment(item.key, 'key');
      const safeFileName = assertSafeFileName(item.fileName);
      const data =
        typeof item.content === 'string'
          ? Buffer.from(item.content, 'utf8')
          : Buffer.from(item.content);
      if (data.byteLength > MAX_VAULT_FILE_BYTES) {
        throw new Error(`Vault file exceeds ${MAX_VAULT_FILE_BYTES} bytes`);
      }

      const keyDir = path.join(stagingRunDir, safeKey);
      await ensureSafeDir(keyDir);

      const stagedFilePath = path.join(keyDir, safeFileName);
      const rel = path.relative(stagingRunDir, stagedFilePath);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('Vault file path escaped run directory');
      }
      if (seenTargets.has(rel)) {
        throw new Error('Duplicate vault file target in run');
      }
      seenTargets.add(rel);

      await writeFileAtomicOwnerOnly(stagedFilePath, data);
      const finalFilePath = path.join(runDir, rel);
      const envName = deriveVaultFileEnvName(safeKey, item.envName);
      env[envName] = finalFilePath;
      staged.push({ envName, fileName: safeFileName, key: safeKey, path: finalFilePath });
    }

    // Publish atomically into `runs/` only once `.lease.json` and every file
    // are on disk, so concurrent sweeps never see a lease-less run directory.
    await rename(stagingRunDir, runDir);
  } catch (error) {
    await zeroAndRemoveTree(stagingRunDir).catch(() => {});
    await zeroAndRemoveTree(runDir).catch(() => {});
    throw error;
  }

  let released = false;
  return {
    dir: runDir,
    env,
    files: staged,
    release: async () => {
      if (released) return;
      released = true;
      await zeroAndRemoveTree(runDir);
    },
  };
};
