import type { WorkingDirEntry } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { DeviceModel } from '@/database/models/device';

import { registerDeviceRunWorkingDirectory } from './deviceRunWorkingDirectory';

const createModel = (stored: WorkingDirEntry[] = []) => {
  const writes: WorkingDirEntry[][] = [];
  const model = {
    mutateWorkspaceDeviceWorkingDirs: vi.fn(
      async (_id: string, mutate: (dirs: WorkingDirEntry[]) => WorkingDirEntry[]) => {
        const next = mutate(stored);
        writes.push(next);
        return next;
      },
    ),
    update: vi.fn(async (_id: string, value: { workingDirs?: WorkingDirEntry[] }) => {
      if (value.workingDirs) writes.push(value.workingDirs);
    }),
  };
  return { model, writes };
};

describe('registerDeviceRunWorkingDirectory', () => {
  it('lists the run cwd on a workspace device that never recorded it', async () => {
    // A managed cloud device starts with no working dirs, while the agent runs in /home/agent.
    const { model, writes } = createModel([]);

    await registerDeviceRunWorkingDirectory(
      model as unknown as DeviceModel,
      { deviceId: 'dev-1', workingDirs: [], workspaceId: 'ws-1' },
      { path: '/home/agent' },
    );

    expect(model.mutateWorkspaceDeviceWorkingDirs).toHaveBeenCalledWith(
      'dev-1',
      expect.any(Function),
    );
    expect(writes).toEqual([[{ path: '/home/agent' }]]);
  });

  it('keeps an entry another member added while the row was being read', async () => {
    const { model, writes } = createModel([{ path: '/srv/other' }]);

    await registerDeviceRunWorkingDirectory(
      model as unknown as DeviceModel,
      { deviceId: 'dev-1', workingDirs: [], workspaceId: 'ws-1' },
      { path: '/home/agent' },
    );

    expect(writes).toEqual([[{ path: '/home/agent' }, { path: '/srv/other' }]]);
  });

  it('writes a personal device through the user-scoped update', async () => {
    const { model } = createModel();
    const repo = { git: { activeWorktree: '/repo/.worktrees/a' }, path: '/repo' };

    await registerDeviceRunWorkingDirectory(
      model as unknown as DeviceModel,
      { deviceId: 'dev-1', workingDirs: [{ path: '/old' }], workspaceId: null },
      repo,
    );

    expect(model.update).toHaveBeenCalledWith('dev-1', {
      workingDirs: [repo, { path: '/old' }],
    });
    expect(model.mutateWorkspaceDeviceWorkingDirs).not.toHaveBeenCalled();
  });

  it('does not touch a device that already lists the directory', async () => {
    const { model } = createModel();

    await registerDeviceRunWorkingDirectory(
      model as unknown as DeviceModel,
      { deviceId: 'dev-1', workingDirs: [{ path: '/home/agent' }], workspaceId: 'ws-1' },
      { path: '/home/agent' },
    );

    expect(model.mutateWorkspaceDeviceWorkingDirs).not.toHaveBeenCalled();
    expect(model.update).not.toHaveBeenCalled();
  });

  it('does nothing without a resolved directory or device row', async () => {
    const { model } = createModel();

    await registerDeviceRunWorkingDirectory(model as unknown as DeviceModel, undefined, {
      path: '/home/agent',
    });
    await registerDeviceRunWorkingDirectory(
      model as unknown as DeviceModel,
      { deviceId: 'dev-1', workspaceId: 'ws-1' },
      undefined,
    );

    expect(model.mutateWorkspaceDeviceWorkingDirs).not.toHaveBeenCalled();
    expect(model.update).not.toHaveBeenCalled();
  });

  it('never fails the run when the write fails', async () => {
    const { model } = createModel();
    model.update.mockRejectedValueOnce(new Error('db down'));

    await expect(
      registerDeviceRunWorkingDirectory(
        model as unknown as DeviceModel,
        { deviceId: 'dev-1', workingDirs: [] },
        { path: '/home/agent' },
      ),
    ).resolves.toBeUndefined();
  });
});
