import type { HeterogeneousAgentCliJob } from '@lobechat/heterogeneous-agents';

import { defineReplica } from '@/libs/replica';

export interface AgentCliJobParams {
  agentType: string;
  deviceId: string;
}

export interface AgentCliJobEntry {
  /** Whether the caller may install a CLI on this device. */
  canInstall: boolean;
  /** The latest install or update there; `null` when the device knows of none. */
  job: HeterogeneousAgentCliJob | null;
}

export const agentCliJobKey = ({ agentType, deviceId }: AgentCliJobParams) =>
  `${deviceId}:${agentType}`;

/**
 * The install or update job of an agent CLI on a device. Memory only: a job
 * lives in the device client's memory, so a copy from last session says
 * nothing about what runs there now.
 */
export const agentCliJobResource = defineReplica<AgentCliJobParams, AgentCliJobEntry>({
  key: agentCliJobKey,
  name: 'deviceAgentCliJob',
  storage: 'memory',
  version: 1,
});

export interface AgentCliLatestVersion {
  /** `null` when the registry could not say. */
  latestVersion: string | null;
}

/** Newest release of an agent CLI by agent type. The server caches the registry read. */
export const agentCliLatestVersionResource = defineReplica<string, AgentCliLatestVersion>({
  key: (agentType) => agentType,
  name: 'deviceAgentCliLatestVersion',
  storage: 'memory',
  version: 1,
});
