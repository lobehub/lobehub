import { execFile, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import semver from 'semver';

import { fetchLatestVersion, isNewerVersion } from '../commands/update';
import { CLI_BIN_NAMES, resolveCliDirName } from '../constants/identity';
import { cliPackageName, cliVersion } from '../pkg';
import { CONNECT_RETRYABLE_EXIT_CODE } from '../service/connect';
import type { WorkQueue } from './workQueue';

const execFileAsync = promisify(execFile);

/** Env guard preventing recursive re-exec if a staged overlay ever reports an unexpected version. */
export const MANAGED_CLI_REEXEC_ENV = 'LOBEHUB_MANAGED_CLI_REEXEC';
/** Set to `0` to disable background self-updates on managed cloud devices. */
export const MANAGED_CLI_AUTO_UPDATE_ENV = 'LOBEHUB_MANAGED_CLI_AUTO_UPDATE';

const INITIAL_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 30 * 60_000;
const HANDOVER_RETRY_MS = 30_000;
const INSTALL_TIMEOUT_MS = 180_000;
const VERSION_CHECK_TIMEOUT_MS = 30_000;

/** Strict semver token safe to pass as a directory name and npm version specifier. */
const SAFE_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?$/;

export interface ManagedCliPointer {
  entry: string;
  updatedAt?: string;
  version: string;
}

export interface ManagedOverlayConfig {
  binDir: string;
  binNames: string[];
  pointerPath: string;
  prefixDir: string;
  version: string;
  versionsDir: string;
}

export const managedCliRoot = (): string =>
  path.join(os.homedir(), resolveCliDirName(), 'managed-cli');

export const managedCliPointerPath = (): string => path.join(managedCliRoot(), 'pointer.json');

export const managedCliBinDir = (): string => path.join(managedCliRoot(), 'bin');

export const managedCliVersionsDir = (): string => path.join(managedCliRoot(), 'versions');

export const isSafeManagedCliVersion = (version: string): boolean =>
  SAFE_SEMVER_RE.test(version) && semver.valid(version) !== null;

export const managedCliVersionPrefixDir = (version: string): string => {
  if (!isSafeManagedCliVersion(version)) {
    throw new Error(`Invalid managed CLI version: ${version}`);
  }
  return path.join(managedCliVersionsDir(), version);
};

export const managedCliEntryPath = (
  version: string,
  packageName: string = cliPackageName,
): string =>
  path.join(
    managedCliVersionPrefixDir(version),
    'node_modules',
    ...packageName.split('/'),
    'dist',
    'index.js',
  );

export const buildManagedOverlayConfig = (version: string): ManagedOverlayConfig => ({
  binDir: managedCliBinDir(),
  binNames: [...CLI_BIN_NAMES],
  pointerPath: managedCliPointerPath(),
  prefixDir: managedCliVersionPrefixDir(version),
  version,
  versionsDir: managedCliVersionsDir(),
});

export const buildManagedInstallCommand = (
  version: string,
  prefixDir: string,
  packageName: string = cliPackageName,
): { args: string[]; command: string } => {
  if (!isSafeManagedCliVersion(version)) {
    throw new Error(`Invalid managed CLI version: ${version}`);
  }
  return {
    args: [
      'install',
      '--prefix',
      prefixDir,
      '--no-fund',
      '--no-audit',
      '--ignore-scripts',
      `${packageName}@${version}`,
    ],
    command: 'npm',
  };
};

const isPathStrictlyInside = (target: string, parentDir: string): boolean => {
  const rel = path.relative(parentDir, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const safeRealpath = (filePath: string): string => {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
};

export const prependPathDir = (dir: string, currentPath: string | undefined): string => {
  const entries = (currentPath ?? '').split(path.delimiter).filter(Boolean);
  const filtered = entries.filter((entry) => entry !== dir);
  return [dir, ...filtered].join(path.delimiter);
};

/** Reads and validates the persisted managed-CLI overlay pointer, if any. */
export const readManagedCliPointer = async (
  pointerPath = managedCliPointerPath(),
  versionsDir = managedCliVersionsDir(),
): Promise<ManagedCliPointer | undefined> => {
  let raw: string;
  try {
    raw = await readFile(pointerPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object') return undefined;
  const { entry, updatedAt, version } = parsed as Partial<ManagedCliPointer>;
  if (typeof version !== 'string' || typeof entry !== 'string') return undefined;
  if (!isSafeManagedCliVersion(version)) return undefined;
  if (!path.isAbsolute(entry)) return undefined;

  const resolvedVersions = safeRealpath(versionsDir);
  const resolvedEntry = safeRealpath(entry);
  if (!isPathStrictlyInside(resolvedEntry, resolvedVersions)) return undefined;

  return { entry: resolvedEntry, updatedAt, version };
};

const isRunningFromManagedOverlay = (
  entryArg = process.argv[1],
  versionsDir = managedCliVersionsDir(),
): boolean => {
  if (!entryArg) return false;
  return isPathStrictlyInside(safeRealpath(entryArg), safeRealpath(versionsDir));
};

const removeStaleOverlayActivation = async (
  pointerPath = managedCliPointerPath(),
  binDir = managedCliBinDir(),
): Promise<void> => {
  await rm(pointerPath, { force: true }).catch(() => undefined);
  for (const name of CLI_BIN_NAMES) {
    await rm(path.join(binDir, name), { force: true }).catch(() => undefined);
  }
};

/**
 * Atomically points `bin/{lh,lobe,lobehub}` and `pointer.json` at an installed overlay entry,
 * pruning older overlay versions while retaining the previous active version for rollback safety.
 */
export const activateManagedCliOverlay = async (
  overlay: ManagedOverlayConfig,
  entry: string,
): Promise<void> => {
  const previous = await readManagedCliPointer(overlay.pointerPath, overlay.versionsDir);
  await chmod(entry, 0o755).catch(() => undefined);
  await mkdir(overlay.binDir, { mode: 0o755, recursive: true });
  for (const binName of overlay.binNames) {
    const tmpLink = path.join(overlay.binDir, `.${binName}.${process.pid}.tmp`);
    const targetLink = path.join(overlay.binDir, binName);
    await rm(tmpLink, { force: true });
    await symlink(entry, tmpLink);
    await rename(tmpLink, targetLink);
  }

  const pointer: ManagedCliPointer = {
    entry,
    updatedAt: new Date().toISOString(),
    version: overlay.version,
  };
  const tmpPointer = `${overlay.pointerPath}.${process.pid}.tmp`;
  await mkdir(path.dirname(overlay.pointerPath), { mode: 0o755, recursive: true });
  await writeFile(tmpPointer, JSON.stringify(pointer, null, 2), { mode: 0o644 });
  await rename(tmpPointer, overlay.pointerPath);

  // Keep the newly activated version and at most the immediately preceding version.
  const keep = new Set<string>([overlay.version]);
  if (previous?.version) keep.add(previous.version);
  try {
    const entries = await readdir(overlay.versionsDir);
    await Promise.all(
      entries
        .filter((name) => !keep.has(name))
        .map((name) =>
          rm(path.join(overlay.versionsDir, name), { force: true, recursive: true }).catch(
            () => undefined,
          ),
        ),
    );
  } catch {
    // Best-effort cleanup.
  }
};

/**
 * Installs `version` into the user-writable managed overlay under `$HOME/.lobehub/managed-cli`,
 * verifies `--version` matches, and atomically activates it.
 */
export const installManagedCliVersion = async (
  version: string,
  options: {
    executable?: string;
    packageName?: string;
  } = {},
): Promise<string> => {
  if (!isSafeManagedCliVersion(version)) {
    throw new Error(`Invalid managed CLI version: ${version}`);
  }
  const executable = options.executable ?? process.execPath;
  const packageName = options.packageName ?? cliPackageName;
  const overlay = buildManagedOverlayConfig(version);
  const entry = managedCliEntryPath(version, packageName);

  const verifyEntry = async (candidateEntry: string): Promise<boolean> => {
    if (!existsSync(candidateEntry)) return false;
    try {
      const { stdout } = await execFileAsync(executable, [candidateEntry, '--version'], {
        timeout: VERSION_CHECK_TIMEOUT_MS,
      });
      return stdout.trim() === version;
    } catch {
      return false;
    }
  };

  if (!(await verifyEntry(entry))) {
    await mkdir(overlay.versionsDir, { mode: 0o755, recursive: true });
    const stagingDir = path.join(overlay.versionsDir, `.staging-${version}-${process.pid}`);
    await rm(stagingDir, { force: true, recursive: true });
    await mkdir(stagingDir, { mode: 0o755, recursive: true });
    try {
      const installCmd = buildManagedInstallCommand(version, stagingDir, packageName);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(installCmd.command, installCmd.args, {
          stdio: 'pipe',
          timeout: INSTALL_TIMEOUT_MS,
        });
        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderr.length < 4096) stderr += chunk.toString('utf8');
        });
        child.once('error', reject);
        child.once('close', (code, signal) => {
          if (code === 0) resolve();
          else {
            reject(
              new Error(
                `Managed CLI install failed (${signal ?? code})${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
              ),
            );
          }
        });
      });

      const stagedEntry = path.join(
        stagingDir,
        'node_modules',
        ...packageName.split('/'),
        'dist',
        'index.js',
      );
      if (!(await verifyEntry(stagedEntry))) {
        throw new Error(`Installed managed CLI did not report expected version ${version}.`);
      }

      await rm(overlay.prefixDir, { force: true, recursive: true });
      await rename(stagingDir, overlay.prefixDir);
    } catch (error) {
      await rm(stagingDir, { force: true, recursive: true }).catch(() => undefined);
      throw error;
    }
  }

  await activateManagedCliOverlay(overlay, entry);
  return entry;
};

export interface ManagedOverlayHandoffResult {
  exitCode: number | null;
  handedOff: boolean;
  signal: NodeJS.Signals | null;
}

/**
 * Hands off `lh connect --managed` to a newer user-space CLI overlay in `$HOME/.lobehub/managed-cli`
 * before opening the gateway connection. When already running from the overlay, prepends its `bin`
 * directory to `process.env.PATH` so child agents and terminals resolve the updated `lh`.
 * When the base image has caught up to or surpassed an older overlay, cleans up the stale pointer.
 */
export const maybeExecManagedCliOverlay = async (
  options: {
    argv?: string[];
    currentVersion?: string;
    env?: NodeJS.ProcessEnv;
    executable?: string;
    log?: (message: string) => void;
    pointerPath?: string;
    versionsDir?: string;
    binDir?: string;
  } = {},
): Promise<ManagedOverlayHandoffResult> => {
  if (process.platform === 'win32') return { exitCode: null, handedOff: false, signal: null };

  const currentVersion = options.currentVersion ?? cliVersion;
  const env = options.env ?? process.env;
  const argv = options.argv ?? process.argv;
  const executable = options.executable ?? process.execPath;
  const pointerPath = options.pointerPath ?? managedCliPointerPath();
  const versionsDir = options.versionsDir ?? managedCliVersionsDir();
  const binDir = options.binDir ?? managedCliBinDir();
  const log = options.log;

  if (isRunningFromManagedOverlay(argv[1], versionsDir)) {
    if (existsSync(binDir)) {
      env.PATH = prependPathDir(binDir, env.PATH);
    }
    return { exitCode: null, handedOff: false, signal: null };
  }

  if (!existsSync(pointerPath)) return { exitCode: null, handedOff: false, signal: null };

  const pointer = await readManagedCliPointer(pointerPath, versionsDir);
  if (!pointer) return { exitCode: null, handedOff: false, signal: null };

  if (!isNewerVersion(pointer.version, currentVersion)) {
    // Base runner image is at least as new as the overlay; retire the stale overlay activation
    // so neither this process nor child shells downgrade to an older overlay binary.
    await removeStaleOverlayActivation(pointerPath, binDir);
    return { exitCode: null, handedOff: false, signal: null };
  }

  if (env[MANAGED_CLI_REEXEC_ENV] === '1') {
    log?.(
      `Skipping managed CLI re-exec to ${pointer.version} (re-exec guard already set); continuing on ${currentVersion}.`,
    );
    return { exitCode: null, handedOff: false, signal: null };
  }

  if (!existsSync(pointer.entry)) {
    log?.(
      `Managed CLI overlay entry missing for ${pointer.version}; continuing on ${currentVersion}.`,
    );
    return { exitCode: null, handedOff: false, signal: null };
  }

  log?.(`Handing off managed CLI from ${currentVersion} to ${pointer.version}.`);

  return await new Promise<ManagedOverlayHandoffResult>((resolve) => {
    const childEnv: NodeJS.ProcessEnv = {
      ...env,
      [MANAGED_CLI_REEXEC_ENV]: '1',
      ...(existsSync(binDir) ? { PATH: prependPathDir(binDir, env.PATH) } : {}),
    };
    const child = spawn(executable, [pointer.entry, ...argv.slice(2)], {
      env: childEnv,
      stdio: 'inherit',
    });

    const forwardSigint = () => child.kill('SIGINT');
    const forwardSigterm = () => child.kill('SIGTERM');
    process.on('SIGINT', forwardSigint);
    process.on('SIGTERM', forwardSigterm);

    const detach = () => {
      process.off('SIGINT', forwardSigint);
      process.off('SIGTERM', forwardSigterm);
    };

    child.once('error', (err) => {
      detach();
      log?.(
        `Failed to launch managed CLI overlay ${pointer.version}: ${err.message}; continuing on ${currentVersion}.`,
      );
      resolve({ exitCode: null, handedOff: false, signal: null });
    });

    child.once('exit', (code, signal) => {
      detach();
      resolve({ exitCode: code, handedOff: true, signal });
    });
  });
};

export interface ManagedCliAutoUpdaterOptions {
  checkIntervalMs?: number;
  currentVersion: string;
  fetchLatest?: () => Promise<string>;
  handoverRetryMs?: number;
  initialDelayMs?: number;
  installVersion?: (version: string) => Promise<string>;
  isConnected: () => boolean;
  log: (message: string) => void;
  shutdown: (exitCode: number) => Promise<void>;
  work: Pick<WorkQueue, 'closed' | 'open' | 'running' | 'tryClose'>;
}

/**
 * Periodically checks npm `latest` on managed cloud devices, stages newer CLI versions into
 * `$HOME/.lobehub/managed-cli` in the background, and exits cleanly once idle so the platform
 * supervisor (`rc-kube`) immediately restarts `lh connect --managed` onto the new version.
 */
export class ManagedCliAutoUpdater {
  private initialTimer?: NodeJS.Timeout;
  private checkTimer?: NodeJS.Timeout;
  private handoverTimer?: NodeJS.Timeout;
  private stopped = false;
  private ticking = false;
  private stagedVersion?: string;
  private waitingFor = '';
  private readonly failed = new Set<string>();

  constructor(private readonly options: ManagedCliAutoUpdaterOptions) {}

  start(): void {
    if (this.stopped) return;
    this.initialTimer = setTimeout(
      () => void this.tick(),
      this.options.initialDelayMs ?? INITIAL_CHECK_DELAY_MS,
    );
    this.initialTimer.unref();

    this.checkTimer = setInterval(
      () => void this.tick(),
      this.options.checkIntervalMs ?? CHECK_INTERVAL_MS,
    );
    this.checkTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.initialTimer);
    clearInterval(this.checkTimer);
    clearTimeout(this.handoverTimer);
    this.initialTimer = undefined;
    this.checkTimer = undefined;
    this.handoverTimer = undefined;
  }

  async tick(): Promise<void> {
    if (this.stopped || this.ticking || !this.options.isConnected()) return;
    if (this.options.work.closed) return;

    this.ticking = true;
    try {
      if (this.stagedVersion) {
        await this.tryHandover(this.stagedVersion);
        return;
      }

      const fetchLatest =
        this.options.fetchLatest ?? (() => fetchLatestVersion(cliPackageName, 'latest'));
      const latest = (await fetchLatest()).trim();
      if (!isSafeManagedCliVersion(latest)) return;
      if (!isNewerVersion(latest, this.options.currentVersion)) return;
      if (this.failed.has(latest)) return;

      this.options.log(
        `Managed CLI ${latest} is available (running ${this.options.currentVersion}); staging update in background.`,
      );
      const installVersion =
        this.options.installVersion ?? ((ver: string) => installManagedCliVersion(ver));
      try {
        await installVersion(latest);
      } catch (installError) {
        this.failed.add(latest);
        throw installError;
      }
      if (this.stopped) return;

      this.stagedVersion = latest;
      this.options.log(`Managed CLI ${latest} staged; will restart when this device becomes idle.`);
      await this.tryHandover(latest);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log(`Managed CLI auto-update check failed: ${message}`);
    } finally {
      this.ticking = false;
    }
  }

  private async tryHandover(version: string): Promise<void> {
    if (this.stopped || !this.options.isConnected()) return;

    const running = this.options.work.running().join(', ');
    if (running && running !== this.waitingFor) {
      this.options.log(`Managed CLI ${version} waits for: ${running}.`);
    }
    this.waitingFor = running;

    if (!this.options.work.tryClose()) {
      clearTimeout(this.handoverTimer);
      this.handoverTimer = setTimeout(
        () => void this.tick(),
        this.options.handoverRetryMs ?? HANDOVER_RETRY_MS,
      );
      this.handoverTimer.unref();
      return;
    }

    clearTimeout(this.handoverTimer);
    this.handoverTimer = undefined;
    try {
      this.options.log(`Restarting managed CLI from ${this.options.currentVersion} to ${version}.`);
      await this.options.shutdown(CONNECT_RETRYABLE_EXIT_CODE);
    } catch (error) {
      this.options.work.open();
      this.failed.add(version);
      this.stagedVersion = undefined;
      const message = error instanceof Error ? error.message : String(error);
      this.options.log(`Managed CLI handover to ${version} failed: ${message}`);
    }
  }
}

export const createManagedCliAutoUpdater = ({
  client,
  log,
  managed,
  shutdown,
  work,
}: {
  client: { readonly connectionStatus: string };
  log: (message: string) => void;
  managed: boolean;
  shutdown: (exitCode: number) => Promise<void>;
  work: WorkQueue;
}): ManagedCliAutoUpdater | undefined => {
  if (!managed || process.platform === 'win32') return undefined;
  if (process.env[MANAGED_CLI_AUTO_UPDATE_ENV] === '0') return undefined;

  const updater = new ManagedCliAutoUpdater({
    currentVersion: cliVersion,
    isConnected: () => client.connectionStatus === 'connected',
    log,
    shutdown,
    work,
  });
  updater.start();
  return updater;
};
