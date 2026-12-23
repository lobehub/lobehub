import { lambdaClient } from '@/libs/trpc/client';

/**
 * The owner's side of a hosted External Agent's inbox: what is waiting on it and the keys it takes
 * its runs with. The agent itself reads and answers over REST (`/api/v1/agent/inbox`).
 */
class AgentInboxService {
  /** The inbox address, this agent's inbox keys and its open runs. Reading marks nothing taken. */
  overview = async (agentId: string) => lambdaClient.agentInbox.overview.query({ agentId });

  /** A new inbox key for the agent; the plaintext comes back this one time. */
  createKey = async (agentId: string) =>
    lambdaClient.apiKey.createAgentInboxKey.mutate({ agentId });

  revokeKey = async (id: string) => lambdaClient.apiKey.deleteApiKey.mutate({ id });
}

export const agentInboxService = new AgentInboxService();

export type AgentInboxOverview = Awaited<ReturnType<AgentInboxService['overview']>>;
export type AgentInboxOpenRun = AgentInboxOverview['runs'][number];
export type AgentInboxKey = AgentInboxOverview['keys'][number];
