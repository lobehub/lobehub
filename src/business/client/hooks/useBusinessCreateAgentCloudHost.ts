/**
 * How the create-agent form offers a cloud host:
 *
 * - `hidden`: this deployment has no cloud hosts to offer, so the row is not listed.
 * - `locked`: the deployment has them, but not for this account; the row is
 *   listed but cannot be chosen, and a click goes to `onLocked`.
 * - `available`: the row can be chosen; the host is provisioned after the agent
 *   is created, through `provision`.
 */
export type CreateAgentCloudHostState = 'available' | 'hidden' | 'locked';

/** The agent a cloud host is provisioned for, once it exists. */
export interface CreateAgentCloudHostTarget {
  agentId: string;
  /** The agent's display name, for the host's default name. */
  name: string;
  /** The visibility the agent was created with; a shared agent gets a shared host. */
  visibility?: 'private' | 'public';
}

export interface BusinessCreateAgentCloudHost {
  /**
   * Locked only: what a click on the row does, typically opening the
   * deployment's upgrade flow. The form itself never navigates.
   */
  onLocked?: () => void;
  /**
   * Available only: provisions the host for the agent and resolves to the
   * device id the agent is then bound to, or `undefined` when the user left
   * without one; the agent then stays chat-only.
   */
  provision?: (target: CreateAgentCloudHostTarget) => Promise<string | undefined>;
  state: CreateAgentCloudHostState;
}

/**
 * Lets a deployment offer a cloud host as a place for a new agent to run. The
 * open-source build has no managed device provider, so it lists none; downstream
 * builds override this module through their own `@/business/...` mapping.
 */
export const useBusinessCreateAgentCloudHost = (): BusinessCreateAgentCloudHost => ({
  state: 'hidden',
});
