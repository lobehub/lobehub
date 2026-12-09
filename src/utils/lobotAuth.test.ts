import { describe, expect, it } from 'vitest';

import { isLobotAuthorization, resolveSignInPath } from './lobotAuth';

describe('isLobotAuthorization', () => {
  it('matches an authorization for either Lobot app, relative or absolute', () => {
    expect(isLobotAuthorization('/oidc/auth?client_id=lobot-desktop&state=s')).toBe(true);
    expect(isLobotAuthorization('https://lobehub.com/oidc/auth?client_id=lobot-mobile')).toBe(true);
  });

  it('rejects other clients and other paths', () => {
    expect(isLobotAuthorization('/oidc/auth?client_id=lobehub-desktop')).toBe(false);
    expect(isLobotAuthorization('/oidc/token?client_id=lobot-desktop')).toBe(false);
    expect(isLobotAuthorization('/chat')).toBe(false);
  });
});

describe('resolveSignInPath', () => {
  it('sends Lobot authorizations to the Lobot entry page and the rest to /signin', () => {
    expect(resolveSignInPath('/oidc/auth?client_id=lobot-desktop')).toBe('/signin/lobot');
    expect(resolveSignInPath('/oidc/auth?client_id=lobehub-desktop')).toBe('/signin');
    expect(resolveSignInPath('/settings')).toBe('/signin');
  });
});
