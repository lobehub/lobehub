import * as agentRuntime from '@lobechat/agent-runtime';
import type { UIChatMessage } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { workService } from '@/services/work';
import { useAgentStore } from '@/store/agent';
import { useAiInfraStore } from '@/store/aiInfra';
import { useChatStore } from '@/store/chat/store';

import { TEST_CONTENT, TEST_IDS } from '../../../__tests__/fixtures';
import {
  resetTestEnvironment,
  setupMockSelectors,
  spyOnMessageService,
} from '../../../__tests__/helpers';

vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/agentSignalBridge', () => ({
  emitClientAgentSignalSourceEvent: vi.fn().mockResolvedValue(undefined),
}));

const realExecAgentRuntime = useChatStore.getState().executeClientAgent;
const context = { agentId: TEST_IDS.SESSION_ID, topicId: TEST_IDS.TOPIC_ID };
const userMessage = {
  content: TEST_CONTENT.USER_MESSAGE,
  id: TEST_IDS.USER_MESSAGE_ID,
  role: 'user',
  sessionId: TEST_IDS.SESSION_ID,
  topicId: TEST_IDS.TOPIC_ID,
} as UIChatMessage;

beforeEach(() => {
  resetTestEnvironment();
  setupMockSelectors();
  spyOnMessageService();
  vi.spyOn(workService, 'listByRootOperation').mockResolvedValue([]);
  act(() => {
    useAgentStore.setState({ availableAgents: [] });
    useAiInfraStore.setState({ isInitAiProviderRuntimeState: true });
    useChatStore.setState({ executeClientAgent: realExecAgentRuntime, refreshMessages: vi.fn() });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Start the run's operation and spy on the topic status writes it makes. */
const setupRun = () => {
  const { result } = renderHook(() => useChatStore());
  const updateTopicStatusSpy = vi
    .spyOn(result.current, 'updateTopicStatus')
    .mockResolvedValue(undefined);

  let operationId!: string;
  act(() => {
    operationId = result.current.startOperation({ context, type: 'execAgentRuntime' }).operationId;
  });

  const run = () =>
    result.current.executeClientAgent({
      context,
      messages: [userMessage],
      operationId,
      parentMessageId: userMessage.id,
      parentMessageType: 'user',
    });

  return { operationId, result, run, updateTopicStatusSpy };
};

// ROOT CAUSE (#17723):
//
// The run writes `running` on its topic before it prepares and steps, and only
// completeRun wrote it back. A run that threw on the way (a step, the run-end
// refresh) skipped completeRun, so the topic read as running on every device
// until the sidebar's 2h sweep, and the run's local op kept spinning.
//
// Before: an exception past the running write left both behind.
// After: the run fails its op and gives the topic back, then rethrows.
describe('client run that throws after claiming its topic', () => {
  it('gives the topic back and fails the op', async () => {
    const { operationId, result, run, updateTopicStatusSpy } = setupRun();
    vi.spyOn(agentRuntime.AgentRuntime.prototype, 'step').mockRejectedValue(
      new Error('step exploded'),
    );

    await act(async () => {
      await expect(run()).rejects.toThrow('step exploded');
    });

    const statuses = updateTopicStatusSpy.mock.calls.map(([params]) => params.status);
    expect(statuses).toEqual(['running', 'active']);
    expect(updateTopicStatusSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: TEST_IDS.SESSION_ID, topicId: TEST_IDS.TOPIC_ID }),
    );
    expect(result.current.operations[operationId].status).toBe('failed');
  });

  it('keeps a stopped op cancelled and still gives the topic back', async () => {
    const { operationId, result, run, updateTopicStatusSpy } = setupRun();
    vi.spyOn(agentRuntime.AgentRuntime.prototype, 'step').mockImplementation(async () => {
      void result.current.cancelOperation(operationId);
      throw new Error('aborted mid-step');
    });

    await act(async () => {
      await expect(run()).rejects.toThrow('aborted mid-step');
    });

    expect(updateTopicStatusSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'active', topicId: TEST_IDS.TOPIC_ID }),
    );
    expect(result.current.operations[operationId].status).toBe('cancelled');
  });
});
