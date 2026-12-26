export interface PasskeyRelyingParty {
  /**
   * An RP ID this deployment used before `rpID`. Passkeys bound to it keep working, and people are
   * offered to replace them.
   */
  legacyRpID?: string;
  /** Other web origins that serve this deployment, besides `APP_URL`. */
  origins?: string[];
  /** The domain new passkeys are bound to: the `APP_URL` host or a parent domain of it. */
  rpID: string;
}

/** By default, passkeys are bound to and accepted from the `APP_URL` host only. */
export const getPasskeyRelyingParty = (): PasskeyRelyingParty | undefined => undefined;
