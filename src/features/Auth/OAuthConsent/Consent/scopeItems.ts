import { isOAuthApiScope } from '@lobechat/const';

import { scopeDescriptionKey } from './scopeDescription';

/** Scope families with their own icon; any other family falls back to `other`. */
const ICON_FAMILIES = [
  'acceptance',
  'agent',
  'artboard',
  'artifact',
  'bot',
  'chat',
  'dashboard',
  'device',
  'document',
  'eval',
  'file',
  'generation',
  'knowledge',
  'mcp',
  'model',
  'oauth_app',
  'project',
  'run',
  'share',
  'sync',
  'tool',
  'trace',
  'trash',
  'usage',
  'user',
  'widget',
  'workspace',
] as const;

export type ScopeItemIcon = (typeof ICON_FAMILIES)[number] | 'identity' | 'keepAlive' | 'other';

const ICON_FAMILY_SET: ReadonlySet<string> = new Set(ICON_FAMILIES);

/** The second-line copy the grouped rows use (namespace `oauth`). */
export type ScopeDetailKey =
  | 'consent.item.api.detail'
  | 'consent.item.identity.email'
  | 'consent.item.identity.profile'
  | 'consent.item.identity.profileAndEmail'
  | 'consent.item.keepAlive.detail'
  | 'consent.item.mcp.detail'
  | 'consent.item.mcpInbox.detail';

/** One row of the consent page's permission list. */
export interface ScopeItem {
  /** The raw API scope, shown small for API scopes only. */
  code?: string;
  /** i18n key (namespace `oauth`) of the row's second line, if any. */
  detailKey?: ScopeDetailKey;
  icon: ScopeItemIcon;
  key: string;
  /** i18n key (namespace `oauth`) of the row's title. */
  titleKey: string;
}

/** Scopes that let the app do more than one line can say. */
const SCOPE_DETAILS: Record<string, ScopeDetailKey> = {
  'api': 'consent.item.api.detail',
  'mcp': 'consent.item.mcp.detail',
  'mcp:inbox': 'consent.item.mcpInbox.detail',
};

const IDENTITY_SCOPES = new Set(['openid', 'profile', 'email']);

const iconFor = (scope: string): ScopeItemIcon => {
  const family = scope.split(':')[0];
  return ICON_FAMILY_SET.has(family) ? (family as ScopeItemIcon) : 'other';
};

/**
 * Turn the requested scopes into the rows the consent page lists.
 *
 * The sign-in scopes (`openid`, `profile`, `email`) say one thing to the user —
 * the app learns who they are — so they share one row naming what it reads.
 * `offline_access` is the connection lasting until revoked, listed last. Every
 * other scope keeps its own row, in request order.
 */
export const scopeItemsFor = (
  scopes: string[],
  reviewKind?: 'acceptance' | 'site',
): ScopeItem[] => {
  const items: ScopeItem[] = [];
  const identity = scopes.filter((scope) => IDENTITY_SCOPES.has(scope));

  if (identity.length > 0) {
    const readsProfile = identity.includes('profile');
    const readsEmail = identity.includes('email');
    items.push({
      detailKey:
        readsProfile && readsEmail
          ? 'consent.item.identity.profileAndEmail'
          : readsProfile
            ? 'consent.item.identity.profile'
            : readsEmail
              ? 'consent.item.identity.email'
              : undefined,
      icon: 'identity',
      key: 'identity',
      titleKey: 'consent.item.identity.title',
    });
  }

  for (const scope of scopes) {
    if (IDENTITY_SCOPES.has(scope) || scope === 'offline_access') continue;
    items.push({
      code: isOAuthApiScope(scope) ? scope : undefined,
      detailKey: SCOPE_DETAILS[scope],
      icon: iconFor(scope),
      key: scope,
      titleKey: scopeDescriptionKey(scope, reviewKind),
    });
  }

  if (scopes.includes('offline_access'))
    items.push({
      detailKey: 'consent.item.keepAlive.detail',
      icon: 'keepAlive',
      key: 'offline_access',
      titleKey: 'consent.item.keepAlive.title',
    });

  return items;
};

/** The host the app sends the user back to, shown under the title; undefined for custom schemes. */
export const redirectHostOf = (redirectUri?: string): string | undefined => {
  if (!redirectUri) return undefined;
  try {
    const url = new URL(redirectUri);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host : undefined;
  } catch {
    return undefined;
  }
};
