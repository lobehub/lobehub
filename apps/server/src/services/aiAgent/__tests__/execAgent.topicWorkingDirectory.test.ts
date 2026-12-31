import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { readFileForExport } from '@lobechat/device-control/file-preview';
import { initWorkspace } from '@lobechat/device-control/workspace';
import type * as ModelBankModule from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RedisLib from '@/server/modules/Redis';

import { AiAgentService } from '../index';

const staleWorkspaceEntry = (workspaceScannedAt: number) => ({
  path: '/repo/default',
  workspace: { instructions: [], skills: [] },
  workspaceScannedAt,
});

const topicRunInput = () => ({
  agentId: 'agent-1',
  appContext: { topicId: 'topic-1' },
  prompt: 'Hello',
});

/**
 * A device-bound run resolves its working directory server-side (for
 * `{{workingDirectory}}`, the tool cwd, and the workspace scan) — but the topic
 * it creates has to be PINNED to that directory too, otherwise By-Project files
 * the conversation under "No directory" and every later turn silently re-resolves
 * the agent-level default.
 *
 * This used to happen only inside the heterogeneous device-dispatch branch, so a
 * native agent bound to the very same device left its topics unbound.
 */
const {
  mockCreateOperation,
  mockCreateServerAgentToolsEngine,
  mockFindByDeviceId,
  mockGenerateToolsDetailed,
  mockGetAgentConfig,
  mockGetEnabledPluginManifests,
  mockInitWorkspace,
  mockMessageCreate,
  mockPluginQuery,
  mockQueryDeviceList,
  mockTopicFindById,
  mockUpdateDevice,
  mockUpdateTopicMetadata,
} = vi.hoisted(() => ({
  mockCreateOperation: vi.fn(),
  mockCreateServerAgentToolsEngine: vi.fn(),
  mockFindByDeviceId: vi.fn(),
  mockGenerateToolsDetailed: vi.fn(),
  mockGetAgentConfig: vi.fn(),
  mockGetEnabledPluginManifests: vi.fn(),
  mockInitWorkspace: vi.fn(),
  mockMessageCreate: vi.fn(),
  mockPluginQuery: vi.fn(),
  mockQueryDeviceList: vi.fn(),
  mockTopicFindById: vi.fn(),
  mockUpdateDevice: vi.fn(),
  mockUpdateTopicMetadata: vi.fn(),
}));

vi.mock('@/libs/trusted-client', () => ({
  generateTrustedClientToken: vi.fn().mockReturnValue(undefined),
  getTrustedClientTokenForSession: vi.fn().mockResolvedValue(undefined),
  isTrustedClientEnabled: vi.fn().mockReturnValue(false),
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return {
      create: mockMessageCreate,
      getLatestNonToolMessageId: vi.fn().mockResolvedValue(undefined),
      getLatestSpineMessageId: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({}),
    };
  }),
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: vi.fn(),
      queryAgents: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      findByDeviceId: mockFindByDeviceId,
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(undefined),
      queryPersonal: vi.fn().mockResolvedValue([]),
      queryWorkspaceDevices: vi.fn().mockResolvedValue([]),
      queryWorkspaceHiddenDeviceIds: vi.fn().mockResolvedValue([]),
      update: mockUpdateDevice,
    };
  }),
}));

vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: mockGetAgentConfig,
    };
  }),
}));

vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: vi.fn().mockImplementation(function () {
    return {
      findAll: vi.fn().mockResolvedValue({ data: [], total: 0 }),
      findByIds: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: vi.fn().mockImplementation(function () {
    return {
      getAgentSkills: vi.fn().mockResolvedValue([]),
      hasDocuments: vi.fn().mockResolvedValue(false),
    };
  }),
}));

vi.mock('@/server/services/userSkill', () => ({
  UserSkillService: vi.fn().mockImplementation(function () {
    return {
      listCatalog: vi.fn().mockResolvedValue([]),
      loadRuntimeSkills: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/plugin', () => ({
  PluginModel: vi.fn().mockImplementation(function () {
    return {
      query: mockPluginQuery,
      queryAllByConnectorIds: vi.fn().mockResolvedValue([]),
      queryByConnector: vi.fn().mockResolvedValue([]),
      queryByConnectorIds: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return {
      resolveConversationMode: vi.fn(async (_topicId: string, fallback: string) => fallback),
      create: vi.fn().mockResolvedValue({ id: 'topic-1' }),
      findById: mockTopicFindById,
      releaseTaskCallbackReservation: vi.fn().mockResolvedValue(undefined),
      tryReserveTaskCallback: vi.fn().mockResolvedValue(true),
      updateMetadata: mockUpdateTopicMetadata,
    };
  }),
}));

vi.mock('@/database/models/thread', () => ({
  ThreadModel: vi.fn().mockImplementation(function () {
    return {
      create: vi.fn(),
      findById: vi.fn(),
      update: vi.fn(),
    };
  }),
}));

vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {
      createOperation: mockCreateOperation,
    };
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn().mockImplementation(function () {
    return {
      getLobehubSkillManifests: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/composio', () => ({
  ComposioService: vi.fn().mockImplementation(function () {
    return {
      getComposioManifests: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      uploadFromUrl: vi.fn(),
    };
  }),
}));

vi.mock('@/server/modules/Mecha', () => {
  mockGenerateToolsDetailed.mockReturnValue({ enabledToolIds: [], tools: [] });
  mockGetEnabledPluginManifests.mockReturnValue(new Map());
  mockCreateServerAgentToolsEngine.mockReturnValue({
    generateToolsDetailed: mockGenerateToolsDetailed,
    getEnabledPluginManifests: mockGetEnabledPluginManifests,
  });

  return {
    createServerAgentToolsEngine: mockCreateServerAgentToolsEngine,
    serverMessagesEngine: vi.fn().mockResolvedValue([{ content: 'test', role: 'user' }]),
  };
});

// The background rescan claims itself (SET NX) through the unified Redis lib
// before scanning. A fake provider keeps the claims in a Set so the test can
// prove that concurrent sends coalesce on one scan.
const { claimedKeys, mockTryInitializeRedisWithPrefix } = vi.hoisted(() => {
  const claimedKeys = new Set<string>();
  const redis = {
    get: vi.fn(async () => null),
    set: vi.fn(async (key: string, _value: unknown, options?: { nx?: boolean }) => {
      if (!options?.nx) return 'OK';
      if (claimedKeys.has(key)) return null;
      claimedKeys.add(key);
      return 'OK';
    }),
  };
  return { claimedKeys, mockTryInitializeRedisWithPrefix: vi.fn(async () => redis) };
});
vi.mock('@/server/modules/Redis', async (importOriginal) => ({
  ...(await importOriginal<typeof RedisLib>()),
  // The enabled config below would otherwise make every other Redis user (runtime config,
  // latency cache, ...) open a real connection to `redis://test`, whose retry errors keep
  // logging after the file finishes and fail the run with an EnvironmentTeardownError.
  initializeRedis: vi.fn(async () => null),
  tryInitializeRedisWithPrefix: mockTryInitializeRedisWithPrefix,
}));
// Without REDIS_URL the service never reaches the fake provider and claims fall
// back to a process-local map that outlives `claimedKeys.clear()`, so one
// test's claim would silently block every later stale-scan refresh.
vi.mock('@/envs/redis', () => ({
  getRedisConfig: () => ({ enabled: true, prefix: 'test', url: 'redis://test' }),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    initWorkspace: mockInitWorkspace,
    get isConfigured() {
      return true;
    },
    queryDeviceList: mockQueryDeviceList,
    queryDeviceSystemInfo: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('model-bank', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelBankModule>();
  return {
    ...actual,
    LOBE_DEFAULT_MODEL_LIST: [
      {
        abilities: { functionCall: true, video: false, vision: true },
        id: 'gpt-4',
        providerId: 'openai',
      },
    ],
  };
});

const DEVICE_ID = 'dev-1';
const SOURCE_PATH = '/repo/lobehub';
const WORKTREE_PATH = '/repo/lobehub/.worktrees/feat';

const createAgentConfig = (agencyConfig: Record<string, any>) => ({
  agencyConfig,
  chatConfig: {},
  id: 'agent-1',
  model: 'gpt-4',
  plugins: [],
  provider: 'openai',
  systemRole: '',
});

describe('AiAgentService.execAgent - topic working directory binding', () => {
  let service: AiAgentService;
  const mockDb = {} as any;
  const userId = 'test-user-id';

  beforeEach(() => {
    vi.clearAllMocks();
    mockMessageCreate.mockResolvedValue({ id: 'msg-1' });
    mockCreateOperation.mockResolvedValue({
      autoStarted: true,
      messageId: 'queue-msg-1',
      operationId: 'op-123',
      success: true,
    });
    mockPluginQuery.mockResolvedValue([]);
    mockGenerateToolsDetailed.mockReturnValue({ enabledToolIds: [], tools: [] });
    mockGetEnabledPluginManifests.mockReturnValue(new Map());
    mockQueryDeviceList.mockResolvedValue([
      { deviceId: DEVICE_ID, hostname: 'My Mac', online: true, platform: 'darwin' },
    ]);
    mockFindByDeviceId.mockResolvedValue({ deviceId: DEVICE_ID, workingDirs: [] });
    mockTopicFindById.mockResolvedValue(null);
    mockInitWorkspace.mockResolvedValue({ instructions: [], skills: [] });
    mockUpdateDevice.mockResolvedValue(undefined);
    mockUpdateTopicMetadata.mockResolvedValue(undefined);

    claimedKeys.clear();
    service = new AiAgentService(mockDb, userId);
  });

  it('binds a new topic to the agent per-device working directory', async () => {
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({
        boundDeviceId: DEVICE_ID,
        executionTarget: 'device',
        workingDirByDevice: {
          [DEVICE_ID]: {
            git: { activeWorktree: WORKTREE_PATH },
            path: SOURCE_PATH,
            repoType: 'github',
          },
        },
      }),
    );

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });

    // `workingDirectory` is the EFFECTIVE path the run executes in; the config
    // keeps the SOURCE repo, which is what By-Project groups on. The device is
    // stamped with it so another device does not inherit this path.
    expect(mockUpdateTopicMetadata).toHaveBeenCalledWith('topic-1', {
      boundDeviceId: DEVICE_ID,
      workingDirectory: WORKTREE_PATH,
      workingDirectoryConfig: {
        git: { activeWorktree: WORKTREE_PATH },
        path: SOURCE_PATH,
        repoType: 'github',
      },
    });
  });

  it('falls back to the bound device default cwd', async () => {
    mockFindByDeviceId.mockResolvedValue({
      defaultCwd: '/repo/default',
      deviceId: DEVICE_ID,
      workingDirs: [],
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });

    expect(mockUpdateTopicMetadata).toHaveBeenCalledWith('topic-1', {
      boundDeviceId: DEVICE_ID,
      workingDirectory: '/repo/default',
      workingDirectoryConfig: { path: '/repo/default' },
    });
  });

  it('can export from a cached external worktree on the first turn after desktop reconnects', async () => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'resumed-worktree-')));
    const repo = path.join(dir, 'repo');
    const checkout = path.join(dir, 'worktree');
    const config = { git: { activeWorktree: checkout }, path: repo };
    const now = Date.now();
    const home = vi.spyOn(os, 'homedir').mockReturnValue(dir);
    try {
      await Promise.all([mkdir(repo), mkdir(checkout)]);
      const file = path.join(checkout, 'result.csv');
      await writeFile(file, 'a,b');
      // A restarted desktop restores the picker root, not the previously indexed checkout.
      const approved = new Set([repo]);
      mockInitWorkspace.mockImplementation(({ channel, scope }) =>
        initWorkspace(
          { scope },
          channel === 'desktop'
            ? {
                approveProjectRoot: async (root) => {
                  approved.add(await realpath(root));
                },
              }
            : {},
        ),
      );
      mockQueryDeviceList.mockResolvedValue([
        {
          channels: [
            { channel: 'cli', connectedAt: new Date(now).toISOString() },
            { channel: 'desktop', connectedAt: new Date(now - 1000).toISOString() },
          ],
          deviceId: DEVICE_ID,
          online: true,
          platform: 'darwin',
        },
      ]);
      mockGetAgentConfig.mockResolvedValue(
        createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
      );
      mockTopicFindById.mockResolvedValue({
        id: 'topic-1',
        metadata: {
          boundDeviceId: DEVICE_ID,
          workingDirectory: checkout,
          workingDirectoryConfig: config,
        },
      });
      const row = {
        deviceId: DEVICE_ID,
        workingDirs: [
          {
            ...config,
            workspace: { instructions: [], skills: [] },
            workspaceScannedAt: now - 2000,
          },
        ],
      };
      mockFindByDeviceId.mockResolvedValue(row);
      mockUpdateDevice.mockImplementation((_id, update) => Object.assign(row, update));

      await service.execAgent(topicRunInput());
      await expect(
        readFileForExport(
          { approvedRoot: checkout, workingDirectory: checkout, path: file },
          (root) => approved.has(root),
        ),
      ).resolves.toMatchObject({ base64: 'YSxi' });
      await expect(
        readFileForExport({ approvedRoot: dir, workingDirectory: dir, path: file }, (root) =>
          approved.has(root),
        ),
      ).rejects.toThrow('outside the approved workspace');
      await service.execAgent(topicRunInput());
      expect(mockInitWorkspace).toHaveBeenCalledTimes(1);
    } finally {
      home.mockRestore();
      await rm(dir, { force: true, recursive: true });
    }
  });

  it('serves a stale workspace scan and refreshes it after the response', async () => {
    // Two hours old: past the TTL, but still a usable description of the
    // project. The send must not wait on the device's directory walk.
    mockFindByDeviceId.mockResolvedValue({
      defaultCwd: '/repo/default',
      deviceId: DEVICE_ID,
      workingDirs: [staleWorkspaceEntry(Date.now() - 2 * 60 * 60 * 1000)],
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );
    // A scan that never completes: if the send awaited it, this test would hang.
    mockInitWorkspace.mockReturnValue(new Promise(() => {}));

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });

    expect(mockInitWorkspace).toHaveBeenCalledTimes(1);
    expect(mockUpdateTopicMetadata).toHaveBeenCalledWith('topic-1', {
      boundDeviceId: DEVICE_ID,
      workingDirectory: '/repo/default',
      workingDirectoryConfig: { path: '/repo/default' },
    });
  });

  describe('a skill picked for this turn', () => {
    const skill = (name: string) => ({
      description: `Use ${name}`,
      name,
      path: `/repo/default/.agents/skills/${name}/SKILL.md`,
    });
    const send = () =>
      service.execAgent({
        agentId: 'agent-1',
        prompt: 'Hello',
        selectedSkillIds: ['projectSkill:just-installed'],
      });
    const passedOperation = () => JSON.stringify(mockCreateOperation.mock.calls[0][0]);

    const withFreshScan = (names: string[]) => {
      mockFindByDeviceId.mockResolvedValue({
        defaultCwd: '/repo/default',
        deviceId: DEVICE_ID,
        workingDirs: [
          {
            ...staleWorkspaceEntry(Date.now()),
            workspace: { instructions: [], skills: names.map(skill) },
          },
        ],
      });
      mockGetAgentConfig.mockResolvedValue(
        createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
      );
    };

    it('scans again when the fresh cache does not know it yet', async () => {
      // Regression: the composer lists skills live, but the run read a scan up
      // to an hour old, so a skill installed since could be picked and not used.
      withFreshScan(['old']);
      mockInitWorkspace.mockResolvedValue({
        instructions: [],
        skills: [skill('old'), skill('just-installed')],
      });

      await send();

      expect(mockInitWorkspace).toHaveBeenCalledTimes(1);
      expect(passedOperation()).toContain('/just-installed/SKILL.md');
    });

    it('keeps the cached skills when that scan fails', async () => {
      withFreshScan(['old']);
      mockInitWorkspace.mockRejectedValue(new Error('device offline'));

      await send();

      expect(passedOperation()).toContain('/old/SKILL.md');
    });

    it('uses the cache when it already knows the skill', async () => {
      withFreshScan(['just-installed']);

      await send();

      expect(mockInitWorkspace).not.toHaveBeenCalled();
    });
  });

  it('lets only one of several concurrent sends refresh the same stale scan', async () => {
    mockFindByDeviceId.mockResolvedValue({
      defaultCwd: '/repo/default',
      deviceId: DEVICE_ID,
      workingDirs: [staleWorkspaceEntry(Date.now() - 2 * 60 * 60 * 1000)],
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );
    mockInitWorkspace.mockReturnValue(new Promise(() => {}));

    await Promise.all([
      service.execAgent({ agentId: 'agent-1', prompt: 'Hello' }),
      service.execAgent({ agentId: 'agent-1', prompt: 'Hello again' }),
      service.execAgent({ agentId: 'agent-1', prompt: 'And again' }),
    ]);
    // The refresh is scheduled off the send path; let it reach the claim.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockInitWorkspace).toHaveBeenCalledTimes(1);
  });

  it('merges a directory the user added mid-scan instead of overwriting it', async () => {
    const staleEntry = staleWorkspaceEntry(Date.now() - 2 * 60 * 60 * 1000);

    // The scan takes up to 30s; land a concurrent directory edit while it is
    // in flight so the write-back has a newer list to merge into.
    let scanStarted = false;
    mockInitWorkspace.mockImplementation(async () => {
      scanStarted = true;
      return { instructions: [], skills: [] };
    });
    mockFindByDeviceId.mockImplementation(async () => ({
      defaultCwd: '/repo/default',
      deviceId: DEVICE_ID,
      workingDirs: scanStarted
        ? [staleEntry, { path: '/repo/new', workspaceScannedAt: 1 }]
        : [staleEntry],
    }));
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });
    await new Promise((resolve) => setTimeout(resolve, 10));

    // The refreshed entry is persisted AND the concurrent add survives the
    // write-back — rebuilding from the pre-scan snapshot would drop it.
    expect(mockUpdateDevice).toHaveBeenCalledWith(
      DEVICE_ID,
      expect.objectContaining({
        workingDirs: expect.arrayContaining([
          expect.objectContaining({ path: '/repo/default' }),
          expect.objectContaining({ path: '/repo/new' }),
        ]),
      }),
    );
  });

  it('does not resurrect a directory the user removed mid-scan', async () => {
    const staleEntry = staleWorkspaceEntry(Date.now() - 2 * 60 * 60 * 1000);

    let scanStarted = false;
    mockInitWorkspace.mockImplementation(async () => {
      scanStarted = true;
      return { instructions: [], skills: [] };
    });
    mockFindByDeviceId.mockImplementation(async () => ({
      defaultCwd: '/repo/default',
      deviceId: DEVICE_ID,
      workingDirs: scanStarted ? [{ path: '/repo/other', workspaceScannedAt: 1 }] : [staleEntry],
    }));
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mockInitWorkspace).toHaveBeenCalledTimes(1);
    // `workingDirs` is the file-operation allowlist: the removal must stick.
    expect(mockUpdateDevice).not.toHaveBeenCalledWith(
      DEVICE_ID,
      expect.objectContaining({ workingDirs: expect.anything() }),
    );
  });

  it('still refreshes when the Redis claim command fails', async () => {
    mockFindByDeviceId.mockResolvedValue({
      defaultCwd: '/repo/default',
      deviceId: DEVICE_ID,
      workingDirs: [staleWorkspaceEntry(Date.now() - 2 * 60 * 60 * 1000)],
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );
    mockInitWorkspace.mockResolvedValue({ instructions: [], skills: [] });
    // A memoized client whose commands fail: coordination is best-effort, so
    // the refresh must still happen instead of being silently skipped.
    mockTryInitializeRedisWithPrefix.mockResolvedValueOnce({
      get: vi.fn(async () => null),
      set: vi.fn(async () => {
        throw new Error('redis down');
      }),
    } as any);

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mockInitWorkspace).toHaveBeenCalledTimes(1);
    expect(mockUpdateDevice).toHaveBeenCalled();
  });

  it('keeps the topic directory for the prompt and tools when the device scan fails', async () => {
    // The topic is pinned to a worktree on this device. The scan of it throws
    // (gateway error, timeout); the directory itself came from the topic row,
    // so the run must still start there instead of in the home folder.
    mockTopicFindById.mockResolvedValue({
      id: 'topic-1',
      metadata: {
        boundDeviceId: DEVICE_ID,
        workingDirectory: WORKTREE_PATH,
        workingDirectoryConfig: { git: { activeWorktree: WORKTREE_PATH }, path: SOURCE_PATH },
      },
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );
    mockInitWorkspace.mockRejectedValue(new Error('gateway timeout'));

    await service.execAgent(topicRunInput());

    const operation = mockCreateOperation.mock.calls[0][0];
    expect(operation.deviceSystemInfo?.workingDirectory).toBe(WORKTREE_PATH);
  });

  it('never rewrites a topic that is already pinned to a directory', async () => {
    // The historical pin is the contract: an old conversation must not follow
    // the agent's current default when that default changes later.
    mockTopicFindById.mockResolvedValue({
      id: 'topic-1',
      metadata: {
        workingDirectory: '/repo/other',
        workingDirectoryConfig: { path: '/repo/other' },
      },
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({
        boundDeviceId: DEVICE_ID,
        executionTarget: 'device',
        workingDirByDevice: { [DEVICE_ID]: { path: SOURCE_PATH } },
      }),
    );

    await service.execAgent(topicRunInput());

    expect(mockUpdateTopicMetadata).not.toHaveBeenCalledWith(
      'topic-1',
      expect.objectContaining({ workingDirectory: expect.anything() }),
    );
  });

  it("does not give a topic bound to another device this device's directory", async () => {
    mockTopicFindById.mockResolvedValue({
      id: 'topic-1',
      metadata: { boundDeviceId: 'other-device' },
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({
        boundDeviceId: DEVICE_ID,
        executionTarget: 'device',
        workingDirByDevice: { [DEVICE_ID]: { path: SOURCE_PATH } },
      }),
    );

    // An explicit request device outranks the topic's own machine.
    await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-1' },
      deviceId: DEVICE_ID,
      prompt: 'Hello',
    });

    expect(mockUpdateTopicMetadata).not.toHaveBeenCalledWith(
      'topic-1',
      expect.objectContaining({ workingDirectory: expect.anything() }),
    );
  });

  it('runs a reused topic on the device it is bound to, not the agent default', async () => {
    // The topic ran on dev-2; the agent was switched to dev-1 afterwards. The
    // next turn must stay on dev-2, where the topic's work lives.
    mockQueryDeviceList.mockResolvedValue([
      { deviceId: DEVICE_ID, hostname: 'My Mac', online: true, platform: 'darwin' },
      { deviceId: 'dev-2', hostname: 'Other Mac', online: true, platform: 'darwin' },
    ]);
    mockTopicFindById.mockResolvedValue({ id: 'topic-1', metadata: { boundDeviceId: 'dev-2' } });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({
        boundDeviceId: DEVICE_ID,
        executionTarget: 'device',
        workingDirByDevice: { [DEVICE_ID]: { path: SOURCE_PATH }, 'dev-2': { path: '/repo/two' } },
      }),
    );

    await service.execAgent(topicRunInput());

    expect(mockUpdateTopicMetadata).toHaveBeenCalledWith('topic-1', {
      workingDirectory: '/repo/two',
      workingDirectoryConfig: { path: '/repo/two' },
    });
  });

  it('stamps the run device on a topic that has a directory but no device yet', async () => {
    mockTopicFindById.mockResolvedValue({
      id: 'topic-1',
      metadata: {
        workingDirectory: SOURCE_PATH,
        workingDirectoryConfig: { path: SOURCE_PATH },
      },
    });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );

    await service.execAgent(topicRunInput());

    expect(mockUpdateTopicMetadata).toHaveBeenCalledWith('topic-1', { boundDeviceId: DEVICE_ID });
  });

  it('pins the topic to the run device even when no directory resolves there', async () => {
    mockTopicFindById.mockResolvedValue({ id: 'topic-1', metadata: {} });
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );

    await service.execAgent(topicRunInput());

    expect(mockUpdateTopicMetadata).toHaveBeenCalledWith('topic-1', { boundDeviceId: DEVICE_ID });
  });

  it('lists device skills in a directory-less run without binding a directory or loading project rules', async () => {
    mockGetAgentConfig.mockResolvedValue({
      ...createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
      // Like project skills, device skills remain discoverable in manual mode.
      chatConfig: { skillActivateMode: 'manual' },
    });
    mockInitWorkspace.mockResolvedValue({
      instructions: [],
      skills: [
        {
          description: 'Device writing guidance',
          name: 'writing',
          path: '/home/user/.agents/skills/writing/SKILL.md',
          scope: 'device',
        },
      ],
    });

    await service.execAgent(topicRunInput());

    const operation = mockCreateOperation.mock.calls[0][0];
    expect(operation.operationSkillSet?.skills).toEqual([
      {
        description: 'Device writing guidance',
        identifier: 'device:writing',
        location: '/home/user/.agents/skills/writing/SKILL.md',
        name: 'writing',
        source: 'device',
      },
    ]);
    expect(operation.deviceSystemInfo?.workingDirectory).toBeUndefined();
    expect(operation.projectInstructions).toBeUndefined();
    expect(mockUpdateDevice).not.toHaveBeenCalled();
    expect(mockUpdateTopicMetadata).not.toHaveBeenCalledWith(
      'topic-1',
      expect.objectContaining({ workingDirectory: expect.anything() }),
    );
  });

  it('excludes disable-model-invocation and description-less skills from automatic discovery unless explicitly selected', async () => {
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );
    mockInitWorkspace.mockResolvedValue({
      instructions: [],
      skills: [
        {
          description: 'Visible device skill',
          name: 'visible',
          path: '/home/user/.agents/skills/visible/SKILL.md',
          scope: 'device',
        },
        {
          description: 'Manual-only deploy skill',
          disableModelInvocation: true,
          name: 'deploy',
          path: '/home/user/.agents/skills/deploy/SKILL.md',
          scope: 'device',
        },
        {
          description: '   ',
          name: 'undescribed',
          path: '/project/.agents/skills/undescribed/SKILL.md',
          scope: 'project',
        },
      ],
    });

    await service.execAgent(topicRunInput());

    const defaultOperation = mockCreateOperation.mock.calls[0][0];
    expect(defaultOperation.operationSkillSet?.skills).toEqual([
      {
        description: 'Visible device skill',
        identifier: 'device:visible',
        location: '/home/user/.agents/skills/visible/SKILL.md',
        name: 'visible',
        source: 'device',
      },
    ]);

    mockCreateOperation.mockClear();
    await service.execAgent({
      ...topicRunInput(),
      selectedSkillIds: ['projectSkill:deploy', 'projectSkill:undescribed'],
    });

    const selectedOperation = mockCreateOperation.mock.calls[0][0];
    expect(
      selectedOperation.operationSkillSet?.skills.map((s: { name: string }) => s.name),
    ).toEqual(['visible', 'deploy', 'undescribed']);
    expect(selectedOperation.operationSkillSet?.enabledPluginIds).toEqual(
      expect.arrayContaining(['device:deploy', 'project:undescribed']),
    );
  });

  it('continues without device skills when a directory-less device scan is unavailable', async () => {
    mockGetAgentConfig.mockResolvedValue({
      ...createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
      chatConfig: { skillActivateMode: 'manual' },
    });
    mockInitWorkspace.mockResolvedValue(undefined);

    await service.execAgent(topicRunInput());

    expect(mockInitWorkspace).toHaveBeenCalledOnce();
    const operation = mockCreateOperation.mock.calls[0][0];
    expect(operation.operationSkillSet?.skills).toEqual([]);
    expect(operation.projectInstructions).toBeUndefined();
    expect(operation.deviceSystemInfo?.workingDirectory).toBeUndefined();
  });

  it('does not scan device skills for a cloud-only run', async () => {
    mockGetAgentConfig.mockResolvedValue(createAgentConfig({ executionTarget: 'cloud' }));

    await service.execAgent(topicRunInput());

    expect(mockInitWorkspace).not.toHaveBeenCalled();
  });

  it('leaves the topic unbound when neither the agent nor the device has a directory', async () => {
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig({ boundDeviceId: DEVICE_ID, executionTarget: 'device' }),
    );

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });

    expect(mockUpdateTopicMetadata).not.toHaveBeenCalledWith(
      'topic-1',
      expect.objectContaining({ workingDirectory: expect.anything() }),
    );
  });
});
