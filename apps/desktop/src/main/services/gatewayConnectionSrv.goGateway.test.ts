import { EventEmitter } from 'node:events';

import type * as DeviceMetricsModule from '@lobechat/device-control/metrics';
import type * as DeviceGatewayClientModule from '@lobechat/device-gateway-client';
import { UnsecuredJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import GatewayConnectionService from './gatewayConnectionSrv';
import { serveExecSession } from './gatewayExecSession';
import { collectBundledCliAgentRuntimes } from './gatewaySystemInfo';

const LEGACY = 'https://device-gateway.test';
const GO = 'https://go.test';

class FakeClient extends EventEmitter {
  connect = vi.fn(async () => {});
  connectionStatus = 'disconnected';
  disconnect = vi.fn(async () => {});
  reconnect = vi.fn(async () => {});
  reportMetrics = vi.fn(async () => {});
  reportToolCallCompletion = vi.fn(async (report: any) => ({ ...report, status: 'delivered' }));
  sendAgentRunAck = vi.fn();
  sendRpcResponse = vi.fn();
  sendSystemInfoResponse = vi.fn();
  sendToolCallResponse = vi.fn();
  updateToken = vi.fn();
  constructor(readonly options: any) {
    super();
  }
  get currentDeviceId() {
    return this.options.deviceId;
  }
  getGatewayUrl = () => this.options.gatewayUrl ?? GO;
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
const samplers = vi.hoisted(() => [] as any[]);
vi.mock('@lobechat/device-control/metrics', async (importOriginal) => ({
  ...(await importOriginal<typeof DeviceMetricsModule>()),
  DeviceMetricsSampler: vi.fn().mockImplementation(function (options: any) {
    samplers.push(options);
    return { flush: vi.fn(), options, start: vi.fn(), stop: vi.fn() };
  }),
}));
vi.mock('@lobechat/device-identity', () => ({
  deriveDeviceId: (principal: string) => ({
    deviceId: `device of ${principal}`,
    identitySource: 'machine-id',
  }),
  deriveScopedFallbackId: () => 'fallback',
}));
vi.mock('@lobechat/local-file-shell/shell', () => ({
  executeDeviceOperation: (_meta: unknown, run: () => Promise<unknown>) => run(),
}));
vi.mock('./gatewayExecSession', async () => {
  const serve = vi.fn();
  return {
    serveExecSession: serve,
    serveExecSessionsOf: (client: any) =>
      client.on('exec_session_open', (request: any) => serve(client.getGatewayUrl(), request)),
  };
});
vi.mock('./gatewaySystemInfo', () => ({
  collectBundledCliAgentRuntimes: vi.fn(async () => []),
  collectGatewaySystemInfo: vi.fn(async () => ({})),
}));
vi.mock('electron', () => ({
  app: { getPath: (name: string) => `/mock/path/${name}`, getVersion: () => '0.0.0-test' },
  powerSaveBlocker: { start: () => 1, stop: vi.fn() },
}));
vi.mock('@/env', () => ({
  getDesktopEnv: () => ({ DEVICE_GATEWAY_URL: 'https://device-gateway.test' }),
}));
vi.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const jwt = (sub: string) =>
  new UnsecuredJWT({ sub }).setExpirationTime(Math.ceil(Date.now() / 1000) + 3600).encode();
const toolCall = (requestId: string, extra: object = {}) => ({
  operationId: `op-${requestId}`,
  requestId,
  toolCall: { apiName: 'runCommand', arguments: '{}', identifier: 'lobe-local-system' },
  type: 'tool_call_request',
  ...extra,
});

describe('the desktop next to the Go gateway', () => {
  let service: GatewayConnectionService;
  let store: Record<string, unknown>;
  let user: string;
  const broadcast = vi.fn();
  const connected = vi.fn(async () => {});
  const registrar = vi.fn(async () => {});
  const toolCalls = vi.fn();
  const checkWorkspaceDevice = vi.fn();
  const mintWorkspaceToken = vi.fn();
  const refreshToken = vi.fn();

  const onGo = () => (clients as FakeClient[]).filter((client) => client.options.issueLoopTicket);
  const onLegacy = () =>
    (clients as FakeClient[]).filter((client) => !client.options.issueLoopTicket);
  const enroll = (workspaceId = 'ws-1') =>
    service.enrollWorkspace({ token: 'share-token', workspaceId } as any);
  const connectBoth = async () => {
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', 'go-v1');
    await expect(service.connect()).resolves.toEqual({ success: true });
    const [main] = onLegacy();
    const [second] = onGo();
    return { main, second };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('LOBEHUB_DEVICE_GATEWAY_ENGINE', undefined);
    clients.length = 0;
    samplers.length = 0;
    user = 'alice';
    store = { gatewayDeviceId: 'install-id' };
    checkWorkspaceDevice.mockResolvedValue({ registered: true });
    mintWorkspaceToken.mockResolvedValue(jwt('workspace'));
    refreshToken.mockResolvedValue({ success: true });
    service = new GatewayConnectionService({
      browserManager: { broadcastToAllWindows: broadcast },
      storeManager: {
        delete: (key: string) => delete store[key],
        get: (key: string, fallback?: unknown) => store[key] ?? fallback,
        set: (key: string, value: unknown) => (store[key] = value),
      },
    } as unknown as App);
    service.setServerUrlProvider(async () => 'https://app.test');
    service.setTokenProvider(async () => jwt(user));
    service.setTokenRefresher(refreshToken);
    service.setDeviceRegistrar(registrar);
    service.setConnectedHandler(connected);
    service.setToolCallHandler(toolCalls);
    service.setRpcHandler(vi.fn(async (method) => method));
    service.setWorkspaceDeviceChecker(checkWorkspaceDevice);
    service.setWorkspaceTokenProvider(mintWorkspaceToken);
  });
  afterEach(async () => {
    await service.disconnect();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('connects to the device gateway alone unless told otherwise', async () => {
    await service.connect();
    await enroll();
    expect(clients).toHaveLength(2);
    for (const { options } of clients as FakeClient[]) {
      expect(options.gatewayUrl).toBe(LEGACY);
      for (const key of ['issueLoopTicket', 'loopDirectoryV1', 'loopSkillV1', 'terminalRpc'])
        expect(options).not.toHaveProperty(key);
    }
  });

  it('holds both connections as the same device', async () => {
    const { main, second } = await connectBoth();
    expect(clients).toHaveLength(2);
    expect(main.options).toMatchObject({ gatewayUrl: LEGACY, token: expect.any(String) });
    expect(main.options).not.toHaveProperty('terminalRpc');
    expect(second.options).toMatchObject({
      connectionId: main.options.connectionId,
      deviceId: main.options.deviceId,
      loopDirectoryV1: true,
      loopFileVersionV1: true,
      loopSkillV1: true,
      terminalRpc: true,
      userId: 'alice',
    });
    expect(second.connect).toHaveBeenCalledOnce();
    expect(registrar).toHaveBeenCalledOnce();

    const fetchTicket = vi.fn(async (_url: string, _init: any) =>
      Response.json({ expiresAtMs: Date.now() + 60_000, gatewayUrl: GO, token: 'ticket' }),
    );
    vi.stubGlobal('fetch', fetchTicket);
    await expect(second.options.issueLoopTicket('d')).resolves.toMatchObject({ token: 'ticket' });
    // Another account signed in: this connection's tickets must not be asked for in its name.
    user = 'bob';
    await expect(second.options.issueLoopTicket('d')).rejects.toThrow();
    expect(fetchTicket).toHaveBeenCalledOnce();
  });

  it('answers each request once, on the connection it came from', async () => {
    const { main, second } = await connectBoth();
    toolCalls.mockImplementation(async () => ({ content: 'done', success: true }));
    // Request ids belong to the gateway that made them.
    main.emit('tool_call_request', toolCall('r1'));
    second.emit('tool_call_request', toolCall('r1', { operationId: 'other' }));
    second.emit('rpc_request', { method: 'listDir', params: {}, requestId: 'r2' });
    second.emit('system_info_request', { requestId: 'r3' });
    await vi.waitFor(() => {
      expect(main.sendToolCallResponse).toHaveBeenCalledOnce();
      expect(second.sendToolCallResponse).toHaveBeenCalledOnce();
      expect(second.sendRpcResponse).toHaveBeenCalledOnce();
      expect(second.sendSystemInfoResponse).toHaveBeenCalledOnce();
    });
    expect(toolCalls).toHaveBeenCalledTimes(2);
    expect(main.sendRpcResponse).not.toHaveBeenCalled();
    second.emit('exec_session_open', { sessionId: 's' });
    expect(serveExecSession).toHaveBeenCalledExactlyOnceWith(GO, { sessionId: 's' });
  });

  it.each(['main', 'share'])('reports a late result on the Go connection (%s)', async (kind) => {
    await connectBoth();
    await enroll();
    const client = onGo()[kind === 'main' ? 0 : 1];
    toolCalls
      .mockResolvedValueOnce({
        content: 'running',
        state: { commandId: 'sh', isBackground: false, running: true, success: true },
        success: true,
      })
      .mockResolvedValueOnce({ content: 'exit 0', state: { running: false }, success: true });
    client.emit('tool_call_request', toolCall('r1', { completion: { toolCallId: 'c1' } }));
    await vi.waitFor(() => expect(client.reportToolCallCompletion).toHaveBeenCalledOnce());
    for (const other of clients as FakeClient[])
      if (other !== client) expect(other.reportToolCallCompletion).not.toHaveBeenCalled();
  });

  it('shows and does once what the device gateway connection says', async () => {
    const { main, second } = await connectBoth();
    await enroll();
    const [, share] = onLegacy();
    const [, shareSecond] = onGo();
    broadcast.mockClear();
    second.setStatus('connected');
    shareSecond.setStatus('connected');
    expect(service.getStatus()).toBe('connecting');
    expect(broadcast).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
    expect(collectBundledCliAgentRuntimes).not.toHaveBeenCalled();

    main.setStatus('connected');
    share.setStatus('connected');
    expect(service.getStatus()).toBe('connected');
    expect(connected).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(collectBundledCliAgentRuntimes).toHaveBeenCalledOnce());
    second.setStatus('disconnected');
    expect(service.getStatus()).toBe('connected');
    await expect(service.getEndpointInfo()).resolves.toMatchObject({ endpoint: { url: LEGACY } });

    expect(samplers).toHaveLength(1);
    await samplers[0].upload([{ observedAt: 1 }]);
    expect(main.reportMetrics).toHaveBeenCalledOnce();
    expect(share.reportMetrics).toHaveBeenCalledOnce();
    expect(second.reportMetrics).not.toHaveBeenCalled();
    expect(shareSecond.reportMetrics).not.toHaveBeenCalled();
  });

  it('keeps the main connection whatever happens to the Go one', async () => {
    vi.useFakeTimers();
    const { main, second } = await connectBoth();
    main.setStatus('connected');
    second.emit('auth_failed', 'invalid device ticket');
    second.emit('error', new Error('ECONNREFUSED'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(second.reconnect).toHaveBeenCalledOnce();
    second.emit('replaced');
    await vi.advanceTimersByTimeAsync(60_000);
    // It belongs to another process of this computer for now.
    expect(second.reconnect).toHaveBeenCalledOnce();
    expect(refreshToken).not.toHaveBeenCalled();
    expect(service.getStatus()).toBe('connected');
    expect(main.disconnect).not.toHaveBeenCalled();
    expect(clients).toHaveLength(2);
  });

  it('keeps the Go connection while the main one signs in again or gives up', async () => {
    const { main, second } = await connectBoth();
    main.setStatus('connected');
    main.emit('auth_expired');
    await vi.waitFor(() => expect(onLegacy()).toHaveLength(2));
    const renewed = onLegacy()[1];
    await vi.waitFor(() => expect(renewed.connect).toHaveBeenCalled());
    expect(onGo()).toEqual([second]);

    renewed.emit('auth_failed', 'rejected');
    await vi.waitFor(() => expect(onLegacy()).toHaveLength(3));
    onLegacy()[2].emit('auth_failed', 'rejected again');
    await vi.waitFor(() => expect(service.getStatus()).toBe('disconnected'));
    expect(onGo()).toEqual([second]);
    expect(second.disconnect).not.toHaveBeenCalled();
  });

  it('does not keep refreshing a login the main connection gave up on', async () => {
    const { main, second } = await connectBoth();
    let token = new UnsecuredJWT({ sub: 'alice' }).setExpirationTime(1).encode();
    service.setTokenProvider(async () => token);
    refreshToken.mockResolvedValue({ error: 'invalid_grant', success: false });
    main.emit('auth_expired');
    await vi.waitFor(() => expect(service.getStatus()).toBe('disconnected'));
    expect(second.disconnect).not.toHaveBeenCalled();
    refreshToken.mockClear();
    for (let dial = 0; dial < 3; dial++)
      await expect(second.options.issueLoopTicket('d')).rejects.toThrow('No current login');
    expect(refreshToken).not.toHaveBeenCalled();

    // The app's own refresh cycle recovered the login: good enough for a ticket again.
    token = jwt('alice');
    vi.stubGlobal('fetch', async () =>
      Response.json({ expiresAtMs: Date.now() + 60_000, gatewayUrl: GO, token: 'ticket' }),
    );
    await expect(second.options.issueLoopTicket('d')).resolves.toMatchObject({ token: 'ticket' });
  });

  it('holds both for a share, and takes both down when it is revoked', async () => {
    const { main, second } = await connectBoth();
    await enroll();
    const [, share] = onLegacy();
    const [, shareSecond] = onGo();
    expect(share.options).toMatchObject({ gatewayUrl: LEGACY, workspaceId: 'ws-1' });
    expect(shareSecond.options).toMatchObject({
      deviceId: share.options.deviceId,
      workspaceId: 'ws-1',
    });
    expect(shareSecond.options.userId).toBeUndefined();
    expect(shareSecond.options.deviceId).not.toBe(second.options.deviceId);

    await service.unenrollWorkspace({ workspaceId: 'ws-1' });
    expect(share.disconnect).toHaveBeenCalled();
    expect(shareSecond.disconnect).toHaveBeenCalled();
    expect(main.disconnect).not.toHaveBeenCalled();
    expect(second.disconnect).not.toHaveBeenCalled();
  });

  it('keeps the Go side of a share whose device gateway side is rejected for good', async () => {
    const { main } = await connectBoth();
    await enroll();
    const [, share] = onLegacy();
    const [, shareSecond] = onGo();
    share.emit('auth_failed', 'rejected');
    await vi.waitFor(() => expect(share.reconnect).toHaveBeenCalled());
    share.emit('auth_failed', 'rejected');
    await vi.waitFor(() => expect(share.disconnect).toHaveBeenCalled());
    expect(shareSecond.disconnect).not.toHaveBeenCalled();

    // Found revoked by the next check: now it goes, too.
    checkWorkspaceDevice.mockResolvedValue({ registered: false });
    main.emit('auth_expired');
    await vi.waitFor(() => expect(shareSecond.disconnect).toHaveBeenCalled());
  });

  it('restores both sides of a share, or neither once it was revoked', async () => {
    store.gatewayWorkspaceEnrollmentsByAccount = { 'https://app.test#alice': ['ws-1', 'ws-2'] };
    checkWorkspaceDevice.mockImplementation(async (id: string) => ({ registered: id === 'ws-1' }));
    await connectBoth();
    await vi.waitFor(() => expect(onLegacy()).toHaveLength(2));
    expect(onLegacy()[1].options.workspaceId).toBe('ws-1');
    await vi.waitFor(() =>
      expect(onGo().map(({ options }) => options.workspaceId)).toEqual([undefined, 'ws-1']),
    );
  });

  it('takes everything down when switched off, for good', async () => {
    vi.useFakeTimers();
    await connectBoth();
    await enroll();
    const go = onGo();
    // Even one that was about to dial again.
    go[0].emit('auth_failed', 'invalid device ticket');
    await service.disconnect();
    for (const client of clients as FakeClient[]) expect(client.disconnect).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_600_000);
    for (const client of go) expect(client.reconnect).not.toHaveBeenCalled();
    await expect(go[0].options.issueLoopTicket('d')).rejects.toThrow('login changed');
  });

  it('opens new ones for another account', async () => {
    const { second } = await connectBoth();
    await enroll();
    user = 'bob';
    await service.restart();
    for (const client of onGo().slice(0, 2)) expect(client.disconnect).toHaveBeenCalled();
    const [, , next, ...more] = onGo();
    expect(more).toEqual([]);
    expect(next.options.userId).toBe('bob');
    expect(next.options.deviceId).not.toBe(second.options.deviceId);
  });
});
