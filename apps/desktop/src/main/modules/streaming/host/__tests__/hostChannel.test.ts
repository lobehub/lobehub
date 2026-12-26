import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { parentChannel } from '../hostChannel';

describe('parentChannel', () => {
  it('talks over parentPort in a utility process', () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    const proc = Object.assign(new EventEmitter(), { parentPort: port, send: vi.fn() });
    const channel = parentChannel(proc as never, vi.fn());
    const listener = vi.fn();
    channel.onCommand(listener);

    port.emit('message', { data: { type: 'start-loopback' }, ports: ['port'] });
    channel.post({ type: 'local-network-blocked' });

    expect(listener).toHaveBeenCalledWith({ type: 'start-loopback' }, ['port']);
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'local-network-blocked' });
    expect(proc.send).not.toHaveBeenCalled();
  });

  it('talks over the IPC channel in a forked child', () => {
    const proc = Object.assign(new EventEmitter(), { send: vi.fn(() => true) });
    const channel = parentChannel(proc as never, vi.fn());
    const listener = vi.fn();
    channel.onCommand(listener);

    proc.emit('message', { reason: 'x', type: 'stop' });
    channel.post({ state: 'connected', type: 'peer-state' });

    expect(listener).toHaveBeenCalledWith({ reason: 'x', type: 'stop' }, []);
    expect(proc.send).toHaveBeenCalledWith({ state: 'connected', type: 'peer-state' });
  });

  it('ends a forked child whose parent went away', () => {
    const proc = Object.assign(new EventEmitter(), { send: vi.fn(() => true) });
    const exit = vi.fn();
    parentChannel(proc as never, exit);
    proc.emit('disconnect');
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('refuses to start without any channel', () => {
    expect(() => parentChannel(new EventEmitter() as never, vi.fn())).toThrow(/parent channel/);
  });
});
