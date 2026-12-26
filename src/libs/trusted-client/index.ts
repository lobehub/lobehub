import type { SandboxStorageClaim } from '@lobechat/builtin-tool-cloud-sandbox';
import {
  buildTrustedClientPayload,
  createTrustedClientToken,
  type TrustedClientPayload,
} from '@lobehub/market-sdk';

import type { SandboxRunLimits } from '@/business/server/sandboxRun';
import { getTrustedClientTokenIssuer } from '@/business/server/trustedClient/tokenIssuer';
import { appEnv } from '@/envs/app';

import { TrustedClientUnavailableError } from './errors';

interface ManagedCredentialClaim {
  /** Also the requester's own private credentials of the workspace. */
  includePrivate?: true;
  key: string;
  workspaceId: string | null;
}

export interface TrustedClientUserInfo {
  email?: string;
  managedDeviceCredential?: ManagedCredentialClaim & { credentialId: number };
  managedDeviceCredentialLookup?: ManagedCredentialClaim;
  name?: string;
  /**
   * Persistent-sandbox entitlement for this principal, resolved by
   * `resolveSandboxStorageClaim`. Absent — the shape every caller that does
   * not create sandboxes leaves it in — means the sandbox stays ephemeral.
   *
   * It rides the token rather than the request body on purpose: it is the one
   * thing the execution plane must not let a caller choose for itself.
   */
  sandboxOperation?: { operationId: string; topicId: string };
  /**
   * One-shot sandbox run entitlement (per-account concurrency) for this
   * principal, resolved by `resolveSandboxRunLimits`. Absent means the
   * execution plane's default; like `sandboxStorage`, it rides the signed token
   * because a caller must not choose it for itself.
   */
  sandboxRun?: SandboxRunLimits | null;
  sandboxStorage?: SandboxStorageClaim | null;
  userId: string;
  /**
   * Cloud workspace id the request acts on behalf of. When set, Market treats
   * the caller as the workspace's mirrored organization (resolved via the
   * `workspace:<workspaceId>` clerkId convention), mirroring how `userId`
   * identifies the personal account. Omit for personal requests.
   */
  workspaceId?: string;
}

export { getSessionUser } from './getSessionUser';

/**
 * Synthetic user ids used by local agent-evals / smoke scripts (e.g. `eval_*`,
 * `qstash_smoke_*`). These are never real platform accounts — no real userId
 * carries these prefixes — so Market rejects any trusted-client token built
 * from them with `invalid_trust_token / Invalid userId format`. We skip token
 * generation for them to avoid the doomed round-trip and the noisy prep drag it
 * causes during evals.
 */
const SYNTHETIC_USER_ID_PATTERN = /^(?:eval|qstash_smoke)_/;

export const isSyntheticTrustedClientUserId = (userId: string): boolean =>
  SYNTHETIC_USER_ID_PATTERN.test(userId);

/**
 * Whether this deployment can identify its users to the Market: a token issuer does it, or the
 * shared secret from the environment. Features that need it are offered only then.
 */
export const isTrustedClientEnabled = (): boolean =>
  !!getTrustedClientTokenIssuer() ||
  !!(appEnv.MARKET_TRUSTED_CLIENT_SECRET && appEnv.MARKET_TRUSTED_CLIENT_ID);

/** Encrypts the user info with the shared secret. */
const signWithSharedSecret = (userInfo: TrustedClientUserInfo): string | undefined => {
  const { MARKET_TRUSTED_CLIENT_SECRET, MARKET_TRUSTED_CLIENT_ID } = appEnv;

  if (!MARKET_TRUSTED_CLIENT_SECRET || !MARKET_TRUSTED_CLIENT_ID) {
    return undefined;
  }

  try {
    const payload = buildTrustedClientPayload({
      clientId: MARKET_TRUSTED_CLIENT_ID,
      // TODO: remove '' when sdk update
      email: userInfo.email || '',
      name: userInfo.name,
      userId: userInfo.userId,
      workspaceId: userInfo.workspaceId,
    });

    // Attached after the builder rather than through it: the published SDK's
    // `buildTrustedClientPayload` still has a fixed parameter list that predates
    // this claim, while Market's verifier already reads it off the decrypted
    // payload. `createTrustedClientToken` signs whatever object it is handed, so
    // the field is covered by the signature exactly like the built-in ones.
    // Omitted when there is no entitlement, which is the free-tier shape and
    // leaves today's tokens unchanged.
    // TODO: pass through buildTrustedClientPayload once the SDK carries it.
    const signedPayload: TrustedClientPayload = {
      ...payload,
      ...(userInfo.managedDeviceCredential && {
        managedDeviceCredential: userInfo.managedDeviceCredential,
      }),
      ...(userInfo.managedDeviceCredentialLookup && {
        managedDeviceCredentialLookup: userInfo.managedDeviceCredentialLookup,
      }),
      ...(userInfo.sandboxStorage && { sandboxStorage: userInfo.sandboxStorage }),
      ...(userInfo.sandboxOperation && { sandboxOperation: userInfo.sandboxOperation }),
      ...(userInfo.sandboxRun && { sandboxRun: userInfo.sandboxRun }),
    };

    return createTrustedClientToken(signedPayload, MARKET_TRUSTED_CLIENT_SECRET);
  } catch (error) {
    console.error('Failed to generate trusted client token:', error);
    return undefined;
  }
};

/**
 * The token that identifies a user to the Market. It expires within minutes, so get one for each
 * request instead of keeping it.
 *
 * @returns `undefined` if trusted clients are not configured, or the user is a synthetic one
 * @throws TrustedClientUnavailableError when the token issuer fails. The shared secret is not used
 *   instead, even if it is still configured.
 */
export const generateTrustedClientToken = async (
  userInfo: TrustedClientUserInfo,
): Promise<string | undefined> => {
  // Synthetic eval/smoke userIds can never be valid Market accounts; skip
  // making a token Market is guaranteed to reject.
  if (isSyntheticTrustedClientUserId(userInfo.userId)) return undefined;

  const issueToken = getTrustedClientTokenIssuer();
  if (!issueToken) return signWithSharedSecret(userInfo);

  try {
    return await issueToken(userInfo);
  } catch (error) {
    console.error('Failed to get a trusted client token from the issuer:', error);
    throw new TrustedClientUnavailableError(error);
  }
};

/**
 * Get trusted client token for the current session user
 * This is a convenience function that combines getSessionUser and generateTrustedClientToken
 *
 * @returns The token, or undefined if not configured or user not authenticated
 * @throws TrustedClientUnavailableError as `generateTrustedClientToken` does
 */
export const getTrustedClientTokenForSession = async (): Promise<string | undefined> => {
  const { getSessionUser } = await import('./getSessionUser');
  const userInfo = await getSessionUser();

  if (!userInfo) {
    return undefined;
  }

  return generateTrustedClientToken(userInfo);
};
