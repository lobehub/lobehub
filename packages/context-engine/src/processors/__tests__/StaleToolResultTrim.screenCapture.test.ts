import { describe, expect, it } from 'vitest';

import { StaleToolResultTrimProcessor } from '../StaleToolResultTrim';

describe('StaleToolResultTrimProcessor on screen captures', () => {
  it('drops an old capture and its image, and says where the file is', async () => {
    const T0 = Date.parse('2026-12-20T08:00:00Z');
    const capture = (path: string) => ({
      content: `{"output":"${path}"}`,
      id: `tool-${path}`,
      plugin: { apiName: 'runCommand', identifier: 'builtin-computer-use' },
      pluginState: {
        images: [{ mediaType: 'image/webp', url: `https://app/f${path}` }],
        output: { artifacts: [{ file_path: path }] },
      },
      role: 'tool',
      tool_call_id: `call-${path}`,
    });
    const messages = [
      capture('/runs/old.webp'),
      { content: 'filler 1', id: 'f1', role: 'assistant' },
      { content: 'filler 2', id: 'f2', role: 'assistant' },
      { content: 'done', createdAt: T0, id: 'prev', role: 'assistant' },
      { content: 'next', createdAt: T0 + 600_000, id: 'trigger', role: 'user' },
      capture('/runs/new.webp'),
    ];

    const { messages: trimmed } = await new StaleToolResultTrimProcessor({
      keepRecentMessages: 2,
      minTotalToolChars: 0,
    }).process({
      initialState: { messages: [] },
      isAborted: false,
      messages: messages as any,
      metadata: {},
    });

    expect(trimmed[0].content).toContain('still at /runs/old.webp');
    expect(trimmed[0].pluginState.images).toBeUndefined();
    expect(trimmed[5].content).toBe('{"output":"/runs/new.webp"}');
    expect(trimmed[5].pluginState.images).toHaveLength(1);
  });
});
