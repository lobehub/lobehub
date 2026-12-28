import type { DocumentCommentItem } from '@lobechat/types';

import { documentCommentService } from '@/services/documentComment';
import { isTrpcErrorCode } from '@/utils/trpcError';

import type { HandoffThread } from './message';

const PAGE_SIZE = 50;

const loadReplies = async (rootCommentId: string) => {
  const replies: DocumentCommentItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await documentCommentService.listReplies({
      cursor,
      limit: PAGE_SIZE,
      rootCommentId,
    });
    replies.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return replies;
};

const loadThread = async (rootId: string): Promise<HandoffThread | null> => {
  try {
    const root = await documentCommentService.get(rootId);
    return { replies: root.replyCount > 0 ? await loadReplies(rootId) : [], root };
  } catch (error) {
    // Deleted since it was marked.
    if (isTrpcErrorCode(error, 'NOT_FOUND')) return null;
    throw error;
  }
};

/** Whole threads as they are now; the panel may show only part of one, or an older copy. */
export const loadHandoffThreads = async (rootIds: string[]) => {
  const threads = await Promise.all(rootIds.map(loadThread));
  return threads.filter((thread) => thread !== null);
};
