import './runtime.testHelper';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notifyLoopApprovals } from '@/business/server/agent-run/notifyLoopApprovals';
import { getTestDB } from '@/database/core/getTestDB';
import { closeTurnReviews, reviewsPending } from '@/database/models/agentTurn/approvals';
import { toolCardId } from '@/database/models/agentTurn/messageLinks';
import { agentOperations, agents, users } from '@/database/schemas';

import { announceApprovals } from './approvalNotice';
import { transact } from './execution';
import type { LockedTurn } from './state';
import {
  createAdmissionFixture,
  createTurnFixture,
  registerBrowserFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('@/business/server/agent-run/notifyLoopApprovals', () => ({
  notifyLoopApprovals: vi.fn(),
}));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: vi.fn((work: () => unknown) => void work()),
}));

const db = await getTestDB();
const userId = 'loop-notice-user';
const agentId = 'loop-notice-agent';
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
  'tpc_loop_notice',
  'msg_notice_user',
  'msg_notice_assistant',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ chatConfig: { newTopicHarness: 'go-v1' }, id: agentId, userId });
});

afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('approval notifications', () => {
  it('calls the owner back once, when the card can already be answered', async () => {
    const waiting: boolean[] = [];
    vi.mocked(notifyLoopApprovals).mockImplementation(async ({ approvals, operationId }) => {
      const batches = approvals.map((approval) => approval.batchId);
      waiting.push(await reviewsPending(db, operationId, batches));
    });
    // The fixture registers the same call twice, as a worker does on a retry.
    const { actionId, turnId } = await registerBrowserFixture(db, deployment, fixture);
    const batchId = toolCardId(actionId);
    await vi.waitFor(() => expect(waiting).toEqual([true]));
    expect(notifyLoopApprovals).toHaveBeenCalledExactlyOnceWith({
      approvals: [{ apiName: 'read', batchId, identifier: expect.any(String) }],
      operationId: turnId,
      userId,
      workspaceId: undefined,
    });
    await closeTurnReviews(db, turnId);
    expect(await reviewsPending(db, turnId, [batchId])).toBe(false);
  });

  it.each([
    ['a share visitor decides', { agentShare: {} }],
    ['an external agent reports its own requests', { external: {} }],
  ])('leaves the owner alone when %s', async (_, state) => {
    await transact(db, async (inner) =>
      announceApprovals(
        { db: inner, row: { id: 'op', topicId: 'tpc', userId }, state } as unknown as LockedTurn,
        [{ actionId: 'a', name: 'read' }],
        [toolCardId('a')],
      ),
    );
    expect(notifyLoopApprovals).not.toHaveBeenCalled();
  });
});
