import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SHELL_NODE_MODULES_ENV } from '../../host/shellModules';
import { STREAM_DAEMON_USER_DATA_ENV, STREAM_DAEMON_VERSION_ENV } from '../env';
import { daemonIdentity, spawnStreamDaemon } from '../spawnDaemon';

const cp = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: cp.spawn }));

let child: EventEmitter & { unref: ReturnType<typeof vi.fn> };
beforeEach(() => {
  vi.clearAllMocks();
  child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  cp.spawn.mockReturnValue(child);
});

describe('spawnStreamDaemon', () => {
  it('runs the binary as Node, detached, with what the daemon needs', () => {
    spawnStreamDaemon(
      '/core/dist/streamHost/streamDaemon.js',
      {
        shellNodeModules: '/app.asar/node_modules',
        toolsDir: '/ud/streaming-tools',
        userDataDir: '/ud',
        version: 'core-2',
      },
      vi.fn(),
    );
    const [execPath, args, options] = cp.spawn.mock.calls[0];
    expect(execPath).toBe(process.execPath);
    expect(args).toEqual(['/core/dist/streamHost/streamDaemon.js']);
    expect(options).toMatchObject({ detached: true, stdio: 'ignore' });
    expect(options.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: '1',
      [SHELL_NODE_MODULES_ENV]: '/app.asar/node_modules',
      [STREAM_DAEMON_USER_DATA_ENV]: '/ud',
      [STREAM_DAEMON_VERSION_ENV]: 'core-2',
    });
    expect(child.unref).toHaveBeenCalled();
  });

  it('logs a daemon that cannot start', () => {
    const log = vi.fn();
    spawnStreamDaemon('/x.js', { toolsDir: '/t', userDataDir: '/ud', version: 'v' }, log);
    child.emit('error', new Error('ENOENT'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ENOENT'));
  });
});

describe('daemonIdentity', () => {
  it('changes with a core update and with an update that replaces the app', () => {
    const script =
      '/Applications/LobeHub.app/Contents/Resources/core.asar/dist/streamHost/streamDaemon.js';
    const current = daemonIdentity('2.3.12', script);
    expect(daemonIdentity('2.3.12', script)).toBe(current);
    expect(daemonIdentity('2.3.13', script)).not.toBe(current);
    expect(
      daemonIdentity('2.3.12', '/ota/cores/2.3.12-core.4/dist/streamHost/streamDaemon.js'),
    ).not.toBe(current);
  });
});
