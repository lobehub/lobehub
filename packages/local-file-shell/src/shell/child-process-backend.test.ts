import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChildProcessBackend } from './child-process-backend';

const { treeKillMock } = vi.hoisted(() => ({
  treeKillMock: vi.fn(),
}));

vi.mock('tree-kill', () => ({
  default: treeKillMock,
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  treeKillMock.mockReset();
  vi.restoreAllMocks();
});

describe('physical shell termination', () => {
  it('does not acknowledge an unknown shell', async () => {
    expect(await new ChildProcessBackend().terminate('missing')).toBe(false);
  });

  it('does not equate a closed Windows parent with an exited process tree', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const child = Object.assign(new EventEmitter(), {
      exitCode: 0,
      pid: 12345,
      signalCode: null,
    });
    const backend = new ChildProcessBackend(vi.fn(() => child) as unknown as typeof spawn);
    backend.spawn(
      { args: [], cmd: 'command' },
      {
        env: {},
        outputFiles: { stderr: { fd: 2, path: '' }, stdout: { fd: 1, path: '' } },
        shellId: 'closed-parent',
      },
    );
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('Parent is gone'), { code: 'ESRCH' });
    });
    child.emit('close', 0);
    expect(await backend.terminate('closed-parent')).toBe(false);
  });
});

describe('ChildProcessBackend.kill', () => {
  const spawnMocked = (pid: number | undefined) => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null,
      kill: vi.fn(),
      pid,
      signalCode: null,
    });
    const backend = new ChildProcessBackend(vi.fn(() => child) as unknown as typeof spawn);
    backend.spawn(
      { args: [], cmd: 'command' },
      {
        env: {},
        outputFiles: { stderr: { fd: 2, path: '' }, stdout: { fd: 1, path: '' } },
        shellId: 'sh-1',
      },
    );
    return { backend, child };
  };

  it('kills the POSIX process group directly via -pid without invoking tree-kill (no ps dependency)', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { backend, child } = spawnMocked(4242);

    backend.kill('sh-1');

    expect(killSpy).toHaveBeenCalledWith(-4242, 'SIGKILL');
    expect(treeKillMock).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('ignores ESRCH on POSIX when the process group has already exited', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    });
    const { backend, child } = spawnMocked(4242);

    expect(() => backend.kill('sh-1')).not.toThrow();
    expect(killSpy).toHaveBeenCalledWith(-4242, 'SIGKILL');
    expect(killSpy).toHaveBeenCalledWith(4242, 'SIGKILL');
    expect(treeKillMock).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('falls back to child.kill on POSIX when process-group kill fails with a non-ESRCH error', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
    });
    const { backend, child } = spawnMocked(4242);

    backend.kill('sh-1');

    expect(treeKillMock).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('uses tree-kill with an error-swallowing callback on Windows', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const { backend } = spawnMocked(4242);

    backend.kill('sh-1');

    expect(treeKillMock).toHaveBeenCalledWith(4242, 'SIGKILL', expect.any(Function));
  });

  it.skipIf(process.platform === 'win32')(
    'kills a real POSIX process group even with an empty PATH (no ps binary)',
    async () => {
      const outPath = path.join(tmpdir(), `lobe-kill-test-out-${Date.now()}.log`);
      const errPath = path.join(tmpdir(), `lobe-kill-test-err-${Date.now()}.log`);
      const outFd = openSync(outPath, 'w');
      const errFd = openSync(errPath, 'w');
      const backend = new ChildProcessBackend();
      try {
        const handle = backend.spawn(
          { args: ['-c', 'sleep 30 & wait'], cmd: '/bin/sh' },
          {
            env: { PATH: '/bin:/usr/bin' },
            outputFiles: {
              stderr: { fd: errFd, path: errPath },
              stdout: { fd: outFd, path: outPath },
            },
            shellId: 'real-posix',
          },
        );
        const closed = new Promise<void>((resolve) => handle.once('close', () => resolve()));
        const prevPath = process.env.PATH;
        process.env.PATH = '';
        try {
          backend.kill('real-posix');
        } finally {
          process.env.PATH = prevPath;
        }
        await closed;
        expect(treeKillMock).not.toHaveBeenCalled();
      } finally {
        backend.release('real-posix');
        closeSync(outFd);
        closeSync(errFd);
        rmSync(outPath, { force: true });
        rmSync(errPath, { force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'terminates descendants started in a new session (detached / setsid) on macOS and Linux',
    async () => {
      const outPath = path.join(tmpdir(), `lobe-kill-session-out-${Date.now()}.log`);
      const errPath = path.join(tmpdir(), `lobe-kill-session-err-${Date.now()}.log`);
      const outFd = openSync(outPath, 'w');
      const errFd = openSync(errPath, 'w');
      const backend = new ChildProcessBackend();
      let grandchildPid: number | undefined;
      try {
        const script = [
          'const { spawn } = require("node:child_process");',
          'const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });',
          'console.log(String(gc.pid));',
          'setTimeout(() => {}, 30000);',
        ].join(' ');
        const handle = backend.spawn(
          { args: ['-e', script], cmd: process.execPath },
          {
            env: { PATH: process.env.PATH },
            outputFiles: {
              stderr: { fd: errFd, path: errPath },
              stdout: { fd: outFd, path: outPath },
            },
            shellId: 'real-detached-session',
          },
        );
        const closed = new Promise<void>((resolve) => handle.once('close', () => resolve()));

        const startDeadline = Date.now() + 5000;
        while (Date.now() < startDeadline) {
          const text = readFileSync(outPath, 'utf8').trim();
          if (/^\d+$/.test(text)) {
            grandchildPid = Number(text);
            break;
          }
          await delay(25);
        }

        expect(grandchildPid).toBeDefined();
        expect(grandchildPid).not.toBe(handle.pid);
        expect(isPidAlive(grandchildPid!)).toBe(true);

        const prevPath = process.env.PATH;
        process.env.PATH = '';
        try {
          backend.kill('real-detached-session');
        } finally {
          process.env.PATH = prevPath;
        }
        await closed;

        const exitDeadline = Date.now() + 3000;
        while (isPidAlive(grandchildPid!) && Date.now() < exitDeadline) {
          await delay(25);
        }
        expect(isPidAlive(grandchildPid!)).toBe(false);
        expect(treeKillMock).not.toHaveBeenCalled();
      } finally {
        if (grandchildPid && isPidAlive(grandchildPid)) {
          try {
            process.kill(grandchildPid, 'SIGKILL');
          } catch {
            // Already exited
          }
        }
        backend.release('real-detached-session');
        closeSync(outFd);
        closeSync(errFd);
        rmSync(outPath, { force: true });
        rmSync(errPath, { force: true });
      }
    },
  );
});
