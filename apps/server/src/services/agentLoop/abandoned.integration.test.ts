import './recoveryMocks.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentInterventions, agentOperations, agents, messagePlugins } from '@/database/schemas';
import { branchHead } from '@/database/utils/loopBranch';
import {
  AdoptFollowUpsRequestSchema,
  SaveProgressRequestSchema,
} from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { redisService } from '@/server/services/redis';

import { hookDispatcher } from '../agentRuntime/hooks';
import { deliveries } from './delivery.testHelper';
import { adoptFollowUps } from './followUps';
import { drainOutbox } from './outbox';
import { reconcileStarts } from './outboxClaims';
import { saveProgress } from './progress';
import {
  agentId,
  db,
  deployment,
  expireQueue,
  fixture,
  operation,
  topicId,
  userId,
} from './recovery.testHelper';
import { registerBrowserFixture, runtimeFixture } from './turnFixture';

vi.mock('../aiAgent/steerQueue', async (original) => ({
  ...(await original<object>()),
  drainOwnFollowUps: async () => ({ drainId: 'drain', entries: [] }),
}));

const hooks = [
  {
    type: 'onComplete' as const,
    id: 'task',
    webhook: { url: '/api/workflows/task/on-topic-complete', body: {} },
  },
];
const drain = async () => {
  expireQueue('delivery');
  expireQueue('settlement');
  await drainOutbox(db, deployment);
};
beforeEach(() => {
  vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
  vi.spyOn(redisService.steerQueue, 'settle').mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('turns the worker can no longer commit', () => {
  it.each(['missing', 'rejected'] as const)(
    'finishes a %s turn with the same effects as any other failure',
    async (kind) => {
      const callback = vi.spyOn(hookDispatcher, 'dispatch').mockResolvedValue(undefined);
      const { turnId, actionId } = await registerBrowserFixture(db, deployment, (tool, _, wait) =>
        fixture(tool, { hooks }, wait),
      );
      const card = async () =>
        (
          await db
            .select({ intervention: messagePlugins.intervention })
            .from(messagePlugins)
            .where(and(eq(messagePlugins.userId, userId), eq(messagePlugins.toolCallId, 'call')))
        )[0].intervention;
      const reviews = () =>
        db
          .select({ status: agentInterventions.status })
          .from(agentInterventions)
          .where(eq(agentInterventions.operationId, turnId));
      expect(await card()).toMatchObject({ status: 'pending' });
      expect(await reviews()).toEqual([{ status: 'pending' }]);
      await db
        .update(agentOperations)
        .set({ createdAt: new Date(0), updatedAt: new Date(1), status: 'waiting_for_human' })
        .where(eq(agentOperations.id, turnId));
      if (kind === 'missing') {
        runtimeFixture.heads.delete(turnId);
        runtimeFixture.values.delete(turnId);
      } else runtimeFixture.heads.get(turnId)!.phase = 'rejected';
      await reconcileStarts(db, deployment, true);
      expect(await operation(turnId)).toMatchObject({ status: 'error' });
      expect(await card()).toMatchObject({ status: 'aborted' });
      expect(await reviews()).toEqual([{ status: 'cancelled' }]);
      expect(deliveries(turnId).map((item) => item.kind)).toEqual(
        expect.arrayContaining(['settle', 'hook', 'cancel-children', 'final']),
      );
      expect(actionId).toBeTruthy();

      // Retiring the execution drops its remaining deliveries, so it has to wait
      // for the owner to hear about the end.
      callback.mockRejectedValueOnce(new Error('receiver unavailable'));
      await drain();
      expect(deliveries(turnId).map((item) => item.kind)).toContain('hook');
      await drain();
      expect(callback).toHaveBeenNthCalledWith(
        2,
        turnId,
        'onComplete',
        expect.objectContaining({ status: 'error', reason: 'error' }),
        // The sealed copy is lost along with the execution namespace.
        kind === 'missing' ? undefined : [expect.objectContaining({ id: 'task' })],
      );
      await drain();
      expect(deliveries(turnId)).toEqual([]);
      expect(runtimeFixture.values.has(turnId)).toBe(false);
    },
  );

  it.each(['progress', 'followUps'] as const)(
    'closes a turn whose access is gone when %s finds out first',
    async (entry) => {
      const callback = vi.spyOn(hookDispatcher, 'dispatch').mockResolvedValue(undefined);
      const { turnId, acquired } = await fixture(false, { hooks });
      await db.update(agents).set({ isDeleted: true }).where(eq(agents.id, agentId));
      const { epoch, historyRev } = acquired;
      await expect(
        entry === 'progress'
          ? saveProgress(
              db,
              deployment,
              create(SaveProgressRequestSchema, { turnId, epoch, historyRev, heartbeat: true }),
            )
          : adoptFollowUps(
              db,
              deployment,
              create(AdoptFollowUpsRequestSchema, { turnId, epoch, iterationNo: 2, seenSeq: 1n }),
            ),
      ).rejects.toMatchObject({ code: Code.PermissionDenied });
      expect(await operation(turnId)).toMatchObject({
        status: 'interrupted',
        metadata: { loop: { commitId: 'access-revoked' } },
      });
      expect((await branchHead(db, { userId }, topicId))?.activeTurnId).toBeNull();
      // The worker rejects the turn on that answer and never commits it.
      runtimeFixture.heads.get(turnId)!.phase = 'rejected';
      await drain();
      expect(callback).toHaveBeenCalledWith(
        turnId,
        'onComplete',
        expect.objectContaining({ status: 'interrupted' }),
        [expect.objectContaining({ id: 'task' })],
      );
      await drain();
      await drain();
      expect(deliveries(turnId)).toEqual([]);
      expect(runtimeFixture.values.has(turnId)).toBe(false);
    },
  );
});
