import { describe, expect, it } from 'vitest';

import { UpdateMessageParamsSchema } from './params';

describe('UpdateMessageParamsSchema', () => {
  it('keeps the editable fields', () => {
    const value = {
      content: 'edited',
      error: null,
      model: 'gpt-4o',
      provider: 'openai',
      reasoning: { content: 'thinking' },
      tools: null,
    };

    expect(UpdateMessageParamsSchema.parse(value)).toEqual(value);
  });

  it('drops keys that are not editable message fields', () => {
    const parsed = UpdateMessageParamsSchema.parse({
      content: 'edited',
      createdAt: '2000-01-01T00:00:00.000Z',
      id: 'msg_other',
      sessionId: 'ssn_other',
      topicId: 'tpc_other',
      userId: 'user_other',
      workspaceId: 'ws_other',
    });

    expect(parsed).toEqual({ content: 'edited' });
  });
});
