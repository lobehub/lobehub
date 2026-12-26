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

const { mockAppIssuer, mockFlags, mockIssueRegistrationToken } = vi.hoisted(() => ({
  mockAppIssuer: vi.fn(),
  mockFlags: vi.fn(),
  mockIssueRegistrationToken: vi.fn(),
}));

vi.mock('@/libs/oidc-provider/openPlatform', () => ({
  getOpenPlatformFlags: mockFlags,
  issueRegistrationToken: mockIssueRegistrationToken,
}));

vi.mock('@/server/services/edgeConfig', () => ({
  EdgeConfig: class {
    static isEnabled = () => true;
    getValue = mockAppIssuer;
  },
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
    mockAppIssuer.mockResolvedValue(undefined);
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
    const old = webApp;
    const created = { ...webApp, createdAt: new Date('2026-12-25T00:00:00Z') };
    const shown = async () => {
      mockList.mockResolvedValue([old, created]);
      const listed = (await caller().list()).map((app) => app.issuer);
      const details = [];
      for (const app of [old, created]) {
        mockFindById.mockResolvedValue(app);
        details.push((await caller().getById({ id: 'lca_app' }))?.issuer);
      }
      expect(details).toEqual(listed);
      return listed;
    };

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('is the configured one only for apps created since it is', async () => {
      mockAppIssuer.mockResolvedValue({ enabled: true, issuer, since: '2026-12-25T00:00:00Z' });
      await expect(shown()).resolves.toEqual([atAppUrl, issuer]);
      expect(mockAppIssuer).toHaveBeenCalledWith('oauth_app_issuer');
    });

    it.each([
      ['not set', undefined],
      ['switched off', { enabled: false, issuer, since: '2026-01-01T00:00:00Z' }],
      ['broken', { enabled: true, issuer: 'http://localhost', since: 'yesterday' }],
    ])('is the one at APP_URL while the item is %s', async (_, value) => {
      mockAppIssuer.mockResolvedValue(value);
      await expect(shown()).resolves.toEqual([atAppUrl, atAppUrl]);
    });

    it('does not keep an app from its owner when the item cannot be read', async () => {
      mockAppIssuer.mockRejectedValue(new Error('down'));
      await expect(shown()).resolves.toEqual([atAppUrl, atAppUrl]);
    });

    describe('moving to it', () => {
      const HOUR = 3_600_000;
      const at = (offset: number) => new Date(Date.now() + offset);
      const app = { ...webApp, createdAt: at(-2 * HOUR), issuerMigratedAt: null };
      const moved = { ...app, issuerMigratedAt: at(0) };
      const configure = (since: Date, changes = {}) =>
        mockAppIssuer.mockResolvedValue({
          enabled: true,
          issuer,
          since: since.toISOString(),
          ...changes,
        });
      const migrate = () => caller().markIssuerMigrated({ id: 'lca_app' });
      const read = () => caller().getById({ id: 'lca_app' });

      it('is offered to an app from before, until its owner says that it has moved', async () => {
        configure(at(-HOUR));
        mockFindById.mockResolvedValue(app);
        await expect(read()).resolves.toMatchObject({ issuer: atAppUrl, nextIssuer: issuer });
        await migrate();
        expect(mockMarkIssuerMigrated).toHaveBeenCalledWith('lca_app');

        mockFindById.mockResolvedValue(moved);
        const after = await read();
        expect(after?.issuer).toBe(issuer);
        expect(after?.nextIssuer).toBeUndefined();
        // Said twice, it stays with the first time.
        mockMarkIssuerMigrated.mockClear();
        await migrate();
        expect(mockMarkIssuerMigrated).not.toHaveBeenCalled();
      });

      // The mark would cut the app off later, when somebody switches the item on.
      it.each([
        ['is switched off', at(-HOUR), { enabled: false }],
        ['is not in effect yet', at(HOUR), {}],
      ])('is refused while the item %s', async (_, since, changes) => {
        configure(since, changes);
        mockFindById.mockResolvedValue(app);
        expect((await read())?.nextIssuer).toBeUndefined();
        await expect(migrate()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
        expect(mockMarkIssuerMigrated).not.toHaveBeenCalled();
      });

      it('is not possible for an app that the caller does not have', async () => {
        configure(at(-HOUR));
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
        issuer: expect.stringMatching(/\/oidc$/),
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
