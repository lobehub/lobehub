import type { GatewayMuxClient } from '@lobechat/agent-gateway-client';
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
import { getUserStoreState, useUserStore } from '@/store/user';

import { coalesceRefresh } from './coalesce';
import { type RealtimeEvent, RealtimeHub, type RealtimeStatus, type RealtimeTopic } from './hub';

export { coalesceRefresh } from './coalesce';
export type { RealtimeEvent, RealtimeOperationEvent, RealtimeStatus, RealtimeTopic } from './hub';
export { RealtimeHub } from './hub';
export { liveRefreshInterval, REALTIME_SAFETY_REFRESH_MS, RUN_LIVE_REFRESH_MS } from './policy';

const isSignedIn = (s: ReturnType<typeof getUserStoreState>) => s.isUserStateInit && !!s.isSignedIn;

/** The signed-in user's own socket; share visitors never get user-level notices. */
const ownerIdentity = (): GatewayMuxIdentity | undefined => {
  // The socket mints its token from the session; dialing without one only burns the auth budget.
  if (!isSignedIn(getUserStoreState()) || !canUseGatewayProtocolV2()) return;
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
const watchReset = () => {
  if (watchingReset) return;
  watchingReset = true;
  onGatewayMuxRegistryReset(() => realtimeHub.reset());
};
const attach = () => {
  watchReset();
  realtimeHub.ensure();
};

/** Hear the runs of an engine that announces them on its own gateway. */
export const followRuns = (mux: GatewayMuxClient): void => {
  watchReset();
  realtimeHub.follow(mux);
};

const getStatus = () => realtimeHub.status;
const getRunStatus = () => realtimeHub.runStatus;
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

/**
 * Whether push is live; re-renders when it changes. Attaches the hub on first use. A view that
 * follows Agent runs asks for `operation`, which also covers engines with their own gateway.
 */
export const useRealtimeStatus = (kind?: 'operation'): RealtimeStatus => {
  useAttach();
  return useSyncExternalStore(
    subscribeStatus,
    kind === 'operation' ? getRunStatus : getStatus,
    () => 'off',
  );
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
  // Subscribe by value: callers pass fresh topic literals on every render.
  const key = topic ? JSON.stringify(topic) : undefined;

  useEffect(() => {
    if (!key) return;
    attach();
    const run = coalesceRefresh((event: RealtimeEvent) => latest.current(event));
    return realtimeHub.subscribe(JSON.parse(key) as RealtimeTopic, run);
  }, [key]);
};
