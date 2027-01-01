import type { AuvClient, AuvConnection, AuvDaemon } from '@auv-js/sdk/node';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import AuvService, { type AuvSdkRuntime } from '../auvSrv';

vi.mock('electron', async () => ({
  ...(await import('../../__mocks__/electron')),
  powerMonitor: { getSystemIdleTime: vi.fn(() => 60) },
}));

const localDevice = {
  id: 'device-local',
  labels: { 'auv.dev/platform': 'DEVICE_PLATFORM_MACOS' },
  local: true,
  name: '',
  platform: 'macos' as const,
};

const localRunnerClass = {
  available: true,
  deviceId: localDevice.id,
  displayName: 'auv.core.local',
  id: 'auv.core.local',
  supportedLifecycles: ['ephemeral', 'unless_idle', 'unless_shutdown'] as const,
};

const HELPER_APP = '/Applications/LobeHub.app/Contents/Library/Helpers/LobeHub Computer Use.app';

function createHarness({
  platform = 'darwin' as NodeJS.Platform,
  readIdleSeconds = (): number => 60,
  shipsHelper = true,
} = {}) {
  const connection = {
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as AuvConnection;
  const daemon = {
    connect: vi.fn().mockResolvedValue(connection),
    connectionOptions: {
      credential: 'launcher-token',
      endpoint: '/private/auv/session.sock',
      local: true,
      transport: 'unix',
    },
    endpoints: ['unix:///private/auv/session.sock'],
    stop: vi.fn().mockResolvedValue({ code: 0, signal: null }),
  } as unknown as AuvDaemon;
  const client = {
    devices: { list: vi.fn().mockResolvedValue([localDevice]) },
    health: { check: vi.fn().mockResolvedValue('serving') },
    runners: {
      listClasses: vi.fn().mockResolvedValue([localRunnerClass]),
    },
  } as unknown as AuvClient;
  const sdk = {
    createAuv: vi.fn().mockReturnValue(client),
    startAuv: vi.fn().mockResolvedValue(daemon),
  } as unknown as AuvSdkRuntime;
  const app = {
    appStoragePath: '/tmp/lobehub-storage',
  } as unknown as App;
  const resolveBinaryPath = vi.fn().mockResolvedValue('/opt/lobehub/bin/auv');
  const runCli = vi.fn().mockResolvedValue({
    stderr: '',
    stdout: JSON.stringify({
      artifacts: [{ file_path: '/tmp/lobehub-storage/auv/runs/capture.png' }],
      command_id: 'display.capture',
      status: 'completed',
    }),
  });
  const desktop = {
    focusWindow: vi.fn().mockResolvedValue(undefined),
    readFrontWindow: vi
      .fn()
      .mockResolvedValue({ applicationId: 'wechat', id: 'wechat', processId: 2 })
      .mockResolvedValueOnce({ id: 'editor', processId: 1 }),
    readIdleSeconds,
    readWindowProcessId: vi.fn().mockResolvedValue(undefined),
    watchForReturn: vi.fn(() => vi.fn()),
  };
  const createForegroundDesktop = vi.fn((_: () => AuvClient) => desktop);
  const service = new AuvService(app, {
    createForegroundDesktop,
    hostname: () => 'Nekos-MBP.lan',
    loadSdk: vi.fn().mockResolvedValue(sdk),
    platform,
    resolveBinaryPath,
    resolveMacosHelperApp: vi.fn().mockResolvedValue(shipsHelper ? HELPER_APP : undefined),
    runCli,
  });

  return {
    app,
    client,
    connection,
    createForegroundDesktop,
    daemon,
    desktop,
    resolveBinaryPath,
    runCli,
    sdk,
    service,
  };
}

describe('AuvService', () => {
  beforeEach(() => {
    delete process.env.AUV_BINARY_PATH;
  });

  it('starts an app-owned daemon and exposes a serializable device inventory', async () => {
    const { client, daemon, resolveBinaryPath, sdk, service } = createHarness();

    const snapshot = await service.connect();

    expect(resolveBinaryPath).toHaveBeenCalledOnce();
    expect(sdk.startAuv).toHaveBeenCalledWith({
      binaryPath: '/opt/lobehub/bin/auv',
      noRegister: true,
      platforms: { macos: { helperApp: HELPER_APP } },
      storeRoot: '/tmp/lobehub-storage/auv/store',
    });
    expect(daemon.connect).toHaveBeenCalledOnce();
    expect(client.health.check).toHaveBeenCalledOnce();
    expect(client.runners.listClasses).toHaveBeenCalledWith();
    expect(snapshot).toEqual({
      devices: [
        {
          id: 'device-local',
          labels: { 'auv.dev/platform': 'DEVICE_PLATFORM_MACOS' },
          local: true,
          name: 'Nekos-MBP',
          platform: 'macos',
        },
      ],
      runnerClasses: [localRunnerClass],
      status: 'connected',
      transport: 'unix',
    });
  });

  it('rejects and stops a child that does not expose a local IPC transport', async () => {
    const { daemon, service } = createHarness();
    Object.assign(daemon.connectionOptions, {
      endpoint: 'http://127.0.0.1:19847',
      local: true,
      transport: 'http',
    });

    await expect(service.connect()).rejects.toThrow('AUV refused non-private transport: http');

    expect(daemon.connect).not.toHaveBeenCalled();
    expect(daemon.stop).toHaveBeenCalledOnce();
    expect(service.getSnapshot()).toEqual({
      devices: [],
      error: 'AUV refused non-private transport: http',
      runnerClasses: [],
      status: 'error',
    });
  });

  it('rejects and stops a child that did not issue a launcher token', async () => {
    const { daemon, service } = createHarness();
    Object.assign(daemon.connectionOptions, { credential: undefined });

    await expect(service.connect()).rejects.toThrow('AUV daemon did not issue a launcher token');

    expect(daemon.connect).not.toHaveBeenCalled();
    expect(daemon.stop).toHaveBeenCalledOnce();
  });

  it('closes partially-opened resources and records a failed connection', async () => {
    const { client, connection, daemon, service } = createHarness();
    vi.mocked(client.health.check).mockRejectedValueOnce(new Error('daemon is unavailable'));

    await expect(service.connect()).rejects.toThrow('daemon is unavailable');

    expect(connection.close).toHaveBeenCalledOnce();
    expect(daemon.stop).toHaveBeenCalledOnce();
    expect(service.getSnapshot()).toEqual({
      devices: [],
      error: 'daemon is unavailable',
      runnerClasses: [],
      status: 'error',
    });
  });

  it('closes the SDK connection and embedded daemon on disconnect', async () => {
    const { connection, daemon, service } = createHarness();
    await service.connect();

    const snapshot = await service.disconnect();

    expect(connection.close).toHaveBeenCalledOnce();
    expect(daemon.stop).toHaveBeenCalledOnce();
    expect(snapshot).toEqual({ devices: [], runnerClasses: [], status: 'disconnected' });
  });

  it('returns defensive copies of device metadata', async () => {
    const { service } = createHarness();
    const snapshot = await service.connect();

    snapshot.devices[0]!.labels.changed = 'yes';
    snapshot.devices.length = 0;

    expect(service.getSnapshot().devices).toEqual([
      expect.objectContaining({
        labels: { 'auv.dev/platform': 'DEVICE_PLATFORM_MACOS' },
        name: 'Nekos-MBP',
      }),
    ]);
  });

  it('runs a typed CLI command against the private endpoint and preserves image artifacts', async () => {
    const { runCli, service } = createHarness();

    // Display-only reasoning must never become a CLI argument.
    const params = { argv: ['invoke', 'display.capture'], reasoning: 'Check the current screen' };
    const result = await service.runCommand(params);

    expect(runCli).toHaveBeenCalledWith({
      argv: ['invoke', 'display.capture', '--json'],
      binaryPath: '/opt/lobehub/bin/auv',
      credential: 'launcher-token',
      endpoint: 'unix:///private/auv/session.sock',
      macosHelperApp: HELPER_APP,
      storeRoot: '/tmp/lobehub-storage/auv/runs',
    });
    expect(result).toEqual({
      argv: ['invoke', 'display.capture'],
      exitCode: 0,
      output: {
        artifacts: [{ file_path: '/tmp/lobehub-storage/auv/runs/capture.png' }],
        command_id: 'display.capture',
        status: 'completed',
      },
    });
  });

  // https://github.com/lobehub/lobehub/pull/19051
  it('preserves structured CLI failure output across the IPC boundary', async () => {
    const { runCli, service } = createHarness();
    const failure = {
      command_id: 'input.typeText',
      failure: { kind: 'target_resolution', message: 'target application not found' },
    };
    runCli.mockRejectedValueOnce(
      Object.assign(new Error('Command failed'), {
        code: 1,
        stderr: 'target application not found\n',
        stdout: JSON.stringify(failure),
      }),
    );

    await expect(
      service.runCommand({
        argv: ['invoke', 'input.typeText', 'hello', '--target', 'app:missing'],
      }),
    ).resolves.toEqual({
      argv: ['invoke', 'input.typeText', 'hello', '--target', 'app:missing'],
      exitCode: 1,
      output: failure,
      stderr: 'target application not found',
    });
  });

  it('does not touch the computer while a person keeps using it, and says so', async () => {
    vi.useFakeTimers();
    try {
      const { runCli, service } = createHarness({ readIdleSeconds: () => 0 });
      const argv = ['invoke', 'input.typeText', 'hello', '--target', 'app:wechat'];

      const run = service.runCommand({ argv });
      await vi.advanceTimersByTimeAsync(31_000);

      await expect(run).resolves.toMatchObject({
        argv,
        exitCode: 75,
        output: { executed: false, status: 'computer_in_use' },
      });
      expect(runCli).not.toHaveBeenCalled();

      await service.runCommand({ argv: ['invoke', 'display.capture'] });
      expect(runCli).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the front window back before it disconnects', async () => {
    const { connection, desktop, service } = createHarness();
    await service.runCommand({ argv: ['invoke', 'application.activate', '--target', 'wechat'] });

    await service.disconnect();

    expect(desktop.focusWindow).toHaveBeenCalledExactlyOnceWith({ id: 'editor', processId: 1 });
    expect(desktop.focusWindow.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(connection.close).mock.invocationCallOrder[0]!,
    );
  });

  it('drops a command that waits for the person when it disconnects, and stays disconnected', async () => {
    vi.useFakeTimers();
    try {
      let idleSeconds = 0;
      const { createForegroundDesktop, runCli, sdk, service } = createHarness({
        readIdleSeconds: () => idleSeconds,
      });
      const run = service.runCommand({
        argv: ['invoke', 'input.typeText', 'hello', '--target', 'app:wechat'],
      });
      const dropped = expect(run).rejects.toThrow('disconnected');
      await vi.advanceTimersByTimeAsync(1000);

      await service.disconnect();
      idleSeconds = 60;
      await vi.advanceTimersByTimeAsync(5000);
      await dropped;

      expect(runCli).not.toHaveBeenCalled();
      const [getClient] = createForegroundDesktop.mock.calls[0]!;
      expect(getClient).toThrow('not connected');
      expect(sdk.startAuv).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps process startup failures as errors', async () => {
    const { runCli, service } = createHarness();
    runCli.mockRejectedValueOnce(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await expect(service.runCommand({ argv: ['invoke', 'display.list'] })).rejects.toThrow(
      'spawn ENOENT',
    );
  });

  it('returns CLI help as text without forcing JSON output', async () => {
    const { runCli, service } = createHarness();
    runCli.mockResolvedValueOnce({ stderr: '', stdout: 'Usage: auv invoke <COMMAND>' });

    const result = await service.runCommand({ argv: ['invoke', '--help'] });

    expect(runCli).toHaveBeenCalledWith(expect.objectContaining({ argv: ['invoke', '--help'] }));
    expect(result.output).toBe('Usage: auv invoke <COMMAND>');
  });

  it('starts without a helper override when the build ships no Computer Use helper', async () => {
    const { sdk, service } = createHarness({ shipsHelper: false });

    await service.connect();

    expect(vi.mocked(sdk.startAuv).mock.calls[0]![0]).not.toHaveProperty('platforms');
  });

  it('runs macOS helper setup for the shipped helper without the invoke run store', async () => {
    const { runCli, service } = createHarness();
    runCli.mockResolvedValueOnce({
      stderr: '',
      stdout: JSON.stringify({ helper_embedded: true, state: 'requires-approval' }),
    });

    const result = await service.runCommand({ argv: ['setup', 'macos-helper', 'install'] });

    expect(runCli).toHaveBeenCalledWith({
      argv: ['setup', 'macos-helper', 'install', '--json'],
      binaryPath: '/opt/lobehub/bin/auv',
      credential: 'launcher-token',
      endpoint: 'unix:///private/auv/session.sock',
      macosHelperApp: HELPER_APP,
    });
    expect(result.output).toEqual({ helper_embedded: true, state: 'requires-approval' });
  });

  it('opens System Settings for the person even while they use the computer', async () => {
    vi.useFakeTimers();
    try {
      const { desktop, runCli, service } = createHarness({ readIdleSeconds: () => 0 });

      const run = service.runCommand({
        argv: ['setup', 'macos-helper', 'open-accessibility-settings'],
      });
      await vi.advanceTimersByTimeAsync(0);
      await run;

      expect(runCli).toHaveBeenCalledWith(
        expect.objectContaining({
          argv: ['setup', 'macos-helper', 'open-accessibility-settings'],
        }),
      );
      expect(desktop.focusWindow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses helper setup when this build ships no Computer Use helper', async () => {
    const { runCli, service } = createHarness({ shipsHelper: false });

    await expect(service.runCommand({ argv: ['setup', 'macos-helper', 'status'] })).rejects.toThrow(
      'LobeHub Computer Use.app is not bundled in this LobeHub build',
    );
    expect(runCli).not.toHaveBeenCalled();
  });

  it('refuses helper setup outside macOS', async () => {
    const { runCli, sdk, service } = createHarness({ platform: 'win32' });

    await expect(service.runCommand({ argv: ['setup', 'macos-helper', 'status'] })).rejects.toThrow(
      'Only "auv invoke" commands are allowed',
    );
    expect(sdk.startAuv).not.toHaveBeenCalled();
    expect(runCli).not.toHaveBeenCalled();
  });

  it.each([
    [{ argv: ['serve', '--help'] }, 'Only "auv invoke" and "auv setup macos-helper" commands'],
    [
      { argv: ['setup', 'macos-helper', 'install', '--helper-app', '/tmp/Other.app'] },
      'Unsupported AUV setup option: --helper-app',
    ],
    [
      { argv: ['invoke', 'display.capture', '--store-root', '/tmp/other'] },
      'AUV --store-root is managed by LobeHub',
    ],
  ])('rejects unsafe CLI argv before starting AUV', async (params, message) => {
    const { runCli, sdk, service } = createHarness();

    await expect(service.runCommand(params)).rejects.toThrow(message);

    expect(sdk.startAuv).not.toHaveBeenCalled();
    expect(runCli).not.toHaveBeenCalled();
  });
});
