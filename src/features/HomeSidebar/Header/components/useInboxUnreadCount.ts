import { REALTIME_USER_TOPICS } from '@lobechat/const';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { liveRefreshInterval, useRealtimeStatus, useRealtimeTopic } from '@/libs/realtime';
import { useClientPollingSWR } from '@/libs/swr';
import { inboxKeys } from '@/libs/swr/keys';
import { notificationService } from '@/services/notification';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

export const INBOX_UNREAD_COUNT_DEDUPING_INTERVAL = 30_000;
export const INBOX_UNREAD_COUNT_REFRESH_INTERVAL = 60_000;

const NOTIFICATIONS_TOPIC = { kind: 'user', topic: REALTIME_USER_TOPICS.notifications } as const;

export const useInboxUnreadCount = () => {
  const enableBusinessFeatures = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const isLogin = useUserStore(authSelectors.isLogin);
  const workspaceId = useActiveWorkspaceId();
  const enabled = enableBusinessFeatures && isLogin === true;

  const realtime = useRealtimeStatus();

  const { data: unreadCount = 0, mutate } = useClientPollingSWR<number>(
    enabled ? inboxKeys.unreadCount(workspaceId) : null,
    () => notificationService.getUnreadCount(),
    {
      dedupingInterval: INBOX_UNREAD_COUNT_DEDUPING_INTERVAL,
      // While push is live the badge re-reads on every inbox change; the poll is a safety net.
      refreshInterval: liveRefreshInterval(realtime, INBOX_UNREAD_COUNT_REFRESH_INTERVAL),
    },
  );
  // `mutate()` bypasses the dedupe window, so a notice is never swallowed by a recent read.
  useRealtimeTopic(enabled ? NOTIFICATIONS_TOPIC : null, () => void mutate());

  return { enabled, unreadCount };
};
