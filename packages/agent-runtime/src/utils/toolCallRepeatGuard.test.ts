import type { ChatToolPayload } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { AgentState } from '../types';
import {
  buildRepeatGuardAdditionalContext,
  findRepeatedToolCall,
  getToolCallBudget,
  hashCallSignature,
  hashResultContent,
  hasIgnoredToolCallBudget,
  hasRepeatedToolCall,
  hasToolCallBurst,
  isPollingProgressResult,
  resetToolCallRepeatGuardOnSteer,
  TOOL_CALL_BUDGET_FEEDBACK_LIMIT,
  TOOL_CALL_BURST_LIMIT,
  TOOL_CALL_REPEAT_LIMIT,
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

  it('preserves sticky stop observability metadata on steer when already stopped', () => {
    const stoppedGuard: AgentState['toolCallRepeatGuard'] = {
      counts: { sig: 20 },
      noopStreaks: {
        '["lobe-activator","activateTools"]': {
          count: 6,
          reason: 'already_active',
          uninterrupted: 6,
        },
      },
      pendingGuidance: { kind: 'noop_loop', message: 'stop', toolName: 'activateTools' },
      softGuidanceCount: 2,
      stoppedByRepeatLimit: true,
      stoppedReason:
        'Stopped after activateTools repeated a no-op (already_active) 6 times in a row with no new progress.',
      stoppedTool: 'lobe-activator/activateTools',
      stopTrigger: 'noop_loop',
    };

    expect(resetToolCallRepeatGuardOnSteer(stoppedGuard)).toEqual({
      counts: {},
      stoppedByRepeatLimit: true,
      stoppedReason: stoppedGuard.stoppedReason,
      stoppedTool: 'lobe-activator/activateTools',
      stopTrigger: 'noop_loop',
    });
  });
});

describe('semantic call fingerprinting and loop guidance', () => {
  it('buckets nearby GUI pixel coordinates while keeping distant controls and paging offsets distinct', () => {
    const click = (args: object) => ({
      apiName: 'click',
      arguments: JSON.stringify(args),
      identifier: 'desktop',
    });

    // Jitter within one 32px bucket shares a signature.
    expect(hashCallSignature(click({ x: 512, y: 300 }))).toBe(
      hashCallSignature(click({ x: 518, y: 303 })),
    );
    expect(hashCallSignature(click({ coordinate: [512, 300] }))).toBe(
      hashCallSignature(click({ coordinate: [518, 303] })),
    );

    // Distant UI targets remain distinct.
    expect(hashCallSignature(click({ x: 100, y: 100 }))).not.toBe(
      hashCallSignature(click({ x: 600, y: 400 })),
    );

    // Signed relative deltas preserve direction so small opposite scrolls never collapse.
    const scroll = (args: object) => ({
      apiName: 'scroll',
      arguments: JSON.stringify(args),
      identifier: 'desktop',
    });
    expect(hashCallSignature(scroll({ deltaY: 12 }))).not.toBe(
      hashCallSignature(scroll({ deltaY: -12 })),
    );
    expect(hashCallSignature(scroll({ deltaY: 12 }))).not.toBe(
      hashCallSignature(scroll({ deltaY: 0 })),
    );
    expect(hashCallSignature(scroll({ dy: 600 }))).toBe(hashCallSignature(scroll({ dy: 595 })));

    // File/attachment paging keys are never quantized.
    const read = (offset: number) => ({
      apiName: 'readAttachment',
      arguments: JSON.stringify({ fileId: 'file_1', limit: 200, offset }),
      identifier: 'attachments',
    });
    expect(hashCallSignature(read(0))).not.toBe(hashCallSignature(read(1)));
  });

  it('drops pure internal rationale aliases without stripping content fields on non-command tools', () => {
    const edit = (args: object) => ({
      apiName: 'editFile',
      arguments: JSON.stringify(args),
      identifier: 'fs',
    });

    expect(hashCallSignature(edit({ path: 'a.ts', thought: 'try 1' }))).toBe(
      hashCallSignature(edit({ path: 'a.ts', rationale: 'try 2' })),
    );

    // `description` and `reasoning` stay meaningful when no command key is present.
    expect(hashCallSignature(edit({ description: 'part 1', path: 'a.ts' }))).not.toBe(
      hashCallSignature(edit({ description: 'part 2', path: 'a.ts' })),
    );
    expect(hashCallSignature(edit({ path: 'a.ts', reasoning: 'verdict A' }))).not.toBe(
      hashCallSignature(edit({ path: 'a.ts', reasoning: 'verdict B' })),
    );
  });

  it('identifies active job polling outputs so early soft guidance stays silent on legitimate polling', () => {
    expect(isPollingProgressResult('{"jobId":"1","status":"running"}')).toBe(true);
    expect(isPollingProgressResult('{"state":"in_progress"}')).toBe(true);
    expect(isPollingProgressResult('Job is still running, check again later.')).toBe(true);
    expect(isPollingProgressResult('Status: queued')).toBe(true);
    expect(isPollingProgressResult('const value = 42;')).toBe(false);
    expect(isPollingProgressResult('Already active: lobe-web-browsing')).toBe(false);
  });

  it('renders pendingGuidance as a virtual_tail additional context fragment', () => {
    expect(buildRepeatGuardAdditionalContext(undefined)).toBeUndefined();
    expect(buildRepeatGuardAdditionalContext({ counts: {} })).toBeUndefined();

    expect(
      buildRepeatGuardAdditionalContext({
        counts: {},
        pendingGuidance: {
          kind: 'error_streak',
          message: '[Repeated failure] editFile failed 3 times.',
          toolName: 'editFile',
        },
      }),
    ).toEqual({
      content: {
        text: '[Repeated failure] editFile failed 3 times.',
        type: 'text',
      },
      placement: 'virtual_tail',
      presentation: 'message',
      wrapper: {
        attributes: {
          kind: 'error_streak',
          tool: 'editFile',
        },
        tag: 'tool_loop_guard',
      },
    });
  });

  it('finds the offending repeated call rather than an innocent sibling in the batch', () => {
    const innocent: ChatToolPayload = {
      apiName: 'readFile',
      arguments: '{"path":"a.ts"}',
      id: 'call-a',
      identifier: 'fs',
      type: 'builtin',
    };
    const offender: ChatToolPayload = {
      apiName: 'inject',
      arguments: '{"jobId":"1"}',
      id: 'call-b',
      identifier: 'credentials',
      type: 'builtin',
    };
    let guard: ReturnType<typeof updateToolCallRepeatGuard> | undefined;
    for (let i = 0; i < TOOL_CALL_REPEAT_LIMIT - 1; i++) {
      guard = updateToolCallRepeatGuard(guard, [offender]);
    }
    guard = updateToolCallRepeatGuard(guard, [innocent, offender]);

    expect(findRepeatedToolCall(guard, [innocent, offender])).toEqual(offender);
  });

  it('quantizes CLI-style argv GUI coordinates and flags while keeping distant regions distinct', () => {
    const cu = (argv: string[], reasoning = 'click'): ChatToolPayload => ({
      apiName: 'runCommand',
      arguments: JSON.stringify({ argv, reasoning }),
      id: 'c1',
      identifier: 'lobe-computer-use',
      type: 'builtin',
    });

    // Positional coordinates after input.clickPoint within one 32px bucket match.
    expect(
      hashCallSignature(
        cu(
          ['invoke', 'input.clickPoint', '128', '983', '--target', 'window:1', '--button', 'right'],
          'try 1',
        ),
      ),
    ).toBe(
      hashCallSignature(
        cu(
          ['invoke', 'input.clickPoint', '138', '982', '--target', 'window:1', '--button', 'right'],
          'try 2',
        ),
      ),
    );

    // Distant click coordinates stay distinct.
    expect(
      hashCallSignature(cu(['invoke', 'input.clickPoint', '128', '983', '--target', 'window:1'])),
    ).not.toBe(
      hashCallSignature(cu(['invoke', 'input.clickPoint', '1590', '538', '--target', 'window:1'])),
    );

    // Named coordinate flags (--x / --y and --x=...) quantize into 32px buckets.
    expect(
      hashCallSignature(cu(['invoke', 'display.captureRegion', '--x', '124', '--y', '972'])),
    ).toBe(hashCallSignature(cu(['invoke', 'display.captureRegion', '--x', '130', '--y', '970'])));
    expect(hashCallSignature(cu(['invoke', 'display.captureRegion', '--x=124', '--y=972']))).toBe(
      hashCallSignature(cu(['invoke', 'display.captureRegion', '--x=130', '--y=970'])),
    );

    // Scroll deltas preserve direction sign.
    expect(hashCallSignature(cu(['invoke', 'input.scroll', '0', '12']))).not.toBe(
      hashCallSignature(cu(['invoke', 'input.scroll', '0', '-12'])),
    );
  });

  it('normalizes echoed GUI telemetry and coordinates in result hashes without merging distinct window states', () => {
    const mkResult = (overrides: {
      argv: string[];
      focused?: boolean;
      runId: string;
      stackIndex?: number;
      title?: string;
      x: number;
      y: number;
    }) =>
      JSON.stringify({
        argv: overrides.argv,
        exitCode: 0,
        output: {
          command_id: 'input.clickPoint',
          result: {
            requested_point: { x: overrides.x, y: overrides.y },
            screen_point: { x: overrides.x, y: overrides.y },
            window: {
              state: {
                is_focused: overrides.focused ?? false,
                stack_index: overrides.stackIndex ?? 4,
              },
              title: overrides.title ?? 'Terminal',
            },
          },
          run_id: overrides.runId,
          status: 'completed',
        },
      });

    const a = mkResult({
      argv: ['invoke', 'input.clickPoint', '128', '983', '--target', 'window:1'],
      runId: '11111111-1111-4111-8111-111111111111',
      stackIndex: 4,
      x: 128,
      y: 983,
    });
    const b = mkResult({
      argv: ['invoke', 'input.clickPoint', '135', '982', '--target', 'window:1'],
      runId: '22222222-2222-4222-8222-222222222222',
      stackIndex: 5,
      x: 135,
      y: 982,
    });
    const focused = mkResult({
      argv: ['invoke', 'input.clickPoint', '135', '982', '--target', 'window:1'],
      focused: true,
      runId: '33333333-3333-4333-8333-333333333333',
      x: 135,
      y: 982,
    });

    expect(hashResultContent(a, [])).toBe(hashResultContent(b, []));
    expect(hashResultContent(a, [])).not.toBe(hashResultContent(focused, []));
    // Distinct screenshot image URLs stay distinct even when JSON text matches.
    expect(hashResultContent(a, ['https://cdn.example/img1.png'])).not.toBe(
      hashResultContent(b, ['https://cdn.example/img2.png']),
    );
  });

  it('normalizes optimistic-lock revision on write payloads while preserving revision on read calls', () => {
    const writeCall = (revision: number): ChatToolPayload => ({
      apiName: 'updateArtboard',
      arguments: JSON.stringify({
        id: 'art_1',
        ops: [
          {
            id: 'b1',
            patch: { source: { kind: 'file', path: 'pages/a.html' } },
            type: 'updateBoard',
          },
        ],
        revision,
      }),
      id: `u-${revision}`,
      identifier: 'builtin-artboard',
      type: 'builtin',
    });

    expect(hashCallSignature(writeCall(6))).toBe(hashCallSignature(writeCall(7)));
    expect(
      hashResultContent(
        'Updated artboard art_1 · revision 7 · 1 groups · 1 boards. Changed: b1.',
        [],
      ),
    ).toBe(
      hashResultContent(
        'Updated artboard art_1 · revision 8 · 1 groups · 1 boards. Changed: b1.',
        [],
      ),
    );

    const readCall = (revision: number): ChatToolPayload => ({
      apiName: 'readRevision',
      arguments: JSON.stringify({ id: 'doc_1', revision }),
      id: `r-${revision}`,
      identifier: 'docs',
      type: 'builtin',
    });
    expect(hashCallSignature(readCall(1))).not.toBe(hashCallSignature(readCall(2)));
  });
});
