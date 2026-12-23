import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { forkNodeStreamHost } from '../nodeHostProcess';

const cp = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock('node:child_process', () => ({ fork: cp.fork }));

const fakeChild = () =>
  Object.assign(new EventEmitter(), {
    connected: true,
    kill: vi.fn(),
    send: vi.fn(),
    stderr: new PassThrough(),
    stdout: new PassThrough(),
  });

let child: ReturnType<typeof fakeChild>;

beforeEach(() => {
  vi.clearAllMocks();
  child = fakeChild();
  cp.fork.mockReturnValue(child);
});

describe('forkNodeStreamHost', () => {
  it('forks the host bundle with an IPC channel', () => {
    forkNodeStreamHost('/core/dist/streamHost/streamHost.js', vi.fn());
    expect(cp.fork).toHaveBeenCalledWith('/core/dist/streamHost/streamHost.js', [], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
  });

  it('relays commands and events', () => {
    const host = forkNodeStreamHost('/host.js', vi.fn());
    const listener = vi.fn();
    host.onEvent(listener);
    host.send({ reason: 'closed', type: 'stop' });
    child.emit('message', { state: 'connected', type: 'peer-state' });
    expect(child.send).toHaveBeenCalledWith({ reason: 'closed', type: 'stop' });
    expect(listener).toHaveBeenCalledWith({ state: 'connected', type: 'peer-state' });
  });

  it('reports the exit and stops sending to a dead child', () => {
    const host = forkNodeStreamHost('/host.js', vi.fn());
    const listener = vi.fn();
    host.onEvent(listener);
    child.emit('exit', 3);
    host.send({ type: 'stop' });
    expect(listener).toHaveBeenCalledWith({ code: 3, type: 'exited' });
    expect(child.send).not.toHaveBeenCalled();
  });

  it('keeps what the host prints', async () => {
    const log = vi.fn();
    forkNodeStreamHost('/host.js', log);
    child.stderr.write('boom\n');
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toHaveBeenCalledWith('warn', 'boom');
  });
});
