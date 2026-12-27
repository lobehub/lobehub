import { expect, it, vi } from 'vitest';

import { getSendConversationMode } from './sendConversationMode';

vi.mock('@/services/chat/mecha', () => ({
  resolveAgentConfig: () => ({ chatConfig: { toolMode: 'agent' } }),
}));
it('normalizes legacy chat message metadata to agent mode', () => {
  expect(
    getSendConversationMode('agent', undefined, [
      { role: 'user', metadata: { conversationMode: 'chat' } },
    ]),
  ).toBe('agent');
});
