import { describe, expect, it } from 'vitest';

import { consentViewFor } from './consentView';

describe('consentViewFor', () => {
  it('asks the user to confirm a desktop sign-in instead of submitting it', () => {
    expect(consentViewFor({ clientId: 'lobehub-desktop' })).toBe('desktop');
    expect(consentViewFor({ clientId: 'lobot-desktop' })).toBe('desktop');
    expect(consentViewFor({ clientId: 'lobehub-desktop', signInConfirmed: false })).toBe('desktop');
  });

  it('submits a desktop sign-in the user already confirmed on the login page', () => {
    expect(consentViewFor({ clientId: 'lobehub-desktop', signInConfirmed: true })).toBe('auto');
  });

  it('keeps submitting built-in apps that receive the code on a redirect of their own', () => {
    expect(consentViewFor({ clientId: 'lobehub-mobile' })).toBe('auto');
    expect(consentViewFor({ clientId: 'lobot-mobile' })).toBe('auto');
    expect(consentViewFor({ clientId: 'lobehub-market' })).toBe('auto');
  });

  it('shows the full consent page to other clients', () => {
    expect(consentViewFor({ clientId: 'some-third-party-app' })).toBe('full');
    expect(consentViewFor({ clientId: 'some-third-party-app', signInConfirmed: true })).toBe(
      'full',
    );
  });
});
