import { describe, expect, it } from 'vitest';

import type { OpenAIChatMessage } from '../../../types/chat';
import { buildAnthropicMessages } from './messages';

describe('buildAnthropicMessages context caching', () => {
  it('keeps a consecutive user run in the same form once it is no longer the last message', async () => {
    const firstTurn: OpenAIChatMessage[] = [
      { content: 'Question', role: 'user' },
      { content: '<runtime_context>a</runtime_context>', role: 'user' },
      { content: '<runtime_context>b</runtime_context>', role: 'user' },
    ];
    const secondTurn: OpenAIChatMessage[] = [
      ...firstTurn,
      { content: 'OK', role: 'assistant' },
      { content: 'Next question', role: 'user' },
    ];
    const withoutCacheControl = (messages: unknown) =>
      JSON.parse(
        JSON.stringify(messages, (key, value) => (key === 'cache_control' ? undefined : value)),
      );

    const first = await buildAnthropicMessages(firstTurn, { enabledContextCaching: true });
    const second = await buildAnthropicMessages(secondTurn, { enabledContextCaching: true });

    expect(withoutCacheControl(second.slice(0, first.length))).toEqual(withoutCacheControl(first));
    expect(first.at(-1)).toEqual({
      content: [
        {
          cache_control: { type: 'ephemeral' },
          text: '<runtime_context>b</runtime_context>',
          type: 'text',
        },
      ],
      role: 'user',
    });
  });
});
