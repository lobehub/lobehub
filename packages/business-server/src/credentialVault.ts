/**
 * Whose vault a managed device credential resolves from, and what happens after a vault
 * credential changes. The open-source build resolves every key from the run's requester and
 * does nothing on a change; a deployment that does more overrides this module through its own
 * `@/business/server/...` mapping.
 */

/** A key a run is about to look up, approve or redeem. */
export interface CredentialVaultRequest {
  /** The credential key the run asks for. */
  key: string;
  /** The run's operation metadata. */
  metadata: Record<string, unknown> | null | undefined;
  operationId: string;
  /**
   * Whether this resolution puts the credential to use (an approval, an external run's env), as
   * opposed to a check (an availability lookup, the re-check before each command).
   */
  record: boolean;
  /** The run's requester. */
  userId: string;
  workspaceId?: string;
}

/** The vault a key resolves from. */
export interface CredentialVault {
  /** When set, the key resolves to exactly this Market credential and to no other one. */
  credentialId?: number;
  /** Also the vault owner's own private credentials of the workspace. */
  includePrivate?: true;
  /** The vault owner. */
  userId: string;
}

/**
 * Called at every resolution (lookup, approval, each command redemption, run env), so an answer
 * that changes takes effect mid-run.
 *
 * - `undefined`: no opinion; the key resolves from the requester's own vault, as by default.
 * - a vault: the key resolves from it.
 * - `null`: the key resolves to nothing, with no fallback to another vault.
 */
export const resolveCredentialVault = async (
  _request: CredentialVaultRequest,
): Promise<CredentialVault | null | undefined> => undefined;

/** A vault credential that was deleted or whose values were replaced. */
export interface CredentialChange {
  /** Market credential id, when known. */
  credentialId?: number;
  /** Credential key, when known. */
  key?: string;
  reason: 'deleted' | 'rotated';
  /** The credential's owner. */
  userId: string;
  workspaceId?: string;
}

/**
 * Called after a vault credential was deleted or its values replaced, once the change succeeded.
 * A rejection is logged and never fails the change.
 */
export const onCredentialChanged = async (_change: CredentialChange): Promise<void> => {};
