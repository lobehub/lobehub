import type { DocumentWriteSource } from '@lobechat/types';

export interface CheckDocumentSizeLimitParams {
  /** UTF-8 bytes of the serialized body after the write (uncompressed). */
  bodyBytes: number;
  /** Bytes before the write; `0` for a new document. */
  previousBytes: number;
  source: DocumentWriteSource;
  userId: string;
  workspaceId?: string | null;
}

export interface CheckDocumentSizeLimitResult {
  /** Per-document limit in bytes for this writer's plan; `null` when unlimited. */
  limit: number | null;
  /** Plan the limit comes from, shown to the user and the model. */
  plan?: string;
}

/**
 * The per-document size limit a write is measured against. The default never
 * limits; a deployment with plans overrides it (personal or workspace plan).
 * The caller turns the limit into a state and decides whether to refuse.
 */
export const checkDocumentSizeLimit = async (
  _params: CheckDocumentSizeLimitParams,
): Promise<CheckDocumentSizeLimitResult> => ({ limit: null });
