import { getPasskeyRelyingParty } from '@/business/server/passkey';
import { appEnv } from '@/envs/app';

/**
 * Safely extract hostname from APP_URL for passkey rpID.
 * Returns undefined if APP_URL is not set (e.g., in e2e tests).
 */
const getAppHostname = (): string | undefined => {
  if (!appEnv.APP_URL) return undefined;
  try {
    return new URL(appEnv.APP_URL).hostname;
  } catch {
    return undefined;
  }
};

/** The domain that new passkeys are bound to, and the one before it, if there was one. */
export const getPasskeyDomains = (
  relyingParty = getPasskeyRelyingParty(),
): { legacyRpID?: string; rpID?: string } => ({
  legacyRpID: relyingParty?.legacyRpID,
  rpID: relyingParty?.rpID ?? getAppHostname(),
});
