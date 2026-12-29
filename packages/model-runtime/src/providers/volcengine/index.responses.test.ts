// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeVolcengineAI } from './index';

const ENCRYPTED = 'ark-encrypted/+==';

const streamOf = (events: unknown[]) =>
  new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(event);
      controller.close();
    },
  });

/** Parse the `event:` / `data:` blocks of a runtime response. */
const readEvents = async (response: Response) =>
  (await response.text())
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const field = (name: string) =>
        block
          .split('\n')
          .find((line) => line.startsWith(`${name}: `))
          ?.slice(name.length + 2);

      return { data: JSON.parse(field('data') ?? 'null'), type: field('event') };
    });

describe('LobeVolcengineAI - Responses API', () => {
  let instance: InstanceType<typeof LobeVolcengineAI>;
  let chatCreate: ReturnType<typeof vi.fn>;
  let responsesCreate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    instance = new LobeVolcengineAI({ apiKey: 'test_api_key' });
    chatCreate = vi
      .spyOn(instance['client'].chat.completions, 'create')
      .mockResolvedValue(new ReadableStream() as any) as any;
    responsesCreate = vi
      .spyOn(instance['client'].responses, 'create')
      .mockResolvedValue(new ReadableStream() as any) as any;
  });

  const chat = (payload: Record<string, unknown>, options?: any) =>
    instance.chat({ messages: [{ content: 'Hello', role: 'user' }], ...payload } as any, options);

  describe('routing', () => {
    it.each([
      ['a Doubao Seed card', { model: 'doubao-seed-evolving' }, 'responses'],
      ['a dated Doubao Seed id', { model: 'doubao-seed-2-1-pro-260628' }, 'responses'],
      ['a Coze model', { model: 'coze-2-2-turbo-261215' }, 'responses'],
      [
        'an endpoint behind a Doubao Seed id',
        { deploymentName: 'ep-20261218163639-s7pjq', model: 'doubao-seed-evolving' },
        'responses',
      ],
      ['an upper-case Doubao Seed id', { model: 'Doubao-Seed-2.0-Pro' }, 'responses'],
      ['a fine-tune named after Doubao Seed', { model: 'ft-doubao-seed-2' }, 'chat'],
      ['a bare endpoint id', { model: 'ep-20261218163639-s7pjq' }, 'chat'],
      ['another family', { model: 'deepseek-v4-pro-ga' }, 'chat'],
      ['an older Doubao model', { model: 'doubao-1.5-pro-32k' }, 'chat'],
      [
        'Doubao Seed with the switch off',
        { apiMode: 'chatCompletion', model: 'doubao-seed-evolving' },
        'chat',
      ],
      [
        'a bare endpoint id with the switch on',
        { apiMode: 'responses', model: 'ep-20261218163639-s7pjq' },
        'responses',
      ],
      [
        'another family with the switch on',
        { apiMode: 'responses', model: 'deepseek-v4-pro-ga' },
        'responses',
      ],
    ])('sends %s to the expected API', async (_, payload, expected) => {
      await chat(payload);

      expect(responsesCreate).toHaveBeenCalledTimes(expected === 'responses' ? 1 : 0);
      expect(chatCreate).toHaveBeenCalledTimes(expected === 'chat' ? 1 : 0);

      const sent = (expected === 'responses' ? responsesCreate : chatCreate).mock.calls[0][0];
      expect(sent.model).toBe((payload as any).deploymentName ?? payload.model);
      expect(sent).not.toHaveProperty('apiMode');
      expect(sent).not.toHaveProperty('deploymentName');
    });
  });

  it('sends only the fields Ark takes', async () => {
    await chat(
      {
        max_tokens: 1024,
        model: 'doubao-seed-evolving',
        preserveThinking: true,
        reasoning_effort: 'low',
        thinking: { budget_tokens: 1000, type: 'enabled' },
      },
      { user: 'user-1' },
    );

    const sent = responsesCreate.mock.calls[0][0];
    expect(sent).toMatchObject({
      max_output_tokens: 1024,
      reasoning: { effort: 'low' },
      store: false,
      thinking: { type: 'enabled' },
    });
    for (const field of [
      'enabledSearch',
      'max_tokens',
      'preserveThinking',
      'reasoning_effort',
      'safety_identifier',
      'user',
    ])
      expect(sent[field]).toBeUndefined();
  });

  it('maps response_format to text.format', async () => {
    const schema = { properties: { city: { type: 'string' } }, type: 'object' };
    await chat({
      model: 'doubao-seed-evolving',
      response_format: { json_schema: { name: 'city', schema, strict: true }, type: 'json_schema' },
    });

    const sent = responsesCreate.mock.calls[0][0];
    expect(sent.response_format).toBeUndefined();
    expect(sent.text).toEqual({
      format: { name: 'city', schema, strict: true, type: 'json_schema' },
    });
  });

  it('replays the encrypted reasoning of a tool-call turn unchanged', async () => {
    const reasoningItem = {
      encrypted_content: ENCRYPTED,
      id: 'rs_1',
      status: 'completed',
      summary: [{ text: 'Need the weather.', type: 'summary_text' }],
      type: 'reasoning',
    };
    responsesCreate.mockResolvedValueOnce(
      streamOf([
        { response: { id: 'resp_1', status: 'in_progress' }, type: 'response.created' },
        { item: reasoningItem, output_index: 0, type: 'response.output_item.done' },
        {
          // Ark leaves `arguments` out of the added event.
          item: { call_id: 'call_1', id: 'fc_1', name: 'weather', type: 'function_call' },
          output_index: 1,
          type: 'response.output_item.added',
        },
        {
          delta: '{"city":"Hangzhou"}',
          item_id: 'fc_1',
          output_index: 1,
          type: 'response.function_call_arguments.delta',
        },
      ]),
    );

    const events = await readEvents(await chat({ model: 'doubao-seed-evolving' }));

    const toolCalls = events.filter(({ type }) => type === 'tool_calls').flatMap((e) => e.data);
    expect(toolCalls.map((call) => call.function.arguments)).toEqual(['', '{"city":"Hangzhou"}']);

    const stored = events.find(({ type }) => type === 'reasoning_response_item')!.data;
    // Persisted state is bound to the channel, never the raw provider payload.
    expect(stored.encrypted_content).not.toBe(ENCRYPTED);

    await chat({
      messages: [
        { content: 'Weather?', role: 'user' },
        {
          content: '',
          reasoning: { content: 'Need the weather.', responseItems: [stored] },
          role: 'assistant',
          tool_calls: [
            {
              function: { arguments: '{"city":"Hangzhou"}', name: 'weather' },
              id: 'call_1',
              type: 'function',
            },
          ],
        },
        { content: 'Sunny', role: 'tool', tool_call_id: 'call_1' },
      ],
      model: 'doubao-seed-evolving',
    });

    const { input } = responsesCreate.mock.calls[1][0];
    expect(input.map((item: any) => item.type ?? item.role)).toEqual([
      'user',
      'reasoning',
      'function_call',
      'function_call_output',
    ]);
    expect(input[1]).toEqual(reasoningItem);
  });
});
