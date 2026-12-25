import { describe, expect, it, vi } from 'vitest';

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com' } }));

const { GRANT_ISSUER_KEY, grantIssuerOf, issuerForContext, withGrantIssuer } =
  await import('./grantIssuer');

const OWN = 'https://app.lobehub.com/oidc';
const OTHER = 'https://oidc.example.com';

describe('grant issuer', () => {
  it('takes a grant without a recorded issuer for one of its own', () => {
    expect(grantIssuerOf({ accountId: 'u' })).toBe(OWN);
    expect(grantIssuerOf({ [GRANT_ISSUER_KEY]: OTHER })).toBe(OTHER);
  });

  it('records the issuer on a new grant', () => {
    expect(withGrantIssuer({ accountId: 'u' }, undefined)).toEqual({
      accountId: 'u',
      [GRANT_ISSUER_KEY]: OWN,
    });
  });

  it('keeps the issuer of the grant an update replaces', () => {
    expect(withGrantIssuer({ accountId: 'u' }, { accountId: 'u' })[GRANT_ISSUER_KEY]).toBe(OWN);
    expect(
      withGrantIssuer(
        { accountId: 'u', [GRANT_ISSUER_KEY]: OWN },
        { accountId: 'u', [GRANT_ISSUER_KEY]: OTHER },
      )[GRANT_ISSUER_KEY],
    ).toBe(OTHER);
  });

  it('answers with the default when the request serves no known grant', () => {
    expect(issuerForContext(undefined, OWN)).toBe(OWN);
    expect(issuerForContext({ oidc: { entities: {} } }, OWN)).toBe(OWN);
    // A grant loaded without going through the adapter (none recorded) gets the default.
    expect(issuerForContext({ oidc: { entities: { Grant: { jti: 'g1' } } } }, OWN)).toBe(OWN);
  });
});
