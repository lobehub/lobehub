import { useHomeStore } from '@/store/home';
import { homeNotificationSelectors } from '@/store/home/selectors';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

export const useInboxUnreadCount = () => {
  const enableBusinessFeatures = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const isLogin = useUserStore(authSelectors.isLogin);
  const enabled = enableBusinessFeatures && isLogin === true;
  const useFetchInboxUnreadCount = useHomeStore((s) => s.useFetchInboxUnreadCount);

  useFetchInboxUnreadCount(enabled);
  const unreadCount = useHomeStore(homeNotificationSelectors.inboxUnreadCount);

  return { enabled, unreadCount };
};
