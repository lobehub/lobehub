// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  // The real `wsCompatProcedure` validates a Better-Auth session; these tests
  // exercise input validation, so auth is skipped and ctx carries the userId.
  return {
    requireWorkspaceRoleWhenScoped: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
  };
});

const mockCreate = vi.fn();
const mockFindById = vi.fn();
const mockList = vi.fn();
const mockMarkIssuerMigrated = vi.fn();
const mockRotateSecret = vi.fn();
const mockSetEnabled = vi.fn();
const mockUpdate = vi.fn();

vi.mock('@/database/models/oidcClient', () => ({
  OidcClientModel: vi.fn(function () {
    return {
      create: mockCreate,
      findById: mockFindById,
      list: mockList,
      markIssuerMigrated: mockMarkIssuerMigrated,
      rotateSecret: mockRotateSecret,
      setEnabled: mockSetEnabled,
      update: mockUpdate,
    };
  }),
}));

const { mockAuthEnv, mockFlags, mockIssueRegistrationToken } = vi.hoisted(() => ({
  mockAuthEnv: {} as Record<string, string | undefined>,
  mockFlags: vi.fn(),
  mockIssueRegistrationToken: vi.fn(),
}));

// The apps are those of the model above.
vi.mock('@/libs/oidc-provider/service', () => ({ oidcServiceClient: () => undefined }));

vi.mock('@/libs/oidc-provider/openPlatform', () => ({
  getOpenPlatformFlags: mockFlags,
  issueRegistrationToken: mockIssueRegistrationToken,
}));

vi.mock('@/envs/auth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authEnv: mockAuthEnv,
}));

const offFlags = {
  apiScopes: false,
  clientCredentials: false,
  dynamicRegistration: false,
  registrationApproval: false,
};

const { oauthAppRouter } = await import('../oauthApp');

const webApp = {
  applicationType: 'web',
  clientSecret: 'iv:tag:cipher',
  createdAt: new Date('2026-12-01T00:00:00Z'),
  id: 'lca_app',
  name: 'Develop Center',
  redirectUris: ['https://dc.lobehub.com/callback'],
};

describe('oauthAppRouter', () => {
  const ctx: any = { serverDB: {}, userId: 'user-1' };
  const caller = () => oauthAppRouter.createCaller(ctx);

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthEnv.OIDC_SERVICE_URL = 'http://oidc.internal';
    mockAuthEnv.OIDC_PUBLIC_URL = 'https://id.example.com/';
    mockCreate.mockResolvedValue({ client: { ...webApp, clientSecret: null } });
  });

  describe('create', () => {
    it('defaults to a device app when no type is given', async () => {
      mockCreate.mockResolvedValue({ client: { ...webApp, clientSecret: null } });

      await caller().create({ name: 'My CLI' });

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ type: 'device' }));
    });

    it('keeps the original contract for clients that omit issueSecret', async () => {
      mockCreate.mockResolvedValue({ client: webApp, secret: 'lcs_plain' });

      const created = await caller().create({
        name: 'Develop Center',
        redirectUris: ['https://dc.lobehub.com/callback'],
        type: 'web',
      });

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ issueSecret: true }));
      expect(created.clientSecret).toBe('lcs_plain');
      expect(created.hasSecret).toBe(true);
      expect(created).not.toHaveProperty('clientSecret', 'iv:tag:cipher');
    });

    it('creates a web app without a secret when the client generates it on demand', async () => {
      const created = await caller().create({
        issueSecret: false,
        name: 'Develop Center',
        redirectUris: ['https://dc.lobehub.com/callback'],
        type: 'web',
      });

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ issueSecret: false }));
      expect(created.clientSecret).toBeUndefined();
      expect(created.hasSecret).toBe(false);
    });

    it('lets a web app be created before its redirect URIs are configured', async () => {
      await caller().create({ name: 'Develop Center', type: 'web' });

      const [input] = mockCreate.mock.calls[0];
      expect(input.type).toBe('web');
      expect(input.redirectUris).toBeUndefined();
    });

    it.each([
      ['plain http on a public host', 'http://dc.lobehub.com/callback'],
      ['a wildcard host', 'https://*.lobehub.com/callback'],
      ['a fragment', 'https://dc.lobehub.com/callback#token'],
      ['a relative path', '/callback'],
    ])('rejects %s', async (_label, redirectUri) => {
      await expect(
        caller().create({ name: 'Develop Center', redirectUris: [redirectUri], type: 'web' }),
      ).rejects.toThrow();
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('trims and de-duplicates redirect URIs before they reach the model', async () => {
      await caller().create({
        name: 'Develop Center',
        redirectUris: [
          ' https://dc.lobehub.com/callback ',
          'https://dc.lobehub.com/callback',
          'http://localhost:3022/callback',
        ],
        type: 'web',
      });

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          redirectUris: ['https://dc.lobehub.com/callback', 'http://localhost:3022/callback'],
        }),
      );
    });
  });

  describe('logo', () => {
    it('rejects an inline data-URI logo that oidc-provider would refuse', async () => {
      await expect(
        caller().create({ logoUri: 'data:image/png;base64,iVBORw0KGgo=', name: 'Logo App' }),
      ).rejects.toThrow();
      await expect(
        caller().update({
          id: 'lca_app',
          value: { logoUri: 'data:image/png;base64,iVBORw0KGgo=' },
        }),
      ).rejects.toThrow();
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('accepts an uploaded https logo', async () => {
      await caller().create({ logoUri: 'https://files.lobehub.com/logo.png', name: 'Logo App' });

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ logoUri: 'https://files.lobehub.com/logo.png' }),
      );
    });

    it('lets an update clear the logo with null', async () => {
      await caller().update({ id: 'lca_app', value: { logoUri: null } });

      expect(mockUpdate).toHaveBeenCalledWith('lca_app', { logoUri: null });
    });
  });

  describe('read paths', () => {
    it('never leaks the stored secret', async () => {
      mockList.mockResolvedValue([webApp]);
      mockFindById.mockResolvedValue(webApp);

      const [listed] = await caller().list();
      const detail = await caller().getById({ id: 'lca_app' });

      expect(listed).not.toHaveProperty('clientSecret');
      expect(listed.hasSecret).toBe(true);
      expect(detail).not.toHaveProperty('clientSecret');
      expect(detail?.hasSecret).toBe(true);
    });
  });

  describe('the issuer to set an app up with', () => {
    const issuer = 'https://id.example.com';
    const atAppUrl = expect.stringMatching(/^https?:\/\/.+\/oidc$/);
    const old = { ...webApp, issuerMigratedAt: null };
    const marked = { ...webApp, issuerMigratedAt: new Date('2026-12-25T00:00:00Z') };
    const shown = async () => {
      mockList.mockResolvedValue([old, marked]);
      const listed = (await caller().list()).map((app) => app.issuer);
      const details = [];
      for (const app of [old, marked]) {
        mockFindById.mockResolvedValue(app);
        details.push((await caller().getById({ id: 'lca_app' }))?.issuer);
      }
      expect(details).toEqual(listed);
      return listed;
    };

    it('is that of the OIDC service only for apps that are marked in the database', async () => {
      await expect(shown()).resolves.toEqual([atAppUrl, issuer]);
    });

    it.each(['OIDC_PUBLIC_URL', 'OIDC_SERVICE_URL'])(
      'is the one at APP_URL without %s, and there is no other one to move to',
      async (name) => {
        mockAuthEnv[name] = undefined;
        await expect(shown()).resolves.toEqual([atAppUrl, atAppUrl]);

        mockFindById.mockResolvedValue(old);
        await expect(caller().getById({ id: 'lca_app' })).resolves.toMatchObject({
          nextIssuer: undefined,
        });
        await expect(caller().markIssuerMigrated({ id: 'lca_app' })).rejects.toMatchObject({
          code: 'PRECONDITION_FAILED',
        });
        expect(mockMarkIssuerMigrated).not.toHaveBeenCalled();
      },
    );

    describe('moving to it', () => {
      const migrate = () => caller().markIssuerMigrated({ id: 'lca_app' });
      const read = () => caller().getById({ id: 'lca_app' });

      it('is offered to an app from before, until its owner says that it has moved', async () => {
        mockFindById.mockResolvedValue(old);
        await expect(read()).resolves.toMatchObject({ issuer: atAppUrl, nextIssuer: issuer });
        await migrate();
        expect(mockMarkIssuerMigrated).toHaveBeenCalledWith('lca_app');

        mockFindById.mockResolvedValue(marked);
        const after = await read();
        expect(after?.issuer).toBe(issuer);
        expect(after?.nextIssuer).toBeUndefined();
        // Said twice, it stays with the first time.
        mockMarkIssuerMigrated.mockClear();
        await migrate();
        expect(mockMarkIssuerMigrated).not.toHaveBeenCalled();
      });

      it('is not possible for an app that the caller does not have', async () => {
        mockFindById.mockResolvedValue(undefined);
        await expect(migrate()).rejects.toMatchObject({ code: 'NOT_FOUND' });
      });
    });
  });

  describe('update', () => {
    it('applies the same redirect URI rules', async () => {
      await expect(
        caller().update({ id: 'lca_app', value: { redirectUris: ['http://evil.example.com/cb'] } }),
      ).rejects.toThrow();
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('refuses to strip a web app of every callback', async () => {
      await expect(
        caller().update({ id: 'lca_app', value: { redirectUris: [] } }),
      ).rejects.toThrow();
      await expect(
        caller().update({ id: 'lca_app', value: { redirectUris: ['   '] } }),
      ).rejects.toThrow();
      expect(mockUpdate).not.toHaveBeenCalled();
    });
  });

  describe('rotateSecret', () => {
    it('returns the new plaintext secret', async () => {
      mockRotateSecret.mockResolvedValue('lcs_rotated');

      await expect(caller().rotateSecret({ id: 'lca_app' })).resolves.toEqual({
        clientSecret: 'lcs_rotated',
      });
    });

    it('404s when the app has no secret to rotate', async () => {
      mockRotateSecret.mockResolvedValue(undefined);

      await expect(caller().rotateSecret({ id: 'lca_app' })).rejects.toThrow();
    });
  });

  describe('createRegistrationToken', () => {
    it('refuses while dynamic registration is switched off', async () => {
      mockFlags.mockReturnValue(offFlags);

      await expect(caller().createRegistrationToken()).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
      expect(mockIssueRegistrationToken).not.toHaveBeenCalled();
    });

    it('issues a token owned by the caller and their workspace', async () => {
      mockFlags.mockReturnValue({ ...offFlags, dynamicRegistration: true });
      const expiresAt = new Date('2026-11-19T00:00:00Z');
      mockIssueRegistrationToken.mockResolvedValue({ expiresAt, token: 'iat_plain' });

      const result = await oauthAppRouter
        .createCaller({ ...ctx, workspaceId: 'ws-1' })
        .createRegistrationToken();

      expect(mockIssueRegistrationToken).toHaveBeenCalledWith(ctx.serverDB, {
        userId: 'user-1',
        workspaceId: 'ws-1',
      });
      expect(result).toEqual({
        expiresAt,
        issuer: 'https://id.example.com',
        token: 'iat_plain',
      });
    });
  });

  describe('openPlatform', () => {
    it('reports which capabilities the server enabled', async () => {
      mockFlags.mockReturnValue({ ...offFlags, apiScopes: true });

      await expect(caller().openPlatform()).resolves.toEqual({ ...offFlags, apiScopes: true });
    });
  });

  describe('client_credentials apps', () => {
    const machineApp = { grants: ['client_credentials'], id: 'lcd_machine', userId: 'user-1' };

    it('refuses to hand another admin the secret of an app that acts as its creator', async () => {
      mockFindById.mockResolvedValue({ ...machineApp, userId: 'owner-a' });

      await expect(caller().rotateSecret({ id: 'lcd_machine' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(caller().setEnabled({ enabled: true, id: 'lcd_machine' })).rejects.toMatchObject(
        { code: 'FORBIDDEN' },
      );
      expect(mockRotateSecret).not.toHaveBeenCalled();
      expect(mockSetEnabled).not.toHaveBeenCalled();
    });

    it('still lets any admin disable it', async () => {
      mockFindById.mockResolvedValue({ ...machineApp, userId: 'owner-a' });
      mockSetEnabled.mockResolvedValue(undefined);

      await caller().setEnabled({ enabled: false, id: 'lcd_machine' });

      expect(mockSetEnabled).toHaveBeenCalledWith('lcd_machine', false);
    });

    it('lets the creator rotate and enable it', async () => {
      mockFindById.mockResolvedValue(machineApp);
      mockRotateSecret.mockResolvedValue('lcs_new');

      await expect(caller().rotateSecret({ id: 'lcd_machine' })).resolves.toEqual({
        clientSecret: 'lcs_new',
      });
      await caller().setEnabled({ enabled: true, id: 'lcd_machine' });
      expect(mockSetEnabled).toHaveBeenCalledWith('lcd_machine', true);
    });
  });
});
