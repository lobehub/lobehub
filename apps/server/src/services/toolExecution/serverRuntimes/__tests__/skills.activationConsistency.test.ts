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

describe('skillsRuntime prompt/runtime consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findAll.mockResolvedValue({ data: [], total: 0 });
    mocks.findById.mockResolvedValue(undefined);
    mocks.findByName.mockResolvedValue(undefined);
    mocks.getAgentConfigById.mockResolvedValue({
      plugins: [
        { identifier: 'artifacts', mode: 'auto' },
        { identifier: 'db-skill-id', mode: 'auto' },
      ],
    });
    mocks.getAgentSkills.mockResolvedValue([]);
    mocks.getUserSettings.mockResolvedValue({});
    mocks.listCatalog.mockResolvedValue([]);
    mocks.loadRuntimeSkills.mockResolvedValue([]);
    mocks.resolveContentWorkspaceId.mockResolvedValue('ws-recovered');
    mocks.resolveRunWorkspaceId.mockResolvedValue(undefined);
  });

  it('uses the recovered workspaceId when loading agent-document skills', async () => {
    mocks.getAgentSkills.mockResolvedValue([
      {
        content: '# Agent skill body',
        description: 'Agent doc skill',
        identifier: 'agent-skills:guide',
        name: 'agent-skills:guide',
      },
    ]);

    const { skillsRuntime } = await import('../skills');
    const runtime = await skillsRuntime.factory({
      agentId: 'agent-1',
      serverDB: {} as never,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
      // Deliberately omitted to mirror dispatch/resume paths
    });

    const result = await runtime.activateSkill({ name: 'agent-skills:guide' });

    expect(mocks.agentDocumentsCtor).toHaveBeenCalledWith(
      expect.anything(),
      'user-1',
      'ws-recovered',
    );
    expect(result.success).toBe(true);
    expect(result.content).toContain('# Agent skill body');
  }, 20_000);

  it('returns project, DB, builtin, agent-document, and user-library skills on activateSkill miss', async () => {
    mocks.findAll.mockResolvedValue({
      data: [{ description: 'DB helper', id: '1', identifier: 'db-skill-id', name: 'db-helper' }],
      total: 1,
    });
    mocks.getAgentSkills.mockResolvedValue([
      {
        content: '# Agent doc',
        description: 'Agent doc',
        identifier: 'agent-skills:doc',
        name: 'agent-skills:doc',
      },
    ]);
    mocks.listCatalog.mockResolvedValue([
      {
        description: 'Saved user plan',
        generated: false,
        identifier: 'user-skills:plan',
        name: 'user-skills:plan',
        title: 'Plan',
      },
    ]);

    const { skillsRuntime } = await import('../skills');
    const runtime = await skillsRuntime.factory({
      activeDeviceId: 'device-1',
      agentId: 'agent-1',
      projectSkills: [
        {
          description: 'Project deploy',
          location: '/repo/.agents/skills/deploy/SKILL.md',
          name: 'deploy',
          source: 'project',
        },
      ],
      serverDB: {} as never,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
    });

    const result = await runtime.activateSkill({ name: 'typo-skill' });

    expect(result.success).toBe(false);
    const candidates = JSON.parse(result.content.slice(result.content.indexOf('['))) as Array<{
      description?: string;
      name: string;
    }>;
    expect(candidates).toEqual([
      { description: 'Project deploy', name: 'deploy' },
      { description: 'DB helper', name: 'db-helper' },
      { description: 'Render artifacts', name: 'Artifacts' },
      { description: 'Agent doc', name: 'agent-skills:doc' },
      { description: 'Saved user plan', name: 'user-skills:plan' },
    ]);
  }, 20_000);

  describe('a registry skill the agent owns', () => {
    const ownedRow = {
      content: '# Registry body',
      description: 'Registry skill',
      id: 'skl-guide',
      identifier: 'agent-skills:guide',
      name: 'guide',
      ownerAgentId: 'agent-1',
    };
    const context = {
      agentId: 'agent-1',
      serverDB: {} as never,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
    };

    beforeEach(() => {
      // No plugin entry for the owned skill: it must not need opt-in.
      mocks.getAgentConfigById.mockResolvedValue({ plugins: [] });
      mocks.findAll.mockResolvedValue({ data: [ownedRow], total: 1 });
      mocks.findByName.mockImplementation(async (name: string) =>
        name === 'guide' ? ownedRow : undefined,
      );
      mocks.getAgentSkills.mockResolvedValue([
        {
          content: '# Document body',
          description: 'Agent doc skill',
          identifier: 'agent-skills:guide',
          name: 'agent-skills:guide',
        },
      ]);
    });

    it('shadows the agent document of the same identifier', async () => {
      const { skillsRuntime } = await import('../skills');
      const runtime = await skillsRuntime.factory(context);

      const registry = await runtime.activateSkill({ name: 'guide' });
      expect(registry.success).toBe(true);
      expect(registry.content).toContain('# Registry body');
      expect(registry.state).toMatchObject({ source: 'agent' });

      expect((await runtime.activateSkill({ name: 'agent-skills:guide' })).success).toBe(false);
    }, 20_000);

    it("reads the registry with the run's agent", async () => {
      const { AgentSkillModel } = await import('@/database/models/agentSkill');
      const { skillsRuntime } = await import('../skills');
      await skillsRuntime.factory(context);

      expect(AgentSkillModel).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        'ws-recovered',
        'agent-1',
      );
    }, 20_000);

    it('refuses an owned skill the agent explicitly disabled', async () => {
      mocks.getAgentConfigById.mockResolvedValue({
        plugins: [{ identifier: 'agent-skills:guide', mode: 'disabled' }],
      });
      const { skillsRuntime } = await import('../skills');
      const runtime = await skillsRuntime.factory(context);

      expect((await runtime.activateSkill({ name: 'guide' })).success).toBe(false);
    }, 20_000);

    it('refuses an owned skill a share visitor was not granted', async () => {
      const { skillsRuntime } = await import('../skills');
      const runtime = await skillsRuntime.factory({
        ...context,
        agentShareVisitor: { skillGrants: [] },
      } as never);

      expect((await runtime.activateSkill({ name: 'guide' })).success).toBe(false);
    }, 20_000);

    it('activates through lobe-activator without opt-in', async () => {
      const { createSkillActivationRuntime } = await import('../skillActivation');
      const runtime = await createSkillActivationRuntime(context);

      const result = await runtime.activateSkill({ name: 'guide' });
      expect(result.success).toBe(true);
      expect(result.content).toContain('# Registry body');
    }, 20_000);

    it('still refuses a library skill the agent never turned on', async () => {
      const libraryRow = { ...ownedRow, identifier: 'lib-guide', ownerAgentId: null };
      mocks.findByName.mockResolvedValue(libraryRow);
      mocks.getAgentSkills.mockResolvedValue([]);
      const { createSkillActivationRuntime } = await import('../skillActivation');
      const runtime = await createSkillActivationRuntime(context);

      expect((await runtime.activateSkill({ name: 'guide' })).success).toBe(false);
    }, 20_000);
  });

  // #18708: the library keys this Market skill by its download URL while the
  // agent's entry names its slug.
  describe('a Market skill keyed by its download URL', () => {
    const slug = 'openclaw-skills-homebrew';
    const urlId = `url.market.lobehub.com.api.v1.skills.${slug}.download`;
    const row = {
      content: '# Homebrew body',
      description: 'Homebrew',
      id: 'skl-brew',
      identifier: urlId,
      name: 'homebrew',
      ownerAgentId: null,
    };
    const context = {
      agentId: 'agent-1',
      serverDB: {} as never,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
    };

    beforeEach(() => {
      mocks.findAll.mockResolvedValue({ data: [row], total: 1 });
      mocks.findByName.mockImplementation(async (name: string) =>
        name === 'homebrew' ? row : undefined,
      );
      mocks.getAgentSkills.mockResolvedValue([]);
    });

    it('activates it for an agent that turned it on as its slug', async () => {
      mocks.getAgentConfigById.mockResolvedValue({ plugins: [slug] });
      const { skillsRuntime } = await import('../skills');
      const runtime = await skillsRuntime.factory(context);

      const result = await runtime.activateSkill({ name: 'homebrew' });
      expect(result.success).toBe(true);
      expect(result.content).toContain('# Homebrew body');
    }, 20_000);

    // A share visitor skips the library opt-in, so the agent's disable is the
    // only thing holding a granted skill back.
    it('refuses it to a share visitor when the agent disabled it as its slug', async () => {
      mocks.getAgentConfigById.mockResolvedValue({
        plugins: [{ identifier: slug, mode: 'disabled' }],
      });
      const visitor = { ...context, agentShareVisitor: { skillGrants: [urlId] } } as never;
      const { skillsRuntime } = await import('../skills');
      const { createSkillActivationRuntime } = await import('../skillActivation');

      const skills = await skillsRuntime.factory(visitor);
      expect((await skills.activateSkill({ name: 'homebrew' })).success).toBe(false);
      const activator = await createSkillActivationRuntime(visitor);
      expect((await activator.activateSkill({ name: 'homebrew' })).success).toBe(false);
    }, 20_000);
  });
});
