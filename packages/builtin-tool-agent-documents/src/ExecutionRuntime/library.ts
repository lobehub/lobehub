import type {
  KnowledgeBaseExecutionRuntime,
  KnowledgeBaseRuntimeWording,
} from '@lobechat/builtin-tool-knowledge-base/executionRuntime';
import { formatCreateDocumentResult, formatMoveDocumentsResult } from '@lobechat/prompts';
import type { BuiltinServerRuntimeOutput } from '@lobechat/types';

import type { LibraryCreateDocumentArgs, LibraryListDocumentsArgs } from '../library/types';
import type {
  MoveDocumentResultItem,
  MoveDocumentsArgs,
  ReadDocumentArgs,
  RenameDocumentArgs,
  ReplaceDocumentContentArgs,
} from '../types';
import type {
  AgentDocumentOperationContext,
  AgentDocumentsRuntimeOptions,
  AgentDocumentsRuntimeService,
  AgentDocumentTargetApi,
} from './index';
import { AgentDocumentsExecutionRuntime } from './index';

type KnowledgeRuntime = Pick<
  KnowledgeBaseExecutionRuntime,
  | 'addFiles'
  | 'createDocument'
  | 'createKnowledgeBase'
  | 'deleteKnowledgeBase'
  | 'getFileDetail'
  | 'listFiles'
  | 'listKnowledgeBases'
  | 'readKnowledge'
  | 'removeFiles'
  | 'searchKnowledgeBase'
  | 'updateDocument'
  | 'viewKnowledgeBase'
>;

/** Knowledge-base results name the APIs of the merged tool. */
export const LIBRARY_RUNTIME_WORDING: KnowledgeBaseRuntimeWording = {
  browse: 'listKnowledgeBases / listDocuments',
  read: { apiName: 'readDocument', call: (id) => `id="${id}"` },
};

export interface LibraryRuntimeOptions extends AgentDocumentsRuntimeOptions {
  /** The link that opens a document inside its knowledge base, for the agent to pass on. */
  getLibraryDocumentUrl?: (params: {
    documentId: string;
    knowledgeBaseId: string;
  }) => Promise<string | undefined> | string | undefined;
  /**
   * Whether a document this agent cannot read as its own may be looked up in the other knowledge
   * bases. `false` for one that was deleted from the agent or turned off for it, so that the merged
   * tool cannot read back what was taken away. Required, because the knowledge-base read only
   * refuses what was taken away from every agent.
   */
  isReadableElsewhere: (params: { agentId: string; id: string }) => Promise<boolean>;
}

const isDocumentId = (id: string) => id.startsWith('docs_');
const isFileId = (id: string) => id.startsWith('file_');

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Why an API that works on the agent's own library refuses a document of another one. */
const OWN_LIBRARY_ONLY: Partial<Record<AgentDocumentTargetApi, string>> = {
  copyDocument: 'Read it with readDocument and save the copy with createDocument.',
  modifyNodes: 'Read it with readDocument and send the complete text with replaceDocumentContent.',
  removeDocument:
    'removeFiles takes it out of its knowledge base; deleting it for good is up to the user.',
  updateLoadRule: 'Load rules only exist for documents in your own library.',
};

/**
 * The documents runtime reaching every library. The agent's own library is tried first and behaves
 * exactly as before; an ID it does not hold goes to the knowledge-base runtime, which applies the
 * same access checks as the knowledge-base tool.
 */
export class LibraryExecutionRuntime extends AgentDocumentsExecutionRuntime {
  constructor(
    service: AgentDocumentsRuntimeService,
    private createKnowledge: () => KnowledgeRuntime,
    private libraryOptions: LibraryRuntimeOptions,
  ) {
    super(service, libraryOptions);
  }

  private knowledgeRuntime?: KnowledgeRuntime;

  /**
   * Created on first use: it needs file storage, which a deployment may not have, and the agent's
   * own documents must keep working there.
   */
  private get knowledge(): KnowledgeRuntime {
    return (this.knowledgeRuntime ??= this.createKnowledge());
  }

  // ---- What the knowledge-base tool did on its own ----

  addFiles: KnowledgeRuntime['addFiles'] = async (args) => this.knowledge.addFiles(args);
  createKnowledgeBase: KnowledgeRuntime['createKnowledgeBase'] = async (args) =>
    this.knowledge.createKnowledgeBase(args);
  deleteKnowledgeBase: KnowledgeRuntime['deleteKnowledgeBase'] = async (args) =>
    this.knowledge.deleteKnowledgeBase(args);
  getFileDetail: KnowledgeRuntime['getFileDetail'] = async (args) =>
    this.knowledge.getFileDetail(args);
  listFiles: KnowledgeRuntime['listFiles'] = async (args) => this.knowledge.listFiles(args);
  listKnowledgeBases: KnowledgeRuntime['listKnowledgeBases'] = async () =>
    this.knowledge.listKnowledgeBases();
  removeFiles: KnowledgeRuntime['removeFiles'] = async (args) => this.knowledge.removeFiles(args);
  searchKnowledgeBase: KnowledgeRuntime['searchKnowledgeBase'] = async (args, options) =>
    this.knowledge.searchKnowledgeBase(args, options);

  // ---- One API for every library ----

  override async listDocuments(
    { knowledgeBaseId, ...args }: LibraryListDocumentsArgs,
    context?: AgentDocumentOperationContext,
  ): Promise<BuiltinServerRuntimeOutput> {
    const id = text(knowledgeBaseId);
    if (!id) return super.listDocuments(args, context);

    const result = await this.knowledge.viewKnowledgeBase({
      id,
      limit: args.limit,
      offset: args.offset,
      parentId: text(args.parentId),
      titleContains: text(args.titleContains),
    });
    if (!result.success) return result;

    const { files = [] } = (result.state ?? {}) as {
      files?: { fileType: string; id: string; name: string }[];
    };
    const url = await this.linkInto(id, '{docs_ ID}');
    return {
      ...result,
      ...(url && { content: `${result.content}\n\nLink to a document listed here: ${url}` }),
      // The card of listDocuments, with the rows of the knowledge base.
      state: {
        documents: files.map(({ id, name }) => ({ filename: name, id, title: name })),
        knowledgeBaseId: id,
      },
    };
  }

  override async createDocument(
    { knowledgeBaseId, ...args }: LibraryCreateDocumentArgs,
    context?: AgentDocumentOperationContext,
  ): Promise<BuiltinServerRuntimeOutput> {
    const id = text(knowledgeBaseId);
    if (!id) return super.createDocument(args, context);

    const result = await this.knowledge.createDocument(
      {
        content: args.content,
        knowledgeBaseId: id,
        parentId: text(args.parentId),
        title: args.title,
      },
      { agentId: this.resolveAgentId(context) },
    );
    const documentId = (result.state as { id?: string } | undefined)?.id;

    if (!result.success) return result;

    const url = await this.linkInto(id, documentId);
    return {
      ...result,
      ...(documentId &&
        url && {
          content: formatCreateDocumentResult({ id: documentId, title: args.title, url }),
        }),
      // `agentId` is what registers a document as this agent's output; this one is the library's.
      state: { documentId, knowledgeBaseId: id },
    };
  }

  override async moveDocuments(
    args: MoveDocumentsArgs,
    context?: AgentDocumentOperationContext,
  ): Promise<BuiltinServerRuntimeOutput> {
    const agentId = this.resolveAgentId(context);
    const parentId = text(args.parentId);
    if (!agentId || !parentId || !isDocumentId(parentId) || !Array.isArray(args.ids))
      return super.moveDocuments(args, context);
    if (await this.service.readDocument({ agentId, id: parentId }))
      return super.moveDocuments(args, context);
    if (!(await this.isReadableElsewhere(agentId, parentId)))
      return super.moveDocuments(args, context);

    // The cards look titles up in the agent's own library, so these have to come with the result.
    let parentTitle: string | undefined;
    const results: MoveDocumentResultItem[] = [];
    for (const id of new Set(args.ids.filter((id) => text(id)))) {
      const blocked = this.pageWriteBlocked('moveDocuments', id, context);
      const result = blocked ?? (await this.knowledge.updateDocument({ documentId: id, parentId }));
      const moved = (result.state ?? {}) as { parentTitle?: string; title?: string };
      parentTitle ??= moved.parentTitle;
      results.push(
        result.success
          ? { documentId: id, id, status: 'moved', title: moved.title }
          : { error: result.content, id, status: 'failed' },
      );
    }
    const failedCount = results.filter(({ status }) => status === 'failed').length;

    return {
      content: formatMoveDocumentsResult({ parentId, results }),
      state: {
        agentId,
        failedCount,
        movedCount: results.length - failedCount,
        parentId,
        parentTitle,
        results,
      },
      success: failedCount < results.length,
    };
  }

  protected override async documentNotFound(
    apiName: AgentDocumentTargetApi,
    args: { id: string },
    context?: AgentDocumentOperationContext,
    rawId = args.id,
  ): Promise<BuiltinServerRuntimeOutput> {
    const { id } = args;
    const agentId = this.resolveAgentId(context);

    if (apiName === 'readDocument' && isFileId(id)) return this.readElsewhere(args, rawId);
    if (!isDocumentId(id) || !agentId || !(await this.isReadableElsewhere(agentId, id)))
      return super.documentNotFound(apiName, args, context, rawId);

    switch (apiName) {
      case 'readDocument': {
        return this.readElsewhere(args, rawId);
      }
      case 'renameDocument': {
        const { newTitle } = args as RenameDocumentArgs;
        return (
          this.pageWriteBlocked(apiName, id, context) ??
          this.updateElsewhere(id, { title: newTitle }, { newTitle, renamed: true })
        );
      }
      case 'replaceDocumentContent': {
        const { content } = args as ReplaceDocumentContentArgs;
        return (
          this.pageWriteBlocked(apiName, id, context) ??
          this.updateElsewhere(id, { content }, { updated: true })
        );
      }
      default: {
        return {
          content: `${apiName} works in your own library only, and "${id}" is not in it. ${OWN_LIBRARY_ONLY[apiName]}`,
          success: false,
        };
      }
    }
  }

  private isReadableElsewhere(agentId: string, id: string) {
    return this.libraryOptions.isReadableElsewhere({ agentId, id });
  }

  /**
   * The link to a document of another knowledge base. Every result about one carries it: without,
   * the model builds one after the links of the agent's own documents, and that page never loads.
   */
  private async linkInto(knowledgeBaseId?: string, documentId?: string) {
    if (!knowledgeBaseId || !documentId) return undefined;
    return this.libraryOptions.getLibraryDocumentUrl?.({ documentId, knowledgeBaseId });
  }

  /** The open page is edited through its editor, whichever library it is in. */
  private pageWriteBlocked(
    apiName: string,
    id: string,
    context?: AgentDocumentOperationContext,
  ): BuiltinServerRuntimeOutput | undefined {
    return this.getCurrentDocumentId(context) === id
      ? this.buildCurrentPageDocumentWriteBlockedResult(apiName)
      : undefined;
  }

  private async readElsewhere({ id, limit, offset }: ReadDocumentArgs, rawId = id) {
    const result = await this.knowledge.readKnowledge({ fileIds: [id], limit, offset });
    if (!result.success) return result;

    const [file] = ((result.state ?? {}) as { files?: { error?: string; filename: string }[] })
      .files ?? [undefined];
    if (!file || file.error)
      return { content: file?.error ?? `Document not found: ${id}`, success: false };

    return {
      content: result.content,
      // `library` tells the revoked-document filter that this read did not go through the agent's
      // own binding.
      state: {
        id,
        ...(rawId !== id && { requestedId: rawId }),
        source: 'library',
        title: file.filename,
      },
      success: true,
    };
  }

  private async updateElsewhere(
    id: string,
    change: { content?: string; title?: string },
    state: Record<string, unknown>,
  ): Promise<BuiltinServerRuntimeOutput> {
    const result = await this.knowledge.updateDocument({ documentId: id, ...change });
    if (!result.success) return result;

    const { knowledgeBaseId, title } = (result.state ?? {}) as {
      knowledgeBaseId?: string;
      title?: string;
    };
    const url = await this.linkInto(knowledgeBaseId, id);
    return {
      ...result,
      ...(url && { content: `${result.content} Link for the user: ${url}` }),
      state: { documentId: id, id, title, ...state },
    };
  }
}
