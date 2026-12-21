import { afterEach, expect, it, vi } from 'vitest';

import { workService } from '@/services/work';
import { useChatStore } from '@/store/chat/store';

import * as hydration from '../hydrateClientRun';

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
