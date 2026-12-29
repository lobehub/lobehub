// @vitest-environment node
import type { AgentRunLlmExecutor } from '@lobechat/agent-runtime';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations } from '@/database/schemas';

import { clean, ids, seed } from '../host/host.testHelper';
import { type ClientWaitNote, listWaitingTurns, resumeWaitingTurn } from './clientWaits';
import { type FakeTurn, fakeTurn, signals } from './turn.testHelper';

const db = await getTestDB();
const operationId = 'op_1798459200000_agt_a_tpc_waits_go_0123456789abcdef';
const caller = { userId: ids.user };
const llmExecutor: AgentRunLlmExecutor = {
  capabilities: ['llm_relay@1', 'llm_client_wait@1', 'go_llm_relay@1'],
  clientId: 'tab',
  providers: ['ollama'],
};
const inAMinute = new Date(Date.now() + 60_000).toISOString();
const wait: ClientWaitNote = {
  assistantMessageId: ids.assistant,
  callId: `${operationId}:0:a:1`,
  expiresAt: inAMinute,
  parkedAt: new Date().toISOString(),
  provider: 'ollama',
  reason: 'no_executor',
};
const followUpSettings = { clientProtocol: 2 };

let go: FakeTurn;
const park = (turn: object = {}, status = 'waiting_for_client') =>
  seed(db, {
    operation: {
      id: operationId,
      metadata: { turn: { clientWait: wait, followUpSettings, ...turn } },
      status,
    } as never,
  });
const resume = (who = caller, executor = llmExecutor) =>
  resumeWaitingTurn(go, who, { llmExecutor: executor, operationId });

beforeEach(async () => {
  go = fakeTurn(db);
  await park();
});
afterAll(() => clean(db));

describe('the turns that wait for a client', () => {
  it('are listed for their user, by what the client can run', async () => {
    const item = {
      assistantMessageId: ids.assistant,
      expiresAt: inAMinute,
      operationId,
      provider: 'ollama',
      topicId: ids.topic,
    };
    expect(await listWaitingTurns(db, caller)).toEqual([expect.objectContaining(item)]);
    expect(await listWaitingTurns(db, caller, ['lmstudio', 'ollama'])).toHaveLength(1);
    expect(await listWaitingTurns(db, caller, ['lmstudio'])).toEqual([]);
    expect(await listWaitingTurns(db, { userId: 'other' })).toEqual([]);
    expect(await listWaitingTurns(db, { ...caller, workspaceId: 'workspace' })).toEqual([]);
  });

  it.each([
    ['a turn that runs', {}, 'running'],
    ['a turn of a visitor', { agentShare: { shareId: 'share' } }, 'waiting_for_client'],
  ])('do not include %s', async (_name, turn, status) => {
    await park(turn, status);
    expect(await listWaitingTurns(db, caller)).toEqual([]);
  });
});

describe('a client that comes', () => {
  it('has the turn go on with it', async () => {
    expect(await resume()).toEqual({
      assistantMessageId: ids.assistant,
      resumed: true,
      topicId: ids.topic,
    });
    expect(signals(go)).toEqual([
      expect.objectContaining({
        actorId: ids.user,
        callId: wait.callId,
        case: 'clientReady',
        llmExecutorJson: JSON.stringify(llmExecutor),
        signalId: `client:${wait.callId}`,
        turnId: operationId,
      }),
    ]);
    const [row] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    // Children of the turn ask it, too, and the rest stays as it was.
    expect((row.metadata as any).turn.followUpSettings).toEqual({
      ...followUpSettings,
      llmExecutor,
    });
  });

  it.each([
    ['another client was faster', SignalStatus.CONFLICT],
    ['its own request arrived before', SignalStatus.DUPLICATE],
    ['the turn was stopped', SignalStatus.TURN_ENDED],
    ['nothing waits any more', SignalStatus.UNSPECIFIED],
  ])('gets nothing when %s', async (_name, status) => {
    go = fakeTurn(db, status);
    expect(await resume()).toEqual({ resumed: false });
    const [row] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    expect((row.metadata as any).turn.followUpSettings).toEqual(followUpSettings);
  });

  it.each<[string, object, typeof caller?, AgentRunLlmExecutor?]>([
    ['the wait is over', { clientWait: { ...wait, expiresAt: '2026-01-01T00:00:00Z' } }],
    ['the turn waits for nothing', { clientWait: undefined }],
    ['the turn belongs to a visitor', { agentShare: { shareId: 'share' } }],
    ['the turn belongs to someone else', {}, { userId: 'other' }],
    ['it cannot run the model', {}, caller, { ...llmExecutor, providers: ['lmstudio'] }],
    // It would drop the call, and the turn would wait for the claim in vain.
    [
      'it is from before calls of Go',
      {},
      caller,
      { ...llmExecutor, capabilities: ['llm_relay@1', 'llm_client_wait@1'] },
    ],
  ])('is not asked when %s', async (_name, turn, who, executor) => {
    await park(turn);
    expect(await resume(who, executor)).toEqual({ resumed: false });
    expect(go.signal).not.toHaveBeenCalled();
  });
});
