import { isDeviceUnlockCredKey } from '@lobechat/const/deviceUnlock';
import type { MarketSDK } from '@lobehub/market-sdk';

// Discovery is on the first-token path even for tasks that never use a credential.
const CREDENTIAL_DISCOVERY_TIMEOUT_MS = 3_000;

/** The agent needs names and ownership, never a decrypted settings-page preview. */
export const listCredentialFacts = async (market: MarketSDK, workspaceId?: string | null) => {
  const creds = workspaceId ? market.organizations.creds({ workspaceId }) : market.creds;
  const result = await creds.list({
    headers: { 'x-lobe-credential-view': 'metadata' },
    signal: AbortSignal.timeout(CREDENTIAL_DISCOVERY_TIMEOUT_MS),
  });
  return (result?.data ?? [])
    .filter(({ key }) => !isDeviceUnlockCredKey(key))
    .map(({ description, key, name, ownerDisplayName, ownerType, type, visibility }) => ({
      description,
      key,
      name,
      ownerDisplayName,
      ownerType,
      type,
      visibility,
    }));
};
