import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { GatewayClient } from './client';

vi.mock('ws', async () => {
  // vi.mock factories are hoisted above the file's imports, so they load what they need themselves.
  const { EventEmitter } = await import('node:events');
  class MockWebSocket extends EventEmitter {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 1;

    constructor(public url: string) {
      super();
      setTimeout(() => this.emit('open'), 0);
    }

    send = vi.fn();
    close = vi.fn();
    override removeAllListeners = vi.fn(() => this);
  }
  return { default: MockWebSocket };
});

vi.mock('node:os', () => ({ default: { hostname: () => 'test-host' } }));

interface MockSocket {
  emit: (event: string, data: string) => void;
  send: Mock;
}

const STREAMING = { streaming: { desktop: true, simulator: true } };

describe('GatewayClient streaming signals', () => {
  let client: GatewayClient;
  let socket: MockSocket;

  beforeEach(async () => {
    vi.useFakeTimers();
    client = new GatewayClient({
      autoReconnect: false,
      deviceId: 'mac',
      gatewayUrl: 'https://gateway.test.com',
      token: 'jwt',
      userId: 'u1',
    });
    client.setCapabilities(STREAMING);
    client.connect();
    await vi.advanceTimersByTimeAsync(1);
    // The client's socket is private; the test drives the mock it created.
    socket = Reflect.get(client, 'ws') as MockSocket;
  });

  afterEach(() => {
    client.disconnect();
    vi.useRealTimers();
  });

  it('declares its capabilities in the auth message', () => {
    expect(JSON.parse(socket.send.mock.calls[0][0] as string)).toMatchObject({
      capabilities: STREAMING,
      type: 'auth',
    });
  });

  it('adds a later declaration to the earlier one, the later value of a field wins', async () => {
    const streaming = { desktop: false, simulator: true };
    client.setCapabilities({ terminalRpc: true });
    client.setCapabilities({ streaming });
    client.disconnect();
    client.connect();
    await vi.advanceTimersByTimeAsync(1);

    const next = Reflect.get(client, 'ws') as MockSocket;
    expect(JSON.parse(next.send.mock.calls[0][0] as string).capabilities).toEqual({
      streaming,
      terminalRpc: true,
    });
  });

  it('sends stream signals and surfaces the ones the gateway delivers', () => {
    client.sendStreamSignal({ kind: 'open', sessionId: 'session-1', targetDeviceId: 'laptop' });
    expect(JSON.parse(socket.send.mock.calls.at(-1)![0] as string)).toEqual({
      kind: 'open',
      sessionId: 'session-1',
      targetDeviceId: 'laptop',
      type: 'stream_signal',
    });

    const received = vi.fn();
    client.on('stream_signal', received);
    const delivery = {
      fromDeviceId: 'laptop',
      iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }],
      kind: 'open',
      sessionId: 'session-1',
      type: 'stream_signal',
    };
    socket.emit('message', JSON.stringify(delivery));
    expect(received).toHaveBeenCalledWith(delivery);
  });
});
