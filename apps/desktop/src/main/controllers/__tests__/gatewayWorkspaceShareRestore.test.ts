import type * as DeviceGatewayClientModule from '@lobechat/device-gateway-client';
import { deriveDeviceId, deriveScopedFallbackId } from '@lobechat/device-identity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';
import GatewayConnectionService from '@/services/gatewayConnectionSrv';

import { listPersonalSharedWorkspaces } from '../gatewayDeviceServerCalls';

const { MockGatewayClient } = vi.hoisted(() => {
  const { EventEmitter } = require('node:events');

  class _MockGatewayClient extends EventEmitter {
    static instances: _MockGatewayClient[] = [];

    connectionStatus = 'disconnected';
    currentDeviceId: string;
    options: any;

    connect = vi.fn(async () => {
      this.connectionStatus = 'connecting';
      this.emit('status_changed', 'connecting');
    });

    disconnect = vi.fn(async () => {
      this.connectionStatus = 'disconnected';
    });

    probeOrReconnect = vi.fn();
    reconnect = vi.fn(async () => {});
    updateToken = vi.fn();

    constructor(options: any) {
      super();
      this.options = options;
      this.currentDeviceId = options.deviceId || 'mock-device-id';
      _MockGatewayClient.instances.push(this);
    }

    simulateConnected() {
      this.connectionStatus = 'connected';
      this.emit('status_changed', 'connected');
      this.emit('connected');
    }

    simulateStatusChanged(status: string) {
      this.connectionStatus = status;
      this.emit('status_changed', status);
    }
  }

  return { MockGatewayClient: _MockGatewayClient };
});

vi.mock('@lobechat/device-gateway-client', async (importOriginal) => {
  const original = await importOriginal<typeof DeviceGatewayClientModule>();
  return {
    ...original,
    GatewayClient: MockGatewayClient,
  };
});

vi.mock('@/services/gatewayDeviceRegistration', () => ({
  registerBeforeConnect: vi.fn(async () => undefined),
}));

vi.mock('@/services/gatewayDeviceSessions', () => ({
  serveDeviceSessionsOf: vi.fn(),
}));

vi.mock('@/utils/user-agent', () => ({
  getDesktopUserAgent: () => 'LobeHub-Desktop/test',
  setDesktopUserAgentHeader: (headers: Record<string, string>) => {
    headers['User-Agent'] = 'LobeHub-Desktop/test';
  },
}));

vi.mock('electron', () => ({
  powerSaveBlocker: {
    isStarted: vi.fn(() => false),
    start: vi.fn(() => 1),
    stop: vi.fn(),
  },
}));

const SERVER_URL = 'https://app.example.com';
const ACCOUNT = `${SERVER_URL}#user-1`;
const FALLBACK_ID = 'mock-device-uuid';

const jwtFor = (sub: string) =>
  [
    Buffer.from('{"alg":"none"}').toString('base64url'),
    Buffer.from(JSON.stringify({ sub })).toString('base64url'),
    'sig',
  ].join('.');

const workspaceDeviceId = (workspaceId: string) =>
  deriveDeviceId(`workspace:${workspaceId}`, {
    fallbackId: deriveScopedFallbackId(FALLBACK_ID, `workspace:${workspaceId}`),
  }).deviceId;

describe('workspace share restore & reconnect', () => {
  let store: Record<string, unknown>;
  let service: GatewayConnectionService;

  const workspaceClients = () =>
    MockGatewayClient.instances.filter((client) => client.options.workspaceId);

  const createService = (initialStore: Record<string, unknown> = {}) => {
    store = {
      gatewayDeviceId: FALLBACK_ID,
      gatewayUrl: 'https://gw.example.com',
      ...initialStore,
    };
    const app = {
      browserManager: { broadcastToAllWindows: vi.fn() },
      storeManager: {
        delete: vi.fn((key: string) => {
          delete store[key];
        }),
        get: vi.fn((key: string) => store[key]),
        set: vi.fn((key: string, value: unknown) => {
          store[key] = value;
        }),
      },
    } as unknown as App;

    const srv = new GatewayConnectionService(app);
    srv.loadOrCreateDeviceId();
    srv.setServerUrlProvider(async () => SERVER_URL);
    srv.setTokenProvider(async () => jwtFor('user-1'));
    srv.setWorkspaceTokenProvider(async (workspaceId) => `ws-token-${workspaceId}`);
    return srv;
  };

  beforeEach(() => {
    MockGatewayClient.instances = [];
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores workspace shares reported by the server even when missing from local store', async () => {
    service = createService({ gatewayWorkspaceEnrollmentsByAccount: {} });
    service.setPersonalSharedWorkspacesProvider(async () => ['ws-server-only']);

    await service.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(workspaceClients().map((c) => c.options)).toEqual([
      expect.objectContaining({
        gatewayUrl: 'https://gw.example.com',
        token: 'ws-token-ws-server-only',
        workspaceId: 'ws-server-only',
      }),
    ]);
    expect(store.gatewayWorkspaceEnrollmentsByAccount).toEqual({
      [ACCOUNT]: ['ws-server-only'],
    });
  });

  it('restores missing and disconnected workspace shares on connect() while personal is connected', async () => {
    let serverShares: string[] = [];
    service = createService({ gatewayWorkspaceEnrollmentsByAccount: {} });
    service.setPersonalSharedWorkspacesProvider(async () => serverShares);

    await service.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const personalClient = MockGatewayClient.instances[0];
    personalClient.simulateConnected();
    expect(workspaceClients()).toHaveLength(0);

    // Server reports a share absent from local store; clicking Reconnect reconciles it in place.
    serverShares = ['ws-reconnect'];
    const result = await service.connect();
    expect(result).toEqual({ success: true });
    expect(personalClient.disconnect).not.toHaveBeenCalled();
    expect(workspaceClients().map((c) => c.options.workspaceId)).toEqual(['ws-reconnect']);

    // If that share client drops to disconnected (e.g. replaced), connect() reopens it.
    const [firstShare] = workspaceClients();
    firstShare.simulateStatusChanged('disconnected');

    await service.connect();
    expect(workspaceClients().map((c) => c.options.workspaceId)).toEqual([
      'ws-reconnect',
      'ws-reconnect',
    ]);
  });

  it('wakes a reconnecting workspace share via probeOrReconnect on connect()', async () => {
    service = createService({
      gatewayWorkspaceEnrollmentsByAccount: { [ACCOUNT]: ['ws-backoff'] },
    });
    service.setWorkspaceDeviceChecker(async () => ({ enrollerUserId: 'user-1', registered: true }));

    await service.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    MockGatewayClient.instances[0].simulateConnected();

    const [share] = workspaceClients();
    share.simulateStatusChanged('reconnecting');

    await service.connect();
    expect(share.probeOrReconnect).toHaveBeenCalledWith('workspace restore');
    expect(workspaceClients()).toEqual([share]);
  });

  it('matches a server-shared workspace deviceId when absent from local persistence', async () => {
    service = createService({ gatewayWorkspaceEnrollmentsByAccount: {} });
    service.setPersonalSharedWorkspacesProvider(async () => ['ws-deeplink']);

    await expect(service.matchesDeviceId(workspaceDeviceId('ws-deeplink'))).resolves.toBe(true);
    await expect(service.matchesDeviceId('unrelated-device')).resolves.toBe(false);
  });

  it('extracts unique shared workspace ids from personal device.listDevices response', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        result: {
          data: {
            json: [
              {
                deviceId: 'personal-1',
                scope: 'personal',
                sharedWorkspaces: [
                  { deviceId: 'ws-dev-1', workspaceId: 'ws-1' },
                  { deviceId: 'ws-dev-1', workspaceId: 'ws-1' },
                  { deviceId: 'ws-dev-2', workspaceId: 'ws-2' },
                ],
              },
            ],
          },
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const ids = await listPersonalSharedWorkspaces('personal-1', {
      serverUrl: SERVER_URL,
      token: 'oidc-token',
    });

    expect(ids).toEqual(['ws-1', 'ws-2']);
    expect(fetchMock).toHaveBeenCalledWith(
      `${SERVER_URL}/trpc/lambda/device.listDevices`,
      expect.objectContaining({
        headers: expect.not.objectContaining({ 'X-Workspace-Id': expect.anything() }),
      }),
    );
  });
});
