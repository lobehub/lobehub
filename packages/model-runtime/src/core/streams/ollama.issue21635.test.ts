import type { ChatResponse } from 'ollama/browser';
import { describe, expect, it } from 'vitest';

import { OllamaStream } from './ollama';

/**
 * Regression cases for https://github.com/lobehub/lobehub/issues/21635 on the
 * Ollama path: same leading-only rule as the OpenAI-compatible parser.
 */

type Message = { content: string; thinking?: string };

const collect = async (messages: Message[]) => {
  const stream = new ReadableStream<ChatResponse>({
    start(controller) {
      messages.forEach((message) =>
        controller.enqueue({ done: false, message: { role: 'assistant', ...message } } as any),
      );
      controller.enqueue({ done: true, message: { content: '', role: 'assistant' } } as any);
      controller.close();
    },
  });

  const decoder = new TextDecoder();
  let raw = '';
  // @ts-ignore
  for await (const chunk of OllamaStream(stream)) raw += decoder.decode(chunk, { stream: true });

  return raw
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((l) => l.startsWith('event: '))!.slice('event: '.length);
      const data = JSON.parse(lines.find((l) => l.startsWith('data: '))!.slice('data: '.length));
      return { data, event };
    })
    .filter((e) => e.event !== 'stop');
};

const joinBy = (events: { data: any; event: string }[], type: string) =>
  events
    .filter((e) => e.event === type)
    .map((e) => e.data)
    .join('');

const CODE_BLOCK_TOKENS = [
  'To strip the reasoning block, use:\n\n',
  '```js\n',
  'const clean = raw.replace(/',
  '<think>',
  String.raw`[\s\S]*?`,
  String.raw`<\/think>`,
  "/g, '');\n",
  '```\n\n',
  'The rest of the answer must stay visible.',
];

describe('OllamaStream literal think tags (issue #21635)', () => {
  it('keeps the v2.3.9 code-block regex repro entirely in the text channel', async () => {
    const events = await collect(CODE_BLOCK_TOKENS.map((content) => ({ content })));

    expect(events.map((e) => e.event)).toEqual(CODE_BLOCK_TOKENS.map(() => 'text'));
    expect(joinBy(events, 'text')).toBe(CODE_BLOCK_TOKENS.join(''));
  });

  it('emits reasoning before text when the closing tag shares a delta with the answer', async () => {
    const events = await collect([{ content: '<think>plan' }, { content: ' more</think>Answer' }]);

    expect(events).toEqual([
      { data: 'plan', event: 'reasoning' },
      { data: ' more', event: 'reasoning' },
      { data: 'Answer', event: 'text' },
    ]);
  });

  it('handles a whole leading block in one delta, then keeps later literal tags as text', async () => {
    const events = await collect([
      { content: '<think>plan</think>Use ' },
      { content: '<think>' },
      { content: ' literally.' },
    ]);

    expect(events).toEqual([
      { data: 'plan', event: 'reasoning' },
      { data: 'Use ', event: 'text' },
      { data: '<think>', event: 'text' },
      { data: ' literally.', event: 'text' },
    ]);
  });

  it('ignores a zero-width prefix when detecting the leading <think>', async () => {
    const events = await collect([{ content: '\u200B<think>' }, { content: 'plan</think>Answer' }]);

    expect(joinBy(events, 'reasoning').replace(/^\u200B/, '')).toBe('plan');
    expect(joinBy(events, 'text')).toBe('Answer');
    expect(events.some((e) => String(e.data).includes('think>'))).toBe(false);
  });

  it('does not let an empty message.thinking placeholder lock the fallback', async () => {
    const events = await collect([
      { content: '', thinking: '' },
      { content: '<think>plan' },
      { content: '</think>Answer' },
    ]);

    expect(joinBy(events, 'reasoning')).toBe('plan');
    expect(joinBy(events, 'text')).toBe('Answer');
  });

  it('lets native message.thinking take over and keeps the later code-block regex as text', async () => {
    const events = await collect([
      { content: '', thinking: 'native thinking' },
      ...CODE_BLOCK_TOKENS.map((content) => ({ content })),
    ]);

    expect(joinBy(events, 'reasoning')).toBe('native thinking');
    expect(joinBy(events, 'text')).toBe(CODE_BLOCK_TOKENS.join(''));
  });
});
