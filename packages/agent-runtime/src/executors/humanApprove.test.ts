import { AgentRuntimeErrorType } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentRuntimeHost } from '../transport';
import type { AgentInstruction, AgentState } from '../types';
import { requestHumanApprove } from './humanApprove';

const createState = (overrides?: Partial<AgentState>): AgentState => ({
  cost: {
    calculatedAt: '2026-07-26T00:00:00.000Z',
    currency: 'USD',
    llm: { byModel: [], currency: 'USD', total: 0 },
    tools: { byTool: [], currency: 'USD', total: 0 },
    total: 0,
  },
  createdAt: '2026-07-26T00:00:00.000Z',
  lastModified: '2026-07-26T00:00:00.000Z',
  maxSteps: 100,
  messages: [],
  metadata: {
    agentId: 'agent-1',
    threadId: undefined,
    topicId: 'topic-1',
  },
  operationId: 'op-1',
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
  ...overrides,
});

const pendingTool = {
  apiName: 'askUserQuestion',
  arguments: '{}',
  id: 'call_ask_1',
  identifier: 'lobe-agent',
  type: 'builtin' as const,
};

describe('requestHumanApprove', () => {
  let createToolMessage: ReturnType<typeof vi.fn>;
  let deleteMessage: ReturnType<typeof vi.fn>;
  let findToolMessageIdByToolCallId: ReturnType<typeof vi.fn>;
  let query: ReturnType<typeof vi.fn>;
  let updateToolIntervention: ReturnType<typeof vi.fn>;
  let host: AgentRuntimeHost;

  beforeEach(() => {
    createToolMessage = vi.fn().mockResolvedValue({ id: 'tool-msg-1' });
    deleteMessage = vi.fn().mockResolvedValue(undefined);
    findToolMessageIdByToolCallId = vi.fn().mockResolvedValue(undefined);
    query = vi.fn().mockResolvedValue([]);
    updateToolIntervention = vi.fn().mockResolvedValue(undefined);

    host = {
      lifecycle: { dispatch: vi.fn().mockResolvedValue(undefined) },
      operation: {
        agentId: 'agent-1',
        operationId: 'op-1',
        stepIndex: 1,
        topicId: 'topic-1',
      },
      transports: {
        messages: {
          createToolMessage,
          deleteMessage,
          findToolMessageIdByToolCallId,
          query,
          updateToolIntervention,
        },
        stream: { publishChunk: vi.fn(), publishEvent: vi.fn() },
      },
    } as unknown as AgentRuntimeHost;
  });

  /**
   * The shape `state.messages` has after an op crosses a step boundary:
   * `AgentStateManager` strips `messages` before persisting, and the reload runs
   * them through `parse()`, which folds the assistant that carries tool calls
   * into an `assistantGroup` (same id, different role). The previous turn stays
   * a plain `assistant`.
   */
  const rehydratedMessages = [
    { content: 'previous answer', id: 'assistant-previous', role: 'assistant' },
    {
      children: [],
      content: '',
      groupId: 'group-1',
      id: 'assistant-current',
      role: 'assistantGroup',
    },
  ] as unknown as AgentState['messages'];

  /**
   * Regression: scanning `state.messages` for the last `role: 'assistant'` skips
   * the rehydrated `assistantGroup` that actually owns these tool calls and
   * lands on the previous turn, so the pending tool row was persisted under the
   * wrong assistant and the UI flagged it as an orphaned tool call.
   */
  it('parents pending tool messages on the instruction parentMessageId, not the last plain assistant in state', async () => {
    const instruction: Extract<AgentInstruction, { type: 'request_human_approve' }> = {
      parentMessageId: 'assistant-current',
      pendingToolsCalling: [pendingTool],
      type: 'request_human_approve',
    };

    await requestHumanApprove(host)(instruction, createState({ messages: rehydratedMessages }));

    expect(createToolMessage).toHaveBeenCalledTimes(1);
    expect(createToolMessage.mock.calls[0][0]).toMatchObject({
      // The assistantGroup, NOT `assistant-previous`.
      parentId: 'assistant-current',
      tool_call_id: 'call_ask_1',
    });
  });

  it('reads groupId off the rehydrated assistantGroup when the operation carries none', async () => {
    const instruction: Extract<AgentInstruction, { type: 'request_human_approve' }> = {
      parentMessageId: 'assistant-current',
      pendingToolsCalling: [pendingTool],
      type: 'request_human_approve',
    };

    await requestHumanApprove(host)(instruction, createState({ messages: rehydratedMessages }));

    expect(createToolMessage.mock.calls[0][0]).toMatchObject({ groupId: 'group-1' });
  });

  it('falls back to the last assistant in state when no parentMessageId is carried', async () => {
    const instruction: Extract<AgentInstruction, { type: 'request_human_approve' }> = {
      pendingToolsCalling: [pendingTool],
      type: 'request_human_approve',
    };

    const state = createState({
      messages: [
        { content: 'previous answer', id: 'assistant-previous', role: 'assistant' },
      ] as AgentState['messages'],
    });

    await requestHumanApprove(host)(instruction, state);

    expect(createToolMessage.mock.calls[0][0]).toMatchObject({ parentId: 'assistant-previous' });
  });

  it('does not create tool messages on the resume path and resolves them by indexed lookup', async () => {
    const instruction: Extract<AgentInstruction, { type: 'request_human_approve' }> = {
      parentMessageId: 'assistant-current',
      pendingToolsCalling: [pendingTool],
      skipCreateToolMessage: true,
      type: 'request_human_approve',
    };

    findToolMessageIdByToolCallId.mockResolvedValue('tool-msg-existing');

    await requestHumanApprove(host)(instruction, createState());

    expect(createToolMessage).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(findToolMessageIdByToolCallId).toHaveBeenCalledWith('call_ask_1', 'assistant-current');
    expect(
      (host.transports.stream.publishChunk as ReturnType<typeof vi.fn>).mock.calls[0][0],
    ).toMatchObject({ toolMessageIds: { call_ask_1: 'tool-msg-existing' } });
    expect(updateToolIntervention).toHaveBeenCalledWith('tool-msg-existing', {
      batchId: 'op-1:1:assistant-current',
      itemIndex: 0,
      operationId: 'op-1',
      status: 'pending',
      stepIndex: 1,
    });
  });

  it('carries the exact previous sealed batch when pending siblings are rebound', async () => {
    const secondPendingTool = {
      ...pendingTool,
      id: 'call_ask_2',
      intervention: {
        batchId: 'old-op:0:assistant-current',
        operationId: 'old-op',
        status: 'pending' as const,
      },
    };
    const firstPendingTool = {
      ...pendingTool,
      intervention: {
        batchId: 'old-op:0:assistant-current',
        operationId: 'old-op',
        status: 'pending' as const,
      },
    };
    findToolMessageIdByToolCallId.mockImplementation(async (toolCallId: string) =>
      toolCallId === 'call_ask_1' ? 'tool-msg-existing-1' : 'tool-msg-existing-2',
    );

    const result = await requestHumanApprove(host)(
      {
        parentMessageId: 'assistant-current',
        pendingToolsCalling: [firstPendingTool, secondPendingTool],
        skipCreateToolMessage: true,
        type: 'request_human_approve',
      },
      createState(),
    );

    expect(result.newState.pendingApprovalBatch).toEqual({
      assistantMessageId: 'assistant-current',
      id: 'op-1:1:assistant-current',
      sealed: true,
      stepIndex: 1,
      supersedes: {
        batchId: 'old-op:0:assistant-current',
        operationId: 'old-op',
        toolCallIds: ['call_ask_1', 'call_ask_2'],
      },
    });
  });

  it('fails closed instead of superseding a partial or mixed durable batch', async () => {
    await expect(
      requestHumanApprove(host)(
        {
          parentMessageId: 'assistant-current',
          pendingToolsCalling: [
            {
              ...pendingTool,
              intervention: { batchId: 'old-batch', operationId: 'old-op', status: 'pending' },
            },
            { ...pendingTool, id: 'call_ask_2' },
          ],
          skipCreateToolMessage: true,
          type: 'request_human_approve',
        },
        createState(),
      ),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.AgentRuntimeError,
      message: expect.stringMatching(/partial or mixed durable intervention batch/),
    });
    expect(updateToolIntervention).not.toHaveBeenCalled();
  });

  it('fails closed with a structured AgentRuntimeError when a resumed batch cannot locate every durable tool row', async () => {
    const instruction: Extract<AgentInstruction, { type: 'request_human_approve' }> = {
      parentMessageId: 'assistant-current',
      pendingToolsCalling: [pendingTool],
      skipCreateToolMessage: true,
      type: 'request_human_approve',
    };

    await expect(requestHumanApprove(host)(instruction, createState())).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.AgentRuntimeError,
      message: expect.stringMatching(/Missing durable tool message/),
    });
    expect(updateToolIntervention).not.toHaveBeenCalled();
  });

  it('propagates transport lookup failures instead of swallowing them into a missing-row error', async () => {
    findToolMessageIdByToolCallId.mockRejectedValue(new Error('database connection lost'));

    await expect(
      requestHumanApprove(host)(
        {
          parentMessageId: 'assistant-current',
          pendingToolsCalling: [pendingTool],
          skipCreateToolMessage: true,
          type: 'request_human_approve',
        },
        createState(),
      ),
    ).rejects.toThrow('database connection lost');
    expect(updateToolIntervention).not.toHaveBeenCalled();
  });

  it('resolves durable tool rows in group runs even when query() would prune the source turn after placeholder deletion', async () => {
    host.operation.groupId = 'group-1';
    query.mockResolvedValue([]);
    findToolMessageIdByToolCallId.mockResolvedValue('tool-msg-group-1');

    const result = await requestHumanApprove(host)(
      {
        parentMessageId: 'assistant-source-turn',
        pendingToolsCalling: [pendingTool],
        skipCreateToolMessage: true,
        type: 'request_human_approve',
      },
      createState({ pendingAssistantMessageId: 'assistant-placeholder-in-group' }),
    );

    expect(deleteMessage).toHaveBeenCalledWith('assistant-placeholder-in-group');
    expect(query).not.toHaveBeenCalled();
    expect(findToolMessageIdByToolCallId).toHaveBeenCalledWith(
      'call_ask_1',
      'assistant-source-turn',
    );
    expect(result.newState.pendingToolMessageIds).toEqual({
      call_ask_1: 'tool-msg-group-1',
    });
    expect(result.newState.status).toBe('waiting_for_human');
  });

  describe('unconsumed assistant placeholder', () => {
    // A resume op (approve / answer) seeds an assistant placeholder so the UI
    // shows a spinner, and the first `call_llm` claims it. Parking here means no
    // `call_llm` ran — the approved tool executed and the batch still has
    // unresolved siblings — so the placeholder would linger as an empty "…"
    // assistant hanging off the tool that was just settled.
    const instruction = {
      parentMessageId: 'assistant-msg-1',
      pendingToolsCalling: [pendingTool],
      skipCreateToolMessage: true,
      type: 'request_human_approve',
    } as unknown as AgentInstruction;

    beforeEach(() => {
      findToolMessageIdByToolCallId.mockResolvedValue('tool-msg-existing');
    });

    it('retires the seeded placeholder when the run parks without calling the LLM', async () => {
      const result = await requestHumanApprove(host)(
        instruction,
        createState({ pendingAssistantMessageId: 'assistant-placeholder-1' }),
        undefined as any,
      );

      expect(deleteMessage).toHaveBeenCalledWith('assistant-placeholder-1');
      expect(result.newState.pendingAssistantMessageId).toBeUndefined();
      expect(result.newState.status).toBe('waiting_for_human');
    });

    it('parks normally when no placeholder was seeded', async () => {
      const result = await requestHumanApprove(host)(instruction, createState(), undefined as any);

      expect(deleteMessage).not.toHaveBeenCalled();
      expect(result.newState.status).toBe('waiting_for_human');
    });

    it('still parks when retiring the placeholder fails', async () => {
      deleteMessage.mockRejectedValue(new Error('db down'));

      const result = await requestHumanApprove(host)(
        instruction,
        createState({ pendingAssistantMessageId: 'assistant-placeholder-1' }),
        undefined as any,
      );

      expect(result.newState.status).toBe('waiting_for_human');
      expect(result.newState.pendingToolsCalling).toEqual([pendingTool]);
    });
  });
});
