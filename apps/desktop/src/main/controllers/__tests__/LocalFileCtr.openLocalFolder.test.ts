import os from 'node:os';
import path from 'node:path';

import { shell } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type App } from '@/core/App';

import LocalFileCtr from '../LocalFileCtr';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
}));

describe('LocalFileCtr handleOpenLocalFolder', () => {
  const localFileCtr = new LocalFileCtr({} as App);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should open directory when isDirectory is true', async () => {
    vi.mocked(shell.openPath).mockResolvedValue('');

    const result = await localFileCtr.handleOpenLocalFolder({
      path: '/test/folder',
      isDirectory: true,
    });

    expect(result).toEqual({ success: true });
    expect(shell.openPath).toHaveBeenCalledWith('/test/folder');
  });

  it('should expand a leading ~ when opening a directory', async () => {
    vi.mocked(shell.openPath).mockResolvedValue('');

    const result = await localFileCtr.handleOpenLocalFolder({
      path: '~/git/work',
      isDirectory: true,
    });

    expect(result).toEqual({ success: true });
    expect(shell.openPath).toHaveBeenCalledWith(path.join(os.homedir(), 'git/work'));
  });

  it('should reveal and select the file when isDirectory is false', async () => {
    const result = await localFileCtr.handleOpenLocalFolder({
      path: '/test/folder/file.txt',
      isDirectory: false,
    });

    expect(result).toEqual({ success: true });
    expect(shell.showItemInFolder).toHaveBeenCalledWith('/test/folder/file.txt');
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it('should expand a leading ~ when revealing a file', async () => {
    const result = await localFileCtr.handleOpenLocalFolder({
      path: '~/git/work/file.txt',
      isDirectory: false,
    });

    expect(result).toEqual({ success: true });
    expect(shell.showItemInFolder).toHaveBeenCalledWith(
      path.join(os.homedir(), 'git/work/file.txt'),
    );
  });

  it('should return error when opening folder fails', async () => {
    const error = new Error('Failed to open folder');
    vi.mocked(shell.openPath).mockRejectedValue(error);

    const result = await localFileCtr.handleOpenLocalFolder({
      path: '/test/folder',
      isDirectory: true,
    });

    expect(result).toEqual({ success: false, error: 'Failed to open folder' });
  });

  it('should return error when the folder no longer exists', async () => {
    // Electron resolves with the message here; it does not reject.
    vi.mocked(shell.openPath).mockResolvedValue('The file does not exist.');

    const result = await localFileCtr.handleOpenLocalFolder({
      path: '/test/removed',
      isDirectory: true,
    });

    expect(result).toEqual({ success: false, error: 'The file does not exist.' });
  });
});
