import { describe, expect, it } from 'vitest';

import { redirectHostOf, scopeItemsFor } from './scopeItems';

describe('scopeItemsFor', () => {
  it('gives each scope family its own icon and falls back for unknown ones', () => {
    const items = scopeItemsFor(['file:read', 'model:invoke', 'workspace:read', 'future:thing']);

    expect(items.map((item) => item.icon)).toEqual(['file', 'model', 'workspace', 'other']);
  });

  it('folds the sign-in scopes into one row and lists offline access last', () => {
    const items = scopeItemsFor([
      'openid',
      'offline_access',
      'profile',
      'email',
      'generation:write',
    ]);

    expect(items.map((item) => item.key)).toEqual([
      'identity',
      'generation:write',
      'offline_access',
    ]);
    expect(items[0]).toMatchObject({
      detailKey: 'consent.item.identity.profileAndEmail',
      titleKey: 'consent.item.identity.title',
    });
    expect(items[1]).toMatchObject({
      code: 'generation:write',
      icon: 'generation',
      titleKey: 'consent.scope.generation-write',
    });
  });

  it('says in a second line what the MCP server lets the app do', () => {
    expect(scopeItemsFor(['mcp', 'mcp:inbox'])).toEqual([
      {
        code: undefined,
        detailKey: 'consent.item.mcp.detail',
        icon: 'mcp',
        key: 'mcp',
        titleKey: 'consent.scope.mcp',
      },
      {
        code: undefined,
        detailKey: 'consent.item.mcpInbox.detail',
        icon: 'mcp',
        key: 'mcp:inbox',
        titleKey: 'consent.scope.mcp-inbox',
      },
    ]);
  });

  it('says in a second line what all of the API means', () => {
    expect(scopeItemsFor(['api'])).toEqual([
      {
        code: undefined,
        detailKey: 'consent.item.api.detail',
        icon: 'other',
        key: 'api',
        titleKey: 'consent.scope.api',
      },
    ]);
  });

  it('names only what the identity row actually reads', () => {
    expect(scopeItemsFor(['openid'])[0].detailKey).toBeUndefined();
    expect(scopeItemsFor(['openid', 'email'])[0].detailKey).toBe('consent.item.identity.email');
    expect(scopeItemsFor(['openid', 'profile'])[0].detailKey).toBe('consent.item.identity.profile');
  });

  it('keeps the site wording of the acceptance review scope', () => {
    expect(scopeItemsFor(['acceptance:review'], 'site')[0].titleKey).toBe(
      'consent.scope.acceptance-review-site',
    );
  });
});

describe('redirectHostOf', () => {
  it('shows web hosts and hides custom schemes', () => {
    expect(redirectHostOf('https://sheafing.com/api/auth/callback')).toBe('sheafing.com');
    expect(redirectHostOf('http://localhost:9876/callback')).toBe('localhost:9876');
    expect(redirectHostOf('lobehub://oauth/callback')).toBeUndefined();
    expect(redirectHostOf(undefined)).toBeUndefined();
  });
});
