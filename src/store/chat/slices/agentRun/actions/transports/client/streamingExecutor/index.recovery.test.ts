import { afterEach, expect, it, vi } from 'vitest';

import { workService } from '@/services/work';
import { useChatStore } from '@/store/chat/store';

import * as hydration from '../hydrateClientRun';
import * as heartbeat from './clientRunHeartbeat';

vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/agentSignalBridge', () => ({
  emitClientAgentSignalSourceEvent: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

it('ends a client turn if setup throws before the runtime can report a terminal event', async () => {
  const state = useChatStore.getState();
  const context = { agentId: 'recovery-agent', topicId: 'recovery-topic' };
  const { operationId } = state.startOperation({ context, type: 'execAgentRuntime' });
  const update = vi
    .spyOn(useChatStore.getState(), 'updateTopicStatus')
    .mockResolvedValue(undefined);
  vi.spyOn(workService, 'refreshTopicPullRequests').mockResolvedValue(undefined);
  vi.spyOn(hydration, 'hydrateClientRunContext').mockRejectedValue(new Error('interrupted setup'));
  await expect(
    state.executeClientAgent({
      context,
      messages: [],
      operationId,
      parentMessageId: 'user-msg',
      parentMessageType: 'user',
    }),
  ).rejects.toThrow('interrupted setup');
  expect(useChatStore.getState().operations[operationId].status).toBe('failed');
  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ ...context, status: 'active' }),
  );
});

it.each([{ scope: 'sub_agent' as const }, { scope: 'thread' as const, isSubAgent: true }])(
  'does not claim or renew the parent lease for a nested $scope run',
  async (nested) => {
    const state = useChatStore.getState();
    const context = { agentId: 'parent', topicId: 'parent-topic', ...nested };
    const { operationId } = state.startOperation({ context, type: 'execAgentRuntime' });
    const update = vi
      .spyOn(useChatStore.getState(), 'updateTopicStatus')
      .mockResolvedValue(undefined);
    const renew = vi.spyOn(heartbeat, 'startClientRunHeartbeat').mockImplementation(() => {});
    vi.spyOn(workService, 'refreshTopicPullRequests').mockResolvedValue(undefined);
    vi.spyOn(hydration, 'hydrateClientRunContext').mockRejectedValue(
      new Error('interrupted setup'),
    );
    await expect(
      state.executeClientAgent({
        context,
        messages: [],
        operationId,
        parentMessageId: 'tool-msg',
        parentMessageType: 'tool',
      }),
    ).rejects.toThrow('interrupted setup');
    expect(renew).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(useChatStore.getState().operations[operationId].status).toBe('failed');
  },
);
