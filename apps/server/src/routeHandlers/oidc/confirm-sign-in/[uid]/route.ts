import { webSessionSignIn } from '@/server/services/oidc/webSessionSignIn';

/**
 * Where an authorization on the OIDC service's own domain comes by when the user has to confirm the
 * sign-in. The consent page is open to everyone and cannot be answered by somebody who is signed
 * out; below `/oidc` they sign in first.
 */
export const GET = webSessionSignIn(() => false);
