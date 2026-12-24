import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentRuntimeHost } from '../transport';
import type { AgentInstructionCompressContext, AgentState } from '../types';
import { compressContext } from './compressContext';

const history = [
  { content: 'build the report', id: 'u1', role: 'user' },
  { content: 'reading files', id: 'a1', role: 'assistant' },
  { content: 'now add charts', id: 'u2', role: 'user' },
];

const createState = (overrides?: Partial<AgentState>): AgentState =>
  ({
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
    messages: history,
    modelRuntimeConfig: { model: 'claude-opus', provider: 'anthropic' },
    operationId: 'op-1',
    origin: { agentId: 'agent-1', topicId: 'topic-1' },
    status: 'running',
    stepCount: 3,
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
    ...overrides,
  }) as AgentState;

const warmInstruction = (): AgentInstructionCompressContext => ({
  payload: {
    cache: { gapMs: 30_000, ttlMs: 300_000, warm: true },
    currentTokenCount: 150_000,
    messages: history,
    prefix: {
      assistantMessageId: 'pending-assistant',
      model: 'claude-opus',
      payload: { model: 'claude-opus', provider: 'anthropic', tools: [{ name: 'readFile' }] },
      provider: 'anthropic',
    },
  },
  type: 'compress_context',
});

const coldInstruction = (): AgentInstructionCompressContext => ({
  payload: {
    cache: { gapMs: 900_000, ttlMs: 300_000, warm: false },
    currentTokenCount: 150_000,
    messages: history,
  },
  type: 'compress_context',
});

const completeEvent = (events: any[]) => events.find((e) => e.type === 'compression_complete');

describe('compressContext summary strategy', () => {
  let host: AgentRuntimeHost;
  let llmStream: Mock;
  let streamWithContext: Mock;
  let contextBuild: Mock;
  let resolveModel: Mock;
  let findById: Mock;
  const builtContext = {
    messages: [{ content: 'system', role: 'system' }, ...history],
    replayAssistantReasoning: false,
  };

  beforeEach(() => {
    llmStream = vi.fn().mockResolvedValue({ content: 'cold summary' });
    streamWithContext = vi.fn().mockResolvedValue({
      content: 'warm summary',
      usage: { inputCachedTokens: 140_000, totalInputTokens: 150_000, totalOutputTokens: 800 },
    });
    contextBuild = vi.fn().mockResolvedValue(builtContext);
    resolveModel = vi.fn().mockResolvedValue({ model: 'gemini-flash', provider: 'google' });
    findById = vi.fn().mockResolvedValue({
      id: 'pending-assistant',
      metadata: { contextReplay: { snapshot: 'committed' } },
    });

    host = {
      operation: { operationId: 'op-1', stepIndex: 4, topicId: 'topic-1', userId: 'user-1' },
      transports: {
        compression: {
          buildPrefixInstruction: ({
            hasPreservedUserMessage,
            keptRecentMessageCount,
            keptTailStart,
          }) =>
            `SUMMARIZE${hasPreservedUserMessage ? ' (latest kept)' : ''}${keptRecentMessageCount ? ` (tail ${keptRecentMessageCount} from ${keptTailStart?.role}: ${keptTailStart?.content})` : ''}`,
          buildPrompt: vi
            .fn()
            .mockResolvedValue({ messages: [{ content: 'rewrite', role: 'user' }] }),
          createGroup: vi.fn().mockResolvedValue({
            messageGroupId: 'group-1',
            messagesToSummarize: history.slice(0, 2),
          }),
          finalizeGroup: vi.fn().mockResolvedValue({}),
          resolveModel,
          rollbackGroup: vi.fn().mockResolvedValue({}),
          updateGroup: vi.fn(),
        },
        context: { build: contextBuild },
        llm: { stream: llmStream, streamWithContext },
        messages: {
          findById,
          query: vi.fn().mockResolvedValue(history),
        } as any,
        stream: { publishChunk: vi.fn(), publishEvent: vi.fn() } as any,
      },
    };
  });

  it('summarizes on top of the rebuilt request prefix with the run model while the cache is warm', async () => {
    const state = createState();
    const result = await compressContext(host)(warmInstruction(), state);

    // Rebuilt from the interrupted request and its committed replay snapshot.
    expect(contextBuild).toHaveBeenCalledWith({
      contextReplay: {
        committedSnapshot: { snapshot: 'committed' },
        invocationId: 'pending-assistant',
      },
      model: 'claude-opus',
      payload: {
        messages: history,
        model: 'claude-opus',
        provider: 'anthropic',
        tools: [{ name: 'readFile' }],
      },
      provider: 'anthropic',
      state,
    });
    // The prefix is sent untouched; only the summary instruction follows it.
    expect(streamWithContext).toHaveBeenCalledWith(
      {
        appendMessages: [{ content: 'SUMMARIZE (latest kept)', role: 'user' }],
        context: builtContext,
        model: 'claude-opus',
        provider: 'anthropic',
        state,
      },
      expect.objectContaining({ onText: expect.any(Function) }),
      undefined,
    );
    expect(llmStream).not.toHaveBeenCalled();
    // The cold-model lookup is skipped entirely when the warm path succeeds.
    expect(resolveModel).not.toHaveBeenCalled();
    expect(host.transports.compression!.finalizeGroup).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'warm summary' }),
    );
    expect(completeEvent(result.events)).toMatchObject({
      cache: { warm: true },
      model: 'claude-opus',
      provider: 'anthropic',
      strategy: 'warm_prefix',
      usage: { inputCachedTokens: 140_000 },
    });
  });

  it('tells the warm summary where the verbatim tail starts, without repeating the latest user message', async () => {
    const instruction = warmInstruction();
    // Room for the last two short messages, which stay verbatim as the tail. The
    // latest user message is part of that tail, so it gets no separate mention.
    instruction.payload.keepRecentTokens = 6;

    await compressContext(host)(instruction, createState());

    expect(streamWithContext.mock.calls[0][0].appendMessages).toEqual([
      { content: 'SUMMARIZE (tail 2 from assistant: reading files)', role: 'user' },
    ]);
  });

  it('still mentions the latest user message when the verbatim tail starts after it', async () => {
    // An agent run: the user asked once, then the assistant took two more steps.
    const runHistory = [
      ...history,
      { content: 'charts drafted', id: 'a2', role: 'assistant' },
      { content: 'exporting pdf', id: 'a3', role: 'assistant' },
    ];
    (host.transports.messages!.query as Mock).mockResolvedValue(runHistory);
    const instruction = warmInstruction();
    instruction.payload.messages = runHistory;
    // Room for the two assistant steps only, so the latest user message sits before the cut.
    instruction.payload.keepRecentTokens = 6;

    await compressContext(host)(instruction, createState({ messages: runHistory }));

    expect(streamWithContext.mock.calls[0][0].appendMessages).toEqual([
      { content: 'SUMMARIZE (latest kept) (tail 2 from assistant: charts drafted)', role: 'user' },
    ]);
  });

  it('rewrites history with the cheaper model when the cache is cold', async () => {
    const result = await compressContext(host)(coldInstruction(), createState());

    expect(streamWithContext).not.toHaveBeenCalled();
    expect(contextBuild).not.toHaveBeenCalled();
    expect(llmStream).toHaveBeenCalledTimes(1);
    expect(llmStream.mock.calls[0][0]).toMatchObject({
      messages: [{ content: 'rewrite', role: 'user' }],
      model: 'gemini-flash',
      provider: 'google',
    });
    expect(completeEvent(result.events)).toMatchObject({
      cache: { warm: false },
      model: 'gemini-flash',
      provider: 'google',
      strategy: 'cold_cheap_model',
    });
    expect(completeEvent(result.events).fallbackFrom).toBeUndefined();
  });

  it('prefers the run’s explicit compression model over the host default', async () => {
    const state = createState({
      modelRuntimeConfig: {
        compressionModel: { model: 'claude-haiku', provider: 'anthropic' },
        model: 'claude-opus',
        provider: 'anthropic',
      },
    });
    const result = await compressContext(host)(coldInstruction(), state);

    expect(resolveModel).not.toHaveBeenCalled();
    expect(llmStream.mock.calls[0][0]).toMatchObject({
      model: 'claude-haiku',
      provider: 'anthropic',
    });
    expect(completeEvent(result.events).strategy).toBe('cold_cheap_model');
  });

  it('falls back to the run model when the cheaper model fails', async () => {
    llmStream
      .mockRejectedValueOnce(new Error('model not enabled'))
      .mockResolvedValueOnce({ content: 'main summary' });
    const result = await compressContext(host)(coldInstruction(), createState());

    expect(llmStream).toHaveBeenCalledTimes(2);
    expect(llmStream.mock.calls[1][0]).toMatchObject({
      model: 'claude-opus',
      provider: 'anthropic',
    });
    expect(completeEvent(result.events)).toMatchObject({
      fallbackFrom: ['cold_cheap_model'],
      model: 'claude-opus',
      strategy: 'cold_main_model',
    });
  });

  it('falls back to the cold path when the warm summary fails or comes back empty', async () => {
    streamWithContext.mockResolvedValueOnce({ content: '' });
    const result = await compressContext(host)(warmInstruction(), createState());

    expect(llmStream).toHaveBeenCalledTimes(1);
    expect(llmStream.mock.calls[0][0]).toMatchObject({ model: 'gemini-flash' });
    expect(completeEvent(result.events)).toMatchObject({
      fallbackFrom: ['warm_prefix'],
      strategy: 'cold_cheap_model',
    });
  });

  it('sends the request uncompressed when an early cold-cache compression fails on the cheaper model', async () => {
    llmStream.mockRejectedValueOnce(new Error('model not enabled'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const instruction = coldInstruction();
    instruction.payload.cheapModelOnly = true;
    const result = await compressContext(host)(instruction, createState());
    warn.mockRestore();

    expect(llmStream).toHaveBeenCalledTimes(1);
    expect(llmStream.mock.calls[0][0]).toMatchObject({ model: 'gemini-flash' });
    expect(result.nextContext?.payload).toMatchObject({ skipped: true });
    expect(host.transports.compression!.rollbackGroup).toHaveBeenCalled();
  });

  it('never summarizes with the run model for an early cold-cache compression', async () => {
    resolveModel.mockResolvedValue(undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const instruction = coldInstruction();
    instruction.payload.cheapModelOnly = true;
    const result = await compressContext(host)(instruction, createState());
    warn.mockRestore();

    expect(llmStream).not.toHaveBeenCalled();
    expect(result.nextContext?.payload).toMatchObject({ skipped: true });
  });

  it('keeps the run model when the host resolves no cheaper one', async () => {
    resolveModel.mockResolvedValue(undefined);
    const result = await compressContext(host)(coldInstruction(), createState());

    expect(llmStream).toHaveBeenCalledTimes(1);
    expect(llmStream.mock.calls[0][0]).toMatchObject({ model: 'claude-opus' });
    expect(completeEvent(result.events).strategy).toBe('cold_main_model');
  });

  it('rewrites history when the host cannot reuse a prefix even though the cache is warm', async () => {
    host.transports.llm = { stream: llmStream };
    const result = await compressContext(host)(warmInstruction(), createState());

    expect(contextBuild).not.toHaveBeenCalled();
    expect(completeEvent(result.events).strategy).toBe('cold_cheap_model');
  });

  it('stops without trying another model once compression is cancelled', async () => {
    const controller = new AbortController();
    (host.transports.compression!.createGroup as Mock).mockResolvedValue({
      messageGroupId: 'group-1',
      messagesToSummarize: history.slice(0, 2),
      signal: controller.signal,
    });
    streamWithContext.mockImplementation(async () => {
      controller.abort();
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    const result = await compressContext(host)(warmInstruction(), createState());

    expect(llmStream).not.toHaveBeenCalled();
    expect(result.events).toEqual([expect.objectContaining({ type: 'compression_error' })]);
    expect(host.transports.compression!.rollbackGroup).toHaveBeenCalled();
  });

  it('rewrites history instead of reusing the prefix when the run forces a tool call', async () => {
    const result = await compressContext(host)(
      warmInstruction(),
      createState({ toolChoice: 'required' }),
    );

    expect(streamWithContext).not.toHaveBeenCalled();
    expect(llmStream).toHaveBeenCalledTimes(1);
    expect(completeEvent(result.events).strategy).toBe('cold_cheap_model');
  });

  it('keeps the transport as the receiver of its prefix stream method', async () => {
    // The server transport is a class whose method reads `this`; a detached call
    // used to throw and silently drop every warm attempt to the cold path.
    class ClassTransport {
      private readonly summary = 'class summary';
      stream = llmStream;
      async streamWithContext() {
        return { content: this.summary };
      }
    }
    host.transports.llm = new ClassTransport();
    const result = await compressContext(host)(warmInstruction(), createState());

    expect(llmStream).not.toHaveBeenCalled();
    expect(completeEvent(result.events)).toMatchObject({ strategy: 'warm_prefix' });
    expect(completeEvent(result.events).fallbackFrom).toBeUndefined();
  });
});
