import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Points the `lh` CLI at a 0600 file holding the run's JWT. Every spawned
 * heterogeneous agent receives this path so `OperationTokenRenewal` can
 * atomically rewrite the file when a four-hour operation token renews, without
 * ever placing the token in process argv (visible through `ps`). The CLI
 * prefers this file over an inherited `LOBEHUB_JWT` unless `LOBEHUB_JWT` is
 * explicitly empty.
 */
export const LOBEHUB_JWT_FILE_ENV = 'LOBEHUB_JWT_FILE';

/** Prefix for per-run private temporary directories created in `os.tmpdir()`. */
export const RUN_JWT_DIR_PREFIX = 'lobehub-jwt-';

export interface RunJwtFile {
  /** Remove the file and its private directory. Idempotent and never throws. */
  cleanup: () => Promise<void>;
  path: string;
}

export interface PreparedRunJwtEnv {
  env: NodeJS.ProcessEnv;
  /** Defined only when this helper created a per-run file that the caller must clean up. */
  jwtFile: RunJwtFile | undefined;
  /** Path to forward to child shells (either newly created or preserved from caller env). */
  jwtFilePath: string | undefined;
}

interface LiveJwtFileEntry {
  cleanupPromise?: Promise<void>;
  dir: string;
  filePath: string;
  pending: Promise<void>;
  removed: boolean;
}

/** Per-run JWT files of runs still in progress, so renewed tokens reach every active agent. */
const liveRunJwtFiles = new Map<string, LiveJwtFileEntry>();

/** Directories removed synchronously if the host exits before async cleanup runs. */
const activeExitDirs = new Set<string>();

const removeAllExitDirsSync = (): void => {
  const dirs = [...activeExitDirs];
  activeExitDirs.clear();
  liveRunJwtFiles.clear();
  for (const dir of dirs) {
    try {
      rmSync(dir, { force: true, recursive: true });
    } catch {
      // best-effort
    }
  }
};

const trackExitDir = (dir: string): void => {
  if (activeExitDirs.size === 0) process.once('exit', removeAllExitDirsSync);
  activeExitDirs.add(dir);
};

const untrackExitDir = (dir: string): void => {
  activeExitDirs.delete(dir);
  if (activeExitDirs.size === 0) process.off('exit', removeAllExitDirsSync);
};

const removeDirSync = (dir: string): void => {
  untrackExitDir(dir);
  try {
    rmSync(dir, { force: true, recursive: true });
  } catch {
    // best-effort
  }
};

/** Distinguishes temporary atomic-write files when renewals overlap in the same process. */
let tempFileCounter = 0;

const createEntry = (dir: string, filePath: string): LiveJwtFileEntry => ({
  dir,
  filePath,
  pending: Promise.resolve(),
  removed: false,
});

const buildHandle = (entry: LiveJwtFileEntry): RunJwtFile => ({
  cleanup: () => {
    if (entry.cleanupPromise) return entry.cleanupPromise;
    entry.removed = true;
    liveRunJwtFiles.delete(entry.filePath);
    // Drain any in-flight atomic write before removing the directory so a
    // concurrent refresh cannot race with `rm`, and share the promise across
    // concurrent callers so nobody observes completion before deletion settles.
    entry.cleanupPromise = (async () => {
      await entry.pending.catch(() => {});
      await rm(entry.dir, { force: true, recursive: true }).catch(() => {});
      untrackExitDir(entry.dir);
    })();
    return entry.cleanupPromise;
  },
  path: entry.filePath,
});

/**
 * Rewrite every live per-run JWT file with a renewed token. Running agent
 * processes and the `lh` commands they invoke cannot see updates to the host's
 * `process.env`, so without this any run outliving its operation token keeps
 * handing nested commands the expired JWT. Writes are serialized per file and
 * replaced atomically with mode 0600; never throws.
 */
export const refreshRunJwtFiles = async (jwt: string): Promise<void> => {
  const entries = [...liveRunJwtFiles.values()];
  await Promise.all(
    entries.map((entry) => {
      const write = async () => {
        if (entry.removed) return;
        tempFileCounter += 1;
        const tmpPath = `${entry.filePath}.${process.pid}.${tempFileCounter}.tmp`;
        try {
          await writeFile(tmpPath, jwt, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
          if (entry.removed) {
            await rm(tmpPath, { force: true }).catch(() => {});
            return;
          }
          await rename(tmpPath, entry.filePath);
        } catch {
          await rm(tmpPath, { force: true }).catch(() => {});
        }
      };
      const task = entry.pending.then(write, write);
      entry.pending = task;
      return task;
    }),
  );
};

/**
 * Write a run's JWT to a per-run file only the current user can read: a fresh
 * `mkdtemp` directory (0700) holding a 0600 file. The caller must call
 * `cleanup` when the run ends; a shared `exit` hook covers the host dying first.
 */
export const createRunJwtFile = async (jwt: string): Promise<RunJwtFile> => {
  const dir = await mkdtemp(path.join(tmpdir(), RUN_JWT_DIR_PREFIX));
  const filePath = path.join(dir, 'jwt');
  trackExitDir(dir);

  try {
    await writeFile(filePath, jwt, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    removeDirSync(dir);
    throw error;
  }

  const entry = createEntry(dir, filePath);
  liveRunJwtFiles.set(filePath, entry);
  return buildHandle(entry);
};

/** Synchronous variant for session factories that register startup controls before awaiting. */
export const createRunJwtFileSync = (jwt: string): RunJwtFile => {
  const dir = mkdtempSync(path.join(tmpdir(), RUN_JWT_DIR_PREFIX));
  const filePath = path.join(dir, 'jwt');
  trackExitDir(dir);

  try {
    writeFileSync(filePath, jwt, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    removeDirSync(dir);
    throw error;
  }

  const entry = createEntry(dir, filePath);
  liveRunJwtFiles.set(filePath, entry);
  return buildHandle(entry);
};

const resolveExistingJwtFile = (
  env: NodeJS.ProcessEnv,
  explicitEnv?: Readonly<Record<string, string | undefined>>,
): { existingPath: string | undefined; skip: boolean; stripInheritedFile: boolean } => {
  // Explicit empty LOBEHUB_JWT is an opt-out in `hydrateJwtFromFile`.
  if (env.LOBEHUB_JWT === '') {
    return { existingPath: undefined, skip: true, stripInheritedFile: false };
  }

  if (explicitEnv && LOBEHUB_JWT_FILE_ENV in explicitEnv) {
    const explicitFile = explicitEnv[LOBEHUB_JWT_FILE_ENV];
    if (explicitFile === '') {
      return { existingPath: undefined, skip: true, stripInheritedFile: false };
    }
    const trimmed = explicitFile?.trim();
    return { existingPath: trimmed || undefined, skip: false, stripInheritedFile: !trimmed };
  }

  // When the caller injected a fresh LOBEHUB_JWT without LOBEHUB_JWT_FILE,
  // ignore any ancestor shell's file pointer and create one for this token
  // (or strip the stale pointer if the injected value is blank).
  if (explicitEnv && 'LOBEHUB_JWT' in explicitEnv && explicitEnv.LOBEHUB_JWT !== undefined) {
    return { existingPath: undefined, skip: false, stripInheritedFile: true };
  }

  if (env[LOBEHUB_JWT_FILE_ENV] === '') {
    return { existingPath: undefined, skip: true, stripInheritedFile: false };
  }
  const inheritedFile = env[LOBEHUB_JWT_FILE_ENV]?.trim();
  if (inheritedFile) {
    return { existingPath: inheritedFile, skip: false, stripInheritedFile: false };
  }

  return { existingPath: undefined, skip: false, stripInheritedFile: false };
};

const withoutJwtFileEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  if (!(LOBEHUB_JWT_FILE_ENV in env)) return env;
  const next = { ...env };
  delete next[LOBEHUB_JWT_FILE_ENV];
  return next;
};

/**
 * Give a spawned heterogeneous agent run a private 0600 JWT file when `env`
 * holds a `LOBEHUB_JWT` and no caller-provided `LOBEHUB_JWT_FILE`.
 */
export const prepareRunJwtEnv = async (
  env: NodeJS.ProcessEnv,
  explicitEnv?: Readonly<Record<string, string | undefined>>,
): Promise<PreparedRunJwtEnv> => {
  const { existingPath, skip, stripInheritedFile } = resolveExistingJwtFile(env, explicitEnv);
  if (skip || existingPath) {
    return { env, jwtFile: undefined, jwtFilePath: existingPath };
  }
  const jwt = env.LOBEHUB_JWT?.trim();
  if (!jwt) {
    return {
      env: stripInheritedFile ? withoutJwtFileEnv(env) : env,
      jwtFile: undefined,
      jwtFilePath: undefined,
    };
  }
  const jwtFile = await createRunJwtFile(jwt);
  return {
    env: { ...env, [LOBEHUB_JWT_FILE_ENV]: jwtFile.path },
    jwtFile,
    jwtFilePath: jwtFile.path,
  };
};

/** Synchronous counterpart of {@link prepareRunJwtEnv}. */
export const prepareRunJwtEnvSync = (
  env: NodeJS.ProcessEnv,
  explicitEnv?: Readonly<Record<string, string | undefined>>,
): PreparedRunJwtEnv => {
  const { existingPath, skip, stripInheritedFile } = resolveExistingJwtFile(env, explicitEnv);
  if (skip || existingPath) {
    return { env, jwtFile: undefined, jwtFilePath: existingPath };
  }
  const jwt = env.LOBEHUB_JWT?.trim();
  if (!jwt) {
    return {
      env: stripInheritedFile ? withoutJwtFileEnv(env) : env,
      jwtFile: undefined,
      jwtFilePath: undefined,
    };
  }
  const jwtFile = createRunJwtFileSync(jwt);
  return {
    env: { ...env, [LOBEHUB_JWT_FILE_ENV]: jwtFile.path },
    jwtFile,
    jwtFilePath: jwtFile.path,
  };
};
