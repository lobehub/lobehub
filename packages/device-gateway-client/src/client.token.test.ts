import { UnsecuredJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { GatewayClient, isJwtExpired, parseJwtExpMs } from './client';

const mockWsInstances: { options?: unknown; send: Mock<(data: string) => void>; url: string }[] =
  [];

vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  class MockWebSocket extends EventEmitter {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 1;

    constructor(
      public url: string,
      public options?: unknown,
    ) {
      super();
      mockWsInstances.push(this);
      setTimeout(() => this.emit('open'), 0);
    }

    send = vi.fn<(data: string) => void>();
    close = vi.fn();
    override removeAllListeners = vi.fn(() => this);
  }
  return { default: MockWebSocket };
});

vi.mock('node:os', () => ({
  default: {
    hostname: () => 'test-host',
  },
}));

const makeJwt = (payload: Record<string, unknown>) => new UnsecuredJWT(payload).encode();

describe('GatewayClient JWT expiry helpers and async getToken', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockWsInstances.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('JWT expiry helpers', () => {
    it('parses numeric exp claims in milliseconds and ignores non-JWT tokens', () => {
      const expSec = Math.floor(Date.now() / 1000) + 600;
      expect(parseJwtExpMs(makeJwt({ exp: expSec }))).toBe(expSec * 1000);
      expect(parseJwtExpMs('opaque-api-key')).toBeUndefined();
      expect(parseJwtExpMs(makeJwt({ sub: 'user-1' }))).toBeUndefined();
    });

    it('detects expired and soon-to-expire JWTs with configurable skew', () => {
      const nowSec = Math.floor(Date.now() / 1000);
      expect(isJwtExpired(makeJwt({ exp: nowSec - 10 }))).toBe(true);
      expect(isJwtExpired(makeJwt({ exp: nowSec + 10 }), 30_000)).toBe(true);
      expect(isJwtExpired(makeJwt({ exp: nowSec + 120 }), 30_000)).toBe(false);
      expect(isJwtExpired('opaque-api-key')).toBe(false);
    });
  });

  it('does not let dynamic capabilities grant a legacy connection file or terminal RPCs', async () => {
    const client = new GatewayClient({
      autoReconnect: false,
      token: 'test-only',
      gatewayUrl: 'https://mock.test',
      loopDirectoryV1: true,
      loopFileVersionV1: true,
      loopSkillV1: true,
    });
    client.setCapabilities({
      loopFileVersionV1: true,
      loopSkillV1: true,
      loopDirectoryV1: true,
      terminalRpc: true,
    });
    expect(client.handlesFileVersions).toBe(false);
    await client.connect();
    await vi.advanceTimersByTimeAsync(1);
    const ws = mockWsInstances[0];
    expect(JSON.parse(ws.send.mock.calls[0][0]).capabilities).toEqual({});
    await client.disconnect();
  });

  it('dials only the ticket endpoint and never reuses a previous credential after a denial', async () => {
    const issueLoopTicket = vi
      .fn()
      .mockResolvedValueOnce({
        expiresAtMs: Date.now() + 60000,
        gatewayUrl: 'https://go.test/ng',
        token: 'scoped-token',
      })
      .mockRejectedValueOnce(new Error('denied'));
    const getToken = vi.fn().mockResolvedValue('legacy');
    const client = new GatewayClient({
      autoReconnect: false,
      deviceId: 'device-1',
      gatewayUrl: 'https://old.test',
      getToken,
      issueLoopTicket,
      loopDirectoryV1: true,
      loopFileVersionV1: true,
      loopSkillV1: true,
      terminalRpc: true,
      token: 'account-secret',
      tokenType: 'apiKey',
      workspaceId: 'ws-1',
    });
    client.setCapabilities({ loopMcpV1: true });
    await client.connect();
    await vi.advanceTimersByTimeAsync(1);
    expect(issueLoopTicket).toHaveBeenCalledWith('device-1', 'ws-1');
    const ws = mockWsInstances[0];
    const url = new URL(ws.url);
    expect(url.origin + url.pathname).toBe('wss://go.test/ng/ws');
    expect(url.searchParams.get('engine')).toBe('go-v1');
    expect(url.searchParams.get('workspaceId')).toBe('ws-1');
    expect(url.searchParams.has('userId')).toBe(false);
    expect(JSON.parse(ws.send.mock.calls[0][0])).toMatchObject({
      capabilities: {
        loopDirectoryV1: true,
        loopFileVersionV1: true,
        loopSkillV1: true,
        loopMcpV1: true,
        terminalRpc: true,
      },
      token: 'scoped-token',
      tokenType: 'jwt',
      type: 'auth',
    });
    client.updateToken('replacement-account-token');
    await client.reconnect();
    expect(mockWsInstances).toHaveLength(1);
    expect(issueLoopTicket).toHaveBeenCalledTimes(2);
    expect(getToken).not.toHaveBeenCalled();
    await client.disconnect();
  });

  describe('async getToken', () => {
    const jwtWithOffset = (expOffsetSec: number) =>
      makeJwt({ exp: Math.floor(Date.now() / 1000) + expOffsetSec, sub: 'u1' });

    it('fetches a fresh token via async getToken before opening the WebSocket', async () => {
      const freshToken = jwtWithOffset(3600);
      const getToken = vi.fn(async () => freshToken);
      const asyncClient = new GatewayClient({
        autoReconnect: false,
        deviceId: 'test-device-id',
        gatewayUrl: 'https://gateway.test.com',
        getToken,
        serverUrl: 'https://app.test.com',
        token: jwtWithOffset(-60),
        tokenType: 'jwt',
      });

      await asyncClient.connect();
      await vi.advanceTimersByTimeAsync(1);

      expect(getToken).toHaveBeenCalledTimes(1);
      const ws = (asyncClient as any).ws;
      expect(ws.send).toHaveBeenCalledWith(
        JSON.stringify({
          serverUrl: 'https://app.test.com',
          token: freshToken,
          tokenType: 'jwt',
          type: 'auth',
        }),
      );

      await asyncClient.disconnect();
    });

    it('skips opening the WebSocket and schedules reconnect when getToken fails with an expired token', async () => {
      const expiredToken = jwtWithOffset(-60);
      const getToken = vi.fn<() => Promise<string | null>>(async () => null);
      const reconnectingCb = vi.fn();
      const asyncClient = new GatewayClient({
        autoReconnect: true,
        deviceId: 'test-device-id',
        gatewayUrl: 'https://gateway.test.com',
        getToken,
        token: expiredToken,
        tokenType: 'jwt',
      });
      asyncClient.on('reconnecting', reconnectingCb);

      await asyncClient.connect();

      expect(mockWsInstances).toHaveLength(0);
      expect(asyncClient.connectionStatus).toBe('reconnecting');
      expect(reconnectingCb).toHaveBeenCalledWith(1000);

      // Next backoff tick retries getToken with a fresh token and opens the socket.
      const freshToken = jwtWithOffset(3600);
      getToken.mockResolvedValueOnce(freshToken);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1);

      expect(getToken).toHaveBeenCalledTimes(2);
      expect(mockWsInstances).toHaveLength(1);
      const ws = (asyncClient as any).ws;
      expect(JSON.parse(ws.send.mock.calls[0][0]).token).toBe(freshToken);

      await asyncClient.disconnect();
    });

    it('transitions to disconnected without opening WebSocket when autoReconnect is false and getToken throws with expired token', async () => {
      const disconnectedCb = vi.fn();
      const asyncClient = new GatewayClient({
        autoReconnect: false,
        deviceId: 'test-device-id',
        gatewayUrl: 'https://gateway.test.com',
        getToken: vi.fn(async () => {
          throw new Error('network down');
        }),
        token: jwtWithOffset(-60),
        tokenType: 'jwt',
      });
      asyncClient.on('disconnected', disconnectedCb);

      await asyncClient.connect();

      expect(mockWsInstances).toHaveLength(0);
      expect(asyncClient.connectionStatus).toBe('disconnected');
      expect(disconnectedCb).toHaveBeenCalledTimes(1);
    });

    it('aborts opening the WebSocket if disconnect() is called while getToken is in flight', async () => {
      let resolveToken!: (token: string) => void;
      const asyncClient = new GatewayClient({
        autoReconnect: true,
        deviceId: 'test-device-id',
        gatewayUrl: 'https://gateway.test.com',
        getToken: () =>
          new Promise<string>((resolve) => {
            resolveToken = resolve;
          }),
        token: jwtWithOffset(3600),
        tokenType: 'jwt',
      });

      const connectPromise = asyncClient.connect();
      expect(asyncClient.connectionStatus).toBe('connecting');

      await asyncClient.disconnect();
      resolveToken(jwtWithOffset(7200));
      await connectPromise;
      await vi.advanceTimersByTimeAsync(10);

      expect(mockWsInstances).toHaveLength(0);
      expect(asyncClient.connectionStatus).toBe('disconnected');
    });

    it('bounds stalled getToken() with connectTimeoutMs and schedules reconnect instead of hanging', async () => {
      const asyncClient = new GatewayClient({
        autoReconnect: true,
        connectTimeoutMs: 500,
        deviceId: 'test-device-id',
        gatewayUrl: 'https://gateway.test.com',
        getToken: () => new Promise<string>(() => {}),
        token: jwtWithOffset(-60),
        tokenType: 'jwt',
      });

      const connectPromise = asyncClient.connect();
      expect(asyncClient.connectionStatus).toBe('connecting');

      await vi.advanceTimersByTimeAsync(500);
      await connectPromise;

      expect(mockWsInstances).toHaveLength(0);
      expect(asyncClient.connectionStatus).toBe('reconnecting');

      await asyncClient.disconnect();
    });
  });
});
