import type { ChatToolPayload } from '@lobechat/types';

import type { AgentState } from '../types';

/**
 * A tool that refuses some of its arguments together names them on the error of the failed
 * result, as `conflictingArguments`. The refusal holds for the whole run whatever the other
 * arguments say, so the next call that sends them together is answered without running: a
 * model that only reworded `content` had the same Channel post refused 20 times in a row.
 * A call that leaves one of them out runs.
 */
const conflictOf = (error: unknown): string[] | undefined => {
  const names = (error as { conflictingArguments?: unknown } | null | undefined)
    ?.conflictingArguments;
  if (!Array.isArray(names) || names.length < 2) return;

  return names.every((name) => typeof name === 'string') ? names : undefined;
};

const apiKeyOf = ({ apiName, identifier }: Pick<ChatToolPayload, 'apiName' | 'identifier'>) =>
  JSON.stringify([identifier, apiName]);

const parseArguments = (value: string): Record<string, unknown> => {
  try {
    return JSON.parse(value) ?? {};
  } catch {
    return {};
  }
};

/** Models send an argument they mean to leave out as `null` or an empty string. */
const isSent = (value: unknown) => value !== undefined && value !== null && value !== '';

/** Adds the conflicts one turn's results named to the guard. */
export const rememberArgumentConflicts = (
  guard: AgentState['toolCallRepeatGuard'],
  results: Array<{
    outcome: { error?: unknown; success: boolean };
    tool: Pick<ChatToolPayload, 'apiName' | 'identifier'>;
  }>,
): AgentState['toolCallRepeatGuard'] => {
  let next = guard;
  for (const { outcome, tool } of results) {
    const conflict = outcome.success ? undefined : conflictOf(outcome.error);
    if (!conflict) continue;

    const key = apiKeyOf(tool);
    const known = next?.argumentConflicts?.[key] ?? [];
    if (known.some((names) => JSON.stringify(names) === JSON.stringify(conflict))) continue;

    next = {
      ...next,
      argumentConflicts: { ...next?.argumentConflicts, [key]: [...known, conflict] },
      counts: next?.counts ?? {},
    };
  }
  return next;
};

/** The calls that send arguments together which their API has already refused together. */
export const findArgumentConflicts = (
  guard: AgentState['toolCallRepeatGuard'],
  toolsCalling: ChatToolPayload[],
  rejectedCallIds: ReadonlySet<string>,
) => {
  const calls: Array<{ conflict: string[]; limit: number; toolCalling: ChatToolPayload }> = [];
  for (const toolCalling of toolsCalling) {
    const known = guard?.argumentConflicts?.[apiKeyOf(toolCalling)];
    if (!known || rejectedCallIds.has(toolCalling.id)) continue;

    const sent = parseArguments(toolCalling.arguments);
    const conflict = known.find((names) => names.every((name) => isSent(sent[name])));
    if (conflict) calls.push({ conflict, limit: 0, toolCalling });
  }
  return calls;
};

/** What the model reads back. It names the way out, so that it does not reword the rest. */
export const buildArgumentConflictContent = (
  { apiName }: Pick<ChatToolPayload, 'apiName'>,
  conflict: string[],
) =>
  `Tool call not executed: ${apiName} already refused ${conflict.join(' and ')} together, and this call sends them together again. Leave out at least one of them, as the parameter descriptions say, then call it again. Changing other arguments does not help.`;
