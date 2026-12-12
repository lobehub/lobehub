import type {
  ExternalAgentListing,
  HeterogeneousAgentScanMap,
} from '@lobechat/heterogeneous-agents';
import {
  scanHeterogeneousAgentsOnHost,
  scanRegisteredExternalAgents,
} from '@lobechat/heterogeneous-agents/scanHost';

export interface ScanHeterogeneousAgentsResult {
  agents: HeterogeneousAgentScanMap;
  /** External agents registered on this device (`lh agent connect --exec`), identity only. */
  externalAgents: ExternalAgentListing[];
}

/**
 * Probe every known heterogeneous agent type on this device in one pass.
 * Dispatched by the server via the `device.scanAgents` tRPC procedure.
 *
 * The scan re-reads the login-shell PATH on every call, so a CLI installed
 * after `lh connect` started shows up on the next scan without a restart.
 */
export async function scanHeterogeneousAgents(): Promise<ScanHeterogeneousAgentsResult> {
  const [agents, externalAgents] = await Promise.all([
    scanHeterogeneousAgentsOnHost(),
    scanRegisteredExternalAgents(),
  ]);
  return { agents, externalAgents };
}
