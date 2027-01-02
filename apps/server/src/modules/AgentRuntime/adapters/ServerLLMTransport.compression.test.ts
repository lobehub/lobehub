// @vitest-environment node
import { createCallbacksTransformer, ModelRuntime } from '@lobechat/model-runtime';
import { expect, it, vi } from 'vitest';

import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import type { RuntimeExecutorContext } from '../context';
import { ServerLLMTransport } from './ServerLLMTransport';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(async () => undefined),
}));

vi.mock('../llmRelay/resolveLlmExecutionSite', () => ({
  resolveLlmExecutionSite: vi.fn(async () => ({ site: 'server' })),
}));

it('streams text parts into a compression summary in order', async () => {
  const chat = vi.fn().mockImplementation(async (_payload, { callback }) => {
    const stream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue('event: text\n');
        controller.enqueue('data: "First "\n\n');
        controller.enqueue('event: content_part\n');
        controller.enqueue('data: {"content":"second","partType":"text"}\n\n');
        controller.enqueue('event: content_part\n');
        controller.enqueue('data: {"content":"not text","partType":"image"}\n\n');
        controller.enqueue('event: usage\n');
        controller.enqueue('data: {"totalTokens":11}\n\n');
        controller.close();
      },
    });
    return new Response(stream.pipeThrough(createCallbacksTransformer(callback)));
  });
  vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
  const ctx = { topicId: 'topic-1', userId: 'user-1' } as RuntimeExecutorContext;
  const onText = vi.fn();
  const onFinish = vi.fn();

  const result = await new ServerLLMTransport(ctx).stream(
    { messages: [], model: 'gemini-3-pro', provider: 'google' },
    { onFinish, onText },
  );

  expect(result).toEqual({ content: 'First second', usage: { totalTokens: 11 } });
  expect(onText.mock.calls).toEqual([['First '], ['second']]);
  expect(onFinish).toHaveBeenCalledExactlyOnceWith(result);
});
