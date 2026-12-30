import { ASK_USER_MCP_SERVER_NAME } from '../askUser/constants';

/** Read-only tool discovery API mounted on the `lobe_cc` builtin MCP server. */
export const LOBEHUB_SEARCH_TOOL_NAME = 'lobehub_search';

/** Tool execution bridge API mounted on the `lobe_cc` builtin MCP server. */
export const LOBEHUB_EXEC_TOOL_NAME = 'lobehub_exec';

/** Full Claude Code wire name for {@link LOBEHUB_SEARCH_TOOL_NAME}. */
export const LOBEHUB_SEARCH_TOOL_FULL_NAME = `mcp__${ASK_USER_MCP_SERVER_NAME}__${LOBEHUB_SEARCH_TOOL_NAME}`;

/**
 * Claude Code `--allowed-tools` pattern matching every tool on LobeHub's
 * builtin `lobe_cc` MCP server. Claude Code's allow rules require an explicit
 * server prefix (`mcp__<server>__*`) and ignore bare `mcp__*`.
 */
export const LOBE_CC_MCP_ALLOW_PATTERN = `mcp__${ASK_USER_MCP_SERVER_NAME}__*`;
