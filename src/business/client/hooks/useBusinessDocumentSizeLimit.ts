import type { ReactNode } from 'react';

export interface BusinessDocumentSizeLimit {
  /** Button shown with the page-size notice, such as an upgrade entry. */
  action?: ReactNode;
  /**
   * Per-page byte limit of the plan the page is billed to, known before a save
   * reports one. Undefined means unknown or unlimited.
   */
  limit?: number;
  /** Plan id the limit comes from. */
  plan?: string;
}

/**
 * Lets a deployment tell the page editor about the per-page size limit that
 * applies to the open page, and how to raise it. Without plans there is no
 * limit and nothing to offer.
 */
export const useBusinessDocumentSizeLimit = (): BusinessDocumentSizeLimit => ({});
