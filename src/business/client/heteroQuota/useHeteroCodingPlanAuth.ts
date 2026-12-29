export interface HeteroCodingPlanAuthParams {
  agentId: string;
  canEdit: boolean;
  isLocalDesktop: boolean;
  providerType?: string;
}

export interface HeteroCodingPlanAuthState {
  /** Whether this agent's engine has a live Coding Plan auth option. */
  active: boolean;
  /** Label for the Coding Plan segment when `active` is true. */
  codingPlanLabel?: string;
  /** Whether Coding Plan is currently selected (vs own device subscription) when not in API mode. */
  codingPlanSelected: boolean;
  /** Context-aware Auth Mode description when `active` is true and authMode !== 'api'. */
  description?: string;
  /** Label for the own-subscription segment when `active` is true. */
  ownSubscriptionLabel?: string;
  /** True while switching between Coding Plan and own subscription. */
  pending?: boolean;
  /** Switch the agent's default auth source to its Coding Plan. */
  selectCodingPlan: () => Promise<void>;
  /** Switch the agent's default auth source to the execution device's own subscription login. */
  selectOwnSubscription: () => Promise<void>;
}

const NOOP = async () => {};

const INACTIVE_AUTH: HeteroCodingPlanAuthState = {
  active: false,
  codingPlanSelected: false,
  selectCodingPlan: NOOP,
  selectOwnSubscription: NOOP,
};

/**
 * Supplies the third "Coding Plan" auth mode segment in Agent Settings → Engine for accounts
 * with an active Coding Plan on the current engine. Inactive in the open-source build so
 * non-coding-plan accounts keep the exact two-way Subscription / API control.
 */
export const useHeteroCodingPlanAuth = (
  _params: HeteroCodingPlanAuthParams,
): HeteroCodingPlanAuthState => INACTIVE_AUTH;
