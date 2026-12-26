import { errors } from 'oidc-provider';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createContextForInteractionDetails } from '@/libs/oidc-provider/http-adapter';

import { OIDCService } from '.';
import { getOIDCProvider } from './oidcProvider';
import { InteractionNotFoundError } from './types';

const dbMocks = vi.hoisted(() => ({
  findFirstClient: vi.fn(),
  findFirstUser: vi.fn(),
}));

vi.mock('@/libs/oidc-provider/http-adapter', () => ({
  createContextForInteractionDetails: vi.fn(),
}));

vi.mock('./oidcProvider', () => ({
  getOIDCProvider: vi.fn(),
}));

vi.mock('@lobechat/database', () => ({
  getServerDB: vi.fn(async () => ({
    select: vi.fn(function (fields: Record<string, unknown>) {
      return {
        from: vi.fn(function () {
          return {
            where: vi.fn(() => ({
              limit: vi.fn(async () => {
                const record = await ('userId' in fields
                  ? dbMocks.findFirstClient()
                  : dbMocks.findFirstUser());

                return record ? [record] : [];
              }),
            })),
          };
        }),
      };
    }),
  })),
}));

vi.mock('@lobechat/database/schemas', () => ({
  oidcClients: { id: 'id', name: 'name', policyUri: 'policyUri', userId: 'userId' },
  users: { fullName: 'fullName', id: 'id', username: 'username' },
}));

vi.mock('@/libs/oidc-provider/provider', () => ({
  API_AUDIENCE: 'urn:lobehub:chat',
}));

vi.mock('@/libs/oidc-provider/config', () => ({
  defaultClients: [{ client_id: 'lobehub-desktop' }],
}));

const createMockProvider = () => {
  const grantCtor = Object.assign(
    vi.fn().mockImplementation(function (payload) {
      return {
        ...payload,
        destroy: vi.fn(),
      };
    }),
    { find: vi.fn() },
  );

  return {
    interactionDetails: vi.fn(),
    interactionResult: vi.fn(),
    interactionFinished: vi.fn(),
    Grant: grantCtor,
    Client: {
      find: vi.fn(),
    },
  };
};

describe('OIDCService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('initialize should resolve provider and return a working service', async () => {
    const provider = createMockProvider();
    provider.Client.find.mockResolvedValue({ metadata: () => ({ scope: 'openid' }) });
    vi.mocked(getOIDCProvider).mockResolvedValue(provider as any);

    const service = await OIDCService.initialize();
    await service.getConsentClientMetadata('client-1');

    expect(getOIDCProvider).toHaveBeenCalledTimes(1);
    expect(provider.Client.find).toHaveBeenCalledWith('client-1');
  });

  it('getInteractionDetails should delegate to provider with context request/response', async () => {
    const provider = createMockProvider();
    provider.interactionDetails.mockResolvedValue({ prompt: 'login', uid: 'uid-1' });
    vi.mocked(createContextForInteractionDetails).mockResolvedValue({
      req: { id: 'req' },
      res: { id: 'res' },
    } as any);

    const service = new OIDCService(provider as any);
    const result = await service.getInteractionDetails('uid-1');

    expect(createContextForInteractionDetails).toHaveBeenCalledWith('uid-1');
    expect(provider.interactionDetails).toHaveBeenCalledWith({ id: 'req' }, { id: 'res' });
    expect(result).toEqual({ prompt: 'login', uid: 'uid-1' });
    await expect(service.getInteractionDetails('uid-of-another-tab')).rejects.toBeInstanceOf(
      InteractionNotFoundError,
    );
  });

  it('getInteractionDetails tells an interaction that is over from a failure', async () => {
    const provider = createMockProvider();
    vi.mocked(createContextForInteractionDetails).mockResolvedValue({ req: {}, res: {} } as any);
    const service = new OIDCService(provider as any);

    // `message` is only `invalid_request`, the reason sits in `error_description`. A crawler that
    // opens an old link has no interaction cookie at all.
    for (const reason of [
      'interaction session id cookie not found',
      'interaction session not found',
      'session not found',
      'session principal changed',
    ]) {
      provider.interactionDetails.mockRejectedValue(new errors.SessionNotFound(reason));
      await expect(service.getInteractionDetails('uid-1'), reason).rejects.toBeInstanceOf(
        InteractionNotFoundError,
      );
    }

    const failure = new Error('database exploded');
    provider.interactionDetails.mockRejectedValue(failure);
    await expect(service.getInteractionDetails('uid-1')).rejects.toBe(failure);
  });

  it('getInteractionResult should return provider interaction result', async () => {
    const provider = createMockProvider();
    provider.interactionResult.mockResolvedValue({ ok: true });
    vi.mocked(createContextForInteractionDetails).mockResolvedValue({
      req: { id: 'req' },
      res: { id: 'res' },
    } as any);

    const service = new OIDCService(provider as any);
    const payload = { login: true };
    const result = await service.getInteractionResult('uid-2', payload);

    expect(provider.interactionResult).toHaveBeenCalledWith({ id: 'req' }, { id: 'res' }, payload);
    expect(result).toEqual({ ok: true });
  });

  it('finishInteraction should call provider with merge option', async () => {
    const provider = createMockProvider();
    provider.interactionFinished.mockResolvedValue(undefined);
    vi.mocked(createContextForInteractionDetails).mockResolvedValue({
      req: { id: 'req' },
      res: { id: 'res' },
    } as any);

    const service = new OIDCService(provider as any);
    const payload = { consent: true };
    await service.finishInteraction('uid-3', payload);

    expect(provider.interactionFinished).toHaveBeenCalledWith(
      { id: 'req' },
      { id: 'res' },
      payload,
      { mergeWithLastSubmission: true },
    );
  });

  it('grantConsentPrompt should grant every scope, claim and resource scope the prompt asks for', async () => {
    const provider = createMockProvider();
    const grant = {
      addOIDCClaims: vi.fn(),
      addOIDCScope: vi.fn(),
      addResourceScope: vi.fn(),
      save: vi.fn().mockResolvedValue('grant-saved'),
    };
    provider.Grant.mockImplementation(function () {
      return grant as any;
    });

    const service = new OIDCService(provider as any);
    const grantId = await service.grantConsentPrompt('account-1', {
      params: { client_id: 'client-1' },
      prompt: {
        details: {
          missingOIDCClaims: ['email'],
          missingOIDCScope: ['openid', 'profile'],
          missingResourceScopes: { 'urn:lobehub:chat': ['read', 'write'] },
        },
        name: 'consent',
      },
    } as any);

    expect(provider.Grant).toHaveBeenCalledWith({ accountId: 'account-1', clientId: 'client-1' });
    expect(grant.addOIDCScope).toHaveBeenCalledWith('openid profile');
    expect(grant.addOIDCClaims).toHaveBeenCalledWith(['email']);
    expect(grant.addResourceScope).toHaveBeenCalledWith('urn:lobehub:chat', 'read write');
    expect(grantId).toBe('grant-saved');
  });

  it('approveConsent uses what the page has read', async () => {
    const provider = createMockProvider();
    provider.Grant.mockImplementation(function () {
      return { addOIDCClaims: vi.fn(), addOIDCScope: vi.fn(), save: vi.fn(async () => 'g') } as any;
    });
    provider.interactionResult.mockResolvedValue('/oidc/auth/uid-1');
    vi.mocked(createContextForInteractionDetails).mockResolvedValue({ req: {}, res: {} } as any);

    const service = new OIDCService(provider as any);
    const details = {
      params: { client_id: 'client-1' },
      prompt: { details: {}, name: 'consent' },
      uid: 'uid-1',
    };
    await expect(service.approveConsent(details, 'account-1')).resolves.toBe('/oidc/auth/uid-1');

    expect(provider.interactionResult).toHaveBeenCalledWith({}, {}, { consent: { grantId: 'g' } });
    expect(provider.interactionDetails).not.toHaveBeenCalled();
  });

  it('findOrCreateGrants should reuse existing matching grant', async () => {
    const provider = createMockProvider();
    const existingGrant = { accountId: 'account-1', clientId: 'client-1' };
    provider.Grant.find.mockResolvedValue(existingGrant as any);

    const service = new OIDCService(provider as any);
    const grant = await service.findOrCreateGrants('account-1', 'client-1', 'grant-1');

    expect(provider.Grant.find).toHaveBeenCalledWith('grant-1');
    expect(provider.Grant).not.toHaveBeenCalled();
    expect(grant).toBe(existingGrant);
  });

  it('findOrCreateGrants should keep another account grant and create a new one', async () => {
    const provider = createMockProvider();
    const staleGrant = {
      accountId: 'other-account',
      clientId: 'client-1',
      destroy: vi.fn().mockResolvedValue(undefined),
    };
    provider.Grant.find.mockResolvedValue(staleGrant as any);

    const createdGrant = { accountId: 'account-2', clientId: 'client-1' };
    provider.Grant.mockImplementation(function () {
      return createdGrant as any;
    });

    const service = new OIDCService(provider as any);
    const grant = await service.findOrCreateGrants('account-2', 'client-1', 'grant-2');

    expect(staleGrant.destroy).not.toHaveBeenCalled();
    expect(provider.Grant).toHaveBeenCalledWith({ accountId: 'account-2', clientId: 'client-1' });
    expect(grant).toBe(createdGrant);
  });

  it('findOrCreateGrants should create new grant when no existing id is provided', async () => {
    const provider = createMockProvider();
    const createdGrant = { accountId: 'account-3', clientId: 'client-3' };
    provider.Grant.mockImplementation(function () {
      return createdGrant as any;
    });

    const service = new OIDCService(provider as any);
    const grant = await service.findOrCreateGrants('account-3', 'client-3');

    expect(provider.Grant.find).not.toHaveBeenCalled();
    expect(provider.Grant).toHaveBeenCalledWith({ accountId: 'account-3', clientId: 'client-3' });
    expect(grant).toBe(createdGrant);
  });

  it('findOrCreateGrants should create new grant if provided id is missing in storage', async () => {
    const provider = createMockProvider();
    provider.Grant.find.mockResolvedValue(undefined);
    const createdGrant = { accountId: 'account-4', clientId: 'client-4' };
    provider.Grant.mockImplementation(function () {
      return createdGrant as any;
    });

    const service = new OIDCService(provider as any);
    const grant = await service.findOrCreateGrants('account-4', 'client-4', 'grant-missing');

    expect(provider.Grant.find).toHaveBeenCalledWith('grant-missing');
    expect(provider.Grant).toHaveBeenCalledWith({ accountId: 'account-4', clientId: 'client-4' });
    expect(grant).toBe(createdGrant);
  });

  it('findOrCreateGrants should recreate grant if client mismatch occurs', async () => {
    const provider = createMockProvider();
    const staleGrant = {
      accountId: 'account-5',
      clientId: 'other-client',
      destroy: vi.fn().mockResolvedValue(undefined),
    };
    provider.Grant.find.mockResolvedValue(staleGrant as any);

    const createdGrant = { accountId: 'account-5', clientId: 'client-5' };
    provider.Grant.mockImplementation(function () {
      return createdGrant as any;
    });

    const service = new OIDCService(provider as any);
    const grant = await service.findOrCreateGrants(
      'account-5',
      'client-5',
      'grant-client-mismatch',
    );

    expect(staleGrant.destroy).not.toHaveBeenCalled();
    expect(provider.Grant).toHaveBeenCalledWith({ accountId: 'account-5', clientId: 'client-5' });
    expect(grant).toBe(createdGrant);
  });

  it('getClientMetadata should return metadata from client lookup', async () => {
    const provider = createMockProvider();
    provider.Client.find.mockResolvedValue({
      metadata: () => ({ redirect_uris: ['https://example.com/cb'] }),
    });

    const service = new OIDCService(provider as any);
    const metadata = await service.getClientMetadata('client-5');

    expect(provider.Client.find).toHaveBeenCalledWith('client-5');
    expect(metadata).toEqual({ redirect_uris: ['https://example.com/cb'] });
  });

  it('getClientMetadata should return undefined when client is missing', async () => {
    const provider = createMockProvider();
    provider.Client.find.mockResolvedValue(undefined);

    const service = new OIDCService(provider as any);
    const metadata = await service.getClientMetadata('client-missing');

    expect(provider.Client.find).toHaveBeenCalledWith('client-missing');
    expect(metadata).toBeUndefined();
  });

  it('getConsentClientMetadata should mark first-party clients without a DB lookup', async () => {
    const provider = createMockProvider();
    provider.Client.find.mockResolvedValue({
      metadata: () => ({
        client_name: 'LobeHub Desktop',
        logo_uri: 'https://example.com/logo.png',
      }),
    });

    const service = new OIDCService(provider as any);
    const metadata = await service.getConsentClientMetadata('lobehub-desktop');

    expect(metadata).toEqual({
      clientName: 'LobeHub Desktop',
      isFirstParty: true,
      logo: 'https://example.com/logo.png',
      policyUri: undefined,
    });
    expect(dbMocks.findFirstClient).not.toHaveBeenCalled();
  });

  it('getConsentClientMetadata should resolve the developer name for third-party clients', async () => {
    const provider = createMockProvider();
    provider.Client.find.mockResolvedValue({
      metadata: () => ({ policy_uri: 'https://third.party/privacy' }),
    });
    dbMocks.findFirstClient.mockResolvedValue({
      name: 'Third Party App',
      policyUri: null,
      userId: 'user-1',
    });
    dbMocks.findFirstUser.mockResolvedValue({ fullName: 'Jane Doe', username: 'jane' });

    const service = new OIDCService(provider as any);
    const metadata = await service.getConsentClientMetadata('lca_thirdparty');

    expect(metadata).toEqual({
      clientName: 'Third Party App',
      developerName: 'Jane Doe',
      isFirstParty: false,
      logo: undefined,
      policyUri: 'https://third.party/privacy',
    });
  });

  // Such a client could show the logo or the privacy policy of someone else as its own.
  it.each([
    ['https://app.test/privacy', 'https://app.test/privacy'],
    ['https://lobehub.com/privacy', undefined],
  ])('takes only its own address %s from a client known by its URL', async (given, policyUri) => {
    const provider = createMockProvider();
    provider.Client.find.mockResolvedValue({
      metadata: () => ({
        client_name: 'App',
        logo_uri: 'https://app.test/logo.png',
        policy_uri: given,
      }),
    });
    dbMocks.findFirstClient.mockResolvedValue(undefined);

    const service = new OIDCService(provider as any);
    const metadata = await service.getConsentClientMetadata('https://app.test/client.json');

    expect(metadata).toEqual({
      clientName: 'App',
      isFirstParty: false,
      logo: undefined,
      policyUri,
    });
  });

  it('getConsentClientMetadata should omit developerName when the owner has no name', async () => {
    const provider = createMockProvider();
    provider.Client.find.mockResolvedValue({ metadata: () => ({}) });
    dbMocks.findFirstClient.mockResolvedValue({
      name: 'Nameless App',
      policyUri: 'https://nameless.app/privacy',
      userId: 'user-2',
    });
    dbMocks.findFirstUser.mockResolvedValue({ fullName: null, username: null });

    const service = new OIDCService(provider as any);
    const metadata = await service.getConsentClientMetadata('lca_nameless');

    expect(metadata).toEqual({
      clientName: 'Nameless App',
      developerName: undefined,
      isFirstParty: false,
      logo: undefined,
      policyUri: 'https://nameless.app/privacy',
    });
  });

  describe('createCliPairingCode', () => {
    const createPairingProvider = () => {
      const grants: any[] = [];
      const deviceCodes: any[] = [];
      const Grant = vi.fn().mockImplementation(function (this: any, payload: any) {
        Object.assign(this, payload, {
          addOIDCScope: vi.fn(),
          addResourceScope: vi.fn(),
          save: vi.fn().mockResolvedValue('grant-1'),
        });
        grants.push(this);
      });
      const DeviceCode = vi.fn().mockImplementation(function (this: any, payload: any) {
        Object.assign(this, payload, {
          expiration: 600,
          save: vi.fn().mockResolvedValue('pair-code-1'),
        });
        deviceCodes.push(this);
      });
      return {
        deviceCodes,
        grants,
        provider: { Client: { find: vi.fn() }, DeviceCode, Grant },
      };
    };

    it('mints an already-approved CLI device code for the account', async () => {
      const { provider, grants, deviceCodes } = createPairingProvider();
      const client = { clientId: 'lobehub-cli' };
      provider.Client.find.mockResolvedValue(client);

      const service = new OIDCService(provider as any);
      const result = await service.createCliPairingCode('user-1');

      expect(result).toEqual({ code: 'pair-code-1', expiresIn: 600 });
      expect(provider.Client.find).toHaveBeenCalledWith('lobehub-cli');

      expect(grants[0]).toMatchObject({ accountId: 'user-1', clientId: 'lobehub-cli' });
      expect(grants[0].addOIDCScope).toHaveBeenCalledWith('openid profile email offline_access');
      expect(grants[0].addResourceScope).not.toHaveBeenCalled();

      expect(deviceCodes[0]).toMatchObject({
        accountId: 'user-1',
        client,
        grantId: 'grant-1',
        resource: 'urn:lobehub:chat',
        scope: 'openid profile email offline_access',
      });
      expect(deviceCodes[0].authTime).toEqual(expect.any(Number));
    });

    it('throws when the CLI client is not registered', async () => {
      const { provider, grants } = createPairingProvider();
      provider.Client.find.mockResolvedValue(undefined);

      const service = new OIDCService(provider as any);

      await expect(service.createCliPairingCode('user-1')).rejects.toThrow('lobehub-cli');
      expect(grants).toHaveLength(0);
    });
  });
});
