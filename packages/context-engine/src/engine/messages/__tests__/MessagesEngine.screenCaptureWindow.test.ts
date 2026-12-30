import { describe, expect, it } from 'vitest';

import type { UIChatMessage } from '@/types/index';

import { MessagesEngine } from '../MessagesEngine';
import type { MessagesEngineParams } from '../types';

/**
 * A Computer Use run inside one user turn: only the newest captures reach the
 * model as image parts, and `enableStaleToolResultTrim: false` turns the window
 * off with the stale trim.
 */

const step = (n: number): UIChatMessage[] =>
  [
    {
      content: '',
      id: `a-${n}`,
      role: 'assistant',
      tools: [
        {
          apiName: 'screenshot',
          arguments: '{}',
          id: `call-${n}`,
          identifier: 'builtin-computer-use',
          type: 'builtin',
        },
      ],
    },
    {
      content: `captured ${n}`,
      id: `capture-${n}`,
      plugin: { apiName: 'screenshot', arguments: '{}', identifier: 'builtin-computer-use' },
      pluginState: {
        images: [{ mediaType: 'image/png', url: `https://example.com/${n}.png` }],
        output: { artifacts: [{ file_path: `/runs/${n}.png` }] },
      },
      role: 'tool',
      tool_call_id: `call-${n}`,
    },
  ] as unknown as UIChatMessage[];

const runMessages = (count: number): UIChatMessage[] => [
  { content: 'change the wallpaper', id: 'u1', role: 'user' } as UIChatMessage,
  ...Array.from({ length: count }, (_, i) => step(i)).flat(),
];

const createParams = (overrides?: Partial<MessagesEngineParams>): MessagesEngineParams => ({
  capabilities: { isCanUseFC: () => true, isCanUseVision: () => true },
  messages: [],
  model: 'claude-sonnet-4-5',
  provider: 'anthropic',
  systemRole: 'You are a helpful assistant',
  ...overrides,
});

const imageUrls = (messages: any[]) =>
  messages.flatMap((m) =>
    Array.isArray(m.content)
      ? m.content
          .filter((part: any) => part.type === 'image_url')
          .map((part: any) => part.image_url.url)
      : [],
  );

describe('MessagesEngine — screen capture window', () => {
  it('sends only the newest captures of the running turn as images', async () => {
    const result = await new MessagesEngine(createParams({ messages: runMessages(7) })).process();

    expect(imageUrls(result.messages)).toEqual([
      'https://example.com/4.png',
      'https://example.com/5.png',
      'https://example.com/6.png',
    ]);
    const first = result.messages.find((m: any) => m.tool_call_id === 'call-0');
    expect(first?.content).toContain('[screen capture trimmed');
    expect(first?.content).toContain('/runs/0.png');
  });

  it('sends every capture when enableStaleToolResultTrim is false', async () => {
    const result = await new MessagesEngine(
      createParams({ enableStaleToolResultTrim: false, messages: runMessages(7) }),
    ).process();

    expect(imageUrls(result.messages)).toHaveLength(7);
  });
});
