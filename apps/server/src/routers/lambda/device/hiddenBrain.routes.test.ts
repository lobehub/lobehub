// @vitest-environment node
import { HIDDEN_BRAIN_DEVICE_ROLE, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { router } from '@/libs/trpc/lambda';

import { workspaceDeviceWorkingDirProcedures } from '../deviceWorkspaceWorkingDirs';
import { gitRouter } from './git';
import { projectFilesRouter } from './projectFiles';
import { registryRouter } from './registry';
import { workspaceRouter } from './workspace';

const mocks = vi.hoisted(() => ({
  deletePersonalDevice: vi.fn(),
  deleteWorkspaceDevice: vi.fn(),
  findByDeviceId: vi.fn(),
  findPersonalByDeviceId: vi.fn(),
  findWorkspaceDeviceById: vi.fn(),
  getProjectFileIndex: vi.fn(),
  gitBranch: vi.fn(),
  hasFixedAgentBinding: vi.fn(),
  listProjectDirectory: vi.fn(),
  listProjectSkills: vi.fn(),
  mutateWorkspaceDeviceWorkingDirs: vi.fn(),
  queryDeviceSystemInfo: vi.fn(),
  runGitPullRequestAction: vi.fn(),
  searchProjectFiles: vi.fn(),
  setWorkspaceDeviceVisibility: vi.fn(),
  statPath: vi.fn(),
  update: vi.fn(),
  updateWorkspaceDevice: vi.fn(),
}));

vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRole: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    requireWorkspaceRoleWhenScoped: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: {} } }),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findByDeviceId = mocks.findByDeviceId;
    findPersonalByDeviceId = mocks.findPersonalByDeviceId;
    findWorkspaceDeviceById = mocks.findWorkspaceDeviceById;
    hasFixedAgentBinding = mocks.hasFixedAgentBinding;
    mutateWorkspaceDeviceWorkingDirs = mocks.mutateWorkspaceDeviceWorkingDirs;
    setWorkspaceDeviceVisibility = mocks.setWorkspaceDeviceVisibility;
    update = mocks.update;
    updateWorkspaceDevice = mocks.updateWorkspaceDevice;
  },
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/database/repositories/deviceDeletion', () => ({
  DeviceDeletionRepository: class {
    deletePersonalDevice = mocks.deletePersonalDevice;
    deleteWorkspaceDevice = mocks.deleteWorkspaceDevice;
  },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    getProjectFileIndex: mocks.getProjectFileIndex,
    gitBranch: mocks.gitBranch,
    listProjectDirectory: mocks.listProjectDirectory,
    listProjectSkills: mocks.listProjectSkills,
    queryDeviceSystemInfo: mocks.queryDeviceSystemInfo,
    runGitPullRequestAction: mocks.runGitPullRequestAction,
    searchProjectFiles: mocks.searchProjectFiles,
    statPath: mocks.statPath,
  },
  isPathWithinRoot: (root: string, target: string) =>
    target === root || target.startsWith(`${root.replace(/\/$/, '')}/`),
  isValidDirectoryName: () => true,
}));

const hiddenBrainRow = {
  deviceId: 'dev_brain_1',
  friendlyName: 'Hidden Brain',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  metadata: { role: HIDDEN_BRAIN_DEVICE_ROLE, source: 'coding-plan' },
  userId: 'user_1',
  visibility: 'public' as const,
  workingDirs: [{ path: '/workspace' }],
};

const regularPublicRow = {
  deviceId: 'dev_regular_1',
  friendlyName: 'Cloud Computer',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  metadata: { source: 'coding-plan' },
  userId: 'user_1',
  visibility: 'public' as const,
  workingDirs: [{ path: '/workspace' }],
};

const workingDirRouter = router({ ...workspaceDeviceWorkingDirProcedures });

describe('hidden coding-plan Brain router lockdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findPersonalByDeviceId.mockResolvedValue(hiddenBrainRow);
    mocks.findWorkspaceDeviceById.mockResolvedValue(hiddenBrainRow);
    mocks.findByDeviceId.mockResolvedValue(hiddenBrainRow);
    mocks.getProjectFileIndex.mockResolvedValue({ entries: [] });
    mocks.listProjectDirectory.mockResolvedValue({ entries: [] });
    mocks.searchProjectFiles.mockResolvedValue({ matches: [] });
    mocks.listProjectSkills.mockResolvedValue({ skills: [] });
    mocks.statPath.mockResolvedValue({ exists: true });
    mocks.gitBranch.mockResolvedValue({ branch: 'main' });
    mocks.queryDeviceSystemInfo.mockResolvedValue({ hostname: 'brain' });
    mocks.runGitPullRequestAction.mockResolvedValue({ ok: true });
  });

  it('blocks personal read-only file, git, system-info, and mutation routes on a hidden Brain', async () => {
    const ctx = { userId: 'user_1' } as never;
    const files = projectFilesRouter.createCaller(ctx);
    const git = gitRouter.createCaller(ctx);
    const reg = registryRouter.createCaller(ctx);

    await expect(
      files.getProjectFileIndex({ deviceId: 'dev_brain_1', scope: '/workspace' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      files.listProjectDirectory({
        deviceId: 'dev_brain_1',
        relativePath: '.',
        root: '/workspace',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      files.searchProjectFiles({ deviceId: 'dev_brain_1', query: 'secret', root: '/workspace' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      files.listProjectSkills({ deviceId: 'dev_brain_1', projectPath: '/workspace' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      files.statPath({ deviceId: 'dev_brain_1', path: '/etc/passwd' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      git.gitBranch({ deviceId: 'dev_brain_1', path: '/workspace' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      git.runGitPullRequestAction({
        action: { type: 'close' },
        deviceId: 'dev_brain_1',
        number: 1,
        path: '/workspace',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(reg.getDeviceSystemInfo({ deviceId: 'dev_brain_1' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      reg.updateDevice({ deviceId: 'dev_brain_1', workingDirs: [{ path: '/' }] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(reg.removeDevice({ deviceId: 'dev_brain_1' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    expect(mocks.getProjectFileIndex).not.toHaveBeenCalled();
    expect(mocks.gitBranch).not.toHaveBeenCalled();
    expect(mocks.queryDeviceSystemInfo).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.deletePersonalDevice).not.toHaveBeenCalled();
  });

  it('blocks workspace read-only and admin routes on a hidden Brain even for workspace owners', async () => {
    const ctx = { userId: 'user_1', workspaceId: 'ws_1', workspaceRole: 'owner' } as never;
    const files = projectFilesRouter.createCaller(ctx);
    const git = gitRouter.createCaller(ctx);
    const ws = workspaceRouter.createCaller(ctx);
    const wd = workingDirRouter.createCaller(ctx);

    await expect(
      files.getProjectFileIndex({ deviceId: 'dev_brain_1', scope: '/workspace' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      git.gitBranch({ deviceId: 'dev_brain_1', path: '/workspace' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      ws.setWorkspaceDeviceVisibility({ deviceId: 'dev_brain_1', visibility: 'private' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      ws.updateWorkspaceDevice({ deviceId: 'dev_brain_1', workingDirs: [{ path: '/' }] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(ws.removeWorkspaceDevice({ deviceId: 'dev_brain_1' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      wd.addWorkspaceDeviceWorkingDir({ deviceId: 'dev_brain_1', entry: { path: '/' } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(mocks.updateWorkspaceDevice).not.toHaveBeenCalled();
    expect(mocks.deleteWorkspaceDevice).not.toHaveBeenCalled();
    expect(mocks.mutateWorkspaceDeviceWorkingDirs).not.toHaveBeenCalled();
  });

  it('preserves workspace viewer read-only access on regular public devices while blocking PR mutations', async () => {
    mocks.findWorkspaceDeviceById.mockResolvedValue(regularPublicRow);
    const viewerCtx = { userId: 'user_2', workspaceId: 'ws_1', workspaceRole: 'viewer' } as never;
    const files = projectFilesRouter.createCaller(viewerCtx);
    const git = gitRouter.createCaller(viewerCtx);

    await expect(
      files.getProjectFileIndex({ deviceId: 'dev_regular_1', scope: '/workspace' }),
    ).resolves.toEqual({ entries: [] });
    await expect(git.gitBranch({ deviceId: 'dev_regular_1', path: '/workspace' })).resolves.toEqual(
      { branch: 'main' },
    );

    await expect(
      git.runGitPullRequestAction({
        action: { type: 'close' },
        deviceId: 'dev_regular_1',
        number: 1,
        path: '/workspace',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.runGitPullRequestAction).not.toHaveBeenCalled();
  });
});
