import type { UIChatMessage } from '@lobechat/types';
import { useEffect, useRef } from 'react';

import {
  type CompressedHistoryPage,
  getCompressedHistoryMembers,
  getCompressedHistoryNextUntilId,
} from '../utils/compressedHistory';
import type { MessageDeepLink } from '../utils/messageDeepLink';
import { MAX_DEEP_LINK_BACKFILL_PAGES } from './useDeepLinkHistoryBackfill';

export interface CompressedBackfillTarget {
  groupId: string;
  loadedCount: number;
}

/**
 * Finds the compressed group whose omitted slice still holds `messageId`, so
 * deep links into folded history page that group open before Virtua scrolls.
 */
export const findCompressedBackfillTarget = (
  messages: UIChatMessage[],
  pages: Record<string, CompressedHistoryPage>,
  messageId: string | undefined,
): CompressedBackfillTarget | undefined => {
  if (!messageId) return undefined;

  for (const message of messages) {
    if (message.role !== 'compressedGroup') continue;
    if (!message.compressedOmittedIds?.includes(messageId)) continue;

    const page = pages[message.id];
    const members = getCompressedHistoryMembers(message, page);
    if (members.some((member) => member.id === messageId)) return undefined;
    if (!getCompressedHistoryNextUntilId(message, page)) return undefined;

    return { groupId: message.id, loadedCount: page?.messages.length ?? 0 };
  }

  return undefined;
};

interface UseDeepLinkCompressedBackfillOptions {
  compressedHistoryPages: Record<string, CompressedHistoryPage>;
  deepLink?: MessageDeepLink;
  enabled: boolean;
  loadGroupHistory: (groupId: string) => Promise<void>;
  messages: UIChatMessage[];
}

export const useDeepLinkCompressedBackfill = ({
  compressedHistoryPages,
  deepLink,
  enabled,
  loadGroupHistory,
  messages,
}: UseDeepLinkCompressedBackfillOptions): boolean => {
  const target = enabled
    ? findCompressedBackfillTarget(messages, compressedHistoryPages, deepLink?.id)
    : undefined;
  const progressRef = useRef({
    groupId: undefined as string | undefined,
    key: undefined as string | undefined,
    lastCount: -1,
    pages: 0,
  });

  useEffect(() => {
    if (!deepLink || !target) return;

    const key = deepLink.navigationKey;
    if (progressRef.current.key !== key || progressRef.current.groupId !== target.groupId) {
      progressRef.current = {
        groupId: target.groupId,
        key,
        lastCount: -1,
        pages: 0,
      };
    }

    const progress = progressRef.current;
    if (
      progress.lastCount === target.loadedCount ||
      progress.pages >= MAX_DEEP_LINK_BACKFILL_PAGES
    ) {
      return;
    }

    progress.lastCount = target.loadedCount;
    progress.pages += 1;
    void loadGroupHistory(target.groupId);
  }, [deepLink, loadGroupHistory, target]);

  return Boolean(target);
};
