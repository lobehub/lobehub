import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type {
  AuvClient,
  AuvConnection,
  AuvDaemon,
  createAuv,
  Device,
  RunnerClass,
  startAuv,
} from '@auv-js/sdk/node';
import {
  type AuvRunCommandParams,
  type AuvRunCommandResult,
  createComputerInUseResult,
  getAuvForegroundUse,
  getAuvTarget,
  isAuvSetupArgv,
  normalizeAuvArgv,
  runAuvCommand,
} from '@lobechat/device-control/computer-use';
import { powerMonitor } from 'electron';

import type { App } from '@/core/App';
import { type ForegroundDesktop, ForegroundGate } from '@/modules/computerUse/ForegroundGate';
import { ensureAppInFront, readFrontApp } from '@/modules/computerUse/frontApp';
import { watchForReturn } from '@/modules/computerUse/returnWatcher';
import { createLogger } from '@/utils/logger';

import { ServiceModule } from './index';

const logger = createLogger('services:AuvSrv');

export interface AuvSdkRuntime {
  createAuv: typeof createAuv;
  startAuv: typeof startAuv;
}

export type AuvConnectionStatus = 'connected' | 'connecting' | 'disconnected' | 'error';

export interface AuvDeviceInfo {
  id: string;
  labels: Record<string, string>;
  local: boolean;
  name: string;
  platform: Device['platform'];
}

export interface AuvRunnerClassInfo {
  available: boolean;
  deviceId?: string;
  displayName: string;
  id: string;
  supportedLifecycles: RunnerClass['supportedLifecycles'];
}

export type { AuvRunCommandParams, AuvRunCommandResult };

export interface AuvCliExecutionOptions {
  argv: string[];
  binaryPath: string;
  /** Launcher token of the app-owned daemon; written to the CLI's stdin, never argv or env. */
  credential: string;
  endpoint: string;
  /** LobeHub Computer Use.app of this build: `setup macos-helper` manages only it. */
  macosHelperApp?: string;
  /** Run store for `invoke`; `setup` does not take `--store-root`. */
  storeRoot?: string;
}

export interface AuvConnectionSnapshot {
  devices: AuvDeviceInfo[];
  error?: string;
  runnerClasses: AuvRunnerClassInfo[];
  status: AuvConnectionStatus;
  transport?: 'npipe' | 'unix';
}

export interface AuvRuntimeDependencies {
  /** The desktop to protect from Computer Use, or `undefined` where that is not supported. */
  createForegroundDesktop: (getClient: () => AuvClient) => ForegroundDesktop | undefined;
  hostname: () => string;
  loadSdk: () => Promise<AuvSdkRuntime>;
  platform: NodeJS.Platform;
  resolveBinaryPath: () => Promise<string>;
  /** LobeHub Computer Use.app shipped in this build, or `undefined` without one. */
  resolveMacosHelperApp: () => Promise<string | undefined>;
  runCli: (options: AuvCliExecutionOptions) => Promise<{ stderr: string; stdout: string }>;
}

const resolveAuvBinaryPath = async (): Promise<string> => {
  const executable = process.platform === 'win32' ? 'auv.exe' : 'auv';
  const packagedBinary = process.resourcesPath
    ? path.join(process.resourcesPath, 'bin', executable)
    : undefined;

  if (packagedBinary) {
    try {
      await access(packagedBinary);
      return packagedBinary;
    } catch {
      // Development resolves the platform-matched executable from @auv-js/cli.
    }
  }

  const { binaryPath } = await import('@auv-js/cli/binary');
  return binaryPath();
};

export const COMPUTER_USE_HELPER_APP_NAME = 'LobeHub Computer Use.app';

/**
 * Packaging embeds the signed helper at `LobeHub.app/Contents/Library/Helpers`
 * (see scripts/computerUseHelper.mjs). Development builds have none unless
 * AUV_MACOS_HELPER_APP names one.
 */
const resolveMacosHelperApp = async (): Promise<string | undefined> => {
  if (process.platform !== 'darwin') return undefined;
  if (process.env.AUV_MACOS_HELPER_APP) return process.env.AUV_MACOS_HELPER_APP;
  if (!process.resourcesPath) return undefined;

  const helperApp = path.resolve(
    process.resourcesPath,
    '..',
    'Library',
    'Helpers',
    COMPUTER_USE_HELPER_APP_NAME,
  );
  try {
    await access(helperApp);
    return helperApp;
  } catch {
    return undefined;
  }
};

const execFileAsync = promisify(execFile);

const runAuvCli = async ({
  argv,
  binaryPath,
  credential,
  endpoint,
  macosHelperApp,
  storeRoot,
}: AuvCliExecutionOptions): Promise<{ stderr: string; stdout: string }> => {
  // `--credential-stdin` is a root flag, so it must precede the subcommand.
  const args = ['--credential-stdin', ...argv, ...(storeRoot ? ['--store-root', storeRoot] : [])];
  const pending = execFileAsync(binaryPath, args, {
    encoding: 'utf8',
    // The CLI reads the helper app from the environment, so argv never names one.
    env: {
      ...process.env,
      AUV_ENDPOINT: endpoint,
      ...(macosHelperApp && { AUV_MACOS_HELPER_APP: macosHelperApp }),
    },
    maxBuffer: 4 * 1024 * 1024,
    timeout: 120_000,
    windowsHide: true,
  });
  pending.child.stdin?.end(`${credential}\n`);
  const { stderr, stdout } = await pending;

  return { stderr, stdout };
};

const LOCAL_RUNNER_CLASS = 'auv.core.local';
/** The first read of a daemon loads its native bridge; a busy computer must not hold a command back. */
const WINDOW_CALL_TIMEOUT_MS = 5000;

/**
 * Only macOS: this is where it was tried. Electron also reports an idle time on
 * Linux, but a constant 0 on some desktops, which would block every command.
 */
const createForegroundDesktop: AuvRuntimeDependencies['createForegroundDesktop'] = (getClient) => {
  if (process.platform !== 'darwin') return undefined;

  const getWindows = async () => getClient().runner({ runnerClass: LOCAL_RUNNER_CLASS }).windows;
  const callOptions = () => ({ signal: AbortSignal.timeout(WINDOW_CALL_TIMEOUT_MS) });

  return {
    focusWindow: async ({ id, processId }) => {
      // The app first: if its window was closed meanwhile, the app is in front at least.
      if (processId) await ensureAppInFront(processId);
      if (id) await (await getWindows()).from(id).setFocus(callOptions());
    },
    // Not `resolve({ frontmost: true })`: it goes by application id, and picks a
    // wrong window when two running apps share one or the front app has none.
    readFrontWindow: async () => {
      const [app, windows] = await Promise.all([
        readFrontApp().catch((error) => {
          logger.debug('Could not read the front app:', error);
          return undefined;
        }),
        getWindows()
          .then((client) => client.list(callOptions()))
          .catch((error) => {
            logger.debug('Could not list the windows:', error);
            return [];
          }),
      ]);
      const front = windows.find(
        ({ window }) => window.state?.isFocused && (!app || window.processId === app.processId),
      );
      if (!app && !front) return undefined;
      return {
        applicationId: app?.applicationId ?? front?.window.applicationId,
        id: front?.id,
        processId: app?.processId ?? front?.window.processId,
      };
    },
    readWindowProcessId: async (id) => {
      try {
        const windows = await (await getWindows()).list(callOptions());
        return windows.find((window) => window.id === id)?.window.processId;
      } catch (error) {
        logger.debug('Could not list the windows:', error);
        return undefined;
      }
    },
    readIdleSeconds: () => powerMonitor.getSystemIdleTime(),
    watchForReturn,
  };
};

const defaultDependencies: AuvRuntimeDependencies = {
  createForegroundDesktop,
  hostname: os.hostname,
  loadSdk: () => import('@auv-js/sdk/node'),
  platform: process.platform,
  resolveBinaryPath: resolveAuvBinaryPath,
  resolveMacosHelperApp,
  runCli: runAuvCli,
};

const normalizeHostname = (hostname: string) => hostname.replace(/\.(?:lan|local)$/i, '');

const serializeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Owns the AUV SDK connection and, when needed, the embedded daemon lifecycle.
 * Renderer callers only receive serializable snapshots; raw SDK and child-process
 * handles remain in the Electron main process.
 */
export default class AuvService extends ServiceModule {
  private client: AuvClient | null = null;
  private connectInFlight: Promise<AuvConnectionSnapshot> | null = null;
  private connection: AuvConnection | null = null;
  private daemon: AuvDaemon | null = null;
  private binaryPath: string | null = null;
  private readonly foregroundGate: ForegroundGate | undefined;
  private macosHelperApp: string | undefined;
  private snapshot: AuvConnectionSnapshot = {
    devices: [],
    runnerClasses: [],
    status: 'disconnected',
  };

  constructor(
    app: App,
    private readonly dependencies: AuvRuntimeDependencies = defaultDependencies,
  ) {
    super(app);
    const desktop = dependencies.createForegroundDesktop(() => {
      // Not `getClient()`: looking after the front window must not start a new daemon.
      if (!this.client) throw new Error('AUV is not connected');
      return this.client;
    });
    this.foregroundGate = desktop && new ForegroundGate(desktop);
  }

  /** Connect once and return a fresh inventory of the target AUV daemon. */
  async connect(): Promise<AuvConnectionSnapshot> {
    if (this.connectInFlight) return this.connectInFlight;

    if (this.connection && this.client) {
      return this.refreshSnapshot();
    }

    this.snapshot = { devices: [], runnerClasses: [], status: 'connecting' };
    const task = this.open().finally(() => {
      this.connectInFlight = null;
    });
    this.connectInFlight = task;
    return task;
  }

  /** Close the SDK transport and stop an app-owned daemon, if one was started. */
  async disconnect(): Promise<AuvConnectionSnapshot> {
    if (this.connectInFlight) {
      try {
        await this.connectInFlight;
      } catch {
        // The failed connection path already released any partially-owned handles.
      }
    }

    // Giving the front window back needs the connection that is closed below.
    await this.foregroundGate?.close();

    const connection = this.connection;
    const daemon = this.daemon;
    this.client = null;
    this.connection = null;
    this.daemon = null;
    this.binaryPath = null;
    this.macosHelperApp = undefined;

    const errors: unknown[] = [];
    try {
      await connection?.close();
    } catch (error) {
      errors.push(error);
    }

    try {
      await daemon?.stop();
    } catch (error) {
      errors.push(error);
    }

    this.snapshot = { devices: [], runnerClasses: [], status: 'disconnected' };
    if (errors.length > 0) throw errors[0];
    return this.getSnapshot();
  }

  getSnapshot(): AuvConnectionSnapshot {
    return {
      ...this.snapshot,
      devices: this.snapshot.devices.map((device) => ({ ...device, labels: { ...device.labels } })),
      runnerClasses: this.snapshot.runnerClasses.map((runnerClass) => ({ ...runnerClass })),
    };
  }

  /** Let other main-process modules use AUV without learning its lifecycle rules. */
  async getClient(): Promise<AuvClient> {
    if (!this.client) await this.connect();
    return this.client!;
  }

  /**
   * Triggering workflow: AuvCtr / GatewayConnectionCtr `runCommand` -> runCommand
   * -> {@link ForegroundGate}, which may hold it back while a person uses the computer
   * -> private app-owned CLI invocation; preserve output on nonzero exits.
   */
  async runCommand(params: AuvRunCommandParams): Promise<AuvRunCommandResult> {
    const argv = normalizeAuvArgv(params, {
      macosHelperSetup: this.dependencies.platform === 'darwin',
    });
    const isSetup = isAuvSetupArgv(argv);
    await this.getClient();
    const binaryPath = this.binaryPath;
    const credential = this.daemon?.connectionOptions.credential;
    // The CLI needs the listener URI; `connectionOptions.endpoint` drops the `unix://` scheme.
    const endpoint = this.daemon?.endpoints[0];
    if (!binaryPath || !credential || !endpoint) throw new Error('AUV is not connected');
    const macosHelperApp = this.macosHelperApp;
    // Without the shipped app, the CLI would manage the official AUV Helper instead.
    if (isSetup && !macosHelperApp) {
      throw new Error(`${COMPUTER_USE_HELPER_APP_NAME} is not bundled in this LobeHub build`);
    }

    const execute = () =>
      runAuvCommand(params, argv, (cliArgv) =>
        this.dependencies.runCli({
          argv: cliArgv,
          binaryPath,
          credential,
          endpoint,
          macosHelperApp,
          ...(!isSetup && { storeRoot: path.join(this.app.appStoragePath, 'auv', 'runs') }),
        }),
      );
    if (!this.foregroundGate) return execute();

    const run = await this.foregroundGate.run(
      getAuvForegroundUse(argv),
      execute,
      getAuvTarget(argv),
    );
    return run.ran ? run.value : createComputerInUseResult(params);
  }

  destroy() {
    void this.disconnect().catch((error) => logger.warn('Failed to stop AUV cleanly:', error));
  }

  private async open(): Promise<AuvConnectionSnapshot> {
    let connection: AuvConnection | null = null;
    let daemon: AuvDaemon | null = null;

    try {
      const sdk = await this.dependencies.loadSdk();
      const binaryPath =
        process.env.AUV_BINARY_PATH || (await this.dependencies.resolveBinaryPath());
      const auvRoot = path.join(this.app.appStoragePath, 'auv');
      const macosHelperApp = await this.dependencies.resolveMacosHelperApp();
      // Without `local.listen` the SDK binds an owner-only Unix socket or named
      // pipe, and the default `launcher-token` auth admits only callers holding
      // this launch's token: this process and the CLI children it hands it to.
      daemon = await sdk.startAuv({
        binaryPath,
        noRegister: true,
        // The daemon then trusts LobeHub Computer Use.app instead of the official AUV Helper.
        ...(macosHelperApp && { platforms: { macos: { helperApp: macosHelperApp } } }),
        storeRoot: path.join(auvRoot, 'store'),
      });

      const { credential, local, transport } = daemon.connectionOptions;
      if (!local || (transport !== 'unix' && transport !== 'npipe')) {
        throw new Error(`AUV refused non-private transport: ${transport}`);
      }
      if (!credential) throw new Error('AUV daemon did not issue a launcher token');

      connection = await daemon.connect();
      const client = sdk.createAuv(connection);
      await client.health.check();

      this.connection = connection;
      this.daemon = daemon;
      this.binaryPath = binaryPath;
      this.macosHelperApp = macosHelperApp;
      this.client = client;
      this.snapshot = { devices: [], runnerClasses: [], status: 'connected', transport };

      const snapshot = await this.refreshSnapshot();
      logger.info(
        `Connected to app-owned AUV via ${transport}; devices: ${snapshot.devices.map((device) => device.name).join(', ')}`,
      );
      return snapshot;
    } catch (error) {
      await connection?.close().catch(() => undefined);
      await daemon?.stop().catch(() => undefined);
      this.connection = null;
      this.daemon = null;
      this.binaryPath = null;
      this.macosHelperApp = undefined;
      this.client = null;
      this.snapshot = {
        devices: [],
        error: serializeError(error),
        runnerClasses: [],
        status: 'error',
      };
      throw error;
    }
  }

  private async refreshSnapshot(): Promise<AuvConnectionSnapshot> {
    if (!this.client) throw new Error('AUV is not connected');

    const devices = await this.client.devices.list();
    const localName = normalizeHostname(this.dependencies.hostname());
    const deviceInfo = devices.map((device) => this.toDeviceInfo(device, localName));
    // Local IPC connections are already scoped to the app-owned daemon. The SDK
    // rejects an explicit device selector on this transport.
    const runnerClasses = await this.client.runners.listClasses();

    this.snapshot = {
      devices: deviceInfo,
      runnerClasses: runnerClasses.map(this.toRunnerClassInfo),
      status: 'connected',
      transport: this.snapshot.transport,
    };
    return this.getSnapshot();
  }

  private toDeviceInfo(device: Device, localName: string): AuvDeviceInfo {
    return {
      id: device.id,
      labels: { ...device.labels },
      local: device.local,
      name: device.name || (device.local ? localName : device.id),
      platform: device.platform,
    };
  }

  private toRunnerClassInfo(runnerClass: RunnerClass): AuvRunnerClassInfo {
    return {
      available: runnerClass.available,
      deviceId: runnerClass.deviceId,
      displayName: runnerClass.displayName,
      id: runnerClass.id,
      supportedLifecycles: runnerClass.supportedLifecycles,
    };
  }
}
