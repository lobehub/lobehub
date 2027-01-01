import { useEffect } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { getActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useSingleton } from '@/hooks/useSingleton';
import { desktopNotificationService } from '@/services/electron/desktopNotification';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import {
  type MentionNotificationRow,
  type MentionWatermark,
  pickNewMentions,
  toMentionNotificationParams,
} from './mentionNotification';
import { useUnreadMentions } from './store';

export { MENTION_POLL_INTERVAL } from './store';

/**
 * Raises an OS notification when another workspace member @-mentions the user.
 *
 * Mentions land in the active workspace's inbox under the `mention` category;
 * this watches the unread ones and announces each one created after the newest
 * mention it has already seen.
 * The main process decides whether to show the banner (only while the window
 * is hidden or unfocused), so a user already looking at the app is not pinged
 * twice — the inbox bell still carries the mention.
 */
export const useWorkspaceMentionNotifier = (): void => {
  const enableBusinessFeatures = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const isLogin = useUserStore(authSelectors.isLogin);
  const workspaceId = useActiveWorkspaceId();
  const enabled = enableBusinessFeatures && isLogin === true && !!workspaceId;

  // Per workspace, so switching away and back doesn't re-announce old mentions.
  const watermarkByWorkspace = useSingleton(() => new Map<string, MentionWatermark>());

  const data: MentionNotificationRow[] | undefined = useUnreadMentions(enabled);

  useEffect(() => {
    if (!data || !workspaceId) return;

    const { fresh, watermark } = pickNewMentions(data, watermarkByWorkspace.get(workspaceId));
    watermarkByWorkspace.set(workspaceId, watermark);
    if (fresh.length === 0) return;

    const workspaceSlug = getActiveWorkspaceSlug();
    for (const row of fresh) {
      desktopNotificationService
        .showNotification(toMentionNotificationParams(row, workspaceSlug))
        .catch((error) => console.error('Workspace mention desktop notification failed:', error));
    }
  }, [data, watermarkByWorkspace, workspaceId]);
};
