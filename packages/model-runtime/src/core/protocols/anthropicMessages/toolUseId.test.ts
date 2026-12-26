// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { LobeAnthropicAI, params as anthropic } from '../../../providers/anthropic';
import { params as kimiCodingPlan } from '../../../providers/kimiCodingPlan';
import { anthropicParams as moonshot } from '../../../providers/moonshot';
import type { ChatStreamPayload, GenerateObjectPayload, OpenAIChatMessage } from '../../../types';
import { createAnthropicCompatibleRuntime } from '../../anthropicCompatible';
import { buildAnthropicGenerateObjectRequest } from './generateObject';

// Pricing lookup loads the model list, which needs Redis inside the Cloud superproject
vi.mock('@lobechat/business-model-bank/model-config', () => ({ loadModels: async () => [] }));

/** The format the Messages API documents for `tool_use.id` and `tool_use_id`. */
const ACCEPTED = /^[\w-]+$/;

const step = (...ids: string[]): OpenAIChatMessage[] => [
  {
    content: '',
    role: 'assistant',
    tool_calls: ids.map((id) => ({
      function: { arguments: '{}', name: 'search' },
      id,
      type: 'function' as const,
    })),
  },
  ...ids.map((id) => ({ content: `result of ${id}`, role: 'tool' as const, tool_call_id: id })),
];
const payload = (messages: OpenAIChatMessage[], model = 'claude-sonnet-5-5') =>
  ({
    messages: [{ content: 'hi', role: 'user' }, ...messages],
    model,
  }) as ChatStreamPayload;

/** The body a chat sends to the endpoint. */
const send = async (
  input: ChatStreamPayload,
  { modelIdMapping, params = anthropic }: { modelIdMapping?: object; params?: any } = {},
) => {
  const runtime = new (createAnthropicCompatibleRuntime(params))({
    apiKey: 'test',
    modelIdMapping,
  });
  const create = vi
    .spyOn(runtime.client.messages, 'create')
    .mockImplementation(() => Promise.resolve(new ReadableStream()) as never);
  await runtime.chat(input);
  return create.mock.calls[0][0];
};

type Block = { content?: { text: string }[]; id?: string; tool_use_id?: string; type: string };
const blocks = (request: { messages: { content: unknown }[] }) =>
  request.messages.flatMap(({ content }) => (Array.isArray(content) ? (content as Block[]) : []));
const callIds = (request: { messages: { content: unknown }[] }) =>
  blocks(request).flatMap((block) => (block.type === 'tool_use' ? [block.id!] : []));
/** Each result's text by the ID it answers. */
const answers = (request: { messages: { content: unknown }[] }) =>
  Object.fromEntries(
    blocks(request).flatMap((block) =>
      block.type === 'tool_result' ? [[block.tool_use_id!, block.content![0].text]] : [],
    ),
  );

describe('tool call IDs of another provider', () => {
  it('sends Claude the calls a Kimi model made in a format it accepts', async () => {
    const request = await send(
      payload([...step('functions.search:0', 'functions.search:1'), ...step('functions.search:2')]),
    );

    const ids = callIds(request);
    expect(ids).toHaveLength(3);
    for (const id of ids) expect(id).toMatch(ACCEPTED);
    expect(ids.map((id) => answers(request)[id])).toEqual([
      'result of functions.search:0',
      'result of functions.search:1',
      'result of functions.search:2',
    ]);
  });

  it('keeps apart IDs that differ only in characters Claude refuses', async () => {
    const raw = ['a.b', 'a:b', 'a_b', 'a b', '调用', '工具'];
    const request = await send(payload(step(...raw)));

    const ids = callIds(request);
    expect(new Set(ids).size).toBe(raw.length);
    for (const id of ids) expect(id).toMatch(ACCEPTED);
    expect(ids.map((id) => answers(request)[id])).toEqual(raw.map((id) => `result of ${id}`));
  });

  // Claude caches the prompt by prefix, so a later step must not rename earlier calls
  it('gives a call the same ID in every later request', async () => {
    const first = step('functions.search:0');
    const before = await send(payload(first));
    const after = await send(
      payload([...first, ...step('functions_search_0'), ...step('functions.search:1')]),
    );

    expect(callIds(after)[0]).toBe(callIds(before)[0]);
  });

  it('leaves IDs that Claude accepts alone', async () => {
    const raw = ['toolu_01A09q90qw90lq917835lq9', 'call_abc-123', 'search_0'];
    const request = await send(payload(step(...raw)));

    expect(callIds(request)).toEqual(raw);
  });

  it.each([
    ['Moonshot', moonshot, 'kimi-k2.6'],
    ['Kimi Coding Plan', kimiCodingPlan, 'k2p5'],
    ['an Anthropic provider that points at a Kimi endpoint', anthropic, 'moonshotai/kimi-k3'],
  ])('sends a Kimi model its own IDs through %s', async (_, params, model) => {
    const request = await send(payload(step('functions.search:0'), model), { params });

    expect(callIds(request)).toEqual(['functions.search:0']);
    expect(answers(request)).toEqual({ 'functions.search:0': 'result of functions.search:0' });
  });

  // A channel can serve a model under another name; the endpoint reads the mapped one
  it.each([
    ['kimi-latest', 'claude-sonnet-5-5', 'functions_x2e_search_x3a_0'],
    ['my-model', 'kimi-k2.6', 'functions.search:0'],
    // An endpoint ID names no model, so the name it was mapped from decides
    ['kimi-k2.6', 'ep-20261224-abc', 'functions.search:0'],
    ['kimi-k2.5', 'k3', 'functions.search:0'],
    ['my-model', 'ep-20261224-abc', 'functions_x2e_search_x3a_0'],
  ])('follows the model a channel maps %s to', async (model, mapped, id) => {
    const request = await send(payload(step('functions.search:0'), model), {
      modelIdMapping: { [model]: mapped },
    });

    expect(request.model).toBe(mapped);
    expect(callIds(request)).toEqual([id]);
    expect(answers(request)).toEqual({ [id]: 'result of functions.search:0' });
  });

  it.each([
    ['kimi-latest', 'claude-sonnet-5-5', 'functions_x2e_search_x3a_0'],
    ['kimi-k2.6', 'ep-20261224-abc', 'functions.search:0'],
  ])('follows the model a channel maps %s to for structured output', async (model, mapped, id) => {
    const runtime = new LobeAnthropicAI({ apiKey: 'test', modelIdMapping: { [model]: mapped } });
    const create = vi
      .spyOn(runtime.client.messages, 'create')
      .mockResolvedValue({ content: [] } as never);
    await runtime.generateObject({
      messages: step('functions.search:0'),
      model,
      schema: { name: 'answer', schema: { properties: {}, type: 'object' } },
    } as unknown as GenerateObjectPayload);

    expect(create.mock.calls[0][0].model).toBe(mapped);
    expect(callIds(create.mock.calls[0][0])).toEqual([id]);
  });

  it('follows the model that structured output is requested from', async () => {
    const ids = async (model: string) => {
      const { requestParams } = await buildAnthropicGenerateObjectRequest({
        messages: step('functions.search:0'),
        model,
        schema: { name: 'answer', schema: { properties: {}, type: 'object' } },
      } as unknown as GenerateObjectPayload);
      return callIds(requestParams);
    };

    expect(await ids('kimi-k2.6')).toEqual(['functions.search:0']);
    expect(await ids('claude-sonnet-5-5')).toEqual(['functions_x2e_search_x3a_0']);
  });
});
