import { type HeteroControlHandler, registerHeteroControlHandler } from './heteroControl';

/** The control command the server queues when the user skips the MCP startup wait. */
export const HETERO_SKIP_MCP_STARTUP_COMMAND = 'skip_mcp_startup';

/**
 * Send the held first message now instead of waiting for the remaining MCP
 * servers (`mcpStartupWait`). Reports whether a message was still held; a
 * server that connects later still joins the session's tools.
 */
export const skipMcpStartupHandler: HeteroControlHandler = ({ skipMcpStartup }) => {
  if (!skipMcpStartup) throw new Error('This run does not wait for MCP servers');
  return { skipped: skipMcpStartup() };
};

registerHeteroControlHandler(HETERO_SKIP_MCP_STARTUP_COMMAND, skipMcpStartupHandler);
