import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
  findAll: vi.fn(),
  getAgentConfigById: vi.fn(),
  getAgentSkills: vi.fn(),
  getUserSettings: vi.fn(),
  listCatalog: vi.fn(),
  loadRuntimeSkills: vi.fn(),
  resolveContentWorkspaceId: vi.fn(),
  resolveRunWorkspaceId: vi.fn(),
}));

vi.mock('@lobechat/builtin-skills', () => ({
  builtinSkills: [],
}));

vi.mock('@lobechat/builtin-skills/agentScoped', () => ({
  agentScopedBuiltinSkills: {},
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
  filterBuiltinSkills: vi.fn((skills: unknown) => skills),
}));

vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: vi.fn(function () {
    return {
      getAgentSkills: mocks.getAgentSkills,
    };
  }),
}));

vi.mock('@/server/services/businessConnectorSkills', () => ({
  loadBusinessConnectorSkills: vi.fn().mockResolvedValue([]),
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

const skillDir = '/repo/.agents/skills/deploy';

const buildContext = () => ({
  activeDeviceId: 'device-1',
  agentId: 'agent-1',
  projectSkills: [
    {
      description: 'Project deploy',
      location: `${skillDir}/SKILL.md`,
      name: 'deploy',
      source: 'project' as const,
    },
  ],
  serverDB: {} as never,
  toolManifestMap: {},
  topicId: 'topic-1',
  userId: 'user-1',
});

describe('skillActivation — deviceFileAccess.listFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findAll.mockResolvedValue({ data: [], total: 0 });
    mocks.getAgentConfigById.mockResolvedValue({ plugins: [] });
    mocks.getAgentSkills.mockResolvedValue([]);
    mocks.getUserSettings.mockResolvedValue({});
    mocks.listCatalog.mockResolvedValue([]);
    mocks.loadRuntimeSkills.mockResolvedValue([]);
    mocks.resolveContentWorkspaceId.mockResolvedValue(undefined);
    mocks.resolveRunWorkspaceId.mockResolvedValue(undefined);
  });

  it('reads structured state.files from ComputerRuntime globFiles output alongside text content', async () => {
    mocks.executeToolCall.mockResolvedValueOnce({
      content: 'Found 2 files:\n  SKILL.md\n  references/guide.md',
      state: {
        files: ['SKILL.md', 'references/guide.md'],
        pattern: '**/*',
        totalCount: 2,
      },
      success: true,
    });

    const { resolveSkillActivationResources } = await import('../skillActivation');
    const resources = await resolveSkillActivationResources(buildContext());

    const files = await resources.deviceFileAccess!.listFiles(skillDir);

    expect(files).toEqual(['SKILL.md', 'references/guide.md']);
  }, 20_000);

  it('strips the skill directory prefix when state.files contains absolute paths', async () => {
    mocks.executeToolCall.mockResolvedValueOnce({
      content: `Found 1 file:\n  ${skillDir}/references/guide.md`,
      state: {
        files: [`${skillDir}/references/guide.md`],
        pattern: '**/*',
        totalCount: 1,
      },
      success: true,
    });

    const { resolveSkillActivationResources } = await import('../skillActivation');
    const resources = await resolveSkillActivationResources(buildContext());

    const files = await resources.deviceFileAccess!.listFiles(skillDir);

    expect(files).toEqual(['references/guide.md']);
  });

  it('returns an empty list when state.files is empty even if content is plain text', async () => {
    mocks.executeToolCall.mockResolvedValueOnce({
      content: 'No files found matching pattern.',
      state: {
        files: [],
        pattern: '**/*',
        totalCount: 0,
      },
      success: true,
    });

    const { resolveSkillActivationResources } = await import('../skillActivation');
    const resources = await resolveSkillActivationResources(buildContext());

    const files = await resources.deviceFileAccess!.listFiles(skillDir);

    expect(files).toEqual([]);
  });

  it('falls back to parsing JSON content when legacy clients omit state.files', async () => {
    mocks.executeToolCall.mockResolvedValueOnce({
      content: JSON.stringify({ files: ['SKILL.md', 'references/legacy.md'] }),
      success: true,
    });

    const { resolveSkillActivationResources } = await import('../skillActivation');
    const resources = await resolveSkillActivationResources(buildContext());

    const files = await resources.deviceFileAccess!.listFiles(skillDir);

    expect(files).toEqual(['SKILL.md', 'references/legacy.md']);
  });

  it('throws when neither state.files nor JSON content is provided', async () => {
    mocks.executeToolCall.mockResolvedValueOnce({
      content: 'Found 1 file:\n  references/guide.md',
      success: true,
    });

    const { resolveSkillActivationResources } = await import('../skillActivation');
    const resources = await resolveSkillActivationResources(buildContext());

    await expect(resources.deviceFileAccess!.listFiles(skillDir)).rejects.toThrow(
      `globFiles returned a non-JSON payload for ${skillDir}`,
    );
  });

  it('allows readReference on a project skill when globFiles returns ComputerRuntime text + state', async () => {
    mocks.executeToolCall
      .mockResolvedValueOnce({
        content: 'Found 2 files:\n  SKILL.md\n  references/deploy.md',
        state: {
          files: ['SKILL.md', 'references/deploy.md'],
          pattern: '**/*',
          totalCount: 2,
        },
        success: true,
      })
      .mockResolvedValueOnce({
        content: '# Deploy Reference\nRun deploy.sh',
        success: true,
      });

    const { createSkillActivationRuntime } = await import('../skillActivation');
    const runtime = await createSkillActivationRuntime(buildContext());

    const result = await runtime.readReference({ id: 'deploy', path: 'references/deploy.md' });

    expect(result.success).toBe(true);
    expect(result.content).toBe('# Deploy Reference\nRun deploy.sh');
  });
});
