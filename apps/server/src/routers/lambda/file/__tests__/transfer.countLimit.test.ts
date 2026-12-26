// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertCanPerformResourceAction: vi.fn(),
  assertPersonalDocumentTransferWithinCountLimit: vi.fn(),
  businessFileTransferStorageCheck: vi.fn(),
  copyToWorkspace: vi.fn(),
  countAuthoredDocumentsInSubtree: vi.fn(),
  countFileUsageInSubtree: vi.fn(),
  countPersonalAuthoredDocuments: vi.fn(),
  findById: vi.fn(),
  transferTo: vi.fn(),
}));

vi.mock('@/business/server/trpc-middlewares/rbacPermission', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    withScopedPermission: () => trpc.middleware((opts) => opts.next()),
  };
});

vi.mock('@/business/server/lambda-routers/file', () => ({
  businessFileTransferStorageCheck: mocks.businessFileTransferStorageCheck,
}));

vi.mock('@/server/services/resourcePermission', () => ({
  assertCanPerformResourceAction: mocks.assertCanPerformResourceAction,
}));

vi.mock('@/server/services/document/writeLimit', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  assertPersonalDocumentTransferWithinCountLimit:
    mocks.assertPersonalDocumentTransferWithinCountLimit,
}));

vi.mock('@/database/models/document', () => ({
  DOCUMENT_TRANSFER_FOREIGN_ROWS: 'Document subtree contains content created by other users',
  DocumentModel: vi.fn(function () {
    return {
      copyToWorkspace: mocks.copyToWorkspace,
      countAuthoredDocumentsInSubtree: mocks.countAuthoredDocumentsInSubtree,
      countFileUsageInSubtree: mocks.countFileUsageInSubtree,
      countPersonalAuthoredDocuments: mocks.countPersonalAuthoredDocuments,
      findById: mocks.findById,
      transferTo: mocks.transferTo,
    };
  }),
}));

vi.mock('../procedures', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    fileProcedure: trpc.procedure.use((opts) =>
      opts.next({
        ctx: {
          ...opts.ctx,
          documentModel: {
            copyToWorkspace: mocks.copyToWorkspace,
            countAuthoredDocumentsInSubtree: mocks.countAuthoredDocumentsInSubtree,
            countFileUsageInSubtree: mocks.countFileUsageInSubtree,
            findById: mocks.findById,
            transferTo: mocks.transferTo,
          },
          fileModel: {},
        },
      }),
    ),
  };
});

const { transferRouter } = await import('../transfer');

describe('transferRouter personal document count limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findById.mockResolvedValue({ id: 'doc-1', userId: 'user-1' });
    mocks.countFileUsageInSubtree.mockResolvedValue(0);
    mocks.countAuthoredDocumentsInSubtree.mockResolvedValue(2);
    mocks.countPersonalAuthoredDocuments.mockResolvedValue(9);
  });

  it('refuses transferring a folder/document subtree to personal when over the personal document limit', async () => {
    mocks.assertPersonalDocumentTransferWithinCountLimit.mockRejectedValueOnce(
      new TRPCError({ code: 'BAD_REQUEST', message: 'Document limit reached' }),
    );
    const caller = transferRouter.createCaller({
      serverDB: {},
      userId: 'user-1',
      workspaceId: 'ws-1',
      workspaceRole: 'owner',
    } as any);

    await expect(
      caller.transferEntity({
        entityType: 'folder',
        id: 'doc-1',
        targetWorkspaceId: null,
      }),
    ).rejects.toThrow('Document limit reached');
    expect(mocks.transferTo).not.toHaveBeenCalled();
  });

  it('refuses copying a document/folder subtree to personal when over the personal document limit', async () => {
    mocks.assertPersonalDocumentTransferWithinCountLimit.mockRejectedValueOnce(
      new TRPCError({ code: 'BAD_REQUEST', message: 'Document limit reached' }),
    );
    const caller = transferRouter.createCaller({
      serverDB: {},
      userId: 'user-1',
      workspaceId: null,
    } as any);

    await expect(
      caller.copyEntityToWorkspace({
        entityType: 'document',
        id: 'doc-1',
        targetWorkspaceId: null,
      }),
    ).rejects.toThrow('Document limit reached');
    expect(mocks.copyToWorkspace).not.toHaveBeenCalled();
  });
});
