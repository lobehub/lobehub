// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

import type { ChatMethodOptions, ChatStreamPayload } from '../../types';
import { createRouterRuntime } from './createRuntime';

const attempts = vi.hoisted(() => [] as [string, ChatStreamPayload][]);

vi.mock('./baseRuntimeMap', () => {
  const provider = (apiType: string) =>
    class {
      async chat(payload: ChatStreamPayload, options?: ChatMethodOptions) {
        attempts.push([apiType, payload]);
        if (payload.model === 'stream-model') {
          if (apiType === 'anthropic') {
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new Error('interrupted'));
                },
              }),
            );
          }
          await options?.callback?.onFinal?.({ text: 'answer' });
          return new Response('answer');
        }
        throw new Error('try next route');
      }
    };
  return {
    baseRuntimeMap: {
      anthropic: provider('anthropic'),
      bedrock: provider('bedrock'),
      openai: provider('openai'),
    },
  };
});

beforeEach(() => {
  attempts.length = 0;
});

it('drops the preference on a successful cross-protocol fallback after a stream interruption', async () => {
  const finished = vi.fn();
  const Runtime = createRouterRuntime({
    id: 'test-router',
    onRouteAttemptFinished: finished,
    routers: [
      { apiType: 'anthropic', models: ['stream-model'], options: [{}, { apiType: 'openai' }] },
    ],
    shouldFallbackChatAttempt: () => true,
  });
  const response = await new Runtime().chat({
    contextCachingTTL: '1h',
    messages: [],
    model: 'stream-model',
  });

  expect(await response.text()).toBe('answer');
  expect(finished.mock.calls.map(([result]) => result.outcome)).toEqual([
    'interrupted',
    'completed',
  ]);
  expect(attempts).toEqual([
    ['anthropic', { contextCachingTTL: '1h', messages: [], model: 'stream-model' }],
    ['openai', { messages: [], model: 'stream-model' }],
  ]);
});

it.each(['direct', 'observed', 'stream'])(
  'keeps cache preferences local to eligible attempts during %s fallback',
  async (mode) => {
    const Runtime = createRouterRuntime({
      id: 'test-router',
      ...(mode !== 'direct' && { onRouteAttemptFinished: vi.fn() }),
      ...(mode === 'stream' && { shouldFallbackChatAttempt: () => true }),
      routers: [
        {
          apiType: 'anthropic',
          models: ['claude'],
          options: [{}, { apiType: 'openai' }, { apiType: 'bedrock' }],
        },
      ],
    });
    const request = { messages: [], model: 'claude' };
    await expect(new Runtime().chat({ ...request, contextCachingTTL: '1h' })).rejects.toThrow(
      'try next route',
    );
    expect(attempts).toEqual([
      ['anthropic', { messages: [], model: 'claude', contextCachingTTL: '1h' }],
      ['openai', request],
      ['bedrock', { messages: [], model: 'claude', contextCachingTTL: '1h' }],
    ]);
  },
);
