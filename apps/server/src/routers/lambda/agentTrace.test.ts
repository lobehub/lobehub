// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallerFactory } from '@/libs/trpc/lambda';
import { type AuthContext, createContextInner } from '@/libs/trpc/lambda/context';

import { agentTraceRouter } from './agentTrace';

const mockServerDB = vi.hoisted(() => ({}));
const mocks = vi.hoisted(() => ({
  assertCanViewConversationTargets: vi.fn(),
  assertCanViewTopicTargets: vi.fn(),
  createPreSignedUrlForPreview: vi.fn(),
  findOwnOperationById: vi.fn(),
  stillReadable: vi.fn(),
  archiveSummaries: vi.fn(),
  exportTrace: vi.fn(),
  publication: vi.fn(),
  listByTopic: vi.fn(),
}));

vi.mock('@/server/services/agentLoop/traceArchive/export', () => ({
  exportTrace: mocks.exportTrace,
}));
vi.mock('@/server/services/agentLoop/traceArchive/read', () => ({
  publication: mocks.publication,
}));
vi.mock('@/server/services/agentLoop/traceArchive/registry', () => ({
  archiveSummaries: mocks.archiveSummaries,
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
    mocks.archiveSummaries.mockResolvedValue(new Map());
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
          attempts: [],
        },
      });
      expect(mocks.assertCanViewTopicTargets).toHaveBeenCalledTimes(2);
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
    });
    it('rejects missing ownership and revoked access before querying attempt timing', async () => {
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

  describe('old CLI downloads', () => {
    const id = 'op_go_' + 'e'.repeat(32);
    const operation = { id, agentId: 'agt_a', topicId: 'tpc_b', metadata: { loop: {} } };
    const trace = { version: 3, state: 'ready', covered: 1, exported: true };
    const list = async (caller = router) => {
      const { data } = await caller.listOperations({ topicId: 'tpc_b' });
      return (data[0] as { legacyTraceId?: string }).legacyTraceId;
    };
    beforeEach(() => {
      mocks.listByTopic.mockResolvedValue([{ id, agentId: operation.agentId }]);
      mocks.archiveSummaries.mockResolvedValue(new Map([[id, trace]]));
      mocks.findOwnOperationById.mockResolvedValue(operation);
      mocks.publication.mockResolvedValue(trace);
      mocks.exportTrace.mockResolvedValue('export');
      mocks.createPreSignedUrlForPreview.mockResolvedValue('signed');
    });

    it('does not disclose a signed URL after concurrent deletion or grant revocation', async () => {
      mocks.stillReadable.mockResolvedValueOnce(false);
      await expect(router.getSnapshotUrl({ operationId: id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(mocks.createPreSignedUrlForPreview).toHaveBeenCalledOnce();
      mocks.assertCanViewTopicTargets.mockResolvedValueOnce([]).mockRejectedValueOnce(forbidden());
      await expect(router.getSnapshotUrl({ operationId: id })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });
    it('resolves the listed id only for a freshly authorized signed download', async () => {
      const legacy = await list();
      expect(legacy).toMatch(/^op_go_[a-f0-9]{32}_agt_a_tpc_b_v3_[a-f0-9]+$/);
      await expect(router.getSnapshotUrl({ operationId: legacy! })).resolves.toMatchObject({
        data: { operationId: id, url: 'signed' },
      });
      expect(mocks.findOwnOperationById).toHaveBeenCalledWith(id);
      expect(mocks.exportTrace).toHaveBeenCalledWith(mockServerDB, operation, 3);
      mocks.assertCanViewTopicTargets.mockRejectedValueOnce(forbidden());
      await expect(router.getSnapshotUrl({ operationId: legacy! })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(mocks.exportTrace).toHaveBeenCalledOnce();
    });

    it('binds client cache names to the viewer, workspace and publication', async () => {
      const first = await list();
      for (const [userId, workspaceId] of [
        ['user-2', 'workspace-1'],
        ['user-1', 'workspace-2'],
      ]) {
        const other = createCaller(await createContextInner({ userId, workspaceId }));
        expect(await list(other)).not.toBe(first);
        await expect(other.getSnapshotUrl({ operationId: first! })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
      }
      for (const bad of [
        first!.replace('_v3', ''),
        first!.replace('agt_a', 'agt_b'),
        first!.replace('tpc_b', 'tpc_c'),
        first!.replace('_v3', '_v4'),
      ]) {
        await expect(router.getSnapshotUrl({ operationId: bad })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
      }
      mocks.publication.mockResolvedValueOnce({ ...trace, version: 4 });
      await expect(router.getSnapshotUrl({ operationId: first! })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      mocks.publication.mockResolvedValueOnce({ ...trace, exported: false, state: 'expired' });
      await expect(router.getSnapshotUrl({ operationId: first! })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      mocks.archiveSummaries.mockResolvedValueOnce(
        new Map([[id, { ...trace, exported: false, state: 'expired' }]]),
      );
      expect(await list()).toBeUndefined();
      expect(mocks.exportTrace).not.toHaveBeenCalled();
      expect(mocks.createPreSignedUrlForPreview).not.toHaveBeenCalled();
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
      expect(mocks.createPreSignedUrlForPreview).toHaveBeenCalledWith(TRACE_KEY, 60);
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
      mocks.listByTopic.mockResolvedValue([
        { id: 'op-1', status: 'done', traceS3Key: TRACE_KEY },
        { id: 'op-2', status: 'error', traceS3Key: null },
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
