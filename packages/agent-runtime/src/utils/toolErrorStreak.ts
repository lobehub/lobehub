import type { ChatToolPayload, ToolRepeatSignal } from '@lobechat/types';

import type { AgentState } from '../types';
import {
  getResultImageUrls,
  hashActionKey,
  hashCallSignature,
  hashResultContent,
  readToolRepeatSignal,
  TOOL_ERROR_FEEDBACK_LIMIT,
  TOOL_NOOP_FEEDBACK_LIMIT,
  TOOL_VARYING_ERROR_FEEDBACK_LIMIT,
} from './toolCallRepeatGuard';

export { TOOL_ERROR_FEEDBACK_LIMIT, TOOL_NOOP_FEEDBACK_LIMIT, TOOL_VARYING_ERROR_FEEDBACK_LIMIT };

/**
 * Failures in a row of one API with no novel progress from another tool in
 * between before the run is stopped. Applies to both identical-error and
 * varying-error streaks.
 */
export const TOOL_ERROR_STOP_LIMIT = 20;

/**
 * Consecutive turns where an API reports `repeatSignal.effect === 'noop'`
 * with no novel progress in between before the run is stopped.
 */
export const TOOL_NOOP_STOP_LIMIT = 6;

export interface ToolErrorStreak {
  /** Turns in a row this API failed with any error (varying or identical). */
  anyCount?: number;
  /** Like {@link anyCount}, reset when any other tool produces novel progress. */
  anyUninterrupted?: number;
  /** Turns in a row in which this API failed with the same error. */
  count: number;
  /** The normalized error. */
  error: string;
  /** Like {@link count}, reset when any other tool produces novel progress. */
  uninterrupted: number;
}

export interface ToolNoopStreak {
  /** Turns in a row in which this API returned `repeatSignal.effect === 'noop'`. */
  count: number;
  /** Optional guidance from `repeatSignal.hint`. */
  hint?: string;
  /** Like {@link count}, reset when any other tool produces novel progress. */
  uninterrupted: number;
}

interface ToolOutcome {
  content: unknown;
  error?: unknown;
  repeatSignal?: ToolRepeatSignal;
  state?: unknown;
  success: boolean;
}

type ToolIdentity = Pick<ChatToolPayload, 'apiName' | 'identifier'> & { arguments?: string };

/** Long enough to tell errors apart; the state is re-serialized every step. */
const MAX_ERROR_LENGTH = 200;

const apiKeyOf = ({ apiName, identifier }: ToolIdentity) => JSON.stringify([identifier, apiName]);

/**
 * The error as compared between calls. Numbers are masked: "changed since
 * version 3097" and "… 3100", or two element refs, are the same failure.
 */
const normalizeToolError = ({ content, error }: ToolOutcome): string => {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  const text =
    typeof message === 'string' && message
      ? message
      : typeof error === 'string' && error
        ? error
        : typeof content === 'string'
          ? content
          : JSON.stringify(content ?? null);

  return text.replaceAll(/\d+/g, '#').replaceAll(/\s+/g, ' ').trim().slice(0, MAX_ERROR_LENGTH);
};

const appendNote = <T extends ToolOutcome>(result: T, note: string): T => {
  const content = typeof result.content === 'string' ? result.content : '';
  return { ...result, content: content ? `${content}\n\n${note}` : note };
};

const buildRepeatedToolErrorNote = (apiName: string, count: number) =>
  `[Repeated failure] ${apiName} has now failed ${count} times in a row with this same error. Calling it again the same way will fail again. Re-read the error and the parameter descriptions of this tool, then change what causes it: correct or leave out the argument the error is about, or use a different tool. If neither is possible, stop and tell the user what is blocking you.`;

const buildVaryingToolErrorNote = (apiName: string, count: number) =>
  `[Repeated failure] ${apiName} has now failed ${count} times in a row across different errors. Re-read its parameter descriptions and inspect the current state before retrying, or use a different approach. If blocked, stop and tell the user.`;

const buildRepeatedNoopNote = (apiName: string, count: number, hint?: string) =>
  `[Repeated no-op] ${apiName} has now succeeded ${count} times in a row without changing anything.${hint ? ` ${hint}` : ''} Do not call it again with the same intent: move on to the next step or answer now with what you already have.`;

const isKnownStaleResult = (
  guard: AgentState['toolCallRepeatGuard'],
  tool: ToolIdentity,
  outcome: ToolOutcome,
  signal?: ToolRepeatSignal,
): boolean => {
  if (!guard?.staleResults || typeof tool.arguments !== 'string') return false;
  const signature = signal?.actionKey
    ? hashActionKey(tool, signal.actionKey)
    : hashCallSignature({
        apiName: tool.apiName,
        arguments: tool.arguments,
        identifier: tool.identifier,
      });
  const entry = guard.staleResults[signature];
  if (!entry) return false;
  const hash = hashResultContent(
    signal?.resultKey ?? outcome.content,
    getResultImageUrls(outcome.state),
  );
  return (entry.seen ?? [entry.hash]).includes(hash);
};

/**
 * Adds inline feedback when an API repeats the same error, fails repeatedly
 * across varying errors, or succeeds repeatedly with `repeatSignal.effect === 'noop'`.
 */
export const withRepeatedToolErrorNote = <T extends ToolOutcome>(
  state: Pick<AgentState, 'toolCallRepeatGuard'>,
  tool: ToolIdentity,
  result: T,
): T => {
  const key = apiKeyOf(tool);

  if (result.success) {
    const signal = readToolRepeatSignal(result.state, result.repeatSignal);
    if (signal?.effect !== 'noop') return result;

    const previous = state.toolCallRepeatGuard?.noopStreaks?.[key];
    const count = (previous?.count ?? 0) + 1;
    if (count < TOOL_NOOP_FEEDBACK_LIMIT) return result;

    return appendNote(
      result,
      buildRepeatedNoopNote(tool.apiName, count, signal.hint ?? previous?.hint),
    );
  }

  const previous = state.toolCallRepeatGuard?.errorStreaks?.[key];
  if (!previous) return result;

  if (previous.error === normalizeToolError(result)) {
    const count = previous.count + 1;
    if (count >= TOOL_ERROR_FEEDBACK_LIMIT) {
      return appendNote(result, buildRepeatedToolErrorNote(tool.apiName, count));
    }
  }

  const anyCount = (previous.anyCount ?? previous.count) + 1;
  if (anyCount < TOOL_VARYING_ERROR_FEEDBACK_LIMIT) return result;

  return appendNote(result, buildVaryingToolErrorNote(tool.apiName, anyCount));
};

/**
 * Folds one turn's results into the error and no-op streaks. An API counts once
 * per turn, and unrelated streaks' `uninterrupted` counters reset only when a
 * call succeeds with a novel, non-noop result.
 */
export const updateToolErrorStreaks = (
  guard: AgentState['toolCallRepeatGuard'],
  results: Array<{ outcome: ToolOutcome; tool: ToolIdentity }>,
): AgentState['toolCallRepeatGuard'] => {
  if (results.length === 0) return guard;

  const streaks: Record<string, ToolErrorStreak> = { ...guard?.errorStreaks };
  const noopStreaks: Record<string, ToolNoopStreak> = { ...guard?.noopStreaks };
  const succeeded = new Set<string>();
  const progressed = new Set<string>();
  const failed = new Map<string, string>();
  const noops = new Map<string, string | undefined>();
  let hasNovelProgress = false;

  for (const { outcome, tool } of results) {
    const key = apiKeyOf(tool);
    if (outcome.success) {
      succeeded.add(key);
      const signal = readToolRepeatSignal(outcome.state, outcome.repeatSignal);
      if (signal?.effect === 'noop') {
        noops.set(key, signal.hint);
      } else {
        progressed.add(key);
        if (!isKnownStaleResult(guard, tool, outcome, signal)) hasNovelProgress = true;
      }
    } else {
      failed.set(key, normalizeToolError(outcome));
    }
  }

  for (const key of succeeded) delete streaks[key];
  for (const key of progressed) delete noopStreaks[key];

  if (hasNovelProgress) {
    for (const [key, streak] of Object.entries(streaks)) {
      const { anyUninterrupted: _, ...rest } = streak;
      streaks[key] = { ...rest, uninterrupted: 0 };
    }
    for (const [key, streak] of Object.entries(noopStreaks)) {
      noopStreaks[key] = { ...streak, uninterrupted: 0 };
    }
  }

  for (const [key, error] of failed) {
    if (succeeded.has(key)) continue;

    const previous = streaks[key];
    const repeated = previous?.error === error;
    const count = repeated ? previous.count + 1 : 1;
    const uninterrupted = repeated && !hasNovelProgress ? previous.uninterrupted + 1 : 1;
    const anyCount = previous ? (previous.anyCount ?? previous.count) + 1 : 1;
    const anyUninterrupted =
      previous && !hasNovelProgress ? (previous.anyUninterrupted ?? previous.uninterrupted) + 1 : 1;
    streaks[key] = {
      ...(anyCount > count && { anyCount }),
      ...(anyUninterrupted > uninterrupted && { anyUninterrupted }),
      count,
      error,
      uninterrupted,
    };
  }

  for (const [key, hint] of noops) {
    if (progressed.has(key)) continue;

    const previous = noopStreaks[key];
    noopStreaks[key] = {
      count: (previous?.count ?? 0) + 1,
      ...((hint ?? previous?.hint) && { hint: hint ?? previous?.hint }),
      uninterrupted: previous && !hasNovelProgress ? previous.uninterrupted + 1 : 1,
    };
  }

  const hasErrors = Object.keys(streaks).length > 0;
  const hasNoops = Object.keys(noopStreaks).length > 0;
  if (!hasErrors && !hasNoops) {
    if (!guard?.errorStreaks && !guard?.noopStreaks) return guard;
    const { errorStreaks: _e, noopStreaks: _n, ...rest } = guard;
    return rest;
  }

  const next = { ...guard, counts: guard?.counts ?? {} };
  if (hasErrors) next.errorStreaks = streaks;
  else delete next.errorStreaks;
  if (hasNoops) next.noopStreaks = noopStreaks;
  else delete next.noopStreaks;
  return next;
};

/**
 * The call that shows the model is stuck on failing calls: every call of its
 * turn goes to an API that has failed up to the stop limit without novel
 * progress in between. A turn that also tries something else is let through.
 */
export const findStuckToolError = (
  guard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
): { apiName: string; count: number; sameError: boolean } | undefined => {
  if (toolsCalling.length === 0) return undefined;

  const streakOf = (tool: ChatToolPayload) => guard?.errorStreaks?.[apiKeyOf(tool)];
  const hitLimit = (tool: ChatToolPayload) => {
    const streak = streakOf(tool);
    if (!streak) return false;
    return (
      streak.uninterrupted >= TOOL_ERROR_STOP_LIMIT ||
      (streak.anyUninterrupted ?? streak.uninterrupted) >= TOOL_ERROR_STOP_LIMIT
    );
  };
  if (!toolsCalling.every(hitLimit)) return undefined;

  const first = streakOf(toolsCalling[0])!;
  const sameError = first.uninterrupted >= TOOL_ERROR_STOP_LIMIT;
  return {
    apiName: toolsCalling[0].apiName,
    count: sameError ? first.uninterrupted : (first.anyUninterrupted ?? first.uninterrupted),
    sameError,
  };
};

/**
 * The call that shows the model is stuck on repeated no-op calls: every call
 * of its turn goes to an API that returned `repeatSignal.effect === 'noop'`
 * up to {@link TOOL_NOOP_STOP_LIMIT} times without novel progress in between.
 */
export const findStuckToolNoop = (
  guard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
): { apiName: string; count: number } | undefined => {
  if (toolsCalling.length === 0) return undefined;

  const streakOf = (tool: ChatToolPayload) => guard?.noopStreaks?.[apiKeyOf(tool)];
  if (!toolsCalling.every((tool) => (streakOf(tool)?.uninterrupted ?? 0) >= TOOL_NOOP_STOP_LIMIT))
    return undefined;

  const [first] = toolsCalling;
  return { apiName: first.apiName, count: streakOf(first)!.uninterrupted };
};
