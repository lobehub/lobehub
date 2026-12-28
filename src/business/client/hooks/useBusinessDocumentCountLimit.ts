import type { ReactNode } from 'react';

export interface DocumentCountLimitRefusal {
  actual: number;
  limit: number;
  plan?: string;
}

export interface BusinessDocumentCountLimit {
  /** Button shown beside the document-count notice, such as an upgrade entry. */
  action?: ReactNode;
  /** Total authored documents allowed on the current plan; `undefined` means unknown or unlimited. */
  limit?: number;
  /** Opens the deployment's upgrade or resolution flow when creation is blocked at the limit. */
  onLimitReached?: () => void;
  /** Current number of authored documents counted toward `limit`. */
  used?: number;
}

/**
 * Lets a deployment report the current user's authored document count and plan
 * limit so the Docs and Pages sidebars can surface quota notices before or at
 * the cap.
 */
export const useBusinessDocumentCountLimit = (): BusinessDocumentCountLimit => ({
  action: undefined,
  limit: undefined,
  onLimitReached: undefined,
  used: undefined,
});

/**
 * Imperative callback invoked when a document creation request is refused by
 * the total document count limit. Deployments with upgrade flows override it.
 */
export const onBusinessDocumentCountLimitReached = (
  _refusal: DocumentCountLimitRefusal,
): void => {};
