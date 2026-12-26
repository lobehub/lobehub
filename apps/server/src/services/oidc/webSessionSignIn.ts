import { getUserAuth } from '@lobechat/utils/server';
import debug from 'debug';

import { authEnv } from '@/envs/auth';
import { resumeLocation } from '@/libs/oidc-provider/restartAuthorization';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { OIDCService } from '.';
import type { OidcInteraction } from './types';

const log = debug('lobe-oidc:web-session-sign-in');

const seeOther = (location: string) => new Response(null, { headers: { location }, status: 303 });

const signIn = async (uid: string, accepts: (details: OidcInteraction) => boolean) => {
  const oidcService = await OIDCService.initialize();
  const details = await oidcService.getInteractionDetails(uid);
  if (details.prompt.name !== 'login' || !accepts(details)) return undefined;

  const { userId } = await getUserAuth();
  if (!userId) return undefined;

  const resume = await oidcService.getInteractionResult(uid, {
    login: { accountId: userId, remember: true },
  });
  return resumeLocation(resume, details);
};

/**
 * Answers the login prompt of an interaction with the account that is signed in to LobeHub, so the
 * user is not asked what LobeHub knows. Everything else is left to the consent page.
 */
export const webSessionSignIn =
  (accepts: (details: OidcInteraction) => boolean) =>
  async (request: RouteRequest, props: { params: Promise<{ uid: string }> }) => {
    if (!authEnv.ENABLE_OIDC) return withNoStore(new Response(null, { status: 404 }));

    const { uid } = await props.params;
    const consentPage = `/oauth/consent/${encodeURIComponent(uid)}${new URL(request.url).search}`;
    try {
      return withNoStore(seeOther((await signIn(uid, accepts)) ?? consentPage));
    } catch (error) {
      log('Falling back to the consent page for %s: %O', uid, error);
      return withNoStore(seeOther(consentPage));
    }
  };
