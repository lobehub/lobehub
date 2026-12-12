export interface AccountPoolRouting {
  /**
   * The pool's answer is still loading for a pool-bound agent: placement is not known yet, so a
   * send waits instead of passing guards the settled state may not show.
   */
  gatePending: boolean;
  /**
   * The agent's runs are placed by a subscription account pool: no device pick to ask for and
   * no bound device to wait on.
   */
  routed: boolean;
}

/**
 * Whether an agent's runs are placed by a subscription account pool. Always `false` in the
 * open-source build, which has no pools: a stored binding is ignored and the agent's own device
 * routing applies.
 */
export const useAccountPoolRouting = (
  _agencyConfig:
    | {
        accountPoolId?: string | null;
        heterogeneousProvider?: { env?: Record<string, string | undefined>; type?: string };
      }
    | null
    | undefined,
): AccountPoolRouting => ({ gatePending: false, routed: false });
