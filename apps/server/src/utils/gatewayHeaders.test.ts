// @vitest-environment node
import { CLIENT_VERSION_HEADER, CURRENT_VERSION } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { appEnv, gatewayEnv, deployment } = vi.hoisted(() => ({
  appEnv: {
    AGENT_GATEWAY_SERVICE_TOKEN: 'agent-token',
    AGENT_GATEWAY_URL: 'https://agent-gateway.test',
  },
  gatewayEnv: {
    DEVICE_GATEWAY_SERVICE_TOKEN: 'device-token',
    DEVICE_GATEWAY_URL: 'https://device-gateway.test',
    GATEWAY_REQUEST_SECRET: undefined as string | undefined,
  },
  deployment: {
    AGENT_RUNTIME_DEVICE_GATEWAY_URL: 'https://go-gateway.test',
    AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: 'receipt-token',
  },
}));
vi.mock('@/envs/app', () => ({ appEnv }));
vi.mock('@/envs/gateway', () => ({ gatewayEnv }));
vi.mock('@/server/modules/GoAgentRuntime/configuration', () => ({
  goServesDevices: () => deployment.AGENT_RUNTIME_DEVICE_GATEWAY_URL,
  readGoAgentRuntimeDeployment: () => deployment,
  requireGoAgentRuntimeDeployment: () => deployment,
}));
vi.mock('@/server/modules/GoAgentRuntime/tickets', () => ({
  issueRequestTicket: async () => 'proof',
}));
vi.mock('@/server/routers/lambda/device/guards', () => ({
  assertDeviceExecAllowed: async () => ({}),
  DeviceExecNeedsApproval: Error,
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => ({}) }));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    queryPersonal = async () => [{ deviceId: 'dev-1', userId: 'user-1' }];
  },
}));

const { GatewayStreamNotifier } =
  await import('@/server/modules/AgentRuntime/GatewayStreamNotifier');
const { DeviceGateway } = await import('@/server/services/deviceGateway');
const { readGoDevices } = await import('@/server/services/deviceGateway/goPresence');
const { DeviceTunnelRegistry } = await import('@/server/services/deviceGateway/tunnels');
const { MessageGatewayClient } = await import('@/server/services/gateway/MessageGatewayClient');
const { relayGoTerminal } = await import('@/server/routers/lambda/device/goTerminal');
const { createPageRoomClient } = await import('@/server/services/pageCollab/roomClient');
const { notifyUsers } = await import('@/server/services/user/notify');

const notifier = () =>
  new GatewayStreamNotifier(
    { publishStreamEvent: async () => 'event-1' } as never,
    appEnv.AGENT_GATEWAY_URL,
    appEnv.AGENT_GATEWAY_SERVICE_TOKEN,
  );

/** One request through every client that calls a gateway. A new client belongs in this list. */
const requests: [name: string, token: string, send: () => Promise<unknown>][] = [
  [
    'agent stream event',
    'agent-token',
    () => notifier().publishStreamEvent('op-1', { data: {}, stepIndex: 0, type: 'step_start' }),
  ],
  ['agent tool call', 'agent-token', () => notifier().sendToolExecute('op-1', {} as never)],
  ['user feed', 'agent-token', () => notifyUsers('contacts', ['user-1'])],
  ['page room', 'agent-token', () => createPageRoomClient()!.dropRoom('doc-1')],
  ['device', 'device-token', () => new DeviceGateway().queryDeviceList('user-1')],
  [
    'device tunnel',
    'device-token',
    () =>
      new DeviceTunnelRegistry().revoke({
        deviceId: 'dev-1',
        slug: 'abcdefgh',
        userId: 'user-1',
      } as never),
  ],
  // These two reject the empty answer below, after the request.
  ['Go device presence', 'receipt-token', () => readGoDevices('user-1').catch(() => {})],
  [
    'Go terminal',
    'proof',
    () =>
      relayGoTerminal(
        { userId: 'user-1' } as never,
        { deviceId: 'dev-1', userId: 'user-1' } as never,
        'closeTerminal',
        { client: 'cli', deviceId: 'dev-1', id: 'pty_1' },
      ).catch(() => {}),
  ],
  [
    'message',
    'message-token',
    () => new MessageGatewayClient('https://message-gateway.test', 'message-token').getStats(),
  ],
];

describe('gateway request headers', () => {
  const fetchMock = vi.fn();
  const sentHeaders = async (send: () => Promise<unknown>) => {
    await send();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    return new Headers(fetchMock.mock.calls[0][1].headers);
  };

  beforeEach(() => {
    gatewayEnv.GATEWAY_REQUEST_SECRET = undefined;
    fetchMock.mockReset().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(requests)('marks a %s request with the secret', async (_name, token, send) => {
    gatewayEnv.GATEWAY_REQUEST_SECRET = 'edge-secret';

    const headers = await sentHeaders(send);

    expect(headers.get('x-lobe-gateway-secret')).toBe('edge-secret');
    expect(headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  // The device gateway can refuse callers that name no semver version (HTTP 426).
  it.each(requests)('names the server version on a %s request', async (_name, _token, send) => {
    const headers = await sentHeaders(send);

    expect(headers.get(CLIENT_VERSION_HEADER)).toBe(CURRENT_VERSION);
    expect(CURRENT_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it.each(requests)('sends no secret on a %s request when unset', async (_name, token, send) => {
    const headers = await sentHeaders(send);

    expect(headers.has('x-lobe-gateway-secret')).toBe(false);
    expect(headers.get('authorization')).toBe(`Bearer ${token}`);
  });
});
