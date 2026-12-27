// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { buildDefaultAnthropicPayload, resolveDefaultAnthropicPricingOptions } from './payload';

describe('buildDefaultAnthropicPayload', () => {
  it('keeps every system message, in order', async () => {
    const payload = await buildDefaultAnthropicPayload({
      enabledContextCaching: false,
      messages: [
        { content: 'Be brief.', role: 'system' },
        { content: 'Always answer in French.', role: 'system' },
        { content: 'Say hello.', role: 'user' },
      ],
      model: 'claude-sonnet-4-5-20250929',
      temperature: 0,
    });

    expect(payload.system).toEqual([
      { cache_control: undefined, text: 'Be brief.\n\nAlways answer in French.', type: 'text' },
    ]);
    expect(payload.messages).toEqual([{ content: 'Say hello.', role: 'user' }]);
  });

  it('skips empty system messages between real ones', async () => {
    const payload = await buildDefaultAnthropicPayload({
      enabledContextCaching: false,
      messages: [
        { content: '  ', role: 'system' },
        { content: 'Always answer in French.', role: 'system' },
        { content: 'Say hello.', role: 'user' },
      ],
      model: 'claude-sonnet-4-5-20250929',
      temperature: 0,
    });

    expect(payload.system).toEqual([
      { cache_control: undefined, text: 'Always answer in French.', type: 'text' },
    ]);
  });
});

it('ignores an Anthropic cache preference on compatible providers but honors explicit tool markers for pricing', async () => {
  const request = {
    contextCachingTTL: '1h' as const,
    messages: [{ content: 'Hello', role: 'user' as const }],
    model: 'compatible',
    tools: [{ function: { name: 'search', parameters: {} }, type: 'function' as const }],
  };
  const body = await buildDefaultAnthropicPayload(request);

  expect(body).not.toHaveProperty('contextCachingTTL');
  expect(body.tools?.[0].cache_control).toEqual({ type: 'ephemeral' });
  expect(resolveDefaultAnthropicPricingOptions(request, body)).toBeUndefined();
  expect(
    resolveDefaultAnthropicPricingOptions({ ...request, enabledContextCaching: true }, body),
  ).toEqual({
    lookupParams: { ttl: '5m' },
  });
  expect(
    resolveDefaultAnthropicPricingOptions(request, {
      ...body,
      tools: [{ ...body.tools![0], cache_control: { ttl: '1h', type: 'ephemeral' } }],
    }),
  ).toEqual({ lookupParams: { ttl: '1h' } });
});

describe('buildDefaultAnthropicPayload tool_choice', () => {
  const base = {
    enabledContextCaching: false,
    messages: [
      { content: 'Be brief.', role: 'system' as const },
      { content: 'What is 2+2?', role: 'user' as const },
    ],
    model: 'claude-sonnet-4-5-20250929',
    tools: [
      {
        function: {
          description: 'Give the answer',
          name: 'answer',
          parameters: { type: 'object' },
        },
        type: 'function' as const,
      },
    ],
  };
  const systemText = (payload: any) => payload.system?.map((block: any) => block.text).join('\n');

  it.each([
    ['auto', { type: 'auto' }],
    ['none', { type: 'none' }],
    ['required', { type: 'any' }],
    [
      { function: { name: 'answer' }, type: 'function' },
      { name: 'answer', type: 'tool' },
    ],
  ] as const)('sends %j as %j', async (choice, expected) => {
    const payload = await buildDefaultAnthropicPayload({ ...base, tool_choice: choice as any });
    expect(payload.tool_choice).toEqual(expected);
    expect(systemText(payload)).toBe('Be brief.');
  });

  it('asks for the call in the prompt when thinking is on, which refuses a forced choice', async () => {
    const payload = await buildDefaultAnthropicPayload({
      ...base,
      thinking: { budget_tokens: 2048, type: 'enabled' },
      tool_choice: { function: { name: 'answer' }, type: 'function' },
    });
    expect(payload.tool_choice).toEqual({ type: 'auto' });
    expect(systemText(payload)).toContain('Be brief.');
    expect(systemText(payload)).toContain('You must respond by calling the `answer` tool.');
  });

  it('asks for the call in the prompt on models that refuse any forced choice', async () => {
    const payload = await buildDefaultAnthropicPayload({
      ...base,
      model: 'claude-opus-5-5',
      tool_choice: 'required',
    });
    expect(payload.tool_choice).toEqual({ type: 'auto' });
    expect(systemText(payload)).toContain('You must respond by calling one of the provided tools.');
  });

  it('sends no tool_choice without tools', async () => {
    const payload = await buildDefaultAnthropicPayload({
      ...base,
      tool_choice: 'required',
      tools: undefined,
    });
    expect(payload.tool_choice).toBeUndefined();
    expect(systemText(payload)).toBe('Be brief.');
  });
});
