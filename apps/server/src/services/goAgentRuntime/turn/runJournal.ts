import type { GetViewResponse } from '@lobechat/proto/agent-runtime/turn';

import type { LobeChatDatabase } from '@/database/type';
import type {
  StreamEvent,
  StreamHistoryPage,
} from '@/server/modules/AgentRuntime/StreamEventManager';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { type HostOperation, isEnded } from '../host/operation';
import { findTurn } from './access';
import { hasResult, type WrittenRow, writtenRows } from './journal';
import { latestPart, runEvents } from './runEvents';
import { turnServices } from './services';
import { shownView } from './view';

type View = (init: { turnId: string; visibility: string }) => Promise<GetViewResponse>;

/** How often the engine is asked for more. */
const lookMs = 300;
/** After news, when the database is read: a result is stored soon after the engine has it. */
const readAfterMs = [0, 300, 1000, 3000];
/** How long it is not read without news, and at first while the engine does not answer. */
const quietMs = 30_000;
const lostMs = 3000;

/** The last question about each turn that somebody reads. */
const asked = new Map<string, { answer: Promise<GetViewResponse>; at: number; isOpen: boolean }>();

/**
 * However many connections read a run, the engine is asked once for all of them. Whether one may
 * read the run was decided before, and they all see the same.
 */
export const sharedView =
  (view: View): View =>
  (init) => {
    const { turnId } = init;
    const last = asked.get(turnId);
    if (last && (last.isOpen || Date.now() - last.at < lookMs)) return last.answer;
    const question = { answer: view(init), at: Date.now(), isOpen: true };
    asked.set(turnId, question);
    const close = () => {
      question.isOpen = false;
      setTimeout(() => {
        if (asked.get(turnId) === question) asked.delete(turnId);
      }, lookMs);
    };
    question.answer.then(close, close);
    return question.answer;
  };

const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms));

/** What changes whenever there is more to read than another piece of a text. */
const newsOf = ({ dispatches, epoch, llmCalls, phase }: GetViewResponse, live: LiveView) =>
  JSON.stringify([
    phase,
    String(epoch),
    live.status,
    live.messageId,
    live.stepIndex,
    llmCalls.map(({ state }) => state),
    dispatches.map(({ dispatchId }) => dispatchId),
    live.openCalls?.length,
  ]);
type LiveView = NonNullable<ReturnType<typeof shownView>>;

/** A row whose events the reader has. A long turn is not kept in memory for each of its readers. */
const brief = (row: WrittenRow): WrittenRow => ({
  ...row,
  content: row.content && '.',
  reasoning: null,
  ...(hasResult(row) && { state: null }),
});

/**
 * The events of one turn for a reader that stays, see `runEvents`. The caller decides who may read.
 * The engine is asked how far the turn is, which reads no database, and the messages are only read
 * after it says that some were added. The engine need not be there for a turn that has ended.
 */
export function runJournal(
  db: LobeChatDatabase,
  turnId: string,
  view: View | undefined = readGoAgentRuntimeDeployment()
    ? sharedView(turnServices(db).view)
    : undefined,
) {
  let stored: { operation: HostOperation; rows: WrittenRow[] } | undefined;
  let readAt = 0;
  let news: string | undefined;
  let due: number[] = [];
  /** Without the engine only the database tells more. It is asked less and less often. */
  let lostFor = lostMs;
  let isWarned = false;

  /** Undefined without the engine, or a record of the turn. */
  const look = async () => {
    try {
      const found = await view?.({ turnId, visibility: 'owner' });
      const live = found && shownView(found);
      if (!live) return;
      lostFor = lostMs;
      const latest = newsOf(found, live);
      if (latest !== news) {
        news = latest;
        due = readAfterMs.map((ms) => Date.now() + ms);
      }
      return live;
    } catch (error) {
      if (!isWarned) turnLog.warn('Cannot read how far a turn is', { error, operationId: turnId });
      isWarned = true;
    }
  };

  /** Of what was read before, only the last answer can still change. */
  const read = async (keeps = (row: WrittenRow) => row) => {
    const operation = await findTurn(db, turnId);
    const last = stored?.rows.findLast(({ role }) => role === 'assistant');
    const added = await writtenRows(db, operation, last?.createdAt);
    const before = last
      ? stored!.rows
          .filter(({ createdAt }) => createdAt.getTime() < last.createdAt.getTime())
          .map(keeps)
      : [];
    readAt = Date.now();
    stored = { operation, rows: [...before, ...added] };
    return stored;
  };

  return {
    /** The first pages: everything that is there. */
    getStreamHistoryPage: async (
      _id: string,
      cursor: string = latestPart,
      limit = 200,
    ): Promise<StreamHistoryPage> => {
      // In this order: what the engine no longer holds is stored.
      const known = stored?.operation ?? (await findTurn(db, turnId));
      const live = isEnded(known) ? undefined : await look();
      const { operation, rows } = await read();
      const events = runEvents(operation, rows, live, cursor);
      const page = events.slice(0, limit);
      return {
        available: true,
        events: page,
        hasMore: events.length > limit,
        nextCursor: page.at(-1)?.id ?? cursor,
      };
    },
    /** Waits for more, at most `blockMs`. */
    readEventsOnce: async (
      _id: string,
      lastEventId: string = latestPart,
      blockMs = 5000,
    ): Promise<{ events: StreamEvent[]; lastEventId: string }> => {
      const until = Date.now() + blockMs;
      while (true) {
        const live = await look();
        const now = Date.now();
        const isDue = due.some((at) => at <= now);
        due = due.filter((at) => at > now);
        const isQuiet = now - readAt >= (live ? quietMs : lostFor);
        if (isQuiet && !live) lostFor = Math.min(lostFor * 2, quietMs);
        const { operation, rows } = !stored || isDue || isQuiet ? await read(brief) : stored;
        const events = runEvents(operation, rows, live, lastEventId);
        if (events.length > 0) return { events, lastEventId: events.at(-1)!.id! };
        if (Date.now() + lookMs >= until) return { events, lastEventId };
        await sleep(lookMs);
      }
    },
    start: latestPart,
  };
}
