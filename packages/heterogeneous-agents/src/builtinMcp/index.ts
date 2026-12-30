/**
 * Producer-side MCP server the desktop exposes to external CLI agents (CC).
 * One process-wide HTTP server, per-op routing via `?op=<opId>`; hosts the
 * built-in tool surface: `ask_user_question` (AskUserQuestion replacement)
 * plus any producer-mounted extra tools (e.g. in-app browser control).
 */
export {
  CallerToolBridge,
  type CallerToolBridgeOptions,
  type CallerToolCancelReason,
  type CallerToolImage,
  type CallerToolResult,
  DEFAULT_CALLER_TOOL_TIMEOUT_MS,
  formatCallerToolResult,
} from './CallerToolBridge';
export {
  buildHandMcpTools,
  getHandMcpToolSpecs,
  HAND_MCP_CLOUD_SANDBOX_TOOLS,
  HAND_MCP_LOCAL_SYSTEM_TOOLS,
  HAND_MCP_READ_ONLY_TOOL_FULL_NAMES,
  HAND_MCP_TOOL_TIMEOUT_MS,
  type HandMcpToolSpec,
} from './handTools';
export {
  LobeBuiltinMcpServer,
  type LobeBuiltinMcpServerOptions,
  type McpExtraTool,
  type McpToolResult,
  type RegisterOperationOptions,
  type StartedServer,
} from './LobeBuiltinMcpServer';
export {
  buildLobeHubMcpTools,
  formatSearchResult,
  LOBEHUB_EXEC_TOOL_NAME,
  LOBEHUB_SEARCH_TOOL_NAME,
  type LobeHubToolCategory,
  type LobeHubToolEntry,
  type LobeHubToolExecResult,
  type LobeHubToolPort,
  type LobeHubToolSearchResult,
} from './lobehubTools';
