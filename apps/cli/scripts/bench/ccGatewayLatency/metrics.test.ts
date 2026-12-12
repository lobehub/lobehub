import { describe, expect, it } from 'vitest';

import {
  checkBudgets,
  deriveTurnMetrics,
  isOutputEvent,
  percentile,
  summarize,
  summarizeScenario,
  type TurnRecord,
} from './metrics';

const turn = (partial: Partial<TurnRecord>): TurnRecord => ({
  events: [],
  marks: {},
  scenario: 'hello',
  ...partial,
});

describe('isOutputEvent', () => {
  it('counts visible content and tool activity', () => {
    expect(isOutputEvent({ at: 0, detail: 'text', type: 'stream_chunk' })).toBe(true);
    expect(isOutputEvent({ at: 0, detail: 'reasoning', type: 'stream_chunk' })).toBe(true);
    expect(isOutputEvent({ at: 0, detail: 'tools_calling', type: 'stream_chunk' })).toBe(true);
    expect(isOutputEvent({ at: 0, type: 'tool_start' })).toBe(true);
    expect(isOutputEvent({ at: 0, type: 'tool_end' })).toBe(true);
  });

  it('counts a message patch only when it names messages and carries something to read', () => {
    const patch = { at: 0, type: 'message_patch' };
    expect(isOutputEvent({ ...patch, patchedContent: true, patchedMessageIds: ['m'] })).toBe(true);
    expect(isOutputEvent({ ...patch, patchedContent: true, patchedMessageIds: [] })).toBe(false);
    expect(isOutputEvent({ ...patch, patchedContent: true })).toBe(false);
    expect(isOutputEvent({ ...patch, patchedMessageIds: ['m'] })).toBe(false);
    expect(isOutputEvent({ ...patch, patchedContent: false, patchedMessageIds: ['m'] })).toBe(
      false,
    );
  });

  it('ignores bookkeeping frames', () => {
    expect(isOutputEvent({ at: 0, type: 'stream_start' })).toBe(false);
    expect(isOutputEvent({ at: 0, detail: 'permission_mode', type: 'step_complete' })).toBe(false);
    expect(isOutputEvent({ at: 0, detail: 'other', type: 'stream_chunk' })).toBe(false);
  });
});

describe('deriveTurnMetrics', () => {
  it('splits a hello turn into dispatch, device, output and end', () => {
    const metrics = deriveTurnMetrics(
      turn({
        events: [
          { at: 1700, type: 'agent_runtime_init' },
          { at: 5400, detail: 'permission_mode', type: 'step_complete' },
          { at: 5420, type: 'stream_start' },
          { at: 9300, detail: 'text', type: 'stream_chunk' },
          { at: 9500, type: 'visible_output_end' },
          { at: 12_700, type: 'agent_runtime_end' },
        ],
        marks: { ack: 1300 },
      }),
    );

    expect(metrics).toEqual({
      ack: 1300,
      approvalEvent: undefined,
      approvalRowReadable: undefined,
      deviceFirstEvent: 5400,
      end: 12_700,
      firstOutput: 9300,
      init: 1700,
      visibleEnd: 9500,
    });
  });

  it('separates the tool result, the next text and the turn end after the click', () => {
    const metrics = deriveTurnMetrics(
      turn({
        events: [
          { at: 10_300, detail: 'tools_calling', type: 'stream_chunk' },
          { at: 10_340, type: 'agent_intervention_request' },
          { at: 11_400, type: 'agent_intervention_response' },
          { at: 11_000, type: 'tool_result' },
          { at: 11_000, type: 'tool_end' },
          { at: 12_300, detail: 'text', type: 'stream_chunk' },
          { at: 13_000, type: 'agent_runtime_end' },
        ],
        marks: { approvalCard: 10_760, resolveSent: 10_760 },
        scenario: 'approve',
      }),
    );

    expect(metrics.approvalEvent).toBe(10_340);
    expect(metrics.approvalRowReadable).toBe(10_760);
    expect(metrics.toolResultAfterResolve).toBe(240);
    expect(metrics.nextTextAfterResolve).toBe(12_300 - 10_760);
    expect(metrics.turnEndAfterResolve).toBe(13_000 - 10_760);
  });

  // A reject ends without assistant text; the tool echo must not stand in for it.
  it('leaves the text metric out when a reject only echoes the tool', () => {
    const metrics = deriveTurnMetrics(
      turn({
        events: [
          { at: 11_000, type: 'tool_result' },
          { at: 11_000, type: 'tool_end' },
          { at: 11_100, detail: 'result_usage', type: 'step_complete' },
          { at: 11_150, type: 'agent_runtime_end' },
        ],
        marks: { resolveSent: 10_760 },
        scenario: 'reject',
      }),
    );

    expect(metrics.toolResultAfterResolve).toBe(240);
    expect(metrics.nextTextAfterResolve).toBeUndefined();
    expect(metrics.turnEndAfterResolve).toBe(390);
  });

  // Protocol v2 delivers both the resolved tool row and the agent's next
  // content as patches: only the first is the click's echo.
  it('skips the patch echoing the resolved tool row, not the assistant patch after it', () => {
    const metrics = deriveTurnMetrics(
      turn({
        approvalToolMessageId: 'msg_tool',
        events: [
          { at: 10_340, type: 'agent_intervention_request' },
          { at: 11_450, patchedMessageIds: ['msg_tool'], type: 'message_patch' },
          {
            at: 12_100,
            patchedContent: true,
            patchedMessageIds: ['msg_assistant'],
            type: 'message_patch',
          },
          { at: 13_900, type: 'tool_end' },
        ],
        marks: { resolveSent: 10_760 },
        scenario: 'approve',
      }),
    );

    expect(metrics.nextTextAfterResolve).toBe(12_100 - 10_760);
  });

  it('counts a continuation that arrives only as patches', () => {
    const metrics = deriveTurnMetrics(
      turn({
        approvalToolMessageId: 'msg_tool',
        events: [
          { at: 11_450, patchedMessageIds: ['msg_tool'], type: 'message_patch' },
          {
            at: 12_100,
            patchedContent: true,
            patchedMessageIds: ['msg_tool', 'msg_assistant'],
            type: 'message_patch',
          },
        ],
        marks: { resolveSent: 10_760 },
        scenario: 'approve',
      }),
    );

    expect(metrics.nextTextAfterResolve).toBe(12_100 - 10_760);
  });

  it('does not take a contentless or unidentified patch for the agent continuing', () => {
    const metrics = deriveTurnMetrics(
      turn({
        approvalToolMessageId: 'msg_tool',
        events: [
          { at: 11_000, patchedMessageIds: [], type: 'message_patch' },
          { at: 11_100, patchedContent: true, type: 'message_patch' },
          { at: 11_450, patchedMessageIds: ['msg_status'], type: 'message_patch' },
        ],
        marks: { resolveSent: 10_760 },
        scenario: 'approve',
      }),
    );

    expect(metrics.nextTextAfterResolve).toBeUndefined();
  });

  it('leaves the resolve metrics out when the turn never asked', () => {
    const metrics = deriveTurnMetrics(turn({}));
    expect(metrics.nextTextAfterResolve).toBeUndefined();
    expect(metrics.toolResultAfterResolve).toBeUndefined();
    expect(metrics.turnEndAfterResolve).toBeUndefined();
  });
});

describe('deriveTurnMetrics with Claude Code marks', () => {
  it("splits a hello turn into Claude Code's time and the pipeline's", () => {
    const metrics = deriveTurnMetrics(
      turn({
        cc: { firstLine: 4500, firstOutput: 7200, init: 4900, result: 7600, spawn: 4100 },
        events: [
          { at: 9300, detail: 'text', type: 'stream_chunk' },
          { at: 12_700, type: 'agent_runtime_end' },
        ],
      }),
    );
    expect(metrics).toMatchObject({
      ccBoot: 800,
      ccFirstOutputToWeb: 2100,
      ccModelFirstOutput: 2300,
      ccResultToWebEnd: 5100,
      ccSpawnAt: 4100,
      firstOutput: 9300,
    });
  });

  it('splits the time after the click so the parts add up to nextTextAfterResolve', () => {
    const metrics = deriveTurnMetrics(
      turn({
        cc: { ask: 10_100, nextText: 12_000, result: 12_600, spawn: 4000, toolResult: 10_950 },
        events: [
          { at: 10_340, type: 'agent_intervention_request' },
          { at: 12_300, detail: 'text', type: 'stream_chunk' },
          { at: 13_000, type: 'agent_runtime_end' },
        ],
        marks: { resolveSent: 10_760 },
        scenario: 'approve',
      }),
    );
    expect(metrics).toMatchObject({
      ccAskToWebApproval: 240,
      ccModelAfterTool: 1050,
      ccNextTextToWeb: 300,
      ccResolveToToolResult: 190,
      ccToolResultToResult: 1650,
    });
    expect(
      metrics.ccResolveToToolResult! + metrics.ccModelAfterTool! + metrics.ccNextTextToWeb!,
    ).toBe(metrics.nextTextAfterResolve);
  });

  it('adds no cc segments without a shim trace, and only those whose marks exist', () => {
    const bare = deriveTurnMetrics(
      turn({ events: [{ at: 9300, detail: 'text', type: 'stream_chunk' }] }),
    );
    expect(Object.keys(bare).filter((name) => name.startsWith('cc'))).toEqual([]);

    const partial = deriveTurnMetrics(turn({ cc: { spawn: 4100 } }));
    expect(Object.keys(partial).filter((name) => name.startsWith('cc'))).toEqual(['ccSpawnAt']);
  });
});

describe('percentile and summaries', () => {
  it('uses nearest rank', () => {
    expect(percentile([], 50)).toBeUndefined();
    expect(percentile([5], 90)).toBe(5);
    expect(percentile([4, 1, 3, 2], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
  });

  it('summarizes each metric over the turns that have it', () => {
    expect(summarize([3, 1, 2])).toEqual({ max: 3, min: 1, n: 3, p50: 2, p90: 3 });
    const summary = summarizeScenario([{ firstOutput: 100 }, { firstOutput: 300, init: 50 }]);
    expect(summary.firstOutput).toMatchObject({ n: 2, p50: 100 });
    expect(summary.init).toMatchObject({ n: 1, p50: 50 });
  });
});

describe('checkBudgets', () => {
  it('reports only p50 values over their ceiling', () => {
    const violations = checkBudgets(
      {
        hello: {
          firstOutput: { max: 0, min: 0, n: 3, p50: 9000, p90: 9500 },
          init: { max: 0, min: 0, n: 3, p50: 1000, p90: 4000 },
        },
      },
      { hello: { firstOutput: 8000, init: 2000 }, image: { firstOutput: 1 } },
      3,
    );

    expect(violations).toEqual([
      { actual: 9000, budget: 8000, metric: 'firstOutput', samples: 3, scenario: 'hello' },
    ]);
  });

  it('fails a budgeted metric that some turns never produced', () => {
    const violations = checkBudgets(
      {
        approve: { ack: { max: 0, min: 0, n: 3, p50: 1500, p90: 1600 } },
        hello: { firstOutput: { max: 0, min: 0, n: 1, p50: 5000, p90: 5000 } },
      },
      { approve: { ack: 3000, approvalEvent: 13_000 }, hello: { firstOutput: 11_000 } },
      3,
    );

    expect(violations).toEqual([
      {
        actual: undefined,
        budget: 13_000,
        metric: 'approvalEvent',
        samples: 0,
        scenario: 'approve',
      },
      { actual: 5000, budget: 11_000, metric: 'firstOutput', samples: 1, scenario: 'hello' },
    ]);
  });
});
