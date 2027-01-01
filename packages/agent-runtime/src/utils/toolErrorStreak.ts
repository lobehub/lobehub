import type { ChatToolPayload } from '@lobechat/types';

import type { AgentState } from '../types';
import { rememberArgumentConflicts } from './toolArgumentConflict';

/**
 * Failures in a row of one API with the same error before the model is told
 * so. Two can be an honest correction that missed; the third is a pattern.
 */
export const TOOL_ERROR_FEEDBACK_LIMIT = 3;

/**
 * Failures in a row of one API with the same error, with no other tool call
 * succeeding in between, before the run is stopped. By then the model has read
 * the feedback above on every one of the last {@link TOOL_ERROR_FEEDBACK_LIMIT}+
 * failures and has nothing new to work with.
 */
export const TOOL_ERROR_STOP_LIMIT = 20;

export interface ToolErrorStreak {
  /** Turns in a row in which this API failed with the same error. */
  count: number;
  /** The normalized error. */
  error: string;
  /** Like {@link count}, but started over when any other tool call succeeds. */
  uninterrupted: number;
}

interface ToolOutcome {
  content: unknown;
  error?: unknown;
  success: boolean;
}

type ToolIdentity = Pick<ChatToolPayload, 'apiName' | 'identifier'>;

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

const buildRepeatedToolErrorNote = (apiName: string, count: number) =>
  `[Repeated failure] ${apiName} has now failed ${count} times in a row with this same error. Calling it again the same way will fail again. Re-read the error and the parameter descriptions of this tool, then change what causes it: correct or leave out the argument the error is about, or use a different tool. If neither is possible, stop and tell the user what is blocking you.`;

/**
 * Adds the feedback to a failed result that repeats the API's previous error.
 *
 * `updateToolCallRepeatGuard` and `updateStaleToolCallGuard` key on arguments,
 * so a model that rewords a rejected call every turn (71 `fill` calls refused
 * with the same "oldText only works on a code editor ref") passes both of them.
 */
export const withRepeatedToolErrorNote = <T extends ToolOutcome>(
  state: Pick<AgentState, 'toolCallRepeatGuard'>,
  tool: ToolIdentity,
  result: T,
): T => {
  if (result.success) return result;

  const previous = state.toolCallRepeatGuard?.errorStreaks?.[apiKeyOf(tool)];
  if (!previous || previous.error !== normalizeToolError(result)) return result;

  const count = previous.count + 1;
  if (count < TOOL_ERROR_FEEDBACK_LIMIT) return result;

  const note = buildRepeatedToolErrorNote(tool.apiName, count);
  const content = typeof result.content === 'string' ? result.content : '';
  return { ...result, content: content ? `${content}\n\n${note}` : note };
};

const countStreaks = (
  guard: AgentState['toolCallRepeatGuard'],
  results: Array<{ outcome: ToolOutcome; tool: ToolIdentity }>,
): AgentState['toolCallRepeatGuard'] => {
  if (results.length === 0) return guard;

  const streaks: Record<string, ToolErrorStreak> = { ...guard?.errorStreaks };
  const succeeded = new Set<string>();
  const failed = new Map<string, string>();
  for (const { outcome, tool } of results) {
    if (outcome.success) succeeded.add(apiKeyOf(tool));
    else failed.set(apiKeyOf(tool), normalizeToolError(outcome));
  }

  for (const key of succeeded) delete streaks[key];
  if (succeeded.size > 0) {
    for (const [key, streak] of Object.entries(streaks)) {
      streaks[key] = { ...streak, uninterrupted: 0 };
    }
  }

  for (const [key, error] of failed) {
    if (succeeded.has(key)) continue;

    const previous = streaks[key];
    const repeated = previous?.error === error;
    streaks[key] = {
      count: repeated ? previous.count + 1 : 1,
      error,
      uninterrupted: repeated && succeeded.size === 0 ? previous.uninterrupted + 1 : 1,
    };
  }

  if (Object.keys(streaks).length > 0) {
    return { ...guard, counts: guard?.counts ?? {}, errorStreaks: streaks };
  }
  if (!guard?.errorStreaks) return guard;

  const { errorStreaks: _, ...rest } = guard;
  return rest;
};

/**
 * Folds one turn's results into the streaks. An API counts once per turn, and
 * not at all when any of its calls succeeded: siblings of one turn were sent
 * before the model could read each other's errors. Arguments that a tool
 * refused together are remembered too.
 */
export const updateToolErrorStreaks = (
  guard: AgentState['toolCallRepeatGuard'],
  results: Array<{ outcome: ToolOutcome; tool: ToolIdentity }>,
) => rememberArgumentConflicts(countStreaks(guard, results), results);

/**
 * The call that shows the model is stuck on one error: every call of its turn
 * goes to an API that has failed the same way up to the stop limit. A turn that
 * also tries something else is let through.
 */
export const findStuckToolError = (
  guard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
): { apiName: string; count: number } | undefined => {
  if (toolsCalling.length === 0) return undefined;

  const streakOf = (tool: ChatToolPayload) => guard?.errorStreaks?.[apiKeyOf(tool)];
  if (!toolsCalling.every((tool) => (streakOf(tool)?.uninterrupted ?? 0) >= TOOL_ERROR_STOP_LIMIT))
    return undefined;

  const [first] = toolsCalling;
  return { apiName: first.apiName, count: streakOf(first)!.uninterrupted };
};
