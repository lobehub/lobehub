// @vitest-environment node
import { Code, ConnectError } from '@connectrpc/connect';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, agents, topics, users } from '@/database/schemas';
import type { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { readTicket } from '@/server/modules/GoAgentRuntime/tickets.testHelper';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { issueVisitorTicket } from '../visitor';
import { goAgentRuntimeApi } from './api';
import { answer, type FakeTurn, fakeTurn, signals, turnId } from './turn.testHelper';

const { go } = vi.hoisted(() => ({ go: { current: undefined as unknown } }));
vi.mock('@/server/routers/lambda/aiAgent/procedures', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return { aiAgentBaseProcedure: trpc.procedure };
});
vi.mock('./services', async (original) => ({
  ...(await original<object>()),
  turnServices: () => go.current,
}));
vi.mock('@/envs/auth', async (original) =>
  (await import('@/server/modules/GoAgentRuntime/tickets.testHelper')).signsTickets(
    await original(),
  ),
);
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const userId = 'turn-api-user';
const client = (caller = userId) =>
  goAgentRuntimeApi.createCaller({ serverDB: db, userId: caller, workspaceId: null } as never);
let fake: FakeTurn;

const seed = async (values: Partial<typeof agentOperations.$inferInsert> = {}) => {
  await db.delete(agentOperations);
  await db.delete(users);
  await db.insert(users).values([{ id: userId }, { id: 'turn-api-other' }]);
  await db.insert(agents).values({ id: 'agent', userId });
  await db.insert(topics).values({ agentId: 'agent', id: 'topic', userId });
  await db.insert(agentOperations).values({
    agentId: 'agent',
    id: turnId,
    metadata: { turn: { ask: 'sealed', epoch: 1 } } as never,
    status: 'running',
    topicId: 'topic',
    userId,
    ...values,
  });
};

useGoDeployment();
beforeEach(async () => {
  await seed();
  fake = fakeTurn(db);
  go.current = fake;
});

describe('what a client may ask of a turn', () => {
  it('has nothing a client that shows a turn does not need', () => {
    expect(Object.keys(goAgentRuntimeApi._def.procedures).sort()).toEqual([
      'claim',
      'command',
      'contextSummary',
      'previewContext',
      'receipt',
      'threadRun',
      'ticket',
      'view',
    ]);
  });

  it('lets its user follow this turn and no other', async () => {
    const { token } = await client().ticket(turnId);
    expect(await readTicket(token, 'agent-runtime-browser')).toMatchObject({
      operation_id: turnId,
      sub: userId,
      view: 'owner',
    });
    await expect(client('turn-api-other').ticket(turnId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('stops the turn of its user, and of nobody else', async () => {
    const stop = { body: { commandId: 'c', kind: 'stop' as const }, turnId };
    await expect(client('turn-api-other').command(stop)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(fake.signal).not.toHaveBeenCalled();
    await expect(client().command(stop)).resolves.toEqual({ turnId });
    expect(signals(fake)).toEqual([
      expect.objectContaining({ actorId: userId, case: 'stop', turnId }),
    ]);
  });

  it.each(['steer', 'queue', 'decision'])('takes no command %s here', async (kind) => {
    const body = { commandId: 'c', kind, text: 'raw' } as never;
    await expect(client().command({ body, turnId })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(fake.signal).not.toHaveBeenCalled();
  });

  it.each([
    [Code.InvalidArgument, 'BAD_REQUEST'],
    [Code.PermissionDenied, 'FORBIDDEN'],
    [Code.Unavailable, 'SERVICE_UNAVAILABLE'],
    [Code.Internal, 'SERVICE_UNAVAILABLE'],
  ])('hides what the engine said when it fails with %s', async (code, expected) => {
    fake.view.mockRejectedValue(new ConnectError('private details', code));
    const failure = await client()
      .view(turnId)
      .catch((error) => error);
    expect(failure).toMatchObject({ code: expected });
    expect(String(failure.message)).not.toContain('private');
    expect(failure.cause?.message ?? '').not.toContain('private');
  });

  it('answers a claim another window was faster with, without an error', async () => {
    fake.signal.mockResolvedValue(answer(SignalStatus.CONFLICT));
    const claim = { clientId: 'window', dispatchId: 'dispatch', turnId };
    await expect(client().claim(claim)).resolves.toBeNull();
  });
});

describe('the ticket of a visitor', () => {
  const request = {
    agentId: 'agent',
    operationId: turnId,
    shareId: 'share',
    topicId: 'topic',
    visitorUserId: 'visitor',
  };
  const turn = { agentShare: { agentId: 'agent', shareId: 'share', visitorUserId: 'visitor' } };
  const deployment = {
    AGENT_RUNTIME_DEPLOYMENT_ID: 'test',
    AGENT_RUNTIME_GATEWAY_URL: 'https://gateway.test',
  } as ReturnType<typeof requireGoAgentRuntimeDeployment>;
  const issue = (changes: object = {}) =>
    issueVisitorTicket(db, { ...request, ...changes }, deployment);

  it('is for one turn of this visitor, also shortly after its end', async () => {
    await seed({ metadata: { turn } as never });
    const issued = await issue();
    expect(issued).toMatchObject({ engine: 'go-v1' });
    const claims = await readTicket(issued.token, 'agent-runtime-browser');
    expect(claims).toMatchObject({ operation_id: turnId, sub: 'visitor', view: 'visitor' });
    // Neither says whose agent it is.
    expect(JSON.stringify([issued, claims])).not.toContain(userId);
    await seed({ metadata: { turn } as never, status: 'done' });
    await expect(issue()).resolves.toMatchObject({ engine: 'go-v1' });
    await seed({
      metadata: { turn } as never,
      status: 'done',
      updatedAt: new Date(Date.now() - 10 * 60_000),
    });
    await expect(issue()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each([
    { agentId: 'other' },
    { operationId: 'op_1798459200000_agt_a_tpc_other_go_0123456789abcdef' },
    { shareId: 'other' },
    { topicId: 'other' },
    { visitorUserId: 'other' },
  ])('is refused for %o', async (changes) => {
    await seed({ metadata: { turn } as never });
    await expect(issue(changes)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('is refused for a turn nobody shared', async () => {
    await expect(issue()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
