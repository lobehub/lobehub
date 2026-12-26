import type { WorkingDirEntry } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { DeviceModel } from '@/database/models/device';

import { registerDeviceRunWorkingDirectory } from './deviceRunWorkingDirectory';

const createModel = (stored: WorkingDirEntry[] = []) => {
  const writes: WorkingDirEntry[][] = [];
  const lockedMutate = async (
    _id: string,
    mutate: (dirs: WorkingDirEntry[]) => WorkingDirEntry[],
  ) => {
    const next = mutate(stored);
    writes.push(next);
    return next;
  };
  const model = {
    mutatePersonalDeviceWorkingDirs: vi.fn(lockedMutate),
    mutateWorkspaceDeviceWorkingDirs: vi.fn(lockedMutate),
  };
  return { model, writes };
};

const topicWorktree = '/Users/me/.lobehub/worktrees/repo-1a2b3c4d/202612212259-noble-otter';
const topicWorktreeConfig = {
  git: {
    activeWorktree: topicWorktree,
    autoCreated: true,
    branch: 'lobehub/202612212259-noble-otter',
    isWorktree: true,
  },
  path: '/repo',
  repoType: 'git' as const,
  sessionPath: topicWorktree,
};

describe('registerDeviceRunWorkingDirectory', () => {
  it("lists a topic's own worktree apart from its source directory", async () => {
    const { model, writes } = createModel([{ path: '/srv/other' }]);

    await registerDeviceRunWorkingDirectory(
      model as unknown as DeviceModel,
      { deviceId: 'dev-1', workingDirs: [], workspaceId: 'ws-1' },
      topicWorktreeConfig,
    );

    // The next topic picked in /repo starts in /repo; the worktree stays readable.
    expect(writes).toEqual([
      [
        { path: '/repo', repoType: 'git' },
        { path: topicWorktree, repoType: 'git' },
        { path: '/srv/other' },
      ],
    ]);
  });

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

  it('adds to the stored list of a personal device, not the run snapshot', async () => {
    // The picker removed /old and added /new after the run read the row.
    const { model, writes } = createModel([{ path: '/new' }]);
    const repo = { git: { activeWorktree: '/repo/.worktrees/a' }, path: '/repo' };

    await registerDeviceRunWorkingDirectory(
      model as unknown as DeviceModel,
      { deviceId: 'dev-1', workingDirs: [{ path: '/old' }], workspaceId: null },
      repo,
    );

    expect(model.mutatePersonalDeviceWorkingDirs).toHaveBeenCalledWith(
      'dev-1',
      expect.any(Function),
    );
    expect(writes).toEqual([[repo, { path: '/new' }]]);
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
    expect(model.mutatePersonalDeviceWorkingDirs).not.toHaveBeenCalled();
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
    expect(model.mutatePersonalDeviceWorkingDirs).not.toHaveBeenCalled();
  });

  it('never fails the run when the write fails', async () => {
    const { model } = createModel();
    model.mutatePersonalDeviceWorkingDirs.mockRejectedValueOnce(new Error('db down'));

    await expect(
      registerDeviceRunWorkingDirectory(
        model as unknown as DeviceModel,
        { deviceId: 'dev-1', workingDirs: [] },
        { path: '/home/agent' },
      ),
    ).resolves.toBeUndefined();
  });
});
