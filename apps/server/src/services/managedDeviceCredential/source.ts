import { isDeviceUnlockCredKey } from '@lobechat/const/deviceUnlock';

import { type CredentialVault, resolveCredentialVault } from '@/business/server/credentialVault';

import { TASK_CREDENTIAL_OWNER_FIELD, TASK_CREDENTIAL_RUN_FIELD } from './fields';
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
 * `credentialScope`, or for a Task tick carrying the Task's allowance its responsible person's; a
 * deployment may point it at another vault, pin it to one credential, or refuse it, and a refusal
 * never falls back to another vault.
 */
export const credentialSource = async (
  metadata: Record<string, unknown> | null | undefined,
  input: CredentialSourceInput,
): Promise<CredentialSource | null> => {
  if (isDeviceUnlockCredKey(input.key)) return null;
  const vault = await resolveCredentialVault({ ...input, metadata });
  if (vault !== undefined) return vault;
  const scope = credentialScope(metadata, input.key);
  return {
    userId: (scope.includePrivate && taskCredentialOwner(metadata)) || input.userId,
    ...scope,
  };
};

/** A Task tick's keys resolve from the responsible person who allowed them on the Task. */
const taskCredentialOwner = (metadata: Record<string, unknown> | null | undefined) => {
  const owner = metadata?.[TASK_CREDENTIAL_OWNER_FIELD];
  return metadata?.[TASK_CREDENTIAL_RUN_FIELD] === true && typeof owner === 'string' && owner
    ? owner
    : undefined;
};
