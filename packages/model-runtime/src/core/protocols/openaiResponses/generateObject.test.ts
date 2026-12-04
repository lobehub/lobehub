import { describe, expect, it, vi } from 'vitest';

import type { GenerateObjectPayload } from '../../../types';
import { getGenerateObjectResponsesReasoningParams } from './generateObject';

describe('getGenerateObjectResponsesReasoningParams', () => {
  // GPT-6.1 Terra accepts the none effort; GPT-6.1 Sol rejects it, so the API default stays.
  it.each([
    ['gpt-6.1-terra', { reasoning: { effort: 'none' } }],
    ['gpt-6.1-sol', {}],
  ])('maps disabled thinking for %s', (model, expected) => {
    const thinking = { budget_tokens: 0, type: 'disabled' as const };

    expect(getGenerateObjectResponsesReasoningParams({ model, thinking })).toEqual(expected);
  });
});

// The ChatGPT subscription (Codex) backend requires structured-output Requests to
// be sent with `store: false` and `stream: true` (#23891). When the factory opts
// into this, the generateObject helpers must send a streaming request and
// reassemble the final response from the event stream instead of reading a
// non-streaming `output_text`.
describe('streaming structured output via Responses API', () => {
  const completedResponse = (overrides: Record<string, unknown>) => ({
    id: 'resp_1',
    object: 'response' as const,
    created_at: 1,
    status: 'completed' as const,
    model: 'gpt-6.1-terra',
    output_text: '',
    output: [],
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      total_tokens: 15,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
    error: null,
    incomplete_details: null,
    instructions: null,
    metadata: {},
    parallel_tool_calls: true,
    previous_response_id: null,
    reasoning: { effort: null, summary: null },
    store: false,
    temperature: 1,
    text: { format: { type: 'json_schema' as const } },
    tool_choice: 'auto',
    tools: [],
    top_p: 1,
    truncation: 'disabled',
    ...overrides,
  });

  const streamEvents = (events: Array<Record<string, unknown>>) =>
    ({
      [Symbol.asyncIterator]() {
        return events[Symbol.iterator]();
      },
      toReadableStream: vi.fn(),
    }) as any;

  const createRuntime = (opts: { factory?: Record<string, unknown> } = {}) => {
    const client = { responses: { create: vi.fn() } };
    const runtime = {
      client,
      id: 'chatgpt',
      prepareResponsesRequest: (payload: any) => ({ headers: undefined, payload }),
      resolvePromptCacheKeyParams: () => ({}),
      getSignatureScope: vi.fn().mockResolvedValue(undefined),
      getMappedModelId: (m: string) => m,
    };
    const factory = {
      responses: {},
      chatCompletion: {},
      ...opts.factory,
    };
    return { runtime, factory, client };
  };

  const basePayload: GenerateObjectPayload = {
    messages: [{ content: 'Generate a title', role: 'user' as const }],
    model: 'gpt-6.1-terra',
    schema: {
      name: 'topic_title',
      schema: {
        additionalProperties: false,
        properties: { title: { type: 'string' } },
        required: ['title'],
        type: 'object' as const,
      },
    },
  };

  it('does not send store/stream flags when the factory does not opt in', async () => {
    const { runtime, factory, client } = createRuntime();
    client.responses.create.mockResolvedValue(completedResponse({ output_text: '{"title":"x"}' }));

    const { generateObjectViaResponses } = await import('./generateObject');
    await generateObjectViaResponses(
      runtime as any,
      factory as any,
      basePayload,
      basePayload.schema!,
      { user: 'u' } as any,
      { model: 'gpt-6.1-terra', provider: 'chatgpt' } as any,
      vi.fn(),
    );

    const callPayload = client.responses.create.mock.calls[0][0];
    expect(callPayload.store).toBeUndefined();
    expect(callPayload.stream).toBeUndefined();
  });

  it('sends store:false + stream:true and reassembles output from the stream', async () => {
    const { runtime, factory, client } = createRuntime({
      factory: { responses: { structuredOutputStreaming: true } },
    });
    client.responses.create.mockResolvedValue(
      streamEvents([
        { type: 'response.created', response: { id: 'resp_1' } },
        {
          type: 'response.output_text.delta',
          item_id: 'item_1',
          delta: '{"title":"',
        },
        {
          type: 'response.output_text.delta',
          item_id: 'item_1',
          delta: 'Test title"}',
        },
        {
          type: 'response.completed',
          response: completedResponse({ output_text: '{"title":"Test title"}' }),
        },
      ]),
    );

    const onUsage = vi.fn();
    const { generateObjectViaResponses } = await import('./generateObject');
    const result = await generateObjectViaResponses(
      runtime as any,
      factory as any,
      basePayload,
      basePayload.schema!,
      { user: 'u', onUsage } as any,
      { model: 'gpt-6.1-terra', provider: 'chatgpt' } as any,
      vi.fn(),
    );

    const callPayload = client.responses.create.mock.calls[0][0];
    expect(callPayload.store).toBe(false);
    expect(callPayload.stream).toBe(true);

    expect(result).toEqual({ title: 'Test title' });
    expect(onUsage).toHaveBeenCalledTimes(1);
  });

  it('rejects when the stream completes without a completed response', async () => {
    const { runtime, factory, client } = createRuntime({
      factory: { responses: { structuredOutputStreaming: true } },
    });
    client.responses.create.mockResolvedValue(
      streamEvents([{ type: 'response.created', response: { id: 'resp_1' } }]),
    );

    const { generateObjectViaResponses } = await import('./generateObject');
    await expect(
      generateObjectViaResponses(
        runtime as any,
        factory as any,
        basePayload,
        basePayload.schema!,
        { user: 'u' } as any,
        { model: 'gpt-6.1-terra', provider: 'chatgpt' } as any,
        vi.fn(),
      ),
    ).rejects.toThrow();
  });

  it('reassembles tool calls from a streaming response', async () => {
    const { runtime, factory, client } = createRuntime({
      factory: { responses: { structuredOutputStreaming: true } },
    });
    client.responses.create.mockResolvedValue(
      streamEvents([
        { type: 'response.created', response: { id: 'resp_1' } },
        {
          type: 'response.completed',
          response: completedResponse({
            output: [
              {
                type: 'function_call',
                id: 'fc_1',
                call_id: 'call_1',
                name: 'topic_title',
                arguments: '{"title":"Tool title"}',
              },
            ],
          }),
        },
      ]),
    );

    const { generateToolCallsViaResponses } = await import('./generateObject');
    const result = await generateToolCallsViaResponses(
      runtime as any,
      factory as any,
      { ...basePayload, tools: [{ type: 'function' as const, function: { name: 'topic_title' } }] },
      { user: 'u' } as any,
      { model: 'gpt-6.1-terra', provider: 'chatgpt' } as any,
      vi.fn(),
    );

    const callPayload = client.responses.create.mock.calls[0][0];
    expect(callPayload.store).toBe(false);
    expect(callPayload.stream).toBe(true);

    expect(result).toEqual([{ arguments: { title: 'Tool title' }, name: 'topic_title' }]);
  });
});
