import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  COMPRESSION_TOOL_ARGUMENTS_MAX_CHARS,
  COMPRESSION_TOOL_RESULT_MAX_CHARS,
} from '../../prompts';
import { chainCompressContext } from '../compressContext';

const msg = (partial: Partial<UIChatMessage>) =>
  ({ createdAt: 0, id: 'm', meta: {}, updatedAt: 0, ...partial }) as UIChatMessage;

const userContent = (messages: UIChatMessage[], existingSummary?: string) =>
  chainCompressContext(messages, existingSummary).messages![1].content as string;

describe('chainCompressContext', () => {
  it('keeps the tool calls the assistant made, not only their results', () => {
    const content = userContent([
      msg({ content: 'find the weather', role: 'user' }),
      msg({
        content: '',
        reasoning: { content: 'secret chain of thought' },
        role: 'assistant',
        tools: [
          {
            apiName: 'search',
            arguments: '{"query":"weather in Paris"}',
            id: 'call_1',
            identifier: 'lobe-web-browsing',
            type: 'builtin',
          },
        ],
      }),
      msg({
        content: 'Sunny, 21°C',
        plugin: {
          apiName: 'search',
          arguments: '{"query":"weather in Paris"}',
          identifier: 'lobe-web-browsing',
          type: 'builtin',
        },
        role: 'tool',
        tool_call_id: 'call_1',
      }),
    ]);

    expect(content).toContain('<user>find the weather</user>');
    expect(content).toContain(
      '<tool_call name="lobe-web-browsing.search">{"query":"weather in Paris"}</tool_call>',
    );
    expect(content).toContain(
      '<tool_result name="lobe-web-browsing.search">Sunny, 21°C</tool_result>',
    );
    // An assistant turn with only tool calls does not leave an empty tag.
    expect(content).not.toContain('<assistant></assistant>');
    // Reasoning stays out of the summarization input.
    expect(content).not.toContain('secret chain of thought');
  });

  it('truncates long tool results and arguments to their head', () => {
    const longResult = 'r'.repeat(COMPRESSION_TOOL_RESULT_MAX_CHARS + 500);
    const longArgs = 'a'.repeat(COMPRESSION_TOOL_ARGUMENTS_MAX_CHARS + 300);
    const content = userContent([
      msg({
        content: 'writing it',
        role: 'assistant',
        tools: [
          { apiName: 'write', arguments: longArgs, id: 'c', identifier: 'fs', type: 'default' },
        ],
      }),
      msg({
        content: longResult,
        plugin: { apiName: 'write', arguments: longArgs, identifier: 'fs', type: 'default' },
        role: 'tool',
      }),
    ]);

    expect(content).toContain('<assistant>writing it</assistant>');
    expect(content).toContain(
      `${'a'.repeat(COMPRESSION_TOOL_ARGUMENTS_MAX_CHARS)}\n[... 300 more characters truncated]</tool_call>`,
    );
    expect(content).toContain(
      `${'r'.repeat(COMPRESSION_TOOL_RESULT_MAX_CHARS)}\n[... 500 more characters truncated]</tool_result>`,
    );
    expect(content).not.toContain('r'.repeat(COMPRESSION_TOOL_RESULT_MAX_CHARS + 1));
  });

  it('does not split a surrogate pair at the truncation boundary', () => {
    // The emoji's high surrogate sits at the last kept position.
    const result = `${'r'.repeat(COMPRESSION_TOOL_RESULT_MAX_CHARS - 1)}😀tail`;
    const content = userContent([
      msg({
        content: result,
        plugin: { apiName: 'read', arguments: '{}', identifier: 'fs', type: 'default' },
        role: 'tool',
      }),
    ]);

    expect(content).toContain(
      `${'r'.repeat(COMPRESSION_TOOL_RESULT_MAX_CHARS - 1)}\n[... 6 more characters truncated]`,
    );
    expect(content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('marks failed tool results and falls back to the error message', () => {
    const content = userContent([
      msg({
        content: '',
        plugin: { apiName: 'run', arguments: '{}', identifier: 'shell', type: 'default' },
        pluginError: { message: 'command not found', type: 'PluginServerError' },
        role: 'tool',
      }),
    ]);

    expect(content).toContain(
      '<tool_result name="shell.run" status="error">command not found</tool_result>',
    );
  });

  it('prepends the existing summary before the new history', () => {
    const content = userContent([msg({ content: 'hi', role: 'user' })], 'earlier summary');

    expect(content.startsWith('Existing conversation summary:\nearlier summary\n\n')).toBe(true);
    expect(content).toContain('<chat_history>\n<user>hi</user>\n</chat_history>');
  });
});
