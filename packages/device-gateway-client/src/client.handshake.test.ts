import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayClient } from './client';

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
      setTimeout(() => this.emit('open'), 0);
    }

    send = vi.fn();
    close = vi.fn();
    override removeAllListeners = vi.fn(() => {
      return this;
    });
  }
  return { default: MockWebSocket };
});

vi.mock('node:os', () => ({
  default: {
    hostname: () => 'test-host',
  },
}));

describe('GatewayClient handshake', () => {
  let client: GatewayClient;

  beforeEach(() => {
    // This suite asserts direct-connection options. Proxy routing has its
    // own tests and must not depend on a developer's shell settings.
    vi.stubEnv('no_proxy', '*');
    vi.useFakeTimers();
    client = new GatewayClient({
      autoReconnect: false,
      deviceId: 'test-device-id',
      gatewayUrl: 'https://gateway.test.com',
      serverUrl: 'https://app.test.com',
      token: 'test-token',
      tokenType: 'apiKey',
      userId: 'test-user',
    });
  });

  afterEach(() => {
    client.disconnect();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('should build correct WebSocket URL with https', () => {
    client.connect();
    const ws = (client as any).ws;
    expect(ws.url).toContain('wss://gateway.test.com/ws');
    expect(ws.url).toContain('deviceId=test-device-id');
    expect(ws.url).toContain('hostname=test-host');
    expect(ws.url).toContain('userId=test-user');
  });

  it.each([true, false])(
    'only receives cancellations on authenticated Loop connections: %s',
    async (loop) => {
      if (loop)
        client = new GatewayClient({
          autoReconnect: false,
          deviceId: 'device',
          gatewayUrl: 'https://gateway.test.com',
          token: '',
          issueLoopTicket: async () => ({
            gatewayUrl: 'https://gateway.test.com',
            expiresAtMs: Date.now() + 60_000,
            token: 'test-ticket',
          }),
        });
      const cancel = vi.fn();
      const request = vi.fn();
      client.on('tool_call_cancel', cancel);
      client.on('tool_call_request', request);
      await client.connect();
      await vi.advanceTimersByTimeAsync(0);
      const receive = (frame: object) => (client as any).ws.emit('message', JSON.stringify(frame));
      const both = (requestId: unknown) => {
        for (const type of ['tool_call_request', 'tool_call_cancel']) receive({ type, requestId });
      };
      if (loop) both('before-auth');
      receive({ type: 'auth_success' });
      if (loop) for (const id of ['', 0, null, 'x'.repeat(513)]) both(id);
      both('opaque-id');
      expect(request).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(loop ? 1 : 0);
      if (loop)
        expect(cancel).toHaveBeenCalledWith({ type: 'tool_call_cancel', requestId: 'opaque-id' });
    },
  );

  it('should include connectionId and channel in the URL when provided', () => {
    const c = new GatewayClient({
      autoReconnect: false,
      channel: 'cli',
      connectionId: 'conn-123',
      deviceId: 'dev-1',
      gatewayUrl: 'https://gateway.test.com',
      token: 'tok',
    });
    c.connect();
    const ws = (c as any).ws;
    expect(ws.url).toContain('connectionId=conn-123');
    expect(ws.url).toContain('channel=cli');
    expect(c.currentConnectionId).toBe('conn-123');
    c.disconnect();
  });

  it('reports process.platform in the handshake by default', () => {
    client.connect();
    const ws = (client as any).ws;
    expect(new URL(ws.url).searchParams.get('platform')).toBe(process.platform);
  });

  it('reports an explicit platform over process.platform', () => {
    const c = new GatewayClient({ autoReconnect: false, platform: 'android', token: 'tok' });
    c.connect();
    const ws = (c as any).ws;
    expect(new URL(ws.url).searchParams.get('platform')).toBe('android');
    c.disconnect();
  });

  it('should default connectionId to a generated UUID when omitted', () => {
    const c = new GatewayClient({ autoReconnect: false, token: 'tok' });
    c.connect();
    const ws = (c as any).ws;
    expect(ws.url).toContain(`connectionId=${c.currentConnectionId}`);
    expect(ws.url).not.toContain('channel=');
    c.disconnect();
  });

  it('should build ws URL for http gateway', () => {
    const c = new GatewayClient({
      autoReconnect: false,
      gatewayUrl: 'http://localhost:3000',
      token: 'tok',
    });
    c.connect();
    const ws = (c as any).ws;
    expect(ws.url).toContain('ws://localhost:3000/ws');
    c.disconnect();
  });

  it('should keep a public path prefix and ignore a trailing slash', () => {
    const c = new GatewayClient({
      autoReconnect: false,
      gatewayUrl: 'https://edge.example.com/device-gateway/',
      token: 'tok',
    });
    c.connect();
    const ws = new URL((c as any).ws.url);
    expect(`${ws.protocol}//${ws.host}${ws.pathname}`).toBe(
      'wss://edge.example.com/device-gateway/ws',
    );
    c.disconnect();
  });

  it('should include user agent header when provided', () => {
    const c = new GatewayClient({
      autoReconnect: false,
      gatewayUrl: 'https://gateway.test.com',
      token: 'tok',
      userAgent: 'LobeHub Desktop/1.2.3',
    });
    c.connect();
    const ws = (c as any).ws;
    expect(ws.options).toEqual({
      handshakeTimeout: 15_000,
      headers: { 'User-Agent': 'LobeHub Desktop/1.2.3' },
    });
    c.disconnect();
  });

  it('should send clientVersion in upgrade headers, WS URL query param, and auth message', () => {
    const c = new GatewayClient({
      autoReconnect: false,
      channel: 'cli',
      clientVersion: '0.0.520',
      gatewayUrl: 'https://gateway.test.com',
      token: 'tok',
      userAgent: '@lobehub/cli/0.0.520',
    });
    c.connect();
    const ws = (c as any).ws;
    expect(new URL(ws.url).searchParams.get('clientVersion')).toBe('0.0.520');
    expect(ws.options).toEqual({
      handshakeTimeout: 15_000,
      headers: {
        'User-Agent': '@lobehub/cli/0.0.520',
        'x-lobe-client-version': '0.0.520',
      },
    });

    vi.advanceTimersByTime(1);
    expect(ws.send).toHaveBeenCalledWith(
      JSON.stringify({
        clientVersion: '0.0.520',
        serverUrl: undefined,
        token: 'tok',
        tokenType: undefined,
        type: 'auth',
      }),
    );
    c.disconnect();
  });
});
