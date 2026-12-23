import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GatewayClient } from './client';
import { keepLoopConnection } from './loopConnection';

const MINUTE = 60_000;

describe('keepLoopConnection', () => {
  const warn = vi.fn();
  let client: GatewayClient & { [K in 'connect' | 'disconnect' | 'reconnect']: any };

  beforeEach(() => {
    vi.useFakeTimers();
    warn.mockClear();
    client = Object.assign(new EventEmitter(), {
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      reconnect: vi.fn(async () => {}),
    }) as any;
  });
  afterEach(() => vi.useRealTimers());

  it('leaves drops and errors to the client, which redials by itself', async () => {
    keepLoopConnection(client, warn).start();
    expect(client.connect).toHaveBeenCalledOnce();
    client.emit('connected');
    client.emit('error', new Error('ECONNREFUSED'));
    client.emit('reconnecting', 1000);
    client.emit('disconnected');
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(client.reconnect).not.toHaveBeenCalled();
  });

  it('dials again after a rejection, later each time, until one is accepted', async () => {
    keepLoopConnection(client, warn).start();
    for (const seconds of [5, 10, 20, 40, 80, 160, 300, 300]) {
      client.reconnect.mockClear();
      client.emit('auth_failed', 'invalid device ticket');
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
      expect(client.reconnect).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(client.reconnect).toHaveBeenCalledOnce();
    }
    client.emit('connected');
    client.reconnect.mockClear();
    client.emit('auth_expired');
    await vi.advanceTimersByTimeAsync(5000);
    expect(client.reconnect).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('invalid device ticket'));
  });

  it('hardly ever takes back a connection another process keeps taking', async () => {
    keepLoopConnection(client, warn).start();
    for (const minutes of [5, 10, 20, 40, 60, 60]) {
      client.reconnect.mockClear();
      client.emit('connected');
      client.emit('replaced');
      await vi.advanceTimersByTimeAsync(minutes * MINUTE - 1);
      expect(client.reconnect).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(client.reconnect).toHaveBeenCalledOnce();
    }
    // It kept the connection for long: the next takeover is a new story.
    client.emit('connected');
    await vi.advanceTimersByTimeAsync(61 * MINUTE);
    client.reconnect.mockClear();
    client.emit('replaced');
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(client.reconnect).toHaveBeenCalledOnce();
  });

  it('skips a wait on request, and only a wait', async () => {
    const connection = keepLoopConnection(client, warn);
    connection.start();
    connection.retry();
    expect(client.reconnect).not.toHaveBeenCalled();
    client.emit('replaced');
    connection.retry();
    expect(client.reconnect).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(client.reconnect).toHaveBeenCalledOnce();
  });

  it('stays closed', async () => {
    const connection = keepLoopConnection(client, warn);
    connection.start();
    client.emit('replaced');
    connection.close();
    expect(client.disconnect).toHaveBeenCalledOnce();
    client.emit('auth_failed', 'late');
    connection.retry();
    connection.start();
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(client.reconnect).not.toHaveBeenCalled();
    expect(client.connect).toHaveBeenCalledOnce();
  });
});
