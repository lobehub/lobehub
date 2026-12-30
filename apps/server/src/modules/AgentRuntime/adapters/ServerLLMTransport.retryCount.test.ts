// @vitest-environment node
import type { LLMAttemptInput } from '@lobechat/agent-runtime';
import { ModelRuntime } from '@lobechat/model-runtime';
import { expect, it, vi } from 'vitest';

import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import {
  createStepObservation,
  runInAgentDelivery,
  startLlmCallObservation,
} from '@/server/utils/agentLoopObservation';

import type { RuntimeExecutorContext } from '../context';
import { ServerLLMTransport } from './ServerLLMTransport';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(async () => undefined),
  resolveServerModel: vi.fn(),
}));
vi.mock('../llmRelay/resolveLlmExecutionSite', () => ({
  resolveLlmExecutionSite: vi.fn(async () => ({ site: 'server' })),
}));

const attempt = (number: number) =>
  ({
    assistantMessageId: 'msg-1',
    attempt: number,
    context: {
      messages: [{ content: 'Question', role: 'user' }],
      modelParameters: {},
      replayAssistantReasoning: false,
      resolvedTools: {
        enabledToolIds: [],
        executorMap: {},
        manifestMap: {},
        promptManifestMap: {},
        sourceMap: {},
        tools: [],
      },
    },
    events: [],
    maxAttempts: 6,
    model: 'gpt-4o',
    provider: 'openai',
    state: {},
  }) as unknown as LLMAttemptInput;

it('counts a retry when the next attempt starts, not while a stopped run waits for it', async () => {
  const chat = vi.fn(async () => new Response(''));
  vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
  const transport = new ServerLLMTransport({
    operationId: 'op-1',
    serverDB: {},
    stepIndex: 0,
    streamManager: { publishStreamChunk: vi.fn(), publishStreamEvent: vi.fn() },
    toolExecutionService: {},
    userId: 'user-1',
  } as unknown as RuntimeExecutorContext);
  const step = createStepObservation('op-1', 0);

  await runInAgentDelivery(async () => {
    await step.timer.time('runStep', async () => {
      startLlmCallObservation({ model: 'gpt-4o', provider: 'openai' });
      await transport.runAttempt(attempt(1));
      const error = transport.retryPolicy.classifyError(new Error('network timeout'));
      await transport.retryPolicy.onRetry?.({ attempt: 1, delayMs: 0, error, maxAttempts: 6 });
      expect(step.llm[0].attempts).toBeUndefined();

      await transport.runAttempt(attempt(2));
      expect(step.llm[0].attempts).toBe(2);
    });
    return new Response('{}');
  });
  expect(chat).toHaveBeenCalledTimes(2);
});
