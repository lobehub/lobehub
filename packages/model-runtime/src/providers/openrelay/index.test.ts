// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeOpenRelayAI } from './index';

const defaultBaseURL = 'https://inference.openrelay.inc/v1';

testProvider({
  Runtime: LobeOpenRelayAI,
  provider: ModelProvider.OpenRelay,
  defaultBaseURL,
  chatDebugEnv: 'DEBUG_OPENRELAY_CHAT_COMPLETION',
  chatModel: 'openrelay/gemma-4-31b',
});

let instance: InstanceType<typeof LobeOpenRelayAI>;

beforeEach(() => {
  instance = new LobeOpenRelayAI({ apiKey: 'test' });

  vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
    new ReadableStream() as any,
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('LobeOpenRelayAI', () => {
  it.each(['none', 'low', 'high', 'max'] as const)(
    'sends reasoning_effort %s unchanged',
    async (effort) => {
      await instance.chat({
        messages: [{ content: 'Hello', role: 'user' }],
        model: 'openrelay/kimi-k3.1-pro',
        reasoning_effort: effort,
        temperature: 1,
      });

      const payload = (instance['client'].chat.completions.create as any).mock.calls[0][0];
      expect(payload.reasoning_effort).toBe(effort);
      expect(payload.model).toBe('openrelay/kimi-k3.1-pro');
      expect(payload).not.toHaveProperty('thinking');
    },
  );

  it('sends tools in the OpenAI format', async () => {
    const tools = [
      {
        function: {
          description: 'Get the weather',
          name: 'get_weather',
          parameters: { properties: { city: { type: 'string' } }, type: 'object' },
        },
        type: 'function' as const,
      },
    ];

    await instance.chat({
      messages: [{ content: 'Weather in Paris?', role: 'user' }],
      model: 'openrelay/glm-5.3-flash',
      temperature: 1,
      tools,
    });

    const payload = (instance['client'].chat.completions.create as any).mock.calls[0][0];
    expect(payload.tools).toEqual(tools);
  });

  it('requests float embeddings for bge-m3', async () => {
    const create = vi.spyOn(instance['client'].embeddings, 'create').mockResolvedValue({
      data: [{ embedding: [0.1, 0.2], index: 0, object: 'embedding' }],
      model: 'openrelay/bge-m3',
      object: 'list',
      usage: { prompt_tokens: 2, total_tokens: 2 },
    } as any);

    const result = await instance.embeddings({ input: 'hello', model: 'openrelay/bge-m3' });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        encoding_format: 'float',
        input: 'hello',
        model: 'openrelay/bge-m3',
      }),
      expect.anything(),
    );
    expect(result).toEqual([[0.1, 0.2]]);
  });
});
