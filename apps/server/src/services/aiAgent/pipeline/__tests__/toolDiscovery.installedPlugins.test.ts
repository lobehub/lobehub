import { AuvManifest } from '@lobechat/builtin-tool-auv';
import { onDemandBuiltinToolIds } from '@lobechat/builtin-tools';
import { isToolEnabledByFeatureFlags } from '@lobechat/builtin-tools/featureGates';
import { type LobeToolManifest, ToolResolver } from '@lobechat/context-engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as FeatureFlagsModule from '@/server/featureFlags';
import { buildToolDiscoveryConfig } from '@/server/modules/AgentRuntime/executorHelpers';

import { toolSetsFrom } from '../../__tests__/helpers/connectorToolSets';
import { discoverTools } from '../toolDiscovery';

vi.mock('@/business/client/model-bank/loadModels', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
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
// The background stale-tool refresh reaches for the request-scoped `after()`,
// which does not exist in a bare unit-test runtime.
vi.mock('@/server/services/connector/refresh', () => ({
  buildLastSyncedAtMap: vi.fn().mockReturnValue(new Map()),
  scheduleStaleConnectorToolsRefresh: vi.fn(),
}));
// `isConfigured` decides `gatewayConfigured`, i.e. whether a run routes tool
// calls through a device gateway — the tests flip it to cover both modes.
const { deviceGatewayState } = vi.hoisted(() => ({ deviceGatewayState: { isConfigured: false } }));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    get isConfigured() {
      return deviceGatewayState.isConfigured;
    },
    queryDeviceList: vi.fn().mockResolvedValue([]),
  },
}));

// `agent_knowledge_space` decides whether the knowledge base is its own tool or
// part of the documents tool; undefined keeps the deployment default.
const libraryFlag = vi.hoisted(() => ({ value: undefined as boolean | undefined }));
vi.mock('@/server/featureFlags', async (importOriginal) => {
  const original = await importOriginal<typeof FeatureFlagsModule>();
  return {
    ...original,
    getServerFeatureFlagsStateFromRuntimeConfig: async (userId?: string) => {
      const state = await original.getServerFeatureFlagsStateFromRuntimeConfig(userId);
      return libraryFlag.value === undefined
        ? state
        : { ...state, enableAgentKnowledgeSpace: libraryFlag.value };
    },
  };
});

const FEISHU = 'tituwork-feishu-mcp';

/**
 * A user-level installed MCP plugin row, shaped like `PluginModel.query()`:
 * the manifest carries the `api` list the activator's manifest map needs.
 */
const installedPlugin = (identifier: string, transport: 'http' | 'stdio' = 'http') => ({
  customParams: { mcp: { type: transport } },
  identifier,
  manifest: {
    api: [
      {
        description: 'Send a message to a Feishu chat',
        name: 'sendMessage',
        parameters: { properties: {}, type: 'object' },
      },
    ],
    identifier,
    meta: { description: 'Feishu MCP', title: 'Feishu MCP' },
    type: 'mcp',
  },
  runtimeType: 'mcp',
});

interface RunOptions {
  /** The agent's `auto` entries: what turns a plugin on without a legacy pin. */
  autoSkillIds?: string[];
  chatConfig?: Record<string, unknown>;
  disabledPluginIds?: string[];
  /** A device gateway is configured for the deployment. */
  gatewayConfigured?: boolean;
  /** Knowledge bases linked to the agent. */
  knowledgeBases?: { enabled: boolean; id: string }[];
  memoryEnabled?: boolean;
  /** The agent's legacy pinned entries, which also read as on. */
  plugins?: string[];
  /** This turn's @-mention picks. */
  selectedToolIds?: string[];
  /** Transport the installed plugin row reports. */
  transport?: 'http' | 'stdio';
}

const run = (options: RunOptions = {}) => {
  deviceGatewayState.isConfigured = options.gatewayConfigured ?? false;

  return discoverTools(
    {
      agentDocumentsService: { hasDocuments: vi.fn().mockResolvedValue(false) },
      composioService: { getComposioManifests: vi.fn().mockResolvedValue([]) },
      connectorModel: {
        resolveByIdentifiers: vi.fn().mockResolvedValue([]),
        resolveToolSets: toolSetsFrom(),
      },
      connectorToolModel: {
        queryAllByConnectorIds: vi.fn().mockResolvedValue([]),
        queryByConnector: vi.fn().mockResolvedValue([]),
      },
      db: {} as never,
      getMarketService: vi.fn().mockResolvedValue({
        getLobehubSkillManifests: vi.fn().mockResolvedValue([]),
      }),
      messageModel: { update: vi.fn() },
      pluginModel: {
        query: vi.fn().mockResolvedValue([installedPlugin(FEISHU, options.transport ?? 'http')]),
      },
      userId: 'user-1',
    } as never,
    {
      agentConfig: {
        chatConfig: options.chatConfig ?? {},
        knowledgeBases: options.knowledgeBases,
        plugins: options.plugins ?? [],
      },
      appContext: undefined,
      autoSkillIds: options.autoSkillIds ?? [],
      canUseDevice: false,
      model: 'test-model',
      prompt: 'send a message to the team chat',
      provider: 'test-provider',
      resolvedAgentId: 'agent-1',
      runFacts: {
        deviceSystemInfo: vi.fn().mockResolvedValue(undefined),
        userPreference: vi.fn().mockResolvedValue(undefined),
      },
      shareGate: undefined,
    } as never,
    {
      disabledPluginIds: options.disabledPluginIds ?? [],
      globalMemoryEnabled: options.memoryEnabled ?? false,
      hasMentionedAgents: false,
      isFixedDeviceTarget: false,
      loadHistoryMessages: vi.fn().mockResolvedValue([]),
      selectedToolIds: options.selectedToolIds,
      throwIfExecutionAborted: vi.fn(),
    } as never,
  );
};

/** Exactly what the model reads in `<available_tools>`. */
const availableToolIds = (
  manifestMap: Record<string, LobeToolManifest>,
  enabledToolIds: string[],
): string[] =>
  (buildToolDiscoveryConfig({ manifestMap } as never, enabledToolIds)?.availableTools ?? []).map(
    (tool) => tool.identifier,
  );

const offeredToolNames = (result: { tools?: { function: { name: string } }[] }) =>
  (result.tools ?? []).map((tool) => tool.function.name);

/** The agent turned the plugin on: an `auto` entry in its plugins. */
const ON = { autoSkillIds: [FEISHU] };
const MANUAL = { chatConfig: { skillActivateMode: 'manual' } };

describe('Agent first-turn tool payload', () => {
  it.each([
    {
      discoverable: ['builtin-user-memory'],
      enabled: ['builtin-skills', 'lobe-activator', 'lobe-web-browsing'],
      explicitlyActivatable: ['builtin-user-memory', 'lobe-agent-documents', 'lobe-web-browsing'],
      memory: true,
      offeredCount: 14,
      search: true,
    },
    {
      discoverable: ['builtin-user-memory'],
      enabled: ['builtin-skills', 'lobe-activator'],
      explicitlyActivatable: ['builtin-user-memory', 'lobe-agent-documents'],
      memory: true,
      offeredCount: 11,
      search: false,
    },
    {
      discoverable: [],
      enabled: ['builtin-skills', 'lobe-activator', 'lobe-web-browsing'],
      explicitlyActivatable: ['lobe-agent-documents', 'lobe-web-browsing'],
      memory: false,
      offeredCount: 14,
      search: true,
    },
    {
      discoverable: [],
      enabled: ['builtin-skills', 'lobe-activator'],
      explicitlyActivatable: ['lobe-agent-documents'],
      memory: false,
      offeredCount: 11,
      search: false,
    },
  ])(
    'preloads web browsing when enabled and defers other available capabilities (memory=$memory, search=$search)',
    async ({ discoverable, enabled, explicitlyActivatable, memory, offeredCount, search }) => {
      const result = await run({
        chatConfig: { searchMode: search ? 'auto' : 'off' },
        memoryEnabled: memory,
      });
      const capabilities = ['builtin-user-memory', 'lobe-web-browsing'];
      expect(result.toolsResult.enabledToolIds.toSorted()).toEqual(enabled);
      expect(offeredToolNames(result)).toHaveLength(offeredCount);
      expect(
        availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds)
          .filter((id) => capabilities.includes(id))
          .toSorted(),
      ).toEqual(discoverable);
      const activated = result.toolsEngine!.generateToolsDetailed({
        context: { isExplicitActivation: true },
        model: 'test-model',
        provider: 'test-provider',
        skipDefaultTools: true,
        toolIds: [
          ...capabilities,
          'builtin-attachments',
          'builtin-agent-mail',
          'lobe-browser',
          // Merged into the documents tool, which is what an activation gets instead.
          'builtin-knowledge-base',
          'lobe-agent-documents',
          'builtin-mcp-events',
        ],
      });
      expect(activated.enabledToolIds.toSorted()).toEqual(explicitlyActivatable);
    },
  );
});

describe.each([
  { label: 'its own tool', merged: false, toolId: 'builtin-knowledge-base' },
  { label: 'merged into the documents tool', merged: true, toolId: 'lobe-agent-documents' },
])('Agent first turn with a knowledge base, $label', ({ merged, toolId }) => {
  const search = `${toolId}____searchKnowledgeBase`;

  beforeEach(() => {
    libraryFlag.value = merged;
  });
  afterEach(() => {
    libraryFlag.value = undefined;
  });

  it('offers knowledge base search without an activation step when one is linked and on', async () => {
    const result = await run({ knowledgeBases: [{ enabled: true, id: 'kb-1' }] });

    expect(result.toolsResult.enabledToolIds).toContain(toolId);
    expect(offeredToolNames(result)).toContain(search);
    expect(
      availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds),
    ).not.toContain(toolId);
  });

  it.each([
    ['none is linked', undefined],
    ['the linked one is off', [{ enabled: false, id: 'kb-1' }]],
  ])('keeps the tool on demand when %s', async (_, knowledgeBases) => {
    const result = await run({ knowledgeBases });

    expect(offeredToolNames(result)).not.toContain(search);
    expect(availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds)).toContain(
      toolId,
    );
  });

  it('respects an agent that turned the tool off', async () => {
    const result = await run({
      disabledPluginIds: [toolId],
      knowledgeBases: [{ enabled: true, id: 'kb-1' }],
    });

    expect(offeredToolNames(result)).not.toContain(search);
  });
});

describe('discoverTools — installed plugin discovery', () => {
  // This server fixture has no device and no optional feature flags.
  const availableBuiltins = onDemandBuiltinToolIds.filter(
    (id) => id !== AuvManifest.identifier && isToolEnabledByFeatureFlags(id, {}),
  );
  it.each(availableBuiltins)('defers %s until activation and respects opt-out', async (id) => {
    const result = await run();
    expect(availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds)).toContain(
      id,
    );
    expect(result.toolsResult.enabledToolIds).not.toContain(id);
    expect(offeredToolNames(result).filter((name) => name.startsWith(`${id}____`))).toEqual([]);
    const activate = (engine: typeof result.toolsEngine) =>
      engine!.generateToolsDetailed({
        context: { isExplicitActivation: true },
        model: 'test-model',
        provider: 'test-provider',
        skipDefaultTools: true,
        toolIds: [id],
      });
    const activated = activate(result.toolsEngine);
    expect(activated.enabledToolIds).toEqual([id]);
    expect(offeredToolNames(activated)).toContainEqual(expect.stringMatching(`^${id}____`));
    const off = await run({ disabledPluginIds: [id] });
    expect(off.toolManifestMap[id]).toBeUndefined();
    expect(activate(off.toolsEngine).enabledToolIds).not.toContain(id);
  });

  it('keeps a disabled installed plugin out of the run', async () => {
    const result = await run({ disabledPluginIds: [FEISHU] });

    expect(result.toolManifestMap[FEISHU]).toBeUndefined();
    expect(result.toolsResult.enabledToolIds).not.toContain(FEISHU);
    expect(
      availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds),
    ).not.toContain(FEISHU);
    expect(offeredToolNames(result).some((name) => name.startsWith(`${FEISHU}____`))).toBe(false);
  });

  it.each([
    { label: 'inherits', options: {} },
    { label: 'turned on', options: ON },
    { label: 'turned on with an old manual preference', options: { ...ON, ...MANUAL } },
    { label: 'pinned with an old manual preference', options: { ...MANUAL, plugins: [FEISHU] } },
    { label: 'pinned', options: { plugins: [FEISHU] } },
  ])(
    'offers an installed plugin the agent $label to the activator without enabling it',
    async ({ options }) => {
      const result = await run(options);

      // Discoverable: the activator resolves against `toolManifestMap`, so a
      // missing entry here is exactly the "Not found: tituwork-feishu-mcp" the
      // model used to get.
      expect(result.toolManifestMap[FEISHU]).toBeDefined();
      expect(result.toolSourceMap[FEISHU]).toBe('mcp');
      expect(availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds)).toContain(
        FEISHU,
      );

      // …but NOT enabled: a plugin that is on is found on demand, so the APIs
      // are not offered up-front and the model has to activate.
      expect(result.toolsResult.enabledToolIds).not.toContain(FEISHU);
      expect(offeredToolNames(result).some((name) => name.startsWith(`${FEISHU}____`))).toBe(false);
    },
  );

  it.each([
    // The turn brings the plugin in itself, whatever the agent's switch says.
    { label: 'the turn @-mentions', options: { selectedToolIds: [FEISHU] } },
  ])('enables a plugin $label directly', async ({ options }) => {
    const result = await run(options);

    expect(result.toolsResult.enabledToolIds).toContain(FEISHU);
    // `<identifier>____<api>____mcp` — the MCP plugin type rides on the name.
    expect(
      offeredToolNames(result).some((name) => name.startsWith(`${FEISHU}____sendMessage`)),
    ).toBe(true);
    // Enabled tools are not listed as available-to-activate.
    expect(
      availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds),
    ).not.toContain(FEISHU);
  });

  it('keeps an installed plugin that is off out of a manual-mode run', async () => {
    const result = await run({ ...MANUAL, disabledPluginIds: [FEISHU] });

    expect(result.toolManifestMap[FEISHU]).toBeUndefined();
    expect(result.toolsResult.enabledToolIds).not.toContain(FEISHU);
  });

  it.each([
    { label: 'with no other entry', options: {} },
    // A disabled id wins over every way the plugin could otherwise be on.
    { label: 'that is also on', options: ON },
    { label: 'that is also pinned in manual mode', options: { ...MANUAL, plugins: [FEISHU] } },
    { label: 'that the turn @-mentions', options: { selectedToolIds: [FEISHU] } },
  ])('keeps a disabled plugin $label out of both paths', async ({ options }) => {
    const result = await run({ ...options, disabledPluginIds: [FEISHU] });

    expect(result.toolManifestMap[FEISHU]).toBeUndefined();
    expect(result.toolsResult.enabledToolIds).not.toContain(FEISHU);
    expect(
      availableToolIds(result.toolManifestMap, result.toolsResult.enabledToolIds),
    ).not.toContain(FEISHU);
    expect(offeredToolNames(result).some((name) => name.startsWith(`${FEISHU}____`))).toBe(false);
  });
});

/**
 * Replay the activator's effect on the operation's tool set: `ToolResolver`
 * copies the executor map into the operation snapshot and `applyActivation`
 * never revisits it, so discovery is the only place the dispatch target can be
 * decided for a tool that only becomes callable mid-run.
 */
const activateAfterDiscovery = (
  result: Awaited<ReturnType<typeof run>>,
  identifier: string,
): ReturnType<ToolResolver['resolve']> =>
  new ToolResolver().resolve(
    {
      enabledToolIds: result.toolsResult.enabledToolIds,
      executorMap: result.toolExecutorMap,
      manifestMap: result.toolManifestMap,
      sourceMap: result.toolSourceMap,
      tools: result.tools ?? [],
    },
    { activatedTools: [] },
    [
      {
        activatedAtStep: 1,
        id: identifier,
        manifest: result.toolManifestMap[identifier],
        source: 'discovery',
      },
    ],
  );

describe('discoverTools — executor routing for a discoverable MCP plugin', () => {
  it('keeps a discoverable stdio plugin client-executed across activation', async () => {
    const result = await run({ ...ON, transport: 'stdio' });

    // A stdio MCP runs as a local process on the user's machine, so it must
    // never be dispatched to the self-hosted server.
    expect(result.toolExecutorMap[FEISHU]).toBe('client');

    const resolved = activateAfterDiscovery(result, FEISHU);
    expect(resolved.enabledToolIds).toContain(FEISHU);
    expect(resolved.executorMap?.[FEISHU]).toBe('client');
  });

  it('leaves a discoverable http plugin on the server execution path', async () => {
    const result = await run({ ...ON, transport: 'http' });

    expect(result.toolManifestMap[FEISHU]).toBeDefined();
    expect(result.toolExecutorMap[FEISHU]).toBeUndefined();
    expect(activateAfterDiscovery(result, FEISHU).executorMap?.[FEISHU]).toBeUndefined();
  });

  it('lets a configured device gateway own the route', async () => {
    const result = await run({ ...ON, gatewayConfigured: true, transport: 'stdio' });

    // With a gateway every caller converges on the device-gateway path, so no
    // client executor is set — the remote-device proxy resolves the route.
    expect(result.toolManifestMap[FEISHU]).toBeDefined();
    expect(result.toolExecutorMap[FEISHU]).toBeUndefined();
  });
});
