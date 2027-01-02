// @vitest-environment node
import { isGoOperation } from '@lobechat/const/operationId';
import { RequestTrigger } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { holdAgentRunFee, releaseAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, agentShares, messages, topics, users } from '@/database/schemas';
import { registerGoEngine } from '@/database/utils/agentEngine';
import { signUserJWT } from '@/libs/trpc/utils/internalJwt';
import {
  assertLegacyMessageTargets,
  beginLegacyRound,
} from '@/server/routers/lambda/_helpers/legacyTurnGuard';
import { AiAgentService } from '@/server/services/aiAgent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { decideByRun } from '../turn/decide';

// Clients released before the Go engine know nothing of it: they name no command, and follow a run
// with the token that comes with the answer.

const userId = 'user_released_client';
const otherId = 'user_released_other';
const agentId = 'agt_released_client';
const topicId = 'tpc_released_client';
const { deployment } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    deployment: {
      AGENT_RUNTIME_DEPLOYMENT_ID: 'test',
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
    },
  };
});
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => deployment,
  requireGoAgentRuntimeDeployment: () => deployment,
}));
vi.mock('@/business/server/agent-share/runtime', async () =>
  (await import('./shareSlot.testHelper')).shareRuntimeSlot(),
);
vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
vi.mock('@/libs/trpc/utils/internalJwt', async (original) => ({
  ...(await original<object>()),
  signUserJWT: vi.fn(async (subject: string) => `jwt of ${subject}`),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  afterUnscoped: vi.fn(),
}));
vi.mock('../turn/decide', { spy: true });
vi.mock('../turn/reach', async (original) => ({
  ...(await original<object>()),
  isGoReachable: vi.fn(async () => true),
}));

const db = await getTestDB();
const send = (
  extra: Partial<InternalExecAgentParams> = {},
  options: { includeShareVisitor?: boolean; withholdGatewayToken?: boolean } = {},
) =>
  new AiAgentService(db, userId, options).execAgent({
    agentId,
    interactiveStart: true,
    prompt: 'Hello',
    trigger: RequestTrigger.Chat,
    ...extra,
  });
const inTopic = { appContext: { topicId } };
const bindTopic = (extra: Partial<typeof topics.$inferInsert> = {}) =>
  db
    .insert(topics)
    .values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, userId, ...extra });
const operations = () =>
  db.select().from(agentOperations).where(eq(agentOperations.userId, userId));
const finish = (id: string) =>
  db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, id));
const ids = (name: string) => ({
  assistantMessageId: `msg_${name}_reply`,
  userMessageId: `msg_${name}_question`,
});

registerGoEngine(() => true);
beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values([{ id: userId }, { id: otherId }]);
  await db.insert(agents).values({
    chatConfig: { newTopicHarness: 'go-v1' },
    id: agentId,
    model: 'gpt-4o',
    provider: 'openai',
    userId,
  });
});
afterEach(async () => {
  await db.delete(agentOperations).where(inArray(agentOperations.userId, [userId, otherId]));
  await db.delete(users).where(inArray(users.id, [userId, otherId]));
});

describe('a request', () => {
  it('runs once, however often its message is sent', async () => {
    await bindTopic();
    const request = { ...inTopic, clientIds: ids('once') };
    const first = await send(request);
    expect(isGoOperation(first.operationId)).toBe(true);
    expect(await send(request)).toEqual(first);
    // Both at once, as after a lost reply.
    await finish(first.operationId);
    const twice = { ...inTopic, clientIds: ids('twice') };
    const [a, b] = await Promise.all([send(twice), send(twice)]);
    expect(a.operationId).toBe(b.operationId);
    expect(await operations()).toHaveLength(2);
    expect(await db.select().from(messages).where(eq(messages.topicId, topicId))).toHaveLength(4);
    // The one that lost gives its fee back.
    const kept =
      vi.mocked(holdAgentRunFee).mock.calls.length -
      vi.mocked(releaseAgentRunFee).mock.calls.length;
    expect(kept).toBe(2);
  });

  it('runs again after a failure that stored nothing', async () => {
    await bindTopic();
    const request = { ...inTopic, clientIds: ids('failed') };
    vi.mocked(acquireAgentRunSlot).mockResolvedValueOnce({ acquired: false } as never);
    await expect(send(request)).rejects.toThrow();
    expect(await operations()).toEqual([]);
    await expect(send(request)).resolves.toMatchObject({ engine: 'go-v1' });
    expect(await operations()).toHaveLength(1);
  });

  it('starts another turn for a new answer or an edited message', async () => {
    await bindTopic();
    const first = await send({ ...inTopic, clientIds: ids('ask') });
    await finish(first.operationId);
    // "Regenerate" runs from the message, and may repeat the names it had.
    const again = { ...inTopic, parentMessageId: 'msg_ask_question' };
    const second = await send({ ...again, clientIds: ids('ask') });
    await finish(second.operationId);
    const third = await send(again);
    await finish(third.operationId);
    const edited = await send({
      ...inTopic,
      clientIds: { ...ids('edited'), userMessageParentId: null } as never,
      prompt: 'Edited',
    });
    const all = [first, second, third, edited].map(({ operationId }) => operationId);
    expect(all.every((id) => isGoOperation(id))).toBe(true);
    expect(new Set(all).size).toBe(4);
    expect(await operations()).toHaveLength(4);
  });

  it('keeps the agents apart that one message asks', async () => {
    await bindTopic();
    await db.insert(agents).values({
      chatConfig: { newTopicHarness: 'go-v1' },
      id: agentId + '_2',
      model: 'gpt-4o',
      provider: 'openai',
      userId,
    });
    const first = await send({ ...inTopic, clientIds: ids('both') });
    await finish(first.operationId);
    const second = await send({
      ...inTopic,
      agentId: agentId + '_2',
      parentMessageId: 'msg_both_question',
    });
    expect(second.operationId).not.toBe(first.operationId);
    expect(second.agentId).toBe(agentId + '_2');
    // One that names the message again is told that it is there, and is not given the other's answer.
    await finish(second.operationId);
    await expect(
      send({ ...inTopic, agentId: agentId + '_2', clientIds: ids('both') }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
  });

  it('goes on after a round that a client ran itself, on the engine of the topic', async () => {
    await bindTopic();
    const first = await send(inTopic);
    const begin = () => beginLegacyRound({ db, userId }, topicId, { agentId, fallback: 'agent' });
    const write = (role: 'assistant' | 'tool' | 'user') =>
      assertLegacyMessageTargets({ db, userId }, [{ agentId, role, topicId }]);
    // Not while the turn is under way.
    await expect(begin()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(write('user')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await finish(first.operationId);

    await expect(begin()).resolves.toBe('agent');
    const [last] = await db
      .select()
      .from(messages)
      .where(eq(messages.id, first.assistantMessageId));
    const own = { agentId, topicId, userId };
    const later = (ms: number) => new Date(last.createdAt.getTime() + ms);
    await db.insert(messages).values([
      {
        ...own,
        content: 'asked',
        createdAt: later(1),
        id: 'own_q',
        parentId: last.id,
        role: 'user',
      },
      {
        ...own,
        content: 'answered',
        createdAt: later(2),
        id: 'own_a',
        parentId: 'own_q',
        role: 'assistant',
      },
    ]);
    await expect(write('assistant')).resolves.toBeUndefined();

    const next = await send({ ...inTopic, clientIds: ids('after') });
    expect(isGoOperation(next.operationId)).toBe(true);
    const [question] = await db
      .select()
      .from(messages)
      .where(eq(messages.id, 'msg_after_question'));
    expect(question.parentId).toBe('own_a');
    // What the client had still to write comes too late.
    await expect(write('tool')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('is refused when the same message says something else', async () => {
    await bindTopic();
    const request = { ...inTopic, clientIds: ids('same') };
    await send(request);
    await expect(send({ ...request, prompt: 'Else' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

// Whoever sent the request follows the run, so the token is theirs.
describe('a run is followed with a token of', () => {
  const share = async () => {
    const [{ shareId }] = await db
      .insert(agentShares)
      .values({ agentId, visibility: 'link' })
      .returning({ shareId: agentShares.id });
    await bindTopic({ senderId: otherId, trigger: RequestTrigger.AgentShare });
    return {
      ...inTopic,
      clientIds: ids('visitor'),
      shareGate: { agentId, shareConfig: {}, shareId, visitorUserId: otherId },
      trigger: RequestTrigger.AgentShare,
    } as never;
  };

  it('the user, also when the request is repeated', async () => {
    const request = { clientIds: ids('token') };
    expect(await send(request)).toMatchObject({ engine: 'go-v1', token: `jwt of ${userId}` });
    expect(await send(request)).toMatchObject({ engine: 'go-v1', token: `jwt of ${userId}` });
  });

  it('the visitor of a share', async () => {
    const request = await share();
    for (let i = 0; i < 2; i++)
      expect(await send(request, { includeShareVisitor: true })).toMatchObject({
        engine: 'go-v1',
        token: `jwt of ${otherId}`,
      });
    const answer = { operationId: 'op', success: true } as never;
    vi.mocked(decideByRun).mockResolvedValueOnce(answer);
    expect((await send(request, { includeShareVisitor: true })).token).toBe(`jwt of ${otherId}`);
    expect(vi.mocked(signUserJWT).mock.calls.map(([subject]) => subject)).toEqual([
      otherId,
      otherId,
      otherId,
    ]);
  });

  it('the user who answers a call', async () => {
    vi.mocked(decideByRun).mockResolvedValueOnce({ operationId: 'op' } as never);
    expect((await send()).token).toBe(`jwt of ${userId}`);
    expect(await operations()).toEqual([]);
  });

  it('nobody with a restricted API key, and the run goes on without one', async () => {
    const restricted = { withholdGatewayToken: true };
    expect((await send({}, restricted)).token).toBeUndefined();
    vi.mocked(decideByRun).mockResolvedValueOnce({ operationId: 'op' } as never);
    expect((await send({}, restricted)).token).toBeUndefined();
    expect(signUserJWT).not.toHaveBeenCalled();
    vi.mocked(signUserJWT).mockRejectedValueOnce(new Error('no key'));
    const result = await send();
    expect(result).toMatchObject({ engine: 'go-v1', success: true });
    expect(result.token).toBeUndefined();
  });
});
