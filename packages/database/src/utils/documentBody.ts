import type { SQL } from 'drizzle-orm';
import { and, eq, exists, isNotNull, or } from 'drizzle-orm';

import { documentHistories, documents } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { idGenerator } from './idGenerator';

/**
 * Copies a body stored in object storage under `sourceKey` to the copy's own
 * prefix and returns the copy's key and size. The database package has no
 * object-storage access, so the server passes this in.
 */
export type CopyStoredDocumentBody = (
  sourceKey: string,
  targetDocumentId: string,
) => Promise<{ bodyBytes: number; bodyKey: string }>;

export interface DocumentBodyCopyOptions {
  copyStoredBody?: CopyStoredDocumentBody;
}

interface SourceBody {
  bodyKey?: string | null;
  editorData?: Record<string, any> | null;
}

/**
 * The body columns for a copy of `source`. A body in object storage is copied
 * under a freshly minted document id, returned as `id`, so the copy never
 * points into the source's prefix: deleting the source deletes that prefix.
 */
export const copiedDocumentBody = async (
  source: SourceBody,
  options?: DocumentBodyCopyOptions,
): Promise<{
  bodyBytes?: number;
  bodyKey?: string;
  editorData: Record<string, any> | null | undefined;
  id?: string;
}> => {
  if (!source.bodyKey) return { editorData: source.editorData };
  if (!options?.copyStoredBody) {
    throw new Error('Copying a document whose body is in object storage needs copyStoredBody');
  }

  const id = idGenerator('documents', 16);
  return { ...(await options.copyStoredBody(source.bodyKey, id)), editorData: null, id };
};

/**
 * The body columns for writing `editorData` inline. Clears any key the row had,
 * which would otherwise still be read in preference to a `NULL` body.
 */
export const inlineDocumentBody = (editorData: Record<string, any> | null) => ({
  bodyBytes: null,
  bodyKey: null,
  editorData,
});

/**
 * Removes the stored bodies of hard-deleted documents. The database package has
 * no object-storage access, so the server registers one at startup; without it
 * (scripts, tests) deletes release nothing. The sweeper must check that each
 * document is really gone before deleting its bodies.
 */
export type DocumentBodySweeper = (documentIds: string[]) => Promise<void>;

let documentBodySweeper: DocumentBodySweeper | undefined;

export const registerDocumentBodySweeper = (sweeper: DocumentBodySweeper | undefined) => {
  documentBodySweeper = sweeper;
};

/**
 * Ids of the documents matching `where` whose body, or one of whose versions,
 * is stored in object storage. Read before a delete whose cascade removes them.
 */
export const listStoredBodyDocumentIds = async (
  runner: LobeChatDatabase | Transaction,
  where: SQL | undefined,
): Promise<string[]> => {
  const rows = await runner
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        where,
        or(
          isNotNull(documents.bodyKey),
          exists(
            runner
              .select({ id: documentHistories.id })
              .from(documentHistories)
              .where(
                and(
                  eq(documentHistories.documentId, documents.id),
                  isNotNull(documentHistories.bodyKey),
                ),
              ),
          ),
        ),
      ),
    );
  return rows.map((row) => row.id);
};

/**
 * Hands the ids of documents a committed delete removed to the registered
 * sweeper. Call after the transaction commits; a failure is logged, never thrown,
 * since the rows are already gone.
 */
export const releaseDeletedDocumentBodies = async (documentIds: string[]) => {
  if (documentIds.length === 0 || !documentBodySweeper) return;
  try {
    await documentBodySweeper([...new Set(documentIds)]);
  } catch (error) {
    console.error('[DocumentBody] failed to release deleted document bodies:', error);
  }
};
