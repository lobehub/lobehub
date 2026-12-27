import { AUTHORED_DOCUMENT_SOURCE_TYPES, isCountedAuthoredDocumentFileType } from '@lobechat/const';
import {
  DOCUMENT_CHAR_LIMIT_EXCEEDED,
  DOCUMENT_COUNT_LIMIT_EXCEEDED,
  type DocumentCharLimitErrorData,
  type DocumentCountLimitErrorData,
  type DocumentWriteSource,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { checkDocumentCountLimit } from '@/business/server/document/countLimit';
import { checkDocumentCharLimit } from '@/business/server/document/writeLimit';

export interface AssertDocumentWriteWithinLimitParams {
  /** Length of the document after the write, in UTF-16 code units. */
  charCount: number;
  /** Length before the write; `0` for a new document. */
  previousCharCount?: number;
  /** Defaults to `user`; pass `system` for writes the user did not ask for. */
  source?: DocumentWriteSource;
  userId: string;
  workspaceId?: string | null;
}

export interface AssertDocumentCreateWithinCountLimitParams {
  /** Number of new authored documents being created; defaults to `1`. */
  addingCount?: number;
  /** File type of the document being created; folders and internal runtime types are skipped. */
  fileType?: string;
  /** Lazy reader of the caller's current authored document count. */
  getCurrentCount: () => Promise<number>;
  /** Defaults to `user`; pass `system` for writes the user did not ask for. */
  source?: DocumentWriteSource;
  /** Source type of the row; only `'api'` and `'topic'` authored documents count against the cap. */
  sourceType?: string;
  userId: string;
  workspaceId?: string | null;
}

export interface AssertPersonalDocumentTransferWithinCountLimitParams {
  /** Lazy count of authored documents moving or cloning into personal scope. */
  getAddingCount: () => Promise<number>;
  /** Lazy count of authored documents already in the target user's personal scope. */
  getCurrentCount: () => Promise<number>;
  targetUserId: string;
  targetWorkspaceId: string | null;
}

/**
 * Message for a refused write. The agent runtime passes only the message to the
 * model, so it carries the numbers and what to do instead. Numbers stay plain
 * digits: tool error classification treats a 3-digit 4xx/5xx token as an HTTP
 * status.
 */
export const formatDocumentCharLimitMessage = ({
  actual,
  limit,
  plan,
}: Omit<DocumentCharLimitErrorData, 'code'>) =>
  `Document is too long: ${actual} characters, over the ${limit}-character limit per document` +
  `${plan ? ` on the current plan (${plan})` : ''}. ` +
  'Split the content into several documents or shorten it.';

/**
 * Message for a refused document creation when the caller's total document cap
 * is reached. Guides agent tools to reply directly in chat or update an
 * existing document instead of retrying in a loop.
 */
export const formatDocumentCountLimitMessage = ({
  actual,
  limit,
  plan,
}: Omit<DocumentCountLimitErrorData, 'code'>) =>
  `Document limit reached: ${actual} of ${limit} documents used` +
  `${plan ? ` on the current plan (${plan})` : ''}. ` +
  'Reply directly in the conversation, update an existing document, or ask the user to delete unused documents or upgrade their plan.';

/**
 * Refuses a write that would leave a document longer than the caller's
 * per-document character limit. A write that does not make the document longer
 * always passes, so a document already over the limit stays editable.
 */
export const assertDocumentWriteWithinLimit = async ({
  charCount,
  previousCharCount = 0,
  source = 'user',
  userId,
  workspaceId,
}: AssertDocumentWriteWithinLimitParams): Promise<void> => {
  if (source === 'system' || charCount <= previousCharCount) return;

  const result = await checkDocumentCharLimit({ charCount, source, userId, workspaceId });
  if (result.allowed) return;

  const data: DocumentCharLimitErrorData = {
    actual: charCount,
    code: DOCUMENT_CHAR_LIMIT_EXCEEDED,
    limit: result.limit,
    plan: result.plan,
  };
  throw new TRPCError({
    cause: { data },
    code: 'BAD_REQUEST',
    message: formatDocumentCharLimitMessage(data),
  });
};

/**
 * Refuses creating new authored documents when the caller has already reached
 * (or the batch would exceed) their total document count limit. Existing
 * documents over the limit stay readable and editable.
 */
export const assertDocumentCreateWithinCountLimit = async ({
  addingCount = 1,
  fileType,
  getCurrentCount,
  source = 'user',
  sourceType = 'api',
  userId,
  workspaceId,
}: AssertDocumentCreateWithinCountLimitParams): Promise<void> => {
  if (
    source === 'system' ||
    addingCount <= 0 ||
    !(AUTHORED_DOCUMENT_SOURCE_TYPES as readonly string[]).includes(sourceType) ||
    !isCountedAuthoredDocumentFileType(fileType)
  ) {
    return;
  }

  const result = await checkDocumentCountLimit({
    addingCount,
    getCurrentCount,
    source,
    userId,
    workspaceId,
  });
  if (result.allowed) return;

  const data: DocumentCountLimitErrorData = {
    actual: result.actual,
    code: DOCUMENT_COUNT_LIMIT_EXCEEDED,
    limit: result.limit,
    plan: result.plan,
  };
  throw new TRPCError({
    cause: { data },
    code: 'BAD_REQUEST',
    message: formatDocumentCountLimitMessage(data),
  });
};

/**
 * Refuses moving or copying authored documents into personal scope
 * (`targetWorkspaceId === null`) when the incoming rows would exceed the target
 * user's personal document count limit. Workspace destinations are unrestricted.
 */
export const assertPersonalDocumentTransferWithinCountLimit = async ({
  getAddingCount,
  getCurrentCount,
  targetUserId,
  targetWorkspaceId,
}: AssertPersonalDocumentTransferWithinCountLimitParams): Promise<void> => {
  if (targetWorkspaceId !== null) return;

  const addingCount = await getAddingCount();
  if (addingCount <= 0) return;

  await assertDocumentCreateWithinCountLimit({
    addingCount,
    getCurrentCount,
    source: 'user',
    userId: targetUserId,
    workspaceId: null,
  });
};

/** Reads the refusal data of an error thrown by {@link assertDocumentWriteWithinLimit}. */
export const getDocumentCharLimitErrorData = (
  error: unknown,
): DocumentCharLimitErrorData | undefined => {
  if (!(error instanceof TRPCError)) return;
  const data = (error.cause as { data?: Partial<DocumentCharLimitErrorData> } | undefined)?.data;
  if (data?.code !== DOCUMENT_CHAR_LIMIT_EXCEEDED || typeof data.limit !== 'number') return;
  return data as DocumentCharLimitErrorData;
};

/** Reads the refusal data of an error thrown by {@link assertDocumentCreateWithinCountLimit}. */
export const getDocumentCountLimitErrorData = (
  error: unknown,
): DocumentCountLimitErrorData | undefined => {
  if (!(error instanceof TRPCError)) return;
  const data = (error.cause as { data?: Partial<DocumentCountLimitErrorData> } | undefined)?.data;
  if (data?.code !== DOCUMENT_COUNT_LIMIT_EXCEEDED || typeof data.limit !== 'number') return;
  return data as DocumentCountLimitErrorData;
};
