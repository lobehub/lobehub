// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DOCUMENT_FOLDER_TYPE } from '@/database/schemas';
import { TransferErrorCode } from '@/types/transferError';

const mocks = vi.hoisted(() => ({
  dropPageRooms: vi.fn(),
  assertContentsNotInRestrictedKnowledgeBase: vi.fn(),
  assertKnowledgeBaseBrowsable: vi.fn(),
  assertCanEditResource: vi.fn(),
  assertCanPerformResourceAction: vi.fn(),
  assertPersonalDocumentTransferWithinCountLimit: vi.fn(),
  businessFileTransferStorageCheck: vi.fn(),
  canPerformResourceAction: vi.fn(),
  copyToWorkspace: vi.fn(),
  countAuthoredDocumentsInSubtree: vi.fn(),
  countFileUsageInSubtree: vi.fn(),
  countPersonalAuthoredDocuments: vi.fn(),
  createDocument: vi.fn(),
  deleteDocument: vi.fn(),
  deleteDocuments: vi.fn(),
  findById: vi.fn(),
  findByIds: vi.fn(),
  findBySlug: vi.fn(),
  getAccessLevel: vi.fn(),
  getDocumentForViewer: vi.fn(),
  getResourceMeta: vi.fn(),
  getWorkspaceUsersPermissions: vi.fn(),
  isAncestorOf: vi.fn(async () => false),
  notifyDocumentMention: vi.fn(),
  publishToWorkspace: vi.fn(),
  setAccessLevel: vi.fn(),
  subtreeHasForeignRows: vi.fn(),
  transferTo: vi.fn(),
  updateDocument: vi.fn(),
}));

vi.mock('@/business/server/document-mention/notifyActivity', () => ({
  notifyDocumentMention: mocks.notifyDocumentMention,
}));
vi.mock('@/server/services/pageCollab/notify', () => ({ dropPageRooms: mocks.dropPageRooms }));

vi.mock('@/database/models/rbac', () => ({
  RbacModel: { getWorkspaceUsersPermissions: mocks.getWorkspaceUsersPermissions },
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: (work: () => Promise<unknown> | unknown) => work(),
}));
vi.mock('@/business/server/lambda-routers/file', () => ({
  businessFileTransferStorageCheck: mocks.businessFileTransferStorageCheck,
}));
vi.mock('@/server/services/document/writeLimit', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  assertPersonalDocumentTransferWithinCountLimit:
    mocks.assertPersonalDocumentTransferWithinCountLimit,
}));
vi.mock('@/database/models/chunk', () => ({
  ChunkModel: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/database/models/document', async (importOriginal) => ({
  DOCUMENT_TRANSFER_FOREIGN_ROWS: ((await importOriginal()) as Record<string, string>)
    .DOCUMENT_TRANSFER_FOREIGN_ROWS,
  DocumentModel: vi.fn(function () {
    return {
      copyToWorkspace: mocks.copyToWorkspace,
      countAuthoredDocumentsInSubtree: mocks.countAuthoredDocumentsInSubtree,
      countFileUsageInSubtree: mocks.countFileUsageInSubtree,
      countPersonalAuthoredDocuments: mocks.countPersonalAuthoredDocuments,
      findById: mocks.findById,
      findByIds: mocks.findByIds,
      findBySlug: mocks.findBySlug,
      isAncestorOf: mocks.isAncestorOf,
      subtreeHasForeignRows: mocks.subtreeHasForeignRows,
      transferTo: mocks.transferTo,
    };
  }),
}));
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/database/models/resourcePermission', () => ({
  ResourcePermissionModel: vi.fn(function () {
    return {
      getAccessLevel: mocks.getAccessLevel,
      removeAll: vi.fn(),
      setAccessLevel: mocks.setAccessLevel,
    };
  }),
}));
vi.mock('@/server/services/document', () => ({
  DocumentService: vi.fn(function () {
    return {
      createDocument: mocks.createDocument,
      deleteDocument: mocks.deleteDocument,
      deleteDocuments: mocks.deleteDocuments,
      publishToWorkspace: mocks.publishToWorkspace,
      updateDocument: mocks.updateDocument,
    };
  }),
}));
vi.mock('@/server/services/resourcePermission', () => ({
  assertCanEditResource: mocks.assertCanEditResource,
  assertCanPerformResourceAction: mocks.assertCanPerformResourceAction,
  buildResourcePermissionState: vi.fn(),
  canPerformResourceAction: mocks.canPerformResourceAction,
  getResourceMeta: mocks.getResourceMeta,
}));
vi.mock('@/server/services/workspacePermission', () => ({
  hasWorkspaceScopedPermission: vi.fn(),
}));
vi.mock('@/server/services/documentAccess', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getDocumentForViewer: mocks.getDocumentForViewer,
}));
vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  assertContentsNotInRestrictedKnowledgeBase: mocks.assertContentsNotInRestrictedKnowledgeBase,
  assertKnowledgeBaseBrowsable: mocks.assertKnowledgeBaseBrowsable,
  getRestrictedKnowledgeBaseIds: vi.fn().mockResolvedValue([]),
}));

const { DOCUMENT_TRANSFER_FOREIGN_ROWS } = await import('@/database/models/document');
const { documentRouter } = await import('../document');

describe('documentRouter transferDocument', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertCanPerformResourceAction.mockResolvedValue(undefined);
    mocks.assertCanEditResource.mockResolvedValue(undefined);
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockResolvedValue(undefined);
    mocks.findById.mockResolvedValue({
      id: 'doc-1',
      parentId: 'old-parent',
      userId: 'member-1',
      visibility: 'public',
      workspaceId: 'ws-1',
    });
    mocks.getResourceMeta.mockResolvedValue({
      userId: 'creator-1',
      visibility: 'public',
      workspaceId: 'ws-1',
    });
    mocks.subtreeHasForeignRows.mockResolvedValue(false);
  });

  it('blocks a non-owner from transferring a tree containing foreign rows', async () => {
    // The guard now runs INSIDE the transfer transaction (after row locks), so
    // the model rejects rather than a router preflight short-circuiting.
    mocks.transferTo.mockRejectedValueOnce(new Error(DOCUMENT_TRANSFER_FOREIGN_ROWS));
    const caller = documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

    await expect(
      caller.transferDocument({ documentId: 'doc-1', targetWorkspaceId: null }),
    ).rejects.toMatchObject({
      cause: { data: { code: TransferErrorCode.OwnerOnly } },
      code: 'FORBIDDEN',
    });

    expect(mocks.transferTo).toHaveBeenCalledWith('doc-1', null, 'member-1', undefined, {
      forbidForeignRows: true,
    });
  });

  it('drops the rooms of pages moved out of the workspace', async () => {
    mocks.transferTo.mockResolvedValueOnce({ documentIds: ['doc-1', 'doc-2'], fileIds: [] });
    const caller = documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'owner',
    } as any);

    await caller.transferDocument({ documentId: 'doc-1', targetWorkspaceId: null });

    expect(mocks.assertPersonalDocumentTransferWithinCountLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUserId: 'member-1',
        targetWorkspaceId: null,
      }),
    );
    expect(mocks.dropPageRooms).toHaveBeenCalledWith(['doc-1', 'doc-2']);
  });

  it('refuses copying a document tree to personal when the personal document count limit rejects', async () => {
    mocks.assertPersonalDocumentTransferWithinCountLimit.mockRejectedValueOnce(
      new TRPCError({ code: 'BAD_REQUEST', message: 'Document limit reached' }),
    );
    const caller = documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

    await expect(
      caller.copyDocumentToWorkspace({ documentId: 'doc-1', targetWorkspaceId: null }),
    ).rejects.toThrow('Document limit reached');
    expect(mocks.copyToWorkspace).not.toHaveBeenCalled();
  });

  it("lets a member move another creator's visible document between visible parents", async () => {
    const caller = documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

    await caller.updateDocument({ id: 'doc-1', parentId: 'shared-folder' });

    expect(mocks.findById).toHaveBeenCalledWith('doc-1');
    expect(mocks.getResourceMeta).toHaveBeenCalledTimes(2);
    expect(mocks.updateDocument).toHaveBeenCalledWith('doc-1', {
      editorData: undefined,
      parentId: 'shared-folder',
    });
  });

  it("rejects moving a document into another member's private parent", async () => {
    mocks.getResourceMeta
      .mockResolvedValueOnce({
        userId: 'creator-1',
        visibility: 'public',
        workspaceId: 'ws-1',
      })
      .mockResolvedValueOnce({
        userId: 'another-member',
        visibility: 'private',
        workspaceId: 'ws-1',
      });
    const caller = documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

    await expect(
      caller.updateDocument({ id: 'doc-1', parentId: 'private-folder' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(mocks.updateDocument).not.toHaveBeenCalled();
  });

  it('does not re-check the parent when an ordinary update includes the current parent', async () => {
    const caller = documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

    await caller.updateDocument({ id: 'doc-1', parentId: 'old-parent', title: 'Renamed' });

    expect(mocks.getResourceMeta).not.toHaveBeenCalled();
    expect(mocks.updateDocument).toHaveBeenCalledWith('doc-1', {
      editorData: undefined,
      parentId: 'old-parent',
      title: 'Renamed',
    });
  });

  it("lets a member delete another creator's visible document", async () => {
    const caller = documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

    await caller.deleteDocument({ id: 'doc-1' });

    expect(mocks.deleteDocument).toHaveBeenCalledWith('doc-1');
    expect(mocks.assertCanPerformResourceAction).not.toHaveBeenCalled();
  });
});

describe('documentRouter createDocument under a knowledge-base folder', () => {
  const caller = () =>
    documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);
  const kbFolder = { fileType: DOCUMENT_FOLDER_TYPE, knowledgeBaseId: 'kb-1', metadata: null };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertCanPerformResourceAction.mockResolvedValue(undefined);
    mocks.assertCanEditResource.mockResolvedValue(undefined);
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockResolvedValue(undefined);
    mocks.findBySlug.mockResolvedValue(undefined);
    // The parent folder was created by another member inside a public KB.
    mocks.getResourceMeta.mockResolvedValue({
      userId: 'creator-1',
      visibility: 'public',
      workspaceId: 'ws-1',
    });
    mocks.createDocument.mockResolvedValue({ id: 'docs_new', visibility: 'public' });
  });

  it("lets a member create under another creator's visible parent", async () => {
    mocks.findById.mockResolvedValue({ id: 'folder-1', ...kbFolder });

    await caller().createDocument({ parentId: 'folder-1', title: 'Doc' });

    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      expect.anything(),
      ['folder-1'],
    );
    expect(mocks.createDocument).toHaveBeenCalled();
  });

  it('does not depend on legacy knowledge-base metadata to authorize the parent', async () => {
    mocks.findById.mockResolvedValue({
      fileType: DOCUMENT_FOLDER_TYPE,
      id: 'folder-1',
      knowledgeBaseId: null,
      metadata: { knowledgeBaseId: 'kb-1' },
    });

    await caller().createDocument({ parentId: 'folder-1', title: 'Doc' });

    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      expect.anything(),
      ['folder-1'],
    );
  });

  it('still denies when the KB itself is not browsable (restricted KB)', async () => {
    mocks.findById.mockResolvedValue({ id: 'folder-1', ...kbFolder });
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockRejectedValueOnce(
      new TRPCError({ code: 'FORBIDDEN' }),
    );

    await expect(
      caller().createDocument({ parentId: 'folder-1', title: 'Doc' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.createDocument).not.toHaveBeenCalled();
  });

  it('uses the same visible-resource rule for a non-KB workspace parent', async () => {
    mocks.findById.mockResolvedValue({
      fileType: DOCUMENT_FOLDER_TYPE,
      id: 'folder-1',
      knowledgeBaseId: null,
      metadata: null,
    });

    await caller().createDocument({ parentId: 'folder-1', title: 'Doc' });

    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      expect.anything(),
      ['folder-1'],
    );
  });

  it("lets a member create under another member's visible KB page", async () => {
    mocks.findById.mockResolvedValue({
      fileType: 'custom/document',
      id: 'page-1',
      knowledgeBaseId: 'kb-1',
      metadata: null,
    });
    await caller().createDocument({ parentId: 'page-1', title: 'Doc' });

    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      expect.anything(),
      ['page-1'],
    );
    expect(mocks.createDocument).toHaveBeenCalled();
  });

  it("keeps another member's private KB folder creator-only", async () => {
    mocks.getResourceMeta.mockResolvedValue({
      userId: 'creator-1',
      visibility: 'private',
      workspaceId: 'ws-1',
    });
    mocks.findById.mockResolvedValue({ id: 'folder-1', ...kbFolder });
    await expect(
      caller().createDocument({ parentId: 'folder-1', title: 'Doc' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).not.toHaveBeenCalled();
    expect(mocks.createDocument).not.toHaveBeenCalled();
  });

  it('authorizes a move into a KB folder through the KB as well', async () => {
    mocks.findById.mockImplementation(async (id: string) =>
      id === 'doc-1'
        ? {
            id: 'doc-1',
            // Already filed in the same library: a move only re-files within it.
            knowledgeBaseId: 'kb-1',
            parentId: null,
            userId: 'member-1',
            visibility: 'public',
            workspaceId: 'ws-1',
          }
        : { id, ...kbFolder },
    );

    await caller().updateDocument({ id: 'doc-1', parentId: 'kb-folder' });

    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      expect.anything(),
      ['doc-1'],
    );
    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      expect.anything(),
      ['kb-folder'],
    );
    expect(mocks.updateDocument).toHaveBeenCalled();
  });
});

describe('documentRouter createDocument into a knowledge base', () => {
  const caller = () =>
    documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertKnowledgeBaseBrowsable.mockResolvedValue(undefined);
    mocks.findBySlug.mockResolvedValue(undefined);
    mocks.createDocument.mockResolvedValue({ id: 'docs_new', visibility: 'public' });
  });

  it('checks access to the knowledge base before creating in it', async () => {
    await caller().createDocument({ knowledgeBaseId: 'kb-1', title: 'Doc' });

    expect(mocks.assertKnowledgeBaseBrowsable).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'member-1', workspaceId: 'ws-1' }),
      'kb-1',
    );
    expect(mocks.createDocument).toHaveBeenCalled();
  });

  it('refuses to create in a knowledge base the caller cannot browse', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValueOnce(new TRPCError({ code: 'FORBIDDEN' }));

    await expect(
      caller().createDocument({ knowledgeBaseId: 'kb-1', title: 'Doc' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.createDocument).not.toHaveBeenCalled();
  });

  it('refuses a batch that files into a knowledge base the caller cannot browse', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValueOnce(new TRPCError({ code: 'FORBIDDEN' }));

    await expect(
      caller().createDocuments({ documents: [{ knowledgeBaseId: 'kb-1', title: 'Doc' }] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.assertKnowledgeBaseBrowsable).toHaveBeenCalledWith(expect.anything(), 'kb-1');
  });

  it('does not check a knowledge base when none is named', async () => {
    await caller().createDocument({ title: 'Doc' });

    expect(mocks.assertKnowledgeBaseBrowsable).not.toHaveBeenCalled();
  });
});

describe('documentRouter publishDocumentToWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertCanPerformResourceAction.mockResolvedValue(undefined);
    mocks.findById.mockResolvedValue({
      id: 'doc-1',
      userId: 'creator-1',
      visibility: 'private',
      workspaceId: 'ws-1',
    });
    mocks.publishToWorkspace.mockResolvedValue({ documentIds: ['doc-1'] });
  });

  const caller = () =>
    documentRouter.createCaller({
      serverDB: {},
      userId: 'creator-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

  it('preserves an access level staged while the document was private', async () => {
    mocks.getAccessLevel.mockResolvedValue('edit');

    await caller().publishDocumentToWorkspace({ id: 'doc-1' });

    expect(mocks.setAccessLevel).toHaveBeenCalledWith('document', 'doc-1', 'edit', 'creator-1');
  });

  // Regression: the default used to be `view`, so publishing a page handed the
  // rest of the workspace a read-only copy of something the creator had just
  // deliberately shared.
  it('falls back to the default level when nothing was staged', async () => {
    mocks.getAccessLevel.mockResolvedValue(null);

    await caller().publishDocumentToWorkspace({ id: 'doc-1' });

    expect(mocks.setAccessLevel).toHaveBeenCalledWith('document', 'doc-1', 'edit', 'creator-1');
  });

  it('still honours an explicit view level chosen at publish time', async () => {
    mocks.getAccessLevel.mockResolvedValue(null);

    await caller().publishDocumentToWorkspace({ accessLevel: 'view', id: 'doc-1' });

    expect(mocks.setAccessLevel).toHaveBeenCalledWith('document', 'doc-1', 'view', 'creator-1');
  });

  it('lets an explicit input override a staged level', async () => {
    mocks.getAccessLevel.mockResolvedValue('view');

    await caller().publishDocumentToWorkspace({ accessLevel: 'edit', id: 'doc-1' });

    expect(mocks.setAccessLevel).toHaveBeenCalledWith('document', 'doc-1', 'edit', 'creator-1');
  });
});

describe('documentRouter updateDocument mention notifications', () => {
  const savedAt = new Date('2026-09-09T10:00:00.000Z');
  const flushAfterWork = () => new Promise((resolve) => setTimeout(resolve, 0));

  const createCaller = (workspaceId: string | null = 'ws-1') =>
    documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId,
      workspaceRole: 'member',
    } as any);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockResolvedValue(undefined);
    mocks.getResourceMeta.mockResolvedValue({
      userId: 'member-1',
      visibility: 'public',
      workspaceId: 'ws-1',
    });
    mocks.canPerformResourceAction.mockResolvedValue(true);
    mocks.notifyDocumentMention.mockResolvedValue(undefined);
  });

  it('notifies each newly mentioned member who can view the document', async () => {
    mocks.updateDocument.mockResolvedValue({
      addedMentionUserIds: ['member-1', 'member-2', 'member-3', 'member-4'],
      historyAppended: true,
      id: 'doc-1',
      savedAt,
    });
    mocks.getWorkspaceUsersPermissions.mockResolvedValue(
      new Map([
        ['member-2', ['document:view']],
        ['member-3', ['document:view']],
      ]),
    );
    mocks.canPerformResourceAction.mockImplementation(async ({ userId }) => userId !== 'member-3');

    await createCaller().updateDocument({ id: 'doc-1', editorData: '{"root":{}}' });
    await flushAfterWork();

    // member-1 is the actor, member-3 lacks view access, member-4 is no longer a member.
    expect(mocks.notifyDocumentMention).toHaveBeenCalledTimes(1);
    expect(mocks.notifyDocumentMention).toHaveBeenCalledWith({
      actorUserId: 'member-1',
      documentId: 'doc-1',
      recipientUserId: 'member-2',
      savedAt,
      workspaceId: 'ws-1',
    });
  });

  it('does nothing when the save added no mentions', async () => {
    mocks.updateDocument.mockResolvedValue({ historyAppended: true, id: 'doc-1', savedAt });

    await createCaller().updateDocument({ id: 'doc-1', editorData: '{"root":{}}' });
    await flushAfterWork();

    expect(mocks.getWorkspaceUsersPermissions).not.toHaveBeenCalled();
    expect(mocks.notifyDocumentMention).not.toHaveBeenCalled();
  });

  it('skips a restricted knowledge base recipient without blocking other mentions', async () => {
    mocks.updateDocument.mockResolvedValue({
      addedMentionUserIds: ['member-2', 'member-3'],
      historyAppended: true,
      id: 'doc-1',
      savedAt,
    });
    mocks.getWorkspaceUsersPermissions.mockResolvedValue(
      new Map([
        ['member-2', ['document:view']],
        ['member-3', ['document:view']],
      ]),
    );
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockImplementation(async ({ userId }) => {
      if (userId === 'member-2') throw new TRPCError({ code: 'FORBIDDEN' });
    });

    await createCaller().updateDocument({ id: 'doc-1', editorData: '{"root":{}}' });
    await flushAfterWork();

    expect(mocks.notifyDocumentMention).toHaveBeenCalledTimes(1);
    expect(mocks.notifyDocumentMention).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: 'member-3' }),
    );
  });

  it('does nothing outside a workspace', async () => {
    mocks.updateDocument.mockResolvedValue({
      addedMentionUserIds: ['member-2'],
      historyAppended: true,
      id: 'doc-1',
      savedAt,
    });

    await createCaller(null).updateDocument({ id: 'doc-1', editorData: '{"root":{}}' });
    await flushAfterWork();

    expect(mocks.notifyDocumentMention).not.toHaveBeenCalled();
  });
});

describe('documentRouter getFolderBreadcrumb', () => {
  const caller = () =>
    documentRouter.createCaller({
      serverDB: {},
      userId: 'member-1',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as any);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Folder URLs moved from `/<folderSlug>` to `folder/<folderId>`, so the chain
  // must resolve from an id as well as from a legacy slug.
  it('resolves the chain from a folder id', async () => {
    mocks.findBySlug.mockResolvedValue(undefined);
    mocks.findById.mockImplementation(async (id: string) =>
      id === 'docs_child'
        ? { id: 'docs_child', parentId: 'docs_root', slug: 'child', title: 'Child' }
        : { id: 'docs_root', parentId: null, slug: 'root', title: 'Root' },
    );

    await expect(caller().getFolderBreadcrumb({ slug: 'docs_child' })).resolves.toEqual([
      { id: 'docs_root', name: 'Root', slug: 'root' },
      { id: 'docs_child', name: 'Child', slug: 'child' },
    ]);
  });

  it('still resolves a legacy slug', async () => {
    mocks.findBySlug.mockResolvedValue({
      id: 'docs_root',
      parentId: null,
      slug: 'root',
      title: 'Root',
    });

    await expect(caller().getFolderBreadcrumb({ slug: 'root' })).resolves.toEqual([
      { id: 'docs_root', name: 'Root', slug: 'root' },
    ]);
    expect(mocks.findById).not.toHaveBeenCalled();
  });
});

describe('documentRouter getDocumentById', () => {
  const caller = () =>
    documentRouter.createCaller({ serverDB: {}, userId: 'user-1', workspaceId: 'ws-1' } as any);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockResolvedValue(undefined);
  });

  // A reader shows the stored page's size notice from the server, the same
  // measure a save reports, never the client's own serialization.
  it('answers the stored page with its size', async () => {
    const editorData = { root: { children: [], type: 'root' } };
    mocks.getDocumentForViewer.mockResolvedValue({
      content: '# Page',
      editorData,
      id: 'doc-1',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

    const doc = await caller().getDocumentById({ id: 'doc-1' });

    expect(doc).toMatchObject({
      id: 'doc-1',
      size: {
        bodyBytes: Buffer.byteLength(JSON.stringify(editorData)),
        limit: null,
        state: 'ok',
      },
    });
  });

  // A body in S3 is not read to be measured: its row carries its size.
  it('measures a body stored in S3 by its recorded size', async () => {
    mocks.getDocumentForViewer.mockResolvedValue({
      bodyBytes: 900_000,
      bodyKey: 'documents/doc-1/abc.json.gz',
      content: '# Page',
      editorData: { root: { children: [], type: 'root' } },
      id: 'doc-1',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

    const doc = await caller().getDocumentById({ id: 'doc-1' });

    expect(doc?.size).toMatchObject({ bodyBytes: 900_000 });
  });
});
