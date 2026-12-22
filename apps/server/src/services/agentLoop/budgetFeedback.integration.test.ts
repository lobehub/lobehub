import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { modelRequests } from '@/database/models/agentTurn/modelRequests';
import { agentOperations, agents, messages, users } from '@/database/schemas';
import { branchHead, initialBranch, writeBranch } from '@/database/utils/loopBranch';
import { CommitRequestSchema, ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { negotiate } from './capabilities';
import { clearDeliveries } from './delivery.testHelper';
import { sha256 } from './state';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'switch.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const agentId = 'loop-feedback-agent';
const userId = 'loop-feedback-user';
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
const topicId = 'tpc_loop_feedback';
const userMessageId = 'msg_loop_feedback_user';
const reply = 'msg_loop_feedback_reply';
const send = createAdmissionFixture(db, deployment, userId, agentId, topicId, userMessageId, reply);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('context budget feedback', () => {
  it('freezes a manual compaction boundary and refuses workers that could ignore it', async () => {
    const { dispatch, commit } = await fixture(false, { historyRev: 0 });
    await dispatch();
    await commit(1n);
    const current = await branchHead(db, { userId }, topicId);
    expect(
      await writeBranch(db, { userId }, topicId, null, current ?? null, {
        ...(current ?? initialBranch()),
        manualCompactThrough: reply,
      }),
    ).toBe(true);
    const options = {
      appContext: { topicId },
      commandId: 'manual-next',
      parentMessageId: reply,
      clientIds: {
        assistantMessageId: 'msg_manual_reply',
        userMessageId: 'msg_manual_user',
        topicId,
      },
    };
    await expect(send(options)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.topicId, topicId)),
    ).toHaveLength(2);
    const feature = 'manual_compaction.v1';
    vi.mocked(negotiate).mockResolvedValueOnce(
      workerProfile([...acquireRequest('test').capabilities, feature]),
    );
    const { operationId } = await send({ ...options, commandId: 'manual-supported' });
    const request = acquireRequest(operationId, 2n);
    await expect(store.acquire(request)).rejects.toMatchObject({
      code: Code.FailedPrecondition,
      rawMessage: 'UNSUPPORTED_PLAN',
    });
    request.capabilities.push(feature);
    const acquired = await store.acquire(request);
    expect(acquired.plan?.features).toContain(feature);
    expect(acquired.plan?.manualCompactThrough).toBe(reply);
    expect(acquired.messages.map((m) => m.id)).toEqual([
      userMessageId,
      reply,
      options.clientIds.userMessageId,
    ]);
  });
  it.each([
    {
      blocked: {
        source: 'estimated',
        input: 300,
        limit: 190,
        largest: 152,
        largestKind: 'exchange',
        repairs: 0,
      },
      expected: '110 above the input budget of 190',
    },
    {
      blocked: { source: 'provider', input: 8400, limit: 8000, repairs: 2 },
      expected: '400 above the input limit of 8000',
    },
    { blocked: { source: 'provider', repairs: 2 }, expected: 'rejected the input as too long' },
  ])(
    'reports safe counts, preserves history and never reserves an artificial attempt ($expected)',
    async ({ blocked, expected }) => {
      const { turnId, acquired } = await fixture();
      const result = create(ModelResultSchema, {
        contextJson: JSON.stringify({
          input: 300,
          model: 'model',
          provider: 'provider',
          estimated: true,
          window: 512,
          remaining: -110,
          reserved: 322,
          sections: [],
          blocked: { ...blocked, secret: 'private-message' },
          disposition: 'not_sent',
        }),
        finishReason: 'context_budget',
        errorMessage: 'private-text',
      });
      const command = create(CommitRequestSchema, {
        turnId,
        epoch: acquired.epoch,
        seenSeq: acquired.acceptedSeq,
        historyRev: acquired.historyRev,
        digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
        commitId: 'blocked',
        delta: { case: 'result', value: result },
      });
      await store.commit(command);
      await store.commit(command);
      const rows = await db
        .select({ id: messages.id, content: messages.content, error: messages.error })
        .from(messages)
        .where(eq(messages.userId, userId));
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.id !== reply)?.content).toBe('user input');
      const error = rows.find((r) => r.id === reply)?.error;
      expect(error).toMatchObject({
        type: 'ExceededContextWindow',
        body: { code: 'context_budget' },
      });
      expect(JSON.stringify(error)).not.toContain('private-');
      const feedback = String(error?.message);
      expect(feedback).toContain(expected);
      expect(feedback).toContain('larger context window');
      if (blocked.source === 'estimated') expect(feedback).toContain('about 152 tokens');
      expect(feedback).not.toContain('private-');
      expect(
        await db
          .select({ id: modelRequests.id })
          .from(modelRequests)
          .where(eq(modelRequests.turnId, turnId)),
      ).toHaveLength(0);
    },
  );
});
