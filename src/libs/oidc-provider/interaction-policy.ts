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

/** The scope in a grant that allows all of LobeHub's API. */
const WHOLE_API_SCOPE = 'read';

/** Whether a token for it opens all of it, whichever scopes the client asks for. */
const isOpened = (indicator: string) => !!businessResourceFor(indicator)?.scope;

/**
 * The scopes of the requested resources that the user has not allowed the client yet, by resource
 * indicator. Where a token opens more than the scopes the client asks for, that counts, too:
 * otherwise the client could get it silently. `go/oidc/provider/prompts.go` has the same rule.
 *
 * - A resource with a scope of its own, such as the MCP endpoint, always needs that scope.
 * - A client without scopes of its own gets all of the API when it asks for none of its scopes. A
 *   grant that names no resource is of a login to the API, as all of them were once; any other one
 *   has to name the API.
 */
const missingResourceScopes = ({ oidc }: KoaContextWithOIDC) => {
  const requested = Object.entries(oidc.resourceServers ?? {});
  const namesResources =
    Object.keys(oidc.grant!.resources ?? {}).length > 0 || requested.some(([it]) => isOpened(it));

  const needed = (indicator: string, scopes: Set<string>) => {
    if (isOpened(indicator)) return [...scopes];
    const asked = [...oidc.requestParamScopes].filter((it) => scopes.has(it));
    const wholeApi = asked.length === 0 && !oidc.client?.scope && namesResources;
    return wholeApi ? [WHOLE_API_SCOPE] : asked;
  };

  const missing: Record<string, string[]> = {};
  for (const [indicator, { scopes }] of requested) {
    const allowed = new Set(oidc.grant!.getResourceScopeEncountered(indicator).split(' '));
    const rest = needed(indicator, scopes).filter((it) => !allowed.has(it));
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
