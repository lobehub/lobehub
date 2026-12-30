import { LOADING_FLAT } from '@lobechat/const';
import type { ChatToolPayload } from '@lobechat/types';
import { and, asc, eq, sql } from 'drizzle-orm';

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

/** What was written for a turn, in the order it was written. */
const writtenRows = async (db: LobeChatDatabase, { id, topicId, userId }: HostOperation) =>
  topicId
    ? db
        .select({
          callId: messagePlugins.toolCallId,
          content: messages.content,
          createdAt: messages.createdAt,
          error: messagePlugins.error,
          id: messages.id,
          intervention: messagePlugins.intervention,
          reasoning: messages.reasoning,
          role: messages.role,
          tool: {
            apiName: messagePlugins.apiName,
            arguments: messagePlugins.arguments,
            identifier: messagePlugins.identifier,
            type: messagePlugins.type,
          },
          tools: messages.tools,
        })
        .from(messages)
        .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
        .where(
          and(
            eq(messages.topicId, topicId),
            eq(messages.userId, userId),
            sql`${messages.metadata} ->> 'operationId' = ${id}`,
            notTrashed(messages.isDeleted),
          ),
        )
        .orderBy(asc(messages.createdAt), asc(messages.id))
    : [];
type Row = Awaited<ReturnType<typeof writtenRows>>[number];

/**
 * An id says how much of the turn its reader has: `<message * 1000 + attempt>-<place in it>`. It
 * has the form and the order of the ids the previous engine stores, which its clients rely on.
 */
const attempts = 1000;
/** Behind the length of a text, its id keeps a sum of it, to notice when another replaced it. */
const sums = 0x1_0000;
const place = {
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
  const stops = isEnded(operation) || operation.status === 'waiting_for_human';

  const [at, after = 0] = cursor.split('-').map(Number);
  const had = { attempt: at % attempts, message: Math.floor(at / attempts), place: after };
  const events: StreamEvent[] = [];
  let stepIndex = 0;

  const tell = (message: number, attempt: number, where: number, part: Part, time?: Date) => {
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

  if (cursor === '0') tell(0, 0, 1, { data: {}, type: 'agent_runtime_init' }, operation.createdAt);

  for (const [index, row] of rows.entries()) {
    const message = index + 1;
    const isLast = index === rows.length - 1;
    const isPassed = !isLast || stops;
    let attempt = had.message === message ? had.attempt : 0;
    if (row.role === 'assistant') {
      if (index > 0) stepIndex += 1;
      const shown = shownText(row, live, isPassed);
      const show = (where: number, part: Part) =>
        tell(message, attempt, where, part, row.createdAt);
      show(place.start, { data: {}, type: 'step_start' });
      show(place.stream, { data: { assistantMessage: { id: row.id } }, type: 'stream_start' });
      for (const [from, to, text, chunk] of [
        [
          place.reasoning,
          place.text,
          shown.reasoning,
          (t: string) => ({ chunkType: 'reasoning', reasoning: t }),
        ],
        [place.text, place.tools, shown.text, (t: string) => ({ chunkType: 'text', content: t })],
      ] as const) {
        const isHere = had.message === message && had.place >= from && had.place < to;
        let known = isHere ? Math.floor((had.place - from) / sums) : 0;
        if (isHere && had.place !== reach(from, text.slice(0, known))) {
          // The model was asked again, so the text began anew.
          attempt += 1;
          known = 0;
          show(place.stream, { data: {}, type: 'stream_end' });
        }
        if (text.length > known)
          show(reach(from, text), { data: chunk(text.slice(known)), type: 'stream_chunk' });
      }
      if (!shown.isComplete) break;
      const toolsCalling = (row.tools as ChatToolPayload[] | null) ?? [];
      if (toolsCalling.length > 0)
        show(place.tools, {
          data: { chunkType: 'tools_calling', toolsCalling },
          type: 'stream_chunk',
        });
      show(place.end, { data: { finalContent: shown.text, toolsCalling }, type: 'stream_end' });
    } else if (row.role === 'tool') {
      const isOpen =
        row.intervention?.status === 'pending' ||
        live?.openCalls?.some((call) => call.toolMessageId === row.id) ||
        (!isPassed && !row.content && !row.error);
      if (isOpen) break;
      tell(
        message,
        attempt,
        place.start,
        {
          data: {
            isSuccess: !row.error,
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
    tell(rows.length + 1, 0, place.start, {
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
function shownText(row: Row, live: Awaited<ReturnType<typeof readView>>, isPassed: boolean) {
  const stored = row.content && row.content !== LOADING_FLAT ? row.content : '';
  const isComplete = isPassed || !!stored || !!row.tools?.length;
  const current = !isComplete && live?.messageId === row.id ? live : undefined;
  return {
    isComplete,
    reasoning: (isComplete ? row.reasoning?.content : current?.reasoning) ?? '',
    text: isComplete ? stored : (current?.text ?? ''),
  };
}
