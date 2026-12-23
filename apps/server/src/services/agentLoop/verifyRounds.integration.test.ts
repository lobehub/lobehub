import './runtime.testHelper';

import { RequestTrigger } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, users } from '@/database/schemas';

import { negotiate } from './capabilities';
import { clearDeliveries } from './delivery.testHelper';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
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
      'visitor.v1',
    ]),
  ),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
vi.mock('../file', { spy: true });
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-accept-user';
const agentId = 'loop-accept-agent';
const topicId = 'tpc_loop_accept';
const userMessageId = 'msg_loop_user';
const assistantMessageId = 'msg_loop_assistant';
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
  topicId,
  userMessageId,
  assistantMessageId,
);

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});

afterEach(async () => {
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const fixture = createTurnFixture({ db, userId, store, deployment, send });

describe('verification rounds', () => {
  const feedback = 'The report has no totals.';
  const round = {
    appContext: { topicId },
    clientCapabilities: undefined,
    clientIds: undefined,
    commandId: undefined,
    interactiveStart: undefined,
    prompt: feedback,
    suppressUserMessage: true,
    trigger: RequestTrigger.Verify,
    userInterventionConfig: { approvalMode: 'headless' as const },
  };
  const finished = async () => {
    const root = await fixture();
    await root.dispatch();
    await root.commit(1n);
    return root.turnId;
  };
  const spoken = async (turnId: string) => {
    const { messages: prompt, plan } = await store.acquire(acquireRequest(turnId, 2n));
    return {
      plan,
      prompt: prompt.filter((item) => !item.id.startsWith('context:')),
    };
  };
  const operation = (id: string) =>
    db.query.agentOperations.findFirst({ where: eq(agentOperations.id, id) });

  it('repairs a delivery in its own conversation, from the feedback on the card', async () => {
    const source = await finished();
    const [answer] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.topicId, topicId), eq(messages.role, 'assistant')));
    await db.insert(messages).values({
      agentId,
      content: feedback,
      id: 'msg_loop_verify',
      parentId: answer.id,
      role: 'verify',
      topicId,
      userId,
    });
    const prepare = vi.fn(async () => {});
    const repair = {
      ...round,
      loopSource: { kind: 'verify' as const, sourceId: 'repair:' + source },
      onOperationCreated: prepare,
      parentMessageId: 'msg_loop_verify',
      parentOperationId: source,
    };
    const { operationId } = await send(repair);
    expect((await send(repair)).operationId).toBe(operationId);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(operationId);
    expect(await operation(operationId)).toMatchObject({
      parentOperationId: source,
      trigger: RequestTrigger.Verify,
    });
    const { plan, prompt } = await spoken(operationId);
    expect(prompt.at(-1)).toMatchObject({
      content: expect.stringContaining(
        `<delivery_check_feedback>\n${feedback}\n</delivery_check_feedback>`,
      ),
      role: 'user',
    });
    // The worker reports a result to a parent only for a child.
    expect(plan?.budget?.parentTurn ?? '').toBe('');
  });

  it('asks for evidence after the last answer without leaving a message', async () => {
    const source = await finished();
    const profile = await negotiate(deployment);
    vi.mocked(negotiate).mockResolvedValueOnce({
      ...profile,
      supported: [...profile.supported, 'actions.v1', 'tools.v1'],
    });
    const { operationId } = await send({
      ...round,
      disableTools: false,
      ephemeralUserMessage: 'Submit the evidence.',
      exclusivePluginIds: ['lobe-acceptance-evidence'],
      loopSource: { kind: 'verify', sourceId: 'evidence:' + source },
      parentOperationId: source,
      prompt: 'Submit the evidence.',
    });
    const { plan, prompt } = await spoken(operationId);
    expect(new Set(plan!.tools.map((tool) => tool.namespace))).toEqual(
      new Set(['lobe-acceptance-evidence']),
    );
    expect(prompt.map((item) => [item.role, item.content])).toEqual([
      ['user', expect.stringContaining('user input')],
      ['assistant', 'answer'],
      ['user', 'Submit the evidence.'],
    ]);
    const stored = await db
      .select({ role: messages.role })
      .from(messages)
      .where(and(eq(messages.topicId, topicId), eq(messages.role, 'user')));
    expect(stored).toHaveLength(1);
  });

  it('accepts a round only for a finished turn it belongs to', async () => {
    await finished();
    const loopSource = { kind: 'verify' as const, sourceId: 'repair:unknown' };
    for (const params of [
      { ...round, loopSource },
      { ...round, loopSource, parentOperationId: 'op', trigger: RequestTrigger.Chat },
      { ...round, parentOperationId: 'op' },
    ])
      await expect(send(params)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });
});
