import { AgentDocumentsApiName } from '@lobechat/builtin-tool-agent-documents';
import type { BuiltinToolContext, ToolAfterCallContext } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  invalidateSpy,
  getDocumentStoreStateSpy,
  listRevokedDocumentReads,
  readKnowledge,
  semanticSearchForChat,
} = vi.hoisted(() => ({
  listRevokedDocumentReads: vi.fn(),
  readKnowledge: vi.fn(),
  semanticSearchForChat: vi.fn(),
  getDocumentStoreStateSpy: vi.fn(),
  invalidateSpy: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/document/invalidation', () => ({
  invalidateDocumentMutation: invalidateSpy,
}));
vi.mock('@/store/document', () => ({
  getDocumentStoreState: getDocumentStoreStateSpy,
}));
vi.mock('@/services/agentDocument', () => ({
  agentDocumentService: { listRevokedDocumentReads, readDocument: async () => undefined },
}));
vi.mock('@/services/rag', () => ({ ragService: { semanticSearchForChat } }));
vi.mock('@/services/work', () => ({ workService: {} }));
vi.mock('@/store/agent', () => ({
  useAgentStore: {
    getState: () => ({
      activeAgentId: 'agent-1',
      agentMap: {
        'agent-1': { knowledgeBases: [{ enabled: true, id: 'kb_1' }] },
        'agent-2': {
          knowledgeBases: [
            { enabled: true, id: 'kb_2' },
            { enabled: false, id: 'kb_off' },
          ],
        },
      },
    }),
  },
}));
vi.mock('@lobechat/builtin-tool-knowledge-base/client/executor', () => ({
  createClientKnowledgeBaseRuntime: (options: any) => ({
    readKnowledge,
    searchKnowledgeBase: async (args: any, { agentId, signal }: any) =>
      options.semanticSearchForChat({ ...args, agentId }, signal),
  }),
}));
vi.mock('@/store/electron', () => ({ useElectronStore: { getState: () => ({}) } }));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  getActiveWorkspaceSlug: () => undefined,
}));

const afterCall = (apiName: string, documentId: string): ToolAfterCallContext =>
  ({
    apiName,
    identifier: 'lobe-agent-documents',
    params: {},
    result: { state: { documentId }, success: true },
    toolCallId: 'call_1',
  }) as ToolAfterCallContext;

describe('agentDocumentsExecutor host invalidation', () => {
  beforeEach(() => {
    invalidateSpy.mockClear();
    getDocumentStoreStateSpy.mockClear();
  });

  it('revalidates the editor key after a content write instead of touching the document store', async () => {
    const { agentDocumentsExecutor } = await import('./lobe-agent-documents');

    await agentDocumentsExecutor.onAfterCall!(
      afterCall(AgentDocumentsApiName.replaceDocumentContent, 'doc-1'),
    );

    expect(invalidateSpy).toHaveBeenCalledWith({
      agentId: 'agent-1',
      cause: 'agent-document',
      documentId: 'doc-1',
    });
    expect(getDocumentStoreStateSpy).not.toHaveBeenCalled();
  });

  it('does not revalidate the editor key of a removed document', async () => {
    const { agentDocumentsExecutor } = await import('./lobe-agent-documents');

    await agentDocumentsExecutor.onAfterCall!(
      afterCall(AgentDocumentsApiName.removeDocument, 'doc-1'),
    );

    expect(invalidateSpy).toHaveBeenCalledWith({
      agentId: 'agent-1',
      cause: 'agent-document',
      documentId: undefined,
    });
  });
});

describe('agentDocumentsExecutor reading from the other knowledge bases', () => {
  const read = async (id: string) => {
    const { agentDocumentsExecutor } = await import('./lobe-agent-documents');
    return agentDocumentsExecutor.invoke(AgentDocumentsApiName.readDocument, { id }, {
      agentId: 'agent-1',
      messageId: 'msg_1',
    } as BuiltinToolContext);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    readKnowledge.mockResolvedValue({
      content: 'body',
      state: { files: [{ filename: 'Plan' }] },
      success: true,
    });
  });

  it('does not read back a document taken away from this agent that another one still has', async () => {
    listRevokedDocumentReads.mockResolvedValue({
      agentDocumentReadIds: [],
      documentIds: ['docs_gone'],
    });

    expect(await read('docs_gone')).toMatchObject({ success: false });
    expect(listRevokedDocumentReads).toHaveBeenCalledWith({
      agentId: 'agent-1',
      documentIds: ['docs_gone'],
    });
    expect(readKnowledge).not.toHaveBeenCalled();
  });

  it('reads a document of a knowledge base', async () => {
    listRevokedDocumentReads.mockResolvedValue({ agentDocumentReadIds: [], documentIds: [] });

    expect(await read('docs_team')).toMatchObject({ content: 'body', success: true });
  });

  it('searches the libraries of the agent that runs, not of the one that is open', async () => {
    const { agentDocumentsExecutor } = await import('./lobe-agent-documents');

    await agentDocumentsExecutor.invoke('searchKnowledgeBase', { query: 'churn' }, {
      agentId: 'agent-2',
      messageId: 'msg_1',
    } as BuiltinToolContext);

    expect(semanticSearchForChat.mock.calls[0][0]).toEqual({
      agentId: 'agent-2',
      knowledgeIds: ['kb_2'],
      query: 'churn',
    });
  });
});
