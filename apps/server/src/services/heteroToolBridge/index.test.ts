import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  callConnectorToolById: vi.fn(),
  composioManifests: vi.fn(),
  executeTool: vi.fn(),
  getAgentVisibility: vi.fn(),
  queryByConnector: vi.fn(),
  resolveByIdentifiers: vi.fn(),
  resolveToolSets: vi.fn(),
  skillManifests: vi.fn(),
}));

vi.mock('@lobechat/builtin-tools', () => ({
  builtinTools: [
    {
      identifier: 'lobe-knowledge-base',
      manifest: {
        api: [{ description: 'Search knowledge', name: 'search', parameters: {} }],
        identifier: 'lobe-knowledge-base',
        meta: { title: 'Knowledge Base' },
      },
      title: 'Knowledge Base',
    },
  ],
}));
vi.mock('@/server/services/toolExecution/serverRuntimes', () => ({
  hasServerRuntime: () => true,
}));
vi.mock('@/server/services/contextReplay/toolDispatch', () => ({
  createToolDispatchFilter: async () => () => true,
}));
vi.mock('@/server/services/toolExecution', () => ({
  ToolExecutionService: class {
    executeTool = mocks.executeTool;
  },
}));
vi.mock('@/server/services/toolExecution/builtin', () => ({ BuiltinToolsExecutor: class {} }));
vi.mock('@/server/services/mcp', () => ({ mcpService: {} }));
vi.mock('@/server/services/mcp/featureGate', () => ({ isMcpAppsEnabled: async () => false }));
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
    getAgentVisibility = mocks.getAgentVisibility;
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

  it('runs a builtin with the agent visibility native dispatch passes', async () => {
    // A public agent must not reach the caller's private knowledge or documents.
    mocks.getAgentVisibility.mockResolvedValue('public');

    await bridge().exec({
      api: 'search',
      arguments: { q: 'x' },
      identifier: 'lobe-knowledge-base',
    });

    expect(mocks.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'lobe-knowledge-base', source: 'builtin' }),
      expect.objectContaining({ agentId: 'agt_1', agentVisibility: 'public' }),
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
        expect.objectContaining({ identifier: 'lobe-knowledge-base', source: 'builtin' }),
      ]),
      kind: 'categories',
    });
  });
});
