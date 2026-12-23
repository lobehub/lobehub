import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import { watchConnectionLoss } from './connectionLoss';
import type { ConnectionStatus } from './types';

class FakeClient extends EventEmitter {
  constructor(public connectionStatus: ConnectionStatus) {
    super();
  }
  setStatus(status: ConnectionStatus) {
    this.connectionStatus = status;
    this.emit('status_changed', status);
  }
}

describe('watchConnectionLoss', () => {
  it('aborts once the connection that delivered the request drops', () => {
    const client = new FakeClient('connected');
    const { signal } = watchConnectionLoss(client);
    expect(signal.aborted).toBe(false);
    client.setStatus('reconnecting');
    expect(signal.aborted).toBe(true);
    expect(client.listenerCount('status_changed')).toBe(0);
  });

  it('is already aborted when the connection is not open', () => {
    expect(watchConnectionLoss(new FakeClient('reconnecting')).signal.aborted).toBe(true);
  });

  it('stops watching after dispose', () => {
    const client = new FakeClient('connected');
    const { dispose, signal } = watchConnectionLoss(client);
    dispose();
    client.setStatus('disconnected');
    expect(signal.aborted).toBe(false);
    expect(client.listenerCount('status_changed')).toBe(0);
  });
});
