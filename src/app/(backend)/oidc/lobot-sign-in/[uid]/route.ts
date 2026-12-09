import debug from 'debug';
import { type NextRequest, NextResponse } from 'next/server';

import { withNoStore } from '@/app/(backend)/middleware/cacheControl';
import { auth } from '@/auth';
import { authEnv } from '@/envs/auth';
import {
  clearLobotSignInStarted,
  isLobotClient,
  LOBOT_SIGN_IN_STARTED_COOKIE,
  signedInDuringLobotAuthorization,
} from '@/libs/oidc-provider/lobotSignIn';
import { OIDCService } from '@/server/services/oidc';

const log = debug('lobe-oidc:lobot-sign-in');

const seeOther = (location: string) =>
  new NextResponse(null, { headers: { location }, status: 303 });

/**
 * Finish the interaction on the server when the browser signed in during this Lobot
 * authorization; `undefined` sends it to the confirmation page instead.
 */
const finishFreshSignIn = async (request: NextRequest, uid: string) => {
  const oidcService = await OIDCService.initialize();
  const details = await oidcService.getInteractionDetails(uid);
  // The provider reads the interaction from its cookie, not the URL; finish only the one named.
  if (details.uid !== uid || !isLobotClient(details.params.client_id as string | undefined)) return;

  const session = await auth.api.getSession({ headers: request.headers });
  const accountId = session?.user?.id;
  if (!accountId) return;

  const fresh = signedInDuringLobotAuthorization({
    clientId: details.params.client_id,
    cookie: request.cookies.get(LOBOT_SIGN_IN_STARTED_COOKIE)?.value,
    sessionCreatedAt: session.session?.createdAt,
    state: details.params.state,
  });
  if (!fresh) return;
  // The provider session must belong to the same account, e.g. after switching accounts in another
  // tab between the login and consent prompts; otherwise let the consent page sort it out.
  if (details.session?.accountId && details.session.accountId !== accountId) return;

  let result;
  if (details.prompt.name === 'login') {
    result = { login: { accountId, remember: true } };
  } else if (details.prompt.name === 'consent') {
    result = { consent: { grantId: await oidcService.grantConsentPrompt(accountId, details) } };
  } else {
    return;
  }

  const resume = await oidcService.getInteractionResult(uid, result);
  // The gateway rewrites Host on the way to the origin, so only a relative Location keeps the
  // browser on the origin that holds the interaction cookies.
  const { hash, pathname, search } = new URL(resume);
  const response = seeOther(`${pathname}${search}${hash}`);
  // Consent is the last step; the record has done its job.
  return details.prompt.name === 'consent' ? clearLobotSignInStarted(response) : response;
};

async function lobotSignIn(request: NextRequest, props: { params: Promise<{ uid: string }> }) {
  if (!authEnv.ENABLE_OIDC) return new NextResponse(null, { status: 404 });

  const { uid } = await props.params;
  const consentPage = `/oauth/consent/${encodeURIComponent(uid)}${new URL(request.url).search}`;
  try {
    return (await finishFreshSignIn(request, uid)) ?? seeOther(consentPage);
  } catch (error) {
    log('Falling back to the consent page for %s: %O', uid, error);
    return seeOther(consentPage);
  }
}

// Session-bound OIDC handoff redirect: never cache it.
export async function GET(request: NextRequest, props: { params: Promise<{ uid: string }> }) {
  return withNoStore(await lobotSignIn(request, props));
}
