import { useEffect, useRef, useSyncExternalStore } from 'react';

import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { canUseGatewayProtocolV2 } from '@/helpers/gatewayProtocol';
import {
  type GatewayMuxIdentity,
  getGatewayMux,
  isGatewayMuxUnavailable,
  markGatewayMuxUnavailable,
  onGatewayMuxRegistryReset,
} from '@/store/chat/slices/agentRun/actions/transports/gateway/muxRegistry';
import { useUserStore } from '@/store/user';

import { coalesceRefresh } from './coalesce';
import { type RealtimeEvent, RealtimeHub, type RealtimeStatus, type RealtimeTopic } from './hub';

export { coalesceRefresh } from './coalesce';
export type { RealtimeEvent, RealtimeStatus, RealtimeTopic } from './hub';
export { RealtimeHub } from './hub';
export { liveRefreshInterval, REALTIME_SAFETY_REFRESH_MS } from './policy';

const isSignedIn = (s: ReturnType<typeof useUserStore.getState>) =>
  s.isUserStateInit && !!s.isSignedIn;

/** The signed-in user's own socket; share visitors never get user-level notices. */
const ownerIdentity = (): GatewayMuxIdentity | undefined => {
  // The socket mints its token from the session; dialing without one only burns the auth budget.
  if (!isSignedIn(useUserStore.getState()) || !canUseGatewayProtocolV2()) return;
  const gatewayUrl = getGatewayServerConfig()?.agentGatewayUrl;
  if (!gatewayUrl) return;
  const identity = { gatewayUrl };
  return isGatewayMuxUnavailable(identity) ? undefined : identity;
};

export const realtimeHub = new RealtimeHub({
  onUnavailable: () => {
    const identity = ownerIdentity();
    if (identity) markGatewayMuxUnavailable(identity);
  },
  resolve: () => {
    const identity = ownerIdentity();
    return identity ? getGatewayMux(identity) : undefined;
  },
});

/**
 * Attach to the current socket. After a user-data reset the registry's sockets belong to the
 * previous context: the hub drops them and polls until the next signed-in render attaches again
 * (`useAttach`). Dialing right at the reset could run before the new session exists, and
 * repeated auth failures would retire push for the whole page. The reset watch is registered on
 * first use, not at import, so importing a store never touches the registry.
 */
let watchingReset = false;
const attach = () => {
  if (!watchingReset) {
    watchingReset = true;
    onGatewayMuxRegistryReset(() => realtimeHub.reset());
  }
  realtimeHub.ensure();
};

const getStatus = () => realtimeHub.status;
const subscribeStatus = (listener: () => void) => {
  attach();
  return realtimeHub.subscribeStatus(listener);
};

/**
 * Attach again when the session changes: a view can mount before it is ready (the hub then
 * resolves no socket and stays `off`), and a user-data reset drops the socket until the new
 * session signs in. The server config loads before the session does, so it needs no watch;
 * it is read through the global store, which works outside the config provider too.
 */
const useAttach = () => {
  const signedIn = useUserStore(isSignedIn);
  useEffect(attach, [signedIn]);
};

/** Whether push is live; re-renders when it changes. Attaches the hub on first use. */
export const useRealtimeStatus = (): RealtimeStatus => {
  useAttach();
  return useSyncExternalStore(subscribeStatus, getStatus, () => 'off');
};

/**
 * Run `handler` when `topic` changes or the socket resyncs. Pass `null` to stay idle. The handler
 * may change between renders without resubscribing. When it returns a promise, notices that land
 * while it runs fold into one trailing call, so a burst never stacks refetches.
 */
export const useRealtimeTopic = (
  topic: RealtimeTopic | null,
  handler: (event: RealtimeEvent) => Promise<unknown> | void,
): void => {
  const latest = useRef(handler);
  latest.current = handler;
  const kind = topic?.kind;
  const key = topic ? (topic.kind === 'channel' ? topic.channelId : topic.topic) : undefined;

  useEffect(() => {
    if (!kind) return;
    attach();
    const scoped: RealtimeTopic =
      kind === 'channel' ? { channelId: key, kind } : { kind, topic: key! };
    const run = coalesceRefresh((event: RealtimeEvent) => latest.current(event));
    return realtimeHub.subscribe(scoped, run);
  }, [kind, key]);
};
