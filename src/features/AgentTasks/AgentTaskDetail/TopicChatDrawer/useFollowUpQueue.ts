import { type IEditor } from '@lobehub/editor';
import { useEffect } from 'react';

import { useRestoreServerQueue } from '@/features/Conversation/ChatInput/useRestoreServerQueue';
import { useQueueView } from '@/features/Conversation/hooks/useQueueView';
import { useConversationStore, useConversationStoreApi } from '@/features/Conversation/store';

interface UseFollowUpQueueParams {
  /** The drawer's own composer editor, which the queue's Edit refills. */
  editor?: IEditor | null;
  /** Whether the viewer may reply; a view-only member never queues follow-ups. */
  enabled: boolean;
  /** Whether the user has the composer open. */
  expanded: boolean;
  /** Opens the composer without focusing it. */
  reveal: () => void;
}

/**
 * Wires the drawer composer to the follow-up queue the main chat input shows.
 *
 * A follow-up typed while the run works is queued, not sent; without this the
 * drawer showed nothing until the run took it in as a steered message, so it
 * could not be read, edited or withdrawn.
 *
 * Returns:
 * - `hasQueuedMessages`: whether the queue tray has rows to show.
 * - `composerExpanded`: whether the composer must be open. A queued follow-up
 *   opens it for good, not only while queued: Edit withdraws the last message
 *   into the editor, which empties the queue, and a composer that collapsed then
 *   would lose the text.
 */
export const useFollowUpQueue = ({ editor, enabled, expanded, reveal }: UseFollowUpQueueParams) => {
  const context = useConversationStore((s) => s.context);
  const storeApi = useConversationStoreApi();

  useRestoreServerQueue(context, enabled);
  const { pending, tray } = useQueueView();
  const hasQueuedMessages = enabled && tray.length > 0;
  // One shown in the conversation can be taken back into the editor as well.
  const hasFollowUps = hasQueuedMessages || (enabled && pending.length > 0);

  // Set the editor on this conversation only: the store's `setEditor` also
  // claims the global main-input editor, which belongs to the chat behind the drawer.
  useEffect(() => {
    if (editor) storeApi.setState({ editor });
  }, [editor, storeApi]);

  useEffect(() => {
    if (hasFollowUps) reveal();
  }, [hasFollowUps, reveal]);

  return { composerExpanded: expanded || hasFollowUps, hasQueuedMessages };
};
