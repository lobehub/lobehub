import { expect, it, vi } from 'vitest';

import { userTurnConversationMode } from './userTurnConversationMode';

it('normalizes a legacy chat host topic mode to agent for a sub-agent thread user turn', async () => {
  const topicModel = {
    findById: vi.fn().mockResolvedValue({ metadata: { conversationMode: 'chat' } }),
    resolveConversationMode: vi.fn().mockResolvedValue('agent'),
  };
  expect(
    await userTurnConversationMode({
      db: {} as never,
      topicId: 'parent',
      threadId: 'sub-thread',
      userId: 'owner',
      chatConfig: { toolMode: 'custom' },
      topicModel,
    }),
  ).toBe('agent');
  expect(topicModel.resolveConversationMode).toHaveBeenCalledWith('parent', 'agent');
});
