import type {
  AddFilesArgs,
  CreateKnowledgeBaseArgs,
  DeleteKnowledgeBaseArgs,
  GetFileDetailArgs,
  ListFilesArgs,
  RemoveFilesArgs,
  SearchKnowledgeBaseArgs,
} from '@lobechat/builtin-tool-knowledge-base';
import type { BuiltinToolContext, BuiltinToolResult } from '@lobechat/types';

import type { LibraryExecutionRuntime } from '../ExecutionRuntime/library';
import { LibraryApiName } from '../library/types';
import { AgentDocumentsExecutor } from './index';

/** The documents executor with the knowledge-base APIs of the merged tool. */
export class LibraryExecutor extends AgentDocumentsExecutor {
  protected override readonly apiEnum = LibraryApiName;

  constructor(private library: LibraryExecutionRuntime) {
    super(library);
  }

  addFiles = async (params: AddFilesArgs): Promise<BuiltinToolResult> =>
    this.library.addFiles(params);

  createKnowledgeBase = async (params: CreateKnowledgeBaseArgs): Promise<BuiltinToolResult> =>
    this.library.createKnowledgeBase(params);

  deleteKnowledgeBase = async (params: DeleteKnowledgeBaseArgs): Promise<BuiltinToolResult> =>
    this.library.deleteKnowledgeBase(params);

  getFileDetail = async (params: GetFileDetailArgs): Promise<BuiltinToolResult> =>
    this.library.getFileDetail(params);

  listFiles = async (params: ListFilesArgs): Promise<BuiltinToolResult> =>
    this.library.listFiles(params);

  listKnowledgeBases = async (): Promise<BuiltinToolResult> => this.library.listKnowledgeBases();

  removeFiles = async (params: RemoveFilesArgs): Promise<BuiltinToolResult> =>
    this.library.removeFiles(params);

  searchKnowledgeBase = async (
    params: SearchKnowledgeBaseArgs,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> =>
    this.library.searchKnowledgeBase(params, {
      agentId: ctx.agentId,
      messageId: ctx.messageId,
      signal: ctx.signal,
    });
}
