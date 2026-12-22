import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { requestTask } from '@/database/models/agentTurn/modelRequests';
import { agentOperations, asyncTasks, users } from '@/database/schemas';
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { finalizeAttempt } from './attempts';
import { operationTiming } from './operationTiming';

const db = await getTestDB();
const id = 'op_go_26010c0705d66e4077ca02188446d5fe';
afterEach(async () => {
  await db.delete(users).where(eq(users.id, 'timing-owner'));
  await db.delete(agentOperations).where(eq(agentOperations.id, id));
});

describe('operation timing evidence', () => {
  it('pages retries and multiple iterations without a snapshot or provider secrets', async () => {
    const browser = {
      requestMs: 5,
      responseMs: 61,
      paintMs: 71,
      textMs: 90,
      terminalMs: 102,
      appliedMs: 111,
    };
    await db.insert(users).values({ id: 'timing-owner' });
    const [op] = await db
      .insert(agentOperations)
      .values({
        id,
        userId: 'timing-owner',
        status: 'done',
        startedAt: new Date(100),
        completedAt: new Date(340),
        metadata: {
          loop: {
            claimedAtMs: 200,
            workerStartedAtMs: 190,
            waitDurationMs: 4,
            privateField: 'never-return',
          },
          loopBrowserTiming: browser,
        },
      })
      .returning();
    await db.insert(asyncTasks).values(
      [3, 1, 2].map((n) =>
        requestTask(op, {
          attemptId: 'try-' + n,
          turnId: id,
          requestKey: 'dispatch-' + n,
          epoch: n === 3 ? 2 : 1,
          iterationNo: n === 3 ? 2 : 1,
          model: 'test',
          provider: 'local',
          createdAt: new Date(200 + n),
          status: 'dispatched' as const,
          digest: 'never-return',
        }),
      ),
    );
    const input = create(StreamModelRequestSchema, { turnId: id, attemptId: 'try-1', epoch: 1n });
    await finalizeAttempt(db, input, 'failed', undefined, 'never-return', {
      providerSentAtMs: 206,
      providerResponseAtMs: 220,
    });
    await finalizeAttempt(db, input, 'completed', undefined, undefined, { providerSentAtMs: 999 });
    const page = await operationTiming(db, op, { offset: 0, limit: 2 });
    expect(page).toMatchObject({
      engine: 'go-v1',
      acceptedAtMs: 100,
      workerStartedAtMs: 190,
      claimedAtMs: 200,
      completedAtMs: 340,
      waitMs: 4,
      browser,
      nextOffset: 2,
      attempts: [
        {
          attemptId: 'try-1',
          iterationNo: 1,
          status: 'failed',
          timing: { providerSentAtMs: 206, providerResponseAtMs: 220 },
        },
        { attemptId: 'try-2', iterationNo: 1, reservedAtMs: 202 },
      ],
    });
    expect(page.attempts[1].timing).toBeUndefined();
    expect(page.attempts[0].timing?.firstTextAtMs).toBeUndefined();
    expect(JSON.stringify(page)).not.toContain('never-return');
    const last = await operationTiming(db, op, { offset: page.nextOffset!, limit: 2 });
    expect(last.attempts).toMatchObject([{ epoch: 2, attemptId: 'try-3', iterationNo: 2 }]);
    expect(last.nextOffset).toBeUndefined();
  });
});
