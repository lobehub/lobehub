import { isDesktopOidcClient } from '@lobechat/const';
import debug from 'debug';
import { interactionPolicy } from 'oidc-provider';

import { needsWebSessionLogin } from './acceptanceReview';

const { base, Check } = interactionPolicy;
const log = debug('lobe-oidc:interaction-policy');

/**
 * Whether a desktop app's authorization still needs the user to confirm it in the browser.
 *
 * A desktop app receives its code through the shared `/oidc/callback/desktop` handoff rather than
 * a redirect only it can receive, so nothing on the server tells the app that started the
 * authorization apart from any other caller. The user's confirmation is what ties the sign-in to
 * them: every authorization for a desktop client goes through the login or consent page at least
 * once, the way oidc-provider already treats native clients, instead of finishing silently on an
 * earlier grant.
 */
export const needsDesktopConfirmation = (
  clientId: string | undefined,
  result: { consent?: unknown; login?: unknown } | undefined,
) => isDesktopOidcClient(clientId) && !result?.login && !result?.consent;

export const createInteractionPolicy = () => {
  const policy = base();
  const loginPrompt = policy.get('login');
  const consentPrompt = policy.get('consent');

  if (consentPrompt) {
    consentPrompt.checks.add(
      new Check(
        'desktop_client_prompt',
        'desktop clients require End-User interaction',
        'interaction_required',
        (ctx) =>
          needsDesktopConfirmation(ctx.oidc.client?.clientId, ctx.oidc.result)
            ? Check.REQUEST_PROMPT
            : Check.NO_NEED_TO_PROMPT,
      ),
    );
  } else {
    console.warn("Could not find 'consent' prompt in the base policy.");
    log('WARNING: consent prompt not found in base policy');
  }

  if (!loginPrompt) {
    console.warn("Could not find 'login' prompt in the base policy.");
    log('WARNING: login prompt not found in base policy');
    return policy;
  }

  loginPrompt.checks.add(
    // The error must be given here: the prompt fills in `login_required` only for checks passed to
    // its constructor, so a check added later would answer `prompt=none` with `interaction_required`.
    new Check(
      'web_session_login',
      'the web session decides who signs in',
      'login_required',
      (ctx) =>
        needsWebSessionLogin(ctx.oidc.client?.clientId, Boolean(ctx.oidc.result?.login))
          ? Check.REQUEST_PROMPT
          : Check.NO_NEED_TO_PROMPT,
    ),
  );

  return policy;
};
