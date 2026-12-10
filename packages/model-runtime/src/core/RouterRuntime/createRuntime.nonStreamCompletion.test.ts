import type { ModelUsage } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  EmbeddingsOptions,
  EmbeddingsPayload,
  GenerateObjectOptions,
  GenerateObjectPayload,
} from '../../types';
import type { LobeRuntimeAI } from '../BaseAI';
import { createRouterRuntime } from './createRuntime';
import type { RouteAttemptFinished } from './routeAttempt';

const usage: ModelUsage = {
  inputCachedTokens: 4,
  totalInputTokens: 10,
  totalOutputTokens: 5,
};

/** Each channel behaves as listed in `failures`: a failing channel reports usage, then throws. */
const createRuntime = ({
  failures = [],
  withFinishedHook = true,
}: { failures?: string[]; withFinishedHook?: boolean } = {}) => {
  class MockRuntime implements LobeRuntimeAI {
    constructor(private readonly options: { channel: string }) {}

    async embeddings(_payload: EmbeddingsPayload, options?: EmbeddingsOptions) {
      return this.respond(options, [[0.1]]);
    }

    async generateObject(_payload: GenerateObjectPayload, options?: GenerateObjectOptions) {
      return this.respond(options, { ok: true });
    }

    private async respond<T>(
      options: { onUsage?: GenerateObjectOptions['onUsage'] } | undefined,
      result: T,
    ) {
      // Providers only report usage when the caller passed `onUsage`.
      await options?.onUsage?.(usage);
      if (failures.includes(this.options.channel))
        throw new Error(`${this.options.channel} failed`);
      return result;
    }
  }

  const onRouteAttempt = vi.fn(async () => {});
  const onRouteAttemptFinished = vi.fn(async (_result: RouteAttemptFinished) => {});
  const Runtime = createRouterRuntime({
    id: 'lobehub',
    onRouteAttempt,
    ...(withFinishedHook ? { onRouteAttemptFinished } : {}),
    routers: [
      {
        apiType: 'openai',
        id: 'router-1',
        models: ['model-x'],
        options: [
          { channel: 'channel-a', id: 'channel-a' },
          { channel: 'channel-b', id: 'channel-b' },
        ],
        runtime: MockRuntime as any,
      },
    ],
  });

  return { onRouteAttempt, onRouteAttemptFinished, runtime: new Runtime({ apiKey: 'test' }) };
};

const call = (
  runtime: any,
  method: 'embeddings' | 'generateObject',
  options: Record<string, unknown> = {},
) =>
  method === 'generateObject'
    ? runtime.generateObject({ messages: [], model: 'model-x', schema: {} }, options)
    : runtime.embeddings({ input: 'hi', model: 'model-x' }, options);

describe('createRouterRuntime non-streaming attempt completion', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['generateObject', 'embeddings'] as const)(
    'reports a completed %s attempt with its usage and no streaming timings',
    async (method) => {
      const { onRouteAttempt, onRouteAttemptFinished, runtime } = createRuntime();
      const onUsage = vi.fn();

      await call(runtime, method, { metadata: { trigger: 'channel' }, onUsage });

      await vi.waitFor(() => expect(onRouteAttemptFinished).toHaveBeenCalledTimes(1));
      const [finished] = onRouteAttemptFinished.mock.calls[0];
      expect(finished).toMatchObject({
        channelId: 'channel-a',
        completedAt: expect.any(Number),
        durationMs: expect.any(Number),
        metadata: { trigger: 'channel' },
        outcome: 'completed',
        streaming: false,
        success: true,
        usage,
      });
      // A whole response has no first-token time; total latency must not pose as TTFT.
      expect(finished.speed).toBeUndefined();
      expect(finished.attemptId).toBe((onRouteAttempt.mock.calls[0] as any[])[0].attemptId);
      // Success handling waits for the terminal report, as it does for chat.
      expect(onRouteAttempt).toHaveBeenCalledWith(
        expect.objectContaining({ completionPending: true, success: true }),
      );
      // The caller still receives the usage, tagged with the serving attempt.
      expect(onUsage).toHaveBeenCalledWith(
        usage,
        expect.objectContaining({
          routeAttempt: expect.objectContaining({ attemptId: finished.attemptId }),
        }),
      );
    },
  );

  it('reports createImage usage carried on its result', async () => {
    class ImageRuntime implements LobeRuntimeAI {
      async createImage() {
        return { imageUrl: 'https://img', modelUsage: usage };
      }
    }
    const onRouteAttemptFinished = vi.fn(async (_result: RouteAttemptFinished) => {});
    const Runtime = createRouterRuntime({
      id: 'lobehub',
      onRouteAttempt: async () => {},
      onRouteAttemptFinished,
      routers: [
        {
          apiType: 'openai',
          models: ['image-x'],
          options: { id: 'channel-1' },
          runtime: ImageRuntime as any,
        },
      ],
    });

    await new Runtime({ apiKey: 'test' }).createImage({
      model: 'image-x',
      params: { prompt: 'cat' } as any,
    });

    await vi.waitFor(() => expect(onRouteAttemptFinished).toHaveBeenCalledTimes(1));
    expect(onRouteAttemptFinished.mock.calls[0][0]).toMatchObject({
      channelId: 'channel-1',
      outcome: 'completed',
      streaming: false,
      usage,
    });
  });

  it('captures usage when the caller passed no onUsage', async () => {
    const { onRouteAttemptFinished, runtime } = createRuntime();

    await call(runtime, 'generateObject');

    await vi.waitFor(() => expect(onRouteAttemptFinished).toHaveBeenCalledTimes(1));
    expect(onRouteAttemptFinished.mock.calls[0][0].usage).toEqual(usage);
  });

  it('reports a failed attempt before falling back to the next channel', async () => {
    const { onRouteAttemptFinished, runtime } = createRuntime({ failures: ['channel-a'] });

    await call(runtime, 'generateObject');

    await vi.waitFor(() => expect(onRouteAttemptFinished).toHaveBeenCalledTimes(2));
    const [failed, completed] = onRouteAttemptFinished.mock.calls.map(([result]) => result);
    expect(failed).toMatchObject({
      channelId: 'channel-a',
      error: expect.objectContaining({ message: 'channel-a failed' }),
      outcome: 'failed',
      streaming: false,
      success: false,
      usage,
    });
    expect(completed).toMatchObject({ channelId: 'channel-b', outcome: 'completed' });
    expect(failed.requestId).toBe(completed.requestId);
  });

  it('reports a cancelled attempt as cancelled', async () => {
    const { onRouteAttempt, onRouteAttemptFinished, runtime } = createRuntime({
      failures: ['channel-a'],
    });
    const controller = new AbortController();
    controller.abort();

    await expect(call(runtime, 'generateObject', { signal: controller.signal })).rejects.toThrow();

    await vi.waitFor(() => expect(onRouteAttemptFinished).toHaveBeenCalledTimes(1));
    expect(onRouteAttemptFinished.mock.calls[0][0].outcome).toBe('cancelled');
    expect(onRouteAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ completionPending: true, success: false }),
    );
  });

  it('keeps the call-return report authoritative without a terminal hook', async () => {
    const { onRouteAttempt, runtime } = createRuntime({ withFinishedHook: false });

    await call(runtime, 'generateObject');

    expect(onRouteAttempt).toHaveBeenCalledTimes(1);
    expect((onRouteAttempt.mock.calls[0] as any[])[0]).not.toHaveProperty('completionPending');
  });
});
