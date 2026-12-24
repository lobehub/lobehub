import type { HeterogeneousAgentCliJob } from '@lobechat/heterogeneous-agents';
import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import {
  createReplicaSlice,
  createReplicaState,
  recordLens,
  type ReplicaState,
} from '@/libs/replica';
import { deviceService } from '@/services/device';
import { createDevtools } from '@/store/middleware/createDevtools';
import { expose } from '@/store/middleware/expose';

import {
  type AgentCliJobEntry,
  agentCliJobKey,
  type AgentCliJobParams,
  agentCliJobResource,
  type AgentCliLatestVersion,
  agentCliLatestVersionResource,
} from './projection';

interface AgentCliStoreState {
  /** `agentCliJobKey(params)` → the latest job there. */
  agentCliJobMap: Record<string, AgentCliJobEntry>;
  agentCliJobReplica: ReplicaState<AgentCliJobEntry>;
  /** Agent type → newest release. */
  agentCliLatestVersionMap: Record<string, AgentCliLatestVersion>;
  agentCliLatestVersionReplica: ReplicaState<AgentCliLatestVersion>;
}

export const initialAgentCliState: AgentCliStoreState = {
  agentCliJobMap: {},
  agentCliJobReplica: createReplicaState(),
  agentCliLatestVersionMap: {},
  agentCliLatestVersionReplica: createReplicaState(),
};

const createSlices = (
  set: (partial: Partial<AgentCliStore>, replace?: false, action?: any) => void,
  get: () => AgentCliStore,
) => ({
  jobs: createReplicaSlice(agentCliJobResource, {
    actionPrefix: 'agentCli/jobs',
    fetcher: async (params: AgentCliJobParams): Promise<AgentCliJobEntry> => {
      try {
        const result = await deviceService.getAgentCliJob(params);
        if (result.status !== 'ok') throw new Error(result.message);
        return { canInstall: result.canInstall, job: result.job };
      } catch (error) {
        // SWR stops polling a key in error, but a running job goes on without
        // us: one poll that got no answer keeps it, and the next one asks again.
        const current = get().agentCliJobMap[agentCliJobKey(params)];
        if (current?.job?.status === 'running') return current;
        throw error;
      }
    },
    get,
    set,
    stateKey: 'agentCliJobReplica',
    view: recordLens<AgentCliStore, AgentCliJobEntry>('agentCliJobMap'),
  }),
  latestVersions: createReplicaSlice(agentCliLatestVersionResource, {
    actionPrefix: 'agentCli/latestVersions',
    fetcher: (agentType: string) => deviceService.getAgentCliLatestVersion(agentType),
    get,
    set,
    stateKey: 'agentCliLatestVersionReplica',
    view: recordLens<AgentCliStore, AgentCliLatestVersion>('agentCliLatestVersionMap'),
  }),
});

export interface AgentCliStore extends AgentCliStoreState {
  /** Record the job a start request returned, so its readers follow it from there. */
  setStartedJob: (params: AgentCliJobParams, job: HeterogeneousAgentCliJob) => void;
  /** @internal The replica slices; read through the hooks in `agentCliHooks.ts`. */
  slices: ReturnType<typeof createSlices>;
}

const devtools = createDevtools('agentCli');

export const useAgentCliStore = createWithEqualityFn<AgentCliStore>()(
  devtools((set, get) => {
    const slices = createSlices(set, get);

    return {
      ...initialAgentCliState,
      setStartedJob: (params, job) => {
        slices.jobs.update(agentCliJobKey(params), (current) => ({
          canInstall: current?.canInstall ?? job.action === 'install',
          job,
        }));
        // Retires a poll sent before the start: its answer knows nothing of this job.
        slices.jobs.fetch(params, { fresh: true }).catch(() => {});
      },
      slices,
    };
  }),
  shallow,
);

expose('agentCli', useAgentCliStore);
