/**
 * Why a signed-in user may not authorize an OIDC client yet. Every reason can be cleared by
 * entering a valid access code on the consent page.
 */
export type OIDCClientAccessDenial =
  /** The client is gated and the user has no access; an access code grants it. */
  | 'codeRequired'
  /** The entered code does not exist or does not belong to this client. */
  | 'codeInvalid'
  /** The entered code has no uses left. */
  | 'codeExhausted'
  /** The entered code belongs to the user themself. */
  | 'codeOwn';

export type OIDCClientAccess =
  { allowed: true } | { allowed: false; reason: OIDCClientAccessDenial };

export interface OIDCClientAccessParams {
  clientId: string;
  userId: string;
}

/**
 * Whether the user may authorize the client, without side effects. The consent page uses it to
 * decide between authorizing and asking for an access code, and the issuer uses it to stop an
 * earlier grant from skipping that page. The open-source build gates no client.
 */
export const getOIDCClientAccess = async (
  _params: OIDCClientAccessParams,
): Promise<OIDCClientAccess> => ({
  allowed: true,
});

/**
 * Runs right before a grant is issued: redeems `accessCode` when given, decides access, and may
 * apply the deployment's side effects of a first authorization. It must be idempotent, because
 * the user can authorize the same client again.
 */
export const authorizeOIDCClientAccess = async (
  _params: OIDCClientAccessParams & { accessCode?: string },
): Promise<OIDCClientAccess> => ({ allowed: true });
