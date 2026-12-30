// @vitest-environment node
import { idGenerator } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import type { AgentSenderMetadata } from '@lobechat/types';
import { generateEntityId } from '@lobechat/utils';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { TopicRepository } from '@/database/repositories/topic';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { useCountedTopics } from '@/server/utils/agentRuntimeHostObservation.testHelper';

import { AgentRelayHopLimitError, MAX_AGENT_RELAY_HOPS } from '../../sourceAttribution';
import { submitWorktreeTurn } from '../submitWorktreeTurn';

const { mockResolveExecAgentExtensions } = vi.hoisted(() => ({
  mockResolveExecAgentExtensions: vi.fn(async () => ({})),
}));
vi.mock('@/business/server/execAgentExtensions', () => ({
  resolveExecAgentExtensions: mockResolveExecAgentExtensions,
}));

const mockAgent = vi.hoisted(() => ({ chatConfig: {} as object }));
vi.mock('../precreatedTopic', () => ({
  resolvePrecreatedTopicSnapshot: async () => ({
    agentConfig: {
      agencyConfig: { executionTarget: 'auto' },
      chatConfig: mockAgent.chatConfig,
    },
    snapshot: { model: 'test-model', provider: 'test-provider' },
  }),
}));

const db = await getTestDB();
const userId = 'worktree-turn-test-user';
const agentId = idGenerator('agents');
const deps = { db, resolveAgentConfigOrThrow: vi.fn(), userId };
const topicModel = new TopicModel(db, userId);
const topicRepo = new TopicRepository(db, userId);
const messageModel = new MessageModel(db, userId);
const operationModel = new AgentOperationModel(db, userId);

const request = () => ({
  agentId,
  assistantMessageId: generateEntityId('messages'),
  prompt: 'Run from this branch',
  topicId: generateEntityId('topics'),
  userMessageId: generateEntityId('messages'),
  worktree: {
    baseBranch: 'release',
    deviceId: 'dev_1',
    path: '/repo',
    repoType: 'git' as const,
    sourcePath: '/repo',
  },
});

const counted = useCountedTopics();
beforeAll(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('submitWorktreeTurn', () => {
  it('commits the first message and worktree intent together and accepts a repeat of the same request', async () => {
    const input = request();
    const { topic } = await submitWorktreeTurn(deps, input);
    const run = topic.metadata?.scheduledRun;

    expect(topic.status).toBe('scheduled');
    expect(run).toMatchObject({ kind: 'worktree_start', userMessageId: input.userMessageId });
    expect(await messageModel.findById(input.userMessageId)).toMatchObject({
      content: input.prompt,
      role: 'user',
      topicId: input.topicId,
    });
    expect(
      await operationModel.findById(run!.kind === 'worktree_start' ? run!.operationId : ''),
    ).toMatchObject({
      appContext: null,
      metadata: { firstSendWorktree: { worktree: input.worktree } },
      status: 'idle',
      topicId: input.topicId,
    });

    await expect(submitWorktreeTurn(deps, input)).resolves.toMatchObject({
      topic: { id: input.topicId },
    });
    expect((await topicModel.findById(input.topicId))?.metadata?.scheduledRun).toEqual(run);
  });

  it('reserves a turn of the Go engine for an agent that uses it', async () => {
    deployGo();
    const input = request();
    const useEngine = (chatConfig: object) => {
      mockAgent.chatConfig = chatConfig;
      return db.update(agents).set({ chatConfig }).where(eq(agents.id, agentId));
    };
    await useEngine({ newTopicHarness: 'go-v1' });
    const old = await submitWorktreeTurn(deps, request());
    expect(old.topic.metadata!.harness).toBeUndefined();
    expect(old.topic.metadata!.scheduledRun).toMatchObject({
      operationId: `op_worktree_${old.topic.id}`,
    });
    const capable = { ...input, clientCapabilities: ['go-v1'] };
    // The ID holds the time, so nothing but the topic tells a repeated request.
    const [{ topic }, second, third] = await (async () => {
      const both = await Promise.all([
        submitWorktreeTurn(deps, capable),
        submitWorktreeTurn(deps, capable),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return [...both, await submitWorktreeTurn(deps, capable)];
    })().finally(async () => {
      vi.unstubAllEnvs();
      await useEngine({});
    });
    expect(counted).toEqual(['old_client', 'chosen']);
    for (const repeated of [second, third])
      expect(repeated.topic.metadata!.scheduledRun).toEqual(topic.metadata!.scheduledRun);
    expect(await db.$count(agentOperations, eq(agentOperations.topicId, input.topicId))).toBe(1);
    expect(topic.metadata!.harness).toBe('go-v1');
    const run = topic.metadata!.scheduledRun as { operationId: string };
    // The engine accepts no other form.
    expect(run.operationId).toMatch(/^op_\d{13}_.+_go_[\da-f]{32}$/);
    expect(await topicModel.findById(input.topicId)).toMatchObject({
      metadata: { harness: 'go-v1', scheduledRun: run },
      status: 'scheduled',
    });
    expect(await operationModel.findById(run.operationId)).toMatchObject({
      appContext: { sourceBinding: [1, userId, null, agentId, input.topicId, null] },
      status: 'idle',
      topicId: input.topicId,
    });
  });

  it('names the topic after the prompt and records a chat trigger by default', async () => {
    const input = request();
    const { topic } = await submitWorktreeTurn(deps, input);

    expect(topic).toMatchObject({ title: input.prompt, trigger: 'chat' });
    expect(topic.metadata).not.toHaveProperty('openedBy');
    expect((await messageModel.findById(input.userMessageId))?.metadata).toEqual({
      trigger: 'chat',
    });
  });

  it('records the title, parent topic, trigger and sending agent of a CLI send', async () => {
    const parentTopicId = generateEntityId('topics');
    await db.insert(topics).values({ agentId, id: parentTopicId, userId });
    const agentSender: AgentSenderMetadata = {
      agentId: 'agt_sender',
      hop: 1,
      topicId: parentTopicId,
    };
    const resolveAgentSender = vi.fn(async () => agentSender);
    const input = {
      ...request(),
      openedByTopicId: parentTopicId,
      sourceOperationId: 'op_sender',
      title: 'Release notes',
      trigger: 'cli',
    };

    const { topic } = await submitWorktreeTurn({ ...deps, resolveAgentSender }, input);

    expect(resolveAgentSender).toHaveBeenCalledWith(agentId, 'op_sender');
    expect(topic).toMatchObject({
      metadata: { openedBy: { agentId, topicId: parentTopicId } },
      title: 'Release notes',
      trigger: 'cli',
    });
    expect(await messageModel.findById(input.userMessageId)).toMatchObject({
      metadata: { agentSender, trigger: 'cli' },
    });
    expect(await operationModel.findById(`op_worktree_${input.topicId}`)).toMatchObject({
      metadata: { firstSendWorktree: { trigger: 'cli' } },
      trigger: 'cli',
    });
  });

  it('refuses an agent → agent send past the relay bound before writing anything', async () => {
    const input = { ...request(), sourceOperationId: 'op_sender' };
    const resolveAgentSender = vi.fn(async (): Promise<AgentSenderMetadata> => ({
      agentId: 'agt_sender',
      hop: MAX_AGENT_RELAY_HOPS + 1,
    }));

    await expect(submitWorktreeTurn({ ...deps, resolveAgentSender }, input)).rejects.toBeInstanceOf(
      AgentRelayHopLimitError,
    );
    expect(await topicModel.findById(input.topicId)).toBeUndefined();
  });

  it('keeps the worktree request when the run consumes its reservation', async () => {
    const input = request();
    await submitWorktreeTurn(deps, input);
    const operationId = `op_worktree_${input.topicId}`;
    await operationModel.recordStart({
      agentId,
      metadata: { assistantMessageId: input.assistantMessageId },
      operationId,
      requireReservation: true,
      topicId: input.topicId,
    });
    await expect(operationModel.findById(operationId)).resolves.toMatchObject({
      metadata: {
        assistantMessageId: input.assistantMessageId,
        firstSendWorktree: { worktree: input.worktree },
      },
      status: 'running',
    });
  });

  it('persists the selected worktree device as explicit for later turns of an auto agent', async () => {
    const input = request();
    await submitWorktreeTurn(deps, input);

    expect((await topicModel.findById(input.topicId))?.metadata).toMatchObject({
      boundDeviceId: input.worktree.deviceId,
      deviceBindingPinned: true,
    });
  });

  it('creates the topic with the metadata its deployment parameters add', async () => {
    mockResolveExecAgentExtensions.mockResolvedValueOnce({
      topicMetadata: { heteroRunAccount: { accountId: 'plan-1', deviceId: 'dev_1' } },
    } as any);
    const input = { ...request(), extensions: { runAccount: 'plan-1' } };
    await submitWorktreeTurn(deps, input);

    expect(mockResolveExecAgentExtensions).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentId,
        deviceId: 'dev_1',
        extensions: { runAccount: 'plan-1' },
        userId,
      }),
    );
    expect((await topicModel.findById(input.topicId))?.metadata).toMatchObject({
      boundDeviceId: 'dev_1',
      heteroRunAccount: { accountId: 'plan-1', deviceId: 'dev_1' },
    });
  });

  it('writes nothing when the deployment refuses its parameters', async () => {
    mockResolveExecAgentExtensions.mockResolvedValueOnce({ refusal: 'Unknown account.' } as any);
    const input = { ...request(), extensions: { runAccount: 'nope' } };

    await expect(submitWorktreeTurn(deps, input)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Unknown account.',
    });
    expect(await topicModel.findById(input.topicId)).toBeUndefined();
    expect(await messageModel.findById(input.userMessageId)).toBeUndefined();
  });

  // ROOT CAUSE:
  //
  // The deployment was asked again on a retry of a submit that had already
  // committed (the response was lost). Its answer can change in between (an
  // account used up), so the retry failed instead of returning the topic.
  it('returns the committed topic on a retry without asking the deployment again', async () => {
    mockResolveExecAgentExtensions.mockResolvedValueOnce({
      topicMetadata: { heteroRunAccount: { accountId: 'plan-1', deviceId: 'dev_1' } },
    } as any);
    const input = { ...request(), extensions: { runAccount: 'plan-1' } };
    await submitWorktreeTurn(deps, input);
    mockResolveExecAgentExtensions.mockClear();
    mockResolveExecAgentExtensions.mockResolvedValueOnce({ refusal: 'Account used up.' } as any);

    await expect(submitWorktreeTurn(deps, input)).resolves.toMatchObject({
      topic: { id: input.topicId },
    });
    expect(mockResolveExecAgentExtensions).not.toHaveBeenCalled();
    expect((await topicModel.findById(input.topicId))?.metadata).toMatchObject({
      heteroRunAccount: { accountId: 'plan-1', deviceId: 'dev_1' },
    });
    // The queued refusal was never used: drop it for the tests that follow.
    mockResolveExecAgentExtensions.mockReset();
    mockResolveExecAgentExtensions.mockResolvedValue({});
  });

  // ROOT CAUSE:
  //
  // The existence check that spared a retry the deployment ran outside the
  // advisory lock, so two overlapping duplicate submits could both ask it and
  // the second be refused although the first created the topic. (The test DB
  // is one session, where the lock cannot block, so the order is asserted.)
  it('asks the deployment only inside the locked submit', async () => {
    const asked: boolean[] = [];
    let inTransaction = false;
    const transaction = db.transaction.bind(db);
    const spy = vi.spyOn(db, 'transaction').mockImplementation((async (run: any) =>
      transaction(async (tx: any) => {
        inTransaction = true;
        try {
          return await run(tx);
        } finally {
          inTransaction = false;
        }
      })) as any);
    const input = { ...request(), extensions: { runAccount: 'plan-1' } };
    mockResolveExecAgentExtensions.mockImplementationOnce(async () => {
      asked.push(inTransaction);
      return {};
    });

    try {
      await submitWorktreeTurn(deps, input);
    } finally {
      spy.mockRestore();
    }

    expect(asked).toEqual([true]);
  });

  it('rolls back the topic when the first message cannot be inserted', async () => {
    const input = request();
    const otherTopic = request().topicId;
    await db.insert(topics).values({ agentId, id: otherTopic, userId });
    await messageModel.create(
      { agentId, content: 'already exists', role: 'user', topicId: otherTopic },
      input.userMessageId,
    );

    await expect(submitWorktreeTurn(deps, input)).rejects.toThrow();
    expect(await topicModel.findById(input.topicId)).toBeUndefined();
    expect(await operationModel.findById(`op_worktree_${input.topicId}`)).toBeNull();
  });

  it('cancels an offline wait without deleting the message or allowing a late dispatch', async () => {
    const input = request();
    await submitWorktreeTurn(deps, input);
    const { topicId, userMessageId } = input;
    const operationId = `op_worktree_${topicId}`;
    const now = new Date();
    const claim = {
      claimedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 5000).toISOString(),
      id: 'offline-check',
    };
    await expect(TopicModel.claimScheduledTopic(db, topicId, claim, now)).resolves.toBe(true);
    await expect(topicRepo.cancelWorktreeStart(topicId)).resolves.toBe('busy');

    const retryAt = new Date(now.getTime() + 30_000);
    await TopicModel.finishWorktreeStart(db, topicId, claim.id, {
      retryAt: retryAt.toISOString(),
      success: false,
    });
    await expect(
      new TopicRepository(db, 'foreign-user').cancelWorktreeStart(topicId),
    ).resolves.toBe('unchanged');
    await expect(topicRepo.cancelWorktreeStart(topicId)).resolves.toBe('cancelled');
    await expect(topicRepo.cancelWorktreeStart(topicId)).resolves.toBe('unchanged');
    expect(await TopicModel.getDueScheduledTopics(db, retryAt, topicId)).toHaveLength(0);
    await expect(TopicModel.claimScheduledTopic(db, topicId, claim, retryAt)).resolves.toBe(false);
    await expect(topicModel.findById(topicId)).resolves.toMatchObject({
      metadata: { scheduledRun: null },
      status: 'active',
    });
    await expect(messageModel.findById(userMessageId)).resolves.toMatchObject({
      content: input.prompt,
      role: 'user',
    });
    await expect(operationModel.findById(operationId)).resolves.toMatchObject({
      status: 'interrupted',
    });
  });

  it.each(['archived', 'trashed'] as const)(
    'records a late checkout for cleanup after the topic is %s',
    async (trigger) => {
      const input = request();
      await submitWorktreeTurn(deps, input);
      const now = new Date();
      const claim = {
        claimedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 5000).toISOString(),
        id: 'checkout-worker',
      };
      await expect(TopicModel.claimScheduledTopic(db, input.topicId, claim, now)).resolves.toBe(
        true,
      );
      await db
        .update(topics)
        .set(trigger === 'trashed' ? { isDeleted: true } : { status: 'completed' })
        .where(eq(topics.id, input.topicId));
      const path = '/checkout/late';
      await expect(
        topicModel.recordFirstSendWorktreeCheckout(input.topicId, {
          claimId: claim.id,
          deviceId: input.worktree.deviceId,
          workingDirectoryConfig: {
            git: {
              activeWorktree: path,
              autoCreated: true,
              branch: 'lobehub/late',
              ownerNonce: 'saved-nonce',
            },
            path: input.worktree.sourcePath,
            repoType: 'git',
            sessionPath: path,
          },
        }),
      ).resolves.toEqual({ canDispatch: false, cleanupTrigger: trigger });
      const [owned] = await topicModel.findOwnedWorktreeTopics([input.topicId]);
      expect(owned.status).toBe(trigger === 'trashed' ? 'active' : 'completed');
      expect(owned.metadata).toMatchObject({
        ownedWorktrees: [
          {
            cleanup: { state: 'pending', trigger },
            deviceId: input.worktree.deviceId,
            ownerNonce: 'saved-nonce',
            path,
          },
        ],
        scheduledRun: null,
      });
      expect(owned.metadata?.workingDirectoryConfig).toBeUndefined();
      await expect(
        db.query.messages.findFirst({ where: eq(messages.id, input.userMessageId) }),
      ).resolves.toMatchObject({ content: input.prompt, topicId: input.topicId });
    },
  );

  it('shows a startup failure after the running marker has been rolled back', async () => {
    const input = request();
    await submitWorktreeTurn(deps, input);
    const now = new Date();
    const claim = {
      claimedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 5000).toISOString(),
      id: 'startup-worker',
    };
    await expect(TopicModel.claimScheduledTopic(db, input.topicId, claim, now)).resolves.toBe(true);
    await db.update(topics).set({ status: 'active' }).where(eq(topics.id, input.topicId));

    await TopicModel.finishWorktreeStart(db, input.topicId, claim.id, {
      error: 'Could not prepare the resume session',
      success: false,
    });
    await expect(topicModel.findById(input.topicId)).resolves.toMatchObject({
      metadata: { scheduledRun: { error: 'Could not prepare the resume session' } },
      status: 'failed',
    });
  });

  it('leases a pending turn to one background worker and keeps it due after the device reconnects', async () => {
    const { topic } = await submitWorktreeTurn(deps, request());
    const now = new Date();
    const claim = {
      claimedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 5000).toISOString(),
      id: 'first-worker',
    };
    await expect(TopicModel.claimScheduledTopic(db, topic.id, claim, now)).resolves.toBe(true);
    await expect(
      TopicModel.claimScheduledTopic(db, topic.id, { ...claim, id: 'other-worker' }, now),
    ).resolves.toBe(false);
    await TopicModel.finishWorktreeStart(db, topic.id, 'other-worker', { success: true });
    expect((await topicModel.findById(topic.id))?.status).toBe('scheduled');

    const retryAt = new Date(now.getTime() + 30_000);
    await TopicModel.finishWorktreeStart(db, topic.id, claim.id, {
      retryAt: retryAt.toISOString(),
      success: false,
    });
    expect(await TopicModel.getDueScheduledTopics(db, now, topic.id)).toHaveLength(0);
    expect(await TopicModel.getDueScheduledTopics(db, retryAt, topic.id)).toMatchObject([
      { metadata: { scheduledRun: { waitingForDevice: true } }, status: 'scheduled' },
    ]);
  });
});
