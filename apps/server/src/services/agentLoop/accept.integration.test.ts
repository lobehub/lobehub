import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { PolicyLoad } from '@lobechat/agent-templates';
import { RequestTrigger } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { jwtVerify } from 'jose';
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
import { grantReceipts, launchData, startInput } from '@/database/models/agentTurn/authorization';
import { commands } from '@/database/models/agentTurn/commands';
import { messageLinks } from '@/database/models/agentTurn/messageLinks';
import { modelRequests } from '@/database/models/agentTurn/modelRequests';
import { toolResults } from '@/database/models/agentTurn/toolRequests';
import { TopicModel } from '@/database/models/topic';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import {
  agentInterventionResolutions,
  agentInterventions,
  agentLoopOutbox,
  agentOperations,
  agents,
  agentShares,
  aiModels,
  asyncTasks,
  documents,
  files,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import { branchHead } from '@/database/utils/loopBranch';
import { ClaimRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { ParkRequestSchema, SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  CommitRequestSchema,
  ModelResultSchema,
  RecoveryDeltaSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  assertLegacyMessageTargets,
  assertLegacyTopic,
} from '@/server/routers/lambda/_helpers/legacyTurnGuard';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { acceptLoopTurn } from './accept';
import { claim, decide, makeReceipt, record, verifyGrant } from './actions';
import { lockAction } from './actionState';
import { drainAdmissions } from './admission';
import { negotiate } from './capabilities';
import { clearDeliveries, expireReservation, reservations } from './delivery.testHelper';
import { deliverCompletion, openHostHooks } from './hostHooks';
import { submitCommand } from './inbox';
import { payloadFor } from './modelInput';
import { loopOperationStatus } from './operationStatus';
import { resolveRoute } from './plan';
import { PlanChanged } from './sources';
import { sha256 } from './state';
import { startSuccessor } from './successor';
import { withLockedTurn, writeState } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  registerBrowserFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';
import { authorizeProjection, pendingActions, snapshot } from './views';
import { issueVisitorTicket } from './visitor';
import { captureStartDeliveries } from './wakeFixture';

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

describe('admission through the original turn setup', () => {
  it('pins deployment overrides to one route while keeping the logical billing model', async () => {
    await db.insert(aiModels).values({
      id: 'logical',
      providerId: 'azure',
      config: { deploymentName: 'east-deployment' },
      userId,
    });
    const route = await resolveRoute(db, { userId }, 'azure', 'logical', '{"temperature":0}');
    await db
      .update(aiModels)
      .set({ config: { deploymentName: 'west-deployment' } })
      .where(eq(aiModels.userId, userId));
    expect(route.model).toBe('logical');
    expect(JSON.parse(route.optionsJson)).toEqual({
      deploymentName: 'east-deployment',
      temperature: 0,
    });
    const changed = await resolveRoute(db, { userId }, 'azure', 'logical', route.optionsJson);
    expect(changed.routeRef).not.toBe(route.routeRef);
    expect(JSON.parse(changed.optionsJson).deploymentName).toBe('west-deployment');
    const other = await resolveRoute(db, { userId }, 'openai', 'logical', route.optionsJson);
    expect(JSON.parse(other.optionsJson)).toEqual({ temperature: 0 });
  });
  it('joins a concurrent retry while worker capabilities are being checked', async () => {
    vi.mocked(negotiate).mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 75));
      return workerProfile([
        'turn.v1',
        'sync.v1',
        'park.v1',
        'view.v1',
        'switch.v1',
        'context.v1',
        'trace.v1',
      ]);
    });
    const [first, duplicate] = await Promise.all([send(), send()]);
    expect(first).toEqual(duplicate);
    expect(negotiate).toHaveBeenCalledTimes(1);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
  });
  it('uses the admitted agent route on the durable wake and retains separate device ownership', async () => {
    const { operationId } = await send();
    expect(await captureStartDeliveries(db, deployment, operationId)).toEqual([7n]);
    const { plan } = await store.acquire(acquireRequest(operationId));
    expect(plan?.gateway).toMatchObject({
      agentRouteVersion: 7n,
      deviceRouteVersion: 3n,
      agentAuthority: 'edge',
      deviceAuthority: 'go',
    });
  });
  it('returns the same operation IDs on replay and claims only one fee and run slot', async () => {
    const first = await send();
    expect(first).toMatchObject({
      agentId,
      assistantMessageId,
      engine: 'go-v1',
      topicId,
      userMessageId,
    });
    expect(await send()).toEqual(first);
    expect(
      await db
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.id, assistantMessageId)),
    ).toMatchObject([{ metadata: { operationId: first.operationId } }]);
    await expect(send({ prompt: 'different' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(acquireAgentRunSlot).toHaveBeenCalledTimes(1);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
    expect(rebindAgentRunFee).toHaveBeenCalledWith(userId, expect.any(String), first.operationId);
    const pair = await db
      .select()
      .from(messages)
      .where(eq(messages.topicId, topicId))
      .orderBy(messages.createdAt, messages.id);
    expect(pair.map((row) => row.id)).toEqual([userMessageId, assistantMessageId]);
    expect(pair[1].createdAt.getTime()).toBeGreaterThan(pair[0].createdAt.getTime());
    const topicModel = new TopicModel(db, userId);
    await topicModel.update(topicId, { metadata: {} });
    await topicModel.updateMetadata(topicId, { harness: 'legacy', runningOperation: null });
    expect(
      await topicModel.settleRunningOperation(topicId, first.operationId, 'active', {
        rejectInFlightOperation: true,
      }),
    ).toMatchObject({ status: 'in_flight' });
    expect((await topicModel.findById(topicId))?.metadata).toMatchObject({
      harness: 'go-v1',
      runningOperation: { engine: 'go-v1', operationId: first.operationId },
    });
    await expect(
      topicModel.resolveConversationMode(topicId, 'agent', assertLegacyTopic),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(assertLegacyMessageTargets({ db, userId }, [topicId])).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('rolls back all rows and defers the wake and signal until commit', async () => {
    vi.mocked(rebindAgentRunFee).mockRejectedValueOnce(new Error('fee unavailable'));
    await expect(send()).rejects.toThrow('fee unavailable');
    expect(await db.select().from(topics).where(eq(topics.id, topicId))).toHaveLength(0);
    expect(await db.select().from(messages).where(eq(messages.topicId, topicId))).toHaveLength(0);
    expect(
      await db.select().from(agentOperations).where(eq(agentOperations.userId, userId)),
    ).toHaveLength(0);
    expect(afterUnscoped).not.toHaveBeenCalled();
    const [grant] = await db
      .select({ phase: reservations.phase, holder: reservations.holderId })
      .from(reservations)
      .where(eq(reservations.userId, userId));
    expect(grant.phase).toBe('released');
    expect(releaseAgentRunFee).toHaveBeenCalledWith(userId, grant.holder);
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(userId, grant.holder);
    const retry = await send();
    expect(await send()).toEqual(retry);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(2);
    expect(rebindAgentRunFee).toHaveBeenLastCalledWith(
      userId,
      expect.not.stringMatching(grant.holder),
      retry.operationId,
    );
  });

  it('keeps each selection attached to its owner without changing stored user text', async () => {
    const metadata = {
      contextSelections: [
        {
          id: 'quote',
          source: 'message',
          messageId: 'msg_quoted',
          senderName: 'Other <user>',
          content: 'quoted & text',
        },
        { id: 'code', source: 'code', filePath: 'local.ts', content: 'const x=1' },
        { id: 'page', source: 'page', pageId: 'page', content: 'primary paragraph' },
      ],
      pageSelections: [{ id: 'page', pageId: 'page', content: 'primary paragraph' }],
      localSystemToolSnapshots: [
        {
          apiName: 'readFile',
          arguments: {},
          capturedAt: '2026-01-01',
          content: 'local observation',
          identifier: 'lobe-local-system',
          snapshotId: 'snapshot',
          success: true,
          toolCallId: 'tool',
        },
      ],
    } satisfies NonNullable<
      NonNullable<Parameters<typeof acceptLoopTurn>[1]['userMessage']>['metadata']
    >;
    const { acquired } = await fixture(false, { userMessage: { metadata } });
    const [message] = acquired.messages;
    expect(message.role).toBe('user');
    expect(message.content).toContain('quoted &amp; text');
    expect(message.content.indexOf('quoted')).toBeLessThan(message.content.indexOf('user input'));
    expect(message.content).toContain('const x=1');
    expect(message.content.split('primary paragraph')).toHaveLength(2);
    expect(message.content).toContain('local observation');
    expect(message.toolCalls).toEqual([]);
    const [row] = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.id, userMessageId));
    expect(row.content).toBe('user input');
  });

  it('reads older selections even when the normalized array is empty', async () => {
    const { acquired } = await fixture(false, {
      userMessage: {
        metadata: {
          contextSelections: [],
          pageSelections: [
            { id: 'old', pageId: 'legacy', content: 'first paragraph', startLine: 7 },
          ],
        },
      },
    });
    expect(acquired.messages[0].content).toContain('first paragraph');
    expect(acquired.messages[0].content).toContain('lines="7-7"');
  });

  it('refuses missing capabilities, incompatible turns and legacy topics before a fee hold', async () => {
    await expect(send({ clientCapabilities: [] })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await expect(send({ steer: true })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await db.insert(topics).values({ agentId, id: topicId, userId });
    await expect(send({ appContext: { topicId } })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(holdAgentRunFee).not.toHaveBeenCalled();
  });
});

describe('share projection', () => {
  it('keeps the visitor audience separate from billing, checks the live link and revokes on every boundary', async () => {
    await new UserPersonaModel(db, userId).upsertPersona({ persona: 'owner only' });
    const visitorUserId = 'visitor-for-loop';
    await db.insert(users).values({ id: visitorUserId });
    try {
      const [share] = await db
        .insert(agentShares)
        .values({ agentId, visibility: 'link' })
        .returning({ shareId: agentShares.id });
      const ids = { agentId, ...share, visitorUserId };
      const turn = await send({
        interactiveStart: false,
        trigger: RequestTrigger.AgentShare,
        shareGate: { ...ids, canUseDevice: false, shareConfig: {} },
      });
      const { operationId } = turn;
      const [topic] = await db
        .select({ senderId: topics.senderId })
        .from(topics)
        .where(eq(topics.id, topicId));
      expect(topic.senderId).toBe(visitorUserId);
      expect(holdAgentRunFee).toHaveBeenCalledWith(
        expect.objectContaining({ userId, agentShare: ids }),
      );
      const ticket = await issueVisitorTicket(db, { ...ids, operationId, topicId }, deployment);
      const { payload } = await jwtVerify(
        ticket.token,
        new TextEncoder().encode(deployment.LOOP_GATEWAY_JWT_SECRET),
        { audience: 'urn:lobehub:loop:gateway', issuer: 'urn:lobehub:loop' },
      );
      expect(payload).toMatchObject({ sub: visitorUserId, operationId, scope: 'visitor' });
      await expect(
        issueVisitorTicket(db, { ...ids, operationId, topicId, visitorUserId: userId }, deployment),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        withLockedTurn(db, deployment, operationId, (locked) =>
          authorizeProjection(locked, { userId }),
        ),
      ).rejects.toMatchObject({ code: Code.PermissionDenied });
      const old = acquireRequest(operationId);
      old.capabilities = old.capabilities.filter((value) => value !== 'visitor.v1');
      await expect(store.acquire(old)).rejects.toMatchObject({ code: Code.FailedPrecondition });
      const admitted = await store.acquire(acquireRequest(operationId));
      expect(admitted.plan?.materials.map((item) => item.text)).not.toContain('owner only');
      expect(admitted).toMatchObject({ userId, viewerUserId: visitorUserId, viewScope: 'visitor' });
      expect(admitted.originActionId).toBeUndefined();
      await db
        .update(agentShares)
        .set({ visibility: 'private' })
        .where(eq(agentShares.id, share.shareId));
      await expect(
        issueVisitorTicket(db, { ...ids, operationId, topicId }, deployment),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(store.acquire(acquireRequest(operationId))).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
      expect(
        await store.sync(
          create(SyncRequestSchema, {
            turnId: operationId,
            epoch: admitted.epoch,
            historyRev: admitted.historyRev,
            workerId: 'worker',
          }),
        ),
      ).toMatchObject({ revoked: true });
    } finally {
      await db.delete(users).where(eq(users.id, visitorUserId));
    }
  });
});

const fixture = createTurnFixture({ db, userId, store, deployment, send });

describe('coordinated multi-run turn', () => {
  it('loads authorized instructions, keeps source versions, and fences a removed instruction before any dispatch', async () => {
    const docs = new AgentDocumentModel(db, userId);
    const doc = await docs.create(agentId, 'IDENTITY.md', 'private identity', {
      policyLoad: PolicyLoad.ALWAYS,
      templateId: 'claw',
    });
    await docs.create(agentId, 'hidden.md', 'hidden content', { policyLoad: PolicyLoad.DISABLED });
    await new UserPersonaModel(db, userId).upsertPersona({ persona: 'personal context' });
    const { turnId, acquired, request } = await fixture(false, {
      instructions: 'extra instruction',
    });
    const materials = acquired.plan!.materials;
    expect(materials.map((item) => [item.kind, item.text])).toEqual(
      expect.arrayContaining([
        ['system', 'role'],
        ['instruction', 'extra instruction'],
        ['identity', 'private identity'],
        ['memory', 'personal context'],
      ]),
    );
    expect(materials.map((item) => item.text)).not.toContain('hidden content');
    await docs.delete(doc.id);
    await db.update(agents).set({ systemRole: 'updated role' }).where(eq(agents.id, agentId));
    await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
    expect(
      await db
        .select({ id: modelRequests.id })
        .from(modelRequests)
        .where(eq(modelRequests.turnId, turnId)),
    ).toHaveLength(0);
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
    expect(fresh.plan?.materials.map((item) => item.text)).not.toContain('private identity');
    expect(fresh.plan?.materials.map((item) => item.text)).toContain('extra instruction');
    expect(fresh.plan?.materials.find((item) => item.kind === 'system')?.text).toContain(
      'updated role',
    );
    expect((await sync(fresh.plan?.versions)).plan).toBeUndefined();
    const changes = await db
      .select({
        revision: grantReceipts.revision,
        previous: grantReceipts.previousRevision,
        changes: grantReceipts.changes,
      })
      .from(grantReceipts)
      .where(eq(grantReceipts.turnId, turnId));
    expect(changes).toHaveLength(2);
    const initial = changes.find((row) => !row.previous)!;
    const next = changes.find((row) => row.previous === initial.revision);
    expect(next?.changes).toContainEqual(
      expect.objectContaining({ key: 'document:' + doc.documentId, op: 'remove' }),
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
    expect(acquired.messages).toMatchObject([
      { id: userMessageId, content: 'user input', role: 'user' },
    ]);
    expect(acquired.plan?.materials[0].text).toEqual('role');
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
    expect((await command('steer')).result.acceptedSeq).toEqual(2);
    expect((await command('steer')).result.duplicate).toBe(true);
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
    expect(synced.commands).toMatchObject([{ kind: 'steer', text: 'steer', seq: 2n }]);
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
    expect(
      await db.select().from(modelRequests).where(eq(modelRequests.turnId, turnId)),
    ).toHaveLength(1);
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
      withLockedTurn(db, deployment, turnId, (turn) =>
        decide(
          turn,
          actionId,
          { version: 1, commandId: 'late-approval', decision: 'approve' },
          userId,
        ),
      );
    const reconnect = () =>
      withLockedTurn(db, deployment, turnId, (turn) => snapshot(turn, deployment, { userId }));
    const cards = () =>
      db.select().from(agentInterventions).where(eq(agentInterventions.operationId, turnId));
    expect(await cards()).toMatchObject([{ source: 'go-v1', status: 'pending', version: 1 }]);
    expect((await approval()).result).toMatchObject({ acceptedSeq: 2, duplicate: false });
    expect(await cards()).toMatchObject([{ source: 'go-v1', status: 'resolved', version: 2 }]);
    expect(await pending()).toEqual({ items: [] });
    expect(await reconnect()).toMatchObject({ pendingFollowUp: true });
    expect(await startSuccessor(db, deployment, turnId, 2)).toBe(true);
    const next = (await approval()).result;
    expect(
      await db
        .select()
        .from(agentInterventionResolutions)
        .where(eq(agentInterventionResolutions.operationId, turnId)),
    ).toMatchObject([{ action: { type: 'approve' }, actorId: userId, status: 'completed' }]);
    expect(next.turnId).not.toEqual(turnId);
    const request = acquireRequest(next.turnId, 2n);
    expect((await store.acquire(request)).originActionId).toEqual(actionId);
    expect((await store.acquire(request)).originActionId).toEqual(actionId);
    expect(await reconnect()).toMatchObject({
      pendingFollowUp: false,
      successorTurnId: next.turnId,
    });
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
  });

  it('parks, restores with a new epoch, binds the grant and accepts a result once', async () => {
    const { turnId, actionId, argsDigest, acquired, dispatch } = await registerBrowserAction();
    const checkpoint = toBinary(
      RecoveryDeltaSchema,
      create(RecoveryDeltaSchema, {
        historyRev: 1n,
        runs: [{ runNo: 1, attemptId: 'model-1', response: { content: 'waiting for approval' } }],
        viewSeq: 4n,
      }),
    );
    const park = create(ParkRequestSchema, {
      turnId,
      epoch: 1n,
      historyRev: 1n,
      seenSeq: 1n,
      parkId: 'park',
      waitFor: [actionId],
      deadlineMs: BigInt(Date.now() + 120000),
      recovery: {
        checkpoint,
        digest: Buffer.from(sha256(checkpoint), 'hex'),
        lastApplied: 1n,
        nextRun: 2,
      },
    });
    await store.park(park);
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
    expect((await decision()).result).toMatchObject({ acceptedSeq: 2, duplicate: false });
    expect((await decision()).result).toMatchObject({ acceptedSeq: 2, duplicate: true });
    expect((await store.park(park)).parked).toBe(true);
    await expect(store.acquire(acquireRequest(turnId))).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    const resumed = await store.acquire(acquireRequest(turnId, 2n));
    expect(resumed.epoch).toBe(2n);
    expect(resumed.recovery?.checkpoint).toEqual(checkpoint);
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
    expect(
      await db.select().from(toolResults).where(eq(toolResults.actionId, actionId)),
    ).toHaveLength(1);
    const model = create(StreamModelRequestSchema, {
      turnId,
      epoch: 2n,
      attemptId: 'model-2',
      model: acquired.model,
      provider: acquired.provider,
      plan: resumed.plan,
      runNo: 2,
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
          runNo: 1,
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
          runNo: 2,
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

  it('freezes a verified relay while it is live, without putting the source id in worker commands', async () => {
    const sourceAgentId = 'agt_from';
    const sourceTopicId = 'tpc_from';
    const sourceOperationId = 'op_live_sender';
    await db.insert(agents).values({ id: sourceAgentId, userId, title: 'Sender' });
    await db.insert(topics).values({ id: sourceTopicId, userId, agentId: sourceAgentId });
    await db.insert(agentOperations).values({
      id: sourceOperationId,
      userId,
      agentId: sourceAgentId,
      topicId: sourceTopicId,
      status: 'idle',
    });
    const { turnId, dispatch, commit } = await fixture(false, {
      trigger: RequestTrigger.Cli,
      sourceOperationId,
    });
    const [first] = await db
      .select({ metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.id, userMessageId));
    expect(first.metadata?.agentSender).toMatchObject({ agentId: sourceAgentId, hop: 1 });
    const follow = () =>
      withLockedTurn(db, deployment, turnId, (turn) =>
        submitCommand(
          turn,
          { commandId: 'queued', kind: 'followUp', text: 'new input', sourceOperationId },
          userId,
        ),
      );
    await dispatch();
    await follow();
    await db
      .update(agentOperations)
      .set({ status: 'done' })
      .where(eq(agentOperations.id, sourceOperationId));
    expect((await follow()).result.duplicate).toBe(true);
    const [entry] = await db
      .select({ sender: commands.agentSender, command: commands.command })
      .from(commands)
      .where(eq(commands.commandId, 'queued'));
    expect(entry.sender).toEqual(first.metadata?.agentSender);
    expect(Buffer.from(entry.command, 'base64').toString()).not.toContain(sourceOperationId);
    await commit(2n);
    await startSuccessor(db, deployment, turnId, 2);
    const [queued] = await db
      .select({ metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.content, 'new input'));
    expect(queued.metadata?.agentSender).toEqual(entry.sender);
  });

  it('hands a queued burst to one durable successor at a time even after a lost ACK', async () => {
    const { turnId, dispatch, commit, command } = await fixture();
    await dispatch();
    for (let i = 0; i < 20; i++) await command('queued-' + i, 'followUp');
    await commit(21n);
    const events = () =>
      db
        .select({ seq: agentLoopOutbox.acceptedSeq })
        .from(agentLoopOutbox)
        .where(and(eq(agentLoopOutbox.turnId, turnId), eq(agentLoopOutbox.kind, 'followUp')))
        .orderBy(agentLoopOutbox.acceptedSeq);
    expect(await events()).toEqual([{ seq: 2 }]);
    expect(await startSuccessor(db, deployment, turnId, 2)).toBe(true);
    expect(await startSuccessor(db, deployment, turnId, 2)).toBe(true);
    expect(await events()).toEqual([{ seq: 2 }, { seq: 3 }]);
    expect(await startSuccessor(db, deployment, turnId, 3)).toBe(false);
    expect(await events()).toEqual([{ seq: 2 }, { seq: 3 }]);
  });

  it('deduplicates follow-ups and admits one independent successor after the seal', async () => {
    const { turnId, dispatch, commit, command } = await fixture();
    await dispatch();
    await command('next', 'followUp');
    await commit(2n);
    const reconnect = () =>
      withLockedTurn(db, deployment, turnId, (turn) => snapshot(turn, deployment, { userId }));
    expect(await reconnect()).toMatchObject({ pendingFollowUp: true });
    expect(await startSuccessor(db, deployment, turnId, 2)).toBe(true);
    expect(await startSuccessor(db, deployment, turnId, 2)).toBe(true);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(2);
    expect(acquireAgentRunSlot).toHaveBeenLastCalledWith(
      expect.objectContaining({ enforce: false, userId }),
    );
    const next = (await command('next', 'followUp')).result;
    expect(next.turnId).not.toEqual(turnId);
    expect(await reconnect()).toMatchObject({
      pendingFollowUp: false,
      successorTurnId: next.turnId,
    });
    const acquired = await store.acquire(acquireRequest(next.turnId, 2n));
    expect(acquired.originActionId).toBeUndefined();
    expect(acquired.messages.map((item) => item.content)).toEqual(['user input', 'answer', 'next']);
    expect(acquired.plan?.causeId).toBe('next');
    expect(
      await db
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.id, acquired.assistantMessageId)),
    ).toMatchObject([{ metadata: { operationId: next.turnId } }]);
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

  it('selects the authorized parse, omits storage URLs and checks it again after worker projection', async () => {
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
    const { acquired, request } = await fixture(false, { fileIds: [fileId] });
    const part = acquired.messages[0]?.parts[0];
    expect(part).toMatchObject({
      id: fileId,
      kind: 'excerpt',
      required: true,
      text: expect.stringContaining('allowed text'),
    });
    expect(part.text).not.toContain(url);
    const owner = await store.dispatch(request);
    part.attachmentRef = '';
    part.kind = 'text';
    const rendered = await payloadFor(db, owner, request);
    expect(JSON.stringify(rendered.messages)).toContain('allowed text');
    await db.update(files).set({ isDeleted: true }).where(eq(files.id, fileId));
    await expect(payloadFor(db, owner, request)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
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
      const [saved] = await db
        .select({ encrypted: launchData.hostContext, plan: launchData.plan })
        .from(asyncTasks)
        .where(startInput(turnId));
      expect(saved.encrypted).toBeTruthy();
      expect(saved.encrypted).not.toContain(marker);
      expect(Buffer.from(saved.plan, 'base64').toString('utf8')).not.toContain(marker);
      expect(await openHostHooks(turnId, saved.encrypted!)).toMatchObject([
        { id: 'task', webhook: { body: { key: marker } } },
      ]);
      await expect(openHostHooks('other', saved.encrypted!)).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
      await dispatch();
      await commit(1n);
      await commit(1n);
      const effects = await db
        .select({ kind: agentLoopOutbox.kind })
        .from(agentLoopOutbox)
        .where(eq(agentLoopOutbox.turnId, turnId));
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
    const effects = await db
      .select({ kind: agentLoopOutbox.kind })
      .from(agentLoopOutbox)
      .where(eq(agentLoopOutbox.turnId, stored.id));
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
    expect((await store.acquire(acquireRequest(operationId))).messages).toMatchObject([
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
    const receipts = () =>
      db
        .select({ phase: reservations.phase, lastError: reservations.lastError })
        .from(reservations)
        .where(eq(reservations.userId, userId));
    expect(await receipts()).toEqual([{ phase: 'needs_review', lastError: 'RELEASE_FAILED' }]);
    await expect(send()).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
    await expireReservation(db, userId);
    await drainAdmissions(db, 'other');
    expect(releaseAgentRunFee).toHaveBeenCalledTimes(1);
    await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
    expect(await receipts()).toEqual([{ phase: 'released', lastError: null }]);
    expect(releaseAgentRunFee).toHaveBeenCalledTimes(2);
    await send();
    expect(await receipts()).toEqual([{ phase: 'bound', lastError: null }]);
  });

  it('never releases the holder of an operation that committed before an acknowledgement was lost', async () => {
    const sent = await send();
    await expireReservation(db, userId, true);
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
