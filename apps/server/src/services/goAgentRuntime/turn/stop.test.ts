// @vitest-environment node
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messages, threads, topics } from '@/database/schemas';
import { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, ids, seed } from '../host/host.testHelper';
import { stopForUser, stopOrEnd, stopOwn, stopTurn } from './stop';
import { answer, type FakeTurn, fakeTurn, signals, turnId } from './turn.testHelper';

const go = vi.hoisted(() => ({ services: undefined as unknown }));
const isHeard = vi.hoisted(() => vi.fn());
vi.mock('./reach', () => ({
  wasHeard: async (_turnId: string, tell: () => Promise<unknown>) =>
    isHeard() && (await tell(), true),
}));
vi.mock('./services', () => ({
  turnServices: () => {
    requireGoAgentRuntimeDeployment();
    return go.services;
  },
}));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const branch = { activeTurnId: turnId, historyRev: 4 };
let services: FakeTurn;
type Row = typeof agentOperations.$inferSelect;

/** An accepted turn whose Start has not arrived: nothing has claimed it. */
async function accept(values: Partial<typeof agentOperations.$inferInsert> = {}) {
  await seed(db, { operation: { id: turnId, status: 'idle', ...values }, toolRow: false });
  await db
    .update(messages)
    .set({ metadata: { operationId: turnId } as never })
    .where(eq(messages.id, ids.assistant));
  await db
    .update(topics)
    .set({
      metadata: { turnBranch: branch, runningOperation: { operationId: turnId } } as never,
      status: 'running',
    })
    .where(eq(topics.id, ids.topic));
}
const operation = async (): Promise<Row> =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, turnId)))[0];
const topic = async () => (await db.select().from(topics).where(eq(topics.id, ids.topic)))[0];
const stop = () => stopTurn(services, turnId, { actorId: ids.user });
const unknown = () => services.signal.mockResolvedValue(undefined);

useGoDeployment();
beforeEach(async () => {
  go.services = services = fakeTurn(db);
  isHeard.mockReturnValue(true);
  await accept();
});
afterAll(() => clean(db));

describe('a turn Go runs', () => {
  it('is told once, and Go writes the end', async () => {
    await stop();
    await stop();
    expect(signals(services)).toMatchObject(
      Array.from({ length: 2 }, () => ({
        actorId: ids.user,
        case: 'stop',
        reason: 'user_stopped',
        signalId: `stop:${turnId}`,
      })),
    );
    expect((await operation()).status).toBe('idle');
    expect(services.report).not.toHaveBeenCalled();
  });

  it('keeps its result when it has ended', async () => {
    services.signal.mockResolvedValue(answer(SignalStatus.TURN_ENDED));
    await stop();
    expect((await operation()).status).toBe('idle');
  });

  it('fails when Go refuses or cannot be reached', async () => {
    services.signal.mockResolvedValueOnce(answer(SignalStatus.CONFLICT));
    await expect(stop()).rejects.toThrow('did not take the stop');
    services.signal.mockRejectedValueOnce(new Error('offline'));
    await expect(stop()).rejects.toThrow('offline');
  });
});

describe('a turn Go does not know', () => {
  beforeEach(unknown);

  it('ends here and lets the next one in', async () => {
    await stop();
    expect(await operation()).toMatchObject({
      completedAt: expect.any(Date),
      completionReason: 'interrupted',
      metadata: { turn: { commitId: 'unstarted' } },
      status: 'interrupted',
    });
    expect(await topic()).toMatchObject({
      metadata: {
        lastSettledOperationId: turnId,
        turnBranch: { activeTurnId: null, historyRev: 5 },
        runningOperation: null,
      },
      status: 'active',
    });
    const [row] = await db.select().from(messages).where(eq(messages.id, ids.assistant));
    expect(row.metadata).toMatchObject({ interruptedMidStream: true, operationId: turnId });
    expect(services.report.mock.calls).toMatchObject([
      [
        {
          eventId: `${turnId}/finished`,
          kind: {
            case: 'finished',
            value: {
              finalMessageId: ids.assistant,
              reason: 'interrupted',
              status: 'interrupted',
            },
          },
          scope: { agentId: ids.agent, topicId: ids.topic, userId: ids.user },
          turnId,
        },
      ],
    ]);
  });

  it('is reported again when the first report was lost, and ends once', async () => {
    services.report.mockRejectedValueOnce(new Error('lost'));
    await expect(stop()).rejects.toThrow('lost');
    const { completedAt } = await operation();
    await stop();
    expect((await operation()).completedAt).toEqual(completedAt);
    expect((await topic()).metadata).toMatchObject({ turnBranch: { historyRev: 5 } });
    const [first, second] = services.report.mock.calls;
    expect(second).toEqual(first);
  });

  it('leaves a branch and a topic that belong to a later turn alone', async () => {
    const later = {
      turnBranch: {
        activeTurnId: 'op_1798459200000_agt_a_tpc_later_go_0123456789abcdef',
        historyRev: 9,
      },
      runningOperation: { operationId: 'op_1798459200000_agt_a_tpc_later_go_0123456789abcdef' },
    };
    await db
      .update(topics)
      .set({ metadata: later as never })
      .where(eq(topics.id, ids.topic));
    await stop();
    expect(await topic()).toMatchObject({ metadata: later, status: 'running' });
  });

  it('frees its thread and not the topic', async () => {
    await accept();
    await db.insert(threads).values({
      id: 'host-thread',
      metadata: { turnBranch: branch, operationId: turnId } as never,
      status: 'processing',
      topicId: ids.topic,
      type: 'isolation',
      userId: ids.user,
    } as never);
    await db
      .update(agentOperations)
      .set({ threadId: 'host-thread' })
      .where(eq(agentOperations.id, turnId));
    await stop();
    const [thread] = await db.select().from(threads).where(eq(threads.id, 'host-thread'));
    expect(thread).toMatchObject({
      metadata: { completedAt: expect.any(String), turnBranch: { activeTurnId: null } },
      status: 'cancel',
    });
    expect((await topic()).metadata).toMatchObject({ turnBranch: branch });
  });

  it('is told again when Go takes it in the meantime', async () => {
    await db
      .update(agentOperations)
      .set({ metadata: { turn: { epoch: 1 } } as never })
      .where(eq(agentOperations.id, turnId));
    services.signal.mockResolvedValueOnce(undefined).mockResolvedValueOnce(answer());
    await stop();
    expect(services.signal).toHaveBeenCalledTimes(2);
    expect((await operation()).status).toBe('idle');

    unknown();
    await expect(stop()).rejects.toThrow('cannot be reached');
    expect((await operation()).status).toBe('idle');
  });

  it('keeps the end Go stored before it forgot the turn', async () => {
    await accept({ completionReason: 'done', status: 'done' });
    await stop();
    expect((await operation()).status).toBe('done');
    expect(services.report).not.toHaveBeenCalled();
  });
});

describe('a turn that has to end, with or without Go', () => {
  const end = () => stopOrEnd(db, turnId, { actorId: ids.user });
  beforeEach(() => db.update(agentOperations).set({ status: 'running' }));

  it('is only told while Go answers', async () => {
    await end();
    expect(signals(services)).toHaveLength(1);
    expect((await operation()).status).toBe('running');
  });

  it.each([
    ['cannot be reached', () => isHeard.mockReturnValue(false)],
    ['is not deployed any more', () => vi.unstubAllEnvs()],
  ])('ends here when Go %s, and lets go of the topic', async (_name, lose) => {
    lose();
    await end();
    expect(services.signal).not.toHaveBeenCalled();
    expect((await operation()).status).toBe('interrupted');
    const { metadata } = await topic();
    expect(metadata?.runningOperation ?? undefined).toBeUndefined();
    // The branch names no turn any more: what Go still sends for this one is refused.
    expect((metadata as { turnBranch?: typeof branch }).turnBranch?.activeTurnId).not.toBe(turnId);
    await end();
  });
});

describe('who may stop', () => {
  it('leaves the turns of visitors to the visitors', async () => {
    await accept({
      metadata: { turn: { agentShare: { shareId: 's', visitorUserId: 'v' } } } as never,
    });
    await expect(stopForUser(db, turnId, ids.user)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(stopOwn(db, turnId, { userId: ids.user }, {})).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(services.signal).not.toHaveBeenCalled();
  });

  it.each([
    [{ userId: 'other' }, {}],
    [{ userId: ids.user, workspaceId: 'other' }, {}],
    [{ userId: ids.user }, { topicId: 'other' }],
    [{ userId: ids.user }, { threadId: 'other' }],
  ])('keeps a service to its own user and conversation: %j %j', async (owner, scope) => {
    await expect(stopOwn(db, turnId, owner, scope)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(services.signal).not.toHaveBeenCalled();
  });
});
