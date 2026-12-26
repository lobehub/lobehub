import { isDeviceUnlockCredKey } from '@lobechat/const/deviceUnlock';

import { type CredentialVault, resolveCredentialVault } from '@/business/server/credentialVault';

import { credentialScope } from './policy';

export interface CredentialSourceInput {
  key: string;
  operationId: string;
  /** Whether this resolution puts the credential to use rather than checking it. */
  record: boolean;
  /** The run's requester. */
  userId: string;
  workspaceId?: string;
}

export type CredentialSource = CredentialVault;

/**
 * Whose vault a key resolves from for this run. By default the requester's, scoped by
 * `credentialScope`; a deployment may point it at another vault, pin it to one credential, or
 * refuse it, and a refusal never falls back to another vault.
 */
export const credentialSource = async (
  metadata: Record<string, unknown> | null | undefined,
  input: CredentialSourceInput,
): Promise<CredentialSource | null> => {
  if (isDeviceUnlockCredKey(input.key)) return null;
  const vault = await resolveCredentialVault({ ...input, metadata });
  if (vault !== undefined) return vault;
  return { userId: input.userId, ...credentialScope(metadata, input.key) };
};
