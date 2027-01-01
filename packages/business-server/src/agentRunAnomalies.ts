/**
 * High-risk behavior or upstream account-risk signals observed during a
 * heterogeneous agent run (e.g., tool calls accessing credential stores,
 * launching reverse proxies/tunnels, or upstream account ban/suspension errors).
 * The open-source build does nothing more; a deployment overrides this module
 * through `@/business/server/agentRunAnomalies` to keep dispute evidence.
 */

export type AgentRunAnomalyKind =
  | 'credential_access'
  | 'proxy_or_tunnel'
  | 'upstream_account_risk';

export interface AgentRunAnomaly {
  kind: AgentRunAnomalyKind;
  /** Machine-readable rule identifier, e.g. `antigravity_token_path` or `tunnel_tool`. */
  reason: string;
  /** Redacted, truncated excerpt explaining why the rule triggered. Never holds raw secrets. */
  snippet?: string;
  /** Tool name when the signal came from a tool call. */
  toolName?: string;
}

export interface AgentRunAnomalyDetection {
  agentType: string;
  anomalies: AgentRunAnomaly[];
  operationId: string;
  topicId: string;
  userId: string;
  workspaceId?: string;
}

/** Called once per ingest batch or finish error that triggered anomaly rules. A rejection is logged and ignored. */
export const onAgentRunAnomaliesDetected = async (
  _detection: AgentRunAnomalyDetection,
): Promise<void> => {};
