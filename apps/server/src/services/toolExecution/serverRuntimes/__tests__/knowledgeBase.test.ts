import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ToolExecutionContext } from '../../types';
import { knowledgeBaseRuntime } from '../knowledgeBase';

const mocks = vi.hoisted(() => ({
  addFilesToKnowledgeBase: vi.fn(),
  assertContentsNotInRestrictedKnowledgeBase: vi.fn(),
  assertKnowledgeBaseBrowsable: vi.fn(),
  deleteWithFiles: vi.fn(),
  findAgentSpaceId: vi.fn(),
  findFile: vi.fn(),
  getFileAccessUrl: vi.fn(),
  getKnowledgeBaseIdsMountedByBrowsers: vi.fn(),
  getRestrictedKnowledgeBaseIds: vi.fn(),
  queryKnowledgeItems: vi.fn(),
  removeFilesFromKnowledgeBase: vi.fn(),
  createDocument: vi.fn(),
  findKnowledgeBase: vi.fn(),
  getAgentAssignedKnowledge: vi.fn(),
  getEnabledKnowledgeBaseIds: vi.fn(),
  getEnabledKnowledgeBaseIdsForTask: vi.fn(),
  getDocumentById: vi.fn(),
  semanticSearchForChat: vi.fn(),
  updateDocumentFromInput: vi.fn(),
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return { getAgentAssignedKnowledge: mocks.getAgentAssignedKnowledge };
  }),
}));

vi.mock('@/database/repositories/agentSpace', () => ({
  AgentSpaceRepository: vi.fn().mockImplementation(function () {
    return {
      adopt: vi.fn().mockResolvedValue(0),
      findAgentId: vi.fn(),
      findId: mocks.findAgentSpaceId,
      listFiledDocumentIds: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/project', () => ({
  ProjectModel: vi.fn().mockImplementation(function () {
    return {
      getEnabledKnowledgeBaseIds: mocks.getEnabledKnowledgeBaseIds,
      getEnabledKnowledgeBaseIdsForTask: mocks.getEnabledKnowledgeBaseIdsForTask,
    };
  }),
}));

vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn().mockImplementation(function () {
    return { findById: mocks.findFile };
  }),
}));
vi.mock('@/database/models/knowledgeBase', () => ({
  KnowledgeBaseModel: vi.fn().mockImplementation(function () {
    return {
      addFilesToKnowledgeBase: mocks.addFilesToKnowledgeBase,
      deleteWithFiles: mocks.deleteWithFiles,
      findById: mocks.findKnowledgeBase,
      removeFilesFromKnowledgeBase: mocks.removeFilesFromKnowledgeBase,
    };
  }),
}));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/database/repositories/knowledge', () => ({
  KnowledgeRepo: vi.fn().mockImplementation(function () {
    return { query: mocks.queryKnowledgeItems };
  }),
}));
vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  assertContentsNotInRestrictedKnowledgeBase: mocks.assertContentsNotInRestrictedKnowledgeBase,
  assertKnowledgeBaseBrowsable: mocks.assertKnowledgeBaseBrowsable,
  getKnowledgeBaseIdsMountedByBrowsers: mocks.getKnowledgeBaseIdsMountedByBrowsers,
  getRestrictedKnowledgeBaseIds: mocks.getRestrictedKnowledgeBaseIds,
}));
vi.mock('@/server/services/document', () => ({
  DocumentService: vi.fn().mockImplementation(function () {
    return { createDocument: mocks.createDocument, getDocumentById: mocks.getDocumentById };
  }),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { getFileAccessUrl: mocks.getFileAccessUrl };
  }),
}));
vi.mock('@/server/services/document/writeFlow', () => ({
  updateDocumentFromInput: mocks.updateDocumentFromInput,
}));

vi.mock('@/server/services/knowledgeBase', () => ({
  KnowledgeBaseSearchService: vi.fn().mockImplementation(function () {
    return { semanticSearchForChat: mocks.semanticSearchForChat };
  }),
}));

const createRuntime = (context: Partial<ToolExecutionContext> = {}) =>
  knowledgeBaseRuntime.factory({
    agentId: 'agt_research',
    serverDB: {} as LobeChatDatabase,
    toolManifestMap: {},
    userId: 'user_alice',
    ...context,
  } as ToolExecutionContext);

describe('knowledgeBaseRuntime searchKnowledgeBase scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findAgentSpaceId.mockResolvedValue(undefined);
    mocks.getEnabledKnowledgeBaseIds.mockResolvedValue([]);
    mocks.getEnabledKnowledgeBaseIdsForTask.mockResolvedValue([]);
  });

  it('reports an empty scope instead of "no relevant files" when the agent has no attached knowledge base', async () => {
    // The KB the agent just created exists, but is not attached to the agent.
    mocks.getAgentAssignedKnowledge.mockResolvedValue({ files: [], knowledgeBases: [] });

    const result = await createRuntime().searchKnowledgeBase({ query: 'launch checklist' });

    expect(mocks.semanticSearchForChat).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.content).toContain('No enabled knowledge base is in this agent');
    expect(result.content).not.toContain('No relevant files found');
  });

  it('searches the attached knowledge bases and keeps the no-match message when nothing matches', async () => {
    mocks.getAgentAssignedKnowledge.mockResolvedValue({
      files: [],
      knowledgeBases: [
        { enabled: true, id: 'kb_product' },
        { enabled: false, id: 'kb_archived' },
      ],
    });
    mocks.semanticSearchForChat.mockResolvedValue({
      chunks: [],
      documents: [],
      fileResults: [],
      totalResults: 0,
    });

    const result = await createRuntime().searchKnowledgeBase({ query: 'launch checklist' });

    expect(mocks.semanticSearchForChat).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeIds: ['kb_product'], query: 'launch checklist' }),
      { resolveUsableKnowledgeBaseIds: expect.any(Function) },
    );
    const { resolveUsableKnowledgeBaseIds } = mocks.semanticSearchForChat.mock.calls[0][1];
    mocks.getKnowledgeBaseIdsMountedByBrowsers.mockResolvedValueOnce(['kb_product']);
    expect(await resolveUsableKnowledgeBaseIds(['kb_product', 'kb_archived'])).toEqual([
      'kb_product',
    ]);
    expect(mocks.getKnowledgeBaseIdsMountedByBrowsers).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentId: 'agt_research' }),
      ['kb_product'],
    );
    expect(result.content).toContain('No relevant files found');
  });

  it("searches the agent's own library along with the ones attached to it", async () => {
    mocks.findAgentSpaceId.mockResolvedValue('kb-own');
    mocks.getAgentAssignedKnowledge.mockResolvedValue({
      files: [],
      knowledgeBases: [{ enabled: true, id: 'kb-1' }],
    });
    mocks.semanticSearchForChat.mockResolvedValue({ chunks: [], documents: [], fileResults: [] });

    await createRuntime().searchKnowledgeBase({ query: 'pricing' });

    expect(mocks.semanticSearchForChat).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeIds: ['kb-own', 'kb-1'] }),
      { resolveUsableKnowledgeBaseIds: expect.any(Function) },
    );
  });

  it("never searches the agent's own library for a share visitor", async () => {
    mocks.findAgentSpaceId.mockResolvedValue('kb-own');
    mocks.getAgentAssignedKnowledge.mockResolvedValue({ files: [], knowledgeBases: [] });

    await createRuntime({
      agentShareVisitor: { shareId: 'share', visitorUserId: 'visitor' },
    } as never).searchKnowledgeBase({ query: 'pricing' });

    expect(mocks.findAgentSpaceId).not.toHaveBeenCalled();
    expect(mocks.semanticSearchForChat).not.toHaveBeenCalled();
  });

  it('searches the project knowledge for an agent talking inside a project', async () => {
    // A project coordinator has no knowledge of its own and no task: before the
    // project scope reached the runtime, its search always came back empty.
    mocks.getAgentAssignedKnowledge.mockResolvedValue({
      files: [],
      knowledgeBases: [{ enabled: true, id: 'kb_agent' }],
    });
    mocks.getEnabledKnowledgeBaseIds.mockResolvedValue(['kb_project', 'kb_agent']);
    mocks.semanticSearchForChat.mockResolvedValue({
      chunks: [],
      documents: [],
      fileResults: [],
      totalResults: 0,
    });

    await createRuntime({ projectId: 'proj_apollo', taskId: 'task_1' }).searchKnowledgeBase({
      query: 'launch checklist',
    });

    expect(mocks.getEnabledKnowledgeBaseIds).toHaveBeenCalledWith('proj_apollo');
    expect(mocks.getEnabledKnowledgeBaseIdsForTask).not.toHaveBeenCalled();
    expect(mocks.semanticSearchForChat).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeIds: ['kb_agent', 'kb_project'] }),
      { resolveUsableKnowledgeBaseIds: expect.any(Function) },
    );
  });
});

describe('knowledgeBaseRuntime createDocument', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createDocument.mockResolvedValue({ id: 'docs_1' });
  });

  /**
   * Regression: the document title renders as the page header, so a body that
   * opened with the same `# Title` showed it twice, and the page was stored
   * with an empty `{}` editor state instead of one built from the Markdown.
   */
  it('drops the body heading that repeats the title and stores real editor state', async () => {
    await createRuntime().createDocument({
      content: '# Launch checklist\n\n- ship it\n',
      knowledgeBaseId: 'kb_product',
      title: 'Launch checklist',
    });

    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '- ship it\n',
        createdByAgentId: 'agt_research',
        editorData: expect.objectContaining({ root: expect.anything() }),
        title: 'Launch checklist',
      }),
    );
  });
});

describe('knowledgeBaseRuntime updateDocument', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDocumentById.mockResolvedValue({
      fileType: 'custom/document',
      id: 'docs_1',
      knowledgeBaseId: 'kb_product',
      title: 'Launch checklist',
    });
    mocks.findKnowledgeBase.mockResolvedValue({ id: 'kb_product', name: 'Product' });
    mocks.updateDocumentFromInput.mockResolvedValue({ historyAppended: true, id: 'docs_1' });
  });

  it('writes through the shared document write flow as an agent edit', async () => {
    const result = await createRuntime({
      operationId: 'op_step',
      rootOperationId: 'op_root',
    }).updateDocument({ content: '- ship it\n- announce\n', documentId: 'docs_1' });

    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({ id: 'docs_1', knowledgeBaseId: 'kb_product' });
    expect(mocks.updateDocumentFromInput).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_alice' }),
      {
        content: '- ship it\n- announce\n',
        history: { agentId: 'agt_research', operationId: 'op_root' },
        id: 'docs_1',
        parentId: undefined,
        saveSource: 'llm_call',
        title: undefined,
        writeSource: 'agent',
      },
    );
  });

  it('does not write when the document belongs to an inaccessible knowledge base', async () => {
    mocks.findKnowledgeBase.mockResolvedValue(undefined);

    const result = await createRuntime().updateDocument({ documentId: 'docs_1', title: 'x' });

    expect(result.success).toBe(false);
    expect(mocks.updateDocumentFromInput).not.toHaveBeenCalled();
  });
});

describe('knowledgeBaseRuntime restricted knowledge bases', () => {
  const forbidden = () =>
    new TRPCError({
      code: 'FORBIDDEN',
      message: 'You do not have permission to view this resource',
    });
  const createWorkspaceRuntime = () => createRuntime({ workspaceId: 'ws_team' });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAgentAssignedKnowledge.mockResolvedValue({ files: [], knowledgeBases: [] });
    mocks.getEnabledKnowledgeBaseIds.mockResolvedValue([]);
    mocks.getEnabledKnowledgeBaseIdsForTask.mockResolvedValue([]);
    mocks.getKnowledgeBaseIdsMountedByBrowsers.mockResolvedValue([]);
    mocks.getRestrictedKnowledgeBaseIds.mockResolvedValue([]);
    mocks.assertKnowledgeBaseBrowsable.mockResolvedValue(undefined);
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockResolvedValue(undefined);
    mocks.findKnowledgeBase.mockResolvedValue({
      id: 'kb_hr',
      name: 'HR',
      type: null,
      updatedAt: new Date(),
    });
    mocks.queryKnowledgeItems.mockResolvedValue([]);
  });

  it('does not list a restricted knowledge base the member cannot browse', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValue(forbidden());
    mocks.getRestrictedKnowledgeBaseIds.mockResolvedValue(['kb_hr']);

    const result = await createWorkspaceRuntime().viewKnowledgeBase({ id: 'kb_hr' });

    expect(result.success).toBe(false);
    expect(mocks.assertKnowledgeBaseBrowsable).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_alice', workspaceId: 'ws_team' }),
      'kb_hr',
    );
    expect(mocks.queryKnowledgeItems).not.toHaveBeenCalled();
  });

  it('keeps a restricted knowledge base readable when it is mounted on the agent', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValue(forbidden());
    mocks.getRestrictedKnowledgeBaseIds.mockResolvedValue(['kb_hr']);
    mocks.getAgentAssignedKnowledge.mockResolvedValue({
      files: [],
      knowledgeBases: [{ enabled: true, id: 'kb_hr' }],
    });
    mocks.getKnowledgeBaseIdsMountedByBrowsers.mockResolvedValue(['kb_hr']);

    const result = await createWorkspaceRuntime().viewKnowledgeBase({ id: 'kb_hr' });

    expect(result.success).toBe(true);
    expect(mocks.getKnowledgeBaseIdsMountedByBrowsers).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentId: 'agt_research' }),
      ['kb_hr'],
    );
    expect(mocks.queryKnowledgeItems).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeBaseId: 'kb_hr' }),
    );
  });

  it('does not delete a knowledge base the member cannot browse', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValue(forbidden());

    const result = await createWorkspaceRuntime().deleteKnowledgeBase({ id: 'kb_hr' });

    expect(result.success).toBe(false);
    expect(mocks.deleteWithFiles).not.toHaveBeenCalled();
  });

  it('does not delete a knowledge base that belongs to an agent or project', async () => {
    mocks.findKnowledgeBase.mockResolvedValue({ id: 'kb_agent', name: 'Agent', type: 'agent' });

    const result = await createWorkspaceRuntime().deleteKnowledgeBase({ id: 'kb_agent' });

    expect(result.success).toBe(false);
    expect(mocks.deleteWithFiles).not.toHaveBeenCalled();
  });

  it('deletes a knowledge base the member may browse', async () => {
    const result = await createWorkspaceRuntime().deleteKnowledgeBase({ id: 'kb_hr' });

    expect(result.success).toBe(true);
    expect(mocks.deleteWithFiles).toHaveBeenCalledWith('kb_hr');
  });

  it('does not add or remove files in a knowledge base the member cannot browse', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValue(forbidden());
    const runtime = createWorkspaceRuntime();

    const added = await runtime.addFiles({ fileIds: ['file_1'], knowledgeBaseId: 'kb_hr' });
    const removed = await runtime.removeFiles({ fileIds: ['file_1'], knowledgeBaseId: 'kb_hr' });

    expect(added.success).toBe(false);
    expect(removed.success).toBe(false);
    expect(mocks.addFilesToKnowledgeBase).not.toHaveBeenCalled();
    expect(mocks.removeFilesFromKnowledgeBase).not.toHaveBeenCalled();
  });

  it('does not return the link of a file in a restricted knowledge base', async () => {
    mocks.findFile.mockResolvedValue({ id: 'file_1', name: 'salaries.xlsx' });
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockRejectedValue(forbidden());

    const result = await createWorkspaceRuntime().getFileDetail({ id: 'file_1' });

    expect(result.success).toBe(false);
    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws_team' }),
      ['file_1'],
      expect.objectContaining({ resolveUsableKnowledgeBaseIds: expect.any(Function) }),
    );
    expect(mocks.getFileAccessUrl).not.toHaveBeenCalled();
  });

  it('leaves files of unmounted restricted knowledge bases out of the file list', async () => {
    mocks.getRestrictedKnowledgeBaseIds.mockResolvedValue(['kb_hr', 'kb_finance']);
    mocks.getAgentAssignedKnowledge.mockResolvedValue({
      files: [],
      knowledgeBases: [{ enabled: true, id: 'kb_finance' }],
    });
    mocks.getKnowledgeBaseIdsMountedByBrowsers.mockResolvedValue(['kb_finance']);

    await createWorkspaceRuntime().listFiles({});

    expect(mocks.queryKnowledgeItems).toHaveBeenCalledWith(
      expect.objectContaining({ excludeKnowledgeBaseIds: ['kb_hr'] }),
    );
  });
});
