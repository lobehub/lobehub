import type { ToolAfterCallContext } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentManagementExecutor } from './executor';
import { AgentManagementApiName, AgentManagementIdentifier } from './types';

const { refreshAgentConfig, refreshAgentList, updateAgentConfig } = vi.hoisted(() => ({
  refreshAgentConfig: vi.fn().mockResolvedValue(undefined),
  refreshAgentList: vi.fn().mockResolvedValue(undefined),
  updateAgentConfig: vi.fn().mockResolvedValue({ content: '', success: true }),
}));

vi.mock('@lobechat/agent-manager-runtime', () => ({
  AgentManagerRuntime: vi.fn(function () {
    return { updateAgentConfig };
  }),
}));
vi.mock('@/services/agent', () => ({ agentService: {} }));
vi.mock('@/services/discover', () => ({ discoverService: {} }));
vi.mock('@/store/agent', () => ({
  getAgentStoreState: () => ({ internal_refreshAgentConfig: refreshAgentConfig }),
  useAgentStore: {},
}));
vi.mock('@/store/agent/selectors', () => ({ agentSelectors: {} }));
vi.mock('@/store/chat', () => ({ useChatStore: {} }));
vi.mock('@/store/chat/slices/agentRun/actions/dispatch/nonHeteroSubAgentDispatcher', () => ({
  dispatchNonHeteroSubAgent: vi.fn(),
}));
vi.mock('@/store/chat/slices/message/selectors', () => ({ dbMessageSelectors: {} }));
vi.mock('@/store/chat/utils/messageMapKey', () => ({ messageMapKey: vi.fn() }));
vi.mock('@/store/home', () => ({ getHomeStoreState: () => ({ refreshAgentList }) }));

const serverResult = (
  apiName: string,
  { params = { agentId: 'target-agent' }, success = true } = {} as {
    params?: unknown;
    success?: boolean;
  },
): ToolAfterCallContext => ({
  agentId: 'calling-agent',
  apiName,
  identifier: AgentManagementIdentifier,
  params,
  // What the server runtime returns for `updatePrompt`: no agent id in the state.
  result: { content: '', state: { newPrompt: 'v2', success: true }, success },
});

describe('AgentManagementExecutor.updateAgent', () => {
  it('passes the character card on to the client runtime', async () => {
    const profile = { mbti: 'INTJ' as const };

    await agentManagementExecutor.updateAgent({ agentId: 'target-agent', profile });

    expect(updateAgentConfig).toHaveBeenCalledWith(
      'target-agent',
      expect.objectContaining({ profile }),
    );
  });
});

describe('AgentManagementExecutor.onAfterCall', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    AgentManagementApiName.updatePrompt,
    AgentManagementApiName.updateAgent,
    AgentManagementApiName.installPlugin,
  ])('re-reads the agent that %s changed on the server', async (apiName) => {
    await agentManagementExecutor.onAfterCall(serverResult(apiName));

    expect(refreshAgentConfig).toHaveBeenCalledExactlyOnceWith('target-agent');
  });

  it.each([
    AgentManagementApiName.createAgent,
    AgentManagementApiName.deleteAgent,
    AgentManagementApiName.duplicateAgent,
    AgentManagementApiName.updateAgent,
  ])('re-reads the agent lists after %s, which changes a row there', async (apiName) => {
    await agentManagementExecutor.onAfterCall(serverResult(apiName));

    expect(refreshAgentList).toHaveBeenCalledOnce();
  });

  it('leaves the agent lists alone when only the instruction changed', async () => {
    await agentManagementExecutor.onAfterCall(serverResult(AgentManagementApiName.updatePrompt));

    expect(refreshAgentList).not.toHaveBeenCalled();
  });

  it('refreshes nothing after a failed write, a read, or a call without a target', async () => {
    await agentManagementExecutor.onAfterCall(
      serverResult(AgentManagementApiName.updateAgent, { success: false }),
    );
    await agentManagementExecutor.onAfterCall(serverResult(AgentManagementApiName.getAgentDetail));
    await agentManagementExecutor.onAfterCall(
      serverResult(AgentManagementApiName.updatePrompt, { params: {} }),
    );

    expect(refreshAgentConfig).not.toHaveBeenCalled();
    expect(refreshAgentList).not.toHaveBeenCalled();
  });
});
