import type { Client, KoaContextWithOIDC } from 'oidc-provider';

/**
 * Lets a client that is identified by its metadata document stay signed in by asking for
 * `offline_access` alone.
 *
 * oidc-provider drops that scope, and with it the refresh token, from an authorization without
 * `prompt=consent`. The user then finds the connection dead when the access token expires. A
 * developer who registers an app here can read about it; a client that arrives with a document of
 * its own was written for any server, and ChatGPT for one leaves the prompt out. OpenID Connect
 * Core §11 leaves such conditions to the server, so ask the user as if the client had said it.
 *
 * Must run before the provider checks the prompt and the scopes.
 */
export const askConsentForOfflineAccess = (ctx: KoaContextWithOIDC | undefined, client: Client) => {
  // There is no context when a page looks the client up outside a request to the provider.
  const params = ctx?.oidc?.route === 'authorization' && ctx.oidc.params;
  if (!params) return;

  const wordsOf = (value: unknown) => (typeof value === 'string' ? value.split(' ') : []);
  const prompts = wordsOf(params.prompt);
  // Nobody may be asked during a silent authorization.
  if (prompts.includes('none') || prompts.includes('consent')) return;
  if (!wordsOf(params.scope).includes('offline_access')) return;
  if (!wordsOf(params.response_type).includes('code')) return;
  if (!client.grantTypeAllowed('refresh_token')) return;
  // Kept, a scope that the client's document leaves out would fail the whole sign-in.
  if (client.scope && !wordsOf(client.scope).includes('offline_access')) return;

  params.prompt = [...prompts, 'consent'].join(' ');
};
