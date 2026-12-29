import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {
  DeviceCliRestartParams,
  DeviceCliUpdateOperation,
  DeviceCliUpdateState,
} from '@lobechat/types';
import semver from 'semver';

import {
  buildInstallCommand,
  detectPackageManager,
  fetchLatestVersion,
  isNewerVersion,
} from '../commands/update';
import { resolveCliDirName } from '../constants/identity';
import { cliPackageName, cliVersion } from '../pkg';
import { CONNECT_RETRYABLE_EXIT_CODE } from '../service/connect';
import { readConnectServices, serviceRestartsAfterExit } from '../service/status';
import { type MaintenanceConfig, writeMaintenanceState } from './maintenanceWorker';
import {
  buildManagedInstallCommand,
  buildManagedOverlayConfig,
  managedCliBaseVersion,
  managedCliDistTag,
  managedCliEntryPath,
  readPinnedManagedTargetVersion,
} from './managedCli';
import { getLogPath } from './manager';
import type { WorkKind, WorkQueue } from './workQueue';

/**
 * What a restart someone asked for waits on. Everything else in the queue could hold it back for
 * hours, such as an open terminal, so it cuts that; the automatic handover waits for all of it.
 */
const RESTART_WAITS_FOR: WorkKind[] = ['agent run', 'exec session', 'request', 'shell'];

/**
 * Who starts the replacement process: the maintenance worker relaunches a CLI daemon, while a
 * systemd service or managed cloud-device supervisor (`rc-kube`) starts the new code after exit.
 */
type MaintenanceMode = 'daemon' | 'managed' | 'service';

/** Updates and restarts this process, for every workspace connection it owns. */
export class CliMaintenance {
  private readonly instanceId = randomUUID();
  private readonly directory = path.join(os.homedir(), resolveCliDirName(), 'cli-maintenance');
  private readonly statePath = path.join(this.directory, 'state.json');
  private child?: ChildProcess;
  private acknowledged = false;
  private latestVersion?: string;
  private mode?: Promise<MaintenanceMode | undefined>;

  constructor(
    private readonly options: {
      daemon: boolean;
      getServerTargetVersion?: () => string | undefined;
      managed?: boolean;
      restartArgs: string[];
      shutdown: (exitCode: number) => Promise<void>;
      work: WorkQueue;
    },
  ) {}

  private async readOperation(
    file = this.statePath,
  ): Promise<DeviceCliUpdateOperation | undefined> {
    try {
      return JSON.parse(await readFile(file, 'utf8')) as DeviceCliUpdateOperation;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async workerPath() {
    const entry = await realpath(process.argv[1]);
    const worker = path.join(path.dirname(entry), 'maintenanceWorker.mjs');
    await stat(worker);
    return worker;
  }

  /** The unit's MainPID and restart policy are fixed for this process, so resolve them once. */
  private resolveMode(): Promise<MaintenanceMode | undefined> {
    this.mode ??= (async () => {
      if (process.platform === 'win32') return undefined;
      if (this.options.managed) return 'managed';
      if (this.options.daemon) return 'daemon';
      const { services, unavailableScopes } = await readConnectServices();
      const managed = services.some(
        (service) =>
          service.mainPid === process.pid &&
          serviceRestartsAfterExit(service, CONNECT_RETRYABLE_EXIT_CODE),
      );
      // An unreadable manager may still own this process; check again on the next request.
      if (!managed && unavailableScopes.length > 0) this.mode = undefined;
      return managed ? 'service' : undefined;
    })();
    return this.mode;
  }

  getState = async (): Promise<DeviceCliUpdateState> => {
    let supported = (await this.resolveMode()) !== undefined;
    try {
      if (supported) await this.workerPath();
    } catch {
      supported = false;
    }
    let operation = await this.readOperation();
    // A replacement process on a different version cannot complete this receipt.
    // Surface failure so a historical request does not permanently lock the UI.
    if (
      operation &&
      operation.stage !== 'failed' &&
      operation.fromInstanceId !== this.instanceId &&
      operation.targetVersion !== cliVersion
    ) {
      operation = {
        ...operation,
        error:
          'The device reconnected on a different CLI version. Check for updates before retrying.',
        stage: 'failed',
      };
    }
    return {
      activeTasks: this.options.work.count(...RESTART_WAITS_FOR),
      currentVersion: cliVersion,
      instanceId: this.instanceId,
      latestVersion: this.latestVersion,
      operation,
      supported,
      unsupportedReason: supported
        ? undefined
        : 'Use an installed CLI with lh connect --daemon on macOS or Linux, or a systemd connect service that restarts on failure. Foreground connections must be maintained on the device.',
    };
  };

  check = async (): Promise<DeviceCliUpdateState> => {
    if (this.options.work.closed) return this.getState();
    if (this.options.managed) {
      const pinned = readPinnedManagedTargetVersion(this.options.getServerTargetVersion?.());
      if (pinned) {
        this.latestVersion = pinned.version !== cliVersion ? pinned.version : undefined;
        await rm(this.statePath, { force: true });
        return this.getState();
      }
      const distTag = managedCliDistTag();
      const latest = await fetchLatestVersion(cliPackageName, distTag);
      if (!semver.valid(latest))
        throw new Error('The package registry returned an invalid CLI version.');
      if (this.options.work.closed) return this.getState();
      this.latestVersion = latest !== cliVersion ? latest : undefined;
      await rm(this.statePath, { force: true });
      return this.getState();
    }
    const latest = await fetchLatestVersion(cliPackageName, 'latest');
    if (!semver.valid(latest))
      throw new Error('The package registry returned an invalid CLI version.');
    if (this.options.work.closed) return this.getState();
    this.latestVersion = isNewerVersion(latest, cliVersion) ? latest : undefined;
    await rm(this.statePath, { force: true });
    return this.getState();
  };

  restart = async ({
    requestId,
    update,
  }: DeviceCliRestartParams): Promise<DeviceCliUpdateState> => {
    // Also validate at the device boundary; requests must never choose a filesystem path.
    if (
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId) ||
      typeof update !== 'boolean'
    ) {
      throw new Error('Invalid CLI maintenance request');
    }
    if (this.options.work.closed) return this.getState();
    this.options.work.close();
    const receipt = path.join(this.directory, `${requestId}.json`);
    try {
      const previous = await this.readOperation(receipt);
      if (previous) {
        this.options.work.open();
        return { ...(await this.getState()), operation: previous };
      }
      const state = await this.getState();
      if (!state.supported) throw new Error(state.unsupportedReason);
      if (state.activeTasks > 0)
        throw new Error('This device has active tasks. Wait for them to finish before restarting.');
      if (update && !this.latestVersion)
        throw new Error('Check for updates before updating this CLI.');
      const mode = await this.resolveMode();
      const operation: DeviceCliUpdateOperation = {
        fromInstanceId: this.instanceId,
        id: requestId,
        kind: update ? 'update' : 'restart',
        stage: update ? 'updating' : 'restarting',
        targetVersion: update ? this.latestVersion! : cliVersion,
      };
      await mkdir(this.directory, { mode: 0o700, recursive: true });
      const worker = path.join(this.directory, `${requestId}.mjs`);
      const configPath = path.join(this.directory, `${requestId}.config.json`);
      await copyFile(await this.workerPath(), worker);
      const pinnedTarget =
        mode === 'managed'
          ? readPinnedManagedTargetVersion(this.options.getServerTargetVersion?.())
          : undefined;
      const baseVersion = mode === 'managed' ? managedCliBaseVersion() : undefined;
      const shouldPin =
        mode === 'managed' &&
        update &&
        (Boolean(pinnedTarget) ||
          semver.lt(operation.targetVersion, cliVersion) ||
          Boolean(baseVersion && semver.lt(operation.targetVersion, baseVersion)));
      const managedOverlay =
        mode === 'managed' && update
          ? buildManagedOverlayConfig(operation.targetVersion, { pinned: shouldPin })
          : undefined;
      const config: MaintenanceConfig = {
        entry: managedOverlay
          ? managedCliEntryPath(operation.targetVersion, cliPackageName)
          : process.argv[1],
        executable: process.execPath,
        install: !update
          ? undefined
          : managedOverlay
            ? buildManagedInstallCommand(
                operation.targetVersion,
                managedOverlay.prefixDir,
                cliPackageName,
              )
            : buildInstallCommand(
                detectPackageManager(),
                `${cliPackageName}@${operation.targetVersion}`,
              ),
        ...(managedOverlay ? { managedOverlay } : {}),
        operation,
        parentPid: process.pid,
        receiptPath: receipt,
        restartArgs: mode === 'daemon' ? this.options.restartArgs : undefined,
        statePath: this.statePath,
      };
      await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
      await writeFile(receipt, JSON.stringify(operation), { flag: 'wx', mode: 0o600 });
      await writeMaintenanceState(this.statePath, operation);
      const failed = async (message: string) => {
        const latest = await this.readOperation();
        if (latest?.id === requestId && latest.stage !== 'failed') {
          const failure: DeviceCliUpdateOperation = {
            ...operation,
            error: message,
            stage: 'failed',
          };
          await writeMaintenanceState(receipt, failure);
          await writeMaintenanceState(this.statePath, failure);
        }
        await rm(configPath, { force: true });
        await rm(worker, { force: true });
        this.options.work.open();
      };
      const log = await open(getLogPath(), 'a', 0o600);
      try {
        this.child = spawn(process.execPath, [worker, '--maintenance-config', configPath], {
          detached: true,
          stdio: ['ignore', log.fd, log.fd, 'ipc'],
        });
        // Register before yielding: spawn errors can arrive while closing our log FD.
        this.child.once('error', (error) => void failed(error.message).catch(console.error));
        this.child.once(
          'exit',
          () =>
            void failed(
              'CLI maintenance stopped before the connection restarted. See lh connect logs.',
            ).catch(console.error),
        );
      } finally {
        await log.close();
      }
      this.acknowledged = false;
      const child = this.child;
      child.on('message', (message: { type: string }) => {
        if (message.type === 'ready-to-restart') {
          const exitCode =
            mode === 'service' || mode === 'managed' ? CONNECT_RETRYABLE_EXIT_CODE : 0;
          void this.options
            .shutdown(exitCode)
            .catch((error) => console.error('CLI restart failed', error));
        }
      });
      child.unref();
      return this.getState();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        const saved = await this.readOperation(receipt);
        if (saved) {
          const failed: DeviceCliUpdateOperation = { ...saved, error: message, stage: 'failed' };
          await writeMaintenanceState(receipt, failed);
          await writeMaintenanceState(this.statePath, failed);
        }
      } finally {
        this.options.work.open();
      }
      throw new Error(`CLI_MAINTENANCE_REJECTED: ${message}`, { cause: error });
    }
  };

  /** Called only after sending the restart RPC acknowledgement. */
  afterResponse() {
    if (!this.child?.connected || this.acknowledged) return;
    this.acknowledged = true;
    this.child.send({ type: 'start' });
  }
}
