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

describe('GatewayClient capabilities', () => {
  let client: GatewayClient;

  beforeEach(() => {
    vi.useFakeTimers();
    client = new GatewayClient({
      autoReconnect: false,
      deviceId: 'laptop',
      gatewayUrl: 'https://gateway.test.com',
      serverUrl: 'https://app.test.com',
      token: 'login',
      tokenType: 'jwt',
      userId: 'u1',
    });
  });

  afterEach(() => {
    client.disconnect();
    vi.useRealTimers();
  });

  const connect = async () => {
    client.connect();
    await vi.advanceTimersByTimeAsync(1);
    // The client's socket is private; the test drives the mock it created.
    const socket = Reflect.get(client, 'ws') as {
      emit: (event: string, data: string) => void;
      send: Mock;
    };
    return { hello: JSON.parse(socket.send.mock.calls[0][0] as string), socket };
  };

  it('logs in without a capabilities field when no part of the app declares any', async () => {
    const { hello } = await connect();
    expect(hello).toEqual({
      serverUrl: 'https://app.test.com',
      token: 'login',
      tokenType: 'jwt',
      type: 'auth',
    });
  });

  it('keeps what another part of the app declared, and replaces what is declared again', async () => {
    client.setCapabilities({ toolCallCancelV1: true });
    client.setCapabilities({ streaming: { desktop: true, simulator: true } });
    client.setCapabilities({ streaming: { desktop: true, simulator: false } });
    const { hello } = await connect();
    expect(hello.capabilities).toEqual({
      streaming: { desktop: true, simulator: false },
      toolCallCancelV1: true,
    });
  });

  it('passes on which call the gateway wants to stop', async () => {
    const cancel = vi.fn();
    client.on('tool_call_cancel', cancel);
    const { socket } = await connect();
    socket.emit('message', JSON.stringify({ requestId: 'req-1', type: 'tool_call_cancel' }));
    expect(cancel).toHaveBeenCalledExactlyOnceWith({
      requestId: 'req-1',
      type: 'tool_call_cancel',
    });
  });
});
