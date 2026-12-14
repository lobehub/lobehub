import { humanInterventionMayResolveTo } from '@lobechat/const/plugin';

import { ConnectorSourceType, ConnectorToolPermission } from '@/database/schemas';

const APPROVAL_POLICIES = ['required', 'always'] as const;

const requiresApproval = (policy: unknown) =>
  (APPROVAL_POLICIES as readonly unknown[]).includes(policy);

/**
 * Map a builtin or plugin manifest's humanIntervention → default
 * ConnectorToolPermission. Their manifests keep their own rules at run time.
 */
export function resolveDefaultPermission(humanIntervention: unknown): ConnectorToolPermission {
  return requiresApproval(humanIntervention)
    ? ConnectorToolPermission.needs_approval
    : ConnectorToolPermission.auto;
}

/**
 * Map a manifest tool's humanIntervention → the default permission of the
 * connector tool that carries it from now on. The connector's manifest is
 * built from that one permission, so argument rules and dynamic resolvers
 * cannot survive: one that can ask for approval makes every call need it.
 * One that can ask for `always` also marks the tool's metadata
 * (`withMandatoryApprovalMark`), which keeps it past auto-run. With
 * `askByDefault` (see `connectorToolAsksByDefault`), the tool needs approval
 * whatever it declares.
 */
export function resolveConnectorToolPermission(
  humanIntervention: unknown,
  { askByDefault = false }: { askByDefault?: boolean } = {},
): ConnectorToolPermission {
  return askByDefault || humanInterventionMayResolveTo(humanIntervention, APPROVAL_POLICIES)
    ? ConnectorToolPermission.needs_approval
    : ConnectorToolPermission.auto;
}

/**
 * Whether a newly synced tool of this connector needs approval by default. A
 * user-defined MCP server (added by hand, from an install link, or a vendor's
 * remote server) has no listing that vouches for its tools, so any tool not
 * named as a read follows manual approval until the user switches it to auto
 * in the connector's settings. Builtin and marketplace connectors keep the
 * policies their listing gives, and an agent eval's mock connection (scoped
 * to its dataset, never offered in a conversation) keeps every tool on auto,
 * which its runs require.
 */
export const connectorToolAsksByDefault = (
  connector: { metadata?: unknown; sourceType?: string | null },
  /** Whether the tool is named as a read (`inferCrudType(...) === 'read'`). */
  isRead: boolean,
): boolean =>
  connector.sourceType === ConnectorSourceType.custom &&
  !isAgentEvalConnection(connector.metadata) &&
  !isRead;

const isAgentEvalConnection = (metadata: unknown): boolean =>
  !!metadata && typeof metadata === 'object' && !!(metadata as Record<string, unknown>).agentEval;
