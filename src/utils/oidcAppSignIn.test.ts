import { describe, expect, it, vi } from 'vitest';

import {
  APP_SIGN_IN_PAGE_PATHS,
  findAppSignIn,
  findAppSignInForAuthorization,
  findAppSignInPage,
  resolveSignInPath,
} from './oidcAppSignIn';

const EXAMPLE_APP = vi.hoisted(() => ({
  appName: 'Example',
  clientIds: ['example-desktop', 'example-mobile'],
  signInPath: '/signin/example',
  signUpPath: '/signup/example',
}));

/** An app with sign-in pages of its own; the open-source default lists none. */
vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BUSINESS_OIDC_APP_SIGN_INS: [EXAMPLE_APP],
}));

describe('findAppSignIn', () => {
  it('finds the app by any of its clients and nothing for other values', () => {
    expect(findAppSignIn('example-mobile')).toBe(EXAMPLE_APP);
    expect(findAppSignIn('lobehub-desktop')).toBeUndefined();
    expect(findAppSignIn('')).toBeUndefined();
    expect(findAppSignIn(undefined)).toBeUndefined();
    expect(findAppSignIn(['example-desktop'])).toBeUndefined();
  });
});

describe('findAppSignInForAuthorization', () => {
  it('matches an authorization for either client of the app, relative or absolute', () => {
    expect(findAppSignInForAuthorization('/oidc/auth?client_id=example-desktop&state=s')).toBe(
      EXAMPLE_APP,
    );
    expect(
      findAppSignInForAuthorization('https://lobehub.com/oidc/auth?client_id=example-mobile'),
    ).toBe(EXAMPLE_APP);
  });

  it('rejects other clients and other paths', () => {
    expect(findAppSignInForAuthorization('/oidc/auth?client_id=lobehub-desktop')).toBeUndefined();
    expect(findAppSignInForAuthorization('/oidc/token?client_id=example-desktop')).toBeUndefined();
    expect(findAppSignInForAuthorization('/chat')).toBeUndefined();
  });
});

describe('findAppSignInPage', () => {
  it('names the page each app path shows', () => {
    expect(findAppSignInPage('/signin/example')).toEqual({ app: EXAMPLE_APP, page: 'signIn' });
    expect(findAppSignInPage('/signup/example')).toEqual({ app: EXAMPLE_APP, page: 'signUp' });
    expect(findAppSignInPage('/signin')).toBeUndefined();
  });
});

describe('resolveSignInPath', () => {
  it("sends the app's authorizations to its entry page and the rest to /signin", () => {
    expect(resolveSignInPath('/oidc/auth?client_id=example-desktop')).toBe('/signin/example');
    expect(resolveSignInPath('/oidc/auth?client_id=lobehub-desktop')).toBe('/signin');
    expect(resolveSignInPath('/settings')).toBe('/signin');
  });
});

it('makes every app page public', () => {
  expect(APP_SIGN_IN_PAGE_PATHS).toEqual(['/signin/example', '/signup/example']);
});
