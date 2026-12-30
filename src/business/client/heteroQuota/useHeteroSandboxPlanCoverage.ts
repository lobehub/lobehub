export interface HeteroSandboxPlanCoverageParams {
  agentId?: string;
  enabled: boolean;
  executionTarget?: string;
  providerType?: string;
}

/**
 * Whether an active deployment coding plan covers cloud-sandbox runs of this agent via
 * Brain-Hand routing so the user does not need to configure a manual OAuth token.
 * Always `false` in the open-source build.
 */
export const useHeteroSandboxPlanCoverage = (_params: HeteroSandboxPlanCoverageParams): boolean =>
  false;
