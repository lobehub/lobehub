// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { GetViewResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messages, topics } from '@/database/schemas';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, ids, seed } from '../host/host.testHelper';
import { runJournal, sharedView } from './runJournal';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const holds = (text: string) =>
  create(GetViewResponseSchema, {
    epoch: 1n,
    found: true,
    viewJson: JSON.stringify({ messageId: ids.assistant, status: 'running', text }),
    viewSeq: 1n,
  });
const end = async (content: string) => {
  await db.update(messages).set({ content }).where(eq(messages.id, ids.assistant));
  await db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, ids.turn));
};
const typesOf = (events: { type: string }[]) => events.map(({ type }) => type);

beforeEach(async () => {
  await seed(db, { toolRow: false });
  await db
    .update(messages)
    .set({ content: '...', tools: null })
    .where(eq(messages.id, ids.assistant));
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

describe('a reader that stays with a run', () => {
  it('gets a growing text from the engine, without a read of the database for each piece', async () => {
    let text = 'One';
    const view = vi.fn(async () => holds(text));
    const journal = runJournal(db, ids.turn, view);
    const { events, nextCursor } = await journal.getStreamHistoryPage(ids.turn);
    expect(typesOf(events)).toEqual(['agent_runtime_init', 'step_start', 'stream_chunk']);

    // What was said to be new is read for a while longer.
    expect((await journal.readEventsOnce(ids.turn, nextCursor!, 3500)).events).toEqual([]);
    const select = vi.spyOn(db, 'select');
    view.mockClear();
    let cursor = nextCursor!;
    for (const more of [' two', ' three', ' four']) {
      text += more;
      const page = await journal.readEventsOnce(ids.turn, cursor, 5000);
      expect(page.events).toMatchObject([{ data: { content: more }, type: 'stream_chunk' }]);
      cursor = page.lastEventId;
    }
    await journal.readEventsOnce(ids.turn, cursor, 1500);
    expect(view.mock.calls.length).toBeGreaterThan(5);
    expect(select).not.toHaveBeenCalled();
  }, 20_000);

  it('asks the engine once for everybody who reads the same run', async () => {
    const view = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return holds('One');
    });
    const readers = Array.from({ length: 20 }, () => runJournal(db, ids.turn, sharedView(view)));
    const read = await Promise.all(
      readers.map(async (journal) => {
        const { nextCursor } = await journal.getStreamHistoryPage(ids.turn);
        return journal.readEventsOnce(ids.turn, nextCursor!, 1500);
      }),
    );
    expect(read.every(({ events }) => events.length === 0)).toBe(true);
    // One reader alone asks about as often.
    expect(view.mock.calls.length).toBeLessThan(15);

    // A failure is not kept for the next one who asks.
    view.mockRejectedValueOnce(new Error('gone'));
    const ask = sharedView(view);
    const another = { turnId: 'another', visibility: 'owner' };
    await expect(ask(another)).rejects.toThrow('gone');
    await new Promise((resolve) => setTimeout(resolve, 350));
    await expect(ask(another)).resolves.toMatchObject({ found: true });
  }, 20_000);

  it('reads the database less and less while the engine does not answer', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    try {
      const warn = vi.spyOn(turnLog, 'warn').mockImplementation(() => {});
      const journal = runJournal(db, ids.turn, vi.fn().mockRejectedValue(new Error('gone')));
      const { nextCursor } = await journal.getStreamHistoryPage(ids.turn);
      const select = vi.spyOn(db, 'select');
      let isOver = false;
      const reading = journal.readEventsOnce(ids.turn, nextCursor!, 180_000).then(() => {
        isOver = true;
      });
      while (!isOver) {
        await vi.advanceTimersByTimeAsync(300);
        await new Promise((resolve) => setImmediate(resolve));
      }
      await reading;
      // After 3, 6, 12 and 24 seconds, then every 30: the run and its messages each time.
      expect(select.mock.calls.length).toBeLessThanOrEqual(2 * 9);
      expect(select.mock.calls.length).toBeGreaterThanOrEqual(2 * 6);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);

  it('gets the end also while the engine does not answer', async () => {
    const view = vi.fn().mockRejectedValue(new Error('gone'));
    const journal = runJournal(db, ids.turn, view);
    const { nextCursor } = await journal.getStreamHistoryPage(ids.turn);
    await end('All of it');
    const { events } = await journal.readEventsOnce(ids.turn, nextCursor!, 5000);
    expect(typesOf(events)).toEqual([
      'stream_chunk',
      'stream_end',
      'step_complete',
      'step_start',
      'step_complete',
      'agent_runtime_end',
    ]);
  }, 20_000);

  it('gets a run that has ended page by page, without the engine', async () => {
    await end('All of it');
    const view = vi.fn();
    const told: string[] = [];
    let cursor: string | undefined = '0';
    for (let more = true; more;) {
      // Each page is another connection.
      const page = await runJournal(db, ids.turn, view).getStreamHistoryPage(ids.turn, cursor, 2);
      expect(page.events.length).toBeLessThanOrEqual(2);
      told.push(...typesOf(page.events));
      cursor = page.nextCursor;
      more = page.hasMore;
    }
    expect(told).toHaveLength(8);
    expect(told.at(-1)).toBe('agent_runtime_end');
    expect(view).not.toHaveBeenCalled();
  });

  it('gets the end of a run whose topic was deleted', async () => {
    await end('All of it');
    await db.delete(topics).where(eq(topics.id, ids.topic));
    const { events } = await runJournal(db, ids.turn).getStreamHistoryPage(ids.turn);
    expect(typesOf(events).at(-1)).toBe('agent_runtime_end');
  });
});
