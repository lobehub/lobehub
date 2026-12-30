import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { PluginModel } from '@/database/models/plugin';
import { DiscoverService } from '@/server/services/discover';

import { agentManagementRuntime } from '../agentManagement';

const {
  mockCanPerformResourceAction,
  mockDeleteAgent,
  mockGetResourceConfigAccess,
  mockGetResourceMeta,
  mockCountAgents,
  mockCreateAgent,
  mockGetAssistantList,
  mockGetAssistantDetail,
  mockQueryAgents,
  mockExistsById,
  mockGetAgentConfigById,
  mockServiceUpdateConfig,
  mockUpdateAgent,
  mockUpdateConfig,
  mockFindById,
  mockCreatePlugin,
  mockGetMcpList,
  mockGetMcpManifest,
  mockInstallMarketplaceConnector,
  mockQueryConnectorsByIdentifiers,
  mockQueryPlugins,
  mockResolveConnectors,
  mockUpdatePlugin,
} = vi.hoisted(() => ({
  mockCanPerformResourceAction: vi.fn(),
  mockDeleteAgent: vi.fn(),
  mockGetResourceConfigAccess: vi.fn(),
  mockGetResourceMeta: vi.fn(),
  mockCountAgents: vi.fn(),
  mockCreateAgent: vi.fn(),
  mockCreatePlugin: vi.fn(),
  mockFindById: vi.fn(),
  mockGetMcpList: vi.fn(),
  mockGetMcpManifest: vi.fn(),
  mockInstallMarketplaceConnector: vi.fn(),
  mockQueryConnectorsByIdentifiers: vi.fn(),
  mockQueryPlugins: vi.fn(),
  mockResolveConnectors: vi.fn(),
  mockUpdatePlugin: vi.fn(),
  mockExistsById: vi.fn(),
  mockGetAgentConfigById: vi.fn(),
  mockGetAssistantList: vi.fn(),
  mockGetAssistantDetail: vi.fn(),
  mockQueryAgents: vi.fn(),
  mockServiceUpdateConfig: vi.fn(),
  mockUpdateAgent: vi.fn(),
  mockUpdateConfig: vi.fn(),
}));

vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn(function () {
    return { updateAgentConfig: mockServiceUpdateConfig };
  }),
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function () {
    return {
      countAgents: mockCountAgents,
      create: mockCreateAgent,
      delete: mockDeleteAgent,
      existsById: mockExistsById,
      getAgentConfigById: mockGetAgentConfigById,
      queryAgents: mockQueryAgents,
      update: mockUpdateAgent,
      updateConfig: mockUpdateConfig,
    };
  }),
}));

vi.mock('@/server/routers/lambda/_helpers/resourceConfigGuard', () => ({
  getResourceConfigAccess: mockGetResourceConfigAccess,
}));

vi.mock('@/server/services/resourcePermission', () => ({
  canPerformResourceAction: mockCanPerformResourceAction,
  getResourceMeta: mockGetResourceMeta,
}));

vi.mock('@/database/models/plugin', () => ({
  PluginModel: vi.fn(function () {
    return {
      create: mockCreatePlugin,
      findById: mockFindById,
      query: mockQueryPlugins,
      update: mockUpdatePlugin,
    };
  }),
}));

vi.mock('@/database/models/connector', () => ({
  ConnectorModel: vi.fn(function () {
    return {
      queryAvailableForAgent: mockResolveConnectors,
      queryByIdentifiers: mockQueryConnectorsByIdentifiers,
      resolveAll: mockResolveConnectors,
    };
  }),
}));

vi.mock('@/server/services/connector/marketplaceInstall', () => ({
  installMarketplaceMcpConnector: mockInstallMarketplaceConnector,
}));

vi.mock('@/server/services/discover', () => ({
  DiscoverService: vi.fn(function () {
    return {
      getAssistantDetail: mockGetAssistantDetail,
      getAssistantList: mockGetAssistantList,
      // The market's detail of an MCP it does not host
      getMcpDetail: async () => ({}),
      getMcpList: mockGetMcpList,
      getMcpManifest: mockGetMcpManifest,
    };
  }),
}));

const createRuntime = () =>
  agentManagementRuntime.factory({
    serverDB: {} as never,
    toolManifestMap: {},
    userId: 'user-1',
  });

const createWorkspaceRuntime = () =>
  agentManagementRuntime.factory({
    serverDB: {} as never,
    toolManifestMap: {},
    userId: 'user-1',
    workspaceId: 'workspace-1',
  });

const makeAgents = (count: number, startIndex = 0) =>
  Array.from({ length: count }, (_, i) => ({
    avatar: null,
    backgroundColor: null,
    description: null,
    id: `agent-${startIndex + i}`,
    title: `Agent ${startIndex + i}`,
  }));

describe('agentManagementRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExistsById.mockResolvedValue(true);
    mockGetResourceConfigAccess.mockResolvedValue('full');
    mockDeleteAgent.mockResolvedValue({ releasedFiles: [] });
    mockServiceUpdateConfig.mockImplementation((...args) => mockUpdateConfig(...args));
    mockResolveConnectors.mockResolvedValue([]);
    mockQueryConnectorsByIdentifiers.mockResolvedValue([]);
    mockQueryPlugins.mockResolvedValue([]);
    mockGetMcpManifest.mockRejectedValue(new Error('not in marketplace'));
    mockInstallMarketplaceConnector.mockResolvedValue({ status: 'installed' });
  });

  it('does not persist a model change rejected by the shared-agent policy', async () => {
    mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', provider: 'lobehub' });
    mockServiceUpdateConfig.mockRejectedValueOnce(new Error('Shared agent provider is restricted'));
    const result = await createRuntime().updateAgent({
      agentId: 'agent-1',
      config: { model: 'gpt-4o', provider: 'openai' },
    });
    expect(result.success).toBe(false);
    expect(result.content).toContain('Shared agent provider is restricted');
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });

  it('declares the agent management runtime identifier', () => {
    expect(agentManagementRuntime.identifier).toBe('lobe-agent-management');
  });

  it('throws if required server context is missing', () => {
    expect(() => agentManagementRuntime.factory({ toolManifestMap: {} })).toThrow(
      'userId and serverDB are required for Agent Management execution',
    );
  });

  it('scopes agent and plugin models to workspace context', () => {
    createWorkspaceRuntime();

    expect(AgentModel).toHaveBeenCalledWith(expect.anything(), 'user-1', 'workspace-1');
    expect(PluginModel).toHaveBeenCalledWith(expect.anything(), 'user-1', 'workspace-1');
  });

  describe('createAgent', () => {
    const caller = { agentId: 'agt_caller', operationId: 'op_caller' } as any;

    beforeEach(() => mockCreateAgent.mockResolvedValue({ id: 'agt_new' }));

    it('records the calling agent and its run as the creator', async () => {
      await createRuntime().createAgent({ title: 'Child' } as any, caller);

      expect(mockCreateAgent).toHaveBeenCalledWith(expect.anything(), {
        agentId: 'agt_caller',
        operationId: 'op_caller',
      });
    });

    it('defaults the new agent to auto device selection', async () => {
      const result = await createRuntime().createAgent({ title: 'Env test' } as any, caller);

      expect(result.success).toBe(true);
      expect(mockCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({ agencyConfig: { executionTarget: 'auto' }, title: 'Env test' }),
        expect.anything(),
      );
    });

    it('stores the name and the title separately', async () => {
      const result = await createRuntime().createAgent(
        { name: '阿灿', title: '运营增长分析' },
        caller,
      );

      expect(mockCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({ name: '阿灿', title: '运营增长分析' }),
        expect.anything(),
      );
      expect(result.content).toContain('created agent "阿灿"');
    });

    it('leaves a heterogeneous agent to its own runtime', async () => {
      await createRuntime().createAgent({ model: 'claude-code', title: 'CC' } as any, caller);

      expect(mockCreateAgent.mock.calls[0][0]).not.toHaveProperty('agencyConfig');
    });
  });

  describe('existence guard (0-row silent no-op)', () => {
    it('updateAgent fails loudly for an agent that does not exist', async () => {
      mockExistsById.mockResolvedValue(false);

      const result = await createRuntime().updateAgent({
        agentId: 'agent-missing',
        config: { model: 'gpt-4o' },
      });

      expect(result.success).toBe(false);
      expect(result.content).toContain('not found');
      expect(mockServiceUpdateConfig).not.toHaveBeenCalled();
      expect(mockUpdateAgent).not.toHaveBeenCalled();
    });

    it('updateAgent still writes meta once the guard passes', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1' });

      const result = await createRuntime().updateAgent({
        agentId: 'agent-1',
        meta: { title: 'Renamed' },
      });

      expect(result.success).toBe(true);
      expect(mockUpdateAgent).toHaveBeenCalledWith('agent-1', { title: 'Renamed' });
    });

    it('updateAgent writes the character card through the config path', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1' });

      const profile = {
        catchphrase: '先看日志再说话',
        mbti: 'INTJ' as const,
      };

      const result = await createRuntime().updateAgent({ agentId: 'agent-1', profile });

      expect(result.success).toBe(true);
      expect(result.content).toContain('profile');
      expect(mockServiceUpdateConfig).toHaveBeenCalledWith('agent-1', { profile });
    });

    it('updateAgent clears the character card when the profile is empty', async () => {
      const result = await createRuntime().updateAgent({ agentId: 'agent-1', profile: {} });

      expect(result.content).toContain('profile (cleared)');
      expect(mockServiceUpdateConfig).toHaveBeenCalledWith('agent-1', { profile: {} });
    });

    it('updateAgent leaves the character card alone when no profile is sent', async () => {
      await createRuntime().updateAgent({ agentId: 'agent-1', meta: { title: 'Renamed' } });

      expect(mockServiceUpdateConfig).not.toHaveBeenCalled();
    });

    it('updateAgent reads a double-encoded profile and writes nothing for a malformed one', async () => {
      const runtime = createRuntime();

      await runtime.updateAgent({ agentId: 'agent-1', profile: '{"mbti":"INTJ"}' as any });
      expect(mockServiceUpdateConfig).toHaveBeenCalledExactlyOnceWith('agent-1', {
        profile: { mbti: 'INTJ' },
      });

      const result = await runtime.updateAgent({
        agentId: 'agent-1',
        meta: { title: 'Renamed' },
        profile: 'INTJ' as any,
      });
      expect(result.success).toBe(false);
      expect(mockServiceUpdateConfig).toHaveBeenCalledOnce();
      expect(mockUpdateAgent).not.toHaveBeenCalled();
    });

    it('updatePrompt fails loudly for an agent that does not exist', async () => {
      mockExistsById.mockResolvedValue(false);

      const result = await createRuntime().updatePrompt({
        agentId: 'agent-missing',
        prompt: 'new prompt',
      });

      expect(result.success).toBe(false);
      expect(result.content).toContain('not found');
      expect(mockUpdateAgent).not.toHaveBeenCalled();
    });

    it('updatePrompt writes through once the guard passes', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1' });

      const result = await createRuntime().updatePrompt({
        agentId: 'agent-1',
        prompt: 'new prompt',
      });

      expect(result.success).toBe(true);
      expect(mockUpdateAgent).toHaveBeenCalledWith('agent-1', {
        editorData: null,
        systemRole: 'new prompt',
      });
    });
  });

  describe('resource access levels', () => {
    it('does not update an agent the member may only use', async () => {
      mockGetResourceConfigAccess.mockResolvedValue('profile');

      const result = await createWorkspaceRuntime().updateAgent({
        agentId: 'agent-shared',
        config: { model: 'gpt-4o' },
        meta: { title: 'Renamed' },
      });

      expect(result.success).toBe(false);
      expect(result.content).toContain('No permission to edit');
      expect(mockGetResourceConfigAccess).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', workspaceId: 'workspace-1' }),
        'agent',
        'agent-shared',
      );
      expect(mockServiceUpdateConfig).not.toHaveBeenCalled();
      expect(mockUpdateAgent).not.toHaveBeenCalled();
    });

    it('does not rewrite the prompt of an agent the member may only use', async () => {
      mockGetResourceConfigAccess.mockResolvedValue('profile');

      const result = await createWorkspaceRuntime().updatePrompt({
        agentId: 'agent-shared',
        prompt: 'new prompt',
      });

      expect(result.success).toBe(false);
      expect(mockUpdateAgent).not.toHaveBeenCalled();
    });

    it('does not enable tools on an agent the member may only use', async () => {
      mockGetResourceConfigAccess.mockResolvedValue('profile');
      mockGetAgentConfigById.mockResolvedValueOnce({ id: 'agent-shared', plugins: [] });

      const result = await createWorkspaceRuntime().installPlugin({
        agentId: 'agent-shared',
        identifier: 'lobe-web-browsing',
        source: 'official',
      });

      expect(result.success).toBe(false);
      expect(mockUpdateConfig).not.toHaveBeenCalled();
      expect(mockInstallMarketplaceConnector).not.toHaveBeenCalled();
    });

    it('shows only the profile of an agent the member may only use', async () => {
      mockGetResourceConfigAccess.mockResolvedValue('profile');
      mockGetAgentConfigById.mockResolvedValueOnce({
        description: 'Shared helper',
        model: 'gpt-4o',
        plugins: ['lobe-web-browsing'],
        provider: 'openai',
        systemRole: 'Secret instructions',
        title: 'Helper',
      });

      const result = await createWorkspaceRuntime().getAgentDetail({ agentId: 'agent-shared' });

      expect(result.success).toBe(true);
      expect(result.content).toContain('Helper');
      expect(result.content).not.toContain('Secret instructions');
      expect(result.content).not.toContain('lobe-web-browsing');
      expect(result.state.config.systemRole).toBeUndefined();
      expect(result.state.config.plugins).toBeUndefined();
    });

    it('tells the name from the title in the detail', async () => {
      mockGetAgentConfigById.mockResolvedValueOnce({ name: '阿灿', title: '运营增长分析' });

      const result = await createWorkspaceRuntime().getAgentDetail({ agentId: 'agent-1' });

      expect(result.content).toBe('**阿灿**\nTitle (role): 运营增长分析');
      expect(result.state.meta).toMatchObject({ name: '阿灿', title: '运营增长分析' });
    });

    it('returns the character card in the detail', async () => {
      const profile = { catchphrase: '先看日志再说话', mbti: 'INTJ' as const };
      mockGetAgentConfigById.mockResolvedValueOnce({ id: 'agent-1', profile, title: 'Helper' });

      const result = await createWorkspaceRuntime().getAgentDetail({ agentId: 'agent-1' });

      expect(result.state.profile).toEqual(profile);
      expect(result.content).toContain('Character card (profile):');
    });

    it('keeps the full detail for members who may edit the agent', async () => {
      mockGetAgentConfigById.mockResolvedValueOnce({ systemRole: 'Instructions', title: 'Helper' });

      const result = await createWorkspaceRuntime().getAgentDetail({ agentId: 'agent-1' });

      expect(result.content).toContain('Instructions');
    });

    it("does not delete another member's agent", async () => {
      mockGetResourceMeta.mockResolvedValue({
        userId: 'user-2',
        visibility: 'public',
        workspaceId: 'workspace-1',
      });
      mockCanPerformResourceAction.mockResolvedValue(false);

      const result = await createWorkspaceRuntime().deleteAgent({ agentId: 'agent-shared' });

      expect(result.success).toBe(false);
      expect(result.content).toContain('No permission to delete');
      expect(mockCanPerformResourceAction).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'delete', resourceId: 'agent-shared' }),
      );
      expect(mockDeleteAgent).not.toHaveBeenCalled();
    });

    it('deletes an agent the member may delete', async () => {
      mockGetResourceMeta.mockResolvedValue({
        userId: 'user-1',
        visibility: 'public',
        workspaceId: 'workspace-1',
      });
      mockCanPerformResourceAction.mockResolvedValue(true);

      const result = await createWorkspaceRuntime().deleteAgent({ agentId: 'agent-1' });

      expect(result.success).toBe(true);
      expect(mockDeleteAgent).toHaveBeenCalledWith('agent-1', expect.anything());
    });

    it('reports an agent outside the workspace as not found', async () => {
      mockGetResourceMeta.mockResolvedValue(null);

      const result = await createWorkspaceRuntime().deleteAgent({ agentId: 'agent-gone' });

      expect(result.success).toBe(false);
      expect(result.content).toContain('not found');
      expect(mockDeleteAgent).not.toHaveBeenCalled();
    });

    it('deletes without a workspace check outside a workspace', async () => {
      const result = await createRuntime().deleteAgent({ agentId: 'agent-1' });

      expect(result.success).toBe(true);
      expect(mockGetResourceMeta).not.toHaveBeenCalled();
      expect(mockDeleteAgent).toHaveBeenCalled();
    });
  });

  describe('callAgent', () => {
    it('fails when the server sub-agent runner is unavailable', async () => {
      const runtime = createRuntime();

      const result = await runtime.callAgent(
        {
          agentId: 'agent-target',
          instruction: 'Do delegated work',
        },
        { toolManifestMap: {} },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ code: 'AGENT_CALL_UNAVAILABLE' });
    });

    it('returns a deferred tool result and forks the target agent through the sub-agent runner', async () => {
      const run = vi.fn().mockResolvedValue({
        started: true,
        subOperationId: 'op-child',
        threadId: 'thread-child',
      });
      const runtime = createRuntime();

      const result = await runtime.callAgent(
        {
          agentId: 'agent-target',
          instruction: 'Do delegated work',
        },
        {
          subAgent: { run },
          toolManifestMap: {},
        },
      );

      expect(run).toHaveBeenCalledWith({
        agentId: 'agent-target',
        background: false,
        description: 'Call agent agent-target',
        instruction: 'Do delegated work',
        timeout: 1_800_000,
      });
      expect(result).toMatchObject({
        content: '',
        deferred: true,
        success: true,
      });
      expect(result.state).toMatchObject({
        status: 'pending',
        subOperationId: 'op-child',
        targetAgentId: 'agent-target',
        threadId: 'thread-child',
      });
    });

    it('returns a non-deferred failure when the target agent cannot start', async () => {
      const run = vi.fn().mockResolvedValue({
        started: false,
        threadId: '',
      });
      const runtime = createRuntime();

      const result = await runtime.callAgent(
        {
          agentId: 'agent-target',
          instruction: 'Do delegated work',
        },
        {
          subAgent: { run },
          toolManifestMap: {},
        },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({
        code: 'AGENT_CALL_START_FAILED',
      });
      expect(result.deferred).toBeUndefined();
    });

    it('surfaces the underlying start error so the failure is diagnosable', async () => {
      const run = vi.fn().mockResolvedValue({
        error: 'Agent not found: agent-target',
        started: false,
        threadId: '',
      });
      const runtime = createRuntime();

      const result = await runtime.callAgent(
        { agentId: 'agent-target', instruction: 'Do delegated work' },
        { subAgent: { run }, toolManifestMap: {} },
      );

      expect(result.success).toBe(false);
      expect(result.content).toBe(
        'Agent "agent-target" failed to start: Agent not found: agent-target',
      );
      expect(result.error).toMatchObject({
        code: 'AGENT_CALL_START_FAILED',
        message: 'Agent "agent-target" failed to start: Agent not found: agent-target',
      });
    });

    it('rejects nested server callAgent execution', async () => {
      const run = vi.fn();
      const runtime = createRuntime();

      const result = await runtime.callAgent(
        {
          agentId: 'agent-target',
          instruction: 'Do delegated work',
        },
        {
          isSubAgent: true,
          subAgent: { run },
          toolManifestMap: {},
        },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ code: 'NESTED_AGENT_CALL_NOT_ALLOWED' });
      expect(run).not.toHaveBeenCalled();
    });
  });

  describe('searchAgent', () => {
    it('reports the real total and a pagination hint when more agents exist', async () => {
      mockQueryAgents.mockResolvedValue(makeAgents(20));
      mockCountAgents.mockResolvedValue(137);

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ limit: 20, source: 'user' });

      expect(mockQueryAgents).toHaveBeenCalledWith({
        includeInbox: false,
        keyword: undefined,
        limit: 20,
        offset: 0,
      });
      expect(result.success).toBe(true);
      expect(result.content).toContain('Found 137 agents in your workspace, showing 1-20');
      expect(result.content).toContain('call searchAgent with offset=20');
      expect(result.state).toMatchObject({ hasMore: true, offset: 0, totalCount: 137 });
    });

    it('passes offset through and computes the next page hint from it', async () => {
      mockQueryAgents.mockResolvedValue(makeAgents(20, 20));
      mockCountAgents.mockResolvedValue(50);

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ limit: 20, offset: 20, source: 'user' });

      expect(mockQueryAgents).toHaveBeenCalledWith({
        includeInbox: false,
        keyword: undefined,
        limit: 20,
        offset: 20,
      });
      expect(result.content).toContain('Found 50 agents in your workspace, showing 21-40');
      expect(result.content).toContain('call searchAgent with offset=40');
      expect(result.state).toMatchObject({ hasMore: true, offset: 20, totalCount: 50 });
    });

    it('notes when the requested limit is capped', async () => {
      mockQueryAgents.mockResolvedValue(makeAgents(1));
      mockCountAgents.mockResolvedValue(1);

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ limit: 50, source: 'user' });

      expect(mockQueryAgents).toHaveBeenCalledWith({
        includeInbox: false,
        keyword: undefined,
        limit: 20,
        offset: 0,
      });
      expect(result.content).toContain(
        'Requested limit 50 exceeds the maximum of 20; results were capped at 20 per call.',
      );
      expect(result.state).toMatchObject({ hasMore: false });
    });

    it('excludes the inbox from the management search and its total', async () => {
      // This is the CRUD surface: ids it returns can be sent to deleteAgent.
      // The inbox is product-owned and cannot be deleted, so it must not be
      // offered here — and the count has to match the list, or pagination lies.
      mockQueryAgents.mockResolvedValue(makeAgents(1));
      mockCountAgents.mockResolvedValue(1);

      const runtime = createRuntime();
      await runtime.searchAgent({ keyword: 'lobe', source: 'user' });

      expect(mockQueryAgents).toHaveBeenCalledWith({
        includeInbox: false,
        keyword: 'lobe',
        limit: 10,
        offset: 0,
      });
      expect(mockCountAgents).toHaveBeenCalledWith({ includeInbox: false, keyword: 'lobe' });
    });

    it('returns no agents found when nothing matches', async () => {
      mockQueryAgents.mockResolvedValue([]);
      mockCountAgents.mockResolvedValue(0);

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ keyword: 'nonexistent', source: 'user' });

      expect(result.success).toBe(true);
      expect(result.content).toContain('No agents matched');
    });

    it('explains an out-of-range offset instead of claiming no matches', async () => {
      mockQueryAgents.mockResolvedValue([]);
      mockCountAgents.mockResolvedValue(37);

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ offset: 200, source: 'user' });

      expect(result.success).toBe(true);
      expect(result.content).toContain('No agents at offset 200; only 37 match');
    });

    it('surfaces heteroType for heterogeneous workspace agents', async () => {
      mockQueryAgents.mockResolvedValue([
        {
          avatar: null,
          backgroundColor: null,
          description: null,
          heteroType: 'claude-code',
          id: 'agent-cc',
          title: 'CC 2号机',
        },
      ]);
      mockCountAgents.mockResolvedValue(1);

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ source: 'user' });

      expect(result.success).toBe(true);
      expect(result.content).toContain('heteroType="claude-code"');
      expect(result.content).toContain('heterogeneous agents');
      expect(result.state).toMatchObject({
        agents: [expect.objectContaining({ id: 'agent-cc', heteroType: 'claude-code' })],
      });
    });

    it('searches the marketplace without counting workspace agents', async () => {
      mockGetAssistantList.mockResolvedValue({
        items: [{ identifier: 'market-agent-1', title: 'Market Agent' }],
        totalCount: 42,
      });

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ keyword: 'market', source: 'market' });

      expect(mockCountAgents).not.toHaveBeenCalled();
      expect(result.content).toContain('Found 42 agents in the marketplace, showing the first 1');
      expect(result.state).toMatchObject({
        agents: [expect.objectContaining({ id: 'market-agent-1', isMarket: true })],
        totalCount: 42,
      });
    });

    it('combines workspace and marketplace totals for source "all"', async () => {
      mockQueryAgents.mockResolvedValue(makeAgents(1));
      mockCountAgents.mockResolvedValue(30);
      mockGetAssistantList.mockResolvedValue({
        items: [{ identifier: 'market-agent-1', title: 'Market Agent' }],
        totalCount: 12,
      });

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ keyword: 'test' });

      expect(result.content).toContain(
        'Found 30 agents in your workspace and 12 in the marketplace, showing 2',
      );
      // next-page hint should direct the model back to workspace-only pagination
      expect(result.content).toContain('call searchAgent with offset=1 and source="user"');
      expect(result.state).toMatchObject({ hasMore: true, totalCount: 42 });
    });

    it('falls back to item count when marketplace omits totalCount', async () => {
      mockGetAssistantList.mockResolvedValue({
        items: [
          { identifier: 'market-agent-1', title: 'Market Agent' },
          { identifier: 'market-agent-2', title: 'Another Agent' },
        ],
        totalCount: undefined,
      });

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ source: 'market' });

      expect(result.success).toBe(true);
      expect(result.state).toMatchObject({ totalCount: 2 });
    });

    it('handles search failure', async () => {
      mockQueryAgents.mockRejectedValue(new Error('DB unavailable'));
      mockCountAgents.mockResolvedValue(0);

      const runtime = createRuntime();
      const result = await runtime.searchAgent({ source: 'user' });

      expect(result.success).toBe(false);
      expect(result.content).toContain('Failed to search agents');
    });
  });

  // Agent Management could install a market plugin but had no way to find
  // one, so the model either guessed an identifier or gave up.
  describe('searchMarketTools', () => {
    it('searches the MCP marketplace and marks installed plugins', async () => {
      mockGetMcpList.mockResolvedValue({
        items: [
          { author: 'tavily', description: 'Web search', identifier: 'tavily', name: 'Tavily' },
          { description: 'Repos', identifier: 'github', name: 'GitHub' },
        ],
        totalCount: 2,
      });
      mockQueryPlugins.mockResolvedValue([{ identifier: 'github' }]);

      const result = await createRuntime().searchMarketTools({
        category: 'web-search',
        query: 'search',
      });

      expect(mockGetMcpList).toHaveBeenCalledWith({
        category: 'web-search',
        pageSize: 10,
        q: 'search',
      });
      expect(result.success).toBe(true);
      expect(result.content).toContain('- Tavily (tavily): Web search');
      expect(result.content).toContain('- GitHub (github) [installed]: Repos');
      expect(result.state.tools.map((t: any) => [t.identifier, t.installed])).toEqual([
        ['tavily', false],
        ['github', true],
      ]);
    });

    it('marks marketplace MCPs installed as connectors, once their install finished', async () => {
      mockGetMcpList.mockResolvedValue({
        items: [
          { identifier: 'fetch-mcp', name: 'Fetch' },
          { identifier: 'half-mcp', name: 'Half' },
          { identifier: 'custom-mcp', name: 'Custom' },
        ],
        totalCount: 3,
      });
      const connector = {
        mcpConnectionType: 'cloud',
        metadata: { marketplaceInstalled: true },
        sourceType: 'marketplace',
      };
      mockQueryConnectorsByIdentifiers.mockResolvedValue([
        { ...connector, identifier: 'fetch-mcp' },
        // An install still running (or interrupted) is not one yet
        { ...connector, identifier: 'half-mcp', metadata: {} },
        // A custom connector is not this marketplace MCP
        { ...connector, identifier: 'custom-mcp', sourceType: 'custom' },
      ]);

      const result = await createRuntime().searchMarketTools({ query: 'mcp' });

      expect(mockQueryConnectorsByIdentifiers).toHaveBeenCalledWith([
        'fetch-mcp',
        'half-mcp',
        'custom-mcp',
      ]);
      expect(result.content).toContain('- Fetch (fetch-mcp) [installed]');
      expect(result.state.tools.map((t: any) => [t.identifier, t.installed])).toEqual([
        ['fetch-mcp', true],
        ['half-mcp', false],
        ['custom-mcp', false],
      ]);
    });

    it('caps the page size at the advertised max', async () => {
      mockGetMcpList.mockResolvedValue({ items: [], totalCount: 0 });

      const result = await createRuntime().searchMarketTools({ pageSize: 100 });

      expect(mockGetMcpList).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 20 }));
      expect(result).toMatchObject({
        content: 'Found 0 tool(s) in the marketplace.',
        success: true,
      });
    });

    it('reports a marketplace failure as a failed tool call', async () => {
      mockGetMcpList.mockRejectedValue(new Error('unauthorized'));

      const result = await createRuntime().searchMarketTools({ query: 'x' });

      expect(result).toEqual({
        content: 'Failed to search market tools: unauthorized',
        success: false,
      });
    });
  });

  describe('installPlugin', () => {
    it('installs a marketplace MCP as a connector, not a plugin row, and pins it', async () => {
      const manifest = { identifier: 'plugin-b', tools: [{ name: 'run' }] };
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', plugins: ['plugin-a'] });
      mockFindById.mockResolvedValue(undefined);
      mockGetMcpManifest.mockResolvedValue(manifest);
      // The connector the install wrote, as the agent's runs resolve it
      mockResolveConnectors.mockResolvedValue([
        { identifier: 'plugin-b', isEnabled: true, status: 'connected' },
      ]);

      const runtime = createWorkspaceRuntime();
      const result = await runtime.installPlugin({
        agentId: 'agent-1',
        identifier: 'plugin-b',
        source: 'market',
      });

      expect(result.success).toBe(true);
      expect(result.content).toContain('next run');
      expect(mockInstallMarketplaceConnector).toHaveBeenCalledWith(
        { serverDB: {}, userId: 'user-1', workspaceId: 'workspace-1' },
        'plugin-b',
        manifest,
        { readHostedEndpoint: expect.any(Function) },
      );
      expect(mockCreatePlugin).not.toHaveBeenCalled();
      expect(mockUpdatePlugin).not.toHaveBeenCalled();
      expect(mockUpdateConfig).toHaveBeenCalledWith('agent-1', {
        plugins: ['plugin-a', { identifier: 'plugin-b', mode: 'auto' }],
      });
    });

    it('refuses a marketplace MCP the server cannot install and pins nothing', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', plugins: [] });
      mockFindById.mockResolvedValue(undefined);
      mockGetMcpManifest.mockResolvedValue({ identifier: 'local-mcp' });
      mockInstallMarketplaceConnector.mockResolvedValue({
        blocker: 'local-only',
        status: 'blocked',
      });

      const result = await createRuntime().installPlugin({
        agentId: 'agent-1',
        identifier: 'local-mcp',
        source: 'market',
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ type: 'PluginNeedsDesktop' });
      expect(mockUpdateConfig).not.toHaveBeenCalled();
    });

    // Vent msg_f46kelJyavbcB2Xkz9: `adkit` was a custom MCP behind OAuth whose
    // manifest never listed tools; installPlugin reported success while every
    // activateTools call returned "Not found".
    it('refuses an installed plugin whose manifest lists no tools', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', plugins: [] });
      mockFindById.mockResolvedValue({
        identifier: 'adkit',
        manifest: { identifier: 'adkit', type: 'mcp', url: 'https://mcp.adkit.so' },
        type: 'customPlugin',
      });

      const result = await createRuntime().installPlugin({
        agentId: 'agent-1',
        identifier: 'adkit',
        source: 'market',
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ type: 'PluginHasNoTools' });
      expect(result.content).toContain('Connectors');
      expect(mockUpdateConfig).not.toHaveBeenCalled();
    });

    it('writes no bare row for an id the marketplace does not know', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', plugins: [] });
      mockFindById.mockResolvedValue(undefined);

      const result = await createRuntime().installPlugin({
        agentId: 'agent-1',
        identifier: 'adkit-ads-mcp',
        source: 'market',
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ type: 'PluginNotFound' });
      expect(mockInstallMarketplaceConnector).not.toHaveBeenCalled();
      expect(mockCreatePlugin).not.toHaveBeenCalled();
      expect(mockUpdateConfig).not.toHaveBeenCalled();
    });

    it('refuses an official integration that is not connected', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', plugins: [] });
      mockFindById.mockResolvedValue(undefined);

      const result = await createRuntime().installPlugin({
        agentId: 'agent-1',
        identifier: 'gmail',
        source: 'official',
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ type: 'PluginNotConnected' });
      expect(mockUpdateConfig).not.toHaveBeenCalled();
    });

    it('pins a builtin tool without registering a plugin row', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', plugins: [] });

      const result = await createRuntime().installPlugin({
        agentId: 'agent-1',
        identifier: 'lobe-web-browsing',
        source: 'official',
      });

      expect(result.success).toBe(true);
      expect(result.content).not.toContain('next run');
      expect(mockCreatePlugin).not.toHaveBeenCalled();
      expect(mockUpdateConfig).toHaveBeenCalledWith('agent-1', {
        plugins: [{ identifier: 'lobe-web-browsing', mode: 'auto' }],
      });
    });

    it('flips an existing disabled object entry back to pinned in place, without duplicating it', async () => {
      mockGetAgentConfigById.mockResolvedValue({
        id: 'agent-1',
        plugins: ['plugin-a', { identifier: 'plugin-b', mode: 'disabled' }],
      });
      mockFindById.mockResolvedValue({ identifier: 'plugin-b', manifest: { api: [] } });

      const runtime = createRuntime();
      const result = await runtime.installPlugin({ agentId: 'agent-1', identifier: 'plugin-b' });

      expect(result.success).toBe(true);
      expect(mockUpdateConfig).toHaveBeenCalledWith('agent-1', {
        plugins: ['plugin-a', { identifier: 'plugin-b', mode: 'auto' }],
      });
    });

    it('is a no-op write when the identifier is already pinned', async () => {
      mockGetAgentConfigById.mockResolvedValue({
        id: 'agent-1',
        plugins: ['plugin-a', 'plugin-b'],
      });
      mockFindById.mockResolvedValue({ identifier: 'plugin-b', manifest: { api: [] } });

      const runtime = createRuntime();
      const result = await runtime.installPlugin({ agentId: 'agent-1', identifier: 'plugin-b' });

      expect(result.success).toBe(true);
      expect(mockUpdateConfig).not.toHaveBeenCalled();
    });
  });

  // Regression guard: searchAgent surfaces marketplace ids (short codes) that
  // have no local agents row, but getAgentDetail used to report a false
  // "not found" for them on the gateway/Cloud execution path.
  describe('getAgentDetail market fallback', () => {
    it('falls back to marketplace detail for a market-only agent', async () => {
      mockGetAgentConfigById.mockResolvedValue(null);
      mockGetAssistantDetail.mockResolvedValue({
        avatar: '🌐',
        backgroundColor: 'pink',
        config: {
          model: 'gpt-4o',
          openingMessage: 'Hi!',
          openingQuestions: ['Q1'],
          plugins: ['web-browsing', 'search'],
          provider: 'openai',
          systemRole: 'Market prompt',
        },
        description: 'A market agent',
        identifier: 'mkt12345',
        related: [],
        tags: ['ai'],
        title: 'Market Agent',
      });

      const runtime = createRuntime();
      const result = await runtime.getAgentDetail({ agentId: 'mkt12345' });

      expect(mockGetAssistantDetail).toHaveBeenCalledWith({
        identifier: 'mkt12345',
        source: 'new',
      });
      expect(result.success).toBe(true);
      expect(result.content).toContain('Market Agent');
      expect(result.content).toContain('Market prompt');
      expect(result.content).toContain('marketplace agent (read-only)');
      expect(result.state).toMatchObject({
        agentId: 'mkt12345',
        isMarket: true,
        config: expect.objectContaining({ model: 'gpt-4o', systemRole: 'Market prompt' }),
        meta: expect.objectContaining({ title: 'Market Agent' }),
      });
    });

    it('normalizes the object-shaped marketplace model before rendering', async () => {
      mockGetAgentConfigById.mockResolvedValue(null);
      mockGetAssistantDetail.mockResolvedValue({
        avatar: '🌐',
        config: {
          model: { model: 'gpt-4o', parameters: { temperature: 0.6 }, provider: 'openai' },
          plugins: ['web-browsing'],
          systemRole: 'Market prompt',
        },
        description: 'A market agent',
        identifier: 'mktobj1',
        related: [],
        tags: ['ai'],
        title: 'Object Model Agent',
      });

      const runtime = createRuntime();
      const result = await runtime.getAgentDetail({ agentId: 'mktobj1' });

      expect(result.success).toBe(true);
      expect(result.content).toContain('Model: openai/gpt-4o');
      expect(result.content).not.toContain('[object Object]');
      expect(result.state).toMatchObject({
        config: expect.objectContaining({ model: 'gpt-4o', provider: 'openai' }),
      });
    });

    it('still reports not found when the market fallback misses', async () => {
      mockGetAgentConfigById.mockResolvedValue(null);
      mockGetAssistantDetail.mockResolvedValue(undefined);

      const runtime = createRuntime();
      const result = await runtime.getAgentDetail({ agentId: 'ghost-id' });

      expect(result.success).toBe(false);
      expect(result.content).toBe('Agent "ghost-id" not found.');
    });

    it('treats a market lookup failure as best-effort and reports not found', async () => {
      mockGetAgentConfigById.mockResolvedValue(null);
      mockGetAssistantDetail.mockRejectedValue(new Error('network down'));

      const runtime = createRuntime();
      const result = await runtime.getAgentDetail({ agentId: 'offline-id' });

      expect(result.success).toBe(false);
      expect(result.content).toBe('Agent "offline-id" not found.');
    });

    it('does not hit the market for a local agent', async () => {
      mockGetAgentConfigById.mockResolvedValue({ id: 'agent-1', provider: 'lobehub' });

      const runtime = createRuntime();
      const result = await runtime.getAgentDetail({ agentId: 'agent-1' });

      expect(result.success).toBe(true);
      expect(mockGetAssistantDetail).not.toHaveBeenCalled();
    });
  });

  // Regression guard: built without an identity, DiscoverService sends no
  // credentials at all, so every market read from this runtime failed as
  // `unauthorized` while the client-side path — which signs a trusted-client
  // token — kept working.
  describe('market identity', () => {
    it('passes the run identity to DiscoverService', () => {
      createRuntime();

      expect(DiscoverService).toHaveBeenCalledWith({
        userInfo: { userId: 'user-1', workspaceId: undefined },
      });
    });

    it('scopes the market identity to the run workspace', () => {
      createWorkspaceRuntime();

      expect(DiscoverService).toHaveBeenCalledWith({
        userInfo: { userId: 'user-1', workspaceId: 'workspace-1' },
      });
    });
  });
});
