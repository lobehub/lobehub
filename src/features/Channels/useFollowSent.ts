import type { ChannelPublicMessage } from '@lobechat/types';
import { useLatest } from 'ahooks';
import { use, useEffect, useRef } from 'react';
import { type Location, UNSAFE_DataRouterContext, UNSAFE_NavigationContext } from 'react-router';

import { cacheScope } from '@/libs/replica';

/**
 * Reads the route when called instead of subscribing to it. A conversation kept hidden in an
 * `<Activity>` still re-renders for every context it reads that changes, so subscribing
 * re-rendered each hidden conversation's whole timeline on every navigation. Both contexts
 * hold the router itself, which does not change when the route does.
 */
const useRouteReader = () => {
  const router = use(UNSAFE_DataRouterContext)?.router;
  const { navigator } = use(UNSAFE_NavigationContext);
  // Outside a data router (tests), the navigator is a history object holding the location.
  return () => router?.state.location ?? (navigator as Partial<{ location: Location }>).location;
};

/**
 * A reply to an Agent sent from the main conversation is stored in a thread and leaves this
 * feed, whether it sent at once or on retry. Opens that thread unless the user has moved on:
 * left the conversation, switched identity, or the view unmounted.
 */
export const useFollowSent = (
  threadId: string | null,
  onOpenThread?: (threadId: string, toggle?: boolean) => void,
) => {
  const mounted = useRef(false);
  const readRoute = useRouteReader();
  const openThread = useLatest(onOpenThread);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return (send: Promise<Pick<ChannelPublicMessage, 'threadId'> | undefined>) => {
    const sentLocation = readRoute();
    const sentScope = cacheScope.get();
    void send.then((stored) => {
      if (
        stored?.threadId &&
        !threadId &&
        mounted.current &&
        sentScope === cacheScope.get() &&
        sentLocation?.pathname === readRoute()?.pathname &&
        sentLocation?.search === readRoute()?.search
      )
        openThread.current?.(stored.threadId, false);
    });
  };
};
