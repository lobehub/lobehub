// @vitest-environment node
import type { InvokeModelWithResponseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatStreamPayload } from '../../types/chat';
import { LobeBedrockAI } from './index';

const supported = 'global.anthropic.claude-sonnet-4-6';
const older = 'us.anthropic.claude-sonnet-4-20250514-v1:0';

afterEach(() => vi.restoreAllMocks());

const runRequest = async (modelId: string, payload: ChatStreamPayload) => {
  const { model } = payload;
  const runtime = new LobeBedrockAI({ apiKey: 'test', modelIdMapping: { [model]: modelId } });
  const send = vi.spyOn(runtime['client'], 'send').mockResolvedValue({
    body: {
      async *[Symbol.asyncIterator]() {
        yield { type: 'message_start', message: { id: 'msg_1', usage: {} } };
        yield { type: 'message_stop' };
      },
    },
  } as any);
  const onCompletion = vi.fn();
  const response = await runtime.chat(payload, { callback: { onCompletion } });
  await response.text();

  const { input } = send.mock.calls[0][0] as InvokeModelWithResponseStreamCommand;
  const body = JSON.parse(input.body as string);
  expect(input.modelId).toBe(modelId);
  return { body, pricing: onCompletion.mock.calls[0][0].pricingOptions };
};

describe('Bedrock Claude cache lifetime', () => {
  it.each([undefined, true] as const)(
    'records no lifetime after stripping the only breakpoint (enabled %s)',
    async (enabledContextCaching) => {
      const { body, pricing } = await runRequest(supported, {
        contextCachingTTL: '1h',
        enabledContextCaching,
        messages: [
          { content: 'hello', role: 'user' },
          { content: 'prefill', role: 'assistant' },
        ],
        model: 'alias',
      });
      expect(body.messages).toEqual([{ content: [{ text: 'hello', type: 'text' }], role: 'user' }]);
      expect(pricing).toBeUndefined();
    },
  );

  it.each([
    ['alias', supported, '1h', 'high', true, '1h'],
    ['alias', 'global.anthropic.claude-sonnet-4-5-20250929-v1:0', '1h', 'high', true, '1h'],
    [supported, older, '1h', 'max', true, '5m'],
    ['alias', 'anthropic.claude-mythos-preview', '1h', 'max', true, '5m'],
    ['alias', 'global.anthropic.claude-opus-5-6', '5m', 'max', true, '5m'],
    ['alias', supported, '1h', 'high', false, undefined],
  ] as const)(
    'uses %s mapped to %s for %s at %s with caching %s',
    async (model, modelId, contextCachingTTL, effort, enabledContextCaching, expected) => {
      const { body, pricing } = await runRequest(modelId, {
        contextCachingTTL,
        enabledContextCaching,
        messages: [
          { content: 'Be brief.', role: 'system' },
          { content: 'Hello', role: 'user' },
        ],
        model,
        reasoning_effort: effort,
        tools: [{ function: { name: 'search', parameters: {} }, type: 'function' }],
      });
      const marker = expected && { type: 'ephemeral', ...(expected === '1h' && { ttl: '1h' }) };
      expect(body).not.toHaveProperty('contextCachingTTL');
      expect(body.tools[0].cache_control).toEqual(marker);
      expect(body.system[0].cache_control).toEqual(marker);
      expect(body.messages[0].content[0].cache_control).toEqual(marker);
      expect(pricing?.lookupParams.ttl).toBe(expected);
    },
  );
});
