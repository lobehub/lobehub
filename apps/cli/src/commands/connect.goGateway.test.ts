import { EventEmitter } from 'node:events';

import type * as DeviceControlModule from '@lobechat/device-control';
import type * as DeviceGatewayClientModule from '@lobechat/device-gateway-client';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ApiClientModule from '../api/client';
import { getValidToken } from '../auth/refresh';
import { writeStatus } from '../daemon/manager';
import type { createDesktopOtaHandover } from '../daemon/otaHandover';
import type * as DeviceRegister from '../device/register';
import type * as SystemInfoModule from '../device/systemInfo';
import { probeNativeRuntimes } from '../device/systemInfo';
import type * as ShellModule from '../tools/shell';
import { registerConnectCommand } from './connect';

/** What the two connections of one process share, and what only the first one does. */

const jwt = (exp: number) =>
  ['{"alg":"none"}', JSON.stringify({ exp, sub: 'test-user' })]
    .map((part) => Buffer.from(part).toString('base64url'))
    .concat('signature')
    .join('.');
const inAnHour = () => Math.ceil(Date.now() / 1000) + 3600;

const auth = vi.hoisted(() => ({ current: undefined as any }));
vi.mock('../auth/resolveToken', () => ({ resolveToken: vi.fn(async () => auth.current) }));
vi.mock('../auth/refresh', () => ({ getValidToken: vi.fn() }));
vi.mock('../service/status', () => ({
  readConnectServices: async () => ({ services: [], unavailableScopes: [] }),
}));
vi.mock('../device/systemInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof SystemInfoModule>()),
  probeNativeRuntimes: vi.fn().mockResolvedValue([]),
}));
const loginReporters = vi.hoisted(() => ({ forget: vi.fn(), report: vi.fn(), stop: vi.fn() }));
vi.mock('../device/loginReporters', () => ({ createLoginReporters: () => loginReporters }));
const sweepOrphanRuns = vi.hoisted(() => vi.fn());
vi.mock('../daemon/orphanRuns', () => ({ createOrphanRunSweeper: () => sweepOrphanRuns }));
vi.mock('../utils/traceMaintenance', () => ({
  sweepLocalTraces: vi.fn(async () => ({ deleted: 0, reconciled: 0 })),
}));
vi.mock('../device/register', async (importOriginal) => ({
  ...(await importOriginal<typeof DeviceRegister>()),
  mintWorkspaceConnectToken: vi.fn(async () => ({ token: 'workspace-token' })),
  registerDevice: vi.fn(),
  registerWorkspaceDevice: vi.fn(),
}));
vi.mock('../settings', () => ({
  addWorkspaceEnrollment: vi.fn(),
  loadDeviceGatewayUrl: vi.fn(),
  loadOrCreateConnectionId: () => 'test-connection-id',
  loadSettings: () => null,
  loadWorkspaceEnrollments: () => [],
  normalizeUrl: (url?: string) => url,
  removeWorkspaceEnrollment: vi.fn(),
  resolveDeviceMetricsBacklogPath: (id: string) => `/tmp/device-metrics/${id}.json`,
  saveDeviceGatewayUrl: vi.fn(),
}));
const drainWorktreeCleanups = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiClientModule>()),
  createLambdaClient: () => ({
    device: { drainWorktreeCleanups: { mutate: drainWorktreeCleanups } },
  }),
  createPublicLambdaClient: () => ({
    config: { getGlobalConfig: { query: async () => ({ serverConfig: {} }) } },
  }),
}));
vi.mock('../tools/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellModule>()),
  cleanupAllProcesses: vi.fn(),
  getActiveShellCount: () => 0,
}));
vi.mock('../daemon/manager', () => ({
  appendLog: vi.fn(),
  isProcessAlive: () => false,
  removePid: vi.fn(),
  removeStatus: vi.fn(),
  reportDaemonStartupReady: vi.fn(),
  writeStatus: vi.fn(),
}));

const handover = vi.hoisted(() => ({ options: undefined as any }));
vi.mock('../daemon/otaHandover', () => ({
  createDesktopOtaHandover: (options: Parameters<typeof createDesktopOtaHandover>[0]) =>
    void (handover.options = options),
}));

const sampler = vi.hoisted(() => ({ options: undefined as any }));
vi.mock('@lobechat/device-control', async (importOriginal) => ({
  ...(await importOriginal<typeof DeviceControlModule>()),
  DeviceMetricsSampler: class {
    constructor(options: unknown) {
      sampler.options = options;
    }
    flush = vi.fn(async () => {});
    start = vi.fn(async () => {});
    stop = vi.fn(async () => {});
  },
}));

class FakeClient extends EventEmitter {
  activeTunnelCount = 0;
  connect = vi.fn(async () => {});
  connectionStatus = 'disconnected';
  disconnect = vi.fn(async () => {});
  reconnect = vi.fn(async () => {});
  reportMetrics = vi.fn(async () => {});
  sendRpcResponse = vi.fn();
  setCapabilities = vi.fn();
  updateToken = vi.fn();
  constructor(readonly options: any) {
    super();
  }
  get currentDeviceId() {
    return this.options.deviceId;
  }
  getGatewayUrl = () => this.options.gatewayUrl ?? 'https://go.test';
  setStatus(status: string) {
    this.connectionStatus = status;
    this.emit('status_changed', status);
    if (status === 'connected') this.emit('connected');
  }
}
const clients = vi.hoisted(() => [] as any[]);
vi.mock('@lobechat/device-gateway-client', async (importOriginal) => ({
  ...(await importOriginal<typeof DeviceGatewayClientModule>()),
  GatewayClient: vi.fn().mockImplementation(function (options: unknown) {
    const client = new FakeClient(options);
    clients.push(client);
    return client;
  }),
}));

describe('lh connect --gateway-engine go-v1', () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
  let existing: Map<NodeJS.Signals, unknown[]>;

  beforeEach(() => {
    existing = new Map(
      (['SIGINT', 'SIGTERM'] as const).map((signal) => [signal, process.listeners(signal)]),
    );
    for (const name of ['LOBEHUB_CONNECT_SERVICE', 'LOBEHUB_DAEMON']) vi.stubEnv(name, undefined);
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', undefined);
    clients.length = 0;
    auth.current = {
      serverUrl: 'https://app.lobehub.com',
      token: jwt(inAnHour()),
      tokenType: 'jwt',
      userId: 'test-user',
    };
  });
  afterEach(() => {
    for (const [signal, listeners] of existing)
      for (const listener of process.listeners(signal))
        if (!listeners.includes(listener)) process.removeListener(signal, listener);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const connect = async (...args: string[]) => {
    const program = new Command().exitOverride();
    registerConnectCommand(program);
    await program.parseAsync(['node', 'test', 'connect', ...args]);
    return clients as FakeClient[];
  };
  const connectBoth = (...args: string[]) => connect('--gateway-engine', 'go-v1', ...args);
  const enroll = async (main: FakeClient) => {
    main.emit('rpc_request', {
      method: 'enrollWorkspace',
      params: { token: 'share-token', workspaceId: 'ws-1' },
      requestId: 'enroll',
    });
    await vi.waitFor(() => expect(main.sendRpcResponse).toHaveBeenCalled());
    return clients.slice(2) as FakeClient[];
  };

  it('is chosen by the flag or the environment, and by nothing else', async () => {
    expect(await connect()).toHaveLength(1);
    expect(clients[0].options).not.toHaveProperty('issueLoopTicket');
    expect(clients[0].options).not.toHaveProperty('terminalRpc');
    expect(clients[0].setCapabilities).not.toHaveBeenCalled();
    expect(vi.mocked(writeStatus).mock.lastCall![0]).not.toHaveProperty('goGateway');

    clients.length = 0;
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', 'go-v1');
    const [main, second, ...others] = await connect();
    expect(others).toEqual([]);
    expect(main.options).not.toHaveProperty('issueLoopTicket');
    expect(main.setCapabilities).not.toHaveBeenCalled();
    expect(main.listenerCount('tool_call_cancel')).toBe(0);
    expect(second.options).toMatchObject({
      connectionId: main.options.connectionId,
      deviceId: main.options.deviceId,
      issueLoopTicket: expect.any(Function),
      userId: 'test-user',
    });
    expect(second.setCapabilities).toHaveBeenCalledWith({ loopMcpV1: true });
    expect(second.connect).toHaveBeenCalledOnce();
  });

  it('leaves what a device does once per connect to the first connection', async () => {
    const [main, second] = await connectBoth();
    const [shareMain, shareSecond] = await enroll(main);
    main.setStatus('connected');
    shareMain.setStatus('connected');
    const once = [
      loginReporters.report,
      sweepOrphanRuns,
      drainWorktreeCleanups,
      vi.mocked(probeNativeRuntimes),
    ];
    const calls = once.map((mock) => mock.mock.calls.length);
    expect(calls).toEqual([2, 2, 2, 1]);
    second.setStatus('connected');
    shareSecond.setStatus('connected');
    expect(once.map((mock) => mock.mock.calls.length)).toEqual(calls);

    await sampler.options.upload([{ observedAt: 1 }]);
    expect(main.reportMetrics).toHaveBeenCalledOnce();
    expect(shareMain.reportMetrics).toHaveBeenCalledOnce();
    expect(second.reportMetrics).not.toHaveBeenCalled();
    expect(shareSecond.reportMetrics).not.toHaveBeenCalled();
  });

  it('reports both states without changing what the first one means', async () => {
    const [main, second] = await connectBoth();
    second.setStatus('connected');
    expect(writeStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connectionStatus: 'connecting',
        gatewaySource: 'official',
        gatewayUrl: main.options.gatewayUrl,
        goGateway: { connectionStatus: 'connected', gatewayUrl: 'https://go.test' },
      }),
    );
    main.setStatus('connected');
    second.setStatus('reconnecting');
    expect(writeStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connectionStatus: 'connected',
        goGateway: { connectionStatus: 'reconnecting' },
      }),
    );
    // A share is another device; its state is not this one's.
    const [, shareSecond] = await enroll(main);
    vi.mocked(writeStatus).mockClear();
    shareSecond.setStatus('connected');
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('counts the tunnels of every connection as running work', async () => {
    const [main] = await connectBoth();
    await enroll(main);
    const { work } = handover.options;
    expect(work.running()).toEqual([]);
    for (const client of clients) client.activeTunnelCount = 1;
    expect(work.count('tunnel')).toBe(4);
    expect(work.tryClose()).toBe(false);
  });

  it('takes its Go connections back when an updated CLI failed to take over', async () => {
    const [main, second] = await connectBoth();
    const [, shareSecond] = await enroll(main);
    second.emit('replaced');
    shareSecond.emit('replaced');
    expect(second.reconnect).not.toHaveBeenCalled();
    handover.options.onKept();
    expect(second.reconnect).toHaveBeenCalledOnce();
    expect(shareSecond.reconnect).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
  });

  it('gives up nothing but the Go connection when that one is refused', async () => {
    const [main, second] = await connectBoth();
    second.emit('auth_failed', 'invalid device ticket');
    second.emit('auth_expired');
    second.emit('replaced');
    second.emit('error', new Error('ECONNREFUSED'));
    expect(exit).not.toHaveBeenCalled();
    expect(main.disconnect).not.toHaveBeenCalled();
    expect(main.reconnect).not.toHaveBeenCalled();
    expect(second.disconnect).not.toHaveBeenCalled();
  });

  it('closes all of them, and opens none after that', async () => {
    const [main] = await connectBoth();
    await enroll(main);
    main.emit('replaced');
    expect(exit).toHaveBeenCalledWith(1);
    for (const client of clients) expect(client.disconnect).toHaveBeenCalled();
    // An enrollment that was still on its way when the process began to stop.
    main.sendRpcResponse.mockClear();
    const late = (await enroll(main)).slice(2);
    expect(late.filter(({ options }) => options.issueLoopTicket)).toEqual([]);
  });

  it('refreshes the account token for a ticket while the workspace token is still good', async () => {
    const [, second] = await connectBoth('--workspace', 'ws-1');
    const fetchTicket = vi.fn(async (_url: string, _init: any) =>
      Response.json({
        expiresAtMs: Date.now() + 60_000,
        gatewayUrl: 'https://go.test',
        token: 'ticket',
      }),
    );
    vi.stubGlobal('fetch', fetchTicket);
    await second.options.issueLoopTicket('device', 'ws-1');
    expect(getValidToken).not.toHaveBeenCalled();
    expect(fetchTicket.mock.lastCall![1].headers['Oidc-Auth']).toBe(auth.current.token);

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 3_600_000);
    vi.mocked(getValidToken).mockResolvedValue({
      credentials: { accessToken: 'renewed' },
      status: 'ok',
    } as any);
    await second.options.issueLoopTicket('device', 'ws-1');
    expect(fetchTicket.mock.lastCall![1].headers).toMatchObject({
      'Oidc-Auth': 'renewed',
      'X-Workspace-Id': 'ws-1',
    });
    vi.mocked(Date.now).mockRestore();
  });

  it('is refused to a managed device', async () => {
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', 'go-v1');
    const { resolveConnectGateway } = await import('./connect/resolveGateway');
    await expect(
      resolveConnectGateway({
        info: vi.fn(),
        managedUrl: 'https://managed.test',
        serverUrl: 'https://app.lobehub.com',
      }),
    ).rejects.toThrow('--managed');
  });
});
