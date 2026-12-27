import { MarketService } from '@/server/services/market';

const LIST_TIMEOUT_MS = 3000;

/**
 * Whether a saved credential is the person's own: in their personal vault, or a workspace
 * credential they keep private. One the workspace shares, or another member shared into it, is
 * theirs to use through the platform but not to copy onto their own computer.
 */
export const isOwnCredential = async ({
  credentialId,
  userId,
  workspaceId,
}: {
  credentialId: number;
  userId: string;
  workspaceId?: string;
}): Promise<boolean> => {
  const { market } = new MarketService({ userInfo: { userId } });
  // Names and ownership only: neither list decrypts a value.
  const options = () => ({
    headers: { 'x-lobe-credential-view': 'metadata' },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  const personal = await market.creds.list(options());
  if (personal?.data?.some(({ id }) => id === credentialId)) return true;
  if (!workspaceId) return false;
  const shared = await market.organizations.creds({ workspaceId }).list(options());
  return !!shared?.data?.some(
    ({ id, ownerType, visibility }) =>
      id === credentialId && ownerType !== 'user' && visibility === 'private',
  );
};
