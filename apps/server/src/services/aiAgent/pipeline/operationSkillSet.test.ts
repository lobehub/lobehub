import { beforeEach, describe, expect, it, vi } from 'vitest';

const business = vi.hoisted(() => ({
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
  businessConnectorSkills: business.skills,
  resolveBusinessConnectorSkillIds: business.resolveBusinessConnectorSkillIds,
}));
vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: vi.fn(function () {
    return { findAll: vi.fn().mockResolvedValue({ data: [] }), findByIds: vi.fn() };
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

const { buildOperationSkillSet, collectSelectedSkillIds, resolveConnectorSkillIds } =
  await import('./operationSkillSet');

const SKILL = 'example-cli';

beforeEach(() => {
  vi.clearAllMocks();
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
    cloudSandboxAvailable: true,
    isConnectorEnabled: () => true,
    isShareRun: false,
    skillActivateMode: 'auto' as const,
  };

  it('passes the run facts to the business decision and returns it', async () => {
    business.resolveBusinessConnectorSkillIds.mockResolvedValue({ offered: [SKILL], withheld: [] });

    expect(await resolveConnectorSkillIds(deps, facts)).toEqual({ offered: [SKILL], withheld: [] });
    expect(business.resolveBusinessConnectorSkillIds).toHaveBeenCalledWith({
      ...facts,
      db: deps.db,
      userId: 'user-1',
    });
  });

  it('withholds every business connector skill when the decision fails', async () => {
    business.resolveBusinessConnectorSkillIds.mockRejectedValue(new Error('db down'));

    expect(await resolveConnectorSkillIds(deps, facts)).toEqual({
      offered: [],
      withheld: [SKILL],
    });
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
        cloudSandboxAvailable: false,
        isShareRun: true,
        skillActivateMode: 'manual',
        userId: 'user-1',
      }),
    );
  });

  it.each([
    ['on by default in agent mode', undefined, { enableAgentMode: true }, true],
    ['turned off on this agent', [{ identifier: 'feishu', mode: 'disabled' }], undefined, false],
    ['turned on explicitly', [{ identifier: 'feishu', mode: 'auto' }], undefined, true],
    ['off by default in chat mode', undefined, { enableAgentMode: false }, false],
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
