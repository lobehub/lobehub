import type {
  AgentInstructionCallLlm,
  AgentRuntimeHost,
  AgentState,
} from '@lobechat/agent-runtime';
import { callLlm } from '@lobechat/agent-runtime';
import { parse } from '@lobechat/conversation-flow';
import type { CreateMessageParams } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messageService } from '@/services/message';
import type { ChatStore } from '@/store/chat/store';

import { ClientMessageTransport } from './ClientMessageTransport';

const createStore = () =>
  ({
    dbMessagesMap: { 'message-key': [] },
    internal_confirmClientMessages: vi.fn(),
    internal_dispatchMessage: vi.fn(),
    operations: {
      'operation-1': {
        context: { agentId: 'agent-1', topicId: 'topic-1' },
      },
    },
    optimisticCreateMessage: vi.fn(),
    optimisticUpdatePluginState: vi.fn(),
    optimisticUpdateToolMessage: vi.fn(),
    replaceMessages: vi.fn(),
  }) as unknown as ChatStore;

describe('ClientMessageTransport', () => {
  beforeEach(() => {
    vi.spyOn(messageService, 'batchMutate').mockImplementation(async (operations) => ({
      results: operations.map((operation, index) => ({
        id: operation.type === 'createMessage' ? operation.message.id : operation.id,
        index,
        success: true,
        type: operation.type,
      })),
      success: true,
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('awaits a durable assistant identity and reuses it after a recovered step', async () => {
    const store = createStore();
    vi.spyOn(messageService, 'createMessage').mockResolvedValue({
      id: 'durable',
      messages: [{ id: 'durable', role: 'assistant', content: '' } as never],
    });
    const first = new ClientMessageTransport(() => store, 'message-key', 'operation-1');
    const second = new ClientMessageTransport(() => store, 'message-key', 'operation-1');
    const params = { role: 'assistant', content: '' } as const;
    expect((await first.createAssistantMessage(params, { idempotencyKey: 'step:1' })).id).toBe(
      'durable',
    );
    expect((await second.createAssistantMessage(params, { idempotencyKey: 'step:1' })).id).toBe(
      'durable',
    );
    expect(messageService.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 'step:1' }),
    );
    expect(messageService.batchMutate).not.toHaveBeenCalled();
  });

  it('persists the client origin without dropping shared intervention IDs', async () => {
    const store = createStore();
    const transport = new ClientMessageTransport(() => store, 'message-key', 'operation-1');
    await transport.createToolMessage({
      agentId: 'agent-1',
      content: '',
      role: 'tool',
      pluginIntervention: {
        batchId: 'operation-1:1:assistant',
        operationId: 'operation-1',
        status: 'pending',
      },
    });
    expect(messageService.batchMutate).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'createMessage',
          message: expect.objectContaining({
            pluginIntervention: {
              batchId: 'operation-1:1:assistant',
              operationId: 'operation-1',
              runtimeType: 'client',
              status: 'pending',
            },
          }),
        }),
      ]),
    );
  });

  it('keeps raw Work intents available to replay but outside runtime conversation messages', async () => {
    const store = createStore();
    const intent = {
      type: 'skill' as const,
      provider: 'example',
      toolName: 'create',
      data: { body: 'raw payload' },
    };
    const row = {
      id: 'tool-1',
      role: 'tool',
      content: 'truncated',
      metadata: { operationId: 'op', toolWorkRegistration: intent },
    };
    store.dbMessagesMap['message-key'] = [row as any];
    const transport = new ClientMessageTransport(() => store, 'message-key', 'operation-1');
    expect((await transport.getToolMessage('tool-1'))?.metadata?.toolWorkRegistration).toEqual(
      intent,
    );
    expect((await transport.query())[0].metadata).toEqual({ operationId: 'op' });
    expect(row.metadata.toolWorkRegistration).toEqual(intent);
  });

  describe('query', () => {
    const projectedRow = {
      content: '',
      id: 'tool-1',
      payloadOmitted: 'detail',
      role: 'tool',
    } as any;

    const storeWith = (messages: any[]) => {
      const store = createStore();
      (store as any).dbMessagesMap['message-key'] = messages;
      return store;
    };

    it('refuses to treat an unavailable projected result as a pending tool', async () => {
      vi.spyOn(messageService, 'getToolResultPayloads').mockResolvedValue({});
      const transport = new ClientMessageTransport(
        () => storeWith([projectedRow]),
        'message-key',
        'operation-1',
      );
      await expect(transport.getToolMessage('tool-1')).rejects.toThrow(
        'Cannot restore tool result',
      );
    });

    it('refills a projected tool payload before the list becomes a context', async () => {
      const fetchPayloads = vi
        .spyOn(messageService, 'getToolResultPayloads')
        .mockResolvedValue({ 'tool-1': { content: 'REAL TOOL OUTPUT', pluginState: { a: 1 } } });
      const transport = new ClientMessageTransport(
        () => storeWith([projectedRow]),
        'message-key',
        'operation-1',
      );

      const [row] = await transport.query();

      expect(fetchPayloads).toHaveBeenCalledWith(['tool-1']);
      expect(row.content).toBe('REAL TOOL OUTPUT');
      expect(row.pluginState).toEqual({ a: 1 });
    });

    it('fetches each stored payload once across the steps of a run', async () => {
      const fetchPayloads = vi
        .spyOn(messageService, 'getToolResultPayloads')
        .mockResolvedValue({ 'tool-1': { content: 'REAL TOOL OUTPUT' } });
      const store = storeWith([projectedRow]);
      const transport = new ClientMessageTransport(() => store, 'message-key', 'operation-1');

      await transport.query();
      (store as any).dbMessagesMap['message-key'] = [
        projectedRow,
        { content: 'hi', id: 'user-1', role: 'user' },
      ];
      const second = await transport.query();

      expect(fetchPayloads).toHaveBeenCalledTimes(1);
      expect(second[0].content).toBe('REAL TOOL OUTPUT');
    });

    it('leaves an unprojected list alone without asking the server', async () => {
      const fetchPayloads = vi.spyOn(messageService, 'getToolResultPayloads');
      const rows = [{ content: 'FULL', id: 'tool-1', role: 'tool' }] as any[];
      const transport = new ClientMessageTransport(
        () => storeWith(rows),
        'message-key',
        'operation-1',
      );

      expect(await transport.query()).toEqual(rows);
      expect(fetchPayloads).not.toHaveBeenCalled();
    });

    it('keeps the projected row when the refill fails, rather than failing the step', async () => {
      vi.spyOn(messageService, 'getToolResultPayloads').mockRejectedValue(new Error('offline'));
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const transport = new ClientMessageTransport(
        () => storeWith([projectedRow]),
        'message-key',
        'operation-1',
      );

      const [row] = await transport.query();

      expect(row.content).toBe('');
      error.mockRestore();
    });
  });

  describe('findById after a context compression (#24167)', () => {
    // What `finalizeCompression` hands back: the summary row with its members
    // already parsed for display, so `assistant-2` exists only as a child block.
    const issueProjection = () => [
      {
        compressedMessages: [
          {
            children: [
              { content: 'First step', id: 'assistant-1' },
              { content: 'Second step', id: 'assistant-2' },
            ],
            content: '',
            id: 'assistant-1',
            role: 'assistantGroup',
          },
        ],
        content: 'summary',
        id: 'summary-1',
        lastMessageId: 'assistant-2',
        role: 'compressedGroup',
      },
      { content: 'continue', id: 'user-2', role: 'user' },
    ];

    // The same shape built by the parser the server uses for `compressedMessages`.
    const parsedProjection = () => {
      const createdAt = Date.now();
      const rows = [
        { content: 'go', createdAt, id: 'user-1', role: 'user' },
        {
          content: 'First step',
          createdAt: createdAt + 1,
          id: 'assistant-1',
          parentId: 'user-1',
          role: 'assistant',
          tools: [
            {
              apiName: 'search',
              arguments: '{}',
              id: 'call-1',
              identifier: 'web',
              type: 'default',
            },
          ],
        },
        {
          content: 'found it',
          createdAt: createdAt + 2,
          id: 'tool-1',
          parentId: 'assistant-1',
          plugin: { apiName: 'search', arguments: '{}', identifier: 'web', type: 'default' },
          role: 'tool',
          tool_call_id: 'call-1',
        },
        {
          content: 'Second step',
          createdAt: createdAt + 3,
          id: 'assistant-2',
          parentId: 'tool-1',
          role: 'assistant',
        },
      ];
      return [
        {
          compressedMessages: parse(rows as any).flatList,
          content: 'summary',
          id: 'summary-1',
          lastMessageId: 'assistant-2',
          role: 'compressedGroup',
        },
      ];
    };

    const transportOver = (messages: any[]) => {
      const store = createStore();
      (store as any).dbMessagesMap['message-key'] = messages;
      return new ClientMessageTransport(() => store, 'message-key', 'operation-1');
    };

    it('resolves a step that only exists as an assistant group child', async () => {
      const transport = transportOver(issueProjection());

      expect(await transport.findById('assistant-1')).toMatchObject({ id: 'assistant-1' });
      expect(await transport.findById('assistant-2')).toEqual({
        content: 'Second step',
        id: 'assistant-2',
        role: 'assistant',
      });
      expect(await transport.findById('user-2')).toMatchObject({ role: 'user' });
    });

    it('resolves children and folded tool results of a parsed compressed turn', async () => {
      const transport = transportOver(parsedProjection());
      const group = (parsedProjection()[0] as any).compressedMessages.find(
        (message: any) => message.role === 'assistantGroup',
      );

      expect(group.children.map((block: any) => block.id)).toEqual(['assistant-1', 'assistant-2']);
      expect(await transport.findById('assistant-2')).toMatchObject({
        id: 'assistant-2',
        role: 'assistant',
      });
      expect(await transport.findById('tool-1')).toEqual({
        content: 'found it',
        id: 'tool-1',
        parentId: 'assistant-1',
        role: 'tool',
      });
    });

    it('still finds nothing for an id that is in no row, group or child', async () => {
      expect(await transportOver(issueProjection()).findById('deleted-1')).toBeUndefined();
      expect(await transportOver(parsedProjection()).findById('deleted-1')).toBeUndefined();
    });

    describe('next call_llm', () => {
      const instructionWithParent = (parentMessageId: string): AgentInstructionCallLlm => ({
        payload: {
          assistantMessageId: 'assistant-3',
          messages: [],
          model: 'gpt-4',
          parentMessageId,
          provider: 'openai',
          tools: [],
        } as AgentInstructionCallLlm['payload'],
        type: 'call_llm',
      });

      const runNextCall = async (parentMessageId: string) => {
        const stream = { publishChunk: vi.fn(), publishError: vi.fn(), publishEvent: vi.fn() };
        const runAttempt = vi.fn().mockResolvedValue({
          ok: true,
          output: {
            answerSalvagedFromReasoning: false,
            content: 'Third step',
            contentParts: [],
            grounding: null,
            hasContentImages: false,
            hasReasoningImages: false,
            imageList: [],
            reasoningParts: [],
            thinkingContent: '',
            toolCalls: [],
            toolsCalling: [],
          },
        });
        const host: AgentRuntimeHost = {
          operation: { operationId: 'operation-1', stepIndex: 3 },
          transports: {
            context: {
              build: vi.fn().mockResolvedValue({
                messages: [{ content: 'continue', role: 'user' }],
                replayAssistantReasoning: false,
                resolvedTools: {
                  enabledToolIds: [],
                  manifestMap: {},
                  promptManifestMap: {},
                  sourceMap: {},
                  tools: [],
                },
              }),
            },
            llm: {
              retryPolicy: {
                classifyError: vi.fn().mockReturnValue({ kind: 'stop', message: 'failed' }),
                maxAttempts: vi.fn().mockReturnValue(1),
                onError: vi.fn(),
                resolveRetryBudget: vi.fn().mockReturnValue(0),
                waitForRetry: vi.fn(),
              },
              runAttempt,
              stream: vi.fn(),
            },
            messages: transportOver(issueProjection()),
            stream,
          },
        };
        const state = {
          messages: [],
          modelRuntimeConfig: { model: 'gpt-4', provider: 'openai' },
          origin: { agentId: 'agent-1', topicId: 'topic-1' },
          operationId: 'operation-1',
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
        } as unknown as AgentState;

        const result = callLlm(host)(instructionWithParent(parentMessageId), state);
        return { result, runAttempt, stream };
      };

      const preflightEvent = (stream: { publishEvent: ReturnType<typeof vi.fn> }) =>
        stream.publishEvent.mock.calls.find(
          ([event]) => event.data?.phase === 'parent_message_preflight',
        );

      it('sends the request when the parent is an assistant group child', async () => {
        const { result, runAttempt, stream } = await runNextCall('assistant-2');

        await expect(result).resolves.toBeDefined();
        expect(preflightEvent(stream)).toBeUndefined();
        expect(runAttempt).toHaveBeenCalledTimes(1);
      });

      it('still refuses a parent that exists nowhere', async () => {
        const { result, runAttempt, stream } = await runNextCall('deleted-1');

        await expect(result).rejects.toMatchObject({
          errorType: 'ConversationParentMissing',
          parentId: 'deleted-1',
        });
        expect(preflightEvent(stream)?.[0].data).toEqual({
          error:
            'Conversation parent message deleted-1 no longer exists. It was likely deleted while the operation was running.',
          errorType: 'ConversationParentMissing',
          phase: 'parent_message_preflight',
        });
        expect(runAttempt).not.toHaveBeenCalled();
      });
    });
  });

  it('creates an optimistic message with a stable id and persists it quietly', async () => {
    const store = createStore();
    const transport = new ClientMessageTransport(() => store, 'message-key', 'operation-1');
    const params: CreateMessageParams = {
      agentId: 'agent-1',
      content: '',
      role: 'assistant',
      topicId: 'topic-1',
    };

    const message = await transport.createAssistantMessage(params);

    expect(message.id).toEqual(expect.any(String));
    expect(store.internal_dispatchMessage).toHaveBeenCalledWith(
      { id: message.id, type: 'createMessage', value: { ...params, id: message.id } },
      { operationId: 'operation-1' },
      { creationOrigin: 'client' },
    );
    expect(messageService.batchMutate).toHaveBeenCalledWith([
      { message: { ...params, id: message.id }, type: 'createMessage' },
    ]);
    // The quiet write returns no snapshot, so the acknowledgement confirms the row.
    expect(store.internal_confirmClientMessages).toHaveBeenCalledWith([message.id]);
    expect(store.optimisticCreateMessage).not.toHaveBeenCalled();
    expect(store.replaceMessages).not.toHaveBeenCalled();
  });

  it('applies message and tool updates optimistically before quiet persistence', async () => {
    const store = createStore();
    const transport = new ClientMessageTransport(() => store, 'message-key', 'operation-1');

    await transport.update('assistant-1', { content: 'Answer' });
    await transport.updatePluginState('tool-1', { todos: [] });
    await transport.updateToolMessage('tool-1', {
      content: 'Tool result',
      pluginError: { message: 'Handled failure' },
      pluginState: { success: false },
    });

    expect(store.internal_dispatchMessage).toHaveBeenCalledWith(
      { id: 'assistant-1', type: 'updateMessage', value: { content: 'Answer' } },
      { operationId: 'operation-1' },
    );
    expect(messageService.batchMutate).toHaveBeenNthCalledWith(1, [
      { id: 'assistant-1', type: 'updateMessage', value: { content: 'Answer' } },
    ]);
    expect(messageService.batchMutate).toHaveBeenNthCalledWith(
      2,
      [{ id: 'tool-1', type: 'updateToolMessage', value: { pluginState: { todos: [] } } }],
      expect.any(AbortSignal),
    );
    expect(messageService.batchMutate).toHaveBeenNthCalledWith(
      3,
      [
        {
          id: 'tool-1',
          type: 'updateToolMessage',
          value: {
            content: 'Tool result',
            pluginError: { message: 'Handled failure' },
            pluginState: { success: false },
          },
        },
      ],
      expect.any(AbortSignal),
    );
    expect(store.optimisticUpdatePluginState).not.toHaveBeenCalled();
    expect(store.optimisticUpdateToolMessage).not.toHaveBeenCalled();
    expect(store.replaceMessages).not.toHaveBeenCalled();
  });

  it('marks an optimistic create as failed when batch persistence reports a failure', async () => {
    vi.mocked(messageService.batchMutate).mockResolvedValueOnce({
      results: [{ id: 'assistant-1', index: 0, success: false, type: 'createMessage' }],
      success: false,
    });
    const store = createStore();
    const transport = new ClientMessageTransport(() => store, 'message-key', 'operation-1');

    await expect(
      transport.createAssistantMessage({
        agentId: 'agent-1',
        content: '',
        id: 'assistant-1',
        role: 'assistant',
      }),
    ).rejects.toThrow('Failed to create assistant message');
    expect(store.internal_confirmClientMessages).not.toHaveBeenCalled();

    expect(store.internal_dispatchMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: 'assistant-1',
        type: 'updateMessage',
        value: expect.objectContaining({
          error: expect.objectContaining({
            message: 'Failed to create assistant message',
          }),
        }),
      }),
      { operationId: 'operation-1' },
    );
  });
});
