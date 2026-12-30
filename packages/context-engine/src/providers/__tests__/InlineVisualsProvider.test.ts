import { describe, expect, it } from 'vitest';

import { InlineVisualsProvider } from '../InlineVisualsProvider';

const createContext = () => ({
  initialState: { messages: [], model: 'gpt-4', provider: 'openai', systemRole: '', tools: [] },
  isAborted: false,
  messages: [{ content: 'Hello', createdAt: 1, id: '1', role: 'user', updatedAt: 1 }],
  metadata: { maxTokens: 4096, model: 'gpt-4' },
});

describe('InlineVisualsProvider', () => {
  it('appends the inline visuals guide when enabled', async () => {
    const result = await new InlineVisualsProvider({ enabled: true }).process(
      createContext() as any,
    );

    expect(result.messages[0].role).toBe('system');
    expect(result.messages[0].content).toContain('<inline_visuals>');
    expect(result.metadata.inlineVisualsInjected).toBe(true);
  });

  it('adds nothing when disabled', async () => {
    const result = await new InlineVisualsProvider({ enabled: false }).process(
      createContext() as any,
    );

    expect(result.messages).toHaveLength(1);
    expect(result.metadata.inlineVisualsInjected).toBeUndefined();
  });
});
