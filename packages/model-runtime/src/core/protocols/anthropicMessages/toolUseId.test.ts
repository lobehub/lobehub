// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { params as kimiCodingPlan } from '../../../providers/kimiCodingPlan';
import { anthropicParams as moonshot } from '../../../providers/moonshot';
import type { ChatStreamPayload, OpenAIChatMessage } from '../../../types';
import { buildDefaultAnthropicPayload } from './payload';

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
    const request = await buildDefaultAnthropicPayload(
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
    const request = await buildDefaultAnthropicPayload(payload(step(...raw)));

    const ids = callIds(request);
    expect(new Set(ids).size).toBe(raw.length);
    for (const id of ids) expect(id).toMatch(ACCEPTED);
    expect(ids.map((id) => answers(request)[id])).toEqual(raw.map((id) => `result of ${id}`));
  });

  // Claude caches the prompt by prefix, so a later step must not rename earlier calls
  it('gives a call the same ID in every later request', async () => {
    const first = step('functions.search:0');
    const before = await buildDefaultAnthropicPayload(payload(first));
    const after = await buildDefaultAnthropicPayload(
      payload([...first, ...step('functions_search_0'), ...step('functions.search:1')]),
    );

    expect(callIds(after)[0]).toBe(callIds(before)[0]);
  });

  it('leaves IDs that Claude accepts alone', async () => {
    const raw = ['toolu_01A09q90qw90lq917835lq9', 'call_abc-123', 'search_0'];
    const request = await buildDefaultAnthropicPayload(payload(step(...raw)));

    expect(callIds(request)).toEqual(raw);
  });

  it.each([
    ['Moonshot', moonshot, 'kimi-k2.6'],
    ['Kimi Coding Plan', kimiCodingPlan, 'kimi-k2.5'],
  ])('sends %s the IDs its own models gave', async (_, params, model) => {
    const request = await params.chatCompletion!.handlePayload!(
      payload(step('functions.search:0'), model),
      {} as never,
    );

    expect(callIds(request)).toEqual(['functions.search:0']);
    expect(answers(request)).toEqual({ 'functions.search:0': 'result of functions.search:0' });
  });
});
