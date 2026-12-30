import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import type * as os from 'node:os';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { spawnAgent } from './spawnAgent';

let nextFakeProc: any = null;

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return { ...actual, spawn: vi.fn(() => nextFakeProc) };
});

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'linux') };
});

const createProc = () => {
  const proc = new EventEmitter() as any;
  proc.stdin = { end: vi.fn(), on: vi.fn(), once: vi.fn(), write: vi.fn() };
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.pid = 4321;
  proc.exitCode = null;
  proc.signalCode = null;
  proc.kill = vi.fn(() => true);
  return proc;
};

afterEach(() => {
  nextFakeProc = null;
  vi.restoreAllMocks();
});

describe('spawnAgent kill after the process-group leader exited', () => {
  // Claude Code is the group leader and can exit on its own while its MCP
  // servers or Bash tool children keep running in the same group.
  const startAndExitLeader = async () => {
    const proc = createProc();
    nextFakeProc = proc;
    const handle = await spawnAgent({
      agentType: 'claude-code',
      detached: true,
      operationId: 'op-group-kill',
      prompt: 'hello',
    });
    proc.exitCode = 0;
    proc.stdout.end();
    proc.stderr.end();
    proc.emit('exit', 0, null);
    return { handle, proc };
  };

  it('still signals the group so surviving children are not orphaned', async () => {
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { handle, proc } = await startAndExitLeader();

    handle.kill('SIGTERM');

    expect(processKill).toHaveBeenCalledExactlyOnceWith(-4321, 'SIGTERM');
    expect(proc.kill).not.toHaveBeenCalled();
  });

  it('ignores ESRCH when the group is already gone and does not signal the dead leader', async () => {
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    });
    const { handle, proc } = await startAndExitLeader();

    expect(() => handle.kill('SIGKILL')).not.toThrow();

    expect(processKill).toHaveBeenCalledExactlyOnceWith(-4321, 'SIGKILL');
    expect(proc.kill).not.toHaveBeenCalled();
  });
});
