import { describe, expect, it, vi } from 'vitest';

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com/some/path' } }));

const { oidcIssuerOrigin, oidcIssuerUrl } = await import('./issuer');

describe('OIDC issuer', () => {
  it("is below APP_URL's origin", () => {
    expect(oidcIssuerOrigin()).toBe('https://app.lobehub.com');
    expect(oidcIssuerUrl()).toBe('https://app.lobehub.com/oidc');
  });
});
