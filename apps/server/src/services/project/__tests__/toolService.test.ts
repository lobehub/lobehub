import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createProjectToolService } from '../toolService';

const state = vi.hoisted(() => ({
  allowed: true,
  bind: vi.fn(),
  requestTopicMove: vi.fn(),
  requestTopicPersonalDeviceMove: vi.fn(),
  selectable: [] as Record<string, unknown>[],
  statCalls: [] as Record<string, unknown>[],
  configuration: {} as Record<string, unknown>,
  directories: [] as Record<string, unknown>[],
  online: [] as { deviceId: string; online: boolean }[],
  sandboxOrder: 0,
  stat: undefined as { exists: boolean; isDirectory: boolean } | undefined,
  topic: undefined as Record<string, unknown> | undefined,
  update: vi.fn(),
}));

vi.mock('@/database/models/projectWorkingDirectory', () => ({
  ProjectWorkingDirectoryModel: class {
    list = async () => state.directories;
    resolve = async (id: string) => {
      const found = state.directories.find((item) => item.id === id);
      if (!found) throw new Error('Project directory not found or access denied');
      return found;
    };
  },
}));
vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    hasAnyPermission = async () => state.allowed;
  },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = async () => state.topic;
  },
}));
vi.mock('@/database/repositories/projectDirectory', () => ({
  ProjectDirectoryRepository: class {
    bind = state.bind;
    requestTopicMove = state.requestTopicMove;
    requestTopicPersonalDeviceMove = state.requestTopicPersonalDeviceMove;
    executionOrder = async () => ({ sandbox: state.sandboxOrder });
  },
}));
vi.mock('@/database/repositories/projectEnvironment', () => ({
  ProjectEnvironmentRepository: class {
    get = async () => ({ configuration: state.configuration });
    update = state.update;
  },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    queryDeviceList: async () => state.online,
    statPath: async (args: Record<string, unknown>) => {
      state.statCalls.push(args);
      return state.stat;
    },
  },
}));
vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getRunSelectableDevices: async () => state.selectable,
}));

const directory = (id: string, sortOrder: number, deviceId = 'dev-1') => ({
  deviceId,
  deviceName: 'Laptop',
  id,
  path: `/work/${id}`,
  platform: 'darwin',
  runnable: true,
  sortOrder,
});

const create = (topicId?: string) =>
  createProjectToolService({} as LobeChatDatabase, {
    projectId: 'project-1',
    topicId,
    userId: 'user-1',
  });

beforeEach(() => {
  state.allowed = true;
  state.bind.mockReset();
  state.requestTopicMove.mockReset();
  state.requestTopicPersonalDeviceMove.mockReset();
  state.selectable = [];
  state.statCalls = [];
  state.update.mockReset();
  state.configuration = {};
  state.directories = [];
  state.online = [];
  state.sandboxOrder = 0;
  state.stat = undefined;
  state.topic = undefined;
});

describe('createProjectToolService', () => {
  it('orders runners as the settings list does and marks the conversation runner', async () => {
    state.directories = [directory('dir-a', 2), directory('dir-b', 0, 'dev-2')];
    state.sandboxOrder = 1;
    state.online = [{ deviceId: 'dev-2', online: true }];
    state.topic = { projectId: 'project-1', projectWorkingDirectoryId: 'dir-a' };

    const { runners } = await create('topic-1').listRunners();

    expect(runners.map((runner) => runner.id)).toEqual(['dir-b', 'sandbox', 'dir-a']);
    expect(runners.find((runner) => runner.current)?.id).toBe('dir-a');
    expect(runners[0].online).toBe(true);
    expect(runners[2].online).toBe(false);
  });

  it('marks the sandbox for a project conversation without a folder', async () => {
    state.directories = [directory('dir-a', 0)];
    state.topic = { projectId: 'project-1', projectWorkingDirectoryId: null };

    const { runners } = await create('topic-1').listRunners();

    expect(runners.find((runner) => runner.current)?.id).toBe('sandbox');
  });

  it('refuses a folder the device says does not exist, before binding', async () => {
    state.stat = { exists: false, isDirectory: false };

    await expect(create().addRunner({ deviceId: 'dev-1', path: '/nope' })).rejects.toThrow(
      /does not exist/,
    );
    expect(state.bind).not.toHaveBeenCalled();
  });

  it('keeps variables when editing and refuses a repository host the settings refuse', async () => {
    state.configuration = { env: { REGION: 'us' }, sources: [] };
    state.update.mockImplementation(async (_projectId, { configuration }) => ({ configuration }));

    const environment = await create().updateEnvironment({
      addRepositories: [{ url: 'https://github.com/acme/app' }],
      setupCommand: 'pnpm i',
    });

    expect(state.update.mock.calls[0][1].configuration.env).toEqual({ REGION: 'us' });
    expect(environment).toMatchObject({
      bootstrapCommand: 'pnpm i',
      envNames: ['REGION'],
      repositories: [{ url: 'https://github.com/acme/app' }],
    });

    await expect(
      create().updateEnvironment({ addRepositories: [{ url: 'https://evil.test/x' }] }),
    ).rejects.toThrow(/Invalid environment/);
  });
});

describe('write permission', () => {
  const inWorkspace = () =>
    createProjectToolService({} as LobeChatDatabase, {
      projectId: 'project-1',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

  it('refuses every change from a workspace member without agent:update', async () => {
    state.allowed = false;
    const tool = inWorkspace();

    await expect(tool.updateEnvironment({ notes: 'x' })).rejects.toThrow('permission');
    await expect(tool.addRunner({ deviceId: 'dev-1', path: '/work/a' })).rejects.toThrow(
      'permission',
    );
    await expect(tool.removeRunner({ runnerId: 'dir-1' })).rejects.toThrow('permission');
    await expect(tool.reorderRunners({ runnerIds: ['sandbox'] })).rejects.toThrow('permission');
    expect(state.update).not.toHaveBeenCalled();
    expect(state.bind).not.toHaveBeenCalled();
  });

  it('lets a member with agent:update change the environment', async () => {
    state.update.mockResolvedValue({ configuration: { notes: 'x' } });

    await inWorkspace().updateEnvironment({ notes: 'x' });

    expect(state.update).toHaveBeenCalled();
  });
});

describe('switchRunner', () => {
  it('records the move for the next turn and marks the target pending', async () => {
    state.directories = [directory('dir-1', 0), directory('dir-2', 1, 'dev-2')];
    state.stat = { exists: true, isDirectory: true };
    state.topic = {
      metadata: { pendingProjectWorkingDirectoryId: 'dir-2' },
      projectId: 'project-1',
      projectWorkingDirectoryId: 'dir-1',
    };

    const runners = await create('topic-1').switchRunner({ runnerId: 'dir-2' });

    expect(state.requestTopicMove).toHaveBeenCalledWith('topic-1', 'dir-2');
    expect(runners.find((runner) => runner.id === 'dir-1')?.current).toBe(true);
    expect(runners.find((runner) => runner.id === 'dir-2')?.pending).toBe(true);
  });

  it('refuses a folder its device cannot see', async () => {
    state.directories = [directory('dir-2', 1, 'dev-2')];
    state.stat = { exists: false, isDirectory: false };

    await expect(create('topic-1').switchRunner({ runnerId: 'dir-2' })).rejects.toThrow(
      'not available',
    );
    expect(state.requestTopicMove).not.toHaveBeenCalled();
  });

  it('refuses a workspace member who may not update conversations', async () => {
    state.allowed = false;
    state.directories = [directory('dir-2', 1, 'dev-2')];
    state.stat = { exists: true, isDirectory: true };

    await expect(
      createProjectToolService({} as LobeChatDatabase, {
        projectId: 'project-1',
        topicId: 'topic-1',
        userId: 'user-1',
        workspaceId: 'ws-1',
      }).switchRunner({ runnerId: 'dir-2' }),
    ).rejects.toThrow('permission');
    expect(state.requestTopicMove).not.toHaveBeenCalled();
  });
});

describe('updateEnvironment keeps what it does not edit', () => {
  it('preserves stored requirements on a notes-only edit', async () => {
    state.configuration = { notes: 'old', requirements: { memoryGb: 8 } };
    state.update.mockImplementation(async (_id, { configuration }) => ({ configuration }));

    await create().updateEnvironment({ notes: 'new' });

    expect(state.update.mock.calls[0][1].configuration).toMatchObject({
      notes: 'new',
      requirements: { memoryGb: 8 },
    });
  });
});

describe('switchToPersonalDevice', () => {
  const personalDevice = {
    deviceId: 'mbp',
    friendlyName: 'My MBP',
    hostname: 'mbp.local',
    online: true,
    ownedByCaller: true,
    platform: 'darwin',
    scope: 'personal',
  };
  const workspaceDevice = {
    deviceId: 'mini',
    friendlyName: "TJ's Mini",
    hostname: 'mini.local',
    online: true,
    ownedByCaller: false,
    ownerName: 'TJ',
    platform: 'darwin',
    scope: 'workspace',
  };
  const createInWorkspace = (topicId?: string) =>
    createProjectToolService({} as LobeChatDatabase, {
      projectId: 'project-1',
      topicId,
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

  beforeEach(() => {
    state.selectable = [workspaceDevice, personalDevice];
  });

  it("lists the caller's personal device as personal, never as a runner candidate of its own", async () => {
    const { devices } = await createInWorkspace('topic-1').listRunners();

    expect(devices.find((device) => device.deviceId === 'mbp')?.personal).toBe(true);
    expect(devices.find((device) => device.deviceId === 'mini')?.personal).toBeUndefined();
  });

  it('records the move through the personal pool, leaving the runners alone', async () => {
    state.stat = { exists: true, isDirectory: true };

    const result = await createInWorkspace('topic-1').switchToPersonalDevice({
      deviceId: 'mbp',
      path: '/Users/me/work',
    });

    expect(state.statCalls[0]).toEqual({
      deviceId: 'mbp',
      path: '/Users/me/work',
      userId: 'user-1',
    });
    expect(state.requestTopicPersonalDeviceMove).toHaveBeenCalledWith('topic-1', {
      deviceId: 'mbp',
      path: '/Users/me/work',
    });
    expect(state.bind).not.toHaveBeenCalled();
    expect(result).toMatchObject({ deviceName: 'My MBP', pending: true });
  });

  it("refuses a colleague's workspace device", async () => {
    state.stat = { exists: true, isDirectory: true };

    await expect(
      createInWorkspace('topic-1').switchToPersonalDevice({ deviceId: 'mini', path: '/x' }),
    ).rejects.toThrow(/not one of the user's own personal devices/);
    expect(state.requestTopicPersonalDeviceMove).not.toHaveBeenCalled();
  });

  it('refuses a folder the device cannot see', async () => {
    state.stat = { exists: false, isDirectory: false };

    await expect(
      createInWorkspace('topic-1').switchToPersonalDevice({ deviceId: 'mbp', path: '/nope' }),
    ).rejects.toThrow(/does not exist/);
    expect(state.requestTopicPersonalDeviceMove).not.toHaveBeenCalled();
  });

  it('refuses to add a personal device as a workspace project runner', async () => {
    await expect(
      createInWorkspace().addRunner({ deviceId: 'mbp', path: '/Users/me/work' }),
    ).rejects.toThrow(/switchToPersonalDevice/);
    expect(state.bind).not.toHaveBeenCalled();
  });

  it('shows a conversation on a personal device instead of the sandbox', async () => {
    state.topic = {
      metadata: { boundDeviceId: 'mbp', deviceBindingPinned: true, workingDirectory: '/w' },
      projectId: 'project-1',
      projectWorkingDirectoryId: null,
    };

    const { personalDevice, runners } = await createInWorkspace('topic-1').listRunners();

    expect(runners.some((runner) => runner.current)).toBe(false);
    expect(personalDevice).toMatchObject({ current: true, deviceId: 'mbp', path: '/w' });
  });

  it('shows a pending move to a personal device', async () => {
    state.topic = {
      metadata: { pendingPersonalDeviceMove: { deviceId: 'mbp', path: '/w', userId: 'user-1' } },
      projectId: 'project-1',
      projectWorkingDirectoryId: 'dir-a',
    };

    const { personalDevice } = await createInWorkspace('topic-1').listRunners();

    expect(personalDevice).toMatchObject({ deviceName: 'My MBP', pending: true, path: '/w' });
  });
});
