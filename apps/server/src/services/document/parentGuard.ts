import { CUSTOM_FOLDER_FILE_TYPE } from '@lobechat/const';
import type { DocumentItem } from '@lobechat/database/schemas';
import { TRPCError } from '@trpc/server';

import type { DocumentModel } from '@/database/models/document';

/**
 * Why a parent assignment was refused. Each one is a state a bare
 * `parent_id REFERENCES documents(id)` accepts: a row naming itself, a row in
 * another library, a leaf holding children, and an ancestor that closes a loop.
 * All four detach the subtree from the library root, where the tree UI renders
 * nothing and the library reads as if the import never ran.
 */
export type DocumentParentRejection =
  | 'DOCUMENT_PARENT_CYCLE'
  | 'DOCUMENT_PARENT_NOT_FOUND'
  | 'DOCUMENT_PARENT_NOT_FOLDER'
  | 'DOCUMENT_PARENT_OUTSIDE_KNOWLEDGE_BASE'
  | 'DOCUMENT_PARENT_SELF';

// A function declaration, not an arrow: TS only narrows on a `never` call
// (`if (!parent) rejectParent(...)`) when the callee is explicitly typed.
function rejectParent(code: DocumentParentRejection, parentId: string): never {
  throw new TRPCError({
    cause: { data: { code, parentId } },
    code: 'BAD_REQUEST',
    message: code,
  });
}

export interface DocumentParentInput {
  /** The row being written. Absent on create, where the insert assigns the id. */
  documentId?: string;
  /**
   * The row is the page derived from an uploaded file (`file_id` set, no
   * `knowledge_base_id`). Its library membership lives on the file
   * (`knowledge_base_files`), not on the row, so the library and folder rules
   * cannot be judged from the document alone; the self and cycle rules still
   * apply because they are what strands a subtree.
   */
  fileBacked?: boolean;
  /** Library the child belongs to. Absent for a standalone page tree. */
  knowledgeBaseId?: string | null;
  parentId: string;
}

/**
 * Check the parent a document write is about to point at, before anything is
 * persisted, and return it. Every create / update / move path funnels through
 * this so the rule cannot drift per caller (tRPC, public API, agent tools, CLI).
 *
 * The parent must exist in the caller's scope, live in the same library, be a
 * folder when the child is filed in a library, differ from the child, and not
 * sit under it. Standalone pages nest under pages, so the folder rule is scoped
 * to library rows. A file-backed page without a library of its own is only held
 * to the self and cycle rules (see `fileBacked`).
 */
export const assertValidDocumentParent = async (
  documentModel: DocumentModel,
  { documentId, fileBacked, knowledgeBaseId, parentId }: DocumentParentInput,
): Promise<DocumentItem> => {
  if (documentId && documentId === parentId) {
    rejectParent('DOCUMENT_PARENT_SELF', parentId);
  }

  const parent = await documentModel.findById(parentId);
  if (!parent) rejectParent('DOCUMENT_PARENT_NOT_FOUND', parentId);

  const libraryUnknown = fileBacked && !knowledgeBaseId;
  if (!libraryUnknown && (parent.knowledgeBaseId ?? null) !== (knowledgeBaseId ?? null)) {
    rejectParent('DOCUMENT_PARENT_OUTSIDE_KNOWLEDGE_BASE', parentId);
  }

  if (knowledgeBaseId && parent.fileType !== CUSTOM_FOLDER_FILE_TYPE) {
    rejectParent('DOCUMENT_PARENT_NOT_FOLDER', parentId);
  }

  if (documentId && (await documentModel.isAncestorOf(documentId, parentId))) {
    rejectParent('DOCUMENT_PARENT_CYCLE', parentId);
  }

  return parent;
};

/**
 * The file-side counterpart: `file.updateFile` copies a file's new parent onto
 * the document row(s) backed by it (`DocumentModel.syncFromFile`), and the
 * library tree is read from those rows. Filing a file under its own page, or
 * under anything below that page, writes the same self-reference or loop the
 * document write path refuses — this runs the same two rules on that path.
 */
export const assertValidFileParent = async (
  documentModel: DocumentModel,
  { fileId, parent }: { fileId: string; parent: Pick<DocumentItem, 'fileId' | 'id'> },
): Promise<void> => {
  if (parent.fileId === fileId) rejectParent('DOCUMENT_PARENT_SELF', parent.id);

  if (await documentModel.isFileOnParentChain(fileId, parent.id)) {
    rejectParent('DOCUMENT_PARENT_CYCLE', parent.id);
  }
};
