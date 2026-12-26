import { type ChatMessageError } from '@lobechat/types';
import { type ReactNode } from 'react';

interface BusinessChatErrorFooterOptions {
  /** Retry for the failed turn, resolved by the render surface (see `useRenderBusinessChatErrorMessageExtra`). */
  onRetry?: () => void;
}

/**
 * Content shown below the error card rather than in its place, for errors the
 * open-source card already explains (for example a user-configured provider's
 * failure) but where a business build has a way out to offer.
 */
export default function useRenderBusinessChatErrorFooter(
  _error: ChatMessageError | null | undefined,
  _messageId: string,
  _options?: BusinessChatErrorFooterOptions,
): ReactNode {
  return null;
}
