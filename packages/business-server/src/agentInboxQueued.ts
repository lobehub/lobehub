/** A run just queued in a hosted agent's inbox (`heteroDispatch/inbox.ts`). */
export interface AgentInboxQueuedRun {
  agentId: string;
  /** The run answers a Channel message. */
  channel: boolean;
  queuedAt: string;
  /** The run's id, as the agent reads and answers it from its inbox. */
  runId: string;
}

/**
 * Called after the response once a run is queued for a hosted agent, so a deployment can tell the
 * agent's own platform there is work (e.g. wake an MCP Events subscriber). The open-source build
 * does nothing: the agent reads its inbox when its platform runs it. A deployment maps its own
 * `@/business/server/agentInboxQueued`. It must not throw; a missed wake leaves the run waiting
 * in the inbox.
 */
export const onAgentInboxRunQueued = async (_run: AgentInboxQueuedRun): Promise<void> => {};
