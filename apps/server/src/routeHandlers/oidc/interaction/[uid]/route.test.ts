/**
 * @vitest-environment node
 */
import { errors } from 'oidc-provider';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultMcpEndpoint } from '@/libs/oidc-provider/mcpEndpoint';
import { InteractionNotFoundError } from '@/server/services/oidc/types';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { GET } from './route';

const mocks = vi.hoisted(() => ({
  authEnv: { ENABLE_OIDC: true },
  getConsentClientMetadata: vi.fn(),
  getOIDCClientAccess: vi.fn(),
  getInteractionDetails: vi.fn(),
  getUserAuth: vi.fn(),
  resolveReviewAccess: vi.fn(),
}));

vi.mock('@lobechat/utils/server', () => ({
  getUserAuth: mocks.getUserAuth,
}));

vi.mock('@/business/server/oidcClientAccess', () => ({
  getOIDCClientAccess: mocks.getOIDCClientAccess,
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(async () => ({})),
}));

vi.mock('@/server/services/acceptanceReview/access', () => ({
  resolveReviewAccess: mocks.resolveReviewAccess,
}));

vi.mock('debug', () => ({
  default: () => vi.fn(),
}));

vi.mock('@/envs/auth', () => ({
  authEnv: mocks.authEnv,
}));

vi.mock('@/server/services/oidc', () => ({
  OIDCService: {
    initialize: vi.fn(async () => ({
      getConsentClientMetadata: mocks.getConsentClientMetadata,
      getInteractionDetails: mocks.getInteractionDetails,
    })),
  },
}));

const createRequest = (uid: string) =>
  new Request(`https://example.com/oidc/interaction/${uid}`) as unknown as RouteRequest;

const createProps = (uid: string) => ({ params: Promise.resolve({ uid }) });

describe('GET /oidc/interaction/[uid]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authEnv.ENABLE_OIDC = true;
    mocks.getUserAuth.mockResolvedValue({ userId: 'user-1' });
    mocks.getOIDCClientAccess.mockResolvedValue({ allowed: true });
  });

  it('returns 404 when OIDC is not enabled', async () => {
    mocks.authEnv.ENABLE_OIDC = false;

    const response = await GET(createRequest('uid-1'), createProps('uid-1'));

    expect(response.status).toBe(404);
    expect(mocks.getInteractionDetails).not.toHaveBeenCalled();
  });

  it('returns interaction details for a consent prompt with a first-party client', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      params: {
        client_id: 'lobehub-desktop',
        redirect_uri: 'https://example.com/callback',
        scope: 'openid profile email',
      },
      prompt: { name: 'consent' },
    });
    mocks.getConsentClientMetadata.mockResolvedValue({
      clientName: 'LobeHub Desktop',
      isFirstParty: true,
      logo: 'https://example.com/logo.png',
    });

    const response = await GET(createRequest('uid-1'), createProps('uid-1'));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      canSwitchAccount: true,
      clientAccess: { allowed: true },
      clientId: 'lobehub-desktop',
      clientMetadata: {
        clientName: 'LobeHub Desktop',
        isFirstParty: true,
        logo: 'https://example.com/logo.png',
      },
      prompt: 'consent',
      redirectUri: 'https://example.com/callback',
      scopes: ['openid', 'profile', 'email'],
      signInConfirmed: false,
      uid: 'uid-1',
    });
    expect(mocks.getInteractionDetails).toHaveBeenCalledWith('uid-1');
    expect(mocks.getConsentClientMetadata).toHaveBeenCalledWith('lobehub-desktop');
  });

  it('tells the consent page when this authorization already confirmed the sign-in', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      lastSubmission: { login: { accountId: 'user-1' } },
      params: { client_id: 'lobehub-desktop', scope: 'profile' },
      prompt: { name: 'consent' },
    });
    mocks.getConsentClientMetadata.mockResolvedValue({ isFirstParty: true });

    const response = await GET(createRequest('uid-4'), createProps('uid-4'));

    expect((await response.json()).signInConfirmed).toBe(true);
  });

  it('tells the consent page when the user may not authorize a gated client', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      params: { client_id: 'gated-client', scope: 'openid' },
      prompt: { name: 'consent' },
    });
    mocks.getConsentClientMetadata.mockResolvedValue({ isFirstParty: true });
    mocks.getOIDCClientAccess.mockResolvedValue({ allowed: false, reason: 'codeRequired' });

    const response = await GET(createRequest('uid-3'), createProps('uid-3'));

    expect((await response.json()).clientAccess).toEqual({
      allowed: false,
      reason: 'codeRequired',
    });
    expect(mocks.getOIDCClientAccess).toHaveBeenCalledWith({
      clientId: 'gated-client',
      userId: 'user-1',
    });
  });

  it('passes through third-party client metadata with developer info', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      params: {
        client_id: 'lca_thirdparty',
        redirect_uri: 'https://third.party/cb',
        scope: 'openid',
      },
      prompt: { name: 'consent' },
    });
    mocks.getConsentClientMetadata.mockResolvedValue({
      clientName: 'Third Party App',
      developerName: 'Jane Doe',
      isFirstParty: false,
      policyUri: 'https://third.party/privacy',
    });

    const response = await GET(createRequest('uid-2'), createProps('uid-2'));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.clientMetadata).toEqual({
      clientName: 'Third Party App',
      developerName: 'Jane Doe',
      isFirstParty: false,
      policyUri: 'https://third.party/privacy',
    });
    expect(body.clientId).toBe('lca_thirdparty');
  });

  it('tells the consent page what a sign-in to the MCP endpoint can do, asked for or not', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      params: {
        client_id: 'lca_app',
        resource: defaultMcpEndpoint().url,
        scope: 'openid offline_access',
      },
      prompt: { name: 'consent' },
    });
    mocks.getConsentClientMetadata.mockResolvedValue({ clientName: 'App' });

    const response = await GET(createRequest('uid-3'), createProps('uid-3'));

    expect((await response.json()).scopes).toEqual(['openid', 'offline_access', 'mcp']);
  });

  it('returns interaction details for a login prompt', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      params: { client_id: 'lobehub-desktop' },
      prompt: { name: 'login' },
    });
    mocks.getConsentClientMetadata.mockResolvedValue({
      clientName: 'LobeHub Desktop',
      isFirstParty: true,
    });

    const response = await GET(createRequest('uid-3'), createProps('uid-3'));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.prompt).toBe('login');
    expect(body.scopes).toEqual([]);
    expect(body.uid).toBe('uid-3');
  });

  it('offers no account switch on a device-flow sign-in', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      deviceCode: 'device-code-jti',
      params: { client_id: 'lobehub-cli' },
      prompt: { name: 'login' },
    });
    mocks.getConsentClientMetadata.mockResolvedValue({ clientName: 'LobeHub CLI' });

    const response = await GET(createRequest('uid-4'), createProps('uid-4'));

    expect((await response.json()).canSwitchAccount).toBe(false);
  });

  it('returns 409 for unsupported interaction prompts', async () => {
    mocks.getInteractionDetails.mockResolvedValue({
      params: {},
      prompt: { name: 'select_account' },
    });

    const response = await GET(createRequest('uid-4'), createProps('uid-4'));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'unsupported_interaction',
      promptName: 'select_account',
    });
  });

  it('returns 400 when the interaction session is not found', async () => {
    mocks.getInteractionDetails.mockRejectedValue(new InteractionNotFoundError());
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await GET(createRequest('uid-5'), createProps('uid-5'));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'session_invalid' });
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('keeps other errors of the provider a 500', async () => {
    mocks.getInteractionDetails.mockRejectedValue(new errors.InvalidRequest('cookie parse'));

    const response = await GET(createRequest('uid-5'), createProps('uid-5'));

    expect(response.status).toBe(500);
  });

  it('returns 500 on unexpected errors', async () => {
    mocks.getInteractionDetails.mockRejectedValue(new Error('database exploded'));

    const response = await GET(createRequest('uid-6'), createProps('uid-6'));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'server_error' });
  });

  describe('acceptance review client', () => {
    const RESOURCE = 'urn:lobehub:acceptance:7f0c9a7e-0000-4000-8000-000000000001';

    beforeEach(() => {
      mocks.getInteractionDetails.mockResolvedValue({
        params: { client_id: 'lobehub-acceptance', resource: RESOURCE, scope: 'acceptance:review' },
        prompt: { name: 'consent' },
      });
      mocks.getConsentClientMetadata.mockResolvedValue({ clientName: 'LobeHub Acceptance' });
      mocks.getUserAuth.mockResolvedValue({ userId: 'user-1' });
    });

    it('names the acceptance the reviewer is about to open', async () => {
      mocks.resolveReviewAccess.mockResolvedValue({
        acceptance: { metadata: { title: 'Billing redesign' }, requirement: 'r' },
        can: { comment: true, decide: false, moderate: false },
      });

      const response = await GET(createRequest('uid-r'), createProps('uid-r'));

      await expect(response.json()).resolves.toMatchObject({
        acceptanceReview: { allowed: true, title: 'Billing redesign' },
      });
      expect(mocks.resolveReviewAccess).toHaveBeenCalledWith(
        {},
        'user-1',
        '7f0c9a7e-0000-4000-8000-000000000001',
      );
    });

    it('says nothing about an acceptance the reviewer cannot read', async () => {
      mocks.resolveReviewAccess.mockResolvedValue(null);

      const response = await GET(createRequest('uid-r'), createProps('uid-r'));
      const body = await response.json();

      expect(body.acceptanceReview).toEqual({ allowed: false, kind: 'acceptance' });
    });

    it('is not looked up for other clients', async () => {
      mocks.getInteractionDetails.mockResolvedValue({
        params: { client_id: 'lobehub-desktop', scope: 'openid' },
        prompt: { name: 'consent' },
      });

      const response = await GET(createRequest('uid-d'), createProps('uid-d'));

      expect((await response.json()).acceptanceReview).toBeUndefined();
      expect(mocks.resolveReviewAccess).not.toHaveBeenCalled();
    });
  });
});
