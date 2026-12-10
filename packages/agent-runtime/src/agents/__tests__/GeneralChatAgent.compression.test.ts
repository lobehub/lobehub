import type { MessageContextAccounting } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { AgentRuntime } from '../../core/runtime';
import { callLlm } from '../../executors/callLlm';
import type {
  AgentRuntimeHost,
  CompressionModelRates,
  CompressionTransport,
} from '../../transport';
import type { AgentInstructionCallLLM, AgentRuntimeContext, AgentState } from '../../types';
import { GeneralChatAgent } from '../GeneralChatAgent';

const createMockState = (overrides: Partial<AgentState> = {}): AgentState => ({
  cost: {
    calculatedAt: new Date().toISOString(),
    currency: 'USD',
    llm: { byModel: [], currency: 'USD', total: 0 },
    tools: { byTool: [], currency: 'USD', total: 0 },
    total: 0,
  },
  createdAt: new Date().toISOString(),
  lastModified: new Date().toISOString(),
  maxSteps: 100,
  messages: [],
  operationId: 'test-session',
  status: 'running',
  stepCount: 0,
  usage: {
    humanInteraction: {
      approvalRequests: 0,
      promptRequests: 0,
      selectRequests: 0,
      totalWaitingTimeMs: 0,
    },
    llm: { apiCalls: 0, processingTimeMs: 0, tokens: { input: 0, output: 0, total: 0 } },
    tools: { byName: {}, totalCalls: 0, totalTimeMs: 0 },
  },
  ...overrides,
});

const createMockContext = (
  phase: AgentRuntimeContext['phase'],
  payload?: unknown,
): AgentRuntimeContext => ({
  payload,
  phase,
  session: {
    messageCount: 0,
    sessionId: 'test-session',
    status: 'running',
    stepCount: 0,
  },
});

const createAccounting = (total: number, system = 0, tools = 0): MessageContextAccounting => ({
  bySource: {
    content: Math.max(0, total - system - tools),
    fileContext: 0,
    reasoning: 0,
    thoughtSignature: 0,
    toolCallId: 0,
    toolCalls: 0,
    toolDefinition: tools,
  },
  estimator: 'tokenx',
  media: { audio: 0, image: 0, video: 0 },
  messageCount: 3,
  system,
  total,
});

const createMockHost = (
  contextAccounting: MessageContextAccounting,
  compression?: AgentRuntimeHost['transports']['compression'],
) => {
  const publishEvent = vi.fn().mockResolvedValue(undefined);
  const runAttempt = vi.fn().mockResolvedValue({
    ok: true,
    output: {
      content: 'ok',
      finishReason: 'stop',
      imageList: [],
      toolCalls: [],
      toolsCalling: [],
    },
  });
  const commitContextReplay = vi.fn().mockResolvedValue({});
  const createAssistantMessage = vi.fn().mockResolvedValue({ id: 'asst-created-1' });
  const update = vi.fn().mockResolvedValue(undefined);

  const host: AgentRuntimeHost = {
    operation: {
      agentId: 'agt-1',
      operationId: 'op-1',
      stepIndex: 0,
      topicId: 'tpc-1',
      userId: 'user-1',
    },
    transports: {
      compression,
      context: {
        build: vi.fn().mockResolvedValue({
          contextAccounting,
          messages: [{ content: 'hi', role: 'user' }],
          modelParameters: {},
          replayAssistantReasoning: false,
          resolvedTools: {
            enabledToolIds: [],
            manifestMap: {},
            promptManifestMap: {},
            tools: [],
          },
        }),
      },
      llm: {
        retryPolicy: {
          classifyError: () => ({ code: 'unknown', kind: 'non_retryable' as const }),
          maxAttempts: () => 1,
          resolveRetryBudget: () => 0,
        },
        runAttempt,
      },
      messages: {
        commitContextReplay,
        createAssistantMessage,
        findById: vi.fn().mockImplementation(async (id: string) => ({ id, role: 'assistant' })),
        query: vi.fn().mockResolvedValue([]),
        update,
      },
      stream: {
        publishEvent,
      },
    } as unknown as AgentRuntimeHost['transports'],
  };

  return { commitContextReplay, createAssistantMessage, host, publishEvent, runAttempt };
};

describe('Post-Context-Engine compression flow', () => {
  it('short-circuits call_llm into compression_required when CE injections push payload over threshold, preserving placeholder', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: {
        enabled: true,
        maxWindowToken: 200_000,
        thresholdRatio: 0.5,
      },
      modelRuntimeConfig: {
        model: 'gpt-4o-mini',
        provider: 'openai',
      },
      operationId: 'op-1',
    });

    const state = createMockState({
      messages: [
        { content: 'Analyze repo', id: 'u1', role: 'user' },
        {
          content: 'Findings',
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 70_000 } },
          role: 'assistant',
        },
      ] as any,
    });

    // 1. Agent emits call_llm carrying compressionBudget (not pre-CE compress_context)
    const callInstruction = (await agent.runner(
      createMockContext('tool_result', { parentMessageId: 'a1' }),
      state,
    )) as AgentInstructionCallLLM;
    expect(callInstruction.type).toBe('call_llm');
    expect(callInstruction.payload.compressionBudget).toEqual({
      keepRecentTokens: 8_000,
      maxWindowToken: 200_000,
      thresholdRatio: 0.5,
    });

    // 2. ContextBuilder injects 35k system/tools → total 105k (> 100k threshold)
    const { commitContextReplay, host, publishEvent, runAttempt } = createMockHost(
      createAccounting(105_000, 20_000, 15_000),
    );
    const execResult = await callLlm(host)(callInstruction, state);

    // Must not emit stream_start, commit replay, or call the LLM
    expect(publishEvent).not.toHaveBeenCalled();
    expect(commitContextReplay).not.toHaveBeenCalled();
    expect(runAttempt).not.toHaveBeenCalled();
    expect(execResult.nextContext?.phase).toBe('compression_required');
    expect(execResult.newState.pendingAssistantMessageId).toBe('asst-created-1');

    // 3. Agent converts compression_required into compress_context
    const compressInstruction = await agent.runner(execResult.nextContext!, execResult.newState);
    // The fixture's assistant turn carries no timestamp, so the cache counts as
    // cold and the interrupted request is not carried along.
    expect(compressInstruction).toEqual({
      payload: {
        cache: { ttlMs: 300_000, warm: false },
        currentTokenCount: 105_000,
        existingSummary: undefined,
        keepRecentTokens: 8_000,
        messages: state.messages,
      },
      type: 'compress_context',
    });

    // 4. After compression completes, compression_result reuses the pending placeholder and omits compressionBudget
    const postCompressCall = (await agent.runner(
      createMockContext('compression_result', {
        compressedMessages: [{ content: 'Summary', id: 'cg1', role: 'compressedGroup' }],
        groupId: 'cg1',
        parentMessageId: 'a1',
      }),
      execResult.newState,
    )) as AgentInstructionCallLLM;
    expect(postCompressCall.type).toBe('call_llm');
    expect((postCompressCall.payload as any).assistantMessageId).toBe('asst-created-1');
    expect(postCompressCall.payload.compressionBudget).toBeUndefined();
  });

  it('caps the kept tail at 15% of the threshold and passes the same budget to compress_context', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: { enabled: true, maxWindowToken: 32_000, thresholdRatio: 0.5 },
      modelRuntimeConfig: { model: 'gpt-4o-mini', provider: 'openai' },
      operationId: 'op-1',
    });
    const state = createMockState({
      messages: [{ content: 'Analyze repo', id: 'u1', role: 'user' }] as any,
    });

    const callInstruction = (await agent.runner(
      createMockContext('tool_result', { parentMessageId: 'u1' }),
      state,
    )) as AgentInstructionCallLLM;
    const compressInstruction = (await agent.runner(
      createMockContext('compression_required', {
        currentTokenCount: 20_000,
        messages: state.messages,
      }),
      state,
    )) as any;

    // 16k threshold → 2.4k tail, below the 8k default.
    expect(callInstruction.payload.compressionBudget?.keepRecentTokens).toBe(2400);
    expect(compressInstruction.payload.keepRecentTokens).toBe(2400);
  });

  it('omits the kept tail when keepRecentTokens is configured as 0', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: { enabled: true, keepRecentTokens: 0 },
      modelRuntimeConfig: { model: 'gpt-4o-mini', provider: 'openai' },
      operationId: 'op-1',
    });
    const state = createMockState({
      messages: [{ content: 'Analyze repo', id: 'u1', role: 'user' }] as any,
    });

    const compressInstruction = (await agent.runner(
      createMockContext('compression_required', {
        currentTokenCount: 20_000,
        messages: state.messages,
      }),
      state,
    )) as any;

    expect(compressInstruction.payload).not.toHaveProperty('keepRecentTokens');
  });

  it('carries the interrupted request to compress_context while the prompt cache is warm', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: { enabled: true, maxWindowToken: 200_000, thresholdRatio: 0.5 },
      modelRuntimeConfig: { model: 'claude-opus', provider: 'anthropic' },
      operationId: 'op-1',
    });
    const state = createMockState({
      messages: [
        { content: 'Analyze repo', id: 'u1', role: 'user' },
        {
          content: 'Findings',
          id: 'a1',
          // The previous request asked for a 5-minute cache one minute ago.
          metadata: {
            promptCache: { requestStartedAt: Date.now() - 60_000, ttlSeconds: 300 },
            usage: { totalOutputTokens: 70_000 },
          },
          role: 'assistant',
        },
      ] as any,
    });

    const callInstruction = (await agent.runner(
      createMockContext('tool_result', { parentMessageId: 'a1' }),
      state,
    )) as AgentInstructionCallLLM;
    const { host } = createMockHost(createAccounting(105_000, 20_000, 15_000));
    const execResult = await callLlm(host)(callInstruction, state);
    const compressInstruction = (await agent.runner(
      execResult.nextContext!,
      execResult.newState,
    )) as any;

    expect(compressInstruction.type).toBe('compress_context');
    expect(compressInstruction.payload.cache).toMatchObject({ ttlMs: 300_000, warm: true });
    const { messages: _messages, ...requestWithoutMessages } = callInstruction.payload;
    expect(compressInstruction.payload.prefix).toEqual({
      assistantMessageId: 'asst-created-1',
      model: 'claude-opus',
      payload: requestWithoutMessages,
      provider: 'anthropic',
    });
  });

  it('judges a new turn cold from the previous reply, not from its own placeholder', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: { enabled: true, maxWindowToken: 200_000, thresholdRatio: 0.5 },
      modelRuntimeConfig: { model: 'claude-opus', provider: 'anthropic' },
      operationId: 'op-1',
    });
    const state = createMockState({
      messages: [
        {
          content: 'Findings',
          id: 'a1',
          // The previous reply's 5-minute cache expired a minute ago.
          metadata: {
            promptCache: { requestStartedAt: Date.now() - 360_000, ttlSeconds: 300 },
            usage: { totalOutputTokens: 70_000 },
          },
          role: 'assistant',
        },
        { content: 'Now read this long spec', id: 'u2', role: 'user' },
        // The turn's own row, seeded before its first request.
        { content: '', createdAt: Date.now(), id: 'asst-created-1', role: 'assistant' },
      ] as any,
    });

    const callInstruction = (await agent.runner(
      createMockContext('tool_result', { parentMessageId: 'u2' }),
      state,
    )) as AgentInstructionCallLLM;
    const { host } = createMockHost(createAccounting(105_000, 20_000, 15_000));
    const execResult = await callLlm(host)(callInstruction, state);
    const compressInstruction = (await agent.runner(
      execResult.nextContext!,
      execResult.newState,
    )) as any;

    expect(compressInstruction.type).toBe('compress_context');
    expect(compressInstruction.payload.cache).toMatchObject({ warm: false });
    expect(compressInstruction.payload.prefix).toBeUndefined();
  });

  it('dispatches directly to LLM without compressing when CE trimming brings oversized raw history under threshold', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: {
        enabled: true,
        maxWindowToken: 200_000,
        thresholdRatio: 0.5,
      },
      modelRuntimeConfig: {
        model: 'gpt-4o-mini',
        provider: 'openai',
      },
      operationId: 'op-1',
    });

    const state = createMockState({
      messages: [
        { content: 'Analyze repo', id: 'u1', role: 'user' },
        {
          content: 'Huge old history',
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 110_000 } },
          role: 'assistant',
        },
      ] as any,
    });

    const callInstruction = (await agent.runner(
      createMockContext('tool_result', { parentMessageId: 'a1' }),
      state,
    )) as AgentInstructionCallLLM;

    // ContextBuilder trimmed old tool results down to 60k (< 100k threshold)
    const { host, publishEvent, runAttempt } = createMockHost(
      createAccounting(60_000, 5_000, 5_000),
    );
    const execResult = await callLlm(host)(callInstruction, state);

    expect(publishEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'stream_start' }));
    expect(runAttempt).toHaveBeenCalledTimes(1);
    expect(execResult.nextContext?.phase).toBe('llm_result');
  });

  it('does not repeatedly trigger compression on small tool turns after an oversized user message', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: {
        enabled: true,
        maxWindowToken: 200_000,
        thresholdRatio: 0.5,
      },
      modelRuntimeConfig: {
        model: 'gpt-4o-mini',
        provider: 'openai',
      },
      operationId: 'op-1',
    });

    const state = createMockState({
      messages: [
        { content: 'error log line '.repeat(40_000), id: 'user-oversized', role: 'user' },
        {
          content: 'Checking file',
          id: 'asst-1',
          metadata: { usage: { totalOutputTokens: 1_000 } },
          role: 'assistant',
        },
        { content: 'file content ok', id: 'tool-1', role: 'tool', tool_call_id: 'call-1' },
      ] as any,
    });

    const callInstruction = (await agent.runner(
      createMockContext('tool_result', { parentMessageId: 'tool-1' }),
      state,
    )) as AgentInstructionCallLLM;

    const { host, runAttempt } = createMockHost(createAccounting(145_000, 3_000, 2_000));
    const execResult = await callLlm(host)(callInstruction, state);

    expect(runAttempt).toHaveBeenCalledTimes(1);
    expect(execResult.nextContext?.phase).toBe('llm_result');
  });

  it('preserves pendingAssistantMessageId and does not increment state.llmCalls when AgentRuntime.step() short-circuits to compression_required', async () => {
    const agent = new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      compressionConfig: {
        enabled: true,
        maxWindowToken: 200_000,
        thresholdRatio: 0.5,
      },
      modelRuntimeConfig: {
        model: 'gpt-4o-mini',
        provider: 'openai',
      },
      operationId: 'op-1',
    });

    const { host, publishEvent, runAttempt } = createMockHost(
      createAccounting(105_000, 20_000, 15_000),
    );
    const runtime = new AgentRuntime(agent, {
      executors: {
        call_llm: callLlm(host),
      },
    });

    const state = createMockState({
      llmCalls: 0,
      messages: [
        { content: 'Analyze repo', id: 'u1', role: 'user' },
        {
          content: 'Findings',
          id: 'a1',
          metadata: { usage: { totalOutputTokens: 70_000 } },
          role: 'assistant',
        },
      ] as any,
    });

    const stepResult = await runtime.step(
      state,
      createMockContext('tool_result', { parentMessageId: 'a1' }),
    );

    expect(publishEvent).not.toHaveBeenCalled();
    expect(runAttempt).not.toHaveBeenCalled();
    expect(stepResult.nextContext?.phase).toBe('compression_required');
    expect(stepResult.newState.pendingAssistantMessageId).toBe('asst-created-1');
    expect(stepResult.newState.llmCalls).toBe(0);
  });

  describe('cold prompt cache below the threshold', () => {
    const MINUTE = 60_000;
    /** USD per 1M tokens. */
    const rates: Record<string, CompressionModelRates> = {
      'claude-sonnet': { cacheRead: 0.3, cacheWrite: 3.75, input: 3, output: 15 },
      'gemini-flash': { cacheRead: 0.03, input: 0.3, output: 2.5 },
    };
    const compression = {
      resolveModel: vi.fn().mockResolvedValue({ model: 'gemini-flash', provider: 'lobehub' }),
      resolveRates: vi.fn(async ({ model }: { model: string }) => rates[model]),
    } as unknown as CompressionTransport;

    const run = async (lastReplyAgoMs: number, transport = compression) => {
      const agent = new GeneralChatAgent({
        agentConfig: { maxSteps: 100 },
        compressionConfig: { enabled: true, maxWindowToken: 200_000, thresholdRatio: 0.5 },
        modelRuntimeConfig: { model: 'claude-sonnet', provider: 'lobehub' },
        operationId: 'op-1',
      });
      const state = createMockState({
        messages: [
          { content: 'Analyze repo', id: 'u1', role: 'user' },
          {
            content: 'Findings',
            createdAt: Date.now() - lastReplyAgoMs,
            id: 'a1',
            metadata: { usage: { totalOutputTokens: 55_000 } },
            model: 'claude-sonnet',
            provider: 'lobehub',
            role: 'assistant',
          },
          { content: 'Continue', id: 'u2', role: 'user' },
        ] as any,
      });
      const callInstruction = (await agent.runner(
        createMockContext('user_input', { model: 'claude-sonnet', provider: 'lobehub' }),
        state,
      )) as AgentInstructionCallLLM;
      // 60k is well under the 100k threshold of the 200k window.
      const { host, runAttempt } = createMockHost(createAccounting(60_000), transport);
      const execResult = await callLlm(host)(callInstruction, state);
      return { execResult, runAttempt };
    };

    it('compresses first when the cache expired and a cheap summarizer pays off', async () => {
      const { execResult, runAttempt } = await run(10 * MINUTE);

      expect(runAttempt).not.toHaveBeenCalled();
      expect(execResult.nextContext?.phase).toBe('compression_required');
      expect((execResult.nextContext?.payload as any).cache).toMatchObject({ warm: false });
    });

    it('sends the history as is while the cache is warm', async () => {
      const { execResult, runAttempt } = await run(MINUTE);

      expect(runAttempt).toHaveBeenCalledTimes(1);
      expect(execResult.nextContext?.phase).not.toBe('compression_required');
    });

    it('sends the history as is when the host cannot price models', async () => {
      const { runAttempt } = await run(10 * MINUTE, {
        resolveModel: compression.resolveModel,
      } as unknown as CompressionTransport);

      expect(runAttempt).toHaveBeenCalledTimes(1);
    });
  });
});
