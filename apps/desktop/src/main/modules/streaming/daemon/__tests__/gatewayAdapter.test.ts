import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { createDaemonGateway } from '../gatewayAdapter';

const CONFIG = {
  deviceId: 'mac',
  gatewayUrl: 'wss://gw',
  serverUrl: 'https://app',
  token: 't1',
  userId: 'u1',
};

const fakeClient = () =>
  Object.assign(new EventEmitter(), {
    connect: vi.fn(async () => {}),
    connectionStatus: 'connected' as string,
    disconnect: vi.fn(async () => {}),
    reconnect: vi.fn(async () => {}),
    sendStreamSignal: vi.fn(),
    setCapabilities: vi.fn(),
    updateToken: vi.fn(),
  });

const make = () => {
  const client = fakeClient();
  const createClient = vi.fn(() => client as never);
  const onReplaced = vi.fn();
  const gateway = createDaemonGateway(
    CONFIG,
    { connectionId: 'conn-host', logger: console as never, onReplaced, userAgent: 'LobeHub' },
    createClient,
  );
  return { client, createClient, gateway, onReplaced };
};

describe('createDaemonGateway', () => {
  it('connects as the app device on the stream-host channel, streaming only', () => {
    const { client, createClient } = make();
    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'stream-host',
        connectionId: 'conn-host',
        deviceId: 'mac',
        tunnel: false,
        userId: 'u1',
      }),
    );
    expect(client.setCapabilities).toHaveBeenCalledWith(
      expect.objectContaining({ streaming: expect.any(Object) }),
    );
    expect(client.connect).toHaveBeenCalled();
  });

  it('is ready only while connected', () => {
    const { client, gateway } = make();
    const ready = vi.fn();
    gateway.onReadyChange(ready);
    client.emit('status_changed', 'authenticating');
    client.emit('status_changed', 'connected');
    expect(ready.mock.calls).toEqual([[false], [true]]);
  });

  it('restarts with the next token after a rejected one stopped it', async () => {
    const { client, createClient, gateway } = make();
    const getToken = (createClient.mock.calls[0] as unknown as [{ getToken: () => string }])[0]
      .getToken;
    gateway.updateToken('t2');
    expect(client.reconnect).not.toHaveBeenCalled();
    client.connectionStatus = 'disconnected';
    gateway.updateToken('t3');
    expect(client.reconnect).toHaveBeenCalledTimes(1);
    expect(getToken()).toBe('t3');
  });

  it('hands a takeover of its connection id to the daemon', () => {
    const { client, onReplaced } = make();
    client.emit('replaced');
    expect(onReplaced).toHaveBeenCalled();
  });
});
