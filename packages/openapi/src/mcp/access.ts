import { isFullAccessApiKey, resolveAgentInboxAgentId } from '@lobechat/const/apiKeyScope';
import type { Context } from 'hono';

import type { McpAccess } from '@/business/server/mcp';
import { isMcpAudience } from '@/libs/oidc-provider/businessResources';

/** What a credential reaches at the MCP endpoint. */
export interface McpReach extends McpAccess {
  /**
   * The scopes the tools, resources and prompts are limited to, as in `McpCallContext`. `false`
   * keeps all of them away, whatever scopes they need.
   */
  scopes: string[] | false | null | undefined;
}

/**
 * - An agent inbox key speaks for one hosted agent and never reaches the user's own data.
 * - Any other API key reaches what its scopes allow.
 * - A token issued for this endpoint reaches everything here: the consent page says so, and it
 *   works nowhere else.
 * - Every other token reaches what it does in the REST API, e.g. all of it for a sign-in.
 */
export const resolveMcpReach = (c: Context): McpReach => {
  const authType = c.get('authType') as string | null;
  const scopes = c.get('apiKeyScopes') as string[] | null | undefined;

  if (authType === 'apikey') {
    const inboxAgentId = resolveAgentInboxAgentId(scopes);
    if (inboxAgentId) return { asUser: false, inboxAgentId, scopes: false };
    return { asUser: isFullAccessApiKey(scopes), scopes };
  }
  // No person has agreed to a token that an app got for itself, so its own scopes bound it.
  if (authType === 'oauth_client') return { asUser: false, scopes: scopes ?? [] };
  if (isMcpAudience((c.get('authData') as { aud?: unknown } | null | undefined)?.aud))
    return { asUser: true, scopes: undefined };
  return { asUser: scopes === undefined, scopes };
};
