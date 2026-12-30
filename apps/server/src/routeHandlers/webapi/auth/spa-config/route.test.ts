// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const mocks = vi.hoisted(() => ({
  appEnv: { CDN_USE_GLOBAL: true },
  authEnv: { ENABLE_OIDC: true },
  buildAnalyticsConfig: vi.fn(() => ({
    posthog: { debug: false, host: 'https://ph', key: 'phc' },
  })),
  getServerAuthConfig: vi.fn(() => ({
    appOrigin: 'https://app.example.com',
    disableEmailPassword: false,
    enableEmailVerification: true,
    enableLegacyPasskey: true,
    enableMagicLink: false,
    oAuthSSOProviders: ['github'],
  })),
  getServerFeatureFlagsValue: vi.fn(() => ({ auth_captcha: true })),
}));

vi.mock('@/config/featureFlags', () => ({
  getServerFeatureFlagsValue: mocks.getServerFeatureFlagsValue,
}));

vi.mock('@/envs/app', () => ({ appEnv: mocks.appEnv }));

vi.mock('@/envs/auth', () => ({ authEnv: mocks.authEnv }));

vi.mock('@/libs/spaHtml', () => ({
  buildAnalyticsConfig: mocks.buildAnalyticsConfig,
}));

vi.mock('@/server/globalConfig/getServerAuthConfig', () => ({
  getServerAuthConfig: mocks.getServerAuthConfig,
}));

describe('GET /webapi/auth/spa-config', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes the env-level feature flags the auth shell maps onto state', async () => {
    const response = await GET();
    const body = await response.json();

    expect(mocks.getServerFeatureFlagsValue).toHaveBeenCalled();
    expect(body.featureFlags).toEqual({ auth_captcha: true });
  });

  it('tells the sign-in page whether legacy passkeys still work', async () => {
    const body = await (await GET()).json();

    expect(body.config.enableLegacyPasskey).toBe(true);
  });

  it('tells the sign-in page where the app runs, so it can return there', async () => {
    const body = await (await GET()).json();

    expect(body.config.appOrigin).toBe('https://app.example.com');
  });
});
