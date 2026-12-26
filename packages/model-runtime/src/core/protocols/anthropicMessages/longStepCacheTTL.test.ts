import { describe, expect, it } from 'vitest';

import { expectsLongSteps, withLongStepCacheTTL } from './longStepCacheTTL';

const clientTool = { input_schema: { type: 'object' as const }, name: 'search' };
const searchTool = { name: 'web_search', type: 'web_search_20250305' };

const body = (overrides: Record<string, unknown> = {}) =>
  ({
    max_tokens: 64_000,
    messages: [
      { content: [{ text: 'first', type: 'text' }], role: 'user' },
      { content: 'reply', role: 'assistant' },
      {
        content: [{ cache_control: { type: 'ephemeral' }, text: 'next', type: 'text' }],
        role: 'user',
      },
    ],
    model: 'claude-fable-5-2',
    output_config: { effort: 'max' },
    system: [{ cache_control: { type: 'ephemeral' }, text: 'system', type: 'text' }],
    tools: [clientTool, { ...clientTool, cache_control: { type: 'ephemeral' }, name: 'read' }],
    ...overrides,
  }) as any;

describe('expectsLongSteps', () => {
  it.each([
    ['low', false],
    ['medium', false],
    // The default of several Claude models: turning it on here would be turning it on for everyone.
    ['high', false],
    ['xhigh', true],
    ['max', true],
  ])('effort %s with client tools: %s', (effort, expected) => {
    expect(expectsLongSteps(body({ output_config: { effort } }))).toBe(expected);
  });

  it('needs an effort', () => {
    expect(expectsLongSteps(body({ output_config: undefined }))).toBe(false);
  });

  it('needs client tools, without which there is no next step to read the cache', () => {
    expect(expectsLongSteps(body({ tools: undefined }))).toBe(false);
    expect(expectsLongSteps(body({ tools: [searchTool] }))).toBe(false);
    expect(expectsLongSteps(body({ tools: [clientTool, searchTool] }))).toBe(true);
  });

  it('skips requests that turn thinking off', () => {
    expect(expectsLongSteps(body({ thinking: { type: 'disabled' } }))).toBe(false);
    expect(expectsLongSteps(body({ thinking: { type: 'adaptive' } }))).toBe(true);
  });
});

describe('withLongStepCacheTTL', () => {
  it('moves every breakpoint to 1h, so no 5m entry precedes a 1h one', () => {
    const result = withLongStepCacheTTL(body());

    const oneHour = { ttl: '1h', type: 'ephemeral' };
    expect(result.tools.map((tool: any) => tool.cache_control)).toEqual([undefined, oneHour]);
    expect(result.system[0].cache_control).toEqual(oneHour);
    expect(result.messages[2].content[0].cache_control).toEqual(oneHour);
    // No breakpoint is added: Anthropic allows four per request.
    expect(JSON.stringify(result).match(/"cache_control"/g)).toHaveLength(3);
  });

  it('returns the request untouched when steps are not expected to be long', () => {
    const input = body({ output_config: { effort: 'high' } });
    expect(withLongStepCacheTTL(input)).toBe(input);
  });

  it('adds nothing when context caching is off', () => {
    const input = body({
      messages: [{ content: 'hi', role: 'user' }],
      system: [{ text: 'system', type: 'text' }],
      tools: [clientTool],
    });
    expect(withLongStepCacheTTL(input)).toEqual(input);
  });
});
