import type { ChatToolPayload } from '@lobechat/types';
import { TOOL_REPEAT_SIGNAL_STATE_KEY } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { AgentState } from '../types';
import {
  buildRepeatGuardReminder,
  getToolCallBudget,
  hashActionKey,
  hashCallSignature,
  hasIgnoredToolCallBudget,
  hasRepeatedToolCall,
  hasToolCallBurst,
  REPEAT_GUARD_REMINDER_TAG,
  resetToolCallRepeatGuardOnSteer,
  TOOL_CALL_BUDGET_FEEDBACK_LIMIT,
  TOOL_CALL_BURST_LIMIT,
  TOOL_CALL_CROSS_COMPRESSION_FEEDBACK_LIMIT,
  TOOL_CALL_CROSS_COMPRESSION_STOP_LIMIT,
  TOOL_CALL_REPEAT_LIMIT,
  TOOL_CALL_STALE_LIMIT,
  updateStaleToolCallGuard,
  updateToolCallBudget,
  updateToolCallRepeatGuard,
} from './toolCallRepeatGuard';

const createToolCall = (argumentsValue: string): ChatToolPayload => ({
  apiName: 'inject',
  arguments: argumentsValue,
  id: 'call-1',
  identifier: 'credentials',
  type: 'default',
});

describe('toolCallRepeatGuard', () => {
  // Deliberately hardcoded (not derived from TOOL_CALL_REPEAT_LIMIT): a
  // fixed-argument polling loop — same jobId polled until the job finishes —
  // must survive well past the old limit of 5. Reverting the limit makes this
  // fail, which the self-referential tests below cannot do.
  it('lets a fixed-argument polling loop run to 19 calls and blocks the 20th', () => {
    let guard: ReturnType<typeof updateToolCallRepeatGuard> | undefined;

    for (let index = 0; index < 19; index++) {
      guard = updateToolCallRepeatGuard(guard, [createToolCall('{"jobId":"job-1"}')]);
      expect(hasRepeatedToolCall(guard)).toBe(false);
    }

    guard = updateToolCallRepeatGuard(guard, [createToolCall('{"jobId":"job-1"}')]);
    expect(hasRepeatedToolCall(guard)).toBe(true);
  });

  it('allows limit-1 consecutive calls and blocks the next with canonically equivalent arguments', () => {
    let guard: ReturnType<typeof updateToolCallRepeatGuard> | undefined;

    for (let index = 0; index < TOOL_CALL_REPEAT_LIMIT - 1; index++) {
      guard = updateToolCallRepeatGuard(guard, [
        createToolCall('{"keys":["github"],"scope":"repo"}'),
      ]);
      expect(hasRepeatedToolCall(guard)).toBe(false);
    }

    guard = updateToolCallRepeatGuard(guard, [
      createToolCall('{"scope":"repo","keys":["github"]}'),
    ]);
    expect(hasRepeatedToolCall(guard)).toBe(true);
  });

  it('resets the consecutive count when a call is absent from the next LLM turn', () => {
    const repeatedGuard = updateToolCallRepeatGuard({ counts: { previous: 4 } }, [
      createToolCall('{}'),
    ]);
    const resetGuard = updateToolCallRepeatGuard(repeatedGuard, []);

    expect(resetGuard).toEqual({ counts: {} });
    expect(hasRepeatedToolCall(resetGuard)).toBe(false);
  });

  it('counts copies of one call inside a single turn toward the limit', () => {
    const copies = (count: number) =>
      Array.from({ length: count }, () => createToolCall('{"id":"acme_ai"}'));

    expect(
      hasRepeatedToolCall(updateToolCallRepeatGuard(undefined, copies(TOOL_CALL_REPEAT_LIMIT - 1))),
    ).toBe(false);
    expect(
      hasRepeatedToolCall(updateToolCallRepeatGuard(undefined, copies(TOOL_CALL_REPEAT_LIMIT))),
    ).toBe(true);
  });

  it('adds copies in the current turn to the count carried from earlier turns', () => {
    const copies = (count: number) =>
      Array.from({ length: count }, () => createToolCall('{"id":"acme_ai"}'));
    const half = Math.ceil(TOOL_CALL_REPEAT_LIMIT / 2);

    const firstTurn = updateToolCallRepeatGuard(undefined, copies(half - 1));
    expect(hasRepeatedToolCall(updateToolCallRepeatGuard(firstTurn, copies(half - 1)))).toBe(false);
    expect(hasRepeatedToolCall(updateToolCallRepeatGuard(firstTurn, copies(half + 1)))).toBe(true);
  });

  it('flags a turn that requests more tool calls than the burst limit even with distinct arguments', () => {
    const distinct = (count: number) =>
      Array.from({ length: count }, (_, index) => createToolCall(`{"query":"topic ${index}"}`));

    expect(hasToolCallBurst(distinct(TOOL_CALL_BURST_LIMIT))).toBe(false);
    expect(hasToolCallBurst(distinct(TOOL_CALL_BURST_LIMIT + 1))).toBe(true);
    // Distinct arguments never trip the repeat count; only the burst cap catches this turn.
    expect(
      hasRepeatedToolCall(
        updateToolCallRepeatGuard(undefined, distinct(TOOL_CALL_BURST_LIMIT + 1)),
      ),
    ).toBe(false);
  });
});

describe('tool call budget', () => {
  const searchCall = (index: number): ChatToolPayload => ({
    apiName: 'search',
    arguments: `{"query":"topic ${index}"}`,
    id: `call-${index}`,
    identifier: 'memory',
    type: 'builtin',
  });

  const createState = (
    guard?: AgentState['toolCallRepeatGuard'],
    overrides?: Partial<AgentState>,
  ): AgentState =>
    ({
      toolCallRepeatGuard: guard,
      toolManifestMap: {
        files: { api: [{ name: 'read' }], identifier: 'files' },
        memory: {
          api: [{ maxCallsPerOperation: 3, name: 'search' }, { name: 'list' }],
          identifier: 'memory',
        },
      },
      ...overrides,
    }) as unknown as AgentState;

  it('reads the budget from the API entry and ignores APIs that declare none', () => {
    const state = createState();

    expect(getToolCallBudget(searchCall(0), state)).toBe(3);
    expect(getToolCallBudget({ ...searchCall(0), apiName: 'list' }, state)).toBeUndefined();
    expect(getToolCallBudget({ ...searchCall(0), identifier: 'files' }, state)).toBeUndefined();
    expect(getToolCallBudget({ ...searchCall(0), identifier: 'unknown' }, state)).toBeUndefined();
  });

  it('reads the budget of a tool that only exists as a step activation', () => {
    const state = createState(undefined, {
      activatedStepTools: [
        {
          id: 'web',
          manifest: { api: [{ maxCallsPerOperation: 5, name: 'search' }], identifier: 'web' },
        },
      ],
    } as unknown as Partial<AgentState>);

    expect(getToolCallBudget({ ...searchCall(0), identifier: 'web' }, state)).toBe(5);
  });

  it('counts calls with different arguments against one budget across turns', () => {
    let guard: AgentState['toolCallRepeatGuard'];

    for (let index = 0; index < 3; index++) {
      const update = updateToolCallBudget(createState(guard), [searchCall(index)]);
      expect(update.overBudgetCalls).toEqual([]);
      guard = { apiCalls: update.apiCalls, counts: {} };
    }

    const update = updateToolCallBudget(createState(guard), [searchCall(3)]);
    expect(update.overBudgetCalls).toEqual([{ limit: 3, toolCalling: searchCall(3) }]);
    expect(update.overBudgetRounds).toBe(1);
  });

  it('keeps the count through a turn that does not call the API', () => {
    const first = updateToolCallBudget(createState(), [searchCall(0), searchCall(1)]);
    const idle = updateToolCallBudget(createState({ apiCalls: first.apiCalls, counts: {} }), []);
    const third = updateToolCallBudget(createState({ apiCalls: idle.apiCalls, counts: {} }), [
      searchCall(2),
      searchCall(3),
    ]);

    expect(third.overBudgetCalls.map(({ toolCalling }) => toolCalling.id)).toEqual(['call-3']);
  });

  it('flags only the calls past the budget inside one turn, in emission order', () => {
    const update = updateToolCallBudget(
      createState(),
      Array.from({ length: 5 }, (_, index) => searchCall(index)),
    );

    expect(update.overBudgetCalls.map(({ toolCalling }) => toolCalling.id)).toEqual([
      'call-3',
      'call-4',
    ]);
  });

  it('counts consecutive over-budget turns and starts over once a turn stays within budget', () => {
    const exhausted = { apiCalls: { '["memory","search"]': 3 }, counts: {} };

    const second = updateToolCallBudget(createState({ ...exhausted, overBudgetRounds: 1 }), [
      searchCall(9),
    ]);
    expect(second.overBudgetRounds).toBe(2);

    const movedOn = updateToolCallBudget(createState({ ...exhausted, overBudgetRounds: 2 }), [
      { ...searchCall(9), identifier: 'files', apiName: 'read' },
    ]);
    expect(movedOn.overBudgetRounds).toBe(0);
    expect(movedOn.apiCalls).toEqual(exhausted.apiCalls);
  });

  it('tolerates the feedback limit of rejected turns and stops on the next', () => {
    expect(hasIgnoredToolCallBudget(TOOL_CALL_BUDGET_FEEDBACK_LIMIT)).toBe(false);
    expect(hasIgnoredToolCallBudget(TOOL_CALL_BUDGET_FEEDBACK_LIMIT + 1)).toBe(true);
  });

  it('resets per-reply API call budgets when a steer message joins the operation', () => {
    const guard: AgentState['toolCallRepeatGuard'] = {
      apiCalls: { '["memory","search"]': 3 },
      counts: { '["memory","search","{}"]': 2 },
      overBudgetRounds: 1,
    };

    const reset = resetToolCallRepeatGuardOnSteer(guard);
    expect(reset).toBeUndefined();

    const next = updateToolCallBudget(createState(reset), [searchCall(0)]);
    expect(next.overBudgetCalls).toEqual([]);
    expect(next.apiCalls).toEqual({ '["memory","search"]': 1 });
  });
});

describe('ToolRepeatSignal, cross-compression, and reminder', () => {
  const toolMessage = (params: {
    apiName: string;
    arguments?: string;
    content: string;
    id: string;
    identifier?: string;
    pluginState?: Record<string, unknown>;
  }) => ({
    content: params.content,
    id: `msg-${params.id}`,
    plugin: {
      apiName: params.apiName,
      arguments: params.arguments ?? '{}',
      identifier: params.identifier ?? 'files',
      type: 'builtin',
    },
    pluginState: params.pluginState,
    role: 'tool',
    tool_call_id: params.id,
  });

  const payload = (
    apiName: string,
    id: string,
    args = '{}',
    identifier = 'files',
  ): ChatToolPayload => ({
    apiName,
    arguments: args,
    id,
    identifier,
    type: 'builtin',
  });

  const reminderText = (reminder: ReturnType<typeof buildRepeatGuardReminder>) =>
    reminder?.content.type === 'text' ? reminder.content.text : undefined;

  it('tracks actionKey/resultKey unchanged repeats, emits soft reminders at 3/6/10, resets on new image, and stops at 20', () => {
    let guard: AgentState['toolCallRepeatGuard'] = { counts: {} };
    const messages: unknown[] = [];
    const reminderSteps: number[] = [];

    for (let i = 1; i <= 10; i++) {
      const id = `click-${i}`;
      const args = JSON.stringify({ x: 430 + (i % 5), y: 224 });
      const call = payload('run', id, args, 'pointer');
      const update = updateStaleToolCallGuard({ messages, toolCallRepeatGuard: guard }, [call]);
      guard = {
        counts: {},
        imageEpoch: update.imageEpoch,
        novelResults: update.novelResults,
        pendingCallIds: update.pendingCallIds,
        staleResults: update.staleResults,
      };
      messages.push(
        toolMessage({
          apiName: 'run',
          arguments: args,
          content: `{"run":${i}}`,
          id,
          identifier: 'pointer',
          pluginState: {
            [TOOL_REPEAT_SIGNAL_STATE_KEY]: {
              actionKey: 'click|13,7',
              hint: 'Capture the screen first.',
              resultKey: '{"ok":true}',
            },
          },
        }),
      );
      const reminder = buildRepeatGuardReminder(guard, messages);
      if (reminder) {
        reminderSteps.push(i);
        expect(reminder.placement).toBe('virtual_tail');
        expect(reminder.wrapper?.tag).toBe(REPEAT_GUARD_REMINDER_TAG);
        expect(reminderText(reminder)).toContain('Capture the screen first.');
      }
    }

    expect(reminderSteps).toEqual([3, 6, 10]);

    // Generic non-actionKeyed repeats rely on stale-call rejection and do not emit unchanged reminders.
    let genericGuard: AgentState['toolCallRepeatGuard'] = { counts: {} };
    const genericMessages: unknown[] = [];
    const genericReminderSteps: number[] = [];
    for (let i = 1; i <= 6; i++) {
      const id = `scroll-${i}`;
      const call = payload('scroll', id, '{"dy":-100}', 'browser');
      const update = updateStaleToolCallGuard(
        { messages: genericMessages, toolCallRepeatGuard: genericGuard },
        [call],
      );
      genericGuard = {
        counts: {},
        imageEpoch: update.imageEpoch,
        novelResults: update.novelResults,
        pendingCallIds: update.pendingCallIds,
        staleResults: update.staleResults,
      };
      genericMessages.push(
        toolMessage({
          apiName: 'scroll',
          arguments: '{"dy":-100}',
          content: 'Scrolled.',
          id,
          identifier: 'browser',
        }),
      );
      if (buildRepeatGuardReminder(genericGuard, genericMessages)) genericReminderSteps.push(i);
    }
    expect(genericReminderSteps).toEqual([]);

    // A new screenshot bumps imageEpoch and resets the actionKey unchanged counter.
    const capId = 'cap-1';
    const capUpdate = updateStaleToolCallGuard({ messages, toolCallRepeatGuard: guard }, [
      payload('run', capId, '{"capture":true}', 'pointer'),
    ]);
    guard = {
      counts: {},
      imageEpoch: capUpdate.imageEpoch,
      novelResults: capUpdate.novelResults,
      pendingCallIds: capUpdate.pendingCallIds,
      staleResults: capUpdate.staleResults,
    };
    messages.push(
      toolMessage({
        apiName: 'run',
        arguments: '{"capture":true}',
        content: 'captured',
        id: capId,
        identifier: 'pointer',
        pluginState: { images: [{ url: 'https://img.test/1.png' }] },
      }),
    );

    const postCap = updateStaleToolCallGuard({ messages, toolCallRepeatGuard: guard }, [
      payload('run', 'click-after', '{"x":432,"y":224}', 'pointer'),
    ]);
    expect(postCap.imageEpoch).toBe(1);
    expect(postCap.stuckActionKey).toBeUndefined();

    // Reach unchanged >= TOOL_CALL_STALE_LIMIT on a just-ingested turn without any new image → stuckActionKey stops single-API turns.
    const sig = hashActionKey({ apiName: 'run', identifier: 'pointer' }, 'click|13,7');
    const prevHash = updateStaleToolCallGuard(
      {
        messages: [
          toolMessage({
            apiName: 'run',
            arguments: '{"x":434,"y":224}',
            content: '{"run":20}',
            id: 'click-seed',
            identifier: 'pointer',
            pluginState: {
              [TOOL_REPEAT_SIGNAL_STATE_KEY]: {
                actionKey: 'click|13,7',
                resultKey: '{"ok":true}',
              },
            },
          }),
        ],
        toolCallRepeatGuard: { counts: {}, pendingCallIds: ['click-seed'] },
      },
      [],
    ).staleResults[sig].hash;
    const stuckMessages = [
      ...messages,
      toolMessage({
        apiName: 'run',
        arguments: '{"x":434,"y":224}',
        content: '{"run":20}',
        id: 'click-20',
        identifier: 'pointer',
        pluginState: {
          [TOOL_REPEAT_SIGNAL_STATE_KEY]: {
            actionKey: 'click|13,7',
            resultKey: '{"ok":true}',
          },
        },
      }),
    ];
    const stuckGuard: AgentState['toolCallRepeatGuard'] = {
      counts: {},
      imageEpoch: 1,
      pendingCallIds: ['click-20'],
      staleResults: {
        [sig]: {
          actionKeyed: true,
          apiKey: JSON.stringify(['pointer', 'run']),
          hash: prevHash,
          imageEpoch: 1,
          novel: 0,
          resultKey: 'msg-click-10',
          stale: 0,
          unchanged: TOOL_CALL_STALE_LIMIT - 1,
        },
      },
    };
    expect(
      updateStaleToolCallGuard({ messages: stuckMessages, toolCallRepeatGuard: stuckGuard }, [
        payload('run', 'next-1', '{"x":434}', 'pointer'),
      ]).stuckActionKey,
    ).toEqual({ apiName: 'run', count: TOOL_CALL_STALE_LIMIT + 1 });
    // An older unchanged entry that was NOT hit in the just-ingested turn does not ambush later calls.
    expect(
      updateStaleToolCallGuard(
        {
          messages: stuckMessages,
          toolCallRepeatGuard: { ...stuckGuard, pendingCallIds: [] },
        },
        [payload('run', 'next-1', '{"capture":true}', 'pointer')],
      ).stuckActionKey,
    ).toBeUndefined();
    // Mixing another API lets the turn through.
    expect(
      updateStaleToolCallGuard({ messages: stuckMessages, toolCallRepeatGuard: stuckGuard }, [
        payload('run', 'next-1', '{"x":434}', 'pointer'),
        payload('inspect', 'next-2', '{}', 'window'),
      ]).stuckActionKey,
    ).toBeUndefined();

    // When a multiplexed API declares scope, a recovery subcommand on the same API is allowed even if its reasoning mentions the stuck subcommand.
    const scopedMessages = [
      ...messages,
      toolMessage({
        apiName: 'run',
        arguments: '{"argv":["input.clickPoint","--x","434"]}',
        content: '{"run":21}',
        id: 'click-21',
        identifier: 'pointer',
        pluginState: {
          [TOOL_REPEAT_SIGNAL_STATE_KEY]: {
            actionKey: 'click|13,7',
            resultKey: '{"ok":true}',
            scope: 'input.clickPoint',
          },
        },
      }),
    ];
    const scopedGuard: AgentState['toolCallRepeatGuard'] = {
      ...stuckGuard,
      pendingCallIds: ['click-21'],
    };
    expect(
      updateStaleToolCallGuard({ messages: scopedMessages, toolCallRepeatGuard: scopedGuard }, [
        payload(
          'run',
          'recover-1',
          '{"argv":["display.captureRegion"],"reasoning":"input.clickPoint made no progress"}',
          'pointer',
        ),
      ]).stuckActionKey,
    ).toBeUndefined();
    expect(
      updateStaleToolCallGuard({ messages: scopedMessages, toolCallRepeatGuard: scopedGuard }, [
        payload('run', 'repeat-1', '{"argv":["input.clickPoint","--x","435"]}', 'pointer'),
      ]).stuckActionKey,
    ).toEqual({ apiName: 'run', count: TOOL_CALL_STALE_LIMIT + 1 });
  });

  it('suppresses reminders, cross-compression stops, and stuckActionKey when polling is declared', () => {
    const sig = hashCallSignature(payload('status', 'c0', '{"job":"1"}', 'jobs'));
    const guard: AgentState['toolCallRepeatGuard'] = {
      counts: {},
      pendingCallIds: ['c1'],
      staleResults: {
        [sig]: {
          actionKeyed: true,
          apiKey: JSON.stringify(['jobs', 'status']),
          folded: TOOL_CALL_CROSS_COMPRESSION_STOP_LIMIT,
          hash: 'same',
          novel: 0,
          polling: true,
          resultKey: 'c0',
          stale: TOOL_CALL_STALE_LIMIT,
          unchanged: TOOL_CALL_STALE_LIMIT,
        },
      },
    };
    const messages = [
      { id: 'cg-1', role: 'compressedGroup' },
      toolMessage({
        apiName: 'status',
        arguments: '{"job":"1"}',
        content: 'running',
        id: 'c1',
        identifier: 'jobs',
        pluginState: {
          [TOOL_REPEAT_SIGNAL_STATE_KEY]: {
            effect: 'polling',
          },
        },
      }),
    ];

    expect(buildRepeatGuardReminder(guard, messages)).toBeUndefined();
    const updated = updateStaleToolCallGuard({ messages, toolCallRepeatGuard: guard }, [
      payload('status', 'c2', '{"job":"1"}', 'jobs'),
    ]);
    expect(updated.crossCompressionRepeat).toBeUndefined();
    expect(updated.stuckActionKey).toBeUndefined();
  });

  it('counts folded re-reads only after compression, emits reminder at 3, and stops at 5 even when bundled', () => {
    let guard: AgentState['toolCallRepeatGuard'] = { counts: {} };
    const args = '{"path":"doc.md"}';
    const messages: unknown[] = [];

    // Initial read before compression.
    let update = updateStaleToolCallGuard({ messages, toolCallRepeatGuard: guard }, [
      payload('read', 'r0', args),
    ]);
    guard = {
      counts: {},
      novelResults: update.novelResults,
      pendingCallIds: update.pendingCallIds,
      staleResults: update.staleResults,
    };
    messages.push(
      toolMessage({ apiName: 'read', arguments: args, content: 'static doc', id: 'r0' }),
    );
    // Ingest r0 while it is still visible, before compression folds it out.
    update = updateStaleToolCallGuard({ messages, toolCallRepeatGuard: guard }, []);
    guard = {
      counts: {},
      novelResults: update.novelResults,
      pendingCallIds: update.pendingCallIds,
      staleResults: update.staleResults,
    };

    // Re-read after 4 context compressions where the previous result is folded out.
    for (let cycle = 1; cycle <= TOOL_CALL_CROSS_COMPRESSION_STOP_LIMIT - 1; cycle++) {
      const compressedMessages: unknown[] = [{ id: `cg-${cycle}`, role: 'compressedGroup' }];
      const id = `r${cycle}`;
      update = updateStaleToolCallGuard(
        { messages: compressedMessages, toolCallRepeatGuard: guard },
        [payload('read', id, args)],
      );
      expect(update.crossCompressionRepeat).toBeUndefined();
      guard = {
        counts: {},
        novelResults: update.novelResults,
        pendingCallIds: update.pendingCallIds,
        staleResults: update.staleResults,
      };
      compressedMessages.push(
        toolMessage({ apiName: 'read', arguments: args, content: 'static doc', id }),
      );
      const reminder = buildRepeatGuardReminder(guard, compressedMessages);
      if (cycle >= TOOL_CALL_CROSS_COMPRESSION_FEEDBACK_LIMIT) {
        expect(reminderText(reminder)).toContain('[Repeated after compression]');
      } else {
        expect(reminder).toBeUndefined();
      }
      // Fold the result into guard before next compression cycle.
      const foldedUpdate = updateStaleToolCallGuard(
        { messages: compressedMessages, toolCallRepeatGuard: guard },
        [],
      );
      guard = {
        counts: {},
        novelResults: foldedUpdate.novelResults,
        pendingCallIds: foldedUpdate.pendingCallIds,
        staleResults: foldedUpdate.staleResults,
      };
    }

    // 5th post-compression re-read stops even when bundled with another tool call.
    const stopUpdate = updateStaleToolCallGuard(
      { messages: [{ id: 'cg-5', role: 'compressedGroup' }], toolCallRepeatGuard: guard },
      [payload('read', 'r5', args), payload('list', 'l5', '{}')],
    );
    expect(stopUpdate.crossCompressionRepeat).toEqual({
      apiName: 'read',
      count: TOOL_CALL_CROSS_COMPRESSION_STOP_LIMIT,
    });
  });

  it('re-surfaces folded error and noop streak reminders after compression unless still visible', () => {
    const guard: AgentState['toolCallRepeatGuard'] = {
      counts: {},
      errorStreaks: {
        '["files","write"]': { count: 3, error: 'denied', uninterrupted: 3 },
      },
      noopStreaks: {
        '["board","update"]': { count: 3, hint: 'Nothing changed.', uninterrupted: 3 },
      },
    };

    // Without compression, no reminder is emitted.
    expect(buildRepeatGuardReminder(guard, [])).toBeUndefined();

    // After compression with notes folded away, both re-surface.
    const compressed = buildRepeatGuardReminder(guard, [{ id: 'cg-1', role: 'compressedGroup' }]);
    expect(reminderText(compressed)).toContain('[Repeated failure] write has failed 3 times');
    expect(reminderText(compressed)).toContain('[Repeated no-op] update has succeeded 3 times');
    expect(reminderText(compressed)).toContain('Nothing changed.');

    // If the inline notes are still visible, they are not duplicated.
    const stillVisible = buildRepeatGuardReminder(guard, [
      { id: 'cg-1', role: 'compressedGroup' },
      toolMessage({
        apiName: 'write',
        content: 'err\n\n[Repeated failure] write has now failed 3 times',
        id: 'w1',
      }),
      toolMessage({
        apiName: 'update',
        content: 'ok\n\n[Repeated no-op] update has now succeeded 3 times',
        id: 'u1',
        identifier: 'board',
      }),
    ]);
    expect(stillVisible).toBeUndefined();
  });
});
