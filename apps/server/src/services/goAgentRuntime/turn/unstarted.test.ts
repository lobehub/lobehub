// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messages, threads, topics } from '@/database/schemas';
import { announceRunChange } from '@/server/services/realtime/runNotices';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import {
  AGENT_RUNTIME_HOST_OBSERVER,
  hostBridge,
} from '../../../utils/agentRuntimeHostObservation';
import { clean, ids, seed } from '../host/host.testHelper';
import { endUnstarted, reportUnstarted } from './unstarted';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/server/services/realtime/runNotices', () => ({ announceRunChange: vi.fn() }));

const db = await getTestDB();
const turnId = 'op_1798459200000_agt_a_tpc_b_go_0123456789abcdef0123456789abcdef';
const failure = { message: 'The conversation is too large' };
const report = vi.fn(async (_event: unknown) => {});
const operation = async () =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, turnId)))[0];
const turn = async () => (await operation()).metadata?.turn as any;

async function accept(values: Partial<typeof agentOperations.$inferInsert> = {}) {
  await seed(db, {
    operation: {
      id: turnId,
      metadata: {
        turn: {
          agentShare: { canUseDevice: true, shareId: 'share', visitorUserId: 'visitor' },
          generation: 1,
          parentDispatchId: 'dispatch',
        },
      } as never,
      status: 'running',
      ...values,
    },
    toolRow: false,
  });
  await db
    .update(messages)
    .set({ metadata: { operationId: turnId } as never })
    .where(eq(messages.id, ids.assistant));
  await db
    .update(topics)
    .set({
      metadata: {
        turnBranch: { activeTurnId: turnId, historyRev: 4 },
        runningOperation: { operationId: turnId },
      } as never,
      status: 'running',
    })
    .where(eq(topics.id, ids.topic));
}

beforeEach(async () => {
  report.mockReset();
  await accept();
});
afterAll(() => clean(db));

describe('endUnstarted with a failure', () => {
  it('shows why on the answer, keeps the question and frees the conversation', async () => {
    expect(await endUnstarted(db, turnId, report, { failure })).toBe(true);
    const error = {
      body: { detail: failure.message },
      message: failure.message,
      type: 'ServerAgentRuntimeError',
    };
    expect(await operation()).toMatchObject({ completionReason: 'error', error, status: 'error' });
    const [answer] = await db.select().from(messages).where(eq(messages.id, ids.assistant));
    expect(answer).toMatchObject({ content: '', error });
    const [topic] = await db.select().from(topics).where(eq(topics.id, ids.topic));
    expect(topic).toMatchObject({
      metadata: { turnBranch: { activeTurnId: null, historyRev: 5 }, runningOperation: null },
      status: 'active',
    });
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: `${turnId}/finished`,
        kind: {
          case: 'finished',
          value: expect.objectContaining({ reason: 'error', status: 'error' }),
        },
        scope: expect.objectContaining({
          parentDispatchId: 'dispatch',
          visitor: expect.objectContaining({ canUseDevice: true, userId: 'visitor' }),
        }),
      }),
    );
  });

  it.each([
    ['running', false],
    ['waiting_for_async_tool', true],
    ['waiting_for_human', true],
  ] as const)('says whether a turn that is left was %s', async (status, waited) => {
    await accept({ metadata: { turn: { epoch: 1, generation: 1 } } as never, status });
    await endUnstarted(db, turnId, report, { left: 'stopped' });
    await reportUnstarted(db, turnId, report);
    const events = report.mock.calls.map(([event]) => event as any);
    expect(events.map(({ kind }) => kind.value.waited)).toEqual([waited, waited]);
  });

  it('fails the thread of a child', async () => {
    await db.insert(threads).values({
      id: 'unstarted-thread',
      metadata: {
        turnBranch: { activeTurnId: turnId, historyRev: 1 },
        operationId: turnId,
      } as never,
      status: 'processing',
      topicId: ids.topic,
      type: 'isolation',
      userId: ids.user,
    } as never);
    await db
      .update(agentOperations)
      .set({ threadId: 'unstarted-thread' })
      .where(eq(agentOperations.id, turnId));
    await endUnstarted(db, turnId, report, { failure });
    const [thread] = await db.select().from(threads).where(eq(threads.id, 'unstarted-thread'));
    expect(thread).toMatchObject({
      metadata: { error: failure.message, turnBranch: { activeTurnId: null, historyRev: 2 } },
      status: 'failed',
    });
  });

  it('does nothing once Go has taken the turn', async () => {
    await accept({ metadata: { turn: { epoch: 1, generation: 1 } } as never });
    expect(await endUnstarted(db, turnId, report, { failure })).toBe(false);
    expect((await operation()).status).toBe('running');
    expect(report).not.toHaveBeenCalled();
  });

  it('does not touch a turn that ended in another way', async () => {
    await accept({ completedAt: new Date(), completionReason: 'done', status: 'done' });
    expect(await endUnstarted(db, turnId, report, { failure })).toBe(true);
    expect(await operation()).toMatchObject({ error: null, status: 'done' });
    expect(report).not.toHaveBeenCalled();
  });
});

// A turn that another run goes on with has no report, and any other may be lost.
it.each(['stopped', 'answered'] as const)(
  'tells the clients once that a turn was %s, without its report',
  async (left) => {
    vi.mocked(announceRunChange).mockClear();
    await accept({ status: 'waiting_for_human' });
    vi.mocked(announceRunChange).mockImplementationOnce(() => {
      expect(report).not.toHaveBeenCalled();
    });
    await endUnstarted(db, turnId, report, { left });
    await endUnstarted(db, turnId, report, { left });
    expect(announceRunChange).toHaveBeenCalledOnce();
    expect(announceRunChange).toHaveBeenCalledWith({
      db,
      operationId: turnId,
      userId: ids.user,
      workspaceId: null,
    });
  },
);

describe('how many turns end before Go has them', () => {
  const unstarted = vi.fn();
  beforeEach(() => {
    unstarted.mockReset();
    hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = {
      duration: vi.fn(),
      io: vi.fn(),
      unstarted,
      volume: vi.fn(),
    };
  });
  afterEach(() => {
    delete hostBridge[AGENT_RUNTIME_HOST_OBSERVER];
  });

  it('counts each once, however often its end is repeated or its report is lost', async () => {
    report.mockRejectedValueOnce(new Error('lost'));
    await expect(endUnstarted(db, turnId, report, { failure })).rejects.toThrow('lost');
    await endUnstarted(db, turnId, report, { failure });
    await endUnstarted(db, turnId, report);
    expect(unstarted.mock.calls).toEqual([['failed']]);
  });

  it('tells a stop and a refusal from a failure', async () => {
    await endUnstarted(db, turnId, report);
    await accept();
    await endUnstarted(db, turnId, report, {
      failure: { ...failure, outcome: 'too_large' },
    });
    expect(unstarted.mock.calls).toEqual([['stopped'], ['too_large']]);
  });

  it('leaves out what Go has or what ended in another way', async () => {
    await accept({ metadata: { turn: { epoch: 1, generation: 1 } } as never });
    await endUnstarted(db, turnId, report, { failure });
    await accept({ completedAt: new Date(), completionReason: 'done', status: 'done' });
    await endUnstarted(db, turnId, report, { failure });
    expect(unstarted).not.toHaveBeenCalled();
  });

  it('leaves out what Go had, when it ends on a server without Go', async () => {
    for (const left of ['stopped', 'answered'] as const) {
      await accept({ metadata: { turn: { epoch: 1, generation: 1 } } as never });
      await endUnstarted(db, turnId, report, { left });
      expect((await operation()).status).toBe(left === 'stopped' ? 'interrupted' : 'done');
    }
    expect(unstarted).not.toHaveBeenCalled();
  });
});

describe('reportUnstarted', () => {
  it('finds a lost report by its mark and repeats exactly the same', async () => {
    report.mockRejectedValueOnce(new Error('lost'));
    await expect(endUnstarted(db, turnId, report, { failure })).rejects.toThrow('lost');
    // Stored by the transaction that ended the turn, so a crash cannot lose it.
    expect(await turn()).toMatchObject({ commitId: 'unstarted', unreported: true });

    await reportUnstarted(db, turnId, report);
    expect(report.mock.calls[1]).toEqual(report.mock.calls[0]);
    expect(await turn()).not.toHaveProperty('unreported');
    // Whoever stops it once more still gets the same event.
    await endUnstarted(db, turnId, report);
    expect(report.mock.calls[2]).toEqual(report.mock.calls[0]);
    expect((await operation()).status).toBe('error');
  });

  it('is only for turns that never started', async () => {
    await reportUnstarted(db, turnId, report);
    await accept({ completedAt: new Date(), status: 'done' });
    await reportUnstarted(db, turnId, report);
    expect(report).not.toHaveBeenCalled();
  });
});
