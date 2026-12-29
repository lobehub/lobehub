import { DOCUMENT_COUNT_LIMIT_EXCEEDED, type DocumentCountLimitErrorData } from '@lobechat/types';

import {
  type DocumentCountLimitRefusal,
  onBusinessDocumentCountLimitReached,
} from '@/business/client/hooks/useBusinessDocumentCountLimit';
import { getMutate } from '@/libs/swr/mutate';

export const FETCH_AUTHORED_DOCUMENT_COUNT_KEY = 'fetchAuthoredDocumentCount';

/**
 * Authored document count is strictly personal (`workspace_id IS NULL`), so use
 * the unscoped SWR mutator directly instead of workspace-augmenting the key
 * when a mutation originates inside a workspace (e.g. Copy/Move to Personal).
 */
export const revalidateAuthoredDocumentCount = () => getMutate()(FETCH_AUTHORED_DOCUMENT_COUNT_KEY);

export const setAuthoredDocumentCountCache = (count: number) =>
  getMutate()(FETCH_AUTHORED_DOCUMENT_COUNT_KEY, count, { revalidate: false });

/**
 * Extracts structured refusal details when a document creation fails because
 * the caller reached their total authored document count limit.
 */
export const getDocumentCountLimitRefusal = (
  error: unknown,
): DocumentCountLimitRefusal | undefined => {
  const data = (error as { data?: { errorData?: Partial<DocumentCountLimitErrorData> } })?.data
    ?.errorData;
  if (data?.code !== DOCUMENT_COUNT_LIMIT_EXCEEDED || typeof data.limit !== 'number') return;

  return {
    actual: typeof data.actual === 'number' ? data.actual : data.limit,
    limit: data.limit,
    plan: data.plan,
  };
};

export const isDocumentCountLimitError = (error: unknown): boolean =>
  Boolean(getDocumentCountLimitRefusal(error));

/**
 * Updates the cached personal authored document count and opens the business
 * upgrade/limit prompt when `error` is a document count limit refusal.
 */
export const handleDocumentCountLimitError = (error: unknown): boolean => {
  const refusal = getDocumentCountLimitRefusal(error);
  if (!refusal) return false;

  void Promise.resolve(setAuthoredDocumentCountCache(refusal.actual)).catch((cacheError) => {
    console.error(
      '[DocumentCountLimit] Failed to update authored document count cache:',
      cacheError,
    );
  });
  onBusinessDocumentCountLimitReached(refusal);
  return true;
};
