// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallerFactory } from '@/libs/trpc/lambda';
import { createContextInner } from '@/libs/trpc/lambda/context';

import { documentRouter } from './document';

const mocks = vi.hoisted(() => ({
  assertAgentUsableBy: vi.fn(),
  createDocument: vi.fn(),
  createDocuments: vi.fn(),
  findDocumentById: vi.fn(),
  findOwnOperationById: vi.fn(),
  getDocumentById: vi.fn(),
  getFileAccessUrl: vi.fn(),
  parseFile: vi.fn(),
  registerDocument: vi.fn(),
  updateDocument: vi.fn(),
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn().mockResolvedValue({}) }));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { findOwnOperationById: mocks.findOwnOperationById };
  }),
}));
vi.mock('@/database/utils/agent-access', () => ({
  assertAgentUsableBy: mocks.assertAgentUsableBy,
}));
vi.mock('@/database/models/work', () => ({
  WorkModel: vi.fn().mockImplementation(function () {
    return { registerDocument: mocks.registerDocument };
  }),
}));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/file', () => ({ FileModel: vi.fn() }));
vi.mock('@/database/models/message', () => ({ MessageModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({
  DocumentModel: vi.fn().mockImplementation(function () {
    return { findById: mocks.findDocumentById };
  }),
  DOCUMENT_TRANSFER_FOREIGN_ROWS: 'foreign',
}));
vi.mock('@/server/services/document', () => ({
  DocumentService: vi.fn().mockImplementation(function () {
    return {
      createDocument: mocks.createDocument,
      createDocuments: mocks.createDocuments,
      getDocumentById: mocks.getDocumentById,
      parseFile: mocks.parseFile,
      updateDocument: mocks.updateDocument,
    };
  }),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { getFileAccessUrl: mocks.getFileAccessUrl };
  }),
}));
const { leaveBlockedPageRoom, resolvePageAccess } = vi.hoisted(() => ({
  leaveBlockedPageRoom: vi.fn(),
  resolvePageAccess: vi.fn(),
}));
vi.mock('@/server/services/pageCollab', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolvePageAccess,
}));
vi.mock('@/server/services/pageCollab/singleWriter', () => ({ leaveBlockedPageRoom }));
vi.mock('./_helpers/knowledgeBaseAccess', () => ({
  assertContentsNotInRestrictedKnowledgeBase: vi.fn(),
  getRestrictedKnowledgeBaseIds: vi.fn(),
}));
const createCaller = createCallerFactory(documentRouter);
const caller = async () => createCaller(await createContextInner({ userId: 'user-1' }));

it('opts in to the non-destructive parse only for automatic knowledge reads', async () => {
  const api = await caller();
  await api.parseFileContent({ automatic: true, id: 'file-1' });
  await api.parseFileContent({ id: 'file-2' });

  expect(mocks.parseFile.mock.calls).toEqual([
    ['file-1', undefined, { automatic: true }],
    ['file-2'],
  ]);
});

describe('document source URL resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getFileAccessUrl.mockReset();
  });

  it('reads a text notebook without treating its origin label as an S3 object', async () => {
    const doc = {
      id: 'doc-1',
      source: 'notebook',
      sourceType: 'api',
      fileId: null,
      content: 'Report',
    };
    mocks.getDocumentById.mockResolvedValue(doc);
    mocks.getFileAccessUrl.mockRejectedValue(new Error('Storage is unavailable'));
    await expect((await caller()).getDocumentById({ id: 'doc-1' })).resolves.toEqual({
      ...doc,
      size: { bodyBytes: 6, limit: null, plan: undefined, state: 'ok' },
    });
    expect(mocks.getFileAccessUrl).not.toHaveBeenCalled();
  });

  it('still resolves a stored file source', async () => {
    mocks.getDocumentById.mockResolvedValue({
      id: 'doc-1',
      source: 'files/report.pdf',
      sourceType: 'file',
      fileId: 'file-1',
    });
    mocks.getFileAccessUrl.mockResolvedValue('https://storage.example/signed.pdf');
    await expect((await caller()).getDocumentById({ id: 'doc-1' })).resolves.toEqual(
      expect.objectContaining({ source: 'https://storage.example/signed.pdf' }),
    );
    expect(mocks.getFileAccessUrl).toHaveBeenCalledWith({
      id: 'doc-1',
      fileId: 'file-1',
      url: 'files/report.pdf',
    });
  });

  it('preserves an absolute web source', async () => {
    const doc = { id: 'doc-1', source: 'https://example.com/report', sourceType: 'web' };
    mocks.getDocumentById.mockResolvedValue(doc);
    await expect((await caller()).getDocumentById({ id: 'doc-1' })).resolves.toEqual({
      ...doc,
      size: { bodyBytes: 0, limit: null, plan: undefined, state: 'ok' },
    });
    expect(mocks.getFileAccessUrl).not.toHaveBeenCalled();
  });
});

/**
 * Regression: documents an agent wrote through `lh doc create` were never
 * registered as Work, so a Goal's deliverables stayed empty even though the
 * run produced its report.
 */
describe('document work provenance', () => {
  const liveChild = {
    agentId: 'agent-1',
    id: 'child',
    parentOperationId: 'root',
    status: 'running',
    topicId: 'topic-1',
  };

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.createDocument.mockResolvedValue({ id: 'doc-1', visibility: 'private' });
    mocks.updateDocument.mockResolvedValue({ id: 'doc-1' });
  });

  it('credits a document written from a live run to the root of that run', async () => {
    mocks.findOwnOperationById
      .mockResolvedValueOnce(liveChild)
      .mockResolvedValueOnce({ id: 'root', parentOperationId: null });

    await (await caller()).createDocument({ content: 'Report', operationId: 'child', title: 'R' });

    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.not.objectContaining({ operationId: expect.anything() }),
    );
    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ createdByAgentId: 'agent-1' }),
    );
    expect(mocks.registerDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        changeType: 'created',
        documentId: 'doc-1',
        rootOperationId: 'root',
        topicId: 'topic-1',
      }),
    );
  });

  it.each([
    { label: 'not owned', operation: null },
    { label: 'already finished', operation: { ...liveChild, status: 'done' } },
  ])(
    'writes the document but credits no run when the operation is $label',
    async ({ operation }) => {
      mocks.findOwnOperationById.mockResolvedValue(operation);

      await expect(
        (await caller()).createDocument({ content: 'Report', operationId: 'child', title: 'R' }),
      ).resolves.toMatchObject({ id: 'doc-1' });
      expect(mocks.createDocument.mock.calls[0][0].createdByAgentId).toBeUndefined();
      expect(mocks.registerDocument).not.toHaveBeenCalled();
    },
  );

  it('records the agent a client-side tool call names, when the caller may use it', async () => {
    await (await caller()).createDocument({ agentId: 'agent-1', content: 'Report', title: 'R' });

    expect(mocks.assertAgentUsableBy).toHaveBeenCalledWith(
      expect.anything(),
      'agent-1',
      expect.objectContaining({ userId: 'user-1' }),
    );
    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ createdByAgentId: 'agent-1' }),
    );
  });

  it("writes the document without an agent when the named one is not the caller's", async () => {
    mocks.assertAgentUsableBy.mockRejectedValue(new Error('NOT_FOUND'));

    await expect(
      (await caller()).createDocument({ agentId: 'theirs', content: 'Report', title: 'R' }),
    ).resolves.toMatchObject({ id: 'doc-1' });
    expect(mocks.createDocument.mock.calls[0][0].createdByAgentId).toBeUndefined();
  });

  it('adds a version when a live run edits the content', async () => {
    mocks.findOwnOperationById.mockResolvedValue({ ...liveChild, parentOperationId: null });

    await (await caller()).updateDocument({ content: 'v2', id: 'doc-1', operationId: 'child' });

    expect(mocks.updateDocument).toHaveBeenCalledWith(
      'doc-1',
      expect.not.objectContaining({ operationId: expect.anything() }),
    );
    expect(mocks.registerDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        changeType: 'updated',
        documentId: 'doc-1',
        rootOperationId: 'child',
      }),
    );
  });

  it('does not treat a file-type change as a new deliverable version', async () => {
    await (
      await caller()
    ).updateDocument({
      fileType: 'custom/folder',
      id: 'doc-1',
      operationId: 'child',
    });

    expect(mocks.findOwnOperationById).not.toHaveBeenCalled();
    expect(mocks.registerDocument).not.toHaveBeenCalled();
  });

  it('never fails the write when Work bookkeeping fails', async () => {
    mocks.findOwnOperationById.mockResolvedValue({ ...liveChild, parentOperationId: null });
    mocks.registerDocument.mockRejectedValue(new Error('work table unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      (await caller()).updateDocument({ content: 'v2', id: 'doc-1', operationId: 'child' }),
    ).resolves.toMatchObject({ id: 'doc-1' });
  });
});

describe('HTML document writes', () => {
  const html = '<!doctype html><html><body><h1>Report</h1></body></html>';

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.createDocument.mockResolvedValue({ id: 'doc-1', visibility: 'private' });
    mocks.updateDocument.mockResolvedValue({ id: 'doc-1' });
  });

  it('creates an HTML page without parsing its content as Markdown', async () => {
    await (
      await caller()
    ).createDocument({ content: html, fileType: 'custom/html', title: 'Report' });

    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: html, editorData: undefined, fileType: 'custom/html' }),
    );
  });

  it('keeps a content-only edit of a stored HTML page out of the Markdown editor', async () => {
    mocks.findDocumentById.mockResolvedValue({ fileType: 'custom/html', id: 'doc-1' });

    await (await caller()).updateDocument({ content: html, id: 'doc-1' });

    expect(mocks.updateDocument).toHaveBeenCalledWith(
      'doc-1',
      expect.objectContaining({ content: html, editorData: undefined }),
    );
  });

  it('still builds editorData for a content-only edit of a Markdown page', async () => {
    mocks.findDocumentById.mockResolvedValue({ fileType: 'custom/document', id: 'doc-1' });

    await (await caller()).updateDocument({ content: '# Title', id: 'doc-1' });

    expect(mocks.updateDocument).toHaveBeenCalledWith(
      'doc-1',
      expect.objectContaining({ editorData: expect.objectContaining({ root: expect.anything() }) }),
    );
  });
});

/**
 * Regression: `lh doc create --title X` with a body that opens with `# X`
 * rendered the title twice on the page — once as the page header, once as
 * the body H1. Only agent documents dropped that heading.
 */
describe('Markdown writes drop the heading that repeats the title', () => {
  const title = '集群与设备 — 讨论纪要（2026-10-20）';
  const content = `# ${title}\n\n来源：eval 频道\n`;

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.createDocument.mockResolvedValue({ id: 'doc-1', visibility: 'private' });
    mocks.createDocuments.mockResolvedValue([]);
    mocks.updateDocument.mockResolvedValue({ id: 'doc-1' });
  });

  it('on create', async () => {
    await (await caller()).createDocument({ content, title });

    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: '来源：eval 频道\n', title }),
    );
  });

  it('on batch create', async () => {
    await (await caller()).createDocuments({ documents: [{ content, title }] });

    expect(mocks.createDocuments).toHaveBeenCalledWith([
      expect.objectContaining({ content: '来源：eval 频道\n', title }),
    ]);
  });

  it('on a content-only edit, against the stored title', async () => {
    mocks.findDocumentById.mockResolvedValue({ fileType: 'custom/document', id: 'doc-1', title });

    await (await caller()).updateDocument({ content, id: 'doc-1' });

    expect(mocks.updateDocument).toHaveBeenCalledWith(
      'doc-1',
      expect.objectContaining({ content: '来源：eval 频道\n' }),
    );
  });

  it('keeps an opening heading that names something else', async () => {
    await (await caller()).createDocument({ content: '# Background\n\nbody', title });

    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: '# Background\n\nbody' }),
    );
  });

  it('keeps an editor save, which sends its own editorData, as written', async () => {
    const editorData = { root: { children: [{ type: 'heading' }], type: 'root' } };

    await (
      await caller()
    ).updateDocument({ content, editorData: JSON.stringify(editorData), id: 'doc-1' });

    expect(mocks.findDocumentById).not.toHaveBeenCalled();
    expect(mocks.updateDocument).toHaveBeenCalledWith(
      'doc-1',
      expect.objectContaining({ content, editorData }),
    );
  });
});

describe('leaveBlockedRoom', () => {
  beforeEach(() => vi.clearAllMocks());

  // A blocked room is read-only; its members trim the page alone on the stored body.
  it('drops the blocked room of a page the caller can edit', async () => {
    resolvePageAccess.mockResolvedValue('edit');
    leaveBlockedPageRoom.mockResolvedValue({ dropped: true });

    await expect((await caller()).leaveBlockedRoom({ id: 'doc-1' })).resolves.toEqual({
      dropped: true,
    });
    expect(resolvePageAccess).toHaveBeenCalledWith(expect.anything(), 'user-1', 'doc-1');
    expect(leaveBlockedPageRoom).toHaveBeenCalledWith(expect.anything(), 'doc-1');
  });

  it('refuses a member who can only view the page', async () => {
    resolvePageAccess.mockResolvedValue('view');

    await expect((await caller()).leaveBlockedRoom({ id: 'doc-1' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(leaveBlockedPageRoom).not.toHaveBeenCalled();
  });
});
