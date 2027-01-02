import { describe, expect, it, vi } from 'vitest';

import { createChatStreamFallbackResponse } from './chatStreamFallback';
import type { RouteAttemptFinished } from './routeAttempt';

const interruptedResult: RouteAttemptFinished = {
  apiType: 'openai',
  attemptId: 'attempt-0',
  channelId: 'openrouter',
  completedAt: 2000,
  diagnostics: {},
  durationMs: 1000,
  error: new Error('stream interrupted'),
  model: 'deepseek-flash',
  optionIndex: 0,
  outcome: 'interrupted',
  providerId: 'lobehub',
  requestId: 'req-1',
  routerId: 'deepseek-v4',
  startedAt: 1000,
  streaming: true,
  success: false,
};

describe('createChatStreamFallbackResponse', () => {
  it('does not replay tail fallback channels when replacement startAttempt throws after EOF', async () => {
    const tailError = new Error('402 Insufficient Balance');
    const onSettled = vi.fn();
    const discard = vi.fn();
    const commit = vi.fn(async () => {});

    const startAttempt = vi.fn(async (index: number) => {
      if (index === 0) {
        const response = new Response(
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          }),
        );
        return {
          index: 0,
          observation: {
            commit,
            discard,
            finished: Promise.resolve(interruptedResult),
            hasVisibleOutput: () => false,
          },
          reader: response.body!.getReader(),
          response,
        };
      }

      throw tailError;
    });

    const response = await createChatStreamFallbackResponse({
      onSettled,
      shouldFallback: async () => true,
      startAttempt,
      totalAttempts: 2,
    });

    await expect(response.text()).rejects.toThrow('402 Insufficient Balance');
    expect(startAttempt).toHaveBeenCalledTimes(2);
    expect(startAttempt).toHaveBeenNthCalledWith(1, 0);
    expect(startAttempt).toHaveBeenNthCalledWith(2, 1);
    expect(discard).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });
});
