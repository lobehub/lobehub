import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, users } from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { finalizeAttempt } from './attempts';
import { recentAttempts } from './contextAttempts';
import { bindEpoch, bindRuntime, connection } from './execution';
import { registerRequest } from './execution/modelRequests';
import { operationTiming } from './operationTiming';
import { type LockedTurn, stateSchema } from './state';
import { testClaim } from './turnFixture';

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
    const deployment = { LOOP_DEPLOYMENT_ID: 'test' } as LoopDeployment;
    bindRuntime(db, deployment);
    const turn = {
      db,
      row: op,
      state: stateSchema.parse({
        deploymentId: 'test',
        epoch: 1,
        phase: 'claimed',
        assistantMessageId: 'msg_timing',
        commandDigest: 'origin',
        pending: true,
      }),
    } as unknown as LockedTurn;
    for (const n of [1, 2, 3]) {
      const epoch = n === 3 ? 2 : 1;
      testClaim(id, BigInt(epoch));
      bindEpoch(db, id, epoch);
      turn.state.epoch = epoch;
      await registerRequest(turn, {
        attemptId: 'try-' + n,
        turnId: id,
        requestKey: 'dispatch-' + n,
        epoch,
        iterationNo: n === 3 ? 2 : 1,
        model: 'test',
        provider: 'local',
        createdAt: new Date(200 + n),
        status: 'dispatched',
        digest: 'never-return',
      });
    }
    const input = create(StreamModelRequestSchema, {
      turnId: id,
      attemptId: 'try-1',
      epoch: 1n,
      requestKey: 'dispatch-1',
    });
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
    expect((await recentAttempts(turn)).attempts.map((item) => item.attemptNo)).toEqual([1, 2, 1]);
    for (let n = 4; n < 16; n++) {
      await registerRequest(turn, {
        attemptId: 'try-' + n,
        turnId: id,
        requestKey: 'dispatch-' + n,
        epoch: 2,
        iterationNo: 2,
        model: 'test',
        provider: 'local',
        status: 'dispatched',
        digest: 'never-return',
      });
    }
    const reads = vi.spyOn(connection(db).execution, 'read');
    const summary = await recentAttempts(turn);
    expect(reads.mock.calls.map(([query]) => [query.collection, query.ids?.length])).toEqual([
      ['context', 8],
      ['model', 8],
    ]);
    reads.mockRestore();
    expect(summary.moreAttempts).toBe(true);
    expect(summary.attempts.map((item) => item.attemptNo)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
    await connection(db).execution.retire({ turnId: id, throughEpoch: 2n });
    const expired = await operationTiming(db, op, { offset: 0, limit: 2 });
    expect(expired).toMatchObject({
      engine: 'go-v1',
      attempts: [],
      acceptedAtMs: 100,
      claimedAtMs: 200,
    });
  });
});
