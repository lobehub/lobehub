import type { ChatToolPayload } from '@lobechat/types';

import type { StreamEvent } from '@/server/modules/AgentRuntime/StreamEventManager';

import { type HostOperation, isEnded } from '../host/operation';
import {
  attempts,
  hasResult,
  place,
  shownText,
  tellTexts,
  theEnd,
  type WrittenRow,
} from './journal';
import type { readView } from './view';

type Part = Pick<StreamEvent, 'data' | 'type'>;

/** Where a reader begins that names no event: behind the last answer of a person. */
export const latestPart = 'latest';

/** What is told of the calls of one answer of the model, in the order it is told. */
type Stage =
  /** The calls that need nobody. */
  | { kind: 'calls'; rows: WrittenRow[] }
  /** A person decided about these, before which the turn waited. */
  | { kind: 'decided'; rows: WrittenRow[] }
  /** Nobody decided about the others. */
  | { kind: 'open' };

const stagesOf = (rows: WrittenRow[]): Stage[] => {
  const calls = rows.filter(({ intervention }) => !intervention?.batchId);
  const decisions = new Map<string, WrittenRow[]>();
  let open = false;
  for (const row of rows) {
    const { batchId, resolutionRequestId, status } = row.intervention ?? {};
    if (!batchId) continue;
    if (resolutionRequestId && (status === 'approved' || status === 'rejected'))
      decisions.set(resolutionRequestId, [...(decisions.get(resolutionRequestId) ?? []), row]);
    else open = true;
  }
  // One decision is carried out before the next, so only calls of the last one have no result.
  const settledAt = (group: WrittenRow[]) =>
    group.every(hasResult)
      ? Math.max(...group.map(({ updatedAt }) => updatedAt.getTime()))
      : Number.MAX_SAFE_INTEGER;
  return [
    ...(calls.length > 0 ? [{ kind: 'calls' as const, rows: calls }] : []),
    ...[...decisions.values()]
      .sort((a, b) => settledAt(a) - settledAt(b))
      .map((rows) => ({ kind: 'decided' as const, rows })),
    ...(open ? [{ kind: 'open' as const }] : []),
  ];
};

/** What a person answered, or refused, is stored as the result of a call that was never made. */
const isMade = (row: WrittenRow) =>
  row.intervention?.status !== 'rejected' &&
  (row.metadata?.toolExecutionTimeMs !== undefined || !hasResult(row));

/** A call that was stopped with its turn has a text in place of its result. */
const isOver = (row: WrittenRow) => hasResult(row) && row.intervention?.status !== 'aborted';

const toolOf = ({ callId, tool }: WrittenRow) => ({ ...tool, id: callId });

const failureOf = ({ error }: HostOperation) => {
  const { body, message, name, type } = (error ?? {}) as Record<string, any>;
  return {
    error: message || body?.error?.message || body?.message || type,
    errorType: type || name,
  };
};

/**
 * The events of a turn as the previous engine stores them for a run, for the public API. They tell
 * more than those of `turnEvents`, which our own clients read: every step, and the start of a call.
 *
 * For the answer of a person the previous engine starts another run, whose steps and requests count
 * from zero. Here the same turn goes on, so its events come in parts that each begin like a run.
 *
 * An id says how much of the turn its reader has, see `turnEvents`. Within the calls of one answer
 * it is the number of the stage, a bit for each call that is over, and a place for the rest. So
 * calls that run at once are told as they end, and a reader that comes back misses none.
 */
export function runEvents(
  operation: HostOperation,
  rows: WrittenRow[],
  live: Awaited<ReturnType<typeof readView>>,
  cursor: string,
): StreamEvent[] {
  const ended = isEnded(operation);
  const waits = operation.status === 'waiting_for_human';
  const [major, minor = '0'] = (cursor === latestPart ? '0' : cursor).split('-');
  const had = { major: BigInt(major), minor: BigInt(minor) };
  const events: StreamEvent[] = [];
  /** Where the last part begins. */
  let part = 0;
  let step = 0;
  let llmCalls = 0;

  const tell = (major: bigint, minor: bigint, event: Part, time = operation.updatedAt) => {
    if (major < had.major || (major === had.major && minor <= had.minor)) return;
    events.push({
      ...event,
      id: `${major}-${minor}`,
      operationId: operation.id,
      stepIndex: step,
      timestamp: time.getTime(),
    });
  };
  const counted = (type: 'step_complete' | 'step_start'): Part => ({ data: { llmCalls }, type });
  const init: Part = { data: {}, type: 'agent_runtime_init' };

  /** Whether the answer is complete. */
  const tellAnswer = (row: WrittenRow, isLast: boolean) => {
    const message = BigInt(row.at);
    const attempt = had.major % attempts;
    // The last number belongs to the calls of the answer.
    const isHere = had.major / attempts === message && attempt < attempts - 1n;
    const show = (attempt: bigint, where: number, event: Part) =>
      tell(message * attempts + attempt, BigInt(where), event, row.createdAt);
    const shown = shownText(row, live, ended || waits || !isLast);
    const toolsCalling = (row.tools as ChatToolPayload[] | null) ?? [];

    show(isHere ? attempt : 0n, place.start, counted('step_start'));
    const last = tellTexts(shown, isHere ? { attempt, place: Number(had.minor) } : undefined, show);
    // An answer that was cut is stored like a complete one. Without calls, only what follows tells.
    const isCut = isLast && operation.status !== 'done' && toolsCalling.length === 0;
    if (!shown.isComplete || isCut) return false;
    show(last, place.end, {
      data: { finalContent: shown.text, reasoning: shown.reasoning || undefined, toolsCalling },
      type: 'stream_end',
    });
    llmCalls += 1;
    show(last, place.end + 1, counted('step_complete'));
    step += 1;
    return true;
  };

  /** Whether every call has a result. */
  const tellCalls = (answer: WrittenRow, calls: WrittenRow[], isLast: boolean) => {
    const asked = Math.max((answer.tools as ChatToolPayload[] | null)?.length ?? 0, calls.length);
    if (asked === 0) return true;
    const major = BigInt(answer.at) * attempts + attempts - 1n;
    const everyCall = 1n << BigInt(asked);
    const places = BigInt(asked) + 8n;
    const stages = stagesOf(calls);

    for (const [index, stage] of stages.entries()) {
      const base = BigInt(index) * 2n * everyCall * places;
      const at = (over: bigint, where: number, event: Part, row = answer) =>
        tell(major, base + over * places + BigInt(where), event, row.createdAt);

      if (stage.kind !== 'calls') {
        // The previous engine tells this step twice, unless it began with calls that need nobody.
        if (stages[index - 1]?.kind !== 'calls') at(0n, 1, counted('step_start'));
        at(0n, 2, { data: {}, type: 'step_start' });
      }
      if (stage.kind === 'open') {
        if (waits) at(0n, 3, { data: { reason: operation.status }, type: 'agent_runtime_end' });
        return false;
      }
      if (stage.kind === 'decided') {
        step = 0;
        llmCalls = 0;
        part = events.length;
        at(0n, 4, init);
      }

      const made = stage.kind === 'decided' ? stage.rows.filter(isMade) : stage.rows;
      if (made.length === 0) continue;
      at(0n, 5, counted('step_start'));
      for (const [index, row] of made.entries())
        at(0n, 6 + index, { data: { toolCalling: toolOf(row) }, type: 'tool_start' }, row);
      const isHere = had.major === major && had.minor >= base;
      const known = isHere ? (had.minor - base) / places : 0n;
      let over = known < everyCall ? known : 0n;
      const inOrder = made
        .filter(isOver)
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
      for (const row of inOrder) {
        const bit = 1n << BigInt(calls.indexOf(row));
        if (over & bit) continue;
        over |= bit;
        at(
          over,
          0,
          {
            data: {
              isSuccess: !row.error,
              payload: { toolCalling: toolOf(row) },
              result: { content: row.content },
            },
            type: 'tool_end',
          },
          row,
        );
      }
      if (!made.every(isOver)) return false;
      if (stage.kind === 'calls') {
        if (stages.length > 1) continue;
        // The calls that somebody has to allow get their rows once these are over.
        if (isLast && !ended && calls.length < asked) return false;
      }
      at(everyCall, 0, counted('step_complete'));
      step += 1;
    }
    return calls.length > 0 || !isLast;
  };

  tell(0n, 1n, init, operation.createdAt);
  for (let index = 0; index < rows.length;) {
    const answer = rows[index];
    let next = index + 1;
    while (next < rows.length && rows[next].role !== 'assistant') next += 1;
    const calls = rows.slice(index + 1, next).filter(({ role }) => role === 'tool');
    const isLast = next === rows.length;
    index = next;
    if (answer.role !== 'assistant') continue;
    if (!tellAnswer(answer, isLast) || !tellCalls(answer, calls, isLast)) break;
  }

  if (ended) {
    if (operation.status === 'done') {
      tell(theEnd, 1n, counted('step_start'));
      tell(theEnd, 2n, { data: {}, type: 'step_complete' });
    }
    if (operation.status === 'error')
      tell(theEnd, 1n, { data: failureOf(operation), type: 'error' });
    tell(theEnd, 3n, { data: { reason: operation.status }, type: 'agent_runtime_end' });
  }
  return cursor === latestPart ? events.slice(part) : events;
}
