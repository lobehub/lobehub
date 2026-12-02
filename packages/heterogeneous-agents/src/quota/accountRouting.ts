/** One subscription account the server routed a device run to. */
export interface RoutedSubscriptionAccount {
  externalAccountId: string;
  /** Display name for errors: the account label, else its email. */
  name?: string;
}

/**
 * The account choice the server sends with a device run. The server knows the
 * agent's bindings and every account's quota; only the device knows which of
 * those accounts it holds a login for, so it makes the final pick.
 *
 * - `pinned`: the run must use `candidates[0]`, or not run at all.
 * - `balanced`: the run uses the first candidate (best headroom first) the
 *   device holds a login for.
 *
 * `poolRouted` marks a run an account pool placed (agent in pool mode): the
 * device then drops the API keys in its env so the assigned subscription is
 * the one that is spent. Absent for the device's own account selection, where
 * those keys keep working.
 */
export interface SubscriptionAccountRouting {
  candidates: RoutedSubscriptionAccount[];
  mode: 'balanced' | 'pinned';
  poolRouted?: boolean;
}
