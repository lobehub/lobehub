import { sendHeteroControl } from './heteroControl';
import { type HeteroStopTaskResult, toHeteroStopTaskResult } from './heteroStopTask';

/** Command name the `lh` steer loop registers its skip handler under. */
export const HETERO_SKIP_MCP_STARTUP_COMMAND = 'skip_mcp_startup';

/** The `lh` handler answers at once; the rest covers one steer poll round trip. */
export const HETERO_SKIP_MCP_STARTUP_TIMEOUT_MS = 10_000;

/** Same outcomes as a background-task stop: `accepted` means the run took the skip. */
export type HeteroSkipMcpStartupResult = HeteroStopTaskResult;

/**
 * Ask a running `lh hetero exec` to send its held first message now instead of
 * waiting for Claude Code's remaining MCP servers. The caller owns
 * authorization of `operationId`.
 */
export const skipHeteroMcpStartup = async (
  operationId: string,
  options: { pollMs?: number; timeoutMs?: number } = {},
): Promise<HeteroSkipMcpStartupResult> => {
  const { state } = await sendHeteroControl(
    operationId,
    HETERO_SKIP_MCP_STARTUP_COMMAND,
    {},
    {
      pollMs: options.pollMs,
      timeoutMs: options.timeoutMs ?? HETERO_SKIP_MCP_STARTUP_TIMEOUT_MS,
    },
  );
  return toHeteroStopTaskResult(state);
};
