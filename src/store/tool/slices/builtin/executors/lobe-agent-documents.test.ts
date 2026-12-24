import { AgentDocumentsApiName } from '@lobechat/builtin-tool-agent-documents';
import type { BuiltinToolContext, ToolAfterCallContext } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invalidateSpy, getDocumentStoreStateSpy, listRevokedDocumentReads, readKnowledge } =
  vi.hoisted(() => ({
    listRevokedDocumentReads: vi.fn(),
    readKnowledge: vi.fn(),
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
vi.mock('@/services/rag', () => ({ ragService: {} }));
vi.mock('@/services/work', () => ({ workService: {} }));
vi.mock('@/store/agent', () => ({
  useAgentStore: { getState: () => ({ activeAgentId: 'agent-1' }) },
}));
vi.mock('@/store/agent/selectors', () => ({ agentSelectors: {} }));
vi.mock('@lobechat/builtin-tool-knowledge-base/client/executor', () => ({
  createClientKnowledgeBaseRuntime: () => ({ readKnowledge }),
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
});
