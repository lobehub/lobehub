import { useMemo } from 'react';

import { agentCliJobKey, type AgentCliJobParams } from './agentCli/projection';
import { useAgentCliStore } from './agentCli/store';

export { useAgentCliStore } from './agentCli/store';

/**
 * The driver forwards SWR options as given: a device that failed to answer
 * (offline, unreachable gateway) is not retried on its own.
 */
const noRetry = { shouldRetryOnError: false };
const JOB_POLL_INTERVAL = 2000;
/** The server caches the registry read; this keeps every device row from asking again. */
const LATEST_VERSION_DEDUPING_INTERVAL = 60 * 60_000;

/**
 * The latest install or update of an agent CLI on a device, polled while it
 * runs. Read on mount too, so one started from another tab or by another
 * member shows as running here.
 */
export const useFetchAgentCliJob = ({ agentType, deviceId }: AgentCliJobParams, enabled = true) => {
  const params = useMemo(
    () => (enabled ? { agentType, deviceId } : null),
    [agentType, deviceId, enabled],
  );
  const data = useAgentCliStore((s) =>
    params ? s.agentCliJobMap[agentCliJobKey(params)] : undefined,
  );
  const { error, isHydrated, isValidating } = useAgentCliStore
    .getState()
    .slices.jobs.useSync(params, {
      refreshInterval: data?.job?.status === 'running' ? JOB_POLL_INTERVAL : 0,
      revalidateOnFocus: false,
      ...noRetry,
    });

  return {
    data,
    isLoading: !!params && data === undefined && !error && (!isHydrated || isValidating),
  };
};

/** Newest release of an agent CLI, or undefined while unknown. Pass no `agentType` to skip it. */
export const useAgentCliLatestVersion = (agentType: string | undefined): string | undefined => {
  const latestVersion = useAgentCliStore((s) =>
    agentType ? s.agentCliLatestVersionMap[agentType]?.latestVersion : undefined,
  );
  useAgentCliStore.getState().slices.latestVersions.useSync(agentType ?? null, {
    dedupingInterval: LATEST_VERSION_DEDUPING_INTERVAL,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    ...noRetry,
  });
  return latestVersion ?? undefined;
};
