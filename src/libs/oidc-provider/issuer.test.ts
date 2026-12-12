import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ OIDC_ISSUER_ORIGIN: undefined as string | undefined }));

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com/some/path' } }));
vi.mock('@/envs/auth', () => ({ authEnv: auth }));

const { oidcIssuerOrigin, oidcIssuerUrl } = await import('./issuer');

afterEach(() => {
  auth.OIDC_ISSUER_ORIGIN = undefined;
});

describe('OIDC issuer', () => {
  it("defaults to APP_URL's origin", () => {
    expect(oidcIssuerOrigin()).toBe('https://app.lobehub.com');
    expect(oidcIssuerUrl()).toBe('https://app.lobehub.com/oidc');
  });

  it('follows OIDC_ISSUER_ORIGIN, keeping only its origin', () => {
    auth.OIDC_ISSUER_ORIGIN = 'https://lobehub.com/';
    expect(oidcIssuerOrigin()).toBe('https://lobehub.com');
    expect(oidcIssuerUrl()).toBe('https://lobehub.com/oidc');
  });
});
