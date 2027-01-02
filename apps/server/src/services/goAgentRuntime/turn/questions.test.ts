// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { GetViewResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messages } from '@/database/schemas';
import { mcpElicitationRouter } from '@/server/routers/lambda/mcpElicitation';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { call, clean, ids, seed } from '../host/host.testHelper';
import { keepQuestion } from '../host/question';
import { answer, type FakeTurn, fakeTurn, signals, turnId } from './turn.testHelper';

const db = await getTestDB();
const mocks = vi.hoisted(() => ({ deployment: true, services: undefined as any }));
vi.mock('./services', () => ({ turnServices: () => mocks.services }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => (mocks.deployment ? {} : undefined),
}));

const dispatchId = 'answer/0';
const question = (message = 'Who?') => ({
  apiName: call.apiName,
  deadlineMs: Date.now() + 60_000,
  identifier: call.identifier,
  kind: 'mcp_elicitation' as const,
  requests: {
    name: {
      message,
      requestedSchema: {
        properties: { name: { type: 'string' as const } },
        required: ['name'],
        type: 'object' as const,
      },
    },
  },
  serverName: 'Remote',
});
const ann = { name: { action: 'accept' as const, content: { name: 'Ann' } } };
const resolutionRequestId = '6c5b4d0e-7f0f-4c39-9a50-2f7c7f1c0a01';
const other = 'question-other-user';

let turn: FakeTurn;
const api = (userId = ids.user) => mcpElicitationRouter.createCaller({ userId } as never);
const pending = (userId?: string) => api(userId).pending({ topicId: ids.topic });

beforeEach(async () => {
  mocks.deployment = true;
  mocks.services = turn = fakeTurn(db);
  await seed(db, { operation: { id: turnId } });
  // A turn that waits does not say what its calls ask.
  turn.view.mockResolvedValue(
    create(GetViewResponseSchema, {
      found: true,
      phase: 'parked',
      viewJson: JSON.stringify({
        openCalls: [
          { dispatchId, kind: 'tool_input_required', toolCallId: 'x', toolMessageId: ids.tool },
          { dispatchId: 'answer/1', kind: 'tool_execute', toolMessageId: 'browser' },
        ],
        status: 'waiting',
      }),
    }),
  );
  await keepQuestion(turn.stores.main, dispatchId, question());
});
afterAll(() => clean(db));

describe('the questions of a branch', () => {
  it('are listed as the previous engine lists its own', async () => {
    expect(await pending()).toEqual([
      {
        apiName: call.apiName,
        assistantMessageId: ids.assistant,
        batchId: expect.any(String),
        deadline: expect.any(Number),
        id: expect.stringMatching(new RegExp(`^${turnId}`)),
        identifier: call.identifier,
        operationId: turnId,
        requests: question().requests,
        resolving: false,
        serverName: 'Remote',
        toolCallId: ids.toolCall,
        toolMessageId: ids.tool,
      },
    ]);
  });

  it.each([
    ['an ended turn', { status: 'done' as const }],
    [
      'a visitor',
      { metadata: { turn: { agentShare: { shareId: 'share', visitorUserId: other } } } as never },
    ],
  ])('leave out those of %s', async (_, values) => {
    await db.update(agentOperations).set(values).where(eq(agentOperations.id, turnId));
    expect(await pending()).toEqual([]);
    expect(turn.view).not.toHaveBeenCalled();
  });

  it('leave out those of a thread and of other users', async () => {
    expect(await api().pending({ threadId: 'thread', topicId: ids.topic })).toEqual([]);
    expect(await pending(other)).toEqual([]);
    expect(turn.view).not.toHaveBeenCalled();
  });

  it('are only the previous ones on a server without the Go engine', async () => {
    mocks.deployment = false;
    expect(await pending()).toEqual([]);
    expect(turn.view).not.toHaveBeenCalled();
  });
});

describe('an answer', () => {
  const resolve = (itemId: string, responses: object = ann, id = resolutionRequestId) =>
    api().resolve({ itemId, resolutionRequestId: id, responses: responses as never });

  it('goes to the call once, and its question is gone', async () => {
    const [{ id }] = await pending();
    expect(await resolve(id)).toEqual({ state: 'resolved' });
    expect(signals(turn)).toEqual([
      expect.objectContaining({
        actorId: ids.user,
        answerJson: JSON.stringify(ann),
        case: 'toolInput',
        dispatchId,
        signalId: `input:${resolutionRequestId}`,
        turnId,
      }),
    ]);
    expect(await pending()).toEqual([]);

    // The call asks again before the first reply reached the user's window.
    await keepQuestion(turn.stores.main, dispatchId, question('And now?'));
    expect(await resolve(id)).toEqual({ state: 'resolved' });
    expect(turn.signal).toHaveBeenCalledTimes(1);
    const [next] = await pending();
    expect(next.requests.name.message).toBe('And now?');
    expect(next.id).not.toBe(id);
    await expect(resolve(id, ann, '6c5b4d0e-7f0f-4c39-9a50-2f7c7f1c0a02')).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('that does not fit is refused before the call sees it', async () => {
    const [{ id }] = await pending();
    for (const responses of [
      { name: { action: 'accept', content: {} } },
      { other: { action: 'accept' } },
      {},
    ])
      await expect(resolve(id, responses)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(turn.signal).not.toHaveBeenCalled();
    expect(await pending()).toHaveLength(1);
  });

  it.each([
    ['the turn ended', () => answer(SignalStatus.TURN_ENDED)],
    ['the call went on without it', () => answer(SignalStatus.CONFLICT)],
    ['Go has no record of the turn', () => undefined],
  ])('is refused when %s', async (_, result) => {
    const [{ id }] = await pending();
    turn.signal.mockResolvedValue(result());
    await expect(resolve(id)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await pending()).toHaveLength(1);
  });

  it('of somebody else is refused', async () => {
    const [{ id }] = await pending();
    await expect(
      api(other).resolve({ itemId: id, resolutionRequestId, responses: ann }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(turn.signal).not.toHaveBeenCalled();
  });

  it('has nothing to recover', async () => {
    const [{ id }] = await pending();
    expect(await api().recover({ itemId: id })).toBeUndefined();
  });

  it('is not listed once its card is gone', async () => {
    await db.delete(messages).where(eq(messages.id, ids.tool));
    expect(await pending()).toEqual([]);
  });
});

// The view calls the tool itself, so the turn knows nothing of the call, and may have ended.
it('a question of a view that a result shows is answered without the turn', async () => {
  await db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, turnId));
  await db
    .update(messages)
    .set({ metadata: { operationId: turnId } as never })
    .where(eq(messages.id, ids.assistant));
  const { deadlineMs: deadline, requests } = question('From the view?');
  const identity = {
    apiName: 'refresh',
    assistantMessageId: ids.assistant,
    identifier: call.identifier,
    operationId: turnId,
    sourceToolCallId: ids.toolCall,
    toolCallId: `${ids.toolCall}:refresh:1`,
  };
  // A device says first that it runs the call.
  const producer = { deadline, fingerprint: 'a'.repeat(64), identity };
  const other = '6c5b4d0e-7f0f-4c39-9a50-2f7c7f1c0a03';
  expect(await api().beginProducer({ ...producer, producerId: resolutionRequestId })).toMatchObject(
    {
      claimed: true,
    },
  );
  expect(await api().beginProducer({ ...producer, producerId: other })).toMatchObject({
    claimed: false,
  });
  const asked = api().legacyRequest({ deadline, identity, request: requests.name });
  asked.catch(() => {});
  const id = await vi.waitFor(async () => {
    const found = (await pending()).find(({ apiName }) => apiName === 'refresh');
    expect(found).toBeTruthy();
    return found!.id;
  }, 4000);
  await api().resolve({
    itemId: id,
    resolutionRequestId,
    responses: { input: ann.name },
  });
  expect(await asked).toEqual(ann.name);
  expect(turn.signal).not.toHaveBeenCalled();
});
