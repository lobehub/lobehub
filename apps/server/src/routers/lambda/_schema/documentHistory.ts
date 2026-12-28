import type { DocumentSizeInfo } from '@lobechat/types';
import { z } from 'zod';

/**
 * Transport backstop for document markdown, in UTF-16 code units. The plan limit
 * is enforced in the service; this only bounds what the router will parse.
 */
export const DOCUMENT_CONTENT_MAX_LENGTH = 10_000_000;

/** Transport backstop for serialized editor state, which is larger than its markdown. */
export const DOCUMENT_EDITOR_DATA_MAX_LENGTH = 50_000_000;

export const documentHistorySaveSourceSchema = z.enum([
  'autosave',
  'manual',
  'restore',
  'system',
  'llm_call',
]);

export const listDocumentHistoryInputSchema = z
  .object({
    beforeId: z.string().optional(),
    beforeSavedAt: z.string().datetime().optional(),
    documentId: z.string(),
    includeCurrent: z.boolean().optional(),
    limit: z.number().int().min(1).optional(),
  })
  .refine(
    (data) => (!data.beforeId && !data.beforeSavedAt) || (!!data.beforeId && !!data.beforeSavedAt),
    {
      message: 'beforeId and beforeSavedAt must be provided together',
      path: ['beforeSavedAt'],
    },
  );

export const getDocumentHistoryItemInputSchema = z.object({
  documentId: z.string(),
  historyId: z.string(),
});

export const compareDocumentHistoryItemsInputSchema = z.object({
  documentId: z.string(),
  fromHistoryId: z.string(),
  toHistoryId: z.string(),
});

export const updateDocumentInputSchema = z.object({
  breakAutosaveWindow: z.boolean().optional(),
  content: z.string().max(DOCUMENT_CONTENT_MAX_LENGTH).optional(),
  editorData: z.string().max(DOCUMENT_EDITOR_DATA_MAX_LENGTH).optional(),
  /**
   * Optimistic-concurrency predicate: when set, the save succeeds only if the
   * stored row's `updatedAt` still equals this value (compared atomically
   * inside the update transaction), otherwise it fails with CONFLICT. Used by
   * the client's CONFLICT recovery so a retried payload can never overwrite a
   * version it has not seen.
   */
  expectedUpdatedAt: z.date().optional(),
  fileType: z.string().optional(),
  id: z.string(),
  lockOwnerId: z.string().optional(),
  metadata: z.record(z.string(), z.any()).optional(),
  parentId: z.string().nullish(),
  restoreFromHistoryId: z.string().optional(),
  saveSource: documentHistorySaveSourceSchema.optional(),
  title: z.string().optional(),
});

export const saveDocumentHistoryInputSchema = z.object({
  documentId: z.string(),
  editorData: z.string().max(DOCUMENT_EDITOR_DATA_MAX_LENGTH),
  lockOwnerId: z.string().optional(),
  saveSource: documentHistorySaveSourceSchema,
});

export interface DocumentHistoryListItem {
  agentId?: string | null;
  editorIds?: string[] | null;
  id: string;
  isCurrent: boolean;
  savedAt: string;
  saveSource: DocumentHistorySaveSource;
  userId: string;
}

export interface ListHistoryOutput {
  items: DocumentHistoryListItem[];
  nextBeforeId?: string;
  nextBeforeSavedAt?: string;
}

export interface GetHistoryItemOutput {
  editorData: Record<string, any> | null;
  id: string;
  isCurrent: boolean;
  savedAt: string;
  saveSource: DocumentHistorySaveSource;
}

export interface CompareHistoryItemState {
  editorData: Record<string, any> | null;
  id: string;
  isCurrent: boolean;
  savedAt: string;
  saveSource: DocumentHistorySaveSource;
}

export interface CompareHistoryItemsOutput {
  from: CompareHistoryItemState;
  to: CompareHistoryItemState;
}

export interface UpdateDocumentOutput {
  historyAppended: boolean;
  id: string;
  savedAt?: string;
  /** The stored body's size against its per-document limit; absent from older servers. */
  size?: DocumentSizeInfo;
  updatedAt: string;
}

export interface SaveDocumentHistoryInput {
  documentId: string;
  editorData: string;
  /** Edit-session id proving the client still holds the workspace page lease. */
  lockOwnerId?: string;
  saveSource: DocumentHistorySaveSource;
}

export interface SaveDocumentHistoryOutput {
  savedAt: string;
}

export interface ListHistoryInput {
  beforeId?: string;
  beforeSavedAt?: string;
  documentId: string;
  includeCurrent?: boolean;
  limit?: number;
}

export interface GetHistoryItemInput {
  documentId: string;
  historyId: string;
}

export interface CompareHistoryItemsInput {
  documentId: string;
  fromHistoryId: string;
  toHistoryId: string;
}

export interface UpdateDocumentInput {
  breakAutosaveWindow?: boolean;
  content?: string;
  editorData?: string;
  /** See `updateDocumentInputSchema.expectedUpdatedAt` — atomic version predicate. */
  expectedUpdatedAt?: Date;
  fileType?: string;
  id: string;
  lockOwnerId?: string;
  metadata?: Record<string, any>;
  parentId?: string | null;
  restoreFromHistoryId?: string;
  saveSource?: DocumentHistorySaveSource;
  title?: string;
}

export interface DocumentHistoryRouterService {
  compareDocumentHistoryItems: (
    params: CompareHistoryItemsInput,
  ) => Promise<CompareHistoryItemsOutput>;
  getDocumentHistoryItem: (params: GetHistoryItemInput) => Promise<GetHistoryItemOutput>;
  listDocumentHistory: (params: ListHistoryInput) => Promise<ListHistoryOutput>;
  saveDocumentHistory: (params: SaveDocumentHistoryInput) => Promise<SaveDocumentHistoryOutput>;
  updateDocument: (
    id: string,
    params: Omit<UpdateDocumentInput, 'id'>,
  ) => Promise<UpdateDocumentOutput>;
}

export type DocumentHistorySaveSource = z.infer<typeof documentHistorySaveSourceSchema>;
