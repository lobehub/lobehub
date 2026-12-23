import './runtime.testHelper';

import { create, toBinary } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, users } from '@/database/schemas';
import { CommitRequestSchema, ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { modelRequests } from './execution/modelRequests';
import { sha256 } from './state';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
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
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('context budget feedback', () => {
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
      const stored = {
        attribution: 'user',
        body: { code: 'context_budget' },
        category: 'request',
        countAsFailure: false,
        httpStatus: 400,
        isFallback: false,
        message: expect.any(String),
        numericId: 4002,
        retryable: false,
        severity: 'info',
        type: 'ExceededContextWindow',
      };
      expect(error).toEqual(stored);
      const [operation] = await db
        .select({ error: agentOperations.error })
        .from(agentOperations)
        .where(eq(agentOperations.id, turnId));
      expect(operation.error).toEqual(stored);
      expect(JSON.stringify(error)).not.toContain('private-');
      const feedback = String(error?.message);
      expect(feedback).toContain(expected);
      expect(feedback).toContain('larger context window');
      if (blocked.source === 'estimated') expect(feedback).toContain('about 152 tokens');
      expect(feedback).not.toContain('private-');
      expect(await modelRequests(db, turnId)).toHaveLength(0);
    },
  );
});
