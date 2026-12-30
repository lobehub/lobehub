// @vitest-environment node
import type { AgentState } from '@lobechat/agent-runtime';
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import type { RuntimeExecutorContext } from '../context';
import { createRuntimeExecutors } from '../RuntimeExecutors';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn().mockResolvedValue(undefined),
  resolveServerModel: vi.fn(),
}));

const createMockState = (): AgentState =>
  ({
    cost: {
      calculatedAt: '2026-12-29T00:00:00.000Z',
      currency: 'USD',
      llm: { byModel: [], currency: 'USD', total: 0 },
      tools: { byTool: [], currency: 'USD', total: 0 },
      total: 0,
    },
    createdAt: '2026-12-29T00:00:00.000Z',
    lastModified: '2026-12-29T00:00:00.000Z',
    maxSteps: 10,
    messages: [{ content: 'Hello', id: 'user-1', role: 'user' }],
    metadata: { agentId: 'agent-1', topicId: 'topic-1' },
    operationId: 'op-123',
    origin: { agentId: 'agent-1', topicId: 'topic-1' },
    status: 'running',
    stepCount: 0,
    toolManifestMap: {},
    usage: {
      humanInteraction: {
        approvalRequests: 0,
        promptRequests: 0,
        selectRequests: 0,
        totalWaitingTimeMs: 0,
      },
      llm: { apiCalls: 0, processingTimeMs: 0, tokens: { input: 0, output: 0, total: 0 } },
      tools: { byTool: [], totalCalls: 0, totalTimeMs: 0 },
    },
  }) as unknown as AgentState;

const createStreamError = () => ({
  body: { message: 'terminated', provider: 'lobehub' },
  message: 'terminated',
  type: AgentRuntimeErrorType.ProviderStreamInterrupted,
});

describe('ServerLLMTransport ProviderStreamInterrupted zero-cost retry policy', () => {
  let mockMessageModel: any;
  let mockStreamManager: any;
  let ctx: RuntimeExecutorContext;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    mockMessageModel = {
      create: vi.fn().mockResolvedValue({ id: 'msg-123' }),
      findById: vi.fn().mockResolvedValue({ id: 'parent-msg-123' }),
      query: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue(undefined),
    };
    mockStreamManager = {
      deleteStreamEvents: vi.fn().mockResolvedValue(undefined),
      publishStreamChunk: vi.fn().mockResolvedValue('evt-1'),
      publishStreamEvent: vi.fn().mockResolvedValue('evt-2'),
    };
    ctx = {
      messageModel: mockMessageModel,
      operationId: 'op-123',
      serverDB: {} as any,
      stepIndex: 0,
      streamManager: mockStreamManager,
      topicId: 'topic-1',
      userId: 'user-1',
    } as unknown as RuntimeExecutorContext;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const makeInstruction = (provider: string, model: string) => ({
    payload: {
      messages: [{ content: 'Hello', role: 'user' }],
      model,
      parentMessageId: 'parent-msg-123',
      provider,
      tools: [],
    },
    type: 'call_llm' as const,
  });

  it('retries lobehub ProviderStreamInterrupted when output and billing are strictly zero', async () => {
    vi.useFakeTimers();

    const mockChat = vi
      .fn()
      .mockImplementationOnce(async (_payload: any, options: any) => {
        await options.callback.onError?.(createStreamError());
        return new Response('done');
      })
      .mockImplementationOnce(async (_payload: any, options: any) => {
        await options.callback.onText?.('recovered');
        await options.callback.onCompletion?.({
          finishReason: 'stop',
          usage: { totalInputTokens: 10, totalOutputTokens: 2, totalTokens: 12 },
        });
        return new Response('done');
      });

    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      chat: mockChat,
      handleChatStreamError: vi.fn(),
    } as any);

    const executors = createRuntimeExecutors(ctx);
    const resultPromise = executors.call_llm!(
      makeInstruction('lobehub', 'gemini-2.5-flash'),
      createMockState(),
    );

    await vi.runOnlyPendingTimersAsync();
    const result = await resultPromise;

    expect(mockChat).toHaveBeenCalledTimes(2);
    expect(result.nextContext?.phase).toBe('llm_result');
    expect(mockMessageModel.update).toHaveBeenCalledWith(
      'msg-123',
      expect.objectContaining({ content: 'recovered' }),
    );
    expect(mockStreamManager.publishStreamEvent).toHaveBeenCalledWith(
      'op-123',
      expect.objectContaining({
        data: expect.objectContaining({
          attempt: 2,
          errorType: AgentRuntimeErrorType.ProviderStreamInterrupted,
        }),
        type: 'stream_retry',
      }),
    );
  });

  it.each([
    [
      'partial text emitted',
      async (options: any) => {
        await options.callback.onText?.('partial');
        await options.callback.onError?.(createStreamError());
      },
    ],
    [
      'reasoning emitted',
      async (options: any) => {
        await options.callback.onThinking?.('thinking...');
        await options.callback.onError?.(createStreamError());
      },
    ],
    [
      'image emitted',
      async (options: any) => {
        await options.callback.onContentPart?.({
          content: 'AQID',
          mimeType: 'image/png',
          partType: 'image',
        });
        await options.callback.onError?.(createStreamError());
      },
    ],
    [
      'tool call emitted',
      async (options: any) => {
        await options.callback.onToolsCalling?.({
          toolsCalling: [
            { function: { arguments: '{}', name: 'search' }, id: 'c1', type: 'function' },
          ],
        });
        await options.callback.onError?.(createStreamError());
      },
    ],
    [
      'output tokens reported',
      async (options: any) => {
        await options.callback.onCompletion?.({
          usage: { totalInputTokens: 10, totalOutputTokens: 5, totalTokens: 15 },
        });
        await options.callback.onError?.(createStreamError());
      },
    ],
    [
      'cost reported',
      async (options: any) => {
        await options.callback.onCompletion?.({
          usage: { cost: 0.001, totalInputTokens: 10 },
        });
        await options.callback.onError?.(createStreamError());
      },
    ],
    [
      'providerReportedCost reported without usage',
      async (options: any) => {
        await options.callback.onCompletion?.({
          providerReportedCost: 0.0012,
        });
        await options.callback.onError?.(createStreamError());
      },
    ],
  ])('never retries lobehub ProviderStreamInterrupted when %s', async (_label, emitBeforeError) => {
    const mockChat = vi.fn().mockImplementation(async (_payload: any, options: any) => {
      await emitBeforeError(options);
      return new Response('done');
    });

    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      chat: mockChat,
      handleChatStreamError: vi.fn(),
    } as any);

    const executors = createRuntimeExecutors(ctx);
    await expect(
      executors.call_llm!(makeInstruction('lobehub', 'gemini-2.5-flash'), createMockState()),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.ProviderStreamInterrupted,
    });

    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(
      mockStreamManager.publishStreamEvent.mock.calls.some(
        ([, event]: [string, { type: string }]) => event.type === 'stream_retry',
      ),
    ).toBe(false);
  });

  it('never retries third-party ProviderStreamInterrupted once text or billing was observed', async () => {
    const mockChat = vi.fn().mockImplementation(async (_payload: any, options: any) => {
      await options.callback.onText?.('already streamed');
      await options.callback.onError?.(createStreamError());
      return new Response('done');
    });

    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      chat: mockChat,
      handleChatStreamError: vi.fn(),
    } as any);

    const executors = createRuntimeExecutors(ctx);
    await expect(
      executors.call_llm!(makeInstruction('openai', 'gpt-5'), createMockState()),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.ProviderStreamInterrupted,
    });

    expect(mockChat).toHaveBeenCalledTimes(1);
  });

  it('never retries third-party ProviderStreamInterrupted when providerReportedCost was reported without usage', async () => {
    const mockChat = vi.fn().mockImplementation(async (_payload: any, options: any) => {
      await options.callback.onCompletion?.({
        providerReportedCost: 0.0012,
      });
      await options.callback.onError?.(createStreamError());
      return new Response('done');
    });

    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      chat: mockChat,
      handleChatStreamError: vi.fn(),
    } as any);

    const executors = createRuntimeExecutors(ctx);
    await expect(
      executors.call_llm!(makeInstruction('anthropic', 'claude-sonnet-4-5'), createMockState()),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.ProviderStreamInterrupted,
    });

    expect(mockChat).toHaveBeenCalledTimes(1);
  });
});
