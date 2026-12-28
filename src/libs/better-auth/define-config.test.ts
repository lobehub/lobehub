import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const authHandler = vi.fn(async () => new Response(null));

  return {
    appEnv: { APP_URL: 'https://example.com' },
    authEnv: {
      AUTH_DISABLE_EMAIL_PASSWORD: false,
      AUTH_EMAIL_VERIFICATION: true,
      AUTH_ENABLE_MAGIC_LINK: false,
      AUTH_SECRET: 'test-secret',
      AUTH_SSO_PROVIDERS: '',
      AUTH_TRUSTED_SSO_PROVIDERS: undefined as string | undefined,
    },
    authHandler,
    betterAuth: vi.fn((options) => ({ ...options, handler: authHandler })),
    clearMismatchedOIDCSession: vi.fn(),
    createPasskeyPlugin: vi.fn(() => ({ id: 'passkey' })),
    EnvHttpProxyAgent: vi.fn(function (options) {
      return { options };
    }),
    getPasskeyRelyingParty: vi.fn((): object | undefined => undefined),
    serverDB: {},
    setGlobalDispatcher: vi.fn(),
  };
});

/** An app with sign-in pages of its own; the open-source default lists none. */
vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  BUSINESS_OIDC_APP_SIGN_INS: [
    {
      appName: 'Example',
      clientIds: ['example-desktop'],
      logoUrl: 'https://cdn.example.com/example.png',
      signInPath: '/signin/example',
      signUpPath: '/signup/example',
    },
  ],
}));

vi.mock('@/business/server/passkey', () => ({
  getPasskeyRelyingParty: mocks.getPasskeyRelyingParty,
}));

vi.mock('@better-auth/expo', () => ({
  expo: vi.fn(() => ({ id: 'expo' })),
}));

vi.mock('@/libs/better-auth/plugins/passkey', () => ({
  createPasskeyPlugin: mocks.createPasskeyPlugin,
}));

vi.mock('@lobechat/database', () => ({
  createNanoId: vi.fn(() => vi.fn(() => 'generated-id')),
  idGenerator: vi.fn(() => 'generated-user-id'),
  serverDB: mocks.serverDB,
}));

vi.mock('@lobechat/database/schemas', () => ({}));

vi.mock('bcryptjs', () => ({
  default: {
    compare: vi.fn(),
  },
}));

vi.mock('better-auth/adapters/drizzle', () => ({
  drizzleAdapter: vi.fn(() => ({ id: 'drizzle-adapter' })),
}));

vi.mock('better-auth/crypto', () => ({
  verifyPassword: vi.fn(),
}));

vi.mock('better-auth/minimal', () => ({
  betterAuth: mocks.betterAuth,
}));

vi.mock('better-auth/plugins', () => ({
  admin: vi.fn(() => ({ id: 'admin' })),
  emailOTP: vi.fn(() => ({ id: 'email-otp' })),
  genericOAuth: vi.fn(() => ({ id: 'generic-oauth' })),
  magicLink: vi.fn(() => ({ id: 'magic-link' })),
}));

vi.mock('undici', () => ({
  EnvHttpProxyAgent: mocks.EnvHttpProxyAgent,
  setGlobalDispatcher: mocks.setGlobalDispatcher,
}));

vi.mock('@/envs/app', () => ({
  appEnv: mocks.appEnv,
}));

vi.mock('@/envs/auth', () => ({
  authEnv: mocks.authEnv,
}));

vi.mock('@/libs/better-auth/email-templates', () => ({
  getChangeEmailVerificationTemplate: vi.fn(() => ({})),
  getMagicLinkEmailTemplate: vi.fn(() => ({})),
  getResetPasswordEmailTemplate: vi.fn(() => ({})),
  getVerificationEmailTemplate: vi.fn(() => ({})),
  getVerificationOTPEmailTemplate: vi.fn(() => ({})),
}));

vi.mock('@/libs/better-auth/plugins/email-whitelist', () => ({
  emailWhitelist: vi.fn(() => ({ id: 'email-whitelist' })),
}));

vi.mock('@/libs/better-auth/sso', () => ({
  initBetterAuthSSOProviders: vi.fn(() => ({
    genericOAuthProviders: [],
    socialProviders: {},
  })),
  resolveSSOProviderId: vi.fn((provider: string) =>
    provider === 'microsoft-entra-id' ? 'microsoft' : provider,
  ),
}));

vi.mock('@/libs/better-auth/utils/config', () => ({
  createSecondaryStorage: vi.fn(() => ({ id: 'secondary-storage' })),
  getPasskeyOrigins: vi.fn((additional: string[] = []) => ['https://example.com', ...additional]),
  getTrustedOrigins: vi.fn(() => ['https://example.com']),
}));

vi.mock('@/libs/oidc-provider/session-cleanup', () => ({
  clearMismatchedOIDCSession: mocks.clearMismatchedOIDCSession,
}));

vi.mock('@/server/services/email', () => ({
  EmailService: vi.fn(),
}));

vi.mock('@/server/services/user', () => ({
  UserService: vi.fn(),
}));

const createResponseWithCookie = (cookie: string) => {
  const response = new Response(null);
  response.headers.append('set-cookie', cookie);

  return response;
};

describe('defineConfig', () => {
  const originalEnv = process.env;

  // The first import transforms the whole auth module graph, which can exceed the default
  // per-test timeout when other suites run in parallel; warm it once up front.
  beforeAll(async () => {
    await import('./define-config');
  }, 30_000);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    mocks.appEnv.APP_URL = 'https://example.com';
    mocks.authEnv.AUTH_SSO_PROVIDERS = '';
    mocks.authEnv.AUTH_TRUSTED_SSO_PROVIDERS = undefined;
    mocks.authEnv.AUTH_DISABLE_EMAIL_PASSWORD = false;
    mocks.authEnv.AUTH_ENABLE_MAGIC_LINK = false;
    process.env = { ...originalEnv, NODE_ENV: 'test' };
    delete process.env.HTTP_PROXY;
    delete process.env.http_proxy;
    delete process.env.HTTPS_PROXY;
    delete process.env.https_proxy;
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = originalEnv;
  });

  it('enables stable database joins without dropping the custom ID generator', async () => {
    const { defineConfig } = await import('./define-config');
    defineConfig({ plugins: [] });
    const options = mocks.betterAuth.mock.calls[0][0];
    expect(options.advanced.database.joins).toBe(true);
    expect(options.advanced.database.generateId({ model: 'users' })).toBe('generated-user-id');
    expect(options.experimental).toBeUndefined();
  });

  describe('account linking', () => {
    it('does not trust any enabled SSO provider by default', async () => {
      mocks.authEnv.AUTH_SSO_PROVIDERS = 'google,github,keycloak';
      const { defineConfig } = await import('./define-config');

      defineConfig({ plugins: [] });

      const options = mocks.betterAuth.mock.calls[0][0];
      expect(options.account.accountLinking).toEqual(
        expect.objectContaining({ enabled: true, trustedProviders: [] }),
      );
    });

    it('trusts only the enabled providers the operator opts in', async () => {
      mocks.authEnv.AUTH_SSO_PROVIDERS = 'google,github,keycloak';
      mocks.authEnv.AUTH_TRUSTED_SSO_PROVIDERS = 'github,okta';
      const { defineConfig } = await import('./define-config');

      defineConfig({ plugins: [] });

      const options = mocks.betterAuth.mock.calls[0][0];
      expect(options.account.accountLinking.trustedProviders).toEqual(['github']);
    });

    it('matches provider aliases by the provider ID Better Auth registers', async () => {
      mocks.authEnv.AUTH_SSO_PROVIDERS = 'microsoft-entra-id,google';
      mocks.authEnv.AUTH_TRUSTED_SSO_PROVIDERS = 'microsoft';
      const { defineConfig } = await import('./define-config');

      defineConfig({ plugins: [] });

      const options = mocks.betterAuth.mock.calls[0][0];
      expect(options.account.accountLinking.trustedProviders).toEqual(['microsoft']);
    });
  });

  it('should configure passkeys with the approved origins', async () => {
    const { defineConfig } = await import('./define-config');

    defineConfig({ plugins: [] });

    expect(mocks.createPasskeyPlugin).toHaveBeenCalledWith({
      legacyRpID: undefined,
      origin: ['https://example.com'],
      rpID: 'example.com',
      rpName: 'LobeHub',
    });
  });

  it('should let a deployment move passkeys to a parent domain and keep the old ones', async () => {
    mocks.appEnv.APP_URL = 'https://app.example.com';
    const { defineConfig } = await import('./define-config');

    mocks.getPasskeyRelyingParty.mockReturnValueOnce({
      legacyRpID: 'app.example.com',
      origins: ['https://site.example.com'],
      rpID: 'example.com',
    });

    defineConfig({ plugins: [] });

    expect(mocks.createPasskeyPlugin).toHaveBeenCalledWith({
      legacyRpID: 'app.example.com',
      origin: ['https://example.com', 'https://site.example.com'],
      rpID: 'example.com',
      rpName: 'LobeHub',
    });
  });

  describe('email sign-in methods', () => {
    const pluginIds = async () => {
      const { defineConfig } = await import('./define-config');
      defineConfig({ plugins: [] });
      const [options] = mocks.betterAuth.mock.lastCall!;
      return options.plugins.map((plugin: { id: string }) => plugin.id);
    };

    it('offers email OTP, and magic link when enabled, alongside email and password', async () => {
      mocks.authEnv.AUTH_ENABLE_MAGIC_LINK = true;

      expect(await pluginIds()).toEqual(expect.arrayContaining(['email-otp', 'magic-link']));
    });

    it('leaves magic link off unless enabled', async () => {
      expect(await pluginIds()).not.toContain('magic-link');
    });

    it('turns off email OTP and magic link when only SSO sign-in is allowed', async () => {
      mocks.authEnv.AUTH_DISABLE_EMAIL_PASSWORD = true;
      mocks.authEnv.AUTH_ENABLE_MAGIC_LINK = true;

      const ids = await pluginIds();

      expect(ids).not.toContain('email-otp');
      expect(ids).not.toContain('magic-link');
      // Account-level rules still apply to SSO sign-ups
      expect(ids).toContain('email-whitelist');
    });
  });

  it('should revoke existing sessions after password reset by default', async () => {
    const { defineConfig } = await import('./define-config');

    defineConfig({ plugins: [] });

    expect(mocks.betterAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        emailAndPassword: expect.objectContaining({
          revokeSessionsOnPasswordReset: true,
        }),
      }),
    );
  });

  it('should notify the owner when someone signs up with their email', async () => {
    const { defineConfig } = await import('./define-config');

    defineConfig({ plugins: [] });

    // Without this hook, a duplicate sign-up showed "verification email sent" but mailed nothing.
    const [options] = mocks.betterAuth.mock.lastCall!;
    expect(options.emailAndPassword.onExistingUserSignUp).toEqual(expect.any(Function));
  });

  it('should send the verification email when an unverified user signs in', async () => {
    const { defineConfig } = await import('./define-config');

    defineConfig({ plugins: [] });

    // The sign-in page sends EMAIL_NOT_VERIFIED users to /verify-email, which says the
    // email was already sent; Better Auth only sends it on sign-in with this flag.
    expect(mocks.betterAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        emailVerification: expect.objectContaining({ sendOnSignIn: true }),
      }),
    );
  });

  it('should clear a mismatched OIDC session before creating a Better Auth session', async () => {
    const { defineConfig } = await import('./define-config');
    const context = { getCookie: vi.fn(), setCookie: vi.fn() };

    defineConfig({ plugins: [] });
    const [options] = mocks.betterAuth.mock.lastCall!;
    await options.databaseHooks.session.create.before({ userId: 'user-b' }, context);

    expect(mocks.clearMismatchedOIDCSession).toHaveBeenCalledWith(
      mocks.serverDB,
      'user-b',
      context,
    );
  });

  it('should continue creating the Better Auth session when OIDC cleanup fails', async () => {
    const cleanupError = new Error('OIDC database unavailable');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.clearMismatchedOIDCSession.mockRejectedValueOnce(cleanupError);
    const { defineConfig } = await import('./define-config');

    defineConfig({ plugins: [] });
    const [options] = mocks.betterAuth.mock.lastCall!;

    await expect(
      options.databaseHooks.session.create.before({ userId: 'user-b' }, null),
    ).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith(
      '[Better Auth] Failed to clear a stale OIDC session:',
      cleanupError,
    );
  });

  describe('sign-up verification email', () => {
    const sendVerificationEmail = async (callbackURL: string) => {
      const { EmailService } = await import('@/server/services/email');
      vi.mocked(EmailService).mockImplementation(function () {
        return { sendMail: vi.fn() } as any;
      });
      const { getVerificationEmailTemplate } = await import('@/libs/better-auth/email-templates');
      const { defineConfig } = await import('./define-config');

      defineConfig({ plugins: [] });
      const [options] = mocks.betterAuth.mock.lastCall!;
      await options.emailVerification.sendVerificationEmail(
        {
          url: `https://example.com/api/auth/verify-email?token=t&callbackURL=${encodeURIComponent(callbackURL)}`,
          user: { email: 'a@example.com', name: 'A' },
        },
        new Request('https://example.com/api/auth/sign-up/email'),
      );

      return vi.mocked(getVerificationEmailTemplate).mock.lastCall![0];
    };

    it("brands a sign-up that continues an app's authorization as that app", async () => {
      const params = await sendVerificationEmail(
        'https://example.com/oidc/auth?client_id=example-desktop&state=s',
      );

      expect(params.app).toEqual({
        logoUrl: 'https://cdn.example.com/example.png',
        name: 'Example',
      });
    });

    it('keeps the product brand for other sign-ups', async () => {
      const params = await sendVerificationEmail('https://example.com/onboarding');

      expect(params.app).toBeUndefined();
    });

    it('carries a code that verifies the address in the window that signed up', async () => {
      const createVerificationOTP = vi.fn(async () => '123456');
      mocks.betterAuth.mockReturnValueOnce({ api: { createVerificationOTP } } as any);

      const params = await sendVerificationEmail('https://example.com/onboarding');

      expect(createVerificationOTP).toHaveBeenCalledWith({
        body: { email: 'a@example.com', type: 'email-verification' },
      });
      expect(params).toMatchObject({ code: '123456', codeExpiresInSeconds: 600 });
    });

    it('still sends the link when the code cannot be created', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.betterAuth.mockReturnValueOnce({
        api: { createVerificationOTP: vi.fn().mockRejectedValue(new Error('redis down')) },
      } as any);

      const params = await sendVerificationEmail('https://example.com/onboarding');

      expect(params.code).toBeUndefined();
      expect(params.url).toContain('/api/auth/verify-email');
    });
  });

  it('should respect NO_PROXY when configuring the development proxy dispatcher', async () => {
    process.env = {
      ...process.env,
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NODE_ENV: 'development',
      NO_PROXY: 'example.com,localhost',
    };

    await import('./define-config');

    expect(mocks.EnvHttpProxyAgent).toHaveBeenCalledWith({
      httpProxy: 'http://127.0.0.1:7890',
      httpsProxy: 'http://127.0.0.1:7890',
      noProxy: 'example.com,localhost,127.0.0.1,[::1]',
    });
    expect(mocks.setGlobalDispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          noProxy: 'example.com,localhost,127.0.0.1,[::1]',
        }),
      }),
    );
  });

  it('should preserve NO_PROXY wildcard semantics', async () => {
    const { mergeLocalNoProxy } = await import('./define-config');

    expect(mergeLocalNoProxy('*')).toBe('*');
  });

  it('should keep auth cookies host-only when no cookie domain is given', async () => {
    const { defineConfig } = await import('./define-config');

    defineConfig({ plugins: [] });
    const [options] = mocks.betterAuth.mock.lastCall!;

    expect(options.advanced.crossSubDomainCookies).toBeUndefined();
  });

  it('should namespace every Better Auth cookie with the configured prefix', async () => {
    const { defineConfig } = await import('./define-config');

    defineConfig({ cookiePrefix: 'example-app', plugins: [] });
    const [options] = mocks.betterAuth.mock.lastCall!;

    expect(options.advanced.cookiePrefix).toBe('example-app');
  });

  it.each([['https://app.example.com'], ['https://example.com']])(
    'should share auth cookies across subdomains when APP_URL %s is under the cookie domain',
    async (appUrl) => {
      mocks.appEnv.APP_URL = appUrl;
      const { defineConfig } = await import('./define-config');

      defineConfig({ cookieDomain: '.example.com', plugins: [] });
      const [options] = mocks.betterAuth.mock.lastCall!;

      expect(options.advanced.crossSubDomainCookies).toEqual({
        domain: '.example.com',
        enabled: true,
      });
    },
  );

  it.each([['https://preview-branch.vercel.app'], ['http://localhost:3010']])(
    'should ignore a cookie domain that APP_URL %s does not belong to',
    async (appUrl) => {
      mocks.appEnv.APP_URL = appUrl;
      const { defineConfig } = await import('./define-config');

      defineConfig({ cookieDomain: '.example.com', plugins: [] });
      const [options] = mocks.betterAuth.mock.lastCall!;

      expect(options.advanced.crossSubDomainCookies).toBeUndefined();
    },
  );

  it('should expire the legacy host-only twin of every domain-scoped cookie', async () => {
    mocks.appEnv.APP_URL = 'https://app.example.com';
    mocks.authHandler.mockResolvedValueOnce(
      createResponseWithCookie(
        '__Secure-better-auth.session_token=token; Path=/; Domain=.example.com; HttpOnly; Secure; SameSite=Lax',
      ),
    );
    const { defineConfig } = await import('./define-config');

    const auth = defineConfig({ cookieDomain: '.example.com', plugins: [] });
    const response = await auth.handler(
      new Request('https://app.example.com/api/auth/get-session'),
    );

    expect(response.headers.getSetCookie()).toEqual([
      '__Secure-better-auth.session_token=token; Path=/; Domain=.example.com; HttpOnly; Secure; SameSite=Lax',
      '__Secure-better-auth.session_token=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax; HttpOnly; Secure',
    ]);
  });

  it('should leave cookies alone when no cookie domain is configured', async () => {
    mocks.authHandler.mockResolvedValueOnce(
      createResponseWithCookie('__Secure-better-auth.session_token=token; Path=/; Secure'),
    );
    const { defineConfig } = await import('./define-config');

    const auth = defineConfig({ plugins: [] });
    const response = await auth.handler(
      new Request('https://app.example.com/api/auth/get-session'),
    );

    expect(response.headers.getSetCookie()).toEqual([
      '__Secure-better-auth.session_token=token; Path=/; Secure',
    ]);
  });
});
