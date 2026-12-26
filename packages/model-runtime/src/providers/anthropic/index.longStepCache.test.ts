// @vitest-environment node
import anthropicChatModels from 'model-bank/anthropic';
import { describe, expect, it, vi } from 'vitest';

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
  const runtime = new LobeAnthropicAI({ apiKey: 'test', baseURL });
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

const ttlsOf = (create: ReturnType<typeof createRuntime>['create']) => {
  const body = create.mock.calls[0][0] as any;
  return [body.tools.at(-1), body.system.at(-1), body.messages.at(-1).content.at(-1)].map(
    (block) => block.cache_control?.ttl,
  );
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
