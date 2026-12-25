import type { KnowledgeBaseExecutionRuntime } from '@lobechat/builtin-tool-knowledge-base/executionRuntime';

type RuntimeServices = ConstructorParameters<typeof KnowledgeBaseExecutionRuntime>;
type RagService = RuntimeServices[0];
type KnowledgeBaseService = NonNullable<RuntimeServices[1]>;
type DocumentService = NonNullable<RuntimeServices[2]>;
type FileService = NonNullable<RuntimeServices[3]>;

/** Which of these document or file ids the conversation must not learn about. */
export type ListPrivateIds = (ids: string[]) => Promise<string[]>;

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
  listPrivateIds: ListPrivateIds,
): KnowledgeServices => {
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
      removeFilesFromKnowledgeBase: async (knowledgeBaseId, ids) => {
        await assertNonePrivate(ids);
        return knowledgeBase.removeFilesFromKnowledgeBase(knowledgeBaseId, ids);
      },
    },
    rag: {
      getFileContents: async (ids, signal) => {
        const hidden = new Set(await listPrivateIds(ids));
        const visibleIds = ids.filter((id) => !hidden.has(id));
        const contents = visibleIds.length > 0 ? await rag.getFileContents(visibleIds, signal) : [];
        return [
          ...contents,
          ...[...hidden].map((id) => ({
            content: '',
            error: 'Document not found',
            fileId: id,
            filename: `Unknown document ${id}`,
          })),
        ];
      },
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
