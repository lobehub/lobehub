import { getOIDCClientAccess } from '@/business/server/oidcClientAccess';

/**
 * The earlier grant a new authorization may reuse, if any. Reusing it skips the consent page,
 * where a gated client checks access, so a user who has lost access (or never had it) is sent to
 * that page instead to see why and enter an access code.
 */
export const reusableGrantId = async (params: {
  accountId?: string;
  clientId: string;
  grantId?: string;
}): Promise<string | undefined> => {
  const { accountId, clientId, grantId } = params;
  // Without a signed-in account there is no one to check, so nothing is reused.
  if (!grantId || !accountId) return undefined;

  const access = await getOIDCClientAccess({ clientId, userId: accountId });
  return access.allowed ? grantId : undefined;
};
