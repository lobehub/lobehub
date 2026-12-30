import type { ChatToolPayload } from '@lobechat/types';

import type { AgentState, ToolCallNoopStreak, ToolCallRepeatGuidance } from '../types';
import {
  getResultImageUrls,
  hashCallSignature,
  hashResultContent,
  isKnownStaleToolCall,
} from './toolCallRepeatGuard';

/**
 * Failures in a row of one API with the same error before the model is told
 * so. Two can be an honest correction that missed; the third is a pattern.
 */
export const TOOL_ERROR_FEEDBACK_LIMIT = 3;

/**
 * Consecutive failed turns of one API with varying errors (e.g. alternating
 * between two errors) before soft guidance is surfaced. Set above 4 so a brief
 * sequence of distinct errors does not trigger premature warnings.
 */
export const TOOL_ANY_ERROR_FEEDBACK_LIMIT = 5;

/**
 * Failures in a row of one API with the same error (or consecutive varied
 * errors), with no novel progress from other tool calls in between, before the
 * run is stopped. By then the model has read the feedback above on every one
 * of the last {@link TOOL_ERROR_FEEDBACK_LIMIT}+ failures and has nothing new
 * to work with.
 */
export const TOOL_ERROR_STOP_LIMIT = 20;

/**
 * Consecutive turns in which an API succeeds with an explicit no-op result
 * (e.g. `activateTools` reporting every tool is already active) before soft
 * guidance is injected.
 */
export const TOOL_NOOP_FEEDBACK_LIMIT = 3;

/**
 * Consecutive turns in which an API succeeds with an explicit no-op result,
 * with no novel progress from other tool calls in between, before the run is
 * stopped. Explicit no-ops have no ambiguity (unlike job polling), so the
 * breaker trips tightly instead of burning 20+ turns.
 */
export const TOOL_NOOP_STOP_LIMIT = 6;

export interface ToolErrorStreak {
  /** Turns in a row in which this API failed with any error (even if wording varied). */
  anyCount?: number;
  /** Like {@link anyCount}, reset only when another tool produces novel progress. */
  anyUninterrupted?: number;
  /** Turns in a row in which this API failed with the same error. */
  count: number;
  /** The normalized error. */
  error: string;
  /** Like {@link count}, reset only when another tool produces novel progress. */
  uninterrupted: number;
}

interface ToolOutcome {
  content: unknown;
  error?: unknown;
  state?: unknown;
  success: boolean;
}

type ToolIdentity = Pick<ChatToolPayload, 'apiName' | 'identifier'> & { arguments?: string };

/** Long enough to tell errors apart; the state is re-serialized every step. */
const MAX_ERROR_LENGTH = 200;

/** Bounded LRU for recent successful results so Redis snapshots stay compact. */
const MAX_RECENT_SUCCESS_SIGNATURES = 32;
const MAX_RECENT_HASHES_PER_SIGNATURE = 6;

const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ISO_TIMESTAMP_PATTERN =
  /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g;

const apiKeyOf = ({ apiName, identifier }: Pick<ChatToolPayload, 'apiName' | 'identifier'>) =>
  JSON.stringify([identifier, apiName]);

const apiNameFromKey = (key: string): string => {
  try {
    const parsed = JSON.parse(key) as [string, string];
    return Array.isArray(parsed) && typeof parsed[1] === 'string' ? parsed[1] : key;
  } catch {
    return key;
  }
};

/**
 * The error as compared between calls. Volatile tokens (UUIDs, ISO timestamps,
 * numbers) are masked so "changed since version 3097" and "… 3100", or two
 * element refs / request ids, normalize to the same failure.
 */
export const normalizeToolError = ({ content, error }: ToolOutcome): string => {
  const errObj =
    error && typeof error === 'object' ? (error as Record<string, unknown>) : undefined;
  const message = errObj?.message;
  const code = errObj?.code;
  const type = errObj?.type;
  const tag =
    typeof code === 'string' && code ? code : typeof type === 'string' && type ? type : undefined;
  const contentText = typeof content === 'string' ? content.trim() : '';

  // When `error.message` is absent, combine `error.code`/`error.type` with
  // `content` rather than dropping `content` — generic wrappers such as
  // `{ type: 'PluginServerError' }` carry the distinguishing failure reason in
  // `content` and must not collapse unrelated errors into one streak.
  const text =
    typeof message === 'string' && message
      ? message
      : tag && contentText
        ? `${tag}: ${contentText}`
        : tag ||
          (typeof error === 'string' && error
            ? error
            : typeof content === 'string'
              ? content
              : JSON.stringify(content ?? null));

  return text
    .replaceAll(UUID_PATTERN, '<id>')
    .replaceAll(ISO_TIMESTAMP_PATTERN, '<ts>')
    .replaceAll(/\d+/g, '#')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_LENGTH);
};

/**
 * Detect deterministic explicit no-op outcomes on `success: true` tool results.
 * Returns a short machine-readable reason when the call performed zero work
 * (e.g. `activateTools` reporting everything was already active, or
 * `updateArtboard` reporting `Changed: nothing.`), else `undefined`.
 */
export const detectToolNoopReason = (
  tool: Pick<ChatToolPayload, 'apiName' | 'identifier'>,
  outcome: ToolOutcome,
): string | undefined => {
  if (!outcome.success) return undefined;

  if (tool.apiName === 'activateTools') {
    const stateObj =
      outcome.state && typeof outcome.state === 'object'
        ? (outcome.state as {
            activatedSkills?: unknown[];
            activatedTools?: unknown[];
            alreadyActive?: unknown[];
            notAvailable?: unknown[];
            notFound?: unknown[];
          })
        : undefined;

    if (stateObj) {
      const activatedCount =
        (Array.isArray(stateObj.activatedTools) ? stateObj.activatedTools.length : 0) +
        (Array.isArray(stateObj.activatedSkills) ? stateObj.activatedSkills.length : 0);
      const alreadyActiveCount = Array.isArray(stateObj.alreadyActive)
        ? stateObj.alreadyActive.length
        : 0;
      const unavailableCount =
        (Array.isArray(stateObj.notFound) ? stateObj.notFound.length : 0) +
        (Array.isArray(stateObj.notAvailable) ? stateObj.notAvailable.length : 0);

      if (activatedCount === 0 && (alreadyActiveCount > 0 || unavailableCount > 0)) {
        return alreadyActiveCount > 0 ? 'already_active' : 'not_available';
      }
      return undefined;
    }

    if (
      typeof outcome.content === 'string' &&
      !/successfully activated/i.test(outcome.content) &&
      /(?:^|\n)\s*(?:Already active|Not found|Not available):/i.test(outcome.content)
    ) {
      return /Already active:/i.test(outcome.content) ? 'already_active' : 'not_available';
    }

    return undefined;
  }

  if (
    tool.apiName === 'updateArtboard' &&
    typeof outcome.content === 'string' &&
    /Changed:\s*nothing\.?\s*$/i.test(outcome.content.trim())
  ) {
    return 'no_changes';
  }

  return undefined;
};

const buildRepeatedToolErrorNote = (apiName: string, count: number) =>
  `[Repeated failure] ${apiName} has now failed ${count} times in a row with this same error. Calling it again the same way will fail again. Re-read the error and the parameter descriptions of this tool, then change what causes it: correct or leave out the argument the error is about, or use a different tool. If neither is possible, stop and tell the user what is blocking you.`;

const buildVariedToolErrorNote = (apiName: string, count: number) =>
  `[Repeated failures] ${apiName} has now failed ${count} turns in a row. Stop retrying variations of the same broken call. Inspect the current state, switch to a different tool or strategy, or explain the blocker to the user.`;

const buildRepeatedToolNoopNote = (apiName: string, count: number, reason: string) => {
  if (apiName === 'activateTools' && reason === 'already_active') {
    return `[Repeated no-op] activateTools has reported the requested tools are already active ${count} times in a row and activated nothing new. Do not call activateTools again for already-active tools: call their APIs directly, or answer with what you have.`;
  }
  if (apiName === 'activateTools') {
    return `[Repeated no-op] activateTools found no available tools to activate ${count} times in a row. Do not keep retrying unavailable tool identifiers; continue with the tools already available or tell the user what is missing.`;
  }
  return `[Repeated no-op] ${apiName} succeeded with no effect (${reason}) ${count} times in a row. Stop repeating the same no-op call; inspect the current state, change what you pass, or finish with what you have.`;
};

/**
 * Adds inline feedback to a tool result that repeats the API's previous error
 * (same error at {@link TOOL_ERROR_FEEDBACK_LIMIT}, varied consecutive errors
 * at {@link TOOL_ANY_ERROR_FEEDBACK_LIMIT}) or repeats an explicit no-op
 * ({@link TOOL_NOOP_FEEDBACK_LIMIT}).
 *
 * `updateToolCallRepeatGuard` and `updateStaleToolCallGuard` key on arguments,
 * so a model that rewords a rejected or no-op call every turn passes both of
 * them.
 */
export const withRepeatedToolErrorNote = <T extends ToolOutcome>(
  state: Pick<AgentState, 'toolCallRepeatGuard'>,
  tool: ToolIdentity,
  result: T,
): T => {
  const key = apiKeyOf(tool);

  if (result.success) {
    const noopReason = detectToolNoopReason(tool, result);
    if (!noopReason) return result;

    const previousNoop = state.toolCallRepeatGuard?.noopStreaks?.[key];
    const count = (previousNoop?.count ?? 0) + 1;
    if (count < TOOL_NOOP_FEEDBACK_LIMIT) return result;

    const note = buildRepeatedToolNoopNote(tool.apiName, count, noopReason);
    const content = typeof result.content === 'string' ? result.content : '';
    return { ...result, content: content ? `${content}\n\n${note}` : note };
  }

  const previous = state.toolCallRepeatGuard?.errorStreaks?.[key];
  if (!previous) return result;

  const normalized = normalizeToolError(result);
  if (previous.error === normalized) {
    const count = previous.count + 1;
    if (count < TOOL_ERROR_FEEDBACK_LIMIT) return result;

    const note = buildRepeatedToolErrorNote(tool.apiName, count);
    const content = typeof result.content === 'string' ? result.content : '';
    return { ...result, content: content ? `${content}\n\n${note}` : note };
  }

  const anyCount = (previous.anyCount ?? previous.count) + 1;
  if (anyCount < TOOL_ANY_ERROR_FEEDBACK_LIMIT) return result;

  const note = buildVariedToolErrorNote(tool.apiName, anyCount);
  const content = typeof result.content === 'string' ? result.content : '';
  return { ...result, content: content ? `${content}\n\n${note}` : note };
};

/**
 * Record a successful non-noop result in the bounded LRU and return `true` iff
 * the result hash has not been seen before for this semantic call signature
 * (either in `recentSuccessHashes` or in `staleResults` from earlier turns).
 */
const recordRecentSuccess = (
  recent: Record<string, string[]>,
  staleResults: NonNullable<AgentState['toolCallRepeatGuard']>['staleResults'],
  tool: ToolIdentity,
  outcome: ToolOutcome,
): boolean => {
  const sig = hashCallSignature({
    apiName: tool.apiName,
    arguments: tool.arguments ?? '',
    identifier: tool.identifier,
  });
  const hash = hashResultContent(outcome.content, getResultImageUrls(outcome.state));
  const existing = recent[sig] ?? [];
  const staleEntry = staleResults?.[sig];
  const seenInStale =
    staleEntry !== undefined &&
    (staleEntry.hash === hash || (staleEntry.seen?.includes(hash) ?? false));
  const isNovel = !existing.includes(hash) && !seenInStale;

  // Refresh LRU order: delete and re-insert at the tail, then trim oldest keys.
  delete recent[sig];
  recent[sig] = [...existing.filter((item) => item !== hash), hash].slice(
    -MAX_RECENT_HASHES_PER_SIGNATURE,
  );
  const keys = Object.keys(recent);
  while (keys.length > MAX_RECENT_SUCCESS_SIGNATURES) {
    const oldest = keys.shift();
    if (oldest) delete recent[oldest];
  }

  return isNovel;
};

/**
 * Folds one turn's results into the error & no-op streaks. An API counts once
 * per turn, and not at all when any of its calls succeeded with real (non-noop)
 * work: siblings of one turn were sent before the model could read each other's
 * errors.
 *
 * Interleaved calls to OTHER tools only reset `uninterrupted` when they produce
 * novel progress — repeating an unchanged read or frozen screenshot between
 * failing writes no longer resets the breaker.
 */
export const updateToolErrorStreaks = (
  guard: AgentState['toolCallRepeatGuard'],
  results: Array<{ outcome: ToolOutcome; tool: ToolIdentity }>,
): AgentState['toolCallRepeatGuard'] => {
  if (results.length === 0) return guard;

  const streaks: Record<string, ToolErrorStreak> = { ...guard?.errorStreaks };
  const noopStreaks: Record<string, ToolCallNoopStreak> = { ...guard?.noopStreaks };
  const recentSuccessHashes: Record<string, string[]> = { ...guard?.recentSuccessHashes };

  const realSucceeded = new Set<string>();
  const noops = new Map<string, { apiName: string; reason: string }>();
  const failed = new Map<string, { apiName: string; error: string }>();
  let madeNovelProgress = false;

  for (const { outcome, tool } of results) {
    const key = apiKeyOf(tool);
    if (outcome.success) {
      const noopReason = detectToolNoopReason(tool, outcome);
      if (noopReason) {
        noops.set(key, { apiName: tool.apiName, reason: noopReason });
      } else {
        realSucceeded.add(key);
        if (recordRecentSuccess(recentSuccessHashes, guard?.staleResults, tool, outcome)) {
          madeNovelProgress = true;
        }
      }
    } else {
      failed.set(key, { apiName: tool.apiName, error: normalizeToolError(outcome) });
    }
  }

  for (const key of realSucceeded) {
    delete streaks[key];
    delete noopStreaks[key];
  }

  if (madeNovelProgress) {
    for (const [key, streak] of Object.entries(streaks)) {
      streaks[key] = {
        ...streak,
        ...(streak.anyUninterrupted !== undefined && { anyUninterrupted: 0 }),
        uninterrupted: 0,
      };
    }
    for (const [key, noop] of Object.entries(noopStreaks)) {
      noopStreaks[key] = { ...noop, uninterrupted: 0 };
    }
  }

  let pendingGuidance: ToolCallRepeatGuidance | undefined;

  for (const [key, { apiName, error }] of failed) {
    if (realSucceeded.has(key)) continue;
    delete noopStreaks[key];

    const previous = streaks[key];
    const repeated = previous?.error === error;
    const count = repeated ? previous.count + 1 : 1;
    const uninterrupted = repeated && !madeNovelProgress ? previous.uninterrupted + 1 : 1;
    const anyCount = (previous?.anyCount ?? previous?.count ?? 0) + 1;
    const anyUninterrupted = !madeNovelProgress
      ? (previous?.anyUninterrupted ?? previous?.uninterrupted ?? 0) + 1
      : 1;

    streaks[key] = {
      anyCount,
      anyUninterrupted,
      count,
      error,
      uninterrupted,
    };

    if (!pendingGuidance && count >= TOOL_ERROR_FEEDBACK_LIMIT) {
      pendingGuidance = {
        kind: 'error_streak',
        message: buildRepeatedToolErrorNote(apiName, count),
        toolName: apiName,
      };
    } else if (!pendingGuidance && anyCount >= TOOL_ANY_ERROR_FEEDBACK_LIMIT) {
      pendingGuidance = {
        kind: 'error_streak',
        message: buildVariedToolErrorNote(apiName, anyCount),
        toolName: apiName,
      };
    }
  }

  for (const [key, { apiName, reason }] of noops) {
    if (realSucceeded.has(key) || failed.has(key)) continue;
    delete streaks[key];

    const previous = noopStreaks[key];
    const count = (previous?.count ?? 0) + 1;
    const uninterrupted = !madeNovelProgress ? (previous?.uninterrupted ?? 0) + 1 : 1;
    noopStreaks[key] = { count, reason, uninterrupted };

    if (!pendingGuidance && count >= TOOL_NOOP_FEEDBACK_LIMIT) {
      pendingGuidance = {
        kind: 'noop_loop',
        message: buildRepeatedToolNoopNote(apiName, count, reason),
        toolName: apiName,
      };
    }
  }

  const hasErrorStreaks = Object.keys(streaks).length > 0;
  const hasNoopStreaks = Object.keys(noopStreaks).length > 0;
  // Only retain `recentSuccessHashes` while an error or no-op streak is active
  // so healthy runs carry zero extra state overhead in Redis snapshots.
  const hasActiveStreaks = hasErrorStreaks || hasNoopStreaks;
  const hasRecentSuccess = hasActiveStreaks && Object.keys(recentSuccessHashes).length > 0;
  // Preserve `compaction_thrash` guidance across the current batch even if a
  // sibling read was novel, and preserve `stale_result` guidance only while
  // this turn did not recover with novel output.
  const prevGuidance = guard?.pendingGuidance;
  const keepPrevGuidance =
    prevGuidance?.kind === 'compaction_thrash' ||
    (!madeNovelProgress && prevGuidance?.kind === 'stale_result');
  const effectiveGuidance = pendingGuidance ?? (keepPrevGuidance ? prevGuidance : undefined);

  if (!guard && !hasErrorStreaks && !hasNoopStreaks && !effectiveGuidance) {
    return undefined;
  }

  const nextGuard: NonNullable<AgentState['toolCallRepeatGuard']> = {
    ...guard,
    counts: guard?.counts ?? {},
  };

  if (hasErrorStreaks) nextGuard.errorStreaks = streaks;
  else delete nextGuard.errorStreaks;

  if (hasNoopStreaks) nextGuard.noopStreaks = noopStreaks;
  else delete nextGuard.noopStreaks;

  if (hasRecentSuccess) nextGuard.recentSuccessHashes = recentSuccessHashes;
  else delete nextGuard.recentSuccessHashes;

  if (effectiveGuidance) nextGuard.pendingGuidance = effectiveGuidance;
  else delete nextGuard.pendingGuidance;

  return nextGuard;
};

/**
 * After `compress_context` folds earlier tool rows into a prose summary,
 * preserve active error/no-op streak awareness as a compact `pendingGuidance`
 * note so the model does not replay the exact same failing or no-op path on its
 * first post-compaction turn. Also clears `recentSuccessHashes` so a single
 * post-compaction re-read counts as novel once.
 */
export const refreshRepeatGuardAfterCompaction = (
  guard: AgentState['toolCallRepeatGuard'],
): AgentState['toolCallRepeatGuard'] => {
  if (!guard) return guard;

  const lines: string[] = [];
  const toolNames: string[] = [];

  for (const [key, streak] of Object.entries(guard.errorStreaks ?? {})) {
    const anyCount = streak.anyCount ?? streak.count;
    if (streak.count < 2 && anyCount < 3) continue;
    const apiName = apiNameFromKey(key);
    toolNames.push(apiName);
    lines.push(`- ${apiName}: failed ${anyCount} turns in a row (latest error: ${streak.error})`);
  }

  for (const [key, noop] of Object.entries(guard.noopStreaks ?? {})) {
    if (noop.count < 2) continue;
    const apiName = apiNameFromKey(key);
    toolNames.push(apiName);
    lines.push(`- ${apiName}: repeated no-op (${noop.reason}) ${noop.count} turns in a row`);
  }

  const nextGuard: NonNullable<AgentState['toolCallRepeatGuard']> = {
    ...guard,
    compactions: (guard.compactions ?? 0) + 1,
  };
  delete nextGuard.recentSuccessHashes;

  if (lines.length > 0) {
    nextGuard.pendingGuidance = {
      kind: 'compaction_memory',
      message:
        '[Loop guard — post-compaction reminder] Earlier history was summarized. Do not repeat these already-failing or no-op tool paths without changing your strategy:\n' +
        lines.join('\n'),
      toolName: toolNames.join(','),
    };
  }

  return nextGuard;
};

/**
 * The call that shows the model is stuck on tool errors: at least one call goes
 * to an API at the stop limit, and every other call in the turn is either also
 * at the stop limit or already a known stale repeat. A turn that also tries a
 * fresh alternative tool is let through.
 */
export const findStuckToolError = (
  guard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
  staleResults?: NonNullable<AgentState['toolCallRepeatGuard']>['staleResults'],
  novelResults = 0,
  visibleResultKeys?: ReadonlySet<string>,
): { apiName: string; count: number; identifier: string; sameError: boolean } | undefined => {
  if (toolsCalling.length === 0) return undefined;

  const stuckInfoOf = (tool: ChatToolPayload) => {
    const streak = guard?.errorStreaks?.[apiKeyOf(tool)];
    if (!streak) return undefined;
    if (streak.uninterrupted >= TOOL_ERROR_STOP_LIMIT) {
      return {
        apiName: tool.apiName,
        count: streak.uninterrupted,
        identifier: tool.identifier,
        sameError: true,
      };
    }
    if ((streak.anyUninterrupted ?? 0) >= TOOL_ERROR_STOP_LIMIT) {
      return {
        apiName: tool.apiName,
        count: streak.anyUninterrupted!,
        identifier: tool.identifier,
        sameError: false,
      };
    }
    return undefined;
  };

  let firstStuck: ReturnType<typeof stuckInfoOf>;
  for (const tool of toolsCalling) {
    const stuck = stuckInfoOf(tool);
    if (stuck) {
      firstStuck ??= stuck;
      continue;
    }
    if (!isKnownStaleToolCall(tool, staleResults, novelResults, visibleResultKeys))
      return undefined;
  }

  return firstStuck;
};

/**
 * The call that shows the model is stuck repeating an explicit no-op (such as
 * `activateTools` returning `Already active` with no novel progress in between).
 */
export const findStuckToolNoop = (
  guard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
  staleResults?: NonNullable<AgentState['toolCallRepeatGuard']>['staleResults'],
  novelResults = 0,
  visibleResultKeys?: ReadonlySet<string>,
): { apiName: string; count: number; identifier: string; reason: string } | undefined => {
  if (toolsCalling.length === 0) return undefined;

  const stuckNoopOf = (tool: ChatToolPayload) => {
    const noop = guard?.noopStreaks?.[apiKeyOf(tool)];
    if (!noop || noop.uninterrupted < TOOL_NOOP_STOP_LIMIT) return undefined;
    return {
      apiName: tool.apiName,
      count: noop.uninterrupted,
      identifier: tool.identifier,
      reason: noop.reason,
    };
  };

  let firstStuck: ReturnType<typeof stuckNoopOf>;
  for (const tool of toolsCalling) {
    const stuck = stuckNoopOf(tool);
    if (stuck) {
      firstStuck ??= stuck;
      continue;
    }
    if (!isKnownStaleToolCall(tool, staleResults, novelResults, visibleResultKeys))
      return undefined;
  }

  return firstStuck;
};
