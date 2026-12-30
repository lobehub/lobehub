import {
  LEARNING_LOG_PATH,
  LEARNING_LOG_TEMPLATE,
} from '@lobechat/builtin-tool-skills/executionRuntime';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const sandboxService = {
    callTool: vi.fn(),
    capabilities: {
      backgroundCommands: true,
      exportFile: true,
      files: true,
      languages: ['python'],
      persistentSession: true,
      shell: true,
      skillScripts: true,
    },
    exportAndUploadFile: vi.fn(),
    kind: 'onlyboxes',
  };

  return {
    buildDeviceLhEnv: vi.fn(),
    signDeviceRunToken: vi.fn(async () => undefined),
    checkHash: vi.fn(),
    createSandboxService: vi.fn(function () {
      return sandboxService;
    }),
    executeToolCall: vi.fn(),
    fileService: {
      getFullFileUrl: vi.fn(),
    },
    findAll: vi.fn(),
    findById: vi.fn(),
    findByName: vi.fn(),
    isLhCommand: vi.fn(),
    getAgentConfigById: vi.fn(),
    getAgentSkills: vi.fn(),
    getUserSettings: vi.fn(),
    marketService: {},
    prepareSkillDirectory: vi.fn(),
    preprocessLhCommand: vi.fn(),
    readResource: vi.fn(),
    resolveContentWorkspaceId: vi.fn(),
    resolveRunWorkspaceId: vi.fn(),
    sandboxService,
  };
});

vi.mock('@lobechat/builtin-skills', () => ({
  builtinSkills: [],
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function () {
    return {
      getAgentConfigById: mocks.getAgentConfigById,
    };
  }),
}));

vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: vi.fn(function () {
    return {
      findAll: mocks.findAll,
      findById: mocks.findById,
      findByName: mocks.findByName,
    };
  }),
}));

vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return {
      checkHash: mocks.checkHash,
    };
  }),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn(function () {
    return {
      getUserSettings: mocks.getUserSettings,
    };
  }),
}));

vi.mock('@/helpers/skillFilters', () => ({
  filterBuiltinSkills: vi.fn(function (skills: unknown) {
    return skills;
  }),
}));

vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: vi.fn(function () {
    return {
      getAgentSkills: mocks.getAgentSkills,
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return mocks.fileService;
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn(function () {
    return mocks.marketService;
  }),
}));

vi.mock('@/server/services/sandbox', async () => {
  const actual = await vi.importActual('@/server/services/sandbox');

  return {
    ...(actual as Record<string, unknown>),
    createSandboxService: mocks.createSandboxService,
  };
});

vi.mock('@/server/services/skill/resource', () => ({
  SkillResourceService: vi.fn(function () {
    return {
      readResource: mocks.readResource,
    };
  }),
}));

vi.mock('@/server/services/toolExecution/preprocessLhCommand', () => ({
  buildDeviceLhEnv: mocks.buildDeviceLhEnv,
  isLhCommand: mocks.isLhCommand,
  preprocessLhCommand: mocks.preprocessLhCommand,
  signDeviceRunToken: mocks.signDeviceRunToken,
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    prepareSkillDirectory: mocks.prepareSkillDirectory,
  },
}));

vi.mock('@/server/services/deviceGateway/authorizedToolCall', () => ({
  executeAuthorizedDeviceToolCall: (_serverDB: unknown, ...args: unknown[]) =>
    mocks.executeToolCall(...args),
}));

vi.mock('../resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: mocks.resolveContentWorkspaceId,
  resolveRunWorkspaceId: mocks.resolveRunWorkspaceId,
  resolveTaskWorkspaceId: vi.fn(
    async (_db: unknown, _taskId: unknown, workspaceId: unknown) => workspaceId,
  ),
}));

const { registry, SkillRegistryService } = vi.hoisted(() => {
  const registry = {
    buildSkillPageUrl: vi.fn(async () => undefined),
    createAgentSkill: vi.fn(),
    getAgentSkill: vi.fn(),
    listAgentSkills: vi.fn(),
    updateAgentSkill: vi.fn(),
  };
  return {
    registry,
    SkillRegistryService: vi.fn().mockImplementation(function () {
      return registry;
    }),
  };
});

vi.mock('@/server/services/skillRegistry', () => ({ SkillRegistryService }));

const createRuntime = async (overrides: Record<string, unknown> = {}) => {
  const { skillsRuntime } = await import('../skills');
  return skillsRuntime.factory({
    agentId: 'agent-1',
    operationId: 'op-1',
    serverDB: {} as never,
    toolManifestMap: {},
    topicId: 'topic-1',
    userId: 'user-1',
    workspaceId: 'ws-1',
    ...overrides,
  } as never);
};

const skillRow = (overrides: Record<string, unknown> = {}) => ({
  content: '## Steps',
  description: 'Weekly report',
  id: 'skill-1',
  latestVersion: 1,
  name: 'weekly-report',
  resources: { 'scripts/collect.py': { fileHash: 'h', size: 8 } },
  ...overrides,
});

const visitor = { shareId: 'share-1', skillGrants: ['weekly-report'], visitorUserId: 'visitor-1' };

describe('skillsRuntime skill authoring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserSettings.mockResolvedValue({});
    // The skill gate chains on the agent config promise; the real model method is async.
    mocks.getAgentConfigById.mockResolvedValue(undefined);
    mocks.findAll.mockResolvedValue({ data: [], total: 0 });
    mocks.getAgentSkills.mockResolvedValue([]);
    // The library-skill gate reads the run agent's config as a promise.
    mocks.getAgentConfigById.mockResolvedValue(undefined);
  });

  it('creates through the registry for the run agent, with the agent origin', async () => {
    registry.createAgentSkill.mockResolvedValue(skillRow());
    const runtime = await createRuntime();

    const result = await runtime.createSkill({
      body: '## Steps',
      description: 'Weekly report',
      files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
      name: 'weekly-report',
      note: 'first version',
      summary: 'what changes for you',
    });

    expect(SkillRegistryService).toHaveBeenCalledWith({}, 'user-1', 'ws-1');
    expect(registry.createAgentSkill).toHaveBeenCalledWith({
      agentId: 'agent-1',
      body: '## Steps',
      description: 'Weekly report',
      // The authoring view seeds the self-update ledger beside the author's own files.
      files: [
        { content: 'print(1)', path: 'scripts/collect.py' },
        { content: LEARNING_LOG_TEMPLATE, path: LEARNING_LOG_PATH },
      ],
      name: 'weekly-report',
      note: 'first version',
      summary: 'what changes for you',
      origin: { agentId: 'agent-1', kind: 'agent', operationId: 'op-1' },
    });
    expect(result.success).toBe(true);
    expect(result.state).toEqual({
      agentId: 'agent-1',
      files: ['scripts/collect.py'],
      id: 'skill-1',
      name: 'weekly-report',
      version: 1,
    });
  });

  it('reads one skill with its files and versions', async () => {
    registry.getAgentSkill.mockResolvedValue({
      ...skillRow({ latestVersion: 2 }),
      files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
      versions: [{ createdAt: new Date('2026-12-01T00:00:00Z'), note: 'v2', version: 2 }],
    });
    const runtime = await createRuntime();

    const result = await runtime.getSkill({ name: 'weekly-report' });

    expect(registry.getAgentSkill).toHaveBeenCalledWith(
      'agent-1',
      { id: undefined, name: 'weekly-report' },
      { includeFiles: true, includeVersions: true, versionLimit: 20 },
    );
    expect(result.state).toEqual({
      files: ['scripts/collect.py'],
      id: 'skill-1',
      name: 'weekly-report',
      version: 2,
      versions: [{ createdAt: '2026-12-01T00:00:00.000Z', note: 'v2', version: 2 }],
    });
    expect(result.content).toContain('print(1)');
  });

  it('lists the agent skills', async () => {
    registry.listAgentSkills.mockResolvedValue([skillRow({ latestVersion: 3 })]);
    const runtime = await createRuntime();

    const result = await runtime.listSkills({});

    expect(registry.listAgentSkills).toHaveBeenCalledWith('agent-1');
    expect(result.state).toEqual({
      skills: [{ description: 'Weekly report', id: 'skill-1', name: 'weekly-report', version: 3 }],
    });
  });

  it('updates by target with base version and file edits', async () => {
    registry.updateAgentSkill.mockResolvedValue(skillRow({ latestVersion: 4, resources: {} }));
    const runtime = await createRuntime({ operationId: undefined });

    const result = await runtime.updateSkill({
      baseVersion: 3,
      files: { remove: ['scripts/collect.py'] },
      id: 'skill-1',
      note: 'drop collector',
      summary: 'what changes for you',
    });

    expect(registry.updateAgentSkill).toHaveBeenCalledWith({
      agentId: 'agent-1',
      baseVersion: 3,
      body: undefined,
      description: undefined,
      files: { remove: ['scripts/collect.py'] },
      note: 'drop collector',
      summary: 'what changes for you',
      origin: { agentId: 'agent-1', kind: 'agent' },
      target: { id: 'skill-1', name: undefined },
    });
    expect(result.state).toEqual({
      agentId: 'agent-1',
      files: [],
      id: 'skill-1',
      name: 'weekly-report',
      version: 4,
    });
  });

  it('passes registry error codes through to the tool result', async () => {
    registry.updateAgentSkill.mockRejectedValue(
      Object.assign(new Error('The skill changed since version 3'), { code: 'STALE' }),
    );
    const runtime = await createRuntime();

    const result = await runtime.updateSkill({
      baseVersion: 3,
      body: 'new',
      name: 'weekly-report',
      note: 'tighten the window',
      summary: 'what changes for you',
    });

    expect(result.success).toBe(false);
    expect(result.error).toEqual({ message: 'The skill changed since version 3', type: 'STALE' });
    expect(result.content).toContain('Call getSkill again');
  });

  it('surfaces FORBIDDEN when the caller has no edit access to the agent', async () => {
    const message = "You don't have edit access to this agent, so you can't change its skills.";
    registry.updateAgentSkill.mockRejectedValue(
      Object.assign(new Error(message), { code: 'FORBIDDEN' }),
    );
    const runtime = await createRuntime();

    const result = await runtime.updateSkill({
      body: 'new',
      name: 'weekly-report',
      note: 'tighten the window',
      summary: 'what changes for you',
    });

    expect(result.success).toBe(false);
    expect(result.error).toEqual({ message, type: 'FORBIDDEN' });
    expect(result.content).toContain("skills can't be changed; tell the user instead of retrying");
  });

  it('refuses a create without a note, without touching the registry', async () => {
    const runtime = await createRuntime();

    const result = await runtime.createSkill({
      body: '## Steps',
      description: 'Weekly report',
      name: 'weekly-report',
    } as never);

    expect(result.success).toBe(false);
    expect(result.error.type).toBe('INVALID');
    expect(result.content).toContain('note: ');
    expect(registry.createAgentSkill).not.toHaveBeenCalled();
  });

  it('refuses an update without a note, without touching the registry', async () => {
    const runtime = await createRuntime();

    const result = await runtime.updateSkill({ body: 'new', name: 'weekly-report' } as never);

    expect(result.success).toBe(false);
    expect(result.error.type).toBe('INVALID');
    expect(result.content).toContain('note: ');
    expect(registry.updateAgentSkill).not.toHaveBeenCalled();
  });

  it.each(['createSkill', 'updateSkill', 'getSkill', 'listSkills'] as const)(
    'refuses %s for an Agent Share visitor run without touching the registry',
    async (apiName) => {
      const runtime = await createRuntime({ agentShareVisitor: visitor });

      const result = await runtime[apiName]({
        body: 'x',
        description: 'x',
        name: 'weekly-report',
      } as never);

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ type: 'SKILL_AUTHORING_UNAVAILABLE' });
      expect(SkillRegistryService).not.toHaveBeenCalled();
      expect(registry.createAgentSkill).not.toHaveBeenCalled();
      expect(registry.updateAgentSkill).not.toHaveBeenCalled();
    },
  );

  it('refuses authoring when the run has no agent', async () => {
    const runtime = await createRuntime({ agentId: undefined });

    const result = await runtime.createSkill({ body: 'x', description: 'x', name: 'x' });

    expect(result.error).toMatchObject({ type: 'SKILL_AUTHORING_UNAVAILABLE' });
    expect(SkillRegistryService).not.toHaveBeenCalled();
  });
});
