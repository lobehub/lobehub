import type { AccountPoolUnavailableErrorData, ChatMessageError } from '@lobechat/types';
import { ChatErrorType } from '@lobechat/types';

const REASONS = new Set<AccountPoolUnavailableErrorData['reason']>([
  'empty',
  'error',
  'exhausted',
  'not-found',
  'offline',
  'outdated',
  'provider-mismatch',
]);

/**
 * The run error of an agent whose subscription account pool had no account
 * and device for the run. An older error without its structured body (or with
 * a reason this client does not know) falls back to the generic card.
 */
export const readAccountPoolUnavailable = (
  error: ChatMessageError | null | undefined,
): AccountPoolUnavailableErrorData | undefined => {
  if (error?.type !== ChatErrorType.AccountPoolUnavailable) return;
  const body = error.body as Partial<AccountPoolUnavailableErrorData> | undefined;
  if (body?.code !== 'ACCOUNT_POOL_UNAVAILABLE' || !body.reason || !REASONS.has(body.reason))
    return;
  return {
    code: body.code,
    poolId: typeof body.poolId === 'string' ? body.poolId : '',
    reason: body.reason,
    ...(typeof body.resetsAt === 'number' && { resetsAt: body.resetsAt }),
  };
};
