import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../utils/logger';
import { registerUpdateCommand } from './update';

const desktop = vi.hoisted(() => ({
  check: undefined as undefined | { active?: string; at: number; outcome: string },
  requestDesktopCliCheck: vi.fn(),
}));
const status = vi.hoisted(() => ({ printConnectStatus: vi.fn() }));
const spawn = vi.hoisted(() => vi.fn());

vi.mock('../pkg', () => ({ cliPackageName: '@lobehub/cli', cliVersion: '1.0.0' }));
vi.mock('./connectStatus', () => status);
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  execFile: vi.fn((_command, _args, _options, callback) => callback(new Error('no entry'))),
  spawn,
}));
vi.mock('../utils/desktopCliOta', () => ({
  desktopCliOtaRoot: () => '/ota/cli',
  readDesktopCliCheck: () => desktop.check,
  requestDesktopCliCheck: desktop.requestDesktopCliCheck,
}));

const run = (...args: string[]) => {
  const program = new Command().exitOverride();
  registerUpdateCommand(program);
  return program.parseAsync(['node', 'lh', 'update', ...args]);
};

describe('lh update in the desktop-embedded CLI', () => {
  let info: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    info = vi.spyOn(log, 'info').mockImplementation(() => {});
    vi.spyOn(log, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    desktop.requestDesktopCliCheck.mockReset();
  });

  it('asks the app to update instead of installing from npm', async () => {
    desktop.requestDesktopCliCheck.mockResolvedValue({
      active: '1.2.0',
      at: Date.now(),
      outcome: 'updated',
    });
    await run();
    expect(desktop.requestDesktopCliCheck).toHaveBeenCalledWith('/ota/cli');
    expect(fetch).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join('\n')).toContain('1.0.0 → 1.2.0');
    expect(status.printConnectStatus).toHaveBeenCalledWith(
      expect.objectContaining({ installedVersion: '1.2.0' }),
    );
  });

  it('only reports the last check with --check', async () => {
    desktop.check = { at: Date.now(), outcome: 'up-to-date' };
    await run('--check');
    expect(desktop.requestDesktopCliCheck).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join('\n')).toContain('up-to-date');
  });

  it('fails when the app does not answer', async () => {
    desktop.requestDesktopCliCheck.mockResolvedValue(undefined);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    await run();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
