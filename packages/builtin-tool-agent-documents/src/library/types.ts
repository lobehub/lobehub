import {
  KnowledgeBaseApiName,
  KnowledgeBaseIdentifier,
} from '@lobechat/builtin-tool-knowledge-base';

import type { CreateDocumentArgs, ListDocumentsArgs } from '../types';
import { AgentDocumentsApiName, AgentDocumentsIdentifier } from '../types';

/**
 * What the documents tool takes over from the knowledge-base tool. Viewing a knowledge base,
 * reading from it and editing its documents have no API of their own here: `listDocuments`,
 * `readDocument`, `createDocument`, `renameDocument`, `replaceDocumentContent` and
 * `moveDocuments` reach every library.
 */
export const LibraryKnowledgeApiName = {
  addFiles: KnowledgeBaseApiName.addFiles,
  createKnowledgeBase: KnowledgeBaseApiName.createKnowledgeBase,
  deleteKnowledgeBase: KnowledgeBaseApiName.deleteKnowledgeBase,
  getFileDetail: KnowledgeBaseApiName.getFileDetail,
  listFiles: KnowledgeBaseApiName.listFiles,
  listKnowledgeBases: KnowledgeBaseApiName.listKnowledgeBases,
  removeFiles: KnowledgeBaseApiName.removeFiles,
  searchKnowledgeBase: KnowledgeBaseApiName.searchKnowledgeBase,
} as const;

/**
 * The tool whose settings govern a call. What the documents tool took over still follows the
 * switches the user set on the knowledge-base tool, the only place they are shown.
 */
export const resolveToolSettingsIdentifier = (identifier: string, apiName: string): string =>
  identifier === AgentDocumentsIdentifier && Object.hasOwn(LibraryKnowledgeApiName, apiName)
    ? KnowledgeBaseIdentifier
    : identifier;

/** Every API of the merged tool. */
export const LibraryApiName = { ...AgentDocumentsApiName, ...LibraryKnowledgeApiName } as const;

export interface LibraryListDocumentsArgs extends ListDocumentsArgs {
  /** List this knowledge base instead of the agent's own library. */
  knowledgeBaseId?: string;
}

export interface LibraryCreateDocumentArgs extends CreateDocumentArgs {
  /** Create the document in this knowledge base instead of the agent's own library. */
  knowledgeBaseId?: string;
}
