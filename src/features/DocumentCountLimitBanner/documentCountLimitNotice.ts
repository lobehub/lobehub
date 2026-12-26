/** Share of the document count cap at which the near-limit notice appears. */
export const DOCUMENT_COUNT_LIMIT_WARN_RATIO = 0.8;

export interface DocumentCountLimitNotice {
  kind: 'near' | 'reached';
  limit: number;
  used: number;
}

/**
 * Decides whether to show a document-count quota notice in the sidebar.
 *
 * - `near`: the caller reached 80% of their plan's cap (`used >= ceil(limit * 0.8)`)
 *   and still has room left.
 * - `reached`: the caller is at or above their plan's cap (`used >= limit`), so
 *   new document creation will be refused while existing documents remain editable.
 */
export const resolveDocumentCountLimitNotice = ({
  limit,
  used,
}: {
  limit?: number;
  used?: number;
}): DocumentCountLimitNotice | undefined => {
  if (!limit || limit <= 0 || used === undefined || used < 0) return undefined;
  if (used >= limit) return { kind: 'reached', limit, used };
  if (used >= Math.ceil(limit * DOCUMENT_COUNT_LIMIT_WARN_RATIO)) {
    return { kind: 'near', limit, used };
  }
  return undefined;
};
