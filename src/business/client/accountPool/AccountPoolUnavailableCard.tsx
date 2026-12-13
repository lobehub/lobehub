import type { AccountPoolUnavailableErrorData, ChatMessageError } from '@lobechat/types';
import { memo } from 'react';

/**
 * The pool context of a run its account pool refused (`AccountPoolUnavailable`), or `undefined`
 * for any other error. The open-source build has no pools, so it never reads one.
 */
export const readAccountPoolUnavailable = (
  _error?: ChatMessageError | null,
): AccountPoolUnavailableErrorData | undefined => undefined;

export interface AccountPoolUnavailableCardProps {
  data: AccountPoolUnavailableErrorData;
  onRetry?: () => void;
}

/** The card of a run its account pool refused. Nothing in the open-source build. */
const AccountPoolUnavailableCard = memo<AccountPoolUnavailableCardProps>(() => null);

AccountPoolUnavailableCard.displayName = 'AccountPoolUnavailableCard';

export default AccountPoolUnavailableCard;
