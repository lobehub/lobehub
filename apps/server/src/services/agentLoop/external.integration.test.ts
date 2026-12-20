import { randomUUID } from 'node:crypto';

import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopAdmissions,
  agentLoopExternalEvents,
  agentLoopReceipts,
  agentOperations,
  agents,
  devices,
  messagePlugins,
  messages,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { CommitRequestSchema, ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { claim, makeReceipt, record, register } from './actions';
import { lockAction } from './actionState';
import { receiveExternal } from './external/ingress';
import { externalInput } from './external/wire';
import { submitCommand } from './inbox';
import { sha256 } from './state';
import { withLockedTurn } from './transaction';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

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
      'device.v1',
      'hetero.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-external-user',
  agentId = 'agt_loop_external',
  topicId = 'tpc_loop_external',
  deviceId = 'local-fixture',
  actionId = 'delegate-1',
  dispatchId = 'dispatch-1';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
  LOOP_DEVICE_GATEWAY_URL: 'http://localhost:10003',
  LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_external_user',
  'msg_external_assistant',
  {
    agencyConfig: { executionTarget: 'device', heterogeneousProvider: { type: 'codex' } },
  },
);
beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db
    .insert(devices)
    .values({ deviceId, userId, identitySource: 'machine-id', platform: 'linux' });
});
afterEach(async () => {
  await db.delete(agentLoopAdmissions).where(eq(agentLoopAdmissions.userId, userId));
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});
async function begin() {
  const { operationId: turnId } = await send({ deviceId, disableTools: false });
  const request = acquireRequest(turnId);
  request.capabilities.push('hetero.v1', 'device.v1');
  const acquired = await store.acquire(request);
  const { plan } = acquired;
  expect(plan?.route?.protocol).toEqual('hetero');
  expect(plan?.tools).toHaveLength(1);
  const call = plan!.delegatedCall!;
  const args = JSON.parse(call.argumentsJson);
  const argsDigest = Buffer.from(sha256(call.argumentsJson), 'hex');
  const proposal = {
    actionId,
    originTurn: turnId,
    ownerTurn: turnId,
    target: deviceId,
    runNo: 1,
    deadlineMs: plan!.budget!.deadlineMs,
    definitionVersion: plan!.tools[0].version,
    dispatchId,
    argsDigest,
    call,
    attemptId: call.id,
  };
  const registration = create(RegisterRequestSchema, {
    turnId,
    epoch: 1n,
    versions: plan!.versions,
    registrationId: 'delegate-reg',
    proposals: [proposal],
  });
  await withLockedTurn(db, deployment, turnId, (turn) => register(turn, registration));
  await withLockedTurn(db, deployment, turnId, (turn) =>
    claim(
      turn,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'delegate-claim',
        actionId,
        version: 1n,
        executor: 'device',
        target: deviceId,
        argsDigest,
      }),
    ),
  );
  const identity = {
    deviceId,
    dispatchId,
    argsDigest: argsDigest.toString('hex'),
    producerId: randomUUID(),
    sessionId: args.sessionId,
  };
  const submit = (body: Record<string, unknown>, actor = userId) =>
    receiveExternal(
      db,
      deployment,
      turnId,
      { userId: actor },
      externalInput.parse({ ...identity, ...body }),
    );
  const event = (
    sourceSeq: number,
    type: string,
    data: Record<string, unknown>,
    stepIndex = 0,
  ) => ({
    sourceSeq,
    eventKey: randomUUID(),
    event: { type, data, stepIndex, operationId: turnId, timestamp: sourceSeq },
  });
  const duplicate = (result: unknown, status = 'completed') =>
    withLockedTurn(db, deployment, turnId, async (turn) =>
      record(
        turn,
        await lockAction(turn, actionId),
        makeReceipt(actionId, dispatchId, 'dup', status, JSON.stringify(result), 1, 2),
      ),
    );
  const commit = (finishReason = 'stop') => {
    const result = create(ModelResultSchema, {
      attemptId: call.id,
      finishReason,
      causeId: plan!.causeId,
    });
    return store.commit(
      create(CommitRequestSchema, {
        turnId,
        epoch: 1n,
        historyRev: acquired.historyRev,
        seenSeq: 2n,
        commitId: 'commit',
        digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
        delta: { case: 'result', value: result },
      }),
    );
  };
  return { identity, submit, event, duplicate, commit, turnId };
}

describe('device-owned external sampling', () => {
  it('binds one producer and acknowledges only its contiguous, durable, redacted history', async () => {
    const { identity, submit, event, duplicate, commit, turnId } = await begin();
    await expect(submit({ mode: 'claim' }, 'other')).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await expect(submit({ mode: 'claim', argsDigest: '0'.repeat(64) })).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(await submit({ mode: 'claim' })).toMatchObject({ sourceSeq: 0 });
    await expect(submit({ mode: 'claim', producerId: randomUUID() })).rejects.toMatchObject({
      code: Code.AlreadyExists,
    });
    await expect(
      withLockedTurn(db, deployment, turnId, (turn) =>
        submitCommand(turn, { commandId: 'steer', kind: 'steer', text: 'no' }, userId),
      ),
    ).rejects.toBeDefined();
    const first = event(1, 'stream_start', { sessionId: 'local-session', newStep: false });
    const second = event(2, 'stream_chunk', {
      chunkType: 'text',
      content: 'Authorization: Bearer fixture-not-visible',
    });
    expect(await submit({ mode: 'batch', events: [second] })).toMatchObject({
      sourceSeq: 0,
      retryFrom: 1,
    });
    expect(await submit({ mode: 'batch', events: [first, second] })).toMatchObject({
      sourceSeq: 2,
    });
    expect(await submit({ mode: 'batch', events: [first, second] })).toMatchObject({
      sourceSeq: 2,
    });
    await expect(
      submit({ mode: 'batch', events: [{ ...second, eventKey: randomUUID() }] }),
    ).rejects.toMatchObject({ code: Code.AlreadyExists });
    const result = {
      success: true,
      content: '',
      state: { sessionId: identity.sessionId, sourceSeq: 2, finishReason: 'stop' },
    };
    await expect(duplicate(result)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(await submit({ mode: 'finish', finishReason: 'stop', sourceSeq: 3 })).toMatchObject({
      retryFrom: 3,
    });
    expect(await submit({ mode: 'finish', finishReason: 'stop', sourceSeq: 2 })).toMatchObject({
      sourceSeq: 2,
    });
    expect((await duplicate(result)).response.duplicate).toBe(true);
    await commit();
    const rows = await db
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(eq(messages.topicId, topicId));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.role === 'assistant')?.content).toContain('[redacted credential]');
    expect(JSON.stringify(rows)).not.toContain('fixture-not-visible');
    expect(
      await db
        .select({ id: agentLoopExternalEvents.id })
        .from(agentLoopExternalEvents)
        .where(eq(agentLoopExternalEvents.turnId, turnId)),
    ).toHaveLength(2);
    expect(
      await db
        .select({ id: agentLoopReceipts.receiptId })
        .from(agentLoopReceipts)
        .where(eq(agentLoopReceipts.actionId, actionId)),
    ).toHaveLength(1);
  });
  it('commits a bounded prefix, restores tool pointers on a fresh replica and preserves empty results', async () => {
    const { submit, event, commit, turnId } = await begin();
    await submit({ mode: 'claim' });
    const first = Array.from({ length: 16 }, (_, i) =>
      event(i + 1, 'stream_chunk', { chunkType: 'text', content: 'a' }),
    );
    const gap = event(17, 'stream_chunk', {
      chunkType: 'text',
      content: 'bad',
      snapshotSeq: 3,
      snapshotMode: 'splice',
      snapshotOffset: 18,
    });
    expect(await submit({ mode: 'batch', events: [...first, gap] })).toMatchObject({
      sourceSeq: 16,
      resyncSnapshots: ['text'],
    });
    expect(await submit({ mode: 'probe' })).toMatchObject({ sourceSeq: 16 });
    const repair = event(17, 'stream_chunk', {
      chunkType: 'text',
      content: 'snapshot',
      snapshotSeq: 3,
      snapshotMode: 'replace',
    });
    const call = event(18, 'stream_chunk', {
      chunkType: 'tools_calling',
      toolsCalling: [
        {
          identifier: 'file',
          apiName: 'read',
          arguments: '{}',
          type: 'default',
          id: 't1',
        },
      ],
    });
    expect(await submit({ mode: 'batch', events: [first[15], repair, call] })).toMatchObject({
      sourceSeq: 18,
    });
    const empty = event(19, 'tool_result', { toolCallId: 't1', content: '' });
    expect(await submit({ mode: 'batch', events: [empty] })).toMatchObject({ sourceSeq: 19 });
    const newStep = event(20, 'stream_start', { newStep: true, messageId: 'native2' }, 1);
    const end = event(21, 'stream_chunk', { chunkType: 'text', content: 'answer' }, 1);
    expect(await submit({ mode: 'batch', events: [empty, newStep, end] })).toMatchObject({
      sourceSeq: 21,
    });
    const seal = { mode: 'finish', finishReason: 'stop', sourceSeq: 21 };
    await submit(seal);
    await commit();
    expect(await submit(seal)).toMatchObject({ finishReason: 'stop' });
    const rows = await db
      .select({
        role: messages.role,
        content: messages.content,
        id: messages.id,
        parentId: messages.parentId,
        metadata: messages.metadata,
      })
      .from(messages)
      .where(eq(messages.topicId, topicId));
    expect(rows).toHaveLength(4);
    const tool = rows.find((r) => r.role === 'tool');
    expect(tool).toMatchObject({
      parentId: 'msg_external_assistant',
      content: '',
      metadata: { operationId: turnId },
    });
    expect(rows.find((r) => r.content === 'answer')).toMatchObject({
      role: 'assistant',
      parentId: 'msg_external_assistant',
      metadata: { operationId: turnId, loopHistoryRev: 2 },
    });
    expect(rows.find((r) => r.id === 'msg_external_assistant')?.content).toEqual('snapshot');
    const [summary] = await db
      .select({
        stepCount: agentOperations.stepCount,
        llmCalls: agentOperations.llmCalls,
        toolCalls: agentOperations.toolCalls,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(summary).toEqual({ stepCount: 2, llmCalls: 2, toolCalls: 1 });
  });
  it('rolls back an unapplied suffix and fences early success and offline reports once a producer starts', async () => {
    const { submit, event, duplicate } = await begin();
    await submit({ mode: 'claim' });
    await expect(
      submit({ mode: 'finish', sourceSeq: 0, finishReason: 'stop' }),
    ).rejects.toMatchObject({ code: Code.InvalidArgument });
    await expect(
      duplicate({ success: false, content: 'Device offline', executed: false }, 'failed'),
    ).rejects.toMatchObject({ code: Code.FailedPrecondition });
    const prefix = Array.from({ length: 16 }, (_, i) =>
      event(i + 1, 'stream_chunk', { chunkType: 'text', content: 'x' }),
    );
    const alien = event(17, 'tool_result', { toolCallId: 'other-turn', content: 'ignored' });
    expect(await submit({ mode: 'batch', events: [...prefix, alien] })).toMatchObject({
      sourceSeq: 16,
      retryFrom: 17,
    });
    expect(await submit({ mode: 'probe' })).toMatchObject({ sourceSeq: 16 });
    const valid = event(17, 'stream_chunk', { chunkType: 'text', content: 'done' });
    expect(await submit({ mode: 'batch', events: [...prefix, valid] })).toMatchObject({
      sourceSeq: 17,
    });
    const [answer] = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.id, 'msg_external_assistant'));
    expect(answer.content).toEqual('x'.repeat(16) + 'done');
  });
  it('redacts a split credential and carries only the native session of the selected parent', async () => {
    const { submit, event, commit, turnId } = await begin();
    await submit({ mode: 'claim' });
    const start = event(1, 'stream_start', { newStep: false, sessionId: 'native-id-1' });
    await submit({
      mode: 'batch',
      events: [start, event(2, 'stream_chunk', { chunkType: 'text', content: 'Bear' })],
    });
    await submit({
      mode: 'batch',
      events: [
        event(3, 'stream_chunk', { chunkType: 'text', content: 'er marker-should-never-persist' }),
      ],
    });
    await submit({ mode: 'finish', sourceSeq: 3, finishReason: 'stop' });
    await commit();
    const [previous] = await db
      .select({ content: messages.content, metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.id, 'msg_external_assistant'));
    expect(previous.content).toEqual('[redacted credential]');
    expect(previous.metadata).toMatchObject({
      operationId: turnId,
      heteroSessionId: 'native-id-1',
    });
    const next = await send({
      deviceId,
      disableTools: false,
      commandId: 'new',
      appContext: { topicId },
      parentMessageId: 'msg_external_assistant',
      clientIds: { assistantMessageId: 'msg_next_assistant', userMessageId: 'msg_next_user' },
    });
    const request = acquireRequest(next.operationId, BigInt(next.generation!));
    request.capabilities.push('device.v1', 'hetero.v1');
    const acquired = await store.acquire(request);
    const args = JSON.parse(acquired.plan!.delegatedCall!.argumentsJson);
    const [second] = await db
      .select({ parent: messages.parentId, topicId: messages.topicId })
      .from(messages)
      .where(eq(messages.id, 'msg_next_user'));
    expect(second).toEqual({ parent: 'msg_external_assistant', topicId });
    expect(args.resumeSessionId).toBe('native-id-1');
  });
  it('persists a final tool error with its structured state after stale and reordered updates', async () => {
    const { submit, event, commit } = await begin();
    await submit({ mode: 'claim' });
    const tools = event(1, 'stream_chunk', {
      chunkType: 'tools_calling',
      toolsCalling: [
        { id: 'call-1', type: 'default', identifier: 'files', apiName: 'read', arguments: '{}' },
      ],
    });
    const update = (sourceSeq: number, snapshotSeq: number) =>
      event(sourceSeq, 'stream_chunk', {
        chunkType: 'tool_state',
        toolCallId: 'call-1',
        snapshotMode: 'replace',
        snapshotSeq,
        pluginState: { cursor: snapshotSeq },
      });
    await submit({ mode: 'batch', events: [tools, update(2, 3)] });
    await submit({ mode: 'batch', events: [update(3, 1)] });
    const final = event(4, 'tool_result', {
      toolCallId: 'call-1',
      isError: true,
      content: 'access denied',
      pluginState: { failure: { reason: 'unavailable', authorization: 'hidden-fixture' } },
    });
    await submit({ mode: 'batch', events: [final] });
    expect(await submit({ mode: 'batch', events: [final] })).toMatchObject({ sourceSeq: 4 });
    await submit({ mode: 'finish', finishReason: 'stop', sourceSeq: 4 });
    await commit();
    const rows = await db
      .select({
        state: messagePlugins.state,
        error: messagePlugins.error,
        content: messages.content,
      })
      .from(messagePlugins)
      .innerJoin(messages, eq(messages.id, messagePlugins.id))
      .where(eq(messages.topicId, topicId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      content: 'access denied',
      error: { message: 'access denied' },
      state: {
        cursor: 3,
        failure: { reason: 'unavailable', authorization: '[redacted credential]' },
      },
    });
    expect(JSON.stringify(rows)).not.toContain('hidden-fixture');
  });
  it('accepts an explicit offline denial only before the producer acquires its lease', async () => {
    const { submit, duplicate, commit } = await begin();
    await duplicate({ success: false, content: 'Device offline', executed: false }, 'failed');
    await expect(submit({ mode: 'claim' })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    await commit('error');
  });
});
