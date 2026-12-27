import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => ({ appPath: '', userData: '' }));

vi.mock('electron', () => ({
  app: {
    getAppPath: () => paths.appPath,
    getPath: (name: string) => (name === 'userData' ? paths.userData : '/Applications/LobeHub'),
    isPackaged: false,
  },
}));
vi.mock('@/utils/logger', () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const { generateCliWrapper, NODE_PTY_PATH_ENV } = await import('./generateCliWrapper');

const wrapperFile = () =>
  path.join(paths.userData, 'bin', process.platform === 'win32' ? 'lh.cmd' : 'lobehub');

describe('generateCliWrapper', () => {
  beforeEach(() => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'lh-wrapper-')));
    paths.appPath = path.join(root, 'app');
    paths.userData = path.join(root, 'userData');
    mkdirSync(paths.appPath, { recursive: true });
    writeFileSync(path.join(paths.appPath, 'package.json'), '{"name":"app"}');
  });

  it("points the embedded CLI at the app's node-pty, so `lh term` can start its host", async () => {
    // The embedded CLI has no node_modules of its own; without this the term
    // host failed with "lh term needs @lydell/node-pty".
    const ptyDir = path.join(paths.appPath, 'node_modules', '@lydell', 'node-pty');
    mkdirSync(ptyDir, { recursive: true });
    writeFileSync(
      path.join(ptyDir, 'package.json'),
      '{"name":"@lydell/node-pty","main":"index.js"}',
    );
    writeFileSync(path.join(ptyDir, 'index.js'), '');

    await generateCliWrapper();

    const wrapper = readFileSync(wrapperFile(), 'utf8');
    expect(wrapper).toContain(NODE_PTY_PATH_ENV);
    expect(wrapper).toContain(path.join(ptyDir, 'index.js'));
  });

  it('leaves the variable out when the app ships no node-pty', async () => {
    await generateCliWrapper();

    expect(readFileSync(wrapperFile(), 'utf8')).not.toContain(NODE_PTY_PATH_ENV);
  });
});
