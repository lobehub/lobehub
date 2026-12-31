// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { GetViewResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { turnViewSnapshotSchema } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agentOperations,
  agents,
  messages,
  threads,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, ids, seed, toolRow } from '../host/host.testHelper';
import { claimTool, receiveTool } from './clientTools';
import { turnStatus } from './status';
import { answer, type FakeTurn, fakeTurn, signals } from './turn.testHelper';
import { threadTurn, turnSnapshot, type TurnView } from './view';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const caller = { userId: ids.user };
const stranger = { userId: 'view-stranger' };
const workspaceId = 'view-workspace';
const turn = {
  ask: 'sealed',
  assistantMessageId: ids.assistant,
  epoch: 1,
  generation: 2,
  historyRev: 5,
};
const live: TurnView = {
  llmCallId: 'call',
  generation: 2,
  historyRev: 7,
  messageId: 'live-answer',
  model: 'switched',
  openCalls: [
    {
      call: { apiName: 'createTodos', arguments: '{}', identifier: 'lobe-agent' },
      deadline: 1,
      dispatchId: 'dispatch',
      kind: 'tool_execute',
      toolMessageId: ids.tool,
    },
  ],
  provider: 'openai',
  status: 'running',
  stepIndex: 1,
  text: 'Half an ans',
};
let go: FakeTurn;

const shows = (view: Partial<TurnView>) =>
  go.view.mockResolvedValue(
    create(GetViewResponseSchema, {
      epoch: 3n,
      found: true,
      viewJson: JSON.stringify(view),
      viewSeq: 9n,
    }),
  );
const operation = (values: Partial<typeof agentOperations.$inferInsert>) =>
  db.update(agentOperations).set(values).where(eq(agentOperations.id, ids.turn));

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, stranger.userId));
  await seed(db, {
    operation: { metadata: { turn } as never, model: 'gpt-4o', provider: 'openai' },
  });
  await db.insert(users).values({ id: stranger.userId });
  await db.update(messages).set({ content: 'Stored' }).where(eq(messages.id, ids.assistant));
  await db
    .update(messages)
    .set({ metadata: { turnAction: { dispatchId: 'dispatch' }, operationId: ids.turn } as never })
    .where(eq(messages.id, ids.tool));
  go = fakeTurn(db);
});
afterAll(async () => {
  await clean(db);
  await db.delete(users).where(eq(users.id, stranger.userId));
});

/** The conversation becomes one of a workspace the stranger is a member of. */
const share = async () => {
  await db.insert(workspaces).values({
    id: workspaceId,
    name: 'W',
    primaryOwnerId: ids.user,
    slug: workspaceId,
  });
  await db.insert(workspaceMembers).values(
    [ids.user, stranger.userId].map((userId) => ({
      role: 'member' as const,
      userId,
      workspaceId,
    })),
  );
  await operation({ workspaceId });
  for (const table of [agents, topics, messages])
    await db.update(table).set({ workspaceId }).where(eq(table.userId, ids.user));
};

describe('what a window reads of a turn', () => {
  it('is what the engine holds while the turn runs', async () => {
    shows(live);
    const view = await turnSnapshot(go, caller, ids.turn);
    expect(turnViewSnapshotSchema.parse(view)).toEqual(view);
    expect(view).toEqual({
      llmCallId: 'call',
      epoch: 3,
      generation: 2,
      historyRev: 7,
      messageId: 'live-answer',
      model: 'switched',
      openCalls: live.openCalls,
      operationId: ids.turn,
      provider: 'openai',
      scope: 'owner',
      status: 'running',
      text: 'Half an ans',
      turnId: ids.turn,
      viewSeq: 9,
    });
    expect(go.view).toHaveBeenCalledWith({ turnId: ids.turn, visibility: 'owner' });
  });

  it('has that its model keeps it waiting, but only while it runs', async () => {
    const modelWait = {
      at: 121,
      elapsedMs: 120,
      llmCallId: 'call',
      since: 1,
      state: 'stream_idle' as const,
    };
    shows({ ...live, modelWait });
    const view = await turnSnapshot(go, caller, ids.turn);
    expect(turnViewSnapshotSchema.parse(view)).toEqual(view);
    expect(view.modelWait).toEqual(modelWait);
    await operation({ status: 'done' });
    expect(await turnSnapshot(go, caller, ids.turn)).not.toHaveProperty('modelWait');

    // Other members of the workspace see that it waits, and not for which request.
    await operation({ status: 'running' });
    await share();
    const shared = await turnSnapshot(go, { ...stranger, workspaceId }, ids.turn);
    expect(shared.modelWait).toEqual({ ...modelWait, llmCallId: undefined });
  });

  it('tells for what a turn waits, although the engine then holds less', async () => {
    shows({ messageId: ids.assistant, status: 'waiting', stepIndex: 1 });
    await operation({ status: 'waiting_for_human' });
    expect(await turnSnapshot(go, caller, ids.turn)).toMatchObject({
      generation: 2,
      historyRev: 5,
      messageId: ids.assistant,
      model: 'gpt-4o',
      openCalls: [],
      status: 'waiting_for_human',
      text: 'Stored',
      viewSeq: 9,
    });
  });

  it('is what was stored once the turn ended, or before the engine has it', async () => {
    expect(await turnSnapshot(go, caller, ids.turn)).toMatchObject({
      epoch: 1,
      messageId: ids.assistant,
      status: 'running',
      viewSeq: 0,
    });
    shows(live);
    await operation({ status: 'done' });
    expect(await turnSnapshot(go, caller, ids.turn)).toMatchObject({
      messageId: ids.assistant,
      openCalls: [],
      status: 'done',
      text: 'Stored',
    });
  });

  it('leaves out for other members of the workspace what only its user sees', async () => {
    await expect(turnSnapshot(go, stranger, ids.turn)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await share();
    await expect(turnSnapshot(go, caller, ids.turn)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    shows(live);
    const view = await turnSnapshot(go, { ...stranger, workspaceId }, ids.turn);
    expect(turnViewSnapshotSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({ openCalls: [], scope: 'workspace', text: 'Half an ans' });
    for (const key of ['llmCallId', 'model', 'provider']) expect(view).not.toHaveProperty(key);
    expect(go.view).toHaveBeenLastCalledWith({ turnId: ids.turn, visibility: 'visitor' });
  });

  it('does not exist for the owner of a share', async () => {
    const agentShare = { agentId: ids.agent, shareId: 'share', visitorUserId: 'visitor' };
    await operation({ metadata: { turn: { ...turn, agentShare } } as never });
    await expect(turnSnapshot(go, caller, ids.turn)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the status somebody polls', () => {
  it('has what the previous engine says, and costs only for its user', async () => {
    await operation({
      cost: { total: 0.5 } as never,
      processingTimeMs: 1200,
      status: 'waiting_for_human',
      stepCount: 3,
      totalCost: 0.5,
      totalTokens: 40,
    });
    expect(await turnStatus(db, caller, ids.turn)).toMatchObject({
      currentState: {
        cost: { total: 0.5 },
        status: 'waiting_for_human',
        stepCount: 3,
        usage: { llm: { tokens: { total: 40 } } },
      },
      hasError: false,
      isActive: true,
      isCompleted: false,
      needsHumanInput: true,
      stats: { totalCost: 0.5, totalMessages: 2, totalSteps: 3, uptime: 1200 },
    });

    await share();
    await operation({ error: { message: 'Refused', type: 'x' } as never, status: 'error' });
    const seen = await turnStatus(db, { ...stranger, workspaceId }, ids.turn);
    expect(seen).toMatchObject({
      currentState: { error: 'Refused', status: 'error' },
      hasError: true,
      isActive: false,
      stats: { totalCost: 0 },
    });
    expect(seen.currentState).not.toHaveProperty('cost');
    expect(seen.currentState).not.toHaveProperty('usage');
  });

  it('says that and why a turn was given up', async () => {
    const message = 'Operation abandoned: lease_expired';
    await operation({ error: { message, type: 'x' } as never, status: 'abandoned' });
    expect(await turnStatus(db, caller, ids.turn)).toMatchObject({
      currentState: { error: message, status: 'abandoned' },
      hasError: true,
      isActive: false,
      isCompleted: false,
    });
  });
});

describe('the turn of a thread', () => {
  const place = { threadId: 'view-thread', topicId: ids.topic };
  beforeEach(async () => {
    await db.insert(threads).values({
      id: place.threadId,
      metadata: {
        turnBranch: {
          activeTurnId: ids.turn,
          generation: 2,
          historyRev: 5,
          id: 'branch',
          tailMessageId: null,
        },
      } as never,
      topicId: ids.topic,
      type: 'standalone',
      userId: ids.user,
    });
    await operation({ threadId: place.threadId });
  });

  it('can be found by the thread alone, for as long as it runs', async () => {
    expect(await threadTurn(db, caller, place)).toMatchObject({
      marker: {
        agentId: ids.agent,
        assistantMessageId: ids.assistant,
        engine: 'go-v1',
        generation: 2,
        operationId: ids.turn,
        scope: 'thread',
        ...place,
        turnId: ids.turn,
      },
      scope: 'owner',
    });
    expect(await threadTurn(db, stranger, place)).toBeUndefined();
    await operation({ status: 'done' });
    expect(await threadTurn(db, caller, place)).toBeUndefined();
  });

  it('is not one that belongs somewhere else', async () => {
    await operation({ threadId: null });
    expect(await threadTurn(db, caller, place)).toBeUndefined();
    await operation({ parentOperationId: null, threadId: place.threadId });
    await db.update(threads).set({ metadata: {} });
    expect(await threadTurn(db, caller, place)).toBeUndefined();
  });
});

describe('a call that runs in a window', () => {
  const claim = { clientId: 'window', dispatchId: 'dispatch', turnId: ids.turn };
  const result = { content: 'made', success: true, toolCallId: ids.toolCall };

  it('is handed out as it was stored, to the window the engine chose', async () => {
    go.signal.mockResolvedValue(answer(SignalStatus.DUPLICATE, { grant: 'grant' }));
    expect(await claimTool(go, caller, claim)).toEqual({
      call: expect.objectContaining({
        agentId: ids.agent,
        apiName: 'createTodos',
        arguments: '{"items":["a"]}',
        assistantMessageId: ids.assistant,
        identifier: 'lobe-agent',
        rootOperationId: ids.turn,
        toolCallId: ids.toolCall,
        toolMessageId: ids.tool,
        topicId: ids.topic,
      }),
      grant: 'grant',
    });
    expect(signals(go)).toEqual([
      expect.objectContaining({
        actorId: ids.user,
        case: 'claimClientTool',
        clientId: 'window',
        dispatchId: 'dispatch',
        signalId: 'claim:dispatch:window',
      }),
    ]);
  });

  it.each([SignalStatus.CONFLICT, SignalStatus.TURN_ENDED])(
    'is not handed out when the engine answers %s',
    async (status) => {
      go.signal.mockResolvedValue(answer(status, { currentJson: '{"conflict":"claimed"}' }));
      expect(await claimTool(go, caller, claim)).toBeUndefined();
    },
  );

  it('is nobody else’s to run or to answer, and has to belong to the turn', async () => {
    expect(await claimTool(go, caller, { ...claim, dispatchId: 'other' })).toBeUndefined();
    const receipt = { dispatchId: 'dispatch', grant: 'grant', result, turnId: ids.turn };
    await expect(claimTool(go, stranger, claim)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(receiveTool(go, stranger, receipt)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await share();
    const member = { ...stranger, workspaceId };
    await expect(claimTool(go, member, claim)).rejects.toThrow();
    await expect(receiveTool(go, member, receipt)).rejects.toThrow();
    expect(go.signal).not.toHaveBeenCalled();
  });

  it('gives its result to the engine with the grant, and leaves the row to it', async () => {
    const before = await toolRow(db);
    const receipt = { dispatchId: 'dispatch', grant: 'grant', result, turnId: ids.turn };
    expect(await receiveTool(go, caller, receipt)).toBe(true);
    expect(signals(go)).toEqual([
      expect.objectContaining({ case: 'toolResult', dispatchId: 'dispatch', grant: 'grant' }),
    ]);
    expect(await toolRow(db)).toEqual(before);

    go.signal.mockResolvedValue(
      answer(SignalStatus.CONFLICT, { currentJson: '{"conflict":"grant"}' }),
    );
    expect(await receiveTool(go, caller, { ...receipt, grant: 'wrong' })).toBe(false);
    expect(await toolRow(db)).toEqual(before);
  });
});
