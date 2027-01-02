import type { AgentEvent, BlobStore } from '@lobechat/agent-runtime';
import { ToolNameResolver } from '@lobechat/context-engine';
import type { ChatMethodOptions, ModelRuntime } from '@lobechat/model-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runWithInvocationDeadline } from '@/server/utils/invocationDeadline';

import type { RuntimeExecutorContext } from '../context';
import { formatErrorForState } from '../formatErrorForState';
import { createServerCallLlmAttempt } from './serverCallLlmAttempt';
import type { ServerCallLlmTooling } from './serverCallLlmTooling';

const recordModelCompletionFailureMock = vi.hoisted(() => vi.fn());

/**
 * Behaves like a real runtime error hook: the trace id is attached only after an async side
 * effect (writing the error log), so the attempt must await the hook before rethrowing.
 */
const attachTraceIdLater = async (error: { _responseBody?: unknown }) => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  error._responseBody = { traceId: 'trace-1' };
};

vi.mock('@lobechat/model-runtime', async () => {
  const { isEmptyModelCompletion, ModelEmptyError } =
    await import('../../../../../../packages/model-runtime/src/errors/modelEmptyCompletion');
  const { isModelRefusalFinishReason, ModelRefusalError } =
    await import('../../../../../../packages/model-runtime/src/errors/modelRefusal');
  const { isOutputLimitReachedWithoutAnswer, ModelOutputLimitError } =
    await import('../../../../../../packages/model-runtime/src/errors/modelOutputLimit');
  const { consumeStreamUntilDone } =
    await import('../../../../../../packages/model-runtime/src/utils/consumeStream');
  const { cacheTTLToSeconds } =
    await import('../../../../../../packages/model-runtime/src/core/protocols/anthropicMessages/resolveCacheTTL');
  const { resolveImplicitCacheTTLSeconds } =
    await import('../../../../../../packages/model-runtime/src/utils/implicitCacheTTL');

  return {
    cacheTTLToSeconds,
    consumeStreamUntilDone,
    disableStreamModels: new Set(['o1-pro']),
    isEmptyModelCompletion,
    isModelRefusalFinishReason,
    isOutputLimitReachedWithoutAnswer,
    ModelEmptyError,
    ModelOutputLimitError,
    ModelRefusalError,
    resolveImplicitCacheTTLSeconds,
  };
});

vi.mock('@/business/server/recordModelCompletionFailure', () => ({
  recordModelCompletionFailure: recordModelCompletionFailureMock,
}));

vi.mock('@/envs/file', () => ({
  fileEnv: { NEXT_PUBLIC_S3_FILE_PATH: 'files' },
}));

const toolName = new ToolNameResolver().generate('workspace', 'search', 'builtin');
const resolved = {
  enabledToolIds: ['workspace'],
  executorMap: { workspace: 'server' },
  manifestMap: {},
  promptManifestMap: {},
  sourceMap: { workspace: 'builtin' },
  tools: [
    {
      function: {
        description: 'Search the workspace',
        name: toolName,
        parameters: { type: 'object' },
      },
      type: 'function',
    },
  ],
} as ServerCallLlmTooling['resolved'];

const createAttempt = (
  runCallbacks: (options: ChatMethodOptions) => Promise<void>,
  blobStore?: BlobStore,
  attemptOverrides?: {
    agentShare?: { agentId: string; shareId: string; visitorUserId: string };
    billingAgentId?: string;
    clientIp?: string;
    contextCachingTTL?: '5m' | '1h';
    enabledContextCaching?: boolean;
    enforceInvocationDeadline?: boolean;
    executionModel?: string;
    model?: string;
    provider?: string;
    userAgent?: string;
    watchResponse?: boolean;
  },
  abortSignal?: AbortSignal,
) => {
  const publishStreamChunk = vi.fn().mockResolvedValue('event-1');
  const streamManager = {
    publishStreamChunk,
    publishStreamEvent: vi.fn().mockResolvedValue('event-2'),
  } as unknown as RuntimeExecutorContext['streamManager'];
  const ctx = {
    abortSignal,
    messageModel: {} as RuntimeExecutorContext['messageModel'],
    operationId: 'operation-1',
    serverDB: {} as RuntimeExecutorContext['serverDB'],
    stepIndex: 2,
    streamManager,
    toolExecutionService: {} as RuntimeExecutorContext['toolExecutionService'],
    userId: 'user-1',
  } satisfies RuntimeExecutorContext;
  const chat = vi.fn(async (_payload, options?: ChatMethodOptions) => {
    await runCallbacks(options!);
    return new Response('done');
  });
  const handleChatStreamError = vi.fn();
  const events: AgentEvent[] = [];
  const onFirstChunk = vi.fn();
  const { contextCachingTTL, enabledContextCaching, ...overrides } = attemptOverrides ?? {};
  const attempt = createServerCallLlmAttempt({
    attempt: 1,
    blobStore,
    chatPayload: {
      contextCachingTTL,
      enabledContextCaching,
      messages: [{ content: 'Question', role: 'user' }],
      model: 'test-model',
      stream: true,
      tools: resolved.tools,
    },
    ctx,
    events,
    llmCallId: 'operation-1:2:g:1',
    maxAttempts: 3,
    messageCount: 1,
    model: 'test-model',
    modelRuntime: { chat, handleChatStreamError } as unknown as Pick<
      ModelRuntime,
      'chat' | 'handleChatStreamError'
    >,
    onFirstChunk,
    operationLogId: 'operation-1:2',
    provider: 'test-provider',
    resolved,
    topicId: 'topic-1',
    trigger: 'user',
    ...overrides,
  });

  return { attempt, chat, events, handleChatStreamError, onFirstChunk, publishStreamChunk };
};

describe('ServerCallLlmAttempt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('collects callback output and exposes a completed attempt snapshot', async () => {
    const rawToolCall = {
      function: { arguments: '{"query":"docs"}', name: toolName },
      id: 'call-1',
      type: 'function' as const,
    };
    const { attempt, events, onFirstChunk, publishStreamChunk } = createAttempt(
      async ({ callback }) => {
        await callback?.onText?.('Visible answer');
        await callback?.onThinking?.('Reasoning');
        await callback?.onGrounding?.({ searchQueries: ['docs'] });
        await callback?.onToolsCalling?.({ chunk: [], toolsCalling: [rawToolCall] });
        await callback?.onCompletion?.({
          finishReason: 'tool_use',
          reasoning: { content: 'Reasoning', signature: 'encrypted-signature' },
          speed: { tps: 20, ttft: 100 },
          text: '',
          usage: { totalInputTokens: 10, totalOutputTokens: 5, totalTokens: 15 },
        });
      },
    );

    await attempt.execute();

    const snapshot = attempt.snapshot();

    expect(snapshot.content).toBe('Visible answer');
    expect(snapshot.thinkingContent).toBe('Reasoning');
    expect(snapshot.grounding).toEqual({ searchQueries: ['docs'] });
    expect(snapshot.reasoning).toEqual({
      content: 'Reasoning',
      signature: 'encrypted-signature',
    });
    expect(snapshot.finishReason).toBe('tool_use');
    expect(snapshot.speed).toEqual({ tps: 20, ttft: 100 });
    expect(snapshot.usage).toEqual({
      totalInputTokens: 10,
      totalOutputTokens: 5,
      totalTokens: 15,
    });
    expect(snapshot.toolCalls).toEqual([rawToolCall]);
    expect(snapshot.toolsCalling).toEqual([
      expect.objectContaining({
        apiName: 'search',
        executor: 'server',
        id: 'call-1',
        identifier: 'workspace',
        source: 'builtin',
      }),
    ]);
    expect(onFirstChunk).toHaveBeenCalledTimes(2);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ chunk: { text: 'Visible answer', type: 'text' } }),
        expect.objectContaining({ chunk: { text: 'Reasoning', type: 'reasoning' } }),
      ]),
    );
    expect(publishStreamChunk).toHaveBeenCalledWith(
      'operation-1',
      2,
      expect.objectContaining({ chunkType: 'tools_calling' }),
    );
  });

  it('records the requested prompt-cache lifetime from the completion pricing options', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000, toFake: ['Date'] });
    try {
      const { attempt } = createAttempt(async ({ callback }) => {
        await callback?.onText?.('Answer');
        await callback?.onCompletion?.({
          pricingOptions: { lookupParams: { ttl: '1h' } },
          text: '',
          usage: { totalOutputTokens: 1 },
        });
      });

      await attempt.execute();

      expect(attempt.snapshot().promptCache).toEqual({
        requestStartedAt: 1_700_000_000_000,
        ttlSeconds: 3600,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the requested one-hour write estimate separate from the wire lifetime', async () => {
    const { attempt } = createAttempt(
      async ({ callback }) => {
        await callback?.onText?.('Answer');
        await callback?.onCompletion?.({
          pricingOptions: { lookupParams: { ttl: '5m' } },
          text: '',
          usage: { totalOutputTokens: 1 },
        });
      },
      undefined,
      { contextCachingTTL: '1h', provider: 'anthropic' },
    );

    await attempt.execute();
    expect(attempt.snapshot().promptCacheEstimate).toBeUndefined();
    expect(attempt.snapshot().promptCache).toMatchObject({
      explicitOneHour: true,
      ttlSeconds: 300,
    });
  });

  it('records no prompt-cache lifetime when the request did not ask for caching', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onText?.('Answer');
      await callback?.onCompletion?.({ text: '', usage: { totalOutputTokens: 1 } });
    });

    await attempt.execute();

    expect(attempt.snapshot().promptCache).toBeUndefined();
  });

  it.each([
    ['anthropic', '1h', undefined, '1h'],
    ['bedrock', '1h', true, '1h'],
    ['anthropic', '5m', true, '5m'],
    ['bedrock', undefined, undefined, '5m'],
    ['anthropic', '1h', false, undefined],
    ['openai', '1h', true, undefined],
  ] as const)(
    'keeps only a replay estimate on untimed %s replies (TTL %s, caching %s)',
    async (provider, contextCachingTTL, enabledContextCaching, expected) => {
      const { attempt } = createAttempt(
        async ({ callback }) => {
          await callback?.onText?.('Answer');
          await callback?.onCompletion?.({ text: '', usage: { totalOutputTokens: 1 } });
        },
        undefined,
        { contextCachingTTL, enabledContextCaching, provider },
      );

      await attempt.execute();

      expect(attempt.snapshot().promptCacheEstimate).toBe(expected);
      expect(attempt.snapshot().promptCache).toBeUndefined();
    },
  );

  it('does not estimate a cache write on a stopped reply', async () => {
    const { attempt } = createAttempt(
      async ({ callback }) => {
        await callback?.onText?.('Partial');
        await callback?.onCompletion?.({ finishReason: 'abort', text: '' });
      },
      undefined,
      { contextCachingTTL: '1h', provider: 'anthropic' },
    );

    await attempt.execute();

    expect(attempt.snapshot().promptCacheEstimate).toBeUndefined();
  });

  it('records the implicit cache lifetime of a family whose reply read from cache', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000, toFake: ['Date'] });
    try {
      const { attempt } = createAttempt(
        async ({ callback }) => {
          await callback?.onText?.('Answer');
          await callback?.onCompletion?.({
            text: '',
            usage: { inputCachedTokens: 9000, totalInputTokens: 10_000, totalOutputTokens: 1 },
          });
        },
        undefined,
        { model: 'gpt-6.2-sol' },
      );

      await attempt.execute();

      expect(attempt.snapshot().promptCache).toEqual({
        requestStartedAt: 1_700_000_000_000,
        ttlSeconds: 3600,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves implicit cache lifetime from executionModel when the request uses a virtual model id', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    try {
      const { attempt } = createAttempt(
        async ({ callback }) => {
          await callback?.onText?.('Answer');
          await callback?.onCompletion?.({
            text: '',
            usage: { inputCachedTokens: 9000, totalInputTokens: 10_000, totalOutputTokens: 1 },
          });
        },
        undefined,
        { executionModel: 'gpt-6.2-sol', model: 'virtual-model' },
      );

      await attempt.execute();

      expect(attempt.snapshot().promptCache).toEqual({
        requestStartedAt: 1_700_000_000_000,
        ttlSeconds: 3600,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('records no implicit lifetime when the reply shows the channel did not cache', async () => {
    const { attempt } = createAttempt(
      async ({ callback }) => {
        await callback?.onText?.('Answer');
        await callback?.onCompletion?.({
          text: '',
          usage: { totalInputTokens: 10_000, totalOutputTokens: 1 },
        });
      },
      undefined,
      { model: 'gpt-6.2-sol' },
    );

    await attempt.execute();

    expect(attempt.snapshot().promptCache).toBeUndefined();
  });

  it('forwards clientIp / userAgent into the chat call metadata when provided', async () => {
    const { attempt, chat } = createAttempt(
      async ({ callback }) => {
        await callback?.onText?.('Answer');
        await callback?.onCompletion?.({ text: '', usage: { totalOutputTokens: 1 } });
      },
      undefined,
      { clientIp: '203.0.113.7', userAgent: 'Mozilla/5.0 (Test)' },
    );

    await attempt.execute();

    expect(chat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({
          clientIp: '203.0.113.7',
          operationId: 'operation-1',
          topicId: 'topic-1',
          trigger: 'user',
          userAgent: 'Mozilla/5.0 (Test)',
        }),
      }),
    );
  });

  // A share run is billed to the CREATOR's account, so without this the spend
  // row is indistinguishable from the creator's own usage.
  it('forwards share attribution into the chat call metadata', async () => {
    const { attempt, chat } = createAttempt(
      async ({ callback }) => {
        await callback?.onText?.('Answer');
        await callback?.onCompletion?.({ text: '', usage: { totalOutputTokens: 1 } });
      },
      undefined,
      {
        agentShare: {
          agentId: 'agt_shared',
          shareId: 'share-1',
          visitorUserId: 'visitor-1',
        },
      },
    );

    await attempt.execute();

    expect(chat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({
          agentShare: { agentId: 'agt_shared', shareId: 'share-1', visitorUserId: 'visitor-1' },
        }),
      }),
    );
  });

  it('forwards the billing agent into the chat call metadata', async () => {
    const { attempt, chat } = createAttempt(
      async ({ callback }) => {
        await callback?.onText?.('Answer');
        await callback?.onCompletion?.({ text: '', usage: { totalOutputTokens: 1 } });
      },
      undefined,
      { billingAgentId: 'agt_root' },
    );

    await attempt.execute();

    expect(chat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({ billingAgentId: 'agt_root' }),
      }),
    );
  });

  it('leaves clientIp / userAgent metadata undefined when not provided', async () => {
    const { attempt, chat } = createAttempt(async ({ callback }) => {
      await callback?.onText?.('Answer');
      await callback?.onCompletion?.({ text: '', usage: { totalOutputTokens: 1 } });
    });

    await attempt.execute();

    const metadata = chat.mock.calls[0][1]!.metadata as Record<string, unknown>;
    expect(metadata.clientIp).toBeUndefined();
    expect(metadata.userAgent).toBeUndefined();
  });

  it('records provider evidence while keeping partial output readable after a stream error', async () => {
    const providerEvidence = {
      providerResponse: {
        apiMode: 'google_generate_content',
        rawEvents: [{ candidates: [], responseId: 'response-1' }],
      },
    };
    const { attempt } = createAttempt(async ({ callback, diagnostics }) => {
      Object.assign(diagnostics!, providerEvidence);
      await callback?.onText?.('Partial answer');
      await callback?.onCompletion?.({
        text: '',
        usage: { totalOutputTokens: 3 },
      });
      await callback?.onError?.({
        errorType: 'ProviderBizError',
        message: 'provider stream failed',
        status: 503,
      });
    });

    await expect(attempt.execute()).rejects.toMatchObject({
      errorType: 'ProviderBizError',
      message: 'LLM stream error: provider stream failed',
      status: 503,
    });
    attempt.clearBuffers();

    expect(attempt.snapshot()).toEqual(
      expect.objectContaining({
        content: 'Partial answer',
        usage: { totalOutputTokens: 3 },
      }),
    );
    expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'stream_error',
        response: expect.objectContaining({
          streamError: {
            errorType: 'ProviderBizError',
            message: 'provider stream failed',
            status: 503,
          },
        }),
        runtime: expect.objectContaining({ provider: providerEvidence }),
      }),
    );
  });

  it('records a provider error raised before any response event', async () => {
    const { attempt } = createAttempt(async () => {
      throw new Error('upstream request failed');
    });

    await expect(attempt.execute()).rejects.toThrow('upstream request failed');
    expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'provider_error',
        response: expect.objectContaining({
          error: { message: 'upstream request failed', name: 'Error' },
        }),
      }),
    );
  });

  it('does not record an aborted provider request as a failure', async () => {
    const { attempt } = createAttempt(async ({ diagnostics }) => {
      Object.assign(diagnostics!, { providerResponse: { aborted: true } });
      throw new Error('Request aborted');
    });

    await expect(attempt.execute()).rejects.toThrow('Request aborted');
    expect(recordModelCompletionFailureMock).not.toHaveBeenCalled();
  });

  it('hands the operation abort signal to the provider so an interrupt stops the stream', async () => {
    const interrupt = new AbortController();
    const { attempt } = createAttempt(
      async ({ callback, signal }) => {
        await callback?.onThinking?.('Planning the article');
        interrupt.abort();
        if (signal?.aborted) {
          await callback?.onCompletion?.({ finishReason: 'abort', text: '' });
          return;
        }
        await callback?.onText?.('Full article of the cancelled request');
        await callback?.onCompletion?.({ text: '', usage: { totalOutputTokens: 800 } });
      },
      undefined,
      undefined,
      interrupt.signal,
    );

    await attempt.execute();

    expect(attempt.snapshot()).toMatchObject({
      content: '',
      finishReason: 'abort',
      thinkingContent: 'Planning the article',
      usage: undefined,
    });
  });

  it('stores an in-band stream error with the trace id attached by the error hook', async () => {
    const { attempt, handleChatStreamError } = createAttempt(async ({ callback }) => {
      await callback?.onError?.({ errorType: 'ProviderBizError', message: 'Provider timed out' });
    });
    handleChatStreamError.mockImplementation(attachTraceIdLater);

    const error = await attempt.execute().catch((error: unknown) => error);

    expect(error).toMatchObject({ message: 'LLM stream error: Provider timed out' });
    expect(handleChatStreamError).toHaveBeenCalledWith(error, {
      options: expect.objectContaining({
        metadata: expect.objectContaining({ operationId: 'operation-1' }),
      }),
      payload: expect.objectContaining({ model: 'test-model' }),
    });
    expect(formatErrorForState(error).body).toMatchObject({ traceId: 'trace-1' });
  });

  it('stores a fallback failure raised mid-stream with the error hook trace id', async () => {
    const fallbackError = {
      error: { message: 'Access to Anthropic models is not allowed for this account.' },
      errorType: 'ProviderBizError',
      provider: 'lobehub',
    };
    const { attempt, chat, handleChatStreamError } = createAttempt(async () => {});
    chat.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(fallbackError);
            },
          }),
        ),
    );

    handleChatStreamError.mockImplementation(attachTraceIdLater);

    await expect(attempt.execute()).rejects.toBe(fallbackError);
    expect(handleChatStreamError).toHaveBeenCalledWith(fallbackError, expect.anything());
    expect(formatErrorForState(fallbackError).body).toMatchObject({ traceId: 'trace-1' });
  });

  it('stores a plain stream read failure with the error hook trace id', async () => {
    const readError = new TypeError('terminated');
    const { attempt, chat, handleChatStreamError } = createAttempt(async () => {});
    chat.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(readError);
            },
          }),
        ),
    );
    handleChatStreamError.mockImplementation(attachTraceIdLater);

    await expect(attempt.execute()).rejects.toBe(readError);
    expect(formatErrorForState(readError).body).toMatchObject({ traceId: 'trace-1' });
  });

  it('leaves errors thrown by chat() and empty completions to their own handlers', async () => {
    const { attempt: rejected, handleChatStreamError: rejectedHook } = createAttempt(async () => {
      throw new Error('upstream request failed');
    });
    await expect(rejected.execute()).rejects.toThrow('upstream request failed');
    expect(rejectedHook).not.toHaveBeenCalled();

    const { ModelEmptyError } = await import('@lobechat/model-runtime');
    const emptyError = new ModelEmptyError();
    const {
      attempt: empty,
      chat,
      handleChatStreamError: emptyHook,
    } = createAttempt(async () => {});
    chat.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(emptyError);
            },
          }),
        ),
    );
    await expect(empty.execute()).rejects.toBe(emptyError);
    expect(emptyHook).not.toHaveBeenCalled();
  });

  it('salvages a natural-stop answer emitted only in reasoning', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onThinking?.('Final answer from reasoning');
      await callback?.onCompletion?.({
        finishReason: 'stop',
        text: '',
        usage: { totalOutputTokens: 5 },
      });
    });

    await attempt.execute();

    expect(attempt.snapshot()).toEqual(
      expect.objectContaining({
        answerSalvagedFromReasoning: true,
        content: 'Final answer from reasoning',
        thinkingContent: '',
      }),
    );
  });

  it('persists generated images through BlobStore and snapshots the resolved URL', async () => {
    const blobStore: BlobStore = {
      persistBase64: vi.fn().mockResolvedValue({
        fileId: 'file-1',
        key: 'files/generations/image.png',
        url: 'https://files.example/image.png',
      }),
      resolveUrl: vi.fn(),
    };
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onContentPart?.({ content: 'Generated image:', partType: 'text' });
      await callback?.onContentPart?.({
        content: 'BASE64_IMAGE',
        mimeType: 'image/png',
        partType: 'image',
      });
      await callback?.onCompletion?.({
        text: '',
        usage: { totalOutputTokens: 1 },
      });
    }, blobStore);

    await attempt.execute();

    expect(blobStore.persistBase64).toHaveBeenCalledWith(
      'BASE64_IMAGE',
      expect.stringMatching(/files\/generations\/.+\.png$/),
    );
    expect(attempt.snapshot()).toEqual(
      expect.objectContaining({
        contentParts: [
          { text: 'Generated image:', type: 'text' },
          { image: 'https://files.example/image.png', type: 'image' },
        ],
        hasContentImages: true,
      }),
    );
  });

  it('accepts an image-only multimodal completion as non-empty', async () => {
    const blobStore: BlobStore = {
      persistBase64: vi.fn().mockResolvedValue({
        fileId: 'file-1',
        key: 'files/generations/image.png',
        url: 'https://files.example/image.png',
      }),
      resolveUrl: vi.fn(),
    };
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onContentPart?.({
        content: 'BASE64_IMAGE',
        mimeType: 'image/png',
        partType: 'image',
      });
      await callback?.onCompletion?.({
        finishReason: 'stop',
        text: '',
        usage: { outputImageTokens: 1120, totalOutputTokens: 1120 },
      });
    }, blobStore);

    await expect(attempt.execute()).resolves.toBeUndefined();
    expect(attempt.snapshot()).toEqual(
      expect.objectContaining({
        content: '',
        contentParts: [{ image: 'https://files.example/image.png', type: 'image' }],
        hasContentImages: true,
      }),
    );
  });

  it('classifies an empty refusal separately and records complete normalized evidence', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onContentPart?.({
        content: '',
        partType: 'text',
        thoughtSignature: 'content-thought-signature',
      });
      await callback?.onReasoningPart?.({
        content: '',
        partType: 'text',
        thoughtSignature: 'reasoning-thought-signature',
      });
      await callback?.onCompletion?.({
        finishReason: 'refusal',
        reasoning: { content: '', signature: 'reasoning-signature' },
        text: '',
        usage: { totalInputTokens: 10, totalOutputTokens: 0, totalTokens: 10 },
      });
    });

    await expect(attempt.execute()).rejects.toMatchObject({
      errorType: 'ModelRefusal',
      message: 'The model declined to answer this request.',
    });
    expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        maxAttempts: 3,
        model: 'test-model',
        operationId: 'operation-1',
        operationLogId: 'operation-1:2',
        provider: 'test-provider',
        reason: 'refusal',
        request: expect.objectContaining({
          messages: [{ content: 'Question', role: 'user' }],
        }),
        response: {
          base64ImageEvents: [],
          completion: expect.objectContaining({
            finishReason: 'refusal',
            reasoning: { content: '', signature: 'reasoning-signature' },
          }),
          contentPartEvents: [
            {
              content: '',
              partType: 'text',
              thoughtSignature: 'content-thought-signature',
            },
          ],
          output: expect.objectContaining({
            finishReason: 'refusal',
            reasoning: { content: '', signature: 'reasoning-signature' },
          }),
          reasoningPartEvents: [
            {
              content: '',
              partType: 'text',
              thoughtSignature: 'reasoning-thought-signature',
            },
          ],
        },
        stepIndex: 2,
        topicId: 'topic-1',
        trigger: 'user',
        userId: 'user-1',
      }),
    );
  });

  it('keeps a refusal with visible provider text as a normal completion', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onText?.('I cannot help with that request.');
      await callback?.onCompletion?.({
        finishReason: 'refusal',
        text: 'I cannot help with that request.',
        usage: { totalOutputTokens: 8 },
      });
    });

    await expect(attempt.execute()).resolves.toBeUndefined();
    expect(attempt.snapshot().content).toBe('I cannot help with that request.');
    expect(recordModelCompletionFailureMock).not.toHaveBeenCalled();
  });

  it('classifies a refusal with only hidden reasoning as ModelRefusal', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onThinking?.('Internal refusal analysis');
      await callback?.onCompletion?.({
        finishReason: 'refusal',
        reasoning: { content: 'Internal refusal analysis', signature: 'reasoning-signature' },
        text: '',
        usage: { totalOutputTokens: 12 },
      });
    });

    await expect(attempt.execute()).rejects.toMatchObject({
      diagnostics: expect.objectContaining({ reasoningLength: 25 }),
      errorType: 'ModelRefusal',
    });
    expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'refusal' }),
    );
  });

  it('classifies a blank GLM sensitive-content stop as ModelRefusal', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onCompletion?.({ finishReason: 'sensitive', text: '' });
    });

    await expect(attempt.execute()).rejects.toMatchObject({
      diagnostics: expect.objectContaining({ finishReason: 'sensitive' }),
      errorType: 'ModelRefusal',
    });
    expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'refusal' }),
    );
  });

  it('records an unexplained blank completion before throwing ModelEmptyError', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onCompletion?.({
        finishReason: 'stop',
        text: '',
        usage: { totalInputTokens: 5, totalOutputTokens: 0, totalTokens: 5 },
      });
    });

    await expect(attempt.execute()).rejects.toMatchObject({
      errorType: 'ModelEmptyCompletion',
      message: 'The model provider returned an empty completion.',
    });
    expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'empty_completion',
        response: expect.objectContaining({
          completion: expect.objectContaining({ finishReason: 'stop' }),
          output: expect.objectContaining({ finishReason: 'stop' }),
        }),
      }),
    );
  });

  it.each([
    ['hidden', undefined],
    ['visible', 'Long visible thinking'],
  ])(
    'reports a turn whose output limit was used up by %s thinking',
    async (_visibility, thinking) => {
      const { attempt } = createAttempt(async ({ callback }) => {
        if (thinking) await callback?.onThinking?.(thinking);
        await callback?.onCompletion?.({
          finishReason: 'max_tokens',
          text: '',
          usage: { totalInputTokens: 5, totalOutputTokens: 64_000, totalTokens: 64_005 },
        });
      });

      await expect(attempt.execute()).rejects.toMatchObject({
        diagnostics: expect.objectContaining({
          finishReason: 'max_tokens',
          outputTokens: 64_000,
        }),
        errorType: 'ModelOutputLimitReached',
      });
      // Cut-off thinking is not an answer: it must not be promoted to content.
      expect(attempt.snapshot()).toMatchObject({ content: '', thinkingContent: thinking ?? '' });
      expect(recordModelCompletionFailureMock).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a text answer truncated by the output limit as a normal completion', async () => {
    const { attempt } = createAttempt(async ({ callback }) => {
      await callback?.onText?.('Partial answer');
      await callback?.onCompletion?.({
        finishReason: 'max_tokens',
        text: 'Partial answer',
        usage: { totalOutputTokens: 64_000 },
      });
    });

    await expect(attempt.execute()).resolves.toBeUndefined();
    expect(attempt.snapshot().content).toBe('Partial answer');
  });

  it('records route and provider-boundary evidence with an empty completion', async () => {
    const rawResponseBody = 'data: {"type":"message_delta"}\n\ndata: {"type":"message_stop"}\n\n';
    const providerEvidence = {
      providerRequest: {
        apiMode: 'messages',
        payload: { messages: [{ content: 'Final provider prompt', role: 'user' }] },
        sentAt: 100,
      },
      providerResponse: {
        eventCount: 5,
        hasNonWhitespaceText: false,
        hasNonWhitespaceThinking: false,
        rawEvents: [
          { delta: { stop_reason: 'end_turn' }, type: 'message_delta' },
          { type: 'message_stop' },
        ],
        rawResponse: {
          body: rawResponseBody,
          byteLength: new TextEncoder().encode(rawResponseBody).byteLength,
          status: 'captured',
        },
        requestId: 'request-1',
        status: 200,
        stopReason: 'end_turn',
        thinkingChars: 1,
      },
    };
    const routeEvidence = {
      apiType: 'deepseek',
      channelId: 'deepseek',
      optionIndex: 0,
      providerId: 'lobehub',
      routerId: 'deepseek',
      success: true,
      totalOptions: 3,
    };
    const { attempt } = createAttempt(async ({ callback, diagnostics, metadata }) => {
      Object.assign(diagnostics!, providerEvidence);
      metadata!.routeAttempt = routeEvidence;
      await callback?.onThinking?.(' ');
      await callback?.onCompletion?.({
        finishReason: 'end_turn',
        text: '',
        usage: { totalInputTokens: 206_384, totalOutputTokens: 1, totalTokens: 206_385 },
      });
    });

    await expect(attempt.execute()).rejects.toMatchObject({
      errorType: 'ModelEmptyCompletion',
    });
    expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runtime: {
          provider: providerEvidence,
          route: routeEvidence,
        },
      }),
    );
  });

  describe('invocation deadline', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Stream some output, then hang until the call is aborted. */
    const streamUntilAborted =
      (onAbort: 'end' | 'throw') =>
      async ({ callback, signal }: ChatMethodOptions) => {
        await callback?.onThinking?.('Long reasoning');
        await callback?.onText?.('Partial answer');
        await new Promise<void>((resolve, reject) => {
          signal?.addEventListener('abort', () =>
            onAbort === 'throw' ? reject(signal.reason) : resolve(),
          );
        });
      };

    const runNearDeadline = async (attempt: { execute: () => Promise<void> }) => {
      // 100s left: the call must stop 60s before the host kills the invocation.
      const run = runWithInvocationDeadline(Date.now() + 100_000, () => attempt.execute());
      const settled = run.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(39_999);
      await vi.advanceTimersByTimeAsync(1);
      return settled;
    };

    it('stops a still-streaming call before the host kills the invocation', async () => {
      const { attempt, handleChatStreamError } = createAttempt(
        streamUntilAborted('throw'),
        undefined,
        { enforceInvocationDeadline: true },
      );

      const error = await runNearDeadline(attempt);

      expect(error).toMatchObject({ errorType: 'LlmStepTimeout', provider: 'test-provider' });
      // Partial output stays available so it can be kept on the message.
      expect(attempt.snapshot()).toMatchObject({
        content: 'Partial answer',
        thinkingContent: 'Long reasoning',
      });
      expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'stream_error' }),
      );
      expect(handleChatStreamError).not.toHaveBeenCalled();
    });

    it('does not treat a stream that ends cleanly on abort as a completed turn', async () => {
      const { attempt } = createAttempt(streamUntilAborted('end'), undefined, {
        enforceInvocationDeadline: true,
      });

      const error = await runNearDeadline(attempt);

      expect(error).toMatchObject({ errorType: 'LlmStepTimeout' });
    });

    it('leaves the call alone when deadline enforcement is off', async () => {
      const { attempt, chat } = createAttempt(async ({ callback }) => {
        await callback?.onText?.('Answer');
      });

      await runWithInvocationDeadline(Date.now() + 100_000, () => attempt.execute());

      expect(chat.mock.calls[0][1]?.signal).toBeUndefined();
    });
  });

  describe('silent provider', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const untilAborted = ({ signal }: ChatMethodOptions) =>
      new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason));
      });

    it('stops a call without any response instead of waiting for the invocation deadline', async () => {
      const { attempt, handleChatStreamError } = createAttempt(untilAborted, undefined, {
        enforceInvocationDeadline: true,
        watchResponse: true,
      });

      const run = runWithInvocationDeadline(Date.now() + 1_800_000, () => attempt.execute());
      const settled = run.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(600_000);
      const error = await settled;

      expect(error).toMatchObject({ errorType: 'ProviderResponseTimeout' });
      expect(recordModelCompletionFailureMock).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'provider_error' }),
      );
      expect(handleChatStreamError).not.toHaveBeenCalled();
      // What the message row, the trace and the error card read.
      expect(formatErrorForState(error)).toMatchObject({
        attribution: 'provider',
        body: {
          elapsedMs: 600_000,
          provider: 'test-provider',
          stage: 'first_chunk',
          timeoutMs: 600_000,
        },
        numericId: 6011,
        retryable: false,
        type: 'ProviderResponseTimeout',
      });
    });

    it('keeps the meaning of a stop by the user', async () => {
      const user = new AbortController();
      const { attempt } = createAttempt(
        async ({ signal }) => {
          await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
          // The provider's library takes its time to give up.
          await new Promise((resolve) => setTimeout(resolve, 200_000));
          throw signal!.reason;
        },
        undefined,
        { watchResponse: true },
        user.signal,
      );

      const settled = attempt.execute().catch((error: unknown) => error);
      user.abort(new Error('stopped by the user'));
      await vi.advanceTimersByTimeAsync(200_000);

      expect(await settled).toMatchObject({ message: 'stopped by the user' });
    });
  });
});
