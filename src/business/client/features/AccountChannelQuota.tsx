export interface AccountChannelQuotaMenuProps {
  agentId: string;
  /** Bound execution device of the agent, when it has one. */
  deviceId?: string;
}

export interface AccountChannelPickerProps {
  agentId: string;
}

/**
 * Business slot for the composer quota chip of an agent whose runs an account
 * channel (account pool) places. The channel picks the account and device of
 * every run, so the chip shows whether the channel has quota instead of one
 * login's windows.
 *
 * The open-source build ships no account channel UI and renders nothing;
 * downstream builds override the module through their own `@/business/...`
 * mapping.
 */
export const AccountChannelQuotaMenu = (_props: AccountChannelQuotaMenuProps) => null;

/**
 * Business slot at the foot of the quota panel of an agent that runs on its
 * own accounts: where it is bound to an account channel. Empty in the
 * open-source build.
 */
export const AccountChannelPicker = (_props: AccountChannelPickerProps) => null;
