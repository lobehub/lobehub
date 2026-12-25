import { isDesktopOidcClient } from '@lobechat/const';
import debug from 'debug';
import { interactionPolicy, type KoaContextWithOIDC } from 'oidc-provider';

import { needsWebSessionLogin } from './acceptanceReview';
import { businessResourceFor } from './businessResources';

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

/**
 * The scopes of the requested resources that the user has not allowed the client yet, by resource
 * indicator. A token for a resource with a scope of its own opens all of it, whichever scopes the
 * client asks for, so there the user has to have allowed that scope in any case.
 */
const missingResourceScopes = ({ oidc }: KoaContextWithOIDC) => {
  const missing: Record<string, string[]> = {};
  for (const [indicator, { scopes }] of Object.entries(oidc.resourceServers ?? {})) {
    const allowed = new Set(oidc.grant!.getResourceScopeEncountered(indicator).split(' '));
    const needed = businessResourceFor(indicator)?.scope
      ? [...scopes]
      : [...oidc.requestParamScopes].filter((it) => scopes.has(it));
    const rest = needed.filter((it) => !allowed.has(it));
    if (rest.length > 0) missing[indicator] = rest;
  }
  return missing;
};

export const createInteractionPolicy = () => {
  const policy = base();
  const loginPrompt = policy.get('login');
  const consentPrompt = policy.get('consent');

  if (consentPrompt) {
    // Takes the place of the library's check, which only looks at the scopes the client asks for.
    const reason = 'rs_scopes_missing';
    const { checks } = consentPrompt;
    const index = checks.findIndex((it) => it.reason === reason);
    checks.remove(reason);
    checks.add(
      new Check(
        reason,
        'requested scopes not granted',
        'consent_required',
        (ctx) =>
          Object.keys(missingResourceScopes(ctx)).length > 0
            ? Check.REQUEST_PROMPT
            : Check.NO_NEED_TO_PROMPT,
        (ctx) => ({ missingResourceScopes: missingResourceScopes(ctx) }),
      ),
      index,
    );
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
