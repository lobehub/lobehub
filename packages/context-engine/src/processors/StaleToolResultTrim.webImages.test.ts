import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../types';
import { StaleToolResultTrimProcessor } from './StaleToolResultTrim';

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [] },
  isAborted: false,
  messages,
  metadata: {},
});

const toolMessage = (
  identifier: string,
  apiName: string,
  content: string,
  overrides?: Record<string, unknown>,
) => ({
  content,
  id: `tool-${apiName}`,
  plugin: { apiName, identifier },
  role: 'tool',
  tool_call_id: `call-${apiName}`,
  ...overrides,
});

const createProcessor = () =>
  new StaleToolResultTrimProcessor({ keepRecentMessages: 3, minTotalToolChars: 0 });

describe('StaleToolResultTrimProcessor web image fetches', () => {
  const T0 = Date.parse('2026-09-20T08:00:00Z');
  const images = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      mediaType: 'image/png',
      url: `https://app/f/${index}`,
    }));
  const fetched = (apiName: 'fetchSingleImage' | 'fetchMultiImage', count: number) =>
    toolMessage('lobe-web-browsing', apiName, `Viewed ${count} image(s):`, {
      pluginState: { images: images(count) },
    });
  const history = (
    apiName: 'fetchSingleImage' | 'fetchMultiImage',
    imageCount: number,
    gapMs: number,
  ) => [
    fetched(apiName, imageCount),
    { content: 'filler 1', id: 'f1', role: 'assistant' },
    { content: 'filler 2', id: 'f2', role: 'assistant' },
    { content: 'filler 3', id: 'f3', role: 'assistant' },
    { content: 'done', createdAt: T0, id: 'prev', role: 'assistant' },
    { content: 'next', createdAt: T0 + gapMs, id: 'trigger', role: 'user' },
  ];

  it.each(['fetchSingleImage', 'fetchMultiImage'] as const)(
    'drops old %s images and appends a re-call notice',
    async (apiName) => {
      const result = await createProcessor().process(createContext(history(apiName, 2, 600_000)));

      expect(result.messages[0].content).toBe(
        `Viewed 2 image(s):\n[2 image(s) from this ${apiName} result are no longer attached. Call ${apiName} again if you need to see them.]`,
      );
      expect((result.messages[0] as any).pluginState.images).toBeUndefined();
      expect(result.metadata.staleToolResultTrim?.byRule).toEqual({
        staleMessageImages: 1,
      });
    },
  );

  it('keeps fetched images inside the recency window', async () => {
    const result = await createProcessor().process(createContext([fetched('fetchSingleImage', 1)]));

    expect((result.messages[0] as any).pluginState.images).toHaveLength(1);
  });

  it('keeps images below the default size gate and drops them once it is crossed', async () => {
    const fillers = Array.from({ length: 23 }, (_, index) => ({
      content: `filler ${index}`,
      createdAt: index === 22 ? T0 : T0 - 60_000,
      id: `filler-${index}`,
      role: 'assistant',
    }));
    const trigger = {
      content: 'next',
      createdAt: T0 + 600_000,
      id: 'trigger',
      role: 'user',
    };
    const history = [fetched('fetchSingleImage', 1), ...fillers, trigger];

    const belowGate = await new StaleToolResultTrimProcessor().process(createContext(history));

    expect((belowGate.messages[0] as any).pluginState.images).toHaveLength(1);
    expect(belowGate.metadata.staleToolResultTrim).toBeUndefined();

    const largeToolResult = {
      content: 'x'.repeat(110_000),
      createdAt: T0 - 60_000,
      id: 'large-tool-result',
      plugin: { apiName: 'crawlSinglePage', identifier: 'lobe-web-browsing' },
      role: 'tool',
      tool_call_id: 'call-large',
    };
    const overGate = await new StaleToolResultTrimProcessor().process(
      createContext([history[0], largeToolResult, ...fillers, trigger]),
    );

    expect((overGate.messages[0] as any).pluginState.images).toBeUndefined();
    expect(overGate.messages[0].content).toBe(
      'Viewed 1 image(s):\n[1 image(s) from this fetchSingleImage result are no longer attached. Call fetchSingleImage again if you need to see them.]',
    );
    expect(overGate.metadata.staleToolResultTrim?.byRule).toEqual({
      staleMessageImages: 1,
      staleCrawlResult: 1,
    });
  });
});
