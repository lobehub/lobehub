import { describe, expect, it } from 'vitest';

import type { UIChatMessage } from '@/types/index';

import { MessagesEngine } from '../MessagesEngine';
import type { MessagesEngineParams } from '../types';

const systemOf = async (overrides: Partial<MessagesEngineParams>) => {
  const { messages } = await new MessagesEngine({
    messages: [
      { content: 'Hello', createdAt: 1, id: 'msg-1', role: 'user', updatedAt: 1 } as UIChatMessage,
    ],
    model: 'gpt-4',
    provider: 'openai',
    systemRole: 'You are a helpful assistant.',
    ...overrides,
  }).process();
  return messages.find((message) => message.role === 'system')?.content;
};

describe('MessagesEngine speaking style', () => {
  it('follows the system role and the identity', async () => {
    const system = await systemOf({ agentIdentity: { name: '芙莉莲', speakingStyle: '惜字如金' } });

    expect(system).toMatch(
      /helpful assistant[\S\s]*<name>芙莉莲<\/name>[\S\s]*<style>惜字如金<\/style>/,
    );
  });

  it('is kept in a group chat, where the identity itself is not', async () => {
    const system = await systemOf({
      agentGroup: { currentAgentId: 'agent-1' },
      agentIdentity: { name: '芙莉莲', speakingStyle: '惜字如金' },
    });

    expect(system).toContain('<style>惜字如金</style>');
    expect(system).not.toContain('<agent_identity>');
  });
});
