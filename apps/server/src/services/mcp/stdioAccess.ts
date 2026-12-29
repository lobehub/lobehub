import { isDesktop } from '@lobechat/const';

/**
 * `EVAL_ALLOW_STDIO_MCP=1` keeps stdio MCP servers in this process for local
 * agent evals, which run the agent against mock MCP servers with no device to
 * tunnel to. A stdio server is a command line, so on a shared server anyone who
 * can add a connector could run anything on the host: a production build ignores
 * the variable.
 */
export const isEvalStdioMcpAllowed = (): boolean =>
  process.env.EVAL_ALLOW_STDIO_MCP === '1' && process.env.NODE_ENV !== 'production';

/** Whether this process may spawn a stdio MCP server: the desktop app, or a local agent eval. */
export const canSpawnStdioMcp = (): boolean => isDesktop || isEvalStdioMcpAllowed();
