/**
 * Pure metric math for the gateway-mode Claude Code latency bench.
 *
 * A turn is recorded as a list of client-side marks (ms since the turn's
 * `send`) plus every gateway event with its local receive time. Everything
 * here is deterministic so the derivation is unit-tested without a live run.
 */
import type { CcMarks } from './ccTrace';

/** One gateway frame as the bench client received it. */
export interface ReceivedEvent {
  /** Local receive time, ms since the turn's send. */
  at: number;
  /** `chunkType` for `stream_chunk`, `phase` for `step_complete`. */
  detail?: string;
  /**
   * Whether a `message_patch` upserts any text, reasoning or tool call, i.e.
   * something a reader sees. A patch that only moves a row (status, metadata)
   * carries none.
   */
  patchedContent?: boolean;
  /** Ids of the messages a `message_patch` upserts. */
  patchedMessageIds?: string[];
  /** Server-side emit time (epoch ms), when the frame carries one. */
  serverTimestamp?: number;
  type: string;
}

export type ScenarioName =
  | 'approve'
  | 'followUp'
  | 'hello'
  | 'image'
  | 'long'
  | 'prewarmFollowUp'
  | 'prewarmHello'
  | 'reject';

export interface TurnRecord {
  /** The tool row the approval card resolved; its own update is not the agent continuing. */
  approvalToolMessageId?: string;
  /**
   * Claude Code's own marks from the device shim (`ccTrace.ts`), on this
   * record's clock. Absent when the device runs no shim, e.g. a remote one.
   */
  cc?: CcMarks;
  /** Claude Code's main-agent answer texts from the same shim trace, one per message. */
  ccTexts?: string[];
  events: ReceivedEvent[];
  /** Client marks in ms since send: `ack`, `approvalCard`, `resolveSent`, `resolveAck`. */
  marks: Partial<Record<ClientMark, number>>;
  operationId?: string;
  scenario: ScenarioName;
  /** Wall-clock send time (epoch ms), to line the turn up with device or server logs. */
  sentAtEpoch?: number;
  topicId?: string;
}

export type ClientMark = 'ack' | 'approvalCard' | 'resolveAck' | 'resolveSent';

/**
 * Metrics per turn, all ms since the user pressed send unless named `…AfterResolve`.
 *
 * - `ack`: `execAgent` answered (the composer leaves its sending state).
 * - `init`: `agent_runtime_init` arrived; the server finished dispatching.
 * - `deviceFirstEvent`: the first frame produced on the device (the CLI wrapper
 *   started Claude Code and the event made it back through ingest).
 * - `firstOutput`: the first visible output — text, reasoning, or a tool call.
 * - `visibleEnd`: `visible_output_end`; the Web composer stops showing the
 *   run as busy and accepts the next message.
 * - `end`: `agent_runtime_end`; the server has settled the run (works,
 *   lifecycle hooks, queued follow-ups start here).
 * - `approvalEvent`: the approval request frame.
 * - `approvalRowReadable`: the moment the bench client could read the tool row
 *   the approval card renders from, through the API. It is not the time the
 *   card paints in a browser.
 *
 * After the approve/reject click (`resolveSent`), three separate metrics,
 * because the first one that moves is the tool card, not Claude Code's words:
 *
 * - `toolResultAfterResolve`: the tool result frame (`tool_result` /
 *   `tool_end`), i.e. the tool card flips to approved/denied.
 * - `nextTextAfterResolve`: the next assistant text or reasoning, i.e. what
 *   Claude Code says after the answer. Left out when the turn has none (a
 *   reject usually ends without any), never filled with the tool echo.
 * - `turnEndAfterResolve`: `agent_runtime_end`; what matters when there is
 *   no assistant text, as on reject.
 *
 * With the device shim (`ccShim/`), segments that split a turn into Claude
 * Code's own time (`cc*Model*`, `ccBoot`) and the pipeline's (the rest). They
 * are durations, not times since send, except `ccSpawnAt`; all are left out
 * when the device ran no shim.
 *
 * - `ccSpawnAt`: send → Claude Code's process runs (server dispatch, device
 *   gateway, `lh hetero exec` start-up).
 * - `ccBoot`: spawn → Claude Code's `init` (its hooks and MCP servers).
 * - `ccModelFirstOutput`: `init` → Claude Code streams its first output.
 * - `ccFirstOutputToWeb`: that output → the Web's `firstOutput`.
 * - `ccAskToWebApproval`: Claude Code's permission request → the approval frame.
 * - `ccResolveToToolResult`: the click → Claude Code reports the tool result
 *   (server → device → Claude Code, plus running the tool).
 * - `ccModelAfterTool`: that tool result → Claude Code's next text or reasoning.
 * - `ccNextTextToWeb`: that output → the Web's next text. With the two above it
 *   adds up to `nextTextAfterResolve`.
 * - `ccToolResultToResult`: tool result → Claude Code's closing `result`
 *   (on reject, how long it takes to wind down).
 * - `ccResultToWebEnd`: that `result` → `agent_runtime_end` (finish upload).
 */
export interface TurnMetrics {
  ack?: number;
  approvalEvent?: number;
  approvalRowReadable?: number;
  ccAskToWebApproval?: number;
  ccBoot?: number;
  ccFirstOutputToWeb?: number;
  ccModelAfterTool?: number;
  ccModelFirstOutput?: number;
  ccNextTextToWeb?: number;
  ccResolveToToolResult?: number;
  ccResultToWebEnd?: number;
  ccSpawnAt?: number;
  ccToolResultToResult?: number;
  deviceFirstEvent?: number;
  end?: number;
  firstOutput?: number;
  init?: number;
  nextTextAfterResolve?: number;
  toolResultAfterResolve?: number;
  turnEndAfterResolve?: number;
  visibleEnd?: number;
}

export type MetricName = keyof TurnMetrics;

/** Frames the server emits on its own before the device produces anything. */
const SERVER_ONLY_TYPES = new Set(['agent_runtime_init', 'step_start', 'notify_update']);

/** Frames that put something new in front of the reader. */
export const isOutputEvent = (event: ReceivedEvent): boolean => {
  if (event.type === 'tool_start' || event.type === 'tool_end') return true;
  if (event.type === 'stream_chunk')
    return (
      event.detail === 'text' || event.detail === 'reasoning' || event.detail === 'tools_calling'
    );
  // Protocol v2 delivers message content as revisions instead of chunks. A
  // patch counts only when it names the messages it touches and carries
  // something to read: an empty or unidentified one is bookkeeping.
  return event.type === 'message_patch' && isContentPatch(event);
};

const isContentPatch = (event: ReceivedEvent): boolean =>
  !!event.patchedMessageIds?.length && event.patchedContent === true;

const firstAt = (events: ReceivedEvent[], match: (event: ReceivedEvent) => boolean) =>
  events.find(match)?.at;

export const deriveTurnMetrics = (turn: TurnRecord): TurnMetrics => {
  const { events, marks } = turn;
  const metrics: TurnMetrics = {
    ack: marks.ack,
    approvalEvent: firstAt(events, (e) => e.type === 'agent_intervention_request'),
    approvalRowReadable: marks.approvalCard,
    deviceFirstEvent: firstAt(events, (e) => !SERVER_ONLY_TYPES.has(e.type)),
    end: firstAt(events, (e) => e.type === 'agent_runtime_end'),
    firstOutput: firstAt(events, isOutputEvent),
    init: firstAt(events, (e) => e.type === 'agent_runtime_init'),
    visibleEnd: firstAt(events, (e) => e.type === 'visible_output_end'),
  };

  if (marks.resolveSent !== undefined) {
    const resolvedAt = marks.resolveSent;
    const afterResolve = (match: (event: ReceivedEvent) => boolean) => {
      const at = firstAt(events, (e) => e.at >= resolvedAt && match(e));
      return at === undefined ? undefined : at - resolvedAt;
    };
    const toolRowId = turn.approvalToolMessageId;
    // A protocol v2 patch that only updates the resolved tool row echoes the
    // click; any other patch carries the agent's own content. Tool frames
    // (`tool_start` / `tool_end`) and `tools_calling` chunks are the tool's
    // doing, not Claude Code's words, so only text and reasoning count.
    const isAssistantContent = (e: ReceivedEvent) => {
      if (e.type === 'stream_chunk') return e.detail === 'text' || e.detail === 'reasoning';
      if (e.type !== 'message_patch' || !isContentPatch(e)) return false;
      return !(toolRowId && e.patchedMessageIds!.every((id) => id === toolRowId));
    };

    metrics.toolResultAfterResolve = afterResolve(
      (e) => e.type === 'tool_result' || e.type === 'tool_end',
    );
    metrics.nextTextAfterResolve = afterResolve(isAssistantContent);
    metrics.turnEndAfterResolve = afterResolve((e) => e.type === 'agent_runtime_end');
  }

  if (turn.cc) Object.assign(metrics, deriveCcSegments(turn.cc, metrics, marks.resolveSent));
  return metrics;
};

/** `to - from`, or `undefined` unless both happened. */
const span = (from: number | undefined, to: number | undefined) =>
  from === undefined || to === undefined ? undefined : to - from;

/** The `cc*` segments of `TurnMetrics`, from the shim's marks and the Web's. */
const deriveCcSegments = (
  cc: CcMarks,
  web: TurnMetrics,
  resolveSent: number | undefined,
): Partial<TurnMetrics> => {
  const ready = cc.init ?? cc.firstLine;
  const webNextText =
    resolveSent === undefined || web.nextTextAfterResolve === undefined
      ? undefined
      : resolveSent + web.nextTextAfterResolve;
  const segments: Partial<TurnMetrics> = {
    ccAskToWebApproval: span(cc.ask, web.approvalEvent),
    ccBoot: span(cc.spawn, ready),
    ccFirstOutputToWeb: span(cc.firstOutput, web.firstOutput),
    ccModelAfterTool: span(cc.toolResult, cc.nextText),
    ccModelFirstOutput: span(ready, cc.firstOutput),
    ccNextTextToWeb: span(cc.nextText, webNextText),
    ccResolveToToolResult: span(resolveSent, cc.toolResult),
    ccResultToWebEnd: span(cc.result, web.end),
    ccSpawnAt: cc.spawn,
    ccToolResultToResult: span(cc.toolResult, cc.result),
  };
  return Object.fromEntries(
    Object.entries(segments).filter(([, value]) => value !== undefined),
  ) as Partial<TurnMetrics>;
};

/** Nearest-rank percentile; `undefined` for an empty sample. */
export const percentile = (values: number[], p: number): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
};

export interface MetricSummary {
  max: number;
  min: number;
  n: number;
  p50: number;
  p90: number;
}

export const summarize = (values: number[]): MetricSummary | undefined => {
  if (values.length === 0) return undefined;
  return {
    max: Math.max(...values),
    min: Math.min(...values),
    n: values.length,
    p50: percentile(values, 50)!,
    p90: percentile(values, 90)!,
  };
};

export type ScenarioSummary = Partial<Record<MetricName, MetricSummary>>;

export const summarizeScenario = (turns: TurnMetrics[]): ScenarioSummary => {
  const names = new Set(turns.flatMap((turn) => Object.keys(turn) as MetricName[]));
  const summary: ScenarioSummary = {};
  for (const name of names) {
    const values = turns
      .map((turn) => turn[name])
      .filter((value): value is number => typeof value === 'number');
    const stats = summarize(values);
    if (stats) summary[name] = stats;
  }
  return summary;
};

/** Ceilings on the p50 of a metric; unlisted metrics are reported, not gated. */
export type ScenarioBudget = Partial<Record<MetricName, number>>;

export interface BudgetViolation {
  /** The p50, or `undefined` when no turn produced the metric. */
  actual: number | undefined;
  budget: number;
  metric: MetricName;
  /** Turns that produced the metric; fewer than the turns run is a violation too. */
  samples: number;
  scenario: ScenarioName;
}

/**
 * Gate every scenario that ran. A budgeted metric that some turn never
 * produced (no output, the card never showed) fails the gate as well, so a
 * run cannot pass on the turns that happened to work.
 */
export const checkBudgets = (
  summaries: Partial<Record<ScenarioName, ScenarioSummary>>,
  budgets: Partial<Record<ScenarioName, ScenarioBudget>>,
  turnsPerScenario: number,
): BudgetViolation[] => {
  const violations: BudgetViolation[] = [];
  for (const [scenario, budget] of Object.entries(budgets) as [ScenarioName, ScenarioBudget][]) {
    const summary = summaries[scenario];
    if (!summary) continue;
    for (const [metric, ceiling] of Object.entries(budget) as [MetricName, number][]) {
      const stats = summary[metric];
      const samples = stats?.n ?? 0;
      if (!stats || samples < turnsPerScenario || stats.p50 > ceiling)
        violations.push({ actual: stats?.p50, budget: ceiling, metric, samples, scenario });
    }
  }
  return violations;
};
