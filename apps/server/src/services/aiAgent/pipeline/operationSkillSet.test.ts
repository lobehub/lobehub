import { beforeEach, describe, expect, it, vi } from 'vitest';

const business = vi.hoisted(() => ({
  getPlatformAgentDefinition: vi.fn(),
  loadBusinessConnectorSkills: vi.fn(),
  resolveBusinessConnectorSkillIds: vi.fn(),
  skills: [
    {
      content: 'Use the example CLI.',
      description: 'Work with Example through its CLI connector.',
      identifier: 'example-cli',
      name: 'example-cli',
      source: 'builtin' as const,
    },
  ],
}));

vi.mock('@/business/server/connectorSkills', () => ({
  loadBusinessConnectorSkills: business.loadBusinessConnectorSkills,
  resolveBusinessConnectorSkillIds: business.resolveBusinessConnectorSkillIds,
}));
const registry = vi.hoisted(() => ({
  rows: [] as Array<Record<string, any>>,
}));

vi.mock('@/business/server/platformAgents', () => ({
  getPlatformAgentDefinition: business.getPlatformAgentDefinition,
  listPlatformAgents: vi.fn(),
}));
vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: vi.fn(function () {
    return {
      findAll: vi.fn(async () => ({ data: registry.rows })),
      findByIds: vi.fn(async (ids: string[]) => registry.rows.filter((r) => ids.includes(r.id))),
    };
  }),
}));
vi.mock('@/database/models/task', () => ({ TaskModel: vi.fn() }));
vi.mock('@/server/services/userSkill', () => ({
  readTaskSkillIds: vi.fn(() => []),
  UserSkillService: vi.fn(function () {
    return {
      listCatalog: vi.fn().mockResolvedValue([]),
      loadRuntimeSkills: vi.fn().mockResolvedValue([]),
    };
  }),
}));

const { AgentSkillModel } = await import('@/database/models/agentSkill');
const { TaskModel } = await import('@/database/models/task');
const { readTaskSkillIds } = await import('@/server/services/userSkill');
const {
  buildOperationSkillSet,
  collectSelectedSkillIds,
  loadConnectorSkills,
  resolveConnectorSkillIds,
} = await import('./operationSkillSet');

const SKILL = 'example-cli';

beforeEach(() => {
  vi.clearAllMocks();
  registry.rows = [];
  business.loadBusinessConnectorSkills.mockResolvedValue(business.skills);
  business.getPlatformAgentDefinition.mockResolvedValue(undefined);
});

describe('collectSelectedSkillIds', () => {
  it('keeps the skills earlier user turns selected and adds this turn’s', () => {
    const history = [
      { metadata: { selectedSkillIds: ['ux-audit'] }, role: 'user' },
      { metadata: null, role: 'assistant' },
      { metadata: { selectedSkillIds: ['agent-skills:review', 'ux-audit'] }, role: 'user' },
    ];

    expect(collectSelectedSkillIds(history, ['db-skill', 'ux-audit'])).toEqual([
      'ux-audit',
      'agent-skills:review',
      'db-skill',
    ]);
  });

  it('ignores selections on non-user rows and malformed metadata', () => {
    const history = [
      { metadata: { selectedSkillIds: ['from-assistant'] }, role: 'assistant' },
      { metadata: { selectedSkillIds: 'not-an-array' }, role: 'user' },
      { metadata: { selectedSkillIds: [42, 'kept'] }, role: 'user' },
      { role: 'user' },
    ];

    expect(collectSelectedSkillIds(history)).toEqual(['kept']);
  });
});

describe('resolveConnectorSkillIds', () => {
  const deps = { db: {} as any, userId: 'user-1' };
  const facts = {
    agentSkillIds: ['platform-skill'],
    cloudSandboxAvailable: true,
    isConnectorEnabled: () => true,
    isShareRun: false,
    skillActivateMode: 'auto' as const,
  };

  it('passes the run facts to the business decision and returns it', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [SKILL], withheld: [] });

    expect(await resolveConnectorSkillIds(deps, business.skills, facts)).toEqual({
      offered: [SKILL],
      withheld: [],
    });
    expect(business.resolveBusinessConnectorSkillIds).toHaveBeenCalledWith({
      ...facts,
      db: deps.db,
      userId: 'user-1',
    });
  });

  it('withholds every business connector skill when the decision fails', async () => {
    business.resolveBusinessConnectorSkillIds.mockRejectedValue(new Error('db down'));

    expect(await resolveConnectorSkillIds(deps, business.skills, facts)).toEqual({
      offered: [],
      withheld: [SKILL],
    });
  });

  it('decides nothing when no business skill was loaded', async () => {
    expect(await resolveConnectorSkillIds(deps, [], facts)).toEqual({ offered: [], withheld: [] });
    expect(business.resolveBusinessConnectorSkillIds).not.toHaveBeenCalled();
  });
});

describe('loadConnectorSkills', () => {
  it('leaves the run without business skills when the load fails', async () => {
    business.loadBusinessConnectorSkills.mockRejectedValue(new Error('down'));
    expect(await loadConnectorSkills()).toEqual([]);
  });
});

describe('buildOperationSkillSet — business connector skills', () => {
  const build = (overrides: Record<string, unknown> = {}) =>
    buildOperationSkillSet(
      {
        agentDocumentsService: { getAgentSkills: vi.fn().mockResolvedValue([]) } as any,
        agentModel: {} as any,
        db: {} as any,
        userId: 'user-1',
      },
      {
        activeDeviceId: undefined,
        agentConfig: { chatConfig: {}, plugins: [] } as any,
        agentPlugins: [],
        autoSkillIds: [],
        cloudSandboxAvailable: true,
        disabledPluginIds: [],
        executionPlan: { kind: 'sandbox', target: 'sandbox' },
        prompt: 'find duplicated rows',
        resolvedAgentId: 'agt-1',
        selectedSkillIds: [],
        shareGate: undefined,
        workspaceInit: { workspace: { instructions: [], skills: [] } } as any,
        ...overrides,
      },
    );
  const skillIds = async (overrides?: Record<string, unknown>) =>
    (await build(overrides))?.skills.map((skill) => skill.identifier) ?? [];

  it('lists an offered business skill like a builtin one', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [SKILL], withheld: [] });

    const skillSet = await build();
    expect(skillSet?.skills).toContainEqual(
      expect.objectContaining({ description: business.skills[0].description, identifier: SKILL }),
    );
  });

  it('injects its content when the user selected it', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [], withheld: [] });

    const skillSet = await build({ selectedSkillIds: [SKILL] });
    expect(skillSet?.skills.find((skill) => skill.identifier === SKILL)?.content).toBe(
      'Use the example CLI.',
    );
  });

  it('does not list a business skill nobody offered or turned on', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [], withheld: [] });

    expect(await skillIds()).not.toContain(SKILL);
  });

  it('drops a withheld business skill even when turned on or selected', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [], withheld: [SKILL] });

    expect(await skillIds({ autoSkillIds: [SKILL], selectedSkillIds: [SKILL] })).not.toContain(
      SKILL,
    );
  });

  it('hands the decision the run facts', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [], withheld: [] });

    await build({
      agentConfig: { chatConfig: { skillActivateMode: 'manual' }, plugins: [] },
      cloudSandboxAvailable: false,
      shareGate: { skillGrants: [] },
    });
    expect(business.resolveBusinessConnectorSkillIds).toHaveBeenCalledWith(
      expect.objectContaining({
        agentSkillIds: [],
        cloudSandboxAvailable: false,
        isShareRun: true,
        skillActivateMode: 'manual',
        userId: 'user-1',
      }),
    );
  });

  it('loads the business skills once per operation', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [], withheld: [] });

    await build();
    expect(business.loadBusinessConnectorSkills).toHaveBeenCalledTimes(1);
  });

  it('hands the decision the running platform agent’s skills', async () => {
    business.getPlatformAgentDefinition.mockResolvedValue({
      skills: ['platform-skill', SKILL],
      systemRole: '',
      title: 'Advisor',
    });
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [SKILL], withheld: [] });

    expect(
      await skillIds({ agentConfig: { chatConfig: {}, plugins: [], slug: 'platform:advisor' } }),
    ).toContain(SKILL);
    expect(business.getPlatformAgentDefinition).toHaveBeenCalledWith('advisor');
    expect(business.resolveBusinessConnectorSkillIds).toHaveBeenCalledWith(
      expect.objectContaining({ agentSkillIds: ['platform-skill', SKILL] }),
    );
  });

  it('withholds every business skill when the decision throws', async () => {
    business.resolveBusinessConnectorSkillIds.mockRejectedValue(new Error('db down'));

    expect(await skillIds({ autoSkillIds: [SKILL], selectedSkillIds: [SKILL] })).not.toContain(
      SKILL,
    );
  });

  it('offers no business skill when none load', async () => {
    business.loadBusinessConnectorSkills.mockResolvedValue([]);

    expect(await skillIds({ selectedSkillIds: [SKILL] })).not.toContain(SKILL);
    expect(business.resolveBusinessConnectorSkillIds).not.toHaveBeenCalled();
  });

  it.each([
    ['on by default in agent mode', undefined, { enableAgentMode: true }, true],
    ['turned off on this agent', [{ identifier: 'feishu', mode: 'disabled' }], undefined, false],
    ['turned on explicitly', [{ identifier: 'feishu', mode: 'auto' }], undefined, true],
    ['normalizes legacy chat mode to on by default', undefined, { enableAgentMode: false }, true],
    ['off by default in custom mode', undefined, { toolMode: 'custom' }, false],
  ])(
    "hands the decision the agent's connector switch: %s",
    async (_label, plugins, chatConfig, expected) => {
      business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [], withheld: [] });

      await build({ agentConfig: { chatConfig, plugins } });
      const [ctx] = business.resolveBusinessConnectorSkillIds.mock.calls.at(-1)!;
      expect(ctx.isConnectorEnabled('feishu')).toBe(expected);
    },
  );
});

describe('buildOperationSkillSet — skills the agent owns', () => {
  const row = (name: string, ownerAgentId: string | null, extra: Record<string, any> = {}) => ({
    content: `${name} body`,
    description: `${name} description`,
    id: `skl-${name}-${ownerAgentId ?? 'lib'}`,
    identifier: ownerAgentId ? `agent-skills:${name}` : name,
    name,
    ownerAgentId,
    ...extra,
  });

  const build = (
    overrides: Record<string, unknown> = {},
    agentDocumentSkills: Array<Record<string, any>> = [],
  ) =>
    buildOperationSkillSet(
      {
        agentDocumentsService: {
          getAgentSkills: vi.fn().mockResolvedValue(agentDocumentSkills),
        } as any,
        agentModel: { getAgentVisibility: vi.fn().mockResolvedValue('private') } as any,
        db: {} as any,
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        activeDeviceId: undefined,
        agentConfig: { chatConfig: {}, plugins: [] } as any,
        agentPlugins: [],
        autoSkillIds: [],
        cloudSandboxAvailable: false,
        disabledPluginIds: [],
        executionPlan: { kind: 'sandbox', target: 'sandbox' },
        prompt: 'hello',
        resolvedAgentId: 'agt-1',
        selectedSkillIds: [],
        shareGate: undefined,
        workspaceInit: { workspace: { instructions: [], skills: [] } } as any,
        ...overrides,
      },
    );

  beforeEach(() => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [], withheld: [] });
  });

  it('starts the independent reads together instead of awaiting them in sequence', async () => {
    let resolveAgentSkills: ((skills: never[]) => void) | undefined;
    const getAgentSkills = vi.fn(
      () =>
        new Promise<never[]>((resolve) => {
          resolveAgentSkills = resolve;
        }),
    );

    const pending = buildOperationSkillSet(
      {
        agentDocumentsService: { getAgentSkills } as any,
        agentModel: { getAgentVisibility: vi.fn().mockResolvedValue('private') } as any,
        db: {} as any,
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        activeDeviceId: undefined,
        agentConfig: { chatConfig: {}, plugins: [] } as any,
        agentPlugins: [],
        autoSkillIds: [],
        cloudSandboxAvailable: false,
        disabledPluginIds: [],
        executionPlan: { kind: 'sandbox', target: 'sandbox' },
        prompt: 'hello',
        resolvedAgentId: 'agt-1',
        selectedSkillIds: [],
        shareGate: undefined,
        workspaceInit: { workspace: { instructions: [], skills: [] } } as any,
      },
    );

    // Started before the first awaited read settles, not after it.
    expect(getAgentSkills).toHaveBeenCalledWith('agt-1');
    resolveAgentSkills!([]);
    await expect(pending).resolves.toBeDefined();
  });

  it('returns no skill set when a parallel read rejects, as before', async () => {
    const result = await buildOperationSkillSet(
      {
        agentDocumentsService: {
          getAgentSkills: vi.fn().mockRejectedValue(new Error('database unavailable')),
        } as any,
        agentModel: { getAgentVisibility: vi.fn().mockResolvedValue('private') } as any,
        db: {} as any,
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        activeDeviceId: undefined,
        agentConfig: { chatConfig: {}, plugins: [] } as any,
        agentPlugins: [],
        autoSkillIds: [],
        cloudSandboxAvailable: false,
        disabledPluginIds: [],
        executionPlan: { kind: 'sandbox', target: 'sandbox' },
        prompt: 'hello',
        resolvedAgentId: 'agt-1',
        selectedSkillIds: [],
        shareGate: undefined,
        workspaceInit: { workspace: { instructions: [], skills: [] } } as any,
      },
    );

    expect(result).toBeUndefined();
  });

  it("reads the registry with the run's agent", async () => {
    await build();
    expect(AgentSkillModel).toHaveBeenCalledWith({}, 'user-1', 'ws-1', 'agt-1');
  });

  it('lists an owned skill without opt-in, while a library skill still needs it', async () => {
    registry.rows = [row('review', 'agt-1'), row('lib-only', null)];

    const ids = (await build())?.skills.map((skill) => skill.identifier);
    expect(ids).toContain('agent-skills:review');
    expect(ids).not.toContain('lib-only');

    const optedIn = (await build({ autoSkillIds: ['lib-only'] }))?.skills.map(
      (skill) => skill.identifier,
    );
    expect(optedIn).toContain('lib-only');
  });

  it('injects an owned skill body only when selected', async () => {
    registry.rows = [row('review', 'agt-1')];

    const listed = await build();
    expect(listed?.skills.find((s) => s.identifier === 'agent-skills:review')?.content).toBe(
      undefined,
    );

    const selected = await build({ selectedSkillIds: ['agent-skills:review'] });
    expect(selected?.skills.find((s) => s.identifier === 'agent-skills:review')?.content).toBe(
      'review body',
    );
  });

  it('keeps an explicitly disabled owned skill out', async () => {
    registry.rows = [row('review', 'agt-1')];

    const ids = (await build({ disabledPluginIds: ['agent-skills:review'] }))?.skills.map(
      (skill) => skill.identifier,
    );
    expect(ids).not.toContain('agent-skills:review');
  });

  it('lists the registry skill, not the agent document of the same identifier', async () => {
    registry.rows = [row('review', 'agt-1')];

    const skills =
      (
        await build({}, [
          {
            content: 'document body',
            description: 'document description',
            identifier: 'agent-skills:review',
            name: 'agent-skills:review',
          },
          {
            content: 'other body',
            description: 'other description',
            identifier: 'agent-skills:other',
            name: 'agent-skills:other',
          },
        ])
      )?.skills ?? [];

    expect(skills.filter((s) => s.identifier === 'agent-skills:review')).toEqual([
      expect.objectContaining({ description: 'review description', name: 'review' }),
    ]);
    expect(skills.map((s) => s.identifier)).toContain('agent-skills:other');
  });

  it("injects the library plan skill its Task names, without the agent's opt-in", async () => {
    registry.rows = [row('migrate-plan', null, { identifier: 'user.plan123' }), row('other', null)];
    vi.mocked(TaskModel).mockImplementation(function () {
      return { findById: vi.fn().mockResolvedValue({ config: { skills: ['user.plan123'] } }) };
    } as any);
    vi.mocked(readTaskSkillIds).mockReturnValueOnce(['user.plan123']);

    const set = await build({ taskId: 'task-1' });

    const plan = set?.skills.find((skill) => skill.identifier === 'user.plan123');
    expect(plan?.content).toBe('migrate-plan body');
    expect(set?.enabledPluginIds).toContain('user.plan123');
    // A library skill the Task does not name stays opt-in.
    expect(set?.skills.map((skill) => skill.identifier)).not.toContain('other');
  });

  it("prefers the agent's own skill over a library skill of the same name", async () => {
    registry.rows = [row('review', null), row('review', 'agt-1')];

    const skills = (await build({ autoSkillIds: ['review'] }))?.skills ?? [];
    expect(skills.filter((s) => s.name === 'review')).toEqual([
      expect.objectContaining({ identifier: 'agent-skills:review' }),
    ]);
  });
});
