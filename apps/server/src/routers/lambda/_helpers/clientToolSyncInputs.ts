import {
  marketplaceToolIntervention,
  marketplaceToolPoliciesOf,
  withMandatoryApprovalMark,
} from '@lobechat/const';
import { buildMcpToolMetadata } from '@lobechat/const/mcpApp';

import { inferCrudType } from '@/libs/mcp/utils';

import { resolveConnectorToolPermission } from './connectorToolPermission';

/** A tool as the client that listed it reports it (`connector.syncToolsFromClient`). */
export interface ClientListedTool {
  description?: string;
  humanIntervention?: unknown;
  inputSchema?: Record<string, unknown>;
  /** The tool's MCP Apps metadata as the client resolved it (`buildMcpToolMetadata`). */
  mcpAppMeta?: Record<string, unknown>;
  toolName: string;
  /** The MCP tool's `_meta.ui.visibility`, when it declares one. */
  visibility?: string[];
}

/**
 * The tool rows a client's listing syncs. A client that predates MCP Apps
 * reports no MCP Apps metadata: its rows keep the visibility alone.
 *
 * `connectorMetadata` is the target row's: when it stores market tool
 * policies (an HTTP marketplace MCP an agent installed), each tool takes its
 * approval from them, not from the listing, and a tool they do not declare is
 * synced as `always`, as a server-side sync does.
 */
export const toClientToolSyncInputs = (tools: ClientListedTool[], connectorMetadata?: unknown) => {
  const marketPolicies = marketplaceToolPoliciesOf(connectorMetadata);

  return tools.map((t) => {
    const humanIntervention = marketplaceToolIntervention(
      marketPolicies,
      t.toolName,
      t.humanIntervention,
    );
    return {
      crudType: inferCrudType(t.toolName),
      // Applies to new tools only: a synced tool keeps the permission it has
      defaultPermission: resolveConnectorToolPermission(humanIntervention),
      description: t.description,
      inputSchema: t.inputSchema,
      // Refreshed on every sync, unlike the permission: an `always` the
      // manifest asks for stays mandatory whatever the permission is
      metadata: withMandatoryApprovalMark(
        t.mcpAppMeta ?? buildMcpToolMetadata(t.visibility),
        humanIntervention,
      ),
      toolName: t.toolName,
    };
  });
};
