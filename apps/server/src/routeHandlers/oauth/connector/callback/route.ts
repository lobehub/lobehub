import { IssuerMismatchError } from '@modelcontextprotocol/client';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { auth } from '@/auth';
import { ConnectorModel } from '@/database/models/connector';
import { ConnectorLinkModel } from '@/database/models/connectorLink';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import { serverDB } from '@/database/server';
import { LOBE_CHAT_OIDC_AUTH_HEADER } from '@/envs/auth';
import {
  assertOIDCUserActive,
  isOIDCUserInactiveError,
  revocableIssuedAt,
} from '@/libs/oidc-provider/access-control';
import { validateOIDCJWT } from '@/libs/oidc-provider/jwt';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import {
  abandonComposioAccountFlow,
  finishComposioAccountFlow,
} from '@/server/services/composio/accounts';
import { resolveLinkIdentity } from '@/server/services/connector/identity';
import {
  discoverConnectorAuthorizationServerMetadata,
  exchangeConnectorCode,
  isSameAuthorizationServer,
  toClientInformation,
} from '@/server/services/connector/oauth';
import { canFinishConnectorOAuth } from '@/server/services/connector/oauthCallbackAccess';
import { connectorCallbackOrigins } from '@/server/services/connector/oauthIdentity';
import {
  consumeConnectorOAuthState,
  saveConnectorOAuthCompletion,
} from '@/server/services/connector/stateStore';
import { syncConnectorToolsById } from '@/server/services/connector/sync';
import { tokensToCredentials } from '@/server/services/connector/tokens';
import { scheduleRefreshByConnector } from '@/server/services/inboundWebhook/lifecycle';
import { redisService } from '@/server/services/redis';
import type { ComposioAccountFlow } from '@/server/services/redis/connectorOAuth';
import type { RouteRequest } from '@/server/utils/routeRequest';

const log = debug('lobe-server:connector:oauth-callback');

const SIGN_IN_REQUIRED =
  'Sign in to LobeHub in this browser with the account that started the authorization, then reload this page.';
const SIGN_IN_AND_RESTART =
  'Nothing was connected, as this browser is not signed in to LobeHub. Sign in, then start the authorization again.';
const STARTED_BY_ANOTHER_ACCOUNT =
  'This authorization was started by another LobeHub account. Start it again from your own account.';

const targetOrigins = (): string[] => {
  try {
    // A page on another host of this deployment would otherwise never receive the result.
    return connectorCallbackOrigins();
  } catch {
    return ['*'];
  }
};

/**
 * Serialize a value for safe embedding inside an inline `<script>`. Plain
 * JSON.stringify does NOT escape `</script>` or the U+2028/U+2029 line
 * separators, so an attacker-controlled OAuth error string could break out of
 * the script context and execute on the app origin. Escaping `<`, `>`, `&` and
 * the JS line separators to their `\uXXXX` form closes that hole.
 */
const jsonForScript = (value: unknown): string =>
  JSON.stringify(value).replaceAll(
    /[<>&\u2028\u2029]/g,
    (c) => '\\u' + c.codePointAt(0)!.toString(16).padStart(4, '0'),
  );

const escapeHtml = (value: string): string =>
  value.replaceAll(
    /[&<>"']/g,
    (c) => ({ '"': '&quot;', '&': '&amp;', "'": '&#39;', '<': '&lt;', '>': '&gt;' })[c]!,
  );

/**
 * Popup page that reports the result back to the opener window. Success closes
 * itself; failure stays open with the reason, because providers whose COOP
 * policy severs `window.opener` leave the page as the only place to see it.
 */
const renderResultPage = (result: {
  connectorId?: string;
  error?: string;
  success: boolean;
  /** Whether the tool list synced. `false` = authorized but tools unavailable. */
  synced?: boolean;
  linkId?: string;
  outcome?: 'created' | 'reauthorized' | 'matchedExisting';
}): Response => {
  const payload = jsonForScript({ type: 'lobe-connector-oauth', ...result });
  const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Connector authorization</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 24px; text-align: center;">
    <p>${result.success ? 'Authorization complete. You can close this window.' : 'Authorization failed.'}</p>
    ${result.error ? `<p style="color: #888; font-size: 13px; word-break: break-word;">${escapeHtml(result.error)}</p>` : ''}
    <script>
      (function () {
        try {
          // The isolated desktop preload relays status to the native window
          // owner even when a provider's COOP policy severs window.opener.
          window.postMessage(${payload}, window.location.origin);
          if (window.opener) {
            ${jsonForScript(targetOrigins())}.forEach(function (origin) {
              window.opener.postMessage(${payload}, origin);
            });
          }
        } catch (e) {}
        ${result.success ? 'setTimeout(function () { window.close(); }, 300);' : ''}
      })();
    </script>
  </body>
</html>`;
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
};

const renderFailure = (error: string, cause?: unknown): Response => {
  console.error('[connector OAuth callback] failed: %s', error, cause ?? '');
  return renderResultPage({ error, success: false });
};

/**
 * The LobeHub user finishing the authorization: the browser's session, or the
 * desktop app's access token, which it adds to the callback request because its
 * authorization window does not share the app's cookies. `null` when neither is
 * present or valid; server-side failures while checking them still throw.
 */
const resolveCallbackUserId = async (req: RouteRequest): Promise<string | null> => {
  const accessToken = req.headers.get(LOBE_CHAT_OIDC_AUTH_HEADER);
  if (accessToken) {
    try {
      const { tokenData, userId } = await validateOIDCJWT(accessToken, {
        pathname: req.nextUrl.pathname,
        verifier: 'connector-callback',
      });
      // Tokens minted for a narrower purpose (device runs and the like) do not act as the user here.
      if (tokenData.purpose) return null;
      await assertOIDCUserActive(serverDB, userId, {
        issuedAt: revocableIssuedAt(tokenData),
      });
      return userId;
    } catch (error) {
      if (!(error instanceof TRPCError) && !isOIDCUserInactiveError(error)) throw error;
      log('access token rejected: %O', error);
      return null;
    }
  }

  const session = await auth.api.getSession({ headers: req.headers });
  return session?.user?.id ?? null;
};

/** Composio reports an account connected before it sends the browser back; allow it a moment. */
const COMPOSIO_STATUS_ATTEMPTS = 5;
const COMPOSIO_STATUS_INTERVAL_MS = 1000;

/**
 * The end of a Composio sign-in started from a connector's accounts. Composio
 * exchanged the tokens itself and appends its own parameters; which account is
 * stored is read from the flow, never from the URL.
 */
const finishComposioFlow = async (
  req: RouteRequest,
  flowId: string,
  flow: ComposioAccountFlow,
): Promise<Response> => {
  try {
    const userId = await resolveCallbackUserId(req);
    if (flow.lobeUserId !== userId) {
      // Somebody else signed in: the user who started this must not be able to
      // finish it with their account, not even by opening this page themself
      log('Composio flow of user=%s finished by user=%s', flow.lobeUserId, userId);
      await abandonComposioAccountFlow(serverDB, flowId, flow);
      return renderFailure(userId ? STARTED_BY_ANOTHER_ACCOUNT : SIGN_IN_AND_RESTART);
    }

    for (let attempt = 1; ; attempt++) {
      const result = await finishComposioAccountFlow(serverDB, flowId, flow);
      if (result.status === 'finished') {
        const { connectorId, linkId, outcome } = result;
        return renderResultPage({ connectorId, linkId, outcome, success: true });
      }
      if (result.status === 'failed') return renderFailure(result.reason);
      if (attempt >= COMPOSIO_STATUS_ATTEMPTS) return renderFailure('authorization_incomplete');
      await new Promise((resolve) => setTimeout(resolve, COMPOSIO_STATUS_INTERVAL_MS));
    }
  } catch (error) {
    return renderFailure(error instanceof Error ? error.message : 'internal_error', error);
  }
};

const connectorOAuthCallback = async (req: RouteRequest) => {
  const searchParams = req.nextUrl.searchParams;
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const iss = searchParams.get('iss') ?? undefined;
  const oauthError = searchParams.get('error');

  const composioFlow = state
    ? await redisService.connectorOAuth.readComposioFlow(state).catch(() => null)
    : null;
  if (state && composioFlow && !oauthError && searchParams.get('status') !== 'failed')
    return finishComposioFlow(req, state, composioFlow);
  if (composioFlow && !oauthError) return renderFailure('authorization_failed');

  if (oauthError) {
    const description = searchParams.get('error_description');
    return renderFailure(description ? `${oauthError}: ${description}` : oauthError);
  }

  if (!code || !state) {
    return renderFailure('missing_code_or_state');
  }

  try {
    // Only the account that started the authorization may finish it. Checked before
    // the state is used up, so signing in and reloading this page still completes it.
    const userId = await resolveCallbackUserId(req);
    if (!userId) {
      return renderFailure(SIGN_IN_REQUIRED);
    }

    const payload = await consumeConnectorOAuthState(state);
    if (!payload) {
      return renderFailure('invalid_or_expired_state');
    }
    if (payload.lobeUserId !== userId) {
      log('state for user=%s finished by another account', payload.lobeUserId);
      return renderFailure(STARTED_BY_ANOTHER_ACCOUNT);
    }

    const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
    // Same scope the connector was created in; otherwise a workspace connector
    // is looked up as a personal one and never found.
    const connectorModel = new ConnectorModel(
      serverDB,
      payload.lobeUserId,
      payload.workspaceId,
      gateKeeper,
    );

    const connector = await connectorModel.findById(payload.connectorId);
    if (!connector) {
      return renderFailure('connector_not_found');
    }
    if (
      !(await canFinishConnectorOAuth(serverDB, {
        connector,
        userId,
        workspaceId: payload.workspaceId,
      }))
    ) {
      return renderFailure('workspace_forbidden');
    }

    const oidc = connector.oidcConfig;
    if (!oidc?.clientId) {
      return renderFailure('connector_missing_client');
    }

    // The stored client belongs to the authorization server saved with it. A
    // flow started against another server (the config changed since) restarts.
    if (oidc.issuer && !isSameAuthorizationServer(oidc.issuer, payload.authorizationServerUrl)) {
      return renderFailure('connector_config_changed');
    }

    const metadata = await discoverConnectorAuthorizationServerMetadata(
      payload.authorizationServerUrl,
    );
    if (!metadata) {
      return renderFailure('metadata_discovery_failed');
    }

    const { authMethod, tokens } = await exchangeConnectorCode({
      authorizationCode: code,
      authorizationServerUrl: payload.authorizationServerUrl,
      clientInformation: toClientInformation(oidc),
      codeVerifier: payload.codeVerifier,
      iss,
      metadata,
      redirectUri: oidc.redirectUri!,
      resource: connector.mcpServerUrl ?? undefined,
    });

    const { credentials } = tokensToCredentials(tokens, {
      clientSecret: oidc.clientSecret,
    });

    if (authMethod)
      await connectorModel.update(payload.connectorId, {
        oidcConfig: { ...oidc, tokenEndpointAuthMethod: authMethod },
      });
    const connectorLinkModel = new ConnectorLinkModel(
      serverDB,
      payload.lobeUserId,
      payload.workspaceId,
      gateKeeper,
    );
    if (credentials.type !== 'oauth2') return renderFailure('invalid_credentials');
    const earliestLink = payload.linkTarget
      ? undefined
      : (await connectorLinkModel.listByConnectorIds([payload.connectorId]))[0];
    const authorization = await connectorLinkModel.applyAuthorization(payload.connectorId, {
      target:
        payload.linkTarget ??
        (earliestLink ? { kind: 'existing', linkId: earliestLink.id } : { kind: 'new' }),
      identity: await resolveLinkIdentity({ tokens, metadata }),
      credentials,
      authorizerId: payload.lobeUserId,
    });

    // Sync the tool list server-side so the connector is immediately usable —
    // no dependency on the popup/postMessage round-trip. This also sets the
    // connector status (connected on success, error on failure).
    const connectorToolModel = new ConnectorToolModel(
      serverDB,
      payload.lobeUserId,
      payload.workspaceId,
    );
    let synced = false;
    try {
      const { toolCount } = await syncConnectorToolsById(
        payload.connectorId,
        {
          connectorModel,
          connectorLinkModel,
          connectorToolModel,
          // A connector set to connect through the device lists on the user's device
          serverDB,
          userId: payload.lobeUserId,
        },
        { linkId: authorization.linkId },
      );
      synced = true;
      log('connector %s authorized + synced %d tools', payload.connectorId, toolCount);
    } catch (err) {
      // Auth succeeded but the tool list could not be fetched; the user can
      // retry via the Sync button. Report success (auth is valid) but flag the
      // missing sync so the UI doesn't claim a fully-working connector.
      log('post-OAuth tool sync failed for connector=%s: %O', payload.connectorId, err);
    }

    // Only a fallback for a window that misses the result below: the account
    // is stored, so failing to record how the flow ended must not fail it.
    await saveConnectorOAuthCompletion(state, {
      connectorId: payload.connectorId,
      lobeUserId: payload.lobeUserId,
      workspaceId: payload.workspaceId,
      ...authorization,
    }).catch((err) => {
      log('recording the OAuth completion of connector=%s failed: %O', payload.connectorId, err);
    });
    // After the response: the popup must not wait on renewing this connector's subscriptions.
    scheduleRefreshByConnector(
      serverDB,
      { userId: payload.lobeUserId, workspaceId: payload.workspaceId },
      payload.connectorId,
    );
    return renderResultPage({
      connectorId: payload.connectorId,
      success: true,
      synced,
      ...authorization,
    });
  } catch (err) {
    if (IssuerMismatchError.isInstance(err)) return renderFailure('issuer_mismatch', err);
    const message = err instanceof Error ? err.message : 'internal_error';
    return renderFailure(message, err);
  }
};

// The callback consumes one-time `code`/`state` and issues credentials: never cache it.
export const GET = async (req: RouteRequest) => withNoStore(await connectorOAuthCallback(req));
