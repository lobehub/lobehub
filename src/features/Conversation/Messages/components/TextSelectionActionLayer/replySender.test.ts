import { describe, expect, it } from 'vitest';

import { resolveReplySenderName } from './replySender';

const base = {
  agentTitle: 'Sienna',
  currentUserId: 'user_me',
  selfTitle: 'Innei',
  unknownLabel: 'Member',
};

describe('resolveReplySenderName', () => {
  it('names the agent for an assistant message', () => {
    expect(resolveReplySenderName({ ...base, message: { role: 'assistant' } })).toBe('Sienna');
  });

  it('names the viewer for their own message', () => {
    expect(
      resolveReplySenderName({
        ...base,
        message: { role: 'user', sender: { id: 'user_me' } as never },
      }),
    ).toBe('Innei');
  });

  it('names the bot-channel sender, not the viewer', () => {
    expect(
      resolveReplySenderName({
        ...base,
        message: {
          metadata: { botSender: { fullName: 'Bob', username: 'bob' } as never },
          role: 'user',
        },
      }),
    ).toBe('Bob');
  });

  it('names another workspace member', () => {
    expect(
      resolveReplySenderName({
        ...base,
        message: { role: 'user', sender: { fullName: 'Arvin', id: 'user_other' } as never },
      }),
    ).toBe('Arvin');
  });
});
