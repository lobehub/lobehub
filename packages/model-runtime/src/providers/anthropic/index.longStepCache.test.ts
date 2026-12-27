// @vitest-environment node
import anthropicChatModels from 'model-bank/anthropic';
import { describe, expect, it, vi } from 'vitest';

import { cacheTTLToSeconds } from '../../core/protocols/anthropicMessages/resolveCacheTTL';
import type { ChatStreamPayload } from '../../types/chat';
import { LobeAnthropicAI } from './index';

const model = 'claude-fable-5-2';

const agentStep: ChatStreamPayload = {
  messages: [
    { content: 'You are an agent.', role: 'system' },
    { content: 'Write the design doc.', role: 'user' },
  ],
  model,
  reasoning_effort: 'max',
  tools: [{ function: { name: 'search', parameters: {} }, type: 'function' }],
};

const createRuntime = (usage: Record<string, unknown> = {}, baseURL?: string) => {
  const runtime = new LobeAnthropicAI({
    apiKey: 'test',
    baseURL,
    modelIdMapping: {
      'alias': model,
      'claude-opus-5': 'claude-2',
      'claude-sonnet-5': 'gpt-4o',
      'claude-opus-5-5': 'anthropic/claude-opus-5',
    },
  });
  const create = vi.spyOn(runtime['client'].messages, 'create').mockResolvedValue(
    new ReadableStream({
      start(controller) {
        controller.enqueue({
          message: { content: [], id: 'msg_1', model, role: 'assistant', type: 'message', usage },
          type: 'message_start',
        });
        // The final delta repeats the cache total but, per the API, not its split by TTL.
        controller.enqueue({
          delta: { stop_reason: 'end_turn' },
          type: 'message_delta',
          usage: {
            cache_creation_input_tokens: usage.cache_creation_input_tokens,
            output_tokens: 0,
          },
        });
        controller.enqueue({ type: 'message_stop' });
        controller.close();
      },
    }) as any,
  );
  return { create, runtime };
};

const cacheControlsOf = (create: ReturnType<typeof createRuntime>['create']) => {
  const body = create.mock.calls[0][0] as any;
  return [body.tools.at(-1), body.system.at(-1), body.messages.at(-1).content.at(-1)].map(
    (block) => block.cache_control,
  );
};

const ttlsOf = (create: ReturnType<typeof createRuntime>['create']) =>
  cacheControlsOf(create).map((control) => control?.ttl);

const runWithPreference = async (overrides: Partial<ChatStreamPayload>, baseURL?: string) => {
  const { create, runtime } = createRuntime({}, baseURL);
  const onCompletion = vi.fn();
  const response = await runtime.chat(
    { ...agentStep, ...overrides },
    { callback: { onCompletion } },
  );
  await response.text();
  return {
    body: create.mock.calls[0][0],
    create,
    pricing: onCompletion.mock.calls[0][0].pricingOptions,
  };
};

describe('LobeAnthropicAI long-step cache', () => {
  it('asks for a 1h cache when a high-effort agent step can outlive the 5m default', async () => {
    const { create, runtime } = createRuntime();
    await runtime.chat(agentStep);

    expect(ttlsOf(create)).toEqual(['1h', '1h', '1h']);
  });

  it('still does so when the thinking switch was saved as off on an always-thinking model', async () => {
    const { create, runtime } = createRuntime();
    await runtime.chat({ ...agentStep, thinking: { budget_tokens: 0, type: 'disabled' } });

    expect(ttlsOf(create)).toEqual(['1h', '1h', '1h']);
  });

  it('keeps the 5m default at the default effort', async () => {
    const { create, runtime } = createRuntime();
    await runtime.chat({ ...agentStep, reasoning_effort: 'high' });

    expect(ttlsOf(create)).toEqual([undefined, undefined, undefined]);
  });

  it('keeps the 5m default behind a custom endpoint, whose 1h support is unknown', async () => {
    const { create, runtime } = createRuntime({}, 'https://relay.example.com');
    await runtime.chat(agentStep);

    expect(ttlsOf(create)).toEqual([undefined, undefined, undefined]);
  });

  it.each([
    ['5m', 'max', undefined, { type: 'ephemeral' }, '5m'],
    ['1h', 'high', undefined, { ttl: '1h', type: 'ephemeral' }, '1h'],
    ['1h', 'max', 'https://relay.example.com', { type: 'ephemeral' }, '5m'],
  ] as const)(
    'applies %s at effort %s on %s',
    async (contextCachingTTL, effort, baseURL, marker, billed) => {
      const { body, create, pricing } = await runWithPreference(
        { contextCachingTTL, reasoning_effort: effort },
        baseURL,
      );
      expect(body).not.toHaveProperty('contextCachingTTL');
      expect(cacheControlsOf(create)).toEqual([marker, marker, marker]);
      expect(pricing.lookupParams.ttl).toBe(billed);
    },
  );

  it.each([
    ['alias', model, 'high', '1h'],
    ['claude-opus-5', 'claude-2', 'max', undefined],
    ['claude-sonnet-5', 'gpt-4o', 'high', undefined],
    ['claude-opus-5-5', 'anthropic/claude-opus-5', 'high', undefined],
  ] as const)(
    'checks %s mapped to %s before requesting one hour',
    async (logical, upstream, effort, ttl) => {
      const { body, create, pricing } = await runWithPreference({
        contextCachingTTL: '1h',
        model: logical,
        reasoning_effort: effort,
      });
      expect(body.model).toBe(upstream);
      expect(ttlsOf(create)).toEqual([ttl, ttl, ttl]);
      expect(pricing.lookupParams.ttl).toBe(ttl ?? '5m');
    },
  );

  it('requests one hour without tools or a reasoning effort', async () => {
    const { create, runtime } = createRuntime();
    await runtime.chat({ contextCachingTTL: '1h', messages: agentStep.messages, model });

    expect(create.mock.calls[0][0]).toMatchObject({
      messages: [{ content: [{ cache_control: { ttl: '1h', type: 'ephemeral' } }] }],
      system: [{ cache_control: { ttl: '1h', type: 'ephemeral' } }],
    });
  });

  it('does not re-enable a disabled cache for an explicit lifetime', async () => {
    const { body, pricing } = await runWithPreference({
      contextCachingTTL: '1h',
      enabledContextCaching: false,
    });
    expect(JSON.stringify(body)).not.toContain('"cache_control"');
    expect(pricing).toBeUndefined();
  });

  const withPrefill: ChatStreamPayload['messages'] = [
    { content: 'hello', role: 'user' },
    { content: 'prefill', role: 'assistant' },
  ];

  it.each([undefined, true] as const)(
    'records no lifetime after a mapped model drops the only marked block (enabled %s)',
    async (enabledContextCaching) => {
      const { body, pricing } = await runWithPreference({
        contextCachingTTL: '1h',
        enabledContextCaching,
        messages: withPrefill,
        model: 'alias',
        tools: undefined,
      });

      expect(body.model).toBe(model);
      expect(body.messages).toEqual([{ content: [{ text: 'hello', type: 'text' }], role: 'user' }]);
      expect(pricing).toBeUndefined();
    },
  );

  it.each([
    ['5m', 300],
    ['1h', 3600],
  ] as const)(
    'records %s when stripping prefill leaves only the tool breakpoint',
    async (contextCachingTTL, seconds) => {
      const { body, pricing } = await runWithPreference({
        contextCachingTTL,
        messages: withPrefill,
      });

      expect(body.messages).toEqual([{ content: [{ text: 'hello', type: 'text' }], role: 'user' }]);
      expect(body.tools?.[0].cache_control?.type).toBe('ephemeral');
      expect(cacheTTLToSeconds(pricing?.lookupParams.ttl)).toBe(seconds);
    },
  );

  it('records the 1h lifetime and bills each write at the price of its own TTL', async () => {
    const { runtime } = createRuntime({
      cache_creation: { ephemeral_1h_input_tokens: 900_000, ephemeral_5m_input_tokens: 100_000 },
      cache_creation_input_tokens: 1_000_000,
      input_tokens: 0,
      output_tokens: 0,
    });
    const onCompletion = vi.fn();
    const response = await runtime.chat(agentStep, { callback: { onCompletion } });
    await response.text();

    const { pricingOptions, usage } = onCompletion.mock.calls[0][0];
    const cacheWrite = anthropicChatModels
      .find((card) => card.id === model)!
      .pricing!.units.find((unit) => unit.name === 'textInput_cacheWrite') as any;
    const { '1h': oneHour, '5m': fiveMinutes } = cacheWrite.lookup.prices;

    expect(pricingOptions.lookupParams.ttl).toBe('1h');
    expect(usage.inputWriteCacheTokens).toBe(1_000_000);
    expect(usage.inputWriteCacheTokens1h).toBe(900_000);
    expect(usage.cost).toBeCloseTo(0.9 * oneHour + 0.1 * fiveMinutes, 6);
  });
});
