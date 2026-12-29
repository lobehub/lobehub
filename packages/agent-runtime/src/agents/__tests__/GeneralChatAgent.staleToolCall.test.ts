import type { ChatToolPayload } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { AgentRuntime } from '../../core/runtime';
import { finalizeCallLlmTurn } from '../../executors/callLlmFinalizer';
import type { AgentRuntimeHost, LLMAttemptOutput } from '../../transport';
import type { AgentInstruction, AgentRuntimeContext, AgentState } from '../../types';
import {
  buildStaleToolCallContent,
  TOOL_CALL_BUDGET_FEEDBACK_LIMIT,
  TOOL_CALL_STALE_LIMIT,
} from '../../utils/toolCallRepeatGuard';
import { GeneralChatAgent } from '../GeneralChatAgent';

/**
 * Scenario tests for the stale-result guard: a call that keeps coming back with
 * the same result while nothing else changes is answered with a rejected tool
 * row, and a model that keeps asking is stopped. Unlike the consecutive repeat
 * guard it sees a model alternating between two calls.
 */
describe('GeneralChatAgent stale tool calls (llm_result phase)', () => {
  const toolManifestMap = {
    docs: {
      api: [{ name: 'readDocument', parameters: { properties: {}, type: 'object' } }],
      identifier: 'docs',
    },
    browser: {
      api: [
        { name: 'click', parameters: { properties: {}, type: 'object' } },
        { name: 'scroll', parameters: { properties: {}, type: 'object' } },
        { name: 'screenshot', parameters: { properties: {}, type: 'object' } },
      ],
      identifier: 'browser',
    },
    attachments: {
      api: [{ name: 'readAttachment', parameters: { properties: {}, type: 'object' } }],
      identifier: 'attachments',
    },
    shell: {
      api: [
        { name: 'runCommand', parameters: { properties: {}, type: 'object' } },
        { name: 'editFile', parameters: { properties: {}, type: 'object' } },
      ],
      identifier: 'shell',
    },
  };

  const createAgent = () =>
    new GeneralChatAgent({
      agentConfig: { maxSteps: 1000 },
      modelRuntimeConfig: { model: 'gpt-4o-mini', provider: 'openai' },
      operationId: 'operation-1',
    });

  const createState = () =>
    AgentRuntime.createInitialState({
      operationId: 'operation-1',
      status: 'running',
      toolManifestMap,
      userInterventionConfig: { approvalMode: 'auto-run' },
    });

  const createHost = (): AgentRuntimeHost => ({
    operation: { operationId: 'operation-1', stepIndex: 0 },
    transports: {
      messages: {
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
      },
      stream: {
        publishChunk: vi.fn(),
        publishError: vi.fn(),
        publishEvent: vi.fn().mockResolvedValue(undefined),
      },
    },
  });

  let callSeq = 0;
  const call = (identifier: string, apiName: string, args: object): ChatToolPayload => ({
    apiName,
    arguments: JSON.stringify(args),
    id: `call-${callSeq++}`,
    identifier,
    type: 'builtin',
  });

  const runTurn = async (state: AgentState, toolsCalling: ChatToolPayload[], turn: number) => {
    const output = {
      answerSalvagedFromReasoning: false,
      content: '',
      contentParts: [],
      grounding: null,
      hasContentImages: false,
      hasReasoningImages: false,
      imageList: [],
      reasoningParts: [],
      thinkingContent: '',
      toolCalls: toolsCalling.map((tool) => ({
        function: { arguments: tool.arguments, name: tool.apiName },
        id: tool.id,
        type: 'function' as const,
      })),
      toolsCalling,
    } as unknown as LLMAttemptOutput;

    const finalized = await finalizeCallLlmTurn({
      assistantMessageId: `assistant-${turn}`,
      events: [],
      host: createHost(),
      model: 'gpt-4o-mini',
      output,
      provider: 'openai',
      shouldReplayAssistantReasoning: false,
      state,
    });
    const instructions = [
      await createAgent().runner(finalized.nextContext as AgentRuntimeContext, finalized.newState),
    ].flat() as AgentInstruction[];

    return { instructions, state: finalized.newState };
  };

  const dispatchedCalls = (instructions: AgentInstruction[]): ChatToolPayload[] =>
    instructions.flatMap((instruction) => {
      if (instruction.type === 'call_tool') return [instruction.payload.toolCalling];
      if (instruction.type === 'call_tools_batch') return instruction.payload.toolsCalling;
      return [];
    });

  const rejectedInstructions = (instructions: AgentInstruction[]) =>
    instructions.filter((instruction) => instruction.type === 'resolve_blocked_tools');

  /** Stand-in for the tool executor: append each dispatched call's result row. */
  const settle = (
    state: AgentState,
    calls: ChatToolPayload[],
    resultOf: (call: ChatToolPayload) => string,
  ): AgentState => ({
    ...state,
    messages: [
      ...state.messages,
      ...calls.map((tool) => ({
        content: resultOf(tool),
        plugin: { apiName: tool.apiName, arguments: tool.arguments, identifier: tool.identifier },
        role: 'tool',
        tool_call_id: tool.id,
      })),
    ],
  });

  /**
   * Same results in the shape the server runtime rehydrates at every step
   * entry: conversation-flow `parse()` folds an assistant and its tool rows
   * into one `assistantGroup` node, results on `children[].tools[].result`,
   * with no top-level `role: 'tool'` row (see FlatListBuilder).
   */
  const settleGrouped = (
    state: AgentState,
    calls: ChatToolPayload[],
    resultOf: (call: ChatToolPayload) => string,
  ): AgentState => ({
    ...state,
    messages: [
      ...state.messages,
      ...calls.map((tool) => ({
        children: [
          {
            content: '',
            id: `assistant-of-${tool.id}`,
            tools: [
              {
                ...tool,
                result: { content: resultOf(tool), id: `tool-msg-${tool.id}` },
                result_msg_id: `tool-msg-${tool.id}`,
              },
            ],
          },
        ],
        content: '',
        id: `group-of-${tool.id}`,
        role: 'assistantGroup',
      })),
    ],
  });

  const loop = async (
    nextCalls: (turn: number) => ChatToolPayload[],
    resultOf: (call: ChatToolPayload, turn: number) => string,
    maxTurns = 200,
    settleResults = settle,
  ) => {
    let state = createState();
    let dispatched = 0;
    let rejectedTurns = 0;
    let finished = false;
    let turn = 0;
    for (; turn < maxTurns && !finished; turn++) {
      const result = await runTurn(state, nextCalls(turn), turn);
      const calls = dispatchedCalls(result.instructions);
      dispatched += calls.length;
      if (rejectedInstructions(result.instructions).length > 0) rejectedTurns += 1;
      finished = result.instructions.some((instruction) => instruction.type === 'finish');
      state = settleResults(result.state, calls, (tool) => resultOf(tool, turn));
    }
    return { dispatched, finished, rejectedTurns, state, turns: turn };
  };

  /**
   * @example
   * The reported loop: 387 of 404 calls were `readDocument` alternating between
   * two unchanged documents. Each turn drops the other call, so the consecutive
   * guard's count started over every turn and never fired.
   */
  it('stops a model reading the same two unchanged documents in turn', async () => {
    const run = await loop(
      (turn) => [call('docs', 'readDocument', { id: turn % 2 === 0 ? 'doc-a' : 'doc-b' })],
      (tool) => `content of ${tool.arguments}`,
    );

    expect(run.finished).toBe(true);
    expect(run.rejectedTurns).toBe(TOOL_CALL_BUDGET_FEEDBACK_LIMIT);
    // Roughly the limit per document, never the hundreds the loop ran before.
    expect(run.dispatched).toBeLessThanOrEqual(2 * TOOL_CALL_STALE_LIMIT + 2);
    expect(run.state.toolCallRepeatGuard?.stoppedByRepeatLimit).toBe(true);
    expect(run.state.messages.findLast((message) => message.role === 'assistant')).toMatchObject({
      content:
        'Stopped after readDocument kept being called with the same arguments although it returned the same result each time.',
    });
  });

  it('stops the same loop when the server rehydrates results into assistantGroup nodes', async () => {
    const run = await loop(
      (turn) => [call('docs', 'readDocument', { id: turn % 2 === 0 ? 'doc-a' : 'doc-b' })],
      (tool) => `content of ${tool.arguments}`,
      200,
      settleGrouped,
    );

    expect(run.finished).toBe(true);
    expect(run.rejectedTurns).toBe(TOOL_CALL_BUDGET_FEEDBACK_LIMIT);
    expect(run.dispatched).toBeLessThanOrEqual(2 * TOOL_CALL_STALE_LIMIT + 2);
  });

  it('never rejects edit-and-retest loops in the rehydrated shape either', async () => {
    const run = await loop(
      (turn) =>
        turn % 2 === 0
          ? [call('shell', 'editFile', { path: 'a.ts', replace: `v${turn}` })]
          : [call('shell', 'runCommand', { command: 'pnpm test a.test.ts' })],
      (tool, turn) =>
        tool.apiName === 'editFile' ? 'replaced 1 occurrence' : `1 failed (run ${turn})`,
      120,
      settleGrouped,
    );

    expect(run.rejectedTurns).toBe(0);
    expect(run.dispatched).toBe(120);
  });

  /**
   * @example
   * Kimi stores `<tool>:0` as the call id on every step. A topic that already
   * holds 50 earlier A/B reads under that id must not count against a new
   * operation, and the loop inside the operation must still be caught.
   */
  it('counts only the latest result per call id when the provider reuses ids', async () => {
    const reusedId = 'readDocument:0';
    let messageSeq = 0;
    const kimiRead = (doc: string): ChatToolPayload => ({
      ...call('docs', 'readDocument', { id: doc }),
      id: reusedId,
    });
    const settleReused = (
      state: AgentState,
      calls: ChatToolPayload[],
      resultOf: (tool: ChatToolPayload) => string,
    ): AgentState => ({
      ...state,
      messages: [
        ...state.messages,
        ...calls.map((tool) => ({
          content: resultOf(tool),
          id: `tool-msg-${messageSeq++}`,
          plugin: { apiName: tool.apiName, arguments: tool.arguments, identifier: tool.identifier },
          role: 'tool',
          tool_call_id: tool.id,
        })),
      ],
    });

    // The topic's history from an earlier reply: 50 alternating reads.
    let state = createState();
    for (let index = 0; index < 50; index++)
      state = settleReused(
        state,
        [kimiRead(index % 2 === 0 ? 'doc-a' : 'doc-b')],
        (t) => t.arguments,
      );

    let firstRejectionTurn: number | undefined;
    let finished = false;
    let turn = 0;
    for (; turn < 200 && !finished; turn++) {
      const result = await runTurn(state, [kimiRead(turn % 2 === 0 ? 'doc-a' : 'doc-b')], turn);
      if (firstRejectionTurn === undefined && rejectedInstructions(result.instructions).length > 0)
        firstRejectionTurn = turn;
      finished = result.instructions.some((instruction) => instruction.type === 'finish');
      state = settleReused(result.state, dispatchedCalls(result.instructions), (t) => t.arguments);
    }

    // Each document gets its full allowance inside this operation…
    expect(firstRejectionTurn).toBeGreaterThanOrEqual(2 * TOOL_CALL_STALE_LIMIT - 2);
    // …and the loop is still stopped.
    expect(finished).toBe(true);
  });

  it('answers the stale call with guidance to use the earlier result, without ending the run', async () => {
    let state = createState();
    let rejection: AgentInstruction | undefined;
    for (let turn = 0; turn < 100 && !rejection; turn++) {
      const tool = call('docs', 'readDocument', { id: turn % 2 === 0 ? 'doc-a' : 'doc-b' });
      const result = await runTurn(state, [tool], turn);
      rejection = rejectedInstructions(result.instructions)[0];
      if (rejection) {
        expect(result.instructions.some((instruction) => instruction.type === 'finish')).toBe(
          false,
        );
        expect(rejection).toMatchObject({
          payload: {
            blockedContentByCallId: {
              [tool.id]: buildStaleToolCallContent(tool, TOOL_CALL_STALE_LIMIT),
            },
          },
        });
      }
      state = settle(result.state, dispatchedCalls(result.instructions), (t) => t.arguments);
    }

    expect(rejection).toBeDefined();
  });

  it('never rejects re-running the same tests after each edit', async () => {
    const run = await loop(
      (turn) =>
        turn % 2 === 0
          ? [call('shell', 'editFile', { path: 'a.ts', replace: `v${turn}` })]
          : [call('shell', 'runCommand', { command: 'pnpm test a.test.ts' })],
      (tool, turn) =>
        tool.apiName === 'editFile' ? 'replaced 1 occurrence' : `1 failed (run ${turn})`,
      120,
    );

    expect(run.finished).toBe(false);
    expect(run.rejectedTurns).toBe(0);
    expect(run.dispatched).toBe(120);
  });

  it('never rejects the sleep of a polling loop whose job status moves', async () => {
    const run = await loop(
      (turn) =>
        turn % 2 === 0
          ? [call('shell', 'runCommand', { command: 'gh run view 1 --json status' })]
          : [call('shell', 'runCommand', { command: 'sleep 30' })],
      (tool, turn) => (tool.arguments.includes('sleep') ? '' : `in_progress step ${turn}`),
      120,
    );

    expect(run.rejectedTurns).toBe(0);
    expect(run.dispatched).toBe(120);
  });

  /**
   * @example
   * The reported loop: one measuring script ran 1,087 times in a row. Its
   * description was numbered, and two clock readings in the output wobbled.
   */
  it('stops one command repeated under a numbered description with wobbling readings', async () => {
    const clocks = [0.162_539_68, 0.182_857_14, 0.171_247_16];
    const run = await loop(
      (turn) => [
        call('shell', 'runCommand', {
          command: 'python3 measure.py',
          description: `Measure again (${turn + 36})`,
          timeout: 180_000,
        }),
      ],
      (_tool, turn) =>
        JSON.stringify({ clock: clocks[turn % 3], gain: turn % 7 === 0 ? 0.688 : 1, level: 0.406 }),
    );

    expect(run.finished).toBe(true);
    expect(run.rejectedTurns).toBe(TOOL_CALL_BUDGET_FEEDBACK_LIMIT);
    expect(run.dispatched).toBeLessThanOrEqual(TOOL_CALL_STALE_LIMIT + 5);
  });

  it('never rejects watching a job that moves on under a numbered description', async () => {
    const run = await loop(
      (turn) => [
        call('shell', 'runCommand', {
          command: 'sleep 60; tail -1 train.log',
          description: `Check ${turn}`,
        }),
      ],
      (_tool, turn) => `epoch ${turn}/120 loss 0.4${turn % 5}1`,
      120,
    );

    expect(run.rejectedTurns).toBe(0);
    expect(run.dispatched).toBe(120);
  });

  it('keeps a description that is the content of the call', async () => {
    const run = await loop(
      (turn) => [call('docs', 'readDocument', { description: `part ${turn}`, id: 'doc-a' })],
      () => 'saved',
      60,
    );

    expect(run.rejectedTurns).toBe(0);
    expect(run.dispatched).toBe(60);
  });

  it('lets a stale read run again once compression removed its earlier result', async () => {
    let state = createState();
    let turn = 0;
    const read = (id: string) => call('docs', 'readDocument', { id });
    for (; turn < 100; turn++) {
      const result = await runTurn(state, [read(turn % 2 === 0 ? 'doc-a' : 'doc-b')], turn);
      state = settle(result.state, dispatchedCalls(result.instructions), (t) => t.arguments);
      if (rejectedInstructions(result.instructions).length > 0) break;
    }
    expect(turn).toBeLessThan(100);

    // Compression folds every earlier tool row into a summary; the guard is kept.
    state = {
      ...state,
      messages: [{ content: 'summary of earlier work', role: 'compressedGroup' }],
    };

    // The model has no copy of the document any more, so the read must run.
    const recovery = await runTurn(state, [read('doc-a')], ++turn);
    expect(rejectedInstructions(recovery.instructions)).toHaveLength(0);
    expect(dispatchedCalls(recovery.instructions)).toHaveLength(1);
    state = settle(recovery.state, dispatchedCalls(recovery.instructions), (t) => t.arguments);

    // And the count starts over from that read, instead of carrying the old one.
    const next = await runTurn(state, [read('doc-a')], ++turn);
    expect(rejectedInstructions(next.instructions)).toHaveLength(0);
  });

  /**
   * @example
   * The desktop browser's screenshot returns the same text for the same
   * viewport and puts the new frame on `pluginState.images`, which the context
   * engine sends to the model. Scrolling a long page and screenshotting in turn
   * brings new information every time although no text changes.
   */
  it('never rejects screenshots whose text is fixed but whose image changes', async () => {
    const browserCalls = (turn: number) =>
      turn % 2 === 0
        ? [call('browser', 'scroll', { dy: 600 })]
        : [call('browser', 'screenshot', {})];
    const resultOf = (tool: ChatToolPayload) =>
      tool.apiName === 'scroll' ? 'Scrolled by 600px.' : 'Screenshot captured (1280×800).';
    const imagesOf = (tool: ChatToolPayload, turn: number) =>
      tool.apiName === 'screenshot'
        ? [{ mediaType: 'image/png', url: `data:image/png;base64,frame-${turn}` }]
        : undefined;

    const settleWithImages = (shape: 'flat' | 'grouped') => {
      let turnOfSettle = 0;
      return (state: AgentState, calls: ChatToolPayload[]): AgentState => {
        const turn = turnOfSettle++;
        return {
          ...state,
          messages: [
            ...state.messages,
            ...calls.map((tool) => {
              const images = imagesOf(tool, turn);
              const pluginState = images ? { images } : undefined;
              const plugin = {
                apiName: tool.apiName,
                arguments: tool.arguments,
                identifier: tool.identifier,
              };
              if (shape === 'flat')
                return {
                  content: resultOf(tool),
                  plugin,
                  pluginState,
                  role: 'tool',
                  tool_call_id: tool.id,
                };
              return {
                children: [
                  {
                    content: '',
                    id: `assistant-of-${tool.id}`,
                    tools: [
                      {
                        ...tool,
                        result: {
                          content: resultOf(tool),
                          id: `tool-msg-${tool.id}`,
                          state: pluginState,
                        },
                        result_msg_id: `tool-msg-${tool.id}`,
                      },
                    ],
                  },
                ],
                content: '',
                id: `group-of-${tool.id}`,
                role: 'assistantGroup',
              };
            }),
          ],
        };
      };
    };

    for (const shape of ['flat', 'grouped'] as const) {
      const run = await loop(browserCalls, resultOf, 120, settleWithImages(shape));

      expect(run.rejectedTurns).toBe(0);
      expect(run.dispatched).toBe(120);
    }

    // The same loop with an unchanged frame is still caught.
    const frozen = await loop(browserCalls, resultOf, 200, (state, calls) =>
      settleWithImages('flat')(state, calls),
    );
    expect(frozen.finished).toBe(true);
  });

  it('lets a stale call run again once another call brings something new', async () => {
    let state = createState();
    let turn = 0;
    const read = (id: string) => call('docs', 'readDocument', { id });
    // Alternate until the guard rejects.
    for (; turn < 100; turn++) {
      const result = await runTurn(state, [read(turn % 2 === 0 ? 'doc-a' : 'doc-b')], turn);
      state = settle(result.state, dispatchedCalls(result.instructions), (t) => t.arguments);
      if (rejectedInstructions(result.instructions).length > 0) break;
    }
    expect(turn).toBeLessThan(100);

    // The model does something else that returns new information…
    const edit = call('shell', 'editFile', { path: 'doc-a', replace: 'new text' });
    const afterEdit = await runTurn(state, [edit], ++turn);
    state = settle(afterEdit.state, dispatchedCalls(afterEdit.instructions), () => 'replaced 1');

    // …so reading the documents again is legitimate.
    const again = await runTurn(state, [read('doc-a')], ++turn);
    expect(rejectedInstructions(again.instructions)).toHaveLength(0);
    expect(dispatchedCalls(again.instructions)).toHaveLength(1);
  });

  it('catches GUI coordinate jitter blindspot loops on a frozen screen and emits early soft guidance', async () => {
    const jitterCoords = [
      { x: 512, y: 300 },
      { x: 518, y: 303 },
      { x: 509, y: 298 },
    ];
    let state = createState();
    let sawEarlyGuidance = false;
    let finished = false;
    let turn = 0;

    for (; turn < 200 && !finished; turn++) {
      const tool =
        turn % 2 === 0
          ? call('browser', 'click', jitterCoords[Math.floor(turn / 2) % jitterCoords.length])
          : call('browser', 'screenshot', {});
      const result = await runTurn(state, [tool], turn);
      if (result.state.toolCallRepeatGuard?.pendingGuidance?.kind === 'stale_result') {
        sawEarlyGuidance = true;
      }
      finished = result.instructions.some((instruction) => instruction.type === 'finish');
      state = settle(result.state, dispatchedCalls(result.instructions), (called) =>
        called.apiName === 'click' ? 'Clicked.' : 'Screenshot captured (1280×800).',
      );
    }

    expect(sawEarlyGuidance).toBe(true);
    expect(finished).toBe(true);
    expect(state.toolCallRepeatGuard).toMatchObject({
      stoppedByRepeatLimit: true,
      stopTrigger: 'stale_result',
    });
  });

  it('triggers soft guidance and stops repeated identical readAttachment calls, while allowing paged reads', async () => {
    // Legitimate paged attachment reading with advancing offsets never triggers guidance or stops.
    const pagedRun = await loop(
      (turn) => [
        call('attachments', 'readAttachment', { fileId: 'file_1', limit: 200, offset: turn * 200 }),
      ],
      (tool) => `chunk for ${tool.arguments}`,
      40,
    );
    expect(pagedRun.finished).toBe(false);
    expect(pagedRun.rejectedTurns).toBe(0);
    expect(pagedRun.state.toolCallRepeatGuard?.softGuidanceCount).toBeUndefined();

    // Repeated identical readAttachment on the same offset gets early guidance and eventually stops.
    let state = createState();
    let sawGuidance = false;
    let finished = false;
    for (let turn = 0; turn < 60 && !finished; turn++) {
      const tool = call('attachments', 'readAttachment', {
        fileId: 'file_1',
        limit: 200,
        offset: 0,
      });
      const result = await runTurn(state, [tool], turn);
      if (result.state.toolCallRepeatGuard?.pendingGuidance?.kind === 'stale_result') {
        sawGuidance = true;
      }
      finished = result.instructions.some((instruction) => instruction.type === 'finish');
      state = settle(
        result.state,
        dispatchedCalls(result.instructions),
        () => 'same first 200 lines',
      );
    }

    expect(sawGuidance).toBe(true);
    expect(finished).toBe(true);
    expect(state.toolCallRepeatGuard?.stopTrigger).toBe('exact_repeat');
  });

  it('skips early soft guidance for active in-progress job polling results', async () => {
    let state = createState();
    let sawGuidance = false;
    for (let turn = 0; turn < 8; turn++) {
      const tool = call('shell', 'runCommand', { command: 'gh run view 42 --json status' });
      const result = await runTurn(state, [tool], turn);
      if (result.state.toolCallRepeatGuard?.pendingGuidance) {
        sawGuidance = true;
      }
      state = settle(
        result.state,
        dispatchedCalls(result.instructions),
        () => '{"status":"running"}',
      );
    }

    expect(sawGuidance).toBe(false);
    expect(state.toolCallRepeatGuard?.stoppedByRepeatLimit).toBeUndefined();
  });
});
