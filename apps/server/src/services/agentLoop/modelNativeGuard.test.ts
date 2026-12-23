// @vitest-environment node
import { ModelRuntime } from '@lobechat/model-runtime';
import { describe, expect, it, vi } from 'vitest';

import { NativePolicy } from './modelNative';

const model = 'gpt-5';
const authorized = { name: 'lookup', parameters: { type: 'object' } };
const payload = {
  model,
  messages: [{ role: 'user' as const, content: 'test' }],
  tools: [{ type: 'function' as const, function: authorized }],
};

describe('native request policy', () => {
  it.each([
    ['responses', { store: true }],
    ['responses', { previous_response_id: 'private_handle' }],
    ['responses', { conversation: 'private_conversation' }],
    ['responses', { input: [{ type: 'item_reference', id: 'private_response' }] }],
    ['responses', { background: true }],
    [
      'responses',
      { input: [{ type: 'additional_tools', tools: [{ type: 'web_search_preview' }] }] },
    ],
    [
      'responses',
      {
        input: [
          {
            type: 'additional_tools',
            role: 'developer',
            tools: [{ type: 'function', name: 'lookup' }],
          },
        ],
      },
    ],
    ['responses', { input: [{ type: 'tool_search_call', execution: 'server' }] }],
    ['responses', { input: [{ type: 'tool_search_output', execution: 'client', tools: [] }] }],
    [
      'messages',
      {
        messages: [
          {
            role: 'system',
            content: [
              {
                type: 'tool_addition',
                tool: { type: 'tool_definition', definition: { name: 'lookup' } },
              },
            ],
          },
        ],
      },
    ],
    ['messages', { tools: [{ name: 'wait', type: 'wait_20261101' }] }],
    ['messages', { tools: [{ name: 'lookup', type: 'web_search_20250305' }] }],
    ['messages', { mcp_servers: [{ name: 'external' }] }],
    ['chat_completions', { web_search_options: {} }],
    ['chat_completions', { tools: [{ type: 'function', function: { name: 'not_exported' } }] }],
  ] as const)('prevents ungranted %s capabilities without retaining their inputs', (mode, body) => {
    const gate = new NativePolicy(payload);
    expect(() => gate.validate(mode, { store: false, ...body })).toThrow('Unnegotiated');
    expect(gate.failure?.disposition).toBe('not_sent');
    expect(JSON.stringify(gate.report)).not.toContain('private_');
  });

  it.each([
    ['messages', { tools: [{ name: 'web_search', type: 'web_search_20250305' }] }],
    ['responses', { tools: [{ type: 'web_search' }, { type: 'x_search' }] }],
    ['chat_completions', { tools: [{ type: 'web_search', web_search: { enable: true } }] }],
    [
      'chat_completions',
      { tools: [{ type: 'builtin_function', function: { name: '$web_search' } }] },
    ],
    ['chat_completions', { web_search_options: {} }],
  ] as const)('allows only the search of the provider if the run uses it (%s)', (mode, body) => {
    const gate = new NativePolicy({ ...payload, enabledSearch: true });
    gate.validate(mode, { store: false, ...body });
    expect(gate.failure).toBeUndefined();
    const other = new NativePolicy({ ...payload, enabledSearch: true });
    expect(() =>
      other.validate(mode, { store: false, tools: [{ name: 'run', type: 'code_execution' }] }),
    ).toThrow('Unnegotiated');
  });

  it('keeps stateless function definitions and rejects another dispatch for the same attempt', () => {
    const gate = new NativePolicy(payload);
    const body = {
      store: false,
      tools: [{ type: 'function', name: 'lookup' }],
    };
    gate.validate('responses', body);
    expect(gate.failure).toBeUndefined();
    expect(gate.report).toMatchObject({ responseHandle: false, store: false });
    expect(() => gate.validate('responses', body)).toThrow('Unnegotiated');
    expect(gate.failure).toMatchObject({
      disposition: 'unknown',
      errorClass: 'provider_retry_blocked',
    });
  });

  it.each([
    ['openai', 'responses', 'gpt-5'],
    ['openai', 'chatCompletion', 'gpt-4o'],
    ['anthropic', undefined, 'claude-sonnet-4'],
  ] as const)(
    'validates the transformed %s SDK request before transport (%s)',
    async (provider, apiMode, model) => {
      const request = vi.fn(async () => new Response(null, { status: 409 }));
      const runtime = ModelRuntime.initializeWithProvider(provider, {
        apiKey: 'local-only',
        baseURL: 'http://127.0.0.1:1',
        fetch: request as typeof fetch,
        maxRetries: 0,
      });
      const gate = new NativePolicy({ ...payload, tools: [] });
      await expect(
        runtime.chat(
          { ...payload, apiMode, model, stream: true },
          { beforeProviderRequest: gate.validate },
        ),
      ).rejects.toBeDefined();
      expect(request).not.toHaveBeenCalled();
      expect(gate.failure).toMatchObject({
        disposition: 'not_sent',
        errorClass: 'native_tools_disabled',
      });
    },
  );
});
