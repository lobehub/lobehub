import type { KnowledgeBaseExecutionRuntime } from '@lobechat/builtin-tool-knowledge-base/executionRuntime';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { resolveConversationDocumentScope } from '@/server/services/agentDocuments/conversationScope';

import type { ToolExecutionContext } from '../types';

type RuntimeServices = ConstructorParameters<typeof KnowledgeBaseExecutionRuntime>;
type RagService = RuntimeServices[0];
type KnowledgeBaseService = NonNullable<RuntimeServices[1]>;
type DocumentService = NonNullable<RuntimeServices[2]>;
type FileService = NonNullable<RuntimeServices[3]>;

export interface PrivateDocuments {
  /** Whether deleting this library would take a private document with it. */
  inLibrary: (knowledgeBaseId: string) => Promise<boolean>;
  /** Which of these document or file ids the conversation must not learn about. */
  list: (ids: string[]) => Promise<string[]>;
}

/**
 * The documents this run must keep to itself, or `undefined` where it may use them all. Every
 * tool that takes a document or file id outside the agent's own document queries asks here.
 */
export const resolvePrivateDocuments = (
  context: ToolExecutionContext,
): PrivateDocuments | undefined => {
  const { agentId, serverDB, userId, workspaceId } = context;
  const scope = resolveConversationDocumentScope(context);
  if (!serverDB || !userId || scope.type !== 'ordinary' || !scope.excludePrivate) return undefined;

  const model = new AgentDocumentModel(serverDB, userId, workspaceId);
  return {
    inLibrary: (knowledgeBaseId) => model.hasPrivateDocumentsInLibrary(knowledgeBaseId),
    list: (ids) => model.listPrivateDocumentIds(ids, agentId),
  };
};

/** Reads text by id, answering for a private document as if it did not exist. */
export const withoutPrivateContents =
  (
    getFileContents: RagService['getFileContents'],
    privateDocuments: PrivateDocuments,
  ): RagService['getFileContents'] =>
  async (ids, signal) => {
    const hidden = new Set(await privateDocuments.list(ids));
    const visibleIds = ids.filter((id) => !hidden.has(id));
    const contents = visibleIds.length > 0 ? await getFileContents(visibleIds, signal) : [];
    return [
      ...contents,
      ...[...hidden].map((id) => ({
        content: '',
        error: 'Document not found',
        fileId: id,
        filename: `Unknown document ${id}`,
      })),
    ];
  };

export interface KnowledgeServices {
  document: DocumentService;
  file: FileService;
  knowledgeBase: KnowledgeBaseService;
  rag: RagService;
}

/**
 * Keep the agent's `private` documents out of the knowledge base tools.
 *
 * Use when:
 * - The run answers in a conversation other people can see. These tools reach a document by its
 *   library or file id, past the agent's own document queries, so the rule those queries apply
 *   has to be applied to the results here.
 *
 * Returns:
 * - The same services. A private document is absent from lists and searches, and every operation
 *   that names one answers as if it did not exist.
 */
export const hidePrivateDocuments = (
  { document, file, knowledgeBase, rag }: KnowledgeServices,
  privateDocuments: PrivateDocuments,
): KnowledgeServices => {
  const listPrivateIds = privateDocuments.list;
  const isPrivate = async (id: string) => (await listPrivateIds([id])).length > 0;

  const visibleOnly = async <T>(items: T[], idOf: (item: T) => string | null | undefined) => {
    const ids = items.map(idOf).filter((id): id is string => !!id);
    if (ids.length === 0) return items;
    const hidden = new Set(await listPrivateIds(ids));
    return items.filter((item) => !hidden.has(idOf(item) ?? ''));
  };

  const assertNonePrivate = async (ids: string[]) => {
    const [id] = await listPrivateIds(ids);
    if (id) throw new Error(`"${id}" not found.`);
  };

  return {
    document: {
      ...document,
      getDocumentById: async (id) =>
        (await isPrivate(id)) ? undefined : document.getDocumentById(id),
      updateDocument: async (params) => {
        await assertNonePrivate([params.id]);
        return document.updateDocument(params);
      },
    },
    file: {
      ...file,
      getFileItemById: async (id) => ((await isPrivate(id)) ? undefined : file.getFileItemById(id)),
      getKnowledgeItems: async (params) => {
        const result = await file.getKnowledgeItems(params);
        return { ...result, items: await visibleOnly(result.items, ({ id }) => id) };
      },
    },
    knowledgeBase: {
      ...knowledgeBase,
      addFilesToKnowledgeBase: async (knowledgeBaseId, ids) => {
        await assertNonePrivate(ids);
        return knowledgeBase.addFilesToKnowledgeBase(knowledgeBaseId, ids);
      },
      getKnowledgeItems: async (params) => {
        const result = await knowledgeBase.getKnowledgeItems(params);
        return { ...result, items: await visibleOnly(result.items, ({ id }) => id) };
      },
      // Deleting a library also deletes the files only it holds, whoever may see them.
      removeKnowledgeBase: async (id) => {
        if (await privateDocuments.inLibrary(id))
          throw new Error(
            `Knowledge base "${id}" cannot be deleted from this conversation: it contains documents that are not available here. The owner can delete it in LobeHub.`,
          );
        return knowledgeBase.removeKnowledgeBase(id);
      },
      removeFilesFromKnowledgeBase: async (knowledgeBaseId, ids) => {
        await assertNonePrivate(ids);
        return knowledgeBase.removeFilesFromKnowledgeBase(knowledgeBaseId, ids);
      },
    },
    rag: {
      getFileContents: withoutPrivateContents(rag.getFileContents, privateDocuments),
      semanticSearchForChat: async (params, signal) => {
        const result = await rag.semanticSearchForChat(params, signal);
        const [chunks, documents, fileResults] = await Promise.all([
          visibleOnly(result.chunks, ({ fileId }) => fileId),
          visibleOnly(result.documents ?? [], ({ documentId }) => documentId),
          visibleOnly(result.fileResults, ({ fileId }) => fileId),
        ]);
        return { ...result, chunks, documents, fileResults };
      },
    },
  };
};
