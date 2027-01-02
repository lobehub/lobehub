import { LOADING_FLAT } from '@lobechat/const';
import type { ChatToolPayload } from '@lobechat/types';
import { and, asc, eq, gte, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type {
  StreamEvent,
  StreamHistoryPage,
} from '@/server/modules/AgentRuntime/StreamEventManager';

import { type HostOperation, isEnded } from '../host/operation';
import { findTurn, openTurn, type TurnCaller } from './access';
import type { TurnServices } from './services';
import { readView } from './view';

type Services = Pick<TurnServices, 'db' | 'view'>;
type Part = Pick<StreamEvent, 'data' | 'type'>;

/** What was written for a turn, or of it `since` then, in the order it was written. */
export const writtenRows = async (
  db: LobeChatDatabase,
  { id, topicId, userId }: HostOperation,
  since?: Date,
) =>
  topicId
    ? db
        .select({
          /** In microseconds, by which the calls of one answer differ. */
          at: sql<string>`(extract(epoch from ${messages.createdAt}) * 1000000)::bigint`,
          callId: messagePlugins.toolCallId,
          content: messages.content,
          createdAt: messages.createdAt,
          error: messagePlugins.error,
          id: messages.id,
          metadata: messages.metadata,
          intervention: messagePlugins.intervention,
          reasoning: messages.reasoning,
          role: messages.role,
          state: messagePlugins.state,
          tool: {
            apiName: messagePlugins.apiName,
            arguments: messagePlugins.arguments,
            identifier: messagePlugins.identifier,
            type: messagePlugins.type,
          },
          tools: messages.tools,
          updatedAt: messages.updatedAt,
        })
        .from(messages)
        .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
        .where(
          and(
            eq(messages.topicId, topicId),
            eq(messages.userId, userId),
            sql`${messages.metadata} ->> 'operationId' = ${id}`,
            notTrashed(messages.isDeleted),
            since && gte(messages.createdAt, since),
          ),
        )
        .orderBy(asc(messages.createdAt), asc(messages.id))
    : [];
export type WrittenRow = Awaited<ReturnType<typeof writtenRows>>[number];

/**
 * An id says how much of the turn its reader has: `<message * 1000 + attempt>-<place in it>`, where
 * a message counts as the time it was added. That stays the same when another one is deleted. It
 * has the form and the order of the ids the previous engine stores, which its clients rely on.
 * Those clients compare ids as integers of any size.
 */
export const attempts = 1000n;
/** Behind everything. A turn that ended gets no more messages, but any it has can be deleted. */
export const theEnd = 10n ** 19n;
/** Behind the length of a text, its id keeps a sum of it, to notice when another replaced it. */
const sums = 0x1_0000;
export const place = {
  start: 1,
  stream: 2,
  reasoning: 2 * sums,
  text: 2 ** 51,
  tools: 2 ** 52,
  end: 2 ** 52 + 1,
};

const sumOf = (text: string) => {
  let sum = 0;
  for (let i = 0; i < text.length; i += 1) sum = (sum * 31 + text.charCodeAt(i)) % sums;
  return sum;
};
const reach = (from: number, text: string) => from + text.length * sums + sumOf(text);

/** By the same rule by which Go finds calls without a result, see `OpenCalls` in `watch.sql`. */
export const hasResult = ({ content, error, intervention, metadata, state }: WrittenRow) => {
  if (intervention?.status === 'pending') return false;
  if ((content && content !== LOADING_FLAT) || metadata?.toolExecutionTimeMs !== undefined)
    return true;
  return !!error && (state as { status?: string } | null)?.status !== 'pending';
};

/**
 * Tells the texts of an answer that follow the place a reader is at. Returns the number of the
 * attempt they are from: it grows when the model was asked again, so that the text began anew.
 */
export const tellTexts = (
  { reasoning, text }: { reasoning: string; text: string },
  had: { attempt: bigint; place: number } | undefined,
  show: (attempt: bigint, where: number, part: Part) => void,
  beginAnew: (attempt: bigint) => void = () => {},
) => {
  let attempt = had?.attempt ?? 0n;
  for (const [from, to, whole, chunk] of [
    [
      place.reasoning,
      place.text,
      reasoning,
      (t: string) => ({ chunkType: 'reasoning', reasoning: t }),
    ],
    [place.text, place.tools, text, (t: string) => ({ chunkType: 'text', content: t })],
  ] as const) {
    const isHere = !!had && had.place >= from && had.place < to;
    let known = isHere ? Math.floor((had.place - from) / sums) : 0;
    if (isHere && had.place !== reach(from, whole.slice(0, known))) {
      attempt += 1n;
      known = 0;
      beginAnew(attempt);
    }
    if (whole.length > known)
      show(attempt, reach(from, whole), { data: chunk(whole.slice(known)), type: 'stream_chunk' });
  }
  return attempt;
};

const endReason = ({ status }: HostOperation) => (status === 'abandoned' ? 'error' : status);

/**
 * The events of a turn after the ones a client has, for clients that read a run from the server and
 * use the gateway only to learn that there is more. The previous engine keeps every event of a run
 * for them. Go keeps the state of a turn instead, and that is enough: the id of the last event a
 * client has tells what is still missing. So nothing is stored for them, and an end is only told
 * while it is true: a turn that waits for a person ends for such a client, and one that went on
 * after the answer does not.
 */
export async function turnEvents(
  { db, view }: Services,
  caller: TurnCaller,
  turnId: string,
  { cursor = '0', limit = 200 }: { cursor?: string; limit?: number } = {},
): Promise<StreamHistoryPage> {
  const { scope } = await openTurn(db, turnId, caller);
  const live = await readView(view, turnId, scope === 'owner' ? 'owner' : 'visitor');
  // In this order: what the engine no longer holds is stored, and so is every message of a turn
  // that is stored as ended or as waiting.
  const operation = await findTurn(db, turnId);
  const rows = await writtenRows(db, operation);
  const ended = isEnded(operation);
  const stops = ended || operation.status === 'waiting_for_human';

  const [major, minor = '0'] = cursor.split('-');
  const at = BigInt(major);
  const after = Number(minor);
  const had = { attempt: at % attempts, message: at / attempts, place: after };
  const events: StreamEvent[] = [];
  let stepIndex = 0;

  const tell = (message: bigint, attempt: bigint, where: number, part: Part, time?: Date) => {
    const major = message * attempts + attempt;
    if (major < at || (major === at && where <= after)) return;
    events.push({
      ...part,
      id: `${major}-${where}`,
      operationId: turnId,
      stepIndex,
      timestamp: (time ?? operation.updatedAt).getTime(),
    });
  };

  if (cursor === '0')
    tell(0n, 0n, 1, { data: {}, type: 'agent_runtime_init' }, operation.createdAt);

  for (const [index, row] of rows.entries()) {
    const message = BigInt(row.at);
    const isPassed = stops || index < rows.length - 1;
    let attempt = had.message === message ? had.attempt : 0n;
    if (row.role === 'assistant') {
      if (index > 0) stepIndex += 1;
      const shown = shownText(row, live, isPassed);
      const show = (where: number, part: Part) =>
        tell(message, attempt, where, part, row.createdAt);
      show(place.start, { data: {}, type: 'step_start' });
      show(place.stream, { data: { assistantMessage: { id: row.id } }, type: 'stream_start' });
      attempt = tellTexts(
        shown,
        had.message === message ? had : undefined,
        (current, where, part) => tell(message, current, where, part, row.createdAt),
        (current) =>
          tell(message, current, place.stream, { data: {}, type: 'stream_end' }, row.createdAt),
      );
      if (!shown.isComplete) break;
      const toolsCalling = (row.tools as ChatToolPayload[] | null) ?? [];
      if (toolsCalling.length > 0)
        show(place.tools, {
          data: { chunkType: 'tools_calling', toolsCalling },
          type: 'stream_chunk',
        });
      show(place.end, { data: { finalContent: shown.text, toolsCalling }, type: 'stream_end' });
    } else if (row.role === 'tool') {
      // The rows of all calls are there before the first one starts, so one that follows says
      // nothing. The results are told in the order of the calls, as an id tells one place.
      const isDone = hasResult(row);
      if (!isDone && !ended) break;
      tell(
        message,
        attempt,
        place.start,
        {
          data: {
            isSuccess: isDone && !row.error,
            payload: { toolCalling: { ...row.tool, id: row.callId } },
            result: { content: row.content, ...(!!row.error && { error: row.error }) },
          },
          type: 'tool_end',
        },
        row.createdAt,
      );
    }
  }

  if (stops) {
    const owner = scope === 'owner';
    // What follows a wait is added later than the wait was stored, and has to come behind its end.
    const waitsSince = [
      BigInt(operation.updatedAt.getTime()) * 1000n,
      BigInt(rows.at(-1)?.at ?? 0),
    ].reduce((a, b) => (a > b ? a : b));
    tell(ended ? theEnd : waitsSince, attempts - 1n, place.start, {
      data: {
        finalState: {
          ...(owner && operation.cost && { cost: operation.cost }),
          ...(owner && operation.usage && { usage: operation.usage }),
          ...(operation.error && { error: operation.error }),
          status: operation.status,
          stepCount: operation.stepCount ?? 0,
        },
        reason: endReason(operation),
        stepCount: operation.stepCount ?? 0,
      },
      type: 'agent_runtime_end',
    });
  }

  const page = events.slice(0, limit);
  return {
    available: true,
    events: page,
    hasMore: events.length > limit,
    nextCursor: page.at(-1)?.id ?? cursor,
  };
}

/** Go stores an answer when it is complete. Until then the engine has what there is of it. */
export function shownText(
  row: WrittenRow,
  live: Awaited<ReturnType<typeof readView>>,
  isPassed: boolean,
) {
  const stored = row.content && row.content !== LOADING_FLAT ? row.content : '';
  const isComplete = isPassed || !!stored || !!row.tools?.length;
  const current = !isComplete && live?.messageId === row.id ? live : undefined;
  return {
    isComplete,
    reasoning: (isComplete ? row.reasoning?.content : current?.reasoning) ?? '',
    text: isComplete ? stored : (current?.text ?? ''),
  };
}
