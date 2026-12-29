import type { ChatToolPayload, RuntimeAdditionalContextFragment } from '@lobechat/types';

import type { AgentState, ToolCallRepeatGuidance } from '../types';
import { selectEffectiveToolManifestMap } from './operationToolSet';

/**
 * Consecutive identical calls allowed before the turn is stopped. High enough
 * that legitimate fixed-argument polling loops (e.g. an MCP job-status check
 * repeated until the job finishes) don't get cut off, while a model stuck
 * replaying the same call forever is still caught.
 */
export const TOOL_CALL_REPEAT_LIMIT = 20;

/**
 * Tool calls one LLM turn may request before the turn is stopped without
 * running any of them. A model that has lost the thread can fill its whole
 * output budget with tool calls (MiMo V2.6 Flash emitted 4,383 in one turn,
 * 131k tokens, mostly varied arguments); every one of those would otherwise
 * be dispatched to a real service. Legitimate fan-out stays far below this.
 */
export const TOOL_CALL_BURST_LIMIT = 50;

/**
 * Consecutive LLM turns that may ask for an API past its
 * `maxCallsPerOperation` budget, each answered with a rejected tool result,
 * before the run is stopped. The rejection exists so the model can answer with
 * what it already retrieved; one that keeps asking turn after turn is stuck.
 */
export const TOOL_CALL_BUDGET_FEEDBACK_LIMIT = 2;
export const TOOL_CALL_BUDGET_REASON = 'tool_call_budget_exceeded';

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nestedValue]) => [key, canonicalize(nestedValue)]),
    );
  }

  return value;
};

const normalizeArguments = (argumentsValue: string) => {
  try {
    return JSON.stringify(canonicalize(JSON.parse(argumentsValue)));
  } catch {
    return argumentsValue.trim();
  }
};

const getToolCallSignature = ({
  apiName,
  arguments: argumentsValue,
  identifier,
}: ChatToolPayload) => JSON.stringify([identifier, apiName, normalizeArguments(argumentsValue)]);

export const updateToolCallRepeatGuard = (
  previousGuard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
) => {
  if (toolsCalling.length === 0) return { counts: {} };

  const previousCounts = previousGuard?.counts ?? {};
  const counts: Record<string, number> = {};

  for (const toolCalling of toolsCalling) {
    const signature = getToolCallSignature(toolCalling);
    // Copies of one call inside a single turn count like consecutive turns:
    // a model that asks for the same call hundreds of times in one response is
    // as stuck as one that asks once per turn, and counting per turn let the
    // whole batch through to the tools.
    counts[signature] = (counts[signature] ?? previousCounts[signature] ?? 0) + 1;
  }

  return { counts };
};

export const hasRepeatedToolCall = (guard: AgentState['toolCallRepeatGuard']) =>
  Object.values(guard?.counts ?? {}).some((count) => count >= TOOL_CALL_REPEAT_LIMIT);

/** First tool call in `toolsCalling` whose canonical signature reached the repeat limit. */
export const findRepeatedToolCall = (
  guard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
): ChatToolPayload | undefined => {
  const counts = guard?.counts;
  if (!counts) return undefined;
  return toolsCalling.find(
    (tool) => (counts[getToolCallSignature(tool)] ?? 0) >= TOOL_CALL_REPEAT_LIMIT,
  );
};

export const hasToolCallBurst = (toolsCalling: ChatToolPayload[]) =>
  toolsCalling.length > TOOL_CALL_BURST_LIMIT;

const getApiKey = ({ apiName, identifier }: ChatToolPayload) =>
  JSON.stringify([identifier, apiName]);

/**
 * The API's `maxCallsPerOperation`, read from the same effective manifest map
 * executors use so a step-activated tool is budgeted like a static one.
 */
export const getToolCallBudget = (
  toolCalling: ChatToolPayload,
  state: AgentState,
): number | undefined => {
  const apis = selectEffectiveToolManifestMap(state)[toolCalling.identifier]?.api as
    Array<{ maxCallsPerOperation?: number; name?: string }> | undefined;
  const limit = apis?.find((api) => api.name === toolCalling.apiName)?.maxCallsPerOperation;

  return typeof limit === 'number' && limit > 0 ? limit : undefined;
};

/**
 * What the model reads back for a call past the budget. It has to name the way
 * out: a bare "rejected" reads like a transient failure and invites a retry.
 */
export const buildToolCallBudgetContent = (toolCalling: ChatToolPayload, limit: number) =>
  `Tool call rejected: ${toolCalling.apiName} has reached its limit of ${limit} calls in this reply. The call was not executed, and further calls will be rejected too. Do not call it again: answer now with the results you already have, and say plainly if they do not cover the request.`;

/**
 * Count this turn's calls against each API's operation-wide budget.
 *
 * The repeat guard above keys on arguments, so a model that rephrases its
 * query every turn never trips it (500 `searchUserMemory` calls in one reply,
 * each with a new query). The budget ignores arguments and spans the whole
 * operation, and only applies to APIs that declare one, so file reads, shell
 * commands and job polling keep running as often as the task needs.
 */
export const updateToolCallBudget = (state: AgentState, toolsCalling: ChatToolPayload[]) => {
  const previousGuard = state.toolCallRepeatGuard;
  const apiCalls = { ...previousGuard?.apiCalls };
  const overBudgetCalls: Array<{ limit: number; toolCalling: ChatToolPayload }> = [];

  for (const toolCalling of toolsCalling) {
    const limit = getToolCallBudget(toolCalling, state);
    if (limit === undefined) continue;

    const key = getApiKey(toolCalling);
    apiCalls[key] = (apiCalls[key] ?? 0) + 1;
    if (apiCalls[key] > limit) overBudgetCalls.push({ limit, toolCalling });
  }

  return {
    apiCalls,
    overBudgetCalls,
    // Consecutive turns only: a turn that stays within budget (or calls no
    // tools) means the model took the feedback, so the count starts over.
    overBudgetRounds: overBudgetCalls.length > 0 ? (previousGuard?.overBudgetRounds ?? 0) + 1 : 0,
  };
};

/**
 * Unchanged repeats a call may make before it is answered with a rejected tool
 * result instead of being run. Matches {@link TOOL_CALL_REPEAT_LIMIT}: a call
 * that has come back with the same result this many times while nothing else
 * changed has nothing left to tell the model.
 */
export const TOOL_CALL_STALE_LIMIT = TOOL_CALL_REPEAT_LIMIT;

/**
 * Unchanged stale-repeat milestones (`stale` count before the current call, so
 * 2/5/9 correspond to the 3rd/6th/10th identical result) at which non-blocking
 * soft guidance is surfaced via `virtual_tail` additional context so the model
 * can break out of a dead loop early without rejecting legitimate calls or
 * breaking polling.
 */
export const TOOL_CALL_STALE_GUIDANCE_MILESTONES = new Set([2, 5, 9]);

/** Different results remembered per call, the latest ones; the state is saved every step. */
const MAX_SEEN_RESULTS = 20;

/** Spatial quantization bucket (px) for GUI coordinate jitter normalization. */
const GUI_COORDINATE_BUCKET_PX = 32;

/** cyrb53: a fast 53-bit string hash, so state keeps short keys, not arguments. */
const hashString = (value: string) => {
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2_654_435_761);
    h2 = Math.imul(h2 ^ code, 1_597_334_677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507) ^ Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507) ^ Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);

  return (4_294_967_296 * (2_097_151 & h2) + (h1 >>> 0)).toString(36);
};

/** Arguments that say what a call runs, next to which a label only describes it. */
const EXECUTED_ARGUMENTS = ['argv', 'code', 'command'];
/** What the model writes for the user to read next to a command; it never changes what runs. */
const COMMAND_LABEL_ARGUMENTS = new Set([
  'description',
  'justification',
  'rationale',
  'reasoning',
  'thinking',
  'thought',
]);
/**
 * Pure internal rationale aliases that never carry business payload content on
 * any tool. `description` and `reasoning` stay out of this set because tools
 * like document creation or verification pass real payload text under them.
 */
const UNIVERSAL_META_ARGUMENTS = new Set(['justification', 'rationale', 'thinking', 'thought']);
/**
 * Top-level absolute pixel coordinate keys on desktop/browser GUI tools.
 * Quantizing them into 32px buckets catches coordinate-blindspot jitter (e.g.
 * clicking (512, 300) then (518, 304) on a frozen screen) while keeping distant
 * controls distinct and leaving paging/file keys (`offset`, `limit`, `line`,
 * `page`) completely untouched.
 */
const GUI_ABSOLUTE_COORDINATE_KEYS = new Set([
  'cx',
  'cy',
  'endX',
  'endY',
  'fromX',
  'fromY',
  'startX',
  'startY',
  'toX',
  'toY',
  'x',
  'y',
]);

/**
 * Signed relative scroll/delta keys on GUI tools. Quantized by magnitude with
 * sign preserved so small opposite-direction deltas (`+12` vs `-12`) never
 * collapse to `0`.
 */
const GUI_SIGNED_DELTA_KEYS = new Set(['deltaX', 'deltaY', 'dx', 'dy', 'scrollX', 'scrollY']);

const quantizeCoordinate = (value: number) =>
  Math.round(value / GUI_COORDINATE_BUCKET_PX) * GUI_COORDINATE_BUCKET_PX;

const quantizeSignedDelta = (value: number) => {
  if (value === 0) return 0;
  return (
    Math.sign(value) *
    Math.max(1, Math.round(Math.abs(value) / GUI_COORDINATE_BUCKET_PX)) *
    GUI_COORDINATE_BUCKET_PX
  );
};

/**
 * Normalize arguments for semantic loop fingerprinting:
 * - Drops command labels (`description`, `reasoning`, …) when an executed
 *   command (`argv`, `code`, `command`) is present.
 * - Drops pure internal meta-rationale aliases (`thought`, `rationale`, …).
 * - Quantizes numeric GUI coordinate keys and `[x, y]` coordinate tuples to
 *   coarse buckets so pixel-jitter blindspot loops share one signature.
 */
const normalizeSignatureArguments = (argumentsValue: string) => {
  try {
    const parsed = JSON.parse(argumentsValue);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return argumentsValue;

    const hasCommand = EXECUTED_ARGUMENTS.some((key) => key in parsed);
    const droppedKeys = hasCommand ? COMMAND_LABEL_ARGUMENTS : UNIVERSAL_META_ARGUMENTS;

    const entries: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(parsed)) {
      if (droppedKeys.has(key)) continue;

      if (
        GUI_ABSOLUTE_COORDINATE_KEYS.has(key) &&
        typeof value === 'number' &&
        Number.isFinite(value)
      ) {
        entries.push([key, quantizeCoordinate(value)]);
        continue;
      }

      if (GUI_SIGNED_DELTA_KEYS.has(key) && typeof value === 'number' && Number.isFinite(value)) {
        entries.push([key, quantizeSignedDelta(value)]);
        continue;
      }

      if (
        (key === 'coordinate' || key === 'coordinates' || key === 'point') &&
        Array.isArray(value) &&
        value.length === 2 &&
        typeof value[0] === 'number' &&
        typeof value[1] === 'number' &&
        Number.isFinite(value[0]) &&
        Number.isFinite(value[1])
      ) {
        entries.push([key, [quantizeCoordinate(value[0]), quantizeCoordinate(value[1])]]);
        continue;
      }

      entries.push([key, value]);
    }

    return JSON.stringify(Object.fromEntries(entries));
  } catch {
    return argumentsValue;
  }
};

export const hashCallSignature = (
  toolCalling: Pick<ChatToolPayload, 'apiName' | 'arguments' | 'identifier'>,
) =>
  hashString(
    getToolCallSignature({
      ...toolCalling,
      arguments: normalizeSignatureArguments(toolCalling.arguments),
    } as ChatToolPayload),
  );

/**
 * Image URLs attached to a result (`pluginState.images`). The context engine
 * sends them to the model as image parts, so they are part of what it reads:
 * a browser screenshot returns fixed text with a new image every time.
 */
export const getResultImageUrls = (state: unknown): string[] => {
  const images = (state as { images?: unknown } | undefined)?.images;
  if (!Array.isArray(images)) return [];
  return images.flatMap((image) => (typeof image?.url === 'string' ? [image.url] : []));
};

/**
 * Rounds decimals to one place, so a measurement that wobbles (`0.1625`,
 * `0.1712`) reads as one value. Whole numbers stay as they are: they carry the
 * progress of a job (`epoch 4/100`), which must keep counting as new.
 */
const roundDecimals = (text: string) =>
  text.replaceAll(/(?<![\d.])\d+\.\d{2,}(?![\d.])/g, (value) =>
    String(Math.round(Number(value) * 10) / 10),
  );

export const hashResultContent = (content: unknown, imageUrls: string[]) => {
  const text = roundDecimals(
    typeof content === 'string' ? content : JSON.stringify(content ?? null),
  );
  return hashString(imageUrls.length > 0 ? JSON.stringify([text, imageUrls]) : text);
};

/**
 * Detect tool results that explicitly indicate an active, in-progress async
 * job (e.g. CI run / build / background task polling). Legitimate polling loops
 * still stay bounded by {@link TOOL_CALL_REPEAT_LIMIT} / {@link TOOL_CALL_STALE_LIMIT},
 * but skip early soft-guidance nudges so normal status checks are not disrupted.
 */
const POLLING_STATUS_PATTERN =
  /"(?:status|state|phase)"\s*:\s*"(?:building|in_progress|pending|processing|queued|running|starting|waiting)"|\b(?:in_progress|in progress|still running|status:\s*(?:pending|running|queued|processing|in_progress))\b/i;

export const isPollingProgressResult = (content: unknown): boolean => {
  const text = typeof content === 'string' ? content : JSON.stringify(content ?? '');
  return POLLING_STATUS_PATTERN.test(text);
};

/**
 * Non-blocking soft guidance surfaced when a non-polling call repeats with
 * unchanged output several times in a row while nothing else changed.
 */
export const buildStaleToolGuidance = (
  toolCalling: Pick<ChatToolPayload, 'apiName'>,
  staleCount: number,
): ToolCallRepeatGuidance => ({
  kind: 'stale_result',
  message:
    `[Loop guard] ${toolCalling.apiName} has returned the same unchanged result ${staleCount} times in a row with no new progress. ` +
    'Its output is already in the conversation above. Do not repeat the exact same call or coordinate target; ' +
    'change your parameters (for example offset, path, or target), try a different approach, or answer now with what you have.',
  toolName: toolCalling.apiName,
});

/**
 * Render a pending loop-guard reminder as a `virtual_tail` additional-context
 * fragment so it sits after conversation history without invalidating cached
 * prompt prefixes.
 */
export const buildRepeatGuardAdditionalContext = (
  guard: AgentState['toolCallRepeatGuard'],
): RuntimeAdditionalContextFragment | undefined => {
  const guidance = guard?.pendingGuidance;
  if (!guidance) return undefined;

  return {
    content: {
      text: guidance.message,
      type: 'text',
    },
    placement: 'virtual_tail',
    presentation: 'message',
    wrapper: {
      attributes: {
        kind: guidance.kind,
        tool: guidance.toolName,
      },
      tag: 'tool_loop_guard',
    },
  };
};

/**
 * True when `toolCalling` already produced the same unchanged result at least
 * once since the last novel result AND that cached result is still visible in
 * the conversation history, so pairing it alongside a stuck failing/no-op tool
 * in a batch does not count as trying a new avenue. When context compaction
 * removed the earlier result (`visibleResultKeys` does not contain
 * `entry.resultKey`), the reread is allowed to restore the missing content.
 */
export const isKnownStaleToolCall = (
  toolCalling: Pick<ChatToolPayload, 'apiName' | 'arguments' | 'identifier'>,
  staleResults: NonNullable<AgentState['toolCallRepeatGuard']>['staleResults'],
  novelResults: number,
  visibleResultKeys?: ReadonlySet<string>,
): boolean => {
  if (!visibleResultKeys) return false;
  const entry = staleResults?.[hashCallSignature(toolCalling)];
  return (
    !!entry &&
    !!entry.resultKey &&
    visibleResultKeys.has(entry.resultKey) &&
    entry.novel === novelResults &&
    entry.stale >= 1
  );
};

/**
 * What the model reads back for a call that kept returning the same result.
 * Like the budget rejection it names the way out, so it is not read as a
 * transient failure worth retrying.
 */
export const buildStaleToolCallContent = (toolCalling: ChatToolPayload, limit: number) =>
  `Tool call not executed: ${toolCalling.apiName} was already called with these same arguments ${limit} times in a row without returning anything new, and nothing else changed in between. Its results are in the conversation above. Do not call it again with these arguments: use those results, try a different approach, or answer now with what you have.`;

interface VisibleToolResult {
  content: unknown;
  /** Image URLs the model also receives with this result. */
  imageUrls: string[];
  /**
   * The result's own identity: its tool message id when the shape carries one,
   * else the call id. Call ids alone are not unique — Kimi stores `<tool>:0`
   * on every step — so they cannot tell one turn's result from another's.
   */
  key: string;
  plugin: Pick<ChatToolPayload, 'apiName' | 'arguments' | 'identifier'>;
  toolCallId: string;
}

/**
 * Tool results the model can still read, in conversation order.
 *
 * Two shapes reach the runtime: flat `role: 'tool'` rows (client runtime, and
 * results pushed within a step), and the server's step-entry rehydration
 * through conversation-flow `parse()`, which folds an assistant and its tool
 * rows into one `assistantGroup` / `supervisor` node with each result on
 * `children[].tools[].result`. `compressedGroup` members are not read: the
 * model only sees their summary. A body the read left in the database
 * (`contentLength` set, content empty) is skipped rather than hashed as empty.
 */
const collectVisibleToolResults = (messages: unknown[] | undefined): VisibleToolResult[] => {
  const results: VisibleToolResult[] = [];
  for (const message of (messages ?? []) as any[]) {
    if (message?.role === 'tool') {
      if (!message.tool_call_id || !message.plugin) continue;
      if (typeof message.contentLength === 'number' && !message.content) continue;
      results.push({
        content: message.content,
        imageUrls: getResultImageUrls(message.pluginState),
        key: message.id ?? message.tool_call_id,
        plugin: message.plugin,
        toolCallId: message.tool_call_id,
      });
      continue;
    }

    if (message?.role !== 'assistantGroup' && message?.role !== 'supervisor') continue;
    for (const child of Array.isArray(message.children) ? message.children : []) {
      for (const tool of Array.isArray(child?.tools) ? child.tools : []) {
        const result = tool?.result;
        if (!tool?.id || !result) continue;
        if (typeof result.contentLength === 'number' && !result.content) continue;
        results.push({
          content: result.content,
          imageUrls: getResultImageUrls(result.state ?? result.pluginState),
          key: tool.result_msg_id ?? result.id ?? tool.id,
          plugin: { apiName: tool.apiName, arguments: tool.arguments, identifier: tool.identifier },
          toolCallId: tool.id,
        });
      }
    }
  }
  return results;
};

/**
 * Catch a call the model keeps repeating although it learns nothing new.
 *
 * `updateToolCallRepeatGuard` only counts a call in consecutive turns, so a
 * model alternating between two reads (A, B, A, B…) resets it every turn and
 * runs for hundreds of steps. This check spans the operation and keys on
 * results instead: a repeat is stale only when it returned a result it had
 * returned before and no other call brought anything new since. Any earlier
 * result counts, not just the last one, or a value flipping between two
 * readings would look new every time. Re-running tests
 * after an edit, or polling a job whose output changes, keeps resetting it;
 * reading the same two unchanged documents in turn does not.
 *
 * Results of the previous turn's calls are read back from `state.messages`
 * (see {@link collectVisibleToolResults}); a call whose result is gone, e.g.
 * folded by compression, is just not counted.
 */
export const updateStaleToolCallGuard = (
  state: Pick<AgentState, 'messages' | 'toolCallRepeatGuard'>,
  toolsCalling: ChatToolPayload[],
  rejectedCallIds: ReadonlySet<string> = new Set(),
) => {
  const previousGuard = state.toolCallRepeatGuard;
  const staleResults = { ...previousGuard?.staleResults };
  let novelResults = previousGuard?.novelResults ?? 0;

  // Results the model can still read. Compression folds tool rows into a
  // summary, so a result that left the context must not count: re-reading it
  // is how the model gets the exact content back.
  const visibleResults = collectVisibleToolResults(state.messages);
  const visibleKeys = new Set(visibleResults.map(({ key }) => key));
  const isVisible = (entry: { resultKey?: string } | undefined) =>
    !!entry?.resultKey && visibleKeys.has(entry.resultKey);

  let staleGuidanceCandidate: { guidance: ToolCallRepeatGuidance; signature: string } | undefined;
  const pending = new Set(previousGuard?.pendingCallIds ?? []);
  if (pending.size > 0) {
    // The previous turn's results are the latest ones carrying its call ids.
    // Older results with a reused id (an earlier reply in the topic, or an
    // earlier turn of this one) must not be counted again, so take only the
    // newest per id, and never one already recorded.
    const recorded = new Set(Object.values(staleResults).map(({ resultKey }) => resultKey));
    const latest: VisibleToolResult[] = [];
    for (let index = visibleResults.length - 1; index >= 0 && pending.size > 0; index--) {
      const result = visibleResults[index];
      if (!pending.has(result.toolCallId)) continue;
      pending.delete(result.toolCallId);
      if (!recorded.has(result.key)) latest.unshift(result);
    }

    for (const { content, imageUrls, key, plugin } of latest) {
      const signature = hashCallSignature(plugin);
      const hash = hashResultContent(content, imageUrls);
      const previous = staleResults[signature];
      // A repeat only adds nothing when the earlier result is still in view.
      const seen = previous?.seen ?? (previous ? [previous.hash] : []);
      const known = seen.includes(hash);
      const unchanged = known && isVisible(previous);
      const stale = unchanged && previous!.novel === novelResults ? previous!.stale + 1 : 0;
      if (!known) novelResults += 1;

      const distinct = [...seen.filter((item) => item !== hash), hash].slice(-MAX_SEEN_RESULTS);
      staleResults[signature] = {
        hash,
        novel: novelResults,
        resultKey: key,
        ...(distinct.length > 1 && { seen: distinct }),
        stale,
      };

      // Surface early soft guidance before hard rejection so models can break
      // out of repeated read/GUI loops on the 3rd unchanged repeat instead of
      // burning 20 turns. Skip explicit polling statuses ("running"/"pending").
      if (
        !staleGuidanceCandidate &&
        stale > 0 &&
        stale < TOOL_CALL_STALE_LIMIT &&
        TOOL_CALL_STALE_GUIDANCE_MILESTONES.has(stale) &&
        !isPollingProgressResult(content)
      ) {
        staleGuidanceCandidate = {
          guidance: buildStaleToolGuidance(plugin, stale + 1),
          signature,
        };
      }
    }
  }

  const staleCalls: Array<{ limit: number; toolCalling: ChatToolPayload }> = [];
  let continuesStaleLoop = false;
  for (const toolCalling of toolsCalling) {
    if (rejectedCallIds.has(toolCalling.id)) continue;

    const signature = hashCallSignature(toolCalling);
    const entry = staleResults[signature];
    const isStaleEntry = !!entry && isVisible(entry) && entry.novel === novelResults;
    if (
      staleGuidanceCandidate &&
      (signature === staleGuidanceCandidate.signature || (isStaleEntry && entry.stale >= 1))
    ) {
      continuesStaleLoop = true;
    }

    if (isStaleEntry && entry.stale + 1 >= TOOL_CALL_STALE_LIMIT)
      staleCalls.push({ limit: entry.stale + 1, toolCalling });
  }

  const staleCallIds = new Set(staleCalls.map(({ toolCalling }) => toolCalling.id));
  const staleGuidance =
    staleGuidanceCandidate && continuesStaleLoop && staleCalls.length === 0
      ? staleGuidanceCandidate.guidance
      : undefined;

  return {
    novelResults,
    pendingCallIds: toolsCalling
      .map(({ id }) => id)
      .filter((id) => !rejectedCallIds.has(id) && !staleCallIds.has(id)),
    staleCalls,
    ...(staleGuidance && { staleGuidance }),
    staleResults,
    visibleResultKeys: visibleKeys,
  };
};

export const hasIgnoredToolCallBudget = (overBudgetRounds: number) =>
  overBudgetRounds > TOOL_CALL_BUDGET_FEEDBACK_LIMIT;

/**
 * Reset per-reply repeat and `maxCallsPerOperation` budget counters when a
 * steered follow-up message joins a running operation, so the new user prompt
 * gets a fresh budget instead of inheriting what the previous prompt consumed.
 */
export const resetToolCallRepeatGuardOnSteer = (
  guard: AgentState['toolCallRepeatGuard'],
): AgentState['toolCallRepeatGuard'] => {
  if (!guard) return undefined;
  return guard.stoppedByRepeatLimit
    ? {
        counts: {},
        stoppedByRepeatLimit: true,
        ...(guard.stopTrigger && { stopTrigger: guard.stopTrigger }),
        ...(guard.stoppedTool && { stoppedTool: guard.stoppedTool }),
        ...(guard.stoppedReason && { stoppedReason: guard.stoppedReason }),
      }
    : undefined;
};
