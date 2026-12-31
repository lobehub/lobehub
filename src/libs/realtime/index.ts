import type { GatewayMuxClient } from '@lobechat/agent-gateway-client';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { canUseGatewayProtocolV2 } from '@/helpers/gatewayProtocol';
import { setReplicaLivePort } from '@/libs/replica/live';
import {
  type GatewayMuxIdentity,
  getGatewayMux,
  isGatewayMuxUnavailable,
  markGatewayMuxUnavailable,
  onGatewayMuxRegistryReset,
} from '@/store/chat/slices/agentRun/actions/transports/gateway/muxRegistry';
import { getUserStoreState, useUserStore } from '@/store/user';

import { coalesceRefresh } from './coalesce';
import {
  type GatewayTopic,
  type RealtimeEvent,
  RealtimeHub,
  type RealtimeStatus,
  type RealtimeTopic,
} from './hub';
import { ResourceEventSource } from './resourceSource';
import { openResourceStream } from './resourceStream';
import { combineRealtimeStatus, topicSources } from './status';
import { createWaitForChange } from './waitForChange';
import { createWaitForNotice } from './waitForNotice';

export { coalesceRefresh } from './coalesce';
export type {
  GatewayTopic,
  RealtimeEvent,
  RealtimeOperationEvent,
  RealtimeResourceEvent,
  RealtimeStatus,
  RealtimeTopic,
  ResourceTopic,
} from './hub';
export { RealtimeHub } from './hub';
export { liveRefreshInterval, REALTIME_SAFETY_REFRESH_MS, RUN_LIVE_REFRESH_MS } from './policy';
export { ResourceEventSource } from './resourceSource';
export { combineRealtimeStatus } from './status';
export { type WaitForChangeOptions, WaitForChangeTimeoutError } from './waitForChange';
export type { WaitForNoticeOptions } from './waitForNotice';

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

/** Resource change events, one SSE stream per resource however many views listen. */
export const resourceEvents = new ResourceEventSource({ open: openResourceStream });

/** Subscribe outside React: gateway topics through the hub, resource topics through their stream. */
export const subscribeRealtimeTopic = (
  topic: RealtimeTopic,
  handler: (event: RealtimeEvent) => void,
): (() => void) => {
  if (topic.kind === 'resource') return resourceEvents.subscribe(topic, handler);
  attach();
  return realtimeHub.subscribe(topic, handler);
};

/**
 * Run `handler` when any of `topics` changes or one of their sources resyncs. An empty list stays
 * idle. The handler may change between renders without resubscribing. When it returns a promise,
 * notices that land while it runs, from any of the topics, fold into one trailing call, so a
 * burst never stacks refetches.
 */
export const useRealtimeTopics = (
  topics: readonly RealtimeTopic[],
  handler: (event: RealtimeEvent) => Promise<unknown> | void,
): void => {
  const latest = useRef(handler);
  latest.current = handler;
  // Subscribe by value: callers pass fresh topic literals on every render.
  const key = topics.length > 0 ? JSON.stringify(topics) : undefined;

  useEffect(() => {
    if (!key) return;
    const run = coalesceRefresh((event: RealtimeEvent) => latest.current(event));
    const unsubscribers = (JSON.parse(key) as RealtimeTopic[]).map((topic) =>
      subscribeRealtimeTopic(topic, run),
    );
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [key]);
};

/** {@link useRealtimeTopics} for one topic; pass `null` to stay idle. */
export const useRealtimeTopic = (
  topic: RealtimeTopic | null,
  handler: (event: RealtimeEvent) => Promise<unknown> | void,
): void => useRealtimeTopics(topic ? [topic] : NO_TOPICS, handler);

const NO_TOPICS: RealtimeTopic[] = [];
const noop = () => {};

/**
 * Whether push covers every source `topics` depend on: the gateway (its run feed when a run topic
 * is listed) and each resource stream. `off` for an empty list, so its view keeps polling.
 */
export const subscribeTopicsStatus = (topics: readonly RealtimeTopic[], listener: () => void) => {
  const { gateway, resources } = topicSources(topics);
  const offGateway = gateway ? subscribeStatus(listener) : noop;
  const offResources = resources.length > 0 ? resourceEvents.subscribeStatus(listener) : noop;
  return () => {
    offGateway();
    offResources();
  };
};

export const getTopicsStatus = (topics: readonly RealtimeTopic[]): RealtimeStatus => {
  const { gateway, resources } = topicSources(topics);
  return combineRealtimeStatus([
    ...(gateway ? [gateway === 'operation' ? getRunStatus() : getStatus()] : []),
    ...resources.map((resource) => resourceEvents.statusOf(resource)),
  ]);
};

/**
 * When something of `topics` last may have changed (see `RealtimeHub.noticedAt`). `undefined`
 * when push cannot vouch: not live, or a resource topic, whose stream is open only while a view
 * listens, so a change made while none did goes unheard.
 */
export const getTopicsNoticedAt = (topics: readonly RealtimeTopic[]): number | undefined => {
  const gatewayTopics: GatewayTopic[] = [];
  for (const topic of topics) {
    if (topic.kind === 'resource') return;
    gatewayTopics.push(topic);
  }
  return gatewayTopics.length > 0 ? realtimeHub.noticedAt(gatewayTopics) : undefined;
};

export const useRealtimeTopicsStatus = (topics: readonly RealtimeTopic[]): RealtimeStatus => {
  useAttach();
  const key = JSON.stringify(topics);
  const parsed = useMemo(() => JSON.parse(key) as RealtimeTopic[], [key]);
  const subscribe = useCallback(
    (listener: () => void) => subscribeTopicsStatus(parsed, listener),
    [parsed],
  );
  const getSnapshot = useCallback(() => getTopicsStatus(parsed), [parsed]);
  return useSyncExternalStore(subscribe, getSnapshot, () => 'off');
};

/**
 * Attach again whenever the session signs in or out, for live replicas that hold no
 * `useRealtimeStatus` of their own (see `useAttach`). Registered once, on the first live view.
 */
let watchingSession = false;
const watchSession = () => {
  if (watchingSession) return;
  watchingSession = true;
  useUserStore.subscribe((state, previous) => {
    if (isSignedIn(state) !== isSignedIn(previous)) attach();
  });
};

// Live replicas (`createReplicaSlice({ live })`) reach the realtime layer through this port.
setReplicaLivePort({
  getStatus: getTopicsStatus,
  noticedAt: getTopicsNoticedAt,
  subscribe: subscribeRealtimeTopic,
  subscribeStatus: (topics, listener) => {
    watchSession();
    return subscribeTopicsStatus(topics, listener);
  },
});

/**
 * Wait until `check` has a result, re-checking on every notice of `topics` and at a fallback
 * interval relaxed while push is live. For loops outside React; views use a live replica.
 */
export const waitForChange = createWaitForChange({
  getStatus: getTopicsStatus,
  subscribe: subscribeRealtimeTopic,
  subscribeStatus: subscribeTopicsStatus,
});

/**
 * Sleep until the next notice of `topics` or the fallback interval (relaxed while push is live),
 * for loops that keep their own state between reads.
 */
export const waitForNotice = createWaitForNotice({
  getStatus: getTopicsStatus,
  subscribe: subscribeRealtimeTopic,
  subscribeStatus: subscribeTopicsStatus,
});
