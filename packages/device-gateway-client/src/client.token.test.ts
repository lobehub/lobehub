import { UnsecuredJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayClient, type GatewayClientOptions, isJwtExpired, parseJwtExpMs } from './client';

const mockWsInstances: { options?: unknown; url: string }[] = [];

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

    send = vi.fn();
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

    describe('when no earlier token may be used', () => {
      const create = (options: Partial<GatewayClientOptions> = {}) =>
        new GatewayClient({
          autoReconnect: true,
          deviceId: 'test-device-id',
          gatewayUrl: 'https://gateway.test.com',
          requireFreshToken: true,
          // Valid for the server, but never for this gateway.
          token: jwtWithOffset(3600),
          tokenType: 'jwt',
          ...options,
        });
      const sentToken = (client: GatewayClient) =>
        JSON.parse((client as any).ws.send.mock.calls[0][0]).token;

      it('does not dial without one, and tries again', async () => {
        const getToken = vi.fn(async () => 'ticket-2').mockRejectedValueOnce(new Error('503'));
        const client = create({ getToken });
        await client.connect();
        expect(mockWsInstances).toHaveLength(0);
        expect(client.connectionStatus).toBe('reconnecting');

        await vi.advanceTimersByTimeAsync(1001);
        expect(sentToken(client)).toBe('ticket-2');

        // Nor does it use the last ticket again.
        getToken.mockRejectedValueOnce(new Error('503'));
        await client.reconnect();
        expect(mockWsInstances).toHaveLength(1);
        expect(client.connectionStatus).toBe('reconnecting');
        await client.disconnect();
      });

      it('says why when it does not try again', async () => {
        const client = create({
          autoReconnect: false,
          getToken: async () => {
            throw new Error('ticket denied');
          },
        });
        const [error, disconnected] = [vi.fn(), vi.fn()];
        client.on('error', error);
        client.on('disconnected', disconnected);
        await client.connect();
        expect(mockWsInstances).toHaveLength(0);
        expect(error).toHaveBeenCalledExactlyOnceWith(new Error('ticket denied'));
        expect(disconnected).toHaveBeenCalledOnce();
      });

      it('still dials with a valid token everywhere else', async () => {
        const token = jwtWithOffset(3600);
        const getToken = vi.fn().mockRejectedValue(new Error('503'));
        const client = create({ getToken, requireFreshToken: undefined, token });
        await client.connect();
        await vi.advanceTimersByTimeAsync(1);
        expect(sentToken(client)).toBe(token);
        await client.disconnect();
      });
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

  describe('credentials', () => {
    it('reports the sign-in and every new token', async () => {
      const first = makeJwt({ exp: Math.floor(Date.now() / 1000) + 600, sub: 'u1' });
      const fresh = makeJwt({ exp: Math.floor(Date.now() / 1000) + 1200, sub: 'u1' });
      const client = new GatewayClient({
        gatewayUrl: 'https://gw.example',
        getToken: async () => fresh,
        serverUrl: 'https://app.example',
        token: first,
        userId: 'u1',
      });
      const changed = vi.fn();
      client.on('token_changed', changed);
      expect(client.credentials).toEqual({
        gatewayUrl: 'https://gw.example',
        serverUrl: 'https://app.example',
        token: first,
        userId: 'u1',
      });

      const connecting = client.connect();
      await vi.advanceTimersByTimeAsync(10);
      expect(changed).toHaveBeenCalledWith(fresh);
      expect(client.credentials.token).toBe(fresh);

      client.updateToken(fresh);
      expect(changed).toHaveBeenCalledTimes(1);
      client.updateToken('next');
      expect(changed).toHaveBeenLastCalledWith('next');
      void client.disconnect();
      await connecting.catch(() => {});
    });
  });
});
