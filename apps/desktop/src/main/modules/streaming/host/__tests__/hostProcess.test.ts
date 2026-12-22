import { EventEmitter } from 'node:events';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { forkStreamHost } from '../hostProcess';
import { SHELL_NODE_MODULES_ENV, STREAM_TOOLS_DIR_ENV } from '../shellModules';

const electron = vi.hoisted(() => ({
  app: {
    getAppPath: () => '/Applications/LobeHub.app/Contents/Resources/app.asar',
    getPath: (name: string) => `/Users/me/Library/Application Support/LobeHub/${name}`,
    isPackaged: true,
  },
  fork: vi.fn(),
}));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));

vi.mock('electron', () => ({ app: electron.app, utilityProcess: { fork: electron.fork } }));
vi.mock('@/const/dir', () => ({ mainDir: '/ota/cores/2.3.10-core.8/dist/main' }));
vi.mock('@/utils/logger', () => ({ createLogger: () => log }));

const fakeChild = () =>
  Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    postMessage: vi.fn(),
    stderr: new PassThrough(),
    stdout: new PassThrough(),
  });

let child: ReturnType<typeof fakeChild>;

beforeEach(() => {
  vi.clearAllMocks();
  electron.app.isPackaged = true;
  child = fakeChild();
  electron.fork.mockReturnValue(child);
});

const forkOptions = () => electron.fork.mock.calls[0][2];

describe('forkStreamHost', () => {
  it('starts the host bundle of the running core', () => {
    forkStreamHost();
    expect(electron.fork.mock.calls[0][0]).toBe(
      path.join('/ota/cores/2.3.10-core.8/dist/streamHost/streamHost.js'),
    );
  });

  it('points a packaged host at the native modules shipped in the app shell', () => {
    forkStreamHost();
    expect(forkOptions().env[SHELL_NODE_MODULES_ENV]).toBe(
      path.join('/Applications/LobeHub.app/Contents/Resources/app.asar', 'node_modules'),
    );
  });

  it('lets a development host resolve modules from the checkout', () => {
    electron.app.isPackaged = false;
    forkStreamHost();
    expect(forkOptions().env[SHELL_NODE_MODULES_ENV]).toBeUndefined();
  });

  it('gives the host a per-user folder for the helpers it downloads', () => {
    forkStreamHost();
    expect(forkOptions().env[STREAM_TOOLS_DIR_ENV]).toBe(
      path.join('/Users/me/Library/Application Support/LobeHub/userData', 'streaming-tools'),
    );
  });

  it('keeps what a failing host prints in the main log', async () => {
    forkStreamHost();
    expect(forkOptions().stdio).toBe('pipe');
    child.stderr.write("Error: Cannot find module '@lobechat/electron-mac-stream'\n");
    await new Promise((resolve) => setImmediate(resolve));
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining("Cannot find module '@lobechat/electron-mac-stream'"),
    );
  });
});
