import type { ReactNode } from 'react';

export interface HeteroQuotaMenuParams {
  agentId?: string;
  /**
   * The device the agent's runs execute on, when it is a bound device: a deployment that pays
   * per device shows that device's allowance.
   */
  deviceId?: string;
  /** Where the agent's runs execute: `device`, `local`, `sandbox`, or `auto`. */
  executionTarget?: string;
  /** The agent's heterogeneous provider type, e.g. `claude-code`. */
  providerType?: string;
}

/**
 * The composer quota chip of an agent whose runs a deployment pays for with an allowance of its
 * own (a credential it hands each run), in place of the quota of the device's own CLI login,
 * which such runs do not use. `null` keeps the per-device quota menu. Nothing in the
 * open-source build.
 */
export const useHeteroQuotaMenu = (_params: HeteroQuotaMenuParams): ReactNode => null;
