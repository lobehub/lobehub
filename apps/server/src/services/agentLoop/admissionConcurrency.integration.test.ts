import './runtime.testHelper';

import { Code, ConnectError } from '@connectrpc/connect';
import { RequestTrigger, ThreadType } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentModel } from '@/database/models/agent';
import {
  agentOperations,
  agents,
  aiModels,
  messages,
  threads,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { branchHead, writeBranch } from '@/database/utils/loopBranch';

import { AiAgentService } from '../aiAgent';
import * as legacySetup from '../aiAgent/pipeline/turnSetup';
import { drainAdmissions, hasPriorAdmission } from './admission';
import { negotiate } from './capabilities';
import { startTurn } from './delivery';
import { clearDeliveries, expireReservation, reservations } from './delivery.testHelper';
import { connection } from './execution';
import * as materials from './materials';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';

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
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));

vi.mock('@/server/modules/AgentLoop/configuration', async (original) => ({
  ...(await original<object>()),
  readLoopDeployment: () => deployment,
}));
const db = await getTestDB();
const userId = 'loop-concurrent-user';
const agentId = 'loop-concurrent-agent';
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

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    id: agentId,
    userId,
    model: 'gpt-5-pro',
    provider: 'openai',
    title: 'test',
    chatConfig: { newTopicHarness: 'go-v1', toolMode: 'chat' },
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  userMessageId,
  assistantMessageId,
);

describe('concurrent admission', () => {
  it.skipIf(process.env.TEST_SERVER_DB !== '1')(
    'does not lock a reused topic during plan discovery',
    async () => {
      await db
        .insert(topics)
        .values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, userId });
      const build = materials.buildMaterials;
      const spy = vi.spyOn(materials, 'buildMaterials').mockImplementationOnce(async (...args) => {
        // The second connection fails immediately if admission holds the topic.
        const locked = await db.execute(
          sql`select id from topics where id=${topicId} for update nowait`,
        );
        expect(locked.rows).toHaveLength(1);
        return build(...args);
      });
      await send({ appContext: { topicId } });
      expect(spy).toHaveBeenCalledTimes(1);
    },
  );

  it.skipIf(process.env.TEST_SERVER_DB !== '1').each(['agent', 'model'] as const)(
    'discards the first send if the %s changes before commit',
    async (kind) => {
      const build = materials.buildMaterials;
      vi.spyOn(materials, 'buildMaterials').mockImplementationOnce(async (...args) => {
        const result = await build(...args);
        if (kind === 'agent')
          await db
            .update(agents)
            .set({ systemRole: 'new instructions' })
            .where(eq(agents.id, agentId));
        else
          await db.insert(aiModels).values({
            id: 'model',
            providerId: 'provider',
            config: { deploymentName: 'other' },
            userId,
          });
        return result;
      });
      await expect(send()).rejects.toMatchObject({ code: 'CONFLICT' });
      for (const table of [topics, messages, agentOperations]) {
        expect(
          await db.select({ id: table.id }).from(table).where(eq(table.userId, userId)),
        ).toEqual([]);
      }
      // The rolled-back command can be retried with the same optimistic IDs.
      await expect(send()).resolves.toMatchObject({ topicId });
    },
  );

  it('reserves one workspace command across members, even after delivery cleanup', async () => {
    const other = 'loop-peer',
      workspaceId = 'ws-loop-admission';
    const config = {
      ...deployment,
      LOOP_DEPLOYMENT_ID: 'workspace-command',
      LOOP_ENABLED_USERS: [userId, other],
    };
    await db.insert(users).values({ id: other });
    try {
      await db
        .insert(workspaces)
        .values({ id: workspaceId, primaryOwnerId: userId, slug: workspaceId, name: 'Test' });
      await db.insert(workspaceMembers).values([
        { workspaceId, userId, role: 'owner' },
        { workspaceId, userId: other, role: 'member' },
      ]);
      await db
        .update(agents)
        .set({ workspaceId, visibility: 'public' })
        .where(eq(agents.id, agentId));
      const senders = [userId, other].map((actor, i) =>
        createAdmissionFixture(
          db,
          config,
          actor,
          agentId,
          topicId + i,
          userMessageId + i,
          assistantMessageId + i,
          { userId, workspaceId, visibility: 'public' },
        ),
      );
      const race = await Promise.allSettled(senders.map((start) => start()));
      const winner = race.findIndex((item) => item.status === 'fulfilled');
      expect(race.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
      expect(negotiate).toHaveBeenCalledTimes(1);
      const tickets = () => [...reservations(userId), ...reservations(other)];
      expect(tickets()).toHaveLength(1);
      await clearDeliveries(db, userId);
      await clearDeliveries(db, other);
      await expect(senders[1 - winner]()).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(tickets()).toHaveLength(0);
      expect(negotiate).toHaveBeenCalledTimes(1);
      const duplicate = await senders[winner]();
      expect(race[winner]).toMatchObject({ value: { operationId: duplicate.operationId } });
    } finally {
      await clearDeliveries(db, userId);
      await clearDeliveries(db, other);
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await db.delete(users).where(eq(users.id, other));
    }
  });
});

describe('engine selection through the public service', () => {
  const request = {
    agentId,
    clientCapabilities: ['go-v1'],
    commandId: 'retry-first',
    prompt: 'private test',
    interactiveStart: true,
    disableTools: true,
    trigger: RequestTrigger.Chat,
  };
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('No remote calls in admission tests');
      }),
    );
  });
  it('replays the original receipt after disabling the Agent default, without optimistic IDs', async () => {
    const run = () => new AiAgentService(db, userId).execAgent(request);
    const original = await run();
    expect(original.engine).toBe('go-v1');
    await new AgentModel(db, userId).updateConfig(agentId, {
      chatConfig: { newTopicHarness: 'legacy' },
    });
    const setup = vi
      .spyOn(legacySetup, 'setupTurn')
      .mockRejectedValue(new Error('must not start a new turn'));
    const retry = await run();
    expect(retry).toMatchObject({
      operationId: original.operationId,
      topicId: original.topicId,
      userMessageId: original.userMessageId,
    });
    expect(setup).not.toHaveBeenCalled();
    await expect(
      new AiAgentService(db, userId).execAgent({ ...request, prompt: 'changed' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(negotiate).toHaveBeenCalledTimes(1);
  });
  it.each(['offline', 'silent'])(
    'sends to the legacy engine while the Go service is %s',
    async (state) => {
      await new AgentModel(db, userId).updateConfig(agentId, {
        chatConfig: { newTopicHarness: 'legacy' },
      });
      const { dispatch } = connection(db, deployment.LOOP_DEPLOYMENT_ID);
      const due = vi.spyOn(dispatch, 'due').mockImplementation(async (_request, options) => {
        if (state === 'silent') {
          expect(options?.timeoutMs).toBeLessThanOrEqual(1000);
          throw new ConnectError('timed out', Code.DeadlineExceeded);
        }
        throw new ConnectError('connection refused', Code.Unavailable);
      });
      const legacy = new Error('legacy engine reached');
      vi.spyOn(legacySetup, 'setupTurn').mockRejectedValue(legacy);
      await expect(new AiAgentService(db, userId).execAgent(request)).rejects.toBe(legacy);
      expect(due).toHaveBeenCalledTimes(1);
    },
  );
  it('never asks the Go service about a topic that already runs on the legacy engine', async () => {
    await db.insert(topics).values({ id: topicId, userId, agentId });
    const { dispatch } = connection(db, deployment.LOOP_DEPLOYMENT_ID);
    const due = vi.spyOn(dispatch, 'due').mockRejectedValue(new Error('must not be called'));
    const legacy = new Error('legacy engine reached');
    vi.spyOn(legacySetup, 'setupTurn').mockRejectedValue(legacy);
    await expect(
      new AiAgentService(db, userId).execAgent({ ...request, appContext: { topicId } }),
    ).rejects.toBe(legacy);
    expect(due).not.toHaveBeenCalled();
  });
  it('does not supersede its own Go turn on a late replacement retry', async () => {
    await db
      .insert(topics)
      .values({ id: topicId, userId, agentId, metadata: { harness: 'go-v1' } });
    const service = new AiAgentService(db, userId);
    const interrupt = vi
      .spyOn(service, 'interruptTask')
      .mockRejectedValue(new Error('legacy stop invoked'));
    const existing = { ...request, appContext: { topicId } };
    const original = await service.execAgent(existing);
    await expect(
      service.execAgent({ ...existing, replacesOperationId: original.operationId }),
    ).resolves.toMatchObject({ operationId: original.operationId });
    expect(interrupt).not.toHaveBeenCalled();
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.topicId, topicId)),
    ).toHaveLength(2);
  });
  it('rolls back a new topic when the Agent default changes during discovery', async () => {
    const build = materials.buildMaterials;
    vi.spyOn(materials, 'buildMaterials').mockImplementationOnce(async (...args) => {
      const result = await build(...args);
      expect(
        await hasPriorAdmission({ db, userId }, request.commandId, deployment.LOOP_DEPLOYMENT_ID),
      ).toBe(true);
      await expect(hasPriorAdmission({ db, userId }, request.commandId, 'other')).rejects.toThrow(
        'Wrong execution deployment',
      );
      await new AgentModel(db, userId).updateConfig(agentId, {
        chatConfig: { newTopicHarness: 'legacy' },
      });
      return result;
    });
    await expect(new AiAgentService(db, userId).execAgent(request)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(await db.select().from(topics).where(eq(topics.userId, userId))).toEqual([]);
    expect(await db.select().from(messages).where(eq(messages.userId, userId))).toEqual([]);
  });
  it.each(['topic', 'thread', 'newer'])(
    'retires only the deleted operation branch (%s)',
    async (kind) => {
      await db
        .insert(topics)
        .values({ id: topicId, userId, agentId, metadata: { harness: 'go-v1' } });
      if (kind === 'thread')
        await db
          .insert(messages)
          .values({ id: userMessageId, role: 'user', topicId, userId, content: 'base' });
      const appContext = {
        topicId,
        ...(kind === 'thread' && {
          newThread: { sourceMessageId: userMessageId, type: ThreadType.Continuation },
        }),
      };
      const exec = (commandId: string) =>
        new AiAgentService(db, userId).execAgent({ ...request, commandId, appContext });
      const { operationId, createdThreadId } = await exec('missing-op-' + kind);
      await startTurn(db, deployment, operationId);
      const head = () => branchHead(db, { userId }, topicId, createdThreadId);
      const before = await head();
      expect(before?.activeTurnId).toBe(operationId);
      await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
      if (kind === 'newer') {
        const next = { ...before!, generation: before!.generation + 1, activeTurnId: 'successor' };
        await writeBranch(db, { userId }, topicId, createdThreadId, before!, next);
        await db
          .update(topics)
          .set({
            metadata: sql`jsonb_set(${topics.metadata},'{runningOperation,operationId}','"successor"'::jsonb)`,
          })
          .where(eq(topics.id, topicId));
      }
      expireReservation(userId);
      await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
      expect((await head())?.activeTurnId).toBe(kind === 'newer' ? 'successor' : null);
      const [source] = await db.select().from(topics).where(eq(topics.id, topicId));
      if (kind === 'newer')
        expect(source.metadata?.runningOperation?.operationId).toBe('successor');
      if (kind === 'topic') {
        expect(source.metadata?.runningOperation).toBeNull();
        expect((await exec('next')).operationId).not.toBe(operationId);
      }
    },
  );
  it('returns the original thread for retries and rolls back failed branches', async () => {
    await db
      .insert(topics)
      .values({ id: topicId, userId, agentId, metadata: { harness: 'go-v1' } });
    await db
      .insert(messages)
      .values({ id: userMessageId, role: 'user', topicId, userId, content: 'base' });
    const appContext = {
      topicId,
      newThread: { sourceMessageId: userMessageId, type: ThreadType.Continuation },
    };
    const run = (commandId: string) =>
      new AiAgentService(db, userId).execAgent({ ...request, commandId, appContext });
    const foreign = topicId + '-foreign';
    await db
      .insert(topics)
      .values({ id: foreign, userId, agentId, metadata: { harness: 'go-v1' } });
    await expect(
      new AiAgentService(db, userId).execAgent({
        ...request,
        commandId: 'foreign',
        appContext: { ...appContext, topicId: foreign },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await db.select({ id: threads.id }).from(threads).where(eq(threads.topicId, foreign)),
    ).toEqual([]);
    const original = await run('fork');
    expect(original.createdThreadId).toBeTruthy();
    await expect(run('fork')).resolves.toMatchObject({
      operationId: original.operationId,
      createdThreadId: original.createdThreadId,
    });
    vi.spyOn(materials, 'buildMaterials').mockRejectedValueOnce(
      new Error('forced discovery failure'),
    );
    await expect(run('other-fork')).rejects.toThrow('forced discovery failure');
    const saved = await db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.topicId, topicId));
    expect(saved).toEqual([{ id: original.createdThreadId }]);
  });
});
