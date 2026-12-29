// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallerFactory } from '@/libs/trpc/lambda';
import { type AuthContext, createContextInner } from '@/libs/trpc/lambda/context';
import { openFixture } from '@/server/services/goAgentRuntime/traceArchive/fixture.testHelper';

import { agentTraceRouter } from './agentTrace';

const mockServerDB = vi.hoisted(() => ({}));
const mocks = vi.hoisted(() => ({
  assertCanViewConversationTargets: vi.fn(),
  assertCanViewTopicTargets: vi.fn(),
  createPreSignedUrlForPreview: vi.fn(),
  findOwnOperationById: vi.fn(),
  stillReadable: vi.fn(),
  getView: vi.fn(),
  listByTopic: vi.fn(),
  turnTraceStores: vi.fn(),
}));

vi.mock('@/server/services/goAgentRuntime/traceArchive/storage', async (original) => ({
  ...(await original<object>()),
  turnTraceStores: mocks.turnTraceStores,
}));
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => ({}),
}));
vi.mock('@/server/services/goAgentRuntime/turn/client', () => ({
  turnClient: () => ({ getView: mocks.getView }),
}));

vi.mock('./_helpers/conversationResourceGuard', () => ({
  assertCanViewConversationTargets: mocks.assertCanViewConversationTargets,
  assertCanViewTopicTargets: mocks.assertCanViewTopicTargets,
}));

const forbidden = () =>
  new TRPCError({ code: 'FORBIDDEN', message: 'You do not have permission to view this topic' });

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn().mockResolvedValue(mockServerDB),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return {
      findOwnOperationById: mocks.findOwnOperationById,
      listByTopic: mocks.listByTopic,
      stillReadable: mocks.stillReadable,
    };
  }),
}));

vi.mock('@/server/modules/S3', () => ({
  FileS3: vi.fn().mockImplementation(function () {
    return {
      createPreSignedUrlForPreview: mocks.createPreSignedUrlForPreview,
    };
  }),
}));

const createCaller = createCallerFactory(agentTraceRouter);

const TRACE_KEY = 'agent-traces/agt_a/tpc_b/op_1_agt_a_tpc_b_c.json.zst';

describe('agentTraceRouter', () => {
  let ctx: AuthContext;
  let router: ReturnType<typeof createCaller>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.stillReadable.mockReset().mockResolvedValue(true);
    mocks.assertCanViewTopicTargets.mockReset().mockResolvedValue([]);
    mocks.assertCanViewConversationTargets.mockReset().mockResolvedValue([]);
    ctx = await createContextInner({ userId: 'user-1', workspaceId: 'workspace-1' });
    router = createCaller(ctx);
  });

  describe('getOperationTiming', () => {
    it('keeps absent native timing unknown for legacy operations without reading a snapshot', async () => {
      mocks.findOwnOperationById.mockResolvedValue({
        id: 'op-legacy',
        topicId: 'topic',
        status: 'done',
        startedAt: new Date(1000),
        completedAt: new Date(2000),
      });
      await expect(router.getOperationTiming({ operationId: 'op-legacy' })).resolves.toEqual({
        success: true,
        data: {
          operationId: 'op-legacy',
          engine: 'legacy',
          status: 'done',
          legacyStartedAtMs: 1000,
          completedAtMs: 2000,
          llmCalls: [],
        },
      });
      expect(mocks.assertCanViewTopicTargets).toHaveBeenCalledTimes(1);
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
    });
    it('rejects missing ownership and revoked access before querying request timing', async () => {
      mocks.findOwnOperationById
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'op-a', topicId: 'topic' });
      await expect(router.getOperationTiming({ operationId: 'op-a' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      mocks.assertCanViewTopicTargets.mockRejectedValueOnce(forbidden());
      await expect(router.getOperationTiming({ operationId: 'op-a' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });
  });

  describe('traces of the new engine', () => {
    const open = (state?: string) => {
      const { fixture, latest, operation, stores } = openFixture('conversation', state);
      // Clients take only these for IDs of agents and topics.
      const row = { ...operation, agentId: 'agt_a', topicId: 'tpc_b', userId: operation.userId };
      mocks.findOwnOperationById.mockResolvedValue(row);
      mocks.turnTraceStores.mockReturnValue(stores);
      const listed = {
        agentId: 'agt_a',
        completedAt: row.completedAt,
        id: row.id,
        metadata: row.metadata,
        stepCount: 3,
        traceS3Key: row.traceS3Key,
        updatedAt: new Date(1_766_400_000_000),
      };
      mocks.listByTopic.mockResolvedValue([listed]);
      return { fixture, id: row.id, latest, listed, stores };
    };
    const list = async (caller = router) =>
      (await caller.listOperations({ topicId: 'tpc_b' })).data[0] as Record<string, unknown>;

    beforeEach(() => {
      vi.stubEnv('ENABLE_AGENT_S3_TRACING', '1');
      mocks.getView.mockResolvedValue({ found: true });
    });

    it('lists them from the database alone', async () => {
      const { id, listed, stores } = open();
      expect(await list()).toEqual({
        agentId: 'agt_a',
        hasTrace: true,
        id,
        legacyTraceId: expect.stringMatching(
          /^op_\d{13}_agt_fixture_tpc_fixture_go_\d{32}_v1766500000000_[\da-f]{24}$/,
        ),
        stepCount: 3,
      });
      mocks.listByTopic.mockResolvedValue([{ ...listed, completedAt: null, traceS3Key: null }]);
      expect(await list()).toMatchObject({
        archiveState: 'recording',
        hasTrace: true,
        legacyTraceId: expect.stringContaining('_v1766400000000_'),
        stageSnapshot: true,
      });
      for (const none of [
        { completedAt: null, stepCount: 0, traceS3Key: null },
        { traceS3Key: null },
      ]) {
        mocks.listByTopic.mockResolvedValue([{ ...listed, ...none }]);
        const row = await list();
        expect(row.hasTrace).toBe(false);
        expect(row.legacyTraceId).toBeUndefined();
      }
      expect(stores.recordings.reads).toEqual([]);
      expect(mocks.turnTraceStores).not.toHaveBeenCalled();
    });

    it('gives an old client the finished file for the ID it was shown', async () => {
      const { fixture, id } = open();
      const { legacyTraceId } = (await list()) as { legacyTraceId: string };
      await expect(router.getSnapshotUrl({ operationId: legacyTraceId })).resolves.toEqual({
        data: { key: fixture.path, operationId: id, url: `signed:${fixture.path}?60` },
        success: true,
      });
      expect(mocks.findOwnOperationById).toHaveBeenCalledWith(id);
      expect(mocks.getView).not.toHaveBeenCalled();

      const other = createCaller(
        await createContextInner({ userId: 'user-2', workspaceId: 'workspace-1' }),
      );
      await expect(other.getSnapshotUrl({ operationId: legacyTraceId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(
        router.getSnapshotUrl({ operationId: legacyTraceId.replace('agt_fixture', 'agt_other') }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('has Go prepare a file of a turn that goes on', async () => {
      const { fixture, id, stores } = open('recording');
      const { latest } = openFixture('conversation', 'stage');
      mocks.getView.mockImplementation(async () => {
        stores.recordings.putJson(`${fixture.root}latest.json`, latest);
        return { found: true };
      });
      const { data } = await router.getSnapshotUrl({ operationId: id });
      expect(data.key).toBe(latest.stage!.key);
      expect(mocks.getView).toHaveBeenCalledExactlyOnceWith({
        prepareTraceSnapshot: true,
        turnId: id,
        visibility: 'owner',
      });
    });

    it('does not disclose anything after a concurrent deletion or a revoked grant', async () => {
      const { id } = open();
      for (const read of [
        () => router.getSnapshotUrl({ operationId: id }),
        () => router.getTraceStep({ operationId: id, stepIndex: 0 }),
        () => router.getTraceIndex({ operationId: id }),
        () => router.getOperationTiming({ operationId: id }),
      ]) {
        mocks.stillReadable.mockResolvedValueOnce(false);
        await expect(read()).rejects.toMatchObject({ code: 'NOT_FOUND' });
        mocks.assertCanViewTopicTargets
          .mockResolvedValueOnce([])
          .mockRejectedValueOnce(forbidden());
        await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
    });

    it('returns the requests of a step only when asked', async () => {
      const { fixture, id } = open();
      const plain = await router.getTraceStep({ operationId: id, stepIndex: 0 });
      expect(plain.data.requests).toBeUndefined();
      const { data } = await router.getTraceStep({ operationId: id, requests: true, stepIndex: 0 });
      expect(data.requests).toEqual([{ body: fixture.sent['call-0'], llmCallId: 'call-0' }]);
    });
  });

  describe('getSnapshotUrl', () => {
    it('signs the key recorded on the operation', async () => {
      mocks.findOwnOperationById.mockResolvedValue({ id: 'op-1', traceS3Key: TRACE_KEY });
      mocks.createPreSignedUrlForPreview.mockResolvedValue('https://s3.example.com/obj?sig=abc');

      await expect(router.getSnapshotUrl({ operationId: 'op-1' })).resolves.toEqual({
        data: {
          key: TRACE_KEY,
          operationId: 'op-1',
          url: 'https://s3.example.com/obj?sig=abc',
        },
        success: true,
      });
      expect(mocks.createPreSignedUrlForPreview).toHaveBeenCalledExactlyOnceWith(TRACE_KEY);
      expect(mocks.stillReadable).not.toHaveBeenCalled();
    });

    it('refuses an operation the caller cannot see, without reaching storage', async () => {
      // findOwnOperationById is ownership-scoped AND excludes agent-share
      // visitor operations, so somebody else's operation — or a visitor
      // conversation's — reads as absent: a leaked operation id must not
      // become a readable trace.
      mocks.findOwnOperationById.mockResolvedValue(null);

      await expect(router.getSnapshotUrl({ operationId: 'op-foreign' })).rejects.toThrow(
        expect.objectContaining({ code: 'NOT_FOUND' }) as TRPCError,
      );
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
    });

    it('says the run recorded no trace instead of signing an empty key', async () => {
      mocks.findOwnOperationById.mockResolvedValue({ id: 'op-1', traceS3Key: null });

      await expect(router.getSnapshotUrl({ operationId: 'op-1' })).rejects.toThrow(
        /No trace was recorded/,
      );
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
    });
  });

  describe('topic view access', () => {
    it('refuses the snapshot of an operation run in a topic the caller cannot view', async () => {
      mocks.findOwnOperationById.mockResolvedValue({
        agentId: 'agt_a',
        id: 'op-1',
        topicId: 'tpc_private',
        traceS3Key: TRACE_KEY,
      });
      mocks.assertCanViewTopicTargets.mockRejectedValue(forbidden());

      await expect(router.getSnapshotUrl({ operationId: 'op-1' })).rejects.toThrow(
        'You do not have permission to view this topic',
      );
      expect(mocks.assertCanViewTopicTargets).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', workspaceId: 'workspace-1' }),
        ['tpc_private'],
      );
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
    });

    it('checks the agent of a topic-less operation', async () => {
      mocks.findOwnOperationById.mockResolvedValue({
        agentId: 'agt_a',
        id: 'op-1',
        topicId: null,
        traceS3Key: TRACE_KEY,
      });
      mocks.assertCanViewConversationTargets.mockRejectedValue(forbidden());

      await expect(router.getSnapshotUrl({ operationId: 'op-1' })).rejects.toThrow(
        'You do not have permission to view this topic',
      );
      expect(mocks.assertCanViewConversationTargets).toHaveBeenCalledWith(expect.anything(), [
        { agentId: 'agt_a' },
      ]);
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
    });

    it('refuses to list the operations of a topic the caller cannot view', async () => {
      mocks.assertCanViewTopicTargets.mockRejectedValue(forbidden());

      await expect(router.listOperations({ topicId: 'tpc_private' })).rejects.toThrow(
        'You do not have permission to view this topic',
      );
      expect(mocks.listByTopic).not.toHaveBeenCalled();
    });
  });

  describe('listOperations', () => {
    it('reports trace availability without exposing the storage key', async () => {
      const unlisted = {
        completedAt: new Date(1),
        metadata: { kind: 'x' },
        updatedAt: new Date(1),
      };
      mocks.listByTopic.mockResolvedValue([
        { ...unlisted, id: 'op-1', status: 'done', traceS3Key: TRACE_KEY },
        { ...unlisted, id: 'op-2', status: 'error', traceS3Key: null },
      ]);

      const result = await router.listOperations({ topicId: 'tpc_b' });

      expect(result.data).toEqual([
        { hasTrace: true, id: 'op-1', status: 'done' },
        { hasTrace: false, id: 'op-2', status: 'error' },
      ]);
      expect(mocks.listByTopic).toHaveBeenCalledWith('tpc_b', 20);
    });
  });
});

describe('versioned trace projection authorization', () => {
  it.each(['getTraceStep', 'getTraceIndex'] as const)(
    'requires current topic access for %s',
    async (method) => {
      vi.clearAllMocks();
      const caller = createCaller(
        await createContextInner({ userId: 'user-1', workspaceId: 'workspace-1' }),
      );
      mocks.findOwnOperationById.mockResolvedValue({ id: 'op-go', topicId: 'tpc_private' });
      mocks.assertCanViewTopicTargets.mockRejectedValue(forbidden());
      const input = { operationId: 'op-go', version: 1, stepIndex: 0 };
      await expect(caller[method](input)).rejects.toThrow(
        'You do not have permission to view this topic',
      );
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
    },
  );
});
