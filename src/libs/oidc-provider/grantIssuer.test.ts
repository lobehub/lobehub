import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ OIDC_ISSUER_ORIGIN: undefined as string | undefined }));

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com' } }));
vi.mock('@/envs/auth', () => ({ authEnv: auth }));

const { GRANT_ISSUER_KEY, grantIssuerOf, issuerForContext, withGrantIssuer } =
  await import('./grantIssuer');

afterEach(() => {
  auth.OIDC_ISSUER_ORIGIN = undefined;
});

describe('grant issuer', () => {
  it('treats a grant stored before issuers were recorded as the old issuer', () => {
    auth.OIDC_ISSUER_ORIGIN = 'https://lobehub.com';

    expect(grantIssuerOf({ accountId: 'u' })).toBe('https://app.lobehub.com/oidc');
    expect(grantIssuerOf({ [GRANT_ISSUER_KEY]: 'https://lobehub.com/oidc' })).toBe(
      'https://lobehub.com/oidc',
    );
  });

  it('records the current issuer on a new grant', () => {
    expect(withGrantIssuer({ accountId: 'u' }, undefined)).toEqual({
      accountId: 'u',
      [GRANT_ISSUER_KEY]: 'https://app.lobehub.com/oidc',
    });

    auth.OIDC_ISSUER_ORIGIN = 'https://lobehub.com';
    expect(withGrantIssuer({ accountId: 'u' }, undefined)[GRANT_ISSUER_KEY]).toBe(
      'https://lobehub.com/oidc',
    );
  });

  it('keeps the issuer of the grant an update replaces', () => {
    auth.OIDC_ISSUER_ORIGIN = 'https://lobehub.com';

    // A pre-move grant re-saved (e.g. reused by a new authorization) stays on the old issuer.
    expect(withGrantIssuer({ accountId: 'u' }, { accountId: 'u' })[GRANT_ISSUER_KEY]).toBe(
      'https://app.lobehub.com/oidc',
    );
    expect(
      withGrantIssuer(
        { accountId: 'u', [GRANT_ISSUER_KEY]: 'https://lobehub.com/oidc' },
        { [GRANT_ISSUER_KEY]: 'https://elsewhere.example/oidc' },
      )[GRANT_ISSUER_KEY],
    ).toBe('https://elsewhere.example/oidc');
  });

  it('answers with the issuer of the grant the request is serving, else the default', () => {
    const fallback = 'https://lobehub.com/oidc';

    expect(issuerForContext(undefined, fallback)).toBe(fallback);
    expect(issuerForContext({ oidc: { entities: {} } }, fallback)).toBe(fallback);
    // A grant loaded without going through the adapter (none recorded) gets the default.
    expect(issuerForContext({ oidc: { entities: { Grant: { jti: 'g1' } } } }, fallback)).toBe(
      fallback,
    );
  });
});
