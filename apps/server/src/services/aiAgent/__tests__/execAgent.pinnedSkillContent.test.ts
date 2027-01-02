import type { AgentPluginEntry } from '@lobechat/types';
import type * as ModelBankModule from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiAgentService } from '../index';
import { toolSetsFrom } from './helpers/connectorToolSets';

// Agent preferences expose skill metadata; only a topic selection requests its body.
const {
  mockConnectorResolveByIdentifiers,
  mockConnectorToolQueryAll,
  mockCreateOperation,
  mockCreateServerAgentToolsEngine,
  mockGetAgentConfig,
  mockGetAgentSkills,
  mockGetComposioManifests,
  mockGetLobehubSkillManifests,
  mockHasDocuments,
  mockListUserSkillCatalog,
  mockLoadUserSkills,
  mockMessageCreate,
  mockMessageQuery,
  mockPluginQuery,
  mockSkillFindAll,
  mockSkillFindByIds,
} = vi.hoisted(() => ({
  mockConnectorResolveByIdentifiers: vi.fn().mockResolvedValue([]),
  mockConnectorToolQueryAll: vi.fn().mockResolvedValue([]),
  mockCreateOperation: vi.fn(),
  mockCreateServerAgentToolsEngine: vi.fn().mockReturnValue({
    generateToolsDetailed: vi.fn().mockReturnValue({ enabledToolIds: [], tools: [] }),
    getEnabledPluginManifests: vi.fn().mockReturnValue(new Map()),
  }),
  mockGetAgentConfig: vi.fn(),
  mockGetAgentSkills: vi.fn().mockResolvedValue([]),
  mockGetComposioManifests: vi.fn().mockResolvedValue([]),
  mockGetLobehubSkillManifests: vi.fn().mockResolvedValue([]),
  mockHasDocuments: vi.fn().mockResolvedValue(false),
  mockListUserSkillCatalog: vi.fn().mockResolvedValue([]),
  mockLoadUserSkills: vi.fn().mockResolvedValue([]),
  mockMessageCreate: vi.fn(),
  mockMessageQuery: vi.fn().mockResolvedValue([]),
  mockPluginQuery: vi.fn().mockResolvedValue([]),
  mockSkillFindAll: vi.fn().mockResolvedValue({ data: [], total: 0 }),
  mockSkillFindByIds: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/libs/trusted-client', () => ({
  generateTrustedClientToken: vi.fn().mockReturnValue(undefined),
  getTrustedClientTokenForSession: vi.fn().mockResolvedValue(undefined),
  isTrustedClientEnabled: vi.fn().mockReturnValue(false),
}));

vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: {
    initWithEnvKey: vi.fn().mockResolvedValue({ decrypt: vi.fn(), encrypt: vi.fn() }),
  },
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return {
      create: mockMessageCreate,
      getLatestNonToolMessageId: vi.fn().mockResolvedValue(undefined),
      getLatestSpineMessageId: vi.fn().mockResolvedValue(undefined),
      query: mockMessageQuery,
      update: vi.fn().mockResolvedValue({ success: true }),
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

vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn().mockImplementation(function () {
    return { getAgentConfig: mockGetAgentConfig };
  }),
}));

vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: vi.fn().mockImplementation(function () {
    return {
      findAll: mockSkillFindAll,
      findByIds: mockSkillFindByIds,
    };
  }),
}));

vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: vi.fn().mockImplementation(function () {
    return {
      findRowByDocumentId: vi.fn().mockResolvedValue(undefined),
      getAgentSkills: mockGetAgentSkills,
      hasDocuments: mockHasDocuments,
    };
  }),
}));

vi.mock('@/server/services/userSkill', () => ({
  UserSkillService: vi.fn().mockImplementation(function () {
    return { listCatalog: mockListUserSkillCatalog, loadRuntimeSkills: mockLoadUserSkills };
  }),
}));

vi.mock('@/database/models/plugin', () => ({
  PluginModel: vi.fn().mockImplementation(function () {
    return { query: mockPluginQuery };
  }),
}));

vi.mock('@/database/models/connector', () => ({
  ConnectorModel: vi.fn().mockImplementation(function () {
    return {
      resolveByIdentifiers: mockConnectorResolveByIdentifiers,
      resolveToolSets: toolSetsFrom(mockConnectorResolveByIdentifiers),
    };
  }),
}));

vi.mock('@/database/models/connectorTool', () => ({
  ConnectorToolModel: vi.fn().mockImplementation(function () {
    return {
      queryAllByConnectorIds: mockConnectorToolQueryAll,
      queryByConnector: vi.fn().mockResolvedValue([]),
      queryByConnectorIds: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return {
      resolveConversationMode: vi.fn(async (_topicId: string, fallback: string) => fallback),
      releaseTaskCallbackReservation: vi.fn().mockResolvedValue(undefined),
      tryReserveTaskCallback: vi.fn().mockResolvedValue(true),
      create: vi.fn().mockResolvedValue({ id: 'topic-1' }),
      // A follow-up turn reuses its topic; only the selected-skill history case sends one.
      findById: vi.fn().mockResolvedValue({ id: 'topic-1', metadata: {} }),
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
    return { createOperation: mockCreateOperation };
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn().mockImplementation(function () {
    return {
      getLobehubSkillManifests: mockGetLobehubSkillManifests,
    };
  }),
}));

vi.mock('@/server/services/composio', () => ({
  ComposioService: vi.fn().mockImplementation(function () {
    return {
      getComposioManifests: mockGetComposioManifests,
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { uploadFromUrl: vi.fn() };
  }),
}));

vi.mock('@/server/modules/Mecha', () => ({
  createServerAgentToolsEngine: mockCreateServerAgentToolsEngine,
  serverMessagesEngine: vi.fn().mockResolvedValue([{ content: 'test', role: 'user' }]),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { isConfigured: false, queryDeviceList: vi.fn().mockResolvedValue([]) },
}));

vi.mock('@/server/modules/ModelRuntime', () => ({ initModelRuntimeFromDB: vi.fn() }));

vi.mock('model-bank', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelBankModule>();
  return {
    ...actual,
    LOBE_DEFAULT_MODEL_LIST: [
      { abilities: { functionCall: true }, id: 'gpt-4', providerId: 'openai' },
    ],
  };
});

// SKILL.md bodies live in the `content` column already (frontmatter stripped),
// so `findByIds` returns them with no zip unpack. `resources` is carried by
// `skillItemColumns` too (used by the eager resource-tree injection).
const DB_SKILL_ROWS = [
  { content: 'PINNED SKILL BODY', id: 'sk-1', identifier: 'db-skill-pinned', resources: {} },
  { content: 'AUTO SKILL BODY', id: 'sk-2', identifier: 'db-skill-auto', resources: {} },
  {
    content: 'ZIP SKILL BODY',
    id: 'sk-3',
    identifier: 'db-skill-with-resources',
    resources: { 'refs/guide.md': { fileHash: 'abc', size: 10 } },
  },
];

const operationSkillSetArg = () =>
  mockCreateOperation.mock.calls[0][0].operationSkillSet as
    | {
        enabledPluginIds: string[];
        skills: Array<{ content?: string; identifier: string; name: string }>;
      }
    | undefined;

const toolsEngineConfigArg = () =>
  mockCreateServerAgentToolsEngine.mock.calls[0][1] as
    | {
        agentConfig: {
          chatConfig?: { toolMode?: string };
          plugins: string[];
        };
      }
    | undefined;

const skillById = (identifier: string) =>
  operationSkillSetArg()?.skills.find((s) => s.identifier === identifier);

const createAgentConfig = (plugins: AgentPluginEntry[]) => ({
  chatConfig: {},
  id: 'agent-1',
  model: 'gpt-4',
  plugins,
  provider: 'openai',
  systemRole: 'You are a helper',
});

describe('AiAgentService.execAgent - pinned skill content injection', () => {
  let service: AiAgentService;
  const findUserSettings = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockMessageCreate.mockResolvedValue({ id: 'msg-1' });
    mockCreateOperation.mockResolvedValue({
      autoStarted: true,
      messageId: 'queue-msg-1',
      operationId: 'op-123',
      success: true,
    });
    // `findAll` uses `skillListColumns` — it never returns `content`.
    mockSkillFindAll.mockResolvedValue({
      data: DB_SKILL_ROWS.map(({ id, identifier }) => ({
        description: 'd',
        id,
        identifier,
        name: identifier,
      })),
      total: DB_SKILL_ROWS.length,
    });
    // `findByIds` uses `skillItemColumns` — it carries `content`.
    mockSkillFindByIds.mockImplementation(async (ids: string[]) =>
      DB_SKILL_ROWS.filter((r) => ids.includes(r.id)),
    );
    mockGetAgentSkills.mockResolvedValue([]);
    mockHasDocuments.mockResolvedValue(false);
    const planSkill = {
      description: 'How each unit is done',
      generated: true,
      identifier: 'user-skills:goal-plan-x',
      name: 'user-skills:goal-plan-x',
      title: 'Plan',
    };
    const handMade = {
      description: 'My review checklist',
      generated: false,
      identifier: 'user-skills:review',
      name: 'user-skills:review',
      title: 'Review',
    };
    // The catalog query honours `includeGenerated`, as the real one does.
    mockListUserSkillCatalog.mockImplementation(async (options?: { includeGenerated?: boolean }) =>
      options?.includeGenerated === false ? [handMade] : [planSkill, handMade],
    );
    // Only bodies the run asks for come back, as the real loader does.
    mockLoadUserSkills.mockImplementation(async (ids: string[]) =>
      ids.includes(planSkill.identifier)
        ? [{ ...planSkill, body: 'PLAN BODY', content: 'PLAN BODY + FILES' }]
        : [],
    );
    findUserSettings.mockResolvedValue({ tool: { uninstalledBuiltinTools: [] } });
    service = new AiAgentService(
      { query: { userSettings: { findFirst: findUserSettings } } } as any,
      'test-user-id',
    );
  });

  it('treats legacy pinned and auto skills as metadata-only', async () => {
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig(['db-skill-pinned', { identifier: 'db-skill-auto', mode: 'auto' }]),
    );

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' } as any);

    expect(operationSkillSetArg()?.enabledPluginIds).toContain('db-skill-pinned');
    expect(skillById('db-skill-pinned')).toBeDefined();
    expect(skillById('db-skill-pinned')?.content).toBeUndefined();
    // The auto skill is still listed (activatable) but carries no body.
    expect(skillById('db-skill-auto')).toBeDefined();
    expect(skillById('db-skill-auto')?.content).toBeUndefined();
  });

  it('leaves a library skill the agent never turned on out of the operation skill set', async () => {
    // db-skill-auto is installed in the library but absent from this agent's plugins.
    mockGetAgentConfig.mockResolvedValue(createAgentConfig(['db-skill-pinned']));

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' } as any);

    expect(skillById('db-skill-pinned')).toBeDefined();
    expect(skillById('db-skill-auto')).toBeUndefined();
  });

  it('does not fetch bodies for legacy pins', async () => {
    mockGetAgentConfig.mockResolvedValue(createAgentConfig(['db-skill-pinned']));

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' } as any);

    expect(mockSkillFindByIds).not.toHaveBeenCalled();
  });

  it('advertises a legacy pinned agent-document without its body', async () => {
    mockGetAgentSkills.mockResolvedValue([
      {
        content: 'AGENT DOC SKILL BODY',
        description: 'd',
        filename: 'foo.md',
        identifier: 'agent-skills:foo',
        name: 'agent-skills:foo',
        title: null,
      },
    ]);
    mockGetAgentConfig.mockResolvedValue(createAgentConfig(['agent-skills:foo']));

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' } as any);

    expect(skillById('agent-skills:foo')).toBeDefined();
    expect(skillById('agent-skills:foo')?.content).toBeUndefined();
    // Agent-document bodies come from `getAgentSkills`, never the DB skill fetch.
    expect(mockSkillFindByIds).not.toHaveBeenCalled();
  });

  it.each([
    { plugins: [], offered: true },
    { plugins: [{ identifier: 'lobe-artifacts', mode: 'auto' as const }], offered: true },
    { plugins: ['lobe-artifacts'], offered: true },
    { plugins: [{ identifier: 'lobe-artifacts', mode: 'disabled' as const }], offered: false },
  ])(
    'advertises builtin skill metadata, unless turned off, for a greeting: $plugins',
    async ({ plugins, offered }) => {
      mockGetAgentConfig.mockResolvedValue(createAgentConfig(plugins));
      await service.execAgent({ agentId: 'agent-1', prompt: '你好' } as any);
      expect(!!skillById('lobe-artifacts')).toBe(offered);
      expect(skillById('lobe-artifacts')?.content).toBeUndefined();
      expect(skillById('lobehub')).toBeDefined();
      expect(skillById('lobehub')?.content).toBeUndefined();
    },
  );

  it('keeps legacy opt-ins off when the account settings read fails', async () => {
    findUserSettings.mockRejectedValueOnce(new Error('Settings unavailable'));
    mockGetAgentConfig.mockResolvedValue(createAgentConfig(['lobe-artifacts']));
    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });
    expect(skillById('lobe-artifacts')).toBeUndefined();
  });

  it.each([false, true])(
    'honors a per-agent override (%s) after an account uninstall',
    async (override) => {
      findUserSettings.mockResolvedValue({ tool: { uninstalledBuiltinTools: ['lobe-artifacts'] } });
      const plugin: AgentPluginEntry = override
        ? { builtinOverride: true, identifier: 'lobe-artifacts', mode: 'auto' }
        : { identifier: 'lobe-artifacts', mode: 'auto' };
      mockGetAgentConfig.mockResolvedValue(createAgentConfig([plugin]));
      await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' });
      expect(!!skillById('lobe-artifacts')).toBe(override);
    },
  );

  it.each([
    { createdAt: '2026-11-17T08:00:00Z', offered: true },
    { createdAt: '2026-12-30T02:41:00Z', offered: true },
    { createdAt: '2026-11-17T08:00:00Z', disabled: true, offered: false },
    { createdAt: '2026-11-17T08:00:00Z', manual: true, offered: false },
    { createdAt: '2026-11-17T08:00:00Z', exclusive: true, offered: false },
    { createdAt: '2026-11-17T08:00:00Z', uninstalled: true, offered: false },
  ])('turns builtin skills on by default for an agent of any age: %o', async (scenario) => {
    const settings = {
      tool: { uninstalledBuiltinTools: scenario.uninstalled ? ['lobe-artifacts'] : [] },
    };
    findUserSettings.mockResolvedValue(settings);
    mockGetAgentConfig.mockResolvedValue({
      ...createAgentConfig(
        scenario.disabled ? [{ identifier: 'lobe-artifacts', mode: 'disabled' }] : ['docs-mcp'],
      ),
      chatConfig: { skillActivateMode: scenario.manual ? 'manual' : 'auto' },
      createdAt: new Date(scenario.createdAt),
    });
    await service.execAgent({
      agentId: 'agent-1',
      exclusivePluginIds: scenario.exclusive ? [] : undefined,
      prompt: 'Make a game',
    });
    expect(!!skillById('lobe-artifacts')).toBe(scenario.offered);
    expect(skillById('lobe-artifacts')?.content).toBeUndefined();
    expect(skillById('db-skill-auto')).toBeUndefined();
  });

  it('does not attach content when no skill is pinned', async () => {
    mockGetAgentConfig.mockResolvedValue(createAgentConfig([]));

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' } as any);

    expect(skillById('db-skill-pinned')?.content).toBeUndefined();
    expect(skillById('db-skill-auto')?.content).toBeUndefined();
    expect(mockSkillFindByIds).not.toHaveBeenCalled();
  });

  it('enables the goal tool for a direct server /goal prompt', async () => {
    mockGetAgentConfig.mockResolvedValue(createAgentConfig([]));

    await service.execAgent({ agentId: 'agent-1', prompt: '/goal ship it' } as any);

    expect(operationSkillSetArg()?.enabledPluginIds).toContain('builtin-goal');
    expect(operationSkillSetArg()?.enabledPluginIds).not.toContain('lobe-task');
    expect(toolsEngineConfigArg()?.agentConfig).toEqual({
      chatConfig: { toolMode: 'custom' },
      plugins: ['builtin-goal'],
    });
  });

  it('isolates a direct server /goal prompt from pinned and selected tools', async () => {
    mockGetAgentConfig.mockResolvedValue({
      chatConfig: { toolMode: 'agent' },
      id: 'agent-1',
      model: 'gpt-4',
      plugins: ['lobe-agent', 'pinned-tool'],
      provider: 'openai',
      systemRole: 'You are a helper',
    });

    await service.execAgent({
      agentId: 'agent-1',
      prompt: '/goal ship it',
      selectedToolIds: ['selected-tool'],
    } as any);

    expect(operationSkillSetArg()?.enabledPluginIds).toEqual(['builtin-goal']);
    expect(toolsEngineConfigArg()?.agentConfig).toEqual({
      chatConfig: { toolMode: 'custom' },
      plugins: ['builtin-goal'],
    });
  });

  it('does not eager-inject an auto skill whose identifier collides with a turn-scoped tool id', async () => {
    // Nothing pinned — db-skill-auto is in auto mode.
    mockGetAgentConfig.mockResolvedValue(
      createAgentConfig([{ identifier: 'db-skill-auto', mode: 'auto' }]),
    );

    // db-skill-auto lands in the expanded operation tool list (`agentPlugins`)
    // via a turn-scoped @-mention pick, but it is NOT pinned on the agent.
    await service.execAgent({
      agentId: 'agent-1',
      prompt: 'Hello',
      selectedToolIds: ['db-skill-auto'],
    } as any);

    // Eager injection must gate on the pinned set, not the expanded tool list,
    // so the colliding auto skill stays content-less (lazily activatable).
    expect(skillById('db-skill-auto')).toBeDefined();
    expect(skillById('db-skill-auto')?.content).toBeUndefined();
    expect(mockSkillFindByIds).not.toHaveBeenCalled();
  });

  it('lists the user skill library to every run, content-less until a run names a skill', async () => {
    mockGetAgentConfig.mockResolvedValue(createAgentConfig([]));

    await service.execAgent({ agentId: 'agent-1', prompt: 'Hello' } as any);

    // A hand-made skill is listed, without its body.
    expect(skillById('user-skills:review')).toBeDefined();
    expect(skillById('user-skills:review')?.content).toBeUndefined();
    // A batch's generated plan skill is not listed to an unrelated run, and the
    // catalog is asked to leave generated skills out.
    expect(skillById('user-skills:goal-plan-x')).toBeUndefined();
    expect(mockListUserSkillCatalog).toHaveBeenCalledWith({ includeGenerated: false });
    // Listing the library reads no body: none was asked for.
    expect(mockLoadUserSkills.mock.calls[0][0]).not.toContain('user-skills:goal-plan-x');
  });

  it('injects a user skill the run names in its plugins, as a goal batch unit does', async () => {
    mockGetAgentConfig.mockResolvedValue(createAgentConfig([]));

    await service.execAgent({
      additionalPluginIds: ['lobe-task', 'user-skills:goal-plan-x'],
      agentId: 'agent-1',
      prompt: 'Hello',
    } as any);

    expect(operationSkillSetArg()?.enabledPluginIds).toContain('user-skills:goal-plan-x');
    expect(skillById('user-skills:goal-plan-x')?.content).toBe('PLAN BODY + FILES');
  });

  it('appends the resource tree to a topic-selected skill body, mirroring activateSkill', async () => {
    mockGetAgentConfig.mockResolvedValue(createAgentConfig([]));

    await service.execAgent({
      agentId: 'agent-1',
      prompt: 'Hello',
      selectedSkillIds: ['db-skill-with-resources'],
    } as any);

    const injected = skillById('db-skill-with-resources')?.content;
    // Body plus the readReference resource tree — so a pinned ZIP/GitHub skill
    // keeps its resource paths even though it's removed from <available_skills>.
    expect(injected).toContain('ZIP SKILL BODY');
    expect(injected).toContain('Available Resources');
    expect(injected).toContain('guide.md');
  });
});

describe('AiAgentService.execAgent - selected skill content injection', () => {
  let service: AiAgentService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockMessageCreate.mockResolvedValue({ id: 'msg-1' });
    mockMessageQuery.mockResolvedValue([]);
    mockCreateOperation.mockResolvedValue({
      autoStarted: true,
      messageId: 'queue-msg-1',
      operationId: 'op-123',
      success: true,
    });
    mockSkillFindAll.mockResolvedValue({
      data: DB_SKILL_ROWS.map(({ id, identifier }) => ({
        description: 'd',
        id,
        identifier,
        name: identifier,
      })),
      total: DB_SKILL_ROWS.length,
    });
    mockSkillFindByIds.mockImplementation(async (ids: string[]) =>
      DB_SKILL_ROWS.filter((r) => ids.includes(r.id)),
    );
    mockGetAgentSkills.mockResolvedValue([]);
    mockListUserSkillCatalog.mockResolvedValue([]);
    mockLoadUserSkills.mockResolvedValue([]);
    // Nothing pinned — db-skill-auto is an auto-mode skill.
    mockGetAgentConfig.mockResolvedValue(createAgentConfig([]));
    service = new AiAgentService({} as any, 'test-user-id');
  });

  // ROOT CAUSE:
  //
  // A skill picked in the chat composer reached a gateway-mode run only as the
  // `<skill name="…" />` text in the prompt, because `execAgent` had no field
  // for it. The client runtime injects the body; the server run left it to the
  // model to call `activateSkill`.
  //
  // The fix injects the body of every selected skill like a pinned skill.
  it('injects the body of a skill this turn selected and persists the selection', async () => {
    await service.execAgent({
      agentId: 'agent-1',
      prompt: 'Audit this page',
      selectedSkillIds: ['db-skill-auto'],
    } as any);

    expect(operationSkillSetArg()?.enabledPluginIds).toContain('db-skill-auto');
    expect(skillById('db-skill-auto')?.content).toBe('AUTO SKILL BODY');
    expect(mockSkillFindByIds).toHaveBeenCalledWith(['sk-2']);
    const userRow = mockMessageCreate.mock.calls.find(([row]) => row.role === 'user')?.[0];
    expect(userRow?.metadata).toEqual(
      expect.objectContaining({ selectedSkillIds: ['db-skill-auto'] }),
    );
  });

  it('keeps injecting a skill an earlier turn of the topic selected', async () => {
    mockMessageQuery.mockResolvedValue([
      {
        content: 'Audit this page',
        id: 'msg-earlier',
        metadata: { selectedSkillIds: ['db-skill-auto'] },
        role: 'user',
      },
    ]);

    await service.execAgent({
      agentId: 'agent-1',
      appContext: { topicId: 'topic-1' },
      prompt: 'Now the settings page',
    } as any);

    expect(operationSkillSetArg()?.enabledPluginIds).toContain('db-skill-auto');
    expect(skillById('db-skill-auto')?.content).toBe('AUTO SKILL BODY');
  });

  it('keeps a selected skill available when the agent only allows picked skills', async () => {
    mockGetAgentConfig.mockResolvedValue({
      chatConfig: { skillActivateMode: 'manual' },
      id: 'agent-1',
      model: 'gpt-4',
      plugins: [],
      provider: 'openai',
      systemRole: 'You are a helper',
    });

    await service.execAgent({
      agentId: 'agent-1',
      prompt: 'Audit this page',
      selectedSkillIds: ['db-skill-auto'],
    } as any);

    expect(skillById('db-skill-auto')?.content).toBe('AUTO SKILL BODY');
    // Manual mode still hides the skills nobody picked.
    expect(skillById('db-skill-pinned')).toBeUndefined();
  });
});
