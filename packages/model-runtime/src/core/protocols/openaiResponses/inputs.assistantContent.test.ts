import { describe, expect, it } from 'vitest';

import type { OpenAIChatMessage } from '../../../types';
import { convertOpenAIResponseInputs } from './inputs';

describe('convertOpenAIResponseInputs assistant content alongside tool_calls', () => {
  it('should preserve non-empty string content before paired tool_calls without leaking internal fields', async () => {
    const messages: OpenAIChatMessage[] = [
      { content: 'Check package.json before editing.', role: 'user' },
      {
        content: 'I will inspect package.json first before making any edits.',
        model: 'gpt-5',
        provider: 'openai',
        reasoning: { content: 'Need to read package.json first.' },
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{"path":"package.json"}', name: 'readFile' },
            id: 'call_1',
            type: 'function',
          },
        ],
      },
      { content: '{"name":"demo"}', role: 'tool', tool_call_id: 'call_1' },
    ];

    const input = await convertOpenAIResponseInputs(messages, { strictToolPairing: true });

    expect(input).toEqual([
      { content: 'Check package.json before editing.', role: 'user' },
      {
        encrypted_content: undefined,
        summary: [{ text: 'Need to read package.json first.', type: 'summary_text' }],
        type: 'reasoning',
      },
      {
        content: 'I will inspect package.json first before making any edits.',
        role: 'assistant',
      },
      {
        arguments: '{"path":"package.json"}',
        call_id: 'call_1',
        name: 'readFile',
        type: 'function_call',
      },
      { call_id: 'call_1', output: '{"name":"demo"}', type: 'function_call_output' },
    ]);
  });

  it('should preserve output_text parts and filter non-text/thinking parts from array content alongside tool_calls', async () => {
    const messages: OpenAIChatMessage[] = [
      {
        content: [
          { thinking: 'internal thought', type: 'thinking' } as any,
          { text: '   ', type: 'text' },
          { text: 'Let me search the logs.', type: 'text' },
          { image_url: { url: 'https://example.com/ignored.png' }, type: 'image_url' },
        ],
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{"query":"timeout"}', name: 'searchLogs' },
            id: 'call_2',
            type: 'function',
          },
        ],
      },
      { content: 'ok', role: 'tool', tool_call_id: 'call_2' },
    ];

    const input = await convertOpenAIResponseInputs(messages, { strictToolPairing: true });

    expect(input).toEqual([
      {
        content: [{ text: 'Let me search the logs.', type: 'output_text' }],
        role: 'assistant',
      },
      {
        arguments: '{"query":"timeout"}',
        call_id: 'call_2',
        name: 'searchLogs',
        type: 'function_call',
      },
      { call_id: 'call_2', output: 'ok', type: 'function_call_output' },
    ]);
  });

  it('should preserve non-empty assistant content when all tool_calls are orphaned under strictToolPairing', async () => {
    const messages: OpenAIChatMessage[] = [
      { content: 'Deploy now', role: 'user' },
      {
        content: 'Preflight checks passed; starting deployment.',
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{}', name: 'deploy' },
            id: 'call_orphan',
            type: 'function',
          },
        ],
      },
      { content: 'What did preflight say?', role: 'user' },
    ];

    const input = await convertOpenAIResponseInputs(messages, { strictToolPairing: true });

    expect(input).toEqual([
      { content: 'Deploy now', role: 'user' },
      { content: 'Preflight checks passed; starting deployment.', role: 'assistant' },
      { content: 'What did preflight say?', role: 'user' },
    ]);
  });

  it('should not emit an assistant message item for whitespace-only or empty array content with tool_calls', async () => {
    const messages: OpenAIChatMessage[] = [
      {
        content: '   \n\t  ',
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{}', name: 'ping' },
            id: 'call_ws',
            type: 'function',
          },
        ],
      },
      { content: 'pong', role: 'tool', tool_call_id: 'call_ws' },
      {
        content: [
          { thinking: 'internal thought', type: 'thinking' } as any,
          { text: '', type: 'text' },
        ],
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{}', name: 'orphan_fn' },
            id: 'call_orphan_empty',
            type: 'function',
          },
        ],
      },
    ];

    const input = await convertOpenAIResponseInputs(messages, { strictToolPairing: true });

    expect(input).toEqual([
      {
        arguments: '{}',
        call_id: 'call_ws',
        name: 'ping',
        type: 'function_call',
      },
      { call_id: 'call_ws', output: 'pong', type: 'function_call_output' },
    ]);
  });
});
