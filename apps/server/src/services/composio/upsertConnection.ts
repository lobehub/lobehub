import type { ConnectorModel } from '@/database/models/connector';
import type { ConnectorToolModel } from '@/database/models/connectorTool';
import {
  type ComposioConnectorMetadata,
  type ConnectorMetadata,
  ConnectorSourceType,
  ConnectorStatus,
} from '@/database/schemas';
import { inferCrudType } from '@/libs/mcp/utils';

export type ComposioToolInput = {
  description?: string;
  inputSchema?: Record<string, unknown>;
  name: string;
};

export interface UpsertComposioConnectorParams {
  /**
   * When set, the Composio connection is bound to this agent: the account
   * (`metadata.composio.connectedAccountId`) lands on the agent-scoped
   * connector row and shadows the base one at runtime (Agent > Personal). The
   * legacy `user_installed_plugins` projection can't carry an agent scope, so
   * agent connections skip it (the runtime resolves off metadata).
   */
  agentId?: string;
  composio: ComposioConnectorMetadata;
  /** The row the caller authorized; null creates one. */
  existing: { id: string } | null;
  identifier: string;
  label: string;
  /**
   * When true, the connector's tool set is REPLACED by `tools`: rows missing
   * from the latest list are deleted. Use for an authoritative refresh
   * (updateComposioPlugin, the OAuth completion write), where the runtime
   * manifest is built from these rows, so a shrunk/emptied tool list must not
   * leave stale tools advertised. Leave false for the pre-auth seed
   * (createConnection), whose tool list may be incomplete or empty before
   * authorization.
   */
  replaceTools?: boolean;
  tools?: ComposioToolInput[];
}

/**
 * Dual-write helper: mirror a Composio connection into `user_connectors`
 * (+ `user_connector_tools`) so the runtime can resolve it without touching the
 * plugin table. Idempotent on (userId, identifier). The plugin-table write is
 * kept by the callers for backward compatibility; this only adds the connector
 * projection so new connections run off metadata while old ones fall back.
 *
 * Lives in the service layer (not the tRPC router) because the OAuth ingress —
 * the callback and the Composio webhook, which have no caller session — writes
 * through it too: one write path, so a connection completed out of band lands
 * in exactly the shape a client-driven refresh produces.
 */
export const upsertComposioConnector = async (
  connectorModel: ConnectorModel,
  connectorToolModel: ConnectorToolModel,
  params: UpsertComposioConnectorParams,
): Promise<void> => {
  const metadata: ConnectorMetadata = {
    avatar: '🔌',
    composio: params.composio,
    description: `Composio: ${params.label}`,
  };

  const status =
    params.composio.status === 'ACTIVE'
      ? ConnectorStatus.connected
      : params.composio.status === 'FAILED'
        ? ConnectorStatus.error
        : ConnectorStatus.disconnected;

  // Exact-scope idempotency: an agent connection updates/creates the agent's own
  // row, a personal connection the base row — never crossing scopes. The row is
  // found in any visibility: a connector switched to private must still be
  // updated here, or the upsert would create a second, public row for the same
  // account and republish the private connection to the workspace.
  const { existing } = params;
  const fields = {
    metadata,
    name: params.label,
    sourceType: ConnectorSourceType.marketplace,
    status,
  };
  let connectorId: string;
  if (existing) {
    await connectorModel.update(existing.id, fields);
    connectorId = existing.id;
  } else {
    const newRow = { ...fields, identifier: params.identifier, isEnabled: true };
    const claim = params.agentId
      ? { created: await connectorModel.create({ ...newRow, agentId: params.agentId }) }
      : // A base row is claimed under the identifier lock every base-row writer
        // takes; one a concurrent writer added meanwhile is updated as if found.
        await connectorModel.createUnlessIdentifierHeld(newRow);
    if ('holder' in claim) await connectorModel.update(claim.holder.id, fields);
    connectorId = 'holder' in claim ? claim.holder.id : claim.created.id;
  }

  if (params.tools) {
    if (params.tools.length > 0) {
      await connectorToolModel.upsertMany(
        connectorId,
        params.tools.map((t) => ({
          crudType: inferCrudType(t.name),
          description: t.description,
          inputSchema: t.inputSchema,
          toolName: t.name,
        })),
      );
    }

    // Replace (not merge) so tools removed upstream stop being advertised.
    if (params.replaceTools) {
      await connectorToolModel.deleteToolsNotIn(
        connectorId,
        params.tools.map((t) => t.name),
      );
    }
  }
};
