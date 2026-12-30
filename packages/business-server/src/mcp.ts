import type { McpServer, ServerCapabilities } from '@modelcontextprotocol/server';
import type { Context } from 'hono';

import type { McpEndpoint } from '@/libs/oidc-provider/mcpEndpoint';

/** What the caller's credential stands for at the MCP endpoint. */
export interface McpAccess {
  /**
   * The credential acts as its user without limits: a sign-in, or a full-access API key. A
   * restricted key, a scoped token and an app's own token do not.
   */
  asUser: boolean;
  /** The one hosted agent an agent inbox key speaks for. Such a key reaches none of the tools. */
  inboxAgentId?: string;
}

/** What a deployment adds to the MCP server that answers one request. */
export interface BusinessMcpExtension {
  capabilities?: ServerCapabilities;
  /** Added to the server's instructions. */
  instructions: string;
  /** Registers its tools and request handlers. */
  register: (server: McpServer) => void;
}

/**
 * The deployment's part of the MCP server for this caller, or `undefined` when it has nothing for
 * them. Called once for every authenticated request. The open-source build adds nothing.
 */
export const businessMcpExtension = (
  _c: Context,
  _access: McpAccess,
): BusinessMcpExtension | undefined => undefined;

/**
 * The address clients are given for the MCP endpoint, when it is not `<APP_URL>/mcp`. Clients can
 * only sign in to it when `businessResourceServers` and the resources of the Go service name it, too.
 */
export const businessMcpEndpoint = (): McpEndpoint | undefined => undefined;
