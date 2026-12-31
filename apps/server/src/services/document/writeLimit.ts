import { AUTHORED_DOCUMENT_SOURCE_TYPES, isCountedAuthoredDocumentFileType } from '@lobechat/const';
import {
  DOCUMENT_COUNT_LIMIT_EXCEEDED,
  DOCUMENT_SIZE_LIMIT_EXCEEDED,
  type DocumentCountLimitErrorData,
  type DocumentSizeInfo,
  type DocumentSizeLimitErrorData,
  type DocumentSizeState,
  type DocumentWriteSource,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { checkDocumentCountLimit } from '@/business/server/document/countLimit';
import { checkDocumentSizeLimit } from '@/business/server/document/writeLimit';

export interface AssertDocumentWriteWithinSizeLimitParams {
  /** UTF-8 bytes of the body after the write; see {@link documentBodyBytes}. */
  bodyBytes: number;
  /**
   * Length of the written content (Markdown) when the write carries it. With
   * {@link previousContentLength} it tells a page that grew from one whose
   * editor JSON only came back bigger; see {@link writeGrowsBody}.
   */
  contentLength?: number;
  /** Bytes before the write; `0` for a new document. */
  previousBytes?: number;
  /** Length of the stored content (Markdown) before the write. */
  previousContentLength?: number;
  /** Defaults to `user`; pass `system` for writes the user did not ask for. */
  source?: DocumentWriteSource;
  userId: string;
  workspaceId?: string | null;
}

/** A document body as a size check reads it. */
export interface MeasuredDocumentBody {
  content?: string | null;
  editorData?: unknown;
}

/**
 * UTF-8 bytes of a body as it is stored: the serialized editor JSON, the same
 * string `toStoredDocumentBody` stores, or the content of a body without editor
 * data (HTML pages, notebooks, plans, raw text). Pass `json` when the caller
 * already serialized the editor data, so it is not serialized twice.
 */
export const documentBodyBytes = (body?: MeasuredDocumentBody | null, json?: string): number => {
  if (json !== undefined) return Buffer.byteLength(json);
  if (body?.editorData != null) return Buffer.byteLength(JSON.stringify(body.editorData));
  return Buffer.byteLength(body?.content ?? '');
};

/**
 * Whether a write grows the body: its bytes grew and, when both lengths are
 * known, its content did too. The editor's plugins normalize a page when it
 * saves, so a page the user shortened can come back with bigger JSON (about
 * 4.5% on a first save); that is not growth. Past 10% more bytes the body grew
 * whatever the content says: normalization never adds that much, and a client
 * could otherwise send short content beside a large body.
 */
const writeGrowsBody = ({
  bodyBytes,
  contentLength,
  previousBytes,
  previousContentLength,
}: {
  bodyBytes: number;
  contentLength?: number;
  previousBytes: number;
  previousContentLength?: number;
}) => {
  if (bodyBytes <= previousBytes) return false;
  if (contentLength === undefined || previousContentLength === undefined) return true;
  if (bodyBytes * 10 > previousBytes * 11) return true;
  return contentLength > previousContentLength;
};

/** Where `bodyBytes` stands against `limit`; integer math, so 80% / 110% are exact. */
const documentSizeStateOf = (bodyBytes: number, limit: number | null): DocumentSizeState => {
  if (limit === null) return 'ok';
  if (bodyBytes * 10 > limit * 11) return 'blocked';
  if (bodyBytes > limit) return 'grace';
  if (bodyBytes * 5 >= limit * 4) return 'warn';
  return 'ok';
};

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
export const formatDocumentSizeLimitMessage = ({
  bodyBytes,
  limit,
  plan,
}: Omit<DocumentSizeLimitErrorData, 'code'>) =>
  `Document is too large: ${bodyBytes} bytes, over the ${limit}-byte limit per document` +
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
 * Measures a write against the caller's per-document size limit and returns
 * where the body stands, for the save response. Refuses (`BAD_REQUEST`,
 * {@link DOCUMENT_SIZE_LIMIT_EXCEEDED}) only a write that grows the body past
 * 110% of the limit ({@link writeGrowsBody}): a write that does not grow it always passes, so a document
 * already over stays editable and can be shrunk, and reports `blocked`. System
 * writes pass without asking the plan and report no limit.
 */
export const assertDocumentWriteWithinSizeLimit = async ({
  bodyBytes,
  contentLength,
  previousBytes = 0,
  previousContentLength,
  source = 'user',
  userId,
  workspaceId,
}: AssertDocumentWriteWithinSizeLimitParams): Promise<DocumentSizeInfo> => {
  if (source === 'system') return { bodyBytes, limit: null, state: 'ok' };

  const { limit, plan } = await checkDocumentSizeLimit({
    bodyBytes,
    previousBytes,
    source,
    userId,
    workspaceId,
  });
  const state = documentSizeStateOf(bodyBytes, limit);
  if (
    state !== 'blocked' ||
    limit === null ||
    !writeGrowsBody({ bodyBytes, contentLength, previousBytes, previousContentLength })
  ) {
    return { bodyBytes, limit, plan, state };
  }

  const data: DocumentSizeLimitErrorData = {
    bodyBytes,
    code: DOCUMENT_SIZE_LIMIT_EXCEEDED,
    limit,
    plan,
  };
  throw new TRPCError({
    cause: { data },
    code: 'BAD_REQUEST',
    message: formatDocumentSizeLimitMessage(data),
  });
};

/**
 * Where a stored body stands against its plan's per-document limit, without a
 * write to judge: a body past 110% reads `blocked`, the state that refuses growth.
 */
export const measureDocumentSize = async ({
  bodyBytes,
  userId,
  workspaceId,
}: {
  bodyBytes: number;
  userId: string;
  workspaceId?: string | null;
}): Promise<DocumentSizeInfo> => {
  const { limit, plan } = await checkDocumentSizeLimit({
    bodyBytes,
    previousBytes: bodyBytes,
    source: 'user',
    userId,
    workspaceId,
  });
  return { bodyBytes, limit, plan, state: documentSizeStateOf(bodyBytes, limit) };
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

/** Reads the refusal data of an error thrown by {@link assertDocumentWriteWithinSizeLimit}. */
export const getDocumentSizeLimitErrorData = (
  error: unknown,
): DocumentSizeLimitErrorData | undefined => {
  if (!(error instanceof TRPCError)) return;
  const data = (error.cause as { data?: Partial<DocumentSizeLimitErrorData> } | undefined)?.data;
  if (data?.code !== DOCUMENT_SIZE_LIMIT_EXCEEDED || typeof data.limit !== 'number') return;
  return data as DocumentSizeLimitErrorData;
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
