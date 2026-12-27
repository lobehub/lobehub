import { describe, expect, it } from 'vitest';

import { ApiException } from '../common/errors';
import {
  buildChatCompletion,
  encodeChatCompletionsStream,
  normalizeChatCompletionsRequest,
} from './model-gateway.chat-completions';
import { collectGatewayResult } from './model-gateway.result';
import { protocolStream, readDataEvents, SAMPLE_TURN } from './model-gateway.test-helpers';

const meta = { created: 1_700_000_000, id: 'chatcmpl-1', model: 'openai/gpt-5' };

describe('normalizeChatCompletionsRequest', () => {
  it('maps an OpenAI request onto the runtime payload', () => {
    const payload = normalizeChatCompletionsRequest({
      max_completion_tokens: 256,
      max_tokens: 99,
      messages: [
        { content: 'Be brief.', role: 'developer' },
        {
          content: [
            { text: 'What is ', type: 'text' },
            { text: 'this?', type: 'text' },
          ],
          role: 'user',
        },
        {
          content: [
            { text: 'Describe', type: 'text' },
            { image_url: { detail: 'low', url: 'https://example.com/a.png' }, type: 'image_url' },
            { input_audio: { data: 'x', format: 'wav' }, type: 'input_audio' },
          ],
          role: 'user',
        },
        {
          content: null,
          role: 'assistant',
          tool_calls: [
            { function: { arguments: '{}', name: 'lookup' }, id: 'call_1', type: 'function' },
          ],
        },
        { content: 'found it', role: 'tool', tool_call_id: 'call_1' },
      ],
      reasoning_effort: 'high',
      temperature: 0.2,
      tool_choice: { function: { name: 'lookup' }, type: 'function' },
      tools: [
        { function: { name: 'lookup', parameters: { type: 'object' } }, type: 'function' },
        { type: 'web_search' },
      ],
    });

    expect(payload).toMatchObject({
      max_tokens: 256,
      messages: [
        { content: 'Be brief.', role: 'system' },
        { content: 'What is this?', role: 'user' },
        {
          content: [
            { text: 'Describe', type: 'text' },
            { image_url: { detail: 'low', url: 'https://example.com/a.png' }, type: 'image_url' },
          ],
          role: 'user',
        },
        {
          content: '',
          role: 'assistant',
          tool_calls: [
            { function: { arguments: '{}', name: 'lookup' }, id: 'call_1', type: 'function' },
          ],
        },
        { content: 'found it', role: 'tool', tool_call_id: 'call_1' },
      ],
      reasoning_effort: 'high',
      stream: true,
      temperature: 0.2,
      tool_choice: { function: { name: 'lookup' }, type: 'function' },
      tools: [{ function: { name: 'lookup', parameters: { type: 'object' } }, type: 'function' }],
    });
  });

  it('drops values the runtime does not know', () => {
    const payload = normalizeChatCompletionsRequest({
      messages: [{ content: 'hi', role: 'user' }],
      reasoning_effort: 'extreme',
      tool_choice: 'sometimes',
      tools: [],
    });

    expect(payload).not.toHaveProperty('reasoning_effort');
    expect(payload).not.toHaveProperty('tool_choice');
    expect(payload).not.toHaveProperty('tools');
  });

  it.each([
    [{ messages: [] }, 'json.messages'],
    [{ messages: [{ content: 'x', role: 'function' }] }, 'json.messages.0.role'],
    [{ messages: [{ content: 'x', role: 'tool' }] }, 'json.messages.0.tool_call_id'],
  ])('refuses %j with a 400 naming the field', (request, path) => {
    let error: unknown;
    try {
      normalizeChatCompletionsRequest(request);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(ApiException);
    expect((error as ApiException).status).toBe(400);
    expect((error as ApiException).details?.[0]?.path).toBe(path);
  });
});

describe('encodeChatCompletionsStream', () => {
  it('streams text, reasoning and tool calls as chat.completion.chunk events', async () => {
    const events = await readDataEvents(
      encodeChatCompletionsStream(protocolStream(SAMPLE_TURN), { ...meta, includeUsage: true }),
    );
    const deltas = events
      .filter((event) => event !== '[DONE]' && event.choices.length)
      .map((event) => event.choices[0]);

    expect(events[0]).toMatchObject({
      id: 'chatcmpl-1',
      model: 'openai/gpt-5',
      object: 'chat.completion.chunk',
    });
    expect(deltas.map((choice) => choice.delta)).toEqual([
      { content: '', role: 'assistant' },
      { reasoning_content: 'Let me check. ' },
      { content: 'Checking the weather' },
      {
        tool_calls: [
          {
            function: { arguments: '{"city":', name: 'get_weather' },
            id: 'call_a',
            index: 0,
            type: 'function',
          },
        ],
      },
      { tool_calls: [{ function: { arguments: '"Paris"}' }, index: 0 }] },
      {},
    ]);
    expect(deltas.at(-1)?.finish_reason).toBe('tool_calls');
    expect(events.at(-2)).toMatchObject({
      choices: [],
      usage: {
        completion_tokens: 5,
        completion_tokens_details: { reasoning_tokens: 2 },
        prompt_tokens: 10,
        prompt_tokens_details: { cached_tokens: 4 },
        total_tokens: 15,
      },
    });
    expect(events.at(-1)).toBe('[DONE]');
  });

  it('sends no usage chunk unless asked, and maps a length stop', async () => {
    const events = await readDataEvents(
      encodeChatCompletionsStream(
        protocolStream([
          { data: 'cut', type: 'text' },
          { data: 'MAX_TOKENS', type: 'stop' },
        ]),
        meta,
      ),
    );

    expect(events.at(-2).choices[0].finish_reason).toBe('length');
    expect(events.some((event) => event !== '[DONE]' && 'usage' in event)).toBe(false);
  });

  it('ends a failed turn with an error chunk instead of a finish reason', async () => {
    const events = await readDataEvents(
      encodeChatCompletionsStream(
        protocolStream([
          { data: 'partial', type: 'text' },
          { data: { message: 'upstream reset' }, type: 'error' },
          { data: 'ignored', type: 'text' },
        ]),
        meta,
      ),
    );

    expect(events.slice(-2)).toEqual([
      { error: { code: null, message: 'upstream reset', param: null, type: 'api_error' } },
      '[DONE]',
    ]);
  });
});

describe('buildChatCompletion', () => {
  it('assembles a whole turn into one chat.completion', async () => {
    const result = await collectGatewayResult(protocolStream(SAMPLE_TURN));

    expect(buildChatCompletion(result, meta)).toEqual({
      choices: [
        {
          finish_reason: 'tool_calls',
          index: 0,
          logprobs: null,
          message: {
            content: 'Checking the weather',
            reasoning_content: 'Let me check. ',
            refusal: null,
            role: 'assistant',
            tool_calls: [
              {
                function: { arguments: '{"city":"Paris"}', name: 'get_weather' },
                id: 'call_a',
                type: 'function',
              },
            ],
          },
        },
      ],
      created: meta.created,
      id: 'chatcmpl-1',
      model: 'openai/gpt-5',
      object: 'chat.completion',
      usage: {
        completion_tokens: 5,
        completion_tokens_details: { reasoning_tokens: 2 },
        prompt_tokens: 10,
        prompt_tokens_details: { cached_tokens: 4 },
        total_tokens: 15,
      },
    });
  });
});
