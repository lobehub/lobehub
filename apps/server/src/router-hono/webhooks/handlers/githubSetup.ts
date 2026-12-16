import debug from 'debug';
import type { Context } from 'hono';

import { auth } from '@/auth';
import { getServerDB } from '@/database/core/db-adaptor';
import { ScmIdentityModel, ScmInstallationModel } from '@/database/models/scm';
import { scmEnv } from '@/envs/scm';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import {
  buildGitHubAuthorizeUrl,
  exchangeGitHubUserCode,
  fetchGitHubInstallation,
  userCanAccessInstallation,
} from '@/server/services/scm/github/app';
import type { ScmInstallStatePayload } from '@/server/services/scm/oauth/stateStore';
import {
  consumeScmInstallState,
  issueScmInstallClaim,
  issueScmInstallState,
} from '@/server/services/scm/oauth/stateStore';
import { canWriteScmScope, sanitizeReturnTo } from '@/server/services/scm/scope';
import { redirectToPath } from '@/server/utils/redirectToPath';

const log = debug('lobe-server:scm:github-setup');

/**
 * Where the user lands after connecting; the page reads `installed=…`,
 * `error=…` or `pending=…` from the query.
 *
 * That page ships with the settings half of this stack. Until it lands the
 * path renders the bare settings shell — which no user reaches, because the
 * install entry is only linked from that same page and the App stays
 * disabled without its environment variables.
 */
const SETTINGS_PATH = '/settings/integrations/github';

const redirectToSettings = (params: Record<string, string>, returnTo?: string) => {
  const target = new URL(sanitizeReturnTo(returnTo) ?? SETTINGS_PATH, 'http://localhost');
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return redirectToPath(target);
};

type GitHubAuthorization = Awaited<ReturnType<typeof exchangeGitHubUserCode>>;
type InstallationSnapshot = Awaited<ReturnType<typeof fetchGitHubInstallation>>;

const resolveSessionUserId = async (c: Context): Promise<string | undefined> => {
  try {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    return session?.user?.id;
  } catch (error) {
    log('getSession failed: %O', error);
    return undefined;
  }
};

/**
 * Exchange the code and ask GitHub, with the user's own token, whether they
 * can see the installation. The App credential can read every installation
 * of this App, so only the user's token ties the person finishing the flow
 * to the installation; a guessed installation id fails here.
 */
const authorizeInstallationAccess = async (
  code: string,
  installationId: string,
): Promise<{ authorization: GitHubAuthorization } | { error: string }> => {
  let authorization: GitHubAuthorization;
  try {
    authorization = await exchangeGitHubUserCode(code);
  } catch (error) {
    log('code exchange failed: %O', error);
    return { error: 'exchange_failed' };
  }
  if (!(await userCanAccessInstallation(authorization.accessToken, installationId))) {
    log(
      'user %s cannot access installation %s; refusing to connect it',
      authorization.user.login,
      installationId,
    );
    return { error: 'installation_not_yours' };
  }
  return { authorization };
};

/**
 * GitHub came back without a code (the Setup URL, or a repository change on
 * an existing installation). Send the user through the App's authorization
 * so they return with one; the new state pins the installation, because
 * GitHub does not repeat `installation_id` on that leg.
 */
const redirectToAuthorize = async (
  payload: Omit<ScmInstallStatePayload, 'ts'> & { installationId: string },
): Promise<Response | null> => {
  let state: string;
  try {
    state = await issueScmInstallState(payload);
  } catch (error) {
    log('cannot issue authorization state: %O', error);
    return null;
  }
  const authorizeUrl = buildGitHubAuthorizeUrl(state);
  if (!authorizeUrl) return null;
  log('installation %s needs user authorization; redirecting', payload.installationId);
  return Response.redirect(authorizeUrl, 302);
};

/** Hand the installation to the settings page as a single-use claim to confirm. */
const redirectToPendingClaim = async (
  installationId: string,
  userId: string,
  returnTo?: string,
): Promise<Response> => {
  let snapshot: InstallationSnapshot;
  try {
    snapshot = await fetchGitHubInstallation(installationId);
  } catch (error) {
    log('fetch installation %s failed: %O', installationId, error);
    return redirectToSettings({ error: 'installation_fetch_failed' }, returnTo);
  }

  // The confirmation carries a claim, not the raw id: redeeming it is the
  // proof that this user came back from GitHub holding this installation.
  const claim = await issueScmInstallClaim({
    installationId,
    lobeUserId: userId,
    provider: 'github',
  });
  if (!claim) return redirectToSettings({ error: 'claim_unavailable' }, returnTo);

  log(
    'installation %s (%s) is waiting for user=%s to confirm',
    installationId,
    snapshot.accountLogin,
    userId,
  );
  return redirectToSettings({ account: snapshot.accountLogin, pending: claim }, returnTo);
};

/**
 * GitHub sends the user here after installing (Callback URL, with `code`),
 * after changing an installation's repositories (Setup URL, without
 * `code`), and after authorizing the App (Callback URL, with `code` but no
 * `installation_id`). The person finishing the flow must be signed in: the
 * session decides who they are, and our `state` only says what they asked
 * for, so a state issued to someone else is refused.
 *
 * An installation is connected only after the GitHub user who authorized
 * was shown to have access to it (`GET /user/installations`). When GitHub
 * returned without a code, the user is sent through the App's
 * authorization first. Refreshing a row the scope already holds needs no
 * proof, since nothing moves.
 *
 * - **With our `state`** (the flow started from "Connect" in LobeHub): the
 *   state names the scope; the code is exchanged for the user's identity,
 *   access is checked, and the installation is bound.
 * - **Without `state`** (the flow started on github.com, or the state
 *   expired): nothing is bound automatically. A known installation owned by
 *   the session user is refreshed; anything else is handed to the settings
 *   page as a single-use claim, which the user redeems from a signed-in
 *   request to finish the connection. The code only proves access here and
 *   is never linked as an identity: a stateless callback could be an
 *   attacker's authorization URL forwarded to a signed-in victim, and
 *   linking that identity would hand the victim's account to the attacker.
 */
export const githubSetup = async (c: Context): Promise<Response> => {
  const url = new URL(c.req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const setupAction = url.searchParams.get('setup_action');

  if (!scmEnv.ENABLED_GITHUB_APP) {
    return new Response('GitHub App is not configured on this LobeHub deployment.', {
      status: 503,
    });
  }

  // Resolved before the state is consumed, so the sign-in bounce comes back
  // with a state that still works.
  const userId = await resolveSessionUserId(c);
  if (!userId) {
    const callbackUrl = encodeURIComponent(`${url.pathname}${url.search}`);
    return redirectToPath(`/signin?callbackUrl=${callbackUrl}`);
  }

  const db = await getServerDB();
  const statePayload = state ? await consumeScmInstallState(state) : null;

  // A state belongs to the browser that started the flow. Finishing someone
  // else's link would bind their GitHub account and installation to the
  // person who issued it.
  if (statePayload && statePayload.lobeUserId !== userId) {
    log('state issued to user=%s was completed by user=%s', statePayload.lobeUserId, userId);
    return redirectToSettings({ error: 'session_mismatch' });
  }

  // An authorization leg pins the installation in the state; the query is
  // only trusted when nothing was pinned.
  const installationId = statePayload?.installationId ?? url.searchParams.get('installation_id');
  if (!installationId) {
    return redirectToSettings({ error: 'missing_installation' }, statePayload?.returnTo);
  }

  // ---- Stateless leg: refresh what the user already owns, confirm the rest.
  if (!statePayload) {
    const existing = await ScmInstallationModel.findByProviderInstallationId(
      db,
      'github',
      installationId,
    );
    if (
      existing &&
      (existing.workspaceId
        ? await canWriteScmScope(db, userId, existing.workspaceId)
        : existing.userId === userId)
    ) {
      let snapshot: InstallationSnapshot;
      try {
        snapshot = await fetchGitHubInstallation(installationId);
      } catch (error) {
        log('fetch installation %s failed: %O', installationId, error);
        return redirectToSettings({ error: 'installation_fetch_failed' });
      }
      await ScmInstallationModel.refreshSnapshot(db, existing.id, snapshot);
      return redirectToSettings({ installed: 'updated' });
    }

    if (!scmEnv.ENABLED_GITHUB_APP_OAUTH) {
      return redirectToSettings({ error: 'authorization_required' });
    }
    if (!code) {
      const redirect = await redirectToAuthorize({
        installationId,
        lobeUserId: userId,
        pendingConfirmation: true,
      });
      return redirect ?? redirectToSettings({ error: 'authorization_required' });
    }

    const access = await authorizeInstallationAccess(code, installationId);
    if ('error' in access) return redirectToSettings({ error: access.error });

    return redirectToPendingClaim(installationId, userId);
  }

  // ---- Stateful leg: the scope comes from the state we issued.
  const workspaceId = statePayload.workspaceId ?? null;
  const returnTo = statePayload.returnTo;

  // Membership can change between the click and the callback; recheck.
  if (!(await canWriteScmScope(db, userId, workspaceId))) {
    return redirectToSettings({ error: 'workspace_forbidden' }, returnTo);
  }

  const bound = await ScmInstallationModel.findByProviderInstallationId(
    db,
    'github',
    installationId,
  );
  const heldByScope =
    !!bound &&
    !bound.revokedAt &&
    bound.userId === userId &&
    (bound.workspaceId ?? null) === workspaceId;

  let installedBy: { login: string; userId: string } | undefined;
  if (code && scmEnv.ENABLED_GITHUB_APP_OAUTH) {
    const access = await authorizeInstallationAccess(code, installationId);
    if ('error' in access) return redirectToSettings({ error: access.error }, returnTo);
    const { authorization } = access;

    // A flow that started on github.com proves access but links no identity,
    // same as the stateless leg it came from.
    if (!statePayload.pendingConfirmation) {
      const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
      try {
        await ScmIdentityModel.upsert(
          db,
          {
            credentials: {
              accessToken: authorization.accessToken,
              refreshToken: authorization.refreshToken,
              refreshTokenExpiresAt: authorization.refreshTokenExpiresAt,
            },
            externalLogin: authorization.user.login,
            externalUserId: authorization.user.externalId,
            metadata: {
              avatarUrl: authorization.user.avatarUrl,
              email: authorization.user.email ?? undefined,
            },
            provider: 'github',
            tokenExpiresAt: authorization.expiresAt ? new Date(authorization.expiresAt) : null,
            userId,
          },
          gateKeeper,
        );
      } catch (error) {
        // The unique index on (provider, external_user_id) fires when this GitHub
        // account is already someone else's identity.
        log('identity upsert failed for %s: %O', authorization.user.login, error);
        return redirectToSettings({ error: 'identity_taken' }, returnTo);
      }
    }

    installedBy = { login: authorization.user.login, userId: authorization.user.externalId };
  } else if (!heldByScope) {
    // No proof of access, and binding would move the installation into this
    // scope (a new, revoked or foreign row). Get the proof first, once; a
    // second trip without a code means the user did not authorize.
    if (scmEnv.ENABLED_GITHUB_APP_OAUTH && !statePayload.installationId) {
      const redirect = await redirectToAuthorize({
        installationId,
        lobeUserId: userId,
        pendingConfirmation: statePayload.pendingConfirmation,
        returnTo,
        workspaceId,
      });
      if (redirect) return redirect;
    }
    log('installation %s arrived without proof of access; refusing to bind', installationId);
    return redirectToSettings({ error: 'authorization_required' }, returnTo);
  }

  if (statePayload.pendingConfirmation) {
    return redirectToPendingClaim(installationId, userId, returnTo);
  }

  // Binding moves the row's scope, so an installation that already belongs
  // to someone else is never taken over from here — whoever holds it has to
  // disconnect it first. (Access is proven by now, but the owner still decides.)
  if (bound && !bound.revokedAt && !heldByScope) {
    log('installation %s is connected elsewhere; refusing to rebind', installationId);
    return redirectToSettings({ error: 'installation_taken' }, returnTo);
  }

  let snapshot: InstallationSnapshot;
  try {
    snapshot = await fetchGitHubInstallation(installationId);
  } catch (error) {
    log('fetch installation %s failed: %O', installationId, error);
    return redirectToSettings({ error: 'installation_fetch_failed' }, returnTo);
  }

  const installation = await ScmInstallationModel.bind(db, {
    ...snapshot,
    installedByExternalLogin: installedBy?.login,
    installedByExternalUserId: installedBy?.userId,
    userId,
    workspaceId,
  });

  log(
    'bound installation %s (%s) to user=%s workspace=%s action=%s identity=%s',
    installation.id,
    snapshot.accountLogin,
    userId,
    workspaceId ?? '-',
    setupAction ?? '-',
    installedBy ? 'linked' : 'none',
  );
  return redirectToSettings({ account: snapshot.accountLogin, installed: 'ok' }, returnTo);
};
