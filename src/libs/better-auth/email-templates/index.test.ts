import type * as BusinessConst from '@lobechat/business-const';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getChangeEmailVerificationTemplate,
  getExistingAccountEmailTemplate,
  getMagicLinkEmailTemplate,
  getResetPasswordEmailTemplate,
  getVerificationEmailTemplate,
  getVerificationOTPEmailTemplate,
  getWorkspaceInviteEmailTemplate,
  getWorkspaceMemberRemovedEmailTemplate,
} from './index';

const templates = [
  getExistingAccountEmailTemplate({
    emailVerified: true,
    locale: 'en-US',
    signInUrl: 'https://example.com/signin',
  }),
  getChangeEmailVerificationTemplate({
    expiresInSeconds: 3600,
    url: 'https://example.com/change-email',
  }),
  getMagicLinkEmailTemplate({
    expiresInSeconds: 600,
    url: 'https://example.com/sign-in',
  }),
  getResetPasswordEmailTemplate({ url: 'https://example.com/reset-password' }),
  getVerificationEmailTemplate({
    expiresInSeconds: 3600,
    url: 'https://example.com/verify-email',
  }),
  getVerificationOTPEmailTemplate({ expiresInSeconds: 600, otp: '123456' }),
  getWorkspaceInviteEmailTemplate({
    expiresInDays: 7,
    role: 'member',
    url: 'https://example.com/invite',
    workspaceName: 'Example Workspace',
  }),
  getWorkspaceMemberRemovedEmailTemplate({
    reason: 'removed_by_owner',
    workspaceName: 'Example Workspace',
  }),
];

describe('email templates', () => {
  it.each(templates)(
    'includes support email and Discord links in HTML and plain text',
    (template) => {
      expect(template.html).toContain('href="mailto:support@lobehub.com"');
      expect(template.html).toContain('https://discord.gg/');
      expect(template.text).toContain('support@lobehub.com');
      expect(template.text).toContain('https://discord.gg/');
    },
  );

  it.each(templates)("shows LobeHub's icon before the brand name, not an emoji", (template) => {
    expect(template.html).toContain(
      '<img src="https://hub-apac-1.lobeobjects.space/lobehub-desktop-icon.png"',
    );
    expect(template.html).not.toContain('🤯');
  });
});

describe('email templates under custom branding', () => {
  afterEach(() => {
    vi.doUnmock('@lobechat/business-const');
    vi.resetModules();
  });

  // These templates never pass through i18next, so the locale brand
  // post-processor can't reach them — every brand mention has to come from the
  // slot. Render each one under a renamed brand and require no upstream name
  // anywhere in what is mailed.
  it('mail no upstream brand name in the subject, HTML or plain text', async () => {
    vi.resetModules();
    vi.doMock('@lobechat/business-const', async (importOriginal) => ({
      ...(await importOriginal<typeof BusinessConst>()),
      BRANDING_NAME: 'Acme',
      COPYRIGHT_FULL: '© Acme Inc. All rights reserved.',
      ORG_NAME: 'Acme Inc',
    }));
    // Under vitest 5 a `doMock` only lands once the test file itself imports
    // something, so pull the mocked module in before the templates.
    await import('@lobechat/business-const');
    const T = await import('./index');

    const rendered = [
      T.getExistingAccountEmailTemplate({
        emailVerified: false,
        locale: 'en-US',
        signInUrl: 'https://x.test',
      }),
      T.getChangeEmailVerificationTemplate({ expiresInSeconds: 3600, url: 'https://x.test' }),
      T.getMagicLinkEmailTemplate({ expiresInSeconds: 600, url: 'https://x.test' }),
      T.getResetPasswordEmailTemplate({ url: 'https://x.test' }),
      T.getVerificationEmailTemplate({ expiresInSeconds: 3600, url: 'https://x.test' }),
      T.getVerificationOTPEmailTemplate({ expiresInSeconds: 600, otp: '123456' }),
      T.getWorkspaceInviteEmailTemplate({
        expiresInDays: 7,
        role: 'member',
        url: 'https://x.test',
        workspaceName: 'WS',
      }),
      T.getWorkspaceMemberRemovedEmailTemplate({ reason: 'removed_by_owner', workspaceName: 'WS' }),
    ];

    for (const { html, subject, text } of rendered) {
      for (const part of [html, subject, text]) {
        expect(part).not.toMatch(/LobeHub|LobeChat|Lobe AI/);
      }
      // Without a logo of its own, a custom brand shows only its name, as `ProductLogo` does.
      expect(html).not.toContain('lobehub-desktop-icon');
      expect(html).toContain('Acme');
    }
  });
});

describe('verification email for an app with its own sign-in', () => {
  it("shows the app's name and icon instead of the product brand", () => {
    const { html, subject } = getVerificationEmailTemplate({
      app: { logoUrl: 'https://cdn.example.com/app-icon.png', name: 'Example App' },
      expiresInSeconds: 3600,
      url: 'https://example.com/verify-email',
    });

    expect(subject).toBe('Verify Your Email - Example App');
    expect(html).toContain('<img src="https://cdn.example.com/app-icon.png"');
    expect(html).toContain('Thanks for creating an account with Example App.');
    expect(html).not.toContain('🤯');
  });

  it('shows the sign-up code next to the link only when there is one', () => {
    const params = { expiresInSeconds: 3600, url: 'https://example.com/verify-email' };
    const withCode = getVerificationEmailTemplate({
      ...params,
      code: '482913',
      codeExpiresInSeconds: 600,
    });

    for (const content of [withCode.html, withCode.text]) {
      expect(content).toContain('482913');
      expect(content).toContain('10 minutes');
    }
    expect(getVerificationEmailTemplate(params).html).not.toContain('enter this code');
  });
});
