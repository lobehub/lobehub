import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayClient } from './client';

const mockWsInstances: { url: string }[] = [];

// Mock ws module — must use dynamic import for EventEmitter to avoid hoisting issues
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  class MockWebSocket extends EventEmitter {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 1; // OPEN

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
    override removeAllListeners = vi.fn(() => {
      return this;
    });
  }
  return { default: MockWebSocket };
});

// Mock os
vi.mock('node:os', () => ({
  default: {
    hostname: () => 'test-host',
  },
}));

describe('GatewayClient tool_call_response across a socket blip', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockWsInstances.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('replays a tool reply queued during a blip once the connection recovers', async () => {
    // The desktop replies to a `tool_call_request` on the socket that delivered
    // it. If that socket is mid-blip (Cloudflare moves the DO ~hourly, back in
    // ~2s) a naive fire-and-forget send is dropped with no trace, so the server
    // waits out its timeout and synthesizes `tool_result_missing` — the run then
    // looks like the tool never returned. The reply must survive the blip.
    const blipClient = new GatewayClient({
      autoReconnect: true,
      deviceId: 'test-device-id',
      gatewayUrl: 'https://gateway.test.com',
      token: 'tok',
    });
    blipClient.connect();
    await vi.advanceTimersByTimeAsync(1);
    (blipClient as any).handleMessage(JSON.stringify({ type: 'auth_success' }));
    const firstWs = (blipClient as any).ws;
    expect(blipClient.connectionStatus).toBe('connected');

    // The finished result comes back while the socket is not OPEN.
    firstWs.readyState = 3; // CLOSED
    blipClient.sendToolCallResponse({
      requestId: 'req-blip',
      result: { content: 'late result', success: true },
    });
    // Nothing went out on the dead socket — but it is held for delivery.
    expect(firstWs.send.mock.calls).toHaveLength(1); // only the auth message

    // The connection recovers on a fresh socket.
    (blipClient as any).handleClose(1006, Buffer.from(''));
    await vi.advanceTimersByTimeAsync(1000); // initial backoff → doConnect → open
    const secondWs = (blipClient as any).ws;
    expect(secondWs).not.toBe(firstWs);
    (blipClient as any).handleMessage(JSON.stringify({ type: 'auth_success' }));
    expect(blipClient.connectionStatus).toBe('connected');

    // The queued reply is replayed on the live socket.
    const sent = JSON.parse(secondWs.send.mock.calls.at(-1)[0]);
    expect(sent).toMatchObject({
      requestId: 'req-blip',
      result: { content: 'late result', success: true },
      type: 'tool_call_response',
    });

    blipClient.disconnect();
  });

  it('drops the queued reply on an intentional disconnect', async () => {
    const client = new GatewayClient({
      autoReconnect: false,
      gatewayUrl: 'https://gateway.test.com',
      token: 'tok',
    });
    client.connect();
    await vi.advanceTimersByTimeAsync(1);
    (client as any).handleMessage(JSON.stringify({ type: 'auth_success' }));
    const ws = (client as any).ws;
    ws.readyState = 3; // CLOSED
    client.sendToolCallResponse({
      requestId: 'req-doomed',
      result: { content: 'x', success: true },
    });

    // An explicit disconnect is not a blip: nobody is coming back for the reply.
    await client.disconnect();
    expect((client as any).pendingToolCallResponses.size).toBe(0);
  });

  it('warns with the requestId when a reply cannot go out on a non-OPEN socket', async () => {
    const logs = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const loggingClient = new GatewayClient({
      autoReconnect: false,
      gatewayUrl: 'https://gateway.test.com',
      logger: logs,
      token: 'tok',
    });
    loggingClient.connect();
    await vi.advanceTimersByTimeAsync(1);
    (loggingClient as any).ws.readyState = 3; // CLOSED
    loggingClient.sendToolCallResponse({
      requestId: 'req-warn',
      result: { content: 'x', success: true },
    });

    // A silent drop is undiagnosable (issue #24223: "no error is logged").
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('req-warn'));
    loggingClient.disconnect();
  });
});
