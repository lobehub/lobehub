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
import { type LockedTurn, stateSchema } from './state';
import { testClaim } from './turnFixture';

const db = await getTestDB();
const id = 'op_go_26010c0705d66e4077ca02188446d5fe';
afterEach(async () => {
  await db.delete(users).where(eq(users.id, 'attempts-owner'));
  await db.delete(agentOperations).where(eq(agentOperations.id, id));
});

describe('recent model attempts', () => {
  it('numbers retries over all iterations and reads only the last ones', async () => {
    await db.insert(users).values({ id: 'attempts-owner' });
    const [op] = await db
      .insert(agentOperations)
      .values({
        id,
        userId: 'attempts-owner',
        status: 'done',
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
        assistantMessageId: 'msg_attempts',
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
  });
});
