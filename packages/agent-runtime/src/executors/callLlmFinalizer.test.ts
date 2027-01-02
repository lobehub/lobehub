import { describe, expect, it, vi } from 'vitest';

import { AgentRuntime } from '../core/runtime';
import type {
  AgentRuntimeHost,
  LLMAttemptOutput,
  MessageTransport,
  StreamSink,
} from '../transport';
import {
  hashActionKey,
  hashCallSignature,
  TOOL_CALL_BURST_LIMIT,
  TOOL_CALL_REPEAT_LIMIT,
} from '../utils/toolCallRepeatGuard';
import {
  finalizeCallLlmTurn,
  persistInterruptedCallLlmResult,
  VISIBLE_OUTPUT_END_PUBLISHED_STEP_INDEX_METADATA_KEY,
} from './callLlmFinalizer';

const createMessageTransport = (): MessageTransport => ({
  createAssistantMessage: vi.fn(),
  createToolMessage: vi.fn(),
  deleteMessage: vi.fn(),
  findById: vi.fn(),
  findToolMessageIdByToolCallId: vi.fn(),
  getToolMessage: vi.fn(),
  query: vi.fn(),
  update: vi.fn().mockResolvedValue(undefined),
  updatePluginState: vi.fn(),
  updateToolIntervention: vi.fn(),
  updateToolMessage: vi.fn(),
});

const createStreamSink = (): StreamSink => ({
  publishChunk: vi.fn(),
  publishError: vi.fn(),
  publishEvent: vi.fn().mockResolvedValue(undefined),
});

const createHost = (
  messages = createMessageTransport(),
  stream = createStreamSink(),
  allowEarlyFinalAnswerVisibleOutputEnd?: boolean,
): AgentRuntimeHost => ({
  operation: {
    allowEarlyFinalAnswerVisibleOutputEnd,
    operationId: 'operation-1',
    stepIndex: 3,
  },
  transports: { messages, stream },
});

const createOutput = (overrides: Partial<LLMAttemptOutput> = {}): LLMAttemptOutput => ({
  answerSalvagedFromReasoning: false,
  content: 'Answer',
  contentParts: [],
  grounding: null,
  hasContentImages: false,
  hasReasoningImages: false,
  imageList: [],
  reasoningParts: [],
  thinkingContent: 'Reasoning',
  toolCalls: [],
  toolsCalling: [],
  ...overrides,
});

describe('callLlmFinalizer', () => {
  it('retains the final assistant id independently of the rehydrated message shape', async () => {
    const state = AgentRuntime.createInitialState({
      messages: [{ id: 'group-1', role: 'assistantGroup', children: [] }],
      origin: { sourceMessageId: 'user-1' },
      operationId: 'operation-1',
    });
    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'final-assistant',
      events: [],
      host: createHost(),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(result.newState.origin).toMatchObject({ sourceMessageId: 'user-1' });
    expect(result.newState.metadata).toMatchObject({ workAssistantMessageId: 'final-assistant' });
    // This key belongs to error recovery; a completed tool turn must not
    // redirect a subsequent LLM failure to the previous assistant message.
    expect(result.newState.metadata).not.toHaveProperty('assistantMessageId');
  });

  it('blocks the limit-th consecutive identical tool call before it can execute', async () => {
    const messages = createMessageTransport();
    const stream = createStreamSink();
    const state = AgentRuntime.createInitialState({ operationId: 'operation-1' });
    state.toolCallRepeatGuard = {
      counts: {
        '["credentials","inject","{\\"keys\\":[\\"github\\"],\\"scope\\":\\"repo\\"}"]':
          TOOL_CALL_REPEAT_LIMIT - 1,
      },
    };
    const output = createOutput({
      content: '',
      toolCalls: [
        {
          function: {
            arguments: '{"scope":"repo","keys":["github"]}',
            name: 'inject',
          },
          id: 'call-5',
          type: 'function',
        },
      ],
      toolsCalling: [
        {
          apiName: 'inject',
          arguments: '{"scope":"repo","keys":["github"]}',
          id: 'call-5',
          identifier: 'credentials',
          type: 'default',
        },
      ],
    });

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-5',
      events: [],
      host: createHost(messages, stream),
      model: 'glm',
      output,
      provider: 'lobehub',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(result.nextContext).toMatchObject({
      payload: {
        hasToolsCalling: false,
        result: {
          content: `Stopped after the same tool call was requested ${TOOL_CALL_REPEAT_LIMIT} consecutive times.`,
          tool_calls: [],
        },
        toolsCalling: [],
      },
      phase: 'llm_result',
    });
    expect(result.events).toContainEqual(
      expect.objectContaining({
        result: expect.objectContaining({ finishReason: 'tool_call_repeat_limit' }),
        type: 'llm_result',
      }),
    );
    expect(messages.update).toHaveBeenCalledWith(
      'assistant-5',
      expect.objectContaining({
        content: `Stopped after the same tool call was requested ${TOOL_CALL_REPEAT_LIMIT} consecutive times.`,
        tools: undefined,
      }),
    );
    expect(stream.publishEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ toolsCalling: [] }),
        type: 'stream_end',
      }),
    );
    // The turn finalizes with no tool calls, so the run ends in `status: 'done'`
    // like any other. This marker is the only thing that says it was cut short.
    expect(result.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
  });

  it('keeps the repeat-limit marker on later turns that call no tools', async () => {
    const state = AgentRuntime.createInitialState({ operationId: 'operation-1' });
    state.toolCallRepeatGuard = { counts: {}, stoppedByRepeatLimit: true };

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-6',
      events: [],
      host: createHost(),
      model: 'glm',
      output: createOutput({ content: 'done' }),
      provider: 'lobehub',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(result.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
  });

  const createToolBatch = (count: number, argumentsFor: (index: number) => string) => {
    const toolsCalling = Array.from({ length: count }, (_, index) => ({
      apiName: 'get_users_posts',
      arguments: argumentsFor(index),
      id: `call-${index}`,
      identifier: 'twitter',
      type: 'default' as const,
    }));
    return {
      toolCalls: toolsCalling.map((tool) => ({
        function: { arguments: tool.arguments, name: tool.apiName },
        id: tool.id,
        type: 'function' as const,
      })),
      toolsCalling,
    };
  };

  it('blocks a turn that repeats one tool call limit times within the same response', async () => {
    const messages = createMessageTransport();
    const state = AgentRuntime.createInitialState({ operationId: 'operation-1' });

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-7',
      events: [],
      host: createHost(messages),
      model: 'mimo',
      output: createOutput({
        content: '',
        ...createToolBatch(TOOL_CALL_REPEAT_LIMIT, () => '{"id":"acme_ai","max_results":100}'),
      }),
      provider: 'openrouter',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(result.nextContext).toMatchObject({
      payload: { hasToolsCalling: false, toolsCalling: [] },
      phase: 'llm_result',
    });
    expect(messages.update).toHaveBeenCalledWith(
      'assistant-7',
      expect.objectContaining({
        content: `Stopped after the same tool call was requested ${TOOL_CALL_REPEAT_LIMIT} consecutive times.`,
        tools: undefined,
      }),
    );
    expect(result.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
  });

  it('blocks a turn that requests more distinct tool calls than the burst limit', async () => {
    const messages = createMessageTransport();
    const state = AgentRuntime.createInitialState({ operationId: 'operation-1' });
    const count = TOOL_CALL_BURST_LIMIT + 1;

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-8',
      events: [],
      host: createHost(messages),
      model: 'mimo',
      output: createOutput({
        content: '',
        ...createToolBatch(count, (index) => `{"query":"topic ${index}"}`),
      }),
      provider: 'openrouter',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(result.nextContext).toMatchObject({
      payload: { hasToolsCalling: false, toolsCalling: [] },
      phase: 'llm_result',
    });
    expect(result.events).toContainEqual(
      expect.objectContaining({
        result: expect.objectContaining({ finishReason: 'tool_call_repeat_limit' }),
        type: 'llm_result',
      }),
    );
    expect(messages.update).toHaveBeenCalledWith(
      'assistant-8',
      expect.objectContaining({
        content: `Stopped after ${count} tool calls were requested in one turn (limit ${TOOL_CALL_BURST_LIMIT}).`,
        tools: undefined,
      }),
    );
    expect(result.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
  });

  it('lets a fan-out at the burst limit through to the tools', async () => {
    const state = AgentRuntime.createInitialState({ operationId: 'operation-1' });
    const batch = createToolBatch(TOOL_CALL_BURST_LIMIT, (index) => `{"query":"topic ${index}"}`);

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-9',
      events: [],
      host: createHost(),
      model: 'mimo',
      output: createOutput({ content: '', ...batch }),
      provider: 'openrouter',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(result.nextContext).toMatchObject({
      payload: { hasToolsCalling: true, toolsCalling: batch.toolsCalling },
      phase: 'llm_result',
    });
    expect(result.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBeUndefined();
  });

  it('preserves user cancellation when an aborted stream emits the limit-th repeated tool call', async () => {
    const state = AgentRuntime.createInitialState({ operationId: 'operation-1' });
    state.toolCallRepeatGuard = {
      counts: {
        '["credentials","inject","{\\"keys\\":[\\"github\\"]}"]': TOOL_CALL_REPEAT_LIMIT - 1,
      },
    };
    const toolCalling = {
      apiName: 'inject',
      arguments: '{"keys":["github"]}',
      id: 'call-5',
      identifier: 'credentials',
      type: 'default' as const,
    };

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-5',
      events: [],
      host: createHost(),
      model: 'glm',
      output: createOutput({
        content: '',
        finishReason: 'abort',
        toolCalls: [
          {
            function: { arguments: toolCalling.arguments, name: toolCalling.apiName },
            id: toolCalling.id,
            type: 'function',
          },
        ],
        toolsCalling: [toolCalling],
      }),
      provider: 'lobehub',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(result.nextContext).toMatchObject({
      payload: {
        hasToolsCalling: true,
        reason: 'user_cancelled',
        toolsCalling: [toolCalling],
      },
      phase: 'human_abort',
    });
    expect(result.events).toContainEqual(
      expect.objectContaining({
        result: expect.objectContaining({ finishReason: 'abort' }),
        type: 'llm_result',
      }),
    );
  });

  it('persists, builds replay-safe state and usage, and preserves finalization order', async () => {
    const messages = createMessageTransport();
    const stream = createStreamSink();
    const host = createHost(messages, stream);
    const state = AgentRuntime.createInitialState({
      messages: [{ content: 'Question', role: 'user' }],
      origin: { topicId: 'topic-1' },
      operationId: 'operation-1',
    });
    const usage = {
      cost: 0.05,
      totalInputTokens: 10,
      totalOutputTokens: 5,
      totalTokens: 15,
    };
    const output = createOutput({
      answerSalvagedFromReasoning: true,
      grounding: { searchQueries: ['query'] },
      speed: { tps: 12, ttft: 120 },
      toolCalls: [
        {
          function: { arguments: 'not-json', name: 'search' },
          id: 'call-1',
          type: 'function',
        },
        {
          function: { arguments: '{}', name: '' },
          id: 'call-without-name',
          type: 'function',
        },
      ],
      toolsCalling: [
        {
          apiName: 'search',
          arguments: 'not-json',
          id: 'call-1',
          identifier: 'search-tool',
          type: 'default',
        },
      ],
      usage,
    });
    const recordResult = vi.fn();

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host,
      model: 'fallback-model',
      output,
      provider: 'fallback-provider',
      recordResult,
      shouldReplayAssistantReasoning: true,
      state,
      stepLabel: 'research:answer',
    });

    expect(messages.update).toHaveBeenCalledWith(
      'assistant-1',
      expect.objectContaining({
        content: 'Answer',
        metadata: expect.objectContaining({
          answerSalvagedFromReasoning: true,
          performance: { tps: 12, ttft: 120 },
          usage,
        }),
        reasoning: { content: 'Reasoning' },
        search: { searchQueries: ['query'] },
        tools: [expect.objectContaining({ arguments: '{}' })],
      }),
    );
    expect(state.messages).toHaveLength(1);
    expect(result.newState.messages.at(-1)).toEqual({
      content: 'Answer',
      id: 'assistant-1',
      model: 'fallback-model',
      provider: 'fallback-provider',
      reasoning: { content: 'Reasoning' },
      role: 'assistant',
      tool_calls: [
        {
          function: { arguments: '{}', name: 'search' },
          id: 'call-1',
          type: 'function',
        },
      ],
    });
    expect(result.newState.usage.llm).toMatchObject({
      apiCalls: 1,
      tokens: { input: 10, output: 5, total: 15 },
    });
    expect(result.newState.cost.llm.byModel).toEqual([
      expect.objectContaining({
        id: 'fallback-provider/fallback-model',
        model: 'fallback-model',
        provider: 'fallback-provider',
      }),
    ]);
    expect(result.newState.metadata).toMatchObject({
      _stepLabel: 'research:answer',
    });
    expect(result.events.at(-1)).toMatchObject({ type: 'llm_result' });
    expect(recordResult).toHaveBeenCalledWith(output);

    const publishedEvents = vi.mocked(stream.publishEvent).mock.calls;
    const streamEndCall = publishedEvents.findIndex(([event]) => event.type === 'stream_end');
    expect(streamEndCall).toBeGreaterThanOrEqual(0);
    expect(vi.mocked(stream.publishEvent).mock.invocationCallOrder[streamEndCall]).toBeLessThan(
      vi.mocked(messages.update).mock.invocationCallOrder[0],
    );
    expect(publishedEvents.some(([event]) => event.type === 'visible_output_end')).toBe(false);
  });

  it('tags replayable reasoning with its source model and provider', async () => {
    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(),
      model: 'gpt-5',
      output: createOutput({
        reasoning: { signature: 'encrypted-reasoning' },
        thinkingContent: '',
      }),
      provider: 'chatgpt',
      shouldReplayAssistantReasoning: true,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    expect(result.newState.messages.at(-1)).toMatchObject({
      model: 'gpt-5',
      provider: 'chatgpt',
      reasoning: { signature: 'encrypted-reasoning' },
    });
  });

  it('persists complete reasoning response items without visible thinking content', async () => {
    const responseItem = {
      encrypted_content: 'scoped-encrypted',
      id: 'rs_hidden',
      summary: [],
      type: 'reasoning' as const,
    };

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(),
      model: 'gpt-5',
      output: createOutput({
        reasoning: { responseItems: [responseItem] },
        thinkingContent: '',
      }),
      provider: 'chatgpt',
      shouldReplayAssistantReasoning: true,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    expect(result.newState.messages.at(-1)).toMatchObject({
      reasoning: { responseItems: [responseItem] },
    });
  });

  it('publishes no-tool visible output end before persistence and records the marker', async () => {
    const messages = createMessageTransport();
    const stream = createStreamSink();

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages, stream),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    const publishedEvents = vi.mocked(stream.publishEvent).mock.calls;
    const streamEndCall = publishedEvents.findIndex(([event]) => event.type === 'stream_end');
    const visibleEndCall = publishedEvents.findIndex(
      ([event]) => event.type === 'visible_output_end',
    );
    expect(visibleEndCall).toBeGreaterThan(streamEndCall);
    expect(vi.mocked(stream.publishEvent).mock.invocationCallOrder[visibleEndCall]).toBeLessThan(
      vi.mocked(messages.update).mock.invocationCallOrder[0],
    );
    expect(result.newState.metadata).toMatchObject({
      [VISIBLE_OUTPUT_END_PUBLISHED_STEP_INDEX_METADATA_KEY]: 3,
    });
  });

  it('stamps the work display anchor only on the turn-final message after tool interaction', async () => {
    const messages = createMessageTransport();
    const state = AgentRuntime.createInitialState({
      messages: [
        { content: 'Create a task', id: 'user-1', role: 'user' },
        {
          content: '',
          id: 'assistant-0',
          role: 'assistant',
          tool_calls: [
            { function: { arguments: '{}', name: 'createTask' }, id: 'call-1', type: 'function' },
          ],
        },
        { content: 'created', id: 'tool-1', role: 'tool' },
      ],
      origin: { sourceMessageId: 'user-1' },
      operationId: 'operation-1',
    });

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(messages.update).toHaveBeenCalledWith(
      'assistant-1',
      expect.objectContaining({
        metadata: expect.objectContaining({
          work: { rootOperationId: 'operation-1', userMessageId: 'user-1' },
        }),
      }),
    );

    // A plain answer with no prior tool interaction must NOT get an anchor.
    const plainMessages = createMessageTransport();
    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-2',
      events: [],
      host: createHost(plainMessages),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({
        messages: [{ content: 'Hi', id: 'user-2', role: 'user' }],
        origin: { sourceMessageId: 'user-2' },
        operationId: 'operation-1',
      }),
    });
    const [, plainUpdate] = vi.mocked(plainMessages.update).mock.calls[0];
    expect(plainUpdate.metadata ?? {}).not.toHaveProperty('work');
  });

  it('stamps the work display anchor when the tool interaction is nested in a parsed assistantGroup', async () => {
    const messages = createMessageTransport();
    // What the server runtime actually hands the finalizer: `state.messages` is
    // `parse(...).flatList`, so a turn's tool calls live under
    // `assistantGroup.children[].tools` — no `role: 'tool'` row and no
    // top-level `tool_calls`.
    const state = AgentRuntime.createInitialState({
      messages: [
        { content: 'Create a board', id: 'user-1', role: 'user' },
        {
          children: [
            {
              content: '',
              id: 'assistant-0',
              tools: [
                {
                  apiName: 'createArtboard',
                  arguments: '{}',
                  id: 'call-1',
                  identifier: 'builtin-artboard',
                  type: 'default',
                },
              ],
            },
          ],
          content: '',
          id: 'group-1',
          role: 'assistantGroup',
        },
      ],
      operationId: 'operation-1',
      origin: { sourceMessageId: 'user-1' },
    });

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(messages.update).toHaveBeenCalledWith(
      'assistant-1',
      expect.objectContaining({
        metadata: expect.objectContaining({
          work: { rootOperationId: 'operation-1', userMessageId: 'user-1' },
        }),
      }),
    );
  });

  it('serializes multimodal parts and keeps the null grounding sentinel', async () => {
    const messages = createMessageTransport();
    const state = AgentRuntime.createInitialState({ operationId: 'operation-1' });

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-existing',
      events: [],
      host: createHost(messages),
      model: 'gemini',
      output: createOutput({
        content: 'Image answer',
        contentParts: [
          { text: 'Image answer', type: 'text' },
          { image: 'https://example.com/image.png', type: 'image' },
        ],
        grounding: null,
        hasContentImages: true,
        hasReasoningImages: true,
        reasoningParts: [
          { text: 'Visual reasoning', type: 'text' },
          { image: 'https://example.com/reasoning.png', type: 'image' },
        ],
        thinkingContent: 'Visual reasoning',
      }),
      provider: 'google',
      shouldReplayAssistantReasoning: false,
      state,
    });

    expect(messages.update).toHaveBeenCalledWith(
      'assistant-existing',
      expect.objectContaining({
        content: JSON.stringify([
          { text: 'Image answer', type: 'text' },
          { image: 'https://example.com/image.png', type: 'image' },
        ]),
        metadata: { interruptedMidStream: false, isMultimodal: true },
        reasoning: {
          content: JSON.stringify([
            { text: 'Visual reasoning', type: 'text' },
            { image: 'https://example.com/reasoning.png', type: 'image' },
          ]),
          isMultimodal: true,
        },
        search: null,
      }),
    );
    expect(result.newState.messages.at(-1)).toEqual({
      content: 'Image answer',
      id: 'assistant-existing',
      model: 'gemini',
      provider: 'google',
      reasoning: undefined,
      role: 'assistant',
      tool_calls: undefined,
    });
  });

  it('preserves structured client metadata and maps abort completion to human_abort', async () => {
    const messages = createMessageTransport();

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages),
      model: 'claude',
      output: createOutput({
        content: 'Partial answer',
        finishReason: 'abort',
        observationId: 'observation-1',
        reasoning: { content: 'Reasoning', duration: 120, signature: 'signature-1' },
        traceId: 'trace-1',
      }),
      provider: 'anthropic',
      shouldReplayAssistantReasoning: true,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    // Before: a Stop mid-stream persisted the partial with no stopped marker,
    // so after a refresh the turn read as finished. After: it carries one.
    expect(messages.update).toHaveBeenCalledWith(
      'assistant-1',
      expect.objectContaining({
        content: 'Partial answer',
        metadata: { finishType: 'abort', interruptedMidStream: true },
        observationId: 'observation-1',
        reasoning: { content: 'Reasoning', duration: 120, signature: 'signature-1' },
        traceId: 'trace-1',
      }),
    );
    expect(result.nextContext).toMatchObject({
      payload: {
        parentMessageId: 'assistant-1',
        reason: 'user_cancelled',
      },
      phase: 'human_abort',
    });
  });

  it('keeps the placeholder and marks a turn stopped before its first token', async () => {
    const messages = createMessageTransport();

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages),
      model: 'claude',
      output: createOutput({ content: '', finishReason: 'abort', thinkingContent: '' }),
      provider: 'anthropic',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    const [, update] = vi.mocked(messages.update).mock.calls[0];
    expect(update.content).toBeUndefined();
    expect(update.metadata).toMatchObject({ interruptedMidStream: true });
  });

  // A row stopped earlier keeps `interruptedMidStream` when it is written again,
  // because the message model merges metadata. A continuation that finished
  // normally therefore still read as stopped.
  //
  // Before: the marker survived. After: a normal final write clears it.
  it('clears the stopped marker when the row then finishes normally', async () => {
    const messages = createMessageTransport();

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages),
      model: 'claude',
      output: createOutput({ finishReason: 'stop' }),
      provider: 'anthropic',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    const [, update] = vi.mocked(messages.update).mock.calls[0];
    expect(update.content).toBe('Answer');
    expect(update.metadata).toMatchObject({ interruptedMidStream: false });
  });

  it('records a client-executed attempt and its estimated usage on the message', async () => {
    const messages = createMessageTransport();

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages),
      model: 'llama3',
      output: createOutput({
        executionSite: 'client',
        usage: { totalInputTokens: 9, totalOutputTokens: 3, totalTokens: 12 },
        usageEstimated: true,
      }),
      provider: 'ollama',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    expect(messages.update).toHaveBeenCalledWith(
      'assistant-1',
      expect.objectContaining({
        metadata: expect.objectContaining({ executionSite: 'client', usageEstimated: true }),
      }),
    );

    await persistInterruptedCallLlmResult({
      assistantMessageId: 'assistant-2',
      host: createHost(messages),
      output: createOutput({ content: 'Partial', executionSite: 'client' }),
    });

    expect(messages.update).toHaveBeenLastCalledWith(
      'assistant-2',
      expect.objectContaining({
        metadata: { executionSite: 'client', interruptedMidStream: true },
      }),
    );
  });

  it('persists the request accounting on final and interrupted assistant messages', async () => {
    const contextAccounting = {
      bySource: {
        content: 120,
        fileContext: 40,
        reasoning: 10,
        thoughtSignature: 0,
        toolCallId: 4,
        toolCalls: 20,
        toolDefinition: 300,
      },
      estimator: 'tokenx' as const,
      messageCount: 4,
      system: 500,
      total: 994,
    };
    const messages = createMessageTransport();

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-final',
      contextAccounting,
      events: [],
      host: createHost(messages),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });
    expect(messages.update).toHaveBeenLastCalledWith(
      'assistant-final',
      expect.objectContaining({ metadata: expect.objectContaining({ contextAccounting }) }),
    );

    await persistInterruptedCallLlmResult({
      assistantMessageId: 'assistant-interrupted',
      contextAccounting,
      host: createHost(messages),
      output: createOutput({ content: 'Partial' }),
    });
    expect(messages.update).toHaveBeenLastCalledWith(
      'assistant-interrupted',
      expect.objectContaining({ metadata: expect.objectContaining({ contextAccounting }) }),
    );
  });

  it('persists the prompt-cache lifetime the request asked for', async () => {
    const promptCache = { requestStartedAt: 1_700_000_000_000, ttlSeconds: 300 };
    const messages = createMessageTransport();

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-final',
      events: [],
      host: createHost(messages),
      model: 'claude-sonnet',
      output: createOutput({ promptCache }),
      provider: 'anthropic',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    expect(messages.update).toHaveBeenLastCalledWith(
      'assistant-final',
      expect.objectContaining({ metadata: expect.objectContaining({ promptCache }) }),
    );
  });

  it.each([undefined, 'client'] as const)(
    'persists the write estimate only for server replies (execution site %s)',
    async (executionSite) => {
      const messages = createMessageTransport();

      await finalizeCallLlmTurn({
        assistantMessageId: 'assistant-final',
        events: [],
        host: createHost(messages),
        model: 'claude-sonnet',
        output: createOutput({ executionSite, promptCacheEstimate: '1h' }),
        provider: 'anthropic',
        shouldReplayAssistantReasoning: false,
        state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
      });

      const metadata = vi.mocked(messages.update).mock.calls[0][1].metadata;
      if (executionSite === 'client') expect(metadata).not.toHaveProperty('promptCacheEstimate');
      else expect(metadata).toHaveProperty('promptCacheEstimate', '1h');
      expect(metadata).not.toHaveProperty('promptCache');
    },
  );

  it('persists partial interrupted output and skips empty interruptions', async () => {
    const messages = createMessageTransport();
    const host = createHost(messages);

    await persistInterruptedCallLlmResult({
      assistantMessageId: 'assistant-empty',
      host,
      output: createOutput({ content: '', thinkingContent: '' }),
    });
    expect(messages.update).not.toHaveBeenCalled();

    await persistInterruptedCallLlmResult({
      assistantMessageId: 'assistant-partial',
      host,
      output: createOutput({
        content: 'Partial',
        speed: { tps: 8 },
        thinkingContent: 'Thinking',
        usage: { totalOutputTokens: 4 },
      }),
    });

    expect(messages.update).toHaveBeenCalledWith('assistant-partial', {
      content: 'Partial',
      metadata: expect.objectContaining({
        interruptedMidStream: true,
        performance: { tps: 8 },
        usage: { totalOutputTokens: 4 },
      }),
      reasoning: { content: 'Thinking' },
      tools: undefined,
    });
  });

  it('keeps state finalization tolerant when the message write fails', async () => {
    const messages = createMessageTransport();
    const error = new Error('database unavailable');
    vi.mocked(messages.update).mockRejectedValue(error);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(messages),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: true,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    expect(result.newState.messages.at(-1)).toMatchObject({ id: 'assistant-1' });
    expect(consoleError).toHaveBeenCalledWith('[call_llm] Failed to update message:', error);
    consoleError.mockRestore();
  });

  it('counts provider attempts even when a successful response omits usage', async () => {
    const result = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      attempts: 2,
      events: [],
      host: createHost(),
      model: 'gpt-4',
      output: createOutput({ usage: undefined }),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    expect(result.newState.usage.llm.apiCalls).toBe(2);
  });

  it('does not publish early visible output end when the host disables it', async () => {
    const stream = createStreamSink();

    await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host: createHost(createMessageTransport(), stream, false),
      model: 'gpt-4',
      output: createOutput(),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: AgentRuntime.createInitialState({ operationId: 'operation-1' }),
    });

    expect(vi.mocked(stream.publishEvent).mock.calls).toEqual([
      [expect.objectContaining({ type: 'stream_end' })],
    ]);
  });

  it('stops on crossCompressionRepeat, stuckActionKey, and stuckNoop', async () => {
    const readCall = {
      apiName: 'readFile',
      arguments: '{"path":"a.md"}',
      id: 'call-cc',
      identifier: 'files',
      type: 'builtin' as const,
    };
    const crossState = AgentRuntime.createInitialState({
      messages: [{ id: 'cg-1', role: 'compressedGroup' }],
      operationId: 'operation-1',
    });
    crossState.toolCallRepeatGuard = {
      counts: {},
      staleResults: {
        [hashCallSignature(readCall)]: {
          folded: 4,
          hash: 'h1',
          novel: 0,
          resultKey: 'old-call',
          stale: 0,
        },
      },
    };
    const crossRes = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-cc',
      events: [],
      host: createHost(),
      model: 'gpt-4',
      output: createOutput({ content: '', toolsCalling: [readCall] }),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: crossState,
    });
    expect(crossRes.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
    expect(crossRes.nextContext).toMatchObject({
      payload: {
        hasToolsCalling: false,
        result: {
          content:
            'Stopped after readFile was re-run 5 times across context compressions with the same result.',
        },
      },
    });

    const clickCall = {
      apiName: 'run',
      arguments: '{"argv":["invoke","input.clickPoint","434","224"]}',
      id: 'call-ak',
      identifier: 'auv',
      type: 'builtin' as const,
    };
    const clickToolMsg = {
      content: '{"ok":true}',
      id: 'msg-prev',
      plugin: clickCall,
      pluginState: {
        _repeatSignal: { actionKey: 'input.clickPoint|13,7', resultKey: '{"ok":true}' },
      },
      role: 'tool' as const,
      tool_call_id: 'call-prev',
    };
    const actionKeyState = AgentRuntime.createInitialState({
      messages: [{ ...clickToolMsg, id: 'msg-older', tool_call_id: 'call-older' }, clickToolMsg],
      operationId: 'operation-1',
    });
    const seededHash = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-seed',
      events: [],
      host: createHost(),
      model: 'gpt-4',
      output: createOutput({ content: '' }),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: {
        ...actionKeyState,
        toolCallRepeatGuard: { counts: {}, pendingCallIds: ['call-prev'] },
      },
    });
    const sig = hashActionKey(clickCall, 'input.clickPoint|13,7');
    actionKeyState.toolCallRepeatGuard = {
      counts: {},
      imageEpoch: 2,
      pendingCallIds: ['call-prev'],
      staleResults: {
        [sig]: {
          actionKeyed: true,
          apiKey: '["auv","run"]',
          hash: seededHash.newState.toolCallRepeatGuard!.staleResults![sig].hash,
          imageEpoch: 2,
          novel: 0,
          resultKey: 'msg-older',
          stale: 0,
          unchanged: 19,
        },
      },
    };
    const actionRes = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-ak',
      events: [],
      host: createHost(),
      model: 'gpt-4',
      output: createOutput({ content: '', toolsCalling: [clickCall] }),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: actionKeyState,
    });
    expect(actionRes.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
    expect(actionRes.nextContext).toMatchObject({
      payload: {
        hasToolsCalling: false,
        result: {
          content:
            'Stopped after run repeated the same action 21 times without changing the outcome.',
        },
      },
    });

    const noopCall = {
      apiName: 'updateArtboard',
      arguments: '{"id":"art-1"}',
      id: 'call-noop',
      identifier: 'artboard',
      type: 'builtin' as const,
    };
    const noopState = AgentRuntime.createInitialState({ operationId: 'operation-1' });
    noopState.toolCallRepeatGuard = {
      counts: {},
      noopStreaks: {
        '["artboard","updateArtboard"]': { count: 6, uninterrupted: 6 },
      },
    };
    const noopRes = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-noop',
      events: [],
      host: createHost(),
      model: 'gpt-4',
      output: createOutput({ content: '', toolsCalling: [noopCall] }),
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state: noopState,
    });
    expect(noopRes.newState.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
    expect(noopRes.nextContext).toMatchObject({
      payload: {
        hasToolsCalling: false,
        result: {
          content:
            'Stopped after updateArtboard succeeded 6 times in a row without changing anything.',
        },
      },
    });
  });
});
