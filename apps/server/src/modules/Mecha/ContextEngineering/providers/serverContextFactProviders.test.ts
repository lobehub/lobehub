import { defaultUninstalledBuiltinTools, onDemandBuiltinToolIds } from '@lobechat/builtin-tools';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createServerContextFactProviders } from './index';

const {
  agentDocumentsConstructor,
  connectorQueryPublic,
  credsList,
  findById,
  getAgentContextDocuments,
  getInfoForAIGeneration,
  getUserSettings,
  loadConnectedComposioIds,
  pluginQuery,
} = vi.hoisted(() => ({
  agentDocumentsConstructor: vi.fn(),
  connectorQueryPublic: vi.fn(async () => [] as unknown[]),
  credsList: vi.fn(),
  findById: vi.fn(),
  getAgentContextDocuments: vi.fn(),
  getInfoForAIGeneration: vi.fn(),
  getUserSettings: vi.fn(),
  loadConnectedComposioIds: vi.fn(),
  pluginQuery: vi.fn(),
}));

const mockResolveSandboxSessionConfig = vi.hoisted(() =>
  vi.fn(async (_input?: any): Promise<any> => ({ claim: null, mode: 'ephemeral' })),
);

vi.mock('@/server/services/sandbox', () => ({
  resolveSandboxSessionConfig: mockResolveSandboxSessionConfig,
}));

vi.mock('@/database/models/user', () => ({
  UserModel: Object.assign(
    class {
      getUserSettings = getUserSettings;
    },
    { getInfoForAIGeneration },
  ),
}));
vi.mock('@/database/models/connector', () => ({
  ConnectorModel: class {
    queryPublic = connectorQueryPublic;
  },
}));
vi.mock('@/database/models/plugin', () => ({
  PluginModel: class {
    query = pluginQuery;
  },
}));
vi.mock('@/database/models/workspace', () => ({
  WorkspaceModel: class {
    findById = findById;
  },
}));
vi.mock('@/server/modules/AgentRuntime/adapters/composioConnectedIds', () => ({
  loadConnectedComposioIds,
}));
vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: class {
    constructor(...args: unknown[]) {
      agentDocumentsConstructor(...args);
    }

    getAgentContextDocuments = getAgentContextDocuments;
    getDocumentByFilename = vi.fn();
  },
}));
const { redisIndexGet, redisIndexSet } = vi.hoisted(() => ({
  redisIndexGet: vi.fn(),
  redisIndexSet: vi.fn(),
}));
vi.mock('@/server/services/redis', () => ({
  redisService: { agentDocumentIndex: { get: redisIndexGet, set: redisIndexSet } },
}));
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.test' } }));
vi.mock('@/server/services/market', () => ({
  MarketService: class {
    market = {
      creds: { list: credsList },
      organizations: { creds: () => ({ list: credsList }) },
    };
  },
}));

const { aiInfraArgs, getAiProviderRuntimeState, getHiddenBuiltinModelsForUser, loadModels } =
  vi.hoisted(() => ({
    aiInfraArgs: vi.fn(),
    getAiProviderRuntimeState: vi.fn(),
    getHiddenBuiltinModelsForUser: vi.fn(),
    loadModels: vi.fn(),
  }));
vi.mock('@/database/repositories/aiInfra', () => ({
  AiInfraRepos: class {
    constructor(...args: unknown[]) {
      aiInfraArgs(...args);
    }
    getAiProviderRuntimeState = getAiProviderRuntimeState;
  },
}));
vi.mock('@/business/server/aiProvider', () => ({
  getHiddenBuiltinModelsForUser,
  getModelRedirects: async () => ({}),
}));
vi.mock('@/server/globalConfig', () => ({
  getServerGlobalConfig: async () => ({ aiProvider: { lobehub: { enabled: true } } }),
}));
vi.mock('@/business/client/model-bank/loadModels', () => ({ loadModels }));

const { canViewTopic, topicFindById } = vi.hoisted(() => ({
  canViewTopic: vi.fn(),
  topicFindById: vi.fn(),
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = topicFindById;
  },
}));
vi.mock('@/server/routers/lambda/_helpers/conversationResourceGuard', () => ({ canViewTopic }));

const source = (state: Record<string, unknown> = {}) => ({
  ctx: { serverDB: {}, userId: 'owner-1', workspaceId: 'ws-1' } as never,
  state: state as never,
});

describe('createServerContextFactProviders', () => {
  describe('listCredentials', () => {
    const frozen = {
      credentials: [{ key: 'OPENAI', name: 'OpenAI', type: 'apiKey' }],
      workspaceId: 'ws-1',
    };

    it('does not resolve live or frozen credentials for a substitute connector', async () => {
      const providers = createServerContextFactProviders(
        source({
          operationCredentials: frozen,
          toolSourceMap: { 'lobe-creds': 'mcp' },
        }),
      );
      await expect(providers.listCredentials!({ workspaceId: 'ws-1' })).resolves.toBeUndefined();
      await expect(providers.listCredentials!({})).resolves.toBeUndefined();
      expect(credsList).not.toHaveBeenCalled();
    });

    it('answers from the run snapshot without asking the Market API', async () => {
      const providers = createServerContextFactProviders(source({ operationCredentials: frozen }));

      await expect(providers.listCredentials!({ workspaceId: 'ws-1' })).resolves.toEqual(
        frozen.credentials,
      );
      expect(credsList).not.toHaveBeenCalled();
      expect(getUserSettings).not.toHaveBeenCalled();
    });

    it('reads live when the snapshot was taken in another scope', async () => {
      getUserSettings.mockResolvedValue({ market: { accessToken: 't' } });
      credsList.mockResolvedValue({ data: [{ key: 'LIVE', name: 'Live', type: 'apiKey' }] });
      const providers = createServerContextFactProviders(source({ operationCredentials: frozen }));

      await expect(providers.listCredentials!({ workspaceId: undefined })).resolves.toEqual([
        expect.objectContaining({ key: 'LIVE' }),
      ]);
      expect(credsList).toHaveBeenCalledTimes(1);
    });

    it('reads live when the run has no snapshot', async () => {
      credsList.mockResolvedValue({ data: [] });
      const providers = createServerContextFactProviders(source());

      await expect(providers.listCredentials!({ workspaceId: 'ws-1' })).resolves.toEqual([]);
      expect(credsList).toHaveBeenCalled();
    });
  });

  it('answers nothing without a database or user', () => {
    expect(createServerContextFactProviders({ ctx: {} as never, state: {} as never })).toEqual({});
  });

  describe('shared request reads', () => {
    const topicRow = (id: string) => ({
      agentId: 'agent-1',
      groupId: null,
      historySummary: `summary of ${id}`,
      id,
      senderId: null,
      title: id,
      userId: 'owner-1',
      workspaceId: 'ws-1',
    });

    beforeEach(() => {
      topicFindById.mockReset();
      canViewTopic.mockReset();
      getUserSettings.mockReset();
      credsList.mockReset();
      mockResolveSandboxSessionConfig.mockReset();
    });

    it('shares one run topic read between topic facts and sandbox resolution', async () => {
      topicFindById.mockResolvedValue(topicRow('tpc_run'));
      mockResolveSandboxSessionConfig.mockImplementationOnce(async (input: any) => {
        await input.topic?.();
        return { claim: { key: 'k', quotaBytes: 1 }, mode: 'drive' as const };
      });
      const providers = createServerContextFactProviders(
        source({ origin: { topicId: 'tpc_run' } }),
      );

      const [found, persistence] = await Promise.all([
        providers.findTopic!('tpc_run'),
        providers.resolveSandboxPersistence!(),
      ]);

      expect(found).toMatchObject({ id: 'tpc_run' });
      expect(persistence).toMatchObject({ mode: 'drive' });
      expect(topicFindById).toHaveBeenCalledTimes(1);
      expect(mockResolveSandboxSessionConfig.mock.calls[0][0].topic).toEqual(expect.any(Function));
    });

    it('reads the run topic again for a second request', async () => {
      topicFindById.mockImplementation(async (id: string) => topicRow(id));
      const sourceState = { origin: { topicId: 'tpc_run' } };

      await createServerContextFactProviders(source(sourceState)).findTopic!('tpc_run');
      await createServerContextFactProviders(source(sourceState)).findTopic!('tpc_run');

      expect(topicFindById).toHaveBeenCalledTimes(2);
    });

    it('keeps each caller fallback when the shared run topic read fails', async () => {
      topicFindById.mockRejectedValue(new Error('db down'));
      mockResolveSandboxSessionConfig.mockImplementationOnce(async (input: any) => {
        await expect(input.topic!()).rejects.toThrow('db down');
        return { claim: null, mode: 'ephemeral' as const };
      });
      const providers = createServerContextFactProviders(
        source({ origin: { topicId: 'tpc_run' } }),
      );

      await expect(providers.findTopic!('tpc_run')).rejects.toThrow('db down');
      await expect(providers.resolveSandboxPersistence!()).resolves.toBeUndefined();
      expect(topicFindById).toHaveBeenCalledTimes(1);
    });

    it('does not share the run topic with a sandbox read in another workspace scope', async () => {
      topicFindById.mockResolvedValue(topicRow('tpc_run'));
      mockResolveSandboxSessionConfig.mockResolvedValue({
        claim: null,
        mode: 'ephemeral' as const,
      });
      const providers = createServerContextFactProviders({
        ctx: { serverDB: {}, userId: 'owner-1', workspaceId: 'ws-1' } as never,
        state: { origin: { topicId: 'tpc_run', workspaceId: 'ws-origin' } } as never,
      });

      await providers.resolveSandboxPersistence!();

      expect(mockResolveSandboxSessionConfig.mock.calls[0][0].topic).toBeUndefined();
      expect(topicFindById).not.toHaveBeenCalled();
    });

    it('shares one user settings read between credentials and uninstalled builtins', async () => {
      getUserSettings.mockResolvedValue({
        market: { accessToken: 't' },
        tool: { uninstalledBuiltinToolsByWorkspace: { 'ws-1': ['lobe-gone'] } },
      });
      credsList.mockResolvedValue({ data: [] });
      const providers = createServerContextFactProviders(source());

      await providers.listCredentials!({ workspaceId: 'ws-1' });
      await expect(providers.listUninstalledBuiltinIds!()).resolves.toEqual(['lobe-gone']);
      expect(getUserSettings).toHaveBeenCalledTimes(1);
    });

    it('reads user settings again for a second request', async () => {
      getUserSettings.mockResolvedValue({
        market: { accessToken: 't' },
        tool: { uninstalledBuiltinTools: ['lobe-personal-gone'] },
      });
      credsList.mockResolvedValue({ data: [] });

      await createServerContextFactProviders(source()).listCredentials!({ workspaceId: 'ws-1' });
      await createServerContextFactProviders(source()).listUninstalledBuiltinIds!();

      expect(getUserSettings).toHaveBeenCalledTimes(2);
    });

    it('keeps settings failure non-fatal for credentials and fatal for builtin lookup', async () => {
      getUserSettings.mockRejectedValue(new Error('db down'));
      credsList.mockResolvedValue({ data: [] });
      const providers = createServerContextFactProviders(source());

      await expect(providers.listCredentials!({ workspaceId: 'ws-1' })).resolves.toEqual([]);
      await expect(providers.listUninstalledBuiltinIds!()).rejects.toThrow('db down');
      expect(getUserSettings).toHaveBeenCalledTimes(1);
    });
  });

  it('reads user info for the user the rules name, defaulting to the run owner', async () => {
    getInfoForAIGeneration.mockResolvedValue({ preferredReplyLanguage: 'ja-JP', userName: 'v' });
    const providers = createServerContextFactProviders(source());

    await expect(providers.getUserInfo!('visitor-1')).resolves.toEqual({
      language: 'ja-JP',
      username: 'v',
    });
    expect(getInfoForAIGeneration).toHaveBeenLastCalledWith(expect.anything(), 'visitor-1');

    await providers.getUserInfo!(undefined);
    expect(getInfoForAIGeneration).toHaveBeenLastCalledWith(expect.anything(), 'owner-1');
  });

  it('unions connected Composio services with the run’s LobeHub skill providers', async () => {
    loadConnectedComposioIds.mockResolvedValue(new Set(['gmail']));
    const providers = createServerContextFactProviders(
      source({
        operationToolSet: {
          sourceMap: {
            'gmail': 'composio',
            'lobehub-skill-x': 'lobehubSkill',
            'weather': 'builtin',
          },
        },
      }),
    );

    const ids = new Set(await providers.listConnectedConnectorIds!('agt_1'));
    expect(ids).toEqual(new Set(['gmail', 'lobehub-skill-x']));
  });

  it('offers every installed custom MCP connector, pinned or not, and nothing else', async () => {
    pluginQuery.mockResolvedValue([
      {
        identifier: 'my-mcp',
        manifest: { meta: { description: 'Local files', title: 'My MCP' } },
        type: 'customPlugin',
      },
      { identifier: 'market-plugin', manifest: { meta: { title: 'Market' } }, type: 'plugin' },
    ]);

    await expect(
      createServerContextFactProviders(source({ operationToolSet: { sourceMap: {} } }))
        .listCustomPlugins!(),
    ).resolves.toEqual([
      { description: 'Local files', identifier: 'my-mcp', name: 'My MCP', type: 'custom' },
    ]);
  });

  // Installs now land only in user_connectors: a connector-only custom MCP
  // must still reach the builder's inventory, once per identifier.
  it('offers custom connectors beside legacy custom plugin rows', async () => {
    connectorQueryPublic.mockResolvedValueOnce([
      { description: 'Repo tools', identifier: 'repo-mcp', name: 'Repo', sourceType: 'custom' },
      { description: null, identifier: 'my-mcp', name: '', sourceType: 'custom' },
      { description: 'Docs', identifier: 'market-mcp', name: 'Docs', sourceType: 'marketplace' },
    ]);
    pluginQuery.mockResolvedValue([
      {
        identifier: 'my-mcp',
        manifest: { meta: { description: 'Stale', title: 'Old title' } },
        type: 'customPlugin',
      },
      { identifier: 'legacy-mcp', manifest: { meta: { title: 'Legacy' } }, type: 'customPlugin' },
    ]);

    await expect(
      createServerContextFactProviders(source({ operationToolSet: { sourceMap: {} } }))
        .listCustomPlugins!(),
    ).resolves.toEqual([
      { description: 'Repo tools', identifier: 'repo-mcp', name: 'Repo', type: 'custom' },
      { description: undefined, identifier: 'my-mcp', name: 'my-mcp', type: 'custom' },
      { description: undefined, identifier: 'legacy-mcp', name: 'Legacy', type: 'custom' },
    ]);
  });

  it('reads the uninstalled builtin list from the scope the run belongs to', async () => {
    getUserSettings.mockResolvedValue({
      tool: {
        uninstalledBuiltinTools: ['lobe-personal-gone'],
        uninstalledBuiltinToolsByWorkspace: { 'ws-1': ['lobe-ws-gone'] },
      },
    });

    await expect(
      createServerContextFactProviders(source({ origin: { workspaceId: 'ws-1' } }))
        .listUninstalledBuiltinIds!(),
    ).resolves.toEqual(['lobe-ws-gone']);
    await expect(
      createServerContextFactProviders({
        ctx: { serverDB: {}, userId: 'owner-1' } as never,
        state: {} as never,
      }).listUninstalledBuiltinIds!(),
    ).resolves.toEqual(['lobe-personal-gone']);
  });

  it('falls back to the default uninstalled seed when the scope was never configured', async () => {
    getUserSettings.mockResolvedValue({
      tool: { uninstalledBuiltinTools: ['lobe-personal-gone'] },
    });

    // A workspace without its own slot gets the seed, never the personal list.
    await expect(
      createServerContextFactProviders(source({ origin: { workspaceId: 'ws-new' } }))
        .listUninstalledBuiltinIds!(),
    ).resolves.toEqual(defaultUninstalledBuiltinTools);

    getUserSettings.mockResolvedValue({});
    await expect(
      createServerContextFactProviders({
        ctx: { serverDB: {}, userId: 'owner-1' } as never,
        state: {} as never,
      }).listUninstalledBuiltinIds!(),
    ).resolves.toEqual(defaultUninstalledBuiltinTools);
    expect(
      defaultUninstalledBuiltinTools.filter((id) => onDemandBuiltinToolIds.includes(id)),
    ).toEqual([]);
  });

  it('returns the app origin and the workspace slug when it resolves', async () => {
    findById.mockResolvedValue({ slug: 'team' });
    const providers = createServerContextFactProviders(source());

    await expect(providers.getWorkspaceContext!(undefined)).resolves.toEqual({
      appUrl: 'https://app.test',
    });
    await expect(providers.getWorkspaceContext!('ws-1')).resolves.toEqual({
      appUrl: 'https://app.test',
      slug: 'team',
    });
    findById.mockResolvedValue({ slug: null });
    await expect(providers.getWorkspaceContext!('ws-1')).resolves.toEqual({
      appUrl: 'https://app.test',
      slug: undefined,
    });
  });

  it('loads Share context documents only from the exact visitor topic scope', async () => {
    getAgentContextDocuments.mockResolvedValue([]);
    const providers = createServerContextFactProviders({
      ctx: {
        agentShareVisitor: {
          agentId: 'agent-1',
          shareId: 'share-1',
          visitorUserId: 'visitor-1',
        },
        serverDB: {},
        topicId: 'topic-fallback',
        userId: 'owner-1',
      } as never,
      state: { origin: { topicId: 'topic-1' } } as never,
    });

    await providers.listAgentDocuments!('agent-1');

    expect(agentDocumentsConstructor).toHaveBeenLastCalledWith(
      expect.anything(),
      'owner-1',
      undefined,
      undefined,
      {
        shareId: 'share-1',
        topicId: 'topic-1',
        type: 'agentShare',
        visitorUserId: 'visitor-1',
      },
    );
  });

  // Documents changed in an earlier turn must not re-render the index at the
  // front of the prompt while the cache is warm, or the whole cached
  // conversation behind it is written to the cache again.
  describe('agent-document index snapshot', () => {
    const reportRow = (contentCharCount: number, updatedAt: string) => ({
      content: '',
      contentCharCount,
      documentId: 'doc-1',
      filename: 'report.md',
      id: 'agent-doc-1',
      policyLoad: 'progressive',
      title: 'Report',
      updatedAt: new Date(updatedAt),
    });
    const alwaysRow = {
      content: 'Always follow the style guide.',
      contentCharCount: 30,
      documentId: 'doc-2',
      filename: 'style.md',
      id: 'agent-doc-2',
      policyLoad: 'always',
      title: 'Style',
      updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    };
    const turn = {
      cacheTtlMs: 5 * 60 * 1000,
      messages: [
        { createdAt: '2026-11-14T10:00:00.000Z', id: 'u1', role: 'user' },
        { createdAt: '2026-11-14T10:00:30.000Z', id: 'a1', role: 'assistant' },
        { createdAt: '2026-11-14T10:02:00.000Z', id: 'u2', role: 'user' },
      ],
    };
    const stored = {
      notes: [],
      rows: [
        {
          contentCharCount: 9400,
          filename: 'report.md',
          id: 'agent-doc-1',
          title: 'Report',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      ],
      takenAt: '2026-11-14T10:00:00.000Z',
    };
    const providersFor = (state: Record<string, unknown>, bindAgentDocumentIndex = vi.fn()) =>
      createServerContextFactProviders({
        ctx: { bindAgentDocumentIndex, serverDB: {}, userId: 'owner-1' } as never,
        documentIndexTurn: turn,
        state: state as never,
      });

    beforeEach(() => {
      getAgentContextDocuments.mockReset();
      redisIndexGet.mockReset();
      redisIndexSet.mockReset();
    });

    it('continues the stored snapshot on a warm turn and notes the edit on the new user message', async () => {
      getAgentContextDocuments.mockResolvedValue([reportRow(14_100, '2026-11-14T10:00:20.000Z')]);
      redisIndexGet.mockResolvedValue(stored);
      const bindAgentDocumentIndex = vi.fn();
      const providers = providersFor({ origin: { topicId: 'topic-1' } }, bindAgentDocumentIndex);

      const [doc] = (await providers.listAgentDocuments!('agent-1'))!;
      const changes = await providers.listAgentDocumentChanges!('agent-1');

      expect(doc).toMatchObject({ contentCharCount: 9400, updatedAt: '2026-05-01T00:00:00.000Z' });
      expect(changes).toEqual({
        u2: [
          {
            contentCharCount: 14_100,
            id: 'agent-doc-1',
            kind: 'edited',
            title: 'Report',
            updatedAt: '2026-11-14T10:00:20.000Z',
          },
        ],
      });
      expect(getAgentContextDocuments).toHaveBeenCalledTimes(1);
      expect(getAgentContextDocuments).toHaveBeenCalledWith('agent-1', {
        excludeProgressive: false,
      });
      expect(redisIndexGet).toHaveBeenCalledWith({
        agentId: 'agent-1',
        threadId: undefined,
        topicId: 'topic-1',
      });
      expect(redisIndexSet).toHaveBeenCalledTimes(1);
      expect(bindAgentDocumentIndex).toHaveBeenCalledWith(redisIndexSet.mock.calls[0][1]);
    });

    it('renders later steps from the pinned snapshot without reading the stored one', async () => {
      // The database answers the narrowed read with the always-loaded documents only.
      getAgentContextDocuments.mockResolvedValue([alwaysRow]);
      const bindAgentDocumentIndex = vi.fn();
      const providers = providersFor(
        { binding: { agentDocumentIndex: stored }, origin: { topicId: 'topic-1' } },
        bindAgentDocumentIndex,
      );

      const docs = (await providers.listAgentDocuments!('agent-1'))!;

      expect(docs).toEqual([
        expect.objectContaining({ content: 'Always follow the style guide.', id: 'agent-doc-2' }),
        expect.objectContaining({ contentCharCount: 9400, id: 'agent-doc-1' }),
      ]);
      expect(getAgentContextDocuments).toHaveBeenCalledWith('agent-1', {
        excludeProgressive: true,
      });
      expect(redisIndexGet).not.toHaveBeenCalled();
      expect(redisIndexSet).not.toHaveBeenCalled();
      expect(bindAgentDocumentIndex).not.toHaveBeenCalled();
    });

    it('reads every document again when a compression retires the pinned snapshot', async () => {
      getAgentContextDocuments.mockResolvedValue([reportRow(14_100, '2026-11-14T10:00:20.000Z')]);
      const bindAgentDocumentIndex = vi.fn();
      const providers = createServerContextFactProviders({
        ctx: { bindAgentDocumentIndex, serverDB: {}, userId: 'owner-1' } as never,
        documentIndexTurn: {
          ...turn,
          messages: [...turn.messages, { id: 'cmp-1', role: 'compressedGroup' }],
        },
        state: {
          binding: { agentDocumentIndex: stored },
          origin: { topicId: 'topic-1' },
        } as never,
      });

      const [doc] = (await providers.listAgentDocuments!('agent-1'))!;

      expect(doc).toMatchObject({ contentCharCount: 14_100 });
      expect(getAgentContextDocuments).toHaveBeenCalledWith('agent-1', {
        excludeProgressive: false,
      });
      expect(bindAgentDocumentIndex).toHaveBeenCalledWith(
        expect.objectContaining({ compressionId: 'cmp-1' }),
      );
    });

    it('renders the live documents when the snapshot cannot be resolved', async () => {
      getAgentContextDocuments.mockResolvedValue([reportRow(14_100, '2026-11-14T10:00:20.000Z')]);
      redisIndexGet.mockRejectedValue(new Error('redis down'));
      const providers = providersFor({ origin: { topicId: 'topic-1' } });

      const [doc] = (await providers.listAgentDocuments!('agent-1'))!;

      expect(doc).toMatchObject({ contentCharCount: 14_100 });
      expect(await providers.listAgentDocumentChanges!('agent-1')).toBeUndefined();
    });

    it('renders the live documents for a host that passes no turn', async () => {
      getAgentContextDocuments.mockResolvedValue([reportRow(14_100, '2026-11-14T10:00:20.000Z')]);
      const providers = createServerContextFactProviders(source());

      const [doc] = (await providers.listAgentDocuments!('agent-1'))!;

      expect(doc).toMatchObject({ contentCharCount: 14_100 });
      expect(redisIndexGet).not.toHaveBeenCalled();
    });
  });

  describe('listEnabledProviders', () => {
    const card = {
      abilities: { functionCall: true, reasoning: true, vision: true },
      displayName: 'DeepSeek V4.1 Flash',
      id: 'deepseek-flash',
      providerId: 'deepseek',
    };
    const model = (over: Record<string, unknown>) => ({
      abilities: {},
      enabled: true,
      id: 'deepseek-flash',
      providerId: 'deepseek',
      type: 'chat',
      ...over,
    });
    const runtimeState = (
      enabledChatAiProviders: { id: string; name: string }[],
      enabledAiModels: unknown[],
    ) => ({
      enabledAiModels,
      enabledAiProviders: enabledChatAiProviders,
      enabledChatAiProviders,
      enabledImageAiProviders: [],
      enabledVideoAiProviders: [],
      runtimeConfig: {},
    });
    const list = () => createServerContextFactProviders(source()).listEnabledProviders!();

    beforeEach(() => {
      getHiddenBuiltinModelsForUser.mockResolvedValue([]);
      loadModels.mockResolvedValue([card]);
    });

    const listAbilities = async (abilities: unknown) => {
      getAiProviderRuntimeState.mockResolvedValue(
        runtimeState([{ id: 'deepseek', name: 'DeepSeek' }], [model({ abilities })]),
      );
      const result = await list();
      return result![0].models[0].abilities;
    };

    it('falls back to the catalog card when the saved abilities are empty', async () => {
      await expect(listAbilities({})).resolves.toMatchObject({ functionCall: true, vision: true });
    });

    it('lets a non-empty saved config replace the card, as the run does', async () => {
      await expect(listAbilities({ functionCall: true, reasoning: true })).resolves.toEqual({
        audio: false,
        functionCall: true,
        reasoning: true,
        video: false,
        vision: false,
      });
    });

    // Regression: the list was built from saved `ai_models` rows alone, so it
    // listed models of disabled providers (an `aihubmix` with no key) and left out
    // LobeHub's default models, which nobody had saved a row for.
    it('lists the enabled chat models of enabled providers in the run workspace', async () => {
      getAiProviderRuntimeState.mockResolvedValue(
        runtimeState(
          [
            { id: 'lobehub', name: 'LobeHub' },
            { id: 'deepseek', name: 'DeepSeek' },
            { id: 'openai', name: 'OpenAI' },
          ],
          [
            model({ id: 'deepseek-flash', providerId: 'lobehub' }),
            model({ id: 'lobe-image', providerId: 'lobehub', type: 'image' }),
            model({ id: 'deepseek-chat', providerId: 'deepseek' }),
            model({ id: 'gpt-image', providerId: 'openai', type: 'image' }),
          ],
        ),
      );

      const result = await list();

      expect(aiInfraArgs).toHaveBeenLastCalledWith(
        expect.anything(),
        'owner-1',
        { lobehub: { enabled: true } },
        'ws-1',
      );
      expect(result!.map((p) => [p.id, p.models.map((m) => m.id)])).toEqual([
        ['lobehub', ['deepseek-flash']],
        ['deepseek', ['deepseek-chat']],
      ]);
    });

    it('hides builtin models the user may not use', async () => {
      getHiddenBuiltinModelsForUser.mockResolvedValue([
        { id: 'deepseek-pro', providerId: 'lobehub' },
      ]);
      getAiProviderRuntimeState.mockResolvedValue(
        runtimeState(
          [{ id: 'lobehub', name: 'LobeHub' }],
          [
            model({ id: 'deepseek-flash', providerId: 'lobehub' }),
            model({ id: 'deepseek-pro', providerId: 'lobehub' }),
          ],
        ),
      );

      const result = await list();

      expect(result![0].models.map((m) => m.id)).toEqual(['deepseek-flash']);
    });
  });

  describe('resolveSandboxPersistence', () => {
    // Regression: this provider read the raw context id while every other fact
    // here is scoped to the run's workspace. On the paths that do not carry it,
    // the topic was looked up in the personal scope and came back missing, so a
    // run with a persistent instance was described to the model as disposable —
    // and the model, told its files would not survive, worked in /tmp.
    it('scopes the lookup to the run workspace, not the raw context', async () => {
      mockResolveSandboxSessionConfig.mockResolvedValueOnce({
        claim: { key: 'ws-org-ws-from-origin', quotaBytes: 1024 },
        cwd: 'lobehub-dev',
        mode: 'persistent',
      } as never);

      const providers = createServerContextFactProviders({
        ctx: { serverDB: {}, topicId: 'tpc_1', userId: 'owner-1' } as never,
        state: { origin: { workspaceId: 'ws-from-origin' } } as never,
      });

      await expect(providers.resolveSandboxPersistence!()).resolves.toEqual({
        cwd: 'lobehub-dev',
        mode: 'persistent',
        workingDir: undefined,
      });
      expect(mockResolveSandboxSessionConfig).toHaveBeenLastCalledWith(
        expect.objectContaining({ topicId: 'tpc_1', workspaceId: 'ws-from-origin' }),
      );
    });

    // The facts are read before every model request, and a credential costs a
    // request to GitHub that nothing here uses.
    it('names the repositories without asking for a credential to clone them', async () => {
      mockResolveSandboxSessionConfig.mockResolvedValueOnce({
        claim: null,
        initialization: {
          environmentId: 'env-1',
          name: 'Hello',
          sources: [
            { path: 'web', ref: 'main', url: 'https://github.com/octocat/Hello-World.git' },
          ],
        },
        mode: 'ephemeral',
      } as never);

      const providers = createServerContextFactProviders({
        ctx: { serverDB: {}, topicId: 'tpc_1', userId: 'owner-1' } as never,
        state: {} as never,
      });

      await expect(providers.resolveSandboxPersistence!()).resolves.toEqual({
        mode: 'ephemeral',
        repositories: [{ folder: 'web', ref: 'main', repository: 'octocat/Hello-World' }],
      });
      expect(mockResolveSandboxSessionConfig).toHaveBeenLastCalledWith(
        expect.objectContaining({ omitCloneCredentials: true }),
      );
    });
  });

  describe('findTopic', () => {
    const topicRow = (id: string) => ({
      agentId: 'agent-1',
      groupId: null,
      historySummary: `summary of ${id}`,
      id,
      senderId: null,
      title: id,
      userId: 'someone-else',
      workspaceId: 'ws-1',
    });

    beforeEach(() => {
      topicFindById.mockReset();
      canViewTopic.mockReset();
      topicFindById.mockImplementation(async (id: string) => topicRow(id));
    });

    it('hides a referenced topic the run user may not view', async () => {
      canViewTopic.mockResolvedValue(false);
      const providers = createServerContextFactProviders(
        source({ origin: { topicId: 'tpc_run' } }),
      );

      await expect(providers.findTopic!('tpc_private')).resolves.toBeNull();
      expect(canViewTopic).toHaveBeenCalledWith(
        { db: {}, userId: 'owner-1', workspaceId: 'ws-1' },
        expect.objectContaining({ id: 'tpc_private' }),
      );
    });

    it('returns a referenced topic the run user may view', async () => {
      canViewTopic.mockResolvedValue(true);
      const providers = createServerContextFactProviders(
        source({ origin: { topicId: 'tpc_run' } }),
      );

      await expect(providers.findTopic!('tpc_shared')).resolves.toMatchObject({
        historySummary: 'summary of tpc_shared',
        id: 'tpc_shared',
      });
    });

    it("reads the run's own topic without another access check", async () => {
      const providers = createServerContextFactProviders(
        source({ origin: { topicId: 'tpc_run' } }),
      );

      await expect(providers.findTopic!('tpc_run')).resolves.toMatchObject({ id: 'tpc_run' });
      expect(canViewTopic).not.toHaveBeenCalled();
    });
  });
});
