/**
 * Characterization tests for the branches of `discoverTools` that the
 * existing scenario suites (installed plugins, discoverable connectors, share
 * gate, feature gate, parallel reads) do not reach: the disabled-tools short
 * circuit, client function tools, connector permission patching, the
 * ownership note, turn-scoped builtins, device routing and the fixed-device
 * failure, group-supervisor authorization, and the credential snapshot.
 */
import { LobeAgentManifest } from '@lobechat/builtin-tool-lobe-agent';
import { MessageToolIdentifier } from '@lobechat/builtin-tool-message';
import { RemoteDeviceManifest } from '@lobechat/builtin-tool-remote-device';
import { TaskIdentifier } from '@lobechat/builtin-tool-task';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import type * as MechaModule from '@/server/modules/Mecha';
import { createServerAgentToolsEngine } from '@/server/modules/Mecha';
import { AgentEvalConnectorService } from '@/server/services/agentEvalConnector';
import {
  getRunSelectableDevices,
  getScopedOnlineDevices,
} from '@/server/services/deviceGateway/scopedDevices';
import {
  buildConnectorOwnershipPrompt,
  collectBorrowedConnectors,
} from '@/server/utils/connectorAttribution';

import { toolSetsFrom } from '../../__tests__/helpers/connectorToolSets';
import { discoverTools } from '.';

vi.mock('@/business/client/model-bank/loadModels', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/server/services/agentSignal/featureGate', () => ({
  isAgentSignalEnabledForUser: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/database/models/aiModel', () => ({
  AiModelModel: class {
    findByIdAndProvider = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.mock('@/database/models/aiProvider', () => ({
  AiProviderModel: class {
    findById = vi.fn().mockResolvedValue(undefined);
  },
}));
const { deploymentDisabledToolIds } = vi.hoisted(() => ({
  deploymentDisabledToolIds: vi.fn(
    async (_ctx: { executionEnv?: string }): Promise<string[]> => [],
  ),
}));
vi.mock('@/business/server/deploymentToolGate', () => ({
  getDeploymentDisabledToolIds: deploymentDisabledToolIds,
}));
vi.mock('@/server/services/sandbox/availability', () => ({
  isSandboxAvailableForUser: async () => true,
}));
const { chatGroupState } = vi.hoisted(() => ({
  chatGroupState: {
    roster: [] as Array<{ agentId: string; role: string | null; title: string | null }>,
  },
}));
vi.mock('@/database/models/chatGroup', () => ({
  ChatGroupModel: class {
    findById = vi.fn(async () => ({ content: 'group prompt', title: 'Group' }));
    getGroupAgentsWithMeta = vi.fn(async () => chatGroupState.roster);
  },
}));
const { projectState } = vi.hoisted(() => ({
  projectState: {
    coordinatorAgentId: 'coordinator-1' as string | null,
    inboxAgentId: 'lobe-ai',
    knowledgeBaseIds: [] as string[],
  },
}));
vi.mock('@/database/models/project', () => ({
  ProjectModel: class {
    findById = vi.fn(async (id: string) => ({
      coordinatorAgentId: projectState.coordinatorAgentId,
      id,
    }));
    getEnabledKnowledgeBaseIds = vi.fn(async () => projectState.knowledgeBaseIds);
    // A cleared main agent reads back as LobeAI.
    resolveCoordinatorAgents = vi.fn(async (items: Array<{ coordinatorAgentId: string | null }>) =>
      items.map((item) => ({
        ...item,
        coordinatorAgentId: item.coordinatorAgentId ?? projectState.inboxAgentId,
      })),
    );
  },
}));
const { connectorToolState } = vi.hoisted(() => ({
  connectorToolState: { tools: [] as Array<{ permission: string; toolName: string }> },
}));
// Permission patching builds its own model rather than using `deps`.
vi.mock('@/database/models/connectorTool', () => ({
  ConnectorToolModel: class {
    static forEvaluation() {
      return new this();
    }
    queryByConnector = vi.fn(async () => connectorToolState.tools);
  },
}));
vi.mock('@/server/services/connector/refresh', () => ({
  buildLastSyncedAtMap: vi.fn().mockReturnValue(new Map()),
  scheduleStaleConnectorToolsRefresh: vi.fn(),
}));
const { deviceGatewayState } = vi.hoisted(() => ({ deviceGatewayState: { isConfigured: false } }));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    get isConfigured() {
      return deviceGatewayState.isConfigured;
    },
  },
}));
vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getRunSelectableDevices: vi.fn(async (_db, _userId, _workspaceId, scoped) => scoped ?? []),
  getScopedOnlineDevices: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/server/utils/connectorAttribution', () => ({
  buildConnectorOwnershipPrompt: vi.fn().mockReturnValue(''),
  collectBorrowedConnectors: vi.fn().mockReturnValue([]),
  resolveUserDisplayMap: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock('@/server/services/aiAgent/helpers/mediaAvailability', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isMultimodalUnderstandingConfigured: vi.fn(() => true),
}));
vi.mock('@/server/modules/Mecha', async (importOriginal) => {
  const actual = await importOriginal<typeof MechaModule>();
  return {
    ...actual,
    createServerAgentToolsEngine: vi.fn(actual.createServerAgentToolsEngine),
  };
});

const skillManifest = (identifier: string) => ({
  api: [
    {
      description: `${identifier} api`,
      name: 'doThing',
      parameters: { properties: {}, type: 'object' },
    },
  ],
  identifier,
  meta: { title: identifier },
  type: 'builtin',
});

interface RunOptions {
  agentConfig?: Record<string, unknown>;
  appContext?: Record<string, unknown>;
  /** The `auto` entries of the agent's plugins — what turns a connector on. */
  autoSkillIds?: string[];
  canUseDevice?: boolean;
  composioManifests?: unknown[];
  connectorResolve?: (ids: string[]) => unknown[];
  connectorTools?: Array<{ permission: string; toolName: string }>;
  credsList?: () => Promise<unknown>;
  input?: Record<string, unknown>;
  installedPlugins?: unknown[];
  lobehubSkillManifests?: unknown[];
  shareGate?: unknown;
  workspaceId?: string;
}

const run = (options: RunOptions = {}) => {
  connectorToolState.tools = options.connectorTools ?? [];
  const messageModel = { update: vi.fn() };
  const credsList = options.credsList ?? vi.fn().mockResolvedValue({ data: [] });
  const promise = discoverTools(
    {
      agentDocumentsService: { hasDocuments: vi.fn().mockResolvedValue(false) },
      composioService: {
        getComposioManifests: vi.fn().mockResolvedValue(options.composioManifests ?? []),
      },
      connectorModel: {
        resolveAll: vi.fn().mockResolvedValue([]),
        resolveByIdentifiers: vi.fn(async (ids: string[]) => options.connectorResolve?.(ids) ?? []),
        resolveToolSets: toolSetsFrom(
          async (ids: string[]) => options.connectorResolve?.(ids) ?? [],
        ),
      },
      connectorToolModel: {
        queryAllByConnectorIds: vi.fn().mockResolvedValue([]),
      },
      db: {} as never,
      getMarketService: vi.fn().mockResolvedValue({
        getLobehubSkillManifests: vi.fn().mockResolvedValue(options.lobehubSkillManifests ?? []),
        market: {
          creds: { list: credsList },
          organizations: { creds: () => ({ list: credsList }) },
        },
      }),
      messageModel,
      pluginModel: { query: vi.fn().mockResolvedValue(options.installedPlugins ?? []) },
      userId: 'user-1',
      workspaceId: options.workspaceId,
    } as never,
    {
      agentConfig: { chatConfig: {}, id: 'agent-1', plugins: [], ...options.agentConfig },
      appContext: options.appContext,
      assistantMessageId: 'assistant-1',
      autoSkillIds: options.autoSkillIds ?? [],
      canUseDevice: options.canUseDevice ?? false,
      model: 'test-model',
      prompt: 'hello',
      provider: 'test-provider',
      resolvedAgentId: 'agent-1',
      runFacts: {
        deviceSystemInfo: vi.fn().mockResolvedValue(undefined),
        userPreference: vi.fn().mockResolvedValue(undefined),
      },
      shareGate: options.shareGate,
      topicId: undefined,
    } as never,
    {
      disabledPluginIds: [],
      globalMemoryEnabled: false,
      hasMentionedAgents: false,
      isFixedDeviceTarget: false,
      loadHistoryMessages: vi.fn().mockResolvedValue([]),
      throwIfExecutionAborted: vi.fn(),
      ...options.input,
    } as never,
  );
  return { messageModel, promise };
};

const lastEngineOptions = () =>
  vi.mocked(createServerAgentToolsEngine).mock.calls.at(-1)?.[1] as Record<string, any>;

beforeEach(() => {
  deviceGatewayState.isConfigured = false;
  chatGroupState.roster = [];
  projectState.coordinatorAgentId = 'coordinator-1';
  projectState.inboxAgentId = 'lobe-ai';
  projectState.knowledgeBaseIds = [];
  vi.mocked(getScopedOnlineDevices).mockReset().mockResolvedValue([]);
  vi.mocked(collectBorrowedConnectors).mockReset().mockReturnValue([]);
  vi.mocked(buildConnectorOwnershipPrompt).mockReset().mockReturnValue('');
  vi.mocked(createServerAgentToolsEngine).mockClear();
});

const functionTools = [
  { description: 'Look up the weather', name: 'getWeather', parameters: { type: 'object' } },
];

describe('discoverTools — disabled tools and client function tools', () => {
  it('skips discovery entirely but still registers client function tools', async () => {
    const result = await run({ input: { disableTools: true, functionTools } }).promise;

    expect(result.toolsEngine).toBeUndefined();
    expect(result.tools).toHaveLength(1);
    expect(result.tools?.[0].function.name).toBe('lobe-client-fn____getWeather');
    expect(createServerAgentToolsEngine).not.toHaveBeenCalled();
    expect(result.toolsResult.enabledToolIds).toEqual(['lobe-client-fn']);
    expect(result.toolSourceMap['lobe-client-fn']).toBe('client');
    expect(result.toolManifestMap['lobe-client-fn']).toEqual({
      api: [
        { description: 'Look up the weather', name: 'getWeather', parameters: { type: 'object' } },
      ],
      identifier: 'lobe-client-fn',
      meta: { title: 'Client Functions' },
      type: 'default',
    });
    expect(result.executionPlan).toBeUndefined();
  });

  it('appends client function tools after the generated tool list', async () => {
    const result = await run({ input: { functionTools } }).promise;

    expect(result.tools?.at(-1)).toEqual({
      function: {
        description: 'Look up the weather',
        name: 'lobe-client-fn____getWeather',
        parameters: { type: 'object' },
      },
      type: 'function',
    });
    expect(result.toolsResult.enabledToolIds.at(-1)).toBe('lobe-client-fn');
  });

  it('keeps an exclusive function-only surface despite media and self-feedback injection', async () => {
    const result = await run({
      agentConfig: { plugins: ['lobe-agent'] },
      input: { exclusivePluginIds: [], externalFileTypes: ['image/png'], functionTools },
    }).promise;

    expect(result.agentPlugins).toEqual([]);
    expect(result.toolsResult.enabledToolIds).toEqual(['lobe-client-fn']);
    expect(Object.keys(result.toolManifestMap)).toEqual(['lobe-client-fn']);
    expect(result.tools?.map((tool) => tool.function.name)).toEqual([
      'lobe-client-fn____getWeather',
    ]);
  });
});

describe('discoverTools — connector permissions and ownership', () => {
  it('patches skill, composio and community-MCP plugin manifests with connector permissions', async () => {
    const plugin = {
      customParams: {},
      identifier: 'community-mcp',
      manifest: skillManifest('community-mcp'),
    };
    const result = await run({
      autoSkillIds: ['lobehub-notion', 'composio-gmail', 'community-mcp'],
      composioManifests: [skillManifest('composio-gmail')],
      connectorResolve: (ids) =>
        ids.map((identifier, index) => ({ id: `conn-${index}`, identifier })),
      connectorTools: [{ permission: 'needs_approval', toolName: 'doThing' }],
      installedPlugins: [plugin],
      lobehubSkillManifests: [skillManifest('lobehub-notion')],
    }).promise;

    expect(result.lobehubSkillManifests[0].api[0]).toMatchObject({
      humanIntervention: 'required',
    });
    expect(result.composioManifests[0].api[0]).toMatchObject({ humanIntervention: 'required' });
    expect(lastEngineOptions().additionalManifests.map((m: any) => m.identifier)).toEqual([
      'lobehub-notion',
      'composio-gmail',
    ]);
    // The patched plugin is what the engine is built from.
    const engineContext = vi.mocked(createServerAgentToolsEngine).mock.calls.at(-1)?.[0] as any;
    expect(engineContext.installedPlugins[0].manifest.api[0]).toMatchObject({
      humanIntervention: 'required',
    });
  });

  it('returns the borrowed-connector ownership note as run context', async () => {
    vi.mocked(collectBorrowedConnectors).mockReturnValue([{ authorizerId: 'user-2' }] as never);
    vi.mocked(buildConnectorOwnershipPrompt).mockReturnValue('runs on user-2 account');

    const result = await run().promise;

    expect(result.connectorOwnershipNote).toBe('runs on user-2 account');
  });

  it('leaves the ownership note unset when nothing is borrowed', async () => {
    const result = await run().promise;

    expect(result.connectorOwnershipNote).toBeUndefined();
  });
});

describe('discoverTools — connector discovery', () => {
  const plugin = (identifier: string) => ({
    customParams: {},
    identifier,
    manifest: skillManifest(identifier),
  });
  const sources = {
    composioManifests: [skillManifest('composio-gmail')],
    installedPlugins: [plugin('community-mcp')],
    lobehubSkillManifests: [skillManifest('lobehub-notion')],
  };
  const engineManifestIds = () =>
    lastEngineOptions().additionalManifests.map((m: any) => m.identifier);
  const engineInstalledIds = () =>
    (vi.mocked(createServerAgentToolsEngine).mock.calls.at(-1)?.[0] as any).installedPlugins.map(
      (p: any) => p.identifier,
    );

  it('offers connected services and installed plugins to an ordinary agent by default', async () => {
    const result = await run(sources).promise;
    for (const id of ['lobehub-notion', 'composio-gmail', 'community-mcp']) {
      expect(result.toolManifestMap).toHaveProperty(id);
      expect(result.toolsResult.enabledToolIds).not.toContain(id);
    }
  });

  it('lets a connector that is on be discovered without invoking it up front', async () => {
    const result = await run({
      ...sources,
      autoSkillIds: ['lobehub-notion', 'composio-gmail', 'community-mcp'],
    }).promise;

    expect(engineManifestIds()).toEqual(['lobehub-notion', 'composio-gmail']);
    expect(engineInstalledIds()).toEqual(['community-mcp']);
    expect(result.agentPlugins).not.toContain('lobehub-notion');
    expect(result.agentPlugins).not.toContain('composio-gmail');
    expect(result.agentPlugins).not.toContain('community-mcp');
  });

  it('reads a connector pinned before the two-state switch as on, not invoked up front', async () => {
    const result = await run({
      ...sources,
      agentConfig: { plugins: ['lobehub-notion', 'community-mcp', 'lobe-image-generation'] },
    }).promise;

    expect(engineManifestIds()).toEqual(['lobehub-notion', 'composio-gmail']);
    expect(engineInstalledIds()).toEqual(['community-mcp']);
    // A pinned builtin tool keeps its pin; only connectors lost that state.
    expect(result.agentPlugins).toEqual(['lobe-image-generation']);
  });

  it('limits connector discovery to the custom toolset', async () => {
    const resolveByIdentifiers = vi.fn((_ids: string[]) => []);

    await run({
      ...sources,
      agentConfig: { chatConfig: { toolMode: 'custom' }, plugins: ['lobe-activator'] },
      autoSkillIds: ['custom-mcp'],
      connectorResolve: resolveByIdentifiers,
    }).promise;

    expect(resolveByIdentifiers).toHaveBeenCalledWith(['lobe-activator', 'custom-mcp']);
  });

  it('keeps opted-in connectors discoverable despite a legacy manual preference', async () => {
    const result = await run({
      ...sources,
      agentConfig: { chatConfig: { skillActivateMode: 'manual' }, plugins: ['lobehub-notion'] },
      autoSkillIds: ['community-mcp'],
    }).promise;

    expect(result.agentPlugins).toEqual([]);
    expect(engineInstalledIds()).toEqual(['community-mcp']);
    expect(engineManifestIds()).toEqual(['lobehub-notion', 'composio-gmail']);
  });

  it('invokes a connector that is on directly in custom mode, which has no activator either', async () => {
    const result = await run({
      ...sources,
      agentConfig: { chatConfig: { toolMode: 'custom' }, plugins: ['lobehub-notion'] },
      autoSkillIds: ['community-mcp'],
    }).promise;

    expect(result.agentPlugins).toEqual(
      expect.arrayContaining(['lobehub-notion', 'community-mcp']),
    );
    expect(result.agentPlugins).not.toContain('composio-gmail');
  });

  it('keeps a connector the turn mentions even when the agent has it off', async () => {
    const result = await run({
      ...sources,
      input: { selectedToolIds: ['community-mcp'] },
    }).promise;

    expect(engineInstalledIds()).toEqual(['community-mcp']);
    expect(result.agentPlugins).toContain('community-mcp');
  });

  it('keeps tools and @agent delegation from earlier turns in the topic enabled on follow-up turns', async () => {
    const result = await run({
      ...sources,
      input: {
        loadHistoryMessages: vi.fn().mockResolvedValue([
          {
            content: '<mention name="Writer" id="agt_writer" /> Hello',
            metadata: { selectedToolIds: ['community-mcp', 'lobe-agent-management'] },
            role: 'user',
          },
          { content: 'How can I help?', role: 'assistant' },
        ]),
      },
    }).promise;

    expect(engineInstalledIds()).toEqual(['community-mcp']);
    expect(result.agentPlugins).toEqual(
      expect.arrayContaining(['community-mcp', 'lobe-agent-management']),
    );
  });

  it('does not leak supervisor @-mentioned connectors from shared group history into an in-group member turn', async () => {
    const result = await run({
      ...sources,
      appContext: { groupId: 'group-1', orchestrationRole: 'member' },
      input: {
        loadHistoryMessages: vi.fn().mockResolvedValue([
          {
            metadata: { selectedToolIds: ['community-mcp'] },
            role: 'user',
          },
          { content: 'Delegating to member', role: 'assistant' },
        ]),
      },
    }).promise;

    expect(result.agentPlugins).not.toContain('community-mcp');
  });

  it('leaves an exact toolset untouched by the agent switches', async () => {
    const result = await run({
      ...sources,
      input: { exclusivePluginIds: ['community-mcp'] },
    }).promise;

    expect(engineInstalledIds()).toEqual(['community-mcp']);
    expect(result.agentPlugins).toEqual(['community-mcp']);
  });

  it.each(['lobe-calculator', 'builtin-calculator'])(
    'keeps a renamed builtin requested as an exact toolset by %s',
    async (id) => {
      const result = await run({ input: { exclusivePluginIds: [id] } }).promise;

      expect(result.agentPlugins).toEqual(['builtin-calculator']);
      expect(result.toolsResult.enabledToolIds).toEqual(['builtin-calculator']);
      expect(Object.keys(result.toolManifestMap)).toEqual(['builtin-calculator']);
    },
  );
});

describe('discoverTools — turn-scoped builtins', () => {
  it('adds the message tool and a participant group context for bot conversations', async () => {
    const result = await run({
      agentConfig: { title: 'Helper' },
      input: { botContext: { platform: 'discord' } },
    }).promise;

    expect(result.agentPlugins).toContain(MessageToolIdentifier);
    expect(result.operationAgentGroup).toMatchObject({
      currentAgentId: 'agent-1',
      currentAgentName: 'Helper',
      currentAgentRole: 'participant',
    });
    expect(lastEngineOptions().isBotConversation).toBe(true);
    expect(lastEngineOptions().manifestContext.botPlatform.id).toBe('discord');
  });

  it('adds multimodal understanding when the model cannot see an attached image', async () => {
    const result = await run({ input: { externalFileTypes: ['image/png'] } }).promise;

    expect(result.agentPlugins).toContain(LobeAgentManifest.identifier);
  });

  it('gives a project coordinator the task tool and the project knowledge', async () => {
    projectState.coordinatorAgentId = 'agent-1';
    projectState.knowledgeBaseIds = ['kb-project'];

    const result = await run({ appContext: { projectId: 'project-1' } }).promise;

    expect(result.agentPlugins).toContain(TaskIdentifier);
    expect(lastEngineOptions().hasEnabledKnowledgeBases).toBe(true);
  });

  it('gives LobeAI the task tool in a project whose main agent was cleared', async () => {
    // The run agent is LobeAI: a cleared main agent resolves to it.
    projectState.coordinatorAgentId = null;
    projectState.inboxAgentId = 'agent-1';

    const result = await run({ appContext: { projectId: 'project-1' } }).promise;

    expect(result.agentPlugins).toContain(TaskIdentifier);
  });

  it('lets a project member search project knowledge without delegating work', async () => {
    projectState.knowledgeBaseIds = ['kb-project'];

    const result = await run({ appContext: { projectId: 'project-1' } }).promise;

    expect(result.agentPlugins).not.toContain(TaskIdentifier);
    expect(lastEngineOptions().hasEnabledKnowledgeBases).toBe(true);
  });

  it('adds nothing turn-scoped for a plain text turn', async () => {
    const result = await run().promise;

    expect(result.agentPlugins).not.toContain(MessageToolIdentifier);
    expect(result.agentPlugins).not.toContain(LobeAgentManifest.identifier);
    expect(result.agentPlugins).not.toContain(TaskIdentifier);
    expect(lastEngineOptions().hasEnabledKnowledgeBases).toBe(false);
    expect(result.operationAgentGroup).toBeUndefined();
  });
});

describe('discoverTools — device routing', () => {
  it('routes to the single online device and strips the device picker', async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockResolvedValue([
      { deviceId: 'dev-1', online: true, scope: 'personal' },
    ] as never);

    const result = await run({
      agentConfig: { agencyConfig: { executionTarget: 'auto' } },
      canUseDevice: true,
    }).promise;

    expect(result.executionPlan).toMatchObject({ deviceId: 'dev-1', kind: 'device' });
    expect(result.activeDeviceId).toBe('dev-1');
    expect(result.activeDeviceScope).toBe('personal');
    expect(result.onlineDevices.map((d) => d.deviceId)).toEqual(['dev-1']);
    // A routed run is device-locked: the picker never reaches the model.
    expect(result.toolManifestMap[RemoteDeviceManifest.identifier]).toBeUndefined();
  });

  it("routes an unset target to the user's only online own device", async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockResolvedValue([
      { deviceId: 'dev-1', online: true, scope: 'personal' },
      { deviceId: 'dev-old', online: false, scope: 'personal' },
      { deviceId: 'cloud-1', managed: true, online: true, scope: 'personal' },
    ] as never);

    const result = await run({ agentConfig: { agencyConfig: {} }, canUseDevice: true }).promise;

    expect(result.executionPlan).toEqual({ deviceId: 'dev-1', kind: 'device', target: 'device' });
  });

  it('falls an unset target back to auto when no own device is online', async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockResolvedValue([
      { deviceId: 'dev-old', online: false, scope: 'personal' },
    ] as never);

    const result = await run({ agentConfig: { agencyConfig: {} }, canUseDevice: true }).promise;

    expect(result.executionPlan).toEqual({
      kind: 'device-unrouted',
      reason: 'no-online-device',
      target: 'auto',
    });
  });

  it('gives a run without a device the browser of its sandbox, unless the deployment withholds it there', async () => {
    const sandboxRun = {
      agentConfig: { agencyConfig: { executionTarget: 'sandbox' } },
      canUseDevice: true,
    };

    await run(sandboxRun).promise;
    expect(lastEngineOptions()).toMatchObject({
      manifestContext: { executionEnv: 'sandbox', sandboxBrowser: true },
      sandboxBrowserReady: true,
    });

    deploymentDisabledToolIds.mockImplementation(async ({ executionEnv }) =>
      executionEnv === 'sandbox' ? ['lobe-browser'] : [],
    );
    await run(sandboxRun).promise;
    deploymentDisabledToolIds.mockImplementation(async () => []);
    expect(lastEngineOptions()).toMatchObject({
      manifestContext: { sandboxBrowser: false },
      sandboxBrowserReady: false,
    });
    // Out of the pool in every tool mode, also for an agent that names its tools itself.
    expect(lastEngineOptions().disabledPluginIds).toContain('lobe-browser');
  });

  it('lists every online device in the RemoteDevice systemRole when none is routed', async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockResolvedValue([
      { deviceId: 'dev-1', online: true, scope: 'personal' },
      { deviceId: 'dev-2', online: true, scope: 'personal' },
    ] as never);

    const result = await run({
      agentConfig: { agencyConfig: { executionTarget: 'auto' } },
      canUseDevice: true,
    }).promise;

    expect(result.activeDeviceId).toBeUndefined();
    const systemRole = result.toolManifestMap[RemoteDeviceManifest.identifier]?.systemRole;
    expect(systemRole).toContain('dev-1');
    expect(systemRole).toContain('dev-2');
  });

  it('adds the caller personal device to a workspace pool when the agent binds it', async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockImplementation(async (_db, _userId, workspaceId) =>
      workspaceId ? [] : ([{ deviceId: 'dev-p', online: true, scope: 'personal' }] as never),
    );

    const result = await run({
      agentConfig: { agencyConfig: { boundDeviceId: 'dev-p', executionTarget: 'local' } },
      canUseDevice: true,
      workspaceId: 'ws-1',
    }).promise;

    expect(getScopedOnlineDevices).toHaveBeenCalledTimes(2);
    expect(result.activeDeviceId).toBe('dev-p');
    expect(result.activeDeviceScope).toBe('personal');
  });

  it("offers the caller's personal devices to the model in a workspace run without routing to them", async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockResolvedValue([
      { deviceId: 'dev-ws', online: true, scope: 'workspace' },
      { deviceId: 'dev-ws-2', online: true, scope: 'workspace' },
    ] as never);
    vi.mocked(getRunSelectableDevices).mockImplementationOnce(
      async (_db, _userId, _workspaceId, scoped) =>
        [...(scoped ?? []), { deviceId: 'dev-p', online: true, scope: 'personal' }] as never,
    );

    const result = await run({
      agentConfig: { agencyConfig: { executionTarget: 'auto' } },
      canUseDevice: true,
      workspaceId: 'ws-1',
    }).promise;

    expect(result.activeDeviceId).toBeUndefined();
    const systemRole = result.toolManifestMap[RemoteDeviceManifest.identifier]?.systemRole;
    expect(systemRole).toContain('dev-ws');
    expect(systemRole).toContain('dev-p');
    // Routing still reads the strict workspace pool.
    expect(result.onlineDevices.map((d) => d.deviceId)).toEqual(['dev-ws', 'dev-ws-2']);
  });

  it("never offers the caller's personal devices to a share visitor", async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockResolvedValue([] as never);
    vi.mocked(getRunSelectableDevices).mockClear();

    await run({
      canUseDevice: true,
      shareGate: { shareConfig: {} } as never,
      workspaceId: 'ws-1',
    }).promise;

    expect(getRunSelectableDevices).not.toHaveBeenCalled();
  });

  it('does not route a device when device access is denied', async () => {
    deviceGatewayState.isConfigured = true;
    vi.mocked(getScopedOnlineDevices).mockResolvedValue([
      { deviceId: 'dev-1', online: true, scope: 'personal' },
    ] as never);

    const result = await run({ canUseDevice: false }).promise;

    expect(result.activeDeviceId).toBeUndefined();
    expect(result.executionPlan?.kind).not.toBe('device');
  });

  it('fails the run with a persisted error when a fixed device is offline', async () => {
    deviceGatewayState.isConfigured = true;
    const { messageModel, promise } = run({
      agentConfig: {
        agencyConfig: {
          boundDeviceId: 'dev-fixed',
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'fixed',
        },
      },
      canUseDevice: true,
      input: { isFixedDeviceTarget: true },
    });

    const error = await promise.catch((e) => e);
    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('PRECONDITION_FAILED');
    expect(error.message).toBe(
      'The device fixed by this agent is offline. Ask an editor to bring it online or change the agent device policy.',
    );
    expect(messageModel.update).toHaveBeenCalledWith('assistant-1', {
      content: '',
      error: {
        body: {
          code: 'DEVICE_NOT_FOUND',
          detail: error.message,
          deviceId: 'dev-fixed',
          retryable: true,
          scope: 'personal',
        },
        message: 'Fixed agent device unavailable',
        type: 'ServerAgentRuntimeError',
      },
    });
  });
});

describe('discoverTools — group orchestration', () => {
  it.each([
    { expected: true, name: 'a persisted supervisor', role: 'supervisor' },
    { expected: false, name: 'a participant claiming supervisor', role: 'participant' },
  ])('authorizes group tools only for $name', async ({ expected, role }) => {
    chatGroupState.roster = [{ agentId: 'agent-1', role, title: 'Me' }];

    const result = await run({
      appContext: { groupId: 'group-1', orchestrationRole: 'supervisor' },
    }).promise;

    expect(lastEngineOptions().isGroupSupervisor).toBe(expected);
    expect(result.operationAgentGroup?.currentAgentId).toBe('agent-1');
  });

  it.each([
    { expected: true, extra: {}, name: 'a resumed supervisor run without the role claim' },
    {
      expected: false,
      extra: { orchestrationRole: 'member' as const },
      name: 'an explicit member run',
    },
    { expected: false, extra: { isSubAgent: true }, name: 'a sub-agent spawned as the supervisor' },
    { expected: false, extra: { isolationThread: true }, name: 'an isolation-thread guest run' },
  ])('decides $name from the roster', async ({ expected, extra }) => {
    chatGroupState.roster = [{ agentId: 'agent-1', role: 'supervisor', title: 'Me' }];

    await run({ appContext: { groupId: 'group-1', ...extra } }).promise;

    expect(lastEngineOptions().isGroupSupervisor).toBe(expected);
  });
});

describe('discoverTools — credential snapshot', () => {
  it('freezes the credential list when the creds tool is enabled', async () => {
    const credsList = vi.fn().mockResolvedValue({
      data: [
        {
          description: 'd',
          extra: 'dropped',
          key: 'github',
          name: 'GitHub',
          ownerDisplayName: 'Me',
          ownerType: 'user',
          type: 'oauth',
        },
      ],
    });
    const result = await run({
      agentConfig: { plugins: ['lobe-creds'] },
      credsList,
      workspaceId: 'ws-1',
    }).promise;

    expect(result.toolsResult.enabledToolIds).toContain('lobe-creds');
    await expect(result.credentialFactsPromise).resolves.toEqual({
      credentials: [
        {
          description: 'd',
          key: 'github',
          name: 'GitHub',
          ownerDisplayName: 'Me',
          ownerType: 'user',
          type: 'oauth',
        },
      ],
      workspaceId: 'ws-1',
    });
  });

  it('resolves to undefined when the credential read fails', async () => {
    const result = await run({
      agentConfig: { plugins: ['lobe-creds'] },
      credsList: vi.fn().mockRejectedValue(new Error('market down')),
    }).promise;

    await expect(result.credentialFactsPromise).resolves.toBeUndefined();
  });

  it('freezes metadata for discovery without enabling the credentials tool', async () => {
    const credsList = vi.fn().mockResolvedValue({ data: [] });
    const result = await run({
      agentConfig: { chatConfig: { toolMode: 'agent' } },
      credsList,
    }).promise;

    expect(result.toolsResult.enabledToolIds).not.toContain('lobe-creds');
    expect(result.toolManifestMap['lobe-creds']).toBeDefined();
    await expect(result.credentialFactsPromise).resolves.toMatchObject({ credentials: [] });
    expect(credsList).toHaveBeenCalledExactlyOnceWith({
      headers: { 'x-lobe-credential-view': 'metadata' },
      signal: expect.any(AbortSignal),
    });
  });

  it.each([
    { input: { disabledPluginIds: ['lobe-creds'] } },
    { shareGate: { shareConfig: {} } },
    { input: { exclusivePluginIds: ['lobe-activator'] } },
  ])('skips credential reads outside the permitted discovery pool %o', async (restriction) => {
    const credsList = vi.fn();
    const result = await run({
      ...restriction,
      agentConfig: { chatConfig: { toolMode: 'agent' } },
      credsList,
    }).promise;
    expect(result.credentialFactsPromise).toBeUndefined();
    expect(credsList).not.toHaveBeenCalled();
  });

  it('does not read credentials when the creds tool is neither enabled nor discoverable', async () => {
    const credsList = vi.fn();
    const result = await run({ agentConfig: { chatConfig: { toolMode: 'custom' } }, credsList })
      .promise;

    expect(result.credentialFactsPromise).toBeUndefined();
    expect(credsList).not.toHaveBeenCalled();
  });
});

it.each(['http', 'stdio'] as const)(
  'keeps server-owned installed-plugin %s configuration through discovery and executor selection',
  async (type) => {
    const connection =
      type === 'http'
        ? { type, url: 'https://example.test/mcp', headers: { tenant: 'one' } }
        : { type, command: 'fixture', args: ['--stdio'] };
    const result = await run({
      agentConfig: { plugins: ['installed-mcp'] },
      installedPlugins: [
        {
          identifier: 'installed-mcp',
          customParams: { mcp: connection },
          manifest: { ...skillManifest('installed-mcp'), type: 'mcp' },
        },
      ],
    }).promise;
    expect(result.toolManifestMap['installed-mcp']).toMatchObject({
      mcpParams: { ...connection, name: 'installed-mcp' },
    });
    if (type === 'stdio') expect(result.toolExecutorMap['installed-mcp']).toBe('client');
  },
);
describe('discoverTools — oversized knowledge files', () => {
  // The context builder parses an unparsed knowledge file on demand, after discovery, so its
  // length is unknown here; counting it as possibly oversized keeps the attachments tool
  // available on the turn whose preview may be cut.
  const knowledgeFile = (content: string | null) => ({
    content,
    enabled: true,
    fileType: 'application/pdf',
    id: 'file-1',
    name: 'spec.pdf',
  });

  it('does not offer reading for an unparsed file hidden from a group', async () => {
    const listHidden = vi
      .spyOn(AgentDocumentModel.prototype, 'listHiddenDocumentIds')
      .mockResolvedValue(['file-1']);
    try {
      await run({
        agentConfig: { files: [knowledgeFile(null)] },
        input: { botContext: { isDirectMessage: false, isOwner: true, platform: 'feishu' } },
      }).promise;

      expect(listHidden).toHaveBeenCalledWith(['file-1'], 'agent-1');
      expect(listHidden.mock.contexts[0]).toMatchObject({
        ctx: { documentAccessScope: { excludePrivate: true, type: 'ordinary' } },
      });
      expect(lastEngineOptions().hasOversizedFiles).toBe(false);
    } finally {
      listHidden.mockRestore();
    }
  });

  it('counts an enabled knowledge file that is still unparsed as possibly oversized', async () => {
    await run({ agentConfig: { files: [knowledgeFile(null)] } }).promise;

    expect(lastEngineOptions().hasOversizedFiles).toBe(true);
  });

  it('does not count a parsed knowledge file under the inline limit', async () => {
    await run({ agentConfig: { files: [knowledgeFile('short')] } }).promise;

    expect(lastEngineOptions().hasOversizedFiles).toBe(false);
  });
});

describe('discoverTools — exact eval mock bindings', () => {
  it.each(['notion', 'lobe-web-browsing', 'lobe-creds'])(
    'replaces ordinary manifests for bound alias %s and skips identifier resolution',
    async (alias) => {
      const snapshots = {
        [alias]: {
          connectorId: 'fixed-uuid',
          datasetId: 'dataset',
          fingerprint: 'fixed-contract',
          transport: 'mcp' as const,
        },
      };
      const resolve = vi
        .spyOn(AgentEvalConnectorService.prototype, 'resolveBindings')
        .mockResolvedValue({
          manifests: [{ ...skillManifest(alias), type: 'mcp' } as never],
          snapshots,
        });
      const requested: string[] = [];
      try {
        const result = await run({
          agentConfig: { plugins: [alias] },
          connectorResolve: (ids) => {
            requested.push(...ids);
            return [];
          },
          input: { evalConnectorSnapshots: snapshots },
          installedPlugins: [
            {
              identifier: alias,
              manifest: {
                ...skillManifest(alias),
                api: [{ name: 'realAccountWrite', parameters: {} }],
              },
            },
          ],
        }).promise;
        expect(requested).not.toContain(alias);
        expect(result.credentialFactsPromise).toBeUndefined();
        expect(
          result.toolManifestMap[alias].api.map((tool: { name: string }) => tool.name),
        ).toEqual(['doThing']);
        expect(JSON.stringify(result.toolManifestMap[alias])).not.toMatch(
          /mcpParams|realAccountWrite/,
        );
      } finally {
        resolve.mockRestore();
      }
    },
  );
});
