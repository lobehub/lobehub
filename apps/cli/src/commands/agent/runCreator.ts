/**
 * Who creates an agent when `lh` runs inside an agent's run: the run and the
 * agent the environment names. The server verifies both and records the agent
 * as the creator. Empty in a person's own shell.
 */
export const runCreator = (): { creatorAgentId?: string; creatorOperationId?: string } => {
  const creatorAgentId = process.env.LOBEHUB_AGENT_ID?.trim();
  const creatorOperationId = process.env.LOBEHUB_OPERATION_ID?.trim();

  return {
    ...(creatorAgentId ? { creatorAgentId } : {}),
    ...(creatorOperationId ? { creatorOperationId } : {}),
  };
};
