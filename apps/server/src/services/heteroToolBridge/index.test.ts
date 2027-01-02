import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  callConnectorToolById: vi.fn(),
  composioManifests: vi.fn(),
  createToolDispatchFilter: vi.fn(async (_: unknown) => () => true),
  executeTool: vi.fn(),
  getAgentToolPolicy: vi.fn(),
  getAgentVisibility: vi.fn(),
  getRunAgentAccess: vi.fn(),
  queryByConnector: vi.fn(),
  resolveByIdentifiers: vi.fn(),
  resolveRunSettings: vi.fn(),
  resolveTopicWorkspace: vi.fn(),
  resolveToolSets: vi.fn(),
  skillManifests: vi.fn(),
}));

vi.mock('@/server/routers/lambda/aiAgent/guards', () => ({
  resolveHeteroTopicWorkspace: mocks.resolveTopicWorkspace,
}));
vi.mock('@/server/services/aiAgent/pipeline/runSettings', () => ({
  resolveRunSettings: mocks.resolveRunSettings,
}));
vi.mock('@/server/services/aiAgent/runFacts', () => ({ createRunFacts: () => ({}) }));
vi.mock('@/server/featureFlags', () => ({
  getServerFeatureFlagsStateFromRuntimeConfig: async () => ({}),
}));
vi.mock('@lobechat/builtin-tools/featureGates', () => ({ getFeatureDisabledToolIds: () => [] }));
vi.mock('@lobechat/builtin-tools', () => ({
  getUnavailableBuiltinToolIds: (_: unknown, __: unknown, uninstalled: string[]) => uninstalled,
  builtinTools: [
    ...[
      { discoverable: false, identifier: 'agent-signal-review' },
      { identifier: 'lobe-agent' },
      { identifier: 'builtin-user-memory' },
    ].map((tool) => ({
      ...tool,
      manifest: {
        api: [{ description: 'Internal', name: 'run', parameters: {} }],
        identifier: tool.identifier,
        meta: { title: tool.identifier },
      },
    })),
    {
      discoverable: false,
      identifier: 'lobe-channel',
      manifest: {
        api: ['gatherThread', 'stopThread'].map((name) => ({
          description: name,
          name,
          parameters: {},
        })),
        identifier: 'lobe-channel',
        meta: { title: 'Channel' },
      },
      resolveManifest: ({ channelReadOnly }: { channelReadOnly?: boolean }) => ({
        api: (channelReadOnly
          ? ['listChannels', 'listThreads', 'readMessage', 'readMessages']
          : ['gatherThread', 'stopThread']
        ).map((name) => ({ description: name, name, parameters: {} })),
        identifier: 'lobe-channel',
        meta: { title: 'Channel' },
      }),
    },
    {
      identifier: 'builtin-knowledge-base',
      manifest: {
        api: [{ description: 'Search knowledge', name: 'search', parameters: {} }],
        identifier: 'builtin-knowledge-base',
        meta: { title: 'Knowledge Base' },
      },
      title: 'Knowledge Base',
    },
    {
      identifier: 'lobe-local-system',
      manifest: {
        api: [
          {
            description: 'Read a file',
            humanIntervention: {
              dynamic: { default: 'never', policy: 'required', type: 'pathScopeAudit' },
            },
            name: 'readFile',
            parameters: {},
          },
          {
            description: 'Run command',
            humanIntervention: 'required',
            name: 'runCommand',
            parameters: {},
          },
        ],
        identifier: 'lobe-local-system',
        meta: { title: 'Local System' },
      },
      title: 'Local System',
    },
    {
      identifier: 'lobe-cloud-sandbox',
      manifest: {
        api: [
          { description: 'Read sandbox file', name: 'readFile', parameters: {} },
          {
            description: 'Delete files',
            humanIntervention: 'always',
            name: 'deleteFiles',
            parameters: {},
          },
        ],
        identifier: 'lobe-cloud-sandbox',
        meta: { title: 'Cloud Sandbox' },
      },
      title: 'Cloud Sandbox',
    },
  ],
}));
vi.mock('@/server/services/toolExecution/serverRuntimes', () => ({
  hasServerRuntime: () => true,
}));
vi.mock('@/server/services/contextReplay/toolDispatch', () => ({
  createToolDispatchFilter: mocks.createToolDispatchFilter,
}));
vi.mock('@/server/services/toolExecution', () => ({
  ToolExecutionService: class {
    executeTool = mocks.executeTool;
  },
}));
vi.mock('@/server/services/toolExecution/builtin', () => ({ BuiltinToolsExecutor: class {} }));
vi.mock('@/server/services/mcp', () => ({ mcpService: {} }));
vi.mock('@/server/services/connector/exec', () => ({
  callConnectorToolById: mocks.callConnectorToolById,
}));
vi.mock('@/server/services/composio', () => ({
  ComposioService: class {
    getComposioManifests = mocks.composioManifests;
  },
}));
vi.mock('@/server/services/market', () => ({
  MarketService: class {
    getLobehubSkillManifests = mocks.skillManifests;
  },
}));
vi.mock('@/database/models/user', () => ({
  UserModel: class {
    getUserSettings = async () => ({});
  },
}));
vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    existsById = async () => true;
    getAgentToolPolicy = mocks.getAgentToolPolicy;
    getAgentVisibility = mocks.getAgentVisibility;
    getRunAgentAccess = async () =>
      (await mocks.getRunAgentAccess()) ?? {
        answersSomeoneElse: false,
        visibility: await mocks.getAgentVisibility(),
      };
  },
}));
vi.mock('@/database/models/connector', () => ({
  ConnectorModel: class {
    resolveByIdentifiers = mocks.resolveByIdentifiers;
    resolveToolSets = mocks.resolveToolSets;
  },
}));
vi.mock('@/database/models/connectorTool', () => ({
  ConnectorToolModel: class {
    queryAllByConnectorIds = mocks.queryByConnector;
  },
}));
vi.mock('@/database/models/connectorLink', () => ({ ConnectorLinkModel: class {} }));
vi.mock('@/database/models/plugin', () => ({ PluginModel: class {} }));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => ({}) },
}));

const { HeteroToolBridge } = await import('./index');

const run = { agentId: 'agt_1', operationId: 'op_1', topicId: 'tpc_1', userId: 'u_1' };
const bridge = () => new HeteroToolBridge({} as any, run);

const manifest = (identifier: string, api: string) => ({
  api: [{ description: `${api} on ${identifier}`, name: api, parameters: { type: 'object' } }],
  identifier,
  meta: { title: identifier },
});

describe('HeteroToolBridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeTool.mockResolvedValue({ content: 'done', success: true });
    mocks.resolveToolSets.mockResolvedValue([]);
    mocks.composioManifests.mockResolvedValue([]);
    mocks.skillManifests.mockResolvedValue([]);
    mocks.getAgentVisibility.mockResolvedValue('private');
    mocks.resolveByIdentifiers.mockResolvedValue([]);
    mocks.getAgentToolPolicy.mockResolvedValue({ chatConfig: {}, plugins: [] });
    mocks.resolveRunSettings.mockResolvedValue({
      globalMemoryEnabled: true,
      uninstalledBuiltinIds: [],
    });
    mocks.queryByConnector.mockResolvedValue([]);
  });

  it('keeps a Composio or LobeHub Skill tool the user set to need approval out of reach', async () => {
    // The raw manifests carry no stored permissions; without them `needs_approval` ran unasked.
    mocks.skillManifests.mockResolvedValue([
      {
        ...manifest('github', 'list_issues'),
        api: [
          { description: 'List issues', name: 'list_issues', parameters: {} },
          { description: 'Merge a pull request', name: 'merge_pull_request', parameters: {} },
        ],
      },
    ]);
    mocks.resolveByIdentifiers.mockResolvedValue([{ id: 'c_gh', identifier: 'github' }]);
    mocks.queryByConnector.mockResolvedValue([
      { metadata: null, permission: 'auto', toolName: 'list_issues', userConnectorId: 'c_gh' },
      {
        metadata: null,
        permission: 'needs_approval',
        toolName: 'merge_pull_request',
        userConnectorId: 'c_gh',
      },
    ]);

    const result = await bridge().search({ category: 'github' });
    expect(result).toEqual({
      kind: 'tools',
      tools: [expect.objectContaining({ api: 'list_issues' })],
      total: 1,
    });
    await expect(
      bridge().exec({ api: 'merge_pull_request', arguments: {}, identifier: 'github' }),
    ).rejects.toThrow();
    expect(mocks.executeTool).not.toHaveBeenCalled();
  });

  it('offers the Channel tool to a run that answers in a Channel, and to no other', async () => {
    const inChannel = new HeteroToolBridge({} as any, { ...run, channel: true });
    mocks.executeTool.mockResolvedValue({ content: 'moved', success: true });
    const call = { api: 'gatherThread', arguments: { title: 'Plan' }, identifier: 'lobe-channel' };

    expect(await inChannel.search({ category: 'lobe-channel' })).toMatchObject({
      // Only what the run's Channel guide explains.
      tools: [{ api: 'gatherThread' }],
    });
    expect(await inChannel.exec(call)).toMatchObject({ content: 'moved', success: true });
    expect(mocks.executeTool).toHaveBeenLastCalledWith(
      expect.objectContaining({ apiName: 'gatherThread', id: expect.any(String) }),
      expect.objectContaining({ operationId: 'op_1' }),
    );
    await expect(inChannel.exec({ ...call, api: 'stopThread' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // Also where the agent is limited to a custom tool set.
    expect(mocks.createToolDispatchFilter).toHaveBeenLastCalledWith(
      expect.objectContaining({ grantedToolIds: ['lobe-channel'] }),
    );
    // Other internal tools stay out.
    await expect(inChannel.search({ category: 'agent-signal-review' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    await expect(bridge().search({ category: 'lobe-channel' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(bridge().exec(call)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('gives a Task run the reads of Channels, and nothing that writes', async () => {
    const task = new HeteroToolBridge({} as any, { ...run, channelRead: true });
    mocks.executeTool.mockResolvedValue({ content: '{}', success: true });
    expect(await task.search({ category: 'lobe-channel' })).toMatchObject({
      tools: ['listChannels', 'listThreads', 'readMessage', 'readMessages'].map((api) => ({ api })),
    });
    const call = { arguments: { channelId: 'chn_1' }, identifier: 'lobe-channel' };
    expect(await task.exec({ ...call, api: 'readMessages' })).toMatchObject({ success: true });
    for (const api of ['gatherThread', 'postMessage', 'addReaction'])
      await expect(task.exec({ ...call, api })).rejects.toThrow();
  });

  it('runs a builtin with the agent visibility native dispatch passes', async () => {
    // A public agent must not reach the caller's private knowledge or documents.
    mocks.getAgentVisibility.mockResolvedValue('public');

    await bridge().exec({
      api: 'search',
      arguments: { q: 'x' },
      identifier: 'builtin-knowledge-base',
    });

    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'builtin-knowledge-base', source: 'builtin' }),
      expect.objectContaining({ agentId: 'agt_1', agentVisibility: 'public' }),
    );
  });

  it('tells tools when a private agent answers someone else', async () => {
    mocks.getRunAgentAccess.mockResolvedValueOnce({
      answersSomeoneElse: true,
      visibility: 'public',
    });
    await bridge().exec({
      api: 'search',
      arguments: { q: 'x' },
      identifier: 'builtin-knowledge-base',
    });
    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentVisibility: 'public', answersSomeoneElse: true }),
    );
  });

  it('hands on the pictures a tool returns beside its text', async () => {
    // Regression: only the text came back, so an external agent that asked to see a file was told
    // "Pictures of …" and saw none.
    mocks.executeTool.mockResolvedValue({
      content: 'Pictures of 2 pages',
      state: {
        images: [
          { fileId: 'file_1', mediaType: 'image/jpeg', url: 'https://lobehub.com/f/file_1' },
          { fileId: 'file_2' },
        ],
        title: 'Report',
      },
      success: true,
    });

    await expect(
      bridge().exec({ api: 'search', identifier: 'builtin-knowledge-base' }),
    ).resolves.toEqual({
      content: 'Pictures of 2 pages',
      images: [{ url: 'https://lobehub.com/f/file_1' }],
      success: true,
    });
  });

  it('bills a builtin call to the agent at the root of the run tree', async () => {
    // Image, video and memory embedding runtimes stamp it on their spend, which an agent's
    // budget and per-agent usage read.
    await new HeteroToolBridge({} as any, { ...run, billingAgentId: 'agt_root' }).exec({
      api: 'search',
      arguments: { q: 'x' },
      identifier: 'builtin-knowledge-base',
    });

    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentId: 'agt_1', billingAgentId: 'agt_root' }),
    );
  });

  it('runs a Composio app through the builtin executor, not the MCP connector path', async () => {
    // A Composio connector has no MCP endpoint; the MCP path fails with "no MCP server URL".
    mocks.resolveToolSets.mockResolvedValue([
      {
        id: 'c1',
        identifier: 'gmail',
        isEnabled: true,
        mcpServerUrl: null,
        name: 'Gmail',
        status: 'connected',
        toolIdentifier: 'gmail',
      },
    ]);
    mocks.composioManifests.mockResolvedValue([manifest('gmail', 'GMAIL_SEND_EMAIL')]);

    const result = await bridge().exec({
      api: 'GMAIL_SEND_EMAIL',
      arguments: {},
      identifier: 'gmail',
    });

    expect(result).toEqual({ content: 'done', success: true });
    expect(mocks.callConnectorToolById).not.toHaveBeenCalled();
    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        apiName: 'GMAIL_SEND_EMAIL',
        identifier: 'gmail',
        source: 'composio',
      }),
      expect.objectContaining({ toolManifestMap: { gmail: expect.anything() } }),
    );
  });

  it('lists a user-defined MCP only once the agent turned it on', async () => {
    mocks.resolveToolSets.mockResolvedValue([
      {
        id: 'c1',
        identifier: 'my-mcp',
        isEnabled: true,
        mcpServerUrl: 'https://mcp.example.com',
        name: 'My MCP',
        sourceType: 'custom',
        status: 'connected',
        toolIdentifier: 'my-mcp',
      },
    ]);
    mocks.queryByConnector.mockResolvedValue([
      { permission: 'auto', toolName: 'ping', userConnectorId: 'c1' },
    ]);
    const listed = async () =>
      ((await bridge().search({})) as { categories: { identifier: string }[] }).categories.map(
        (category) => category.identifier,
      );

    expect(await listed()).not.toContain('my-mcp');

    mocks.getAgentToolPolicy.mockResolvedValue({
      chatConfig: {},
      plugins: [{ identifier: 'my-mcp', mode: 'auto' }],
    });
    expect(await listed()).toContain('my-mcp');
  });

  it('lists a pre-cutoff user-defined MCP for a pre-cutoff agent by default', async () => {
    mocks.resolveToolSets.mockResolvedValue([
      {
        createdAt: new Date('2026-11-20T00:00:00Z'),
        id: 'c1',
        identifier: 'legacy-mcp',
        isEnabled: true,
        mcpServerUrl: 'https://mcp.example.com',
        name: 'Legacy MCP',
        sourceType: 'custom',
        status: 'connected',
        toolIdentifier: 'legacy-mcp',
      },
      {
        createdAt: new Date('2026-12-07T00:00:00Z'),
        id: 'c2',
        identifier: 'new-mcp',
        isEnabled: true,
        mcpServerUrl: 'https://mcp2.example.com',
        name: 'New MCP',
        sourceType: 'custom',
        status: 'connected',
        toolIdentifier: 'new-mcp',
      },
    ]);
    mocks.queryByConnector.mockResolvedValue([
      { permission: 'auto', toolName: 'ping', userConnectorId: 'c1' },
      { permission: 'auto', toolName: 'pong', userConnectorId: 'c2' },
    ]);
    mocks.getAgentToolPolicy.mockResolvedValue({
      chatConfig: {},
      createdAt: new Date('2026-11-25T00:00:00Z'),
      plugins: [],
    });

    const ids = (
      (await bridge().search({})) as { categories: { identifier: string }[] }
    ).categories.map((category) => category.identifier);
    expect(ids).toContain('legacy-mcp');
    expect(ids).not.toContain('new-mcp');
  });

  it('runs a LobeHub Skill (e.g. GitHub) through the builtin executor', async () => {
    mocks.skillManifests.mockResolvedValue([manifest('github', 'list_issues')]);

    await bridge().exec({ api: 'list_issues', arguments: {}, identifier: 'github' });

    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'github', source: 'lobehubSkill' }),
      expect.anything(),
    );
  });

  it('lists Composio and LobeHub Skill apps as connector categories', async () => {
    mocks.composioManifests.mockResolvedValue([manifest('gmail', 'GMAIL_SEND_EMAIL')]);
    mocks.skillManifests.mockResolvedValue([manifest('github', 'list_issues')]);

    const result = await bridge().search({});

    expect(result).toEqual({
      categories: expect.arrayContaining([
        expect.objectContaining({ identifier: 'gmail', source: 'connector' }),
        expect.objectContaining({ identifier: 'github', source: 'connector' }),
        expect.objectContaining({ identifier: 'builtin-knowledge-base', source: 'builtin' }),
      ]),
      kind: 'categories',
    });
  });

  it('keeps the agent’s read-only memory permission', async () => {
    mocks.getAgentToolPolicy.mockResolvedValue({
      chatConfig: { memory: { toolPermission: 'read-only' } },
      plugins: [],
    });
    await bridge().exec({ api: 'run', identifier: 'builtin-user-memory' });
    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ memoryToolPermission: 'read-only' }),
    );
  });

  it.each([
    ['memory is off', { globalMemoryEnabled: false, uninstalledBuiltinIds: [] }],
    [
      'the tool is uninstalled',
      { globalMemoryEnabled: true, uninstalledBuiltinIds: ['builtin-user-memory'] },
    ],
  ])('refuses the memory tool when %s', async (_, settings) => {
    mocks.resolveRunSettings.mockResolvedValue(settings);
    await expect(bridge().exec({ api: 'run', identifier: 'builtin-user-memory' })).rejects.toThrow(
      'not available',
    );
    expect(mocks.executeTool).not.toHaveBeenCalled();
  });

  it.each(['agent-signal-review', 'lobe-agent'])(
    'neither lists nor runs %s, which only a native run can host',
    async (identifier) => {
      const result = await bridge().search({});
      expect(result).toMatchObject({ kind: 'categories' });
      expect(JSON.stringify(result)).not.toContain(identifier);
      await expect(bridge().exec({ api: 'run', identifier })).rejects.toThrow('not available');
      expect(mocks.executeTool).not.toHaveBeenCalled();
    },
  );
});

describe('HeteroToolBridge.resolveRun', () => {
  const dbWith = (rows: unknown[]) =>
    ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }) }) as any;
  /** Answers each lookup in turn: the operation first, then its parents up the run tree. */
  const dbWithRows = (...rows: unknown[][]) => {
    let next = 0;
    return {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => rows[next++] ?? [] }) }),
      }),
    } as any;
  };
  const operation = {
    agentId: 'agt_1',
    status: 'running',
    topicId: 'tpc_1',
    trigger: 'chat',
    userId: 'u_1',
    workspaceId: null,
  };
  const unrecorded = {
    operationId: 'op_local',
    unrecordedRun: { agentId: 'agt_1', topicId: 'tpc_1' },
    userId: 'u_1',
  };

  it('scopes an unrecorded desktop run to its topic’s workspace', async () => {
    mocks.resolveTopicWorkspace.mockResolvedValue('ws_1');
    await expect(HeteroToolBridge.resolveRun(dbWith([]), unrecorded)).resolves.toMatchObject({
      agentId: 'agt_1',
      workspaceId: 'ws_1',
    });
  });

  it('refuses an unrecorded run in a topic outside the user’s scope', async () => {
    mocks.resolveTopicWorkspace.mockRejectedValue(new Error('Topic is outside the caller scope'));
    await expect(HeteroToolBridge.resolveRun(dbWith([]), unrecorded)).rejects.toThrow(
      'outside the caller scope',
    );
  });

  it('bills a root run to its own agent, and never trusts the agent a desktop run names', async () => {
    await expect(
      HeteroToolBridge.resolveRun(dbWith([{ ...operation, parentOperationId: null }]), {
        operationId: 'op_1',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ billingAgentId: 'agt_1' });

    mocks.resolveTopicWorkspace.mockResolvedValue(undefined);
    const desktop = await HeteroToolBridge.resolveRun(dbWith([]), unrecorded);
    expect(desktop.agentId).toBe('agt_1');
    expect(desktop.billingAgentId).toBeUndefined();
  });

  it('bills a child run to the agent the user started, up the run tree', async () => {
    const params = { operationId: 'op_child', userId: 'u_1' };
    const child = { ...operation, agentId: 'agt_member', parentOperationId: 'op_mid' };
    const mid = {
      agentId: 'agt_sub',
      parentOperationId: 'op_root',
      topicId: 'tpc_1',
      userId: 'u_1',
    };
    const root = { agentId: 'agt_root', parentOperationId: null, topicId: 'tpc_1', userId: 'u_1' };

    await expect(
      HeteroToolBridge.resolveRun(dbWithRows([child], [mid], [root]), params),
    ).resolves.toMatchObject({ agentId: 'agt_member', billingAgentId: 'agt_root' });

    // A parent on another topic or of another user is not this run's spawner, and a parent
    // that is gone leaves the root unknown: nothing is guessed.
    for (const parents of [
      [[{ ...root, topicId: 'tpc_other' }]],
      [[{ ...root, userId: 'u_other' }]],
      [[mid], []],
    ]) {
      const result = await HeteroToolBridge.resolveRun(dbWithRows([child], ...parents), params);
      expect(result.agentId).toBe('agt_member');
      expect(result.billingAgentId).toBeUndefined();
    }
  });

  it('follows a deep sub-agent chain to its root, and stops only past the bound', async () => {
    const params = { operationId: 'op_child', userId: 'u_1' };
    const child = { ...operation, agentId: 'agt_leaf', parentOperationId: 'op_0' };
    const chain = (depth: number) => [
      ...Array.from({ length: depth - 1 }, (_, i) => [
        { agentId: `agt_${i}`, parentOperationId: `op_${i + 1}`, topicId: 'tpc_1', userId: 'u_1' },
      ]),
      [{ agentId: 'agt_root', parentOperationId: null, topicId: 'tpc_1', userId: 'u_1' }],
    ];

    await expect(
      HeteroToolBridge.resolveRun(dbWithRows([child], ...chain(12)), params),
    ).resolves.toMatchObject({ billingAgentId: 'agt_root' });
    await expect(
      HeteroToolBridge.resolveRun(dbWithRows([child], ...chain(32)), params),
    ).resolves.toMatchObject({ billingAgentId: 'agt_root' });

    const tooDeep = await HeteroToolBridge.resolveRun(dbWithRows([child], ...chain(33)), params);
    expect(tooDeep.billingAgentId).toBeUndefined();
  });

  it('refuses an eval run, which must not reach the user’s real memory', async () => {
    await expect(
      HeteroToolBridge.resolveRun(dbWith([{ ...operation, trigger: 'eval' }]), {
        operationId: 'op_1',
        userId: 'u_1',
      }),
    ).rejects.toThrow('eval runs');
  });

  it('knows a run that answers in a Channel from its operation', async () => {
    const resolve = (trigger: string) =>
      HeteroToolBridge.resolveRun(dbWith([{ ...operation, trigger }]), {
        operationId: 'op_1',
        userId: 'u_1',
      });
    expect(await resolve('channel')).toMatchObject({ channel: true });
    expect(await resolve('chat')).toMatchObject({ channel: false });
  });

  it('knows a run its Task started from the operation', async () => {
    const resolve = async (row: object) =>
      (
        await HeteroToolBridge.resolveRun(dbWith([{ ...operation, ...row }]), {
          operationId: 'op_1',
          userId: 'u_1',
        })
      ).channelRead;
    expect(await resolve({ taskId: 'task_1', trigger: 'task' })).toBe(true);
    expect(await resolve({ taskId: 'task_1', trigger: 'chat' })).toBe(false);
    expect(await resolve({ taskId: null, trigger: 'chat' })).toBe(false);
  });

  it('refuses a bot run, whose sender may not be the owner', async () => {
    const params = { operationId: 'op_1', userId: 'u_1' };
    await expect(
      HeteroToolBridge.resolveRun(dbWith([{ ...operation, trigger: 'bot' }]), params),
    ).rejects.toThrow('bot conversations');
    await expect(HeteroToolBridge.resolveRun(dbWith([operation]), params)).resolves.toMatchObject({
      agentId: 'agt_1',
    });
  });

  it('reads authoritative heteroHand metadata from the operation row', async () => {
    const resolved = await HeteroToolBridge.resolveRun(
      dbWith([
        {
          ...operation,
          metadata: {
            heteroHand: {
              deviceId: 'dev_hand_1',
              localSandbox: true,
              mode: 'local-system',
              workingDirectory: '/Users/dev/repo',
            },
          },
        },
      ]),
      { operationId: 'op_1', userId: 'u_1' },
    );
    expect(resolved.hand).toEqual({
      deviceId: 'dev_hand_1',
      localSandbox: true,
      mode: 'local-system',
      workingDirectory: '/Users/dev/repo',
    });
  });
});

describe('HeteroToolBridge Brain-Hand execution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeTool.mockResolvedValue({ content: 'ok', success: true });
    mocks.getAgentVisibility.mockResolvedValue('private');
    mocks.getAgentToolPolicy.mockResolvedValue({ chatConfig: {}, plugins: [] });
    mocks.resolveRunSettings.mockResolvedValue({
      globalMemoryEnabled: true,
      uninstalledBuiltinIds: [],
    });
  });

  it('keeps local-system and cloud-sandbox forbidden when the run has no hand target', async () => {
    await expect(
      bridge().exec({
        api: 'readFile',
        arguments: { path: '/etc/hosts' },
        identifier: 'lobe-local-system',
      }),
    ).rejects.toThrow('not available');
    await expect(
      bridge().exec({
        api: 'readFile',
        arguments: { path: '/workspace/a.txt' },
        identifier: 'lobe-cloud-sandbox',
      }),
    ).rejects.toThrow('not available');
  });

  it('authorizes local-system hand APIs with the server-recorded device and cwd, and still blocks cloud-sandbox', async () => {
    const handBridge = new HeteroToolBridge({} as any, {
      ...run,
      hand: {
        deviceId: 'dev_mac_1',
        localSandbox: true,
        localSandboxNetwork: false,
        mode: 'local-system',
        workingDirectory: '/Users/alice/app',
      },
    });

    const result = await handBridge.exec({
      api: 'runCommand',
      arguments: { command: 'ls', description: 'List files' },
      identifier: 'lobe-local-system',
    });
    expect(result).toEqual({ content: 'ok', success: true });
    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({ apiName: 'runCommand', identifier: 'lobe-local-system' }),
      expect.objectContaining({
        activeDeviceId: 'dev_mac_1',
        activeDeviceScope: 'personal',
        localSandbox: true,
        localSandboxNetwork: false,
        workingDirectory: '/Users/alice/app',
      }),
    );

    await expect(
      handBridge.exec({
        api: 'readFile',
        arguments: { path: '/workspace/a' },
        identifier: 'lobe-cloud-sandbox',
      }),
    ).rejects.toThrow('not available');
  });

  it('authorizes cloud-sandbox hand APIs but keeps deleteFiles and local-system blocked', async () => {
    const sandboxBridge = new HeteroToolBridge({} as any, {
      ...run,
      hand: { mode: 'cloud-sandbox' },
    });

    await expect(
      sandboxBridge.exec({
        api: 'readFile',
        arguments: { path: '/workspace/main.py' },
        identifier: 'lobe-cloud-sandbox',
      }),
    ).resolves.toEqual({ content: 'ok', success: true });

    await expect(
      sandboxBridge.exec({
        api: 'deleteFiles',
        arguments: { paths: ['/workspace/main.py'] },
        identifier: 'lobe-cloud-sandbox',
      }),
    ).rejects.toThrow('not available');

    await expect(
      sandboxBridge.exec({
        api: 'readFile',
        arguments: { path: '/etc/hosts' },
        identifier: 'lobe-local-system',
      }),
    ).rejects.toThrow('not available');
  });
});
