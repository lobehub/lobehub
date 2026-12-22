import { type ChatMethodOptions, type ChatStreamPayload } from '@lobechat/model-runtime';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { modelRequests } from '@/database/models/agentTurn/modelRequests';
import { agentOperations, agents, topics, users } from '@/database/schemas';

import { finalizeAttempt } from './attempts';
import { clearDeliveries } from './delivery.testHelper';
import { submitCommand } from './inbox';
import { streamModel } from './modelAdapter';
import { loopOperationStatus } from './operationStatus';
import { withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

const chat = vi.hoisted(() =>
  vi.fn<(payload: ChatStreamPayload, options: ChatMethodOptions) => Promise<void>>(),
);
vi.mock('@/server/modules/ModelRuntime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  initModelRuntimeFromDB: vi.fn(async () => ({ chat })),
  resolveProviderResponseApiMode: vi.fn(async () => 'chatCompletion'),
}));
vi.mock('@lobechat/model-runtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  consumeStreamUntilDone: vi.fn(),
}));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-interrupted-user';
const agentId = 'loop-interrupted-agent';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_aborted',
  'msg_aborted_user',
  'msg_aborted_reply',
);
const fixture = createTurnFixture({ db, userId, deployment, send, store });

beforeEach(async () => {
  chat.mockReset();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('adapter usage evidence on interruption', () => {
  it.each(['broken', 'stopped', 'late', 'before-completion'])(
    'keeps one original receipt after a %s stream',
    async (mode) => {
      const { request, turnId, commit, dispatch } = await fixture();
      if (mode === 'late')
        await dispatch({ ...request, attemptId: 'another', requestKey: 'another-key' });
      const usage = {
        totalInputTokens: 19,
        inputCachedTokens: 0,
        totalOutputTokens: 3,
        totalTokens: 22,
        cost: 0.000007,
      };
      const controller = new AbortController();
      chat.mockImplementation(async (_, { callback, diagnostics }) => {
        if (diagnostics)
          diagnostics.providerRequest = {
            apiMode: 'chatCompletion',
            payload: {},
            sentAt: Date.now(),
          };
        await callback?.onText?.('partial');
        const complete = () =>
          callback?.onCompletion?.({
            text: 'partial',
            usage,
            providerReportedCost: 987.65,
          });
        if (mode === 'before-completion') {
          // A repeated cumulative counter and a later sparse update before
          // the connection dies. No completion callback will follow.
          await callback?.onUsage?.({ totalInputTokens: 17, inputCachedTokens: 0 });
          await callback?.onUsage?.({ totalInputTokens: 19 });
          await callback?.onUsage?.({ totalInputTokens: 19 });
          const tail = { totalOutputTokens: 3, totalTokens: 22, cost: usage.cost };
          await callback?.onUsage?.(tail);
          throw new Error('synthetic interruption');
        }
        if (mode !== 'late') await complete();
        if (mode === 'broken') throw new Error('synthetic stream trailer');
        await withLockedTurn(db, deployment, turnId, (turn) =>
          submitCommand(turn, { kind: 'stop', commandId: 'stop-before-eof' }, userId),
        );
        controller.abort();
        if (mode === 'late') {
          // The host may seal before the interrupted adapter finishes draining.
          await commit(2n);
          await complete();
        }
      });
      const frames = await Array.fromAsync(streamModel(db, store, request, controller.signal));
      expect(chat).toHaveBeenCalledTimes(1);
      expect(frames[0].textDelta).toBe('partial');
      if (mode === 'broken' || mode === 'before-completion') {
        expect(frames.at(-1)).toMatchObject({
          complete: true,
          finishReason: 'error',
          usage: { inputTokens: 19n, cacheRead: 0n, outputTokens: 3n },
        });
        expect(frames.at(-1)?.usage?.usageJson).not.toContain('987.65');
      } else {
        expect(frames).toHaveLength(1);
        await commit(2n);
        const [op] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
        expect(op.status).toBe('interrupted');
        if (mode === 'stopped') expect(op.usage).toMatchObject(usage);
        if (mode === 'late') {
          const status = () => loopOperationStatus(db, deployment, { userId }, turnId);
          expect(op.totalTokens).toBe(5);
          const snapshot = await status();
          expect(snapshot?.currentState.usage.llm.tokens.total).toBe(5);
          expect(snapshot?.metadata.usageReconciliation).toEqual({
            committed: { totalInputTokens: 2, totalOutputTokens: 3, totalTokens: 5 },
            latest: {
              totalInputTokens: 21,
              totalOutputTokens: 6,
              totalTokens: 27,
              inputCachedTokens: 0,
              cost: 0.000007,
            },
          });
          expect((await status())?.metadata).toEqual(snapshot?.metadata);
          await expect(
            loopOperationStatus(db, deployment, { userId: 'other' }, turnId),
          ).rejects.toThrow();
          await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, 'tpc_aborted'));
          await expect(status()).rejects.toThrow();
        }
      }
      // Delayed teardown must not overwrite a finalized attempt.
      await finalizeAttempt(db, request, 'failed');
      const rows = (
        await db.select().from(modelRequests).where(eq(modelRequests.turnId, turnId))
      ).filter((row) => row.attemptId === request.attemptId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ attemptId: request.attemptId, status: 'unknown', usage });
      expect(rows[0].usage).not.toHaveProperty('providerReportedCost');
      expect(rows[0].timing?.usageAtMs).toBeGreaterThanOrEqual(
        rows[0].timing?.providerSentAtMs ?? Infinity,
      );
      expect(rows[0].timing?.evidenceReadyAtMs).toBeGreaterThanOrEqual(
        rows[0].timing?.usageAtMs ?? Infinity,
      );
      expect(rows[0].timing?.providerCompletedAtMs).toBeUndefined();
      expect(rows[0].completedAt?.getTime()).toBeGreaterThanOrEqual(
        rows[0].timing?.evidenceReadyAtMs ?? Infinity,
      );
      if (mode === 'broken' || mode === 'before-completion')
        expect(rows[0].timing?.streamEndedAtMs).toBeUndefined();
    },
  );
});
