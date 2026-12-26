/**
 * Error code a document write carries when it would grow the document past the
 * per-document size limit plus its 10% grace. Sent as `errorData.code` on the
 * TRPC error so the editor, CLI and agent tools can recognize it.
 */
export const DOCUMENT_SIZE_LIMIT_EXCEEDED = 'DocumentSizeLimitExceeded';

/**
 * Where a document's body stands against its per-document size limit:
 * - `ok`: under 80% of the limit, or no limit;
 * - `warn`: at least 80% of the limit;
 * - `grace`: over the limit, up to 110% of it; writes still save;
 * - `blocked`: over 110% of the limit; a write that grows the body is refused,
 *   one that does not still saves.
 */
export type DocumentSizeState = 'ok' | 'warn' | 'grace' | 'blocked';

/** A document body's size against its limit, returned by every saving write. */
export interface DocumentSizeInfo {
  /** UTF-8 bytes of the serialized editor JSON (uncompressed). */
  bodyBytes: number;
  /** Per-document limit in bytes; `null` when unlimited. */
  limit: number | null;
  /** Plan the limit comes from, when the deployment has plans. */
  plan?: string;
  state: DocumentSizeState;
}

/** `errorData` of a write refused by the per-document size limit. */
export interface DocumentSizeLimitErrorData {
  /** UTF-8 bytes the body would have after the write. */
  bodyBytes: number;
  code: typeof DOCUMENT_SIZE_LIMIT_EXCEEDED;
  /** Per-document limit in bytes; the refusal starts past 110% of it. */
  limit: number;
  /** Plan the limit comes from, when the deployment has plans. */
  plan?: string;
}

/**
 * Error code a document creation carries when the caller has reached their
 * total authored document count limit. Sent as `errorData.code` on the TRPC
 * error so the UI, CLI and agent tools can recognize it.
 */
export const DOCUMENT_COUNT_LIMIT_EXCEEDED = 'DocumentCountLimitExceeded';

/**
 * Who asked for a document write. `system` writes (tool-result archives, copies,
 * migrations, generated reports) are never limited.
 */
export type DocumentWriteSource = 'agent' | 'system' | 'user';

/** `errorData` of a document creation refused by the total document count limit. */
export interface DocumentCountLimitErrorData {
  /** Current number of counted documents the caller already holds. */
  actual: number;
  code: typeof DOCUMENT_COUNT_LIMIT_EXCEEDED;
  limit: number;
  /** Plan the limit comes from, when the deployment has plans. */
  plan?: string;
}
