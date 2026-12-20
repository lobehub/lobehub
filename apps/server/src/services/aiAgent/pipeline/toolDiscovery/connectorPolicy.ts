import { hasMandatoryApproval } from '@lobechat/const';
import { isSyncedMcpToolVisibleTo } from '@lobechat/const/mcpApp';
import { isDeclaredMcpReadOnly } from '@lobechat/utils/mcpModelResult';

import type { buildConnectorManifests } from '@/libs/mcp/buildConnectorManifests';

type Row = Parameters<typeof buildConnectorManifests>[1][number];
type Grant = { automaticRead: boolean; readOnly: boolean };

/** Pinned MCP manifests are part of the engine's initial invocation set,
 * where the activation source map may legitimately be empty. Keep exact,
 * server-only authorization by installation and API, never by tool name alone. */
export function connectorPolicies(rows: Row[]) {
  const policies = new Map<string, Map<string, Grant | null>>();
  for (const row of rows) {
    const apis = policies.get(row.userConnectorId) ?? new Map<string, Grant | null>();
    policies.set(row.userConnectorId, apis);
    if (
      apis.has(row.toolName) ||
      !['auto', 'needs_approval'].includes(row.permission) ||
      !isSyncedMcpToolVisibleTo(row, 'model', true)
    ) {
      apis.set(row.toolName, null);
      continue;
    }
    // A server's advisory hint cannot grant a write or bypass an explicit decision.
    const readOnly = row.crudType === 'read' && isDeclaredMcpReadOnly(row.metadata?.annotations);
    apis.set(row.toolName, {
      readOnly,
      automaticRead: readOnly && row.permission === 'auto' && !hasMandatoryApproval(row.metadata),
    });
  }
  return policies;
}
