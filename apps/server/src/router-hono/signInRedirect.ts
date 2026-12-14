import { appEnv } from '@/envs/app';
import { markAppSignInStarted } from '@/libs/oidc-provider/appSignIn';
import { resolveSignInPath } from '@/utils/oidcAppSignIn';

// The hosted build resolves @/server/router-hono/signInRedirect to its own module first.
export const buildSignInRedirect = (url: URL): Response => {
  const origin = appEnv.APP_URL || url.origin;
  const callbackUrl = new URL(`${url.pathname}${url.search}`, origin);
  const signInUrl = new URL(resolveSignInPath(`${url.pathname}${url.search}`), origin);
  signInUrl.searchParams.set('callbackUrl', callbackUrl.toString());
  const hl = url.searchParams.get('hl');
  if (hl) signInUrl.searchParams.set('hl', hl);

  return markAppSignInStarted(
    new Response(null, { headers: { location: signInUrl.toString() }, status: 302 }),
    callbackUrl,
  );
};
