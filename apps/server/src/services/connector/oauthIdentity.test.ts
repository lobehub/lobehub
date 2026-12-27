// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  connectorCallbackOrigins,
  getAppConnectorOAuthIdentity,
  resolveConnectorOAuthIdentity,
} from './oauthIdentity';

const { appEnv, authEnv } = vi.hoisted(() => ({
  appEnv: { APP_URL: 'https://lobe.example.com' },
  authEnv: {} as { CONNECTOR_OAUTH_URL?: string },
}));
vi.mock('@/envs/app', () => ({ appEnv }));
vi.mock('@/envs/auth', () => ({ authEnv }));

const app = {
  callbackUrl: 'https://lobe.example.com/oauth/connector/callback',
  clientMetadataUrl: 'https://lobe.example.com/oauth/connector/client-metadata.json',
  redirectUri: 'https://lobe.example.com/oauth/connector/callback',
};
const configured = {
  callbackUrl: 'https://lobe.example.com/oauth/connector/callback',
  clientMetadataUrl: 'https://id.example.com/connector/client-metadata.json',
  redirectUri: 'https://id.example.com/connector/callback',
};
const started = (redirectUri: string) => ({ clientId: 'client', redirectUri });

beforeEach(() => {
  appEnv.APP_URL = 'https://lobe.example.com';
  authEnv.CONNECTOR_OAUTH_URL = 'https://id.example.com/connector';
});

describe('resolveConnectorOAuthIdentity', () => {
  describe('a new connector', () => {
    const create = (acceptsCallbackUrl = true) =>
      resolveConnectorOAuthIdentity({ acceptsCallbackUrl, existing: { clientId: undefined } });

    it('uses the address in CONNECTOR_OAUTH_URL', () => {
      expect(create()).toEqual(configured);
      authEnv.CONNECTOR_OAUTH_URL += '/';
      expect(create()).toEqual(configured);
    });

    it('uses APP_URL without one', () => {
      authEnv.CONNECTOR_OAUTH_URL = undefined;
      expect(create()).toEqual(app);
    });

    it('uses APP_URL for a caller that waits at the redirect URI', () => {
      expect(create(false)).toEqual(app);
    });

    // The page there compares the origin of the answer with this.
    it.each(['https://app.lobehub.com', 'https://lobehub.com'])(
      'ends on the main site of the official cloud at %s',
      (url) => {
        appEnv.APP_URL = url;
        expect(create()).toEqual({
          ...configured,
          callbackUrl: 'https://lobehub.com/oauth/connector/callback',
        });
      },
    );
  });

  describe('a connector that has a client', () => {
    const resolve = (existing: { clientId?: string; redirectUri?: string }) =>
      resolveConnectorOAuthIdentity({ acceptsCallbackUrl: true, existing });

    it('stays at APP_URL when it started there', () => {
      expect(resolve(started(app.redirectUri))).toEqual(app);
      // Stored before the redirect URI was, or registered by a caller that did not send it.
      expect(resolve({ clientId: 'client' })).toEqual(app);
    });

    it('tells a caller that cannot follow it which identity it has', () => {
      expect(resolveConnectorOAuthIdentity({ existing: started(configured.redirectUri) })).toEqual(
        configured,
      );
    });

    it('follows APP_URL when the deployment has moved', () => {
      const old = started('https://old.example.com/oauth/connector/callback');
      expect(resolve(old)).toEqual(app);
      authEnv.CONNECTOR_OAUTH_URL = undefined;
      expect(resolve(old)).toEqual(app);
    });

    it('never sends codes to an address that is not ours', () => {
      // The client may write the stored redirect URI.
      expect(resolve(started('https://evil.example/callback'))).toEqual(app);
    });
  });

  it('keeps the host a connector started at on the official cloud', () => {
    const at = (origin: string) => ({
      callbackUrl: `${origin}/oauth/connector/callback`,
      clientMetadataUrl: `${origin}/oauth/connector/client-metadata.json`,
      redirectUri: `${origin}/oauth/connector/callback`,
    });
    const before = at('https://app.lobehub.com');
    appEnv.APP_URL = 'https://lobehub.com';

    expect(connectorCallbackOrigins()).toEqual(['https://lobehub.com', 'https://app.lobehub.com']);
    expect(getAppConnectorOAuthIdentity()).toEqual(at('https://lobehub.com'));
    expect(resolveConnectorOAuthIdentity({ existing: started(before.redirectUri) })).toEqual(
      before,
    );
  });
});
