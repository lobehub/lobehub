import {
  type ChatToolPayload,
  type RuntimeAdditionalContextFragment,
  TOOL_REPEAT_SIGNAL_STATE_KEY,
  type ToolRepeatSignal,
} from '@lobechat/types';

import type { AgentState } from '../types';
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
 * Same-result re-runs after context compression folded the prior result before
 * injecting a soft `virtual_tail` reminder, and before hard-stopping.
 */
export const TOOL_CALL_CROSS_COMPRESSION_FEEDBACK_LIMIT = 3;
export const TOOL_CALL_CROSS_COMPRESSION_STOP_LIMIT = 5;

/** Repeat counts at which a soft `virtual_tail` unchanged-result reminder fires. */
export const TOOL_CALL_UNCHANGED_HINT_THRESHOLDS = [3, 6, 10] as const;

/** Shared thresholds read by both `toolErrorStreak` and post-compression reminders. */
export const TOOL_ERROR_FEEDBACK_LIMIT = 3;
export const TOOL_VARYING_ERROR_FEEDBACK_LIMIT = 5;
export const TOOL_NOOP_FEEDBACK_LIMIT = 3;

export const REPEAT_GUARD_REMINDER_TAG = 'repeat_guard_reminder';

/** Different results remembered per call, the latest ones; the state is saved every step. */
const MAX_SEEN_RESULTS = 20;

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
/** What the model writes for the user to read; it never changes what runs. */
const LABEL_ARGUMENTS = ['description', 'reasoning'];

/**
 * Leaves the label out of a command's arguments: a model that numbered its
 * description ("re-measure (36)", "(37)", …) ran one command 1,087 times, each
 * of them a new call to a check on the raw arguments. Without a command,
 * `description` may well be the content (a task, a skill), so it stays.
 */
const dropLabelArguments = (argumentsValue: string) => {
  try {
    const parsed = JSON.parse(argumentsValue);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return argumentsValue;
    if (!EXECUTED_ARGUMENTS.some((key) => key in parsed)) return argumentsValue;

    return JSON.stringify(
      Object.fromEntries(Object.entries(parsed).filter(([key]) => !LABEL_ARGUMENTS.includes(key))),
    );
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
      arguments: dropLabelArguments(toolCalling.arguments),
    } as ChatToolPayload),
  );

export const hashActionKey = (
  plugin: Pick<ChatToolPayload, 'apiName' | 'identifier'>,
  actionKey: string,
) => hashString(JSON.stringify([plugin.identifier, plugin.apiName, 'actionKey', actionKey]));

export const readToolRepeatSignal = (
  state: unknown,
  explicit?: ToolRepeatSignal,
): ToolRepeatSignal | undefined => {
  const raw =
    explicit ??
    (state && typeof state === 'object'
      ? (state as Record<string, unknown>)[TOOL_REPEAT_SIGNAL_STATE_KEY]
      : undefined);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;

  const record = raw as Record<string, unknown>;
  const actionKey =
    typeof record.actionKey === 'string' && record.actionKey ? record.actionKey : undefined;
  const effect =
    record.effect === 'noop' || record.effect === 'polling' || record.effect === 'progress'
      ? record.effect
      : undefined;
  const hint = typeof record.hint === 'string' && record.hint ? record.hint : undefined;
  const resultKey =
    typeof record.resultKey === 'string' && record.resultKey ? record.resultKey : undefined;
  const scope = typeof record.scope === 'string' && record.scope ? record.scope : undefined;

  if (!actionKey && !effect && !hint && !resultKey && !scope) return undefined;
  return {
    ...(actionKey && { actionKey }),
    ...(effect && { effect }),
    ...(hint && { hint }),
    ...(resultKey && { resultKey }),
    ...(scope && { scope }),
  };
};

const containsStringValue = (value: unknown, target: string): boolean => {
  if (typeof value === 'string') return value === target;
  if (Array.isArray(value)) return value.some((item) => containsStringValue(item, target));
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((item) =>
      containsStringValue(item, target),
    );
  }
  return false;
};

const argumentsContainValue = (argumentsValue: string, target: string): boolean => {
  try {
    return containsStringValue(JSON.parse(argumentsValue), target);
  } catch {
    return argumentsValue.includes(target);
  }
};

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
  signal?: ToolRepeatSignal;
  toolCallId: string;
}

const hasCompressionSummary = (messages: unknown[] | undefined): boolean =>
  (messages ?? []).some(
    (message: any) =>
      message?.role === 'compressedGroup' || message?.messageGroupType === 'compression',
  );

const parseApiName = (apiKey: string): string => {
  try {
    const parsed = JSON.parse(apiKey);
    return typeof parsed?.[1] === 'string' ? parsed[1] : apiKey;
  } catch {
    return apiKey;
  }
};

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
        signal: readToolRepeatSignal(message.pluginState),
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
        const resultState = result.state ?? result.pluginState;
        results.push({
          content: result.content,
          imageUrls: getResultImageUrls(resultState),
          key: tool.result_msg_id ?? result.id ?? tool.id,
          plugin: { apiName: tool.apiName, arguments: tool.arguments, identifier: tool.identifier },
          signal: readToolRepeatSignal(resultState),
          toolCallId: tool.id,
        });
      }
    }
  }
  return results;
};

interface IngestedPendingResult {
  plugin: VisibleToolResult['plugin'];
  signature: string;
}

const ingestPendingResults = (
  previousGuard: AgentState['toolCallRepeatGuard'],
  messages: unknown[] | undefined,
) => {
  const staleResults = { ...previousGuard?.staleResults };
  let novelResults = previousGuard?.novelResults ?? 0;
  let imageEpoch = previousGuard?.imageEpoch ?? 0;

  const visibleResults = collectVisibleToolResults(messages);
  const visibleKeys = new Set(visibleResults.map(({ key }) => key));
  const hasCompression = hasCompressionSummary(messages);
  const isVisible = (entry: { resultKey?: string } | undefined) =>
    !!entry?.resultKey && visibleKeys.has(entry.resultKey);

  const ingested: IngestedPendingResult[] = [];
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

    for (const { content, imageUrls, key, plugin, signal } of latest) {
      const actionKeyed = !!signal?.actionKey;
      const polling = signal?.effect === 'polling';
      const signature = actionKeyed
        ? hashActionKey(plugin, signal!.actionKey!)
        : hashCallSignature(plugin);
      const hash = hashResultContent(signal?.resultKey ?? content, imageUrls);
      const previous = staleResults[signature];
      const seen = previous?.seen ?? (previous ? [previous.hash] : []);
      const known = seen.includes(hash);
      const wasVisible = isVisible(previous);
      const unchangedVisible = known && wasVisible;
      const stale = unchangedVisible && previous!.novel === novelResults ? previous!.stale + 1 : 0;
      const sameImageEpoch = (previous?.imageEpoch ?? 0) === imageEpoch;
      const unchanged =
        actionKeyed && !polling && unchangedVisible && sameImageEpoch
          ? (previous!.unchanged ?? 0) + 1
          : 0;
      const folded =
        !known || polling
          ? 0
          : !wasVisible && hasCompression
            ? (previous?.folded ?? 0) + 1
            : (previous?.folded ?? 0);
      if (!known) {
        novelResults += 1;
        if (imageUrls.length > 0) imageEpoch += 1;
      }

      const distinct = [...seen.filter((item) => item !== hash), hash].slice(-MAX_SEEN_RESULTS);
      staleResults[signature] = {
        ...(actionKeyed && {
          actionKeyed: true,
          apiKey: getApiKey(plugin as ChatToolPayload),
          ...(imageEpoch > 0 && { imageEpoch }),
          ...(unchanged > 0 && { unchanged }),
        }),
        ...(folded > 0 && { folded }),
        hash,
        ...(signal?.hint && { hint: signal.hint }),
        novel: novelResults,
        ...(polling && { polling: true }),
        resultKey: key,
        ...(signal?.scope && { scope: signal.scope }),
        ...(distinct.length > 1 && { seen: distinct }),
        stale,
      };
      ingested.push({ plugin, signature });
    }
  }

  return {
    hasCompression,
    imageEpoch,
    ingested,
    isVisible,
    novelResults,
    staleResults,
    visibleResults,
  };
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
 * readings would look new every time. Re-running tests after an edit, or
 * polling a job whose output changes, keeps resetting it; reading the same two
 * unchanged documents in turn does not.
 *
 * Results of the previous turn's calls are read back from `state.messages`
 * (see {@link collectVisibleToolResults}). When compression folds a prior
 * result out of context, a few re-reads are allowed; repeating the exact same
 * call across many compressions hits {@link TOOL_CALL_CROSS_COMPRESSION_STOP_LIMIT}.
 */
export const updateStaleToolCallGuard = (
  state: Pick<AgentState, 'messages' | 'toolCallRepeatGuard'>,
  toolsCalling: ChatToolPayload[],
  rejectedCallIds: ReadonlySet<string> = new Set(),
) => {
  const { hasCompression, imageEpoch, ingested, isVisible, novelResults, staleResults } =
    ingestPendingResults(state.toolCallRepeatGuard, state.messages);

  const staleCalls: Array<{ limit: number; toolCalling: ChatToolPayload }> = [];
  let crossCompressionRepeat: { apiName: string; count: number } | undefined;

  for (const toolCalling of toolsCalling) {
    if (rejectedCallIds.has(toolCalling.id)) continue;

    const entry = staleResults[hashCallSignature(toolCalling)];
    if (!entry) continue;

    if (
      hasCompression &&
      !entry.polling &&
      !isVisible(entry) &&
      (entry.folded ?? 0) + 1 >= TOOL_CALL_CROSS_COMPRESSION_STOP_LIMIT
    ) {
      crossCompressionRepeat ??= {
        apiName: toolCalling.apiName,
        count: (entry.folded ?? 0) + 1,
      };
      continue;
    }

    if (
      isVisible(entry) &&
      entry.novel === novelResults &&
      entry.stale + 1 >= TOOL_CALL_STALE_LIMIT
    ) {
      staleCalls.push({ limit: entry.stale + 1, toolCalling });
    }
  }

  let stuckActionKey: { apiName: string; count: number } | undefined;
  if (toolsCalling.length > 0 && ingested.length > 0) {
    const ingestedSignatures = new Set(ingested.map((item) => item.signature));
    for (const [signature, entry] of Object.entries(staleResults)) {
      if (
        entry.actionKeyed &&
        !entry.polling &&
        entry.apiKey &&
        ingestedSignatures.has(signature) &&
        (entry.imageEpoch ?? 0) === imageEpoch &&
        (entry.unchanged ?? 0) >= TOOL_CALL_STALE_LIMIT &&
        toolsCalling.every(
          (toolCalling) =>
            getApiKey(toolCalling) === entry.apiKey &&
            (!entry.scope || argumentsContainValue(toolCalling.arguments, entry.scope)),
        )
      ) {
        stuckActionKey = {
          apiName: toolsCalling[0].apiName,
          count: (entry.unchanged ?? 0) + 1,
        };
        break;
      }
    }
  }

  const staleCallIds = new Set(staleCalls.map(({ toolCalling }) => toolCalling.id));

  return {
    crossCompressionRepeat,
    imageEpoch,
    novelResults,
    pendingCallIds: toolsCalling
      .map(({ id }) => id)
      .filter((id) => !rejectedCallIds.has(id) && !staleCallIds.has(id)),
    staleCalls,
    staleResults,
    stuckActionKey,
  };
};

/**
 * Builds an ephemeral `virtual_tail` reminder before an LLM call when the
 * previous turn's results crossed a soft repeat threshold or when context
 * compression folded active error/no-op streak notes out of view.
 */
export const buildRepeatGuardReminder = (
  guard: AgentState['toolCallRepeatGuard'],
  messages: unknown[] | undefined,
): RuntimeAdditionalContextFragment | undefined => {
  if (!guard) return undefined;

  const { hasCompression, ingested, staleResults, visibleResults } = ingestPendingResults(
    guard,
    messages,
  );
  const lines: string[] = [];
  const seenSignatures = new Set<string>();

  for (const { plugin, signature } of ingested) {
    if (seenSignatures.has(signature)) continue;
    seenSignatures.add(signature);

    const entry = staleResults[signature];
    if (!entry || entry.polling) continue;

    if ((entry.folded ?? 0) >= TOOL_CALL_CROSS_COMPRESSION_FEEDBACK_LIMIT) {
      lines.push(
        `[Repeated after compression] ${plugin.apiName} has now been re-run ${entry.folded} times after context compression with the exact same result.${entry.hint ? ` ${entry.hint}` : ''} Do not keep re-reading static context after every compression; preserve only the key facts you still need and move forward with the remaining work.`,
      );
      continue;
    }

    if (entry.actionKeyed && (entry.folded ?? 0) === 0) {
      const repeats = (entry.unchanged ?? 0) + 1;
      if ((TOOL_CALL_UNCHANGED_HINT_THRESHOLDS as readonly number[]).includes(repeats)) {
        lines.push(
          `[Unchanged repeat] ${plugin.apiName} has now returned an unchanged result ${repeats} times in a row.${entry.hint ? ` ${entry.hint}` : ''} Repeating the same action is unlikely to change the outcome; verify the current state, change approach, or answer with what you have.`,
        );
      }
    }
  }

  if (hasCompression && (guard.errorStreaks || guard.noopStreaks)) {
    const hasVisibleNote = (apiKey: string, marker: string) =>
      visibleResults.some(
        (result) =>
          getApiKey(result.plugin as ChatToolPayload) === apiKey &&
          typeof result.content === 'string' &&
          result.content.includes(marker),
      );

    for (const [apiKey, streak] of Object.entries(guard.errorStreaks ?? {})) {
      const anyCount = streak.anyCount ?? streak.count;
      if (streak.count < TOOL_ERROR_FEEDBACK_LIMIT && anyCount < TOOL_VARYING_ERROR_FEEDBACK_LIMIT)
        continue;
      if (hasVisibleNote(apiKey, '[Repeated failure]')) continue;
      const count = streak.count >= TOOL_ERROR_FEEDBACK_LIMIT ? streak.count : anyCount;
      lines.push(
        `[Repeated failure] ${parseApiName(apiKey)} has failed ${count} times in a row (earlier error notes were folded by context compression). Change approach or stop and explain the blocker instead of retrying the same failing call.`,
      );
    }

    for (const [apiKey, streak] of Object.entries(guard.noopStreaks ?? {})) {
      if (streak.count < TOOL_NOOP_FEEDBACK_LIMIT) continue;
      if (hasVisibleNote(apiKey, '[Repeated no-op]')) continue;
      lines.push(
        `[Repeated no-op] ${parseApiName(apiKey)} has succeeded ${streak.count} times in a row without changing anything (earlier notes were folded by context compression).${streak.hint ? ` ${streak.hint}` : ''} Move on to the next step or answer now.`,
      );
    }
  }

  if (lines.length === 0) return undefined;

  return {
    content: { text: lines.join('\n'), type: 'text' },
    placement: 'virtual_tail',
    wrapper: { tag: REPEAT_GUARD_REMINDER_TAG },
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
  return guard.stoppedByRepeatLimit ? { counts: {}, stoppedByRepeatLimit: true } : undefined;
};
