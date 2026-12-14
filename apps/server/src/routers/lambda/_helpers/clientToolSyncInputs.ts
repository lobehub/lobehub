import {
  marketplaceToolIntervention,
  marketplaceToolPoliciesOf,
  withMandatoryApprovalMark,
} from '@lobechat/const';
import { buildMcpToolMetadata } from '@lobechat/const/mcpApp';

import { inferCrudType } from '@/libs/mcp/utils';
import { isMcpAppsEnabled } from '@/server/services/mcp/featureGate';

import {
  connectorToolAsksByDefault,
  resolveConnectorToolPermission,
} from './connectorToolPermission';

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
 * The tool rows a client's listing syncs. The client's MCP Apps metadata is
 * kept only while the caller's `mcp_apps` flag is on; otherwise a row keeps
 * the visibility alone, as before MCP Apps.
 *
 * `connector` is the target row: when its metadata stores market tool
 * policies (an HTTP marketplace MCP an agent installed), each tool takes its
 * approval from them, not from the listing, and a tool they do not declare is
 * synced as `always`, as a server-side sync does. A user-defined connector's
 * new non-read tools need approval (`connectorToolAsksByDefault`).
 */
export const toClientToolSyncInputs = async (
  tools: ClientListedTool[],
  userId: string | null | undefined,
  connector?: { metadata?: unknown; sourceType?: string | null },
) => {
  const mcpApps = await isMcpAppsEnabled(userId);
  const marketPolicies = marketplaceToolPoliciesOf(connector?.metadata);

  return tools.map((t) => {
    const humanIntervention = marketplaceToolIntervention(
      marketPolicies,
      t.toolName,
      t.humanIntervention,
    );
    const crudType = inferCrudType(t.toolName);
    return {
      crudType,
      // Applies to new tools only: a synced tool keeps the permission it has
      defaultPermission: resolveConnectorToolPermission(humanIntervention, {
        askByDefault: !!connector && connectorToolAsksByDefault(connector, crudType === 'read'),
      }),
      description: t.description,
      inputSchema: t.inputSchema,
      // Refreshed on every sync, unlike the permission: an `always` the
      // manifest asks for stays mandatory whatever the permission is
      metadata: withMandatoryApprovalMark(
        mcpApps && t.mcpAppMeta ? t.mcpAppMeta : buildMcpToolMetadata(t.visibility),
        humanIntervention,
      ),
      toolName: t.toolName,
    };
  });
};
