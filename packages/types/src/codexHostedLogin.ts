/** The ChatGPT account whose Codex login LobeHub keeps for the current person. */
export interface CodexHostedLoginAccount {
  email: string | null;
  /** The login stopped working; the person has to sign in again. */
  expired: boolean;
  /** The ChatGPT account id: a workspace lists the same account as a row of its own. */
  externalAccountId: string | null;
  /** `agent_provider_accounts.id` */
  id: string;
  /** e.g. `plus` / `pro` */
  planTier: string | null;
}

/**
 * Which login a Codex run of the current person uses on one device.
 * - `hosted`: the login LobeHub keeps for them.
 * - `device`: a login saved on the device.
 * - `plan`: a coding plan supplies the credential, so no login is needed.
 * - `update-required`: they have a hosted login, but the device's client cannot take it.
 * - `signed-out`: none of these, and signing in here would help.
 * - `unknown`: nothing to say, e.g. the person's own computer.
 */
export type CodexDeviceLoginState =
  'device' | 'hosted' | 'plan' | 'signed-out' | 'unknown' | 'update-required';

export interface CodexHostedLoginStatus {
  account: CodexHostedLoginAccount | null;
  /** Only when a device was asked about. */
  device?: CodexDeviceLoginState;
}
