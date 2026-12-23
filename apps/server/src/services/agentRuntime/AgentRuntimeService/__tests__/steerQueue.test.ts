/**
 * @vitest-environment node
 */
import type { AgentState } from '@lobechat/agent-runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { finishOperation } from '../executeStep/completion';
import { prepareStepInput } from '../executeStep/prepare';
import { injectQueuedFollowUp, readQueuedMessagesFlag } from '../operationControl';

const { steerQueueLength, steerQueuePeek, steerQueueSeal, steerQueueUnseal } = vi.hoisted(() => ({
  steerQueueLength: vi.fn(),
  steerQueuePeek: vi.fn(),
  steerQueueSeal: vi.fn(),
  steerQueueUnseal: vi.fn(),
}));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    steerQueue: {
      length: steerQueueLength,
      peek: steerQueuePeek,
      seal: steerQueueSeal,
      unseal: steerQueueUnseal,
    },
  },
}));

const { readFollowUpMode } = vi.hoisted(() => ({ readFollowUpMode: vi.fn() }));
vi.mock('@/server/services/aiAgent/steerQueue/followUpMode', () => ({ readFollowUpMode }));

const stateOf = (overrides: Partial<AgentState> = {}) =>
  ({
    origin: { topicId: 'tpc-1' },
    status: 'done',
    stepCount: 3,
    ...overrides,
  }) as AgentState;

describe('server-side steer queue in the step loop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    steerQueueLength.mockResolvedValue(0);
    steerQueuePeek.mockResolvedValue([]);
    steerQueueSeal.mockResolvedValue(undefined);
    steerQueueUnseal.mockResolvedValue(undefined);
    readFollowUpMode.mockResolvedValue('steer');
  });

  describe('Follow-up behavior: Queue', () => {
    beforeEach(() => readFollowUpMode.mockResolvedValue('queue'));

    it('lets the run finish instead of handing its turn back for queued follow-ups', async () => {
      steerQueueLength.mockResolvedValue(2);
      const deps = {
        coordinator: {
          getQueuedMessagesMode: vi.fn().mockResolvedValue(undefined),
          hasQueuedMessages: vi.fn().mockResolvedValue(true),
        },
        userId: 'user-1',
      } as any;

      await expect(readQueuedMessagesFlag(deps, 'op-1', 1, stateOf())).resolves.toBe(false);
    });

    it('joins a follow-up sent to steer (Cmd/Ctrl+Enter) into the running turn', async () => {
      steerQueueLength.mockResolvedValue(1);
      steerQueuePeek.mockResolvedValue([
        { createdAt: 1, followUpMode: 'steer', id: 'a', userId: 'user-1' },
      ]);
      const deps = {
        delegate: { injectQueuedFollowUp: vi.fn().mockResolvedValue({ messageId: 'm' }) },
        userId: 'user-1',
      } as any;

      await expect(
        injectQueuedFollowUp(deps, 'op-1', 2, stateOf({ status: 'running' })),
      ).resolves.toEqual({ messageId: 'm' });
    });

    it('does not join a person’s follow-ups into the running turn', async () => {
      steerQueueLength.mockResolvedValue(1);
      const deps = {
        delegate: { injectQueuedFollowUp: vi.fn().mockResolvedValue({ messageId: 'm' }) },
        userId: 'user-1',
      } as any;

      await expect(
        injectQueuedFollowUp(deps, 'op-1', 2, stateOf({ status: 'running' })),
      ).resolves.toBeUndefined();
      expect(deps.delegate.injectQueuedFollowUp).not.toHaveBeenCalled();
    });

    it('still joins a parent’s steer into its running sub-agent', async () => {
      steerQueueLength.mockResolvedValue(1);
      const deps = {
        delegate: { injectQueuedFollowUp: vi.fn().mockResolvedValue({ messageId: 'm' }) },
        userId: 'user-1',
      } as any;
      const child = stateOf({
        origin: {
          agentId: 'agt-1',
          lineage: { isSubAgent: true, parentOperationId: 'op-parent' },
          threadId: 'thd-sub',
          topicId: 'tpc-1',
        },
        status: 'running',
      });

      await expect(injectQueuedFollowUp(deps, 'op-child', 2, child)).resolves.toEqual({
        messageId: 'm',
      });
    });
  });

  describe('readQueuedMessagesFlag', () => {
    const depsWithFlag = (flag: boolean, followUpMode?: 'queue' | 'steer') =>
      ({
        coordinator: {
          getQueuedMessagesMode: vi.fn().mockResolvedValue(followUpMode),
          hasQueuedMessages: vi.fn().mockResolvedValue(flag),
        },
        userId: 'user-1',
      }) as any;
    const entry = (id: string, followUpMode?: 'queue' | 'steer') => ({
      createdAt: 1,
      id,
      userId: 'user-1',
      ...(followUpMode && { followUpMode }),
    });

    it('hands the turn back when follow-ups wait in the server queue', async () => {
      steerQueueLength.mockResolvedValue(2);

      await expect(
        readQueuedMessagesFlag(
          depsWithFlag(false),
          'op-1',
          1,
          stateOf({ origin: { threadId: 'thd-1', topicId: 'tpc-1' } }),
        ),
      ).resolves.toBe(true);
      expect(steerQueueLength).toHaveBeenCalledWith(
        { threadId: 'thd-1', topicId: 'tpc-1', userId: 'user-1' },
        'op-1',
      );
    });

    it('keeps honouring the client flag without reading the queue', async () => {
      await expect(readQueuedMessagesFlag(depsWithFlag(true), 'op-1', 1, stateOf())).resolves.toBe(
        true,
      );
      expect(steerQueueLength).not.toHaveBeenCalled();
    });

    it('never hands a child run back for its parent conversation queue', async () => {
      steerQueueLength.mockResolvedValue(1);
      const child = stateOf({
        origin: { lineage: { isSubAgent: true, parentOperationId: 'op-0' }, topicId: 'tpc-1' },
      });

      await expect(readQueuedMessagesFlag(depsWithFlag(false), 'op-1', 1, child)).resolves.toBe(
        false,
      );
      expect(steerQueueLength).not.toHaveBeenCalled();
    });

    describe('with a follow-up sent the other way (Cmd/Ctrl+Enter)', () => {
      it('lets the run finish for a client follow-up sent to queue, in Steer mode', async () => {
        await expect(
          readQueuedMessagesFlag(depsWithFlag(true, 'queue'), 'op-1', 1, stateOf()),
        ).resolves.toBe(false);
      });

      it('hands the turn back for a client follow-up sent to steer, in Queue mode', async () => {
        readFollowUpMode.mockResolvedValue('queue');

        await expect(
          readQueuedMessagesFlag(depsWithFlag(true, 'steer'), 'op-1', 1, stateOf()),
        ).resolves.toBe(true);
        expect(readFollowUpMode).not.toHaveBeenCalled();
      });

      it('lets the run finish when the server queue starts with one sent to queue', async () => {
        steerQueueLength.mockResolvedValue(2);
        steerQueuePeek.mockResolvedValue([entry('a', 'queue'), entry('b')]);

        await expect(
          readQueuedMessagesFlag(depsWithFlag(false), 'op-1', 1, stateOf()),
        ).resolves.toBe(false);
      });

      it('hands the turn back when the server queue starts with one sent to steer, in Queue mode', async () => {
        readFollowUpMode.mockResolvedValue('queue');
        steerQueueLength.mockResolvedValue(1);
        steerQueuePeek.mockResolvedValue([entry('a', 'steer')]);

        await expect(
          readQueuedMessagesFlag(depsWithFlag(false), 'op-1', 1, stateOf()),
        ).resolves.toBe(true);
      });
    });

    it('keeps the run going when the queue cannot be read', async () => {
      steerQueueLength.mockRejectedValue(new Error('redis down'));

      await expect(readQueuedMessagesFlag(depsWithFlag(false), 'op-1', 1, stateOf())).resolves.toBe(
        false,
      );
    });
  });

  describe('injectQueuedFollowUp — a running sub-agent’s steer queue', () => {
    const createDeps = (injected?: { messageId: string }) =>
      ({
        delegate: { injectQueuedFollowUp: vi.fn().mockResolvedValue(injected) },
        userId: 'user-1',
      }) as any;
    const child = stateOf({
      origin: {
        agentId: 'agt-1',
        lineage: { isSubAgent: true, parentOperationId: 'op-parent' },
        threadId: 'thd-sub',
        topicId: 'tpc-1',
      },
      status: 'running',
    });

    it('takes the parent’s queued instruction from the sub-agent’s thread queue', async () => {
      steerQueueLength.mockResolvedValue(1);
      const deps = createDeps({ messageId: 'msg-steer' });

      await expect(injectQueuedFollowUp(deps, 'op-child', 2, child)).resolves.toEqual({
        messageId: 'msg-steer',
      });
      const scope = { threadId: 'thd-sub', topicId: 'tpc-1', userId: 'user-1' };
      expect(steerQueueLength).toHaveBeenCalledWith(scope, 'op-child');
      expect(deps.delegate.injectQueuedFollowUp).toHaveBeenCalledWith({
        operationId: 'op-child',
        scope,
        state: child,
      });
    });

    it('skips the join when nothing waits for the sub-agent', async () => {
      const deps = createDeps({ messageId: 'msg-steer' });

      await expect(injectQueuedFollowUp(deps, 'op-child', 2, child)).resolves.toBeUndefined();
      expect(deps.delegate.injectQueuedFollowUp).not.toHaveBeenCalled();
    });

    it('seals the sub-agent before its last read, so a later steer is taken back', async () => {
      const deps = createDeps({ messageId: 'msg-steer' });

      await expect(
        injectQueuedFollowUp(deps, 'op-child', 2, child, { lastRead: true }),
      ).resolves.toBeUndefined();
      expect(steerQueueSeal).toHaveBeenCalledWith('op-child');
      expect(steerQueueSeal.mock.invocationCallOrder[0]).toBeLessThan(
        steerQueueLength.mock.invocationCallOrder[0],
      );
      expect(steerQueueUnseal).not.toHaveBeenCalled();
    });

    it('unseals when the last read took a steer in, since the sub-agent answers again', async () => {
      steerQueueLength.mockResolvedValue(1);
      const deps = createDeps({ messageId: 'msg-steer' });

      await expect(
        injectQueuedFollowUp(deps, 'op-child', 2, child, { lastRead: true }),
      ).resolves.toEqual({ messageId: 'msg-steer' });
      expect(steerQueueUnseal).toHaveBeenCalledWith('op-child');
    });

    it('keeps the joined steer when unsealing fails', async () => {
      steerQueueLength.mockResolvedValue(1);
      steerQueueUnseal.mockRejectedValue(new Error('redis down'));
      const deps = createDeps({ messageId: 'msg-steer' });

      await expect(
        injectQueuedFollowUp(deps, 'op-child', 2, child, { lastRead: true }),
      ).resolves.toEqual({ messageId: 'msg-steer' });
    });

    it('retries a seal that Redis rejects before reading', async () => {
      steerQueueSeal.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(undefined);

      await injectQueuedFollowUp(createDeps(), 'op-child', 2, child, { lastRead: true });

      expect(steerQueueSeal).toHaveBeenCalledTimes(2);
      expect(steerQueueSeal.mock.invocationCallOrder[1]).toBeLessThan(
        steerQueueLength.mock.invocationCallOrder[0],
      );
    });

    it('does not seal on a read the run makes before another LLM call', async () => {
      await injectQueuedFollowUp(createDeps(), 'op-child', 2, child);

      expect(steerQueueSeal).not.toHaveBeenCalled();
    });

    it('has no queue for a child run outside a thread', async () => {
      steerQueueLength.mockResolvedValue(1);
      const deps = createDeps({ messageId: 'msg-steer' });
      const noThread = stateOf({ origin: { lineage: { isSubAgent: true }, topicId: 'tpc-1' } });

      await expect(injectQueuedFollowUp(deps, 'op-child', 2, noThread)).resolves.toBeUndefined();
      expect(steerQueueLength).not.toHaveBeenCalled();
    });
  });

  describe('finishOperation', () => {
    const createDeps = (startQueuedFollowUp = vi.fn().mockResolvedValue(undefined)) => {
      const order: string[] = [];
      const deps = {
        completionLifecycle: {
          dispatchHooks: vi.fn(async () => {
            order.push('hooks');
          }),
          emitSignalEvents: vi.fn().mockResolvedValue([]),
          extractErrorMessage: vi.fn(),
        },
        delegate: {
          startQueuedFollowUp: vi.fn(async (params) => {
            order.push('followUp');
            return startQueuedFollowUp(params);
          }),
        },
        determineCompletionReason: (state: AgentState) =>
          state.status === 'done' ? 'done' : state.status,
        recordInterventionLifecycleCompletion: vi.fn(),
        traceRecorder: { finalize: vi.fn(), flushPartial: vi.fn() },
        tryResumeParentFromAsyncTool: vi.fn(),
        userId: 'user-1',
      } as any;
      return { deps, order };
    };

    const finish = (deps: any, state: AgentState) =>
      finishOperation(deps, {
        invokeAgentSpan: { setAttributes: vi.fn() } as any,
        operationId: 'op-1',
        stepIndex: 3,
        stepResult: { events: [], newState: state } as any,
      });

    it('starts the queued follow-ups once the finished run released the topic', async () => {
      const { deps, order } = createDeps();
      const state = stateOf();

      await finish(deps, state);

      expect(deps.delegate.startQueuedFollowUp).toHaveBeenCalledWith({
        operationId: 'op-1',
        scope: { threadId: null, topicId: 'tpc-1', userId: 'user-1' },
      });
      expect(order).toEqual(['hooks', 'followUp']);
    });

    it.each(['error', 'interrupted', 'waiting_for_human'] as const)(
      'leaves the queue alone when the run ends as %s',
      async (status) => {
        const { deps } = createDeps();

        await finish(deps, stateOf({ status }));

        expect(deps.delegate.startQueuedFollowUp).not.toHaveBeenCalled();
      },
    );

    it('leaves the parent conversation queue to the parent run', async () => {
      const { deps } = createDeps();

      await finish(deps, stateOf({ origin: { lineage: { isSubAgent: true }, topicId: 'tpc-1' } }));
      await finish(deps, stateOf({ origin: {} }));

      expect(deps.delegate.startQueuedFollowUp).not.toHaveBeenCalled();
    });

    it('does not fail the finishing step when the follow-up cannot start', async () => {
      const { deps } = createDeps(vi.fn().mockRejectedValue(new Error('boom')));

      await expect(finish(deps, stateOf())).resolves.toBeUndefined();
    });
  });

  describe('prepareStepInput — joining follow-ups before the next LLM call', () => {
    const toolMessages = [
      { content: '', id: 'msg-assistant', role: 'assistant', tools: [{ id: 'call-1' }] },
      { content: '391', id: 'msg-tool', parentId: 'msg-assistant', role: 'tool' },
    ];
    const refreshed = [...toolMessages, { content: 'follow-up', id: 'msg-steer', role: 'user' }];

    const createDeps = (injected?: { messageId: string }) =>
      ({
        computeDeviceContext: vi.fn().mockResolvedValue(undefined),
        humanIntervention: { process: vi.fn() },
        injectQueuedFollowUp: vi.fn().mockResolvedValue(injected),
        readQueuedMessagesFlag: vi.fn().mockResolvedValue(false),
        refreshMessagesFromDB: vi.fn().mockResolvedValue(refreshed),
        resolveAsyncToolResumeParentMessageId: vi.fn(),
      }) as any;

    const prepare = (deps: any, phase: string, messages: any[] = toolMessages) =>
      prepareStepInput(deps, {
        agentState: stateOf({ messages, status: 'running' } as any),
        params: {
          context: { payload: { parentMessageId: 'msg-tool' }, phase },
          operationId: 'op-1',
          stepIndex: 2,
        } as any,
        stepEntryMessages: undefined as any,
      });

    it.each(['tool_result', 'tools_batch_result', 'sub_agent_result', 'sub_agents_batch_result'])(
      're-enters the LLM on the joined steer message after %s',
      async (phase) => {
        const deps = createDeps({ messageId: 'msg-steer' });

        const { currentContext, currentState } = await prepare(deps, phase);

        expect(deps.injectQueuedFollowUp).toHaveBeenCalledWith('op-1', 2, expect.anything(), {
          lastRead: false,
        });
        expect(currentContext).toMatchObject({
          payload: { parentMessageId: 'msg-steer' },
          phase: 'user_input',
        });
        expect(currentState.messages).toEqual(refreshed);
      },
    );

    it('resets per-reply tool call budget counters when a steer follow-up joins', async () => {
      const deps = createDeps({ messageId: 'msg-steer' });

      const { currentState } = await prepareStepInput(deps, {
        agentState: stateOf({
          messages: toolMessages,
          status: 'running',
          toolCallRepeatGuard: {
            apiCalls: { '["lobe-web-browsing","search"]': 7 },
            counts: {},
            overBudgetRounds: 1,
          },
        } as any),
        params: {
          context: { payload: { parentMessageId: 'msg-tool' }, phase: 'tool_result' },
          operationId: 'op-1',
          stepIndex: 2,
        } as any,
        stepEntryMessages: undefined as any,
      });

      expect(currentState.toolCallRepeatGuard).toBeUndefined();
    });

    it('keeps the decision point when nothing joined', async () => {
      const deps = createDeps(undefined);

      const { currentContext } = await prepare(deps, 'tool_result');

      expect(currentContext).toMatchObject({ phase: 'tool_result' });
      expect(deps.refreshMessagesFromDB).not.toHaveBeenCalled();
    });

    it('never splits an assistant’s tool calls from their results', async () => {
      const deps = createDeps({ messageId: 'msg-steer' });

      await prepare(deps, 'llm_result');
      await prepare(deps, 'user_input');

      expect(deps.injectQueuedFollowUp).not.toHaveBeenCalled();
    });

    describe('a running sub-agent steered by its parent', () => {
      const subAgentOrigin = {
        agentId: 'agt-1',
        lineage: { isSubAgent: true, parentOperationId: 'op-parent' },
        threadId: 'thd-sub',
        topicId: 'tpc-1',
      };
      const prepareChild = (deps: any, phase: string, payload: Record<string, unknown>) =>
        prepareStepInput(deps, {
          agentState: stateOf({
            messages: toolMessages,
            origin: subAgentOrigin,
            status: 'running',
          } as any),
          params: {
            context: { payload: { parentMessageId: 'msg-tool', ...payload }, phase },
            operationId: 'op-child',
            stepIndex: 4,
          } as any,
          stepEntryMessages: undefined as any,
        });

      it('injects the steer instruction into the sub-agent context on its next step', async () => {
        const deps = createDeps({ messageId: 'msg-steer' });

        const { currentContext, currentState } = await prepareChild(deps, 'tool_result', {});

        expect(deps.injectQueuedFollowUp).toHaveBeenCalledWith('op-child', 4, expect.anything(), {
          lastRead: false,
        });
        // The next LLM call runs on the steer message, read back from the thread.
        expect(currentContext).toMatchObject({
          payload: { parentMessageId: 'msg-steer' },
          phase: 'user_input',
        });
        expect(currentState.messages).toEqual(refreshed);
      });

      const prepareGraphChild = (
        deps: any,
        currentNode: string,
        terminalNode?: string,
        phase: 'node_in' | 'node_out' = 'node_in',
      ) =>
        prepareStepInput(deps, {
          agentState: stateOf({
            messages: toolMessages,
            metadata: {
              __graphRuntimeState: {
                graphContext: { edgeTraversalCounts: {}, store: {} },
                graphState: { active: true, attempts: 1, currentNode, phase },
                instructionCount: 2,
                terminalNode,
              },
            },
            origin: subAgentOrigin,
            status: 'running',
          } as any),
          params: {
            context: {
              payload: { hasToolsCalling: false, result: { content: 'node', tool_calls: [] } },
              phase: 'llm_result',
            },
            operationId: 'op-child',
            stepIndex: 4,
          } as any,
          stepEntryMessages: undefined as any,
        });

      it.each([
        ['an intermediate node', 'draft', 'review'],
        ['a state without its terminal node', 'review', undefined],
      ])('takes the steer at a graph’s result at %s without sealing', async (_case, node, end) => {
        const deps = createDeps({ messageId: 'msg-steer' });

        const { currentContext } = await prepareGraphChild(deps, node, end);

        // Read before the graph moves on, so later nodes work with the
        // correction; not the run's last read, so the queue stays open.
        expect(deps.injectQueuedFollowUp).toHaveBeenCalledWith('op-child', 4, expect.anything(), {
          lastRead: false,
        });
        expect(currentContext).toMatchObject({
          payload: { parentMessageId: 'msg-steer' },
          phase: 'user_input',
        });
      });

      it.each([
        ['an intermediate node', 'draft'],
        ['the terminal node', 'review'],
      ])('leaves a graph’s output extraction at %s alone', async (_case, node) => {
        const deps = createDeps({ messageId: 'msg-steer' });

        const { currentContext } = await prepareGraphChild(deps, node, 'review', 'node_out');

        // The graph takes the extraction reply only as an llm_result; the
        // node's own answer before it was the read.
        expect(deps.injectQueuedFollowUp).not.toHaveBeenCalled();
        expect(currentContext).toMatchObject({ phase: 'llm_result' });
      });

      it('makes its last read at the graph’s terminal node', async () => {
        const deps = createDeps(undefined);

        await prepareGraphChild(deps, 'review', 'review');

        expect(deps.injectQueuedFollowUp).toHaveBeenCalledWith('op-child', 4, expect.anything(), {
          lastRead: true,
        });
      });

      it('takes the steer at its final answer instead of finishing without it', async () => {
        const deps = createDeps({ messageId: 'msg-steer' });

        const { currentContext } = await prepareChild(deps, 'llm_result', {
          hasToolsCalling: false,
          result: { content: 'done', tool_calls: [] },
        });

        // Its last read before it ends: sealed, so a steer that misses it is taken back.
        expect(deps.injectQueuedFollowUp).toHaveBeenCalledWith('op-child', 4, expect.anything(), {
          lastRead: true,
        });
        expect(currentContext).toMatchObject({ phase: 'user_input' });
      });

      it('runs the tools the model asked for before taking the steer', async () => {
        const deps = createDeps({ messageId: 'msg-steer' });

        await prepareChild(deps, 'llm_result', { hasToolsCalling: true, toolsCalling: [{}] });
        await prepareChild(deps, 'llm_result', { result: { tool_calls: [{ id: 'call-2' }] } });

        expect(deps.injectQueuedFollowUp).not.toHaveBeenCalled();
      });
    });

    it('lets the agent park for a tool still waiting for approval first', async () => {
      const deps = createDeps({ messageId: 'msg-steer' });
      const pending = [
        toolMessages[0],
        { ...toolMessages[1], pluginIntervention: { status: 'pending' } },
      ];

      await prepare(deps, 'tool_result', pending);

      expect(deps.injectQueuedFollowUp).not.toHaveBeenCalled();
    });
  });
});
