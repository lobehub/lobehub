// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  connectorCallbackOrigins,
  ConnectorOAuthIdentityUnavailableError,
  getAppConnectorOAuthIdentity,
  resolveConnectorOAuthIdentity,
} from './oauthIdentity';

const { appEnv, edgeConfig } = vi.hoisted(() => ({
  appEnv: { APP_URL: 'https://lobe.example.com' },
  edgeConfig: { getValue: vi.fn(), isEnabled: vi.fn() },
}));
vi.mock('@/envs/app', () => ({ appEnv }));
vi.mock('@/server/services/edgeConfig', () => ({
  EdgeConfig: class {
    static isEnabled = edgeConfig.isEnabled;
    getValue = edgeConfig.getValue;
  },
}));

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
  edgeConfig.isEnabled.mockReset().mockReturnValue(true);
  edgeConfig.getValue.mockReset().mockResolvedValue({ ...configured, enabled: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('resolveConnectorOAuthIdentity', () => {
  const create = (acceptsCallbackUrl = true) =>
    resolveConnectorOAuthIdentity({ acceptsCallbackUrl, existing: { clientId: undefined } });

  describe('a new connector', () => {
    it('uses the configured identity once it is switched on', async () => {
      await expect(create()).resolves.toEqual(configured);
      expect(edgeConfig.getValue).toHaveBeenCalledWith('connector_oauth_identity');
    });

    it.each([
      ['is not set', undefined],
      ['is null', null],
      ['is switched off', { ...configured, enabled: false }],
      ['is incomplete', { enabled: true, redirectUri: configured.redirectUri }],
      ['is not https', { ...configured, enabled: true, redirectUri: 'http://id.example.com/cb' }],
      ['is local', { ...configured, clientMetadataUrl: 'https://localhost/doc', enabled: true }],
    ])('uses APP_URL while the item %s', async (_, value) => {
      edgeConfig.getValue.mockResolvedValue(value);
      await expect(create()).resolves.toEqual(app);
    });

    it('uses APP_URL without Edge Config, or while it cannot be read', async () => {
      edgeConfig.getValue.mockRejectedValue(new Error('down'));
      await expect(create()).resolves.toEqual(app);

      edgeConfig.isEnabled.mockReturnValue(false);
      edgeConfig.getValue.mockClear();
      await expect(create()).resolves.toEqual(app);
      expect(edgeConfig.getValue).not.toHaveBeenCalled();
    });

    it('uses APP_URL for a caller that waits at the redirect URI', async () => {
      await expect(create(false)).resolves.toEqual(app);
    });
  });

  describe('a connector that has a client', () => {
    const resolve = (existing: { clientId?: string; redirectUri?: string }) =>
      resolveConnectorOAuthIdentity({ acceptsCallbackUrl: true, existing });

    it('stays at APP_URL after the configured identity is switched on', async () => {
      await expect(resolve(started(app.redirectUri))).resolves.toEqual(app);
      // Stored before the redirect URI was, or registered by a caller that did not send it.
      await expect(resolve({ clientId: 'client' })).resolves.toEqual(app);
      expect(edgeConfig.getValue).not.toHaveBeenCalled();
    });

    it('keeps the configured identity after it is switched off', async () => {
      edgeConfig.getValue.mockResolvedValue({ ...configured, enabled: false });
      await expect(resolve(started(configured.redirectUri))).resolves.toEqual(configured);
    });

    it('tells a caller that cannot follow it which identity that is', async () => {
      await expect(
        resolveConnectorOAuthIdentity({ existing: started(configured.redirectUri) }),
      ).resolves.toEqual(configured);
    });

    it.each([
      ['cannot be read', () => edgeConfig.getValue.mockRejectedValue(new Error('down'))],
      ['is broken', () => edgeConfig.getValue.mockResolvedValue({ enabled: true })],
    ])('does not get another client while the item %s', async (_, arrange) => {
      arrange();
      await expect(resolve(started(configured.redirectUri))).rejects.toBeInstanceOf(
        ConnectorOAuthIdentityUnavailableError,
      );
    });

    it('follows APP_URL when the deployment has moved', async () => {
      const old = started('https://old.example.com/oauth/connector/callback');
      await expect(resolve(old)).resolves.toEqual(app);
      edgeConfig.isEnabled.mockReturnValue(false);
      await expect(resolve(old)).resolves.toEqual(app);
    });

    it('never sends codes to an address that is not ours', async () => {
      // The client may write the stored redirect URI.
      await expect(resolve(started('https://evil.example/callback'))).resolves.toEqual(app);
    });
  });

  it('keeps the host a connector started at on the official cloud', async () => {
    const at = (origin: string) => ({
      callbackUrl: `${origin}/oauth/connector/callback`,
      clientMetadataUrl: `${origin}/oauth/connector/client-metadata.json`,
      redirectUri: `${origin}/oauth/connector/callback`,
    });
    const before = at('https://app.lobehub.com');
    appEnv.APP_URL = 'https://lobehub.com';

    expect(connectorCallbackOrigins()).toEqual(['https://lobehub.com', 'https://app.lobehub.com']);
    expect(getAppConnectorOAuthIdentity()).toEqual(at('https://lobehub.com'));
    await expect(
      resolveConnectorOAuthIdentity({ existing: started(before.redirectUri) }),
    ).resolves.toEqual(before);
  });
});
