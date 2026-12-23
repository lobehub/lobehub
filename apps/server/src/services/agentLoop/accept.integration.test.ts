import './runtime.testHelper';

import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { PolicyLoad } from '@lobechat/agent-templates';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acquireAgentRunSlot,
  releaseAgentRunSlot,
  renewAgentRunSlot,
} from '@/business/server/agent-run/runConcurrency';
import {
  holdAgentRunFee,
  rebindAgentRunFee,
  releaseAgentRunFee,
  settleAgentRunFee,
} from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { messageLinks } from '@/database/models/agentTurn/messageLinks';
import { TopicModel } from '@/database/models/topic';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import {
  agentInterventionResolutions,
  agentInterventions,
  agentOperations,
  agents,
  documents,
  files,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import { branchHead } from '@/database/utils/loopBranch';
import { ClaimRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  CommitRequestSchema,
  ModelResultSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';

import { FileService } from '../file';
import { claim, decide, makeReceipt, record, verifyGrant } from './actions';
import { lockAction } from './actionState';
import { drainAdmissions } from './admission';
import {
  clearDeliveries,
  deliveries,
  expireReservation,
  reservations,
} from './delivery.testHelper';
import { records } from './execution';
import type { confirmGrants } from './execution/authorization';
import { modelRequests } from './execution/modelRequests';
import { readTool } from './execution/toolRequests';
import { deliverCompletion, openHostHooks } from './hostHooks';
import { payloadFor } from './modelInput';
import { loopOperationStatus } from './operationStatus';
import { readLaunch, readTurnHistory } from './planProjection';
import { PlanChanged } from './sources';
import { sha256 } from './state';
import { decideForOwner, deliverDecision } from './successor';
import { withLockedTurn, writeState } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createParkFixture,
  createTurnFixture,
  registerBrowserFixture,
  runtimeFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';
import { authorizeProjection, pendingActions, snapshot } from './views';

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

it('keeps the business fields of the request on the operation', async () => {
  const result = await send({
    apiKeyId: 'key_1',
    appContext: {
      agentSignal: { agentId },
      defaultTaskAssigneeAgentId: 'agt_assignee',
      documentId: 'doc_1',
      editingAgentId: 'agt_edited',
      editingGroupId: 'cg_edited',
      scope: 'agent_builder',
      sessionId: 'ssn_1',
    } as never,
    maxSteps: 7,
    oauthClientId: 'client_1',
  });
  const [row] = await db
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.id, result.operationId));
  expect(row.maxSteps).toBe(7);
  expect(row.appContext).toMatchObject({
    defaultTaskAssigneeAgentId: 'agt_assignee',
    documentId: 'doc_1',
    editingAgentId: 'agt_edited',
    scope: 'agent_builder',
    sessionId: 'ssn_1',
    sourceMessageId: userMessageId,
  });
  // Legacy only names an edited group for the group builder itself.
  expect(row.appContext).not.toHaveProperty('editingGroupId');
  expect(row.metadata).toMatchObject({
    agentSignal: { agentId },
    apiKeyId: 'key_1',
    clientId: 'client_1',
    loop: expect.any(Object),
  });
});

const fixture = createTurnFixture({ db, userId, store, deployment, send });

describe('coordinated multi-iteration turn', () => {
  it('loads authorized instructions, keeps source versions, and fences a removed instruction before any dispatch', async () => {
    const docs = new AgentDocumentModel(db, userId);
    const doc = await docs.create(agentId, 'IDENTITY.md', 'private identity', {
      policyLoad: PolicyLoad.ALWAYS,
      templateId: 'claw',
    });
    await docs.create(agentId, 'hidden.md', 'hidden content', { policyLoad: PolicyLoad.DISABLED });
    await new UserPersonaModel(db, userId).upsertPersona({ persona: 'personal context' });
    const prepared = createAdmissionFixture(
      db,
      deployment,
      userId,
      agentId,
      topicId,
      userMessageId,
      assistantMessageId,
      {
        systemRole: 'role\n\nextra instruction',
      },
    );
    const { turnId, acquired, request } = await createTurnFixture({
      db,
      deployment,
      store,
      userId,
      send: prepared,
    })(false, { instructions: 'extra instruction' });
    const initial = acquired.plan!;
    // The stored prompt belongs to the plan returned last.
    const text = async (plan: typeof initial) =>
      [...plan.materials.map((item) => item.text), plan.contextJson]
        .concat((await readTurnHistory(db, turnId))!.messages.map((item) => item.content))
        .join('\n');
    for (const token of ['role', 'extra instruction', 'private identity', 'personal context'])
      expect(await text(initial)).toContain(token);
    expect(await text(initial)).not.toContain('hidden content');
    await docs.delete(doc.id);
    await db.update(agents).set({ systemRole: 'updated role' }).where(eq(agents.id, agentId));
    await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
    expect(await modelRequests(db, turnId)).toEqual([]);
    const sync = (versions = acquired.plan?.versions) =>
      store.sync(
        create(SyncRequestSchema, {
          turnId,
          epoch: 1n,
          lastApplied: 1n,
          historyRev: 1n,
          workerId: 'worker',
          versions,
        }),
      );
    const fresh = await sync();
    expect(fresh.invalidateFrom).toBe('policy');
    expect(await text(fresh.plan!)).not.toContain('private identity');
    expect(await text(fresh.plan!)).toContain('extra instruction');
    expect(fresh.plan?.materials.find((item) => item.kind === 'system')?.text).toContain(
      'updated role',
    );
    expect((await sync(fresh.plan?.versions)).plan).toBeUndefined();
    const changes = (
      await records(db, turnId).list<Parameters<typeof confirmGrants>[2]>('grant')
    ).map((r) => r.data);
    expect(changes).toHaveLength(2);
    const initialRevision = changes.find((row) => !row.previousRevision)!;
    const next = changes.find((row) => row.previousRevision === initialRevision.revision);
    expect(next?.changes).toContainEqual(
      expect.objectContaining({ key: 'system', source: 'material', op: 'replace' }),
    );
    expect(JSON.stringify(changes)).not.toContain('private identity');
    await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
    await store.dispatch({ ...request, plan: fresh.plan });
  });

  it.each([
    { trigger: RequestTrigger.Cli },
    { trigger: RequestTrigger.Chat, batchStart: true as const },
  ])('admits non-preempting $trigger commands on their native trigger', async (options) => {
    const result = await send({ ...options, interactiveStart: false });
    const [row] = await db
      .select({ trigger: agentOperations.trigger })
      .from(agentOperations)
      .where(eq(agentOperations.id, result.operationId));
    expect(row.trigger).toBe(options.trigger);
    await expect(
      send({ ...options, interactiveStart: false, commandId: 'another', appContext: { topicId } }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('returns ordered input, checks fixed routes and seals once at the accepted sequence', async () => {
    const { turnId, acquired, request, dispatch, commit, command } = await fixture();
    expect(acquired.messages.filter((message) => message.id === userMessageId)).toMatchObject([
      { id: userMessageId, content: expect.stringMatching(/^user input/), role: 'user' },
    ]);
    expect(acquired.plan?.materials[0].text).toContain('role');
    const status = () => loopOperationStatus(db, deployment, { userId }, turnId);
    expect(await status()).toMatchObject({
      isActive: true,
      isCompleted: false,
      currentState: { status: 'running' },
    });
    await expect(
      loopOperationStatus(db, deployment, { userId: 'not-an-owner' }, turnId),
    ).rejects.toThrow();
    await expect(store.dispatch({ ...request, provider: 'other' })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    await dispatch();
    await expect(store.dispatch(request)).rejects.toMatchObject({ code: Code.AlreadyExists });
    await expect(store.dispatch({ ...request, attemptId: 'another' })).rejects.toMatchObject({
      code: Code.AlreadyExists,
    });
    await expect(store.dispatch({ ...request, requestKey: 'another' })).rejects.toMatchObject({
      code: Code.AlreadyExists,
    });
    expect(await command('steer')).toBe('accepted');
    expect(await command('steer')).toBe('accepted');
    await expect(commit(1n)).rejects.toMatchObject({ code: Code.Aborted });
    const synced = await store.sync(
      create(SyncRequestSchema, {
        turnId,
        epoch: 1n,
        lastApplied: 1n,
        historyRev: 1n,
        workerId: 'worker',
        versions: acquired.plan?.versions,
      }),
    );
    expect(synced.plan).toBeUndefined();
    expect(synced.commands).toMatchObject([{ kind: 'followUps', seq: 2n }]);
    expect(synced.commands[0].text).toBeFalsy();
    const receipt = await commit(2n);
    expect(receipt.committedRevision).toBe(2n);
    expect(await status()).toMatchObject({
      isActive: false,
      isCompleted: true,
      currentState: { status: 'done', stepCount: 1, usage: { llm: { tokens: { total: 5 } } } },
    });
    expect(await commit(2n)).toEqual(receipt);
    const topicModel = new TopicModel(db, userId);
    expect(await topicModel.update(topicId, { status: 'running' })).toEqual([]);
    expect(
      await topicModel.update(topicId, { status: 'running' }, { runOperationId: 'delayed-legacy' }),
    ).toEqual([]);
    const settled = await topicModel.findById(topicId);
    expect(settled?.status).not.toBe('running');
    expect(settled?.metadata?.runningOperation).toBeNull();
    expect(await modelRequests(db, turnId)).toHaveLength(1);
    const [op] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
    expect(op).toMatchObject({ totalTokens: 5, llmCalls: 1, status: 'done' });
    const branch = await branchHead(db, { userId }, topicId);
    expect(branch).toMatchObject({ activeTurnId: null, historyRev: 2 });
  });

  it('fences a stale second window and replays a committed command before testing its revision', async () => {
    const { dispatch, commit } = await fixture(false, { historyRev: 0 });
    await dispatch();
    await commit(1n);
    const [row] = await db
      .select({ metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.id, assistantMessageId));
    expect(row.metadata).toMatchObject({ loopHistoryRev: 2 });
    const next = {
      appContext: { topicId },
      commandId: 'next',
      clientIds: { assistantMessageId: 'msg_reply_next', userMessageId: 'msg_user_next', topicId },
    };
    await expect(send({ ...next, historyRev: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.topicId, topicId)),
    ).toHaveLength(2);
    const current = { ...next, commandId: 'current', historyRev: 2 };
    const accepted = await send(current);
    expect(accepted.historyRev).toBe(3);
    expect(await send(current)).toEqual(accepted);
    await expect(send({ ...current, historyRev: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  const registerBrowserAction = (wait = true) =>
    registerBrowserFixture(db, deployment, fixture, wait);

  it('keeps non-blocking approval cards on the owner branch and follows a late decision', async () => {
    const { turnId, actionId, commit } = await registerBrowserAction(false);
    await commit(1n);
    const pending = () => pendingActions(db, deployment, { userId }, { topicId });
    expect(await pending()).toMatchObject({
      items: [{ operationId: turnId, action: { actionId, status: 'pending' } }],
    });
    expect(await pendingActions(db, deployment, { userId: 'other' }, { topicId })).toEqual({
      items: [],
    });
    expect(
      await pendingActions(db, deployment, { userId }, { topicId, threadId: 'other' }),
    ).toEqual({ items: [] });
    expect(
      await pendingActions(
        db,
        { ...deployment, LOOP_DEPLOYMENT_ID: 'other' },
        { userId },
        { topicId },
      ),
    ).toEqual({ items: [] });
    const approval = () =>
      decideForOwner(
        db,
        deployment,
        turnId,
        actionId,
        { version: 1, commandId: 'late-approval', decision: 'approve' },
        userId,
        async (turn) => {
          expect(await authorizeProjection(turn, { userId })).toEqual('owner');
        },
      );
    const reconnect = () =>
      withLockedTurn(db, deployment, turnId, (turn) => snapshot(turn, deployment, { userId }));
    const cards = () =>
      db.select().from(agentInterventions).where(eq(agentInterventions.operationId, turnId));
    expect(await cards()).toMatchObject([{ source: 'go-v1', status: 'pending', version: 1 }]);
    const granted = await approval();
    expect(granted).toMatchObject({ acceptedSeq: 1, duplicate: false });
    expect(await cards()).toMatchObject([{ source: 'go-v1', status: 'resolved', version: 2 }]);
    expect(await pending()).toEqual({ items: [] });
    expect(await reconnect()).toMatchObject({ successorTurnId: granted.turnId });
    const next = await approval();
    expect(next).toMatchObject({ turnId: granted.turnId, duplicate: true });
    expect(
      await db
        .select()
        .from(agentInterventionResolutions)
        .where(eq(agentInterventionResolutions.operationId, turnId)),
    ).toMatchObject([{ action: { type: 'approve' }, actorId: userId, status: 'completed' }]);
    expect(next.turnId).not.toEqual(turnId);
    const request = acquireRequest(next.turnId, 2n);
    const first = await store.acquire(request);
    expect(first.originActionId).toEqual(actionId);
    const replayed = await store.acquire(request);
    expect(replayed).toMatchObject({
      acceptedSeq: first.acceptedSeq,
      epoch: first.epoch,
      historyRev: first.historyRev,
      originActionId: actionId,
    });
    expect(await reconnect()).toMatchObject({
      successorTurnId: next.turnId,
    });
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
  });

  it('parks, restores with a new epoch, binds the grant and accepts a result once', async () => {
    const { turnId, actionId, argsDigest, acquired, dispatch } = await registerBrowserAction();
    const { park, checkpoint } = createParkFixture(turnId, actionId);
    await store.park(park);
    expect(await loopOperationStatus(db, deployment, { userId }, turnId)).toMatchObject({
      currentState: { status: 'waiting_for_human' },
      needsHumanInput: true,
    });
    const [parkedHead] = await db
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(JSON.stringify(parkedHead)).not.toContain('waiting for approval');
    const view = await withLockedTurn(db, deployment, turnId, (turn) =>
      snapshot(turn, deployment, { userId }),
    );
    expect(view).toMatchObject({ status: 'parked', text: 'waiting for approval', viewSeq: 5 });
    expect(view.pendingActions).toMatchObject([{ actionId, status: 'pending' }]);
    const decision = () =>
      withLockedTurn(db, deployment, turnId, (turn) =>
        decide(turn, actionId, { version: 1, commandId: 'approve', decision: 'approve' }, userId),
      );
    const accepted = await decision();
    expect(accepted.result).toMatchObject({ acceptedSeq: 2, duplicate: false });
    await deliverDecision(db, deployment, accepted.eventId!);
    expect((await decision()).result).toMatchObject({ acceptedSeq: 2, duplicate: true });
    expect((await store.park(park)).parked).toBe(true);
    // Retrying the earlier Park request must not roll back a committed approval.
    const current = await withLockedTurn(db, deployment, turnId, async ({ row, state }) => ({
      phase: state.phase,
      status: row.status,
    }));
    expect(current).toEqual({ phase: 'queued', status: 'running' });
    await expect(store.acquire(acquireRequest(turnId))).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    const resumed = await store.acquire(acquireRequest(turnId, 1n, 2n));
    expect(resumed.epoch).toBe(2n);
    expect(resumed.recovery?.checkpoint.byteLength ?? 0).toBe(0);
    expect(resumed.recovery?.actions).toMatchObject([
      { status: 'approved', proposal: { actionId } },
    ]);
    expect(JSON.stringify(parkedHead).includes(Buffer.from(checkpoint).toString('base64'))).toBe(
      false,
    );
    expect(resumed.recovery?.commands).toMatchObject([{ kind: 'decision', seq: 2n }]);
    const claimInput = create(ClaimRequestSchema, {
      turnId,
      epoch: 2n,
      claimId: 'claim-tool',
      actionId,
      version: 2n,
      executor: 'browser',
      target: 'reader',
      argsDigest,
    });
    const claimBrowser = () =>
      withLockedTurn(db, deployment, turnId, (turn) => claim(turn, deployment, claimInput, true));
    const grant = await claimBrowser();
    expect(grant.alreadyDispatched).toBe(false);
    expect((await claimBrowser()).alreadyDispatched).toBe(true);
    const result = () =>
      withLockedTurn(db, deployment, turnId, async (turn) => {
        const stored = await lockAction(turn, actionId);
        expect(() => verifyGrant(deployment, stored, 'incorrect')).toThrow();
        verifyGrant(deployment, stored, grant.grant);
        return record(
          turn,
          stored,
          makeReceipt(actionId, 'dispatch', 'browser', 'completed', '{"content":"read"}', 1, 2),
        );
      });
    expect((await result()).response).toMatchObject({ acceptedSeq: 3n, duplicate: false });
    expect((await result()).response.duplicate).toBe(true);
    expect(await readTool(db, turnId, actionId)).toMatchObject({
      receiptId: 'browser',
      acceptedSeq: 3,
      status: 'completed',
    });
    const model = create(StreamModelRequestSchema, {
      turnId,
      epoch: 2n,
      attemptId: 'model-2',
      model: acquired.model,
      provider: acquired.provider,
      plan: resumed.plan,
      iterationNo: 2,
      requestKey: 'request2',
      planDigest: 'digest2',
    });
    await dispatch(model);
    const output = create(ModelResultSchema, {
      attemptId: 'model-2',
      outputText: 'answer',
      finishReason: 'stop',
      runs: [
        {
          iterationNo: 1,
          attemptId: 'model-1',
          model: model.model,
          provider: model.provider,
          response: {
            role: 'assistant',
            id: 'response-1',
            toolCalls: [{ id: 'call', name: 'read', argumentsJson: '{}' }],
          },
        },
        {
          iterationNo: 2,
          attemptId: 'model-2',
          model: model.model,
          provider: model.provider,
          inputs: [{ role: 'tool', toolCallId: 'call', content: 'read', id: 'tool-1' }],
          response: { role: 'assistant', id: 'response-2', content: 'answer' },
        },
      ],
    });
    await store.commit(
      create(CommitRequestSchema, {
        turnId,
        epoch: 2n,
        historyRev: 1n,
        seenSeq: 3n,
        commitId: 'commit',
        digest: Buffer.from(sha256(toBinary(ModelResultSchema, output)), 'hex'),
        delta: { case: 'result', value: output },
      }),
    );
    const history = await db.select().from(messageLinks).where(eq(messageLinks.turnId, turnId));
    expect(history).toHaveLength(3);
    expect(
      await db.select().from(messagePlugins).where(eq(messagePlugins.toolCallId, 'call')),
    ).toMatchObject([{ identifier: 'reader', apiName: 'read' }]);
    expect(
      (await db.select().from(agentOperations).where(eq(agentOperations.id, turnId)))[0],
    ).toMatchObject({
      totalTokens: 10,
      llmCalls: 2,
      toolCalls: 1,
    });
  });
});

describe('model parameters', () => {
  it.each([
    { max: 64_000, model: 'claude-opus-5-6', provider: 'anthropic' },
    { max: undefined, model: 'unlisted', provider: 'openai' },
  ])('sends what the legacy runtime sends for $model', async ({ max, model, provider }) => {
    const params = {
      frequency_penalty: 1,
      max_tokens: 100,
      presence_penalty: 1,
      temperature: 3,
      top_p: 0.5,
    };
    const custom = createAdmissionFixture(
      db,
      deployment,
      userId,
      agentId,
      topicId,
      userMessageId,
      assistantMessageId,
      { model, params, provider },
    );
    const { request } = await createTurnFixture({ db, deployment, send: custom, store, userId })();
    const payload = await payloadFor(await store.dispatch(request), request);
    for (const name of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'])
      expect(payload).not.toHaveProperty(name);
    expect(payload.max_tokens).toBe(max);
    // The budget sets aside what the request may really produce.
    if (max) expect(request.plan?.route?.reservedOutput).toBe(BigInt(max));
  });
});

describe('scoped attachment inputs', () => {
  it('blocks an unknown attachment before creating any messages', async () => {
    await expect(send({ fileIds: ['file_missing'] })).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.userId, userId)),
    ).toEqual([]);
  });

  it('sends the parsed text and a stable link, never the storage key, for the whole turn', async () => {
    vi.mocked(FileService).mockImplementation(function () {
      return { getFileAccessUrl: async () => 'https://files.test/f/file_loop_text' } as never;
    } as never);
    const fileId = 'file_loop_text';
    const url = 'private-file-key';
    await db
      .insert(files)
      .values({ id: fileId, fileType: 'text/plain', name: 'notes.txt', size: 12, url, userId });
    await db.insert(documents).values({
      id: 'doc_loop_excerpt',
      content: 'allowed text',
      fileId,
      fileType: 'custom/document',
      sourceType: 'file',
      source: url,
      totalCharCount: 12,
      totalLineCount: 1,
      userId,
    });
    const { request } = await fixture(false, { fileIds: [fileId] });
    const owner = await store.dispatch(request);
    const read = async () => JSON.stringify((await payloadFor(owner, request)).messages);
    expect(await read()).toContain('allowed text');
    expect(await read()).toContain('https://files.test/f/' + fileId);
    expect(await read()).not.toContain(url);
    // The turn keeps the history it was admitted with, like any other edit.
    await db.update(files).set({ isDeleted: true }).where(eq(files.id, fileId));
    expect(await read()).toContain('allowed text');
    vi.mocked(FileService).mockReset();
  });
});

describe('private lifecycle and delayed starts', () => {
  it('links the host before dispatch and encrypts the callback outside the worker plan', async () => {
    vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
    const marker = 'test-private-delivery';
    const callback = vi.spyOn(hookDispatcher, 'dispatch').mockResolvedValue(undefined);
    try {
      const onOperationCreated = vi.fn(async (id: string) => {
        await expect(store.acquire(acquireRequest(id))).rejects.toMatchObject({
          code: Code.FailedPrecondition,
        });
      });
      const { turnId, acquired, dispatch, commit } = await fixture(false, {
        hooks: [
          {
            type: 'onComplete',
            id: 'task',
            webhook: {
              url: '/api/workflows/task/on-topic-complete',
              body: { key: marker },
              delivery: 'qstash',
              fallback: 'none',
            },
          },
        ],
        onOperationCreated,
      });
      expect(onOperationCreated).toHaveBeenCalledTimes(1);
      expect(acquired.plan?.route?.windowEstimated).toBe(true);
      const { hostContext, plan } = await readLaunch(db, turnId);
      expect(hostContext).toBeTruthy();
      expect(hostContext).not.toContain(marker);
      expect(
        JSON.stringify(plan, (_key, value) => (typeof value === 'bigint' ? String(value) : value)),
      ).not.toContain(marker);
      expect(await openHostHooks(turnId, hostContext!)).toMatchObject([
        { id: 'task', webhook: { body: { key: marker } } },
      ]);
      await expect(openHostHooks('other', hostContext!)).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
      await dispatch();
      await commit(1n);
      await commit(1n);
      const effects = deliveries(turnId);
      expect(effects.filter((effect) => effect.kind === 'hook')).toHaveLength(1);
      await deliverCompletion(db, deployment, turnId);
      expect(callback).toHaveBeenCalledWith(
        turnId,
        'onComplete',
        expect.objectContaining({ status: 'done', lastAssistantContent: 'answer', totalTokens: 5 }),
        expect.arrayContaining([expect.objectContaining({ id: 'task' })]),
      );
    } finally {
      callback.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it('does not wake a turn after a rejected startup callback', async () => {
    await expect(
      send({
        onOperationCreated: async () => {
          throw new Error('host denied');
        },
      }),
    ).rejects.toThrow('host denied');
    const [stored] = await db
      .select({ id: agentOperations.id, status: agentOperations.status })
      .from(agentOperations)
      .where(eq(agentOperations.userId, userId));
    expect(stored.status).toBe('error');
    const effects = deliveries(stored.id);
    expect(runtimeFixture.starts.has(stored.id)).toBe(false);
    expect(effects.map((event) => event.kind)).not.toContain('start');
  });
  it('admits a delayed send from the persisted user row with exactly one placeholder', async () => {
    await db
      .insert(topics)
      .values({ id: topicId, userId, agentId, metadata: { harness: 'go-v1' } });
    await db
      .insert(messages)
      .values({ id: userMessageId, topicId, userId, agentId, role: 'user', content: 'delayed' });
    const options = {
      appContext: { topicId },
      interactiveStart: false,
      commandId: undefined,
      clientIds: undefined,
      clientCapabilities: undefined,
      trigger: RequestTrigger.Scheduled,
      loopSource: { kind: 'scheduled' as const, sourceId: userMessageId },
      parentMessageId: userMessageId,
      suppressUserMessage: true,
      prompt: 'delayed',
    };
    const { operationId } = await send(options);
    expect((await send(options)).operationId).toBe(operationId);
    const pair = await db
      .select({ role: messages.role, parentId: messages.parentId })
      .from(messages)
      .where(eq(messages.topicId, topicId))
      .orderBy(messages.createdAt);
    expect(pair).toEqual([
      { role: 'user', parentId: null },
      { role: 'assistant', parentId: userMessageId },
    ]);
    const { messages: prompt } = await store.acquire(acquireRequest(operationId));
    expect(prompt.filter((item) => !item.id.startsWith('context:'))).toMatchObject([
      { role: 'user', content: 'delayed' },
    ]);
  });

  it('charges an independent history retry and never drops a task callback onto a legacy queue', async () => {
    const root = await fixture();
    await root.dispatch();
    await root.commit(1n);
    const retry = await fixture(false, {
      appContext: { topicId },
      clientIds: undefined,
      commandId: 'history-retry',
      resume: true,
      parentMessageId: userMessageId,
    });
    await retry.dispatch();
    await retry.commit(1n);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(2);
    expect(acquireAgentRunSlot).toHaveBeenCalledTimes(2);
    const callback = {
      appContext: { topicId },
      clientIds: undefined,
      commandId: undefined,
      trigger: RequestTrigger.TaskCallback,
      interactiveStart: false,
      parentMessageId: userMessageId,
      suppressUserMessage: true,
      loopSource: { kind: 'callback' as const, sourceId: 'task-result-1' },
    };
    const first = await send(callback);
    expect((await send(callback)).operationId).toBe(first.operationId);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(3);
  });
});

describe('host accounting fences', () => {
  it('recovers a failed provisional release, fenced by deployment', async () => {
    vi.mocked(rebindAgentRunFee).mockRejectedValueOnce(new Error('lost Bind response'));
    vi.mocked(releaseAgentRunFee).mockRejectedValueOnce(new Error('transient outage'));
    await expect(send()).rejects.toThrow('lost Bind response');
    expect(reservations(userId)).toMatchObject([{ phase: 'preparing' }]);
    await expect(send()).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
    expireReservation(userId);
    await expect(drainAdmissions(db, 'other')).rejects.toThrow('Wrong execution deployment');
    expect(releaseAgentRunFee).toHaveBeenCalledTimes(1);
    await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
    expect(reservations(userId)).toEqual([]);
    expect(releaseAgentRunFee).toHaveBeenCalledTimes(2);
    const { operationId } = await send();
    expect((await records(db, operationId).get('handoff', 'reservation'))?.data).toMatchObject({
      phase: 'bound',
    });
  });

  it('never releases the holder of an operation that committed before an acknowledgement was lost', async () => {
    const sent = await send();
    expireReservation(userId);
    await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
    expect(releaseAgentRunFee).not.toHaveBeenCalled();
    expect(releaseAgentRunSlot).not.toHaveBeenCalled();
    expect(await send()).toEqual(sent);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
  });

  it('renews the concurrency holder before its TTL even when the worker lease has not changed', async () => {
    const { turnId, acquired } = await fixture();
    await withLockedTurn(db, deployment, turnId, (turn) =>
      writeState(turn, { ...turn.state, slotRenewedAtMs: Date.now() - 90_000 }),
    );
    const sync = create(SyncRequestSchema, {
      turnId,
      epoch: 1n,
      historyRev: acquired.historyRev,
      workerId: 'worker',
      lastApplied: 1n,
      versions: acquired.plan?.versions,
    });
    await store.sync(sync);
    await store.sync(sync);
    expect(renewAgentRunSlot).toHaveBeenCalledExactlyOnceWith(userId, turnId);
  });

  it('does not charge user wait time toward the interrupted-run threshold', async () => {
    const { turnId, dispatch, acquired } = await fixture();
    await dispatch();
    await db
      .update(agentOperations)
      .set({ startedAt: new Date(Date.now() - 65_000) })
      .where(eq(agentOperations.id, turnId));
    await withLockedTurn(db, deployment, turnId, (turn) =>
      writeState(turn, { ...turn.state, waitDurationMs: 60_000 }),
    );
    const result = create(ModelResultSchema, { attemptId: 'model-1', finishReason: 'stopped' });
    await store.commit(
      create(CommitRequestSchema, {
        turnId,
        epoch: 1n,
        historyRev: acquired.historyRev,
        seenSeq: 1n,
        commitId: 'commit',
        digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
        delta: { case: 'result', value: result },
      }),
    );
    expect(settleAgentRunFee).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: turnId, reason: 'interrupted' }),
    );
    expect(vi.mocked(settleAgentRunFee).mock.calls[0][0].durationMs).toBeLessThan(30_000);
  });
});
