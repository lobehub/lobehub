import type { DocumentWriteSource } from '@lobechat/types';

export interface CheckDocumentCountLimitParams {
  /** Number of new authored documents this write wants to create; defaults to `1`. */
  addingCount?: number;
  /** Lazy reader of the caller's current authored document count, invoked only when a cap applies. */
  getCurrentCount: () => Promise<number>;
  source: DocumentWriteSource;
  userId: string;
  workspaceId?: string | null;
}

export type CheckDocumentCountLimitResult =
  | { allowed: true }
  | {
      actual: number;
      allowed: false;
      limit: number;
      /** Plan the limit comes from, shown to the user and the model. */
      plan?: string;
    };

/**
 * Decides whether the caller may create `addingCount` new authored documents.
 * The default never limits; a deployment with document count quotas overrides it.
 */
export const checkDocumentCountLimit = async (
  _params: CheckDocumentCountLimitParams,
): Promise<CheckDocumentCountLimitResult> => ({ allowed: true });
