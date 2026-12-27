// @vitest-environment node
import type { ConnectorOIDCConfig } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { resolveReAddedOAuthClient } from './reAddedOAuthClient';

const url = 'https://mcp.example';
const dcr: ConnectorOIDCConfig = {
  clientId: 'issued',
  clientSecret: 'issued-secret',
  scheme: 'dcr',
  scopes: ['tools'],
};
const registered: ConnectorOIDCConfig = {
  clientId: 'mine',
  clientSecret: 'old-secret',
  issuer: 'https://as.example',
  scheme: 'pre_registration',
};

const resolve = (
  stored: ConnectorOIDCConfig | null,
  added: ConnectorOIDCConfig | null,
  next: { credentials?: string; mcpServerUrl?: string } = {},
) =>
  resolveReAddedOAuthClient(
    { mcpServerUrl: url, oidcConfig: stored },
    { credentials: null, mcpServerUrl: url, oidcConfig: added, ...next },
  );

describe('resolveReAddedOAuthClient', () => {
  it('keeps the client the server issued', () => {
    expect(resolve(dcr, { scheme: 'dcr' })).toEqual(dcr);
  });

  it('keeps the stored scopes when the add names none', () => {
    expect(resolve(dcr, { scheme: 'dcr', scopes: [] })).toEqual(dcr);
    expect(resolve(dcr, { scheme: 'dcr', scopes: ['more'] })?.scopes).toEqual(['more']);
  });

  it('keeps a pre-registered client and takes its new secret', () => {
    expect(resolve(registered, { ...registered, clientSecret: 'new-secret' })).toEqual({
      ...registered,
      clientSecret: 'new-secret',
    });
  });

  it.each([
    ['another client', () => resolve(registered, { ...registered, clientId: 'other' })],
    ['an issued client instead of a registered one', () => resolve(registered, { scheme: 'dcr' })],
    ['a registered client instead of an issued one', () => resolve(dcr, registered)],
    [
      'another server',
      () => resolve(dcr, { scheme: 'dcr' }, { mcpServerUrl: 'https://b.example' }),
    ],
    ['static credentials', () => resolve(dcr, { scheme: 'dcr' }, { credentials: '{}' })],
    ['no OAuth', () => resolve(dcr, null)],
    ['OAuth on a connector without it', () => resolve(null, { scheme: 'dcr' })],
  ])('keeps nothing when the add moves to %s', (_, run) => {
    expect(run()).toBeUndefined();
  });
});
