import { normalizeAsyncError } from '@/libs/swr/normalizeError';

// A missing resource on a server that supports notices must still block confirmation.
export const isMissingPurgeNotice = (error: unknown): boolean =>
  error instanceof Error &&
  error.message === 'No procedure found on path "subscription.agentShareTip.getPurgeForfeit"' &&
  normalizeAsyncError(error).code === 'NOT_FOUND';
