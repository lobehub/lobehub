import type {
  HeterogeneousAgentCliJob,
  HeterogeneousAgentCliJobAction,
} from '@lobechat/heterogeneous-agents';
import { useEffect, useRef, useState } from 'react';

import { deviceService } from '@/services/device';
import { useAgentCliStore, useFetchAgentCliJob } from '@/store/device';

interface UseDeviceAgentCliJobParams {
  /** What `start` does, and whose failure counts here. Either one shows while it runs. */
  action: HeterogeneousAgentCliJobAction;
  agentType: string;
  deviceId: string;
  /** Only a device whose client can run the job, for a caller who may operate it. */
  enabled: boolean;
  /** Called once a running job ends, to re-scan the CLI. No job when the device forgot it. */
  onFinish: (job: HeterogeneousAgentCliJob | null) => void;
}

/** A remote install or update of an agent CLI on a device: start it, then follow its job. */
export const useDeviceAgentCliJob = ({
  action,
  agentType,
  deviceId,
  enabled,
  onFinish,
}: UseDeviceAgentCliJobParams) => {
  const [starting, setStarting] = useState(false);
  const [requestError, setRequestError] = useState<string>();
  const [endedHere, setEndedHere] = useState(false);
  const wasRunning = useRef(false);

  const { data, isLoading } = useFetchAgentCliJob({ agentType, deviceId }, enabled);
  const job = data?.job;

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  useEffect(() => {
    if (job === undefined) return;
    const running = job?.status === 'running';
    // A job that ended, or that a restarted device client no longer knows, may
    // have changed the CLI, so what the page shows must be read again.
    if (wasRunning.current && !running) {
      setEndedHere(true);
      onFinishRef.current(job);
    }
    wasRunning.current = running;
  }, [job]);

  const start = async () => {
    if (starting || job?.status === 'running') return;
    setStarting(true);
    setRequestError(undefined);
    try {
      const input = { agentType, deviceId };
      const result = await (action === 'install'
        ? deviceService.startAgentCliInstall(input)
        : deviceService.startAgentCliUpdate(input));
      if (result.status === 'ok') useAgentCliStore.getState().setStartedJob(input, result.job);
      else setRequestError(result.message);
    } catch (error) {
      setRequestError((error as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const jobFailed = job?.status === 'failed' && job.action === action;

  return {
    /** Whether the caller may install here; `undefined` until the device has answered. */
    canInstall: data?.canInstall,
    /**
     * Whether the job ended while this view followed it. A device keeps its last
     * job until its client restarts, so an older one may no longer describe the CLI.
     */
    endedHere,
    error: requestError ?? (jobFailed ? job.error : undefined),
    failed: !!requestError || jobFailed,
    isLoading,
    job,
    start,
    starting,
  };
};
