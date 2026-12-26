import { webSessionSignIn } from '@/server/services/oidc/webSessionSignIn';

/**
 * The OIDC service's own domain does not know who is signed in, so an authorization that starts
 * there comes by here first. Below `/oidc` the browser proves with a cookie that it started the
 * authorization; from the other domain it proves that when it goes back.
 */
export const GET = webSessionSignIn(({ directUrl }) => !!directUrl);
