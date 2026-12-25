import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  agentDocumentsCtor: vi.fn(),
  executeToolCall: vi.fn(),
  findAll: vi.fn(),
  findById: vi.fn(),
  findByName: vi.fn(),
  getAgentConfigById: vi.fn(),
  getAgentSkills: vi.fn(),
  getUserSettings: vi.fn(),
  listCatalog: vi.fn(),
  loadRuntimeSkills: vi.fn(),
  resolveContentWorkspaceId: vi.fn(),
  resolveRunWorkspaceId: vi.fn(),
}));

vi.mock('@/business/server/connectorSkills', () => ({
  loadBusinessConnectorSkills: async () => [
    {
      content: '# Example CLI body',
      description: 'Work with Example through its CLI connector',
      identifier: 'example-cli',
      name: 'example-cli',
      source: 'builtin',
    },
  ],
}));

vi.mock('@lobechat/builtin-skills', () => ({
  builtinSkills: [
    {
      content: '# Artifacts body',
      description: 'Render artifacts',
      identifier: 'artifacts',
      name: 'Artifacts',
      source: 'builtin',
    },
  ],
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
    return { checkHash: vi.fn() };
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
  AgentDocumentsService: vi.fn(function (...args: unknown[]) {
    mocks.agentDocumentsCtor(...args);
    return {
      getAgentSkills: mocks.getAgentSkills,
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFullFileUrl: vi.fn() };
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/server/services/sandbox', async () => {
  const actual = await vi.importActual('@/server/services/sandbox');
  return {
    ...(actual as Record<string, unknown>),
    createSandboxService: vi.fn(),
    resolveSandboxSessionConfig: vi.fn().mockResolvedValue({}),
  };
});

vi.mock('@/server/services/skill/resource', () => ({
  SkillResourceService: vi.fn(function () {
    return { readResource: vi.fn() };
  }),
}));

vi.mock('@/server/services/deviceGateway/authorizedToolCall', () => ({
  executeAuthorizedDeviceToolCall: (_serverDB: unknown, ...args: unknown[]) =>
    mocks.executeToolCall(...args),
}));

vi.mock('@/server/services/userSkill', async () => {
  const actual = await vi.importActual('@/server/services/userSkill');
  return {
    ...(actual as Record<string, unknown>),
    UserSkillService: vi.fn(function () {
      return {
        listCatalog: mocks.listCatalog,
        loadRuntimeSkills: mocks.loadRuntimeSkills,
      };
    }),
  };
});

vi.mock('../resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: mocks.resolveContentWorkspaceId,
  resolveRunWorkspaceId: mocks.resolveRunWorkspaceId,
}));

/**
 * Business connector skills (`@/business/server/connectorSkills`) activate like
 * builtin skills, but only when the operation's skill pool offered them.
 */
describe('skillsRuntime business connector skills', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findAll.mockResolvedValue({ data: [], total: 0 });
    mocks.findById.mockResolvedValue(undefined);
    mocks.findByName.mockResolvedValue(undefined);
    // The agent turned it on itself: that alone must not reach around the pool.
    mocks.getAgentConfigById.mockResolvedValue({
      plugins: [{ identifier: 'example-cli', mode: 'auto' }],
    });
    mocks.getAgentSkills.mockResolvedValue([]);
    mocks.getUserSettings.mockResolvedValue({});
    mocks.listCatalog.mockResolvedValue([]);
    mocks.loadRuntimeSkills.mockResolvedValue([]);
    mocks.resolveContentWorkspaceId.mockResolvedValue(undefined);
    mocks.resolveRunWorkspaceId.mockResolvedValue(undefined);
  });

  const activate = async (runSkillIds?: string[]) => {
    const { skillsRuntime } = await import('../skills');
    const runtime = await skillsRuntime.factory({
      agentId: 'agent-1',
      runSkillIds,
      serverDB: {} as never,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
    });
    return runtime.activateSkill({ name: 'example-cli' });
  };

  it('returns the content of a business skill the pool offered', async () => {
    const result = await activate(['example-cli']);

    expect(result.success).toBe(true);
    expect(result.content).toContain('# Example CLI body');
  }, 20_000);

  it('refuses a business skill the pool did not offer', async () => {
    expect((await activate(['artifacts'])).success).toBe(false);
    expect((await activate()).success).toBe(false);
  });
});
